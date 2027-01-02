import type {
  MessageId,
  ModelSelection,
  NodeId,
  OrchestrationV2AppThread,
  OrchestrationV2Actor,
  OrchestrationV2ConversationMessage,
  OrchestrationV2CreationSource,
  OrchestrationV2ProviderRef,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";
import { deriveRunSignalTurnItem } from "./IdAllocator.ts";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import { latestProviderTurnForAttempt, isOrchestrationV2WorkActive } from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

function trimmed(value: string | null | undefined): string | undefined {
  const result = value?.trim();
  return result && result.length > 0 ? result : undefined;
}

export function subagentThreadTitle(input: {
  readonly parentTitle: string;
  readonly title?: string | null;
  readonly prompt: string;
  readonly ordinal: number;
}): string {
  const detail = trimmed(input.title) ?? trimmed(input.prompt);
  if (detail === undefined) {
    return `${input.parentTitle} subagent ${input.ordinal}`;
  }
  const clipped = detail.length > 72 ? `${detail.slice(0, 69)}...` : detail;
  return clipped;
}

export function makeSubagentChildThread(input: {
  readonly parentThread: OrchestrationV2AppThread;
  readonly childThreadId: ThreadId;
  readonly parentNodeId: NodeId;
  readonly activeProviderThreadId: ProviderThreadId | null;
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSelection: ModelSelection;
  readonly title: string;
  readonly now: DateTime.Utc;
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}): OrchestrationV2AppThread {
  return {
    // Only inherit execution context. The parent owns its group, pin, PRs,
    // recovery state and ordering even when both threads share a checkout.
    projectId: input.parentThread.projectId,
    runtimeMode: input.parentThread.runtimeMode,
    interactionMode: input.parentThread.interactionMode,
    branch: input.parentThread.branch,
    worktreePath: input.parentThread.worktreePath,
    linkedPullRequest: null,
    pullRequests: [],
    branchPullRequest: null,
    pinnedAt: null,
    pinOrderKey: null,
    autoSettleDisabledAt: null,
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    id: input.childThreadId,
    title: input.title,
    historyOrigin: undefined,
    sideOfThreadId: null,
    providerInstanceId: input.providerInstanceId,
    modelSelection: input.modelSelection,
    activeProviderThreadId: input.activeProviderThreadId,
    ...(input.parentThread.toolOverrides
      ? { toolOverrides: input.parentThread.toolOverrides }
      : {}),
    lineage: {
      parentThreadId: input.parentThread.id,
      relationshipToParent: "subagent",
      rootThreadId: input.parentThread.lineage.rootThreadId,
    },
    forkedFrom: {
      type: "node",
      nodeId: input.parentNodeId,
    },
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastResultAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

export function makeSubagentConversationArtifacts(input: {
  readonly messageId: MessageId;
  readonly senderThreadId?: ThreadId;
  readonly turnItemId: TurnItemId;
  readonly threadId: ThreadId;
  readonly rootNodeId: NodeId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId | null;
  readonly nativeItemRef: OrchestrationV2ProviderRef | null;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}): {
  readonly message: OrchestrationV2ConversationMessage;
  readonly turnItem: OrchestrationV2TurnItem;
} {
  const message: OrchestrationV2ConversationMessage = {
    createdBy: "agent",
    creationSource: "provider",
    id: input.messageId,
    threadId: input.threadId,
    runId: null,
    nodeId: input.rootNodeId,
    role: input.role,
    ...(input.role === "user" && input.senderThreadId !== undefined
      ? { senderThreadId: input.senderThreadId }
      : {}),
    text: input.text,
    attachments: [],
    streaming: false,
    createdAt: input.now,
    updatedAt: input.now,
  };
  const base = {
    id: input.turnItemId,
    threadId: input.threadId,
    runId: null,
    nodeId: input.rootNodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: input.nativeItemRef,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "completed" as const,
    title: null,
    startedAt: input.now,
    completedAt: input.now,
    updatedAt: input.now,
    messageId: input.messageId,
    text: input.text,
  };
  const turnItem: OrchestrationV2TurnItem =
    input.role === "user"
      ? {
          ...base,
          createdBy: "agent",
          creationSource: "provider",
          type: "user_message",
          ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
          inputIntent: "turn_start",
          attachments: [],
        }
      : {
          ...base,
          type: "assistant_message",
          streaming: false,
        };
  return { message, turnItem };
}

const THINKING_LEVEL_SUFFIXES = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

/** Some providers report the model ID with its thinking level appended. */
function reportsRequestedModel(requestedModel: string, executedModel: string): boolean {
  if (executedModel === requestedModel) return true;
  const prefix = `${requestedModel}-`;
  return (
    executedModel.startsWith(prefix) &&
    THINKING_LEVEL_SUFFIXES.has(executedModel.slice(prefix.length))
  );
}

/** A delegated result, led by a note when the provider reported running another model than requested. */
export function withExecutedModelNote(
  result: string,
  requestedModel: string,
  executedModel: string | null | undefined,
): string {
  return executedModel == null || reportsRequestedModel(requestedModel, executedModel)
    ? result
    : `Requested ${requestedModel}. The provider reported running ${executedModel}.\n\n${result}`;
}

/** Run signal of the notice that carries a provider's stop reason on a completed run. */
export const PROVIDER_STOP_REASON_SIGNAL = "provider-stop-reason";

/** Turn item types `subagentResultForRun` reads; load at least these for its projection. */
export const SUBAGENT_RESULT_TURN_ITEM_TYPES = [
  "assistant_message",
  "error",
  "system_notice",
  "run_interrupt_result",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

/** The item carrying a provider's stop reason for a run, which its delegated result ends with. */
export function subagentStopNotice(
  projection: Pick<OrchestrationV2ThreadProjection, "turnItems">,
  run: OrchestrationV2Run,
) {
  // Codex ends a hook-stopped turn as completed or interrupted, depending on its version.
  const ids = new Set([
    deriveRunSignalTurnItem({ runId: run.id, signal: PROVIDER_STOP_REASON_SIGNAL }),
    deriveRunSignalTurnItem({ runId: run.id, signal: "interrupt-result" }),
  ]);
  return projection.turnItems.find(
    (
      item,
    ): item is Extract<
      OrchestrationV2TurnItem,
      { readonly type: "system_notice" | "run_interrupt_result" }
    > =>
      (ids.has(item.id) ||
        // The adapter raises a blocked call's notice to a warning when the run ends on it.
        (run.permissionDenied === true &&
          item.runId === run.id &&
          item.type === "system_notice" &&
          item.level === "warning")) &&
      item.status !== "cancelled" &&
      (item.type === "system_notice" || item.type === "run_interrupt_result"),
  );
}

function withStopNotice(
  projection: Pick<OrchestrationV2ThreadProjection, "turnItems">,
  run: OrchestrationV2Run,
  text: string,
): string {
  const notice = subagentStopNotice(projection, run);
  return notice === undefined ? text : `${text}\n\n${notice.message}`;
}

type MonitorNotice = Pick<OrchestrationV2ConversationMessage, "runId" | "notification">;

/**
 * Monitor-update runs that are never a task's work: queued ones, which can wait on a usage limit
 * without a hold, and completed ones, which only acknowledged the update. One executing, or one
 * that ended without completing, may have stopped or lost the work the task waits on.
 */
export function monitorUpdateRunIds(
  messages: ReadonlyArray<MonitorNotice>,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status">>,
) {
  const updateRunIds = new Set(
    messages
      .filter(
        (message) =>
          message.notification?.source.kind === "monitor" &&
          message.notification.outcome === "updated",
      )
      .map((message) => message.runId),
  );
  return new Set(
    runs.flatMap((run) =>
      (run.status === "completed" || run.status === "queued") && updateRunIds.has(run.id)
        ? [run.id]
        : [],
    ),
  );
}

/**
 * The same task's completed runs before `run`, latest first: where its report is when `run`
 * completed without saying anything. Ends at another task's run or at any other outcome.
 */
export function delegatedTaskReportRuns(
  projection: {
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly messages: ReadonlyArray<MonitorNotice>;
  },
  run: OrchestrationV2Run,
): ReadonlyArray<OrchestrationV2Run> {
  if (run.status !== "completed") return [];
  const monitorRuns = monitorUpdateRunIds(projection.messages, projection.runs);
  const earlier = projection.runs
    .filter(
      (candidate) =>
        candidate.id !== run.id &&
        candidate.startedAt !== null &&
        candidate.status !== "rolled_back" &&
        !monitorRuns.has(candidate.id) &&
        runRanAfter(run, candidate),
    )
    .toSorted((a, b) => (runRanAfter(a, b) ? -1 : 1));
  const end = earlier.findIndex(
    (candidate) =>
      candidate.status !== "completed" || candidate.delegatedTaskId !== run.delegatedTaskId,
  );
  return end === -1 ? earlier : earlier.slice(0, end);
}

/**
 * `runs` scopes where a run that completed without saying anything finds its report, see
 * `delegatedTaskReportRuns`. The projection must hold the assistant records of every run given.
 */
export function subagentResultForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "providerTurns">> & {
      readonly runs?: ReadonlyArray<OrchestrationV2Run>;
    },
  run: OrchestrationV2Run,
) {
  const result = resultOfRun(projection, run);
  if (
    run.status !== "completed" ||
    result.messageId !== null ||
    result.turnItemId !== null ||
    subagentStopNotice(projection, run) !== undefined
  )
    return result;
  for (const earlier of delegatedTaskReportRuns(
    { runs: projection.runs ?? [], messages: projection.messages },
    run,
  )) {
    const report = resultOfRun(projection, earlier);
    if (report.messageId !== null || report.turnItemId !== null) return report;
  }
  return result;
}

function resultOfRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "providerTurns">>,
  run: OrchestrationV2Run,
): {
  readonly text: string;
  readonly messageId: OrchestrationV2ConversationMessage["id"] | null;
  readonly turnItemId: OrchestrationV2TurnItem["id"] | null;
} {
  const turnItem =
    projection.turnItems
      .filter(
        (
          candidate,
        ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> =>
          candidate.runId === run.id &&
          candidate.type === "assistant_message" &&
          candidate.text.trim().length > 0,
      )
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null;
  const messages = projection.messages.filter(
    (candidate) =>
      candidate.runId === run.id &&
      candidate.role === "assistant" &&
      candidate.text.trim().length > 0,
  );
  // Prefer turn item order; providers can finalize messages with identical timestamps.
  const message =
    messages.find((candidate) => candidate.id === turnItem?.messageId) ??
    messages.toSorted(
      (left, right) =>
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt) ||
        DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
    )[0] ??
    null;
  const failure =
    run.status === "failed"
      ? projection.turnItems
          .filter((item) => item.runId === run.id && item.type === "error")
          .toSorted((left, right) => right.ordinal - left.ordinal)[0]
      : undefined;
  const reportBeforeFailure =
    failure !== undefined && turnItem !== null && turnItem.ordinal < failure.ordinal
      ? (message?.text ?? turnItem.text)
      : undefined;
  const report = message?.text ?? turnItem?.text;
  const text =
    (failure?.type === "error"
      ? reportBeforeFailure === undefined
        ? failure.failure.message
        : `${failure.failure.message}\n\nLast assistant message before the run failed\n\n${reportBeforeFailure}`
      : undefined) ??
    withStopNotice(
      projection,
      run,
      report ??
        (run.status === "completed"
          ? "Child task completed without an assistant result."
          : `Child task ended with status ${run.status}.`),
    );
  const executedModel = latestProviderTurnForAttempt(
    projection.providerTurns ?? [],
    run.activeAttemptId,
  )?.model;
  return {
    text:
      executedModel === undefined
        ? text
        : withExecutedModelNote(text, run.modelSelection.model, executedModel),
    messageId: failure === undefined ? (message?.id ?? turnItem?.messageId ?? null) : null,
    turnItemId: failure?.id ?? turnItem?.id ?? null,
  };
}

export function subagentHoldsCompletion(
  task: Pick<OrchestrationV2ThreadProjection["subagents"][number], "status" | "completionDelivery">,
): boolean {
  return (
    isOrchestrationV2WorkActive(task.status) ||
    // Publishing a child's result precedes scheduling its parent's wake.
    // The parent still owes that follow-up even between those transactions.
    (task.status !== "idle" &&
      (task.completionDelivery?.state === "pending" ||
        task.completionDelivery?.state === "claimed"))
  );
}

/**
 * `unsettled`: the task has no result and no cancel, so a Monitor-woken run that completed
 * continued its wait and is its work, not an acknowledgement after its report. A cancel keeps
 * the run it stopped as the result.
 */
export function delegatedTaskProgress(
  projection: {
    readonly runs: OrchestrationV2ThreadProjection["runs"];
    readonly messages: ReadonlyArray<
      Pick<OrchestrationV2ConversationMessage, "runId" | "notification" | "createdBy">
    >;
    readonly subagents: ReadonlyArray<
      Pick<OrchestrationV2ThreadProjection["subagents"][number], "status" | "completionDelivery">
    >;
    readonly providerThreads: ReadonlyArray<
      Pick<OrchestrationV2ThreadProjection["providerThreads"][number], "pendingBackgroundTasks">
    >;
  },
  options?: { readonly unsettled?: boolean },
) {
  const terminal = (status: string) =>
    ["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(status);
  const monitorRuns = monitorUpdateRunIds(
    projection.messages,
    options?.unsettled === true
      ? projection.runs.filter((run) => run.status === "queued")
      : projection.runs,
  );
  const workRuns = projection.runs.filter(
    (run) => !monitorRuns.has(run.id) && run.status !== "rolled_back",
  );
  const held = (run: OrchestrationV2Run) => run.status === "queued" && run.queueHeld === true;
  const active = workRuns.some((run) => !terminal(run.status) && !held(run));
  // Held wakes wait on nobody, but a held message the user wrote is the child's next work.
  const userRunIds = new Set(
    projection.messages.flatMap((message) =>
      message.createdBy === "user" && message.notification === undefined && message.runId !== null
        ? [message.runId]
        : [],
    ),
  );
  const awaitsUserRun = workRuns.some((run) => held(run) && userRunIds.has(run.id));
  const children =
    projection.subagents.some(subagentHoldsCompletion) ||
    projection.providerThreads.some((thread) =>
      backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []),
    );
  const resultRun = workRuns
    // An assigned follow-up can fail while opening the provider session, before
    // it gets a start time. Its parent still needs the failure to close the task.
    .filter(
      (run) =>
        terminal(run.status) &&
        (run.startedAt !== null ||
          run.ordinal === 1 ||
          (run.status === "failed" && run.delegatedTaskId !== undefined)),
    )
    .toSorted((a, b) => (runRanAfter(a, b) ? -1 : runRanAfter(b, a) ? 1 : 0))[0];
  return {
    state:
      active || awaitsUserRun || resultRun === undefined
        ? ("working" as const)
        : children
          ? ("waiting_for_children" as const)
          : ("result_available" as const),
    resultRun,
    /** Working only because of a held message the user wrote, which a cancel does not wait for. */
    onlyAwaitsUserRun: awaitsUserRun && !active && resultRun !== undefined,
  };
}

/**
 * A follow-up another agent's message started on a finished child. The parent tracks it and can
 * read it, but its result wakes the parent only after the parent opts into wakes. It has no wake
 * policy: restart recovery turns "settled_only", a blocking wait, into a wake.
 */
export function isQuietFollowup(
  task: Pick<OrchestrationV2Subagent, "id" | "completionWake">,
  child: Pick<OrchestrationV2AppThread, "forkedFrom" | "takenOver">,
): boolean {
  return (
    task.completionWake === undefined &&
    (child.takenOver != null ||
      (child.forkedFrom?.type === "node" && task.id !== child.forkedFrom.nodeId))
  );
}

/** The parent or the user also wrote into a follow-up's runs, so the parent is owed its result. */
export function parentJoinedFollowup(
  messages: ReadonlyArray<
    Pick<
      OrchestrationV2ConversationMessage,
      "role" | "createdBy" | "senderThreadId" | "notification" | "delegatedCompletion"
    >
  >,
  parentThreadId: OrchestrationV2AppThread["id"],
): boolean {
  return messages.some(
    (message) =>
      message.role === "user" &&
      message.notification === undefined &&
      message.delegatedCompletion === undefined &&
      (message.createdBy === "user" || message.senderThreadId === parentThreadId),
  );
}

/** A follow-up task's runs: those tagged with it, and the untagged wakes for subagents they started. */
export function delegatedTaskRuns(
  projection: {
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
    readonly messages: ReadonlyArray<
      Pick<OrchestrationV2ConversationMessage, "runId" | "delegatedCompletion">
    >;
  },
  taskId: NodeId,
): ReadonlyArray<OrchestrationV2Run> {
  const owned = new Set(
    projection.runs.filter((run) => run.delegatedTaskId === taskId).map((run) => run.id),
  );
  const untagged = new Set(
    projection.runs.filter((run) => run.delegatedTaskId === undefined).map((run) => run.id),
  );
  for (let grew = owned.size > 0; grew;) {
    grew = false;
    for (const { runId, delegatedCompletion } of projection.messages) {
      if (
        runId === null ||
        !untagged.has(runId) ||
        owned.has(runId) ||
        delegatedCompletion === undefined ||
        !owned.has(delegatedCompletion.parentRunId)
      )
        continue;
      owned.add(runId);
      grew = true;
    }
  }
  return projection.runs.filter((run) => owned.has(run.id));
}

/** A follow-up task's latest run, passing over queued work it no longer waits on, as the original task does. */
export function delegatedTaskResultRun(
  runs: ReadonlyArray<OrchestrationV2Run>,
  messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "id" | "runId">>,
): OrchestrationV2Run | undefined {
  const answerRunIds = new Set(
    messages.flatMap((message) => (message.id.startsWith("async-answer:") ? [message.runId] : [])),
  );
  const taskRuns = runs.toSorted((a, b) => b.ordinal - a.ordinal);
  const awaited = taskRuns.filter(
    (run) =>
      !cancelledBeforeStart(run) &&
      !(run.status === "queued" && run.queueHeld === true && !answerRunIds.has(run.id)),
  );
  // Executing work reports the task's state; a reordered queue can finish a newer run before an older one.
  const executing = awaited.find((run) =>
    ["preparing", "starting", "running", "waiting"].includes(run.status),
  );
  return executing ?? awaited.find((run) => run.status === "queued") ?? awaited[0] ?? taskRuns[0];
}

/** Follow-up work and its descendants settle independently of other requests in the same chat. */
export function delegatedTaskProgressForTask(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "messages" | "subagents" | "providerThreads"
  >,
  taskId: NodeId,
  options?: { readonly unsettled?: boolean },
) {
  const runs = delegatedTaskRuns(projection, taskId);
  if (runs.length === 0) return delegatedTaskProgress(projection, options);
  const runIds = new Set(runs.map((run) => run.id));
  return delegatedTaskProgress(
    {
      ...projection,
      runs,
      subagents: projection.subagents.filter(
        (task) => task.runId !== null && runIds.has(task.runId),
      ),
      // Keep legacy rosters without run provenance. Known work is scoped to its originating run.
      providerThreads: projection.providerThreads.map((thread) => ({
        pendingBackgroundTasks: (thread.pendingBackgroundTasks ?? []).filter(
          (task) => task.runId === undefined || runIds.has(task.runId),
        ),
      })),
    },
    options,
  );
}
