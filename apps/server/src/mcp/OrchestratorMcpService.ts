import * as Digest from "effect/crypto/Digest";
import { withDispatchModeLimit, loadAfterPendingWake } from "./dispatchAccess.ts";
import type { OrchestratorV2DispatchResult } from "../orchestration-v2/Orchestrator.ts";
import {
  interactionModeRank,
  isLiveCallerShell,
  runtimeModeRank,
} from "../orchestration-v2/DispatchModeLimit.ts";
import {
  getProviderOptionCurrentValue,
  SLASH_COMMAND_PATTERN,
  withLegacyUltracodeEffort,
} from "@t3tools/shared/model";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { groupSpawnedThread } from "./spawnGroup.ts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import { foldSearchText } from "@t3tools/shared/path";
import * as ProjectService from "../project/ProjectService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as Exit from "effect/Exit";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  CommandId,
  isOfferedRuntimeMode,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  liveQuestionRequestIds,
  latestProviderTurnForAttempt,
  ORCHESTRATOR_MCP_RUNNING_TASK_NEXT,
  ProviderRequestKind,
  SECRET_REQUEST_UNSAVED_NOTE,
  TurnItemId,
  type OrchestrationV2StopWorkflowInput,
  type OrchestratorMcpCapabilitiesInput,
  type OrchestratorMcpListScheduledTasksInput,
  type OrchestratorMcpModelOption,
  type OrchestratorMcpSaveScheduledTaskInput,
  type ProjectId,
  type ServerProviderModel,
  type OrchestratorMcpRequestSecretInput,
  type OrchestratorMcpRequestSecretResult,
  type RunId,
  isProviderAvailable,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2Run,
  type OrchestrationV2Command,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  OrchestratorMcpFailure,
  type OrchestratorMcpBackgroundWaitInput,
  type OrchestratorMcpBackgroundWaitResult,
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpCreateThreadsInput,
  type OrchestratorMcpCreateThreadsResult,
  type OrchestratorMcpCreatedThread,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegateTaskResult,
  type OrchestratorMcpInteractionMode,
  type OrchestratorMcpDeleteScheduledTaskInput,
  type OrchestratorMcpDeleteScheduledTaskResult,
  type OrchestratorMcpListScheduledTasksResult,
  type OrchestratorMcpRuntimeMode,
  type OrchestratorMcpScheduledTask,
  type OrchestratorMcpScheduleTaskInput,
  type OrchestratorMcpScheduleTaskResult,
  type OrchestratorMcpTarget,
  type OrchestratorMcpTaskCancelInput,
  type OrchestratorMcpTaskCancelResult,
  type OrchestratorMcpThreadDetail,
  type OrchestratorMcpThreadPullRequest,
  type OrchestratorMcpThreadInterruptInput,
  type OrchestratorMcpThreadInterruptResult,
  type OrchestratorMcpThreadListInput,
  type OrchestratorMcpThreadListItem,
  type OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadReadInput,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadRun,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadTimelineItem,
  type OrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitResult,
  type ProviderInteractionMode,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ScheduledTask,
  scheduledTaskEffectiveSendMode,
  scheduledTaskThreadMode,
  type ScheduledTaskUpsertInput,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import {
  normalizeThreadPullRequestKey,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import { isSnoozed } from "../orchestration-v2/ThreadSettlementService.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { requestCommandId } from "./McpRequestId.ts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  subagentResultForRun,
  delegatedTaskReportRuns,
  delegatedTaskResultRun,
  delegatedTaskRuns,
  delegatedTaskProgressForTask,
  monitorUpdateRunIds,
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
} from "../orchestration-v2/SubagentProjection.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import { localModels, type LocalModelPreferences } from "../provider/localModelPreferences.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import {
  threadListRowsWithinBudget,
  timelineItemsWithinBudget,
  THREAD_READ_TRUNCATED_NOTE,
} from "./threadHistory.ts";

// A blocking call longer than this is cut off by some clients; agents call again or end the turn.
const DEFAULT_WAIT_TIMEOUT_MS = 30 * 1_000;
const MAX_WAIT_TIMEOUT_MS = 45 * 1_000;
// The user answers a secret card by hand, so it waits longer than a task wait.
const DEFAULT_SECRET_REQUEST_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_SECRET_REQUEST_TIMEOUT_MS = 60 * 60 * 1_000;
const SECRET_REQUEST_STEER_DELIVERY_WAIT_MS = 500;
// Lifecycle events and blocking questions can end a wait; transcript output cannot.
const TASK_WAKE_EVENTS = [
  { thread: "parent", eventType: "subagent.updated" },
  { thread: "parent", eventType: "thread.deleted" },
  { thread: "child", eventType: "run.updated" },
  { thread: "child", eventType: "subagent.updated" },
  { thread: "child", eventType: "provider-thread.updated" },
  { thread: "child", eventType: "runtime-request.updated" },
  { thread: "child", eventType: "thread.deleted" },
] as const;
const DEFAULT_THREAD_LIST_LIMIT = 10;
const DEFAULT_THREAD_READ_LIMIT = 10;
const DEFAULT_THREAD_RUN_LIMIT = 1;
const DEFAULT_THREAD_ITEM_MAX_CHARS = 500;
const THREAD_PULL_REQUEST_PREVIEW_LIMIT = 5;

export { isLiveCallerShell };

interface ResolvedTarget {
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly modelSelection: ModelSelection;
}

type TerminalTaskStatus = Extract<
  OrchestratorMcpDelegateTaskResult["status"],
  "completed" | "failed" | "cancelled" | "interrupted"
>;

