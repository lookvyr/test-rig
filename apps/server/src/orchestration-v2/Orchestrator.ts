import { outputRequestProblem, wasCutOwingOutput } from "./runOutput.ts";
import {
  canRetainGroup,
  canShareGroup,
  groupWakeTime,
  newGroupFor,
  validGroupIcon,
} from "./threadGroups.ts";
import { threadToolOverridesEqual } from "@t3tools/shared/projectSettings";
import { CanRememberProjectApproval } from "./CommandPolicy.ts";
import {
  checkDispatchModeLimit,
  DispatchModeLimit,
  DispatchModeRefusal,
  runtimeModeRank,
} from "./DispatchModeLimit.ts";
import { hasPendingBackgroundSubagent } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Semaphore from "effect/Semaphore";
import { ServerSettingsService } from "../serverSettings.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import {
  latestExecutedRun,
  pendingWorktreeSetup,
  runRanAfter,
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "@t3tools/shared/orchestrationV2ThreadError";
import {
  threadPullRequestsOf,
  normalizeThreadPullRequestState,
  threadPullRequestAutoLinkEnabled,
} from "@t3tools/shared/threadPullRequests";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  legacyThreadPullRequestKey,
} from "@t3tools/shared/threadPullRequests";
import {
  type SetThreadGroupCommand,
  type ThreadGroup,
  sameThreadGroup,
  type ChatAttachment,
  CommandId,
  idleCompactionOf,
  isCompactionCommandMessage,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  MessageId,
  NodeId,
  type ModelSelection,
  OrchestrationV2Command,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2ServerCommand,
  type ThreadPullRequestLink,
  ThreadPullRequestWatch,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type OrchestrationV2AppThread,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextSourcePoint,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ContextTransferResolution,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DelegatedCompletionCohort,
  type OrchestrationV2DelegatedCompletionDelivery,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  latestProviderTurnForAttempt,
  liveQuestionRequestIds,
  RuntimeRequestId,
  orchestrationV2RunWorkStartedAt,
  ProviderInstanceId,
  ProviderThreadId,
  TurnItemId,
  type ProviderSessionId,
  RunId,
  sideChatParentThreadId,
  ThreadLinkedPullRequest,
  TrimmedNonEmptyString,
  ThreadId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { recordThreadOpen } from "@t3tools/shared/paletteSearch";
import {
  awaitsPullRequest,
  backgroundWorkHoldsCompletion,
  derivePendingBackgroundWork,
  pendingBackgroundTurnItems,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as FiberSet from "effect/FiberSet";
import * as Schedule from "effect/Schedule";
import { ServerActivation } from "../serverActivation.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import * as ProjectStore from "./ProjectStore.ts";
import { heldForLimitRecovery, LIMIT_ARM_COMMAND_PREFIX } from "./limitRecovery.ts";
import { CheckpointServiceV2 } from "./CheckpointService.ts";
import {
  CommandPolicyV2,
  isBlockingRun,
  isNativeMaintenanceCommand,
  resolveMessageDispatchIntent,
  unattendedSteerAllowed,
} from "./CommandPolicy.ts";
import { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import {
  ContextHandoffServiceV2,
  prepareForkHandoff,
  readConversationForHandoff,
  visibleDeltaRunOrdinals,
} from "./ContextHandoffService.ts";
import { notificationTurnItem } from "./Notification.ts";
import {
  contextBoundaryOrdinal,
  isScheduledFreshRun,
  scheduledRunTaskId,
  providerThreadPredatesBoundary,
  runAfterContextBoundary,
} from "./contextBoundary.ts";
import { delegatedDeliveryStartRetry } from "./DelegatedDeliveryRetry.ts";
import {
  cancelledBeforeStart,
  isRestartNoteSource,
  otherLostWorkOwners,
  latestRestartContinuation,
} from "./RestartBackgroundNote.ts";
import {
  isBufferedProviderNotification,
  isDelegatedResultItem,
  isUndeliveredMailboxSteer,
} from "./NotificationMailbox.ts";
import { makeKeyedSerialExecutor } from "./KeyedSerialExecutor.ts";
import { EventSinkV2, type RunFieldUpdates } from "./EventSink.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import type { OrchestrationEffectRequestV2, PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { IdAllocatorV2 } from "./IdAllocator.ts";
import {
  ThreadCommandExecutor,
  layer as threadCommandExecutorLayer,
} from "./ThreadCommandExecutor.ts";
import {
  applyToProjection,
  emptyProjection,
  threadShellFromProjection,
  isQuietRunForShell,
  isSilentRunForShell,
  ProjectionStoreV2,
  type ProjectionRecordField,
  type ProjectionTimelinePage,
  type ProjectionTimelinePageOptions,
  type ProjectionRecordFilter,
  type ProjectionRecords,
  type ProjectionCheckpointContext,
  type OlderSettledThreadsListing,
  type OlderSettledThreadsQuery,
  type ShellSnapshotOptions,
  type ActiveShellIndexEntry,
} from "./ProjectionStore.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import { ProviderAdapterRegistryV2 } from "./ProviderAdapterRegistry.ts";
import { ProviderContinuationRequests } from "./ProviderContinuationRequests.ts";
import { makeProviderFailure } from "./ProviderFailure.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import { isAppOwnedChildOf, wasStoppedByAncestor } from "./DelegatedStop.ts";
import { isAutomaticCompletionRun, queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";
import { combineQueuedCheckNotice } from "./pullRequestWatch.ts";
import {
  withUntil,
  pullRequestSnapshotEndsWatch,
  pullRequestWatchWakeAwaitsRead,
  isStalePullRequestWatchWake,
  currentPullRequestWatchWake,
  resumedPullRequestWatchWake,
  queuedRunCancellationEvents,
} from "./pullRequestWatchDelivery.ts";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import {
  makeSubagentChildThread,
  subagentResultForRun,
  delegatedTaskReportRuns,
  delegatedTaskResultRun,
  delegatedTaskRuns,
  subagentHoldsCompletion,
  isQuietFollowup,
  monitorUpdateRunIds,
  parentJoinedFollowup,
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  delegatedTaskProgress,
  delegatedTaskProgressForTask,
  subagentThreadTitle,
} from "./SubagentProjection.ts";
import {
  forkableSourceRunStatusError,
  isForkableSourceRunStatus,
  ThreadForkServiceV2,
} from "./ThreadForkService.ts";
import {
  canBeCaptain,
  captainRoleNotice,
  captainSaidNotice,
  captainThreadNotice,
  isRunBy,
  originalTaskId,
  readUntoldMoves,
} from "./captain.ts";
import { planThreadDeletion, returnedCaptainThreads, withoutCaptain } from "./ThreadDeletion.ts";

const isMessageQuestionAnswer = Schema.is(
  Schema.Union([TrimmedNonEmptyString, Schema.NonEmptyArray(TrimmedNonEmptyString)]),
);

/** Option values are exact, so a blank or padded one is still an answer when it names an option. */
function isQuestionAnswered(
  question: { readonly options: ReadonlyArray<{ readonly value?: string | undefined }> },
  answer: unknown,
  hasAttachments: boolean,
): answer is string | ReadonlyArray<string> {
  // Clients send "" for an attachment-only answer.
  if (answer === "" && hasAttachments) return false;
  return (
    isMessageQuestionAnswer(answer) ||
    (typeof answer === "string" && question.options.some((option) => option.value === answer))
  );
}

function formatQuestionReplyText(
  question: {
    readonly options: ReadonlyArray<{
      readonly label: string;
      readonly value?: string | undefined;
    }>;
  },
  answer: string | ReadonlyArray<string>,
): string {
  const resolve = (entry: string) =>
    question.options.find((option) => option.value === entry)?.label ?? entry;
  return (typeof answer === "string" ? resolve(answer) : answer.map(resolve).join(", ")).trim();
}

export class OrchestratorDispatchError extends Schema.TaggedError<OrchestratorDispatchError>()(
  "OrchestratorDispatchError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to dispatch orchestration command ${this.commandType} (${this.commandId}).`;
  }
}

export class OrchestratorCommandRejectedError extends Schema.TaggedError<OrchestratorCommandRejectedError>()(
  "OrchestratorCommandRejectedError",
  { commandId: CommandId, commandType: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Orchestration command ${this.commandType} (${this.commandId}) was rejected before commit.`;
  }
}

export class OrchestratorProjectionError extends Schema.TaggedError<OrchestratorProjectionError>()(
  "OrchestratorProjectionError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to load orchestration projection for thread ${this.threadId}.`;
  }
}

export class OrchestratorDomainEventStreamError extends Schema.TaggedError<OrchestratorDomainEventStreamError>()(
  "OrchestratorDomainEventStreamError",
  {
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Failed while streaming orchestration domain events.";
  }
}

export class OrchestratorProviderAdapterError extends Schema.TaggedError<OrchestratorProviderAdapterError>()(
  "OrchestratorProviderAdapterError",
  {
    commandId: CommandId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Provider adapter failed while dispatching orchestration command ${this.commandId}.`;
  }
}

/** An agent's steer into a turn that waits on a live question, which the message never reaches. */
export class OrchestratorSteerBlockedByQuestionError extends Schema.TaggedError<OrchestratorSteerBlockedByQuestionError>()(
  "OrchestratorSteerBlockedByQuestionError",
  { commandId: CommandId, threadId: ThreadId, requestIds: Schema.Array(RuntimeRequestId) },
) {
  override get message(): string {
    return (
      "Thread " +
      this.threadId +
      " is waiting for a question. Use t3_pending_request with action read and requestId " +
      this.requestIds.join(" or ") +
      " before sending another message."
    );
  }
}

export class OrchestratorSubagentThreadReadOnlyError extends Schema.TaggedError<OrchestratorSubagentThreadReadOnlyError>()(
  "OrchestratorSubagentThreadReadOnlyError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "This subagent is run by its provider and cannot take messages. Message the parent thread instead.";
  }
}

export class OrchestratorCommandPreviouslyRejectedError extends Schema.TaggedError<OrchestratorCommandPreviouslyRejectedError>()(
  "OrchestratorCommandPreviouslyRejectedError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Command ${this.commandId} was previously rejected: ${this.detail}`;
  }
}

export class OrchestratorCommandIdConflictError extends Schema.TaggedError<OrchestratorCommandIdConflictError>()(
  "OrchestratorCommandIdConflictError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    receiptThreadId: ThreadId,
    commandThreadId: ThreadId,
  },
) {
  override get message(): string {
    return `Command ${this.commandId} was already handled for thread ${this.receiptThreadId} and cannot be replayed for ${this.commandThreadId}.`;
  }
}

/**
 * A command receipt only proves that this exact command already ran for the
 * thread it was recorded against. Replaying it for a command aimed at another
 * thread would report success for work that never happened there, so the
 * dispatcher rejects the reuse instead (mirrors v1's command-id conflict).
 */
export function canReplayCommandReceipt(
  receiptThreadId: ThreadId,
  commandThreadId: ThreadId,
): boolean {
  return receiptThreadId === commandThreadId;
}

export const OrchestratorV2Error = Schema.Union([
  OrchestratorDispatchError,
  OrchestratorCommandRejectedError,
  OrchestratorProjectionError,
  OrchestratorDomainEventStreamError,
  OrchestratorProviderAdapterError,
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorCommandIdConflictError,
  OrchestratorSubagentThreadReadOnlyError,
  OrchestratorSteerBlockedByQuestionError,
]);
export type OrchestratorV2Error = typeof OrchestratorV2Error.Type;

export interface OrchestratorV2DispatchResult {
  /** A replay must not repeat post-commit work such as grouping a thread. */
  readonly replayed?: true;
  /** An MCP retry walks only children that existed at the original Stop. */
  readonly stopRequestedAt?: string;
  readonly sequence: number;
  readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
}

// A delegation can be retried after its provider or model leaves the catalog.
// Resolving a new target is unnecessary when reading its existing receipt.
type CommandReceiptLookup =
  | OrchestrationV2ServerCommand
  | Pick<
      Extract<OrchestrationV2ServerCommand, { readonly type: "delegated_task.request" }>,
      "type" | "commandId" | "parentThreadId"
    >;

export interface OrchestratorV2Shape {
  readonly resumeQueuedRuns: Effect.Effect<number, OrchestratorV2Error>;
  readonly recoverDelegatedTasks: Effect.Effect<void>;
  readonly recoverDelegatedTask: (threadId: ThreadId, sourceRunId: RunId) => Effect.Effect<void>;
  readonly wasStoppedByParent: (
    thread: OrchestrationV2AppThread,
    requestedAt: DateTime.Utc,
    runId?: RunId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly delegatedTaskResultPending: (
    childThreadId: ThreadId,
    taskId?: NodeId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  /** Only server-owned deadlines and cancellations may follow a named run across a restart. */
  readonly interruptRunFollowingRestart: (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
  ) => Effect.Effect<
    { readonly run: OrchestrationV2Run; readonly dispatch?: OrchestratorV2DispatchResult },
    OrchestratorV2Error
  >;
  /** Read a durable receipt without attempting a new command. */
  readonly getCommandResult: (
    command: CommandReceiptLookup,
  ) => Effect.Effect<Option.Option<OrchestratorV2DispatchResult>, OrchestratorV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, OrchestratorProjectionError>;
  readonly getRunCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, OrchestratorV2Error>;
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, OrchestratorV2Error>;
  readonly hasUnreadSteer: (
    threadId: ThreadId,
    messageId: MessageId,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  /** Wait for all in-flight steers, or one message and the checkpoint blocking its requeue. */
  readonly awaitActiveSteerDelivery: (
    threadId: ThreadId,
    delivery?: { readonly messageId: MessageId; readonly runId: RunId },
  ) => Effect.Effect<void>;
  readonly restartContinuationPending: (run: OrchestrationV2Run) => Effect.Effect<boolean>;
  readonly recoveredQuestionPending: (
    threadId: ThreadId,
    run: OrchestrationV2Run,
    pendingRuntimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  ) => Effect.Effect<boolean, OrchestratorProjectionError>;
  readonly awaitRunInterrupt: (threadId: ThreadId, runId: RunId) => Effect.Effect<void>;
  readonly awaitRestartContinuation: (run: OrchestrationV2Run) => Effect.Effect<void>;
  readonly findAppOwnedTaskThreadId: (
    taskId: NodeId,
  ) => Effect.Effect<ThreadId | null, OrchestratorV2Error>;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, OrchestratorV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, OrchestratorV2Error>;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: Parameters<ProjectionStoreV2["Service"]["getThreadSnapshotWindow"]>[1],
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    OrchestratorV2Error
  >;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>;
  /** See `ProjectionStoreV2Shape.readShellSnapshot`. */
  readonly listActiveShellIndex: () => Effect.Effect<
    ReadonlyArray<ActiveShellIndexEntry>,
    OrchestratorV2Error
  >;
  readonly listActiveSubagentThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    OrchestratorV2Error
  >;
  readonly listAppOwnedChildThreadIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, OrchestratorV2Error>;
  readonly listOlderSettledThreads: (
    query: OlderSettledThreadsQuery,
  ) => Effect.Effect<OlderSettledThreadsListing, OrchestratorV2Error>;
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, OrchestratorV2Error>,
    OrchestratorV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, OrchestratorV2Error>;
  readonly getThreadEventSequence: (
    threadId: ThreadId,
  ) => Effect.Effect<number, OrchestratorV2Error>;
  readonly streamStoredEvents: Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamStoredEventsFrom: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    /** Keep only this type, before the bounded buffer retains anything. */
    readonly eventType?: OrchestrationV2DomainEvent["type"];
  }) => Stream.Stream<OrchestrationV2StoredEvent, OrchestratorV2Error>;
  readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, OrchestratorV2Error>;
}

export class OrchestratorV2 extends Context.Service<OrchestratorV2, OrchestratorV2Shape>()(
  "t3/orchestration-v2/Orchestrator/OrchestratorV2",
) {}

function isBackgroundContinuation(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "notification" | "delegatedCompletion" | "scheduledTaskId"
  >,
): boolean {
  return (
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined ||
    message.scheduledTaskId !== undefined
  );
}

function nextRunOrdinal(projection: Pick<OrchestrationV2ThreadProjection, "runs">): number {
  return projection.runs.length + 1;
}

/**
 * A wake (background notification, delegated task result, restart
 * continuation) carries on the work of the run that started last, so it keeps
 * that work's start. Stamp it when the wake run starts, not when it queues:
 * a queued prompt ahead of it has no start yet, and delegated results jump
 * the queue. Other runs start new work.
 */
function wakeWorkStartedAt(
  runs: ReadonlyArray<OrchestrationV2Run>,
  trigger: {
    readonly notification?: unknown;
    readonly delegatedCompletion?: unknown;
    readonly restartContinuationOfRunId?: RunId | undefined;
  },
): Pick<OrchestrationV2Run, "workStartedAt"> {
  if (
    trigger.notification === undefined &&
    trigger.delegatedCompletion === undefined &&
    trigger.restartContinuationOfRunId === undefined
  ) {
    return {};
  }
  const previous = runs
    .flatMap((run) => (run.startedAt === null ? [] : [{ run, startedAt: run.startedAt }]))
    .toSorted(
      (left, right) =>
        DateTime.Order(right.startedAt, left.startedAt) || right.run.ordinal - left.run.ordinal,
    )[0]?.run;
  return previous === undefined ? {} : { workStartedAt: orchestrationV2RunWorkStartedAt(previous) };
}

export { isNativeMaintenanceCommand } from "./CommandPolicy.ts";

/** A native `/goal` command. It changes the provider's goal, so it never steers a running turn. */
function isGoalCommand(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}): boolean {
  return message.attachments.length === 0 && /^\/goal(?:\s|$)/u.test(message.text.trim());
}

const threadPullRequestLinksEqual = Schema.toEquivalence(Schema.NullOr(ThreadLinkedPullRequest));

function commandThreadId(command: CommandReceiptLookup): ThreadId {
  switch (command.type) {
    case "thread.captain.set":
    case "thread.captain.assign":
    case "thread.group.set":
    case "thread.create":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.delete":
    case "thread.settle":
    case "thread.worktree-cleanup.set":
    case "thread.auto-settle":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.auto-settle.set":
    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.reorder":
    case "thread.active.reorder":
    case "thread.visit":
    case "thread.mark-unread":
    case "thread.issue.set":
    case "thread.metadata.update":
    case "thread.pull-request.merge-settlement":
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.pull-request-link.sync":
    case "thread.pull-request.watch":
    case "thread.pull-request-watch.sync":
    case "thread.pull-request.sync":
    case "thread.title.regeneration.complete":
    case "thread.tool-overrides.set":
    case "thread.runtime-mode.set":
    case "thread.interaction-mode.set":
    case "thread.model-selection.set":
    case "provider-session.detach":
    case "message.dispatch":
    case "notification.delivery.accept":
    case "prepared-run.release":
    case "prepared-run.progress":
    case "prepared-run.claim-branch":
    case "prepared-run.retry":
    case "prepared-run.fail":
    case "run.interrupt":
    case "queued-message.promote-to-steer":
    case "queue.resume":
    case "queued-run.reorder":
    case "queued-run.cancel":
    case "run.output.submit":
    case "queued-run.edit":
    case "runtime-request.respond":
    case "thread.user-input.dismiss":
    case "checkpoint.rollback":
    case "checkpoint.rollback.fail":
    case "thread.background-work.settle":
    case "thread.stop":
    case "provider.switch":
      return command.threadId;
    case "delegated_task.request":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
    case "thread.created.record":
      return command.parentThreadId;
    case "captain_question.record":
    case "captain_status.record":
    case "secret_request.record":
      return command.threadId;
    case "thread.fork":
    case "thread.merge_back":
      return command.targetThreadId;
  }
}

function pendingThreadTitleGenerationEffect(
  commandId: CommandId,
  threadId: ThreadId,
  kind:
    | { readonly type: "initial"; readonly messageId: MessageId }
    | { readonly type: "regenerate" },
): PendingOrchestrationEffectV2 {
  return {
    id: `effect:${commandId}:thread-title.generate`,
    commandId,
    threadId,
    request: { type: "thread-title.generate", kind },
  };
}

/** A resumed queue can make a lower-ordinal run the one currently executing. */
function executingStopTarget(runs: ReadonlyArray<OrchestrationV2Run>) {
  return runs.findLast(
    (run) => run.status === "preparing" || run.status === "starting" || run.status === "running",
  );
}

function delegatedTasksStopEffect(command: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly reason?: string | undefined;
}): PendingOrchestrationEffectV2 {
  return {
    id: `effect:${command.commandId}:delegated-tasks.stop`,
    commandId: command.commandId,
    threadId: command.threadId,
    request: {
      type: "delegated-tasks.stop",
      ...(command.reason === undefined ? {} : { reason: command.reason }),
    },
  };
}

const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

/**
 * Whether a message sent into a delegated child may become a follow-up task the parent hears
 * back from. Besides a person or agent writing to the child, a provider wake counts, such as a
 * background command finishing: the child acts on it after its original result was delivered.
 * A monitor update does not, since it reports progress rather than asking for new work.
 * Dispatch takes the parent's lock for exactly these, because intake writes the parent.
 */
function mayStartSubagentFollowup(
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
): boolean {
  if (command.restartContinuationOfRunId !== undefined) return false;
  if (isCompactionCommandMessage({ role: "user", ...command })) return false;
  return (
    command.notification !== undefined ||
    command.createdBy === "user" ||
    command.creationSource === "mcp" ||
    command.usageLimitContinuationOfRunId !== undefined
  );
}

function followUpOwnerRun(runs: ReadonlyArray<OrchestrationV2Run>): OrchestrationV2Run | null {
  return (
    runs.filter(isBlockingRun).toSorted((a, b) => b.ordinal - a.ordinal)[0] ??
    latestExecutedRun(runs)
  );
}

// A workspace change detaches the session, which can settle the calling run at once. Queuing its
// follow-up in a later command would let a delegated task report its result before that exists.
function metadataUpdateContinuation(
  command: Extract<OrchestrationV2Command, { readonly type: "thread.metadata.update" }>,
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | undefined {
  const continuation = command.continuation;
  if (continuation === undefined) return;
  return {
    type: "message.dispatch",
    commandId: command.commandId,
    threadId: command.threadId,
    messageId: continuation.messageId,
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "agent",
    ...("text" in continuation
      ? { text: continuation.text, creationSource: "mcp" as const }
      : {
          text: "Handoff succeeded. You're in the new worktree. If work remains, continue here. Otherwise, confirm the move and stop.",
          creationSource: "server" as const,
          senderThreadId: command.threadId,
          notification: {
            source: { kind: "system" as const },
            outcome: "updated" as const,
            summary: "Resumed thread",
            sourceRunId: continuation.resumeRunId,
          },
        }),
  };
}

/**
 * A parent thread is "live" for wake purposes while a run is still producing
 * agent output. A run parked at "waiting" is post-terminal drain, so its agent
 * turn is over and a wake is still needed.
 */
function hasLiveRun(projection: Pick<OrchestrationV2ThreadProjection, "runs">): boolean {
  return projection.runs.some(
    (run) => run.status === "preparing" || run.status === "starting" || run.status === "running",
  );
}

/** Carry forward reported news but never the last registration's duration or push fence. */
function initialWatchProgress(watch: ThreadPullRequestWatch | undefined, now: DateTime.Utc) {
  // GitHub timestamps comments to the second. A new comment can predate the
  // watch by a fraction of a second, even if the watch started first.
  const since = DateTime.startOf(now, "second");
  const fresh = { remarksThrough: DateTime.formatIso(since), remarkIds: [] };
  if (!watch) return { awaitingBaseline: "all" as const, ...fresh };
  const {
    startedAt: _started,
    stoppedAt: _stopped,
    requestedAt: _requested,
    until: _until,
    pushedAt: _push,
    checksPending: _pending,
    checksResetId: _reset,
    wakes: _wakes,
    ...progress
  } = watch;
  // A quick restart or a host clock ahead of ours can overlap the last
  // reported second. Keep its IDs so we only report new comments in it.
  return Date.parse(watch.remarksThrough) >= DateTime.toEpochMillis(since)
    ? progress
    : { ...progress, ...fresh };
}

/** The link with its watch replaced, or removed when `watch` is undefined. */
function withPullRequestWatch(
  link: ThreadPullRequestLink,
  watch: ThreadPullRequestWatch | undefined,
): ThreadPullRequestLink {
  const { watch: _previous, ...rest } = link;
  return watch === undefined
    ? { ...rest, ...(link.watch === undefined ? {} : { endedWatch: link.watch }) }
    : { ...rest, watch };
}

/** A legacy single-PR link as a link entry. Re-linking a pull request keeps its watch. */
function legacyPullRequestLink(
  thread: OrchestrationV2AppThread,
  linked: ThreadLinkedPullRequest,
  now: DateTime.Utc,
): ThreadPullRequestLink {
  const key = legacyThreadPullRequestKey(linked);
  return withPullRequestWatch(
    {
      ...key,
      url: linked.url,
      source: "manual",
      linkedAt: DateTime.formatIso(now),
      snapshot: null,
      stack: null,
    },
    threadPullRequestsOf(thread).find((link) => threadPullRequestKeysEqual(link, key))?.watch,
  );
}

export const QUEUED_TURN_START_GRACE_MS = 2 * 60 * 1_000;
export const DELEGATED_CHILD_RUN_WINDOW = 20;
type DelegatedChildControls = ProjectionRecords<
  "runs" | "messages" | "subagents" | "providerThreads" | "turnItems" | "attempts" | "providerTurns"
> & {
  /** Set when `runs` holds only what ran since this run, plus older unfinished and task runs. */
  readonly runsFloor?: OrchestrationV2Run | undefined;
};

/**
 * Callers pass the task's latest work run. A cancel also covers it when the run the cancel stopped
 * can never be a result: it ended before starting, or it completed as a monitor acknowledgement.
 */
function cancelCoversRun(
  controls: Pick<DelegatedChildControls, "runs" | "messages">,
  cancelledRunId: RunId | undefined,
  run: OrchestrationV2Run,
): boolean {
  if (cancelledRunId === run.id) return true;
  if (cancelledRunId === undefined) return false;
  const cancelled = controls.runs.find((candidate) => candidate.id === cancelledRunId);
  if (cancelled === undefined || cancelled.completedAt === null) return false;
  const neverResult =
    cancelled.startedAt === null ||
    (cancelled.status === "completed" &&
      monitorUpdateRunIds(controls.messages, [cancelled]).has(cancelled.id));
  return neverResult && runRanAfter(cancelled, run);
}

function ranSince(run: OrchestrationV2Run, floor: OrchestrationV2Run): boolean {
  return run.id === floor.id || runRanAfter(run, floor);
}

/** The walk back to a report is exact when it stops at a run that ran since the floor. */
function reportRunsRead(
  controls: DelegatedChildControls,
  run: OrchestrationV2Run,
  reportRuns: ReadonlyArray<OrchestrationV2Run>,
): boolean {
  const floor = controls.runsFloor;
  if (floor === undefined || run.status !== "completed") return true;
  const oldest = reportRuns.at(-1) ?? run;
  if (!ranSince(oldest, floor)) return false;
  const monitorRuns = monitorUpdateRunIds(controls.messages, controls.runs);
  return controls.runs.some(
    (candidate) =>
      candidate.id !== run.id &&
      candidate.startedAt !== null &&
      candidate.status !== "rolled_back" &&
      !monitorRuns.has(candidate.id) &&
      runRanAfter(oldest, candidate) &&
      ranSince(candidate, floor),
  );
}

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
): string {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  return taskIds
    .map((taskId) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      // A follow-up gets a fresh task id; the child thread links it to the task delegate_task returned.
      const thread = task?.childThreadId == null ? "" : ` in child thread ${task.childThreadId}`;
      const title = task?.title?.replace(/\s+/g, " ").trim();
      const label =
        task === undefined
          ? `Delegated task ${taskId} reached a terminal state`
          : `Delegated task ${title ? `"${title}" ` : ""}[${task.status}]${thread} (…${taskId.slice(-4)})`;
      if (task?.result != null) {
        const detail = `${label}:\n${task.result}`;
        const bytes = Buffer.byteLength(detail);
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          return detail;
        }
      }
      return `${label}. Use task_status with taskId ${taskId} to read the result.`;
    })
    .join("\n\n");
}

// Startup recovery settles whatever is still missed after this window.
const parentTaskSyncRetry = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
  Schedule.upTo({ duration: Duration.hours(1) }),
);

function isTerminalDelegatedTaskStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function delegatedTaskTerminalStatus(
  status: OrchestrationV2Run["status"],
): OrchestrationV2Subagent["status"] | null {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return status;
    case "rolled_back":
      return "cancelled";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return null;
  }
}

function nextQueuedRun(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">,
): OrchestrationV2Run | undefined {
  return queuedRunsInDeliveryOrder(projection).find(
    (run) => run.queueHeld !== true && !pullRequestWatchWakeAwaitsRead(projection, run),
  );
}

function latestStableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | null {
  return (
    projection.runs
      .filter((run) => run.status === "completed" && run.checkpointId !== null)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null
  );
}

/** A worktree thread whose setup has not produced its worktree yet. */
function sideChatSourceWorktreePending(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
): boolean {
  const latest = latestExecutedRun(projection.runs);
  return (
    projection.thread.worktreePath === null &&
    (latest?.status === "preparing" ||
      latest?.status === "failed" ||
      latest?.status === "interrupted") &&
    latest.workspacePreparation?.type === "worktree"
  );
}

function runForSourcePoint(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "checkpoints">,
  sourcePoint: Extract<
    OrchestrationV2Command,
    { readonly type: "thread.fork" | "thread.merge_back" }
  >["sourcePoint"],
): OrchestrationV2Run | null {
  switch (sourcePoint.type) {
    case "latest_stable":
      return latestStableRun(projection);
    case "run":
      return projection.runs.find((run) => run.id === sourcePoint.runId) ?? null;
    case "checkpoint": {
      const checkpoint = projection.checkpoints.find(
        (candidate) => candidate.id === sourcePoint.checkpointId,
      );
      return checkpoint?.runId === null || checkpoint === undefined
        ? null
        : (projection.runs.find((run) => run.id === checkpoint.runId) ?? null);
    }
  }
}

function providerThreadForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderThread | undefined {
  return run.providerThreadId === null
    ? undefined
    : projection.providerThreads.find((candidate) => candidate.id === run.providerThreadId);
}

function providerTurnForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderTurn | undefined {
  if (run.activeAttemptId === null) {
    return undefined;
  }

  return (
    latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId) ??
    projection.providerTurns.find((turn) => {
      const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
      return attempt?.providerTurnId === turn.id;
    })
  );
}

function contextSourcePointForRun(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "providerTurns" | "attempts"
  >,
  run: OrchestrationV2Run,
): OrchestrationV2ContextSourcePoint {
  const providerThread = providerThreadForRun(projection, run);
  const providerTurn = providerTurnForRun(projection, run);
  return {
    threadId: projection.thread.id,
    runId: run.id,
    ...(run.checkpointId === null ? {} : { checkpointId: run.checkpointId }),
    ...(providerThread?.nativeThreadRef === null || providerThread?.nativeThreadRef === undefined
      ? {}
      : { providerThreadRef: providerThread.nativeThreadRef }),
    ...(providerTurn?.nativeTurnRef === null || providerTurn?.nativeTurnRef === undefined
      ? {}
      : { providerTurnRef: providerTurn.nativeTurnRef }),
  };
}

function pendingForkTransferForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): OrchestrationV2ContextTransfer | undefined {
  return projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

function pendingMergeBackTransfersForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): ReadonlyArray<OrchestrationV2ContextTransfer> {
  return projection.contextTransfers.filter(
    (transfer) =>
      transfer.type === "merge_back" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

function latestContextTransfer(
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): OrchestrationV2ContextTransfer | undefined {
  return transfers.reduce<OrchestrationV2ContextTransfer | undefined>((latest, transfer) => {
    if (latest === undefined) {
      return transfer;
    }
    return DateTime.toEpochMillis(transfer.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
      ? transfer
      : latest;
  }, undefined);
}

export function shouldPrepareLegacyImportHandoff(input: {
  readonly hasCompletedRun: boolean;
  readonly historyOrigin: OrchestrationV2AppThread["historyOrigin"];
  readonly legacyImportItemCount: number;
}): boolean {
  return (
    input.historyOrigin === "v1_import" && !input.hasCompletedRun && input.legacyImportItemCount > 0
  );
}

export function appendContextHandoffId(
  handoffIds: OrchestrationV2ProviderThread["handoffIds"],
  handoffId: OrchestrationV2ContextHandoff["id"] | null,
): OrchestrationV2ProviderThread["handoffIds"] {
  return handoffId === null ? handoffIds : Array.from(new Set([...handoffIds, handoffId]));
}

function startedByScheduledFreshRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
  providerThread: OrchestrationV2ProviderThread,
): boolean {
  const { runs, turnItems } = projection;
  return runs.some(
    (run) =>
      run.ordinal === providerThread.firstRunOrdinal &&
      (isScheduledFreshRun(run, turnItems) ||
        // A fresh-session schedule that launched the thread sent its first run without freshContext;
        // once another run continued that session, it is the thread's conversation.
        (run.ordinal === 1 &&
          providerThread.lastRunOrdinal === run.ordinal &&
          runs.some(
            (other) =>
              other.status !== "queued" &&
              !cancelledBeforeStart(other) &&
              isScheduledFreshRun(other, turnItems) &&
              scheduledRunTaskId(other, turnItems) === scheduledRunTaskId(run, turnItems),
          ))),
  );
}

/** The provider thread a message continues: the active one, unless a fresh-session schedule run started it or it predates the latest fresh start. */
function conversationProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
): OrchestrationV2ProviderThread | undefined {
  const active = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (active === undefined) return active;
  const boundary = contextBoundaryOrdinal(projection);
  // A pre-clear session that is still alive (background work) can become active again on its updates.
  if (
    !startedByScheduledFreshRun(projection, active) &&
    !providerThreadPredatesBoundary(active, boundary)
  ) {
    return active;
  }
  return (
    projection.providerThreads
      .filter(
        (candidate) =>
          candidate.appThreadId === projection.thread.id &&
          candidate.ownerNodeId === null &&
          candidate.lastRunOrdinal !== null &&
          !providerThreadPredatesBoundary(candidate, boundary) &&
          !startedByScheduledFreshRun(projection, candidate),
      )
      .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0] ??
    active
  );
}

/** The session that asked a question, when a fresh scheduled run started it: only it knows what the answer is about. */
function askingScheduledSession(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads" | "runs" | "turnItems">,
  askingProviderThreadId: ProviderThreadId | undefined,
): OrchestrationV2ProviderThread | undefined {
  if (askingProviderThreadId === undefined) return undefined;
  const asking = projection.providerThreads.find(
    (candidate) => candidate.id === askingProviderThreadId,
  );
  return asking !== undefined &&
    startedByScheduledFreshRun(projection, asking) &&
    !providerThreadPredatesBoundary(asking, contextBoundaryOrdinal(projection))
    ? asking
    : undefined;
}

/**
 * Wakes and fresh starts act on the active session; a message continues the conversation. A
 * delegated task's completion goes back to the session its dispatching run ran on, and a resumed
 * run stays on its own.
 */
function dispatchProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
  message: Pick<
    OrchestrationV2ConversationMessage,
    "notification" | "delegatedCompletion" | "askingProviderThreadId"
  > & {
    readonly manualContinuationOfRunId?: RunId | undefined;
    readonly usageLimitContinuationOfRunId?: RunId | undefined;
  },
  freshContext: boolean,
): OrchestrationV2ProviderThread | undefined {
  if (freshContext || message.notification !== undefined) {
    return projection.providerThreads.find(
      (candidate) => candidate.id === projection.thread.activeProviderThreadId,
    );
  }
  const asking = askingScheduledSession(projection, message.askingProviderThreadId);
  if (asking !== undefined) return asking;
  const parentRunId =
    message.delegatedCompletion?.parentRunId ??
    message.manualContinuationOfRunId ??
    message.usageLimitContinuationOfRunId;
  const parentProviderThreadId =
    parentRunId === undefined
      ? undefined
      : projection.runs.find((run) => run.id === parentRunId)?.providerThreadId;
  const parentProviderThread = projection.providerThreads.find(
    (candidate) => candidate.id === parentProviderThreadId,
  );
  return parentProviderThread !== undefined &&
    !providerThreadPredatesBoundary(parentProviderThread, contextBoundaryOrdinal(projection))
    ? parentProviderThread
    : conversationProviderThread(projection);
}

/** A provider that hosts one native thread per session (Claude) keeps the old conversation alive otherwise. */
function sessionsReleasedByFreshContext(
  projection: Pick<OrchestrationV2ThreadProjection, "providerSessions">,
  activeProviderThread: OrchestrationV2ProviderThread | undefined,
): ReadonlyArray<OrchestrationV2ProviderSession> {
  const sessionId = activeProviderThread?.providerSessionId ?? null;
  return projection.providerSessions.filter(
    (session) =>
      session.id === sessionId &&
      session.status !== "stopped" &&
      session.status !== "error" &&
      !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession,
  );
}

/** Ending a session that runs background agents or commands would end them. */
function sessionHasBackgroundWork(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  session: Pick<OrchestrationV2ProviderSession, "id">,
): boolean {
  return projection.providerThreads.some(
    (providerThread) =>
      providerThread.providerSessionId === session.id &&
      (providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
  );
}

const FRESH_CONTEXT_DETACH_REASON = "Started a fresh session.";

function rootProviderThreadsForProvider(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "providerThreads" | "thread" | "runs" | "turnItems"
  >,
  providerInstanceId: ModelSelection["instanceId"],
): ReadonlyArray<OrchestrationV2ProviderThread> {
  const boundary = contextBoundaryOrdinal(projection);
  return projection.providerThreads
    .filter(
      (providerThread) =>
        providerThread.providerInstanceId === providerInstanceId &&
        providerThread.appThreadId === projection.thread.id &&
        providerThread.ownerNodeId === null &&
        !providerThreadPredatesBoundary(providerThread, boundary),
    )
    .toSorted(
      (left, right) =>
        (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0) ||
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
    );
}

// Failed and interrupted turns still contain conversation the next provider needs.
// Queued, cancelled, and rolled-back runs must not be replayed as conversation.
function isHandoffSourceRun(run: OrchestrationV2Run): boolean {
  return run.status === "completed" || run.status === "failed" || run.status === "interrupted";
}

function lastDeliveredRunForProviderThread(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
  providerThreadId: OrchestrationV2ProviderThread["id"],
): OrchestrationV2Run | undefined {
  return projection.runs.findLast(
    (run) =>
      isHandoffSourceRun(run) &&
      run.providerThreadId === providerThreadId &&
      (run.status === "completed" ||
        projection.providerTurns.some((turn) => turn.runAttemptId === run.activeAttemptId)),
  );
}

function cancelledAppOwnedTask(
  task: OrchestrationV2Subagent,
  now: DateTime.Utc,
): OrchestrationV2Subagent {
  return {
    ...task,
    status: "cancelled",
    completedAt: now,
    updatedAt: now,
    completionDelivery: { state: "disposed", observedByRunId: null },
  };
}

const hasRunningDelegatedTasks = (subagents: ReadonlyArray<OrchestrationV2Subagent>) =>
  subagents.some(
    (task) =>
      task.origin === "app_owned" &&
      task.childThreadId !== null &&
      isOrchestrationV2WorkActive(task.status),
  );

const makeOrchestrator = Effect.fn("orchestrationV2.Orchestrator.layer")(function* () {
  const checkpointService = yield* CheckpointServiceV2;
  const commandPolicy = yield* CommandPolicyV2;
  const contextHandoffService = yield* ContextHandoffServiceV2;
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* CommandReceiptStoreV2;
  const idAllocator = yield* IdAllocatorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projectionStore = yield* ProjectionStoreV2;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const nextTurnItemOrdinal = (
    projection: Pick<OrchestrationV2ThreadProjection, "thread"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "turnItems">>,
  ) =>
    projectionStore.getNextTurnItemOrdinal(projection.thread.id).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: projection.thread.id, cause }),
      ),
      Effect.map((next) =>
        (projection.turnItems ?? []).reduce(
          (ordinal, item) => Math.max(ordinal, item.ordinal + 1),
          next,
        ),
      ),
    );

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providerAdapters = yield* ProviderAdapterRegistryV2;
  const continuationRequests = yield* ProviderContinuationRequests;
  const providerSessions = yield* ProviderSessionManagerV2;
  const providerSwitchService = yield* ProviderSwitchServiceV2;
  const runtimePolicy = yield* RuntimePolicyV2;
  const threadForkService = yield* ThreadForkServiceV2;
  const threadDispatch = yield* ThreadCommandExecutor;
  const messageIntake = yield* makeKeyedSerialExecutor<ThreadId>();
  const settingsService = yield* ServerSettingsService;
  const groupChanges = yield* Semaphore.make(1);
  const findThread = (threadId: ThreadId) =>
    projectionStore.getThread(threadId).pipe(
      Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed(null)),
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
    );

  const resolveThreadLockPath = (threadId: ThreadId) =>
    Effect.gen(function* () {
      let thread = yield* projectionStore.getThread(threadId);
      const visited = new Set<ThreadId>();
      while (
        thread.lineage.sideChat !== true &&
        thread.lineage.relationshipToParent === "subagent" &&
        thread.lineage.parentThreadId !== null &&
        !visited.has(thread.id)
      ) {
        visited.add(thread.id);
        thread = yield* projectionStore.getThread(thread.lineage.parentThreadId);
      }
      // A side chat and its subagents share the parent's lock, so delegation and side chat
      // commands cannot race the parent's delete cascade.
      const owner = sideChatParentThreadId(thread.lineage);
      if (owner !== null) return [owner] as const;
      visited.add(thread.id);
      return [...visited];
    }).pipe(
      Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed([threadId])),
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
    );
  const resolveThreadLockOwner = (threadId: ThreadId) =>
    resolveThreadLockPath(threadId).pipe(Effect.map((path) => path[0]!));
  const withThreadLock = <A, E, R>(threadId: ThreadId, effect: Effect.Effect<A, E, R>) =>
    resolveThreadLockOwner(threadId).pipe(
      Effect.flatMap((owner) => threadDispatch.withLock(owner, effect)),
    );

  const mapDispatchError =
    (command: OrchestrationV2ServerCommand) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, OrchestratorDispatchError, R> =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

  const mapDelegatedCompletionError = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorDispatchError({
            commandId: CommandId.make("command:system:delegated-completion-delivery"),
            commandType: "delegated_task.completion-delivery",
            cause,
          }),
      ),
    );

  const providerSessionIdFor = (input: {
    readonly adapter: ProviderAdapterV2Shape;
    readonly providerInstanceId: ProviderInstanceId;
    readonly threadId: ThreadId;
  }) =>
    input.adapter.getCapabilities().pipe(
      Effect.flatMap((capabilities) =>
        capabilities.sessions.supportsMultipleProviderThreadsPerSession
          ? Effect.succeed(
              idAllocator.derive.providerSession({
                providerInstanceId: input.providerInstanceId,
              }),
            )
          : idAllocator.allocate.providerSession({
              providerInstanceId: input.providerInstanceId,
              threadId: input.threadId,
            }),
      ),
    );

  const enforceCommandPolicy =
    (command: OrchestrationV2Command) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, OrchestratorDispatchError, R> =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

  type EventWithoutId<Event = OrchestrationV2DomainEvent> = Event extends OrchestrationV2DomainEvent
    ? Omit<Event, "id">
    : never;

  const makeEvent = <Event extends OrchestrationV2DomainEvent>(
    command: OrchestrationV2ServerCommand,
    event: EventWithoutId<Event>,
  ) =>
    Effect.gen(function* () {
      const eventId = yield* mapDispatchError(command)(
        idAllocator.allocate.event({
          threadId: event.threadId,
          commandId: command.commandId,
        }),
      );
      return {
        ...event,
        id: eventId,
      } as Event;
    });

  const emit =
    (events: Ref.Ref<Array<OrchestrationV2DomainEvent>>, command: OrchestrationV2ServerCommand) =>
    <Event extends OrchestrationV2DomainEvent>(event: EventWithoutId<Event>) =>
      Effect.gen(function* () {
        const withId = yield* makeEvent(command, event);
        yield* Ref.update(events, (existing) => [...existing, withId]);
        return withId;
      });

  // A message can arrive before an unbound worktree launch fails. Keep it out of
  // the active queue until the user retries setup or explicitly chooses local.
  const setWorkspaceQueueHeld = (
    emitEvent: ReturnType<typeof emit>,
    runs: ReadonlyArray<OrchestrationV2Run>,
    now: DateTime.Utc,
    held: boolean,
  ) =>
    Effect.gen(function* () {
      for (const run of runs) {
        if (run.status !== "queued" || (run.queueHeld === true) === held) continue;
        yield* emitEvent({
          type: "run.updated",
          threadId: run.threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, queueHeld: held },
        });
      }
    });

  // Command decisions need control records, not historical assistant/tool output.
  // Handoff preparation explicitly reads its history after choosing a strategy.
  const readCommandProjection = (threadId: ThreadId) =>
    projectionStore
      .getThreadRecords(
        threadId,
        [
          "runs",
          "attempts",
          "nodes",
          "subagents",
          "providerSessions",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "messages",
          "turnItems",
          "checkpointScopes",
          "contextTransfers",
        ],
        { turnItemTypes: ["user_message", "error"], messageRoles: ["user"] },
      )
      .pipe(
        Effect.map((records): OrchestrationV2ThreadProjection => ({
          ...records,
          checkpoints: [],
          plans: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: records.thread.updatedAt,
        })),
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );

  const readHandoffItems = (threadId: ThreadId, runIds?: ReadonlyArray<RunId | null>) =>
    projectionStore
      .getHandoffItems(threadId, runIds)
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));

  const getProjectionWithPendingEvents = (
    threadId: ThreadId,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const pending = (yield* Ref.get(events)).filter((event) => event.threadId === threadId);
      const stored = yield* Effect.option(readCommandProjection(threadId));
      let projection: OrchestrationV2ThreadProjection;
      if (Option.isSome(stored)) {
        projection = stored.value;
      } else {
        const created = pending.find(
          (
            event,
          ): event is Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }> =>
            event.type === "thread.created",
        );
        if (created === undefined) {
          return yield* new OrchestratorProjectionError({ threadId });
        }
        projection = emptyProjection(created);
      }

      for (const event of pending) {
        if (event.type === "thread.created" && projection.thread.id === event.payload.id) {
          projection = { ...projection, thread: event.payload, updatedAt: event.occurredAt };
          continue;
        }
        projection = applyToProjection(projection, event);
      }
      return projection;
    });

  const makeSystemEvent = <Event extends OrchestrationV2DomainEvent>(
    event: EventWithoutId<Event>,
  ) =>
    Effect.gen(function* () {
      const eventId = yield* idAllocator.allocate.event({
        threadId: event.threadId,
      });
      return {
        ...event,
        id: eventId,
      } as Event;
    });

  const writeSystemEvents = (
    events: ReadonlyArray<EventWithoutId>,
    effects: ReadonlyArray<PendingOrchestrationEffectV2> = [],
    updateDelegatedCompletionOnlyRunId?: RunId,
  ) =>
    Effect.gen(function* () {
      const withIds = yield* Effect.forEach(events, (event) =>
        makeSystemEvent<OrchestrationV2DomainEvent>(event),
      );
      yield* eventSink.writeWithEffects({
        events: withIds,
        effects,
        ...(updateDelegatedCompletionOnlyRunId === undefined
          ? {}
          : { updateDelegatedCompletionOnlyRunId }),
      });
    });

  const awaitActiveSteerDelivery = Effect.fn("Orchestrator.awaitActiveSteerDelivery")(
    function* (
      threadId: ThreadId,
      delivery?: { readonly messageId: MessageId; readonly runId: RunId },
    ) {
      const effectIds = yield* effectOutbox.listUnsettledSteerEffectIds(
        threadId,
        delivery?.messageId,
      );
      yield* Effect.forEach(effectIds, effectOutbox.awaitSettled, { discard: true });
      // A host turn awaiting checkpoint capture is not terminal yet.
      if (delivery !== undefined) {
        yield* effectOutbox.awaitSettled(`effect:checkpoint.capture:${delivery.runId}`);
      }
    },
    (effect) => Effect.ignore(effect),
  );

  const isUnreadSteer = (item: OrchestrationV2TurnItem) =>
    item.type === "user_message" &&
    item.status === "pending" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer");

  const completionDeliveryRun = (
    projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs">,
    delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
  ) => {
    if (delivery == null) return undefined;
    const message = projection.messages.find((candidate) => candidate.id === delivery.messageId);
    return projection.runs.find((candidate) => candidate.id === message?.runId);
  };

  const completionDeliveryMessage = (
    projection: Pick<OrchestrationV2ThreadProjection, "messages">,
    delivery: OrchestrationV2DelegatedCompletionDelivery | null | undefined,
  ) =>
    delivery === null || delivery === undefined
      ? undefined
      : projection.messages.find((candidate) => candidate.id === delivery.messageId);

  /** The parent records `planDelegatedCompletionDelivery` reads for one task: its run, and the queued wake's message, run and tasks. */
  const readDelegatedCompletionPlanRecords =
    /* The delegated task operation that calls this owns the span. */
    Effect.fnUntraced(function* (parentThreadId: ThreadId, task: OrchestrationV2Subagent) {
      const {
        thread,
        runs: [parentRun],
      } = yield* projectionStore.getThreadRecords(parentThreadId, ["runs"], {
        runIds: task.runId === null ? [] : [task.runId],
      });
      const delivery = parentRun?.delegatedCompletion?.delivery;
      if (delivery == null) return { thread, parentRun, runs: [], messages: [], subagents: [] };
      const { messages } = yield* projectionStore.getThreadRecords(parentThreadId, ["messages"], {
        messageIds: [delivery.messageId],
        messageRoles: ["user"],
      });
      const deliveryRunId = messages[0]?.runId;
      const { runs, subagents } = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["runs", "subagents"],
        {
          runIds: deliveryRunId == null ? [] : [deliveryRunId],
          subagentIds: [...delivery.taskIds, task.id],
        },
      );
      return { thread, parentRun, runs, messages, subagents };
    });

  // Per thread and parent run: tasks out of retries because the provider would not cancel its
  // background work, and whether that work was seen running. Not stored: startup recovery offers
  // reserved wakes again.
  const heldDelegatedWakes = new Map<
    ThreadId,
    ReadonlyMap<
      RunId,
      { readonly taskIds: ReadonlySet<OrchestrationV2Subagent["id"]>; readonly workSeen: boolean }
    >
  >();

  const offerDelegatedCompletionDelivery =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (threadId: ThreadId, parentRunId: RunId) {
      const controls = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runIds: [parentRunId],
      });
      const parentRun = controls.runs[0];
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        cohort?.disposition !== "open" ||
        delivery == null ||
        delivery.taskIds.length === 0 ||
        controls.thread.archivedAt !== null ||
        controls.thread.deletedAt !== null
      )
        return;
      // Only a repeat waits: a result that joined since is tried now and carries the held ones.
      const held = heldDelegatedWakes.get(threadId)?.get(parentRunId);
      if (held !== undefined && delivery.taskIds.every((id) => held.taskIds.has(id))) return;
      const messages = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds: [delivery.messageId],
      });
      const message = messages.messages[0];
      if (message !== undefined) {
        if (message.delegatedCompletion === undefined || message.runId === null) return;
        const runs = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
          runIds: [message.runId],
        });
        const run = runs.runs[0];
        const turns = yield* projectionStore.getThreadRecords(threadId, ["providerTurns"], {
          providerTurnAttemptIds: run?.activeAttemptId == null ? [] : [run.activeAttemptId],
        });
        if (!isUndeliveredMailboxSteer({ ...messages, ...runs, ...turns }, delivery.messageId))
          return;
      }
      const projection = yield* projectionStore.getThreadRecords(threadId, ["providerThreads"]);
      const providerThread =
        parentRun.providerThreadId === null
          ? undefined
          : projection.providerThreads.find(
              (candidate) => candidate.id === parentRun.providerThreadId,
            );
      if (providerThread === undefined) {
        return;
      }
      yield* continuationRequests.offer({
        threadId,
        providerThreadId: providerThread.id,
        driver: providerThread.driver,
        detail: null,
        delivery: "message_text",
        delegatedCompletion: {
          parentRunId,
          generation: delivery.generation,
          messageId: delivery.messageId,
        },
      });
    });

  const offerDelegatedCompletionDeliveries = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
      for (const run of projection.runs) {
        if (
          run.delegatedCompletion?.delivery !== undefined &&
          run.delegatedCompletion.delivery !== null
        ) {
          yield* offerDelegatedCompletionDelivery(threadId, run.id);
        }
      }
    });

  const offerChildTaskDeliveries =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (parentThreadId: ThreadId, childThreadId: ThreadId) {
      // A task's wake lives on the run that requested it; the parent's other wakes are not this child's.
      const { subagents } = yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
        subagentChildThreadIds: [childThreadId],
      });
      const parentRunIds = new Set(
        subagents.flatMap((task) =>
          task.childThreadId === childThreadId && task.runId !== null ? [task.runId] : [],
        ),
      );
      for (const parentRunId of parentRunIds) {
        yield* offerDelegatedCompletionDelivery(parentThreadId, parentRunId);
      }
    });

  /** Marks a wake the provider received delivered and reserves the next one for pending siblings. */
  const emitQueuedRunCancellation = (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const rootNode =
        input.run.rootNodeId === null
          ? undefined
          : input.projection.nodes.find((candidate) => candidate.id === input.run.rootNodeId);
      const attempt =
        input.run.activeAttemptId === null
          ? undefined
          : input.projection.attempts.find(
              (candidate) => candidate.id === input.run.activeAttemptId,
            );
      const emitEvent = emit(input.events, input.command);
      yield* emitEvent({
        type: "run.updated",
        threadId: input.run.threadId,
        runId: input.run.id,
        ...(input.run.rootNodeId === null ? {} : { nodeId: input.run.rootNodeId }),
        providerInstanceId: input.run.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...input.run,
          status: "cancelled",
          queuePosition: null,
          completedAt: input.now,
        },
      });
      if (attempt !== undefined && rootNode !== undefined) {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: input.run.threadId,
          runId: input.run.id,
          nodeId: rootNode.id,
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...attempt,
            status: "cancelled",
            completedAt: input.now,
          },
        });
      }
      if (rootNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: input.run.threadId,
          runId: input.run.id,
          nodeId: rootNode.id,
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...rootNode,
            status: "cancelled",
            completedAt: input.now,
          },
        });
      }
    });

  const failQueuedRunStart = (threadId: ThreadId, cause: unknown) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore.getThreadRecords(
        threadId,
        ["runs", "nodes", "attempts", "providerThreads", "turnItems", "messages"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      const queuedRun = nextQueuedRun(projection);
      if (queuedRun === undefined) return;
      const now = yield* DateTime.now;
      const rootNode = projection.nodes.find((node) => node.id === queuedRun.rootNodeId);
      const attempt = projection.attempts.find((entry) => entry.id === queuedRun.activeAttemptId);
      const providerThread = projection.providerThreads.find(
        (entry) => entry.id === queuedRun.providerThreadId,
      );
      const handoffUnsupported =
        typeof cause === "object" &&
        cause !== null &&
        "_tag" in cause &&
        cause._tag === "CommandPolicyCapabilityUnsupportedError";
      const failureCause =
        typeof cause === "object" &&
        cause !== null &&
        "_tag" in cause &&
        cause._tag === "OrchestratorDispatchError" &&
        "cause" in cause
          ? cause.cause
          : cause;
      const failure = makeProviderFailure({
        cause: failureCause,
        code: handoffUnsupported ? "context_handoff_unsupported" : "queued_start_failed",
        class: handoffUnsupported ? "validation_error" : "unknown",
      });
      yield* writeSystemEvents([
        ...(attempt !== undefined && rootNode !== undefined
          ? [
              {
                type: "run-attempt.updated" as const,
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...attempt, status: "failed" as const, completedAt: now },
              },
            ]
          : []),
        ...(rootNode === undefined
          ? []
          : [
              {
                type: "node.updated" as const,
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...rootNode, status: "failed" as const, completedAt: now },
              },
            ]),
        ...(rootNode === undefined || providerThread === undefined
          ? []
          : [
              {
                type: "turn-item.updated" as const,
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: {
                  id: idAllocator.derive.turnItemFromProviderItem({
                    driver: providerThread.driver,
                    nativeItemId: `queued-start-failure:${queuedRun.id}`,
                  }),
                  threadId,
                  runId: queuedRun.id,
                  nodeId: rootNode.id,
                  providerThreadId: providerThread.id,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: yield* nextTurnItemOrdinal(projection),
                  status: "failed" as const,
                  title: "Queued provider could not start",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "error" as const,
                  failure,
                },
              },
            ]),
        {
          type: "run.updated",
          threadId,
          runId: queuedRun.id,
          ...(rootNode === undefined ? {} : { nodeId: rootNode.id }),
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: { ...queuedRun, status: "failed", queuePosition: null, completedAt: now },
        },
      ]);
    });

  const isStaleQuestionWake = Effect.fn("Orchestrator.isStaleQuestionWake")(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">,
    messageId: MessageId,
    notification: OrchestrationV2ThreadProjection["messages"][number]["notification"],
  ) {
    // Another message told the captain of its moved threads already, or the moves were undone.
    if (messageId.startsWith("message:captain-moved:")) {
      const threadId = projection.thread.id;
      const untold = yield* readUntoldMoves(projectionStore, threadId, messageId).pipe(
        Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
      );
      return untold.every(({ captainThread }) => captainThread.said !== undefined);
    }
    if (notification?.source.kind !== "delegated_task" || notification.outcome !== "updated")
      return false;
    const source = notification.source;
    const threadId = projection.thread.id;
    const task =
      projection.subagents.find((candidate) => source.taskIds.includes(candidate.id)) ??
      // Command projections omit settled tasks whose result was already handed over.
      (yield* projectionStore
        .getThreadRecords(threadId, ["subagents"], { subagentIds: source.taskIds })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))))
        .subagents[0];
    // An unknown task gives no evidence the question is obsolete.
    if (task === undefined) return false;
    const childThreadId = task.childThreadId;
    if (isTerminalDelegatedTaskStatus(task.status)) return true;
    if (childThreadId === null) return true;
    if (!messageId.startsWith(`message:delegated-task-question:${threadId}:`)) return false;
    const child = yield* projectionStore
      .getThreadRecords(childThreadId, ["runtimeRequests"], { runtimeRequestStatuses: ["pending"] })
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
        ),
      );
    return !child.runtimeRequests.some(
      (request) =>
        request.kind === "user_input" &&
        request.status === "pending" &&
        messageId === `message:delegated-task-question:${threadId}:${request.id}`,
    );
  });

  // A check or idle compaction may finish without showing anything. Remember the
  // previous visible result at start, including delayed starts when the queue drains.
  const threadWithLastResult = Effect.fn("Orchestrator.threadWithLastResult")(function* (
    {
      thread,
      runs,
      messages,
    }: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">,
    message: Pick<OrchestrationV2ConversationMessage, "scheduledTaskId" | "idleCompaction">,
  ) {
    if (message.scheduledTaskId === undefined && message.idleCompaction === undefined)
      return thread;
    const previous = runs.findLast((run) => run.status === "completed");
    if (
      previous?.completedAt == null ||
      runs.some(isBlockingRun) ||
      thread.settledOverride === "settled" ||
      (thread.settledOverride === null &&
        thread.unsettledAt != null &&
        DateTime.isLessThanOrEqualTo(previous.completedAt, thread.unsettledAt))
    )
      return thread;

    const prompt = messages.find((candidate) => candidate.id === previous.userMessageId);
    if (prompt === undefined || prompt.scheduledTaskId !== undefined || idleCompactionOf(prompt)) {
      const records = yield* projectionStore
        .getThreadRecords(thread.id, ["messages", "turnItems"], {
          messageRunIds: [previous.id],
          turnItemRunIds: [previous.id],
          turnItemTypes: ["dynamic_tool", "compaction"],
          turnItemStatuses: ["completed", "failed"],
        })
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: thread.id, cause }),
          ),
        );
      if (isSilentRunForShell(previous, records) || isQuietRunForShell(previous, records)) {
        return thread;
      }
    }
    return { ...thread, lastResultAt: previous.completedAt };
  });

  const startNextQueuedRun = (threadId: ThreadId, options?: { readonly failedRunId?: RunId }) =>
    Effect.gen(function* () {
      // Every terminal run checks the queue. Only a deliverable queued run
      // needs the transcript for provider handoff and legacy import context.
      if (!(yield* projectionStore.canStartQueuedRun(threadId))) return;
      let projection = yield* readCommandProjection(threadId);
      if (
        projection.thread.archivedAt !== null ||
        projection.thread.deletedAt !== null ||
        projection.runs.some(isBlockingRun) ||
        pendingWorktreeSetup(projection.runs, projection.thread.worktreePath) !== undefined
      ) {
        return;
      }

      // The limit already stopped this thread. Starting the queue would send
      // every waiting message and drop it from the queue as each one fails.
      const sessionError =
        projection.providerSessions
          .filter((session) => session.providerInstanceId === projection.thread.providerInstanceId)
          .toSorted(
            (left, right) =>
              DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
          )[0]?.lastError ?? null;
      if (usageLimitBlockedRun(projection.runs, projection.turnItems, sessionError) !== null) {
        return;
      }
      let storedQueuedRun = nextQueuedRun(projection);
      while (
        storedQueuedRun !== undefined &&
        (isStalePullRequestWatchWake(projection, storedQueuedRun) ||
          (yield* isStaleQuestionWake(
            projection,
            storedQueuedRun.userMessageId,
            projection.messages.find((message) => message.id === storedQueuedRun?.userMessageId)
              ?.notification,
          ).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to check a queued task question", { threadId, cause }).pipe(
                Effect.as(false),
              ),
            ),
          )))
      ) {
        yield* writeSystemEvents(
          queuedRunCancellationEvents(projection, storedQueuedRun, yield* DateTime.now),
        );
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = nextQueuedRun(projection);
      }
      // A wake that outlived some of its pull requests tells only the current ones.
      const currentWake =
        storedQueuedRun === undefined
          ? undefined
          : currentPullRequestWatchWake(projection, storedQueuedRun);
      if (storedQueuedRun !== undefined && currentWake !== undefined) {
        const now = yield* DateTime.now;
        yield* writeSystemEvents([
          {
            type: "message.updated",
            threadId,
            runId: storedQueuedRun.id,
            ...(storedQueuedRun.rootNodeId === null ? {} : { nodeId: storedQueuedRun.rootNodeId }),
            providerInstanceId: storedQueuedRun.providerInstanceId,
            occurredAt: now,
            payload: { ...currentWake, updatedAt: now },
          },
        ]);
        const runId = storedQueuedRun.id;
        projection = yield* readCommandProjection(threadId);
        storedQueuedRun = projection.runs.find((run) => run.id === runId);
      }
      const queuedRun = storedQueuedRun;
      if (queuedRun === undefined) return;
      // A provider that just failed will likely fail the next message too.
      // Hold the queue so the user decides when to resume it. Validation
      // failures (setup, unsupported handoff) belong to that message alone,
      // and a message queued for another provider is how users recover.
      const failedRun = latestExecutedRun(projection.runs);
      const failureClass =
        failedRun?.id === options?.failedRunId
          ? latestRootProviderFailure(failedRun, projection.turnItems)?.class
          : undefined;
      if (
        failureClass !== undefined &&
        failureClass !== "validation_error" &&
        failedRun?.providerInstanceId === queuedRun.providerInstanceId
      ) {
        const now = yield* DateTime.now;
        yield* writeSystemEvents(
          projection.runs
            .filter((run) => run.status === "queued")
            .map((run) => ({
              type: "run.updated" as const,
              threadId,
              runId: run.id,
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: { ...run, queueHeld: true },
            })),
        );
        return;
      }
      const rootNodeId = queuedRun.rootNodeId;
      const attemptId = queuedRun.activeAttemptId;
      const providerThreadId = queuedRun.providerThreadId;
      if (rootNodeId === null || attemptId === null || providerThreadId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: CommandId.make(`command:system:start-queued:${queuedRun.id}`),
          commandType: "message.dispatch",
          cause: `Queued run ${queuedRun.id} is missing execution identity.`,
        });
      }

      const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
      const attempt = projection.attempts.find((candidate) => candidate.id === attemptId);
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      const legacyQueuedTurnItem = projection.turnItems.find(
        (
          candidate,
        ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
          candidate.type === "user_message" &&
          candidate.runId === queuedRun.id &&
          candidate.messageId === queuedRun.userMessageId,
      );
      const storedProviderThread = projection.providerThreads.find(
        (candidate) => candidate.id === providerThreadId,
      );
      const storedCheckpointScope = projection.checkpointScopes.find(
        (scope) => scope.id === rootNode?.checkpointScopeId,
      );
      if (
        rootNode === undefined ||
        attempt === undefined ||
        queuedMessage === undefined ||
        storedProviderThread === undefined ||
        (rootNode.checkpointScopeId !== null && storedCheckpointScope === undefined)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: CommandId.make(`command:system:start-queued:${queuedRun.id}`),
          commandType: "message.dispatch",
          cause: `Queued run ${queuedRun.id} is missing projection state.`,
        });
      }

      const commandId = CommandId.make(`command:system:start-queued:${queuedRun.id}`);
      const now = yield* DateTime.now;
      const selectionChanged = !modelSelectionsEqual(
        projection.thread.modelSelection,
        queuedRun.modelSelection,
      );
      const switchPlan = selectionChanged
        ? yield* providerSwitchService
            .plan({ projection, targetModelSelection: queuedRun.modelSelection })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId,
                    commandType: "message.dispatch",
                    cause,
                  }),
              ),
            )
        : null;
      const freshContext = queuedRun.freshContext === true;
      const activeProviderThread = dispatchProviderThread(projection, queuedMessage, freshContext);
      const contextBoundary = freshContext ? queuedRun.ordinal : contextBoundaryOrdinal(projection);
      const canResumeAcrossInstances =
        !freshContext &&
        switchPlan?.instanceChanged === true &&
        switchPlan.transition.type === "restart_and_resume" &&
        activeProviderThread !== undefined &&
        activeProviderThread.nativeThreadRef !== null;
      const targetAdapter = yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause,
            }),
        ),
      );
      // The queue reserved a provider thread when the message queued. A fresh run that started
      // or was cancelled since then moves the conversation, so pick the target now.
      const followsLatestContext =
        !freshContext &&
        (providerThreadPredatesBoundary(storedProviderThread, contextBoundary) ||
          (queuedMessage.notification === undefined &&
            activeProviderThread !== undefined &&
            activeProviderThread.id !== storedProviderThread.id &&
            startedByScheduledFreshRun(projection, storedProviderThread) &&
            !startedByScheduledFreshRun(projection, activeProviderThread)));
      const targetProviderThread = followsLatestContext
        ? activeProviderThread?.providerInstanceId === queuedRun.providerInstanceId &&
          !providerThreadPredatesBoundary(activeProviderThread, contextBoundary)
          ? activeProviderThread
          : rootProviderThreadsForProvider(projection, queuedRun.providerInstanceId)[0]
        : freshContext &&
            // The reserved row belongs to the instance the run queued on, which may have changed.
            (storedProviderThread.providerInstanceId !== queuedRun.providerInstanceId ||
              storedProviderThread.firstRunOrdinal !== null ||
              storedProviderThread.nativeThreadRef !== null)
          ? undefined
          : storedProviderThread;
      const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
        id: idAllocator.derive.providerThread({
          driver: targetAdapter.driver,
          // The queue reserved `pending:<run>` for this run; another run may have taken it.
          nativeThreadId: freshContext
            ? `pending:${queuedRun.id}:fresh`
            : `pending:${queuedRun.id}`,
        }),
        driver: targetAdapter.driver,
        providerInstanceId: queuedRun.providerInstanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "not_loaded",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const deliveryProviderThread =
        canResumeAcrossInstances && activeProviderThread !== undefined
          ? {
              ...queuedProviderThread,
              nativeThreadRef: activeProviderThread.nativeThreadRef,
              nativeConversationHeadRef: activeProviderThread.nativeConversationHeadRef,
              nativeMetadata: activeProviderThread.nativeMetadata,
            }
          : queuedProviderThread;
      const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId,
              commandType: "message.dispatch",
              cause,
            }),
        ),
      );
      const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
      const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
      const targetLastCompletedRun = lastDeliveredRunForProviderThread(
        projection,
        queuedProviderThread.id,
      );
      const coveredRuns =
        freshContext ||
        canResumeAcrossInstances ||
        latestHandoffRun === undefined ||
        latestHandoffRun.providerInstanceId === queuedRun.providerInstanceId
          ? []
          : projection.runs.filter(
              (run) =>
                isHandoffSourceRun(run) &&
                runAfterContextBoundary(projection, run, contextBoundary) &&
                run.ordinal > (targetLastCompletedRun?.ordinal ?? 0) &&
                run.ordinal <= latestHandoffRun.ordinal,
            );
      const needsFullContext = deliveryProviderThread.nativeThreadRef === null;
      const legacyImportItems =
        projection.thread.historyOrigin === "v1_import" && contextBoundary === 0
          ? yield* readHandoffItems(threadId, [null])
          : [];
      const handoffStrategy = needsFullContext
        ? ("full_thread_summary" as const)
        : ("delta_since_target_last_seen" as const);
      const transferId =
        coveredRuns.length === 0
          ? null
          : yield* idAllocator.allocate
              .contextTransfer({
                sourceThreadId: threadId,
                targetThreadId: threadId,
                type: "provider_handoff",
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              );
      if (transferId !== null) {
        yield* commandPolicy.ensureContextHandoff({
          commandId,
          threadId,
          providerInstanceId: queuedRun.providerInstanceId,
          capabilities: targetCapabilities,
          strategy: needsFullContext ? "full_thread_summary" : "delta_context",
        });
      }
      const handoff =
        transferId === null || latestHandoffRun === undefined
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId,
                targetRunId: queuedRun.id,
                transferId,
                fromProviderThreadIds: Array.from(
                  new Set(
                    coveredRuns.flatMap((run) =>
                      run.providerThreadId === null ? [] : [run.providerThreadId],
                    ),
                  ),
                ),
                toProviderThreadId: queuedProviderThread.id,
                fromProviderInstanceId: latestHandoffRun.providerInstanceId,
                toProviderInstanceId: queuedRun.providerInstanceId,
                coveredRunOrdinals: {
                  from: coveredRuns[0]!.ordinal,
                  to: coveredRuns.at(-1)!.ordinal,
                },
                runs: projection.runs,
                strategy: handoffStrategy,
                items: [
                  ...(needsFullContext && latestCompletedRun !== undefined
                    ? legacyImportItems
                    : []),
                  ...(yield* readHandoffItems(
                    threadId,
                    coveredRuns.map((run) => run.id),
                  )),
                ],
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              );
      const legacyImportRecoveryHandoff =
        !freshContext &&
        latestCompletedRun === undefined &&
        needsFullContext &&
        legacyImportItems.length > 0
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId,
                targetRunId: queuedRun.id,
                toProviderThreadId: queuedProviderThread.id,
                toProviderInstanceId: queuedRun.providerInstanceId,
                items: legacyImportItems,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId,
                      commandType: "message.dispatch",
                      cause,
                    }),
                ),
              )
          : null;
      const activeHandoff = handoff ?? legacyImportRecoveryHandoff;
      const checkpointScope =
        storedCheckpointScope ??
        (yield* runtimePolicy
          .resolve({ thread: projection.thread, modelSelection: queuedRun.modelSelection })
          .pipe(
            Effect.flatMap((resolvedRuntimePolicy) =>
              checkpointService.prepareRootRunScope({
                threadId,
                runId: queuedRun.id,
                rootNodeId: rootNode.id,
                providerThreadId: queuedProviderThread.id,
                cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
                createdAt: now,
              }),
            ),
            Effect.mapError(
              (cause) =>
                new OrchestratorDispatchError({
                  commandId,
                  commandType: "message.dispatch",
                  cause,
                }),
            ),
          ));
      const providerSessionId =
        (!canResumeAcrossInstances &&
        queuedProviderThread.providerSessionId !== null &&
        !switchPlan?.releaseProviderSessionIds.includes(queuedProviderThread.providerSessionId)
          ? queuedProviderThread.providerSessionId
          : null) ??
        (yield* providerAdapters.get(queuedRun.providerInstanceId).pipe(
          Effect.flatMap((adapter) =>
            providerSessionIdFor({
              adapter,
              providerInstanceId: queuedRun.providerInstanceId,
              threadId,
            }),
          ),
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId,
                commandType: "message.dispatch",
                cause,
              }),
          ),
        ));
      const providerThread: OrchestrationV2ProviderThread = {
        ...deliveryProviderThread,
        providerSessionId,
        status: "not_loaded",
        firstRunOrdinal: queuedProviderThread.firstRunOrdinal ?? queuedRun.ordinal,
        // A run queued before a fresh one can start after it, onto its newer conversation.
        lastRunOrdinal: Math.max(queuedProviderThread.lastRunOrdinal ?? 0, queuedRun.ordinal),
        handoffIds: appendContextHandoffId(
          appendContextHandoffId(queuedProviderThread.handoffIds, handoff?.id ?? null),
          legacyImportRecoveryHandoff?.id ?? null,
        ),
        updatedAt: now,
      };
      const startingRun: OrchestrationV2Run = {
        ...queuedRun,
        providerThreadId: queuedProviderThread.id,
        status: "starting",
        queuePosition: null,
        startedAt: null,
        contextHandoffId: activeHandoff?.id ?? null,
        ...wakeWorkStartedAt(projection.runs, {
          notification: queuedMessage.notification,
          delegatedCompletion: queuedMessage.delegatedCompletion,
          restartContinuationOfRunId: queuedRun.restartContinuationOfRunId,
        }),
      };
      const userTurnItem: OrchestrationV2TurnItem = {
        ...(legacyQueuedTurnItem ?? {
          id: idAllocator.derive.userTurnItem({ messageId: queuedMessage.id }),
          threadId,
          runId: queuedRun.id,
          nodeId: rootNodeId,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: queuedRun.ordinal * 100,
          status: "completed",
          title: null,
          type: "user_message",
          messageId: queuedMessage.id,
          text: queuedMessage.text,
          attachments: queuedMessage.attachments,
          ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
          createdBy: queuedMessage.createdBy,
          creationSource: queuedMessage.creationSource,
          ...(queuedMessage.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: queuedMessage.scheduledTaskId }),
          ...(queuedMessage.senderThreadId === undefined
            ? {}
            : { senderThreadId: queuedMessage.senderThreadId }),
          ...(queuedMessage.idleCompaction === undefined
            ? {}
            : { idleCompaction: queuedMessage.idleCompaction }),
        }),
        ...(freshContext ? { freshContext: true } : {}),
        providerThreadId: queuedProviderThread.id,
        inputIntent: "queued_turn",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      const handoffTurnItem: OrchestrationV2TurnItem | null =
        activeHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId: queuedRun.id,
                signal: `context-handoff:${activeHandoff.id}`,
              }),
              threadId,
              runId: queuedRun.id,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: queuedRun.ordinal * 100 - 1,
              status: "completed",
              title: handoff === null ? "Imported context" : "Provider handoff",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: activeHandoff.id,
              fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
              toProviderThreadId: activeHandoff.toProviderThreadId,
              fromProviderInstanceIds: Array.from(
                new Set(coveredRuns.map((run) => run.providerInstanceId)),
              ),
              toProviderInstanceId: queuedRun.providerInstanceId,
              fromModelSelections: Array.from(
                new Map(
                  coveredRuns.map((run) => [
                    `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
                    run.modelSelection,
                  ]),
                ).values(),
              ),
              toModel: queuedRun.modelSelection.model,
              strategy: activeHandoff.strategy,
              summary: activeHandoff.summaryText,
            };
      const checkpointEvents: ReadonlyArray<EventWithoutId> =
        storedCheckpointScope === undefined || storedProviderThread.id !== queuedProviderThread.id
          ? [
              {
                type: "checkpoint-scope.created",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: { ...checkpointScope, providerThreadId: queuedProviderThread.id },
              },
              {
                type: "node.updated",
                threadId,
                runId: queuedRun.id,
                nodeId: rootNode.id,
                providerInstanceId: queuedRun.providerInstanceId,
                occurredAt: now,
                payload: {
                  ...rootNode,
                  providerThreadId: queuedProviderThread.id,
                  checkpointScopeId: checkpointScope.id,
                },
              },
              ...(storedProviderThread.id === queuedProviderThread.id
                ? []
                : [
                    {
                      type: "run-attempt.updated" as const,
                      threadId,
                      runId: queuedRun.id,
                      nodeId: rootNode.id,
                      providerInstanceId: queuedRun.providerInstanceId,
                      occurredAt: now,
                      payload: { ...attempt, providerThreadId: queuedProviderThread.id },
                    },
                  ]),
            ]
          : [];
      const sessionsToDetach = [
        ...projection.providerSessions.filter(
          (session) =>
            switchPlan?.releaseProviderSessionIds.includes(session.id) &&
            session.status !== "stopped" &&
            session.status !== "error",
        ),
        // Nobody waits on a queued start to refuse it, so a session running background work stays up.
        ...(freshContext && activeProviderThread?.id !== queuedProviderThread.id
          ? sessionsReleasedByFreshContext(projection, activeProviderThread).filter(
              (session) =>
                !switchPlan?.releaseProviderSessionIds.includes(session.id) &&
                !sessionHasBackgroundWork(projection, session),
            )
          : []),
      ];
      const thread = yield* threadWithLastResult(projection, queuedMessage);
      yield* writeSystemEvents(
        [
          ...(thread === projection.thread || selectionChanged
            ? []
            : [
                {
                  type: "thread.metadata-updated" as const,
                  threadId,
                  providerInstanceId: thread.providerInstanceId,
                  occurredAt: now,
                  payload: thread,
                },
              ]),
          ...(selectionChanged
            ? [
                {
                  type:
                    queuedRun.providerInstanceId === projection.thread.providerInstanceId
                      ? ("thread.model-selection-updated" as const)
                      : ("thread.provider-switched" as const),
                  threadId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    ...thread,
                    providerInstanceId: queuedRun.providerInstanceId,
                    modelSelection: queuedRun.modelSelection,
                    updatedAt: now,
                  },
                },
              ]
            : []),
          ...(handoff === null || transferId === null || latestHandoffRun === undefined
            ? []
            : [
                {
                  type: "context-transfer.created" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    id: transferId,
                    type: "provider_handoff" as const,
                    sourceThreadId: threadId,
                    targetThreadId: threadId,
                    sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
                    basePoint:
                      needsFullContext || targetLastCompletedRun === undefined
                        ? null
                        : contextSourcePointForRun(projection, targetLastCompletedRun),
                    sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
                    targetProviderInstanceId: queuedRun.providerInstanceId,
                    targetRunId: queuedRun.id,
                    status: "consumed" as const,
                    resolution: {
                      strategy: needsFullContext
                        ? ("portable_context" as const)
                        : ("delta_context" as const),
                      contextHandoffId: handoff.id,
                    },
                    createdBy: queuedMessage.createdBy,
                    error: null,
                    createdAt: now,
                    updatedAt: now,
                    consumedAt: now,
                  },
                },
                {
                  type: "context-handoff.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: handoff,
                },
              ]),
          ...(legacyImportRecoveryHandoff === null
            ? []
            : [
                {
                  type: "context-handoff.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: legacyImportRecoveryHandoff,
                },
              ]),
          ...(handoffTurnItem === null
            ? []
            : [
                {
                  type: "turn-item.updated" as const,
                  threadId,
                  runId: queuedRun.id,
                  nodeId: rootNodeId,
                  providerInstanceId: queuedRun.providerInstanceId,
                  occurredAt: now,
                  payload: handoffTurnItem,
                },
              ]),
          ...sessionsToDetach.map((session) => ({
            type: "provider-session.detached" as const,
            threadId,
            driver: session.driver,
            providerInstanceId: session.providerInstanceId,
            occurredAt: now,
            payload: {
              providerSessionId: session.id,
              detachedAt: now,
              reason: switchPlan?.releaseProviderSessionIds.includes(session.id)
                ? "Provider or model selection changed."
                : FRESH_CONTEXT_DETACH_REASON,
            },
          })),
          ...checkpointEvents,
          {
            type: "provider-thread.updated",
            threadId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: providerThread,
          },
          {
            type: "turn-item.updated",
            threadId,
            runId: queuedRun.id,
            nodeId: rootNodeId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: notificationTurnItem(userTurnItem, queuedMessage, projection.subagents),
          },
          {
            type: "run.updated",
            threadId,
            runId: queuedRun.id,
            nodeId: rootNodeId,
            providerInstanceId: queuedRun.providerInstanceId,
            occurredAt: now,
            payload: startingRun,
          },
        ],
        [
          ...sessionsToDetach.map((session) => ({
            id: `effect:${commandId}:provider-session.detach:${session.id}`,
            commandId,
            threadId,
            request: {
              type: "provider-session.detach" as const,
              providerSessionId: session.id,
              detail: switchPlan?.releaseProviderSessionIds.includes(session.id)
                ? "Provider or model selection changed."
                : FRESH_CONTEXT_DETACH_REASON,
            },
          })),
          {
            // Resuming the same run after another restart needs a new outbox entry.
            id: `effect:${commandId}:provider-turn.start:${queuedRun.id}:${yield* idAllocator.allocate.event({ threadId, commandId })}`,
            commandId,
            threadId,
            request: EffectOutbox.providerStartRequest(projection.thread, startingRun),
          },
        ],
      );
    }).pipe(Effect.catch((cause) => failQueuedRunStart(threadId, cause)));

  const resumeQueuedRuns = Effect.gen(function* () {
    const threadIds = yield* projectionStore.getRecoveryThreadIds("queued-runs");
    let resumed = 0;
    for (const threadId of threadIds) {
      const resumedThread = yield* Effect.gen(function* () {
        if (!(yield* projectionStore.canStartQueuedRun(threadId))) return false;
        yield* withThreadLock(threadId, startNextQueuedRun(threadId));
        return true;
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to resume queued V2 run after recovery", {
            threadId,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (resumedThread) {
        resumed += 1;
      }
    }
    return resumed;
  }).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestratorDispatchError({
          commandId: CommandId.make("command:system:resume-queued-runs"),
          commandType: "message.dispatch",
          cause,
        }),
    ),
  );

  const acceptDelegatedCompletionDelivery = Effect.fn(
    "Orchestrator.acceptDelegatedCompletionDelivery",
  )(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "messages" | "runs" | "subagents"
    >;
    readonly messageId: MessageId;
    readonly now: DateTime.Utc;
  }) {
    const { projection, now } = input;
    const emitEvent = emit(input.events, input.command);
    const message = projection.messages.find((row) => row.id === input.messageId);
    const ownership = message?.delegatedCompletion;
    const parentRun = projection.runs.find((run) => run.id === ownership?.parentRunId);
    const cohort = parentRun?.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (
      parentRun === undefined ||
      cohort === undefined ||
      cohort.disposition !== "open" ||
      delivery == null ||
      delivery.messageId !== input.messageId ||
      delivery.generation !== ownership?.generation
    ) {
      return;
    }
    const parentIsLive = hasLiveRun({ runs: [parentRun] });
    const pendingTaskIds =
      projection.thread.archivedAt === null && projection.thread.deletedAt === null
        ? projection.subagents
            .filter(
              (task) =>
                task.origin === "app_owned" &&
                task.runId === parentRun.id &&
                task.completionDelivery?.state === "pending" &&
                isTerminalDelegatedTaskStatus(task.status) &&
                (!parentIsLive || task.completionWake === "always"),
            )
            .map((task) => task.id)
        : [];
    const nextDelivery =
      pendingTaskIds.length === 0
        ? null
        : {
            generation: cohort.nextGeneration,
            messageId: yield* mapDelegatedCompletionError(
              idAllocator.allocate.message({
                threadId: projection.thread.id,
                ordinal:
                  (yield* mapDelegatedCompletionError(
                    projectionStore.getMessageCount(projection.thread.id),
                  )) + 1,
              }),
            ),
            taskIds: pendingTaskIds,
          };
    const acceptedIds = new Set(delivery.taskIds);
    const pendingIds = new Set(pendingTaskIds);
    for (const task of projection.subagents) {
      const state = pendingIds.has(task.id)
        ? "claimed"
        : acceptedIds.has(task.id) && task.completionDelivery?.state === "claimed"
          ? "delivered"
          : undefined;
      if (state === undefined) continue;
      yield* emitEvent({
        type: "subagent.updated",
        threadId: projection.thread.id,
        runId: parentRun.id,
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: { ...task, completionDelivery: { state, observedByRunId: null }, updatedAt: now },
      });
    }
    // Provider acceptance drains this batch but does not acknowledge its results.
    // task_status owns acknowledgment.
    yield* emitEvent({
      type: "run.updated",
      threadId: projection.thread.id,
      runId: parentRun.id,
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: cohort.nextGeneration + (nextDelivery === null ? 0 : 1),
          delivery: nextDelivery,
        },
      },
    });
    return parentRun.id;
  });

  const dispatchDelegatedTaskCompletionDeliveryResolution = (
    command: Extract<
      OrchestrationV2Command,
      {
        readonly type:
          | "delegated_task.completion-delivery.acknowledge"
          | "delegated_task.completion-delivery.dispose";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    cancellation?: { readonly childThreadId: ThreadId; readonly runId: RunId | null },
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.parentThreadId,
          ["subagents", "runs", "messages", "nodes", "attempts", "turnItems"],
          {
            turnItemTypes: cancellation?.runId === null ? ["subagent"] : [],
            messageRoles: ["user"],
          },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const task = projection.subagents.find(
        (candidate) => candidate.id === command.taskId && candidate.origin === "app_owned",
      );
      if (
        task === undefined ||
        (cancellation !== undefined && task.childThreadId !== cancellation.childThreadId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
        });
      }
      const cancelling =
        cancellation !== undefined &&
        task.result === null &&
        !isTerminalDelegatedTaskStatus(task.status);
      const state =
        command.type === "delegated_task.completion-delivery.acknowledge"
          ? "acknowledged"
          : "disposed";
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      // task_status and t3_thread_read use distinct command IDs, so two
      // valid observations can race after their read preflight. Re-emit the
      // existing task row so the second dispatch is a successful idempotent
      // no-op rather than "already acknowledged/disposed" or empty-events.
      if (
        (!cancelling && task.completionDelivery?.state === state) ||
        (command.type === "delegated_task.completion-delivery.acknowledge" &&
          task.completionDelivery?.state === "disposed")
      ) {
        yield* emitEvent({
          type: "subagent.updated",
          threadId: command.parentThreadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          providerInstanceId: task.providerInstanceId,
          occurredAt: now,
          payload: task,
        });
        return;
      }
      // A lost run has no future terminal event to repair the parent card.
      const orphan = cancelling && cancellation.runId === null;
      const cancelledResult = "Child task cancelled before its run started.";
      if (orphan) {
        const node = projection.nodes.find((row) => row.id === task.id);
        const item = projection.turnItems.find(
          (row) => row.type === "subagent" && row.subagentId === task.id,
        );
        const scope = {
          threadId: command.parentThreadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          occurredAt: now,
        };
        if (node !== undefined)
          yield* emitEvent({
            ...scope,
            type: "node.updated",
            payload: { ...node, status: "cancelled", completedAt: now },
          });
        if (item?.type === "subagent")
          yield* emitEvent({
            ...scope,
            type: "turn-item.updated",
            payload: {
              ...item,
              status: "cancelled",
              result: cancelledResult,
              completedAt: now,
              updatedAt: now,
            },
          });
      }
      const updatedTask: OrchestrationV2Subagent = {
        ...task,
        ...(orphan
          ? { status: "cancelled" as const, result: cancelledResult, completedAt: now }
          : cancelling && cancellation.runId !== null
            ? { cancelledRunId: cancellation.runId }
            : {}),
        completionDelivery: {
          state,
          observedByRunId:
            command.type === "delegated_task.completion-delivery.acknowledge"
              ? command.observedByRunId
              : null,
        },
        updatedAt: now,
      };
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        driver: task.driver,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        payload: updatedTask,
      });

      const parentRun =
        task.runId === null
          ? undefined
          : projection.runs.find((candidate) => candidate.id === task.runId);
      return parentRun === undefined
        ? undefined
        : yield* removeFromDelivery({
            command,
            events,
            parentThreadId: command.parentThreadId,
            parentRun,
            taskIds: new Set([task.id]),
            now,
          });
    });

  /** Takes tasks out of the wake their owner is still due. One left with nothing is cancelled. */
  const removeFromDelivery = Effect.fn("Orchestrator.removeFromDelivery")(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly parentThreadId: ThreadId;
    readonly parentRun: OrchestrationV2Run;
    readonly taskIds: ReadonlySet<NodeId>;
    readonly now: DateTime.Utc;
  }) {
    const { command, events, now, parentRun, parentThreadId } = input;
    const emitEvent = emit(events, command);
    const load = <K extends ProjectionRecordField>(
      fields: ReadonlyArray<K>,
      filter: ProjectionRecordFilter,
    ) =>
      projectionStore
        .getThreadRecords(parentThreadId, fields, filter)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: parentThreadId, cause }),
          ),
        );
    const cohort = parentRun.delegatedCompletion;
    const delivery = cohort?.delivery;
    if (cohort === undefined || delivery === null || delivery === undefined) return;
    if (!delivery.taskIds.some((taskId) => input.taskIds.has(taskId))) return;

    const { messages } = yield* load(["messages"], {
      messageRoles: ["user"],
      messageIds: [delivery.messageId],
    });
    const deliveryRunId = completionDeliveryMessage({ messages }, delivery)?.runId ?? null;
    const { runs } = yield* load(["runs"], {
      runIds: deliveryRunId === null ? [] : [deliveryRunId],
    });
    const deliveryProjection = { messages, runs };
    const remainingTaskIds = delivery.taskIds.filter((taskId) => !input.taskIds.has(taskId));
    const deliveryRun = completionDeliveryRun(deliveryProjection, delivery);
    // A steered wake sits in another message's run, whose end never settles this delivery. Once its
    // last task is resolved, free it here so a sibling's result can still reach the parent.
    if (
      remainingTaskIds.length === 0 &&
      deliveryRun !== undefined &&
      deliveryRun.userMessageId !== delivery.messageId
    ) {
      const { thread, subagents } = yield* load(["subagents"], {
        subagentRunIds: [parentRun.id],
        omitSettledSubagents: true,
      });
      const releasedRunId = yield* acceptDelegatedCompletionDelivery({
        command,
        events,
        projection: {
          thread,
          messages,
          runs: [parentRun],
          subagents: subagents.filter((row) => !input.taskIds.has(row.id)),
        },
        messageId: delivery.messageId,
        now,
      });
      if (releasedRunId !== undefined) return releasedRunId;
    }
    const clearDelivery =
      remainingTaskIds.length === 0 &&
      (deliveryRun === undefined || deliveryRun.status === "queued");
    const updatedCohort: OrchestrationV2DelegatedCompletionCohort = {
      ...cohort,
      delivery: clearDelivery
        ? null
        : {
            ...delivery,
            taskIds: remainingTaskIds,
          },
    };
    yield* emitEvent({
      type: "run.updated",
      threadId: parentThreadId,
      runId: parentRun.id,
      ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
      providerInstanceId: parentRun.providerInstanceId,
      occurredAt: now,
      payload: {
        ...parentRun,
        delegatedCompletion: updatedCohort,
      },
    });

    if (deliveryRun?.status === "queued") {
      if (remainingTaskIds.length === 0) {
        const rootNodeFilter = {
          nodeIds: deliveryRun.rootNodeId === null ? [] : [deliveryRun.rootNodeId],
        };
        yield* emitQueuedRunCancellation({
          command,
          events,
          // Attempts have no id filter; a wake that never started has no attempt to cancel.
          projection:
            deliveryRun.activeAttemptId === null
              ? {
                  attempts: [],
                  ...(yield* load(["nodes"], rootNodeFilter)),
                }
              : yield* load(["nodes", "attempts"], rootNodeFilter),
          run: deliveryRun,
          now,
        });
        return parentRun.id;
      }
      const message = completionDeliveryMessage(deliveryProjection, delivery);
      if (message !== undefined) {
        const { subagents: remainingTasks } = yield* load(["subagents"], {
          subagentIds: remainingTaskIds,
        });
        yield* emitEvent({
          type: "message.updated",
          threadId: parentThreadId,
          runId: deliveryRun.id,
          ...(deliveryRun.rootNodeId === null ? {} : { nodeId: deliveryRun.rootNodeId }),
          providerInstanceId: deliveryRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...message,
            text: delegatedCompletionWakeDetail(remainingTaskIds, remainingTasks),
            delegatedCompletion: {
              parentRunId: parentRun.id,
              generation: delivery.generation,
              taskIds: remainingTaskIds,
            },
            updatedAt: now,
          },
        });
      }
    }
    return parentRun.id;
  });

  /** Drops results a thread owes no more to the run that waits for them. Its command has the span. */
  const dropDelegatedResults = Effect.fnUntraced(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly parentThreadId: ThreadId;
    readonly parentRunId: RunId;
    readonly tasks: ReadonlyArray<OrchestrationV2Subagent>;
    readonly now: DateTime.Utc;
  }) {
    const { command, events, now, parentThreadId } = input;
    for (const task of input.tasks) {
      yield* emit(
        events,
        command,
      )({
        type: "subagent.updated",
        threadId: parentThreadId,
        runId: input.parentRunId,
        nodeId: task.id,
        occurredAt: now,
        payload: {
          ...task,
          completionDelivery: { state: "disposed", observedByRunId: null },
          updatedAt: now,
        },
      });
    }
    const { runs } = yield* projectionStore
      .getThreadRecords(parentThreadId, ["runs"], { runIds: [input.parentRunId] })
      .pipe(mapDispatchError(command));
    const [parentRun] = runs;
    if (parentRun === undefined) return undefined;
    return yield* removeFromDelivery({
      command,
      events,
      parentThreadId,
      parentRun,
      taskIds: new Set(input.tasks.map((task) => task.id)),
      now,
    });
  });

  const disposeDelegatedCompletionCohort = (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly parentRunId: RunId;
    readonly disposition: "stopped" | "disposed";
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) =>
    Effect.gen(function* () {
      const parentRun = input.projection.runs.find(
        (candidate) => candidate.id === input.parentRunId,
      );
      if (parentRun === undefined) {
        return;
      }
      const cohort = parentRun.delegatedCompletion;
      const tasks = input.projection.subagents.filter(
        (candidate) => candidate.origin === "app_owned" && candidate.runId === input.parentRunId,
      );
      if (cohort === undefined && tasks.length === 0) {
        return;
      }
      const emitEvent = emit(input.events, input.command);
      const nextDisposition = cohort?.disposition === "disposed" ? "disposed" : input.disposition;
      const nextCohort = {
        disposition: nextDisposition,
        nextGeneration: cohort?.nextGeneration ?? 1,
        delivery: null,
      } as const;
      yield* emitEvent({
        type: "run.updated",
        threadId: parentRun.threadId,
        runId: parentRun.id,
        ...(parentRun.rootNodeId === null ? {} : { nodeId: parentRun.rootNodeId }),
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: input.now,
        payload: {
          ...parentRun,
          delegatedCompletion: nextCohort,
        },
      });
      for (const task of tasks) {
        if (
          task.completionDelivery?.state === "acknowledged" ||
          task.completionDelivery?.state === "delivered" ||
          task.completionDelivery?.state === "disposed"
        ) {
          continue;
        }
        yield* emitEvent({
          type: "subagent.updated",
          threadId: parentRun.threadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          providerInstanceId: task.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...task,
            completionDelivery: {
              state: "disposed",
              observedByRunId: null,
            },
            updatedAt: input.now,
          },
        });
      }
      const deliveryRun = completionDeliveryRun(input.projection, cohort?.delivery ?? null);
      if (input.cancelQueuedDelivery !== false && deliveryRun?.status === "queued") {
        yield* emitQueuedRunCancellation({
          command: input.command,
          events: input.events,
          projection: input.projection,
          run: deliveryRun,
          now: input.now,
        });
      }
    });

  const disposeAllDelegatedCompletionCohorts = (input: {
    readonly command: OrchestrationV2Command;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) =>
    Effect.forEach(
      Array.from(
        new Set([
          ...input.projection.runs
            .filter((run) => run.delegatedCompletion !== undefined)
            .map((run) => run.id),
          ...input.projection.subagents
            .filter((task) => task.origin === "app_owned" && task.runId !== null)
            .map((task) => task.runId!),
        ]),
      ),
      (parentRunId) =>
        disposeDelegatedCompletionCohort({
          ...input,
          parentRunId,
          disposition: "disposed",
        }),
      { concurrency: 1, discard: true },
    );

  const ensureCaptainsOn = Effect.fn("orchestrationV2.ensureCaptainsOn")(function* (
    command: Pick<OrchestrationV2Command, "commandId" | "type">,
  ) {
    if ((yield* settingsService.getSettings.pipe(Effect.orDie)).captainsEnabled) return;
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "Captains is off on this machine.",
    });
  });

  const dispatchThreadCreate = Effect.fn("orchestrationV2.dispatch.threadCreate")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": command.threadId,
      "orchestration_v2.driver": command.modelSelection.instanceId,
    });

    // Stale draft clients can submit another create for a saved thread. Replacing
    // its row would clear the active native session and silently lose context.
    // Exact command retries are already handled by dispatchWithReceiptEffect.
    const exists = yield* projectionStore.getThread(command.threadId).pipe(
      Effect.map(() => true),
      Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed(false)),
      mapDispatchError(command),
    );
    if (exists) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "This thread already exists. Reload the conversation before sending another message.",
      });
    }

    if (command.captain === true) {
      yield* ensureCaptainsOn(command);
      if (command.workflowRun !== undefined)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A workflow step cannot be a captain.",
        });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    // Resolve the ID at send time. A draft may have outlived a rename or
    // dissolution. Never resurrect a group from cached client metadata.
    let group: ThreadGroup | undefined;
    if (command.initialGroupId !== undefined) {
      const settings = yield* settingsService.getSettings.pipe(mapDispatchError(command));
      const members = settings.threadGroupsEnabled
        ? yield* projectionStore
            .getThreadGroupMembers(command.initialGroupId)
            .pipe(mapDispatchError(command))
        : [];
      group = members[0]?.group ?? undefined;
      if (!group || group.id !== command.initialGroupId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "This group is unavailable. Remove the group from your draft or enable Thread groups in Labs.",
        });
      }
    }
    const thread: OrchestrationV2AppThread = {
      ...(group ? { group } : {}),
      ...(command.toolOverrides ? { toolOverrides: command.toolOverrides } : {}),
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      id: command.threadId,
      projectId: command.projectId,
      title: command.title,
      providerInstanceId: command.modelSelection.instanceId,
      modelSelection: command.modelSelection,
      runtimeMode: command.runtimeMode,
      interactionMode: command.interactionMode,
      branch: command.branch,
      worktreePath: command.worktreePath,
      activeProviderThreadId: null,
      ...(command.workflowRun === undefined ? {} : { workflowRun: command.workflowRun }),
      ...(command.reviewPullRequest === undefined
        ? {}
        : {
            pullRequests: [
              {
                ...command.reviewPullRequest,
                source: "agent" as const,
                reviewTarget: true as const,
                linkedAt: DateTime.formatIso(now),
                snapshot: null,
                stack: null,
              },
            ],
          }),
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: command.threadId,
        ...(command.workflowRun === undefined ? {} : { workflowStep: true }),
      },
      ...(command.captain ? { captain: { promotedAt: DateTime.formatIso(now) } } : {}),
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    yield* emitEvent({
      type: "thread.created",
      threadId: command.threadId,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
      payload: thread,
    });
    if (command.importedNativeThread !== undefined) {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: command.importedNativeThread.ref.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.providerThread({
            driver: command.importedNativeThread.ref.driver,
            providerInstanceId: command.modelSelection.instanceId,
            nativeThreadId: command.importedNativeThread.ref.nativeId,
          }),
          driver: command.importedNativeThread.ref.driver,
          providerInstanceId: command.modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: command.importedNativeThread.ref,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          contextUsage: null,
          nativeMetadata: command.importedNativeThread.metadata ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  });

  const dispatchThreadVisit = Effect.fn("orchestrationV2.dispatch.threadVisit")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.visit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    const visitedAt = DateTime.make(command.visitedAt);
    if (Option.isNone(visitedAt)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} visit time ${command.visitedAt} is not a valid timestamp.`,
      });
    }
    const movesForward =
      thread.lastVisitedAt === null ||
      DateTime.toEpochMillis(visitedAt.value) > DateTime.toEpochMillis(thread.lastVisitedAt);
    const occurredAt = yield* DateTime.now;
    // Opens are timed by the server clock so devices with skewed clocks agree.
    const opens = command.opened
      ? recordThreadOpen(
          thread.opens ?? null,
          DateTime.toEpochMillis(occurredAt),
          command.searchQuery,
        )
      : null;
    // Viewing a thread changes read state only. Loading its transcript (or
    // bumping updatedAt) makes a routine read receipt scale with its history.
    yield* emit(
      events,
      command,
    )({
      type: "thread.visited",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt,
      payload: {
        ...thread,
        ...(movesForward ? { lastVisitedAt: visitedAt.value } : {}),
        ...(opens ? { opens } : {}),
      },
    });
  });

  const sameWatch = Schema.toEquivalence(ThreadPullRequestWatch);
  // Checked under the thread lock: the watch or the thread can change while the host is read.
  // The watch is recorded first so the wake's own thread events carry it.
  const dispatchPullRequestWatchSync = Effect.fn("orchestrationV2.dispatch.pullRequestWatchSync")(
    function* (
      command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "thread.pull-request-watch.sync" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const { others = [], wake, ...primary } = command;
      const entries = [
        { ...primary, includesRemarks: wake?.includesRemarks, remarksOnly: wake?.remarksOnly },
        ...others.map((other) => ({
          type: primary.type,
          commandId: primary.commandId,
          threadId: primary.threadId,
          ...other,
        })),
      ].map((entry) => {
        const key = normalizeThreadPullRequestKey(entry);
        const link = threadPullRequestsOf(thread).find(
          (candidate) =>
            candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, key),
        );
        return { entry, key, link };
      });
      const inactive =
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.settledAt !== null;
      // An idle thread dispatches immediately, bypassing queued-wake validation.
      const outdated = entries.map(
        ({ entry, link }) =>
          wake?.notification.source.kind === "monitor" &&
          entry.watch !== null &&
          pullRequestSnapshotEndsWatch(link?.snapshot ?? null, entry.startedAt),
      );
      if (
        (command.expectedProjectId !== undefined &&
          command.expectedProjectId !== thread.projectId) ||
        entries.some(
          ({ entry, link }) =>
            link?.watch?.startedAt !== entry.startedAt ||
            (entry.expectedWatch !== undefined && !sameWatch(link.watch, entry.expectedWatch)),
        ) ||
        (wake && inactive) ||
        // The reactor retries a raced batch per PR so an unrelated change cannot lose news.
        (entries.length > 1 && outdated.some(Boolean))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The pull request watch ended, moved or changed while it was read.",
        });
      }
      for (const { entry } of entries) {
        const { includesRemarks: _, remarksOnly: _remarks, ...mutation } = entry;
        yield* dispatchThreadMutation(mutation, events, effects);
      }
      if (wake === undefined || outdated[0]) return;
      const { sections, ...wakeMessage } = wake;
      const stamps = entries.map(({ entry, key }, index) => ({
        ...key,
        watchStartedAt: entry.startedAt,
        headSha:
          entry.includesRemarks && !entry.remarksOnly ? null : (entry.watch?.headSha ?? null),
        ...(entry.remarksOnly && { remarksOnly: entry.remarksOnly }),
        ...(entry.watch === null ? { watchEnded: true } : {}),
        ...(entries.length > 1 && sections?.[index] !== undefined
          ? { section: sections[index] }
          : {}),
      }));
      const message = {
        type: "message.dispatch",
        commandId: command.commandId,
        threadId: command.threadId,
        messageId: wakeMessage.messageId,
        text: wakeMessage.text,
        notification: {
          ...wakeMessage.notification,
          source:
            wake.notification.source.kind === "monitor"
              ? {
                  ...wake.notification.source,
                  pullRequest: stamps[0]!,
                  ...(stamps.length > 1 ? { otherPullRequests: stamps.slice(1) } : {}),
                }
              : wake.notification.source,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      yield* dispatchMessage(message, events, effects);
      // A turn it starts reports to the parent like any other.
      yield* recordSubagentFollowup(message, events).pipe(mapDispatchError(command));
    },
  );

  /** A resumed watch counts the ended one's news as told, so what still waits must reach the agent. */
  const resumeQueuedPullRequestWakes = Effect.fn("Orchestrator.resumeQueuedPullRequestWakes")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.pull-request.watch" }>,
      before: OrchestrationV2AppThread,
      after: OrchestrationV2AppThread,
      now: DateTime.Utc,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const key = normalizeThreadPullRequestKey(command);
      const previous = threadPullRequestsOf(before).find((link) =>
        threadPullRequestKeysEqual(link, key),
      );
      const watch = threadPullRequestsOf(after).find((link) =>
        threadPullRequestKeysEqual(link, key),
      )?.watch;
      const ended = previous?.endedWatch;
      if (previous?.watch !== undefined || ended === undefined || watch === undefined) return;
      const { runs } = yield* loadProjectionForCommand(command, ["runs"], {
        runStatuses: ["queued"],
      });
      if (runs.length === 0) return;
      const { messages } = yield* loadProjectionForCommand(command, ["messages"], {
        messageIds: runs.map((run) => run.userMessageId),
        messageRoles: ["user"],
      });
      for (const message of messages) {
        const wake = resumedPullRequestWatchWake(message, key, ended.startedAt, watch.startedAt);
        if (wake === undefined) continue;
        yield* emit(
          events,
          command,
        )({
          type: "message.updated",
          threadId: command.threadId,
          ...(wake.runId !== null && { runId: wake.runId }),
          ...(wake.nodeId !== null && { nodeId: wake.nodeId }),
          occurredAt: now,
          payload: { ...wake, updatedAt: now },
        });
      }
    },
  );

  /** The threads of a captain that only wait for a pull request: nothing runs in them. */
  const captainThreadsAwaitingPullRequests = Effect.fn(
    "Orchestrator.captainThreadsAwaitingPullRequests",
  )(function* (captain: OrchestrationV2AppThread) {
    if (captain.captain == null) return [];
    const { subagents } = yield* projectionStore.getThreadRecords(captain.id, ["subagents"], {
      omitSettledSubagents: true,
    });
    const childIds = new Set(
      subagents.flatMap((task) =>
        task.origin === "app_owned" && isOrchestrationV2WorkActive(task.status)
          ? (task.childThreadId ?? [])
          : [],
      ),
    );
    return yield* Effect.filter([...childIds], (childId) =>
      projectionStore
        .getThreadRecords(childId, ["runs", "subagents"], {
          runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
          omitSettledSubagents: true,
        })
        .pipe(
          Effect.map(
            ({ thread, runs, subagents }) =>
              runs.length === 0 &&
              !hasRunningDelegatedTasks(subagents) &&
              awaitsPullRequest(thread.pullRequests),
          ),
        ),
    );
  });

  const dispatchThreadMutation = Effect.fn("orchestrationV2.dispatch.threadMutation")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      {
        readonly type:
          | "thread.captain.set"
          | "thread.archive"
          | "thread.unarchive"
          | "thread.settle"
          | "thread.unsettle"
          | "thread.snooze"
          | "thread.unsnooze"
          | "thread.auto-settle.set"
          | "thread.pin"
          | "thread.unpin"
          | "thread.pin.reorder"
          | "thread.active.reorder"
          | "thread.mark-unread"
          | "thread.issue.set"
          | "thread.metadata.update"
          | "thread.pull-request.merge-settlement"
          | "thread.pull-request.link"
          | "thread.pull-request.unlink"
          | "thread.pull-request-link.sync"
          | "thread.pull-request.watch"
          | "thread.pull-request-watch.sync"
          | "thread.pull-request.sync"
          | "thread.title.regeneration.complete"
          | "thread.tool-overrides.set"
          | "thread.runtime-mode.set"
          | "thread.interaction-mode.set"
          | "thread.model-selection.set"
          | "provider.switch";
      }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const thread = yield* projectionStore.getThread(command.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorProjectionError({
            threadId: command.threadId,
            cause,
          }),
      ),
    );
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    if (command.type === "thread.issue.set") {
      const issues = thread.issues ?? [];
      const existing = issues.find((link) => link.url === command.issue.url);
      if (
        command.issue.projectId !== thread.projectId ||
        (command.linked && !existing && issues.length >= 100)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Issues must belong to the target project. A thread can link at most 100 issues.",
        });
      }
      if (command.linked ? existing?.title === command.issue.title : !existing) return;
    }
    if (
      (command.type === "thread.tool-overrides.set" ||
        (command.type === "thread.pull-request.watch" && command.watching)) &&
      isProviderNativeSubagentThread(thread)
    ) {
      return yield* new OrchestratorSubagentThreadReadOnlyError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }
    const watcher =
      command.type === "thread.pull-request.watch" && command.watching
        ? ((yield* captainRunning(thread)) ?? thread)
        : null;
    // A watch start or host result may outlive the GitHub setting that authorized its read.
    // Unwatch is always local and must remain available when the integration is off.
    if (
      (command.type === "thread.pull-request-watch.sync" ||
        (command.type === "thread.pull-request.watch" && command.watching)) &&
      !(yield* settingsService.getSettings.pipe(mapDispatchError(command))).sourceControlProviders
        .github
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "GitHub is disabled in Test Rig settings.",
      });
    }
    if (command.type === "thread.pull-request.watch" && command.watching) {
      if (
        thread.settledOverride === "settled" ||
        thread.settledAt !== null ||
        thread.archivedAt !== null ||
        (watcher &&
          (watcher.archivedAt !== null ||
            watcher.settledOverride === "settled" ||
            watcher.settledAt !== null))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is settled or archived and cannot watch pull requests.`,
        });
      }
      if (
        thread.lineage.relationshipToParent === "subagent" &&
        watcher?.id !== thread.lineage.parentThreadId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is a subagent; its parent thread watches pull requests.`,
        });
      }
    }
    // Only the agent's watch_pull_request links as "agent". A call that raced a Stop may land
    // after its run ended, so the latest run that executed decides. A user can still watch.
    if (
      command.type === "thread.pull-request.watch" &&
      command.watching &&
      command.link?.source === "agent"
    ) {
      const { runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const latest = latestExecutedRun(runs);
      if (latest !== null && (yield* stopReachedRun(command, command.threadId, latest.id))) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} was stopped.`,
        });
      }
    }
    if (command.type === "thread.captain.set") {
      const refuse = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      if (command.captain === (thread.captain != null)) {
        return yield* refuse(
          command.captain ? "This thread is already a captain." : "This thread is not a captain.",
        );
      }
      // Turning the setting off never strands a captain: it can still go back to a normal thread.
      if (command.captain) yield* ensureCaptainsOn(command);
      if (command.captain && !canBeCaptain(thread)) {
        return yield* refuse("A subagent, side chat or workflow step cannot be a captain.");
      }
      if (thread.archivedAt !== null) {
        return yield* refuse("Unarchive the thread first.");
      }
    }
    if (
      command.type === "thread.metadata.update" &&
      command.expectedWorktreePath !== undefined &&
      command.expectedWorktreePath !== thread.worktreePath
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} worktree changed before the metadata update could be applied.`,
      });
    }
    if (command.type === "thread.metadata.update" && command.expectedEmpty === true) {
      const records = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const messageCount = yield* projectionStore
        .getMessageCount(command.threadId)
        .pipe(mapDispatchError(command));
      if (messageCount > 0 || records.runs.length > 0)
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is no longer empty.`,
        });
    }
    if (command.type === "thread.archive" && thread.archivedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is already archived.`,
      });
    }
    const archive =
      command.type === "thread.archive"
        ? yield* loadProjectionForCommand(
            command,
            ["runs", "attempts", "nodes", "subagents", "messages", "turnItems"],
            {
              turnItemTypes: ["command_execution"],
              turnItemStatuses: ["pending", "running", "waiting"],
              messageRoles: ["user"],
            },
          )
        : undefined;
    const awaiting =
      archive && thread.captain != null
        ? yield* captainThreadsAwaitingPullRequests(thread).pipe(mapDispatchError(command))
        : [];
    if (
      archive?.subagents.some(
        (task) =>
          task.origin === "app_owned" &&
          task.childThreadId !== null &&
          !awaiting.includes(task.childThreadId) &&
          isOrchestrationV2WorkActive(task.status),
      )
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} has running delegated tasks. Wait for them or cancel them before archiving.`,
      });
    }
    if (command.type === "thread.unarchive" && thread.archivedAt === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not archived.`,
      });
    }
    if (
      (command.type === "thread.settle" ||
        command.type === "thread.unsettle" ||
        command.type === "thread.snooze" ||
        command.type === "thread.unsnooze" ||
        command.type === "thread.auto-settle.set" ||
        command.type === "thread.pin" ||
        command.type === "thread.unpin" ||
        command.type === "thread.pin.reorder" ||
        command.type === "thread.active.reorder" ||
        command.type === "thread.pull-request.sync") &&
      thread.archivedAt !== null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is archived.`,
      });
    }
    // Only pinned threads have a slot in the arranged order. Rejecting
    // (rather than silently pinning) keeps a raced reorder-after-unpin from
    // resurrecting a pin the user just cleared.
    if (command.type === "thread.pin.reorder" && thread.pinnedAt == null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not pinned and cannot be reordered.`,
      });
    }
    if (
      command.type === "thread.active.reorder" &&
      (thread.pinnedAt != null || thread.settledOverride === "settled")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is not active and cannot be reordered.`,
      });
    }
    if (command.type === "thread.pull-request.sync") {
      const project = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
      const currentSequence = yield* eventSink.latestSequence({ threadId: command.threadId }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.threadId,
              cause,
            }),
        ),
      );
      if (
        Option.isNone(project) ||
        project.value.deletedAt !== null ||
        project.value.workspaceRoot !== command.expected.workspaceRoot ||
        currentSequence > command.snapshotSequence ||
        thread.projectId !== command.projectId ||
        thread.branch !== command.expected.branch ||
        thread.worktreePath !== command.expected.worktreePath ||
        !threadPullRequestLinksEqual(
          thread.linkedPullRequest ?? null,
          command.expected.linkedPullRequest,
        ) ||
        !threadPullRequestLinksEqual(
          thread.branchPullRequest ?? null,
          command.expected.branchPullRequest,
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} changed before pull request discovery.`,
        });
      }
    }
    // Settling a captain takes it off the active list while its work continues.
    const settlesCaptain = command.type === "thread.settle" && thread.captain != null;
    let captainAtWork = false;
    if (command.type === "thread.settle") {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "runtimeRequests", "messages"],
        { turnItemTypes: [], messageRoles: ["user"] },
      );
      // Queued notification and delegated-completion runs only wake the agent.
      // They are not user messages and are hidden from the queue UI, so they
      // must not block settling. Ordinary threads cancel them below.
      const automaticMessageIds = new Set(
        projection.messages
          .filter(
            (message) =>
              message.notification !== undefined || message.delegatedCompletion !== undefined,
          )
          .map((message) => message.id),
      );
      const automaticQueuedRuns = projection.runs.filter(
        (run) => run.status === "queued" && automaticMessageIds.has(run.userMessageId),
      );
      if (command.expectedRunId !== undefined) {
        const expectedRun = projection.runs.find((run) => run.id === command.expectedRunId);
        // A deferred request belongs to one successful turn. Newer work wins,
        // including a newer turn that already finished before this command ran.
        if (
          expectedRun?.status !== "completed" ||
          projection.runs.some(
            (run) => run.ordinal > expectedRun.ordinal && !automaticQueuedRuns.includes(run),
          )
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} changed after the requested settlement turn.`,
          });
        }
      }
      const activeRunExists = projection.runs.some(
        (run) =>
          ["preparing", "queued", "starting", "running", "waiting"].includes(run.status) &&
          !automaticQueuedRuns.includes(run),
      );
      const pendingRequests = projection.runtimeRequests.filter(
        (request) => request.status === "pending",
      );
      const blockingRequestExists = pendingRequests.some(
        (request) => request.kind !== "user_input" || request.responseCapability.type !== "message",
      );
      captainAtWork =
        settlesCaptain &&
        (activeRunExists ||
          blockingRequestExists ||
          automaticQueuedRuns.length > 0 ||
          (yield* threadHasBackgroundWork(command.threadId).pipe(mapDispatchError(command))));
      if (!settlesCaptain && (activeRunExists || blockingRequestExists)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has active or blocked work and cannot be settled.`,
        });
      }

      // Dismiss pending questions. Declining a live request lets the captain keep working.
      for (const request of pendingRequests) {
        if (settlesCaptain && request.responseCapability.type === "not_resumable") continue;
        yield* dispatchRuntimeRequestRespond(
          {
            type: "runtime-request.respond",
            commandId: command.commandId,
            threadId: command.threadId,
            requestId: request.id,
            decision: request.responseCapability.type === "live" ? "decline" : "cancel",
          },
          events,
          effects,
        );
      }
      for (const run of settlesCaptain ? [] : automaticQueuedRuns) {
        yield* dispatchQueuedRunCancel(
          {
            type: "queued-run.cancel",
            commandId: command.commandId,
            threadId: command.threadId,
            runId: run.id,
          },
          events,
        );
      }
    }

    if (
      command.type === "thread.tool-overrides.set" &&
      command.expectedToolOverrides !== undefined &&
      !threadToolOverridesEqual(command.expectedToolOverrides, thread.toolOverrides)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The thread's tools changed. Review the latest selection and try again.",
      });
    }
    const toolOverridesChanged =
      command.type === "thread.tool-overrides.set" &&
      !threadToolOverridesEqual(command.toolOverrides, thread.toolOverrides);
    const toolsChanged = toolOverridesChanged || command.type === "thread.captain.set";
    if (toolsChanged) {
      // Tool configuration is fixed for the lifetime of the provider session.
      // Reject a change that would terminate a turn, lose a queued selection
      // or interrupt a background agent or command.
      const records = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "runtimeRequests", "providerThreads", "subagents", "turnItems"],
          {
            turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
            turnItemStatuses: ["pending", "running", "waiting"],
          },
        )
        .pipe(mapDispatchError(command));
      const latestRun = records.runs.findLast((run) => run.status !== "queued");
      if (
        records.runs.some(
          (run) =>
            !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
              run.status,
            ),
        ) ||
        records.runtimeRequests.some(
          (request) =>
            request.status === "pending" &&
            !(
              command.type === "thread.captain.set" &&
              !command.captain &&
              request.kind === "user_input" &&
              request.responseCapability.type === "message"
            ),
        ) ||
        (command.type !== "thread.captain.set" &&
          records.subagents.some(
            (task) =>
              task.status === "pending" || task.status === "running" || task.status === "waiting",
          )) ||
        records.providerThreads.some(
          (provider) => (provider.pendingBackgroundTasks?.length ?? 0) > 0,
        ) ||
        (latestRun !== undefined &&
          derivePendingBackgroundWork({
            latestRun,
            providerThreads: records.providerThreads,
            turnItems: records.turnItems,
            activeProviderThreadId: thread.activeProviderThreadId,
            runs: records.runs,
          }).length > 0)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "This thread has unfinished work. Finish or stop it and clear any queued messages before changing tools.",
        });
      }
    }
    const detachOnSettle = command.type === "thread.settle" && !captainAtWork;
    const needsProviderState =
      toolsChanged ||
      command.type === "thread.runtime-mode.set" ||
      command.type === "thread.model-selection.set" ||
      command.type === "provider.switch" ||
      command.type === "thread.archive" ||
      detachOnSettle ||
      (command.type === "thread.metadata.update" &&
        command.worktreePath !== undefined &&
        command.worktreePath !== thread.worktreePath);
    const providerContext = needsProviderState
      ? yield* projectionStore
          .getThreadProviderContext(
            command.threadId,
            command.type === "thread.model-selection.set" || command.type === "provider.switch"
              ? command.modelSelection.instanceId
              : undefined,
          )
          .pipe(mapDispatchError(command))
      : null;
    const providerSwitchPlan =
      command.type === "thread.model-selection.set" || command.type === "provider.switch"
        ? yield* Effect.gen(function* () {
            yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: command.commandId,
                    providerInstanceId: command.modelSelection.instanceId,
                    cause,
                  }),
              ),
            );
            return yield* providerSwitchService
              .plan({
                projection: providerContext!,
                targetModelSelection: command.modelSelection,
              })
              .pipe(mapDispatchError(command));
          })
        : null;

    const now = yield* DateTime.now;
    if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "runtimeRequests", "turnItems"],
        { turnItemTypes: ["error"] },
      );
      const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
      const failure = latestRootProviderFailure(run, projection.turnItems);
      const resetMs = Date.parse(command.limitRecovery.resetAt);
      if (command.limitRecovery.snooze === true && resetMs <= DateTime.toEpochMillis(now)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The reset time has passed. Retry the thread manually.",
        });
      }
      if (
        !Number.isFinite(resetMs) ||
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        run?.id !== command.limitRecovery.runId ||
        failure?.class !== "usage_limit" ||
        failure.resetAt !== command.limitRecovery.resetAt ||
        resetMs <= DateTime.toEpochMillis(run.completedAt ?? run.requestedAt) ||
        projection.runtimeRequests.some((request) => request.status === "pending")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The provider limit changed before recovery could be configured.",
        });
      }
    }
    let snoozedUntil: DateTime.Utc | null = null;
    if (command.type === "thread.snooze") {
      const projection = yield* loadProjectionForCommand(command, ["runs", "runtimeRequests"], {
        turnItemTypes: [],
      });
      const parsedSnoozedUntil = DateTime.make(command.snoozedUntil);
      if (
        Option.isNone(parsedSnoozedUntil) ||
        DateTime.toEpochMillis(parsedSnoozedUntil.value) <= DateTime.toEpochMillis(now)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} snooze wake time ${command.snoozedUntil} is not in the future.`,
        });
      }
      if (projection.runtimeRequests.some((request) => request.status === "pending")) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a pending approval or user-input request and cannot be snoozed.`,
        });
      }
      const queuedRuns = projection.runs.filter((run) => run.status === "queued");
      const queuedMessages =
        queuedRuns.length === 0
          ? []
          : (yield* loadProjectionForCommand(command, ["messages"], {
              messageIds: queuedRuns.map((run) => run.userMessageId),
            })).messages;
      // Background work can keep running while the thread is snoozed.
      const automaticMessageIds = new Set(
        queuedMessages.filter(isBackgroundContinuation).map((message) => message.id),
      );
      if (queuedRuns.some((run) => !automaticMessageIds.has(run.userMessageId))) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has a queued run and cannot be snoozed.`,
        });
      }
      snoozedUntil = parsedSnoozedUntil.value;
    }
    let markUnreadVisitedAt: DateTime.Utc | null = null;
    if (command.type === "thread.mark-unread") {
      // The shell skips our own idle compactions, so unread lands before the user's last turn.
      const shell = yield* projectionStore
        .getThreadShell(command.threadId)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const latestRunCompletedAt =
        (shell?.latestRunQuiet ? shell.lastResultAt : null) ?? shell?.latestRunCompletedAt ?? null;
      if (latestRunCompletedAt === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} has no completed run to mark unread.`,
        });
      }
      markUnreadVisitedAt = DateTime.subtract(latestRunCompletedAt, { milliseconds: 1 });
    }
    // Stop may have reached a run before its usage-limit failure was recorded. Persist a
    // disabled arm for this window so the sweep cannot restart it. A later user choice wins.
    const stoppedBeforeArm =
      command.type === "thread.metadata.update" &&
      command.limitRecovery != null &&
      command.commandId.startsWith(LIMIT_ARM_COMMAND_PREFIX) &&
      (yield* stopReachedRun(command, thread.id, command.limitRecovery.runId));
    const updatedThread: OrchestrationV2AppThread = (() => {
      switch (command.type) {
        case "thread.archive":
          return {
            ...thread,
            archivedAt: now,
            titleRegeneration: null,
            pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
            updatedAt: now,
          };
        case "thread.unarchive":
          return { ...thread, archivedAt: null, updatedAt: now };
        case "thread.settle": {
          // Settling is "I'm done with this": it clears a pin the same way it
          // parks the thread (mirrors the v1 decider's settle/pin exclusion).
          const wasPinned = thread.pinnedAt != null;
          const alreadySettled =
            thread.settledOverride === "settled" && thread.settledAt !== null && !wasPinned;
          return {
            ...thread,
            settledOverride: "settled",
            pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
            settledAt: alreadySettled ? thread.settledAt : (command.settledAt ?? now),
            lastResultAt: null,
            unsettledAt: null,
            pinnedAt: null,
            pinOrderKey: null,
            activeOrderKey: null,
            activeOrderAt: null,
            updatedAt: alreadySettled ? thread.updatedAt : now,
          };
        }
        case "thread.unsettle": {
          const alreadyPinnedActive = thread.settledOverride === "active";
          return {
            ...thread,
            settledOverride: "active",
            settledAt: null,
            unsettledAt: alreadyPinnedActive ? (thread.unsettledAt ?? null) : now,
            updatedAt: alreadyPinnedActive ? thread.updatedAt : now,
          };
        }
        case "thread.snooze": {
          const sameWakeTime =
            thread.snoozedUntil != null &&
            snoozedUntil !== null &&
            DateTime.toEpochMillis(thread.snoozedUntil) === DateTime.toEpochMillis(snoozedUntil);
          const existingSnoozedAt = sameWakeTime ? (thread.snoozedAt ?? null) : null;
          return {
            ...thread,
            snoozedUntil,
            limitRecovery: thread.limitRecovery ? { ...thread.limitRecovery, snooze: false } : null,
            snoozedAt: existingSnoozedAt ?? now,
            updatedAt: existingSnoozedAt === null ? now : thread.updatedAt,
          };
        }
        case "thread.unsnooze": {
          const alreadyAwake = thread.snoozedUntil == null;
          return {
            ...thread,
            snoozedUntil: null,
            snoozedAt: null,
            updatedAt: alreadyAwake ? thread.updatedAt : now,
          };
        }
        case "thread.auto-settle.set": {
          const unchanged = command.enabled === (thread.autoSettleDisabledAt == null);
          return {
            ...thread,
            autoSettleDisabledAt: command.enabled ? null : (thread.autoSettleDisabledAt ?? now),
            updatedAt: unchanged ? thread.updatedAt : now,
          };
        }
        case "thread.pin": {
          // Pinning is a promotion: it clears the parked states rather than
          // silently outranking them — an explicit settle is un-settled and a
          // snooze's return ticket is spent (the thread is on top NOW).
          const alreadyPinned = thread.pinnedAt != null;
          const promotes = thread.settledOverride === "settled" || thread.snoozedUntil != null;
          return {
            ...thread,
            pinnedAt: alreadyPinned ? thread.pinnedAt : now,
            // A fresh pin takes the client's slot in the arranged order; on a
            // re-pin the existing key wins so raced duplicates cannot move a
            // thread the user already placed.
            ...(alreadyPinned || command.orderKey === undefined
              ? {}
              : { pinOrderKey: command.orderKey }),
            settledOverride:
              thread.settledOverride === "settled" ? "active" : thread.settledOverride,
            settledAt: thread.settledOverride === "settled" ? null : thread.settledAt,
            snoozedUntil: null,
            snoozedAt: null,
            updatedAt: alreadyPinned && !promotes ? thread.updatedAt : now,
          };
        }
        case "thread.unpin": {
          const alreadyUnpinned = thread.pinnedAt == null;
          return {
            ...thread,
            pinnedAt: null,
            // Unpin clears the slot: re-pinning is "pin again", not "restore
            // an ancient position".
            pinOrderKey: null,
            updatedAt: alreadyUnpinned ? thread.updatedAt : now,
          };
        }
        case "thread.pin.reorder": {
          // Idempotent by re-emission (see thread.settle): a duplicate drop on
          // the same slot keeps the existing updatedAt so it projects as a
          // no-op.
          const keyUnchanged = thread.pinOrderKey === command.orderKey;
          return {
            ...thread,
            pinOrderKey: command.orderKey,
            updatedAt: keyUnchanged ? thread.updatedAt : now,
          };
        }
        case "thread.active.reorder": {
          return {
            ...thread,
            activeOrderKey: command.orderKey,
            activeOrderAt: now,
            // Arranging the active list is not thread activity.
            updatedAt: thread.updatedAt,
          };
        }
        case "thread.mark-unread":
          return { ...thread, lastVisitedAt: markUnreadVisitedAt };
        case "thread.issue.set": {
          const issues = thread.issues ?? [];
          const remaining = issues.filter((link) => link.url !== command.issue.url);
          return {
            ...thread,
            issues: command.linked ? [...remaining, command.issue] : remaining,
            updatedAt: now,
          };
        }
        case "thread.metadata.update": {
          const previousRecovery =
            thread.limitRecovery?.runId === command.limitRecovery?.runId &&
            thread.limitRecovery?.resetAt === command.limitRecovery?.resetAt
              ? thread.limitRecovery
              : null;
          const limitRecovery =
            command.limitRecovery === undefined
              ? thread.limitRecovery
              : command.limitRecovery === null
                ? null
                : {
                    ...command.limitRecovery,
                    autoResume: stoppedBeforeArm
                      ? false
                      : (command.limitRecovery.autoResume ?? previousRecovery?.autoResume ?? false),
                    snooze: stoppedBeforeArm
                      ? false
                      : (command.limitRecovery.snooze ?? previousRecovery?.snooze ?? false),
                    requestId: command.commandId,
                  };
          return {
            ...thread,
            ...(command.title === undefined ? {} : { title: command.title }),
            ...(command.pullRequestAutoLink === undefined
              ? {}
              : {
                  ...normalizeThreadPullRequestState(thread),
                  pullRequestAutoLink: command.pullRequestAutoLink,
                }),
            ...(command.pullRequestAssociation === undefined
              ? {}
              : { pullRequestAssociation: command.pullRequestAssociation }),
            ...(command.limitRecovery === undefined ? {} : { limitRecovery }),
            ...(command.limitRecovery !== undefined &&
            limitRecovery?.snooze === true &&
            Date.parse(limitRecovery.resetAt) > DateTime.toEpochMillis(now)
              ? {
                  snoozedUntil: DateTime.makeUnsafe(limitRecovery.resetAt),
                  // Recovery changes acknowledge the same stopped run; keep its
                  // metadata timestamp from appearing as a fresh failure wake.
                  snoozedAt: now,
                }
              : command.limitRecovery !== undefined &&
                  thread.limitRecovery?.snooze &&
                  thread.snoozedUntil != null &&
                  DateTime.toEpochMillis(thread.snoozedUntil) ===
                    Date.parse(thread.limitRecovery.resetAt)
                ? { snoozedUntil: null, snoozedAt: null }
                : {}),
            ...(command.branch === undefined ? {} : { branch: command.branch }),
            ...(command.worktreePath === undefined ? {} : { worktreePath: command.worktreePath }),
            ...(command.linkedPullRequest === undefined
              ? {}
              : {
                  linkedPullRequest: command.linkedPullRequest,
                  pullRequests: [
                    ...threadPullRequestsOf(thread).filter(
                      (link) =>
                        !(
                          thread.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(thread.linkedPullRequest),
                          )
                        ) &&
                        !(
                          command.linkedPullRequest &&
                          threadPullRequestKeysEqual(
                            link,
                            legacyThreadPullRequestKey(command.linkedPullRequest),
                          )
                        ),
                    ),
                    ...(command.linkedPullRequest
                      ? [legacyPullRequestLink(thread, command.linkedPullRequest, now)]
                      : []),
                  ],
                }),
            // regenerateTitle: true arms the in-flight marker; a landing title
            // or an explicit false (generation failed/abandoned) clears it.
            ...(command.regenerateTitle === true
              ? { titleRegeneration: { requestId: command.commandId, startedAt: now } }
              : command.regenerateTitle === false || command.title !== undefined
                ? { titleRegeneration: null }
                : {}),
            updatedAt: now,
          };
        }
        case "thread.pull-request.merge-settlement": {
          const settleOnMerge = { ...thread.settleOnMerge };
          const keys = command.pullRequests.map(threadPullRequestKeyOf);
          if (command.settleThread === null) {
            const stale = keys.filter((key) => settleOnMerge[key] === true);
            if (stale.length === 0) return thread;
            for (const key of stale) delete settleOnMerge[key];
          } else {
            for (const key of keys) settleOnMerge[key] = command.settleThread;
          }
          return { ...thread, settleOnMerge, updatedAt: now };
        }
        case "thread.pull-request.link":
        case "thread.pull-request.unlink":
        case "thread.pull-request-link.sync": {
          const key = normalizeThreadPullRequestKey(command);
          const links = threadPullRequestsOf(thread);
          const existing = links.find((link) => threadPullRequestKeysEqual(link, key));
          let pullRequests = links;
          if (command.type === "thread.pull-request.link") {
            if (
              (command.source === "stack" || command.source === "branch") &&
              !threadPullRequestAutoLinkEnabled(thread)
            )
              return thread;
            const undismisses =
              existing?.source === "stack-dismissed" &&
              command.source !== "stack" &&
              command.source !== "branch" &&
              command.source !== "stack-dismissed";
            if (existing && !undismisses) return thread;
            const link = existing
              ? { ...existing, source: command.source, url: command.url }
              : {
                  ...key,
                  url: command.url,
                  source: command.source,
                  linkedAt: DateTime.formatIso(now),
                  snapshot: null,
                  stack: null,
                };
            pullRequests = [
              ...links.filter((entry) => !threadPullRequestKeysEqual(entry, key)),
              link,
            ];
          } else if (command.type === "thread.pull-request.unlink") {
            if (!existing) return thread;
            pullRequests = links.map((link) =>
              link === existing
                ? {
                    ...withPullRequestWatch(link, undefined),
                    source: "stack-dismissed" as const,
                    reviewTarget: undefined,
                  }
                : link,
            );
          } else {
            if (!existing) return thread;
            pullRequests = links.map((link) =>
              link === existing
                ? { ...link, snapshot: command.snapshot, stack: command.stack }
                : link,
            );
          }
          return {
            ...thread,
            ...(command.type === "thread.pull-request-link.sync"
              ? {}
              : normalizeThreadPullRequestState(thread)),
            pullRequests,
            linkedPullRequest:
              thread.linkedPullRequest &&
              pullRequests.some(
                (link) =>
                  link.source !== "stack-dismissed" &&
                  threadPullRequestKeysEqual(
                    link,
                    legacyThreadPullRequestKey(thread.linkedPullRequest!),
                  ),
              )
                ? thread.linkedPullRequest
                : null,
            updatedAt: command.type === "thread.pull-request-link.sync" ? thread.updatedAt : now,
          };
        }
        case "thread.pull-request.watch":
        case "thread.pull-request-watch.sync": {
          const key = normalizeThreadPullRequestKey(command);
          const startedAt = DateTime.formatIso(now);
          const linked = threadPullRequestsOf(thread);
          const visible = (link: ThreadPullRequestLink) =>
            link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, key);
          const dismissed = linked.find((link) => threadPullRequestKeysEqual(link, key));
          const current = linked.find(visible);
          if (
            command.type === "thread.pull-request.watch" &&
            command.watching &&
            command.expectedEndedWatch !== undefined &&
            current !== undefined &&
            current.watch === undefined &&
            (current.endedWatch?.startedAt ?? null) !== command.expectedEndedWatch
          ) {
            return thread;
          }

          const links =
            command.type === "thread.pull-request.watch" &&
            command.watching &&
            command.link !== undefined &&
            !linked.some(visible)
              ? [
                  ...linked.filter((link) => !threadPullRequestKeysEqual(link, key)),
                  {
                    ...key,
                    url: command.link.url,
                    source: command.link.source,
                    linkedAt: startedAt,
                    snapshot: null,
                    stack: null,
                    ...(dismissed?.endedWatch && { endedWatch: dismissed.endedWatch }),
                  },
                ]
              : linked;
          const existing = links.find(visible);
          if (existing === undefined) return thread;
          const watch =
            command.type === "thread.pull-request-watch.sync"
              ? // Progress read before a stop or restart must not bring the old watch back.
                existing.watch?.startedAt === command.startedAt
                ? (command.watch ?? undefined)
                : existing.watch
              : !command.watching
                ? undefined
                : withUntil(
                    (existing.watch && { ...existing.watch, requestedAt: startedAt }) ?? {
                      startedAt,
                      headSha: null,
                      failedChecks: [],
                      passed: false,
                      passedChecks: [],
                      conflicting: false,
                      // Watching again must not repeat check or conflict news the last watch told.
                      ...initialWatchProgress(existing.endedWatch, now),
                      // CI pending with no failure yet at the start may fail before the first
                      // read. A caller's fresh read beats the link's last sync; a finished-checks
                      // answer kept from the last watch may be an older head's.
                      ...((command.type === "thread.pull-request.watch" &&
                      command.checksPending !== undefined
                        ? command.checksPending
                        : existing.snapshot?.checksState === "pending" ||
                          existing.endedWatch?.checksPending === true) && { checksPending: true }),
                      wakes: 0,
                    },
                    command.until,
                  );
          if (watch === existing.watch && links === linked) return thread;
          const final =
            command.type === "thread.pull-request-watch.sync" && watch === undefined
              ? command.endedWatch
              : undefined;
          return {
            ...thread,
            ...normalizeThreadPullRequestState(thread),
            pullRequests: links.map((link) =>
              link === existing
                ? withPullRequestWatch(final ? { ...link, watch: final } : link, watch)
                : link,
            ),
            updatedAt: command.type === "thread.pull-request.watch" ? now : thread.updatedAt,
          };
        }
        case "thread.pull-request.sync": {
          const state = normalizeThreadPullRequestState(thread);
          const discovered = command.branchPullRequest;
          const shouldLink =
            discovered !== null &&
            state.pullRequestAutoLink &&
            !state.pullRequests.some((link) =>
              threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(discovered)),
            );
          return {
            ...thread,
            ...state,
            branchPullRequest: discovered,
            pullRequests: shouldLink
              ? [
                  ...state.pullRequests,
                  { ...legacyPullRequestLink(thread, discovered, now), source: "branch" as const },
                ]
              : state.pullRequests,
            updatedAt: thread.updatedAt,
          };
        }
        case "thread.title.regeneration.complete":
          return thread.titleRegeneration?.requestId === command.requestId
            ? {
                ...thread,
                ...(command.title === undefined ? {} : { title: command.title }),
                titleRegeneration: null,
                updatedAt: now,
              }
            : thread;
        case "thread.captain.set":
          return {
            ...thread,
            captain: command.captain ? { promotedAt: DateTime.formatIso(now) } : null,
            captainEndedAt: command.captain ? null : DateTime.formatIso(now),
            updatedAt: now,
          };
        case "thread.tool-overrides.set": {
          if (!toolOverridesChanged) return thread;
          const { toolOverrides: _previous, ...rest } = thread;
          return threadToolOverridesEqual(command.toolOverrides, undefined)
            ? { ...rest, updatedAt: now }
            : { ...thread, toolOverrides: command.toolOverrides, updatedAt: now };
        }
        case "thread.runtime-mode.set":
          return { ...thread, runtimeMode: command.runtimeMode, updatedAt: now };
        case "thread.interaction-mode.set":
          return { ...thread, interactionMode: command.interactionMode, updatedAt: now };
        case "thread.model-selection.set":
        case "provider.switch":
          return {
            ...thread,
            providerInstanceId: command.modelSelection.instanceId,
            modelSelection: command.modelSelection,
            updatedAt: now,
          };
      }
    })();
    if (
      command.type === "thread.pull-request-link.sync" ||
      command.type === "thread.pull-request-watch.sync"
    ) {
      if (updatedThread === thread) return;
      const link = threadPullRequestsOf(updatedThread).find((candidate) =>
        threadPullRequestKeysEqual(candidate, normalizeThreadPullRequestKey(command)),
      );
      if (link === undefined) return;
      yield* emit(
        events,
        command,
      )({
        type: "thread.pull-request-link-updated",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: link,
      });
      return;
    }
    if (command.type === "thread.pull-request.merge-settlement" && updatedThread === thread) return;
    const eventType = (() => {
      switch (command.type) {
        case "thread.archive":
          return "thread.archived" as const;
        case "thread.unarchive":
          return "thread.unarchived" as const;
        case "thread.settle":
          return "thread.settled" as const;
        case "thread.unsettle":
          return "thread.unsettled" as const;
        case "thread.snooze":
          return "thread.snoozed" as const;
        case "thread.unsnooze":
          return "thread.unsnoozed" as const;
        case "thread.auto-settle.set":
          return "thread.auto-settle-set" as const;
        case "thread.pin":
          return "thread.pinned" as const;
        case "thread.unpin":
          return "thread.unpinned" as const;
        case "thread.pin.reorder":
          return "thread.pin-reordered" as const;
        case "thread.active.reorder":
          return "thread.active-reordered" as const;
        case "thread.mark-unread":
          return "thread.marked-unread" as const;
        case "thread.issue.set":
        case "thread.captain.set":
        case "thread.tool-overrides.set":
        case "thread.metadata.update":
        case "thread.title.regeneration.complete":
          return "thread.metadata-updated" as const;
        case "thread.pull-request.merge-settlement":
        case "thread.pull-request.link":
        case "thread.pull-request.unlink":
        case "thread.pull-request.watch":
        case "thread.pull-request.sync":
          return "thread.pull-request-synced" as const;
        case "thread.runtime-mode.set":
          return "thread.runtime-mode-updated" as const;
        case "thread.interaction-mode.set":
          return "thread.interaction-mode-updated" as const;
        case "thread.model-selection.set":
          return thread.providerInstanceId === command.modelSelection.instanceId
            ? ("thread.model-selection-updated" as const)
            : ("thread.provider-switched" as const);
        case "provider.switch":
          return "thread.provider-switched" as const;
      }
    })();
    yield* emit(
      events,
      command,
    )({
      type: eventType,
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });

    if (command.type === "thread.captain.set") {
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        providerInstanceId: updatedThread.providerInstanceId,
        occurredAt: now,
        payload: captainRoleNotice(command, now),
      });
    }

    if (command.type === "thread.pull-request.watch" && command.watching) {
      yield* resumeQueuedPullRequestWakes(command, thread, updatedThread, now, events);
    }

    if (command.type === "thread.metadata.update" && command.regenerateTitle === true) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
          type: "regenerate",
        }),
      ]);
    }

    if (command.type === "thread.archive" && archive !== undefined) {
      const projection = archive;
      const emitEvent = emit(events, command);
      const activeRunIds = new Set(
        projection.runs
          .filter(
            (run) =>
              run.status === "queued" || run.status === "preparing" || run.status === "starting",
          )
          .map((run) => run.id),
      );
      for (const run of projection.runs.filter((candidate) => activeRunIds.has(candidate.id))) {
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
        });
      }
      for (const attempt of projection.attempts.filter(
        (candidate) =>
          activeRunIds.has(candidate.runId) &&
          (candidate.status === "pending" || candidate.status === "running"),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === attempt.runId)!;
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: command.threadId,
          runId: attempt.runId,
          nodeId: attempt.rootNodeId,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...attempt, status: "cancelled", completedAt: now },
        });
      }
      for (const node of projection.nodes.filter(
        (candidate) =>
          candidate.runId !== null &&
          activeRunIds.has(candidate.runId) &&
          ["pending", "running", "waiting"].includes(candidate.status),
      )) {
        const run = projection.runs.find((candidate) => candidate.id === node.runId)!;
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: node.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...node, status: "cancelled", completedAt: now },
        });
      }
      for (const item of projection.turnItems) {
        if (
          item.runId !== null &&
          activeRunIds.has(item.runId) &&
          item.type === "command_execution" &&
          item.input === WORKSPACE_PREPARATION_INPUT
        ) {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId: item.runId,
            occurredAt: now,
            payload: { ...item, status: "interrupted", completedAt: now, updatedAt: now },
          });
        }
      }
      yield* disposeAllDelegatedCompletionCohorts({
        command,
        events,
        projection: yield* getProjectionWithPendingEvents(command.threadId, events),
        now,
        cancelQueuedDelivery: false,
      });
    }

    // Idle sessions can be unloaded. A captain still working needs its session to finish.
    const detachSessionIds = new Set(
      toolsChanged || command.type === "thread.archive" || detachOnSettle
        ? (providerContext?.providerSessions ?? []).map((session) => session.id)
        : command.type === "thread.metadata.update" &&
            command.worktreePath !== undefined &&
            command.worktreePath !== thread.worktreePath
          ? (providerContext?.providerSessions ?? []).map((session) => session.id)
          : command.type === "thread.runtime-mode.set"
            ? (providerContext?.providerSessions ?? [])
                .filter(
                  (session) => !session.capabilities.sessions.supportsRuntimeModeSwitchInSession,
                )
                .map((session) => session.id)
            : (providerSwitchPlan?.releaseProviderSessionIds ?? []),
    );
    if (detachSessionIds.size > 0) {
      const detachReason = toolsChanged
        ? "Thread tools changed."
        : command.type === "thread.archive"
          ? "Thread archived."
          : command.type === "thread.settle"
            ? "Thread settled."
            : command.type === "thread.metadata.update"
              ? "Workspace changed."
              : command.type === "thread.runtime-mode.set"
                ? "Runtime mode changed."
                : "Provider or model selection changed.";
      const liveSessions = (providerContext?.providerSessions ?? []).filter(
        (session) =>
          detachSessionIds.has(session.id) &&
          session.status !== "stopped" &&
          session.status !== "error",
      );
      yield* Effect.forEach(
        liveSessions,
        (session) =>
          Effect.gen(function* () {
            yield* emit(
              events,
              command,
            )({
              type: "provider-session.detached",
              threadId: command.threadId,
              driver: session.driver,
              providerInstanceId: session.providerInstanceId,
              occurredAt: now,
              payload: {
                providerSessionId: session.id,
                detachedAt: now,
                reason: detachReason,
              },
            });
            const pendingEffect = {
              id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "provider-session.detach",
                providerSessionId: session.id,
                detail: detachReason,
                // Revoke on archive and when the provider needs a fresh tool
                // snapshot. Workspace handoffs retain their credentials.
                ...(toolsChanged || command.type === "thread.archive"
                  ? { revokeMcpCredential: true }
                  : {}),
              },
            } satisfies PendingOrchestrationEffectV2;
            yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
          }),
        { concurrency: 1, discard: true },
      );
    }

    if (command.type === "thread.archive") {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:terminal.cleanup`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "terminal.cleanup" },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  const dispatchProviderSessionDetach = Effect.fn("orchestrationV2.dispatch.providerSessionDetach")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "provider-session.detach" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerSessions"])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const session = projection.providerSessions.find(
        (candidate) => candidate.id === command.providerSessionId,
      );
      if (session === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${command.providerSessionId} does not belong to thread ${command.threadId}.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: {
          providerSessionId: session.id,
          detachedAt: now,
          ...(command.reason === undefined ? {} : { reason: command.reason }),
        },
      });
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-session.detach:${command.providerSessionId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-session.detach",
          providerSessionId: command.providerSessionId,
          ...(command.reason === undefined ? {} : { detail: command.reason }),
        },
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    },
  );

  const recheckAgentAccess = (
    command: OrchestrationV2ServerCommand,
    source?: Pick<OrchestrationV2AppThread, "id" | "runtimeMode" | "interactionMode">,
  ) =>
    checkDispatchModeLimit(
      command,
      commandThreadId(command),
      projectionStore.getThreadShell,
      source,
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof DispatchModeRefusal
          ? new OrchestratorCommandRejectedError({
              commandType: command.type,
              commandId: command.commandId,
              cause,
            })
          : new OrchestratorProjectionError({ threadId: commandThreadId(command), cause }),
      ),
    );

  const dispatchThreadFork = Effect.fn("orchestrationV2.dispatch.threadFork")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.fork" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });

    const sourceProjection = yield* projectionStore
      .getThreadRecords(command.sourceThreadId, [
        "runs",
        "checkpoints",
        "providerThreads",
        "providerTurns",
        "attempts",
        "contextTransfers",
      ])
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.sourceThreadId,
              cause,
            }),
        ),
      );

    yield* recheckAgentAccess(command, sourceProjection.thread);
    // A retried fork was handled by its command receipt. A new command
    // must not replace a thread (or a tombstone) or its group membership.
    const targetExists = yield* projectionStore.getThread(command.targetThreadId).pipe(
      Effect.map(() => true),
      Effect.catchTag("ProjectionStoreThreadNotFoundError", () => Effect.succeed(false)),
      mapDispatchError(command),
    );
    if (targetExists) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          command.sideChat === true
            ? "The side chat identifier is already in use."
            : "The fork identifier is already in use.",
      });
    }
    if (command.sideChat === true) {
      const refuse = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      if (
        sourceProjection.thread.deletedAt !== null ||
        sourceProjection.thread.archivedAt !== null
      ) {
        return yield* refuse(`Thread ${command.sourceThreadId} is not active.`);
      }
      // The fork would copy no worktree path and run in the project checkout.
      if (sideChatSourceWorktreePending(sourceProjection)) {
        return yield* refuse(
          `Thread ${command.sourceThreadId} has no worktree yet. Start the side chat once its worktree is set up.`,
        );
      }
    }

    const sourceRun = runForSourcePoint(sourceProjection, command.sourcePoint);

    // A deleted thread's inherited responses can still be forked while a surviving fork shows them.
    if (
      sourceProjection.thread.deletedAt !== null &&
      (sourceRun === null ||
        !(yield* projectionStore
          .isRunShownByLiveFork(command.sourceThreadId, sourceRun.id)
          .pipe(mapDispatchError(command))))
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.sourceThreadId} was deleted.`,
      });
    }

    // A side chat may open during the parent's first turn; it starts from a digest instead.
    if (
      sourceRun === null &&
      !(command.sideChat === true && command.sourcePoint.type === "latest_stable")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No stable source run was found for fork source ${command.sourcePoint.type}.`,
      });
    }
    if (sourceRun !== null && !isForkableSourceRunStatus(sourceRun.status)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: forkableSourceRunStatusError(sourceRun),
      });
    }
    const sourceProviderThread =
      sourceRun === null ? undefined : providerThreadForRun(sourceProjection, sourceRun);
    const now = command.createdAt ?? (yield* DateTime.now);
    const emitEvent = emit(events, command);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: sourceProjection.thread.id,
        targetThreadId: command.targetThreadId,
        type: "fork",
      }),
    );
    const { targetThread, transfer } = yield* threadForkService
      .plan({
        sourceProjection,
        sourceRun,
        sourceProviderThread,
        canonicalSourcePoint:
          sourceRun === null
            ? { threadId: sourceProjection.thread.id }
            : contextSourcePointForRun(sourceProjection, sourceRun),
        transferId,
        targetThreadId: command.targetThreadId,
        ...(command.title === undefined ? {} : { title: command.title }),
        ...(command.sideChat === true ? { sideChat: true } : {}),
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        createdAt: now,
      })
      .pipe(mapDispatchError(command));

    // Fork and source membership commit together. Side chats and hidden
    // sources must not carry even legacy membership through a context copy.
    const source = sourceProjection.thread;
    const share =
      command.sideChat !== true &&
      canShareGroup(source) &&
      (yield* settingsService.getSettings.pipe(mapDispatchError(command))).threadGroupsEnabled;
    const group = share ? (source.group ?? (yield* newGroupFor(source.title))) : undefined;
    if (group && !source.group) {
      yield* emitEvent({
        type: "thread.metadata-updated",
        threadId: source.id,
        providerInstanceId: source.providerInstanceId,
        occurredAt: now,
        payload: { ...source, group },
      });
    }
    yield* emitEvent({
      type: "thread.created",
      threadId: command.targetThreadId,
      providerInstanceId: targetThread.providerInstanceId,
      occurredAt: now,
      payload: group ? { ...targetThread, group } : targetThread,
    });
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: transfer.sourceProviderInstanceId ?? targetThread.providerInstanceId,
      occurredAt: now,
      payload: transfer,
    });
  });

  const dispatchThreadMergeBack = Effect.fn("orchestrationV2.dispatch.threadMergeBack")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.merge_back" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.source_thread_id": command.sourceThreadId,
      "orchestration_v2.target_thread_id": command.targetThreadId,
      "orchestration_v2.source_point_type": command.sourcePoint.type,
    });

    const sourceProjection = yield* projectionStore
      .getThreadRecords(command.sourceThreadId, [
        "runs",
        "checkpoints",
        "providerThreads",
        "providerTurns",
        "attempts",
        "contextTransfers",
      ])
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.sourceThreadId,
              cause,
            }),
        ),
      );
    yield* recheckAgentAccess(command, sourceProjection.thread);
    const targetProjection = yield* projectionStore
      .getThreadRecords(command.targetThreadId, ["runs", "contextTransfers"])
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProjectionError({
              threadId: command.targetThreadId,
              cause,
            }),
        ),
      );

    if (
      sourceProjection.thread.deletedAt !== null ||
      targetProjection.thread.deletedAt !== null ||
      targetProjection.thread.archivedAt !== null
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "The source must exist and the target must be active to merge back.",
      });
    }
    if (
      sourceProjection.thread.projectId !== targetProjection.thread.projectId ||
      sourceProjection.thread.lineage.relationshipToParent !== "fork" ||
      sourceProjection.thread.lineage.parentThreadId !== command.targetThreadId
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.sourceThreadId} is not a fork of ${command.targetThreadId}.`,
      });
    }
    // Queued runs cannot consume merge-back context, so a pending transfer would wait behind
    // them. Refuse until the target is idle.
    if (targetProjection.runs.some((run) => isBlockingRun(run) || run.status === "queued")) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          "Finish or stop the target thread's active work and clear its queue before merging back.",
      });
    }

    const otherPendingMergeBack = targetProjection.contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.status === "pending" &&
        transfer.targetThreadId === command.targetThreadId &&
        transfer.sourceThreadId !== command.sourceThreadId,
    );
    if (otherPendingMergeBack) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.targetThreadId} already has pending context from another side chat or fork. Send a message there first.`,
      });
    }

    const sourceRun = runForSourcePoint(sourceProjection, command.sourcePoint);
    if (sourceRun === null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No stable source run was found for merge-back source ${command.sourcePoint.type}.`,
      });
    }
    if (sourceRun.status !== "completed" && sourceRun.status !== "waiting") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Merge-back source run ${sourceRun.id} is ${sourceRun.status}; only provider-finished runs are supported.`,
      });
    }

    const forkTransfer = sourceProjection.contextTransfers.findLast(
      (transfer) =>
        transfer.type === "fork" &&
        transfer.sourceThreadId === command.targetThreadId &&
        transfer.targetThreadId === command.sourceThreadId,
    );
    if (forkTransfer === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `No fork transfer exists between ${command.targetThreadId} and ${command.sourceThreadId}.`,
      });
    }

    const sourceProviderThread = providerThreadForRun(sourceProjection, sourceRun);
    const now = command.createdAt ?? (yield* DateTime.now);
    const emitEvent = emit(events, command);
    const transferId = yield* mapDispatchError(command)(
      idAllocator.allocate.contextTransfer({
        sourceThreadId: command.sourceThreadId,
        targetThreadId: command.targetThreadId,
        type: "merge_back",
      }),
    );
    // The parent's next message carries one merge-back, so a newer merge from
    // this or a sibling fork replaces any still pending.
    const pendingMergeBackTransfersForPair = targetProjection.contextTransfers.filter(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.status === "pending" &&
        transfer.targetThreadId === command.targetThreadId,
    );
    const transfer: OrchestrationV2ContextTransfer = {
      id: transferId,
      type: "merge_back",
      sourceThreadId: command.sourceThreadId,
      targetThreadId: command.targetThreadId,
      sourcePoint: contextSourcePointForRun(sourceProjection, sourceRun),
      basePoint: forkTransfer.sourcePoint,
      sourceProviderInstanceId: sourceRun.providerInstanceId,
      targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
      targetRunId: null,
      status: "pending",
      resolution: null,
      createdBy: command.createdBy,
      error:
        sourceProviderThread === undefined ? "Source merge-back run has no provider thread." : null,
      createdAt: now,
      updatedAt: now,
      consumedAt: null,
    };

    for (const pendingTransfer of pendingMergeBackTransfersForPair) {
      yield* emitEvent({
        type: "context-transfer.updated",
        threadId: command.targetThreadId,
        providerInstanceId: sourceRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...pendingTransfer,
          status: "superseded",
          error: `Superseded by merge-back transfer ${transferId}.`,
          updatedAt: now,
        },
      });
    }
    yield* emitEvent({
      type: "context-transfer.created",
      threadId: command.targetThreadId,
      providerInstanceId: sourceRun.providerInstanceId,
      occurredAt: now,
      payload: transfer,
    });
  });

  const dismissPendingSecretRequests = Effect.fn("Orchestrator.dismissPendingSecretRequests")(
    function* (input: {
      readonly command: Extract<
        OrchestrationV2ServerCommand,
        {
          readonly type:
            | "message.dispatch"
            | "queued-message.promote-to-steer"
            | "run.interrupt"
            | "thread.stop";
        }
      >;
      readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
      readonly run: OrchestrationV2Run;
      readonly now: DateTime.Utc;
    }) {
      const pending = yield* projectionStore
        .getThreadRecords(input.command.threadId, ["turnItems"], {
          turnItemTypes: ["secret_request"],
          turnItemRunId: input.run.id,
          turnItemStatuses: ["waiting"],
        })
        .pipe(mapDispatchError(input.command));
      const emitEvent = emit(input.events, input.command);
      for (const item of pending.turnItems) {
        if (item.type !== "secret_request" || item.secretStatus !== "pending") continue;
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: input.command.threadId,
          runId: input.run.id,
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
          providerInstanceId: input.run.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...item,
            status: "cancelled",
            secretStatus: "cancelled",
            completedAt: input.now,
            updatedAt: input.now,
          },
        });
      }
    },
  );

  const dispatchSteerIntoRun = (input: {
    readonly command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "runs"
      | "messages"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "subagents"
      | "attempts"
      | "nodes"
      | "thread"
      | "turnItems"
      | "runtimeRequests"
    >;
    readonly modelSelection: ModelSelection;
    readonly targetRunId: OrchestrationV2Run["id"];
    readonly messageId: OrchestrationV2ConversationMessage["id"];
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: import("@t3tools/contracts").OrchestrationMessageContext | undefined;
    readonly createdBy: OrchestrationV2ConversationMessage["createdBy"];
    readonly creationSource: OrchestrationV2ConversationMessage["creationSource"];
    readonly scheduledTaskId?: OrchestrationV2ConversationMessage["scheduledTaskId"];
    readonly senderThreadId?: OrchestrationV2ConversationMessage["senderThreadId"];
    readonly idleCompaction?: OrchestrationV2ConversationMessage["idleCompaction"];
    readonly delegatedCompletion?: OrchestrationV2ConversationMessage["delegatedCompletion"];
    readonly askingProviderThreadId?: ProviderThreadId | undefined;
    readonly notification?: OrchestrationV2ConversationMessage["notification"];
    readonly forceRestart: boolean;
  }) =>
    Effect.gen(function* () {
      const targetRun = input.projection.runs.find(
        (candidate) => candidate.id === input.targetRunId,
      );
      if (targetRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${input.targetRunId} was not found.`,
        });
      }
      if (isNativeMaintenanceCommand(input)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause:
            input.text.trim().toLowerCase() === "/compact"
              ? "Context compaction must run as a separate turn. Wait for the active turn to finish, or stop it first."
              : "Signing out must run as a separate turn. Wait for the active turn to finish, or stop it first.",
        });
      }
      if (isGoalCommand(input)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause:
            "Goal commands must run as a separate turn. Wait for the active turn to finish, or stop it first.",
        });
      }
      const targetMessage = input.projection.messages.find(
        (message) => message.id === targetRun.userMessageId,
      );
      if (targetMessage !== undefined && isNativeMaintenanceCommand(targetMessage)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause:
            targetMessage.text.trim().toLowerCase() === "/compact"
              ? "Wait for context compaction to finish before steering the thread."
              : "Wait for sign-out to finish before steering the thread.",
        });
      }
      const rootNodeId = targetRun.rootNodeId;
      if (rootNodeId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${targetRun.id} has no root node.`,
        });
      }
      if (targetRun.status !== "running") {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Target run ${targetRun.id} is ${targetRun.status} and cannot be steered.`,
        });
      }
      const providerThread = input.projection.providerThreads.find(
        (candidate) => candidate.id === targetRun.providerThreadId,
      );
      if (providerThread === undefined || providerThread.providerSessionId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Provider thread ${targetRun.providerThreadId} has no active provider session for steering.`,
        });
      }
      const providerSessionId = providerThread.providerSessionId;
      const providerTurn = input.projection.providerTurns.find(
        (candidate) =>
          candidate.runAttemptId === targetRun.activeAttemptId && candidate.status === "running",
      );
      if (providerTurn === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `No running provider turn found for active run ${targetRun.id}.`,
        });
      }
      const sessionOption = yield* providerSessions.get(providerSessionId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
      if (Option.isNone(sessionOption)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Provider session ${providerThread.providerSessionId} is not active.`,
        });
      }

      const session = sessionOption.value;
      const now = yield* DateTime.now;
      const emitEvent = emit(input.events, input.command);
      const selectionChanged = !modelSelectionsEqual(
        targetRun.modelSelection,
        input.modelSelection,
      );
      const providerInstanceChanged =
        targetRun.providerInstanceId !== input.modelSelection.instanceId;
      const selectionTransition =
        selectionChanged && !providerInstanceChanged
          ? yield* providerAdapters.get(targetRun.providerInstanceId).pipe(
              Effect.flatMap((adapter) =>
                adapter.planSelectionTransition({
                  current: targetRun.modelSelection,
                  target: input.modelSelection,
                  sessionCapabilities: session.providerSession.capabilities,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: input.command.commandId,
                    providerInstanceId: targetRun.providerInstanceId,
                    cause,
                  }),
              ),
            )
          : null;
      if (selectionTransition?.type === "reject") {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: selectionTransition.reason,
        });
      }
      const appendSteeringMessage = (messageInput: {
        readonly runId: OrchestrationV2Run["id"];
        readonly nodeId: OrchestrationV2ExecutionNode["id"];
        readonly providerTurnId: typeof providerTurn.id | null;
        readonly providerThreadId: OrchestrationV2ProviderThread["id"];
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.gen(function* () {
          const message: OrchestrationV2ConversationMessage = {
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            ...(input.askingProviderThreadId === undefined
              ? {}
              : { askingProviderThreadId: input.askingProviderThreadId }),
            ...(input.delegatedCompletion === undefined
              ? {}
              : { delegatedCompletion: input.delegatedCompletion }),
            ...(input.notification === undefined ? {} : { notification: input.notification }),
            ...(input.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: input.scheduledTaskId }),
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
            id: input.messageId,
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            role: "user",
            text: input.text,
            attachments: input.attachments,
            ...(input.context ? { context: input.context } : {}),
            streaming: false,
            createdAt: now,
            updatedAt: now,
          };
          const turnItem: OrchestrationV2TurnItem = {
            createdBy: input.createdBy,
            creationSource: input.creationSource,
            ...(input.scheduledTaskId === undefined
              ? {}
              : { scheduledTaskId: input.scheduledTaskId }),
            ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
            ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
            id: idAllocator.derive.userTurnItem({ messageId: input.messageId }),
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerThreadId: messageInput.providerThreadId,
            providerTurnId: messageInput.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* nextTurnItemOrdinal(input.projection),
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId: input.messageId,
            inputIntent:
              input.command.type === "queued-message.promote-to-steer"
                ? "promoted_queued_to_steer"
                : "steer",
            text: input.text,
            attachments: input.attachments,
            ...(input.context ? { context: input.context } : {}),
          };
          yield* emitEvent({
            type: "message.updated",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerInstanceId: messageInput.providerInstanceId,
            occurredAt: now,
            payload: message,
          });
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: input.command.threadId,
            runId: messageInput.runId,
            nodeId: messageInput.nodeId,
            providerInstanceId: messageInput.providerInstanceId,
            occurredAt: now,
            payload: notificationTurnItem(turnItem, message, input.projection.subagents),
          });
        });

      // A selection the provider applies on its next turn joins the running
      // turn as a steer and waits for the next turn. Restarting the turn for it
      // would end the turn's native subagents, which a steer must never do.
      const selectionMustApplyNow =
        selectionChanged &&
        (providerInstanceChanged || selectionTransition?.type !== "apply_on_next_turn");
      const steeringPolicy = yield* enforceCommandPolicy(input.command)(
        commandPolicy.decideSteeringExecution({
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          providerInstanceId: targetRun.providerInstanceId,
          capabilities: session.providerSession.capabilities,
          forceRestart: input.forceRestart || selectionMustApplyNow,
        }),
      );

      if (
        input.command.type === "queued-message.promote-to-steer" &&
        input.command.unattended === true &&
        (steeringPolicy !== "active_steering" ||
          session.providerSession.capabilities.turns.activeSteeringInterruptsTools === true)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: "A scheduled prompt cannot restart a turn or interrupt tools.",
        });
      }

      if (steeringPolicy === "active_steering") {
        // An agent's steer never reaches a live question the turn waits on; queued promotions still steer.
        if (input.command.type === "message.dispatch" && input.creationSource === "mcp") {
          const requestIds = liveQuestionRequestIds({
            runtimeRequests: input.projection.runtimeRequests,
            providerTurns: [providerTurn],
          });
          if (requestIds.length > 0) {
            return yield* new OrchestratorSteerBlockedByQuestionError({
              commandId: input.command.commandId,
              threadId: input.command.threadId,
              requestIds,
            });
          }
        }
        // The steer's selection becomes the saved next-turn choice, even when it
        // matches the running run again. A delegated completion carries the
        // run's selection, not a user choice, so it never replaces the saved one.
        // The saved choice may name another instance, so it moves with the steer.
        const instanceChanged =
          input.projection.thread.providerInstanceId !== input.modelSelection.instanceId;
        if (
          input.delegatedCompletion === undefined &&
          input.notification === undefined &&
          (instanceChanged ||
            !modelSelectionsEqual(input.projection.thread.modelSelection, input.modelSelection))
        ) {
          yield* emitEvent({
            type: instanceChanged ? "thread.provider-switched" : "thread.model-selection-updated",
            threadId: input.command.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...input.projection.thread,
              providerInstanceId: input.modelSelection.instanceId,
              modelSelection: input.modelSelection,
              updatedAt: now,
            },
          });
        }
        // A user's steer supersedes a waiting prompt. Provider and scheduled
        // notifications must leave the private form available.
        if (
          input.createdBy === "user" &&
          input.scheduledTaskId === undefined &&
          input.delegatedCompletion === undefined &&
          input.notification === undefined
        )
          yield* dismissPendingSecretRequests({
            command: input.command,
            events: input.events,
            run: targetRun,
            now,
          });
        yield* appendSteeringMessage({
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerTurnId: providerTurn.id,
          providerThreadId: providerThread.id,
          providerInstanceId: targetRun.providerInstanceId,
        });
        yield* Ref.update(input.effects, (existing) => [
          ...existing,
          {
            id: `effect:${input.command.commandId}:provider-turn.steer:${providerTurn.id}`,
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            request: {
              type: "provider-turn.steer",
              providerSessionId,
              providerThreadId: providerThread.id,
              providerTurnId: providerTurn.id,
              messageId: input.messageId,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
        return;
      }

      const currentAttempt = input.projection.attempts.find(
        (candidate) => candidate.id === targetRun.activeAttemptId,
      );
      const currentRootNode = input.projection.nodes.find(
        (candidate) => candidate.id === rootNodeId,
      );
      const attemptOrdinal =
        Math.max(
          0,
          ...input.projection.attempts
            .filter((candidate) => candidate.runId === targetRun.id)
            .map((candidate) => candidate.attemptOrdinal),
        ) + 1;
      const nextAttemptId = idAllocator.derive.runAttempt({
        runId: targetRun.id,
        attemptOrdinal,
      });
      const nextRootNodeId = idAllocator.derive.rootNodeAttempt({
        runId: targetRun.id,
        attemptOrdinal,
      });
      let restartProviderThread = providerThread;
      let restartSessionTransition:
        | {
            readonly type: "replace";
            readonly replacementProviderSessionId: ProviderSessionId;
          }
        | { readonly type: "detach" }
        | null = null;
      let restartHandoff: OrchestrationV2ContextHandoff | null = null;
      let restartTransfer: OrchestrationV2ContextTransfer | null = null;
      const canResumeAcrossInstances =
        providerInstanceChanged &&
        providerThread.nativeThreadRef !== null &&
        (yield* providerSwitchService
          .plan({
            projection: {
              ...input.projection,
              thread: { ...input.projection.thread, modelSelection: targetRun.modelSelection },
            },
            targetModelSelection: input.modelSelection,
          })
          .pipe(mapDispatchError(input.command))).transition.type === "restart_and_resume";
      const requiresProviderThreadHandoff =
        (providerInstanceChanged && !canResumeAcrossInstances) ||
        selectionTransition?.type === "create_with_handoff";
      const requiresProviderSessionRestart =
        canResumeAcrossInstances || selectionTransition?.type === "restart_session";
      if (requiresProviderThreadHandoff) {
        const targetAdapter = yield* providerAdapters.get(input.modelSelection.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: input.command.commandId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        const targetCapabilities = yield* targetAdapter.getCapabilities().pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: input.command.commandId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        yield* enforceCommandPolicy(input.command)(
          commandPolicy.ensureContextHandoff({
            commandId: input.command.commandId,
            threadId: input.command.threadId,
            providerInstanceId: input.modelSelection.instanceId,
            capabilities: targetCapabilities,
            strategy: "full_thread_summary",
          }),
        );
        const existingTargetProviderThread = rootProviderThreadsForProvider(
          input.projection,
          input.modelSelection.instanceId,
        ).find((candidate) => candidate.id !== providerThread.id);
        const targetProviderSessionId =
          existingTargetProviderThread?.providerSessionId ??
          (yield* mapDispatchError(input.command)(
            providerSessionIdFor({
              adapter: targetAdapter,
              providerInstanceId: input.modelSelection.instanceId,
              threadId: input.command.threadId,
            }),
          ));
        const targetProviderThreadBase: OrchestrationV2ProviderThread =
          existingTargetProviderThread === undefined
            ? {
                id: idAllocator.derive.providerThread({
                  driver: targetAdapter.driver,
                  nativeThreadId: `pending:${targetRun.id}:attempt:${attemptOrdinal}`,
                }),
                driver: targetAdapter.driver,
                providerInstanceId: input.modelSelection.instanceId,
                providerSessionId: targetProviderSessionId,
                appThreadId: input.command.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded",
                firstRunOrdinal: targetRun.ordinal,
                lastRunOrdinal: targetRun.ordinal,
                handoffIds: [],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...existingTargetProviderThread,
                providerSessionId: targetProviderSessionId,
                lastRunOrdinal: targetRun.ordinal,
                updatedAt: now,
              };
        const transferId = yield* mapDispatchError(input.command)(
          idAllocator.allocate.contextTransfer({
            sourceThreadId: input.command.threadId,
            targetThreadId: input.command.threadId,
            type: "provider_handoff",
          }),
        );
        const contextBoundary = contextBoundaryOrdinal(input.projection);
        restartHandoff = yield* contextHandoffService
          .prepareProviderHandoff({
            threadId: input.command.threadId,
            targetRunId: targetRun.id,
            transferId,
            fromProviderThreadIds: [providerThread.id],
            toProviderThreadId: targetProviderThreadBase.id,
            fromProviderInstanceId: targetRun.providerInstanceId,
            toProviderInstanceId: input.modelSelection.instanceId,
            coveredRunOrdinals: { from: Math.max(1, contextBoundary), to: targetRun.ordinal },
            strategy: "full_thread_summary",
            items: yield* readHandoffItems(
              input.command.threadId,
              contextBoundary === 0
                ? undefined
                : input.projection.runs
                    .filter((run) =>
                      runAfterContextBoundary(input.projection, run, contextBoundary),
                    )
                    .map((run) => run.id),
            ),
            runs: input.projection.runs,
            createdAt: now,
          })
          .pipe(mapDispatchError(input.command));
        restartProviderThread = {
          ...targetProviderThreadBase,
          handoffIds: Array.from(
            new Set([...targetProviderThreadBase.handoffIds, restartHandoff.id]),
          ),
        };
        restartTransfer = {
          id: transferId,
          type: "provider_handoff",
          sourceThreadId: input.command.threadId,
          targetThreadId: input.command.threadId,
          sourcePoint: contextSourcePointForRun(input.projection, targetRun),
          basePoint: null,
          sourceProviderInstanceId: targetRun.providerInstanceId,
          targetProviderInstanceId: input.modelSelection.instanceId,
          targetRunId: targetRun.id,
          status: "consumed",
          resolution: {
            strategy: "portable_context",
            contextHandoffId: restartHandoff.id,
          },
          createdBy: input.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        };
        restartSessionTransition = { type: "detach" };
      } else if (requiresProviderSessionRestart) {
        const nextProviderSessionId = yield* mapDispatchError(input.command)(
          idAllocator.allocate.providerSession({
            providerInstanceId: input.modelSelection.instanceId,
            threadId: input.command.threadId,
          }),
        );
        restartProviderThread = {
          ...providerThread,
          providerInstanceId: input.modelSelection.instanceId,
          providerSessionId: nextProviderSessionId,
          status: "not_loaded",
          updatedAt: now,
        };
        restartSessionTransition = {
          type: "replace",
          replacementProviderSessionId: nextProviderSessionId,
        };
      }
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: input.projection.thread, modelSelection: input.modelSelection })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: input.command.commandId,
                commandType: input.command.type,
                cause,
              }),
          ),
        );
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: input.command.threadId,
          runId: targetRun.id,
          rootNodeId: nextRootNodeId,
          providerThreadId: restartProviderThread.id,
          cwd:
            resolvedRuntimePolicy.cwd ??
            input.projection.thread.worktreePath ??
            session.providerSession.cwd,
          createdAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: input.command.commandId,
                commandType: input.command.type,
                cause,
              }),
          ),
        );
      const ensuredCheckpointScope = yield* checkpointService.ensureScope(checkpointScope).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: input.command.commandId,
              commandType: input.command.type,
              cause,
            }),
        ),
      );
      const restartedRun: OrchestrationV2Run = {
        ...targetRun,
        providerInstanceId: input.modelSelection.instanceId,
        modelSelection: input.modelSelection,
        providerThreadId: restartProviderThread.id,
        rootNodeId: nextRootNodeId,
        activeAttemptId: nextAttemptId,
        userMessageId: input.messageId,
        status: "starting",
        contextHandoffId: restartHandoff?.id ?? targetRun.contextHandoffId,
      };
      const nextAttempt: OrchestrationV2RunAttempt = {
        id: nextAttemptId,
        runId: targetRun.id,
        attemptOrdinal,
        rootNodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        providerThreadId: restartProviderThread.id,
        providerTurnId: null,
        reason: "steering_restart",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const nextRootNode: OrchestrationV2ExecutionNode = {
        id: nextRootNodeId,
        threadId: input.command.threadId,
        runId: targetRun.id,
        parentNodeId: null,
        rootNodeId: nextRootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: restartProviderThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: ensuredCheckpointScope.id,
        startedAt: null,
        completedAt: null,
      };
      if (currentAttempt !== undefined) {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerInstanceId: targetRun.providerInstanceId,
          occurredAt: now,
          payload: { ...currentAttempt, status: "superseded", completedAt: now },
        });
      }
      if (currentRootNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          nodeId: rootNodeId,
          providerInstanceId: targetRun.providerInstanceId,
          occurredAt: now,
          payload: { ...currentRootNode, status: "interrupted", completedAt: now },
        });
      }
      if (selectionChanged) {
        yield* emitEvent({
          type: providerInstanceChanged
            ? "thread.provider-switched"
            : "thread.model-selection-updated",
          threadId: input.command.threadId,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...input.projection.thread,
            providerInstanceId: input.modelSelection.instanceId,
            modelSelection: input.modelSelection,
            updatedAt: now,
          },
        });
      }
      if (requiresProviderThreadHandoff || requiresProviderSessionRestart) {
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: input.command.threadId,
          driver: restartProviderThread.driver,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartProviderThread,
        });
      }
      if (restartHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: input.command.threadId,
          runId: targetRun.id,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartHandoff,
        });
      }
      if (restartTransfer !== null) {
        yield* emitEvent({
          type: "context-transfer.created",
          threadId: input.command.threadId,
          runId: targetRun.id,
          providerInstanceId: input.modelSelection.instanceId,
          occurredAt: now,
          payload: restartTransfer,
        });
      }
      yield* emitEvent({
        type: "run.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: restartedRun,
      });
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: nextAttempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: nextRootNode,
      });
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: input.command.threadId,
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerInstanceId: input.modelSelection.instanceId,
        occurredAt: now,
        payload: ensuredCheckpointScope,
      });
      yield* dismissPendingSecretRequests({
        command: input.command,
        events: input.events,
        run: targetRun,
        now,
      });
      yield* appendSteeringMessage({
        runId: targetRun.id,
        nodeId: nextRootNodeId,
        providerTurnId: null,
        providerThreadId: restartProviderThread.id,
        providerInstanceId: input.modelSelection.instanceId,
      });
      const interruptedAttemptId = targetRun.activeAttemptId;
      if (interruptedAttemptId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: input.command.commandId,
          commandType: input.command.type,
          cause: `Active run ${targetRun.id} has no attempt to interrupt.`,
        });
      }
      yield* Ref.update(input.effects, (existing) => [
        ...existing,
        {
          id: `effect:${input.command.commandId}:provider-turn.restart:${providerTurn.id}`,
          commandId: input.command.commandId,
          threadId: input.command.threadId,
          request: {
            type: "provider-turn.restart",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
            interruptedAttemptId,
            runId: targetRun.id,
            ...(restartSessionTransition === null
              ? {}
              : { sessionTransition: restartSessionTransition }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  /**
   * Whether another run owes the cut run's result, so an answer joins it: a restart continuation,
   * or a live run that an earlier answer started. A continuation that is only pending does not
   * count, as the answer's run supersedes it.
   */
  const cutRunIsCarriedOn = Effect.fn("Orchestrator.cutRunIsCarriedOn")(function* (
    recentRuns: ReadonlyArray<OrchestrationV2Run>,
    cut: OrchestrationV2Run,
  ) {
    const { runs, turnItems } = yield* projectionStore.getThreadRecords(
      cut.threadId,
      ["runs", "turnItems"],
      {
        runIds: [cut.id],
        includeRestartContinuations: true,
        turnItemRunIds: [cut.id],
        turnItemTypes: ["user_input_request"],
        turnItemStatuses: ["completed"],
      },
    );
    if (runs.some((run) => run.restartContinuationOfRunId === cut.id)) return true;
    const answerIds = new Set<string>(
      turnItems.flatMap((item) =>
        item.type === "user_input_request" ? [`async-answer:${item.requestId}`] : [],
      ),
    );
    return recentRuns.some((run) => {
      if (run.outputSchema === undefined || !answerIds.has(run.userMessageId)) return false;
      const latest = latestRestartContinuation(recentRuns, run);
      return latest.status === "queued" || isBlockingRun(latest);
    });
  });

  const lostWorkOwner = Effect.fnUntraced(function* (
    source: OrchestrationV2Run,
    providerTurns: OrchestrationV2ThreadProjection["providerTurns"],
  ) {
    // A source cut mid-turn still owes its own report.
    if (!isRestartNoteSource(source, providerTurns)) return source;
    const runIds = otherLostWorkOwners(source);
    if (runIds.length === 0) return source;
    // The dispatch projection can omit older completed runs.
    const { runs } = yield* projectionStore.getThreadRecords(source.threadId, ["runs"], { runIds });
    return runs.toSorted((a, b) => b.ordinal - a.ordinal)[0] ?? source;
  });

  const dispatchMessage = (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    answer?: {
      readonly askingProviderThreadId: ProviderThreadId | undefined;
      readonly answeredRunId: RunId | undefined;
      readonly modelSelection: ModelSelection | undefined;
    },
  ) =>
    Effect.gen(function* () {
      let projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      const source = command.notification?.source;
      // A completion listener can outlive the run that requested it. Unlike
      // live agent writes, it can wake an idle thread. Stop still wins under
      // this lock, even if a later user prompt has already started a new run.
      const requestedByRunId = source?.kind === "system" ? source.requestedByRunId : undefined;
      const staleLaunchNotice =
        requestedByRunId !== undefined &&
        (projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          !projection.runs.some(
            (run) =>
              run.id === requestedByRunId &&
              run.status !== "interrupted" &&
              run.status !== "cancelled" &&
              run.status !== "rolled_back",
          ) ||
          (yield* stopReachedRun(command, command.threadId, requestedByRunId)));
      const staleDelegatedNotice =
        source?.kind === "delegated_task" &&
        (projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          source.taskIds.length === 0 ||
          source.taskIds.some((id) => {
            const task = projection.subagents.find((candidate) => candidate.id === id);
            return (
              task?.origin !== "app_owned" ||
              (source.childThreadId !== undefined && task.childThreadId !== source.childThreadId) ||
              task.completionDelivery?.state === "disposed" ||
              task.status === "cancelled" ||
              task.status === "interrupted"
            );
          }));
      if (
        staleLaunchNotice ||
        staleDelegatedNotice ||
        (yield* isStaleQuestionWake(projection, command.messageId, command.notification))
      ) {
        // Recheck under the parent lock: Stop may have won after the reactor's read.
        // A stale notification receives an accepted no-op receipt, just like other wakes.
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          occurredAt: yield* DateTime.now,
          payload: projection.thread,
        });
        return;
      }

      // A cancelled/failed isolated launch has never had a usable workspace.
      // A generic follow-up must not bypass setup or silently run at the project root.
      if (
        projection.thread.lineage.relationshipToParent === "subagent" &&
        projection.runs.some(
          (run) =>
            run.workspacePreparation?.type === "worktree" &&
            run.startedAt === null &&
            (run.status === "failed" ||
              run.status === "interrupted" ||
              run.status === "cancelled") &&
            !projection.checkpointScopes.some((scope) => scope.runId === run.id),
        )
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "This isolated task did not finish workspace preparation. Delegate a new task with worktree isolation to try again.",
        });
      }

      const missingWorkspace = pendingWorktreeSetup(
        projection.runs,
        projection.thread.worktreePath,
      );
      if (
        command.workLocallyAfterRunId !== undefined &&
        (command.workLocallyAfterRunId !== missingWorkspace?.id ||
          command.createdBy !== "user" ||
          command.creationSource !== "web" ||
          command.scheduledTaskId !== undefined ||
          command.dispatchMode.type !== "start_immediately")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The worktree setup changed before the local send.",
        });
      }

      if (command.manualContinuationOfRunId !== undefined) {
        const source = projection.runs.find((run) => run.id === command.manualContinuationOfRunId);
        const limited = latestRootProviderFailure(source ?? null, projection.turnItems);
        if (
          command.dispatchMode.type !== "start_immediately" ||
          source === undefined ||
          (source.status !== "interrupted" &&
            !(source.status === "failed" && limited?.class === "usage_limit")) ||
          latestExecutedRun(projection.runs)?.id !== source.id ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.runtimeRequests.some((request) => request.status === "pending")
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "This thread can no longer be resumed from that run.",
          });
        }
      }
      if (command.usageLimitContinuationOfRunId !== undefined) {
        const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
        const failure = latestRootProviderFailure(run, projection.turnItems);
        const recovery = projection.thread.limitRecovery;
        const now = yield* DateTime.now;
        if (
          run?.id !== command.usageLimitContinuationOfRunId ||
          failure?.class !== "usage_limit" ||
          threadShellFromProjection(projection).lastErrorClass !== "usage_limit" ||
          !recovery?.autoResume ||
          recovery.requestId !== command.usageLimitRecoveryRequestId ||
          recovery.runId !== run.id ||
          recovery.resetAt !== failure.resetAt ||
          (recovery.requestId?.startsWith(LIMIT_ARM_COMMAND_PREFIX) &&
            (yield* stopReachedRun(command, command.threadId, run.id))) ||
          Date.parse(recovery.resetAt) > DateTime.toEpochMillis(now) ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.thread.settledOverride === "settled" ||
          projection.thread.providerInstanceId !== run.providerInstanceId ||
          projection.runtimeRequests.some((request) => request.status === "pending") ||
          (projection.thread.snoozedUntil != null &&
            DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now))
        ) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: {
              ...projection.thread,
              ...(recovery?.autoResume &&
              recovery.requestId === command.usageLimitRecoveryRequestId &&
              recovery.runId === command.usageLimitContinuationOfRunId &&
              projection.thread.snoozedUntil != null &&
              DateTime.toEpochMillis(projection.thread.snoozedUntil) > DateTime.toEpochMillis(now)
                ? { limitRecovery: { ...recovery, requestId: command.commandId } }
                : {}),
            },
          });
          return;
        }
      }

      if (command.restartContinuationOfRunId !== undefined) {
        const source = projection.runs.find((run) => run.id === command.restartContinuationOfRunId);
        const latest = latestExecutedRun(
          projection.runs.filter((run) => !cancelledBeforeStart(run)),
        );
        if (
          !source ||
          (source.status !== "cancelled" &&
            !isRestartNoteSource(source, projection.providerTurns)) ||
          projection.thread.archivedAt !== null ||
          projection.thread.deletedAt !== null ||
          projection.thread.providerInstanceId !== source.providerInstanceId ||
          (latest !== null && latest.id !== source.id && runRanAfter(latest, source)) ||
          (yield* stopReachedRun(command, command.threadId, source.id)) ||
          (otherLostWorkOwners(source).length > 0 &&
            (yield* stopReachedRun(
              command,
              command.threadId,
              (yield* lostWorkOwner(source, projection.providerTurns).pipe(
                mapDispatchError(command),
              )).id,
            ))) ||
          (yield* wasStoppedByParent(projection.thread, source.requestedAt))
        ) {
          // Preserve the current row so stale automatic deliveries receive an
          // accepted receipt without changing work or repeatedly retrying.
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: yield* DateTime.now,
            payload: projection.thread,
          });
          return;
        }
      }

      if (projection.thread.deletedAt !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Deleted conversations cannot receive messages.",
        });
      }

      const continuedTaskId = projection.runs.find(
        (run) =>
          run.id ===
          (command.restartContinuationOfRunId ?? command.delegatedCompletion?.parentRunId),
      )?.delegatedTaskId;

      // A worker report or scheduled check can keep the team going quietly.
      // CaptainReplyReactor reopens the thread on a reply or user decision.
      const settledCaptainWake =
        projection.thread.captain != null &&
        projection.thread.settledOverride === "settled" &&
        (command.createdBy !== "user" ||
          command.scheduledTaskId !== undefined ||
          command.restartContinuationOfRunId !== undefined ||
          // An unread steer is redispatched with the identity of the original user message.
          projection.messages.some(
            (message) => message.id === command.messageId && message.runId !== null,
          ));
      if (projection.thread.settledOverride !== null && !settledCaptainWake) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          settledOverride: null,
          settledAt: null,
          unsettledAt:
            projection.thread.settledOverride === "active"
              ? (projection.thread.unsettledAt ?? null)
              : now,
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsettled",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      }
      // A background continuation belongs to the work the user already snoozed.
      if (projection.thread.snoozedUntil != null && !isBackgroundContinuation(command)) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          snoozedUntil: null,
          snoozedAt: null,
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.unsnoozed",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      }
      const userMessages = projection.messages.filter((message) => message.role === "user");
      const onlyMaintenanceHistory =
        userMessages.length > 0 && userMessages.every(isNativeMaintenanceCommand);
      if (
        !isNativeMaintenanceCommand(command) &&
        ((command.titleSeed !== undefined &&
          (yield* projectionStore
            .getMessageCount(command.threadId)
            .pipe(mapDispatchError(command))) === 0) ||
          (command.createdBy === "user" && onlyMaintenanceHistory))
      ) {
        const now = yield* DateTime.now;
        const thread: OrchestrationV2AppThread = {
          ...projection.thread,
          title: command.titleSeed ?? projection.thread.title,
          titleRegeneration: { requestId: command.commandId, startedAt: now },
          updatedAt: now,
        };
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: thread,
        });
        yield* Ref.update(effects, (existing) => [
          ...existing,
          pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
            type: "initial",
            messageId: command.messageId,
          }),
        ]);
        projection = yield* getProjectionWithPendingEvents(command.threadId, events);
      }
      const threadBeforeRun = yield* threadWithLastResult(projection, command);
      if (threadBeforeRun !== projection.thread) {
        const event = yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          providerInstanceId: threadBeforeRun.providerInstanceId,
          occurredAt: yield* DateTime.now,
          payload: threadBeforeRun,
        });
        projection = applyToProjection(projection, event);
      }
      const answerModel =
        answer?.modelSelection !== undefined &&
        !projection.runs.some((run) => isBlockingRun(run) || run.status === "queued")
          ? answer.modelSelection
          : undefined;
      const modelSelection =
        answerModel ?? command.modelSelection ?? projection.thread.modelSelection;
      const freshContext = command.freshContext === true;
      const askingProviderThreadId = askingScheduledSession(
        projection,
        answer?.askingProviderThreadId ??
          projection.messages.find((row) => row.id === command.messageId)?.askingProviderThreadId,
      )?.id;
      const direct =
        command.createdBy === "user" &&
        command.creationSource === "web" &&
        command.scheduledTaskId === undefined &&
        command.restartContinuationOfRunId === undefined;
      const captainMessage =
        projection.thread.captain != null &&
        !freshContext &&
        command.outputSchema === undefined &&
        !isSlashCommand(command) &&
        ((command.deliveryIntent === "auto" && (direct || command.senderThreadId !== undefined)) ||
          (direct &&
            command.explicitQueue !== true &&
            command.manualContinuationOfRunId === undefined &&
            (command.dispatchMode.type === "queue_after_active" ||
              (command.deliveryIntent === undefined &&
                command.dispatchMode.type === "start_immediately"))));
      let dispatchMode = resolveMessageDispatchIntent(
        projection,
        command.dispatchMode,
        captainMessage ? "auto" : command.deliveryIntent,
      );
      // Bind an automatic send during startup to this turn. Later sends join
      // the same batch until it drains. Explicit queue requests stay separate.
      let steerWhenReadyRunId: RunId | undefined;
      if (captainMessage) {
        const active = projection.runs.findLast(isBlockingRun);
        if (
          active !== undefined &&
          active.status !== "waiting" &&
          (!projection.providerTurns.some(
            (turn) => turn.runAttemptId === active.activeAttemptId && turn.status !== "pending",
          ) ||
            projection.runs.some(
              (run) => run.status === "queued" && run.steerWhenReadyRunId === active.id,
            ))
        ) {
          dispatchMode = { type: "queue_after_active" };
          const limit = yield* DispatchModeLimit;
          if (
            (limit === undefined ||
              (runtimeModeRank(limit.runtimeMode) === runtimeModeRank("full-access") &&
                limit.interactionMode === "default")) &&
            !(yield* stopReachedRun(command, command.threadId, active.id))
          ) {
            const adapter = yield* providerAdapters
              .get(active.providerInstanceId)
              .pipe(mapDispatchError(command));
            const capabilities = yield* adapter.getCapabilities().pipe(mapDispatchError(command));
            if (capabilities.turns.supportsActiveSteering) steerWhenReadyRunId = active.id;
          }
        }
      }
      if (answer !== undefined && dispatchMode.type === "steer_active") {
        const targetRunId = dispatchMode.targetRunId;
        if (
          (askingProviderThreadId !== undefined &&
            projection.runs.find((run) => run.id === targetRunId)?.providerThreadId !==
              askingProviderThreadId) ||
          (yield* stopReachedRun(command, command.threadId, targetRunId))
        ) {
          dispatchMode = { type: "queue_after_active" };
        }
      }
      const answeredRun =
        answer?.answeredRunId === undefined
          ? undefined
          : projection.runs.find((run) => run.id === answer.answeredRunId);
      const answersCutRun =
        answeredRun !== undefined &&
        wasCutOwingOutput(answeredRun) &&
        !(yield* stopReachedRun(command, command.threadId, answeredRun.id)) &&
        !(yield* cutRunIsCarriedOn(projection.runs, answeredRun).pipe(mapDispatchError(command)));
      // A result is asked of one whole turn, so a send that declares one never joins a running turn.
      // A run that continues one cut short still owes that run's result.
      const continuedRunId =
        command.restartContinuationOfRunId ??
        command.usageLimitContinuationOfRunId ??
        command.manualContinuationOfRunId ??
        (answersCutRun ? answeredRun.id : undefined);
      const outputSchema =
        command.outputSchema ??
        (continuedRunId === undefined
          ? undefined
          : projection.runs.find((run) => run.id === continuedRunId)?.outputSchema);
      const schemaProblem =
        command.outputSchema === undefined
          ? null
          : outputRequestProblem(command.outputSchema, command);
      if (schemaProblem !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: schemaProblem,
        });
      }
      const output = outputSchema === undefined ? {} : { outputSchema };
      // Scheduled sends must not interrupt a tool, answer a question or execute a slash command mid-turn.
      if (
        command.scheduledTaskId !== undefined &&
        command.deliveryIntent === "auto" &&
        (dispatchMode.type === "restart_active" ||
          (dispatchMode.type === "steer_active" &&
            (isSlashCommand(command) ||
              !unattendedSteerAllowed(
                projection,
                dispatchMode.targetRunId,
                modelSelection,
                command.attachments.length > 0,
              ))))
      ) {
        dispatchMode = { type: "queue_after_active" };
      }
      // A fresh session never joins a running turn: it waits behind it instead.
      if (
        (freshContext || command.outputSchema !== undefined || answersCutRun) &&
        (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active")
      ) {
        dispatchMode = { type: "queue_after_active" };
      }
      if (dispatchMode.type === "steer_active") {
        const targetRunId = dispatchMode.targetRunId;
        const target = projection.runs.find((run) => run.id === targetRunId);
        const turn = latestProviderTurnForAttempt(
          projection.providerTurns.filter((candidate) => candidate.nodeId === target?.rootNodeId),
          target?.activeAttemptId,
        );
        // The client may still show a running turn while its completion is being
        // projected. Preserve the submission as a new turn when steering is too late.
        if (
          target !== undefined &&
          (target.status === "completed" ||
            ((target.status === "running" || target.status === "waiting") &&
              turn !== undefined &&
              turn.status === "completed"))
        ) {
          dispatchMode = { type: "start_immediately" };
        }
      }
      // A compacting turn cannot take steering input. Steering into one sends the message next
      // and stops the compaction, like promoting a queued message does.
      let skipsCompaction: OrchestrationV2Run | undefined;
      if (
        dispatchMode.type === "steer_active" &&
        command.createdBy === "user" &&
        !isNativeMaintenanceCommand(command) &&
        !isGoalCommand(command)
      ) {
        const targetRunId = dispatchMode.targetRunId;
        const target = projection.runs.find((run) => run.id === targetRunId);
        const targetMessage = projection.messages.find(
          (message) => message.id === target?.userMessageId,
        );
        if (
          target !== undefined &&
          (target.status === "preparing" ||
            target.status === "starting" ||
            target.status === "running") &&
          targetMessage !== undefined &&
          isCompactionCommandMessage(targetMessage)
        ) {
          skipsCompaction = target;
          dispatchMode = { type: "queue_after_active" };
        }
      }
      if (
        command.notification !== undefined &&
        (command.createdBy !== "agent" ||
          (command.creationSource !== "server" && command.creationSource !== "provider") ||
          dispatchMode.type !== "queue_after_active")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Notifications must be server- or provider-created queued messages.",
        });
      }
      let delegatedCompletion:
        | OrchestrationV2ConversationMessage["delegatedCompletion"]
        | undefined;
      if (command.delegatedCompletion !== undefined) {
        const requestedCompletion = command.delegatedCompletion;
        if (
          command.createdBy !== "agent" ||
          command.creationSource !== "server" ||
          dispatchMode.type !== "queue_after_active"
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Delegated completion delivery must be a server-created queued message.",
          });
        }
        const parentRun = projection.runs.find(
          (candidate) => candidate.id === requestedCompletion.parentRunId,
        );
        const delivery = parentRun?.delegatedCompletion?.delivery;
        if (
          parentRun?.delegatedCompletion?.disposition !== "open" ||
          delivery === null ||
          delivery === undefined ||
          delivery.generation !== requestedCompletion.generation ||
          delivery.messageId !== command.messageId ||
          (projection.messages.some((candidate) => candidate.id === command.messageId) &&
            !isUndeliveredMailboxSteer(projection, command.messageId))
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Delegated completion delivery is no longer dispatchable.",
          });
        }
        delegatedCompletion = {
          parentRunId: requestedCompletion.parentRunId,
          generation: delivery.generation,
          taskIds: delivery.taskIds,
        };
      }
      // Deliver child questions during a safe native steer rather than waiting behind the parent.
      if (
        delegatedCompletion !== undefined
          ? delegatedCompletion.taskIds.every(
              (id) =>
                projection.subagents.find((task) => task.id === id)?.completionWake === "always",
            )
          : command.notification?.source.kind === "delegated_task"
      ) {
        const active = projection.runs.find((run) => run.status === "running");
        const providerThread = projection.providerThreads.find(
          (row) => row.id === active?.providerThreadId,
        );
        const activeTurn = projection.providerTurns.find(
          (turn) => turn.runAttemptId === active?.activeAttemptId && turn.status === "running",
        );
        const activeMessage = projection.messages.find(
          (message) => message.id === active?.userMessageId,
        );
        if (
          active !== undefined &&
          activeTurn !== undefined &&
          providerThread?.providerSessionId != null &&
          // An unrelated scheduled session cannot receive the result. A declined steer
          // already persisted under this id must be queued instead of steered again.
          (delegatedCompletion === undefined ||
            (dispatchProviderThread(projection, { delegatedCompletion }, false)?.id ===
              providerThread.id &&
              !projection.messages.some((message) => message.id === command.messageId))) &&
          (activeMessage === undefined || !isNativeMaintenanceCommand(activeMessage))
        ) {
          const session = yield* providerSessions
            .get(providerThread.providerSessionId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (
            Option.isSome(session) &&
            session.value.providerSession.capabilities.turns.supportsActiveSteering &&
            session.value.providerSession.capabilities.turns.activeSteeringInterruptsTools !==
              true &&
            !(yield* stopReachedRun(command, command.threadId, active.id))
          ) {
            dispatchMode = { type: "steer_active", targetRunId: active.id };
          }
        }
      }
      const dispatchText =
        delegatedCompletion === undefined
          ? command.text
          : delegatedCompletionWakeDetail(delegatedCompletion.taskIds, projection.subagents);
      const sourcePlanProjection =
        command.sourcePlanRef === undefined
          ? null
          : yield* getProjectionWithPendingEvents(command.sourcePlanRef.threadId, events);
      // Command projections leave plans out, so read the source plan directly.
      const sourcePlanArtifact =
        command.sourcePlanRef === undefined
          ? undefined
          : yield* projectionStore
              .getPlan(command.sourcePlanRef.threadId, command.sourcePlanRef.planId)
              .pipe(mapDispatchError(command));
      const sourcePlan = sourcePlanArtifact?.kind === "proposed_plan" ? sourcePlanArtifact : null;
      if (command.sourcePlanRef !== undefined && sourcePlan === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${command.sourcePlanRef.planId} does not exist on thread ${command.sourcePlanRef.threadId}.`,
        });
      }
      if (
        sourcePlanProjection !== null &&
        sourcePlanProjection.thread.projectId !== projection.thread.projectId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${command.sourcePlanRef?.planId} belongs to a different project.`,
        });
      }
      if (sourcePlan !== null && sourcePlan.status !== "active") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Proposed plan ${sourcePlan.id} is not active.`,
        });
      }
      const completeSourcePlan = (occurredAt: DateTime.Utc) =>
        sourcePlan === null
          ? Effect.void
          : emit(
              events,
              command,
            )({
              type: "plan.updated",
              threadId: sourcePlan.threadId,
              ...(sourcePlan.runId === null ? {} : { runId: sourcePlan.runId }),
              nodeId: sourcePlan.nodeId,
              occurredAt,
              payload: { ...sourcePlan, status: "completed" },
            });

      if (dispatchMode.type === "steer_active" || dispatchMode.type === "restart_active") {
        yield* dispatchSteerIntoRun({
          command,
          events,
          effects,
          projection,
          modelSelection:
            delegatedCompletion === undefined && command.notification === undefined
              ? modelSelection
              : (projection.runs.find((run) => run.id === dispatchMode.targetRunId)
                  ?.modelSelection ?? modelSelection),
          delegatedCompletion,
          askingProviderThreadId,
          ...(command.notification === undefined ? {} : { notification: command.notification }),
          targetRunId: dispatchMode.targetRunId,
          messageId: command.messageId,
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.idleCompaction === undefined
            ? {}
            : { idleCompaction: command.idleCompaction }),
          forceRestart: dispatchMode.type === "restart_active",
        });
        return;
      }

      const activeProviderThread = dispatchProviderThread(
        projection,
        {
          notification: command.notification,
          delegatedCompletion,
          askingProviderThreadId,
          manualContinuationOfRunId: command.manualContinuationOfRunId,
          usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId,
        },
        freshContext,
      );
      // Hold every delivery until setup succeeds or the user explicitly chooses the project checkout.
      const worktreeMissingRun =
        command.workLocallyAfterRunId === undefined ? missingWorkspace : undefined;
      const activeRun = projection.runs.find(isBlockingRun) ?? worktreeMissingRun;
      // A merge-back belongs to the user's next ordinary message. Server and agent
      // sends (wakes, delegated results, scheduled tasks), and commands such as
      // /compact or /goal, leave it pending.
      const pendingMergeBackTransfers =
        command.createdBy === "user" &&
        !isNativeMaintenanceCommand(command) &&
        !isGoalCommand(command)
          ? pendingMergeBackTransfersForThread(projection)
          : [];
      const shouldQueue =
        activeRun !== undefined &&
        (dispatchMode.type === "defer_start" ||
          dispatchMode.type === "start_immediately" ||
          dispatchMode.type === "queue_after_active");
      if (shouldQueue) {
        const notification = command.notification;
        if (notification?.source.kind === "monitor") {
          const combined = combineQueuedCheckNotice(projection, {
            text: dispatchText,
            notification,
          });
          if (combined && combined.text.length <= PROVIDER_SEND_TURN_MAX_INPUT_CHARS) {
            const now = yield* DateTime.now;
            yield* emit(
              events,
              command,
            )({
              type: "message.updated",
              threadId: command.threadId,
              ...(combined.runId !== null && { runId: combined.runId }),
              ...(combined.nodeId !== null && { nodeId: combined.nodeId }),
              occurredAt: now,
              payload: { ...combined, updatedAt: now },
            });
            return;
          }
        }
        const queueProviderThread =
          activeProviderThread ??
          projection.providerThreads.find(
            (candidate) => candidate.id === activeRun.providerThreadId,
          );
        if (queueProviderThread === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Active run ${activeRun.id} has no provider thread for queued dispatch.`,
          });
        }
        const now = yield* DateTime.now;
        const ordinal = nextRunOrdinal(projection);
        const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
        // A reservation only: the run picks its provider thread again when it starts, after any
        // fresh run queued ahead of it has started or been cancelled.
        const targetProviderThread = freshContext
          ? undefined
          : modelSelection.instanceId === queueProviderThread.providerInstanceId
            ? queueProviderThread
            : rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0];
        const queuedAdapter = yield* providerAdapters
          .get(modelSelection.instanceId)
          .pipe(mapDispatchError(command));
        const selectedProviderSession =
          targetProviderThread?.providerSessionId === null ||
          targetProviderThread?.providerSessionId === undefined
            ? undefined
            : projection.providerSessions.find(
                (candidate) => candidate.id === targetProviderThread.providerSessionId,
              );
        const queuedCapabilities =
          selectedProviderSession?.capabilities ??
          (yield* queuedAdapter.getCapabilities().pipe(mapDispatchError(command)));
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureQueuedMessages({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities: queuedCapabilities,
          }),
        );
        const queuedProviderThread: OrchestrationV2ProviderThread = targetProviderThread ?? {
          id: idAllocator.derive.providerThread({
            driver: queuedAdapter.driver,
            nativeThreadId: `pending:${runId}`,
          }),
          driver: queuedAdapter.driver,
          providerInstanceId: modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        };
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const checkpointScope =
          activeRun.status === "preparing" || worktreeMissingRun !== undefined
            ? null
            : yield* runtimePolicy.resolve({ thread: projection.thread, modelSelection }).pipe(
                Effect.flatMap((resolvedRuntimePolicy) =>
                  checkpointService.prepareRootRunScope({
                    threadId: command.threadId,
                    runId,
                    rootNodeId,
                    providerThreadId: queuedProviderThread.id,
                    cwd:
                      resolvedRuntimePolicy.cwd ??
                      selectedProviderSession?.cwd ??
                      projection.thread.worktreePath ??
                      process.cwd(),
                    createdAt: now,
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
        const queueIsHeld = projection.runs.some(
          (candidate) => candidate.status === "queued" && candidate.queueHeld === true,
        );
        // A new answer, buffered provider wake or scheduled occurrence can pass an older
        // hold. A Stop already in flight on the current turn still holds its queue.
        const skipsInheritedHold =
          queueIsHeld &&
          ((answer !== undefined &&
            (command.creationSource === "web" || command.creationSource === "mobile")) ||
            (command.createdBy === "agent" && command.creationSource === "provider") ||
            (freshContext &&
              command.scheduledTaskId !== undefined &&
              command.scheduledTaskId === scheduledRunTaskId(activeRun, projection.turnItems))) &&
          !(yield* stopReachedRun(command, command.threadId, activeRun.id));
        const run: OrchestrationV2Run = {
          id: runId,
          threadId: command.threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId: queuedProviderThread.id,
          userMessageId: command.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "queued",
          ...(steerWhenReadyRunId === undefined ? {} : { steerWhenReadyRunId }),
          ...(worktreeMissingRun !== undefined || (queueIsHeld && !skipsInheritedHold)
            ? { queueHeld: true }
            : {}),
          queuePosition:
            Math.max(
              0,
              ...projection.runs
                .filter((candidate) => candidate.status === "queued")
                .map((candidate) => candidate.queuePosition ?? candidate.ordinal),
            ) + 1,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
          ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
          ...(command.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
          ...(command.usageLimitContinuationOfRunId === undefined
            ? {}
            : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
          ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
          ...output,
          ...(freshContext ? { freshContext: true } : {}),
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: rootNodeId,
          threadId: command.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: queuedProviderThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: checkpointScope?.id ?? null,
          startedAt: null,
          completedAt: null,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.idleCompaction === undefined
            ? {}
            : { idleCompaction: command.idleCompaction }),
          id: command.messageId,
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
          ...(askingProviderThreadId === undefined ? {} : { askingProviderThreadId }),
          ...(command.notification === undefined ? {} : { notification: command.notification }),
        };
        const emitEvent = emit(events, command);
        if (targetProviderThread === undefined) {
          yield* emitEvent({
            type: "provider-thread.updated",
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: queuedProviderThread,
          });
        }
        yield* emitEvent({
          type: "run.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        });
        yield* completeSourcePlan(now);
        yield* emitEvent({
          type: "run-attempt.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: attempt,
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: rootNode,
        });
        if (checkpointScope !== null) {
          yield* emitEvent({
            type: "checkpoint-scope.created",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: yield* checkpointService.ensureScope(checkpointScope).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            ),
          });
        }
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: message,
        });
        const existingItem = projection.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === command.messageId,
        );
        if (existingItem?.type === "user_message") {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...existingItem,
              runId,
              nodeId: rootNodeId,
              providerThreadId: queuedProviderThread.id,
              providerTurnId: null,
              inputIntent: "queued_turn",
              updatedAt: now,
            },
          });
        }
        if (skipsCompaction !== undefined) {
          return yield* skipCompactionForQueuedRun({
            command,
            events,
            effects,
            projection,
            queuedRun: run,
            target: skipsCompaction,
            now,
          });
        }
        return;
      }
      const pendingForkTransfer = pendingForkTransferForThread(projection);
      // Older data can hold pending merge-backs from several forks; the newest wins
      // and the rest are superseded below.
      const pendingMergeBackTransfer = latestContextTransfer(pendingMergeBackTransfers);
      const supersededMergeBackTransfers = pendingMergeBackTransfers.filter(
        (transfer) => transfer.id !== pendingMergeBackTransfer?.id,
      );
      if (
        freshContext &&
        (pendingForkTransfer !== undefined || pendingMergeBackTransfer !== undefined)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A fresh session can't start while a fork or merge is still being applied.",
        });
      }
      const now = yield* DateTime.now;
      if (command.workLocallyAfterRunId !== undefined) {
        yield* setWorkspaceQueueHeld(emit(events, command), projection.runs, now, false);
      }
      if (
        !modelSelectionsEqual(projection.thread.modelSelection, modelSelection) ||
        projection.thread.providerInstanceId !== modelSelection.instanceId
      ) {
        yield* emit(
          events,
          command,
        )({
          type:
            projection.thread.providerInstanceId === modelSelection.instanceId
              ? "thread.model-selection-updated"
              : "thread.provider-switched",
          threadId: command.threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...projection.thread,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            updatedAt: now,
          },
        });
      }
      const ordinal = nextRunOrdinal(projection);
      const runId = idAllocator.derive.run({ threadId: command.threadId, ordinal });
      const contextBoundary = freshContext ? ordinal : contextBoundaryOrdinal(projection);
      const latestCompletedRun = projection.runs.findLast((run) => run.status === "completed");
      const latestHandoffRun = projection.runs.findLast(isHandoffSourceRun);
      const legacyImportItems =
        projection.thread.historyOrigin === "v1_import" && contextBoundary === 0
          ? yield* readHandoffItems(command.threadId, [null])
          : [];
      const isProviderSwitch =
        activeProviderThread !== undefined &&
        activeProviderThread.providerInstanceId !== modelSelection.instanceId;
      // Account overlays share native history. Selection commands may already
      // have updated the app thread, so classify against the native thread's owner.
      const canResumeAcrossInstances =
        !freshContext &&
        isProviderSwitch &&
        activeProviderThread.nativeThreadRef !== null &&
        (yield* providerSwitchService
          .plan({
            projection: {
              ...projection,
              thread: {
                ...projection.thread,
                modelSelection: {
                  ...projection.thread.modelSelection,
                  instanceId: activeProviderThread.providerInstanceId,
                },
              },
            },
            targetModelSelection: modelSelection,
          })
          .pipe(mapDispatchError(command))).transition.type === "restart_and_resume";

      if (
        pendingForkTransfer === undefined &&
        pendingMergeBackTransfer === undefined &&
        (!isProviderSwitch || freshContext)
      ) {
        // A fresh session starts a new provider thread with none of the earlier conversation.
        const reusableProviderThread = freshContext ? undefined : activeProviderThread;
        const releasedSessions: Array<OrchestrationV2ProviderSession> = [];
        for (const session of freshContext
          ? sessionsReleasedByFreshContext(projection, activeProviderThread)
          : []) {
          if (sessionHasBackgroundWork(projection, session)) {
            // A schedule has nobody to wait or press Stop; like a queued fresh start, leave it running.
            if (command.scheduledTaskId !== undefined) continue;
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause:
                "The current session is still running background agents or commands, and a fresh session would end them. Wait for them to finish, or press Stop, then send the message again.",
            });
          }
          releasedSessions.push(session);
        }
        const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProviderAdapterError({
                commandId: command.commandId,
                providerInstanceId: modelSelection.instanceId,
                cause,
              }),
          ),
        );
        const providerSessionId =
          reusableProviderThread?.providerSessionId ??
          (yield* mapDispatchError(command)(
            providerSessionIdFor({
              adapter,
              providerInstanceId: modelSelection.instanceId,
              threadId: command.threadId,
            }),
          ));
        const providerThreadId =
          reusableProviderThread?.id ??
          idAllocator.derive.providerThread({
            driver: adapter.driver,
            nativeThreadId: `pending:${runId}`,
          });
        const legacyImportHandoff = shouldPrepareLegacyImportHandoff({
          historyOrigin: projection.thread.historyOrigin,
          hasCompletedRun: latestCompletedRun !== undefined,
          legacyImportItemCount: legacyImportItems.length,
        })
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId: command.threadId,
                targetRunId: runId,
                toProviderThreadId: providerThreadId,
                toProviderInstanceId: modelSelection.instanceId,
                items: legacyImportItems,
                createdAt: now,
              })
              .pipe(mapDispatchError(command))
          : null;
        const providerThread: OrchestrationV2ProviderThread =
          reusableProviderThread === undefined
            ? {
                id: providerThreadId,
                driver: adapter.driver,
                providerInstanceId: modelSelection.instanceId,
                providerSessionId,
                appThreadId: command.threadId,
                ownerNodeId: null,
                nativeThreadRef: null,
                nativeConversationHeadRef: null,
                status: "not_loaded",
                firstRunOrdinal: ordinal,
                lastRunOrdinal: ordinal,
                handoffIds: legacyImportHandoff === null ? [] : [legacyImportHandoff.id],
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
              }
            : {
                ...reusableProviderThread,
                providerSessionId,
                lastRunOrdinal: ordinal,
                handoffIds: appendContextHandoffId(
                  reusableProviderThread.handoffIds,
                  legacyImportHandoff?.id ?? null,
                ),
                updatedAt: now,
              };
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const checkpointScope =
          dispatchMode.type === "defer_start"
            ? null
            : yield* runtimePolicy
                .resolve({
                  thread: projection.thread,
                  modelSelection,
                })
                .pipe(
                  mapDispatchError(command),
                  Effect.flatMap((resolvedRuntimePolicy) =>
                    checkpointService.prepareRootRunScope({
                      threadId: command.threadId,
                      runId,
                      rootNodeId,
                      providerThreadId,
                      cwd:
                        resolvedRuntimePolicy.cwd ??
                        projection.thread.worktreePath ??
                        process.cwd(),
                      createdAt: now,
                    }),
                  ),
                  mapDispatchError(command),
                );
        const run: OrchestrationV2Run = {
          id: runId,
          threadId: command.threadId,
          ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: command.messageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: dispatchMode.type === "defer_start" ? "preparing" : "starting",
          ...(command.usageLimitContinuationOfRunId === undefined
            ? {}
            : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
          ...(dispatchMode.type === "defer_start" && dispatchMode.workspaceStrategy !== undefined
            ? {
                workspacePreparation: dispatchMode.workspaceStrategy,
                ...(dispatchMode.projectBaseRef === undefined
                  ? {}
                  : { workspacePreparationProjectBaseRef: dispatchMode.projectBaseRef }),
                ...(dispatchMode.runSetupScript === undefined
                  ? {}
                  : {
                      workspacePreparationRunSetupScript: dispatchMode.runSetupScript,
                    }),
              }
            : {}),
          ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
          ...output,
          queuePosition: null,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: legacyImportHandoff?.id ?? null,
          ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
          ...(command.restartContinuationOfRunId === undefined
            ? {}
            : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
          ...wakeWorkStartedAt(projection.runs, command),
          ...(freshContext ? { freshContext: true } : {}),
        };
        const attempt: OrchestrationV2RunAttempt = {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          providerThreadId,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        };
        const rootNode: OrchestrationV2ExecutionNode = {
          id: rootNodeId,
          threadId: command.threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: checkpointScope?.id ?? null,
          startedAt: null,
          completedAt: null,
        };
        const message: OrchestrationV2ConversationMessage = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.idleCompaction === undefined
            ? {}
            : { idleCompaction: command.idleCompaction }),
          id: command.messageId,
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          role: "user",
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
          streaming: false,
          createdAt: now,
          updatedAt: now,
          ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
          ...(askingProviderThreadId === undefined ? {} : { askingProviderThreadId }),
          ...(command.notification === undefined ? {} : { notification: command.notification }),
        };
        const turnItem: OrchestrationV2TurnItem = {
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          ...(command.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: command.scheduledTaskId }),
          ...(command.senderThreadId === undefined
            ? {}
            : { senderThreadId: command.senderThreadId }),
          ...(command.idleCompaction === undefined
            ? {}
            : { idleCompaction: command.idleCompaction }),
          id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "user_message",
          messageId: command.messageId,
          ...(freshContext ? { freshContext: true } : {}),
          inputIntent: "turn_start",
          text: dispatchText,
          ...(command.context ? { context: command.context } : {}),
          attachments: command.attachments,
        };
        const preparationTurnItem: OrchestrationV2TurnItem | null =
          dispatchMode.type === "defer_start"
            ? {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: adapter.driver,
                  nativeItemId: `workspace-preparation:${runId}`,
                }),
                threadId: command.threadId,
                runId,
                nodeId: rootNodeId,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: turnItem.ordinal + 1,
                status: "running",
                title: WORKSPACE_PREPARATION_INPUT,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                type: "command_execution",
                input: WORKSPACE_PREPARATION_INPUT,
              }
            : null;
        const emitEvent = emit(events, command);
        for (const session of releasedSessions) {
          yield* emitEvent({
            type: "provider-session.detached",
            threadId: command.threadId,
            driver: session.driver,
            providerInstanceId: session.providerInstanceId,
            occurredAt: now,
            payload: {
              providerSessionId: session.id,
              detachedAt: now,
              reason: FRESH_CONTEXT_DETACH_REASON,
            },
          });
        }
        if (releasedSessions.length > 0) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            ...releasedSessions.map(
              (session) =>
                ({
                  id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
                  commandId: command.commandId,
                  threadId: command.threadId,
                  request: {
                    type: "provider-session.detach",
                    providerSessionId: session.id,
                    detail: FRESH_CONTEXT_DETACH_REASON,
                  },
                }) satisfies PendingOrchestrationEffectV2,
            ),
          ]);
        }
        yield* emitEvent({
          type: "provider-thread.updated",
          threadId: command.threadId,
          driver: adapter.driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerThread,
        });
        if (legacyImportHandoff !== null) {
          yield* emitEvent({
            type: "context-handoff.updated",
            threadId: command.threadId,
            runId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: legacyImportHandoff,
          });
        }
        yield* emitEvent({
          type: "run.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        });
        yield* completeSourcePlan(now);
        yield* emitEvent({
          type: "run-attempt.created",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: attempt,
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: rootNode,
        });
        if (checkpointScope !== null) {
          yield* emitEvent({
            type: "checkpoint-scope.created",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: checkpointScope,
          });
        }
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: message,
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: notificationTurnItem(turnItem, message, projection.subagents),
        });
        if (preparationTurnItem !== null) {
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId,
            nodeId: rootNodeId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: preparationTurnItem,
          });
        }
        const pendingEffect = {
          id: `effect:${command.commandId}:provider-turn.start:${runId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: EffectOutbox.providerStartRequest(projection.thread, run),
        } satisfies PendingOrchestrationEffectV2;
        if (dispatchMode.type !== "defer_start") {
          yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
        }
        return;
      }
      const sourceProjection =
        pendingForkTransfer === undefined
          ? null
          : yield* projectionStore
              .getThreadRecords(pendingForkTransfer.sourceThreadId, [
                "runs",
                "attempts",
                "providerThreads",
                "providerTurns",
              ])
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorProjectionError({
                      threadId: pendingForkTransfer.sourceThreadId,
                      cause,
                    }),
                ),
              );
      const sourceRun =
        pendingForkTransfer?.sourcePoint.runId === undefined || sourceProjection === null
          ? null
          : (sourceProjection.runs.find(
              (candidate) => candidate.id === pendingForkTransfer.sourcePoint.runId,
            ) ?? null);
      const sourceProviderThread =
        sourceProjection === null || sourceRun === null
          ? undefined
          : providerThreadForRun(sourceProjection, sourceRun);
      const sourceProviderTurnId =
        sourceProjection === null || sourceRun === null || sourceRun.activeAttemptId === null
          ? undefined
          : (latestProviderTurnForAttempt(sourceProjection.providerTurns, sourceRun.activeAttemptId)
              ?.id ??
            sourceProjection.attempts.find(
              (candidate) => candidate.id === sourceRun.activeAttemptId,
            )?.providerTurnId ??
            undefined);
      const sideChatFork =
        pendingForkTransfer !== undefined && projection.thread.lineage.sideChat === true;
      // Opened during the parent's first turn: the digest is the whole context.
      const sideChatWithoutSource =
        sideChatFork && pendingForkTransfer.sourcePoint.runId === undefined;
      if (pendingForkTransfer !== undefined) {
        if (!sideChatWithoutSource && (sourceRun === null || sourceProviderThread === undefined)) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Pending fork transfer ${pendingForkTransfer.id} has no resolvable source provider thread.`,
          });
        }
        if (pendingForkTransfer.sourceProviderInstanceId === null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Pending fork transfer ${pendingForkTransfer.id} has no source provider.`,
          });
        }
      }

      const adapter = yield* providerAdapters.get(modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const targetProviderThread =
        isProviderSwitch && !canResumeAcrossInstances
          ? rootProviderThreadsForProvider(projection, modelSelection.instanceId)[0]
          : activeProviderThread;
      const providerSessionId =
        (canResumeAcrossInstances ? undefined : targetProviderThread?.providerSessionId) ??
        (yield* mapDispatchError(command)(
          providerSessionIdFor({
            adapter,
            providerInstanceId: modelSelection.instanceId,
            threadId: command.threadId,
          }),
        ));
      const existingProviderSession = projection.providerSessions.find(
        (candidate) => candidate.id === providerSessionId,
      );
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );

      const capabilities = yield* adapter.getCapabilities().pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const sourceRunsAfterFork =
        sourceProjection === null
          ? []
          : sourceProjection.runs.filter(
              (candidate) => sourceRun === null || candidate.ordinal > sourceRun.ordinal,
            );
      const forkExecution =
        pendingForkTransfer === undefined || sourceRun === null
          ? null
          : yield* enforceCommandPolicy(command)(
              commandPolicy.decideForkExecution({
                commandId: command.commandId,
                threadId: command.threadId,
                providerInstanceId: modelSelection.instanceId,
                capabilities,
                sameProvider:
                  pendingForkTransfer.sourceProviderInstanceId === modelSelection.instanceId,
                hasStrongNativeSource: sourceProviderThread?.nativeThreadRef?.strength === "strong",
                sourceRunStatus: sourceRun.status,
                fromSpecificTurn: sourceRun !== null,
                sourceBusy: sourceRunsAfterFork.some(isBlockingRun),
              }),
            );
      const canResolveForkNatively = forkExecution === "native_fork";
      const requiresPortableFork = forkExecution === "portable_context";

      if (canResolveForkNatively) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureNativeFork({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            fromSpecificTurn: sourceRun !== null,
          }),
        );
      }

      const ensuredProviderThread: OrchestrationV2ProviderThread =
        targetProviderThread === undefined
          ? {
              id: idAllocator.derive.providerThread({
                driver: adapter.driver,
                nativeThreadId: `pending:${runId}`,
              }),
              driver: adapter.driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              appThreadId: command.threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "not_loaded",
              firstRunOrdinal: ordinal,
              lastRunOrdinal: ordinal,
              handoffIds: [],
              forkedFrom:
                canResolveForkNatively && sourceProviderThread !== undefined
                  ? {
                      providerThreadId: sourceProviderThread.id,
                      ...(sourceProviderTurnId === undefined
                        ? {}
                        : { providerTurnId: sourceProviderTurnId }),
                    }
                  : null,
              createdAt: now,
              updatedAt: now,
            }
          : {
              ...targetProviderThread,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              updatedAt: now,
            };
      const portableForkHandoff =
        !requiresPortableFork ||
        pendingForkTransfer === undefined ||
        sourceProjection === null ||
        sourceRun === null
          ? null
          : yield* mapDispatchError(command)(
              prepareForkHandoff(projectionStore, contextHandoffService, {
                source: sourceProjection,
                sourceRun,
                threadId: command.threadId,
                targetRunId: runId,
                transferId: pendingForkTransfer.id,
                toProviderThreadId: ensuredProviderThread.id,
                toProviderInstanceId: modelSelection.instanceId,
                createdAt: now,
              }),
            );
      // Parent activity after the fork point. Without a source run it covers the parent's whole
      // history. Queued messages have not reached the parent yet.
      const sideChatParentItems =
        !sideChatFork || sourceProjection === null
          ? []
          : yield* mapDispatchError(command)(
              readConversationForHandoff(
                projectionStore,
                sourceProjection,
                sourceRunsAfterFork.filter((run) => run.status !== "queued"),
                sourceRun === null,
              ),
            );
      // The framing note goes in even when the parent has no activity after the fork point.
      const sideChatContextHandoff =
        !sideChatFork || pendingForkTransfer === undefined || sourceProjection === null
          ? null
          : yield* contextHandoffService
              .prepareSideChatContext({
                threadId: command.threadId,
                parentThreadId: sourceProjection.thread.id,
                targetRunId: runId,
                transferId: pendingForkTransfer.id,
                toProviderThreadId: ensuredProviderThread.id,
                fromProviderInstanceId:
                  pendingForkTransfer.sourceProviderInstanceId ?? modelSelection.instanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: visibleDeltaRunOrdinals(sourceProjection, sideChatParentItems),
                parentItems: sideChatParentItems,
                createdAt: now,
              })
              .pipe(mapDispatchError(command));
      const requiresFullProviderSwitchContext =
        isProviderSwitch && pendingMergeBackTransfer !== undefined;
      const targetLastCompletedRun =
        targetProviderThread === undefined
          ? undefined
          : lastDeliveredRunForProviderThread(projection, targetProviderThread.id);
      const providerSwitchCoveredRuns =
        !isProviderSwitch || canResumeAcrossInstances || latestHandoffRun === undefined
          ? []
          : projection.runs.filter(
              (run) =>
                isHandoffSourceRun(run) &&
                runAfterContextBoundary(projection, run, contextBoundary) &&
                run.ordinal >
                  (requiresFullProviderSwitchContext
                    ? 0
                    : (targetLastCompletedRun?.ordinal ?? 0)) &&
                run.ordinal <= latestHandoffRun.ordinal,
            );
      const providerSwitchItems =
        providerSwitchCoveredRuns.length === 0
          ? []
          : [
              ...(latestCompletedRun !== undefined &&
              (targetProviderThread === undefined || requiresFullProviderSwitchContext)
                ? legacyImportItems
                : []),
              ...(yield* readHandoffItems(
                command.threadId,
                providerSwitchCoveredRuns.map((run) => run.id),
              )),
            ];
      const providerSwitchTransferId =
        providerSwitchCoveredRuns.length === 0 || latestHandoffRun === undefined
          ? null
          : yield* mapDispatchError(command)(
              idAllocator.allocate.contextTransfer({
                sourceThreadId: command.threadId,
                targetThreadId: command.threadId,
                type: "provider_handoff",
              }),
            );
      if (providerSwitchTransferId !== null) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureContextHandoff({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            strategy:
              targetProviderThread === undefined || requiresFullProviderSwitchContext
                ? "full_thread_summary"
                : "delta_context",
          }),
        );
      }
      const providerSwitchHandoff =
        providerSwitchTransferId === null || latestHandoffRun === undefined
          ? null
          : yield* contextHandoffService
              .prepareProviderHandoff({
                threadId: command.threadId,
                targetRunId: runId,
                transferId: providerSwitchTransferId,
                fromProviderThreadIds: Array.from(
                  new Set(
                    providerSwitchCoveredRuns.flatMap((run) =>
                      run.providerThreadId === null ? [] : [run.providerThreadId],
                    ),
                  ),
                ),
                toProviderThreadId: ensuredProviderThread.id,
                fromProviderInstanceId: latestHandoffRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: {
                  from: providerSwitchCoveredRuns[0]!.ordinal,
                  to: providerSwitchCoveredRuns.at(-1)!.ordinal,
                },
                strategy:
                  targetProviderThread === undefined || requiresFullProviderSwitchContext
                    ? "full_thread_summary"
                    : "delta_since_target_last_seen",
                items: providerSwitchItems,
                runs: projection.runs,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const legacyImportRecoveryHandoff =
        isProviderSwitch &&
        !canResumeAcrossInstances &&
        latestCompletedRun === undefined &&
        legacyImportItems.length > 0
          ? yield* contextHandoffService
              .prepareLegacyImport({
                threadId: command.threadId,
                targetRunId: runId,
                toProviderThreadId: ensuredProviderThread.id,
                toProviderInstanceId: modelSelection.instanceId,
                items: legacyImportItems,
                createdAt: now,
              })
              .pipe(mapDispatchError(command))
          : null;
      const providerThread: OrchestrationV2ProviderThread = {
        ...ensuredProviderThread,
        status: "active",
        firstRunOrdinal: ensuredProviderThread.firstRunOrdinal ?? ordinal,
        lastRunOrdinal: ordinal,
        handoffIds: [
          ...ensuredProviderThread.handoffIds,
          ...[
            portableForkHandoff,
            sideChatContextHandoff,
            providerSwitchHandoff,
            legacyImportRecoveryHandoff,
          ].flatMap((handoff) => (handoff === null ? [] : [handoff.id])),
        ],
        updatedAt: now,
      };

      const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
      const rootNodeId = idAllocator.derive.rootNode({ runId });
      const emitEvent = emit(events, command);
      const mergeBackSourceProjection =
        pendingMergeBackTransfer === undefined
          ? null
          : yield* projectionStore
              .getThreadRecords(pendingMergeBackTransfer.sourceThreadId, [
                "runs",
                "attempts",
                "providerThreads",
                "providerTurns",
              ])
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorProjectionError({
                      threadId: pendingMergeBackTransfer.sourceThreadId,
                      cause,
                    }),
                ),
              );
      const mergeBackSourceRun =
        pendingMergeBackTransfer?.sourcePoint.runId === undefined ||
        mergeBackSourceProjection === null
          ? null
          : (mergeBackSourceProjection.runs.find(
              (candidate) => candidate.id === pendingMergeBackTransfer.sourcePoint.runId,
            ) ?? null);
      if (pendingMergeBackTransfer !== undefined && mergeBackSourceRun === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source run.`,
        });
      }
      const mergeBackSourceProviderThread =
        mergeBackSourceProjection === null || mergeBackSourceRun === null
          ? undefined
          : providerThreadForRun(mergeBackSourceProjection, mergeBackSourceRun);
      if (pendingMergeBackTransfer !== undefined && mergeBackSourceProviderThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Pending merge-back transfer ${pendingMergeBackTransfer.id} has no resolvable source provider thread.`,
        });
      }
      if (pendingMergeBackTransfer !== undefined) {
        yield* enforceCommandPolicy(command)(
          commandPolicy.ensureContextHandoff({
            commandId: command.commandId,
            threadId: command.threadId,
            providerInstanceId: modelSelection.instanceId,
            capabilities,
            strategy: "fork_delta_context",
          }),
        );
      }
      const mergeBackDeltaItems =
        mergeBackSourceProjection === null || mergeBackSourceRun === null
          ? []
          : yield* mapDispatchError(command)(
              readConversationForHandoff(
                projectionStore,
                mergeBackSourceProjection,
                mergeBackSourceProjection.runs.filter(
                  (run) => run.ordinal <= mergeBackSourceRun.ordinal,
                ),
              ),
            );
      const mergeBackHandoff =
        pendingMergeBackTransfer === undefined ||
        mergeBackSourceProjection === null ||
        mergeBackSourceRun === null ||
        mergeBackSourceProviderThread === undefined
          ? null
          : yield* contextHandoffService
              .prepareForkDelta({
                sourceThreadId: pendingMergeBackTransfer.sourceThreadId,
                targetThreadId: command.threadId,
                targetRunId: runId,
                transferId: pendingMergeBackTransfer.id,
                fromProviderThreadIds: [mergeBackSourceProviderThread.id],
                toProviderThreadId: providerThread.id,
                fromProviderInstanceId: mergeBackSourceRun.providerInstanceId,
                toProviderInstanceId: modelSelection.instanceId,
                coveredRunOrdinals: visibleDeltaRunOrdinals(
                  mergeBackSourceProjection,
                  mergeBackDeltaItems,
                ),
                deltaItems: mergeBackDeltaItems,
                createdAt: now,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause,
                    }),
                ),
              );
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: command.threadId,
          runId,
          rootNodeId,
          providerThreadId: providerThread.id,
          cwd:
            resolvedRuntimePolicy.cwd ??
            existingProviderSession?.cwd ??
            projection.thread.worktreePath ??
            process.cwd(),
          createdAt: now,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
      const run: OrchestrationV2Run = {
        id: runId,
        threadId: command.threadId,
        ordinal,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        providerThreadId: providerThread.id,
        userMessageId: command.messageId,
        rootNodeId,
        activeAttemptId: attemptId,
        status: "starting",
        queuePosition: null,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId:
          portableForkHandoff?.id ??
          providerSwitchHandoff?.id ??
          mergeBackHandoff?.id ??
          legacyImportRecoveryHandoff?.id ??
          null,
        ...(command.sourcePlanRef === undefined ? {} : { sourcePlanRef: command.sourcePlanRef }),
        ...(command.restartContinuationOfRunId === undefined
          ? {}
          : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
        ...(command.usageLimitContinuationOfRunId === undefined
          ? {}
          : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
        ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
        ...output,
        ...wakeWorkStartedAt(projection.runs, command),
      };
      const attempt: OrchestrationV2RunAttempt = {
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      };
      const rootNode: OrchestrationV2ExecutionNode = {
        id: rootNodeId,
        threadId: command.threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: checkpointScope.id,
        startedAt: null,
        completedAt: null,
      };
      const message: OrchestrationV2ConversationMessage = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
        id: command.messageId,
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
        streaming: false,
        createdAt: now,
        updatedAt: now,
        ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
        ...(askingProviderThreadId === undefined ? {} : { askingProviderThreadId }),
        ...(command.notification === undefined ? {} : { notification: command.notification }),
      };
      const turnItem: OrchestrationV2TurnItem = {
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        ...(command.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: command.scheduledTaskId }),
        ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
        ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
        id: idAllocator.derive.userTurnItem({ messageId: command.messageId }),
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerThreadId: providerThread.id,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: ordinal * 100,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        messageId: command.messageId,
        inputIntent: "turn_start",
        text: dispatchText,
        ...(command.context ? { context: command.context } : {}),
        attachments: command.attachments,
      };
      // A side chat's "Context from" divider already marks its copied context.
      const activeHandoff =
        (sideChatFork ? null : portableForkHandoff) ?? mergeBackHandoff ?? providerSwitchHandoff;
      const handoffSourceRuns =
        portableForkHandoff !== null
          ? sourceRun === null
            ? []
            : [sourceRun]
          : providerSwitchHandoff === null
            ? mergeBackSourceRun === null
              ? []
              : [mergeBackSourceRun]
            : providerSwitchCoveredRuns;
      const handoffFromModelSelections = Array.from(
        new Map(
          handoffSourceRuns.map((run) => [
            `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
            run.modelSelection,
          ]),
        ).values(),
      );
      const handoffTurnItem: OrchestrationV2TurnItem | null =
        activeHandoff === null
          ? null
          : {
              id: idAllocator.derive.runSignalTurnItem({
                runId,
                signal: `context-handoff:${activeHandoff.id}`,
              }),
              threadId: command.threadId,
              runId,
              nodeId: rootNodeId,
              providerThreadId: providerThread.id,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: ordinal * 100 - 1,
              status: "completed",
              title:
                activeHandoff === portableForkHandoff
                  ? "Fork context"
                  : providerSwitchHandoff !== null
                    ? "Provider handoff"
                    : "Merge-back context",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "handoff",
              contextHandoffId: activeHandoff.id,
              fromProviderThreadIds: activeHandoff.fromProviderThreadIds,
              toProviderThreadId: activeHandoff.toProviderThreadId,
              fromProviderInstanceIds: Array.from(
                new Set(handoffSourceRuns.map((run) => run.providerInstanceId)),
              ),
              toProviderInstanceId: modelSelection.instanceId,
              fromModelSelections: handoffFromModelSelections,
              toModel: modelSelection.model,
              strategy: activeHandoff.strategy,
              summary: activeHandoff.summaryText,
            };
      const nativeForkResolution: OrchestrationV2ContextTransferResolution | null =
        !canResolveForkNatively || providerThread.nativeThreadRef === null
          ? null
          : {
              strategy: "native_fork",
              providerThreadRef: providerThread.nativeThreadRef,
            };
      const portableForkContext =
        portableForkHandoff ?? (sideChatWithoutSource ? sideChatContextHandoff : null);
      const portableForkResolution: OrchestrationV2ContextTransferResolution | null =
        pendingForkTransfer === undefined || portableForkContext === null
          ? null
          : {
              strategy: "portable_context",
              contextHandoffId: portableForkContext.id,
            };
      const mergeBackResolution: OrchestrationV2ContextTransferResolution | null =
        pendingMergeBackTransfer === undefined || mergeBackHandoff === null
          ? null
          : {
              strategy: "fork_delta_context",
              contextHandoffId: mergeBackHandoff.id,
            };

      if (pendingForkTransfer !== undefined && canResolveForkNatively) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "pending",
            resolution: null,
            error: null,
            updatedAt: now,
          },
        });
      }
      if (pendingForkTransfer !== undefined && portableForkResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "resolved_portable",
            resolution: portableForkResolution,
            error: null,
            updatedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: providerThread,
      });
      if (portableForkHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: portableForkHandoff,
        });
      }
      if (sideChatContextHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: sideChatContextHandoff,
        });
      }
      if (legacyImportRecoveryHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: legacyImportRecoveryHandoff,
        });
      }
      if (
        providerSwitchTransferId !== null &&
        providerSwitchHandoff !== null &&
        latestHandoffRun !== undefined
      ) {
        const transfer: OrchestrationV2ContextTransfer = {
          id: providerSwitchTransferId,
          type: "provider_handoff",
          sourceThreadId: command.threadId,
          targetThreadId: command.threadId,
          sourcePoint: contextSourcePointForRun(projection, latestHandoffRun),
          basePoint:
            requiresFullProviderSwitchContext || targetLastCompletedRun === undefined
              ? null
              : contextSourcePointForRun(projection, targetLastCompletedRun),
          sourceProviderInstanceId: latestHandoffRun.providerInstanceId,
          targetProviderInstanceId: modelSelection.instanceId,
          targetRunId: runId,
          status: "consumed",
          resolution: {
            strategy:
              providerSwitchHandoff.strategy === "full_thread_summary"
                ? "portable_context"
                : "delta_context",
            contextHandoffId: providerSwitchHandoff.id,
          },
          createdBy: command.createdBy,
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        };
        yield* emitEvent({
          type: "context-transfer.created",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: transfer,
        });
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerSwitchHandoff,
        });
      }
      if (mergeBackHandoff !== null) {
        yield* emitEvent({
          type: "context-handoff.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: mergeBackHandoff,
        });
      }
      for (const supersededTransfer of supersededMergeBackTransfers) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...supersededTransfer,
            status: "superseded",
            error:
              pendingMergeBackTransfer === undefined
                ? "Superseded while consuming merge-back transfer."
                : `Superseded by merge-back transfer ${pendingMergeBackTransfer.id}.`,
            updatedAt: now,
          },
        });
      }
      if (pendingMergeBackTransfer !== undefined && mergeBackResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingMergeBackTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "consumed",
            resolution: mergeBackResolution,
            error: null,
            updatedAt: now,
            consumedAt: now,
          },
        });
      }
      yield* emitEvent({
        type: "run.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: run,
      });
      yield* completeSourcePlan(now);
      yield* emitEvent({
        type: "run-attempt.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: attempt,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: rootNode,
      });
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: yield* checkpointService.ensureScope(checkpointScope).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        ),
      });
      if (handoffTurnItem !== null) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: handoffTurnItem,
        });
      }
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: message,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId,
        nodeId: rootNodeId,
        providerInstanceId: modelSelection.instanceId,
        occurredAt: now,
        payload: notificationTurnItem(turnItem, message, projection.subagents),
      });
      const forkResolution = nativeForkResolution ?? portableForkResolution;
      if (pendingForkTransfer !== undefined && forkResolution !== null) {
        yield* emitEvent({
          type: "context-transfer.updated",
          threadId: command.threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            ...pendingForkTransfer,
            targetProviderInstanceId: modelSelection.instanceId,
            targetRunId: runId,
            status: "consumed",
            resolution: forkResolution,
            error: null,
            updatedAt: now,
            consumedAt: now,
          },
        });
      }

      if (canResumeAcrossInstances && activeProviderThread.providerSessionId !== null) {
        const previousProviderSessionId = activeProviderThread.providerSessionId;
        yield* emitEvent({
          type: "provider-session.detached",
          threadId: command.threadId,
          driver: activeProviderThread.driver,
          providerInstanceId: activeProviderThread.providerInstanceId,
          occurredAt: now,
          payload: {
            providerSessionId: previousProviderSessionId,
            detachedAt: now,
            reason: "Provider account changed; continuing the native thread.",
          },
        });
        yield* Ref.update(effects, (existing) => [
          ...existing,
          {
            id: `effect:${command.commandId}:provider-session.detach:${previousProviderSessionId}`,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-session.detach",
              providerSessionId: previousProviderSessionId,
              detail: "Provider account changed; continuing the native thread.",
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-turn.start:${runId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: EffectOutbox.providerStartRequest(projection.thread, run),
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    });

  const backgroundSubagentOutlivesRun = (run: OrchestrationV2Run) =>
    projectionStore.getThreadShell(run.threadId).pipe(
      Effect.map(
        (shell) =>
          shell !== null &&
          shell.archivedAt === null &&
          shell.activeRunId === null &&
          shell.latestRunId === run.id &&
          hasPendingBackgroundSubagent(shell.pendingBackgroundTasks, run.providerInstanceId),
      ),
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: run.threadId, cause }),
      ),
    );

  const dispatchDelegatedTaskRequest = Effect.fn("orchestrationV2.dispatch.delegatedTaskRequest")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.request" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const parentProjection = yield* projectionStore
        .getThreadRecords(command.parentThreadId, [
          "runs",
          "nodes",
          "subagents",
          "providerThreads",
          "providerTurns",
          "attempts",
        ])
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      if (
        parentRun === undefined ||
        parentProjection.thread.archivedAt !== null ||
        parentProjection.thread.deletedAt !== null ||
        (!isBlockingRun(parentRun) && !(yield* backgroundSubagentOutlivesRun(parentRun)))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent run ${command.parentRunId} is not active.`,
        });
      }
      if (
        (yield* stopReachedRun(command, command.parentThreadId, parentRun.id)) ||
        (yield* wasStoppedByParent(parentProjection.thread, parentRun.requestedAt, parentRun.id))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent run ${command.parentRunId} is stopping.`,
        });
      }
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentNode === undefined ||
        parentNode.runId !== parentRun.id ||
        parentRun.rootNodeId === null
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not part of active run ${parentRun.id}.`,
        });
      }

      const targetAdapter = yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: command.modelSelection.instanceId,
              cause,
            }),
        ),
      );

      const now = command.createdAt ?? (yield* DateTime.now);
      const taskNodeId = idAllocator.derive.delegatedTaskNode({
        commandId: command.commandId,
      });
      const childThreadId = idAllocator.derive.delegatedTaskThread({
        commandId: command.commandId,
      });
      const childMessageId = idAllocator.derive.delegatedTaskMessage({
        commandId: command.commandId,
      });
      const taskTurnItemId = idAllocator.derive.delegatedTaskTurnItem({
        commandId: command.commandId,
      });
      const taskTitle = subagentThreadTitle({
        parentTitle: parentProjection.thread.title,
        prompt: command.task,
        ...(command.title === undefined ? {} : { title: command.title }),
        ordinal: parentProjection.subagents.length + 1,
      });
      const otherProjectId =
        command.projectId === parentProjection.thread.projectId ? undefined : command.projectId;
      if (otherProjectId !== undefined) {
        const destination = yield* projects.get(otherProjectId).pipe(mapDispatchError(command));
        if (Option.isNone(destination) || destination.value.deletedAt !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Project ${otherProjectId} was not found.`,
          });
        }
      }
      const childThread: OrchestrationV2AppThread = {
        ...makeSubagentChildThread({
          parentThread: parentProjection.thread,
          childThreadId,
          parentNodeId: taskNodeId,
          activeProviderThreadId: null,
          providerInstanceId: command.modelSelection.instanceId,
          modelSelection: command.modelSelection,
          title: taskTitle,
          now,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
        }),
        runtimeMode: command.runtimeMode,
        interactionMode: command.interactionMode,
        // Lineage stays with the caller. Only a shared, same-project task inherits its checkout.
        ...(otherProjectId === undefined ? {} : { projectId: otherProjectId }),
        ...(otherProjectId === undefined && command.workspaceStrategy === undefined
          ? {}
          : {
              branch: null,
              worktreePath:
                command.workspaceStrategy?.type === "existing_worktree"
                  ? command.workspaceStrategy.worktreePath
                  : null,
            }),
      };
      const task: OrchestrationV2Subagent = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        origin: "app_owned",
        createdBy: command.createdBy,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: command.task,
        title: command.title ?? null,
        model: command.modelSelection.model,
        ...(command.completionWake === undefined ? {} : { completionWake: command.completionWake }),
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const taskNode: OrchestrationV2ExecutionNode = {
        id: taskNodeId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        parentNodeId: command.parentNodeId,
        rootNodeId: parentRun.rootNodeId,
        kind: "subagent",
        status: "running",
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      };
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const taskTurnItem: OrchestrationV2TurnItem = {
        id: taskTurnItemId,
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "running",
        title: command.title ?? taskTitle,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "subagent",
        subagentId: taskNodeId,
        origin: "app_owned",
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        childThreadId,
        prompt: command.task,
        result: null,
      };
      const emitEvent = emit(events, command);

      yield* emitEvent({
        type: "thread.created",
        threadId: childThreadId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: childThread,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskNode,
      });
      yield* emitEvent({
        type: "subagent.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: task,
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: parentRun.id,
        nodeId: taskNodeId,
        driver: targetAdapter.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: taskTurnItem,
      });

      const childMessageCommand = {
        type: "message.dispatch",
        createdBy: command.createdBy,
        creationSource: command.creationSource,
        commandId: command.commandId,
        threadId: childThreadId,
        senderThreadId: command.parentThreadId,
        messageId: childMessageId,
        text: command.task,
        attachments: [],
        modelSelection: command.modelSelection,
        dispatchMode:
          command.workspaceStrategy === undefined
            ? { type: "start_immediately" }
            : {
                type: "defer_start",
                workspaceStrategy: command.workspaceStrategy,
                ...(command.runSetupScript === undefined
                  ? {}
                  : { runSetupScript: command.runSetupScript }),
              },
      } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      yield* dispatchMessage(childMessageCommand, events, effects);

      const childProjection = yield* getProjectionWithPendingEvents(childThreadId, events);
      const childRun = childProjection.runs[0];
      if (childRun === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Delegated child thread ${childThreadId} did not create a run.`,
        });
      }
      const spawnTransferId = yield* mapDispatchError(command)(
        idAllocator.allocate.contextTransfer({
          sourceThreadId: command.parentThreadId,
          targetThreadId: childThreadId,
          type: "subagent_spawn",
        }),
      );
      const spawnTransfer: OrchestrationV2ContextTransfer = {
        id: spawnTransferId,
        type: "subagent_spawn",
        sourceThreadId: command.parentThreadId,
        targetThreadId: childThreadId,
        sourcePoint: {
          ...contextSourcePointForRun(parentProjection, parentRun),
          turnItemId: taskTurnItemId,
        },
        basePoint: null,
        sourceProviderInstanceId: parentRun.providerInstanceId,
        targetProviderInstanceId: command.modelSelection.instanceId,
        targetRunId: childRun.id,
        status: "consumed",
        resolution: null,
        createdBy: command.createdBy,
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };
      yield* emitEvent({
        type: "context-transfer.created",
        threadId: childThreadId,
        runId: childRun.id,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: spawnTransfer,
      });
    },
  );

  /**
   * Records work a child thread does for its parent: the parent lists it and hears how it ends. A
   * parent that has not run yet owns no wake until it does. Untraced: its command has the span.
   */
  const emitChildTask = Effect.fnUntraced(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly child: OrchestrationV2AppThread;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly owner: OrchestrationV2Run | null;
    /** The child's runs that do this work, the one that shows its state first. */
    readonly runs: Arr.NonEmptyReadonlyArray<OrchestrationV2Run>;
    readonly createdBy: OrchestrationV2Subagent["createdBy"];
    readonly prompt: string;
    /** False for work another agent asked for: the parent lists it but is not woken for it. */
    readonly wakes?: boolean;
    readonly now: DateTime.Utc;
  }) {
    const { child, command, now, owner } = input;
    const [run] = input.runs;
    const startedAt = run.startedAt ?? now;
    const parentThreadId = input.parent.thread.id;
    const adapter = yield* providerAdapters
      .get(run.providerInstanceId)
      .pipe(mapDispatchError(command));
    const taskId = idAllocator.derive.delegatedTaskNode({ commandId: command.commandId });
    const ownerNodeId = owner?.rootNodeId ?? taskId;
    const scope = {
      threadId: parentThreadId,
      ...(owner === null ? {} : { runId: owner.id }),
      nodeId: taskId,
      occurredAt: now,
    };
    const task: OrchestrationV2Subagent = {
      id: taskId,
      threadId: parentThreadId,
      runId: owner?.id ?? null,
      parentNodeId: ownerNodeId,
      origin: "app_owned",
      createdBy: input.createdBy,
      driver: adapter.driver,
      providerInstanceId: run.providerInstanceId,
      providerThreadId: run.providerThreadId,
      childThreadId: child.id,
      nativeTaskRef: null,
      model: run.modelSelection.model,
      prompt: input.prompt,
      title: child.title,
      completionWake: input.wakes === false ? undefined : "always",
      completionDelivery: { state: "pending", observedByRunId: null },
      status:
        run.status === "queued"
          ? run.queueHeld === true
            ? "idle"
            : "pending"
          : run.status === "waiting"
            ? "waiting"
            : "running",
      result: null,
      startedAt,
      completedAt: null,
      updatedAt: now,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: taskId,
      threadId: parentThreadId,
      runId: task.runId,
      parentNodeId: owner?.rootNodeId ?? null,
      rootNodeId: ownerNodeId,
      kind: "subagent",
      status: task.status,
      countsForRun: false,
      providerThreadId: run.providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt,
      completedAt: null,
    };
    const providerTurnId =
      owner?.rootNodeId == null
        ? null
        : (providerTurnForRun(
            yield* projectionStore
              .getThreadRecords(parentThreadId, ["attempts", "providerTurns"], {
                attemptRunIds: [owner.id],
                providerTurnAttemptIds:
                  owner.activeAttemptId === null ? [] : [owner.activeAttemptId],
              })
              .pipe(mapDispatchError(command)),
            owner,
          )?.id ?? null);
    const turnItem: OrchestrationV2TurnItem = {
      id: idAllocator.derive.delegatedTaskTurnItem({ commandId: command.commandId }),
      threadId: parentThreadId,
      runId: task.runId,
      nodeId: taskId,
      providerThreadId: owner?.providerThreadId ?? null,
      providerTurnId,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: yield* nextTurnItemOrdinal(input.parent),
      status: task.status,
      title: child.title,
      startedAt,
      completedAt: null,
      updatedAt: now,
      type: "subagent",
      subagentId: taskId,
      origin: "app_owned",
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      childThreadId: child.id,
      prompt: input.prompt,
      result: null,
    };
    const emitEvent = emit(input.events, command);
    // Stop disposed the results owed at the time; a follow-up the parent or user starts after it
    // is owed a wake again, while a peer follow-up leaves the stopped cohort closed.
    // Re-read the owner so a terminal update since `parent` was read is kept.
    const currentOwner =
      input.wakes !== false && owner?.delegatedCompletion?.disposition === "stopped"
        ? (yield* projectionStore
            .getThreadRecords(parentThreadId, ["runs"], { runIds: [owner.id] })
            .pipe(mapDispatchError(command))).runs[0]
        : undefined;
    if (currentOwner?.delegatedCompletion?.disposition === "stopped") {
      yield* emitEvent({
        type: "run.updated",
        threadId: parentThreadId,
        runId: currentOwner.id,
        nodeId: ownerNodeId,
        providerInstanceId: currentOwner.providerInstanceId,
        occurredAt: now,
        payload: {
          ...currentOwner,
          delegatedCompletion: {
            ...currentOwner.delegatedCompletion,
            disposition: "open",
            reopenedAfterStop: true,
          },
        },
      });
    }
    for (const bound of input.runs) {
      yield* emitEvent({
        type: "run.updated",
        threadId: child.id,
        runId: bound.id,
        occurredAt: now,
        payload: { ...bound, delegatedTaskId: taskId },
      });
    }
    yield* emitEvent({ ...scope, type: "node.updated", payload: node });
    yield* emitEvent({ ...scope, type: "subagent.updated", payload: task });
    yield* emitEvent({ ...scope, type: "turn-item.updated", payload: turnItem });
  });

  const recordSubagentFollowup = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    answeredRunId?: RunId,
  ) {
    if (!mayStartSubagentFollowup(command)) return;
    const pending = yield* Ref.get(events);
    const message = pending
      .flatMap((event) =>
        event.type === "message.updated" && event.payload.id === command.messageId
          ? [event.payload]
          : [],
      )
      .at(-1);
    if (message?.runId == null) return;
    // Only new attempts can own tasks; steers join an existing snapshot that cannot settle newly bound tasks.
    const startsAttempt = pending.some(
      (event) =>
        (event.type === "run.created" && event.payload.id === message.runId) ||
        (event.type === "run-attempt.created" && event.payload.runId === message.runId),
    );
    if (!startsAttempt) return;
    const child = yield* projectionStore.getThread(command.threadId);
    const parentThreadId = child.lineage.parentThreadId;
    if (child.lineage.relationshipToParent !== "subagent" || parentThreadId === null) return;
    // Work the child queues for itself can continue an open follow-up, never start one.
    const queuedByChild = command.senderThreadId === child.id;
    const startedByPeer =
      command.notification === undefined &&
      command.createdBy !== "user" &&
      command.usageLimitContinuationOfRunId === undefined &&
      !queuedByChild &&
      command.senderThreadId !== undefined &&
      command.senderThreadId !== parentThreadId;
    const run =
      pending
        .flatMap((event) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.id === message.runId
            ? [event.payload]
            : [],
        )
        .at(-1) ??
      (yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"], { runIds: [message.runId] })
        .pipe(Effect.map(({ runs }) => runs[0])));
    if (run === undefined || run.delegatedTaskId !== undefined) return;
    // An answer to a recovered question continues the task of the run that asked it.
    const answeredTaskId =
      answeredRunId === undefined
        ? undefined
        : (yield* projectionStore
            .getThreadRecords(command.threadId, ["runs"], { runIds: [answeredRunId] })
            .pipe(Effect.map(({ runs }) => runs[0])))?.delegatedTaskId;
    const takenOver = child.takenOver != null;
    // A schedule reports in its own thread, or to the captain that took the thread over.
    if (command.scheduledTaskId !== undefined && !takenOver) return;
    const firstTaskId = originalTaskId(child);
    const parent = yield* projectionStore
      .getThreadRecords(parentThreadId, ["runs", "subagents"], {
        // Every run followUpOwnerRun can pick, so a long parent's history stays unread.
        runStatuses: ["preparing", "starting", "running", "waiting"],
        includeLatestExecutedRun: true,
        subagentIds: [
          ...(firstTaskId === undefined ? [] : [firstTaskId]),
          ...(answeredTaskId === undefined ? [] : [answeredTaskId]),
        ],
      })
      .pipe(mapDispatchError(command));
    const original = parent.subagents.find(
      (task) =>
        task.origin === "app_owned" && task.childThreadId === child.id && task.id === firstTaskId,
    );
    // Work a thread did before it was taken over was never a task of its captain.
    if (!takenOver && (original === undefined || original.result === null)) return;
    // A follow-up that a child run names always ends with a result, so one still missing its
    // result has an open status and this filter skips nothing a wake can join.
    const { subagents: followupTasks } =
      (command.notification === undefined && !queuedByChild) || answeredRunId !== undefined
        ? parent
        : yield* projectionStore
            .getThreadRecords(parentThreadId, ["subagents"], {
              subagentChildThreadIds: [child.id],
              subagentStatuses: ["idle", "pending", "running", "waiting"],
            })
            .pipe(mapDispatchError(command));
    const openFollowups = followupTasks.filter(
      (task) =>
        task.origin === "app_owned" &&
        task.childThreadId === child.id &&
        task.cancelledRunId === undefined &&
        task.result === null,
    );
    // A wake continues the follow-up whose run started the held work, else the latest, while it
    // is open, as it continues the original task.
    let latestFollowupId = answeredTaskId;
    if (answeredRunId === undefined && openFollowups.length > 0) {
      const records = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "providerThreads"])
        .pipe(mapDispatchError(command));
      const workRunIds = new Set(
        records.providerThreads.flatMap((thread) =>
          (thread.pendingBackgroundTasks ?? []).flatMap((task) =>
            task.runId !== undefined && backgroundWorkHoldsCompletion([task]) ? [task.runId] : [],
          ),
        ),
      );
      const followups = records.runs
        .filter((row) => row.id !== run.id && row.delegatedTaskId !== undefined)
        .toSorted((a, b) => b.ordinal - a.ordinal);
      latestFollowupId = (followups.find((row) => workRunIds.has(row.id)) ?? followups[0])
        ?.delegatedTaskId;
    }
    const openFollowup = openFollowups.find((task) => task.id === latestFollowupId);
    if (openFollowup !== undefined) {
      yield* emit(
        events,
        command,
      )({
        type: "run.updated",
        threadId: child.id,
        runId: run.id,
        occurredAt: message.createdAt,
        payload: { ...run, delegatedTaskId: openFollowup.id },
      });
      return;
    }
    if (queuedByChild) return;
    // A monitor update only reports progress on work that is still open. A captain that was told its
    // pull request is ready has to hear what a later review made of it.
    if (
      command.notification?.source.kind === "monitor" &&
      command.notification.outcome === "updated" &&
      (parent.thread.captain == null || command.notification.source.pullRequest === undefined)
    )
      return;
    const owner = followUpOwnerRun(parent.runs);
    if (!takenOver && (owner === null || owner.rootNodeId === null)) return;
    yield* emitChildTask({
      command,
      events,
      child,
      parent,
      owner,
      runs: [run],
      createdBy: command.createdBy,
      prompt: command.text,
      wakes: !startedByPeer,
      now: message.createdAt,
    });
    return !startedByPeer && owner?.delegatedCompletion?.disposition === "stopped"
      ? owner.id
      : undefined;
  });

  // The captain helpers from here to `captainRunning` are untraced: each is a step of the command
  // that calls it, whose span covers them.

  /**
   * Moves a thread, and the threads that work for it, to another place in the tree. `nestedIds` are
   * those threads, whose locks the caller holds.
   */
  const emitThreadLineage = Effect.fnUntraced(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly thread: OrchestrationV2AppThread;
    readonly nestedIds: ReadonlyArray<ThreadId>;
    readonly now: DateTime.Utc;
  }) {
    const { command, now, thread } = input;
    const { rootThreadId } = thread.lineage;
    const nested = yield* Effect.forEach(input.nestedIds, (threadId) =>
      projectionStore.getThread(threadId).pipe(mapDispatchError(command)),
    );
    for (const payload of [
      thread,
      ...nested.map((child) => ({ ...child, lineage: { ...child.lineage, rootThreadId } })),
    ]) {
      yield* emit(
        input.events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: payload.id,
        providerInstanceId: payload.providerInstanceId,
        occurredAt: now,
        payload: { ...payload, updatedAt: now },
      });
    }
  });

  /** Gives back every thread the captain took over, before it stops being one. */
  const giveBackTakenOverThreads = Effect.fnUntraced(function* (
    command: OrchestrationV2ServerCommand,
    familyIds: ReadonlyArray<ThreadId>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const now = yield* DateTime.now;
    const family = yield* Effect.forEach(familyIds, (threadId) =>
      projectionStore.getThread(threadId).pipe(mapDispatchError(command)),
    );
    const released = returnedCaptainThreads(family, now);
    for (const payload of released) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: payload.id,
        providerInstanceId: payload.providerInstanceId,
        occurredAt: now,
        payload,
      });
    }
    return new Set(released.map((thread) => thread.id));
  });

  /** Ends what a captain still waits for or has yet to hear from these threads. Their work goes on. */
  const writeAppOwnedTask = Effect.fn("Orchestrator.writeAppOwnedTask")(function* (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly task: OrchestrationV2Subagent;
    readonly nodes: ReadonlyArray<OrchestrationV2ExecutionNode>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly now: DateTime.Utc;
  }) {
    const { command, task, now } = input;
    // Only ever ends a task the parent no longer waits for, so none of this is thread activity.
    const emitEvent = emit(input.events, command);
    yield* emitEvent({
      type: "subagent.updated",
      threadId: task.threadId,
      nodeId: task.id,
      occurredAt: now,
      payload: task,
    });
    const node = input.nodes.find((candidate) => candidate.id === task.id);
    if (node !== undefined)
      yield* emitEvent({
        type: "node.updated",
        threadId: task.threadId,
        nodeId: node.id,
        occurredAt: now,
        payload: { ...node, status: task.status, completedAt: task.completedAt },
      });
    for (const item of input.turnItems) {
      if (item.type !== "subagent" || item.subagentId !== task.id) continue;
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: task.threadId,
        nodeId: task.id,
        occurredAt: now,
        payload: { ...item, status: task.status, completedAt: task.completedAt, updatedAt: now },
      });
    }
  });

  const dropCaptainTasks = Effect.fnUntraced(function* (
    command: OrchestrationV2ServerCommand,
    captainThreadId: ThreadId,
    childThreadIds: ReadonlyArray<ThreadId>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const updates = new Map<RunId, "delegatedCompletion">();
    if (childThreadIds.length === 0) return updates;
    const { subagents } = yield* projectionStore
      .getThreadRecords(captainThreadId, ["subagents"], { subagentChildThreadIds: childThreadIds })
      .pipe(mapDispatchError(command));
    const owed = subagents.filter(
      (task) =>
        task.origin === "app_owned" &&
        (task.completedAt === null ||
          task.completionDelivery?.state === "pending" ||
          task.completionDelivery?.state === "claimed"),
    );
    if (owed.length === 0) return updates;
    const now = yield* DateTime.now;
    const open = owed.filter((task) => task.completedAt === null);
    if (open.length > 0) {
      const taskIds = open.map((task) => task.id);
      const { nodes, turnItems } = yield* projectionStore
        .getThreadRecords(captainThreadId, ["nodes", "turnItems"], {
          nodeIds: taskIds,
          turnItemNodeIds: taskIds,
          turnItemTypes: ["subagent"],
        })
        .pipe(mapDispatchError(command));
      for (const task of open) {
        yield* writeAppOwnedTask({
          command,
          events,
          task: cancelledAppOwnedTask(task, now),
          nodes,
          turnItems,
          now,
        });
      }
    }
    const unheard = Map.groupBy(
      owed.filter((task) => task.completedAt !== null),
      (task) => task.runId,
    );
    for (const [parentRunId, tasks] of unheard) {
      if (parentRunId === null) continue;
      const updated = yield* dropDelegatedResults({
        command,
        events,
        parentThreadId: captainThreadId,
        parentRunId,
        tasks,
        now,
      });
      if (updated !== undefined) updates.set(updated, "delegatedCompletion");
    }
    return updates;
  });

  /**
   * Marks a thread's move in the captain's chat. Undoing a move its agent has not heard of takes
   * the marker of that move away instead, unless the thread finished more work while away.
   */
  const emitCaptainThreadNotice = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.captain.assign" }>,
    captainThreadId: ThreadId,
    thread: OrchestrationV2AppThread,
    taken: boolean,
    now: DateTime.Utc,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const { turnItems } = yield* projectionStore
      .getThreadRecords(captainThreadId, ["turnItems"], { turnItemTypes: ["system_notice"] })
      .pipe(mapDispatchError(command));
    const last = turnItems.findLast(
      (item) =>
        item.type === "system_notice" &&
        item.captainThread?.threadId === thread.id &&
        item.captainThread.said === undefined &&
        item.status !== "cancelled",
    );
    const untold =
      last?.type === "system_notice" &&
      last.captainThread?.told === false &&
      last.captainThread.taken !== taken
        ? last
        : undefined;
    let worked = false;
    // When the captain itself takes the thread, it already knows about the change.
    if (untold && taken && !command.byCaptain) {
      const { runs } = yield* projectionStore
        .getThreadRecords(thread.id, ["runs"], { runStatuses: [], includeLatestExecutedRun: true })
        .pipe(mapDispatchError(command));
      const end = latestExecutedRun(runs)?.completedAt;
      worked = end != null && DateTime.isGreaterThan(end, untold.updatedAt);
    }
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: captainThreadId,
      occurredAt: now,
      payload:
        untold && !worked
          ? { ...untold, status: "cancelled", updatedAt: now }
          : captainThreadNotice(command, captainThreadId, thread, taken, now),
    });
  });

  /** A captain that goes away stops waiting for the threads that only wait for a pull request. */
  const dropAwaitedPullRequests = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly threadId: ThreadId }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const captain = yield* findThread(command.threadId);
    if (captain?.captain == null) return undefined;
    const awaiting = yield* captainThreadsAwaitingPullRequests(captain).pipe(
      mapDispatchError(command),
    );
    return yield* dropCaptainTasks(command, captain.id, awaiting, events);
  });

  /** The captain that runs a thread, directly or through one of its threads. */
  const captainRunning = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
    const seen = new Set<ThreadId>();
    let { lineage } = thread;
    while (
      lineage.relationshipToParent === "subagent" &&
      lineage.parentThreadId !== null &&
      !seen.has(lineage.parentThreadId)
    ) {
      seen.add(lineage.parentThreadId);
      const parent = yield* findThread(lineage.parentThreadId);
      if (parent === null || parent.deletedAt !== null) return null;
      if (parent.captain != null) return parent;
      lineage = parent.lineage;
    }
    return null;
  });

  /** `nestedIds` are the threads that work for this one, read under their locks. */
  const dispatchThreadCaptainAssign = Effect.fn("orchestrationV2.dispatch.threadCaptainAssign")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.captain.assign" }>,
      nestedIds: ReadonlyArray<ThreadId>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ): Effect.fn.Return<RunFieldUpdates | undefined, OrchestratorV2Error> {
      const refuse = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapDispatchError(command));
      if (thread.deletedAt !== null) return yield* refuse("The thread is deleted.");
      const now = yield* DateTime.now;

      if (command.captainThreadId === null) {
        const captainThreadId = thread.lineage.parentThreadId;
        const captain = captainThreadId === null ? null : yield* findThread(captainThreadId);
        if (
          captain?.captain == null ||
          thread.lineage.relationshipToParent !== "subagent" ||
          thread.lineage.workflowStep === true ||
          isProviderNativeSubagentThread(thread)
        ) {
          return yield* refuse("No captain runs this thread.");
        }
        if (
          command.expectedCaptainThreadId !== undefined &&
          command.expectedCaptainThreadId !== captain.id
        ) {
          return yield* refuse("Another captain runs this thread now.");
        }
        yield* emitThreadLineage({
          command,
          events,
          thread: withoutCaptain(thread, now),
          nestedIds,
          now,
        });
        yield* emitCaptainThreadNotice(command, captain.id, thread, false, now, events);
        return yield* dropCaptainTasks(command, captain.id, [thread.id], events);
      }

      yield* ensureCaptainsOn(command);
      const captain = yield* findThread(command.captainThreadId);
      if (captain === null || captain.deletedAt !== null || captain.captain == null) {
        return yield* refuse("The other thread is not a captain.");
      }
      if (captain.archivedAt !== null || thread.archivedAt !== null) {
        return yield* refuse("Unarchive the thread first.");
      }
      if (thread.captain != null) return yield* refuse("A captain cannot run another captain.");
      if (!canBeCaptain(thread)) {
        return yield* refuse("A subagent, side chat or workflow step cannot move to a captain.");
      }
      const child: OrchestrationV2AppThread = {
        ...thread,
        lineage: {
          parentThreadId: captain.id,
          relationshipToParent: "subagent",
          rootThreadId: captain.lineage.rootThreadId,
        },
        takenOver: { at: DateTime.formatIso(now), lineage: thread.lineage },
      };
      yield* emitThreadLineage({ command, events, thread: child, nestedIds, now });
      yield* emitCaptainThreadNotice(command, captain.id, thread, true, now, events);

      // What it does right now reports to the captain like work the captain started. So does a turn
      // that is over but whose delegated tasks will start the next one, unless it was stopped. The
      // wake of a provider's own subagent is reported as a follow-up.
      const subagents = (yield* projectionStore
        .getThreadRecords(thread.id, ["subagents"], { omitSettledSubagents: true })
        .pipe(mapDispatchError(command))).subagents.filter(
        (task) => task.origin === "app_owned" && task.completionDelivery?.state !== "disposed",
      );
      const { runs } = yield* projectionStore
        .getThreadRecords(thread.id, ["runs"], {
          stopRunIds: subagents.flatMap((task) => task.runId ?? []),
        })
        .pipe(mapDispatchError(command));
      const live = runs
        .filter(
          (run) =>
            run.status === "queued" ||
            isBlockingRun(run) ||
            subagents.some((task) => task.runId === run.id && subagentHoldsCompletion(task)),
        )
        .toSorted(
          (a, b) =>
            Number(a.status === "queued") - Number(b.status === "queued") || a.ordinal - b.ordinal,
        );
      if (!Arr.isReadonlyArrayNonEmpty(live)) return undefined;
      const parent = yield* projectionStore
        .getThreadRecords(captain.id, ["runs"], {
          runStatuses: ["preparing", "starting", "running", "waiting"],
          includeLatestExecutedRun: true,
        })
        .pipe(mapDispatchError(command));
      const owner = followUpOwnerRun(parent.runs);
      yield* emitChildTask({
        command,
        events,
        child,
        parent,
        owner,
        runs: live,
        createdBy: "user",
        prompt: thread.title,
        now,
      });
      return new Map<RunId, "delegatedCompletion" | "delegatedTaskId">([
        ...(owner === null ? [] : [[owner.id, "delegatedCompletion"] as const]),
        ...live.map((run) => [run.id, "delegatedTaskId"] as const),
      ]);
    },
  );

  // After blocking waits time out, enable later completions to wake the parent.
  // Hold the parent dispatch lock shared with finalization to serialize full-row writes.
  const dispatchDelegatedTaskWakePolicy = Effect.fn(
    "orchestrationV2.dispatch.delegatedTaskWakePolicy",
  )(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "delegated_task.wake-policy" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const parentThreadId = command.parentThreadId;
    const { thread, subagents } = yield* projectionStore
      .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [command.taskId] })
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: parentThreadId, cause }),
        ),
      );
    const task = subagents.find((candidate) => candidate.origin === "app_owned");
    if (task === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} is not an app-owned task of thread ${command.parentThreadId}.`,
      });
    }
    if (task.completionWake === command.completionWake) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Delegated task ${command.taskId} already wakes the parent with completionWake ${command.completionWake}.`,
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const updatedTask: OrchestrationV2Subagent = {
      ...task,
      completionWake: command.completionWake,
      updatedAt: now,
    };
    const planRecords =
      command.completionWake === "always" && isTerminalDelegatedTaskStatus(task.status)
        ? yield* readDelegatedCompletionPlanRecords(parentThreadId, task).pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: parentThreadId, cause }),
            ),
          )
        : undefined;
    // Finalization already offered for ended parent runs; another offer would duplicate the wake.
    const completionPlan =
      planRecords?.parentRun !== undefined && hasLiveRun({ runs: [planRecords.parentRun] })
        ? yield* planDelegatedCompletionDelivery({
            parentProjection: planRecords,
            parentRun: planRecords.parentRun,
            task: updatedTask,
            updatedTask,
            now,
          })
        : undefined;
    yield* emitEvent({
      type: "subagent.updated",
      threadId: command.parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      driver: task.driver,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      payload: completionPlan?.task ?? updatedTask,
    });
    if (completionPlan === undefined) {
      return;
    }
    if (completionPlan.parentRun !== undefined) {
      yield* emitEvent({
        type: "run.updated",
        threadId: command.parentThreadId,
        runId: completionPlan.parentRun.id,
        ...(completionPlan.parentRun.rootNodeId === null
          ? {}
          : { nodeId: completionPlan.parentRun.rootNodeId }),
        providerInstanceId: completionPlan.parentRun.providerInstanceId,
        occurredAt: now,
        payload: completionPlan.parentRun,
      });
    }
    if (completionPlan.message !== undefined) {
      yield* emitEvent({
        type: "message.updated",
        threadId: command.parentThreadId,
        ...(completionPlan.message.runId === null ? {} : { runId: completionPlan.message.runId }),
        ...(completionPlan.message.nodeId === null
          ? {}
          : { nodeId: completionPlan.message.nodeId }),
        providerInstanceId:
          completionPlan.parentRun?.providerInstanceId ?? thread.providerInstanceId,
        occurredAt: now,
        payload: completionPlan.message,
      });
    }
    return completionPlan.parentRun?.id;
  });

  const dispatchCreatedThreadRecord = Effect.fn("orchestrationV2.dispatch.createdThreadRecord")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.created.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const parentProjection = yield* projectionStore
        .getThreadRecords(
          command.parentThreadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.parentThreadId,
                cause,
              }),
          ),
        );
      const targetProjection = yield* projectionStore
        .getThreadRecords(
          command.targetThreadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorProjectionError({
                threadId: command.targetThreadId,
                cause,
              }),
          ),
        );
      const parentRun = parentProjection.runs.find(
        (candidate) => candidate.id === command.parentRunId,
      );
      const parentNode = parentProjection.nodes.find(
        (candidate) => candidate.id === command.parentNodeId,
      );
      if (
        parentRun === undefined ||
        parentNode === undefined ||
        parentNode.runId !== command.parentRunId ||
        parentRun.rootNodeId !== command.parentNodeId
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Parent node ${command.parentNodeId} is not the root of run ${command.parentRunId}.`,
        });
      }
      if (parentProjection.thread.projectId !== targetProjection.thread.projectId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target thread ${command.targetThreadId} belongs to another project.`,
        });
      }
      if (
        command.targetRunId !== null &&
        !targetProjection.runs.some((candidate) => candidate.id === command.targetRunId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Target run ${command.targetRunId} does not belong to thread ${command.targetThreadId}.`,
        });
      }

      const now = yield* DateTime.now;
      const parentProviderTurn = providerTurnForRun(parentProjection, parentRun);
      const turnItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.createdThreadTurnItem({ commandId: command.commandId }),
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerThreadId: parentRun.providerThreadId,
        providerTurnId: parentProviderTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(parentProjection),
        status: "completed",
        title: targetProjection.thread.title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "thread_created",
        targetThreadId: command.targetThreadId,
        targetRunId: command.targetRunId,
        targetProviderInstanceId: targetProjection.thread.modelSelection.instanceId,
        targetModel: targetProjection.thread.modelSelection.model,
      };

      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.parentThreadId,
        runId: command.parentRunId,
        nodeId: command.parentNodeId,
        providerInstanceId: parentRun.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  /**
   * Records or updates the card for a secret an agent asked the user for. The
   * item carries the request and its status only; the value goes straight to
   * the server's secret store and never through orchestration.
   */
  const dispatchSecretRequestRecord = Effect.fn("orchestrationV2.dispatch.secretRequestRecord")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "secret_request.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "nodes", "turnItems", "attempts", "providerTurns"],
          { turnItemTypes: ["secret_request", "run_interrupt_request"], messageRoles: [] },
        )
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      const existing = projection.turnItems.find((item) => item.id === command.turnItemId);
      const closing = command.secretStatus === "cancelled" && existing?.nodeId === command.nodeId;
      if (
        run === undefined ||
        (!closing &&
          (run.rootNodeId !== command.nodeId ||
            !isBlockingRun(run) ||
            projection.thread.archivedAt !== null ||
            projection.thread.deletedAt !== null ||
            projection.turnItems.some(
              (item) =>
                item.type === "run_interrupt_request" &&
                item.status !== "cancelled" &&
                item.runId === run.id,
            )))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Node ${command.nodeId} is not the root of run ${command.runId}.`,
        });
      }
      if (existing !== undefined && existing.type !== "secret_request") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Turn item ${command.turnItemId} is not a secret request.`,
        });
      }
      if (
        (existing !== undefined &&
          (existing.runId !== command.runId || existing.nodeId !== command.nodeId)) ||
        (existing === undefined && command.secretStatus !== "pending") ||
        (command.fields !== undefined && command.delivery !== "file")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Secret request ownership or delivery changed.",
        });
      }
      const now = yield* DateTime.now;
      // A request is answered once, and a retry finds its card as it was
      // asked: either one records the card unchanged.
      const unchanged =
        existing !== undefined &&
        (existing.secretStatus !== "pending" || command.secretStatus === "pending");
      const pending = command.secretStatus === "pending";
      const turnItem: OrchestrationV2TurnItem = unchanged
        ? existing
        : existing !== undefined
          ? {
              ...existing,
              status: command.secretStatus === "saved" ? "completed" : "cancelled",
              secretStatus: command.secretStatus,
              completedAt: now,
              updatedAt: now,
            }
          : {
              id: command.turnItemId,
              threadId: command.threadId,
              runId: command.runId,
              nodeId: command.nodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: providerTurnForRun(projection, run)?.id ?? null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: yield* nextTurnItemOrdinal(projection),
              status: pending
                ? "waiting"
                : command.secretStatus === "saved"
                  ? "completed"
                  : "cancelled",
              title: command.label,
              startedAt: now,
              completedAt: pending ? null : now,
              updatedAt: now,
              type: "secret_request",
              label: command.label,
              reason: command.reason,
              ...(command.url === undefined ? {} : { url: command.url }),
              ...(command.placeholder === undefined ? {} : { placeholder: command.placeholder }),
              ...(command.delivery === undefined ? {} : { delivery: command.delivery }),
              ...(command.fields === undefined ? {} : { fields: command.fields }),
              secretStatus: command.secretStatus,
            };
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: command.runId,
        nodeId: command.nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      });
    },
  );

  /** Like a tag, a captain's status is not activity: it neither moves the thread nor wakes it. */
  const dispatchCaptainStatusRecord = Effect.fn("Orchestrator.dispatchCaptainStatusRecord")(
    function* (
      command: Extract<OrchestrationV2InternalCommand, { readonly type: "captain_status.record" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const { thread, runs } = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"], {
          runStatuses: ["preparing", "starting", "running", "waiting"],
          includeLatestExecutedRun: true,
        })
        .pipe(mapDispatchError(command));
      const run = runs.find((candidate) => candidate.id === command.runId);
      if (
        thread.captain == null ||
        run === undefined ||
        (command.status === null
          ? // A later run speaks for itself, so an ended one no longer clears what it said.
            latestExecutedRun(runs)?.id !== run.id
          : !isBlockingRun(run) ||
            // Stop cleared the status; one set after it would claim work that ended.
            (yield* stopReachedRun(command, command.threadId, run.id)))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Cannot set a status without an active captain turn.",
        });
      }
      const { status: _status, ...captain } = thread.captain;
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: yield* DateTime.now,
        payload: {
          ...thread,
          captain: command.status === null ? captain : { ...captain, status: command.status },
        },
      });
    },
  );

  /** Opens a question that waits for the user without holding up the captain's turn. */
  const dispatchCaptainQuestionRecord = Effect.fn("Orchestrator.dispatchCaptainQuestionRecord")(
    function* (
      command: Extract<
        OrchestrationV2InternalCommand,
        { readonly type: "captain_question.record" }
      >,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "nodes", "attempts", "providerTurns"])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      if (
        projection.thread.captain == null ||
        run === undefined ||
        run.rootNodeId === null ||
        !isBlockingRun(run) ||
        // Stop has settled what the turn asked; a card recorded after it would never leave.
        (yield* stopReachedRun(command, command.threadId, run.id))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Cannot ask the user without an active captain turn.",
        });
      }
      const now = yield* DateTime.now;
      const requestId = RuntimeRequestId.make(`runtime-request:captain:${command.commandId}`);
      const nodeId = NodeId.make(`node:captain-question:${command.commandId}`);
      const providerTurnId = providerTurnForRun(projection, run)?.id ?? null;
      const scope = {
        threadId: command.threadId,
        runId: run.id,
        nodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
      };
      const emitEvent = emit(events, command);
      yield* emitEvent({
        ...scope,
        type: "node.updated",
        payload: {
          id: nodeId,
          threadId: command.threadId,
          runId: run.id,
          parentNodeId: run.rootNodeId,
          rootNodeId: run.rootNodeId,
          kind: "user_input_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId: run.providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      });
      yield* emitEvent({
        ...scope,
        type: "runtime-request.updated",
        payload: {
          id: requestId,
          nodeId,
          providerTurnId,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      });
      yield* emitEvent({
        ...scope,
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make(`turn-item:captain-question:${command.commandId}`),
          threadId: command.threadId,
          runId: run.id,
          nodeId,
          providerThreadId: run.providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          responseMode: "message",
          questions: [
            {
              id: "question",
              header: "Question",
              question: command.question,
              options: command.choices.map((label) => ({ label, description: label })),
            },
          ],
        },
      });
    },
  );

  const dispatchRuntimeRequestRespond = (
    command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const context = yield* projectionStore
        .getRuntimeResponseContext(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      const runtimeRequest = context.request;
      if (runtimeRequest === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} was not found.`,
        });
      }
      if (runtimeRequest.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} is ${runtimeRequest.status}.`,
        });
      }
      const secretQuestion =
        context.item?.type === "user_input_request" &&
        context.item.questions.some((question) => question.isSecret);
      if (
        command.createdBy === "agent" &&
        (runtimeRequest.kind !== "user_input" ||
          runtimeRequest.userOnly ||
          context.item?.type !== "user_input_request" ||
          secretQuestion)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Only the user can answer this request.",
        });
      }
      // Reject before recording any answer, including from old message-mode cards.
      if (
        secretQuestion &&
        runtimeRequest.responseCapability.type === "message" &&
        (command.answers !== undefined ||
          command.attachmentsByQuestionId !== undefined ||
          (command.decision !== "cancel" && command.decision !== "decline"))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A secret requires a live provider request. Dismiss this question and ask again.",
        });
      }
      if (runtimeRequest.responseCapability.type === "not_resumable") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: runtimeRequest.responseCapability.reason,
        });
      }
      if (
        command.feedback !== undefined &&
        (runtimeRequest.responseCapability.type !== "live" ||
          !runtimeRequest.responseCapability.supportsFeedback ||
          runtimeRequest.kind === "user_input" ||
          command.decision !== "decline" ||
          !command.feedback.trim())
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Feedback requires a live approval that supports it and a decline decision.",
        });
      }
      const providerSessionId =
        runtimeRequest.responseCapability.type === "live"
          ? runtimeRequest.responseCapability.providerSessionId
          : null;
      const providerSession = context.session;
      if (providerSessionId !== null && providerSession === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${providerSessionId} was not found.`,
        });
      }

      if (
        command.decision === "acceptAlways" &&
        context.item?.type === "approval_request" &&
        context.item.options?.some(
          (option) => option.decision === "acceptAlways" && option.scope === "project",
        ) &&
        !(yield* CanRememberProjectApproval)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Only a user can remember a project tool approval.",
        });
      }
      const now = yield* DateTime.now;
      const resolvedRequest = {
        ...runtimeRequest,
        status: "resolved" as const,
        resolvedAt: now,
        ...(command.decision === undefined ? {} : { decision: command.decision }),
        ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
        ...(command.answers === undefined ? {} : { answers: command.answers }),
      };
      const emitEvent = emit(events, command);
      const requestNode = context.node;
      if (command.feedback !== undefined) {
        const messageId = MessageId.make(`approval-feedback:${command.requestId}`);
        // Record the reply for every client without dispatching a prompt to the parent agent.
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
          nodeId: runtimeRequest.nodeId,
          occurredAt: now,
          payload: {
            id: messageId,
            threadId: command.threadId,
            runId: requestNode?.runId ?? null,
            nodeId: runtimeRequest.nodeId,
            role: "user",
            text: command.feedback,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "server",
            createdAt: now,
            updatedAt: now,
          },
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
          nodeId: runtimeRequest.nodeId,
          occurredAt: now,
          payload: {
            id: idAllocator.derive.userTurnItem({ messageId }),
            threadId: command.threadId,
            runId: requestNode?.runId ?? null,
            nodeId: runtimeRequest.nodeId,
            providerThreadId:
              context.item?.providerThreadId ?? requestNode?.providerThreadId ?? null,
            providerTurnId: runtimeRequest.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* projectionStore
              .getNextTurnItemOrdinal(command.threadId)
              .pipe(
                Effect.mapError(
                  (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
                ),
              ),
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId,
            inputIntent: "steer",
            text: command.feedback,
            attachments: [],
            createdBy: "user",
            creationSource: "server",
          },
        });
      }
      const resolvedNodeStatus =
        command.decision === "decline" || command.decision === "cancel"
          ? ("cancelled" as const)
          : ("completed" as const);
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: command.threadId,
        ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
        nodeId: runtimeRequest.nodeId,
        ...(providerSession === undefined
          ? {}
          : {
              driver: providerSession.driver,
              providerInstanceId: providerSession.providerInstanceId,
            }),
        occurredAt: now,
        payload: resolvedRequest,
      });
      if (requestNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
          nodeId: requestNode.id,
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...requestNode,
            status: resolvedNodeStatus,
            completedAt: now,
          },
        });
      }

      const approvalTurnItem = context.item;
      if (approvalTurnItem !== undefined) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(approvalTurnItem.runId === null ? {} : { runId: approvalTurnItem.runId }),
          ...(approvalTurnItem.nodeId === null ? {} : { nodeId: approvalTurnItem.nodeId }),
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...approvalTurnItem,
            ...(approvalTurnItem.type === "user_input_request" && command.answers !== undefined
              ? {
                  ...(command.answeredBy === undefined ? {} : { answeredBy: command.answeredBy }),
                  questionAnswer: {
                    requestId: command.requestId,
                    answers: command.answers ?? {},
                    attachmentsByQuestionId: command.attachmentsByQuestionId ?? {},
                    questionTextById: Object.fromEntries(
                      approvalTurnItem.questions.map((question) => [
                        question.id,
                        question.question,
                      ]),
                    ),
                  },
                }
              : {}),
            status: resolvedNodeStatus,
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      // A local app tool is waiting on the persisted answer itself.
      // There is no native provider request to answer or follow-up turn to send.
      if (
        runtimeRequest.kind === "mcp-elicitation" &&
        runtimeRequest.nativeRequestRef === null &&
        (runtimeRequest.id.startsWith("github-approval:") ||
          runtimeRequest.id.startsWith("jira-approval:") ||
          runtimeRequest.id.startsWith("mcp-server-approval:"))
      )
        return;
      if (runtimeRequest.responseCapability.type === "message") {
        if (resolvedNodeStatus === "cancelled") return;
        if (approvalTurnItem?.type !== "user_input_request") {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The question for this request was not found.",
          });
        }
        const replies: string[] = [];
        for (const question of approvalTurnItem.questions) {
          const answer = command.answers?.[question.id];
          if (
            question.multiSelect === true &&
            question.required !== true &&
            Array.isArray(answer) &&
            answer.length === 0
          ) {
            replies.push(`${question.question}\nNone selected`);
            continue;
          }
          const hasAttachments = !!command.attachmentsByQuestionId?.[question.id]?.length;
          const answered = isQuestionAnswered(question, answer, hasAttachments);
          // Clients send "" for a skipped optional question.
          if (!answered && !hasAttachments) {
            if (question.required === false) continue;
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Answer each question before sending.",
            });
          }
          if (!answered) {
            replies.push(question.question);
            continue;
          }
          replies.push(`${question.question}\n${formatQuestionReplyText(question, answer)}`);
        }
        if (replies.length === 0) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Enter an answer before sending.",
          });
        }
        let dispatchMode: Extract<
          OrchestrationV2Command,
          { type: "message.dispatch" }
        >["dispatchMode"] = {
          type: "queue_after_active",
        };
        const {
          run: activeRun,
          providerThread: activeProviderThread,
          providerTurn: activeProviderTurn,
        } = yield* projectionStore
          .getRunningTurnContext(command.threadId)
          .pipe(mapDispatchError(command));
        if (activeRun && activeProviderTurn && activeProviderThread?.providerSessionId) {
          const activeSession = yield* providerSessions
            .get(activeProviderThread.providerSessionId)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause,
                  }),
              ),
            );
          if (
            Option.isSome(activeSession) &&
            activeSession.value.providerSession.capabilities.turns.supportsActiveSteering
          ) {
            dispatchMode = { type: "steer_active", targetRunId: activeRun.id };
          }
        }
        const answer = {
          type: "message.dispatch" as const,
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: MessageId.make(`async-answer:${command.requestId}`),
          text: replies.join("\n\n"),
          attachments: Object.values(command.attachmentsByQuestionId ?? {}).flat(),
          createdBy: "user" as const,
          creationSource:
            command.createdBy === "user" ? (command.creationSource ?? "server") : "server",
          dispatchMode,
        } satisfies Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
        const answeredRunId = requestNode?.runId ?? approvalTurnItem.runId ?? undefined;
        // The answer, its message and its task identity commit under the same locks.
        yield* dispatchMessage(answer, events, effects, {
          askingProviderThreadId: approvalTurnItem.providerThreadId ?? undefined,
          answeredRunId,
          modelSelection: command.modelSelection,
        });
        return yield* recordSubagentFollowup(answer, events, answeredRunId).pipe(
          mapDispatchError(answer),
        );
      }
      if (providerSessionId === null) return;
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:runtime-request.respond:${command.requestId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "runtime-request.respond",
            providerSessionId,
            requestId: command.requestId,
            ...(command.decision === undefined ? {} : { decision: command.decision }),
            ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
            ...(command.answers === undefined ? {} : { answers: command.answers }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  /**
   * What the user writes to a captain instead of an answer settles its open questions: they have
   * read them, and the captain asks again if it still needs to know. The end of the role
   * settles them too.
   */
  const closeCaptainQuestions = Effect.fn("Orchestrator.closeCaptainQuestions")(function* (
    command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "thread.captain.set" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const { runtimeRequests } = yield* projectionStore
      .getThreadRecords(command.threadId, ["runtimeRequests"], {
        runtimeRequestStatuses: ["pending"],
      })
      .pipe(mapDispatchError(command));
    for (const request of runtimeRequests) {
      if (request.kind !== "user_input" || request.responseCapability.type !== "message") continue;
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: request.id,
          decision: "cancel",
        },
        events,
        effects,
      );
    }
  });

  const dispatchThreadUserInputDismiss = (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.user-input.dismiss" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const request = yield* projectionStore
        .getRuntimeRequest(command.threadId, command.requestId)
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      if (request === undefined || request.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question has already been answered.",
        });
      }
      if (request.kind !== "user_input" || request.responseCapability.type !== "message") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question needs an answer. Answer it or stop the turn.",
        });
      }
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: command.requestId,
          decision: "cancel",
        },
        events,
        effects,
      );
    });

  /**
   * Sends a queued message next and stops the compaction ahead of it. A compacting turn cannot
   * take steering input, so steering into one skips the compaction instead.
   */
  const skipCompactionForQueuedRun = Effect.fnUntraced(function* (input: {
    readonly command: Extract<
      OrchestrationV2Command,
      { readonly type: "message.dispatch" | "queued-message.promote-to-steer" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">;
    readonly queuedRun: OrchestrationV2Run;
    readonly target: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) {
    const { command, events, effects, projection, queuedRun, target, now } = input;
    const emitEvent = emit(events, command);
    if (queuedRun.queuePosition !== 1) {
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: { ...queuedRun, queuePosition: 1 },
      });
    }
    const others = queuedRunsInDeliveryOrder(projection).filter(
      (run) => run.id !== queuedRun.id && !isAutomaticCompletionRun(projection, run),
    );
    for (const [index, run] of others.entries()) {
      const queuePosition = index + 2;
      if (run.queuePosition === queuePosition) continue;
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, queuePosition },
      });
    }
    const stops =
      (target.status === "preparing" ||
        target.status === "starting" ||
        target.status === "running") &&
      !(yield* stopReachedRun(command, command.threadId, target.id));
    if (!stops) return undefined;
    const interruptEvents = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    const interruptEffects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
    const interrupted = yield* Effect.exit(
      dispatchRunInterrupt(
        {
          type: "run.interrupt",
          commandId: command.commandId,
          threadId: command.threadId,
          runId: target.id,
          reason: "Skipped compaction to send a queued message",
        },
        interruptEvents,
        interruptEffects,
      ),
    );
    // A failed interrupt may have written part of its events, so they are kept apart.
    // The queued message then waits for the compaction to end.
    if (Exit.isFailure(interrupted)) {
      yield* Effect.logWarning("steering could not stop the running compaction", {
        threadId: command.threadId,
        runId: target.id,
        cause: interrupted.cause,
      });
      return undefined;
    }
    const written = yield* Ref.get(interruptEvents);
    const enqueued = yield* Ref.get(interruptEffects);
    yield* Ref.update(events, (existing) => [...existing, ...written]);
    yield* Ref.update(effects, (existing) => [...existing, ...enqueued]);
    // Like Stop: a run stopped before its provider started also abandons that start.
    return interrupted.value;
  });

  const dispatchQueuedMessagePromoteToSteer = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-message.promote-to-steer" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          [
            "runs",
            "nodes",
            "attempts",
            "messages",
            "providerThreads",
            "providerTurns",
            "providerSessions",
            "turnItems",
            "runtimeRequests",
            "subagents",
          ],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Thread ${command.threadId} is not active.`,
        });
      }
      const queuedRun = projection.runs.find((candidate) => candidate.id === command.queuedRunId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${command.queuedRunId} is not queued.`,
        });
      }
      const queuedRootNode =
        queuedRun.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
      const queuedAttempt =
        queuedRun.activeAttemptId === null
          ? undefined
          : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (
        queuedRootNode === undefined ||
        queuedAttempt === undefined ||
        queuedMessage === undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${queuedRun.id} is missing message or execution state.`,
        });
      }
      if (
        queuedMessage.delegatedCompletion !== undefined ||
        queuedMessage.notification !== undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Automatic completion deliveries cannot be promoted to Steer.",
        });
      }

      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      const target = projection.runs.find((run) => run.id === command.targetRunId);
      const targetMessage = projection.messages.find(
        (message) => message.id === target?.userMessageId,
      );
      const askingSession =
        queuedMessage.askingProviderThreadId === undefined
          ? undefined
          : askingScheduledSession(
              {
                ...projection,
                ...(yield* projectionStore
                  .getThreadRecords(command.threadId, ["turnItems"], {
                    turnItemTypes: ["user_message"],
                    turnItemRunIds: projection.runs.flatMap((run) =>
                      run.freshContext === true || run.ordinal === 1 ? [run.id] : [],
                    ),
                  })
                  .pipe(mapDispatchError(command))),
              },
              queuedMessage.askingProviderThreadId,
            );
      if (
        askingSession !== undefined &&
        target !== undefined &&
        target.providerThreadId !== askingSession.id
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "An answer to a scheduled task's question can't join the running turn. It will run next.",
        });
      }
      if (
        queuedRun.steerWhenReadyRunId === command.targetRunId &&
        (queuedRun.queueHeld === true ||
          target?.status !== "running" ||
          projection.thread.captain == null ||
          targetMessage === undefined ||
          isNativeMaintenanceCommand(targetMessage) ||
          projection.runtimeRequests.some(
            (request) => request.status === "pending" && request.responseCapability.type === "live",
          ) ||
          (yield* stopReachedRun(command, command.threadId, command.targetRunId)))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The captain cannot take this message now. It remains queued.",
        });
      }
      // Recheck under the thread lock before mutating the queue. A scheduled prompt must
      // never skip compaction, bypass Stop, restart a turn or interrupt an in-flight tool.
      if (
        command.unattended === true &&
        (queuedMessage.scheduledTaskId === undefined ||
          isSlashCommand(queuedMessage) ||
          queuedRun.freshContext === true ||
          !unattendedSteerAllowed(
            projection,
            command.targetRunId,
            projection.thread.modelSelection,
            queuedMessage.attachments.length > 0,
          ))
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The scheduled prompt must stay queued until the turn can accept it.",
        });
      }
      // A compacting turn cannot take steering input, so steering skips the compaction instead.
      if (
        target !== undefined &&
        targetMessage !== undefined &&
        isCompactionCommandMessage(targetMessage)
      ) {
        return yield* skipCompactionForQueuedRun({
          command,
          events,
          effects,
          projection,
          queuedRun,
          target,
          now,
        });
      }
      // Skipping compaction starts the message as its own turn; steering would join the current one.
      // Steering joins a turn that was not asked for this message's result, so it would be lost.
      if (queuedRun.outputSchema !== undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A message that asks for a result can't steer the current turn.",
        });
      }
      if (queuedRun.freshContext === true) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "A message that starts a fresh session can't steer the current turn.",
        });
      }
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRun,
          status: "cancelled",
          queuePosition: null,
          completedAt: now,
        },
      });
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedAttempt,
          status: "cancelled",
          completedAt: now,
        },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        nodeId: queuedRootNode.id,
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRootNode,
          status: "cancelled",
          completedAt: now,
        },
      });

      yield* dispatchSteerIntoRun({
        command,
        events,
        effects,
        projection,
        modelSelection: projection.thread.modelSelection,
        targetRunId: command.targetRunId,
        messageId: queuedMessage.id,
        text: queuedMessage.text,
        attachments: queuedMessage.attachments,
        ...(askingSession === undefined ? {} : { askingProviderThreadId: askingSession.id }),
        ...(queuedMessage.context ? { context: queuedMessage.context } : {}),
        createdBy: queuedMessage.createdBy,
        creationSource: queuedMessage.creationSource,
        ...(queuedMessage.scheduledTaskId === undefined
          ? {}
          : { scheduledTaskId: queuedMessage.scheduledTaskId }),
        ...(queuedMessage.senderThreadId === undefined
          ? {}
          : { senderThreadId: queuedMessage.senderThreadId }),
        ...(queuedMessage.idleCompaction === undefined
          ? {}
          : { idleCompaction: queuedMessage.idleCompaction }),
        forceRestart: false,
      });
      return undefined;
    });

  const dispatchQueuedRunReorder = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.reorder" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "messages"], { messageRoles: ["user"] })
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      const queuedRuns = queuedRunsInDeliveryOrder(projection);
      const moving = queuedRuns.find((run) => run.id === command.runId);
      if (moving === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not queued.`,
        });
      }
      const movingMessage = projection.messages.find(
        (candidate) => candidate.id === moving.userMessageId,
      );
      if (
        movingMessage?.delegatedCompletion !== undefined ||
        movingMessage?.notification !== undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Automatic completion deliveries cannot be reordered.",
        });
      }
      const automaticRuns = queuedRuns.filter((run) => isAutomaticCompletionRun(projection, run));
      if (
        command.beforeRunId !== null &&
        automaticRuns.some((run) => run.id === command.beforeRunId)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Queued messages cannot be reordered ahead of automatic completion delivery.",
        });
      }
      const reorderableRuns = queuedRuns.filter(
        (run) => !isAutomaticCompletionRun(projection, run),
      );
      const withoutMoving = reorderableRuns.filter((run) => run.id !== command.runId);
      const beforeIndex =
        command.beforeRunId === null
          ? withoutMoving.length
          : withoutMoving.findIndex((run) => run.id === command.beforeRunId);
      if (beforeIndex === -1) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queue target ${command.beforeRunId} is not queued.`,
        });
      }
      const reordered = [
        ...automaticRuns,
        ...withoutMoving.slice(0, beforeIndex),
        moving,
        ...withoutMoving.slice(beforeIndex),
      ];
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* Effect.forEach(
        reordered,
        (run, index) =>
          Effect.gen(function* () {
            const queuePosition = index + 1;
            if (run.queuePosition === queuePosition) {
              return;
            }
            yield* emitEvent({
              type: "run.updated",
              threadId: command.threadId,
              runId: run.id,
              ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
              providerInstanceId: run.providerInstanceId,
              occurredAt: now,
              payload: {
                ...run,
                queuePosition,
              },
            });
          }),
        { concurrency: 1 },
      );
    });

  const checkExpectedParent = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.cancel" }>,
    thread: OrchestrationV2AppThread,
  ) =>
    command.expectedParentThreadId === undefined ||
    isRunBy(thread.lineage, command.expectedParentThreadId)
      ? Effect.void
      : Effect.fail(
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Another thread, or the user, runs this thread now.",
          }),
        );

  const dispatchQueuedRunCancel = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.cancel" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* projectionStore
        .getThreadRecords(
          command.threadId,
          ["runs", "messages", "nodes", "attempts", "subagents", "turnItems"],
          { turnItemTypes: [], messageRoles: ["user"] },
        )
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      yield* checkExpectedParent(command, projection.thread);
      const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not queued.`,
        });
      }
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (queuedMessage?.delegatedCompletion !== undefined) {
        const now = yield* DateTime.now;
        yield* disposeDelegatedCompletionCohort({
          command,
          events,
          projection,
          parentRunId: queuedMessage.delegatedCompletion.parentRunId,
          disposition: "disposed",
          now,
        });
        return queuedMessage.delegatedCompletion.parentRunId;
      }
      const queuedRootNode =
        queuedRun.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === queuedRun.rootNodeId);
      const queuedAttempt =
        queuedRun.activeAttemptId === null
          ? undefined
          : projection.attempts.find((candidate) => candidate.id === queuedRun.activeAttemptId);

      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedRun,
          status: "cancelled",
          queuePosition: null,
          completedAt: now,
        },
      });
      if (queuedAttempt !== undefined && queuedRootNode !== undefined) {
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: command.threadId,
          runId: queuedRun.id,
          nodeId: queuedRootNode.id,
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedAttempt,
            status: "cancelled",
            completedAt: now,
          },
        });
      }
      if (queuedRootNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId: queuedRun.id,
          nodeId: queuedRootNode.id,
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedRootNode,
            status: "cancelled",
            completedAt: now,
          },
        });
      }
    });

  const dispatchRunOutputSubmit = Effect.fn("Orchestrator.dispatchRunOutputSubmit")(function* (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "run.output.submit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs"], { runIds: [command.runId] })
      .pipe(mapDispatchError(command));
    if (projection.thread.deletedAt !== null || projection.thread.archivedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause:
          projection.thread.deletedAt !== null
            ? `Thread ${command.threadId} is deleted.`
            : `Thread ${command.threadId} is archived.`,
      });
    }
    const run = projection.runs[0];
    if (run?.outputSchema === undefined) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} was not asked for a result.`,
      });
    }
    // The service picks the active run, but the run can end before this command is its turn. A
    // turn that completed without its result still owes it, and a later turn may give it.
    const owes = run.status === "completed" && run.output === undefined;
    if (!isBlockingRun(run) && !owes) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} is ${run.status} and takes no result.`,
      });
    }
    // A stopped run stays active until its provider settles; what it submits then is not kept.
    if (yield* stopReachedRun(command, command.threadId, run.id)) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} was stopped and takes no result.`,
      });
    }
    const now = yield* DateTime.now;
    yield* emit(
      events,
      command,
    )({
      type: "run.output-submitted",
      threadId: command.threadId,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        runId: run.id,
        output: { value: command.value, submittedAt: DateTime.formatIso(now) },
      },
    });
  });

  const dispatchQueuedRunEdit = (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.edit" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      if (command.text.trim().length === 0) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${command.runId} cannot be edited to an empty message.`,
        });
      }
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "messages", "turnItems"], {
          turnItemTypes: ["user_message"],
          messageRoles: ["user"],
        })
        .pipe(
          Effect.mapError(() => new OrchestratorProjectionError({ threadId: command.threadId })),
        );
      const queuedRun = projection.runs.find((candidate) => candidate.id === command.runId);
      if (queuedRun === undefined || queuedRun.status !== "queued") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not queued.`,
        });
      }
      const queuedMessage = projection.messages.find(
        (candidate) => candidate.id === queuedRun.userMessageId,
      );
      if (queuedMessage === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Queued run ${queuedRun.id} has no user message.`,
        });
      }
      if (
        queuedMessage.delegatedCompletion !== undefined ||
        queuedMessage.notification !== undefined
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Automatic completion deliveries cannot be edited.",
        });
      }
      const editProblem =
        queuedRun.outputSchema === undefined
          ? null
          : outputRequestProblem(queuedRun.outputSchema, {
              text: command.text,
              attachments: command.attachments ?? queuedMessage.attachments,
            });
      if (editProblem !== null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: editProblem,
        });
      }
      const queuedTurnItem = projection.turnItems.find(
        (candidate) =>
          candidate.type === "user_message" && candidate.messageId === queuedMessage.id,
      );

      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      const editedAttachments =
        command.attachments === undefined ? {} : { attachments: command.attachments };
      yield* emitEvent({
        type: "message.updated",
        threadId: command.threadId,
        runId: queuedRun.id,
        ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
        providerInstanceId: queuedRun.providerInstanceId,
        occurredAt: now,
        payload: {
          ...queuedMessage,
          text: command.text,
          ...editedAttachments,
          ...(command.context ? { context: command.context } : {}),
          updatedAt: now,
        },
      });
      if (queuedTurnItem !== undefined && queuedTurnItem.type === "user_message") {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: queuedRun.id,
          ...(queuedRun.rootNodeId === null ? {} : { nodeId: queuedRun.rootNodeId }),
          providerInstanceId: queuedRun.providerInstanceId,
          occurredAt: now,
          payload: {
            ...queuedTurnItem,
            text: command.text,
            ...editedAttachments,
            ...(command.context ? { context: command.context } : {}),
            updatedAt: now,
          },
        });
      }
    });

  const loadProjectionForCommand = <K extends ProjectionRecordField>(
    command: OrchestrationV2ServerCommand,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) =>
    projectionStore
      .getThreadRecords(commandThreadId(command), fields, filter)
      .pipe(
        Effect.mapError(
          () => new OrchestratorProjectionError({ threadId: commandThreadId(command) }),
        ),
      );

  const preparedRunState = (
    command: Extract<
      OrchestrationV2ServerCommand,
      {
        readonly type:
          | "prepared-run.release"
          | "prepared-run.progress"
          | "prepared-run.claim-branch"
          | "prepared-run.fail"
          | "prepared-run.retry";
      }
    >,
    projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "attempts" | "nodes" | "providerThreads" | "turnItems"
    >,
  ) => {
    const run = projection.runs.find((candidate) => candidate.id === command.runId);
    const attempt = projection.attempts.find((candidate) => candidate.id === run?.activeAttemptId);
    const rootNode = projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === run?.providerThreadId,
    );
    const preparationItem = projection.turnItems.find(
      (
        candidate,
      ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }> =>
        candidate.runId === command.runId &&
        candidate.type === "command_execution" &&
        candidate.input === WORKSPACE_PREPARATION_INPUT,
    );
    if (
      projection.thread.archivedAt !== null ||
      projection.thread.deletedAt !== null ||
      run === undefined ||
      (command.type === "prepared-run.retry"
        ? run.status !== "interrupted" && run.status !== "failed"
        : run.status !== "preparing") ||
      attempt === undefined ||
      rootNode === undefined ||
      providerThread === undefined ||
      preparationItem === undefined
    ) {
      return null;
    }
    return { run, attempt, rootNode, providerThread, preparationItem } as const;
  };

  const dispatchPreparedRunProgress = (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "prepared-run.progress" | "prepared-run.claim-branch" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      if (command.type === "prepared-run.claim-branch") {
        if (
          state.run.workspacePreparation?.type !== "worktree" ||
          state.run.workspacePreparation.branch !== command.branchClaim.branch
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The created branch does not match the accepted worktree launch.",
          });
        }
        yield* emit(
          events,
          command,
        )({
          type: "run.updated",
          threadId: command.threadId,
          runId: state.run.id,
          providerInstanceId: state.run.providerInstanceId,
          occurredAt: now,
          payload: { ...state.run, workspaceBranchClaim: command.branchClaim },
        });
        return;
      }
      yield* emit(
        events,
        command,
      )({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          title: command.phase === "worktree" ? "Preparing worktree" : "Starting setup script",
          updatedAt: now,
        },
      });
    });

  const dispatchPreparedRunRelease = (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.release" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      const resolvedRuntimePolicy = yield* runtimePolicy
        .resolve({ thread: projection.thread, modelSelection: state.run.modelSelection })
        .pipe(mapDispatchError(command));
      const checkpointScope = yield* checkpointService
        .prepareRootRunScope({
          threadId: command.threadId,
          runId: state.run.id,
          rootNodeId: state.rootNode.id,
          providerThreadId: state.providerThread.id,
          cwd: resolvedRuntimePolicy.cwd ?? projection.thread.worktreePath ?? process.cwd(),
          createdAt: now,
        })
        .pipe(mapDispatchError(command));
      const emitEvent = emit(events, command);
      yield* emitEvent({
        type: "checkpoint-scope.created",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: checkpointScope,
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.rootNode, checkpointScopeId: checkpointScope.id },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          status: "completed",
          title: "Workspace ready",
          output: "Workspace preparation completed.",
          exitCode: 0,
          completedAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.run, status: "starting" },
      });
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-turn.start:${state.run.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: EffectOutbox.providerStartRequest(projection.thread, state.run),
        } satisfies PendingOrchestrationEffectV2,
      ]);
    });

  const dispatchPreparedRunFail = (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.fail" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const projection = yield* loadProjectionForCommand(
        command,
        ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
        { turnItemTypes: ["command_execution"], turnItemRunId: command.runId },
      );
      const state = preparedRunState(command, projection);
      if (state === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not awaiting workspace preparation.`,
        });
      }
      const now = yield* DateTime.now;
      const emitEvent = emit(events, command);
      if (
        state.run.workspacePreparation?.type === "worktree" &&
        projection.thread.worktreePath === null
      ) {
        yield* setWorkspaceQueueHeld(emitEvent, projection.runs, now, true);
      }
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.attempt, status: "failed", completedAt: now },
      });
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.rootNode, status: "failed", completedAt: now },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...state.preparationItem,
          status: "failed",
          title: "Workspace preparation failed",
          output: command.failure.message,
          exitCode: 1,
          completedAt: now,
          updatedAt: now,
        },
      });
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.turnItemFromProviderItem({
            driver: state.providerThread.driver,
            nativeItemId: `workspace-preparation-failure:${state.run.id}`,
          }),
          threadId: command.threadId,
          runId: state.run.id,
          nodeId: state.rootNode.id,
          providerThreadId: state.providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: yield* nextTurnItemOrdinal(projection),
          status: "failed",
          title: "Workspace preparation failed",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "error",
          failure: command.failure,
        },
      });
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: state.run.id,
        nodeId: state.rootNode.id,
        providerInstanceId: state.run.providerInstanceId,
        occurredAt: now,
        payload: { ...state.run, status: "failed", completedAt: now },
      });
    });

  const dispatchPreparedRunRetry = Effect.fn("Orchestrator.dispatchPreparedRunRetry")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "prepared-run.retry" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadProjectionForCommand(
      command,
      ["runs", "attempts", "nodes", "providerThreads", "turnItems"],
      {
        turnItemTypes: [
          "command_execution",
          "error",
          "run_interrupt_request",
          "run_interrupt_result",
        ],
        turnItemRunId: command.runId,
      },
    );
    const state = preparedRunState(command, projection);
    if (
      state === null ||
      pendingWorktreeSetup(projection.runs, projection.thread.worktreePath)?.id !== command.runId ||
      projection.thread.lineage.relationshipToParent === "subagent" ||
      state.preparationItem.status !== state.run.status
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Run ${command.runId} has no workspace preparation to retry.`,
      });
    }
    if (projection.runs.some((run) => run.id !== state.run.id && isBlockingRun(run))) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Another run is active on this thread.",
      });
    }
    const now = yield* DateTime.now;
    const emitEvent = emit(events, command);
    const scope = {
      threadId: command.threadId,
      runId: state.run.id,
      nodeId: state.rootNode.id,
      providerInstanceId: state.run.providerInstanceId,
      occurredAt: now,
    };
    // Retry reuses the run, so an earlier Stop must stop applying to it.
    for (const item of projection.turnItems) {
      if (
        item.type !== "run_interrupt_request" &&
        item.type !== "run_interrupt_result" &&
        !(item.type === "error" && item.nodeId === state.rootNode.id && item.status === "failed")
      )
        continue;
      yield* emitEvent({
        ...scope,
        type: "turn-item.updated",
        payload: { ...item, status: "cancelled", updatedAt: now },
      });
    }
    const {
      output: _output,
      exitCode: _exitCode,
      outputIndicatesFailure: _failure,
      ...preparation
    } = state.preparationItem;
    yield* emitEvent({
      ...scope,
      type: "turn-item.updated",
      payload: {
        ...preparation,
        status: "running",
        title: WORKSPACE_PREPARATION_INPUT,
        completedAt: null,
        updatedAt: now,
      },
    });
    yield* emitEvent({
      ...scope,
      type: "run-attempt.updated",
      payload: { ...state.attempt, status: "pending", completedAt: null },
    });
    yield* emitEvent({
      ...scope,
      type: "node.updated",
      payload: { ...state.rootNode, status: "pending", completedAt: null },
    });
    yield* emitEvent({
      ...scope,
      type: "run.updated",
      payload: { ...state.run, status: "preparing", completedAt: null },
    });
    yield* setWorkspaceQueueHeld(emitEvent, projection.runs, now, false);
  });

  /**
   * Ends the background work a settled thread still shows that no provider
   * process will report on: work on the provider thread whose interrupt just
   * returned (`stoppedProviderThreadId`), and work on provider threads with no
   * live session at all. Only the stopped run's work and older runs' is ended
   * (`throughRunOrdinal`); a later run's work is its own. A dead process's
   * roster goes too, as on restart.
   */
  const settleBackgroundWork = (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "turnItems" | "providerThreads" | "nodes" | "subagents"
    >;
    readonly stoppedProviderThreadId: OrchestrationV2ProviderThread["id"] | null;
    readonly throughRunOrdinal: number;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const emitEvent = emit(input.events, input.command);
      const runOrdinals = new Map(input.projection.runs.map((run) => [run.id, run.ordinal]));
      const liveness = new Map<string, boolean>();
      const hasLiveSession = (providerThreadId: OrchestrationV2ProviderThread["id"]) =>
        Effect.gen(function* () {
          const known = liveness.get(providerThreadId);
          if (known !== undefined) return known;
          const sessionId = input.projection.providerThreads.find(
            (candidate) => candidate.id === providerThreadId,
          )?.providerSessionId;
          const live =
            sessionId !== null &&
            sessionId !== undefined &&
            Option.isSome(
              yield* providerSessions
                .get(sessionId)
                .pipe(Effect.orElseSucceed(() => Option.none())),
            );
          liveness.set(providerThreadId, live);
          return live;
        });
      for (const item of pendingBackgroundTurnItems({
        turnItems: input.projection.turnItems,
        runs: input.projection.runs,
      })) {
        // An item without a run counts as the stopped run's.
        const itemRunOrdinal = item.runId === null ? undefined : runOrdinals.get(item.runId);
        if (itemRunOrdinal !== undefined && itemRunOrdinal > input.throughRunOrdinal) continue;
        const providerThreadId = item.providerThreadId ?? null;
        if (
          providerThreadId !== null &&
          providerThreadId !== input.stoppedProviderThreadId &&
          (yield* hasLiveSession(providerThreadId))
        ) {
          continue;
        }
        const run = input.projection.runs.find((candidate) => candidate.id === item.runId);
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: input.command.threadId,
          ...(item.runId === null ? {} : { runId: item.runId }),
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
          ...(run === undefined ? {} : { providerInstanceId: run.providerInstanceId }),
          occurredAt: input.now,
          payload: {
            ...item,
            status: "interrupted",
            completedAt: input.now,
            updatedAt: input.now,
          },
        });
        if (item.type !== "subagent" || item.origin !== "provider_native" || run === undefined)
          continue;
        // The adapter has stopped, so it cannot finish the linked agent or
        // its runless child transcript. Settle the same exact lifecycle rows
        // as a native terminal event, keeping independently started runs intact.
        const child =
          item.childThreadId === null
            ? undefined
            : yield* projectionStore
                .getThreadRecords(item.childThreadId, ["nodes", "turnItems"])
                .pipe(mapDispatchError(input.command));
        const cascaded = yield* RunExecutionService.cascadeTerminalizeRunOwnedSubagents({
          run,
          status: "interrupted",
          completedAt: input.now,
          allocateEventId: () =>
            idAllocator.allocate.event({
              threadId: input.command.threadId,
              commandId: input.command.commandId,
            }),
          open: {
            subagents: new Map(
              input.projection.subagents
                .filter((task) => task.id === item.subagentId && task.origin === "provider_native")
                .map((task) => [task.id, task]),
            ),
            nodes: new Map(
              [
                ...input.projection.nodes.filter(
                  (node) => node.id === item.subagentId || node.id === item.nodeId,
                ),
                ...(child?.nodes.filter((node) => node.runId === null) ?? []),
              ].map((node) => [node.id, node]),
            ),
            turnItems: new Map(),
            childTurnItems: new Map(
              (child?.turnItems.filter((childItem) => childItem.runId === null) ?? []).map(
                (childItem) => [childItem.id, childItem],
              ),
            ),
            linkedChildThreadIds: new Set(item.childThreadId === null ? [] : [item.childThreadId]),
          },
        }).pipe(mapDispatchError(input.command));
        yield* Ref.update(input.events, (events) => [...events, ...cascaded]);
      }
      for (const providerThread of input.projection.providerThreads) {
        // A live process owns its roster and reports clearing it.
        if (
          (providerThread.pendingBackgroundTasks?.length ?? 0) === 0 ||
          (yield* hasLiveSession(providerThread.id))
        ) {
          continue;
        }
        yield* emitEvent({
          type: "provider-thread.updated",
          activate: false,
          threadId: input.command.threadId,
          driver: providerThread.driver,
          providerInstanceId: providerThread.providerInstanceId,
          occurredAt: input.now,
          payload: { ...providerThread, pendingBackgroundTasks: [], updatedAt: input.now },
        });
      }
    });

  const runStopRequested = (threadId: ThreadId, runId: RunId) =>
    projectionStore
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
        turnItemStatuses: ["completed"],
        turnItemRunIds: [runId],
      })
      .pipe(Effect.map(({ turnItems }) => turnItems.length > 0));

  /**
   * Whether Stop reached a run, as its interrupt request records. Its agent can call tools
   * until the provider stops it, and a slow call can land after that, but nothing it starts
   * may outlive the Stop. A restart continuation of that run must not start either.
   */
  const stopReachedRun = (
    command: OrchestrationV2ServerCommand,
    threadId: ThreadId,
    runId: RunId,
  ) => runStopRequested(threadId, runId).pipe(mapDispatchError(command));

  // A restart can interrupt a Stop midway through the tree. An ancestor's committed
  // intent still covers each current child, even if an intermediate parent had no run.
  const wasStoppedByParent: OrchestratorV2Shape["wasStoppedByParent"] = (
    thread,
    requestedAt,
    runId,
  ) =>
    wasStoppedByAncestor(projectionStore, effectOutbox, thread, requestedAt, runId).pipe(
      Effect.mapError((cause) => new OrchestratorProjectionError({ threadId: thread.id, cause })),
    );

  /** Records Stop for a run without replacing a marker already written by its interrupt. */
  const markStoppedRun = Effect.fnUntraced(function* (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly thread: OrchestrationV2AppThread;
    readonly run: OrchestrationV2Run;
    readonly now: DateTime.Utc;
  }) {
    const { command, events, thread, run, now } = input;
    if (run.rootNodeId === null || run.providerThreadId === null) return;
    const pendingItems = (yield* Ref.get(events)).flatMap((event) =>
      event.type === "turn-item.updated" ? [event.payload] : [],
    );
    if (
      pendingItems.some((item) => item.runId === run.id && item.type === "run_interrupt_request") ||
      (yield* stopReachedRun(command, thread.id, run.id))
    ) {
      return;
    }
    yield* emit(
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: thread.id,
      runId: run.id,
      nodeId: run.rootNodeId,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: {
        id: idAllocator.derive.runSignalTurnItem({ runId: run.id, signal: "interrupt-request" }),
        threadId: thread.id,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: run.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal({ thread, turnItems: pendingItems }),
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: command.reason ?? RunExecutionService.USER_STOP_REASON,
      },
    });
  });

  interface StopState {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.stop" }
    >;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "subagents" | "turnItems"
    >;
    readonly now: DateTime.Utc;
  }

  // A Stop may dispose wakes for many past runs. Read just the owner and, for
  // a queued wake, the node and attempt that need to end with it.
  const disposeStoppedCompletionCohort = Effect.fn("Orchestrator.disposeStoppedCompletionCohort")(
    function* (input: StopState & { readonly parentRunId: RunId }) {
      const { command, projection, parentRunId, events } = input;
      const parentRun =
        projection.runs.find((run) => run.id === parentRunId) ??
        (yield* loadProjectionForCommand(command, ["runs"], { runIds: [parentRunId] })).runs[0];
      if (parentRun === undefined) return;
      const subagents = projection.subagents.filter(
        (task) => task.origin === "app_owned" && task.runId === parentRunId,
      );
      if (parentRun.delegatedCompletion === undefined && subagents.length === 0) return;
      const delivery = parentRun.delegatedCompletion?.delivery;
      const messages =
        delivery == null
          ? []
          : (yield* loadProjectionForCommand(command, ["messages"], {
              messageIds: [delivery.messageId],
              messageRoles: ["user"],
            })).messages;
      const wake = completionDeliveryRun({ runs: projection.runs, messages }, delivery);
      const cancellation =
        wake?.status === "queued"
          ? yield* loadProjectionForCommand(command, ["nodes", "attempts"], {
              nodeIds: wake.rootNodeId === null ? [] : [wake.rootNodeId],
              attemptRunIds: [wake.id],
            })
          : { nodes: [], attempts: [] };
      const base: OrchestrationV2ThreadProjection = {
        ...emptyProjection({ payload: projection.thread, occurredAt: projection.thread.updatedAt }),
        ...cancellation,
        runs: wake === undefined || wake.id === parentRunId ? [parentRun] : [parentRun, wake],
        subagents,
        messages,
      };
      const pending = (yield* Ref.get(events)).filter(
        (event) => event.threadId === command.threadId,
      );
      yield* disposeDelegatedCompletionCohort({
        ...input,
        projection: pending.reduce(applyToProjection, base),
        disposition: "stopped",
      });
    },
  );

  // An old child can lose the run binding for a follow-up. Only repair its
  // parent card when nothing in the still-owned child can finish the task.
  const cancelIdleOrphans = Effect.fn("Orchestrator.cancelIdleOrphans")(function* ({
    command,
    events,
    projection,
    now,
  }: StopState) {
    const pending = yield* Ref.get(events);
    const active = projection.subagents.flatMap((recorded) => {
      if (recorded.origin !== "app_owned" || recorded.childThreadId === null) return [];
      const updated = pending.findLast(
        (event) => event.type === "subagent.updated" && event.payload.id === recorded.id,
      );
      const task = updated?.type === "subagent.updated" ? updated.payload : recorded;
      return isOrchestrationV2WorkActive(task.status) ? [task] : [];
    });
    for (const [childId, tasks] of Map.groupBy(active, (task) => task.childThreadId)) {
      if (childId === null) continue;
      // Isolate each repair. An unreadable child cannot roll back Stop or leave half a card.
      yield* Effect.gen(function* () {
        const child = yield* projectionStore.getThreadRecords(
          childId,
          ["runs", "providerThreads", "runtimeRequests", "turnItems"],
          {
            runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
            runtimeRequestStatuses: ["pending"],
            turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
            turnItemStatuses: ["pending", "running", "waiting"],
          },
        );
        if (
          !isAppOwnedChildOf(child.thread, command.threadId) ||
          child.runs.length > 0 ||
          child.runtimeRequests.length > 0 ||
          child.turnItems.length > 0 ||
          child.providerThreads.some(
            (provider) =>
              provider.status === "active" || (provider.pendingBackgroundTasks?.length ?? 0) > 0,
          ) ||
          (yield* effectOutbox.hasPendingRestartContinuation(childId))
        )
          return;
        const repairs = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
        const write = emit(repairs, command);
        for (const task of tasks) {
          if (
            originalTaskId(child.thread) === task.id ||
            (yield* projectionStore.hasRunForDelegatedTask(childId, task.id))
          )
            continue;
          const scope = {
            threadId: task.threadId,
            nodeId: task.id,
            occurredAt: now,
            ...(task.runId === null ? {} : { runId: task.runId }),
          };
          yield* write({
            ...scope,
            type: "subagent.updated",
            driver: task.driver,
            providerInstanceId: task.providerInstanceId,
            payload: {
              ...task,
              status: "cancelled",
              completedAt: now,
              updatedAt: now,
              completionDelivery: { state: "disposed", observedByRunId: null },
            },
          });
          const node = (yield* loadProjectionForCommand(command, ["nodes"], { nodeIds: [task.id] }))
            .nodes[0];
          if (node !== undefined)
            yield* write({
              ...scope,
              type: "node.updated",
              payload: { ...node, status: "cancelled", completedAt: now },
            });
          for (const item of projection.turnItems) {
            if (item.type !== "subagent" || item.subagentId !== task.id) continue;
            yield* write({
              ...scope,
              type: "turn-item.updated",
              payload: { ...item, status: "cancelled", completedAt: now, updatedAt: now },
            });
          }
        }
        const changes = yield* Ref.get(repairs);
        if (changes.length > 0) yield* Ref.update(events, (previous) => [...previous, ...changes]);
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Stop could not repair a delegated follow-up", {
            threadId: command.threadId,
            childId,
            cause,
          }),
        ),
      );
    }
  });

  /**
   * What Stop holds besides the run it interrupts: durable queued messages wait for the
   * user, buffered provider wakes are cancelled, and the thread's pull request watches end.
   * Every wake its delegated tasks still owe is dropped, since Stop stops those tasks too.
   * `cohortRunIds` are dropped even when they owe nothing, like a plain interrupt's.
   */
  const holdStoppedThread = (input: StopState & { readonly cohortRunIds: ReadonlyArray<RunId> }) =>
    Effect.gen(function* () {
      const emitEvent = emit(input.events, input.command);
      const { thread, runs, subagents } = input.projection;
      const queuedRuns = runs.filter((run) => run.status === "queued");
      const queuedMessages =
        queuedRuns.length === 0
          ? []
          : (yield* projectionStore
              .getThreadRecords(thread.id, ["messages"], {
                messageIds: queuedRuns.map((run) => run.userMessageId),
              })
              .pipe(
                Effect.mapError(
                  (cause) => new OrchestratorProjectionError({ threadId: thread.id, cause }),
                ),
              )).messages;
      const bufferedMessageIds = new Set(
        queuedMessages.filter(isBufferedProviderNotification).map((message) => message.id),
      );
      for (const run of runs) {
        // A resumed queue can have a lower ordinal than a pending continuation source.
        // Stop must reach those sources even when interrupting the resumed run succeeds.
        if (
          run.status === "cancelled" &&
          ((yield* awaitsRestartContinuation(run).pipe(mapDispatchError(input.command))) ||
            (yield* awaitsRecoveredQuestion(thread.id, run).pipe(mapDispatchError(input.command))))
        ) {
          yield* markStoppedRun({ ...input, thread, run });
        }
        if (run.status !== "queued") continue;
        // Stop discards the provider's wake buffer, so its queued placeholders cannot resume.
        if (bufferedMessageIds.has(run.userMessageId)) {
          yield* dispatchQueuedRunCancel(
            {
              type: "queued-run.cancel",
              commandId: input.command.commandId,
              threadId: thread.id,
              runId: run.id,
            },
            input.events,
          );
          continue;
        }
        if (run.queueHeld === true) continue;
        yield* emitEvent({
          type: "run.updated",
          threadId: thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: input.now,
          payload: { ...run, queueHeld: true },
        });
      }
      let stopped =
        thread.captain?.status === undefined
          ? thread
          : { ...thread, captain: { promotedAt: thread.captain.promotedAt } };
      let recovery = thread.limitRecovery;
      const latest = latestExecutedRun(runs);
      if (latest?.status === "failed") {
        const { turnItems } = yield* projectionStore
          .getThreadRecords(thread.id, ["turnItems"], {
            turnItemTypes: ["error"],
            turnItemRunId: latest.id,
          })
          .pipe(mapDispatchError(input.command));
        const failure = latestRootProviderFailure(latest, turnItems);
        const resetAt = failure?.class === "usage_limit" ? failure.resetAt : null;
        if (
          resetAt &&
          Number.isFinite(Date.parse(resetAt)) &&
          (recovery?.runId !== latest.id || recovery.resetAt !== resetAt)
        )
          recovery = { runId: latest.id, resetAt, autoResume: false, snooze: false };
      }
      if (recovery && (recovery !== thread.limitRecovery || recovery.autoResume)) {
        stopped = {
          ...stopped,
          limitRecovery: { ...recovery, autoResume: false, requestId: input.command.commandId },
          updatedAt: input.now,
        };
      }
      if (stopped !== thread) {
        yield* emitEvent({
          type: "thread.metadata-updated",
          threadId: thread.id,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: input.now,
          payload: stopped,
        });
      }
      const pullRequests = stopped.pullRequests ?? [];
      if (pullRequests.some((link) => link.watch !== undefined)) {
        const stoppedAt = DateTime.formatIso(input.now);
        yield* emitEvent({
          type: "thread.pull-request-synced",
          threadId: thread.id,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: input.now,
          payload: {
            ...stopped,
            pullRequests: pullRequests.map((link) =>
              link.watch === undefined
                ? link
                : withPullRequestWatch({ ...link, watch: { ...link.watch, stoppedAt } }, undefined),
            ),
          },
        });
      }
      const cohortRunIds = new Set(input.cohortRunIds);
      for (const run of runs) {
        if (run.delegatedCompletion?.delivery != null) cohortRunIds.add(run.id);
      }
      for (const task of subagents) {
        const delivery = task.completionDelivery?.state;
        if (
          task.origin === "app_owned" &&
          delivery !== "acknowledged" &&
          delivery !== "delivered" &&
          delivery !== "disposed"
        ) {
          if (task.runId !== null) {
            cohortRunIds.add(task.runId);
            continue;
          }
          // A thread moved to a captain before its first run is in no run's cohort.
          yield* emitEvent({
            type: "subagent.updated",
            threadId: thread.id,
            nodeId: task.id,
            occurredAt: input.now,
            payload: {
              ...task,
              completionDelivery: { state: "disposed", observedByRunId: null },
              updatedAt: input.now,
            },
          });
        }
      }
      // Each disposal reads the events the ones before it wrote.
      for (const parentRunId of cohortRunIds) {
        yield* disposeStoppedCompletionCohort({ ...input, parentRunId });
      }
      yield* cancelIdleOrphans(input);
    });

  const runInterruptReason = Effect.fnUntraced(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    runId: RunId,
  ) {
    const isRequest = (
      item: OrchestrationV2TurnItem,
    ): item is Extract<OrchestrationV2TurnItem, { readonly type: "run_interrupt_request" }> =>
      item.runId === runId && item.type === "run_interrupt_request" && item.status !== "cancelled";
    const pending = (yield* Ref.get(events))
      .flatMap((event) => (event.type === "turn-item.updated" ? [event.payload] : []))
      .findLast(isRequest);
    if (pending !== undefined) return pending.message;
    const { turnItems } = yield* projectionStore
      .getThreadRecords(command.threadId, ["turnItems"], {
        turnItemTypes: ["run_interrupt_request"],
        turnItemRunIds: [runId],
      })
      .pipe(mapDispatchError(command));
    return turnItems.find(isRequest)?.message;
  });

  // A successful Stop may have no terminal event to ingest: the session or
  // native turn already died, or its final write failed when storage filled.
  const settleInterruptedRun = (input: {
    readonly command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "run.interrupt" | "thread.background-work.settle" }
    >;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      | "runs"
      | "attempts"
      | "nodes"
      | "subagents"
      | "runtimeRequests"
      | "messages"
      | "turnItems"
      | "providerThreads"
    >;
    readonly providerTurn: OrchestrationV2ProviderTurn;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
    readonly now: DateTime.Utc;
  }) =>
    Effect.gen(function* () {
      const attempt = input.projection.attempts.find(
        (candidate) => candidate.id === input.providerTurn.runAttemptId,
      );
      const run = input.projection.runs.find((candidate) => candidate.id === attempt?.runId);
      const rootNode = input.projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
      if (
        attempt === undefined ||
        run === undefined ||
        rootNode === undefined ||
        run.activeAttemptId !== attempt.id ||
        run.status !== "running" ||
        attempt.status !== "running"
      )
        return;
      const emitEvent = emit(input.events, input.command);
      const base = {
        threadId: input.command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: input.now,
      };
      if (input.providerTurn.status === "running") {
        yield* emitEvent({
          ...base,
          type: "provider-turn.updated",
          payload: {
            ...input.providerTurn,
            status: "interrupted",
            completedAt: input.now,
          },
        });
      }
      yield* emitEvent({
        ...base,
        type: "run-attempt.updated",
        payload: {
          ...attempt,
          status: "interrupted",
          completedAt: input.now,
        },
      });
      const providerThread = input.projection.providerThreads.find(
        (candidate) => candidate.id === input.providerTurn.providerThreadId,
      );
      if (providerThread?.status === "active" && providerThread.lastRunOrdinal === run.ordinal) {
        yield* emitEvent({
          ...base,
          type: "provider-thread.updated",
          payload: { ...providerThread, status: "idle", updatedAt: input.now },
        });
      }
      for (const message of input.projection.messages) {
        if (message.runId !== run.id || !message.streaming) continue;
        yield* emitEvent({
          ...base,
          ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
          type: "message.updated",
          payload: { ...message, streaming: false, updatedAt: input.now },
        });
      }
      const delegatedNodeIds = new Set(
        input.projection.subagents
          .filter((subagent) => subagent.origin === "app_owned")
          .map((subagent) => subagent.id),
      );
      const cascaded = yield* RunExecutionService.cascadeTerminalizeRunOwnedSubagents({
        run,
        status: "interrupted",
        completedAt: input.now,
        allocateEventId: () =>
          idAllocator.allocate.event({
            threadId: input.command.threadId,
            commandId: input.command.commandId,
          }),
        open: {
          subagents: new Map(
            input.projection.subagents
              .filter((task) => task.runId === run.id && task.origin !== "app_owned")
              .map((task) => [task.id, task]),
          ),
          nodes: new Map(
            input.projection.nodes
              .filter((node) => node.runId === run.id && !delegatedNodeIds.has(node.id))
              .map((node) => [node.id, node]),
          ),
          turnItems: new Map(),
          childTurnItems: new Map(
            input.projection.turnItems
              .filter(
                (item) =>
                  item.runId === run.id &&
                  (item.type === "assistant_message" || item.type === "reasoning"),
              )
              .map((item) => [item.id, item]),
          ),
          linkedChildThreadIds: new Set([run.threadId]),
        },
      }).pipe(mapDispatchError(input.command));
      yield* Ref.update(input.events, (events) => [...events, ...cascaded]);
      for (const request of input.projection.runtimeRequests) {
        if (
          request.status !== "pending" ||
          !input.projection.nodes.some(
            (node) => node.id === request.nodeId && node.runId === run.id,
          )
        )
          continue;
        yield* emitEvent({
          ...base,
          nodeId: request.nodeId,
          type: "runtime-request.updated",
          payload: {
            ...request,
            status: "cancelled",
            resolvedAt: input.now,
            responseCapability: { type: "not_resumable", reason: "The run was interrupted." },
          },
        });
      }
      if (providerThread !== undefined) {
        yield* emitEvent({
          ...base,
          type: "turn-item.updated",
          payload: RunExecutionService.makeInterruptResultTurnItem({
            idAllocator,
            run,
            rootNode,
            providerThread,
            reason: yield* runInterruptReason(input.command, input.events, run.id),
            completedAt: input.now,
          }),
        });
      }
      const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } = run;
      yield* emitEvent({
        ...base,
        type: "run.updated",
        payload: {
          ...runWithoutDelegatedCompletion,
          status: "interrupted",
          completedAt: input.now,
        },
      });
      const scopeId = rootNode.checkpointScopeId;
      if (scopeId !== null) {
        yield* Ref.update(input.effects, (effects) => [
          ...effects,
          {
            id: `effect:checkpoint.capture:${run.id}`,
            commandId: CommandId.make(`command:effect:checkpoint.capture:${run.id}`),
            threadId: input.command.threadId,
            request: {
              type: "checkpoint.capture",
              runId: run.id,
              scopeId,
            },
          } satisfies PendingOrchestrationEffectV2,
        ]);
      }
    });

  const dispatchBackgroundWorkSettle = (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "thread.background-work.settle" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const [projection, stopped] = yield* Effect.all([
        projectionStore.getThreadRecords(
          command.threadId,
          [
            "runs",
            "attempts",
            "nodes",
            "subagents",
            "runtimeRequests",
            "turnItems",
            "providerThreads",
          ],
          {
            turnItemTypes: [
              "command_execution",
              "dynamic_tool",
              "subagent",
              "assistant_message",
              "reasoning",
            ],
            turnItemStatuses: ["pending", "running", "waiting"],
          },
        ),
        projectionStore.getProviderControlContext(command.threadId, {
          providerThreadId: command.providerThreadId,
          providerTurnId: command.providerTurnId,
        }),
      ]).pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
      const stoppedRunId = projection.attempts.find(
        (attempt) => attempt.id === stopped.providerTurn?.runAttemptId,
      )?.runId;
      const stoppedRun = projection.runs.find((run) => run.id === stoppedRunId);
      if (
        stoppedRun === undefined ||
        (["preparing", "starting", "running"].includes(stoppedRun.status) &&
          stoppedRun.activeAttemptId !== stopped.providerTurn?.runAttemptId)
      )
        return;
      const now = yield* DateTime.now;
      if (stopped.providerTurn !== undefined && stoppedRun.status === "running") {
        const output = yield* projectionStore
          .getThreadRecords(command.threadId, ["messages"], {
            messageRunIds: [stoppedRun.id],
            messageRoles: ["assistant"],
          })
          .pipe(mapDispatchError(command));
        yield* settleInterruptedRun({
          command,
          projection: { ...projection, messages: output.messages },
          providerTurn: stopped.providerTurn,
          events,
          effects,
          now,
        });
      }
      // Only the stopped owning attempt may be repaired; newer work keeps its lifecycle.
      if (
        projection.runs.some(
          (run) =>
            run.id !== stoppedRun.id &&
            (run.status === "preparing" || run.status === "starting" || run.status === "running"),
        )
      )
        return;
      yield* settleBackgroundWork({
        command,
        events,
        projection,
        stoppedProviderThreadId: command.providerThreadId,
        throughRunOrdinal: stoppedRun.ordinal,
        now,
      });
    });

  const dispatchRunInterrupt = (
    command: Extract<OrchestrationV2Command, { readonly type: "run.interrupt" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      // Open work can belong to an earlier provider or run than the one Stop targets.
      const { turnItems } = yield* loadProjectionForCommand(command, ["turnItems"], {
        turnItemTypes: [
          "command_execution",
          "dynamic_tool",
          "subagent",
          "assistant_message",
          "reasoning",
        ],
        turnItemStatuses: ["pending", "running", "waiting"],
      });
      const records = yield* loadProjectionForCommand(
        command,
        [
          "runs",
          "nodes",
          "providerThreads",
          "providerTurns",
          "messages",
          "attempts",
          "subagents",
          "runtimeRequests",
        ],
        {
          stopRunIds: [
            command.runId,
            ...turnItems.flatMap((item) => (item.runId === null ? [] : [item.runId])),
          ],
          omitSettledSubagents: true,
          providerTurnIds: turnItems.flatMap((item) =>
            item.providerTurnId === null ? [] : [item.providerTurnId],
          ),
          messageRunIds: [command.runId],
          runtimeRequestStatuses: ["pending"],
        },
      );
      const projection = { ...records, turnItems };
      const run = projection.runs.find((candidate) => candidate.id === command.runId);
      const rootNode =
        run?.rootNodeId === null
          ? undefined
          : projection.nodes.find((candidate) => candidate.id === run?.rootNodeId);
      const providerThread =
        run?.providerThreadId === null
          ? undefined
          : projection.providerThreads.find((candidate) => candidate.id === run?.providerThreadId);
      if (run === undefined || rootNode === undefined || providerThread === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not interruptible.`,
        });
      }
      const latestRun = projection.runs.findLast((candidate) => candidate.status !== "queued");
      // A provider turn can still say running after the app has moved on. Such a stale
      // Stop must not hold the new queue, end its watches or stop its delegated work.
      if (
        command.holdQueue === true &&
        run !== (executingStopTarget(projection.runs) ?? latestRun)
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is no longer current.`,
        });
      }
      const hasBackgroundWork =
        run.id === latestRun?.id &&
        derivePendingBackgroundWork({
          latestRun: run,
          providerThreads: projection.providerThreads,
          turnItems: projection.turnItems,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          runs: projection.runs,
        }).length > 0;
      const { providerTurns } = yield* loadProjectionForCommand(command, ["providerTurns"], {
        providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
      });
      // A failed provider start has no turn. Its background work still belongs to
      // the provider thread, so interrupt that thread's last accepted turn.
      const providerTurn =
        providerTurns.findLast(
          (candidate) =>
            run.status === "running" || candidate.status === "running" || hasBackgroundWork,
        ) ??
        (hasBackgroundWork
          ? (yield* loadProjectionForCommand(command, ["providerTurns"], {
              providerTurnThreadIds: [providerThread.id],
              latestProviderTurnOnly: true,
            })).providerTurns[0]
          : undefined);
      const now = yield* DateTime.now;
      const completionMessage = projection.messages.find(
        (candidate) => candidate.id === run.userMessageId,
      );
      const completionCohortRunId = completionMessage?.delegatedCompletion?.parentRunId ?? run.id;
      // Stop holds the rest of the thread too. A plain interrupt only drops the wakes owed by
      // this run's delegated tasks, or on a wake run, by the cohort that woke it.
      const stopRemainingWork = () =>
        command.holdQueue === true
          ? holdStoppedThread({
              command,
              events,
              projection,
              cohortRunIds: [completionCohortRunId],
              now,
            })
          : Effect.gen(function* () {
              yield* disposeStoppedCompletionCohort({
                command,
                events,
                projection,
                parentRunId: completionCohortRunId,
                now,
              });
            });

      yield* dismissPendingSecretRequests({ command, events, run, now });
      const emitEvent = emit(events, command);
      const interruptRequestItem: OrchestrationV2TurnItem = {
        id: idAllocator.derive.runSignalTurnItem({
          runId: run.id,
          signal: "interrupt-request",
        }),
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerThreadId: providerThread.id,
        providerTurnId: providerTurn?.id ?? null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinal(projection),
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: command.reason ?? RunExecutionService.USER_STOP_REASON,
      };

      // Background work can outlive a provider switch, such as a Codex dev
      // server left running when the thread moved to Claude. Stop also reaches
      // each other live provider thread that owns pending work; that
      // interrupt's settle follow-up ends what its provider leaves behind.
      // Work on a dead session is settled with this run's below.
      const otherProviderInterrupts: Array<PendingOrchestrationEffectV2> = [];
      if (hasBackgroundWork || command.holdQueue === true) {
        const runOrdinals = new Map(
          projection.runs.map((candidate) => [candidate.id, candidate.ordinal]),
        );
        const runOrdinalOf = (item: (typeof projection.turnItems)[number]) =>
          item.runId === null ? -1 : (runOrdinals.get(item.runId) ?? -1);
        // Each provider thread is interrupted at its latest pending work: that
        // turn's run bounds the settle follow-up, which must cover all of the
        // thread's work. The target comes from the item's provider turn, since
        // a native subagent item names its own provider thread but its
        // parent's turn; interrupting the parent's turn reaches the subagent.
        const latestTurnByProviderThread = new Map<
          OrchestrationV2ProviderThread["id"],
          { readonly turn: (typeof projection.providerTurns)[number]; readonly runOrdinal: number }
        >();
        for (const item of pendingBackgroundTurnItems({
          turnItems: projection.turnItems,
          runs: projection.runs,
        })) {
          const turn = projection.providerTurns.find(
            (candidate) => candidate.id === item.providerTurnId,
          );
          if (turn === undefined || turn.providerThreadId === providerThread.id) continue;
          const runOrdinal = runOrdinalOf(item);
          const latest = latestTurnByProviderThread.get(turn.providerThreadId);
          if (latest === undefined || runOrdinal > latest.runOrdinal) {
            latestTurnByProviderThread.set(turn.providerThreadId, { turn, runOrdinal });
          }
        }
        for (const { turn } of latestTurnByProviderThread.values()) {
          const owner = projection.providerThreads.find(
            (candidate) => candidate.id === turn.providerThreadId,
          );
          if (owner === undefined || owner.providerSessionId === null) continue;
          const ownerSession = yield* providerSessions
            .get(owner.providerSessionId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isNone(ownerSession)) continue;
          otherProviderInterrupts.push({
            id: `effect:${command.commandId}:provider-turn.interrupt:${turn.id}`,
            commandId: command.commandId,
            threadId: command.threadId,
            request: {
              type: "provider-turn.interrupt",
              providerSessionId: owner.providerSessionId,
              providerThreadId: owner.id,
              providerTurnId: turn.id,
            },
          });
        }
      }

      if (
        providerTurn === undefined &&
        (run.status === "preparing" || run.status === "starting" || run.status === "running")
      ) {
        const attempt = projection.attempts.find(
          (candidate) => candidate.id === run.activeAttemptId,
        );
        if (attempt === undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Run ${command.runId} has no active attempt to interrupt.`,
          });
        }
        const interruptResultItem: OrchestrationV2TurnItem = {
          id: idAllocator.derive.runSignalTurnItem({
            runId: run.id,
            signal: "interrupt-result",
          }),
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerThreadId: providerThread.id,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: interruptRequestItem.id,
          ordinal: interruptRequestItem.ordinal + 1,
          status: "interrupted",
          title: "Interrupted",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "run_interrupt_result",
          message: interruptRequestItem.message,
        };
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: interruptRequestItem,
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: interruptResultItem,
        });
        const preparationItem = projection.turnItems.find(
          (
            candidate,
          ): candidate is Extract<
            OrchestrationV2TurnItem,
            { readonly type: "command_execution" }
          > =>
            candidate.runId === run.id &&
            candidate.type === "command_execution" &&
            candidate.input === WORKSPACE_PREPARATION_INPUT &&
            candidate.status === "running",
        );
        if (preparationItem !== undefined) {
          if (
            command.holdQueue !== true &&
            run.workspacePreparation?.type === "worktree" &&
            projection.thread.worktreePath === null
          ) {
            yield* setWorkspaceQueueHeld(emitEvent, projection.runs, now, true);
          }
          yield* emitEvent({
            type: "turn-item.updated",
            threadId: command.threadId,
            runId: run.id,
            nodeId: rootNode.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              ...preparationItem,
              status: "interrupted",
              title: "Workspace preparation interrupted",
              output: command.reason ?? "Interrupted before provider start",
              completedAt: now,
              updatedAt: now,
            },
          });
        }
        yield* emitEvent({
          type: "run-attempt.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...attempt, status: "interrupted", completedAt: now },
        });
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...rootNode, status: "interrupted", completedAt: now },
        });
        yield* emitEvent({
          type: "run.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, status: "interrupted", completedAt: now },
        });
        yield* stopRemainingWork();
        yield* Ref.update(effects, (existing) => [...existing, ...otherProviderInterrupts]);
        return {
          effectTypes: ["provider-turn.start", "provider-turn.restart"],
          reason: `Run ${run.id} was interrupted before its provider turn started.`,
        } satisfies {
          readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
          readonly reason: string;
        };
      }

      if (providerTurn === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Run ${command.runId} is not interruptible.`,
        });
      }
      const sessionOption =
        providerThread.providerSessionId === null
          ? Option.none()
          : yield* providerSessions.get(providerThread.providerSessionId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestratorProviderAdapterError({
                    commandId: command.commandId,
                    providerInstanceId: run.providerInstanceId,
                    cause,
                  }),
              ),
            );
      if (Option.isNone(sessionOption)) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          runId: run.id,
          nodeId: rootNode.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: interruptRequestItem,
        });
        yield* stopRemainingWork();
        yield* settleInterruptedRun({ command, projection, providerTurn, events, effects, now });
        yield* settleBackgroundWork({
          command,
          events,
          projection,
          stoppedProviderThreadId: providerThread.id,
          throughRunOrdinal: run.ordinal,
          now,
        });
        yield* Ref.update(effects, (existing) => [...existing, ...otherProviderInterrupts]);
        return undefined;
      }
      if (providerThread.providerSessionId === null) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider thread ${providerThread.id} has no active provider session.`,
        });
      }
      const providerSessionId = providerThread.providerSessionId;
      yield* enforceCommandPolicy(command)(
        commandPolicy.ensureInterrupt({
          commandId: command.commandId,
          threadId: command.threadId,
          providerInstanceId: run.providerInstanceId,
          capabilities: sessionOption.value.providerSession.capabilities,
        }),
      );

      // Open interrupt edge cases are tracked in https://github.com/pingdotgg/t3code/issues/15013.
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: rootNode.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: interruptRequestItem,
      });
      yield* stopRemainingWork();
      yield* Ref.update(effects, (existing) => [
        ...existing,
        ...otherProviderInterrupts,
        {
          id: `effect:${command.commandId}:provider-turn.interrupt:${providerTurn.id}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-turn.interrupt",
            providerSessionId,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
      return undefined;
    });

  /**
   * Stop for a thread whatever it is doing, the way the Stop button stops the run it
   * shows: the running turn (or one whose background work is still pending) is interrupted,
   * and the rest of the thread is held. A turn that cannot be interrupted still leaves the
   * thread held. Delegated tasks under the thread are stopped by the sender.
   */
  // task_cancel runs under both the parent and child locks. The marker,
  // interrupt, cancelled queue entries, and wake disposal share one receipt.
  // A user Stop has no task ownership and keeps its queue intact.
  const cancelOwnedTask = Effect.fn("orchestrationV2.cancelOwnedTask")(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const owner = command.cancelTask;
    if (owner === undefined) return;
    const child = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "messages", "subagents", "providerThreads"], {
        messageRoles: ["user"],
      })
      .pipe(mapDispatchError(command));
    const parentMessageIds = new Set(
      child.messages
        .filter((message) => message.senderThreadId === owner.parentThreadId)
        .map((message) => message.id),
    );
    const original = originalTaskId(child.thread) === owner.taskId;
    const tagged = delegatedTaskRuns(child, owner.taskId);
    const selected =
      tagged.length > 0
        ? delegatedTaskResultRun(tagged, [])
        : original
          ? (child.runs.findLast(isBlockingRun) ??
            delegatedTaskProgress(child, { unsettled: true }).resultRun ??
            child.runs[0])
          : undefined;
    for (const run of child.runs) {
      if (
        run.status !== "queued" ||
        (run.delegatedTaskId !== owner.taskId &&
          !parentMessageIds.has(run.userMessageId) &&
          !(
            original &&
            (run.ordinal === 1 ||
              (run.delegatedTaskId === undefined && run.userMessageId.startsWith("async-answer:")))
          ))
      )
        continue;
      yield* dispatchQueuedRunCancel(
        {
          type: "queued-run.cancel",
          commandId: command.commandId,
          threadId: command.threadId,
          runId: run.id,
        },
        events,
      );
    }
    return yield* dispatchDelegatedTaskCompletionDeliveryResolution(
      {
        type: "delegated_task.completion-delivery.dispose",
        commandId: command.commandId,
        parentThreadId: owner.parentThreadId,
        taskId: owner.taskId,
      },
      events,
      { childThreadId: command.threadId, runId: selected?.id ?? null },
    );
  });

  const dispatchThreadStop = (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.stop" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) =>
    Effect.gen(function* () {
      const { turnItems } = yield* loadProjectionForCommand(command, ["turnItems"], {
        turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
        turnItemStatuses: ["pending", "running", "waiting"],
      });
      const records = yield* loadProjectionForCommand(
        command,
        ["runs", "providerThreads", "subagents"],
        {
          stopRunIds: turnItems.flatMap((item) => (item.runId === null ? [] : [item.runId])),
          omitSettledSubagents: true,
        },
      );
      const projection = { ...records, turnItems };
      if (projection.thread.deletedAt !== null) return undefined;
      const parentId = command.expectedParentThreadId ?? command.cancelTask?.parentThreadId;
      if (parentId !== undefined && !isAppOwnedChildOf(projection.thread, parentId)) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The calling thread no longer owns this task.",
        });
      }
      // A thread's effects run in order, so queue the walk after its own interrupt.
      const stopDelegatedTasks =
        command.stopDelegatedTasks === false ||
        (yield* projectionStore
          .listAppOwnedChildThreadIds(command.threadId)
          .pipe(mapDispatchError(command))).length === 0
          ? Effect.void
          : Ref.update(effects, (existing) => [...existing, delegatedTasksStopEffect(command)]);
      // Queued messages never started and cannot own background work.
      const latestRun = projection.runs.findLast((run) => run.status !== "queued");
      const target =
        executingStopTarget(projection.runs) ??
        (derivePendingBackgroundWork({
          latestRun,
          providerThreads: projection.providerThreads,
          turnItems: projection.turnItems,
          activeProviderThreadId: projection.thread.activeProviderThreadId,
          runs: projection.runs,
        }).length > 0
          ? latestRun
          : undefined);
      if (target !== undefined) {
        const interruptEvents = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
        const interruptEffects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
        const interrupted = yield* Effect.exit(
          dispatchRunInterrupt(
            {
              type: "run.interrupt",
              commandId: command.commandId,
              threadId: command.threadId,
              runId: target.id,
              holdQueue: true,
              ...(command.reason === undefined ? {} : { reason: command.reason }),
            },
            interruptEvents,
            interruptEffects,
          ),
        );
        // A failed interrupt may have written part of its events, so they are kept apart.
        if (Exit.isSuccess(interrupted)) {
          const written = yield* Ref.get(interruptEvents);
          const enqueued = yield* Ref.get(interruptEffects);
          yield* Ref.update(events, (existing) => [...existing, ...written]);
          yield* Ref.update(effects, (existing) => [...existing, ...enqueued]);
          yield* stopDelegatedTasks;
          return interrupted.value;
        }
        yield* Effect.logWarning("thread.stop could not interrupt the running turn", {
          threadId: command.threadId,
          runId: target.id,
          cause: interrupted.cause,
        });
      }
      const now = yield* DateTime.now;
      // Record that Stop reached the turn it could not interrupt and the thread's last executed
      // run, so a late tool call from their agent starts nothing.
      const executed = latestExecutedRun(projection.runs);
      const reached = new Map<RunId, OrchestrationV2Run>();
      if (target !== undefined) reached.set(target.id, target);
      if (executed !== null && !hasLiveRun({ runs: [executed] }))
        reached.set(executed.id, executed);
      for (const run of reached.values()) {
        yield* dismissPendingSecretRequests({ command, events, run, now });
        yield* markStoppedRun({ command, events, thread: projection.thread, run, now });
      }
      yield* holdStoppedThread({ command, events, projection, cohortRunIds: [], now });
      yield* stopDelegatedTasks;
      return undefined;
    });

  /**
   * Records a provider rollback that failed after every retry, so clients
   * waiting on it stop and show the reason. A newer rollback clears it, and a
   * late failure from a rollback it superseded is rejected.
   */
  const dispatchCheckpointRollbackFail = (
    command: Extract<OrchestrationV2InternalCommand, { readonly type: "checkpoint.rollback.fail" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) =>
    Effect.gen(function* () {
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapDispatchError(command));
      if (thread.deletedAt !== null) return;
      if (thread.rollbackRequestId !== command.requestId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Rollback ${command.requestId} is no longer the thread's current rollback.`,
        });
      }
      const now = yield* DateTime.now;
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: {
          ...thread,
          rollbackFailure: { requestId: command.requestId, message: command.message },
          updatedAt: now,
        },
      });
    });

  /**
   * Parent thread of an app-owned delegated child, or undefined when the
   * thread is not one. Thread lineage and fork origin are immutable, so this
   * is safe to read without holding either thread's dispatch lock.
   */
  const appOwnedSubagentParentThreadId = (childThreadId: ThreadId) =>
    Effect.gen(function* () {
      const childThread = yield* projectionStore.getThread(childThreadId);
      const lineage = childThread.lineage;
      return lineage.relationshipToParent === "subagent" &&
        lineage.parentThreadId !== null &&
        (childThread.takenOver != null || childThread.forkedFrom?.type === "node")
        ? lineage.parentThreadId
        : undefined;
    });

  /**
   * A run with a pending restart continuation has no outcome yet: restart
   * reconciliation cancelled it mid-turn, or cancelled the background work a
   * settled turn was waiting on. The continuation's own run settles it, or
   * RestartContinuation recovers the thread when it declines to continue.
   */
  const awaitsRestartContinuation = (run: OrchestrationV2Run) =>
    effectOutbox
      .get(`effect:restart-continuation:${run.id}`)
      .pipe(
        Effect.map(
          Option.exists((effect) => effect.status === "pending" || effect.status === "running"),
        ),
      );

  const runInterruptWaiters = new Map<RunId, Set<Deferred.Deferred<void>>>();
  const signalRunInterrupt = (runId: RunId) =>
    Effect.suspend(() => {
      const waiters = runInterruptWaiters.get(runId);
      if (waiters === undefined) return Effect.void;
      runInterruptWaiters.delete(runId);
      return Effect.forEach(waiters, (waiter) => Deferred.succeed(waiter, undefined), {
        discard: true,
      });
    });

  const awaitsRecoveredQuestion = Effect.fnUntraced(function* (
    childThreadId: ThreadId,
    resultRun: OrchestrationV2Run,
    taskCancelled = false,
    pendingRuntimeRequests?: ReadonlyArray<OrchestrationV2RuntimeRequest>,
  ) {
    if (taskCancelled || resultRun.status !== "cancelled") return false;
    const runtimeRequests =
      pendingRuntimeRequests ??
      (yield* projectionStore.getThreadRecords(childThreadId, ["runtimeRequests"], {
        runtimeRequestStatuses: ["pending"],
      })).runtimeRequests;
    const questionNodeIds = runtimeRequests.flatMap((request) =>
      request.status === "pending" &&
      request.kind === "user_input" &&
      request.responseCapability.type === "message"
        ? [request.nodeId]
        : [],
    );
    if (questionNodeIds.length === 0) return false;
    if (yield* runStopRequested(childThreadId, resultRun.id)) return false;
    const { nodes } = yield* projectionStore.getThreadRecords(childThreadId, ["nodes"], {
      nodeIds: questionNodeIds,
    });
    return nodes.some((node) => node.runId === resultRun.id);
  });

  /**
   * A delegated child's result is held while its result run, or a run after it
   * that a second restart cut before it started, still has a continuation pending.
   */
  const childAwaitsFollowUp = (
    child: Pick<DelegatedChildControls, "thread" | "turnItems">,
    runs: ReadonlyArray<OrchestrationV2Run>,
    resultRun: OrchestrationV2Run,
    settledContinuationOf?: RunId,
    cancelled = false,
  ) =>
    Effect.gen(function* () {
      // A terminal event can arrive before the unread steer has become a follow-up run.
      if (child.turnItems.some((item) => item.runId === resultRun.id && isUnreadSteer(item)))
        return true;
      // A worker waiting on its PR reports the result of the wake, not the interim hand-off.
      if (
        !cancelled &&
        resultRun.status === "completed" &&
        child.thread.lineage.relationshipToParent === "subagent" &&
        awaitsPullRequest(child.thread.pullRequests)
      )
        return true;
      if (yield* awaitsRecoveredQuestion(resultRun.threadId, resultRun, cancelled)) return true;
      for (const run of runs) {
        if (
          run.id !== settledContinuationOf &&
          (run.id === resultRun.id || runRanAfter(run, resultRun)) &&
          (yield* awaitsRestartContinuation(run))
        )
          return true;
      }
      return false;
    });

  const planDelegatedCompletionDelivery = Effect.fn(
    "orchestrationV2.planDelegatedCompletionDelivery",
  )(function* (input: {
    readonly parentProjection: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "messages" | "runs" | "subagents"
    >;
    readonly parentRun: OrchestrationV2Run | undefined;
    readonly task: OrchestrationV2Subagent;
    readonly updatedTask: OrchestrationV2Subagent;
    readonly now: DateTime.Utc;
  }) {
    const taskDelivery = input.updatedTask.completionDelivery;
    // delivered ownership has already settled through a completed wake run.
    // A later wake-policy upgrade must not re-claim the task or offer again.
    if (
      taskDelivery?.state === "acknowledged" ||
      taskDelivery?.state === "delivered" ||
      taskDelivery?.state === "disposed"
    ) {
      return {
        task: input.updatedTask,
        parentRun: undefined,
        message: undefined,
        offer: false,
      };
    }
    const cohort = input.parentRun?.delegatedCompletion;
    if (
      input.parentRun === undefined ||
      input.parentProjection.thread.archivedAt !== null ||
      input.parentProjection.thread.deletedAt !== null ||
      (cohort !== undefined && cohort.disposition !== "open")
    ) {
      return {
        task: {
          ...input.updatedTask,
          completionDelivery: {
            state: "disposed" as const,
            observedByRunId: null,
          },
        },
        parentRun: undefined,
        message: undefined,
        offer: false,
      };
    }
    if (
      (input.task.completionWake ?? "settled_only") === "settled_only" &&
      hasLiveRun({ runs: [input.parentRun] })
    ) {
      return {
        task: input.updatedTask,
        parentRun: undefined,
        message: undefined,
        offer: false,
      };
    }

    const delivery = cohort?.delivery ?? null;
    const deliveryRun = completionDeliveryRun(input.parentProjection, delivery);
    if (delivery !== null) {
      if (deliveryRun?.status === "queued" && deliveryRun.userMessageId === delivery?.messageId) {
        const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
        const message = completionDeliveryMessage(input.parentProjection, delivery);
        const nextCohort = {
          ...cohort!,
          delivery: {
            ...delivery,
            taskIds,
          },
        };
        return {
          task: {
            ...input.updatedTask,
            completionDelivery: {
              state: "claimed" as const,
              observedByRunId: null,
            },
          },
          parentRun: {
            ...input.parentRun,
            delegatedCompletion: nextCohort,
          },
          message:
            message === undefined
              ? undefined
              : {
                  ...message,
                  text: delegatedCompletionWakeDetail(
                    taskIds,
                    input.parentProjection.subagents.map((task) =>
                      task.id === input.updatedTask.id ? input.updatedTask : task,
                    ),
                  ),
                  delegatedCompletion: {
                    parentRunId: input.parentRun.id,
                    generation: delivery.generation,
                    taskIds,
                  },
                  updatedAt: input.now,
                },
          offer: false,
        };
      }
      if (deliveryRun !== undefined && isBlockingRun(deliveryRun)) {
        return {
          task: {
            ...input.updatedTask,
            completionDelivery: {
              state: "pending" as const,
              observedByRunId: null,
            },
          },
          parentRun: undefined,
          message: undefined,
          offer: false,
        };
      }
      if (deliveryRun !== undefined) {
        // The terminal-run listener owns reconciliation of a completed wake.
        // A sibling that wins the parent lock first remains pending for the
        // successor that listener reserves, rather than creating a competing
        // delivery.
        return {
          task: {
            ...input.updatedTask,
            completionDelivery: {
              state: "pending" as const,
              observedByRunId: null,
            },
          },
          parentRun: undefined,
          message: undefined,
          offer: false,
        };
      }
      const taskIds = Array.from(new Set([...delivery.taskIds, input.task.id]));
      const nextCohort = {
        ...cohort!,
        delivery: {
          ...delivery,
          taskIds,
        },
      };
      return {
        task: {
          ...input.updatedTask,
          completionDelivery: {
            state: "claimed" as const,
            observedByRunId: null,
          },
        },
        parentRun: {
          ...input.parentRun,
          delegatedCompletion: nextCohort,
        },
        message: undefined,
        offer: true,
      };
    }

    const generation = cohort?.nextGeneration ?? 1;
    const messageId = yield* mapDelegatedCompletionError(
      idAllocator.allocate.message({
        threadId: input.parentRun.threadId,
        ordinal:
          (yield* mapDelegatedCompletionError(
            projectionStore.getMessageCount(input.parentRun.threadId),
          )) + 1,
      }),
    );
    const nextCohort = {
      ...cohort,
      disposition: "open" as const,
      nextGeneration: generation + 1,
      delivery: {
        generation,
        messageId,
        taskIds: [input.task.id],
      },
    };
    return {
      task: {
        ...input.updatedTask,
        completionDelivery: {
          state: "claimed" as const,
          observedByRunId: null,
        },
      },
      parentRun: {
        ...input.parentRun,
        delegatedCompletion: nextCohort,
      },
      message: undefined,
      offer: true,
    };
  });

  const readAllDelegatedChildControls = (childThreadId: ThreadId) =>
    projectionStore.getThreadRecords(
      childThreadId,
      [
        "runs",
        "messages",
        "subagents",
        "providerThreads",
        "turnItems",
        "attempts",
        "providerTurns",
      ],
      {
        messageRoles: ["user"],
        delegatedTaskMessagesOnly: true,
        turnItemTypes: ["user_message", "notification"],
        turnItemStatuses: ["pending"],
        omitSettledSubagents: true,
      },
    );

  const readDelegatedChildControls = Effect.fn("Orchestrator.readDelegatedChildControls")(
    function* (
      childThreadId: ThreadId,
      taskIds: ReadonlyArray<NodeId>,
      options?: Parameters<typeof delegatedTaskProgress>[1],
    ) {
      // Progress tells a held wake from a held message the user wrote by the run's message.
      const withHeldMessages = Effect.fn("Orchestrator.readHeldRunMessages")(function* <
        A extends Omit<DelegatedChildControls, "runsFloor">,
      >(source: A) {
        // A deleted task's nested work can no longer finish. Its parent still needs the result.
        const read =
          source.thread.deletedAt === null
            ? source
            : { ...source, subagents: [], providerThreads: [] };
        const heldRunIds = read.runs.flatMap((run) =>
          run.status === "queued" && run.queueHeld === true ? [run.id] : [],
        );
        if (heldRunIds.length === 0) return read;
        const { messages } = yield* projectionStore.getThreadRecords(childThreadId, ["messages"], {
          messageRoles: ["user"],
          messageRunIds: heldRunIds,
        });
        return { ...read, messages: [...read.messages, ...messages] };
      });
      const controls: DelegatedChildControls = yield* withHeldMessages(
        yield* projectionStore.getDelegatedChildControls(childThreadId, {
          taskIds,
          windowSize: DELEGATED_CHILD_RUN_WINDOW,
        }),
      );
      const progress = delegatedTaskProgress(controls, options);
      // The latest result may have ended before the runs read above; then read them all.
      if (
        controls.runsFloor !== undefined &&
        (progress.resultRun === undefined || !ranSince(progress.resultRun, controls.runsFloor))
      ) {
        const all = yield* withHeldMessages(yield* readAllDelegatedChildControls(childThreadId));
        return { controls: all, progress: delegatedTaskProgress(all, options) };
      }
      return { controls, progress };
    },
  );

  /**
   * Transfers a terminal child's result into its parent and offers the parent
   * wake. Every mutation here targets the PARENT thread, so callers must hold
   * the parent thread's dispatch lock rather than the child's: the
   * delegated_task.wake-policy handler rewrites the same subagent row under
   * that lock with a full-row payload, and unserialized writers clobber each
   * other (stale policy on the terminal row, or a terminal row regressed to
   * running).
   */
  const finalizeAppOwnedSubagentTask = (
    childControls: DelegatedChildControls,
    options: {
      readonly settledContinuationOf?: RunId;
      readonly syncRunId?: RunId;
      readonly task: OrchestrationV2Subagent;
      readonly resultRun?: OrchestrationV2Run;
    },
  ) =>
    Effect.gen(function* () {
      const childThreadId = childControls.thread.id;
      const firstTaskId = originalTaskId(childControls.thread);
      if (
        childControls.thread.lineage.relationshipToParent !== "subagent" ||
        childControls.thread.lineage.parentThreadId === null
      ) {
        return;
      }
      const taskRuns = delegatedTaskRuns(childControls, options.task.id);
      const childRun =
        taskRuns.length === 0
          ? options.task.id === firstTaskId
            ? options.resultRun
            : undefined
          : delegatedTaskResultRun(
              taskRuns,
              options.task.cancelledRunId === undefined ? childControls.messages : [],
            );
      if (childRun === undefined) return;
      const cancelled = cancelCoversRun(childControls, options.task.cancelledRunId, childRun);
      const terminalStatus =
        cancelled && childRun.status === "completed"
          ? "interrupted"
          : delegatedTaskTerminalStatus(childRun.status);
      if (terminalStatus === null) {
        if (childRun.delegatedTaskId === undefined || childRun.id !== options.syncRunId) return;
        const task = options.task;
        // A held answer continues started work, so Stop and cancel still need to reach it.
        if (childRun.queueHeld === true && taskRuns.some((run) => run.startedAt !== null)) return;
        const status: OrchestrationV2Subagent["status"] =
          childRun.status === "queued"
            ? childRun.queueHeld === true
              ? "idle"
              : "pending"
            : childRun.status === "waiting"
              ? "waiting"
              : "running";
        if (task.result !== null || task.status === status) return;
        const parent = yield* projectionStore.getThreadRecords(
          childControls.thread.lineage.parentThreadId,
          ["nodes", "turnItems"],
          { nodeIds: [task.id], turnItemNodeIds: [task.id], turnItemTypes: ["subagent"] },
        );
        const now = yield* DateTime.now;
        const scope = {
          threadId: parent.thread.id,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          providerInstanceId: task.providerInstanceId,
          occurredAt: now,
        };
        const node = parent.nodes.find((row) => row.id === task.id);
        const item = parent.turnItems.find(
          (row) => row.type === "subagent" && row.subagentId === task.id,
        );
        yield* writeSystemEvents([
          {
            ...scope,
            type: "subagent.updated",
            payload: { ...task, status, completedAt: null, updatedAt: now },
          },
          ...(node === undefined
            ? []
            : [
                {
                  ...scope,
                  type: "node.updated" as const,
                  payload: { ...node, status, completedAt: null },
                },
              ]),
          ...(item === undefined
            ? []
            : [
                {
                  ...scope,
                  type: "turn-item.updated" as const,
                  payload: { ...item, status, completedAt: null, updatedAt: now },
                },
              ]),
        ]);
        return;
      }
      if (taskRuns.length > 0) {
        const progress = delegatedTaskProgressForTask(childControls, options.task.id, {
          unsettled: true,
        });
        if (
          progress.state !== "result_available" &&
          !(cancelled && (progress.onlyAwaitsUserRun || childRun.status === "cancelled"))
        )
          return;
      }
      if (
        yield* childAwaitsFollowUp(
          childControls,
          taskRuns.length === 0 ? childControls.runs : taskRuns,
          childRun,
          options?.settledContinuationOf,
          cancelled,
        )
      )
        return;

      let reportRuns = delegatedTaskReportRuns(childControls, childRun);
      if (!reportRunsRead(childControls, childRun, reportRuns)) {
        reportRuns = delegatedTaskReportRuns(
          yield* readAllDelegatedChildControls(childThreadId),
          childRun,
        );
      }
      const resultRunIds = [childRun.id, ...reportRuns.map((run) => run.id)];
      const childResult = yield* projectionStore.getThreadRecords(
        childThreadId,
        ["messages", "turnItems"],
        {
          messageRoles: ["assistant"],
          messageRunIds: resultRunIds,
          turnItemRunIds: resultRunIds,
          turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        },
      );
      const childProjection = {
        ...childControls,
        runs: [childRun, ...reportRuns],
        messages: [...childControls.messages, ...childResult.messages],
        turnItems: childResult.turnItems,
      };
      const parentThreadId = childControls.thread.lineage.parentThreadId;
      const storedTask = options.task;
      // A thread can move to a captain that has not run yet. The run it has had since owns the wake.
      const recordedTask =
        storedTask.runId === null && childControls.thread.takenOver != null
          ? {
              ...storedTask,
              runId:
                followUpOwnerRun(
                  (yield* projectionStore.getThreadRecords(parentThreadId, ["runs"], {
                    runStatuses: ["preparing", "starting", "running", "waiting"],
                    includeLatestExecutedRun: true,
                  })).runs,
                )?.id ?? null,
            }
          : storedTask;
      const { parentRun: ownerRun, ...planRecords } = yield* readDelegatedCompletionPlanRecords(
        parentThreadId,
        recordedTask,
      );
      const parentProjection = {
        ...planRecords,
        ...(yield* projectionStore.getThreadRecords(
          parentThreadId,
          ["providerThreads", "nodes", "turnItems", "contextTransfers"],
          {
            nodeIds: [recordedTask.id],
            turnItemNodeIds: [recordedTask.id],
            turnItemTypes: ["subagent"],
          },
        )),
      };
      const joined =
        isQuietFollowup(recordedTask, childControls.thread) &&
        parentJoinedFollowup(
          (yield* projectionStore.getThreadRecords(childThreadId, ["messages"], {
            messageRoles: ["user"],
            messageRunIds: taskRuns.map((run) => run.id),
          })).messages,
          parentThreadId,
        );
      const task: OrchestrationV2Subagent = joined
        ? { ...recordedTask, completionWake: "always" }
        : recordedTask;
      if (terminalStatus === "cancelled" || terminalStatus === "interrupted") {
        // Cancelled or interrupted tasks must not leave async questions that resume the child.
        // Callers hold the parent lock; dismiss takes the child lock, as follow-up intake does.
        const { runtimeRequests } = yield* projectionStore.getThreadRecords(
          childThreadId,
          ["runtimeRequests"],
          { runtimeRequestStatuses: ["pending"] },
        );
        const pendingQuestions = runtimeRequests.filter(
          (request) =>
            request.status === "pending" &&
            request.kind === "user_input" &&
            request.responseCapability.type === "message",
        );
        const { nodes } = yield* projectionStore.getThreadRecords(childThreadId, ["nodes"], {
          nodeIds: pendingQuestions.map((request) => request.nodeId),
        });
        const resultRunIds = new Set<RunId>();
        let run: OrchestrationV2Run | undefined = childRun;
        while (run !== undefined && !resultRunIds.has(run.id)) {
          resultRunIds.add(run.id);
          const previousRunId: RunId | undefined = run.restartContinuationOfRunId;
          run =
            previousRunId === undefined
              ? undefined
              : childControls.runs.find((candidate) => candidate.id === previousRunId);
        }
        for (const request of pendingQuestions) {
          if (
            nodes.some(
              (node) =>
                node.id === request.nodeId && node.runId !== null && resultRunIds.has(node.runId),
            )
          ) {
            const dismissCommand = {
              type: "thread.user-input.dismiss" as const,
              commandId: CommandId.make(`command:system:delegated-task-question:${request.id}`),
              threadId: childThreadId,
              requestId: request.id,
            };
            const [parentOwner, childOwner] = yield* Effect.all([
              resolveThreadLockOwner(childControls.thread.lineage.parentThreadId),
              resolveThreadLockOwner(childThreadId),
            ]);
            // This is already parent reconciliation. Do not recursively
            // schedule another one under the same parent lock.
            const dismiss = dispatchWithReceiptEffect(dismissCommand);
            yield* (
              parentOwner === childOwner ? dismiss : threadDispatch.withLock(childOwner, dismiss)
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to dismiss task question", {
                  requestId: request.id,
                  cause,
                }),
              ),
            );
          }
        }
      }

      const existingResultTransfer = parentProjection.contextTransfers.find(
        (transfer) =>
          transfer.type === "subagent_result" &&
          transfer.sourceThreadId === childThreadId &&
          transfer.targetThreadId === parentThreadId &&
          (transfer.sourcePoint.runId === childRun.id ||
            (options.task.id === firstTaskId && transfer.sourcePoint.runId === undefined)),
      );
      if (existingResultTransfer !== undefined) {
        return;
      }

      const now = yield* DateTime.now;
      const result = subagentResultForRun(
        childProjection,
        cancelled && terminalStatus === "interrupted"
          ? { ...childRun, status: "interrupted" }
          : childRun,
      );
      const parentRun =
        joined &&
        task.completionDelivery?.state === "pending" &&
        ownerRun?.delegatedCompletion?.disposition === "stopped"
          ? {
              ...ownerRun,
              delegatedCompletion: {
                ...ownerRun.delegatedCompletion,
                disposition: "open" as const,
                reopenedAfterStop: true as const,
              },
            }
          : ownerRun;
      const parentNode = parentProjection.nodes.find((candidate) => candidate.id === task.id);
      const parentTurnItem = parentProjection.turnItems.find(
        (candidate): candidate is Extract<OrchestrationV2TurnItem, { type: "subagent" }> =>
          candidate.type === "subagent" && candidate.subagentId === task.id,
      );
      // A schedule's check that found nothing ends quietly, so it wakes no captain either.
      const quietCheck =
        childControls.thread.takenOver != null &&
        isQuietRunForShell(
          childRun,
          yield* projectionStore.getThreadRecords(childThreadId, ["messages", "turnItems"], {
            messageRunIds: [childRun.id],
            turnItemRunIds: [childRun.id],
            turnItemTypes: ["dynamic_tool"],
            turnItemStatuses: ["completed"],
          }),
        );
      const updatedTask: OrchestrationV2Subagent = {
        ...task,
        providerThreadId: childRun.providerThreadId,
        status: terminalStatus,
        result: result.text,
        completedAt: now,
        updatedAt: now,
        ...(cancelled || quietCheck || isQuietFollowup(task, childControls.thread)
          ? { completionDelivery: { state: "disposed" as const, observedByRunId: null } }
          : {}),
      };
      const completionPlan = yield* planDelegatedCompletionDelivery({
        parentProjection,
        parentRun,
        task,
        updatedTask,
        now,
      });
      const resultTransferId = yield* idAllocator.allocate.contextTransfer({
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        type: "subagent_result",
      });
      const childProviderThread =
        childRun.providerThreadId === null
          ? undefined
          : childProjection.providerThreads.find(
              (candidate) => candidate.id === childRun.providerThreadId,
            );
      const parentProviderThread =
        parentRun?.providerThreadId === null || parentRun?.providerThreadId === undefined
          ? undefined
          : parentProjection.providerThreads.find(
              (candidate) => candidate.id === parentRun.providerThreadId,
            );
      const resultHandoff: OrchestrationV2ContextHandoff | null =
        parentRun === undefined ||
        childProviderThread === undefined ||
        parentProviderThread === undefined
          ? null
          : {
              id: yield* idAllocator.allocate.contextHandoff({
                threadId: parentThreadId,
                fromProviderInstanceId: childRun.providerInstanceId,
                toProviderInstanceId: parentRun.providerInstanceId,
              }),
              transferId: resultTransferId,
              threadId: parentThreadId,
              targetRunId: parentRun.id,
              fromProviderThreadIds: [childProviderThread.id],
              toProviderThreadId: parentProviderThread.id,
              coveredRunOrdinals: {
                from: childRun.ordinal,
                to: childRun.ordinal,
              },
              strategy: "manual_context",
              status: "ready",
              summaryMessageId: result.messageId,
              summaryText: result.text,
              createdByProviderInstanceId: childRun.providerInstanceId,
              createdAt: now,
              updatedAt: now,
            };
      const resultTransfer: OrchestrationV2ContextTransfer = {
        id: resultTransferId,
        type: "subagent_result",
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        sourcePoint: {
          ...contextSourcePointForRun(childProjection, childRun),
          ...(result.turnItemId === null ? {} : { turnItemId: result.turnItemId }),
        },
        basePoint: null,
        sourceProviderInstanceId: childRun.providerInstanceId,
        targetProviderInstanceId:
          parentRun?.providerInstanceId ?? parentProjection.thread.providerInstanceId,
        targetRunId: parentRun?.id ?? null,
        status: "consumed",
        resolution:
          resultHandoff === null
            ? null
            : {
                strategy: "portable_context",
                contextHandoffId: resultHandoff.id,
              },
        createdBy: "system",
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      };

      yield* writeSystemEvents(
        [
          {
            type: "subagent.updated",
            threadId: parentThreadId,
            ...(task.runId === null ? {} : { runId: task.runId }),
            nodeId: task.id,
            driver: task.driver,
            occurredAt: now,
            payload: completionPlan.task,
          },
          ...(completionPlan.parentRun === undefined
            ? []
            : [
                {
                  type: "run.updated" as const,
                  threadId: parentThreadId,
                  runId: completionPlan.parentRun.id,
                  ...(completionPlan.parentRun.rootNodeId === null
                    ? {}
                    : { nodeId: completionPlan.parentRun.rootNodeId }),
                  providerInstanceId: completionPlan.parentRun.providerInstanceId,
                  occurredAt: now,
                  payload: completionPlan.parentRun,
                },
              ]),
          ...(completionPlan.message === undefined
            ? []
            : [
                {
                  type: "message.updated" as const,
                  threadId: parentThreadId,
                  ...(completionPlan.message.runId === null
                    ? {}
                    : { runId: completionPlan.message.runId }),
                  ...(completionPlan.message.nodeId === null
                    ? {}
                    : { nodeId: completionPlan.message.nodeId }),
                  providerInstanceId:
                    completionPlan.parentRun?.providerInstanceId ??
                    parentProjection.thread.providerInstanceId,
                  occurredAt: now,
                  payload: completionPlan.message,
                },
              ]),
          ...(parentNode === undefined
            ? []
            : [
                {
                  type: "node.updated" as const,
                  threadId: parentThreadId,
                  ...(parentNode.runId === null ? {} : { runId: parentNode.runId }),
                  nodeId: parentNode.id,
                  driver: task.driver,
                  occurredAt: now,
                  payload: {
                    ...parentNode,
                    status: terminalStatus,
                    providerThreadId: childRun.providerThreadId,
                    completedAt: now,
                  },
                },
              ]),
          ...(parentTurnItem === undefined
            ? []
            : [
                {
                  type: "turn-item.updated" as const,
                  threadId: parentThreadId,
                  ...(parentTurnItem.runId === null ? {} : { runId: parentTurnItem.runId }),
                  ...(parentTurnItem.nodeId === null ? {} : { nodeId: parentTurnItem.nodeId }),
                  driver: task.driver,
                  occurredAt: now,
                  payload: {
                    ...parentTurnItem,
                    status: terminalStatus,
                    result: result.text,
                    completedAt: now,
                    updatedAt: now,
                  },
                },
              ]),
          ...(resultHandoff === null
            ? []
            : [
                {
                  type: "context-handoff.updated" as const,
                  threadId: parentThreadId,
                  ...(parentRun === undefined ? {} : { runId: parentRun.id }),
                  providerInstanceId: childRun.providerInstanceId,
                  occurredAt: now,
                  payload: resultHandoff,
                },
              ]),
          {
            type: "context-transfer.created",
            threadId: parentThreadId,
            ...(parentRun === undefined ? {} : { runId: parentRun.id }),
            providerInstanceId: childRun.providerInstanceId,
            occurredAt: now,
            payload: resultTransfer,
          },
        ],
        [],
        completionPlan.parentRun?.id,
      );

      if (completionPlan.offer && completionPlan.parentRun !== undefined) {
        yield* offerDelegatedCompletionDelivery(parentThreadId, completionPlan.parentRun.id);
      }
    });

  const finalizeAppOwnedSubagent = (
    childThreadId: ThreadId,
    options?: { readonly settledContinuationOf?: RunId; readonly syncRunId?: RunId },
  ) =>
    Effect.gen(function* () {
      const child = yield* projectionStore.getThread(childThreadId);
      const parentThreadId = child.lineage.parentThreadId;
      const firstTaskId = originalTaskId(child);
      if (
        child.lineage.relationshipToParent !== "subagent" ||
        parentThreadId === null ||
        (child.takenOver == null && firstTaskId === undefined)
      )
        return;
      const parent = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["subagents", "contextTransfers"],
        { subagentChildThreadIds: [childThreadId] },
      );
      const resultSent = parent.contextTransfers.some(
        (transfer) =>
          transfer.type === "subagent_result" && transfer.sourceThreadId === childThreadId,
      );
      const openTasks = parent.subagents.filter(
        (task) =>
          task.origin === "app_owned" &&
          task.childThreadId === childThreadId &&
          task.status !== "cancelled" &&
          !(task.result !== null && resultSent),
      );
      if (openTasks.length === 0) return;
      const { controls: childControls, progress } = yield* readDelegatedChildControls(
        childThreadId,
        openTasks.map((task) => task.id),
        {
          unsettled: openTasks.some(
            (task) => task.id === firstTaskId && task.cancelledRunId === undefined,
          ),
        },
      );
      const cancelAwaitsWork = progress.state === "working" && !progress.onlyAwaitsUserRun;
      for (const task of openTasks) {
        if (
          task.id === firstTaskId &&
          (task.cancelledRunId !== undefined
            ? cancelAwaitsWork
            : progress.state !== "result_available")
        )
          continue;
        yield* finalizeAppOwnedSubagentTask(childControls, {
          ...options,
          task,
          ...(progress.resultRun === undefined ? {} : { resultRun: progress.resultRun }),
        });
      }
    });

  /** Writes settled task states and, when no wake is outstanding, reserves one for tasks still pending. */
  const settleDelegatedCompletionTasks = Effect.fn("Orchestrator.settleDelegatedCompletionTasks")(
    function* (input: {
      readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents">;
      readonly parentRun: OrchestrationV2Run;
      readonly cohort: NonNullable<OrchestrationV2Run["delegatedCompletion"]>;
      readonly nextTaskStates: ReadonlyMap<
        OrchestrationV2Subagent["id"],
        OrchestrationV2Subagent["completionDelivery"]
      >;
      readonly now: DateTime.Utc;
      readonly leadingEvents?: ReadonlyArray<EventWithoutId>;
      readonly retryDelayMs?: number;
      readonly offer?: boolean;
    }) {
      const { projection, parentRun, cohort, now } = input;
      const threadId = projection.thread.id;
      const nextTaskStates = new Map(input.nextTaskStates);
      const pendingTaskIds = projection.subagents
        .filter(
          (task) =>
            task.origin === "app_owned" &&
            task.runId === parentRun.id &&
            isTerminalDelegatedTaskStatus(task.status) &&
            (task.completionDelivery?.state === "pending" ||
              nextTaskStates.get(task.id)?.state === "pending"),
        )
        .map((task) => task.id);
      const canReserveFollowUp =
        cohort.delivery == null &&
        cohort.disposition === "open" &&
        projection.thread.archivedAt === null &&
        projection.thread.deletedAt === null &&
        pendingTaskIds.length > 0;
      const nextDelivery = canReserveFollowUp
        ? {
            ...(input.retryDelayMs === undefined
              ? {}
              : { retryAtMs: DateTime.toEpochMillis(now) + input.retryDelayMs }),
            generation: cohort.nextGeneration,
            messageId: yield* mapDelegatedCompletionError(
              idAllocator.allocate.message({
                threadId,
                ordinal:
                  (yield* mapDelegatedCompletionError(
                    projectionStore.getMessageCount(projection.thread.id),
                  )) + 1,
              }),
            ),
            taskIds: pendingTaskIds,
          }
        : null;
      if (nextDelivery !== null) {
        for (const taskId of pendingTaskIds) {
          nextTaskStates.set(taskId, {
            state: "claimed",
            observedByRunId: null,
          });
        }
      }
      const updatedParentRun: OrchestrationV2Run = {
        ...parentRun,
        delegatedCompletion: {
          ...cohort,
          nextGeneration: nextDelivery === null ? cohort.nextGeneration : cohort.nextGeneration + 1,
          delivery: nextDelivery ?? cohort.delivery,
        },
      };
      const taskEvents = projection.subagents.flatMap((task) => {
        const completionDelivery = nextTaskStates.get(task.id);
        if (completionDelivery === undefined) {
          return [];
        }
        return [
          {
            type: "subagent.updated" as const,
            threadId,
            ...(task.runId === null ? {} : { runId: task.runId }),
            nodeId: task.id,
            driver: task.driver,
            providerInstanceId: task.providerInstanceId,
            occurredAt: now,
            payload: {
              ...task,
              completionDelivery,
              updatedAt: now,
            },
          },
        ];
      });
      yield* writeSystemEvents(
        [
          ...(input.leadingEvents ?? []),
          ...taskEvents,
          {
            type: "run.updated",
            threadId,
            runId: updatedParentRun.id,
            ...(updatedParentRun.rootNodeId === null
              ? {}
              : { nodeId: updatedParentRun.rootNodeId }),
            providerInstanceId: updatedParentRun.providerInstanceId,
            occurredAt: now,
            payload: updatedParentRun,
          },
        ],
        [],
        updatedParentRun.id,
      );
      if (nextDelivery !== null && input.offer !== false) {
        yield* offerDelegatedCompletionDelivery(threadId, parentRun.id);
      }
    },
  );

  const threadHasBackgroundWork = Effect.fn("Orchestrator.threadHasBackgroundWork")(function* (
    threadId: ThreadId,
  ) {
    const { providerThreads } = yield* projectionStore.getThreadRecords(threadId, [
      "providerThreads",
    ]);
    return providerThreads.some((thread) => (thread.pendingBackgroundTasks?.length ?? 0) > 0);
  });

  /** Offers held wakes once a turn can take them as steers, or the work that blocked them ended. */
  const releaseHeldDelegatedWakes = Effect.fn("Orchestrator.releaseHeldDelegatedWakes")(function* (
    threadId: ThreadId,
    turnRunning: boolean,
  ) {
    const held = heldDelegatedWakes.get(threadId);
    if (held === undefined) return;
    if (!turnRunning) {
      const workSeen = [...held.values()].some((wake) => wake.workSeen);
      if (!workSeen || (yield* threadHasBackgroundWork(threadId))) return;
    }
    heldDelegatedWakes.delete(threadId);
    yield* Effect.forEach(
      held.keys(),
      (parentRunId) => offerDelegatedCompletionDelivery(threadId, parentRunId),
      { discard: true },
    ).pipe(Effect.tapCause(() => Effect.sync(() => heldDelegatedWakes.set(threadId, held))));
  });

  const finalizeDelegatedCompletionDelivery = (threadId: ThreadId, runId: RunId) =>
    Effect.gen(function* () {
      // Ordinary turns do not own a delegated delivery. Read just their input
      // before loading the cohort state needed to settle an actual delivery.
      const message = yield* projectionStore.getRunMessage(threadId, runId);
      if (message?.delegatedCompletion === undefined) return;
      const projection = yield* projectionStore.getThreadRecords(
        threadId,
        ["runs", "messages", "subagents"],
        {
          runIds: [runId, message.delegatedCompletion.parentRunId],
          messageIds: [message.id],
          subagentRunIds: [message.delegatedCompletion.parentRunId],
        },
      );
      const deliveryRun = projection.runs.find((candidate) => candidate.id === runId);
      const deliveryMessage =
        deliveryRun === undefined
          ? undefined
          : projection.messages.find((candidate) => candidate.id === deliveryRun.userMessageId);
      const messageOwnership = deliveryMessage?.delegatedCompletion;
      if (deliveryRun === undefined || messageOwnership === undefined) {
        return;
      }
      const parentRun = projection.runs.find(
        (candidate) => candidate.id === messageOwnership.parentRunId,
      );
      const cohort = parentRun?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (
        parentRun === undefined ||
        cohort === undefined ||
        delivery === null ||
        delivery === undefined ||
        delivery.messageId !== deliveryRun.userMessageId ||
        delivery.generation !== messageOwnership.generation
      ) {
        return;
      }

      const evidence =
        (deliveryRun.status === "failed" || deliveryRun.status === "interrupted") &&
        cohort.disposition === "open" &&
        projection.thread.archivedAt === null &&
        projection.thread.deletedAt === null
          ? yield* projectionStore.getThreadRecords(
              threadId,
              ["runs", "messages", "providerTurns", "turnItems"],
              {
                delegatedTaskMessagesOnly: true,
                turnItemTypes: ["error", "run_interrupt_request"],
                turnItemRunIds: [runId],
              },
            )
          : undefined;
      const retryPlan =
        evidence === undefined ||
        evidence.turnItems.some(
          (item) => item.type === "run_interrupt_request" && item.status !== "cancelled",
        )
          ? undefined
          : delegatedDeliveryStartRetry(deliveryRun, parentRun.id, delivery.taskIds, evidence);
      const now = yield* DateTime.now;
      const nextTaskStates = new Map<
        OrchestrationV2Subagent["id"],
        OrchestrationV2Subagent["completionDelivery"]
      >();
      const heldTaskIds = heldDelegatedWakes.get(threadId)?.get(parentRun.id)?.taskIds;
      let reopenedForRetry = false;
      for (const task of projection.subagents) {
        if (
          task.origin !== "app_owned" ||
          task.runId !== parentRun.id ||
          !delivery.taskIds.includes(task.id) ||
          task.completionDelivery?.state !== "claimed"
        ) {
          continue;
        }
        // A held task stays with the retries of the result that joined it, whatever failed them.
        const retryTask =
          retryPlan !== undefined &&
          (retryPlan.retryTaskIds.has(task.id) || heldTaskIds?.has(task.id) === true);
        if (retryTask) reopenedForRetry = true;
        nextTaskStates.set(task.id, {
          state: deliveryRun.status === "cancelled" || retryTask ? "pending" : "delivered",
          observedByRunId: null,
        });
      }
      // The timed retries come first: the refusal can clear, such as by a restored setting, while the
      // work still runs.
      if (reopenedForRetry && retryPlan !== undefined && retryPlan.delayMs === undefined) {
        const hold = (workSeen: boolean) =>
          heldDelegatedWakes.set(
            threadId,
            new Map(heldDelegatedWakes.get(threadId)).set(parentRun.id, {
              taskIds: retryPlan.retryTaskIds,
              workSeen,
            }),
          );
        // Held before the probe, so work that ends in between still releases the wake.
        hold(true);
        if (!(yield* threadHasBackgroundWork(threadId))) hold(false);
      }
      yield* settleDelegatedCompletionTasks({
        projection,
        parentRun,
        cohort: { ...cohort, delivery: null },
        nextTaskStates,
        now,
        ...(reopenedForRetry && retryPlan?.delayMs !== undefined
          ? { retryDelayMs: retryPlan.delayMs }
          : {}),
      });
    });

  const readNotificationAcceptance = Effect.fn("Orchestrator.readNotificationAcceptance")(
    function* (threadId: ThreadId, messageId: OrchestrationV2ConversationMessage["id"]) {
      const thread = yield* projectionStore.getThread(threadId);
      const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageIds: [messageId],
        messageRoles: ["user"],
      });
      const message = messages.find((row) => row.id === messageId);
      if (message?.delegatedCompletion === undefined) {
        return { thread, runs: [], messages: [], subagents: [] };
      }
      const ownership = message.delegatedCompletion;
      const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runIds: [ownership.parentRunId],
      });
      const parentRun = runs.find((run) => run.id === ownership.parentRunId);
      if (parentRun === undefined) {
        return { thread, runs: [], messages: [message], subagents: [] };
      }
      // No capture hold: a held run reads `waiting`, which is no more live than `completed`,
      // and the sink keeps only delegatedCompletion from the acceptance's run update.
      const { subagents } = yield* projectionStore.getThreadRecords(threadId, ["subagents"], {
        subagentRunIds: [parentRun.id],
        omitSettledSubagents: true,
      });
      return { thread, runs: [parentRun], messages: [message], subagents };
    },
    (effect, threadId) =>
      effect.pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
  );

  const dispatchNotificationAccepted = Effect.fn("orchestrationV2.notificationAccepted")(function* (
    command: Extract<OrchestrationV2Command, { type: "notification.delivery.accept" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* readNotificationAcceptance(command.threadId, command.messageId);
    const now = yield* DateTime.now;
    const runId = yield* acceptDelegatedCompletionDelivery({
      command,
      events,
      projection,
      messageId: command.messageId,
      now,
    });
    if (runId === undefined) {
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId: command.threadId,
        occurredAt: now,
        payload: projection.thread,
      });
    }
    return runId;
  });

  const dispatchUnsupported = (command: OrchestrationV2ServerCommand) =>
    Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
      }),
    );

  const setThreadGroup = Effect.fn("orchestrationV2.dispatch.setThreadGroup")(function* (
    command: SetThreadGroupCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const fail = (cause: string) =>
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause,
      });
    const settings = yield* settingsService.getSettings.pipe(mapDispatchError(command));
    if (!settings.threadGroupsEnabled)
      return yield* fail("Enable Thread groups in Settings → Labs on this machine.");
    const change = command.change;
    const wholeGroup = change.kind === "rename" || change.kind === "dissolve";
    if (wholeGroup && !command.expectedGroup) return yield* fail("This thread has no group.");
    let group: ThreadGroup | null = null;
    let wake: DateTime.Utc | undefined;
    if (change.kind === "create" || change.kind === "move" || change.kind === "join") {
      const members = yield* projectionStore
        .getThreadGroupMembers(change.group.id)
        .pipe(mapDispatchError(command));
      if (
        change.kind === "create"
          ? members.length !== 0
          : (change.kind === "move" && !members.length) ||
            members.some((member) => !sameThreadGroup(change.group, member.group))
      ) {
        return yield* fail("The destination group changed. Choose the group again.");
      }
      group = change.group;
      wake = groupWakeTime(members, yield* DateTime.now);
    } else if (change.kind === "rename" && command.expectedGroup) {
      const icon = change.icon === undefined ? command.expectedGroup.icon : change.icon;
      group = { id: command.expectedGroup.id, name: change.name, ...(icon ? { icon } : {}) };
    }
    if (group?.icon && !validGroupIcon(group.icon)) {
      return yield* fail("Use one emoji or at most two characters for the group icon.");
    }
    const occurredAt = yield* DateTime.now;
    const seen = new Set<ThreadId>();
    for (const { threadId, expectedGroup } of [command, ...(command.additional ?? [])]) {
      if (seen.has(threadId)) return yield* fail("Choose each thread only once.");
      seen.add(threadId);
      const thread = yield* projectionStore.getThread(threadId).pipe(mapDispatchError(command));
      if (
        thread.deletedAt !== null ||
        (thread.archivedAt !== null && !wholeGroup) ||
        !(wholeGroup ? canRetainGroup(thread) : canShareGroup(thread))
      ) {
        return yield* fail("Only regular, available threads can change groups.");
      }
      if (!sameThreadGroup(thread.group, expectedGroup)) {
        return yield* fail("Group membership changed. Review the selected threads and try again.");
      }
      if (sameThreadGroup(group, thread.group)) continue;
      // Never hide an unanswered question, failed turn or queued user message.
      let inherit = false;
      if (
        wake &&
        group?.id !== thread.group?.id &&
        thread.pinnedAt == null &&
        thread.archivedAt === null &&
        thread.settledAt == null &&
        thread.settledOverride !== "settled" &&
        (!thread.snoozedUntil || DateTime.isLessThanOrEqualTo(thread.snoozedUntil, occurredAt))
      ) {
        const shell = yield* projectionStore
          .getThreadShell(threadId)
          .pipe(mapDispatchError(command));
        if (shell && shell.pendingRuntimeRequest === null && shell.status !== "failed") {
          const work = yield* projectionStore
            .getThreadRecords(threadId, ["runs", "runtimeRequests"])
            .pipe(mapDispatchError(command));
          inherit =
            !work.runtimeRequests.some((request) => request.status === "pending") &&
            !work.runs.some((run) => run.status === "queued");
        }
      }
      yield* emit(
        events,
        command,
      )({
        type: "thread.metadata-updated",
        threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt,
        payload: {
          ...thread,
          group,
          ...(inherit && wake
            ? {
                snoozedUntil: wake,
                snoozedAt: occurredAt,
                ...(thread.limitRecovery
                  ? { limitRecovery: { ...thread.limitRecovery, snooze: false } }
                  : {}),
              }
            : {}),
        },
      });
    }
  });

  type PendingRestartStop = Pick<Parameters<typeof markStoppedRun>[0], "thread" | "run">;

  const dispatchOnce = Effect.fn("orchestrationV2.dispatch.once")(function* (
    command: OrchestrationV2ServerCommand,
    cascadeIds: ReadonlyArray<ThreadId> = [],
    pendingRestartStop?: PendingRestartStop,
  ): Effect.fn.Return<
    {
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
      readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
      readonly updateDelegatedCompletionOnlyRunId?: RunId;
      readonly runFieldUpdates?: RunFieldUpdates;
      readonly cancelUnsettledEffects?: {
        readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
        readonly reason: string;
      };
    },
    OrchestratorV2Error
  > {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
    const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);
    let updateDelegatedCompletionOnlyRunId: RunId | undefined;
    let runFieldUpdates: RunFieldUpdates | undefined;
    let cancelUnsettledEffects:
      | {
          readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
          readonly reason: string;
        }
      | undefined;
    switch (command.type) {
      case "thread.group.set":
        yield* setThreadGroup(command, events);
        break;
      case "thread.create":
        yield* dispatchThreadCreate(command, events);
        break;
      case "thread.visit":
        yield* dispatchThreadVisit(command, events);
        break;
      case "thread.worktree-cleanup.set": {
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (
          thread.deletedAt !== null ||
          (thread.worktreeCleanup?.state === command.status?.state &&
            thread.worktreeCleanup?.reason === command.status?.reason)
        )
          break;
        yield* emit(
          events,
          command,
        )({
          type: "thread.metadata-updated",
          threadId: command.threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: yield* DateTime.now,
          payload: { ...thread, worktreeCleanup: command.status },
        });
        break;
      }
      case "thread.auto-settle": {
        // Automatic settlement (#8600): the sweep evaluated a shell snapshot,
        // so re-check against the live thread before settling. Any change
        // after the snapshot — or any explicit override, including the
        // un-settle button's "active" — wins over the sweep.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (
          thread.captain != null ||
          thread.settledOverride !== null ||
          DateTime.toEpochMillis(thread.updatedAt) > DateTime.toEpochMillis(command.snapshotAt)
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} changed before automatic settlement.`,
          });
        }
        const refuse = (cause: string) =>
          new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          });
        // Watch updates and request state can change without advancing updatedAt.
        if (thread.pullRequests?.some((link) => link.watch !== undefined))
          return yield* refuse("The thread is watching a pull request.");
        const { runs, runtimeRequests } = yield* projectionStore
          .getThreadRecords(command.threadId, ["runs", "runtimeRequests"], {
            runStatuses: ["queued", "preparing", "starting", "running", "waiting"],
            includeLatestExecutedRun: true,
            runtimeRequestStatuses: ["pending"],
          })
          .pipe(mapDispatchError(command));
        if (runtimeRequests.length || runs.some(isBlockingRun))
          return yield* refuse("The thread has active work or a pending request.");
        const latest = latestExecutedRun(runs);
        if (latest !== null) {
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          if (
            latest.completedAt != null &&
            runs.some((run) => run.status === "queued") &&
            Math.abs(nowMs - DateTime.toEpochMillis(latest.completedAt)) <
              QUEUED_TURN_START_GRACE_MS
          )
            return yield* refuse("A queued turn may still start.");
          const chain = yield* projectionStore
            .getThreadRecords(thread.id, ["runs"], {
              runIds: [latest.id],
              includeRestartContinuations: true,
            })
            .pipe(mapDispatchError(command));
          if (
            yield* awaitsRestartContinuation(latestRestartContinuation(chain.runs, latest)).pipe(
              mapDispatchError(command),
            )
          )
            return yield* refuse("The thread is waiting for a restart continuation.");
          if (thread.lineage.relationshipToParent === "subagent" && latest.status === "failed") {
            const shell = yield* projectionStore
              .getThreadShell(thread.id)
              .pipe(mapDispatchError(command));
            if (
              shell &&
              heldForLimitRecovery(
                shell,
                yield* settingsService.getSettings.pipe(mapDispatchError(command)),
                nowMs,
              )
            )
              return yield* refuse("The delegated thread is waiting for usage-limit recovery.");
          }
        }
        yield* dispatchThreadMutation(
          {
            type: "thread.settle",
            commandId: command.commandId,
            threadId: command.threadId,
            ...(command.settledAt === undefined ? {} : { settledAt: command.settledAt }),
          },
          events,
          effects,
        );
        break;
      }
      case "thread.delete": {
        // Checked under the parent's lock: a message sent since the client looked keeps the thread.
        if (command.onlyIfUnused === true) {
          const usage = yield* projectionStore
            .getThreadRecords(command.threadId, ["runs", "messages"])
            .pipe(mapDispatchError(command));
          if (usage.runs.length > 0 || usage.messages.length > 0) {
            return { events: [], effects: [] };
          }
        }
        const plans = yield* Effect.forEach([...cascadeIds, command.threadId], (threadId) =>
          Effect.gen(function* () {
            const projection = yield* projectionStore
              .getThreadRecords(threadId, [
                "runs",
                "attempts",
                "nodes",
                "runtimeRequests",
                "subagents",
                "providerSessions",
              ])
              .pipe(mapDispatchError(command));
            return yield* planThreadDeletion({
              command: { ...command, threadId },
              projection,
              attachmentIds: yield* projectionStore
                .getThreadAttachmentIds(threadId)
                .pipe(mapDispatchError(command)),
              now: yield* DateTime.now,
              idAllocator,
            }).pipe(mapDispatchError(command));
          }),
        );
        return {
          events: [...(yield* Ref.get(events)), ...plans.flatMap((plan) => plan.events)],
          effects: plans.flatMap((plan) => plan.effects),
        };
      }
      case "thread.captain.set": {
        if (!command.captain) {
          const givenBack = yield* giveBackTakenOverThreads(command, cascadeIds, events);
          runFieldUpdates = yield* dropCaptainTasks(
            command,
            command.threadId,
            [...givenBack],
            events,
          );
        }
        yield* dispatchThreadMutation(command, events, effects);
        if (!command.captain) {
          yield* closeCaptainQuestions(command, events, effects);
          // The next captain it becomes must not hear of threads that left with this role.
          const untold = yield* readUntoldMoves(projectionStore, command.threadId).pipe(
            mapDispatchError(command),
          );
          for (const item of untold) {
            yield* emit(
              events,
              command,
            )({
              type: "turn-item.updated",
              threadId: command.threadId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...item,
                captainThread: { ...item.captainThread, told: true, toldBy: undefined },
              },
            });
          }
        }
        break;
      }
      case "thread.captain.assign":
        runFieldUpdates = yield* dispatchThreadCaptainAssign(command, cascadeIds, events);
        break;
      case "thread.archive":
      case "thread.settle": {
        yield* dispatchThreadMutation(command, events, effects);
        runFieldUpdates = yield* dropAwaitedPullRequests(command, events);
        // No worker may wake a settled or archived captain through a running watch.
        // These writes share its receipt and run under the affected thread locks.
        for (const threadId of cascadeIds) {
          const child = yield* projectionStore.getThread(threadId).pipe(mapDispatchError(command));
          if (!child.pullRequests?.some((link) => link.watch)) continue;
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId,
            occurredAt: yield* DateTime.now,
            providerInstanceId: child.providerInstanceId,
            payload: {
              ...child,
              pullRequests: child.pullRequests.map((link) => withPullRequestWatch(link, undefined)),
            },
          });
        }
        break;
      }
      case "thread.unarchive":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
      case "thread.pin":
      case "thread.unpin":
      case "thread.pin.reorder":
      case "thread.active.reorder":
      case "thread.mark-unread":
      case "thread.issue.set":
      case "thread.pull-request.merge-settlement":
      case "thread.pull-request.link":
      case "thread.pull-request.unlink":
      case "thread.pull-request-link.sync":
      case "thread.pull-request.watch":
      case "thread.pull-request.sync":
      case "thread.title.regeneration.complete":
      case "thread.tool-overrides.set":
      case "thread.runtime-mode.set":
      case "thread.interaction-mode.set":
      case "thread.model-selection.set":
      case "provider.switch":
        yield* dispatchThreadMutation(command, events, effects);
        break;
      case "thread.metadata.update": {
        let continuation = metadataUpdateContinuation(command);
        if (command.expectedActiveRunId !== undefined || continuation !== undefined) {
          const { thread, runs } = yield* loadProjectionForCommand(command, ["runs"], {
            runStatuses: ["preparing", "starting", "running", "waiting"],
          });
          const active = runs.find(isBlockingRun);
          if (
            thread.archivedAt !== null ||
            thread.deletedAt !== null ||
            (command.expectedActiveRunId !== undefined &&
              (active?.id ?? null) !== command.expectedActiveRunId) ||
            (active !== undefined && (yield* stopReachedRun(command, command.threadId, active.id)))
          )
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause:
                "The calling run stopped or another run took over during the worktree handoff.",
            });
          if (continuation !== undefined) {
            if (isProviderNativeSubagentThread(thread))
              return yield* new OrchestratorSubagentThreadReadOnlyError({
                commandId: command.commandId,
                threadId: command.threadId,
              });
            if (command.continuation !== undefined && "resumeRunId" in command.continuation) {
              if (
                active?.status !== "running" ||
                active.id !== command.continuation.resumeRunId ||
                active.providerThreadId === null
              )
                return yield* new OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "The original run can no longer resume after the worktree handoff.",
                });
              continuation = {
                ...continuation,
                modelSelection: active.modelSelection,
                ...(active.outputSchema === undefined ? {} : { outputSchema: active.outputSchema }),
              };
            }
          }
        }
        yield* dispatchThreadMutation(command, events, effects);
        if (continuation !== undefined) {
          cancelUnsettledEffects = yield* dispatchMessage(continuation, events, effects);
          updateDelegatedCompletionOnlyRunId = yield* recordSubagentFollowup(
            continuation,
            events,
          ).pipe(mapDispatchError(command));
        }
        break;
      }
      case "thread.pull-request-watch.sync":
        yield* dispatchPullRequestWatchSync(command, events, effects);
        break;
      case "provider-session.detach":
        yield* dispatchProviderSessionDetach(command, events, effects);
        break;
      case "message.dispatch": {
        // The provider owns a native subagent's conversation, so a sent
        // message has nowhere to go. Answers to a subagent's questions never
        // target it either: adapters ask them on the top-level parent thread.
        const thread = yield* projectionStore
          .getThread(command.threadId)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
            ),
          );
        if (isProviderNativeSubagentThread(thread)) {
          return yield* new OrchestratorSubagentThreadReadOnlyError({
            commandId: command.commandId,
            threadId: command.threadId,
          });
        }
        const written =
          command.createdBy === "user" &&
          command.scheduledTaskId === undefined &&
          !isNativeMaintenanceCommand(command);
        if (thread.captain && written) yield* closeCaptainQuestions(command, events, effects);
        if (
          thread.captain &&
          isGoalCommand(command) &&
          !/^\/goal\s+(?:clear|pause|status)\s*$/iu.test(command.text.trim())
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "A captain coordinates workers. Send the goal as a normal message.",
          });
        }
        cancelUnsettledEffects = yield* dispatchMessage(command, events, effects);
        updateDelegatedCompletionOnlyRunId = yield* recordSubagentFollowup(command, events).pipe(
          mapDispatchError(command),
        );
        const runningCaptain = written ? yield* captainRunning(thread) : null;
        if (runningCaptain !== null) {
          const now = yield* DateTime.now;
          yield* emit(
            events,
            command,
          )({
            type: "turn-item.updated",
            threadId: runningCaptain.id,
            occurredAt: now,
            payload: captainSaidNotice(command, runningCaptain.id, thread, now),
          });
        }
        break;
      }
      case "notification.delivery.accept":
        updateDelegatedCompletionOnlyRunId = yield* dispatchNotificationAccepted(command, events);
        break;
      case "prepared-run.release":
        yield* dispatchPreparedRunRelease(command, events, effects);
        break;
      case "prepared-run.progress":
      case "prepared-run.claim-branch":
        yield* dispatchPreparedRunProgress(command, events);
        break;
      case "prepared-run.retry":
        yield* dispatchPreparedRunRetry(command, events);
        break;
      case "prepared-run.fail":
        yield* dispatchPreparedRunFail(command, events);
        break;
      case "runtime-request.respond":
        updateDelegatedCompletionOnlyRunId = yield* dispatchRuntimeRequestRespond(
          command,
          events,
          effects,
        );
        break;
      case "thread.user-input.dismiss":
        yield* dispatchThreadUserInputDismiss(command, events, effects);
        break;
      case "run.interrupt":
        if (pendingRestartStop !== undefined) {
          yield* markStoppedRun({
            ...pendingRestartStop,
            command,
            events,
            now: yield* DateTime.now,
          });
          break;
        }
        cancelUnsettledEffects = yield* dispatchRunInterrupt(command, events, effects);
        // Stop also stops every delegated task under the thread once it commits.
        if (command.holdQueue === true) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            delegatedTasksStopEffect(command),
          ]);
        }
        break;
      case "thread.stop":
        cancelUnsettledEffects = yield* dispatchThreadStop(command, events, effects);
        if (command.cancelTask !== undefined) {
          updateDelegatedCompletionOnlyRunId = yield* cancelOwnedTask(command, events);
        }
        break;
      case "queued-message.promote-to-steer":
        cancelUnsettledEffects = yield* dispatchQueuedMessagePromoteToSteer(
          command,
          events,
          effects,
        );
        break;
      case "queue.resume": {
        const projection = yield* loadProjectionForCommand(
          command,
          ["runs", "turnItems", "providerSessions"],
          { turnItemTypes: ["error"] },
        );
        if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: `Thread ${command.threadId} is not active.`,
          });
        }
        const sessionError =
          projection.providerSessions
            .filter(
              (session) => session.providerInstanceId === projection.thread.providerInstanceId,
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
            )[0]?.lastError ?? null;
        if (usageLimitBlockedRun(projection.runs, projection.turnItems, sessionError) !== null) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Continue the limited thread before resuming its queue.",
          });
        }
        if (pendingWorktreeSetup(projection.runs, projection.thread.worktreePath) !== undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Retry worktree setup or choose a workspace before resuming the queue.",
          });
        }
        const now = yield* DateTime.now;
        const queued = projection.runs.filter((run) => run.status === "queued");
        for (const run of queued) {
          yield* emit(
            events,
            command,
          )({
            type: "run.updated",
            threadId: command.threadId,
            runId: run.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...run, queueHeld: false },
          });
        }
        if (queued.length === 0) {
          yield* emit(
            events,
            command,
          )({
            type: "thread.metadata-updated",
            threadId: command.threadId,
            occurredAt: now,
            payload: projection.thread,
          });
        }
        break;
      }
      case "queued-run.reorder":
        yield* dispatchQueuedRunReorder(command, events);
        break;
      case "queued-run.cancel":
        updateDelegatedCompletionOnlyRunId = yield* dispatchQueuedRunCancel(command, events);
        break;
      case "run.output.submit":
        yield* dispatchRunOutputSubmit(command, events);
        break;
      case "queued-run.edit":
        yield* dispatchQueuedRunEdit(command, events);
        break;
      case "checkpoint.rollback":
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Conversation rewind is not supported. Fork from an earlier response instead.",
        });
      case "checkpoint.rollback.fail":
        yield* dispatchCheckpointRollbackFail(command, events);
        break;
      case "thread.background-work.settle":
        yield* dispatchBackgroundWorkSettle(command, events, effects);
        break;
      case "thread.fork":
        yield* dispatchThreadFork(command, events);
        break;
      case "thread.merge_back":
        yield* dispatchThreadMergeBack(command, events);
        break;
      case "delegated_task.request":
        yield* dispatchDelegatedTaskRequest(command, events, effects);
        break;
      case "delegated_task.wake-policy":
        updateDelegatedCompletionOnlyRunId = yield* dispatchDelegatedTaskWakePolicy(
          command,
          events,
        );
        break;
      case "delegated_task.completion-delivery.acknowledge":
      case "delegated_task.completion-delivery.dispose":
        updateDelegatedCompletionOnlyRunId =
          yield* dispatchDelegatedTaskCompletionDeliveryResolution(command, events);
        break;
      case "captain_status.record":
        yield* dispatchCaptainStatusRecord(command, events);
        break;
      case "captain_question.record":
        yield* dispatchCaptainQuestionRecord(command, events);
        break;
      case "secret_request.record":
        yield* dispatchSecretRequestRecord(command, events);
        break;
      case "thread.created.record":
        yield* dispatchCreatedThreadRecord(command, events);
        break;
      default:
        return yield* dispatchUnsupported(command);
    }
    return {
      events: yield* Ref.get(events),
      effects: yield* Ref.get(effects),
      ...(runFieldUpdates === undefined ? {} : { runFieldUpdates }),
      ...(updateDelegatedCompletionOnlyRunId === undefined
        ? {}
        : { updateDelegatedCompletionOnlyRunId }),
      ...(cancelUnsettledEffects === undefined ? {} : { cancelUnsettledEffects }),
    };
  });

  const getCommandResult: OrchestratorV2Shape["getCommandResult"] = (command) =>
    Effect.gen(function* () {
      const existingReceipt = yield* commandReceipts.getByCommandId(command.commandId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

      if (Option.isSome(existingReceipt)) {
        const receipt = existingReceipt.value;
        if (receipt.status === "rejected") {
          return yield* new OrchestratorCommandPreviouslyRejectedError({
            commandId: command.commandId,
            commandType: command.type,
            detail: receipt.error ?? "Previously rejected.",
          });
        }
        // A receipt only proves this exact command was handled for its own
        // thread. Replaying it for a command aimed at another thread would
        // report success for work that never happened.
        const dispatchThreadId = commandThreadId(command);
        if (!canReplayCommandReceipt(receipt.threadId, dispatchThreadId)) {
          return yield* new OrchestratorCommandIdConflictError({
            commandId: command.commandId,
            commandType: command.type,
            receiptThreadId: receipt.threadId,
            commandThreadId: dispatchThreadId,
          });
        }
        const storedEvents = yield* eventSink
          .readByCommandId({ commandId: command.commandId })
          .pipe(
            Stream.runCollect,
            Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
            Effect.mapError(
              (cause) =>
                new OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                }),
            ),
          );
        return Option.some({
          sequence: receipt.resultSequence,
          storedEvents,
          ...(receipt.commandType === "thread.stop" && {
            stopRequestedAt: DateTime.formatIso(receipt.acceptedAt),
          }),
        });
      }

      return Option.none();
    });

  const dispatchWithReceiptEffect = Effect.fn("orchestrationV2.dispatch.withReceipt")(function* (
    command: OrchestrationV2ServerCommand,
    cascadeIds: ReadonlyArray<ThreadId> = [],
    pendingRestartStop?: PendingRestartStop,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": commandThreadId(command),
    });

    // A replay can resume a queue. Check it under the same locks as a fresh command.
    yield* recheckAgentAccess(command);
    const existingResult = yield* getCommandResult(command);
    if (Option.isSome(existingResult)) {
      if (command.type === "queue.resume") {
        yield* mapDispatchError(command)(startNextQueuedRun(command.threadId));
      }
      return { ...existingResult.value, replayed: true };
    }

    if (command.type === "thread.stop" && command.ancestorStopCommandId !== undefined) {
      // Check again under the child's lock. A delayed walk still visits older
      // grandchildren, but must not interrupt a new turn or mark it stopped.
      const root = yield* commandReceipts
        .getByCommandId(command.ancestorStopCommandId)
        .pipe(mapDispatchError(command));
      if (
        Option.isSome(root) &&
        (yield* effectOutbox
          .hasNewerChildRun(command.threadId, root.value.resultSequence)
          .pipe(mapDispatchError(command)))
      ) {
        return { sequence: root.value.resultSequence, storedEvents: [] };
      }
    }
    const plan = yield* dispatchOnce(command, cascadeIds, pendingRestartStop).pipe(
      Effect.flatMap((planned) =>
        // A settle that finds the provider already ended everything, or a
        // stop that finds nothing running, has nothing to record. That is
        // its expected outcome, not a failure.
        planned.events.length > 0 ||
        // A pending restart may already have a stop marker from another command.
        pendingRestartStop !== undefined ||
        command.type === "thread.issue.set" ||
        command.type === "thread.pull-request.merge-settlement" ||
        command.type === "thread.group.set" ||
        command.type === "thread.background-work.settle" ||
        command.type === "thread.stop" ||
        // An unused-only delete of a thread that has been used keeps it.
        (command.type === "thread.delete" && command.onlyIfUnused === true)
          ? Effect.succeed(planned)
          : Effect.fail(
              new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: "Command produced no domain events.",
              }),
            ),
      ),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          const rejectedAt = yield* DateTime.now;
          const receipt = yield* eventSink
            .commitRejectedCommand({
              commandId: command.commandId,
              threadId: commandThreadId(command),
              commandType: command.type,
              rejectedAt,
              error: cause instanceof Error ? cause.message : String(cause),
            })
            .pipe(
              Effect.mapError(
                (receiptCause) =>
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: receiptCause,
                  }),
              ),
            );
          if (
            command.type === "queued-run.edit" &&
            receipt.status === "rejected" &&
            cause._tag === "OrchestratorDispatchError"
          ) {
            return yield* new OrchestratorCommandRejectedError({
              commandId: cause.commandId,
              commandType: cause.commandType,
              cause: cause.cause,
            });
          }
          return yield* cause;
        }),
      ),
    );

    const acceptedAt = plan.events.at(-1)?.occurredAt ?? (yield* DateTime.now);
    if (plan.events.length === 0 && plan.effects.length === 0) {
      // A settle that ended nothing still records its receipt: a replayed Stop
      // effect then finds it instead of settling work that appeared since.
      const resultSequence = yield* Effect.gen(function* () {
        const sequence = yield* eventSink.latestSequence(
          command.type === "thread.stop" ? undefined : { threadId: commandThreadId(command) },
        );
        yield* commandReceipts.insertIfAbsent({
          commandId: command.commandId,
          threadId: commandThreadId(command),
          commandType: command.type,
          acceptedAt,
          resultSequence: sequence,
          status: "accepted",
          error: null,
        });
        return sequence;
      }).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );
      return {
        sequence: resultSequence,
        storedEvents: [],
        ...(command.type === "thread.stop" && { stopRequestedAt: DateTime.formatIso(acceptedAt) }),
      } satisfies OrchestratorV2DispatchResult;
    }
    const committed = yield* eventSink
      .commitCommand({
        commandId: command.commandId,
        threadId: commandThreadId(command),
        commandType: command.type,
        acceptedAt,
        events: plan.events,
        effects: plan.effects,
        ...(plan.runFieldUpdates === undefined ? {} : { runFieldUpdates: plan.runFieldUpdates }),
        ...(plan.updateDelegatedCompletionOnlyRunId === undefined
          ? {}
          : { updateDelegatedCompletionOnlyRunId: plan.updateDelegatedCompletionOnlyRunId }),
        ...(plan.cancelUnsettledEffects === undefined
          ? {}
          : { cancelUnsettledEffects: plan.cancelUnsettledEffects }),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );

    if (committed.receipt.status === "rejected") {
      return yield* new OrchestratorCommandPreviouslyRejectedError({
        commandId: command.commandId,
        commandType: command.type,
        detail: committed.receipt.error ?? "Previously rejected.",
      });
    }
    if (
      command.type === "queue.resume" ||
      command.type === "thread.pull-request-watch.sync" ||
      (command.type === "thread.pull-request.watch" && !command.watching)
    ) {
      yield* mapDispatchError(command)(startNextQueuedRun(command.threadId));
    }
    // A recovered question on a cancelled run can settle without another run update.
    if (command.type === "thread.stop" || command.type === "run.interrupt") {
      for (const { event } of committed.storedEvents) {
        if (
          event.type === "turn-item.updated" &&
          event.payload.type === "run_interrupt_request" &&
          event.payload.runId !== null
        ) {
          yield* signalRunInterrupt(event.payload.runId);
        }
      }
    }
    if (command.type === "notification.delivery.accept") {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.threadId));
    }
    const deliveryOwner =
      command.type === "thread.stop"
        ? command.cancelTask?.parentThreadId
        : command.type === "delegated_task.completion-delivery.acknowledge" ||
            command.type === "delegated_task.completion-delivery.dispose"
          ? command.parentThreadId
          : undefined;
    if (command.type === "delegated_task.wake-policy") {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(command.parentThreadId));
    } else if (
      deliveryOwner !== undefined &&
      committed.storedEvents.some(
        ({ event }) =>
          event.type === "subagent.updated" &&
          event.payload.completionDelivery?.state === "claimed",
      )
    ) {
      yield* mapDispatchError(command)(offerDelegatedCompletionDeliveries(deliveryOwner));
    }

    return {
      sequence: committed.receipt.resultSequence,
      storedEvents: committed.storedEvents,
      ...(command.type === "thread.stop" && {
        stopRequestedAt: DateTime.formatIso(committed.receipt.acceptedAt),
      }),
    } satisfies OrchestratorV2DispatchResult;
  });

  // Serialize membership changes while resolving a complete roster. Acquire
  // every affected root in a stable order before reading its current payload.
  // One receipt and one transaction cover the whole selection, including
  // archived or paged-out members of a renamed or dissolved group.
  const dispatchGroup = (input: SetThreadGroupCommand) =>
    groupChanges.withPermit(
      Effect.gen(function* () {
        let command = input;
        if (input.change.kind === "rename" || input.change.kind === "dissolve") {
          const expectedGroup = input.expectedGroup;
          const members = expectedGroup
            ? yield* projectionStore
                .getThreadGroupMembers(expectedGroup.id)
                .pipe(mapDispatchError(input))
            : [];
          command = {
            ...input,
            additional: members
              .filter((member) => member.id !== input.threadId)
              .map((member) => ({ threadId: member.id, expectedGroup })),
          };
        }
        const ids = Array.from(
          new Set([command.threadId, ...(command.additional ?? []).map((row) => row.threadId)]),
        ).sort();
        // Moves also hold groupChanges. A worker's path is stable here, and locking its
        // captain first matches messages and family operations, even for siblings.
        const owners = new Set<ThreadId>();
        for (const id of ids) {
          const path = yield* resolveThreadLockPath(id);
          for (const owner of path.toReversed()) owners.add(owner);
        }
        let dispatch = dispatchWithReceiptEffect(command);
        for (const owner of [...owners].toReversed())
          dispatch = threadDispatch.withLock(owner, dispatch);
        return yield* dispatch;
      }),
    );

  // Resolve by lineage rather than a possibly incomplete provider report. A fork
  // has its own lifetime. Side chats already share the owning thread's lock.
  const dispatchFamily = Effect.fn("orchestrationV2.dispatchFamily")(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      {
        type:
          | "thread.delete"
          | "thread.captain.assign"
          | "thread.captain.set"
          | "thread.archive"
          | "thread.settle";
      }
    >,
    owner: ThreadId,
  ) {
    const family = new Set([command.threadId]);
    for (const parent of family) {
      const children = yield* projectionStore
        .listNestedChildren(parent)
        .pipe(mapDispatchError(command));
      for (const child of children) family.add(child.threadId);
    }
    family.delete(command.threadId);
    const owners = new Set(yield* Effect.forEach(family, resolveThreadLockOwner));
    owners.delete(owner);
    let operation = dispatchWithReceiptEffect(command, [...family]);
    for (const id of [...owners].toReversed()) operation = threadDispatch.withLock(id, operation);
    return yield* operation;
  });

  // Serialize moves with deletion and group membership changes. The captain
  // must be locked before any worker, just as for follow-ups and Stop.
  const dispatchCaptainChange = (
    command: Extract<
      OrchestrationV2ServerCommand,
      { type: "thread.captain.assign" | "thread.captain.set" }
    >,
  ) =>
    threadDispatch.withDeletionLock(
      groupChanges.withPermit(
        Effect.gen(function* () {
          const owner = yield* resolveThreadLockOwner(command.threadId);
          const current = yield* findThread(command.threadId);
          const captainId =
            command.type === "thread.captain.assign"
              ? (command.captainThreadId ?? current?.lineage.parentThreadId)
              : undefined;
          const captain = captainId == null ? null : yield* findThread(captainId);
          const moving =
            command.type === "thread.captain.assign" &&
            captain?.captain != null &&
            captain.id !== owner &&
            current != null &&
            (command.captainThreadId === null
              ? isRunBy(current.lineage, captain.id)
              : canBeCaptain(current));
          const releasing =
            command.type === "thread.captain.set" && !command.captain && current?.captain != null;
          const operation = threadDispatch.withLock(
            owner,
            moving || releasing
              ? dispatchFamily(command, owner)
              : dispatchWithReceiptEffect(command),
          );
          return yield* moving && captain != null
            ? threadDispatch.withLock(captain.id, operation)
            : operation;
        }),
      ),
    );

  // A move may have committed while we waited for a slot. Acquire ancestor
  // first, then validate the path before writing to the worker or its parents.
  const withCurrentPath = <A, E, R>(threadId: ThreadId, operation: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      while (true) {
        const path = yield* resolveThreadLockPath(threadId);
        let checked = Effect.gen(function* () {
          const actual = yield* resolveThreadLockPath(threadId);
          if (actual.length !== path.length || actual.some((id, i) => id !== path[i]))
            return Option.none<A>();
          return Option.some(yield* operation);
        });
        for (const id of path) checked = threadDispatch.withLock(id, checked);
        const result = yield* checked;
        if (Option.isSome(result)) return result.value;
      }
    });

  const dispatchWithLocks: OrchestratorV2Shape["dispatch"] = (command) =>
    Effect.gen(function* () {
      if (command.type === "thread.group.set") return yield* dispatchGroup(command);
      if (command.type === "thread.captain.set" || command.type === "thread.captain.assign") {
        return yield* dispatchCaptainChange(command);
      }
      if (command.type === "delegated_task.request") {
        // Order a nested launch against Stop all the way to the root. A launch
        // that commits first is in the walk, one that follows sees its receipt.
        const launch = withCurrentPath(command.parentThreadId, dispatchWithReceiptEffect(command));
        return yield* command.projectId === undefined
          ? launch
          : threadDispatch.withProjectLock(command.projectId, launch);
      }
      if (command.type === "thread.fork" && command.sideChat !== true) {
        // The first visible fork can update its source. Use the same lock
        // ordering as a membership edit to avoid overwriting concurrent moves.
        const source = yield* resolveThreadLockOwner(command.sourceThreadId);
        const target = yield* resolveThreadLockOwner(command.targetThreadId);
        let operation = dispatchWithReceiptEffect(command);
        for (const id of Array.from(new Set([source, target]))
          .sort()
          .toReversed()) {
          operation = threadDispatch.withLock(id, operation);
        }
        return yield* threadDispatch.withDeletionLock(groupChanges.withPermit(operation));
      }
      // A side chat fork writes under its parent's lock, like the side chat's later commands.
      const childOwner = yield* resolveThreadLockOwner(
        command.type === "thread.fork" && command.sideChat === true
          ? command.sourceThreadId
          : commandThreadId(command),
      );
      if (command.type === "thread.delete") {
        return yield* threadDispatch.withDeletionLock(
          threadDispatch.withLock(childOwner, dispatchFamily(command, childOwner)),
        );
      }
      if (command.type === "thread.archive" || command.type === "thread.settle") {
        return yield* threadDispatch.withLock(
          childOwner,
          Effect.gen(function* () {
            const thread = yield* findThread(command.threadId);
            return yield* thread?.captain != null
              ? dispatchFamily(command, childOwner)
              : dispatchWithReceiptEffect(command);
          }),
        );
      }
      const dispatch = threadDispatch.withLock(childOwner, dispatchWithReceiptEffect(command));
      if (
        command.type === "thread.pull-request.watch" ||
        command.type === "thread.pull-request.unlink" ||
        command.type === "thread.pull-request-watch.sync"
      ) {
        const receipt = yield* command.type === "thread.pull-request-watch.sync" &&
        command.wake !== undefined
          ? messageIntake.withLock(
              command.threadId,
              withCurrentPath(command.threadId, dispatchWithReceiptEffect(command)),
            )
          : dispatch;
        // A watch can end without a wake. Reconcile only after releasing the child's lock.
        yield* updateDelegatedParentTask(command.threadId);
        return receipt;
      }
      if (
        command.type === "thread.background-work.settle" ||
        (command.type === "thread.stop" && command.cancelTask === undefined) ||
        command.type === "thread.user-input.dismiss" ||
        (command.type === "runtime-request.respond" &&
          (command.decision === "cancel" || command.decision === "decline"))
      ) {
        // These can settle a child without a later run update. Release its
        // lock before reconciling the parent, just like a terminal event.
        const receipt = yield* dispatch;
        yield* updateDelegatedParentTask(command.threadId);
        return receipt;
      }
      if (command.type === "thread.stop" && command.cancelTask !== undefined) {
        const parentOwner = yield* resolveThreadLockOwner(command.cancelTask.parentThreadId);
        // A held-only or already settled run may produce no later provider event.
        // Finalize under the parent lock, without holding a distinct child lock.
        return yield* threadDispatch.withLock(
          parentOwner,
          Effect.gen(function* () {
            const receipt = yield* parentOwner === childOwner
              ? dispatchWithReceiptEffect(command)
              : dispatch;
            yield* finalizeAppOwnedSubagent(command.threadId).pipe(mapDispatchError(command));
            return receipt;
          }),
        );
      }
      if (command.type === "thread.create" && command.initialGroupId !== undefined) {
        return yield* groupChanges.withPermit(dispatch);
      }
      const message =
        command.type === "thread.metadata.update" ? metadataUpdateContinuation(command) : command;
      if (
        message?.type !== "runtime-request.respond" &&
        (message?.type !== "message.dispatch" || !mayStartSubagentFollowup(message))
      )
        return yield* dispatch;
      return yield* withCurrentPath(message.threadId, dispatchWithReceiptEffect(command));
    });

  // Keep arrival order before resolving lineage. A slow lookup must not let a later
  // message overtake an earlier one, even when their lock owners are aliases.
  const dispatchWithReceipt: OrchestratorV2Shape["dispatch"] = (command) =>
    command.type === "message.dispatch" || command.type === "runtime-request.respond"
      ? messageIntake.withLock(command.threadId, dispatchWithLocks(command))
      : dispatchWithLocks(command);

  /**
   * A provider can queue a steered wake and drop it unread after its tasks were accepted
   * (Claude when its process exits). Those tasks go back to pending so another wake delivers them.
   * Stop drops queued wakes on purpose and starts nothing new, as for unread user steers.
   */
  const reopenUnreadDelegatedSteers = Effect.fn("Orchestrator.reopenUnreadDelegatedSteers")(
    function* (
      threadId: ThreadId,
      runId: RunId,
      turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
      offer: boolean,
    ) {
      const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
        messageRunIds: [runId],
        delegatedTaskMessagesOnly: true,
      });
      const delegated = messages.filter(
        (message) => message.delegatedCompletion !== undefined && message.role === "user",
      );
      if (delegated.length === 0) return;
      const unread = delegated.flatMap((message) => {
        const itemId = idAllocator.derive.userTurnItem({ messageId: message.id });
        const item = turnItems.find(
          (candidate) => candidate.id === itemId && isDelegatedResultItem(candidate),
        );
        const ownership = message.delegatedCompletion;
        return item === undefined || ownership === undefined ? [] : [{ message, item, ownership }];
      });
      if (unread.length === 0) return;
      const now = yield* DateTime.now;
      const settled = (entries: typeof unread, status: "interrupted" | "cancelled") =>
        entries.map(({ item }) => ({
          type: "turn-item.updated" as const,
          threadId,
          runId,
          ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
          occurredAt: now,
          payload: { ...item, status, completedAt: now, updatedAt: now },
        }));
      // A pending item means its result is still owed, so none may stay pending past this.
      if (yield* runStopRequested(threadId, runId)) {
        yield* writeSystemEvents(settled(unread, "cancelled"));
        return;
      }
      for (const parentRunId of new Set(unread.map(({ ownership }) => ownership.parentRunId))) {
        const projection = yield* projectionStore.getThreadRecords(
          threadId,
          ["runs", "subagents"],
          { runIds: [parentRunId], subagentRunIds: [parentRunId] },
        );
        const parentRun = projection.runs.find((run) => run.id === parentRunId);
        const cohort = parentRun?.delegatedCompletion;
        const ofParent = unread.filter(({ ownership }) => ownership.parentRunId === parentRunId);
        if (parentRun === undefined || cohort === undefined || cohort.disposition !== "open") {
          yield* writeSystemEvents(settled(ofParent, "cancelled"));
          continue;
        }
        // An unaccepted wake is still the cohort's delivery and is offered again as it is.
        const unaccepted = ofParent.filter(
          ({ message }) => cohort.delivery?.messageId === message.id,
        );
        if (unaccepted.length > 0) {
          yield* writeSystemEvents(settled(unaccepted, "cancelled"));
          if (offer) yield* offerDelegatedCompletionDelivery(threadId, parentRunId);
        }
        const accepted = ofParent.filter(
          ({ message }) => cohort.delivery?.messageId !== message.id,
        );
        if (accepted.length === 0) continue;
        const taskIds = new Set(accepted.flatMap(({ ownership }) => ownership.taskIds));
        // The results of a thread the user took back are no news to its former captain.
        const childThreadIds = new Set(yield* projectionStore.listAppOwnedChildThreadIds(threadId));
        const nextTaskStates = new Map(
          projection.subagents
            .filter((task) => task.childThreadId === null || childThreadIds.has(task.childThreadId))
            .filter(
              (task) =>
                task.origin === "app_owned" &&
                task.runId === parentRun.id &&
                taskIds.has(task.id) &&
                task.completionDelivery?.state === "delivered",
            )
            .map((task) => [task.id, { state: "pending" as const, observedByRunId: null }]),
        );
        // Interrupted marks a dropped wake as handed to a new one, so it is reopened only once.
        // It commits with the tasks' reset, so neither can land without the other.
        const markers = settled(accepted, "interrupted");
        if (nextTaskStates.size === 0) {
          yield* writeSystemEvents(markers);
          continue;
        }
        yield* settleDelegatedCompletionTasks({
          projection,
          parentRun,
          cohort,
          nextTaskStates,
          now,
          leadingEvents: markers,
          offer,
        });
      }
    },
  );

  // The adapter may have buffered a steer while the host turn was ending. Only an explicit
  // discard is safe to resend. A missing receipt can also mean an older provider read it.
  const settleUnreadSteers = Effect.fn("Orchestrator.settleUnreadSteers")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const { turnItems, thread } = yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunId: run.id,
      turnItemTypes: ["user_message", "notification"],
      turnItemStatuses: ["pending"],
    });
    if (turnItems.some(isDelegatedResultItem)) {
      yield* reopenUnreadDelegatedSteers(threadId, run.id, turnItems, true);
    }
    const unread = turnItems.filter(isUnreadSteer);
    if (unread.length === 0 || thread.archivedAt !== null || thread.deletedAt !== null) return;
    const stopped = run.status !== "completed" || (yield* runStopRequested(threadId, run.id));
    const { messages } = yield* projectionStore.getThreadRecords(threadId, ["messages"], {
      messageIds: unread.flatMap((item) => (item.type === "user_message" ? [item.messageId] : [])),
    });
    for (const item of unread) {
      if (item.type !== "user_message") continue;
      const message = messages.find(
        (candidate) => candidate.id === item.messageId && candidate.runId === run.id,
      );
      if (message === undefined) continue;
      if (!stopped && item.steerDelivery === "dropped") {
        // Reuse the message identity and a stable receipt across duplicate terminal events.
        const sent = yield* dispatchWithReceiptEffect({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make("command:unread-steer:" + run.id + ":" + message.id),
          messageId: message.id,
          text: message.text,
          attachments: message.attachments,
          ...(message.context === undefined ? {} : { context: message.context }),
          ...(message.scheduledTaskId === undefined
            ? {}
            : { scheduledTaskId: message.scheduledTaskId }),
          ...(message.senderThreadId === undefined
            ? {}
            : { senderThreadId: message.senderThreadId }),
          dispatchMode: { type: "queue_after_active" },
          createdBy: message.createdBy,
          creationSource: message.creationSource,
        }).pipe(Effect.result);
        if (sent._tag === "Success") continue;
      }
      const now = yield* DateTime.now;
      const common = {
        type: "turn-item.updated" as const,
        threadId,
        runId: run.id,
        ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
      };
      yield* writeSystemEvents([
        {
          ...common,
          payload: {
            ...item,
            status: "cancelled",
            steerDelivery: "interrupted",
            completedAt: now,
            updatedAt: now,
          },
        },
        {
          ...common,
          payload: {
            id: idAllocator.derive.runSignalTurnItem({
              runId: run.id,
              signal: "unread-steer:" + message.id,
            }),
            threadId,
            runId: run.id,
            nodeId: item.nodeId,
            providerThreadId: item.providerThreadId ?? null,
            providerTurnId: item.providerTurnId ?? null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: item.ordinal,
            type: "system_notice",
            status: "completed",
            title: "Follow-up delivery unconfirmed",
            message:
              "The provider did not confirm reading this follow-up before the turn ended. Check the reply before resending.",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
      ]);
    }
  });

  const interruptRunFollowingRestart: OrchestratorV2Shape["interruptRunFollowingRestart"] =
    Effect.fn("Orchestrator.interruptRunFollowingRestart")(function* (command) {
      return yield* threadDispatch.withLock(
        command.threadId,
        Effect.gen(function* () {
          // Every run Stop can still act on: active, queued, latest, or owed a continuation.
          const projection = yield* loadProjectionForCommand(command, ["runs"], {
            stopRunIds: [command.runId],
          });
          const source = projection.runs.find((run) => run.id === command.runId);
          if (source === undefined) {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: `Run ${command.runId} no longer exists.`,
            });
          }
          const workOwner = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
            if ((run.restartCancelledBackgroundWork?.length ?? 0) === 0) return run;
            const { providerTurns } = yield* loadProjectionForCommand(command, ["providerTurns"], {
              providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
            });
            return yield* lostWorkOwner(run, providerTurns).pipe(mapDispatchError(command));
          });
          // A continuation names the thread's latest run, which can differ from the run whose work it redoes.
          const continuesSource = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
            let current = run;
            while (current.id !== source.id && current.restartContinuationOfRunId !== undefined) {
              const id = current.restartContinuationOfRunId;
              const previous =
                projection.runs.find((candidate) => candidate.id === id) ??
                (yield* loadProjectionForCommand(command, ["runs"], { runIds: [id] })).runs[0];
              if (previous === undefined) return false;
              const owner = yield* workOwner(previous);
              if (owner.ordinal >= current.ordinal) return false;
              current = owner;
            }
            return current.id === source.id;
          });
          let latest: OrchestrationV2Run | undefined;
          for (const run of projection.runs.toSorted((a, b) => b.ordinal - a.ordinal)) {
            if (yield* continuesSource(run)) {
              latest ??= run;
              if (run.status === "queued") {
                const dispatch = yield* dispatchWithReceiptEffect({
                  type: "queued-run.cancel",
                  commandId: command.commandId,
                  threadId: command.threadId,
                  runId: run.id,
                });
                return { run, dispatch };
              }
              if (isBlockingRun(run)) {
                if (
                  projection.runs.some(
                    (other) => other.ordinal > run.ordinal && isBlockingRun(other),
                  )
                ) {
                  return { run };
                }
                const dispatch = yield* dispatchWithReceiptEffect({ ...command, runId: run.id });
                return { run, dispatch };
              }
            }
            if (!(yield* awaitsRestartContinuation(run).pipe(mapDispatchError(command)))) continue;
            // The Stop belongs to the run whose work it ends, not to a finished run that only carries the note.
            const owner = yield* workOwner(run);
            if (!(yield* continuesSource(owner))) continue;
            if (owner.rootNodeId === null || owner.providerThreadId === null) {
              return yield* new OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: `Run ${owner.id} is not interruptible.`,
              });
            }
            const dispatch = yield* dispatchWithReceiptEffect({ ...command, runId: owner.id }, [], {
              thread: projection.thread,
              run: owner,
            });
            return { run: owner, dispatch };
          }
          return { run: latest ?? source };
        }),
      );
    });

  // The parent can change between a provider event and reconciliation. A move
  // holds the old parent's lock, so the second read pins the relationship.
  const withCurrentParent = <A, E, R>(
    childId: ThreadId,
    f: (parent: ThreadId) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      while (true) {
        const parentId = yield* appOwnedSubagentParentThreadId(childId);
        if (parentId === undefined) return;
        const completed = yield* withThreadLock(
          parentId,
          Effect.gen(function* () {
            if ((yield* appOwnedSubagentParentThreadId(childId)) !== parentId) return false;
            yield* f(parentId);
            return true;
          }),
        );
        if (completed) return;
      }
    });

  const parentTaskSyncRetries = yield* FiberSet.make();
  const syncDelegatedParentTask = Effect.fn("Orchestrator.syncDelegatedParentTask")(function* (
    childThreadId: ThreadId,
    options: { readonly syncRunId: RunId | undefined; readonly retry: boolean },
  ) {
    const finalize = finalizeAppOwnedSubagent(
      childThreadId,
      options.syncRunId === undefined ? undefined : { syncRunId: options.syncRunId },
    );
    yield* withCurrentParent(childThreadId, (parentThreadId) =>
      // A failed attempt may have committed the result before offering its wake.
      options.retry
        ? offerChildTaskDeliveries(parentThreadId, childThreadId).pipe(Effect.andThen(finalize))
        : finalize,
    );
  });
  const updateDelegatedParentTask: (
    childThreadId: ThreadId,
    syncRunId?: RunId,
  ) => Effect.Effect<void> = Effect.fn("Orchestrator.updateDelegatedParentTask")(function* (
    childThreadId: ThreadId,
    syncRunId?: RunId,
  ) {
    const context = {
      threadId: childThreadId,
      ...(syncRunId === undefined ? {} : { runId: syncRunId }),
    };
    yield* syncDelegatedParentTask(childThreadId, { syncRunId, retry: false }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Retrying a delegated task update for its parent", {
          ...context,
          cause,
        }).pipe(
          Effect.andThen(
            syncDelegatedParentTask(childThreadId, { syncRunId, retry: true }).pipe(
              Effect.retry({ schedule: parentTaskSyncRetry }),
              Effect.delay("1 second"),
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to update a delegated task for its parent", {
                  ...context,
                  cause,
                }),
              ),
              FiberSet.run(parentTaskSyncRetries),
            ),
          ),
        ),
      ),
    );
  });

  const activated = (yield* ServerActivation) ?? Effect.void;
  const handleRunUpdate = (stored: OrchestrationV2StoredEvent) =>
    Effect.gen(function* () {
      if (stored.event.type !== "run.updated") return;
      const run = stored.event.payload;
      const threadId = stored.event.threadId;
      // finalize writes the parent thread and startNextQueuedRun writes this
      // thread, so each takes its own thread's lock, sequentially and never
      // nested: dispatchDelegatedTaskRequest already writes child events
      // while holding the parent lock, so nesting the parent lock inside the
      // child lock here would invert that order, and the keyed executor's
      // semaphores are neither reentrant nor deadlock-aware.
      if (delegatedTaskTerminalStatus(run.status) !== null) {
        // Startup recovery cancels unsettled provider starts. A newly promoted wake must wait.
        yield* activated;
        yield* withThreadLock(threadId, finalizeDelegatedCompletionDelivery(threadId, run.id)).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to settle a delegated completion delivery", {
              threadId,
              runId: run.id,
              cause,
            }),
          ),
        );
        yield* withThreadLock(
          threadId,
          startNextQueuedRun(
            threadId,
            stored.event.type === "run.updated" && stored.event.payload.status === "failed"
              ? { failedRunId: stored.event.payload.id }
              : undefined,
          ),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to start the next queued V2 run", { threadId, cause }),
          ),
        );
        yield* withThreadLock(threadId, settleUnreadSteers(threadId, run)).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not settle follow-up delivery", {
              threadId,
              runId: run.id,
              cause,
            }),
          ),
        );
      }
      // After the queue decision: a provider failure holds the child's queued
      // wakes, and only then is the failed run the task's result.
      yield* updateDelegatedParentTask(threadId, run.id);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to react to V2 run update", {
          threadId: stored.event.threadId,
          sequence: stored.sequence,
          cause,
        }),
      ),
    );

  // Historical terminal events are already represented by the projections
  // below. Replaying the full event table on every server start delays live
  // queue promotion in proportion to the lifetime size of the database.
  const terminalEventsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  // Queue promotion can wait on a provider or a thread lock. Subscribe to run
  // updates before buffering so that wait never retains unrelated tool bodies.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          !String(stored.commandId).startsWith("command:runtime-reconcile:") &&
          ((stored.event.payload.delegatedTaskId !== undefined &&
            (stored.event.payload.status === "queued" ||
              stored.event.payload.status === "starting")) ||
            stored.event.payload.status === "completed" ||
            stored.event.payload.status === "interrupted" ||
            stored.event.payload.status === "failed" ||
            stored.event.payload.status === "cancelled" ||
            stored.event.payload.status === "rolled_back"),
      ),
      Stream.runForEach(handleRunUpdate),
      Effect.forkDetach,
    );

  // A provider roster can empty after the failed run has already finished. Any
  // new live turn can receive the reserved result as a steer, even if work remains.
  for (const eventType of ["provider-thread.updated", "provider-turn.updated"] as const) {
    yield* eventSink.stream({ afterSequence: terminalEventsAfterSequence, eventType }).pipe(
      Stream.filter(
        ({ event }) =>
          heldDelegatedWakes.has(event.threadId) &&
          ((event.type === "provider-turn.updated" && event.payload.status === "running") ||
            (event.type === "provider-thread.updated" &&
              !event.payload.pendingBackgroundTasks?.length)),
      ),
      Stream.runForEach(({ event }) =>
        withThreadLock(
          event.threadId,
          releaseHeldDelegatedWakes(event.threadId, event.type === "provider-turn.updated"),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to offer a held delegated completion", {
              threadId: event.threadId,
              cause,
            }),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }

  // The pending receipt survives acceptance after the active cohort has been cleared.
  const recoverUnreadSteers = Effect.fn("Orchestrator.recoverUnreadSteers")(function* (
    threadId: ThreadId,
  ) {
    const { turnItems } = yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["notification"],
      turnItemStatuses: ["pending"],
    });
    const runIds = turnItems.flatMap((item) =>
      isDelegatedResultItem(item) && item.runId !== null ? [item.runId] : [],
    );
    if (runIds.length === 0) return;
    const { runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], { runIds });
    for (const run of runs) {
      if (delegatedTaskTerminalStatus(run.status) !== null) {
        // The following recovery pass offers all outstanding generations, including these.
        yield* reopenUnreadDelegatedSteers(threadId, run.id, turnItems, false);
      }
    }
  });

  // Reconciliation terminal events are skipped by the live listener. Run this
  // after startup reconciliation, before effects can resume independent children.
  const recoverDelegatedTasks = Effect.gen(function* () {
    heldDelegatedWakes.clear();
    yield* projectionStore.getRecoveryThreadIds("subagent-results").pipe(
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            Effect.gen(function* () {
              yield* withCurrentParent(threadId, () => finalizeAppOwnedSubagent(threadId));
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to recover terminal app-owned subagent", {
                  childThreadId: threadId,
                  cause,
                }),
              ),
            ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect app-owned subagents during recovery", {
          cause,
        }),
      ),
    );
    yield* projectionStore.getRecoveryThreadIds("unread-steers").pipe(
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            withThreadLock(threadId, recoverUnreadSteers(threadId)).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to recover unread delegated results", {
                  threadId,
                  cause,
                }),
              ),
            ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect unread delegated results", { cause }),
      ),
    );
    yield* projectionStore.getRecoveryThreadIds("delegated-completions").pipe(
      Effect.flatMap((threadIds) =>
        Effect.forEach(
          threadIds,
          (threadId) =>
            threadDispatch
              .withLock(
                threadId,
                Effect.gen(function* () {
                  const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"]);
                  // Only the current delivery's run can settle its cohort; revisiting historical delivery runs repeatedly reloads the thread.
                  const openDeliveryMessageIds = new Set(
                    projection.runs.flatMap((run) =>
                      run.delegatedCompletion?.delivery == null
                        ? []
                        : [run.delegatedCompletion.delivery.messageId],
                    ),
                  );
                  const terminalDeliveryRunIds = projection.runs
                    .filter(
                      (run) =>
                        delegatedTaskTerminalStatus(run.status) !== null &&
                        openDeliveryMessageIds.has(run.userMessageId),
                    )
                    .map((run) => run.id);
                  for (const runId of terminalDeliveryRunIds) {
                    yield* finalizeDelegatedCompletionDelivery(threadId, runId);
                  }
                  const refreshed =
                    terminalDeliveryRunIds.length === 0
                      ? projection
                      : yield* projectionStore.getThreadRecords(threadId, ["runs"]);
                  for (const run of refreshed.runs) {
                    if (
                      run.delegatedCompletion?.delivery !== null &&
                      run.delegatedCompletion !== undefined
                    ) {
                      yield* offerDelegatedCompletionDelivery(threadId, run.id);
                    }
                  }
                }),
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to recover delegated completion delivery", {
                    threadId,
                    cause,
                  }),
                ),
              ),
          { concurrency: 8, discard: true },
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect delegated completion delivery during recovery", {
          cause,
        }),
      ),
    );
  });

  const delegatedTaskResultPending = (childThreadId: ThreadId, taskId?: NodeId) =>
    Effect.gen(function* () {
      const { controls: child, progress } = yield* readDelegatedChildControls(
        childThreadId,
        taskId === undefined ? [] : [taskId],
        { unsettled: true },
      );
      if (taskId !== undefined) {
        const progress = delegatedTaskProgressForTask(child, taskId, { unsettled: true });
        if (progress.state !== "result_available" || progress.resultRun === undefined) return true;
        const runs = delegatedTaskRuns(child, taskId);
        return yield* childAwaitsFollowUp(child, runs, progress.resultRun);
      }
      // A caller's older read saw a result; newer work since then means it is not final.
      if (progress.state !== "result_available") return true;
      if (progress.resultRun === undefined) return false;
      return yield* childAwaitsFollowUp(child, child.runs, progress.resultRun);
    }).pipe(
      Effect.mapError(
        (cause) => new OrchestratorProjectionError({ threadId: childThreadId, cause }),
      ),
    );

  const recoverDelegatedTask = (threadId: ThreadId, sourceRunId: RunId) =>
    Effect.gen(function* () {
      yield* withCurrentParent(threadId, () =>
        finalizeAppOwnedSubagent(threadId, { settledContinuationOf: sourceRunId }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to recover delegated task after restart", {
          childThreadId: threadId,
          cause,
        }),
      ),
    );

  const shellProjectionError = (cause: unknown) =>
    new OrchestratorProjectionError({ threadId: ThreadId.make("thread:shell"), cause });

  return OrchestratorV2.of({
    resumeQueuedRuns,
    recoverDelegatedTasks,
    recoverDelegatedTask,
    wasStoppedByParent,
    delegatedTaskResultPending,
    hasUnreadSteer: Effect.fn("Orchestrator.hasUnreadSteer")(
      function* (threadId: ThreadId, messageId: MessageId) {
        // The item starts completed. A provider that buffers the steer marks it pending during delivery.
        if ((yield* effectOutbox.listUnsettledSteerEffectIds(threadId, messageId)).length > 0) {
          return true;
        }
        const item = yield* projectionStore.getTurnItem({
          threadId,
          itemId: idAllocator.derive.userTurnItem({ messageId }),
        });
        return item !== null && isUnreadSteer(item);
      },
      (effect, threadId) =>
        effect.pipe(
          Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
        ),
    ),
    awaitActiveSteerDelivery,
    awaitRunInterrupt: Effect.fn("OrchestratorV2.awaitRunInterrupt")(function* (threadId, runId) {
      const signal = yield* Deferred.make<void>();
      const waiters = runInterruptWaiters.get(runId) ?? new Set<Deferred.Deferred<void>>();
      waiters.add(signal);
      runInterruptWaiters.set(runId, waiters);
      return yield* Effect.ensuring(
        Effect.gen(function* () {
          if (yield* runStopRequested(threadId, runId).pipe(Effect.orElseSucceed(() => false))) {
            return;
          }
          yield* Deferred.await(signal);
        }),
        Effect.sync(() => {
          const current = runInterruptWaiters.get(runId);
          if (current === undefined) return;
          current.delete(signal);
          if (current.size === 0) runInterruptWaiters.delete(runId);
        }),
      );
    }),
    restartContinuationPending: Effect.fn("OrchestratorV2.restartContinuationPending")(
      function (run) {
        return awaitsRestartContinuation(run).pipe(Effect.orElseSucceed(() => false));
      },
    ),
    recoveredQuestionPending: Effect.fn("OrchestratorV2.recoveredQuestionPending")(
      function (threadId, run, pendingRuntimeRequests) {
        return awaitsRecoveredQuestion(threadId, run, false, pendingRuntimeRequests).pipe(
          Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })),
        );
      },
    ),
    awaitRestartContinuation: Effect.fn("OrchestratorV2.awaitRestartContinuation")(function (run) {
      return effectOutbox.awaitSettled(`effect:restart-continuation:${run.id}`).pipe(Effect.ignore);
    }),
    dispatch: dispatchWithReceipt,
    interruptRunFollowingRestart,
    getCommandResult,
    getTimelinePage: (threadId, options) =>
      projectionStore
        .getTimelinePage(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getRunCount: (threadId) =>
      projectionStore
        .getRunCount(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getMessageCount: (threadId) =>
      projectionStore
        .getMessageCount(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getTurnItem: (input) =>
      projectionStore
        .getTurnItem(input)
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: input.threadId, cause }),
          ),
        ),
    findAppOwnedTaskThreadId: (taskId) =>
      projectionStore.findAppOwnedTaskThreadId(taskId).pipe(Effect.mapError(shellProjectionError)),
    getThreadRecords: (threadId, fields, filter) =>
      projectionStore
        .getThreadRecords(threadId, fields, filter)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadProjection: (threadId) =>
      projectionStore
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getCheckpointContext: (threadId) =>
      projectionStore
        .getCheckpointContext(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadSnapshot: (threadId) =>
      projectionStore
        .getThreadSnapshot(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadSnapshotWindow: (threadId, options) =>
      projectionStore
        .getThreadSnapshotWindow(threadId, options)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getShellSnapshot: (options) =>
      projectionStore.getShellSnapshot(options).pipe(Effect.mapError(shellProjectionError)),
    listActiveShellIndex: () =>
      projectionStore.listActiveShellIndex().pipe(Effect.mapError(shellProjectionError)),
    listActiveSubagentThreadIds: () =>
      projectionStore.listActiveSubagentThreadIds().pipe(Effect.mapError(shellProjectionError)),
    listAppOwnedChildThreadIds: (threadId) =>
      projectionStore
        .listAppOwnedChildThreadIds(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    listOlderSettledThreads: (query) =>
      projectionStore.listOlderSettledThreads(query).pipe(Effect.mapError(shellProjectionError)),
    readShellSnapshot: (options) =>
      projectionStore
        .readShellSnapshot(options)
        .pipe(
          Effect.mapError(shellProjectionError),
          Effect.map(Effect.mapError(shellProjectionError)),
        ),
    getThreadShell: (threadId) =>
      projectionStore
        .getThreadShell(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    getThreadEventSequence: (threadId) =>
      eventSink
        .latestSequence({ threadId })
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
    streamStoredEvents: eventSink.stream().pipe(
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
    streamStoredEventsFrom: (input) =>
      eventSink.stream({ ...input, bounded: true }).pipe(
        Stream.mapError(
          (cause) =>
            new OrchestratorDomainEventStreamError({
              cause,
            }),
        ),
      ),
    // Live tail only. eventSink.stream() with no cursor replays the whole
    // store from genesis first; domain-event subscribers (the awareness relay)
    // react to new activity, and startup replay made them grind through the
    // entire event history doing per-event work after every boot.
    streamDomainEvents: Stream.unwrap(
      eventSink
        .latestSequence()
        .pipe(Effect.map((latest) => eventSink.stream({ afterSequence: latest }))),
    ).pipe(
      Stream.map((stored) => stored.event),
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
  });
});

export const layer: Layer.Layer<
  OrchestratorV2,
  never,
  | CheckpointServiceV2
  | FileSystem.FileSystem
  | Path.Path
  | CommandPolicyV2
  | CommandReceiptStoreV2
  | ContextHandoffServiceV2
  | EventSinkV2
  | EffectOutbox.EffectOutboxV2
  | IdAllocatorV2
  | ProjectStore.ProjectStoreV2
  | ProviderAdapterRegistryV2
  | ProviderSessionManagerV2
  | ProviderSwitchServiceV2
  | ProjectionStoreV2
  | RuntimePolicyV2
  | ServerSettingsService
  | ThreadForkServiceV2
> = Layer.effect(OrchestratorV2, makeOrchestrator()).pipe(
  Layer.provide(threadCommandExecutorLayer),
);

const layerUnavailable: Layer.Layer<OrchestratorV2> = Layer.succeed(
  OrchestratorV2,
  OrchestratorV2.of({
    recoverDelegatedTasks: Effect.void,
    recoverDelegatedTask: () => Effect.void,
    wasStoppedByParent: () => Effect.succeed(false),
    delegatedTaskResultPending: () => Effect.succeed(false),
    hasUnreadSteer: () => Effect.succeed(false),
    awaitActiveSteerDelivery: () => Effect.void,
    restartContinuationPending: () => Effect.succeed(false),
    recoveredQuestionPending: () => Effect.succeed(false),
    awaitRunInterrupt: () => Effect.never,
    awaitRestartContinuation: () => Effect.void,
    resumeQueuedRuns: Effect.fail(
      new OrchestratorDispatchError({
        commandId: CommandId.make("command:system:resume-queued-runs"),
        commandType: "message.dispatch",
        cause: "Orchestration V2 live runtime is not configured.",
      }),
    ),
    interruptRunFollowingRestart: (command) =>
      Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    dispatch: (command) =>
      Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getCommandResult: (command) =>
      Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getTimelinePage: (threadId) => Effect.fail(new OrchestratorProjectionError({ threadId })),
    getRunCount: (threadId) => Effect.fail(new OrchestratorProjectionError({ threadId })),
    getMessageCount: (threadId) => Effect.fail(new OrchestratorProjectionError({ threadId })),
    getTurnItem: ({ threadId }) => Effect.fail(new OrchestratorProjectionError({ threadId })),
    findAppOwnedTaskThreadId: () => Effect.succeed(null),
    getThreadRecords: (threadId) => Effect.fail(new OrchestratorProjectionError({ threadId })),
    getThreadProjection: (threadId) =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getCheckpointContext: (threadId) =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getThreadSnapshot: (threadId) =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getThreadSnapshotWindow: (threadId) =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getShellSnapshot: () =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId: ThreadId.make("thread:shell"),
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    listActiveShellIndex: () =>
      Effect.fail(new OrchestratorProjectionError({ threadId: ThreadId.make("thread:shell") })),
    listAppOwnedChildThreadIds: (threadId) =>
      Effect.fail(new OrchestratorProjectionError({ threadId })),
    listActiveSubagentThreadIds: () =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId: ThreadId.make("thread:shell"),
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    listOlderSettledThreads: () =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId: ThreadId.make("thread:shell"),
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    readShellSnapshot: () =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId: ThreadId.make("thread:shell"),
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getThreadShell: (threadId) =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    getThreadEventSequence: (threadId) =>
      Effect.fail(
        new OrchestratorProjectionError({
          threadId,
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    streamStoredEvents: Stream.fail(
      new OrchestratorDomainEventStreamError({
        cause: "Orchestration V2 live runtime is not configured.",
      }),
    ),
    streamStoredEventsFrom: () =>
      Stream.fail(
        new OrchestratorDomainEventStreamError({
          cause: "Orchestration V2 live runtime is not configured.",
        }),
      ),
    streamDomainEvents: Stream.fail(
      new OrchestratorDomainEventStreamError({
        cause: "Orchestration V2 live runtime is not configured.",
      }),
    ),
  } satisfies OrchestratorV2Shape),
);
