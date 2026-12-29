import type {
  MessageId,
  NodeId,
  RunId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import { ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE } from "@t3tools/contracts";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";

const DELEGATED_DELIVERY_START_RETRY_DELAYS_MS = [5_000, 30_000];

export interface DelegatedDeliveryStartRetryPlan {
  readonly retryTaskIds: ReadonlySet<NodeId>;
  /** Absent once a background-work refusal has used up its timed retries. */
  readonly delayMs?: number;
}

/** The provider never accepted this delegated completion wake's prompt, so retrying repeats nothing. */
export function delegatedDeliveryFailedBeforePrompt(
  run: Pick<OrchestrationV2Run, "status" | "activeAttemptId">,
  providerTurns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "promptDropped">>,
): boolean {
  if (run.status === "failed") {
    return !providerTurns.some(
      (turn) => turn.runAttemptId === run.activeAttemptId && turn.promptDropped !== true,
    );
  }
  return (
    run.status === "interrupted" &&
    providerTurns.some(
      (turn) => turn.runAttemptId === run.activeAttemptId && turn.promptDropped === true,
    )
  );
}

/** Backoff and remaining retryable tasks for a delegated completion wake that failed before its prompt landed. */
export function delegatedDeliveryStartRetry(
  deliveryRun: OrchestrationV2Run,
  parentRunId: RunId,
  deliveryTaskIds: ReadonlyArray<NodeId>,
  projection: {
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly messages: ReadonlyArray<
      Pick<OrchestrationV2ConversationMessage, "id" | "delegatedCompletion">
    >;
    readonly providerTurns: ReadonlyArray<
      Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "promptDropped">
    >;
    readonly turnItems: Parameters<typeof latestRootProviderFailure>[1];
  },
): DelegatedDeliveryStartRetryPlan | undefined {
  if (!delegatedDeliveryFailedBeforePrompt(deliveryRun, projection.providerTurns)) return;
  // These fail the same way however often they start.
  const failure = latestRootProviderFailure(deliveryRun, projection.turnItems);
  const blockedByBackgroundWork = failure?.code === ORCHESTRATION_V2_BACKGROUND_WORK_RUNNING_CODE;
  const failureClass = failure?.class;
  if (
    failureClass === "usage_limit" ||
    failureClass === "permission_error" ||
    failureClass === "validation_error"
  ) {
    return;
  }
  const messageTaskIdsById = new Map<MessageId, ReadonlySet<NodeId>>();
  for (const message of projection.messages) {
    if (message.delegatedCompletion?.parentRunId === parentRunId) {
      messageTaskIdsById.set(message.id, new Set(message.delegatedCompletion.taskIds));
    }
  }
  const failedStartsByTaskId = new Map<NodeId, number>();
  for (const candidate of projection.runs) {
    if (
      candidate.ordinal > deliveryRun.ordinal ||
      !delegatedDeliveryFailedBeforePrompt(candidate, projection.providerTurns)
    ) {
      continue;
    }
    const taskIds = messageTaskIdsById.get(candidate.userMessageId);
    if (taskIds === undefined) continue;
    for (const taskId of taskIds) {
      failedStartsByTaskId.set(taskId, (failedStartsByTaskId.get(taskId) ?? 0) + 1);
    }
  }
  const retryTaskIds = new Set<NodeId>();
  let delayMs: number | undefined;
  for (const taskId of deliveryTaskIds) {
    const failedStarts = failedStartsByTaskId.get(taskId) ?? 0;
    const taskDelay = DELEGATED_DELIVERY_START_RETRY_DELAYS_MS[failedStarts - 1];
    if (taskDelay === undefined && !blockedByBackgroundWork) continue;
    retryTaskIds.add(taskId);
    if (taskDelay !== undefined) delayMs = Math.max(delayMs ?? 0, taskDelay);
  }
  if (retryTaskIds.size === 0) return;
  return { retryTaskIds, ...(delayMs === undefined ? {} : { delayMs }) };
}