export interface OrchestratorMcpServiceShape {
  readonly requestSecret: (
    scope: McpInvocationScope,
    input: OrchestratorMcpRequestSecretInput,
  ) => Effect.Effect<OrchestratorMcpRequestSecretResult, OrchestratorMcpFailure>;
  readonly capabilities: (
    scope: McpInvocationScope,
    input?: OrchestratorMcpCapabilitiesInput,
  ) => Effect.Effect<OrchestratorMcpCapabilitiesResult, OrchestratorMcpFailure>;
  readonly delegateTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDelegateTaskInput,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly taskStatus: (
    scope: McpInvocationScope,
    taskId: NodeId,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure>;
  readonly cancelTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpTaskCancelInput,
  ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
  readonly createThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpCreateThreadsInput,
  ) => Effect.Effect<OrchestratorMcpCreateThreadsResult, OrchestratorMcpFailure>;
  readonly scheduleTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpScheduleTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly listScheduledTasks: (
    scope: McpInvocationScope,
    input?: OrchestratorMcpListScheduledTasksInput,
  ) => Effect.Effect<OrchestratorMcpListScheduledTasksResult, OrchestratorMcpFailure>;
  /** Creates a task, or updates the one `scheduledTaskId` names. */
  readonly saveScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpSaveScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpScheduleTaskResult, OrchestratorMcpFailure>;
  readonly deleteScheduledTask: (
    scope: McpInvocationScope,
    input: OrchestratorMcpDeleteScheduledTaskInput,
  ) => Effect.Effect<OrchestratorMcpDeleteScheduledTaskResult, OrchestratorMcpFailure>;
  readonly listThreads: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadListInput,
  ) => Effect.Effect<OrchestratorMcpThreadListResult, OrchestratorMcpFailure>;
  readonly readThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadReadInput,
  ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
  readonly sendToThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadSendInput,
  ) => Effect.Effect<OrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
  readonly waitForThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadWaitInput,
  ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
  readonly interruptThread: (
    scope: McpInvocationScope,
    input: OrchestratorMcpThreadInterruptInput,
  ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
  readonly backgroundWait: (
    scope: McpInvocationScope,
    input: OrchestratorMcpBackgroundWaitInput,
  ) => Effect.Effect<OrchestratorMcpBackgroundWaitResult, OrchestratorMcpFailure>;
  readonly stopWorkflow: (
    scope: McpInvocationScope,
    input: OrchestrationV2StopWorkflowInput,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
}

export class OrchestratorMcpService extends Context.Service<
  OrchestratorMcpService,
  OrchestratorMcpServiceShape
>()("t3/mcp/OrchestratorMcpService") {}

const isThreadManagementError = Schema.is(ThreadManagementService.ThreadManagementError);

function failure(code: OrchestratorMcpFailure["code"], message: string): OrchestratorMcpFailure {
  return new OrchestratorMcpFailure({ code, message });
}

function threadManagementFailure(error: unknown): OrchestratorMcpFailure {
  if (!isThreadManagementError(error)) return failure("orchestration_error", errorMessage(error));
  switch (error._tag) {
    case "ThreadManagementThreadNotFoundError":
      return failure("thread_not_found", error.message);
    case "ThreadManagementRunNotFoundError":
      return failure("run_not_found", error.message);
    case "ThreadManagementRunOutputRejectedError":
      return failure("invalid_request", error.message);
    case "ThreadManagementThreadArchivedError":
    case "ThreadManagementNoSteerableRunError":
      return failure("thread_not_sendable", error.message);
    case "ThreadManagementThreadNotInterruptibleError":
      return failure("thread_not_interruptible", error.message);
    case "ThreadManagementProjectionLoadError":
    case "ThreadManagementProjectThreadsListError":
    case "ThreadManagementDurableRunProjectionError":
      return failure("orchestration_error", error.message);
  }
}

// Without a reason, a Stop reads as the user's (see RunExecutionService.USER_STOP_REASON).
function agentStopReason(reason: string | undefined): string {
  return reason === undefined ? "Stopped by an agent" : `Stopped by an agent: ${reason}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scheduledTaskSummary(task: ScheduledTask): OrchestratorMcpScheduledTask {
  return {
    scheduledTaskId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    projectId: task.projectId,
    boundThreadId: task.threadId,
    freshSession: scheduledTaskThreadMode(task) === "fresh_session",
    sendMode: scheduledTaskEffectiveSendMode(task),
    schedule: task.schedule,
    nextRunAt: task.nextRunAt,
    lastRunStatus:
      task.lastRunStatus === "succeeded" && (task.lastRunQueued || task.lastRunInProgress)
        ? "running"
        : task.lastRunStatus,
    ...(task.lastRunQueued ? { lastRunQueued: true } : {}),
  };
}

/**
 * Large catalogs (OpenCode, Cursor) can list hundreds of models, so agents get a short list by
 * default and search for the rest. These providers have small official catalogs, so all their
 * current models are listed.
 */
const FULL_CATALOG_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);
const LISTED_MODEL_LIMIT = 8;

/**
 * Lists models, keeping pinned models and limiting large catalogs by default. Whole provider
 * words select the provider; other words filter models when any model matches them.
 */
function listCapabilityModels(input: {
  readonly provider: ServerProvider;
  readonly visible: ReadonlyArray<ServerProviderModel>;
  readonly isPinned: (model: ServerProviderModel) => boolean;
  readonly searchTerms: ReadonlyArray<string>;
}) {
  const { visible } = input;
  const { instanceId, driver, displayName } = input.provider;
  const providerText = `${instanceId} ${driver} ${displayName ?? ""}`.toLowerCase();
  // Whole ids like "codex-work" and their parts both name the provider.
  const providerWords = new Set([
    ...providerText.split(/\s+/),
    ...providerText.split(/[^\p{L}\p{N}]+/u),
  ]);
  const modelText = (model: ServerProviderModel) =>
    `${model.slug} ${model.name} ${model.subProvider ?? ""}`.toLowerCase();
  // Part of a provider word ("agent" in "claudeAgent") names the provider unless a model matches it.
  const modelTerms = input.searchTerms.filter(
    (term) =>
      !providerWords.has(term) &&
      (!providerText.includes(term) || visible.some((model) => modelText(model).includes(term))),
  );
  if (modelTerms.length > 0) {
    const matches = visible.filter((model) => {
      const text = modelText(model);
      return modelTerms.every((term) => text.includes(term));
    });
    const listed = matches.slice(0, LISTED_MODEL_LIMIT);
    return { listed, omitted: matches.length - listed.length };
  }
  const current = visible.filter((model) => model.isLegacy !== true);
  const shown = new Set(
    FULL_CATALOG_DRIVERS.has(input.provider.driver)
      ? current
      : current.slice(0, LISTED_MODEL_LIMIT),
  );
  const listed = visible.filter((model) => input.isPinned(model) || shown.has(model));
  return { listed, omitted: visible.length - listed.length };
}

/** Option ids and allowed values are all a delegating agent needs; labels are UI copy. */
function capabilityModelOption(descriptor: ProviderOptionDescriptor): OrchestratorMcpModelOption {
  const defaultValue = getProviderOptionCurrentValue(descriptor);
  return {
    id: descriptor.id,
    values:
      descriptor.type === "boolean" ? [false, true] : descriptor.options.map((choice) => choice.id),
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
  };
}

/** Only options the model still has, so an agent can pass them back unchanged. */
function knownOptions(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  if (options === undefined || descriptors === undefined) return options;
  return options.filter((option) => descriptors.some((descriptor) => descriptor.id === option.id));
}

export function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!provider.enabled) constraints.push("Provider instance is disabled.");
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  if (
    provider.supportedRuntimeModes !== undefined &&
    provider.supportedRuntimeModes.length > 0 &&
    !provider.supportedRuntimeModes.some(isOfferedRuntimeMode)
  ) {
    constraints.push("This provider does not offer Auto or Full access for new work.");
  }
  return constraints;
}

/**
 * Checks requested option selections for duplicates and, when the model
 * advertises option descriptors, against those descriptors. Models without
 * descriptors skip the descriptor checks (mirroring how model slugs are only
 * validated when the provider advertises models), but duplicate ids always
 * fail: downstream consumers disagree on whether the first or last value of
 * a duplicated id wins.
 */
export function invalidOptionSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  for (const selection of selections) {
    if (seen.has(selection.id)) {
      problems.push(`Option ${selection.id} was specified more than once.`);
      continue;
    }
    seen.add(selection.id);
    if (descriptors === undefined) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === selection.id);
    if (descriptor === undefined) {
      const known = descriptors.map((candidate) => candidate.id).join(", ");
      problems.push(`Unknown option ${selection.id}; supported options: ${known || "none"}.`);
      continue;
    }
    if (descriptor.type === "boolean" && typeof selection.value !== "boolean") {
      problems.push(`Option ${selection.id} expects a boolean value.`);
      continue;
    }
    if (
      descriptor.type === "select" &&
      !descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      const choices = descriptor.options.map((choice) => choice.id).join(", ");
      problems.push(`Option ${selection.id} must be one of: ${choices}.`);
    }
  }
  return problems;
}

/** Validate before creating any thread, receiving an upload, or touching the checkout. */
const explicitModelSelection = Effect.fn("OrchestratorMcpService.explicitModelSelection")(
  function* (provider: ServerProvider, selection: ModelSelection) {
    const { instanceId, model } = selection;
    const advertised =
      provider.models.find((candidate) => candidate.slug === model) ??
      provider.models.find((candidate) => candidate.aliases?.includes(model));
    // Providers that advertise no catalog accept the caller's own slug.
    if (provider.models.length > 0 && advertised === undefined) {
      return yield* failure(
        "model_unavailable",
        `Model ${model} is not advertised by provider ${instanceId}.`,
      );
    }
    const descriptors = advertised?.capabilities?.optionDescriptors;
    const options = withLegacyUltracodeEffort(descriptors, selection.options);
    if (options !== undefined) {
      const invalid = invalidOptionSelections(options, descriptors);
      if (invalid.length > 0) {
        return yield* failure(
          "invalid_request",
          `Model ${model} on provider ${instanceId} rejected options: ${invalid.join(" ")}`,
        );
      }
    }
    return { instanceId, model, ...(options === undefined ? {} : { options }) };
  },
);

function inheritedOptions(selection: ModelSelection, provider: ServerProvider | undefined) {
  const descriptors = provider?.models.find((candidate) => candidate.slug === selection.model)
    ?.capabilities?.optionDescriptors;
  return withLegacyUltracodeEffort(descriptors, selection.options)?.filter(
    (option) => option.id !== "fastMode" && option.id !== "serviceTier",
  );
}

/** Both shipped drivers expose instance-scoped catalogs on this machine. */
export const resolveLaunchTarget = Effect.fn("OrchestratorMcpService.resolveLaunchTarget")(
  function* (inherited: ModelSelection, requested: ModelSelection | undefined) {
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const { instanceId, model } = requested ?? inherited;
    const provider = (yield* registry.getProviders).find(
      (candidate) => candidate.instanceId === instanceId,
    );
    if (requested === undefined) {
      // The parent is already running. A stale health snapshot must not block
      // inheritance, but a new thread needs its own Fast mode opt-in.
      const options = inheritedOptions(inherited, provider);
      return {
        modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
        supportedRuntimeModes: provider?.supportedRuntimeModes,
      };
    }
    if (!provider)
      return yield* failure(
        "provider_unavailable",
        `Provider instance ${instanceId} is not registered.`,
      );
    const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    const constraints = providerConstraints(
      provider,
      (yield* adapters.list()).includes(instanceId),
    );
    if (constraints.length > 0) {
      return yield* failure(
        "provider_unavailable",
        `Provider ${instanceId} cannot start a thread. ${constraints.join(" ")}`,
      );
    }
    return {
      modelSelection: yield* explicitModelSelection(provider, requested),
      supportedRuntimeModes: provider.supportedRuntimeModes,
    };
  },
);

function taskStatusForRun(
  run: Pick<OrchestrationV2Run, "status"> | undefined,
): OrchestratorMcpDelegateTaskResult["status"] {
  switch (run?.status) {
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    case "starting":
      return "starting";
    case "preparing":
    case "running":
    case undefined:
      return "running";
  }
}

export function delegatedTaskRun(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
): OrchestrationV2Run | undefined {
  const taskRun = childProjection.runs.find((run) => run.delegatedTaskId === task.id);
  if (taskRun !== undefined) return taskRun;
  const spawnTransfer = childProjection.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_spawn" &&
      transfer.sourceThreadId === task.threadId &&
      transfer.targetThreadId === task.childThreadId,
  );
  if (spawnTransfer === undefined) {
    // Legacy delegated-task projections predate the durable spawn transfer.
    return childProjection.runs[0];
  }
  return spawnTransfer.targetRunId === null
    ? undefined
    : childProjection.runs.find((run) => run.id === spawnTransfer.targetRunId);
}

export function hasPendingChildRuns(
  childProjection: Pick<OrchestrationV2ThreadProjection, "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
): boolean {
  // Held queued runs wait for the user to resume the child; task_cancel holds them.
  return childProjection.runs.some(
    (run) =>
      !ThreadManagementService.isTerminalRunStatus(run.status) &&
      !(run.status === "queued" && run.queueHeld === true) &&
      (delegatedRun === undefined || run.ordinal > delegatedRun.ordinal),
  );
}

function isTerminalTaskStatus(
  status: OrchestratorMcpDelegateTaskResult["status"],
): status is TerminalTaskStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function endsTaskWait(result: OrchestratorMcpDelegateTaskResult): boolean {
  return (
    result.hasPendingQuestion ||
    result.pendingApproval !== null ||
    isTerminalTaskStatus(result.status)
  );
}

const isApprovalRequestKind = Schema.is(ProviderRequestKind);

/** The oldest live approval a task's own runs are blocked on. */
function pendingTaskApproval(
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "nodes" | "runtimeRequests">,
  taskId: NodeId,
  originalRun: OrchestrationV2Run | undefined,
): OrchestratorMcpDelegateTaskResult["pendingApproval"] {
  const taskRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          !ThreadManagementService.isTerminalRunStatus(run.status) &&
          (run.delegatedTaskId === taskId ||
            // Legacy tasks own only their original run, not later turns in the child thread.
            (run.delegatedTaskId === undefined && run.id === originalRun?.id)),
      )
      .map((run) => run.id),
  );
  let approval: OrchestratorMcpDelegateTaskResult["pendingApproval"] = null;
  let oldestCreatedAt = Infinity;
  for (const request of child.runtimeRequests) {
    if (
      request.status !== "pending" ||
      request.responseCapability.type !== "live" ||
      !isApprovalRequestKind(request.kind)
    ) {
      continue;
    }
    const runId = child.nodes.find((node) => node.id === request.nodeId)?.runId;
    if (runId === undefined || runId === null || !taskRunIds.has(runId)) continue;
    const createdAt = DateTime.toEpochMillis(request.createdAt);
    if (createdAt < oldestCreatedAt) {
      oldestCreatedAt = createdAt;
      approval = { requestId: request.id, kind: request.kind, runId };
    }
  }
  return approval;
}

function directChildTaskIds(
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<NodeId> {
  const ids = new Set<NodeId>();
  if (target.thread.forkedFrom?.type === "node") ids.add(target.thread.forkedFrom.nodeId);
  for (const run of target.runs) {
    if (returnedRunIds.has(run.id) && run.delegatedTaskId !== undefined) {
      ids.add(run.delegatedTaskId);
    }
  }
  return [...ids];
}

function directAppOwnedChildTasks(
  parent: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
  target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  returnedRunIds: ReadonlySet<RunId | null>,
): ReadonlyArray<OrchestrationV2Subagent> {
  if (
    target.thread.lineage.parentThreadId !== parent.thread.id ||
    target.thread.lineage.relationshipToParent !== "subagent"
  ) {
    return [];
  }
  const original = parent.subagents.find(
    (task) =>
      task.origin === "app_owned" &&
      task.threadId === parent.thread.id &&
      task.id ===
        (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined) &&
      task.childThreadId === target.thread.id,
  );
  const taskIds = new Set(
    target.runs
      .filter((run) => returnedRunIds.has(run.id))
      .map((run) => run.delegatedTaskId ?? original?.id),
  );
  return parent.subagents.filter(
    (task) =>
      taskIds.has(task.id) &&
      task.origin === "app_owned" &&
      task.childThreadId === target.thread.id,
  );
}

function taskResultTransfer(
  parent: Pick<OrchestrationV2ThreadProjection, "thread" | "contextTransfers">,
  child: Pick<OrchestrationV2ThreadProjection, "runs" | "contextTransfers">,
  task: OrchestrationV2Subagent,
) {
  const originalRun = delegatedTaskRun(child, task);
  const resultRunIds = new Set(
    child.runs
      .filter(
        (run) =>
          run.delegatedTaskId === task.id ||
          (originalRun?.delegatedTaskId === undefined && run.delegatedTaskId === undefined),
      )
      .map((run) => run.id),
  );
  if (originalRun !== undefined) resultRunIds.add(originalRun.id);
  return parent.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === task.childThreadId &&
      transfer.targetThreadId === parent.thread.id &&
      ((transfer.sourcePoint.runId !== undefined && resultRunIds.has(transfer.sourcePoint.runId)) ||
        (transfer.sourcePoint.runId === undefined && originalRun?.delegatedTaskId === undefined)),
  );
}

function pageIncludesTerminalTaskResult(input: {
  readonly parent: Pick<OrchestrationV2ThreadProjection, "thread" | "contextTransfers">;
  readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
  readonly task: OrchestrationV2Subagent;
  readonly target: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "contextTransfers" | "messages" | "turnItems"
  >;
}): boolean {
  const transfer = taskResultTransfer(input.parent, input.target, input.task);
  if (transfer === undefined) return false;
  const run =
    transfer.sourcePoint.runId === undefined
      ? delegatedTaskRun(input.target, input.task)
      : input.target.runs.find((run) => run.id === transfer.sourcePoint.runId);
  if (run === undefined || !isTerminalTaskStatus(taskStatusForRun(run))) return false;

  const result = subagentResultForRun(input.target, run);
  if (result.messageId === null && result.turnItemId === null) return false;

  return input.items.some(
    (item) =>
      item.sourceThreadId === input.target.thread.id &&
      item.text !== null &&
      !item.textTruncated &&
      ((result.turnItemId !== null && item.itemId === result.turnItemId) ||
        (result.messageId !== null &&
          item.type === "assistant_message" &&
          item.messageId === result.messageId)),
  );
}

function latestTerminalResultRun(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
  delegatedRun: OrchestrationV2Run | undefined,
  awaitingContinuationRun: OrchestrationV2Run | undefined,
): OrchestrationV2Run | undefined {
  const monitorRunIds = monitorUpdateRunIds(projection.messages, projection.runs);
  // A restart-cut run, and each cut run before it in the chain, has no outcome while a
  // continuation is pending, live, or ran to a result.
  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  const supersededRunIds = new Set<RunId>();
  const supersede = (runId: RunId | undefined) => {
    let id = runId;
    while (id !== undefined && !supersededRunIds.has(id)) {
      supersededRunIds.add(id);
      id = runsById.get(id)?.restartContinuationOfRunId;
    }
  };
  supersede(awaitingContinuationRun?.id);
  for (const run of projection.runs) {
    if (
      !ThreadManagementService.isTerminalRunStatus(run.status) ||
      (run.status !== "rolled_back" && run.startedAt !== null)
    )
      supersede(run.restartContinuationOfRunId);
  }
  return projection.runs
    .filter(
      (run) =>
        ThreadManagementService.isTerminalRunStatus(run.status) &&
        !monitorRunIds.has(run.id) &&
        !supersededRunIds.has(run.id) &&
        run.status !== "rolled_back" &&
        (run.id === delegatedRun?.id || run.startedAt !== null),
    )
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || runRanAfter(run, latest) ? run : latest),
      undefined,
    );
}

function canExposeTaskRunResult(run: OrchestrationV2Run | undefined): run is OrchestrationV2Run {
  return (
    run !== undefined && run.status !== "rolled_back" && isTerminalTaskStatus(taskStatusForRun(run))
  );
}

export function resolveRuntimeMode(
  parentMode: RuntimeMode,
  requested: OrchestratorMcpRuntimeMode | RuntimeMode | undefined,
): Effect.Effect<RuntimeMode, OrchestratorMcpFailure> {
  const resolved = requested === undefined || requested === "inherit" ? parentMode : requested;
  return runtimeModeRank(resolved) > runtimeModeRank(parentMode)
    ? Effect.fail(
        failure(
          "runtime_mode_escalation_denied",
          `Child runtime mode ${resolved} is broader than parent mode ${parentMode}.`,
        ),
      )
    : Effect.succeed(resolved);
}

/**
 * Test Rig only offers Auto and Full access for new work. These are peers for
 * explicit requests, but never silently switch inherited Auto to Full access.
 */
export const resolveSpawnRuntimeMode = (
  parentMode: RuntimeMode,
  requested: OrchestratorMcpRuntimeMode | undefined,
  target?: ResolvedTarget,
): Effect.Effect<RuntimeMode, OrchestratorMcpFailure> =>
  Effect.gen(function* () {
    if (!isOfferedRuntimeMode(parentMode)) {
      return yield* failure(
        "capability_denied",
        `A thread in the ${parentMode} permission mode cannot start threads or scheduled tasks. Ask the user to switch it to Auto.`,
      );
    }
    const resolved = yield* resolveRuntimeMode(parentMode, requested);
    if (!isOfferedRuntimeMode(resolved)) {
      return yield* failure("invalid_request", "Test Rig starts work in Auto or Full access.");
    }
    const supported = target?.supportedRuntimeModes;
    if (supported === undefined || supported.length === 0 || supported.includes(resolved)) {
      return resolved;
    }
    if (
      (requested === undefined || requested === "inherit") &&
      resolved === "full-access" &&
      supported.includes("auto")
    ) {
      return "auto";
    }
    return yield* failure(
      "invalid_request",
      `Provider ${target?.modelSelection.instanceId} does not offer runtime mode ${resolved}. Test Rig starts work in Auto or Full access. Choose a compatible provider or explicitly request a supported mode.`,
    );
  });

export function resolveInteractionMode(
  parentMode: ProviderInteractionMode,
  requested: OrchestratorMcpInteractionMode | undefined,
): Effect.Effect<ProviderInteractionMode, OrchestratorMcpFailure> {
  const resolved = requested === undefined || requested === "inherit" ? parentMode : requested;
  return interactionModeRank(resolved) > interactionModeRank(parentMode)
    ? Effect.fail(
        failure(
          "interaction_mode_escalation_denied",
          `Child interaction mode ${resolved} is broader than parent mode ${parentMode}.`,
        ),
      )
    : Effect.succeed(resolved);
}

function stablePart(value: string): string {
  return encodeURIComponent(value);
}

function stableCommandId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
  readonly index?: number;
}): CommandId {
  return CommandId.make(
    [
      "command",
      "mcp",
      stablePart(input.scope.providerSessionId),
      stablePart(input.operation),
      stablePart(input.requestKey),
      ...(input.index === undefined ? [] : [String(input.index)]),
    ].join(":"),
  );
}

function stableThreadId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): ThreadId {
  return ThreadId.make(
    [
      "thread",
      "mcp",
      stablePart(input.scope.providerSessionId),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

const DELEGATED_TASK_THREAD_PREFIX = "thread:delegated-task:";

/** Agents paste delegated-task thread ids with their escapes undone; this is the escaped id. */
function suggestedThreadId(threadId: ThreadId): ThreadId | null {
  if (!threadId.startsWith(DELEGATED_TASK_THREAD_PREFIX)) return null;
  const rest = threadId.slice(DELEGATED_TASK_THREAD_PREFIX.length);
  let encoded: string;
  try {
    encoded = encodeURIComponent(rest);
  } catch {
    // Lone surrogates, which a JSON string can carry, do not encode.
    return null;
  }
  return encoded === rest ? null : ThreadId.make(`${DELEGATED_TASK_THREAD_PREFIX}${encoded}`);
}

function stableMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.providerSessionId),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function stableOperationMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly operation: string;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.providerSessionId),
      stablePart(input.operation),
      stablePart(input.requestKey),
    ].join(":"),
  );
}

function threadTitle(input: {
  readonly parentTitle: string;
  readonly prompt: string | undefined;
  readonly title: string | undefined;
  readonly index: number;
}): string {
  const detail = input.title?.trim() || input.prompt?.trim();
  if (!detail) return `${input.parentTitle} thread ${input.index + 1}`;
  return detail.length > 80 ? `${detail.slice(0, 77)}...` : detail;
}

function taskPrompt(input: OrchestratorMcpDelegateTaskInput): string {
  return input.role === undefined ||
    input.role === "general" ||
    SLASH_COMMAND_PATTERN.test(input.task.trimStart())
    ? input.task
    : `Act as the ${input.role} sub-agent for this task.\n\n${input.task}`;
}

const encodeQueueAction = Schema.encodeSync(Schema.fromJsonString(Schema.Json));

function queueSendNext(
  callerId: ThreadId,
  input: OrchestratorMcpThreadSendInput,
  result: ThreadManagementService.ThreadManagementSendResult,
): string | undefined {
  if (
    input.mode !== "queue" ||
    input.threadId === callerId ||
    input.freshContext ||
    input.outputSchema !== undefined
  ) {
    return undefined;
  }
  if (result.delivery === "started") {
    return "The thread was idle, so this started immediately. Omit mode on the next send unless it should wait for a later turn.";
  }
  // A retry can find a queued message that has since started or finished.
  if (result.delivery !== "queued" || result.run.status !== "queued") return undefined;
  const action = encodeQueueAction({
    action: "promote_to_steer",
    threadId: input.threadId,
    queuedRunId: result.run.id,
  });
  return `The current turn cannot see this queued message. If it needs the information now, call t3_queue with ${action}. Leave later work queued. Omit mode on the next send unless it should wait for a later turn.`;
}

function threadSettlement(
  thread: Pick<OrchestrationV2ThreadShell, "settledOverride" | "settledAt">,
): Pick<OrchestratorMcpThreadListItem, "settled" | "settledAt"> {
  const settled = thread.settledOverride === "settled";
  return {
    settled,
    settledAt: settled && thread.settledAt !== null ? DateTime.formatIso(thread.settledAt) : null,
  };
}

function threadSnooze(
  thread: Parameters<typeof isSnoozed>[0],
  nowMs: number,
): Pick<OrchestratorMcpThreadListItem, "snoozed" | "snoozedUntil"> {
  const snoozed = isSnoozed(thread, nowMs);
  return {
    snoozed,
    snoozedUntil:
      snoozed && thread.snoozedUntil != null ? DateTime.formatIso(thread.snoozedUntil) : null,
  };
}

/** A thread link agents can write in replies; chat shows it as a thread chip. */
export function threadLinkFor(
  scope: McpInvocationScope,
  threadId: ThreadId,
  title?: string,
): string {
  return formatThreadLink({ environmentId: scope.environmentId, threadId }, title);
}

function pullRequestUpdatedAtMs(
  link: NonNullable<OrchestrationV2ThreadShell["pullRequests"]>[number],
): number {
  const ms = Date.parse(link.snapshot?.updatedAt ?? link.linkedAt);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Up to 5 open pull requests, watched first, then most recently updated, with counts. */
function threadPullRequests(
  links: OrchestrationV2ThreadShell["pullRequests"],
): Pick<
  OrchestratorMcpThreadListItem,
  "pullRequests" | "pullRequestCount" | "openPullRequestCount"
> {
  const visible = visibleThreadPullRequests(links ?? []);
  const open = visible.filter(
    (link) => link.snapshot?.state !== "merged" && link.snapshot?.state !== "closed",
  );
  return {
    pullRequests: open
      .toSorted(
        (left, right) =>
          Number(right.watch !== undefined) - Number(left.watch !== undefined) ||
          pullRequestUpdatedAtMs(right) - pullRequestUpdatedAtMs(left),
      )
      .slice(0, THREAD_PULL_REQUEST_PREVIEW_LIMIT)
      .map((link): OrchestratorMcpThreadPullRequest => ({
        host: normalizeThreadPullRequestKey(link).host,
        repository: link.repository,
        number: link.number,
        url: link.url,
        source: link.source,
        state: link.snapshot?.state ?? null,
        watching: link.watch !== undefined,
        watchStartedAt: link.watch?.startedAt ?? null,
      })),
    pullRequestCount: visible.length,
    openPullRequestCount: open.length,
  };
}

// Provider-internal links (parentTaskId, providerInstanceId) stay out of agent results.
function threadBackgroundWork(
  thread: Pick<OrchestrationV2ThreadShell, "blockedOnThreadWait" | "pendingBackgroundTasks">,
): Required<Pick<OrchestratorMcpThreadListItem, "blockedOnThreadWait" | "pendingBackgroundTasks">> {
  return {
    blockedOnThreadWait: thread.blockedOnThreadWait === true,
    pendingBackgroundTasks: (thread.pendingBackgroundTasks ?? []).map((task) => ({
      taskId: task.taskId,
      ...(task.runId === undefined ? {} : { runId: task.runId }),
      ...(task.needsUserAction === undefined ? {} : { needsUserAction: task.needsUserAction }),
      kind: task.kind,
      ...(task.description === undefined ? {} : { description: task.description }),
      ...(task.awaited === undefined ? {} : { awaited: task.awaited }),
      ...(task.kind === "subagent" && task.childThreadId !== undefined
        ? { childThreadId: task.childThreadId }
        : {}),
    })),
  };
}

// Awaited background work keeps a thread live after its turn ends, as auto-settle and the sidebar treat it.
function threadStatus(
  activeStatus: OrchestratorMcpThreadListItem["status"] | null | undefined,
  settledStatus: OrchestratorMcpThreadListItem["status"],
  pendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"],
): OrchestratorMcpThreadListItem["status"] {
  if (activeStatus != null) return activeStatus;
  if (settledStatus === "failed") return settledStatus;
  return backgroundWorkHoldsCompletion(pendingBackgroundTasks ?? []) ? "waiting" : settledStatus;
}

function listedThreadStatus(shell: OrchestrationV2ThreadShell) {
  return threadStatus(shell.activityRunStatus, shell.status, shell.pendingBackgroundTasks);
}

function listItemFromShell(
  scope: McpInvocationScope,
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
): OrchestratorMcpThreadListItem {
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    link: threadLinkFor(scope, shell.id, shell.title),
    createdBy: shell.createdBy,
    creationSource: shell.creationSource,
    status: listedThreadStatus(shell),
    waitingForInput: shell.pendingRuntimeRequest != null,
    ...(isProviderNativeSubagentThread(shell) ? { readOnly: true } : {}),
    latestRunId: shell.latestRunId,
    providerInstanceId: shell.modelSelection.instanceId,
    model: shell.modelSelection.model,
    runtimeMode: shell.runtimeMode,
    interactionMode: shell.interactionMode,
    linkedPullRequest: shell.linkedPullRequest ?? null,
    ...threadPullRequests(shell.pullRequests),
    ...threadSettlement(shell),
    ...threadSnooze(shell, nowMs),
    pinned: shell.pinnedAt != null,
    ...(scope.threadGroups === true && shell.group ? { group: shell.group } : {}),
    ...threadBackgroundWork(shell),
    parentThreadId: shell.lineage.parentThreadId,
    relationshipToParent: shell.lineage.relationshipToParent,
    ...(shell.archivedAt == null ? {} : { archivedAt: DateTime.formatIso(shell.archivedAt) }),
    itemCount: shell.visibleItemCount,
    createdAt: DateTime.formatIso(shell.createdAt),
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
}

function threadDetail(
  scope: McpInvocationScope,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "runtimeRequests" | "providerTurns"
  >,
  runCount: number,
  itemCount: number,
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
): OrchestratorMcpThreadDetail {
  const pendingQuestionRequestIds = liveQuestionRequestIds(projection);
  const latest = ThreadManagementService.latestRun(projection);
  const active = ThreadManagementService.latestActiveRun(projection);
  return {
    threadId: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    link: threadLinkFor(scope, projection.thread.id, projection.thread.title),
    createdBy: projection.thread.createdBy,
    creationSource: projection.thread.creationSource,
    status: threadStatus(active?.status, latest?.status ?? "idle", shell.pendingBackgroundTasks),
    latestRunId: latest?.id ?? null,
    activeRunId: active?.id ?? null,
    providerInstanceId: projection.thread.modelSelection.instanceId,
    model: projection.thread.modelSelection.model,
    runtimeMode: projection.thread.runtimeMode,
    interactionMode: projection.thread.interactionMode,
    linkedPullRequest: projection.thread.linkedPullRequest ?? null,
    titleRegeneration:
      projection.thread.titleRegeneration === undefined ||
      projection.thread.titleRegeneration === null
        ? null
        : {
            requestId: projection.thread.titleRegeneration.requestId,
            startedAt: DateTime.formatIso(projection.thread.titleRegeneration.startedAt),
          },
    branch: projection.thread.branch,
    worktreePath: projection.thread.worktreePath,
    parentThreadId: projection.thread.lineage.parentThreadId,
    relationshipToParent: projection.thread.lineage.relationshipToParent,
    runCount,
    itemCount,
    pendingRequestCount: projection.runtimeRequests.filter(
      (request) => request.status === "pending",
    ).length,
    ...(pendingQuestionRequestIds.length > 0 ? { pendingQuestionRequestIds } : {}),
    ...(isProviderNativeSubagentThread(projection.thread) ? { readOnly: true } : {}),
    archived: projection.thread.archivedAt !== null,
    ...threadPullRequests(projection.thread.pullRequests),
    ...threadSettlement(projection.thread),
    ...threadSnooze(shell, nowMs),
    pinned: shell.pinnedAt != null,
    ...(scope.threadGroups === true && shell.group ? { group: shell.group } : {}),
    ...threadBackgroundWork(shell),
    createdAt: DateTime.formatIso(projection.thread.createdAt),
    updatedAt: DateTime.formatIso(projection.thread.updatedAt),
  };
}

function runExecutedModel(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns">,
  run: Pick<OrchestrationV2Run, "activeAttemptId"> | undefined,
): string | null {
  return run === undefined
    ? null
    : (latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.model ?? null);
}

function threadRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns">,
  run: OrchestrationV2Run,
): OrchestratorMcpThreadRun {
  return {
    runId: run.id,
    ordinal: run.ordinal,
    status: run.status,
    providerInstanceId: run.modelSelection.instanceId,
    model: run.modelSelection.model,
    executedModel: runExecutedModel(projection, run),
    requestedAt: DateTime.formatIso(run.requestedAt),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
  };
}

const make = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const projects = yield* ProjectService.ProjectService;
  const providerAdapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const secretRequests = yield* SecretRequests.SecretRequests;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("orchestration")
      ? Effect.void
      : Effect.fail(
          failure(
            "capability_denied",
            "This MCP credential does not grant orchestration capabilities.",
          ),
        );

  const loadProjection = (threadId: ThreadId) =>
    threadManagement
      .getThreadRecords(
        threadId,
        [
          "runs",
          "messages",
          "subagents",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "contextTransfers",
          "turnItems",
        ],
        { turnItemTypes: [], messageRoles: ["user"] },
      )
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to read thread ${threadId}: ${errorMessage(error)}`,
          ),
        ),
        Effect.flatMap((projection) =>
          projection.thread.deletedAt != null
            ? Effect.fail(failure("thread_not_found", "The conversation was deleted."))
            : Effect.succeed(projection),
        ),
      );

  const idleParent = (parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">) =>
    parent.thread.deletedAt == null &&
    parent.thread.archivedAt == null &&
    ThreadManagementService.latestActiveRun(parent) === undefined;

  const loadActingParent = (scope: McpInvocationScope) =>
    loadAfterPendingWake(scope, loadProjection(scope.threadId), idleParent);

  /**
   * Names a live thread on a miss when the id looks mistyped. The id is never rewritten,
   * so checks keyed on it still hold.
   */
  const threadNotFound = (threadId: ThreadId, message: string) =>
    Effect.gen(function* () {
      const suggested = suggestedThreadId(threadId);
      const shell =
        suggested === null
          ? null
          : yield* threadManagement
              .getThreadShell(suggested)
              .pipe(Effect.orElseSucceed(() => null));
      const hint =
        suggested === null || shell === null || shell.deletedAt !== null
          ? ""
          : ` Did you mean \`${suggested}\`?`;
      return yield* failure("thread_not_found", `${message}${hint}`);
    });

  /** Any thread on this server, in whichever project it is. */
  const loadThreadShell = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* threadManagement
        .getThreadShell(threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      if (shell === null || shell.deletedAt !== null) {
        return yield* threadNotFound(threadId, `Thread ${threadId} was not found.`);
      }
      return shell;
    });

  const loadProjectThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* loadThreadShell(threadId);
      return yield* threadManagement
        .getProjectThreadRecords({ projectId: shell.projectId, threadId }, [])
        .pipe(Effect.mapError(threadManagementFailure));
    });

  // Threads in every project are in reach, as the user's own thread list is.
  const loadScopedThread = (scope: McpInvocationScope, threadId: ThreadId) =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      // Control calls need the active caller and the target identity, not either transcript.
      const parent = yield* loadAfterPendingWake(
        scope,
        threadManagement
          .getThreadRecords(scope.threadId, ["runs"], {
            runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
          })
          .pipe(Effect.mapError(threadManagementFailure)),
        idleParent,
      );
      if (parent.thread.deletedAt != null)
        return yield* failure("thread_not_found", "The conversation was deleted.");
      const target = threadId === scope.threadId ? parent : yield* loadProjectThread(threadId);
      return { parent, target } as const;
    });

  /** The caller still owns a live turn in its thread, so it may act outside its own project. */
  const assertLiveCaller = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  ) =>
    Effect.gen(function* () {
      const callerRun = ThreadManagementService.latestActiveRun(parent);
      const liveCaller =
        callerRun === undefined && parent.thread.archivedAt === null
          ? isLiveCallerShell(
              yield* threadManagement
                .getThreadShell(parent.thread.id)
                .pipe(Effect.mapError(threadManagementFailure)),
              scope.providerInstanceId,
            )
          : parent.thread.archivedAt === null &&
            callerRun?.providerInstanceId === scope.providerInstanceId;
      if (!liveCaller) {
        return yield* failure(
          "parent_not_active",
          "The calling provider no longer owns an active thread run.",
        );
      }
    });

  const assertLiveCallerForOtherProject = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
    projectId: ProjectId,
  ) => (projectId === parent.thread.projectId ? Effect.void : assertLiveCaller(scope, parent));

  const loadWritableThread = (scope: McpInvocationScope, threadId: ThreadId) =>
    Effect.gen(function* () {
      const { parent, target } = yield* loadScopedThread(scope, threadId);
      if (parent.thread.deletedAt !== null) {
        return yield* failure("thread_not_found", "The calling thread was not found.");
      }
      yield* assertLiveCaller(scope, parent);
      yield* resolveRuntimeMode(parent.thread.runtimeMode, target.thread.runtimeMode);
      yield* resolveInteractionMode(parent.thread.interactionMode, target.thread.interactionMode);

      return { parent, target } as const;
    });

  /** Stop and task cancellation affect the entire local, app-owned subtree. Check
   * it before stopping any thread, including children with a published result. */
  const assertStoppable = Effect.fn("OrchestratorMcpService.assertStoppable")(function* (
    caller: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode">,
    root: ThreadId,
  ) {
    const pending = new Set([root]);
    for (const id of pending) {
      const shell = yield* threadManagement
        .getThreadShell(id)
        .pipe(Effect.mapError(threadManagementFailure));
      if (shell !== null && shell.deletedAt === null) {
        yield* resolveRuntimeMode(caller.runtimeMode, shell.runtimeMode);
        yield* resolveInteractionMode(caller.interactionMode, shell.interactionMode);
      }
      const children = yield* threadManagement
        .listAppOwnedChildThreadIds(id)
        .pipe(Effect.mapError(threadManagementFailure));
      for (const child of children) pending.add(child);
    }
  });

  const loadHistoryCaller = Effect.fn("OrchestratorMcpService.loadHistoryCaller")(function* (
    scope: McpInvocationScope,
  ) {
    yield* requireCapability(scope);
    const parent = yield* threadManagement
      .getThreadRecords(scope.threadId, [])
      .pipe(Effect.mapError(threadManagementFailure));
    if (parent.thread.deletedAt != null)
      return yield* failure("thread_not_found", "The conversation was deleted.");
    return parent;
  });

  const loadReadableThread = Effect.fn("OrchestratorMcpService.loadReadableThread")(function* (
    scope: McpInvocationScope,
    threadId: ThreadId,
    runLimit: number,
  ) {
    const caller = yield* loadHistoryCaller(scope);
    const shell = yield* loadThreadShell(threadId);
    const input = { projectId: shell.projectId, threadId };
    const directChild =
      shell.lineage.parentThreadId === caller.thread.id &&
      shell.lineage.relationshipToParent === "subagent";
    // Acknowledgment of a direct child's result can refer to any previous run.
    if (directChild) {
      const target = yield* threadManagement
        .getProjectThreadRecords(
          input,
          ["runs", "providerTurns", "runtimeRequests", "contextTransfers"],
          {
            runtimeRequestStatuses: ["pending"],
          },
        )
        .pipe(Effect.mapError(threadManagementFailure));
      return { directChild, target, shell, runCount: target.runs.length } as const;
    }
    const [records, runCount] = yield* Effect.all([
      threadManagement.getProjectThreadRecords(input, ["runs", "runtimeRequests"], {
        latestRunLimit: Math.max(1, runLimit),
        runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
        runtimeRequestStatuses: ["pending"],
      }),
      threadManagement.getRunCount(threadId),
    ]).pipe(Effect.mapError(threadManagementFailure));
    const attemptIds = records.runs.flatMap((run) =>
      run.activeAttemptId === null ? [] : [run.activeAttemptId],
    );
    const providerTurns =
      attemptIds.length === 0
        ? []
        : (yield* threadManagement
            .getProjectThreadRecords(input, ["providerTurns"], {
              providerTurnAttemptIds: attemptIds,
            })
            .pipe(Effect.mapError(threadManagementFailure))).providerTurns;
    const target = { ...records, providerTurns, contextTransfers: [] };
    return { directChild, target, shell, runCount } as const;
  });

  const loadProviders = providerRegistry.getProviders;

  /**
   * Instance ids the adapter registry resolves — the same lookup a
   * `delegated_task.request` performs when it runs. Capability reporting and
   * target resolution must not advertise a set narrower (or wider) than what
   * dispatch can actually serve.
   */
  const loadOrchestrationCapableInstanceIds = () =>
    providerAdapters.list().pipe(Effect.map((instanceIds) => new Set(instanceIds)));

  /**
   * Provider snapshots only re-probe while a client is in the foreground, so an
   * unattended agent can see a provider as unavailable after it was fixed.
   * Re-probe the requested instance once before refusing it.
   */
  const resolveTargetRechecking = (input: Parameters<typeof resolveTarget>[0]) => {
    const instanceId =
      input.target?.providerInstanceId ??
      (input.target?.driverKind === undefined
        ? input.parent.thread.modelSelection.instanceId
        : undefined);
    const resolved = resolveTarget(input);
    if (
      instanceId === undefined ||
      input.providers.find((provider) => provider.instanceId === instanceId)?.enabled !== true
    )
      return resolved;
    return resolved.pipe(
      Effect.catchIf(
        (error) => error.code === "provider_unavailable",
        (error) =>
          Effect.gen(function* () {
            if (!(yield* loadOrchestrationCapableInstanceIds()).has(instanceId))
              return yield* Effect.fail(error);
            const providers = yield* providerRegistry.refreshInstance(instanceId);
            return yield* resolveTarget({ ...input, providers });
          }),
      ),
    );
  };

  const resolveTarget = (input: {
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly modelPreferences?: Effect.Effect<LocalModelPreferences>;
  }): Effect.Effect<ResolvedTarget, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      const requestedInstanceId = input.target?.providerInstanceId;
      const requestedDriver = input.target?.driverKind;
      const orchestrationCapableInstanceIds = yield* loadOrchestrationCapableInstanceIds();
      let instanceId = requestedInstanceId;

      if (instanceId === undefined && requestedDriver !== undefined) {
        const candidates = input.providers.filter(
          (provider) =>
            provider.driver === requestedDriver &&
            orchestrationCapableInstanceIds.has(provider.instanceId),
        );
        if (candidates.length === 0) {
          return yield* failure(
            "provider_unavailable",
            `No V2 provider adapter is registered for driver ${requestedDriver}.`,
          );
        }
        // Inherit the parent's instance only when it can actually serve the
        // child; an unavailable parent yields to a healthy instance of the
        // requested driver rather than failing the delegation.
        const inheritedCandidate = candidates.find(
          (candidate) =>
            candidate.instanceId === input.parent.thread.modelSelection.instanceId &&
            providerConstraints(candidate, true).length === 0,
        );
        const availableCandidate = candidates.find(
          (candidate) => providerConstraints(candidate, true).length === 0,
        );
        instanceId = inheritedCandidate?.instanceId ?? availableCandidate?.instanceId;
        if (instanceId === undefined) {
          return yield* failure(
            "provider_unavailable",
            `No available V2 provider instance for driver ${requestedDriver}.`,
          );
        }
      }
      instanceId ??= input.parent.thread.modelSelection.instanceId;

      const provider = input.providers.find((candidate) => candidate.instanceId === instanceId);
      if (provider === undefined) {
        return yield* failure(
          "provider_unavailable",
          `Provider instance ${instanceId} is not registered.`,
        );
      }
      if (requestedDriver !== undefined && provider.driver !== requestedDriver) {
        return yield* failure(
          "invalid_request",
          `Provider instance ${instanceId} uses driver ${provider.driver}, not ${requestedDriver}.`,
        );
      }
      const constraints = providerConstraints(
        provider,
        orchestrationCapableInstanceIds.has(provider.instanceId),
      );
      if (constraints.length > 0) {
        return yield* failure(
          "provider_unavailable",
          `Provider ${instanceId} cannot run a child task: ${constraints.join(" ")}`,
        );
      }

      const inheritedSelection = input.parent.thread.modelSelection;
      const model =
        input.target?.model ??
        (instanceId === inheritedSelection.instanceId
          ? inheritedSelection.model
          : localModels(
              provider,
              yield* input.modelPreferences ?? providerRegistry.getModelPreferences,
            ).preferred?.slug);
      if (model === undefined) {
        return yield* failure(
          "model_unavailable",
          `Provider ${instanceId} has no visible model for inheritance. Specify a model explicitly.`,
        );
      }

      const selected: ModelSelection =
        input.target?.model !== undefined || input.target?.options !== undefined
          ? yield* explicitModelSelection(provider, {
              instanceId,
              model,
              ...(input.target?.options === undefined ? {} : { options: input.target.options }),
            })
          : { instanceId, model };
      const options =
        selected.options ??
        (instanceId === inheritedSelection.instanceId && model === inheritedSelection.model
          ? inheritedOptions(inheritedSelection, provider)
          : undefined);
      return {
        supportedRuntimeModes: provider.supportedRuntimeModes,
        modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
      };
    });

  const requestKey = (clientRequestId: string | undefined): Effect.Effect<string> =>
    clientRequestId === undefined
      ? crypto.uuidV4().pipe(Effect.orDie)
      : Effect.succeed(clientRequestId);

  const taskNotFound = Effect.fn("OrchestratorMcpService.taskNotFound")(function* (
    scope: McpInvocationScope,
    taskId: NodeId,
  ): Effect.fn.Return<never, OrchestratorMcpFailure> {
    const owner = yield* threadManagement
      .findAppOwnedTaskThreadId(taskId)
      .pipe(Effect.mapError(threadManagementFailure));
    if (owner !== null && owner !== scope.threadId) {
      return yield* failure(
        "task_not_found",
        `Delegated task ${taskId} belongs to thread ${owner}. Only the thread that delegated it can check or cancel it.`,
      );
    }
    const { subagents } = yield* threadManagement
      .getThreadRecords(scope.threadId, ["subagents"])
      .pipe(Effect.mapError(threadManagementFailure));
    const open = subagents.filter(
      (task) =>
        task.origin === "app_owned" &&
        task.childThreadId !== null &&
        isOrchestrationV2WorkActive(task.status),
    );
    const listed = open
      .slice(0, 10)
      .map((task) => (task.title ? `${task.id} (${task.title})` : task.id));
    const hint =
      listed.length === 0
        ? "This thread has no open delegated tasks."
        : `Open tasks include ${listed.join(", ")}.`;
    return yield* failure(
      "task_not_found",
      `No delegated task with id ${taskId} exists on thread ${scope.threadId}. ${hint}`,
    );
  });

  const readTask = (
    scope: McpInvocationScope,
    taskId: NodeId,
    waitTimedOut = false,
    acknowledgeTerminal = false,
    acknowledgementOperation = "task-status-acknowledge",
  ): Effect.Effect<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      const parentProjection = yield* threadManagement
        .getThreadRecords(scope.threadId, ["runs", "subagents", "contextTransfers"], {
          subagentIds: [taskId],
        })
        .pipe(Effect.mapError(threadManagementFailure));
      if (parentProjection.thread.deletedAt != null)
        return yield* failure("thread_not_found", "The conversation was deleted.");
      const task = parentProjection.subagents.find(
        (candidate) =>
          candidate.id === taskId &&
          candidate.origin === "app_owned" &&
          candidate.threadId === scope.threadId,
      );
      if (task === undefined || task.childThreadId === null) {
        return yield* taskNotFound(scope, taskId);
      }
      const childControls = yield* threadManagement
        .getThreadRecords(
          task.childThreadId,
          [
            "runs",
            "messages",
            "contextTransfers",
            "subagents",
            "providerThreads",
            "providerTurns",
            "runtimeRequests",
            "nodes",
          ],
          { messageRoles: ["user"] },
        )
        .pipe(Effect.mapError(threadManagementFailure));
      const childRun = delegatedTaskRun(childControls, task);
      const progress = delegatedTaskProgressForTask(childControls, task.id, {
        unsettled: task.result === null,
      });
      const taskResultRun =
        childRun?.delegatedTaskId === task.id
          ? delegatedTaskResultRun(
              delegatedTaskRuns(childControls, task.id),
              task.cancelledRunId === undefined ? childControls.messages : [],
            )
          : progress.resultRun;
      const cancelled =
        task.cancelledRunId !== undefined && task.cancelledRunId === taskResultRun?.id;
      const taskWorkState =
        cancelled && (progress.onlyAwaitsUserRun || taskResultRun?.status === "cancelled")
          ? "result_available"
          : progress.state;
      const heldForRestart =
        !cancelled &&
        task.result === null &&
        taskWorkState === "result_available" &&
        (yield* threadManagement
          .delegatedTaskResultPending(task.childThreadId, childRun?.delegatedTaskId)
          .pipe(Effect.mapError(threadManagementFailure)));
      const terminalRun = latestTerminalResultRun(
        childControls,
        childRun,
        heldForRestart ? taskResultRun : undefined,
      );
      const workState =
        task.result !== null ? "result_available" : heldForRestart ? "working" : taskWorkState;
      const status =
        task.result !== null
          ? taskStatusForRun(
              task.status === "completed" ||
                task.status === "failed" ||
                task.status === "cancelled" ||
                task.status === "interrupted"
                ? { status: task.status }
                : childRun,
            )
          : workState === "result_available"
            ? cancelled && taskResultRun?.status === "completed"
              ? "interrupted"
              : taskStatusForRun(taskResultRun ?? childRun)
            : taskStatusForRun(taskResultRun ?? childRun) === "queued" ||
                taskStatusForRun(taskResultRun ?? childRun) === "starting"
              ? taskStatusForRun(taskResultRun ?? childRun)
              : "running";
      // Fetch assistant transcript records only when deriving an unstored result or a distinct follow-up summary.
      const summaryRun =
        task.result === null && isTerminalTaskStatus(status) ? taskResultRun : undefined;
      const latestSummaryRun =
        canExposeTaskRunResult(terminalRun) &&
        terminalRun.id !== childRun?.id &&
        terminalRun.id !== summaryRun?.id
          ? terminalRun
          : undefined;
      const runsNeedingText = [summaryRun, latestSummaryRun].filter(
        (run): run is OrchestrationV2Run => run !== undefined,
      );
      // Only the task's own result looks back for its report, and only among its own runs.
      const reportRuns =
        task.result === null &&
        taskResultRun !== undefined &&
        runsNeedingText.some((run) => run.id === taskResultRun.id)
          ? delegatedTaskReportRuns(childControls, taskResultRun)
          : [];
      const resultRunIds = [...new Set([...runsNeedingText, ...reportRuns].map((run) => run.id))];
      const resultRecords =
        resultRunIds.length === 0
          ? { messages: [], turnItems: [] }
          : yield* threadManagement
              .getThreadRecords(task.childThreadId, ["messages", "turnItems"], {
                messageRoles: ["assistant"],
                messageRunIds: resultRunIds,
                turnItemRunIds: resultRunIds,
                turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
              })
              .pipe(Effect.mapError(threadManagementFailure));
      const resultText = (run: OrchestrationV2Run) =>
        subagentResultForRun(
          {
            providerTurns: childControls.providerTurns,
            messages: [...childControls.messages, ...resultRecords.messages],
            turnItems: resultRecords.turnItems,
            runs: run.id === taskResultRun?.id ? reportRuns : [],
          },
          run,
        ).text;
      const derivedResult =
        summaryRun === undefined
          ? task.result
          : resultText(
              cancelled && status === "interrupted"
                ? { ...summaryRun, status: "interrupted" }
                : summaryRun,
            );
      const latestTerminalSummary =
        latestSummaryRun === undefined ? null : resultText(latestSummaryRun);
      const resultTransfers = parentProjection.contextTransfers.filter(
        (transfer) =>
          transfer.type === "subagent_result" &&
          transfer.sourceThreadId === task.childThreadId &&
          transfer.targetThreadId === scope.threadId,
      );
      const resultTransferForRun = (run: OrchestrationV2Run | undefined) =>
        !canExposeTaskRunResult(run)
          ? null
          : (resultTransfers.find((transfer) => transfer.sourcePoint.runId === run.id) ??
            (run.id === childRun?.id
              ? resultTransfers.find((transfer) => transfer.sourcePoint.runId === undefined)
              : undefined) ??
            null);
      const resultTransfer = taskResultTransfer(parentProjection, childControls, task) ?? null;
      const terminalStatus = terminalRun === undefined ? null : taskStatusForRun(terminalRun);
      const activeChildRun = ThreadManagementService.latestActiveRun(childControls);
      const taskOwnsActiveRun =
        activeChildRun !== undefined &&
        (activeChildRun.delegatedTaskId === task.id ||
          (activeChildRun.delegatedTaskId === undefined &&
            childRun?.delegatedTaskId === undefined));
      const pendingQuestions =
        !isTerminalTaskStatus(status) && taskOwnsActiveRun
          ? childControls.runtimeRequests.filter(
              (request) =>
                request.kind === "user_input" &&
                request.status === "pending" &&
                request.responseCapability.type === "live",
            )
          : [];
      const recoveredQuestion =
        heldForRestart &&
        taskResultRun?.status === "cancelled" &&
        childControls.runtimeRequests.some((request) => request.status === "pending") &&
        (yield* threadManagement
          .recoveredQuestionPending(
            task.childThreadId,
            taskResultRun,
            childControls.runtimeRequests,
          )
          .pipe(Effect.mapError(threadManagementFailure)));
      const hasPendingQuestion =
        recoveredQuestion ||
        pendingQuestions.some((request) =>
          childControls.nodes.some(
            (node) => node.id === request.nodeId && node.runId === activeChildRun?.id,
          ),
        );
      // The run whose model and options describe the task's work so far.
      const executionRun =
        task.result === null
          ? (taskResultRun ?? childRun)
          : (childControls.runs.find((run) => run.id === resultTransfer?.sourcePoint.runId) ??
            childRun);
      const modelSelection = executionRun?.modelSelection;
      const result = {
        taskId: task.id,
        childThreadId: task.childThreadId,
        link: threadLinkFor(scope, task.childThreadId, childControls.thread.title),
        childRunId: childRun?.id ?? null,
        childNodeId: task.id,
        status,
        workState,
        hasPendingChildRuns: hasPendingChildRuns(childControls, childRun),
        providerInstanceId: modelSelection?.instanceId ?? task.providerInstanceId,
        runtimeMode: childControls.thread.runtimeMode,
        interactionMode: childControls.thread.interactionMode,
        model: modelSelection?.model ?? task.model,
        executedModel: runExecutedModel(childControls, executionRun),
        options: modelSelection?.options ?? [],
        summary: derivedResult,
        resultContextTransferId: resultTransfer?.id ?? null,
        latestTerminalRunId: terminalRun?.id ?? null,
        latestTerminalStatus:
          terminalStatus !== null && isTerminalTaskStatus(terminalStatus) ? terminalStatus : null,
        latestTerminalSummary:
          latestTerminalSummary === derivedResult ? null : latestTerminalSummary,
        latestTerminalResultContextTransferId:
          resultTransferForRun(terminalRun)?.id === resultTransfer?.id
            ? null
            : (resultTransferForRun(terminalRun)?.id ?? null),
        hasPendingQuestion,
        pendingApproval:
          isTerminalTaskStatus(status) || task.completionDelivery?.state === "disposed"
            ? null
            : pendingTaskApproval(childControls, task.id, childRun),
        waitTimedOut,
      } satisfies OrchestratorMcpDelegateTaskResult;
      // A running task wakes this thread when it ends, so the agent need not wait on it.
      const response: OrchestratorMcpDelegateTaskResult =
        endsTaskWait(result) || task.completionDelivery?.state === "disposed"
          ? result
          : { ...result, next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT };
      if (
        acknowledgeTerminal &&
        isTerminalTaskStatus(status) &&
        task.completionDelivery?.state !== "acknowledged" &&
        task.completionDelivery?.state !== "disposed"
      ) {
        const observingRun = ThreadManagementService.latestActiveRun(parentProjection);
        const acknowledgementRequestKey = yield* requestKey(undefined);
        yield* threadManagement
          .dispatch({
            type: "delegated_task.completion-delivery.acknowledge",
            commandId: stableCommandId({
              scope,
              requestKey: acknowledgementRequestKey,
              operation: acknowledgementOperation,
            }),
            parentThreadId: scope.threadId,
            taskId,
            observedByRunId:
              observingRun?.providerInstanceId === scope.providerInstanceId
                ? observingRun.id
                : null,
          })
          .pipe(
            Effect.mapError((error) =>
              failure(
                "orchestration_error",
                `Unable to acknowledge delegated task ${taskId}: ${errorMessage(error)}`,
              ),
            ),
          );
      }
      return response;
    });

  // Re-read the task only when an event on the parent or child thread can
  // change its status, instead of polling the projections every 50 ms.
  const waitForTask = (scope: McpInvocationScope, taskId: NodeId, timeoutMs: number) =>
    Effect.gen(function* () {
      const streamError = (error: unknown) =>
        failure(
          "orchestration_error",
          `Unable to watch delegated task ${taskId}: ${errorMessage(error)}`,
        );
      // Sequences are global, so one cursor taken before the first read
      // replays anything either thread records after it.
      const afterSequence = yield* threadManagement
        .getThreadEventSequence(scope.threadId)
        .pipe(Effect.mapError(streamError));
      const initial = yield* readTask(scope, taskId, false, true);
      if (endsTaskWait(initial)) return Option.some(initial);
      // One stream per event type, so transcript events never fill a buffer.
      return yield* Stream.mergeAll(
        TASK_WAKE_EVENTS.map(({ thread, eventType }) =>
          threadManagement
            .streamStoredEventsFrom({
              threadId: thread === "parent" ? scope.threadId : initial.childThreadId,
              afterSequence,
              eventType,
            })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  thread === "child" ||
                  event.type !== "subagent.updated" ||
                  event.payload.id === taskId,
              ),
            ),
        ),
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapError(streamError),
        Stream.mapEffect((stored) =>
          stored.event.type === "thread.deleted"
            ? Effect.fail(failure("thread_not_found", "The conversation was deleted."))
            : readTask(scope, taskId, false, true),
        ),
        Stream.filter(endsTaskWait),
        Stream.runHead,
      );
    }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)), Effect.map(Option.flatten));

  /**
   * Blocks for `mode=wait`. A wait that ends without a terminal result, including an
   * interrupted tools/call, upgrades the wake so a later result still reaches the parent.
   */
  const awaitTask = Effect.fn("OrchestratorMcpService.awaitTask")(function* (
    scope: McpInvocationScope,
    taskId: NodeId,
    wakePolicyRequestKey: string,
    requestedTimeoutMs: number | undefined,
    restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R> = (effect) =>
      effect,
  ): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
    const timeoutMs = Math.min(
      MAX_WAIT_TIMEOUT_MS,
      Math.max(1, requestedTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
    );
    const upgradeWake = threadManagement
      .dispatch({
        type: "delegated_task.wake-policy",
        commandId: stableCommandId({
          scope,
          requestKey: wakePolicyRequestKey,
          operation: "delegate-task-wake-policy",
        }),
        parentThreadId: scope.threadId,
        taskId,
        completionWake: "always",
      })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
            taskId,
            outcome:
              error._tag === "OrchestratorCommandPreviouslyRejectedError"
                ? "previously_rejected"
                : "dispatch_failed",
            error,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestrator-mcp.delegate-task.wake-policy-failed", {
            taskId,
            outcome: "defect",
            cause,
          }),
        ),
      );
    const delivered = (waited: Option.Option<OrchestratorMcpDelegateTaskResult>) =>
      Option.isSome(waited) && isTerminalTaskStatus(waited.value.status);
    // The finalizer runs uninterruptibly, and only the wait and the fallback read are
    // restored, so a cancel just before or after the wait still upgrades without the read
    // acknowledging a result the caller never receives.
    const waited = yield* restore(waitForTask(scope, taskId, timeoutMs)).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) && delivered(exit.value) ? Effect.void : upgradeWake,
      ),
    );
    if (Option.isSome(waited) && delivered(waited)) return waited.value;
    return yield* restore(readTask(scope, taskId, Option.isNone(waited), true));
  });

  /** The modes a task's runs execute at: its own, and its bound thread's while that thread exists. */
  const scheduledTaskRunModes = (task: ScheduledTask) =>
    Effect.gen(function* () {
      const modes: Array<{
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
      }> = [{ runtimeMode: task.runtimeMode, interactionMode: task.interactionMode }];
      if (task.threadId === null) return modes;
      const bound = yield* threadManagement
        .getThreadShell(task.threadId)
        .pipe(Effect.mapError(threadManagementFailure));
      return bound === null || bound.deletedAt !== null ? modes : [...modes, bound];
    });

  /**
   * A scheduled task the caller may change: tasks in every project are in reach, as threads are,
   * but only ones whose runs execute at modes no broader than the caller's own, so editing its
   * prompt cannot run work above the caller's limits.
   */
  const requireScheduledTaskWithinLimits = (
    task: ScheduledTask,
    limits: Pick<ScheduledTask, "runtimeMode" | "interactionMode">,
  ) =>
    Effect.gen(function* () {
      for (const modes of yield* scheduledTaskRunModes(task)) {
        yield* resolveRuntimeMode(limits.runtimeMode, modes.runtimeMode);
        yield* resolveInteractionMode(limits.interactionMode, modes.interactionMode);
      }
    });

  const findScheduledTask = (id: ScheduledTask["id"]) =>
    scheduledTasks
      .find(id)
      .pipe(
        Effect.mapError((error) =>
          failure("orchestration_error", `Could not load scheduled task: ${error.message}`),
        ),
      );

  const loadScheduledTask = (
    scheduledTaskId: ScheduledTask["id"],
    limits: Pick<ScheduledTask, "runtimeMode" | "interactionMode">,
  ): Effect.Effect<ScheduledTask, OrchestratorMcpFailure> =>
    Effect.gen(function* () {
      const task = yield* findScheduledTask(scheduledTaskId);
      if (task === null) {
        return yield* failure("task_not_found", `Scheduled task ${scheduledTaskId} was not found.`);
      }
      yield* requireScheduledTaskWithinLimits(task, limits);
      return task;
    });

  const requireProject = (projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      Effect.mapError(() => failure("orchestration_error", "Unable to read the project.")),
      Effect.flatMap((project) =>
        Option.isNone(project)
          ? Effect.fail(failure("invalid_request", `Project ${projectId} was not found.`))
          : Effect.succeed(project.value),
      ),
    );

  const refExists = (cwd: string, revision: string) =>
    gitDriver.resolveCommit({ cwd, revision }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  /** The project's default branch, as a bare name: launch fetches it from origin itself. */
  const resolveProjectBaseRef = (cwd: string, fallback: string) =>
    Effect.gen(function* () {
      const conventional = ["main", "master"];
      const remoteName = yield* gitDriver
        .resolvePrimaryRemoteName(cwd)
        .pipe(Effect.orElseSucceed(() => null));
      if (remoteName !== null) {
        const remoteDefault = yield* gitDriver
          .resolveDefaultBranchName(cwd, remoteName)
          .pipe(Effect.orElseSucceed(() => null));
        // Fetch does not update a recorded HEAD, so it can outlive the branch it names.
        for (const branch of remoteDefault === null
          ? conventional
          : [remoteDefault, ...conventional]) {
          if (yield* refExists(cwd, `refs/remotes/${remoteName}/${branch}`)) return branch;
        }
      }
      // Local-only repositories, or a remote with neither a usable HEAD nor a conventional branch.
      for (const branch of conventional) {
        if (yield* refExists(cwd, `refs/heads/${branch}`)) return branch;
      }
      return fallback;
    });

  /**
   * Bound runs post into the existing thread (the strategy is unused, keep root); unbound runs
   * launch a fresh worktree per run from the project's default branch.
   */
  const scheduledTaskWorkspaceStrategy = (boundToThread: boolean, projectId: ProjectId) =>
    Effect.gen(function* () {
      if (boundToThread) return { type: "root" } satisfies ScheduledTask["workspaceStrategy"];
      const { workspaceRoot } = yield* requireProject(projectId);
      return {
        type: "worktree",
        baseRef: yield* resolveProjectBaseRef(workspaceRoot, "main"),
        startFromOrigin: true,
      } satisfies ScheduledTask["workspaceStrategy"];
    });

  const createScheduledTask = (
    scope: McpInvocationScope,
    input: OrchestratorMcpSaveScheduledTaskInput & {
      readonly prompt: string;
      readonly schedule: NonNullable<OrchestratorMcpSaveScheduledTaskInput["schedule"]>;
    },
  ) =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      const parent = yield* loadActingParent(scope);
      const providers = yield* loadProviders;
      const modelSelection = parent.thread.modelSelection;
      const provider = providers.find(
        (candidate) => candidate.instanceId === modelSelection.instanceId,
      );
      const runtimeMode = yield* resolveSpawnRuntimeMode(parent.thread.runtimeMode, undefined, {
        modelSelection,
        supportedRuntimeModes: provider?.supportedRuntimeModes,
      });
      const projectId = input.projectId ?? parent.thread.projectId;
      const ownProject = projectId === parent.thread.projectId;
      if (!ownProject) yield* requireProject(projectId);
      yield* assertLiveCallerForOtherProject(scope, parent, projectId);
      // This thread lives in its own project, so a task for another project runs in new threads.
      const bindToCurrentThread = input.bindToCurrentThread ?? ownProject;
      if (bindToCurrentThread && !ownProject) {
        return yield* failure(
          "invalid_request",
          "A task for another project cannot post to this thread. Leave out `bindToCurrentThread`.",
        );
      }
      const derivedTitle = input.prompt.split("\n")[0]?.trim() ?? "";
      const title =
        input.title ?? (derivedTitle.length > 0 ? derivedTitle.slice(0, 80) : "Scheduled task");
      const upsertInput: ScheduledTaskUpsertInput = {
        title,
        prompt: input.prompt,
        enabled: input.enabled ?? true,
        schedule: input.schedule,
        projectId,
        threadId: bindToCurrentThread ? scope.threadId : null,
        threadMode: input.freshSession
          ? "fresh_session"
          : bindToCurrentThread
            ? "continue"
            : "new_thread",
        workspaceStrategy: yield* scheduledTaskWorkspaceStrategy(bindToCurrentThread, projectId),
        modelSelection: parent.thread.modelSelection,
        runtimeMode,
        interactionMode: parent.thread.interactionMode,
        createdBy: "agent",
        creationSource: "mcp",
        ...(input.sendMode === undefined ? {} : { sendMode: input.sendMode }),
        // Scope the idempotency key by provider session so two callers
        // reusing the same clientRequestId cannot collide on one task row.
        ...(input.clientRequestId === undefined
          ? {}
          : {
              commandId: stableCommandId({
                scope,
                requestKey: input.clientRequestId,
                operation: "schedule-task",
              }),
            }),
      };
      // A repeated key edits today's task. Re-check the current binding, even if the caller
      // originally created it at a lower permission level or in a different project.
      const replayed =
        upsertInput.commandId === undefined
          ? undefined
          : yield* findScheduledTask(
              ScheduledTaskService.scheduledTaskIdForCommand(upsertInput.commandId),
            );
      if (replayed != null) {
        yield* requireScheduledTaskWithinLimits(replayed, parent.thread);
        yield* assertLiveCallerForOtherProject(scope, parent, replayed.projectId);
      }
      const { task } = yield* scheduledTasks
        .upsert(upsertInput, replayed)
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not schedule task: ${error.message}`),
          ),
        );
      return scheduledTaskSummary(task);
    });

  const updateScheduledTask = (
    scope: McpInvocationScope,
    input: OrchestratorMcpSaveScheduledTaskInput & {
      readonly scheduledTaskId: ScheduledTask["id"];
    },
  ) =>
    Effect.gen(function* () {
      yield* requireCapability(scope);
      const parent = yield* loadActingParent(scope);
      const existing = yield* loadScheduledTask(input.scheduledTaskId, parent.thread);
      yield* assertLiveCallerForOtherProject(scope, parent, existing.projectId);
      if (input.projectId !== undefined && input.projectId !== existing.projectId) {
        return yield* failure(
          "invalid_request",
          "A scheduled task stays in its project. Create a new task for the other project.",
        );
      }
      if (input.bindToCurrentThread === true && existing.projectId !== parent.thread.projectId) {
        return yield* failure(
          "invalid_request",
          "This task belongs to another project, so it cannot post to this thread.",
        );
      }
      // A save keeps a bound thread unless the task goes back to new threads, so this pair
      // would leave runs in the old thread.
      if (
        input.bindToCurrentThread === false &&
        input.freshSession === true &&
        existing.threadId !== null
      ) {
        return yield* failure(
          "invalid_request",
          "To move this task to a new thread with fresh sessions, first unbind it with bindToCurrentThread: false, then set freshSession: true in a second call.",
        );
      }
      const threadId =
        input.bindToCurrentThread === undefined
          ? existing.threadId
          : input.bindToCurrentThread
            ? scope.threadId
            : null;
      // Reset the workspace only when the binding flips, so unbinding cannot leave runs in the shared checkout.
      const workspaceStrategy =
        (threadId === null) === (existing.threadId === null)
          ? existing.workspaceStrategy
          : yield* scheduledTaskWorkspaceStrategy(threadId !== null, existing.projectId);
      const upsertInput: ScheduledTaskUpsertInput = {
        id: existing.id,
        requireExisting: true,
        title: input.title ?? existing.title,
        prompt: input.prompt ?? existing.prompt,
        enabled: input.enabled ?? existing.enabled,
        schedule: input.schedule ?? existing.schedule,
        projectId: existing.projectId,
        threadId,
        threadMode:
          input.freshSession === undefined && input.bindToCurrentThread === undefined
            ? scheduledTaskThreadMode(existing)
            : (input.freshSession ??
                (input.bindToCurrentThread !== false &&
                  scheduledTaskThreadMode(existing) === "fresh_session"))
              ? "fresh_session"
              : threadId === null &&
                  (input.bindToCurrentThread === false ||
                    scheduledTaskThreadMode(existing) === "new_thread")
                ? "new_thread"
                : "continue",
        workspaceStrategy,
        ...(input.sendMode === undefined ? {} : { sendMode: input.sendMode }),
        modelSelection: existing.modelSelection,
        runtimeMode: existing.runtimeMode,
        interactionMode: existing.interactionMode,
        createdBy: existing.createdBy,
        creationSource: existing.creationSource,
      };
      const { task } = yield* scheduledTasks
        .upsert(upsertInput, existing)
        .pipe(
          Effect.mapError((error) =>
            failure("orchestration_error", `Could not update scheduled task: ${error.message}`),
          ),
        );
      return scheduledTaskSummary(task);
    });

  return OrchestratorMcpService.of({
    saveScheduledTask: (scope, input) => {
      if (input.scheduledTaskId !== undefined) {
        return updateScheduledTask(scope, { ...input, scheduledTaskId: input.scheduledTaskId });
      }
      const { prompt, schedule } = input;
      return prompt === undefined || schedule === undefined
        ? Effect.fail(
            failure(
              "invalid_request",
              "A new scheduled task needs `prompt` and `schedule`. Pass `scheduledTaskId` to update one.",
            ),
          )
        : createScheduledTask(scope, { ...input, prompt, schedule });
    },
    scheduleTask: (scope, input) => createScheduledTask(scope, input),
    listScheduledTasks: (scope, input = {}) =>
      Effect.gen(function* () {
        yield* requireCapability(scope);
        const parent = yield* loadProjection(scope.threadId);
        const { tasks } = yield* scheduledTasks
          .list()
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not list scheduled tasks: ${error.message}`),
            ),
          );
        const projectId = input.projectId ?? parent.thread.projectId;
        return {
          tasks: tasks
            .filter(
              (task) =>
                task.projectId === projectId &&
                (input.scheduledTaskId === undefined || task.id === input.scheduledTaskId),
            )
            .map((task) => {
              const summary = scheduledTaskSummary(task);
              if (input.scheduledTaskId !== undefined) return summary;
              const { prompt: _prompt, ...row } = summary;
              return row;
            }),
        };
      }),
    deleteScheduledTask: (scope, input) =>
      Effect.gen(function* () {
        yield* requireCapability(scope);
        const parent = yield* loadActingParent(scope);
        const existing = yield* loadScheduledTask(input.scheduledTaskId, parent.thread);
        yield* assertLiveCallerForOtherProject(scope, parent, existing.projectId);
        yield* scheduledTasks
          .delete({ id: existing.id })
          .pipe(
            Effect.mapError((error) =>
              failure("orchestration_error", `Could not delete scheduled task: ${error.message}`),
            ),
          );
        return { scheduledTaskId: existing.id, deleted: true };
      }),
    requestSecret: (scope, input) =>
      Effect.gen(function* () {
        // The card is shown in, and answered from, the caller's own thread.
        const { parent } = yield* loadWritableThread(scope, scope.threadId);
        const threadId = scope.threadId;
        const run = ThreadManagementService.latestActiveRun(parent);
        if (
          run === undefined ||
          run.rootNodeId === null ||
          run.providerInstanceId !== scope.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Asking for a secret requires an active run owned by this MCP provider session.",
          );
        }
        if (
          input.fields !== undefined &&
          (input.value !== undefined || input.delivery === "secretRef")
        ) {
          return yield* failure(
            "invalid_request",
            "Grouped inputs require file delivery. Omit value and secretRef.",
          );
        }
        const delivery = input.fields === undefined ? input.delivery : "file";
        // A secret the user already pasted needs no card: it goes straight to a file.
        if (input.value !== undefined) {
          if (input.delivery === "secretRef") {
            return yield* failure(
              "invalid_request",
              'A pasted `value` is saved as a file. Leave out `delivery: "secretRef"`.',
            );
          }
          const file = yield* secretRequests
            .savePasted({
              threadId,
              requestNamespace: scope.providerSessionId,
              requestKey: yield* requestKey(input.clientRequestId),
              value: input.value,
            })
            .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
          yield* Effect.annotateCurrentSpan({ "secret_request.status": "saved_pasted" });
          return { status: "saved" as const, file };
        }
        const runId = run.id;
        const nodeId = run.rootNodeId;
        const key = `${runId}:${nodeId}:${yield* requestKey(input.clientRequestId)}`;
        // A retry may find its card only in this thread and this run attempt.
        const turnItemId = TurnItemId.make(
          `turn-item:secret-request:${stablePart(threadId)}:${stablePart(key)}`,
        );
        const record = (secretStatus: "pending" | "cancelled") =>
          threadManagement
            .dispatch({
              type: "secret_request.record",
              commandId: stableCommandId({
                scope,
                requestKey: key,
                operation: `secret-${secretStatus}`,
              }),
              threadId: threadId,
              runId,
              nodeId,
              turnItemId,
              label: input.label,
              reason: input.reason,
              ...(input.url === undefined ? {} : { url: input.url }),
              ...(input.placeholder === undefined ? {} : { placeholder: input.placeholder }),
              ...(delivery === "file" ? { delivery: "file" as const } : {}),
              ...(input.fields === undefined ? {} : { fields: input.fields }),
              secretStatus,
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "orchestration_error",
                  `Could not record the secret request: ${errorMessage(error)}`,
                ),
              ),
            );
        // Only this call can hand the agent its ref, so the card must not
        // outlive it: a timeout, a failed wait or an aborted call closes it as
        // cancelled. If even that fails, the server still refuses an answer
        // once the run ends, and an unused value expires.
        const closeCard = record("cancelled").pipe(
          Effect.catch(() => Effect.logWarning("Could not close a secret request card")),
        );

        // The user answers the card (secrets.answerRequest), or it ends with
        // the run; poll it like a delegated task.
        const poll = Effect.gen(function* () {
          while (true) {
            const projection = yield* threadManagement
              .getThreadRecords(threadId, ["runs", "turnItems"], {
                turnItemTypes: ["secret_request", "run_interrupt_request"],
                messageRoles: [],
              })
              .pipe(
                Effect.mapError((error) =>
                  failure(
                    "orchestration_error",
                    `Unable to read the secret request: ${errorMessage(error)}`,
                  ),
                ),
              );
            const item = projection.turnItems.find((candidate) => candidate.id === turnItemId);
            const current = projection.runs.find((candidate) => candidate.id === runId);
            if (
              current === undefined ||
              current.rootNodeId !== nodeId ||
              current.providerInstanceId !== scope.providerInstanceId ||
              ThreadManagementService.isTerminalRunStatus(current.status) ||
              projection.thread.archivedAt != null ||
              projection.thread.deletedAt != null ||
              projection.turnItems.some(
                (row) => row.type === "run_interrupt_request" && row.runId === runId,
              )
            ) {
              yield* record("cancelled");
              return "cancelled" as const;
            }
            if (item?.type === "secret_request" && item.secretStatus !== "pending") {
              return item.secretStatus === "cancelled"
                ? ("cancelled_in_run" as const)
                : item.secretStatus;
            }
            yield* Effect.sleep(Duration.millis(500));
          }
        }).pipe(
          Effect.timeoutOption(
            Duration.millis(
              Math.min(
                input.timeoutMs ?? DEFAULT_SECRET_REQUEST_TIMEOUT_MS,
                MAX_SECRET_REQUEST_TIMEOUT_MS,
              ),
            ),
          ),
        );
        // Register cleanup before the pending card becomes visible.
        const answered = yield* Effect.acquireUseRelease(
          record("pending"),
          () => poll,
          (_receipt, exit) =>
            Exit.isSuccess(exit) && Option.isSome(exit.value) ? Effect.void : closeCard,
        );
        // Give a manual steer time to reach the active turn before its tool
        // returns. Some providers cannot accept the steer until the tool exits.
        if (Option.isSome(answered) && answered.value === "cancelled_in_run") {
          yield* threadManagement
            .awaitActiveSteerDelivery(threadId)
            .pipe(Effect.timeoutOption(Duration.millis(SECRET_REQUEST_STEER_DELIVERY_WAIT_MS)));
        }
        // An answer that raced the timeout still wins: the card is answered once.
        const status = Option.isSome(answered)
          ? answered.value === "cancelled_in_run"
            ? ("cancelled" as const)
            : answered.value
          : yield* threadManagement
              .getThreadRecords(threadId, ["turnItems"], {
                turnItemTypes: ["secret_request"],
                messageRoles: [],
              })
              .pipe(
                Effect.map((records) => {
                  const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
                  return item?.type === "secret_request" &&
                    (item.secretStatus === "saved" || item.secretStatus === "declined")
                    ? item.secretStatus
                    : ("timed_out" as const);
                }),
                Effect.orElseSucceed(() => "timed_out" as const),
              );
        yield* Effect.annotateCurrentSpan({ "secret_request.status": status });
        if (status !== "saved") return { status, note: SECRET_REQUEST_UNSAVED_NOTE[status] };
        if (input.fields !== undefined) {
          const files = yield* secretRequests
            .saveToFiles({ threadId, turnItemId })
            .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
          return { status, files };
        }
        if (delivery === "file") {
          const file = yield* secretRequests
            .saveToFile({ threadId, turnItemId })
            .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
          return { status, file };
        }
        // Saved means the value was stored before the card said so; a missing
        // value is a storage fault, not an answer the agent can act on.
        const secretRef = yield* secretRequests.savedRef({ threadId: threadId, turnItemId });
        if (Option.isNone(secretRef)) {
          return yield* failure(
            "orchestration_error",
            "The user saved the secret, but it could not be read. Ask again with a new clientRequestId.",
          );
        }
        return { status, secretRef: secretRef.value };
      }).pipe(Effect.withSpan("OrchestratorMcpService.requestSecret")),

    capabilities: (scope, input = {}) =>
      Effect.gen(function* () {
        yield* requireCapability(scope);
        const parent = yield* loadProjection(scope.threadId);
        const orchestrationCapableInstanceIds = yield* loadOrchestrationCapableInstanceIds();
        let providers = yield* loadProviders;
        if (input.refresh === true) {
          yield* Effect.forEach(
            providers.filter(
              (provider) =>
                provider.enabled &&
                orchestrationCapableInstanceIds.has(provider.instanceId) &&
                (provider.driver === "codex" ||
                  provider.driver === "claudeAgent" ||
                  provider.driver === "githubCopilot"),
            ),
            (provider) => providerRegistry.refreshInstance(provider.instanceId),
            { concurrency: 2, discard: true },
          );
          providers = yield* loadProviders;
        }
        const preferences = yield* providerRegistry.getModelPreferences;
        const inherited = parent.thread.modelSelection;
        const searchTerms = input.search?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
        return {
          parentThreadId: scope.threadId,
          inheritedProviderInstanceId: inherited.instanceId,
          inheritedModel: inherited.model,
          inheritedOptions:
            knownOptions(
              inherited.options,
              providers
                .find((provider) => provider.instanceId === inherited.instanceId)
                ?.models.find((model) => model.slug === inherited.model)?.capabilities
                ?.optionDescriptors,
            ) ?? [],
          runtimeMode: parent.thread.runtimeMode,
          interactionMode: parent.thread.interactionMode,
          providers: providers.map((provider) => {
            const constraints = providerConstraints(
              provider,
              orchestrationCapableInstanceIds.has(provider.instanceId),
            );
            const { visible, favorites } = localModels(provider, preferences);
            const { listed, omitted } = listCapabilityModels({
              provider,
              visible,
              searchTerms,
              isPinned: (model) =>
                model.isCustom ||
                favorites.has(model.slug) ||
                (inherited.instanceId === provider.instanceId && inherited.model === model.slug),
            });
            return {
              providerInstanceId: provider.instanceId,
              driverKind: provider.driver,
              displayName: provider.displayName ?? null,
              models: listed.map((model) => {
                const options = model.capabilities?.optionDescriptors ?? [];
                return {
                  id: model.slug,
                  ...(favorites.has(model.slug) ? { favorite: true as const } : {}),
                  ...(model.name.toLowerCase() === model.slug.toLowerCase()
                    ? {}
                    : { label: model.name }),
                  ...(options.length === 0 ? {} : { options: options.map(capabilityModelOption) }),
                };
              }),
              ...(omitted === 0 ? {} : { omittedModels: omitted }),
              ...(provider.supportedRuntimeModes === undefined ||
              provider.supportedRuntimeModes.length === 0
                ? {}
                : { runtimeModes: provider.supportedRuntimeModes.filter(isOfferedRuntimeMode) }),
              canRunChildTask: constraints.length === 0,
              canRunCrossProviderChildTask: constraints.length === 0,
              constraints: [...constraints],
            };
          }),
          features: {
            appOwnedSubagents: true,
            asyncPolling: true,
            cancellation: true,
            batchThreadCreation: true,
            threadManagement: true,
            incrementalThreadRead: true,
            scheduledTasks: true,
            maxBatchThreads: 20,
          },
        };
      }),
    delegateTask: (scope, input) =>
      Effect.gen(function* () {
        yield* requireCapability(scope);
        const parent = yield* loadActingParent(scope);
        let parentRun = ThreadManagementService.latestActiveRun(parent);
        if (parentRun === undefined) {
          // A provider-native subagent still holds the parent's live credential.
          // Recheck this evidence under the dispatch lock before creating work.
          const shell = yield* threadManagement
            .getThreadShell(scope.threadId)
            .pipe(Effect.mapError(threadManagementFailure));
          if (shell?.activeRunId === null && isLiveCallerShell(shell, scope.providerInstanceId)) {
            parentRun = parent.runs.find((run) => run.id === shell.latestRunId);
          }
        }
        if (
          parentRun === undefined ||
          parent.thread.archivedAt != null ||
          parentRun.rootNodeId === null ||
          parentRun.providerInstanceId !== scope.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Delegation requires an active turn or background subagent on this provider session.",
          );
        }
        const key = yield* requestKey(input.clientRequestId);
        const commandId = stableCommandId({
          scope,
          requestKey: key,
          operation: "delegate-task",
        });
        // Never repeat an accepted delegation, even if its model is now unavailable.
        // Like dispatch, the receipt lookup checks that the command belongs to this parent.
        const finishDelegation = (
          dispatch: Effect.Effect<OrchestratorV2DispatchResult, OrchestratorMcpFailure>,
        ) =>
          // Do not strand a child between committing its request and preparing its run.
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const result = yield* dispatch;
              const taskEvent = result.storedEvents.find(
                (stored) =>
                  stored.event.type === "subagent.updated" &&
                  stored.event.payload.origin === "app_owned",
              );
              if (taskEvent?.event.type !== "subagent.updated") {
                return yield* failure(
                  "orchestration_error",
                  "Delegated task command did not produce a task projection.",
                );
              }
              const taskId = taskEvent.event.payload.id;
              const childThreadId = taskEvent.event.payload.childThreadId;
              const childRun = result.storedEvents.find(
                (stored) =>
                  stored.event.type === "run.created" && stored.event.threadId === childThreadId,
              );
              if (
                childThreadId !== null &&
                childRun?.event.type === "run.created" &&
                childRun.event.payload.workspacePreparation !== undefined
              ) {
                yield* threadLaunch.prepareRun({
                  commandId,
                  threadId: childThreadId,
                  runId: childRun.event.payload.id,
                });
              }

              return yield* input.mode === "wait"
                ? awaitTask(scope, taskId, key, input.timeoutMs, restore)
                : restore(readTask(scope, taskId, false, true));
            }),
          );
        if (input.clientRequestId !== undefined) {
          const previous = yield* threadManagement
            .getCommandResult({
              type: "delegated_task.request",
              commandId,
              parentThreadId: scope.threadId,
            })
            .pipe(Effect.mapError(threadManagementFailure));
          if (Option.isSome(previous)) {
            return yield* finishDelegation(Effect.succeed(previous.value));
          }
        }
        const otherProject =
          input.target?.projectId === undefined ||
          input.target.projectId === parent.thread.projectId
            ? undefined
            : yield* requireProject(input.target.projectId);
        const providers = yield* loadProviders;
        const target = yield* resolveTargetRechecking({
          parent,
          target: input.target,
          providers,
        });
        const runtimeMode = yield* resolveSpawnRuntimeMode(
          parent.thread.runtimeMode,
          input.runtimeMode,
          target,
        );
        const interactionMode = yield* resolveInteractionMode(
          parent.thread.interactionMode,
          input.interactionMode,
        );
        const command = {
          type: "delegated_task.request",
          createdBy: "agent",
          creationSource: "mcp",
          commandId,
          parentThreadId: scope.threadId,
          ...(otherProject === undefined ? {} : { projectId: otherProject.id }),
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId,
          task: taskPrompt(input),
          ...(input.title === undefined ? {} : { title: input.title }),
          modelSelection: target.modelSelection,
          runtimeMode,
          interactionMode,
          // Async delegations wake the parent on every child terminal; wait
          // delegations deliver through the blocking tool call, so a wake is
          // only needed if the parent settled first (timeout, disconnect).
          completionWake: input.mode === "wait" ? "settled_only" : "always",
        } satisfies Extract<OrchestrationV2Command, { readonly type: "delegated_task.request" }>;
        let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy | undefined;
        const ownFolder =
          otherProject === undefined
            ? undefined
            : yield* threadLaunch
                .admitChild({ commandId, projectId: otherProject.id, text: input.task })
                .pipe(Effect.mapError((error) => failure("invalid_request", error.message)));
        if (ownFolder !== undefined) {
          workspaceStrategy = { type: "existing_worktree", worktreePath: ownFolder };
        } else if (input.isolation === "worktree") {
          const project = otherProject ?? (yield* requireProject(parent.thread.projectId));
          const cwd = project.workspaceRoot;
          const parentWorktreePath = otherProject === undefined ? parent.thread.worktreePath : null;
          const hasOtherRepositories = yield* taskFolders.covers({
            workspaceRoot: cwd,
            addedFolders: project.addedFolders ?? [],
          });
          const parentTaskFolder =
            hasOtherRepositories && parentWorktreePath !== null
              ? Option.getOrUndefined(yield* taskFolders.find(parentWorktreePath))
              : undefined;
          if (parentTaskFolder !== undefined && parentTaskFolder.projectId !== project.id)
            return yield* failure(
              "invalid_request",
              "The parent task folder belongs to another project. Use shared isolation.",
            );
          const plan = hasOtherRepositories
            ? yield* taskFolders
                .plan({
                  projectId: project.id,
                  repositories: parentTaskFolder?.repositories.map((repository) => ({
                    path: repository.repositoryPath,
                  })),
                  includeAllRepositories: parentWorktreePath === null,
                })
                .pipe(Effect.mapError((error) => failure("invalid_request", error.detail)))
            : undefined;
          if (plan !== undefined && plan.chosen.length > 128)
            return yield* failure(
              "invalid_request",
              "This project has more than 128 repositories. Use shared isolation or launch a thread with a smaller selection.",
            );
          // A plain project folder has no HEAD of its own. Each selected repository
          // uses the parent's branch when available and its own default otherwise.
          let baseRef = "HEAD";
          if (otherProject !== undefined && plan?.projectIsWorktree !== false) {
            baseRef = yield* resolveProjectBaseRef(cwd, "HEAD");
            if (baseRef === "HEAD" && !(yield* refExists(cwd, baseRef))) {
              return yield* failure(
                "invalid_request",
                "Worktree isolation requires a destination repository with a commit.",
              );
            }
          } else if (otherProject === undefined && plan?.projectIsWorktree === false) {
            baseRef = parent.thread.branch ?? "HEAD";
          } else if (otherProject === undefined) {
            const base = yield* gitDriver
              .resolveCommit({
                cwd: parentWorktreePath ?? cwd,
                revision: "HEAD",
              })
              .pipe(
                Effect.mapError(() =>
                  failure(
                    "invalid_request",
                    "Unable to resolve the parent checkout commit. Worktree isolation requires a Git repository with a commit.",
                  ),
                ),
              );
            if (parentWorktreePath !== null)
              yield* gitDriver
                .resolveCommit({ cwd, revision: base.commitSha })
                .pipe(
                  Effect.mapError(() =>
                    failure(
                      "invalid_request",
                      "The parent's commit does not exist in the project repository. Use shared isolation to work in the parent checkout.",
                    ),
                  ),
                );
            const branch = parent.thread.branch;
            const branchMatches =
              plan !== undefined &&
              branch !== null &&
              (yield* gitDriver.resolveCommit({ cwd, revision: `refs/heads/${branch}` }).pipe(
                Effect.map((ref) => ref.commitSha === base.commitSha),
                Effect.orElseSucceed(() => false),
              ));
            baseRef = branchMatches ? branch : base.commitSha;
          }
          workspaceStrategy = {
            type: "worktree",
            baseRef,
            startFromOrigin: otherProject !== undefined,
            ...(plan === undefined
              ? {}
              : { repositories: plan.chosen.map(({ path }) => ({ path })) }),
          };
        }
        return yield* finishDelegation(
          threadManagement
            .dispatch({
              ...command,
              ...(workspaceStrategy === undefined
                ? {}
                : {
                    workspaceStrategy,
                    runSetupScript:
                      workspaceStrategy.type === "worktree" &&
                      interactionMode === "default" &&
                      isOfferedRuntimeMode(runtimeMode) &&
                      input.runSetupScript !== false,
                  }),
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "orchestration_error",
                  `Unable to create delegated task: ${errorMessage(error)}`,
                ),
              ),
              withDispatchModeLimit(scope, parent.thread),
            ),
        );
      }),
    taskStatus: (scope, taskId) => readTask(scope, taskId, false, true),
    cancelTask: (scope, input) =>
      Effect.gen(function* () {
        const current = yield* readTask(scope, input.taskId);
        const key = yield* requestKey(input.clientRequestId);
        const parentProjection = yield* loadActingParent(scope);
        yield* assertLiveCaller(scope, parentProjection);
        yield* assertStoppable(parentProjection.thread, current.childThreadId);
        const parentTask = parentProjection.subagents.find(
          (task) => task.id === input.taskId && task.origin === "app_owned",
        );
        // Modern task records have an owning run. The internal Stop atomically
        // disposes that task's wake and removes only the task's own queue.
        const cancellation =
          parentTask?.runId == null
            ? undefined
            : { parentThreadId: scope.threadId, taskId: input.taskId };
        const disposeCompletionDelivery =
          cancellation !== undefined || parentTask?.completionDelivery?.state === "disposed"
            ? Effect.void
            : threadManagement
                .dispatch({
                  type: "delegated_task.completion-delivery.dispose",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "cancel-task-completion-delivery",
                  }),
                  parentThreadId: scope.threadId,
                  taskId: input.taskId,
                })
                .pipe(
                  Effect.asVoid,
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to dispose delegated task ${input.taskId} completion delivery: ${errorMessage(error)}`,
                    ),
                  ),
                  withDispatchModeLimit(scope, parentProjection.thread),
                );
        // Cancelling stops the child thread the way Stop does, including work that came
        // after a published result: follow-up runs, pull request watch wakes, and the
        // tasks it delegated. The published result stays terminal.
        const stopChild = Effect.gen(function* () {
          const commandId = stableCommandId({ scope, requestKey: key, operation: "cancel-task" });
          const reason = agentStopReason(input.reason);
          const receipt = yield* threadManagement
            .dispatch({
              type: "thread.stop",
              commandId,
              expectedParentThreadId: scope.threadId,
              stopDelegatedTasks: false,
              ...(cancellation === undefined ? {} : { cancelTask: cancellation }),
              threadId: current.childThreadId,
              reason,
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "task_not_cancellable",
                  `Unable to stop delegated task ${input.taskId}: ${errorMessage(error)}`,
                ),
              ),
            );
          // A retry with the same clientRequestId repeats only the stops that failed.
          yield* threadManagement
            .stopDelegatedTasks({
              threadId: current.childThreadId,
              commandId,
              reason,
              requestedAt: receipt.stopRequestedAt,
            })
            .pipe(
              Effect.mapError((error) =>
                failure(
                  "task_not_cancellable",
                  `Stopped delegated task ${input.taskId}, but not every task it delegated: ${errorMessage(error)}`,
                ),
              ),
            );
          return (
            cancellation !== undefined &&
            receipt.storedEvents.some(
              ({ event }) =>
                event.type === "subagent.updated" &&
                event.payload.id === input.taskId &&
                event.payload.status === "cancelled",
            )
          );
        }).pipe(withDispatchModeLimit(scope, parentProjection.thread));
        if (isTerminalTaskStatus(current.status)) {
          const wasOrphan = yield* stopChild;
          yield* disposeCompletionDelivery;
          return {
            taskId: input.taskId,
            status: wasOrphan ? "cancelled" : current.status,
          } satisfies OrchestratorMcpTaskCancelResult;
        }
        const child = yield* loadProjection(current.childThreadId);
        const queued = child.runs.some(
          (run) =>
            run.status === "queued" &&
            (run.delegatedTaskId === input.taskId ||
              run.id === current.childRunId ||
              (run.delegatedTaskId === undefined &&
                run.userMessageId.startsWith("async-answer:") &&
                child.thread.forkedFrom?.type === "node" &&
                child.thread.forkedFrom.nodeId === input.taskId)),
        );
        const orphan =
          cancellation !== undefined &&
          parentTask !== undefined &&
          isOrchestrationV2WorkActive(parentTask.status) &&
          child.runs.length === 0;
        if (
          current.workState !== "waiting_for_children" &&
          !current.hasPendingQuestion &&
          ThreadManagementService.latestActiveRun(child) === undefined &&
          !queued &&
          !orphan
        ) {
          return yield* failure(
            "task_not_cancellable",
            `Delegated task ${input.taskId} has no interruptible child run.`,
          );
        }
        yield* stopChild;
        yield* disposeCompletionDelivery.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestrator-mcp.cancel-task.delivery-dispose-failed", {
              taskId: input.taskId,
              cause,
            }),
          ),
        );
        return {
          taskId: input.taskId,
          status: orphan ? "cancelled" : "cancel_requested",
        };
      }),
    createThreads: (scope, input) =>
      Effect.gen(function* () {
        yield* requireCapability(scope);
        const parent = yield* loadActingParent(scope);
        const parentRun = ThreadManagementService.latestActiveRun(parent);
        if (
          parentRun === undefined ||
          parentRun.rootNodeId === null ||
          parentRun.providerInstanceId !== scope.providerInstanceId
        ) {
          return yield* failure(
            "parent_not_active",
            "Thread creation requires an active run owned by this MCP provider session.",
          );
        }
        // Validate every destination before creating the first thread in the batch.
        if (
          input.threads.some(
            ({ target }) =>
              target?.projectId !== undefined && target.projectId !== parent.thread.projectId,
          )
        ) {
          return yield* failure(
            "invalid_request",
            "create_threads uses this project. For another project use delegate_task or t3_thread_launch.",
          );
        }
        const parentNodeId = parentRun.rootNodeId;
        const providers = yield* loadProviders;
        const modelPreferences = yield* Effect.cached(
          Effect.suspend(() => providerRegistry.getModelPreferences),
        );
        const key = yield* requestKey(input.clientRequestId);
        const created = yield* Effect.forEach(
          input.threads,
          (request, index) =>
            Effect.gen(function* () {
              const target = yield* resolveTargetRechecking({
                parent,
                target: request.target,
                providers,
                modelPreferences,
              });
              const runtimeMode = yield* resolveSpawnRuntimeMode(
                parent.thread.runtimeMode,
                request.runtimeMode,
                target,
              );
              const interactionMode = yield* resolveInteractionMode(
                parent.thread.interactionMode,
                request.interactionMode,
              );
              const threadId = stableThreadId({
                scope,
                requestKey: key,
                index,
              });
              const title = threadTitle({
                parentTitle: parent.thread.title,
                prompt: request.prompt,
                title: request.title,
                index,
              });
              const creation = yield* threadManagement
                .dispatch({
                  type: "thread.create",
                  createdBy: "agent",
                  creationSource: "mcp",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "create-thread",
                    index,
                  }),
                  threadId,
                  projectId: parent.thread.projectId,
                  ...(parent.thread.toolOverrides
                    ? { toolOverrides: parent.thread.toolOverrides }
                    : {}),
                  title,
                  modelSelection: target.modelSelection,
                  runtimeMode,
                  interactionMode,
                  branch: parent.thread.branch,
                  worktreePath: parent.thread.worktreePath,
                })
                .pipe(
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to create thread ${index + 1}: ${errorMessage(error)}`,
                    ),
                  ),
                );
              if (request.prompt !== undefined) {
                yield* threadManagement
                  .dispatch({
                    type: "message.dispatch",
                    createdBy: "agent",
                    creationSource: "mcp",
                    commandId: stableCommandId({
                      scope,
                      requestKey: key,
                      operation: "dispatch-thread",
                      index,
                    }),
                    threadId,
                    senderThreadId: scope.threadId,
                    messageId: stableMessageId({
                      scope,
                      requestKey: key,
                      index,
                    }),
                    text: request.prompt,
                    attachments: [],
                    modelSelection: target.modelSelection,
                    dispatchMode: { type: "start_immediately" },
                  })
                  .pipe(
                    Effect.mapError((error) =>
                      failure(
                        "orchestration_error",
                        `Unable to start thread ${index + 1}: ${errorMessage(error)}`,
                      ),
                    ),
                    withDispatchModeLimit(scope, { runtimeMode, interactionMode }),
                  );
              }
              const projection = yield* loadProjection(threadId);
              const run = projection.runs.at(-1);
              yield* threadManagement
                .dispatch({
                  type: "thread.created.record",
                  commandId: stableCommandId({
                    scope,
                    requestKey: key,
                    operation: "record-created-thread",
                    index,
                  }),
                  parentThreadId: scope.threadId,
                  parentRunId: parentRun.id,
                  parentNodeId,
                  targetThreadId: threadId,
                  targetRunId: run?.id ?? null,
                })
                .pipe(
                  Effect.mapError((error) =>
                    failure(
                      "orchestration_error",
                      `Unable to record thread ${index + 1} in the parent timeline: ${errorMessage(error)}`,
                    ),
                  ),
                );
              if (!creation.replayed) yield* groupSpawnedThread(scope, threadManagement, threadId);
              return {
                threadId,
                link: threadLinkFor(scope, threadId, projection.thread.title),
                runId: run?.id ?? null,
                status: run?.status ?? "idle",
                title: projection.thread.title,
                createdBy: projection.thread.createdBy,
                creationSource: projection.thread.creationSource,
                providerInstanceId: target.modelSelection.instanceId,
                model: target.modelSelection.model,
                runtimeMode: projection.thread.runtimeMode,
                interactionMode: projection.thread.interactionMode,
              } satisfies OrchestratorMcpCreatedThread;
            }).pipe(withDispatchModeLimit(scope, parent.thread)),
          { concurrency: 1 },
        );
        return { threads: created };
      }),
    listThreads: (scope, input) =>
      Effect.gen(function* () {
        const parent = yield* loadHistoryCaller(scope);
        const projectId =
          input.allProjects === true ? undefined : (input.projectId ?? parent.thread.projectId);
        const archived = input.archived === true;
        const includeSubagents = input.includeSubagents !== false && !input.excludeLocalSubagents;
        // A retry lookup is exact, scoped to this caller and independent of pagination.
        const projectThreads = yield* input.clientRequestId === undefined
          ? threadManagement
              .listProjectThreads({
                projectId,
                includeSubagents,
                archived,
              })
              .pipe(
                Effect.mapError((error) =>
                  failure("orchestration_error", `Unable to list threads: ${errorMessage(error)}`),
                ),
              )
          : requestCommandId(scope.threadId, "launch", input.clientRequestId).pipe(
              Effect.provideService(Digest.Digest, digest),
              Effect.flatMap((key) =>
                threadManagement
                  .getThreadShell(ThreadId.make(key))
                  .pipe(Effect.mapError(threadManagementFailure)),
              ),
              Effect.map((thread) =>
                thread !== null &&
                (thread.archivedAt !== null) === archived &&
                thread.lineage.sideChat !== true &&
                (includeSubagents || thread.lineage.relationshipToParent !== "subagent") &&
                thread.deletedAt === null &&
                (projectId === undefined || projectId === thread.projectId)
                  ? [thread]
                  : [],
              ),
            );
        const nowMs = yield* Clock.currentTimeMillis;
        // Clients that populate optional fields often send [] for no filter.
        const statuses = !input.statuses?.length ? null : new Set(input.statuses);
        const titleContains =
          input.titleContains === undefined ? undefined : foldSearchText(input.titleContains);
        const filtered = projectThreads
          .filter((thread) => statuses === null || statuses.has(listedThreadStatus(thread)))
          .filter(
            (thread) =>
              input.settled === undefined || threadSettlement(thread).settled === input.settled,
          )
          .filter(
            (thread) => input.snoozed === undefined || isSnoozed(thread, nowMs) === input.snoozed,
          )
          .filter(
            (thread) =>
              titleContains === undefined || foldSearchText(thread.title).includes(titleContains),
          );
        const cursor = input.cursor ?? 0;
        const limit = input.limit ?? DEFAULT_THREAD_LIST_LIMIT;
        const page = filtered.slice(cursor, cursor + limit);
        const envelope = {
          projectId: projectId ?? null,
          currentThreadId: scope.threadId,
          total: filtered.length,
        };
        const rows = page.map((shell) => listItemFromShell(scope, shell, nowMs));
        const count = threadListRowsWithinBudget(envelope, rows);
        return {
          ...envelope,
          threads: rows.slice(0, count),
          nextCursor: cursor + count < filtered.length ? cursor + count : null,
        } satisfies OrchestratorMcpThreadListResult;
      }),
    readThread: (scope, input) =>
      Effect.gen(function* () {
        const { directChild, target, shell, runCount } = yield* loadReadableThread(
          scope,
          input.threadId,
          input.runLimit ?? DEFAULT_THREAD_RUN_LIMIT,
        );
        const view = input.view ?? "messages";
        const limit = input.limit ?? DEFAULT_THREAD_READ_LIMIT;
        const maxChars = input.maxCharsPerItem ?? DEFAULT_THREAD_ITEM_MAX_CHARS;
        // Without a cursor the newest page comes first; `earlierPosition` pages back from it.
        const newestFirst = input.beforePosition !== undefined || input.afterPosition === undefined;
        const timeline = yield* threadManagement
          .getTimelinePage(input.threadId, {
            ...(input.afterPosition === undefined ? {} : { afterPosition: input.afterPosition }),
            ...(newestFirst
              ? { beforePosition: input.beforePosition ?? Number.POSITIVE_INFINITY }
              : {}),
            limit,
            view,
            ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
          })
          .pipe(Effect.mapError(threadManagementFailure));
        const messageIdsByThread = new Map<ThreadId, Array<MessageId>>();
        for (const row of timeline.items) {
          if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
          const ids = messageIdsByThread.get(row.sourceThreadId) ?? [];
          ids.push(row.item.messageId);
          messageIdsByThread.set(row.sourceThreadId, ids);
        }
        const sourceMessages = yield* Effect.forEach(
          [...messageIdsByThread],
          ([threadId, messageIds]) =>
            threadManagement.getThreadRecords(threadId, ["messages"], { messageIds }).pipe(
              Effect.map((records) => [threadId, records.messages] as const),
              Effect.mapError(threadManagementFailure),
            ),
          { concurrency: 1 },
        );
        const messagesByThreadId = new Map(sourceMessages);
        const firstPage =
          input.afterPosition === undefined &&
          input.itemId === undefined &&
          (input.beforePosition === undefined || input.beforePosition >= timeline.totalItems);
        const thread = threadDetail(
          scope,
          target,
          runCount,
          timeline.totalItems,
          shell,
          yield* Clock.currentTimeMillis,
        );
        const effectiveRunLimit = input.runLimit ?? (firstPage ? DEFAULT_THREAD_RUN_LIMIT : 0);
        const recentRuns =
          effectiveRunLimit === 0
            ? []
            : target.runs
                .toSorted((left, right) => right.ordinal - left.ordinal)
                .slice(0, effectiveRunLimit)
                .map((run) => threadRun(target, run));
        const { items, start } = timelineItemsWithinBudget(
          {
            thread,
            recentRuns,
            nextPosition: null,
            hasMore: false,
            ...(timeline.hasEarlier ? { earlierPosition: 0 } : {}),
            note: THREAD_READ_TRUNCATED_NOTE,
          },
          timeline.items.map((row) => ({
            row,
            maxChars,
            messagesByThreadId,
            ...(input.itemId === undefined ? {} : { textOffset: input.textOffset ?? 0 }),
          })),
          newestFirst,
        );
        const page = timeline.items.slice(start, start + items.length);
        const returnedRunIds = new Set(
          page
            .filter((row) => row.sourceThreadId === target.thread.id)
            .map((row) => row.item.runId),
        );
        const completeStart = (input.textOffset ?? 0) === 0;
        if (directChild && completeStart && items.length > 0) {
          const parent = yield* threadManagement
            .getThreadRecords(scope.threadId, ["subagents", "contextTransfers"], {
              subagentIds: directChildTaskIds(target, returnedRunIds),
            })
            .pipe(Effect.mapError(threadManagementFailure));
          const tasks = directAppOwnedChildTasks(parent, target, returnedRunIds);
          const notices =
            tasks.length === 0
              ? []
              : (yield* threadManagement
                  .getThreadRecords(target.thread.id, ["messages"], { messageRoles: ["user"] })
                  .pipe(Effect.mapError(threadManagementFailure))).messages;
          for (const task of tasks) {
            const transfer = taskResultTransfer(parent, target, task);
            const resultRunId = transfer?.sourcePoint.runId ?? delegatedTaskRun(target, task)?.id;
            const run = target.runs.find((candidate) => candidate.id === resultRunId);
            const resultRunIds =
              run === undefined
                ? []
                : [
                    run.id,
                    ...delegatedTaskReportRuns({ runs: target.runs, messages: notices }, run).map(
                      (prior) => prior.id,
                    ),
                  ];
            const resultRecords = yield* threadManagement
              .getThreadRecords(target.thread.id, ["messages", "turnItems"], {
                messageRoles: ["assistant"],
                messageRunIds: resultRunIds,
                turnItemRunIds: resultRunIds,
                turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
              })
              .pipe(Effect.mapError(threadManagementFailure));
            if (
              pageIncludesTerminalTaskResult({
                parent,
                items,
                task,
                target: {
                  ...target,
                  ...resultRecords,
                  messages: [...notices, ...resultRecords.messages],
                },
              })
            ) {
              yield* readTask(scope, task.id, false, true, "thread-read-acknowledge");
            }
          }
        }
        const earlierPosition =
          timeline.hasEarlier || start > 0 ? (items[0]?.position ?? null) : null;
        return {
          thread,
          recentRuns,
          items,
          nextPosition: items.at(-1)?.position ?? null,
          hasMore: timeline.hasMore || (!newestFirst && items.length < timeline.items.length),
          earlierPosition,
          ...(items.some((item) => item.textTruncated) ? { note: THREAD_READ_TRUNCATED_NOTE } : {}),
        } satisfies OrchestratorMcpThreadReadResult;
      }),
    sendToThread: (scope, input) =>
      Effect.gen(function* () {
        const { parent, target } = yield* loadWritableThread(scope, input.threadId);

        const mode = input.mode ?? "auto";
        const key = yield* requestKey(input.clientRequestId);
        const messageId = stableOperationMessageId({
          scope,
          requestKey: key,
          operation: "thread-send",
        });
        const result = yield* threadManagement
          .sendToThread({
            projectId: target.thread.projectId,
            commandId: stableCommandId({
              scope,
              requestKey: key,
              operation: "thread-send",
            }),
            threadId: input.threadId,
            senderThreadId: scope.threadId,
            messageId,
            text: input.message,
            attachments: [],
            mode,
            ...(input.freshContext === true ? { freshContext: true } : {}),
            ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(
            Effect.mapError((error) =>
              isThreadManagementError(error)
                ? threadManagementFailure(error)
                : error._tag === "OrchestratorSteerBlockedByQuestionError" ||
                    error._tag === "OrchestratorSubagentThreadReadOnlyError"
                  ? failure("thread_not_sendable", error.message)
                  : failure(
                      "orchestration_error",
                      `Unable to send to thread ${input.threadId}: ${errorMessage(error)}`,
                    ),
            ),
            withDispatchModeLimit(scope, parent.thread),
          );
        // A retry must match the text originally sent, even if a user has
        // since edited the message. A pruned receipt cannot prove a conflict.
        if (result.dispatch.replayed) {
          const sent = result.dispatch.storedEvents.find(
            ({ event }) => event.type === "message.updated" && event.payload.id === messageId,
          )?.event;
          if (sent?.type === "message.updated" && sent.payload.text !== input.message) {
            return yield* failure(
              "invalid_request",
              `clientRequestId ${input.clientRequestId} was already used for a different message. This message was not sent. Use a new clientRequestId.`,
            );
          }
        }
        const next = queueSendNext(scope.threadId, input, result);
        return {
          threadId: input.threadId,
          link: threadLinkFor(scope, input.threadId, target.thread.title),
          messageId,
          runId: result.run.id,
          ...(result.run.delegatedTaskId === undefined
            ? {}
            : { taskId: result.run.delegatedTaskId }),
          status: result.run.status,
          delivery: result.delivery,
          ...(result.read === undefined ? {} : { read: result.read }),
          ...(next === undefined ? {} : { next }),
        } satisfies OrchestratorMcpThreadSendResult;
      }),
    waitForThread: (scope, input) =>
      Effect.gen(function* () {
        const { parent, target } = yield* loadScopedThread(scope, input.threadId);
        const timeoutMs = input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
        if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT_TIMEOUT_MS) {
          return yield* failure(
            "invalid_request",
            "For t3_thread_wait, timeoutMs must be between 1 and " + MAX_WAIT_TIMEOUT_MS + " ms.",
          );
        }
        const result = yield* threadManagement
          .waitForThread({
            projectId: target.thread.projectId,
            threadId: input.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            timeoutMs,
            ...(input.untilOutput === true ? { untilOutput: true } : {}),
            ...(input.untilDelegatedWorkSettled === true
              ? { untilDelegatedWorkSettled: true }
              : {}),
          })
          .pipe(Effect.mapError(threadManagementFailure));
        const status = result.run?.status ?? "idle";
        const taskId =
          result.run?.delegatedTaskId ??
          (target.thread.forkedFrom?.type === "node" ? target.thread.forkedFrom.nodeId : undefined);
        // A task this thread delegated wakes it when it ends, so a timed-out wait need not repeat.
        // Read tasks and requests again: either can change while the wait runs.
        const ownedTask =
          result.timedOut &&
          status !== "waiting" &&
          taskId !== undefined &&
          (yield* threadManagement
            .getThreadRecords(parent.thread.id, ["subagents"], { subagentIds: [taskId] })
            .pipe(Effect.mapError(threadManagementFailure))).subagents.some(
            (task) =>
              task.id === taskId &&
              task.origin === "app_owned" &&
              task.threadId === parent.thread.id &&
              task.childThreadId === input.threadId &&
              task.completionDelivery?.state !== "disposed" &&
              (result.run?.delegatedTaskId !== undefined || task.result === null),
          );
        // A child waiting on a question or approval needs an answer, not a wake.
        const childRequests = ownedTask
          ? (yield* threadManagement
              .getThreadRecords(input.threadId, ["runtimeRequests"], {
                runtimeRequestStatuses: ["pending"],
              })
              .pipe(Effect.mapError(threadManagementFailure))).runtimeRequests
          : [];
        const wakesCaller =
          ownedTask && !childRequests.some((request) => request.status === "pending");
        return {
          threadId: input.threadId,
          runId: result.run?.id ?? null,
          status,
          timedOut: result.timedOut,
          ...(result.run?.output === undefined ? {} : { output: result.run.output.value }),
          ...(wakesCaller ? { next: ORCHESTRATOR_MCP_RUNNING_TASK_NEXT } : {}),
          ...(result.resultRun === undefined
            ? {}
            : { resultRun: { runId: result.resultRun.id, status: result.resultRun.status } }),
        } satisfies OrchestratorMcpThreadWaitResult;
      }),
    interruptThread: (scope, input) =>
      Effect.gen(function* () {
        const { parent, target } = yield* loadWritableThread(scope, input.threadId);
        const key = yield* requestKey(input.clientRequestId);
        if (input.stop === true) {
          yield* assertStoppable(parent.thread, input.threadId);
          const commandId = stableCommandId({ scope, requestKey: key, operation: "thread-stop" });
          const reason = agentStopReason(input.reason);
          const stopFailed = (error: unknown) =>
            failure(
              "orchestration_error",
              `Unable to stop thread ${input.threadId}: ${errorMessage(error)}`,
            );
          const stopped = yield* threadManagement
            .dispatch({
              type: "thread.stop",
              commandId,
              threadId: input.threadId,
              reason,
              stopDelegatedTasks: false,
            })
            .pipe(Effect.mapError(stopFailed), withDispatchModeLimit(scope, parent.thread));
          // A retry with the same clientRequestId repeats only the stops that failed.
          yield* threadManagement
            .stopDelegatedTasks({
              threadId: input.threadId,
              commandId,
              reason,
              requestedAt: stopped.stopRequestedAt,
            })
            .pipe(
              Effect.mapError(stopFailed),
              withDispatchModeLimit(scope, parent.thread, {
                continuingSelfStop: scope.threadId === input.threadId,
              }),
            );
          // The run this stop interrupted, from its own events, so a retry reports the same run
          // even if another has started since. Held queued runs are not the run it interrupted.
          const interrupted = stopped.storedEvents.find(
            ({ event }) =>
              (event.type === "run.updated" && event.payload.status === "interrupted") ||
              (event.type === "turn-item.updated" &&
                event.payload.type === "run_interrupt_request" &&
                event.payload.providerTurnId !== null),
          )?.event.runId;
          return {
            threadId: input.threadId,
            runId: interrupted ?? null,
            status: interrupted == null ? "no_active_run" : "interrupt_requested",
          } satisfies OrchestratorMcpThreadInterruptResult;
        }
        const result = yield* threadManagement
          .interruptThread({
            projectId: target.thread.projectId,
            commandId: stableCommandId({
              scope,
              requestKey: key,
              operation: "thread-interrupt",
            }),
            threadId: input.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            reason: agentStopReason(input.reason),
          })
          .pipe(
            Effect.mapError((error) =>
              isThreadManagementError(error)
                ? threadManagementFailure(error)
                : failure(
                    "orchestration_error",
                    `Unable to interrupt thread ${input.threadId}: ${errorMessage(error)}`,
                  ),
            ),
            withDispatchModeLimit(scope, parent.thread),
          );
        if (result.type === "no_active_run") {
          return {
            threadId: input.threadId,
            runId: null,
            status: "no_active_run",
          } satisfies OrchestratorMcpThreadInterruptResult;
        }
        return {
          threadId: input.threadId,
          runId: result.run.id,
          status: result.type === "already_terminal" ? result.run.status : "interrupt_requested",
        } satisfies OrchestratorMcpThreadInterruptResult;
      }),
    stopWorkflow: (scope, input) =>
      Effect.gen(function* () {
        yield* loadWritableThread(scope, input.threadId);
        yield* threadManagement
          .stopWorkflow(input)
          .pipe(
            Effect.mapError((cause) =>
              failure(
                cause.reason === "unavailable" || cause.reason === "stop-failed"
                  ? "orchestration_error"
                  : "invalid_request",
                cause.message,
              ),
            ),
          );
      }),
    backgroundWait: (scope, input) =>
      threadManagement
        .awaitBackgroundTasks({
          threadId: scope.threadId,
          taskIds: input.taskIds,
          awaited: input.waiting ?? true,
          needsUserAction: input.needsUserAction === true,
        })
        .pipe(
          Effect.mapError((cause) =>
            failure(
              cause.reason === "unsupported" || cause.reason === "unmatched"
                ? "invalid_request"
                : "orchestration_error",
              cause.message,
            ),
          ),
        ),
  });
});

export const layer: Layer.Layer<
  OrchestratorMcpService,
  never,
  | SecureRandom.SecureRandom
  | Digest.Digest
  | ThreadLaunchService.ThreadLaunchService
  | GitVcsDriver.GitVcsDriver
  | ProjectService.ProjectService
  | ThreadManagementService.ThreadManagementService
  | ProviderRegistry.ProviderRegistry
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ScheduledTaskService.ScheduledTaskService
  | SecretRequests.SecretRequests
  | TaskFolders.TaskFolders
> = Layer.effect(OrchestratorMcpService, make);
