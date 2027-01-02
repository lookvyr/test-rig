import { canRetainGroup } from "./threadGroups.ts";
import { indexReleasedThreadMessages } from "./messageSearchIndex.ts";
import {
  htmlRenderFromToolItem,
  sentMessageFromToolItem,
  visibleMessageItem,
} from "@t3tools/shared/toolOutput";
import { threadToolAttachmentIds } from "../attachmentStore.ts";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  latestUnheldRun,
  threadErrorSummary,
  usageLimitRunPresentedAsLatest,
} from "@t3tools/shared/orchestrationV2ThreadError";
import {
  applyThreadPullRequestLinkUpdate,
  threadPullRequestsOf,
} from "@t3tools/shared/threadPullRequests";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ExecutionNode,
  OrchestrationV2PlanArtifact,
  PlanId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ContextTransfer,
  OrchestrationV2DomainEvent,
  OrchestrationV2OlderSettledCount,
  OrchestrationV2OlderSettledCursor,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  MessageId,
} from "@t3tools/contracts";
import {
  IDLE_COMPACTION_TEXT,
  idleCompactionOf,
  isLiveSubagentShell,
  OrchestrationV2AppThreadJson as OrchestrationV2AppThreadJsonSchema,
  OrchestrationV2CheckpointJson as OrchestrationV2CheckpointJsonSchema,
  OrchestrationV2CheckpointScopeJson as OrchestrationV2CheckpointScopeJsonSchema,
  OrchestrationV2ContextHandoffJson as OrchestrationV2ContextHandoffJsonSchema,
  OrchestrationV2ContextTransferJson as OrchestrationV2ContextTransferJsonSchema,
  OrchestrationV2ConversationMessageJson as OrchestrationV2ConversationMessageJsonSchema,
  OrchestrationV2ExecutionNodeJson as OrchestrationV2ExecutionNodeJsonSchema,
  OrchestrationV2PlanArtifact as OrchestrationV2PlanArtifactSchema,
  OrchestrationV2ProviderSessionJson as OrchestrationV2ProviderSessionJsonSchema,
  OrchestrationV2ProviderThreadJson as OrchestrationV2ProviderThreadJsonSchema,
  OrchestrationV2ProviderTurnJson as OrchestrationV2ProviderTurnJsonSchema,
  OrchestrationV2RunAttemptJson as OrchestrationV2RunAttemptJsonSchema,
  OrchestrationV2RunJson as OrchestrationV2RunJsonSchema,
  OrchestrationV2RuntimeRequestJson as OrchestrationV2RuntimeRequestJsonSchema,
  OrchestrationV2SubagentJson as OrchestrationV2SubagentJsonSchema,
  OrchestrationV2TurnItemJson as OrchestrationV2TurnItemJsonSchema,
  orchestrationV2RunWorkStartedAt,
  RunId,
  RuntimeRequestId,
  ProviderRequestKind,
  CheckpointScopeId,
  ProjectId,
  ThreadId,
  TurnItemId,
  NodeId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  createOrchestrationV2TurnItemVisibility,
  isOrchestrationV2SupersededInterrupt,
} from "@t3tools/shared/orchestrationV2Timeline";
import {
  deriveBlockedOnThreadWait,
  derivePendingBackgroundWork,
  deriveRunningSubagentCount,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { PULL_REQUEST_WATCH_CANDIDATE_CONDITION } from "./pullRequestWatch.ts";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { isDelegatedResultItem } from "./NotificationMailbox.ts";
import {
  DELEGATED_TASK_MESSAGE_CONDITION,
  UNSETTLED_SUBAGENT_CONDITION,
  delegatedChildControlsFromProjection,
  includeDelegatedWakes,
  isDelegatedTaskMessage,
  lastExecutedRuns,
  readDelegatedRunIds,
  readStopRunIds,
  unsettledSubagentFilter,
} from "./delegatedTaskReads.ts";
import { compactHandoffItem, nativeHandoffItem, visitHandoffHistory } from "./handoffHistory.ts";
import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";
import {
  isThreadHistoryUserTurn,
  threadHistoryTurnStarts,
  THREAD_HISTORY_MAX_RAW_TURNS,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT,
  missingInterruptRequests,
} from "./threadHistoryPaging.ts";

export class ProjectionStoreApplyEventError extends Schema.TaggedError<ProjectionStoreApplyEventError>()(
  "ProjectionStoreApplyEventError",
  {
    eventType: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to apply orchestration projection event ${this.eventType}.`;
  }
}

export class ProjectionStoreSetupError extends Schema.TaggedError<ProjectionStoreSetupError>()(
  "ProjectionStoreSetupError",
  {
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Failed to initialize orchestration projection store.";
  }
}

export class ProjectionStoreThreadNotFoundError extends Schema.TaggedError<ProjectionStoreThreadNotFoundError>()(
  "ProjectionStoreThreadNotFoundError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `No orchestration projection exists for thread ${this.threadId}.`;
  }
}

export class ProjectionStoreReadError extends Schema.TaggedError<ProjectionStoreReadError>()(
  "ProjectionStoreReadError",
  {
    threadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to read orchestration projection for thread ${this.threadId}.`;
  }
}

export const ProjectionStoreV2Error = Schema.Union([
  ProjectionStoreSetupError,
  ProjectionStoreApplyEventError,
  ProjectionStoreThreadNotFoundError,
  ProjectionStoreReadError,
]);
export type ProjectionStoreV2Error = typeof ProjectionStoreV2Error.Type;

export type ProjectionRecoveryKind =
  | "queued-runs"
  | "runtime"
  | "subagent-results"
  | "delegated-questions"
  | "unread-steers"
  | "delegated-completions";

/** Persisted state needed for limit recovery, without transcript or fork history. */
export type ProjectionLimitRecoveryCandidate = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "status"
  | "lastErrorClass"
  | "latestRunId"
  | "usageLimitResetAt"
  | "archivedAt"
  | "settledOverride"
  | "pendingRuntimeRequest"
  | "latestRunCompletedAt"
  | "updatedAt"
  | "limitRecovery"
  | "snoozedUntil"
>;

/** The thread fields pull request sync reads, for a thread with at least one link. */
export type ProjectionThreadPullRequests = Pick<
  OrchestrationV2AppThread,
  | "id"
  | "projectId"
  | "lineage"
  | "takenOver"
  | "settledOverride"
  | "settledAt"
  | "pullRequests"
  | "pullRequestAssociation"
  | "pullRequestAutoLink"
>;

/** Every bound, nondeleted thread, including archived and omitted shell rows. */
export interface WorktreeOwner {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string;
  readonly active: boolean;
}

/** Thread activity needed by settlement, without transcript or fork history. */
export type ProjectionSettlementCandidate = Pick<
  OrchestrationV2ThreadShell,
  | "pullRequestAssociation"
  | "pullRequestAutoLink"
  | "id"
  | "lineage"
  | "captain"
  | "projectId"
  | "branch"
  | "worktreePath"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "settledOverride"
  | "pinnedAt"
  | "autoSettleDisabledAt"
  | "snoozedUntil"
  | "snoozedAt"
  | "latestRunId"
  | "latestRunRequestedAt"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
  | "latestUserMessageAt"
  | "status"
  | "activityRunStartedAt"
  | "activityRunStatus"
  | "pendingRuntimeRequest"
  | "pendingBackgroundTasks"
> &
  Pick<OrchestrationV2AppThread, "settleOnMerge" | "takenOver"> & {
    /** The displayed run ended on blocked tool calls and the thread has not been opened since. */
    readonly hasUnseenPermissionDenial?: boolean;
  };

const ProjectionCheckpointContext = Schema.Struct({
  runs: Schema.Array(
    OrchestrationV2RunJsonSchema.mapFields(({ id, ordinal, status }) => ({ id, ordinal, status })),
  ),
  checkpointScopes: Schema.Array(
    OrchestrationV2CheckpointScopeJsonSchema.mapFields(({ id, runId, kind, cwd }) => ({
      id,
      runId,
      kind,
      cwd,
      label: Schema.optionalKey(Schema.String),
      relativePath: Schema.optionalKey(Schema.String),
    })),
  ),
  checkpoints: Schema.Array(
    OrchestrationV2CheckpointJsonSchema.mapFields(
      ({ scopeId, runId, appRunOrdinal, ordinalWithinScope, status, ref }) => ({
        scopeId,
        runId,
        appRunOrdinal,
        ordinalWithinScope,
        status,
        ref,
      }),
    ),
  ),
});
export type ProjectionCheckpointContext = typeof ProjectionCheckpointContext.Type;
const decodeCheckpointContext = Schema.decodeUnknownEffect(ProjectionCheckpointContext);

/** Durable capture targets, without transcript or checkpoint file payloads. */
export interface ProjectionCheckpointCaptureContext {
  readonly run: OrchestrationV2Run | undefined;
  readonly rootNode: OrchestrationV2ExecutionNode | undefined;
  readonly scope: OrchestrationV2CheckpointScope | undefined;
  readonly providerThread: OrchestrationV2ProviderThread | undefined;
  readonly readyCheckpointOrdinals: ReadonlyArray<number>;
  /** What resolves the repositories the thread reaches; undefined for a side chat. */
  readonly thread:
    | { readonly projectId: ProjectId; readonly worktreePath: string | null }
    | undefined;
  /** Every repository scope the thread has recorded so far. */
  readonly repositoryScopes: ReadonlyArray<OrchestrationV2CheckpointScope>;
  /** Ready checkpoints of repository scopes, by scope and ordinal. */
  readonly repositoryCheckpoints: ReadonlyArray<{
    readonly scopeId: CheckpointScopeId;
    readonly ordinal: number;
  }>;
}

/** Exact durable targets used by interrupt, restart, and steering effects. */
export interface ProjectionProviderControlContext {
  readonly providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] | undefined;
  readonly providerTurn: OrchestrationV2ProviderTurn | undefined;
  readonly attempt: OrchestrationV2ThreadProjection["attempts"][number] | undefined;
  readonly message: OrchestrationV2ConversationMessage | undefined;
  readonly run: OrchestrationV2Run | undefined;
}

export interface ProjectionProviderControlTarget {
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId?: RunAttemptId;
  readonly messageId?: MessageId;
}

export type ProjectionRuntimeRecoveryState = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "attempts"
  | "nodes"
  | "subagents"
  | "providerSessions"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "messages"
  | "turnItems"
>;

export type ProjectionPendingNativeRequests = Pick<
  OrchestrationV2ThreadProjection,
  "runtimeRequests" | "nodes" | "turnItems"
>;

export type ProjectionThreadProviderContext = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerSessions" | "providerThreads"
>;
export interface ProjectionRuntimeResponseContext {
  readonly request: OrchestrationV2ThreadProjection["runtimeRequests"][number] | undefined;
  readonly node: OrchestrationV2ThreadProjection["nodes"][number] | undefined;
  readonly item: OrchestrationV2ThreadProjection["turnItems"][number] | undefined;
  readonly session: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
}

export interface ProjectionRecordFilter {
  readonly messageRoles?: ReadonlyArray<OrchestrationV2ConversationMessage["role"]>;
  readonly monitorNotificationsOnly?: boolean;
  readonly delegatedTaskMessagesOnly?: true;
  readonly turnItemRunId?: RunId;
  readonly messageIds?: ReadonlyArray<MessageId>;
  readonly messageRunIds?: ReadonlyArray<RunId>;
  readonly turnItemRunIds?: ReadonlyArray<RunId | null>;
  readonly runIds?: ReadonlyArray<RunId>;
  /** Stop keeps the active queue, latest runs, and runs with outstanding work. */
  readonly stopRunIds?: ReadonlyArray<RunId>;
  readonly attemptRunIds?: ReadonlyArray<RunId>;
  /** Include the newest N runs and any rows matching runStatuses. */
  readonly latestRunLimit?: number;
  readonly runForMessageId?: MessageId;
  readonly firstUserMessageItemForMessageId?: MessageId;
  readonly providerTurnAttemptIds?: ReadonlyArray<RunAttemptId>;
  readonly providerTurnStatuses?: ReadonlyArray<OrchestrationV2ProviderTurn["status"]>;
  /** Follows the first restart continuation of each selected run at every hop. */
  readonly includeRestartContinuations?: true;
  readonly runStatuses?: ReadonlyArray<OrchestrationV2Run["status"]>;
  /**
   * Keeps the thread's latest run even when `runStatuses` excludes it. A cancelled
   * run that never started (a removed or steered queued message) does not count.
   */
  readonly includeLatestRun?: true;
  /** Includes the run that executed last, even when held work resumed out of ordinal order. */
  readonly includeLatestExecutedRun?: true;
  /** Only the highest-ordinal run that started, including restart continuations. */
  readonly latestStartedRunOnly?: true;
  readonly subagentIds?: ReadonlyArray<NodeId>;
  readonly subagentRunIds?: ReadonlyArray<RunId>;
  readonly subagentStatuses?: ReadonlyArray<OrchestrationV2Subagent["status"]>;
  readonly subagentChildThreadIds?: ReadonlyArray<ThreadId>;
  /** Keep ended tasks when their run is active or their completion is still owed. */
  readonly omitSettledSubagents?: true | { readonly except: ReadonlyArray<NodeId> };
  readonly nodeIds?: ReadonlyArray<NodeId>;
  readonly providerThreadIds?: ReadonlyArray<ProviderThreadId>;
  readonly providerTurnThreadIds?: ReadonlyArray<ProviderThreadId>;
  readonly providerTurnIds?: ReadonlyArray<ProviderTurnId>;
  readonly latestProviderTurnOnly?: true;
  /** Only the provider turn whose token usage was updated last. */
  readonly latestProviderTurnUsageOnly?: true;
  readonly runtimeRequestStatuses?: ReadonlyArray<OrchestrationV2RuntimeRequest["status"]>;
  readonly contextTransferStatuses?: ReadonlyArray<OrchestrationV2ContextTransfer["status"]>;
  readonly turnItemIds?: ReadonlyArray<TurnItemId>;
  readonly turnItemNodeIds?: ReadonlyArray<NodeId>;
  readonly turnItemRequestIds?: ReadonlyArray<RuntimeRequestId>;
  readonly turnItemTypes?: ReadonlyArray<OrchestrationV2TurnItem["type"]>;
  readonly turnItemStatuses?: ReadonlyArray<OrchestrationV2TurnItem["status"]>;
}
export type ProjectionRecordField = Exclude<
  keyof OrchestrationV2ThreadProjection,
  "thread" | "updatedAt" | "visibleTurnItems"
>;
export type ProjectionRecords<K extends ProjectionRecordField> = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | K
>;

export interface ProjectionTimelinePageOptions {
  readonly afterPosition?: number;
  /** Page backward: the `limit` matches just before this position, oldest first. */
  readonly beforePosition?: number;
  readonly itemId?: TurnItemId;
  readonly view?: "messages" | "activity";
  readonly limit: number;
}
export interface ProjectionTimelinePage {
  readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem & { readonly sentByTool?: true }>;
  readonly totalItems: number;
  /** Matches exist after the page. */
  readonly hasMore: boolean;
  /** Matches exist before the page. */
  readonly hasEarlier: boolean;
}

const TIMELINE_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "user_message",
  "assistant_message",
  "proposed_plan",
]);

/** Selects one timeline page from rows in position order. */
export function selectTimelinePage<
  Row extends {
    readonly position: number;
    readonly sourceItemId: TurnItemId;
    readonly item: { readonly type: string };
  },
>(
  rows: ReadonlyArray<Row>,
  options: ProjectionTimelinePageOptions,
  isSent?: (row: Row) => boolean,
) {
  const inView = rows.filter((row) =>
    options.itemId === undefined
      ? options.view === "activity" || TIMELINE_MESSAGE_TYPES.has(row.item.type) || isSent?.(row)
      : row.sourceItemId === options.itemId,
  );
  const before = options.beforePosition ?? Number.POSITIVE_INFINITY;
  const matching =
    options.itemId === undefined
      ? inView.filter(
          (row) => row.position > (options.afterPosition ?? -1) && row.position < before,
        )
      : inView;
  const page =
    options.beforePosition === undefined
      ? matching.slice(0, options.limit)
      : matching.slice(Math.max(0, matching.length - options.limit));
  const pageStart = page[0]?.position ?? (options.afterPosition ?? -1) + 1;
  return {
    page,
    hasMore:
      options.beforePosition === undefined
        ? matching.length > page.length
        : (inView.at(-1)?.position ?? -1) >= before,
    hasEarlier: (inView[0]?.position ?? Number.POSITIVE_INFINITY) < pageStart,
  };
}

function timelinePageItem(item: OrchestrationV2TurnItem, options: ProjectionTimelinePageOptions) {
  if (options.view === "activity" || item.type !== "dynamic_tool") return item;
  // A text cursor addresses the projected message. Explicit lookups of other
  // handoff items still return the original item for activity recovery.
  return visibleMessageItem(item) ?? (options.itemId !== undefined ? item : undefined);
}

export interface ActiveShellIndexEntry extends Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "projectId"
  | "lineage"
  | "settledOverride"
  | "settledAt"
  | "pinnedAt"
  | "pinOrderKey"
  | "snoozedUntil"
> {
  readonly createdAt?: OrchestrationV2ThreadShell["createdAt"];
  readonly mayBeLive: boolean;
}

export interface ShellSnapshotOptions {
  /** Restricts targets only; archived and cross-project fork sources still load by ID. */
  readonly projectId?: ProjectId;
  readonly location?: "active" | "archive";
  /**
   * For background sweeps, not clients: skips settled threads before any of
   * their run, item or session rows are read.
   */
  readonly unsettledOnly?: boolean;
  readonly familyOf?: ThreadId;
  readonly threadIds?: ReadonlyArray<ThreadId>;
  readonly worktreePath?: string;
}

// A fork inherits its source's history before it has messages of its own,
// unless a portable handoff's budget left none of that history to deliver.
const inheritsForkConversation = ({
  thread,
  contextTransfers,
  contextHandoffs,
}: Pick<OrchestrationV2ThreadProjection, "thread" | "contextTransfers" | "contextHandoffs">) => {
  if (thread.forkedFrom?.type !== "run") return false;
  const resolution = contextTransfers.find(
    (transfer) => transfer.type === "fork" && transfer.targetThreadId === thread.id,
  )?.resolution;
  return (
    resolution?.strategy !== "portable_context" ||
    contextHandoffs.some(
      (handoff) =>
        handoff.id === resolution.contextHandoffId && (handoff.history?.messages.length ?? 0) > 0,
    )
  );
};

export interface OlderSettledThreadsQuery {
  readonly before: OrchestrationV2OlderSettledCursor;
  readonly projectIds?: ReadonlyArray<ProjectId> | undefined;
  readonly limit: number;
}

export interface OlderSettledThreadsListing {
  readonly threadIds: ReadonlyArray<ThreadId>;
  /** Only for `limit: 0`. */
  readonly counts: ReadonlyArray<OrchestrationV2OlderSettledCount>;
}

export interface ProjectionStoreV2Shape {
  readonly isRunShownByLiveFork: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  /** Attachments no surviving thread will show once this thread is deleted. */
  readonly getThreadAttachmentIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<string>, ProjectionStoreV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, ProjectionStoreV2Error>;
  readonly getRunCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getNextTurnItemOrdinal: (
    threadId: ThreadId,
  ) => Effect.Effect<number, ProjectionStoreV2Error>;
  /** One persisted turn item, or null when the thread has no such item. */
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, ProjectionStoreV2Error>;
  readonly getThreadRecords: <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<ProjectionRecords<K>, ProjectionStoreV2Error>;

  readonly apply: (
    event: OrchestrationV2DomainEvent,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, ProjectionStoreV2Error>;
  /** Older settled thread ids below a cursor, newest settle first, and per-project counts. */
  readonly listOlderSettledThreads: (
    query: OlderSettledThreadsQuery,
  ) => Effect.Effect<OlderSettledThreadsListing, ProjectionStoreV2Error>;
  readonly listActiveShellIndex: () => Effect.Effect<
    ReadonlyArray<ActiveShellIndexEntry>,
    ProjectionStoreV2Error
  >;
  readonly listActiveSubagentThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProjectionStoreV2Error
  >;
  /** Undeleted direct subagents and side chats, including archived children. */
  readonly listNestedChildren: (
    parentId: ThreadId,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>,
    ProjectionStoreV2Error
  >;
  /** Current ownership, including idle children with no outstanding task record. */
  readonly listAppOwnedChildThreadIds: (
    parentId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectionStoreV2Error>;
  /**
   * Runs the shell snapshot's SQL reads and returns the step that decodes them.
   * Callers that combine the shell with other reads run this inside their own
   * transaction and the returned decode after it commits, so the shared
   * connection is not held while thousands of rows are converted.
   */
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, ProjectionStoreV2Error>,
    ProjectionStoreV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, ProjectionStoreV2Error>;
  readonly findAppOwnedTaskThreadId: (
    taskId: NodeId,
  ) => Effect.Effect<ThreadId | null, ProjectionStoreV2Error>;
  readonly getThreadGroupMembers: (
    groupId: string,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2AppThread>, ProjectionStoreV2Error>;
  readonly getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2AppThread, ProjectionStoreV2Error>;
  readonly getLimitRecoveryCandidates: (options: {
    readonly now: DateTime.Utc;
    readonly autoResume: boolean;
    readonly snooze: boolean;
  }) => Effect.Effect<ReadonlyArray<ProjectionLimitRecoveryCandidate>, ProjectionStoreV2Error>;
  readonly listWorktreeOwners: () => Effect.Effect<
    ReadonlyArray<WorktreeOwner>,
    ProjectionStoreV2Error
  >;
  /** Every candidate, or only `threadId` when a sweep checks one thread. */
  readonly getSettlementCandidates: (
    threadId?: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ProjectionSettlementCandidate>, ProjectionStoreV2Error>;
  /**
   * Active (not deleted, not archived) threads with at least one pull request
   * link, in shell snapshot order, or only `threadId` when given. Skips run,
   * message and item reads.
   */
  readonly getThreadsWithPullRequests: (
    threadId?: ThreadId,
    options?: { readonly watchedOnly?: boolean },
  ) => Effect.Effect<ReadonlyArray<ProjectionThreadPullRequests>, ProjectionStoreV2Error>;
  readonly getTurnStartContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<
    Pick<
      OrchestrationV2ThreadProjection,
      | "thread"
      | "runs"
      | "attempts"
      | "nodes"
      | "subagents"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "messages"
      | "checkpointScopes"
      | "contextHandoffs"
      | "contextTransfers"
      | "turnItems"
    > & { readonly hasConversation: boolean },
    ProjectionStoreV2Error
  >;
  /** Estimate native history without retaining every tool result. */
  readonly sumTurnStartHistory: (
    threadId: ThreadId,
    cost: (item: OrchestrationV2TurnItem) => number,
    limit?: number,
  ) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getTurnStartHistory: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, ProjectionStoreV2Error>;
  /** A portable copy with compact activity and item identities. Null selects imported rows. */
  readonly getHandoffItems: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId | null>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, ProjectionStoreV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, ProjectionStoreV2Error>;
  readonly getRuntimeRecoveryProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionRuntimeRecoveryState, ProjectionStoreV2Error>;
  readonly getPendingNativeRequests: (
    threadId: ThreadId,
    providerTurnId: ProviderTurnId,
    retained: ReadonlyArray<RuntimeRequestId>,
  ) => Effect.Effect<ProjectionPendingNativeRequests, ProjectionStoreV2Error>;
  readonly getPlan: (
    threadId: ThreadId,
    planId: PlanId,
  ) => Effect.Effect<OrchestrationV2PlanArtifact | undefined, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest: (
    threadId: ThreadId,
    requestId: TurnItemId,
    resultId: TurnItemId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getRuntimeRequest: (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) => Effect.Effect<
    OrchestrationV2ThreadProjection["runtimeRequests"][number] | undefined,
    ProjectionStoreV2Error
  >;
  readonly getProviderControlContext: (
    threadId: ThreadId,
    target: ProjectionProviderControlTarget,
  ) => Effect.Effect<ProjectionProviderControlContext, ProjectionStoreV2Error>;
  readonly getRunningTurnContext: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Pick<ProjectionProviderControlContext, "run" | "providerThread" | "providerTurn">,
    ProjectionStoreV2Error
  >;
  readonly getThreadProviderContext: (
    threadId: ThreadId,
    targetInstanceId?: ProviderInstanceId,
  ) => Effect.Effect<ProjectionThreadProviderContext, ProjectionStoreV2Error>;
  readonly getRuntimeResponseContext: (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) => Effect.Effect<ProjectionRuntimeResponseContext, ProjectionStoreV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, ProjectionStoreV2Error>;
  readonly getCheckpointCaptureContext: (
    threadId: ThreadId,
    target: { readonly runId: RunId; readonly scopeId: CheckpointScopeId },
  ) => Effect.Effect<ProjectionCheckpointCaptureContext, ProjectionStoreV2Error>;
  readonly getRunMessage: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<OrchestrationV2ConversationMessage | undefined, ProjectionStoreV2Error>;
  /** One snapshot of the most recently executed runs, live work, named tasks and their wakes. */
  readonly getDelegatedChildControls: (
    threadId: ThreadId,
    input: { readonly taskIds: ReadonlyArray<NodeId>; readonly windowSize: number },
  ) => Effect.Effect<
    ProjectionRecords<
      | "runs"
      | "messages"
      | "subagents"
      | "providerThreads"
      | "turnItems"
      | "attempts"
      | "providerTurns"
    > & { readonly runsFloor: OrchestrationV2Run | undefined },
    ProjectionStoreV2Error
  >;
  readonly hasRunForDelegatedTask: (
    threadId: ThreadId,
    taskId: NodeId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly canStartQueuedRun: (
    threadId: ThreadId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getRecoveryThreadIds: (
    kind: ProjectionRecoveryKind,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectionStoreV2Error>;
  readonly getUnreadableThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProjectionStoreV2Error
  >;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    ProjectionStoreV2Error
  >;
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: {
      /** Row fallback for histories without turn starts. */
      readonly rowLimit: number;
      /** User-turn window, with extra anchors for the inclusive cursor and has-more check. */
      readonly userTurnLimit?: number | undefined;
      readonly anchorItemId?: TurnItemId | undefined;
      readonly anchorThreadId?: ThreadId | undefined;
      readonly requiredRunId?: RunId | undefined;
    },
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    ProjectionStoreV2Error
  >;
}

export class ProjectionStoreV2 extends Context.Service<ProjectionStoreV2, ProjectionStoreV2Shape>()(
  "t3/orchestration-v2/ProjectionStore/ProjectionStoreV2",
) {}

export const ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION = 2;

function needsRecovery(
  projection: OrchestrationV2ThreadProjection,
  kind: ProjectionRecoveryKind,
  parent?: Pick<OrchestrationV2ThreadProjection, "thread" | "subagents" | "contextTransfers">,
): boolean {
  if (
    projection.thread.deletedAt !== null &&
    !(
      kind === "subagent-results" &&
      parent?.thread.deletedAt === null &&
      parent.subagents.some(
        (task) =>
          task.origin === "app_owned" &&
          task.childThreadId === projection.thread.id &&
          ["idle", "pending", "running", "waiting"].includes(task.status),
      )
    )
  )
    return false;
  switch (kind) {
    case "queued-runs":
      return (
        projection.thread.archivedAt === null &&
        projection.runs.some((run) => run.status === "queued") &&
        !projection.runs.some((run) =>
          ["preparing", "starting", "running", "waiting"].includes(run.status),
        )
      );
    case "unread-steers":
      return projection.turnItems.some(
        (item) => item.status === "pending" && item.runId !== null && isDelegatedResultItem(item),
      );
    case "delegated-completions":
      return projection.runs.some((run) => run.delegatedCompletion?.delivery != null);
    case "delegated-questions":
      return (
        projection.thread.lineage.relationshipToParent === "subagent" &&
        projection.runtimeRequests.some(
          (request) => request.kind === "user_input" && request.status === "pending",
        )
      );
    case "subagent-results": {
      const parentThreadId = projection.thread.lineage.parentThreadId;
      return (
        projection.thread.lineage.relationshipToParent === "subagent" &&
        parentThreadId !== null &&
        (projection.thread.takenOver != null || projection.thread.forkedFrom?.type === "node") &&
        ((parent?.subagents ?? []).some(
          (task) =>
            task.origin === "app_owned" &&
            task.result === null &&
            task.status !== "cancelled" &&
            task.childThreadId === projection.thread.id &&
            projection.runs.some(
              (run) =>
                run.delegatedTaskId === task.id &&
                ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
                  run.status,
                ),
            ),
        ) ||
          (projection.thread.takenOver == null &&
            ["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
              latestUnheldRun(projection.runs)?.status ?? "idle",
            ) &&
            ![...projection.contextTransfers, ...(parent?.contextTransfers ?? [])].some(
              (transfer) =>
                transfer.type === "subagent_result" &&
                transfer.sourceThreadId === projection.thread.id &&
                transfer.targetThreadId === parentThreadId,
            )))
      );
    }
    case "runtime":
      return (
        projection.runs.some((run) =>
          ["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
        ) ||
        projection.runtimeRequests.some((request) => request.status === "pending") ||
        projection.providerSessions.some(
          (session) => session.status !== "stopped" && session.status !== "error",
        ) ||
        projection.providerThreads.some(
          (thread) =>
            thread.status === "active" || (thread.pendingBackgroundTasks?.length ?? 0) > 0,
        ) ||
        projection.turnItems.some(
          (item) =>
            ["command_execution", "dynamic_tool", "subagent"].includes(item.type) &&
            ["pending", "running", "waiting"].includes(item.status) &&
            !projection.runs.some((run) => run.id === item.runId && run.status === "rolled_back"),
        )
      );
  }
}

function upsertById<T extends { readonly id: string }>(items: ReadonlyArray<T>, next: T): Array<T> {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) {
    return [...items, next];
  }

  const updated = [...items];
  updated[index] = next;
  return updated;
}

export function upsertProviderTurn(
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  next: OrchestrationV2ProviderTurn,
): Array<OrchestrationV2ProviderTurn> {
  const current = turns.find((turn) => turn.id === next.id);
  return upsertById(turns, {
    ...next,
    ...((next.tokenUsage ?? current?.tokenUsage) === undefined
      ? {}
      : { tokenUsage: next.tokenUsage ?? current?.tokenUsage }),
  });
}

/** A stale run snapshot must not erase fields that other events recorded on the run. */
function preserveRunRecordedFields(
  current: OrchestrationV2Run | undefined,
  next: OrchestrationV2Run,
): OrchestrationV2Run {
  if (current === undefined) return next;
  return {
    ...next,
    ...(next.delegatedCompletion === undefined && current.delegatedCompletion !== undefined
      ? { delegatedCompletion: current.delegatedCompletion }
      : {}),
    ...(next.restartCancelledBackgroundWork === undefined &&
    current.restartCancelledBackgroundWork !== undefined
      ? { restartCancelledBackgroundWork: current.restartCancelledBackgroundWork }
      : {}),
    // A captain can take over a thread mid-run, after a lifecycle write read the run.
    ...(next.delegatedTaskId === undefined && current.delegatedTaskId !== undefined
      ? { delegatedTaskId: current.delegatedTaskId }
      : {}),
    // Only a submission sets the output; a lifecycle write carries it as it was when read.
    ...(current.output !== undefined ? { output: current.output } : {}),
  };
}

function preserveCompletionDelivery(
  current: OrchestrationV2Subagent | undefined,
  next: OrchestrationV2Subagent,
): OrchestrationV2Subagent {
  if (next.completionDelivery !== undefined || current?.completionDelivery === undefined) {
    return next;
  }
  return { ...next, completionDelivery: current.completionDelivery };
}

export function emptyProjection<
  Init extends Pick<
    Extract<OrchestrationV2DomainEvent, { readonly type: "thread.created" }>,
    "payload" | "occurredAt"
  >,
>(event: Init): OrchestrationV2ThreadProjection {
  return {
    thread: normalizeLegacyGroup(event.payload),
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: event.occurredAt,
  };
}

// A future queued provider has a reserved thread record but is not active until delivery.
function isQueuedProviderThreadPlaceholder(providerThread: OrchestrationV2ProviderThread): boolean {
  return (
    providerThread.status === "not_loaded" &&
    providerThread.firstRunOrdinal === null &&
    providerThread.nativeThreadRef === null &&
    providerThread.providerSessionId === null
  );
}

export function applyToProjection(
  projection: OrchestrationV2ThreadProjection,
  event: OrchestrationV2DomainEvent,
): OrchestrationV2ThreadProjection {
  const base = {
    ...projection,
    thread: {
      ...projection.thread,
      updatedAt: event.occurredAt,
    },
    updatedAt: event.occurredAt,
  };

  switch (event.type) {
    case "thread.pull-request-link-updated":
      return {
        ...base,
        thread: applyThreadPullRequestLinkUpdate(projection.thread, event.payload),
      };
    case "thread.created":
    case "thread.archived":
    case "thread.unarchived":
    case "thread.deleted":
    case "thread.settled":
    case "thread.unsettled":
    case "thread.snoozed":
    case "thread.unsnoozed":
    case "thread.auto-settle-set":
    case "thread.pinned":
    case "thread.unpinned":
    case "thread.pin-reordered":
    case "thread.active-reordered":
    case "thread.metadata-updated":
    case "thread.pull-request-synced":
    case "thread.runtime-mode-updated":
    case "thread.interaction-mode-updated":
    case "thread.model-selection-updated":
    case "thread.provider-switched":
      return {
        ...base,
        thread: normalizeLegacyGroup(event.payload),
      };
    // Visited tracking is read state, not activity: skip the updatedAt bump so
    // viewing a thread does not surface it as recently active.
    case "thread.visited":
    case "thread.marked-unread":
      return {
        ...projection,
        thread: normalizeLegacyGroup(event.payload),
      };
    case "run.created":
    case "run.updated":
      return withLocalVisibleTurnItems({
        ...base,
        runs: upsertById(
          base.runs,
          preserveRunRecordedFields(
            base.runs.find((run) => run.id === event.payload.id),
            event.payload,
          ),
        ),
      });
    case "run.background-work-cancelled":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId
            ? {
                ...run,
                restartCancelledBackgroundWork: event.payload.restartCancelledBackgroundWork,
              }
            : run,
        ),
      };
    case "run.output-submitted":
      return {
        ...base,
        runs: base.runs.map((run) =>
          run.id === event.payload.runId ? { ...run, output: event.payload.output } : run,
        ),
      };
    case "run-attempt.created":
    case "run-attempt.updated":
      return withLocalVisibleTurnItems({
        ...base,
        attempts: upsertById(base.attempts, event.payload),
      });
    case "node.updated":
      return {
        ...base,
        nodes: upsertById(base.nodes, event.payload),
      };
    case "subagent.updated":
      return {
        ...base,
        subagents: upsertById(
          base.subagents,
          preserveCompletionDelivery(
            base.subagents.find((task) => task.id === event.payload.id),
            event.payload,
          ),
        ),
      };
    case "provider-session.attached":
    case "provider-session.updated":
      return {
        ...base,
        providerSessions: upsertById(base.providerSessions, event.payload),
      };
    case "provider-session.detached":
      return {
        ...base,
        providerSessions: base.providerSessions.filter(
          (session) => session.id !== event.payload.providerSessionId,
        ),
      };
    case "provider-thread.updated":
      return {
        ...base,
        thread:
          event.payload.appThreadId === base.thread.id &&
          event.activate !== false &&
          !isQueuedProviderThreadPlaceholder(event.payload)
            ? {
                ...base.thread,
                activeProviderThreadId: event.payload.id,
              }
            : base.thread,
        providerThreads: upsertById(base.providerThreads, event.payload),
      };
    case "provider-turn.updated":
      return {
        ...base,
        providerTurns: upsertProviderTurn(base.providerTurns, event.payload),
      };
    case "runtime-request.updated":
      return {
        ...base,
        runtimeRequests: upsertById(base.runtimeRequests, event.payload),
      };
    case "message.updated":
      return {
        ...base,
        messages: upsertById(base.messages, event.payload),
      };
    case "turn-item.updated":
      return withLocalVisibleTurnItems({
        ...base,
        turnItems: upsertById(base.turnItems, event.payload),
      });
    case "plan.updated":
      return {
        ...base,
        plans: upsertById(base.plans, event.payload),
      };
    case "checkpoint-scope.created":
      return {
        ...base,
        checkpointScopes: upsertById(base.checkpointScopes, event.payload),
      };
    case "checkpoint.captured":
      return {
        ...base,
        checkpoints: upsertById(base.checkpoints, event.payload),
      };
    case "checkpoint.rollback-requested":
      return base;
    case "context-handoff.updated":
      return {
        ...base,
        contextHandoffs: upsertById(base.contextHandoffs, event.payload),
      };
    case "context-transfer.created":
    case "context-transfer.updated":
      return {
        ...base,
        contextTransfers: upsertById(base.contextTransfers, event.payload),
      };
  }
}

/**
 * Replay state for entities whose persisted projection is shared across thread bindings.
 *
 * Provider sessions are process-scoped: one session row can be bound to several app
 * threads. Updating that row changes what every bound thread reads, even though the
 * application event itself belongs to one thread stream. Keeping the binding index here
 * makes in-memory replay match the normalized SQL projection without scanning every
 * thread for every session event.
 */
export interface ProjectionReplayState {
  readonly projections: Map<ThreadId, OrchestrationV2ThreadProjection>;
  readonly providerSessionThreadIds: Map<ProviderSessionId, ReadonlySet<ThreadId>>;
  readonly providerThreadOwners: Map<
    ProviderThreadId,
    { readonly providerInstanceId: ProviderInstanceId; readonly appThreadId: ThreadId | null }
  >;
}

function makeProjectionReplayState(): ProjectionReplayState {
  return {
    projections: new Map(),
    providerSessionThreadIds: new Map(),
    providerThreadOwners: new Map(),
  };
}

function applyToProjectionReplayState(
  state: ProjectionReplayState,
  event: OrchestrationV2DomainEvent,
): boolean {
  if (event.type === "thread.created" && !state.projections.has(event.threadId)) {
    state.projections.set(event.threadId, emptyProjection(event));
    return true;
  }

  const current = state.projections.get(event.threadId);
  if (current === undefined) {
    return false;
  }

  let next = applyToProjection(current, event);
  if (event.type === "provider-session.updated") {
    const boundThreadIds = state.providerSessionThreadIds.get(event.payload.id);
    if (boundThreadIds?.has(event.threadId) !== true) {
      // The SQL projection updates the global session row but does not implicitly
      // create a thread binding for an update event.
      next = { ...next, providerSessions: current.providerSessions };
    }
  }
  state.projections.set(event.threadId, next);

  switch (event.type) {
    case "provider-thread.updated": {
      const previousOwner = state.providerThreadOwners.get(event.payload.id);
      state.providerThreadOwners.set(event.payload.id, {
        providerInstanceId: event.payload.providerInstanceId,
        appThreadId: event.payload.appThreadId,
      });
      // Match SQL's global upsert without scanning unrelated thread histories.
      for (const threadId of new Set([event.threadId, previousOwner?.appThreadId])) {
        if (threadId == null || threadId === event.payload.appThreadId) continue;
        const projection = state.projections.get(threadId);
        if (projection !== undefined)
          state.projections.set(threadId, {
            ...projection,
            providerThreads: projection.providerThreads.filter(
              (thread) => thread.id !== event.payload.id,
            ),
          });
      }
      if (event.payload.appThreadId !== null && event.payload.appThreadId !== event.threadId) {
        const ownerProjection = state.projections.get(event.payload.appThreadId);
        if (ownerProjection !== undefined)
          state.projections.set(
            event.payload.appThreadId,
            applyToProjection(ownerProjection, event),
          );
      }
      break;
    }
    case "provider-session.attached": {
      const boundThreadIds = new Set(state.providerSessionThreadIds.get(event.payload.id) ?? []);
      boundThreadIds.add(event.threadId);
      state.providerSessionThreadIds.set(event.payload.id, boundThreadIds);
      for (const threadId of boundThreadIds) {
        if (threadId === event.threadId) continue;
        const projection = state.projections.get(threadId);
        if (projection === undefined) continue;
        state.projections.set(threadId, {
          ...projection,
          providerSessions: upsertById(projection.providerSessions, event.payload),
        });
      }
      break;
    }
    case "provider-session.updated": {
      const boundThreadIds = state.providerSessionThreadIds.get(event.payload.id) ?? [];
      for (const threadId of boundThreadIds) {
        if (threadId === event.threadId) continue;
        const projection = state.projections.get(threadId);
        if (projection === undefined) continue;
        state.projections.set(threadId, {
          ...projection,
          providerSessions: upsertById(projection.providerSessions, event.payload),
        });
      }
      break;
    }
    case "provider-session.detached": {
      const boundThreadIds = new Set(
        state.providerSessionThreadIds.get(event.payload.providerSessionId) ?? [],
      );
      boundThreadIds.delete(event.threadId);
      if (boundThreadIds.size === 0) {
        state.providerSessionThreadIds.delete(event.payload.providerSessionId);
      } else {
        state.providerSessionThreadIds.set(event.payload.providerSessionId, boundThreadIds);
      }
      break;
    }
  }

  return true;
}

type PayloadRow = {
  readonly payload_json: string;
};

type ShellPendingTurnItemRow = PayloadRow & {
  readonly thread_id: string;
  readonly owning_provider_instance_id: string | null;
};

type ShellThreadRow = {
  readonly current_todo_payload_json: string | null;
  readonly thread_id: string;
  readonly payload_json: string;
  readonly forked_from_run_source_thread_id: string | null;
  readonly latest_run_id: string | null;
  readonly latest_run_status: string | null;
  readonly latest_run_requested_at: string | null;
  readonly latest_run_started_at: string | null;
  readonly latest_run_completed_at: string | null;
  readonly latest_run_stop_requested: number;
  readonly latest_run_background_wake: number;
  readonly latest_run_quiet_tools_json: string | null;
  readonly latest_run_permission_denied: number;
  readonly active_run_id: string | null;
  readonly active_run_status: string | null;
  readonly activity_run_status: string | null;
  readonly activity_run_started_at: string | null;
  readonly last_error: string | null;
  readonly terminal_failure_payload_json: string | null;
  readonly blocking_run_id: string | null;
  readonly blocking_run_requested_at: string | null;
  readonly blocking_run_started_at: string | null;
  readonly blocking_run_completed_at: string | null;
  readonly blocking_failure_payload_json: string | null;
  readonly pending_request_payload_json: string | null;
  readonly pending_secret_request_payload_json: string | null;
  readonly latest_user_message_at: string | null;
  readonly has_actionable_proposed_plan: number;
  readonly item_count: number;
  readonly runless_item_count: number;
};

type ShellRunRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly ordinal: number;
};

type SettlementThreadRow = Pick<
  ShellThreadRow,
  | "thread_id"
  | "payload_json"
  | "latest_run_id"
  | "latest_run_status"
  | "latest_run_requested_at"
  | "latest_run_started_at"
  | "latest_run_completed_at"
  | "latest_user_message_at"
> & { readonly unseen_permission_denial: number | null };

type ShellRunItemCountRow = {
  readonly thread_id: string;
  readonly run_id: string;
  readonly item_count: number;
};

const encodeIdList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export const encodeThreadPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJsonSchema),
);
const encodeThreadUpdatedAt = Schema.encodeEffect(
  OrchestrationV2AppThreadJsonSchema.fields.updatedAt,
);
const encodeRunPayload = Schema.encodeEffect(Schema.fromJsonString(OrchestrationV2RunJsonSchema));
const encodeRestartCancelledBackgroundWork = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RunJsonSchema.fields.restartCancelledBackgroundWork),
);
const encodeRunOutput = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RunJsonSchema.fields.output),
);
const encodeRunAttemptPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RunAttemptJsonSchema),
);
const encodeNodePayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ExecutionNodeJsonSchema),
);
const encodeSubagentPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2SubagentJsonSchema),
);
const encodeProviderSessionPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJsonSchema),
);
export const encodeProviderThreadPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderThreadJsonSchema),
);
const encodeProviderTurnPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ProviderTurnJsonSchema),
);
const encodeRuntimeRequestPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJsonSchema),
);
const encodeMessagePayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJsonSchema),
);
const encodePlanPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2PlanArtifactSchema),
);
const encodeTurnItemPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2TurnItemJsonSchema),
);
const encodeCheckpointScopePayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointScopeJsonSchema),
);
const encodeCheckpointPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointJsonSchema),
);
const encodeContextHandoffPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ContextHandoffJsonSchema),
);
const encodeContextTransferPayload = Schema.encodeEffect(
  Schema.fromJsonString(OrchestrationV2ContextTransferJsonSchema),
);

const decodeStoredThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJsonSchema),
);

const normalizeLegacyGroup = (thread: OrchestrationV2AppThread) =>
  thread.group == null || canRetainGroup(thread) ? thread : { ...thread, group: null };

const decodeThreadPayload = (payload: string) =>
  decodeStoredThread(payload).pipe(Effect.map(normalizeLegacyGroup));

const decodeRunPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RunJsonSchema),
);
const decodeRunAttemptPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RunAttemptJsonSchema),
);
const decodeNodePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ExecutionNodeJsonSchema),
);
const decodeSubagentPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2SubagentJsonSchema),
);
const decodeProviderSessionPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJsonSchema),
);
const decodeProviderThreadPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderThreadJsonSchema),
);
const decodeProviderTurnPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderTurnJsonSchema),
);
const decodeRuntimeRequestPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJsonSchema),
);
const decodeMessagePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJsonSchema),
);
const decodePlanArtifact = Schema.decodeUnknownEffect(OrchestrationV2PlanArtifactSchema);
const decodePlanPayload = (json: string) => decodePlanArtifact(parseEncodedPayload(json));
const decodeTurnItemPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2TurnItemJsonSchema),
);
const decodeCheckpointScopePayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointScopeJsonSchema),
);
const decodeCheckpointPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2CheckpointJsonSchema),
);
const decodeContextHandoffPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ContextHandoffJsonSchema),
);
const decodeContextTransferPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ContextTransferJsonSchema),
);

const isProjectionStoreThreadNotFoundError = Schema.is(ProjectionStoreThreadNotFoundError);
const isProjectionStoreReadError = Schema.is(ProjectionStoreReadError);

function parseEncodedPayload(json: string): Record<string, unknown> {
  return JSON.parse(json) as Record<string, unknown>;
}

function stringField(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  return typeof value === "string" ? value : String(value);
}

function nullableStringField(payload: Record<string, unknown>, field: string): string | null {
  const value = payload[field];
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === "string" ? value : String(value);
}

function booleanInt(value: boolean): 0 | 1 {
  return value ? 1 : 0;
}

const decodeRows =
  <A, E>(decode: (json: string) => Effect.Effect<A, E>, threadId: ThreadId) =>
  (rows: ReadonlyArray<PayloadRow>): Effect.Effect<Array<A>, ProjectionStoreReadError> =>
    Effect.forEach(rows, (row) => decode(row.payload_json)).pipe(
      Effect.mapError(
        (cause) =>
          new ProjectionStoreReadError({
            threadId,
            cause,
          }),
      ),
    );

function messageIdForTurnItem(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "user_message":
    case "assistant_message":
      return item.messageId;
    default:
      return null;
  }
}

function sortMessagesByTurnItemOrder(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  messageOrdinals = new Map<string, number>(),
): Array<OrchestrationV2ConversationMessage> {
  for (const turnItem of turnItems) {
    const messageId = messageIdForTurnItem(turnItem);
    if (messageId === null) {
      continue;
    }
    const existing = messageOrdinals.get(messageId);
    if (existing === undefined || turnItem.ordinal < existing) {
      messageOrdinals.set(messageId, turnItem.ordinal);
    }
  }

  return messages.toSorted((left, right) => {
    const leftOrdinal = messageOrdinals.get(left.id) ?? Number.MAX_SAFE_INTEGER;
    const rightOrdinal = messageOrdinals.get(right.id) ?? Number.MAX_SAFE_INTEGER;
    if (leftOrdinal !== rightOrdinal) {
      return leftOrdinal - rightOrdinal;
    }

    const leftCreatedAt = DateTime.toEpochMillis(left.createdAt);
    const rightCreatedAt = DateTime.toEpochMillis(right.createdAt);
    if (leftCreatedAt !== rightCreatedAt) {
      return leftCreatedAt - rightCreatedAt;
    }

    return left.id.localeCompare(right.id);
  });
}

function activeLocalTurnItems(
  projection: OrchestrationV2ThreadProjection,
): Array<OrchestrationV2ProjectedTurnItem> {
  const isVisible = createOrchestrationV2TurnItemVisibility({
    runs: projection.runs,
    attempts: projection.attempts,
    items: projection.turnItems,
  });
  return projection.turnItems.filter(isVisible).map((item, position) => ({
    position,
    visibility: "local" as const,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  }));
}

function localVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): Array<OrchestrationV2ProjectedTurnItem> {
  return activeLocalTurnItems(projection);
}

function inheritedVisibleTurnItemsFromLocalItems(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
): Array<Omit<OrchestrationV2ProjectedTurnItem, "position">> {
  return items.map((item) => ({
    visibility: "inherited" as const,
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  }));
}

function withLocalVisibleTurnItems(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection {
  return {
    ...projection,
    visibleTurnItems: localVisibleTurnItems(projection),
  };
}

function renumberVisibleTurnItems(
  rows: ReadonlyArray<Omit<OrchestrationV2ProjectedTurnItem, "position">>,
): Array<OrchestrationV2ProjectedTurnItem> {
  return rows.map((row, position) => ({ ...row, position }));
}

function makeForkMarkerTurnItem(input: {
  readonly targetProjection: Pick<OrchestrationV2ThreadProjection, "thread">;
  readonly sourceThreadId: ThreadId;
  readonly sourceRunId: NonNullable<OrchestrationV2TurnItem["runId"]>;
}): Extract<OrchestrationV2TurnItem, { type: "fork" }> {
  const createdAt = input.targetProjection.thread.createdAt;
  return {
    id: TurnItemId.make(`turn-item:fork:${input.targetProjection.thread.id}`),
    threadId: input.targetProjection.thread.id,
    runId: null,
    nodeId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: "Forked from conversation",
    startedAt: null,
    completedAt: createdAt,
    updatedAt: createdAt,
    type: "fork",
    source: { type: "run", threadId: input.sourceThreadId, runId: input.sourceRunId },
    targetThreadId: input.targetProjection.thread.id,
  };
}

export function isTurnItemAtOrBeforeRun(input: {
  readonly historyOrigin: OrchestrationV2ThreadProjection["thread"]["historyOrigin"];
  readonly itemRunId: OrchestrationV2TurnItem["runId"];
  readonly runOrdinalById: ReadonlyMap<NonNullable<OrchestrationV2TurnItem["runId"]>, number>;
  readonly sourceRunOrdinal: number;
}): boolean {
  if (input.itemRunId === null) {
    return input.historyOrigin === "v1_import";
  }
  const ordinal = input.runOrdinalById.get(input.itemRunId);
  return ordinal !== undefined && ordinal <= input.sourceRunOrdinal;
}

function visibleTurnItemsThroughRun(input: {
  readonly sourceProjection: OrchestrationV2ThreadProjection;
  readonly sourceRunId: NonNullable<OrchestrationV2TurnItem["runId"]>;
}): Array<Omit<OrchestrationV2ProjectedTurnItem, "position">> {
  const sourceRun = input.sourceProjection.runs.find((run) => run.id === input.sourceRunId);
  if (sourceRun === undefined) {
    return [];
  }

  const runOrdinalById = new Map(input.sourceProjection.runs.map((run) => [run.id, run.ordinal]));
  const inheritedPrefix = input.sourceProjection.visibleTurnItems
    .filter(
      (row) => row.item.threadId !== input.sourceProjection.thread.id || row.item.type === "fork",
    )
    .map((row) => ({
      visibility: "inherited" as const,
      sourceThreadId: row.sourceThreadId,
      sourceItemId: row.sourceItemId,
      item: row.item,
    }));
  const localPrefix = inheritedVisibleTurnItemsFromLocalItems(
    input.sourceProjection.turnItems.filter((item) => {
      if (
        isOrchestrationV2SupersededInterrupt({
          item,
          attempts: input.sourceProjection.attempts,
          items: input.sourceProjection.turnItems,
        })
      ) {
        return false;
      }
      return isTurnItemAtOrBeforeRun({
        historyOrigin: input.sourceProjection.thread.historyOrigin,
        itemRunId: item.runId,
        runOrdinalById,
        sourceRunOrdinal: sourceRun.ordinal,
      });
    }),
  );

  return [...inheritedPrefix, ...localPrefix];
}

function buildVisibleTurnItems(input: {
  readonly projection: OrchestrationV2ThreadProjection;
  readonly sourceProjection: OrchestrationV2ThreadProjection | null;
}): Array<OrchestrationV2ProjectedTurnItem> {
  const forkedFrom = input.projection.thread.forkedFrom;
  if (forkedFrom?.type !== "run" || input.sourceProjection === null) {
    return localVisibleTurnItems(input.projection);
  }

  const inherited = visibleTurnItemsThroughRun({
    sourceProjection: input.sourceProjection,
    sourceRunId: forkedFrom.runId,
  });
  const markerItem = makeForkMarkerTurnItem({
    targetProjection: input.projection,
    sourceThreadId: forkedFrom.threadId,
    sourceRunId: forkedFrom.runId,
  });
  const local = activeLocalTurnItems(input.projection).map((row) => ({
    visibility: "local" as const,
    sourceThreadId: row.sourceThreadId,
    sourceItemId: row.sourceItemId,
    item: row.item,
  }));

  return renumberVisibleTurnItems([
    ...inherited,
    {
      visibility: "synthetic",
      sourceThreadId: forkedFrom.threadId,
      sourceItemId: markerItem.id,
      item: markerItem,
    },
    ...local,
  ]);
}

export function rootPlanProgress(
  item: OrchestrationV2TurnItem | null,
): OrchestrationV2ThreadShell["planProgress"] {
  if (item?.type !== "todo_list" || item.agentId != null) return null;
  const step =
    item.steps.find((step) => step.status === "running") ??
    item.steps.find((step) => step.status === "pending");
  return step == null
    ? null
    : {
        step: step.text,
        completedSteps: item.steps.filter((step) => step.status === "completed").length,
        totalSteps: item.steps.length,
      };
}

/** A waiting secret is a human-only card, never an agent-answerable runtime request. */
function pendingRuntimeRequestSummary(
  request: OrchestrationV2ThreadProjection["runtimeRequests"][number] | null,
  card: OrchestrationV2TurnItem | null,
): OrchestrationV2ThreadShell["pendingRuntimeRequest"] {
  if (
    card?.type === "secret_request" &&
    card.nodeId !== null &&
    (request === null || request.kind === "user_input")
  ) {
    return {
      id: RuntimeRequestId.make(card.id),
      kind: "user_input",
      createdAt: card.startedAt ?? card.updatedAt,
      blocking: true,
      userOnly: true,
    };
  }
  if (request === null) return null;
  return {
    id: request.id,
    kind: request.kind,
    createdAt: request.createdAt,
    blocking: request.responseCapability.type !== "message",
    ...(request.userOnly ? { userOnly: true } : {}),
  };
}

export function threadShellFromProjection(
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadShell {
  const providerSession =
    projection.providerSessions
      .filter((session) => session.providerInstanceId === projection.thread.providerInstanceId)
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
      )[0] ?? null;
  // Our own idle compactions stay out of the shell unless they fail, so thread lists,
  // notifications and unread state keep presenting the user's last turn.
  const runs = projection.runs.filter((run) => !isSilentRunForShell(run, projection));
  const latestRun =
    usageLimitRunPresentedAsLatest(
      runs,
      projection.turnItems,
      providerSession?.lastError ?? null,
    ) ?? latestUnheldRun(runs);
  const activeRun =
    runs
      .filter(isInterruptibleRunForShell)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null;
  const activityRun =
    runs.filter(isActivityRunForShell).toSorted((left, right) => right.ordinal - left.ordinal)[0] ??
    null;
  const liveRunIds = new Set(runs.filter(isActivityRunForShell).map((run) => run.id));
  const pendingRuntimeRequest = pendingRuntimeRequestSummary(
    projection.runtimeRequests
      .filter((request) => request.status === "pending")
      .map((request) =>
        request.kind === "user_input" &&
        request.userOnly === undefined &&
        projection.turnItems.some(
          (item) =>
            item.type === "user_input_request" &&
            item.requestId === request.id &&
            item.questions.some((question) => question.isSecret),
        )
          ? { ...request, userOnly: true }
          : request,
      )
      .toSorted(
        (left, right) =>
          Number(left.kind === "user_input") - Number(right.kind === "user_input") ||
          Number(!!right.userOnly) - Number(!!left.userOnly) ||
          DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt) ||
          (right.id > left.id ? 1 : right.id < left.id ? -1 : 0),
      )[0] ?? null,
    projection.turnItems
      .filter(
        (item) =>
          item.type === "secret_request" &&
          item.status === "waiting" &&
          item.runId !== null &&
          liveRunIds.has(item.runId),
      )
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt) ||
          (right.id > left.id ? 1 : right.id < left.id ? -1 : 0),
      )[0] ?? null,
  );
  const latestUserMessage =
    projection.messages
      .filter((message) => message.role === "user" && idleCompactionOf(message) === undefined)
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
      )[0] ?? null;
  const backgroundWork = {
    latestRun,
    providerThreads: projection.providerThreads,
    turnItems: projection.turnItems,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    runs,
    pullRequests: projection.thread.pullRequests,
  };
  const pendingBackgroundTasks = derivePendingBackgroundWork(backgroundWork);
  const runningSubagentCount = deriveRunningSubagentCount(backgroundWork);
  return {
    sideOfThreadId: projection.thread.sideOfThreadId,
    pullRequestAutoLink: projection.thread.pullRequestAutoLink,
    pullRequestAssociation: projection.thread.pullRequestAssociation,
    createdBy: projection.thread.createdBy,
    creationSource: projection.thread.creationSource,
    id: projection.thread.id,
    projectId: projection.thread.projectId,
    title: projection.thread.title,
    providerInstanceId: projection.thread.providerInstanceId,
    modelSelection: projection.thread.modelSelection,
    runtimeMode: projection.thread.runtimeMode,
    ...(projection.thread.toolOverrides === undefined
      ? {}
      : { toolOverrides: projection.thread.toolOverrides }),
    interactionMode: projection.thread.interactionMode,
    branch: projection.thread.branch,
    worktreePath: projection.thread.worktreePath,
    ...(projection.thread.issues?.length ? { issues: projection.thread.issues } : {}),
    pullRequests: threadPullRequestsOf(projection.thread),
    ...(projection.thread.linkedPullRequest === undefined
      ? {}
      : { linkedPullRequest: projection.thread.linkedPullRequest }),
    ...(projection.thread.branchPullRequest === undefined
      ? {}
      : { branchPullRequest: projection.thread.branchPullRequest }),
    ...(projection.thread.group == null ? {} : { group: projection.thread.group }),
    ...(projection.thread.captain == null ? {} : { captain: projection.thread.captain }),
    ...(projection.thread.activeOrderAt === undefined
      ? {}
      : { activeOrderAt: projection.thread.activeOrderAt }),
    ...(projection.thread.activeOrderKey === undefined
      ? {}
      : { activeOrderKey: projection.thread.activeOrderKey }),
    ...(projection.thread.workflowRun === undefined
      ? {}
      : { workflowRun: projection.thread.workflowRun }),
    lineage: projection.thread.lineage,
    forkedFrom: projection.thread.forkedFrom,
    activeProviderThreadId: projection.thread.activeProviderThreadId,
    ...(projection.thread.historyOrigin === undefined
      ? {}
      : { historyOrigin: projection.thread.historyOrigin }),
    latestRunId: latestRun?.id ?? null,
    latestRunRequestedAt: latestRun?.requestedAt ?? null,
    latestRunStartedAt: latestRun?.startedAt ?? null,
    latestRunCompletedAt: latestRun?.completedAt ?? null,
    ...notificationFlags(
      latestRun != null &&
        projection.turnItems.some(
          (item) =>
            item.runId === latestRun.id &&
            item.type === "run_interrupt_request" &&
            item.status !== "cancelled",
        ),
      latestRun != null && isBackgroundWakeRunForShell(latestRun, projection),
      latestRun != null && isQuietRunForShell(latestRun, projection),
    ),
    latestRunPermissionDenied:
      latestRun?.status === "completed" && latestRun.permissionDenied === true,
    activeRunId: activeRun?.id ?? null,
    blockedOnThreadWait: deriveBlockedOnThreadWait({ activeRun, turnItems: projection.turnItems }),
    activityRunStatus: activityRun?.status ?? null,
    activityRunStartedAt:
      activityRun === null ? null : orchestrationV2RunWorkStartedAt(activityRun),
    status: latestRun?.status ?? "idle",
    ...threadErrorSummary(
      latestRootProviderFailure(latestRun, projection.turnItems),
      providerSession?.lastError ?? null,
    ),
    pendingRuntimeRequest,
    // Thread detail owns message bodies. Keeping them out of shell rows makes
    // initial hydration and streaming updates independent of transcript size.
    latestVisibleMessage: null,
    latestUserMessageAt: latestUserMessage?.updatedAt ?? null,
    hasActionableProposedPlan: projection.plans.some(
      (plan) => plan.kind === "proposed_plan" && plan.status === "active",
    ),
    pendingBackgroundTasks: [...pendingBackgroundTasks],
    ...(runningSubagentCount > 0 || pendingBackgroundTasks.some((task) => task.kind === "subagent")
      ? { runningSubagentCount }
      : {}),
    providerInstanceHistory: providerInstanceHistoryForShell({
      threadId: projection.thread.id,
      providerThreads: projection.providerThreads,
    }),
    goal: activeProviderGoalForShell(
      projection.providerThreads,
      projection.thread.activeProviderThreadId,
    ),
    itemCount: activeLocalTurnItems(projection).length,
    visibleItemCount: projection.visibleTurnItems.length,
    createdAt: projection.thread.createdAt,
    updatedAt: projection.updatedAt,
    archivedAt: projection.thread.archivedAt,
    settledOverride: projection.thread.settledOverride,
    settledAt: projection.thread.settledAt,
    unsettledAt: projection.thread.unsettledAt ?? null,
    snoozedUntil: projection.thread.snoozedUntil ?? null,
    snoozedAt: projection.thread.snoozedAt ?? null,
    worktreeCleanup: projection.thread.worktreeCleanup ?? null,
    planProgress:
      activityRun == null
        ? null
        : rootPlanProgress(
            projection.turnItems
              .filter(
                (item) =>
                  item.runId === activityRun.id &&
                  item.type === "todo_list" &&
                  item.agentId == null,
              )
              .toSorted((a, b) => b.ordinal - a.ordinal)[0] ?? null,
          ),
    pinnedAt: projection.thread.pinnedAt ?? null,

    autoSettleDisabledAt: projection.thread.autoSettleDisabledAt ?? null,
    pinOrderKey: projection.thread.pinOrderKey ?? null,
    ...(projection.thread.lastResultAt == null
      ? {}
      : { lastResultAt: projection.thread.lastResultAt }),
    lastVisitedAt: projection.thread.lastVisitedAt,
    opens: projection.thread.opens ?? null,
    titleRegeneration: projection.thread.titleRegeneration ?? null,
    limitRecovery: projection.thread.limitRecovery ?? null,
    deletedAt: projection.thread.deletedAt,
  };
}

/**
 * Provider instances that have owned this thread's root conversation, oldest
 * first. Subagent provider threads carry an owner node and are excluded so a
 * delegated Codex child does not make a Claude thread look handed off.
 */
function providerInstanceHistoryForShell(input: {
  readonly threadId: ThreadId;
  readonly providerThreads: ReadonlyArray<
    OrchestrationV2ThreadProjection["providerThreads"][number]
  >;
}): ReadonlyArray<ProviderInstanceId> {
  const history: Array<ProviderInstanceId> = [];
  for (const providerThread of input.providerThreads
    .filter((thread) => thread.appThreadId === input.threadId && thread.ownerNodeId === null)
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
        left.id.localeCompare(right.id),
    )) {
    if (!history.includes(providerThread.providerInstanceId)) {
      history.push(providerThread.providerInstanceId);
    }
  }
  return history;
}

/** The native goal lives on the provider thread that currently owns the conversation. */
function activeProviderGoalForShell(
  providerThreads: ReadonlyArray<OrchestrationV2ThreadProjection["providerThreads"][number]>,
  activeProviderThreadId: OrchestrationV2ThreadProjection["thread"]["activeProviderThreadId"],
): OrchestrationV2ThreadShell["goal"] {
  return providerThreads.find((thread) => thread.id === activeProviderThreadId)?.goal ?? null;
}

export function isSilentRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">,
): boolean {
  return (
    run.status !== "failed" &&
    projection.messages.some(
      (message) => message.id === run.userMessageId && idleCompactionOf(message) !== undefined,
    ) &&
    !projection.turnItems.some(
      (item) => item.runId === run.id && item.type === "compaction" && item.status === "failed",
    )
  );
}

const BACKGROUND_WAKE_SOURCE_KINDS = new Set(["background_task", "command", "monitor"]);

function isBackgroundWakeRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "messages">,
): boolean {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  return (
    message?.delegatedCompletion === undefined &&
    // Only progress wakes; a terminal one ("Command … finished") is the work reporting its end.
    message?.notification?.outcome === "updated" &&
    BACKGROUND_WAKE_SOURCE_KINDS.has(message.notification.source.kind) &&
    // A follow-up the user steered into the wake makes the run theirs.
    !projection.messages.some(
      (candidate) => candidate.runId === run.id && candidate.createdBy === "user",
    )
  );
}

/**
 * Routine scheduled checks that produced no visible text, attachment, steer or rendered page.
 */
export function isQuietRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages" | "turnItems">,
): boolean {
  const showedSomething = projection.turnItems.some(
    (item) =>
      item.runId === run.id &&
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      isToolReply(item),
  );
  if (projection.thread.captain != null) return run.status === "completed" && !showedSomething;
  return (
    !showedSomething &&
    run.status === "completed" &&
    projection.messages.some(
      (message) => message.id === run.userMessageId && message.scheduledTaskId !== undefined,
    ) &&
    !projection.messages.some(
      (message) =>
        message.runId === run.id &&
        message.id !== run.userMessageId &&
        (message.text.trim() !== "" || message.attachments.length > 0),
    )
  );
}

/** A rendered page or a successful send also counts as a visible reply. */
function isToolReply(item: { readonly toolName: string | null; readonly output?: unknown }) {
  return htmlRenderFromToolItem(item) !== undefined || sentMessageFromToolItem(item) !== undefined;
}

// Match migration 057. Search from the first toolName once, even if a tool returned
// a large nested transcript containing thousands of other tool calls.
function isInlineWorkOutput(payloadJson: string) {
  if (/htmlRender|"viewedImagePath"|sentMessage/i.test(payloadJson)) return true;
  const name = /"toolName":"/i.exec(payloadJson);
  return (
    name !== null &&
    /(?:delegate.task|send.to.user)"/is.test(payloadJson.slice(name.index + name[0].length))
  );
}

const decodeQuietRunTools = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ toolName: Schema.NullOr(Schema.String), output: Schema.Unknown })),
  ),
);

/** Finishes the SQL quiet check: a candidate run stays quiet unless a tool replied. */
const quietRunFromToolsJson = (json: string | null) =>
  json === null
    ? Effect.succeed(false)
    : json === "[]"
      ? Effect.succeed(true)
      : decodeQuietRunTools(json).pipe(
          Effect.map((tools) => !tools.some(isToolReply)),
          Effect.orElseSucceed(() => false),
        );

/** Preserve the compact shell payload on ordinary turns. */
function notificationFlags(stopped: boolean, progress: boolean, quiet: boolean) {
  return {
    ...(stopped ? { latestRunStopRequested: true } : {}),
    ...(progress ? { latestRunBackgroundWake: true } : {}),
    ...(quiet ? { latestRunQuiet: true } : {}),
  };
}

function isInterruptibleRunForShell(run: OrchestrationV2ThreadProjection["runs"][number]): boolean {
  return run.status === "preparing" || run.status === "starting" || run.status === "running";
}

type ShellActivityRunStatus = "preparing" | "running" | "starting" | "waiting";

function isActivityRunForShell(
  run: OrchestrationV2ThreadProjection["runs"][number],
): run is OrchestrationV2ThreadProjection["runs"][number] & {
  readonly status: ShellActivityRunStatus;
} {
  return isInterruptibleRunForShell(run) || run.status === "waiting";
}

type ShellThreadState = {
  readonly planProgress: OrchestrationV2ThreadShell["planProgress"];
  readonly thread: OrchestrationV2ThreadProjection["thread"];
  readonly latestRunId: RunId | null;
  readonly latestRunStatus: OrchestrationV2ShellThreadStatus;
  readonly latestRunRequestedAt: DateTime.Utc | null;
  readonly latestRunStartedAt: DateTime.Utc | null;
  readonly latestRunCompletedAt: DateTime.Utc | null;
  readonly latestRunStopRequested: boolean;
  readonly latestRunBackgroundWake: boolean;
  readonly latestRunQuiet: boolean;
  readonly latestRunPermissionDenied: boolean;
  readonly activeRunId: RunId | null;
  readonly blockedOnThreadWait: boolean;
  readonly activityRunStatus: ShellActivityRunStatus | null;
  readonly activityRunStartedAt: DateTime.Utc | null;
  readonly lastError: string | null;
  readonly lastErrorClass: OrchestrationV2ThreadShell["lastErrorClass"];
  readonly usageLimitResetAt: OrchestrationV2ThreadShell["usageLimitResetAt"];
  readonly pendingRuntimeRequest: OrchestrationV2ThreadShell["pendingRuntimeRequest"];
  readonly latestUserMessageAt: DateTime.Utc | null;
  readonly hasActionableProposedPlan: boolean;
  readonly pendingBackgroundTasks: OrchestrationV2ThreadShell["pendingBackgroundTasks"];
  readonly runningSubagentCount: number;
  readonly providerInstanceHistory: OrchestrationV2ThreadShell["providerInstanceHistory"];
  readonly goal: OrchestrationV2ThreadShell["goal"];
  readonly itemCount: number;
  readonly runlessItemCount: number;
  readonly updatedAt: OrchestrationV2ThreadProjection["updatedAt"];
  readonly runOrdinalById: ReadonlyMap<RunId, number>;
  readonly itemCountByRunId: ReadonlyMap<RunId, number>;
};

function shellStatusFromStoredRunStatus(status: string | null): OrchestrationV2ShellThreadStatus {
  switch (status) {
    case null:
      return "idle";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
    case "completed":
    case "interrupted":
    case "failed":
    case "cancelled":
    case "rolled_back":
      return status;
    default:
      return "failed";
  }
}

function itemCountThroughRun(input: {
  readonly state: ShellThreadState;
  readonly runId: RunId;
}): number {
  const runOrdinal = input.state.runOrdinalById.get(input.runId);
  if (runOrdinal === undefined) {
    return 0;
  }

  let count = input.state.thread.historyOrigin === "v1_import" ? input.state.runlessItemCount : 0;
  for (const [runId, itemCount] of input.state.itemCountByRunId) {
    const itemRunOrdinal = input.state.runOrdinalById.get(runId);
    if (itemRunOrdinal !== undefined && itemRunOrdinal <= runOrdinal) {
      count += itemCount;
    }
  }
  return count;
}

/**
 * Threads that some shell row forks from at a run. Only these need run
 * ordinals and per-run item counts, to count the inherited prefix, so a thread
 * nobody forked from never pays for a scan of its run history.
 */
function shellForkSourceIds(
  rows: ReadonlyArray<{ readonly forked_from_run_source_thread_id: string | null }>,
): ReadonlyArray<ThreadId> {
  return [
    ...new Set(
      rows.flatMap((row) =>
        row.forked_from_run_source_thread_id === null
          ? []
          : [ThreadId.make(row.forked_from_run_source_thread_id)],
      ),
    ),
  ];
}

function visibleItemCountForShell(input: {
  readonly threadId: ThreadId;
  readonly statesByThreadId: ReadonlyMap<ThreadId, ShellThreadState>;
  readonly seenThreadIds?: ReadonlySet<ThreadId>;
}): number {
  const state = input.statesByThreadId.get(input.threadId);
  if (state === undefined) {
    return 0;
  }

  const forkedFrom = state.thread.forkedFrom;
  if (forkedFrom?.type !== "run") {
    return state.itemCount;
  }

  const seenThreadIds = input.seenThreadIds ?? new Set<ThreadId>();
  if (seenThreadIds.has(state.thread.id)) {
    return state.itemCount;
  }

  const sourceState = input.statesByThreadId.get(forkedFrom.threadId);
  if (sourceState === undefined) {
    return state.itemCount;
  }

  const sourceForkedFrom = sourceState.thread.forkedFrom;
  const inheritedPrefixCount =
    sourceForkedFrom?.type === "run"
      ? visibleItemCountForShell({
          threadId: sourceState.thread.id,
          statesByThreadId: input.statesByThreadId,
          seenThreadIds: new Set([...seenThreadIds, state.thread.id]),
        }) - sourceState.itemCount
      : 0;

  return (
    inheritedPrefixCount +
    itemCountThroughRun({ state: sourceState, runId: forkedFrom.runId }) +
    1 +
    state.itemCount
  );
}

function shellFromState(input: {
  readonly state: ShellThreadState;
  readonly visibleItemCount: number;
}): OrchestrationV2ThreadShell {
  return {
    sideOfThreadId: input.state.thread.sideOfThreadId,
    pullRequestAutoLink: input.state.thread.pullRequestAutoLink,
    pullRequestAssociation: input.state.thread.pullRequestAssociation,
    createdBy: input.state.thread.createdBy,
    creationSource: input.state.thread.creationSource,
    id: input.state.thread.id,
    projectId: input.state.thread.projectId,
    title: input.state.thread.title,
    providerInstanceId: input.state.thread.providerInstanceId,
    modelSelection: input.state.thread.modelSelection,
    runtimeMode: input.state.thread.runtimeMode,
    ...(input.state.thread.toolOverrides === undefined
      ? {}
      : { toolOverrides: input.state.thread.toolOverrides }),
    interactionMode: input.state.thread.interactionMode,
    branch: input.state.thread.branch,
    worktreePath: input.state.thread.worktreePath,
    ...(input.state.thread.issues?.length ? { issues: input.state.thread.issues } : {}),
    pullRequests: threadPullRequestsOf(input.state.thread),
    ...(input.state.thread.linkedPullRequest === undefined
      ? {}
      : { linkedPullRequest: input.state.thread.linkedPullRequest }),
    ...(input.state.thread.branchPullRequest === undefined
      ? {}
      : { branchPullRequest: input.state.thread.branchPullRequest }),
    ...(input.state.thread.group == null ? {} : { group: input.state.thread.group }),
    ...(input.state.thread.captain == null ? {} : { captain: input.state.thread.captain }),
    ...(input.state.thread.activeOrderAt === undefined
      ? {}
      : { activeOrderAt: input.state.thread.activeOrderAt }),
    ...(input.state.thread.activeOrderKey === undefined
      ? {}
      : { activeOrderKey: input.state.thread.activeOrderKey }),
    ...(input.state.thread.workflowRun === undefined
      ? {}
      : { workflowRun: input.state.thread.workflowRun }),
    lineage: input.state.thread.lineage,
    forkedFrom: input.state.thread.forkedFrom,
    activeProviderThreadId: input.state.thread.activeProviderThreadId,
    ...(input.state.thread.historyOrigin === undefined
      ? {}
      : { historyOrigin: input.state.thread.historyOrigin }),
    latestRunId: input.state.latestRunId,
    latestRunRequestedAt: input.state.latestRunRequestedAt,
    latestRunStartedAt: input.state.latestRunStartedAt,
    latestRunCompletedAt: input.state.latestRunCompletedAt,
    ...notificationFlags(
      input.state.latestRunStopRequested,
      input.state.latestRunBackgroundWake,
      input.state.latestRunQuiet,
    ),
    latestRunPermissionDenied: input.state.latestRunPermissionDenied,
    activeRunId: input.state.activeRunId,
    blockedOnThreadWait: input.state.blockedOnThreadWait,
    activityRunStatus: input.state.activityRunStatus,
    activityRunStartedAt: input.state.activityRunStartedAt,
    status: input.state.latestRunStatus,
    lastError: input.state.lastError,
    lastErrorClass: input.state.lastErrorClass,
    usageLimitResetAt: input.state.usageLimitResetAt,
    pendingRuntimeRequest: input.state.pendingRuntimeRequest,
    latestVisibleMessage: null,
    latestUserMessageAt: input.state.latestUserMessageAt,
    hasActionableProposedPlan: input.state.hasActionableProposedPlan,
    pendingBackgroundTasks: input.state.pendingBackgroundTasks,
    ...(input.state.runningSubagentCount > 0 ||
    input.state.pendingBackgroundTasks?.some((task) => task.kind === "subagent")
      ? { runningSubagentCount: input.state.runningSubagentCount }
      : {}),
    providerInstanceHistory: input.state.providerInstanceHistory,
    goal: input.state.goal,
    itemCount: input.state.itemCount,
    visibleItemCount: input.visibleItemCount,
    createdAt: input.state.thread.createdAt,
    updatedAt: input.state.updatedAt,
    archivedAt: input.state.thread.archivedAt,
    settledOverride: input.state.thread.settledOverride,
    settledAt: input.state.thread.settledAt,
    unsettledAt: input.state.thread.unsettledAt ?? null,
    snoozedUntil: input.state.thread.snoozedUntil ?? null,
    snoozedAt: input.state.thread.snoozedAt ?? null,
    worktreeCleanup: input.state.thread.worktreeCleanup ?? null,
    planProgress: input.state.planProgress,
    pinnedAt: input.state.thread.pinnedAt ?? null,

    autoSettleDisabledAt: input.state.thread.autoSettleDisabledAt ?? null,
    pinOrderKey: input.state.thread.pinOrderKey ?? null,
    ...(input.state.thread.lastResultAt == null
      ? {}
      : { lastResultAt: input.state.thread.lastResultAt }),
    lastVisitedAt: input.state.thread.lastVisitedAt,
    opens: input.state.thread.opens ?? null,
    titleRegeneration: input.state.thread.titleRegeneration ?? null,
    limitRecovery: input.state.thread.limitRecovery ?? null,
    deletedAt: input.state.thread.deletedAt,
  };
}

export const layer: Layer.Layer<ProjectionStoreV2, never, SqlClient.SqlClient> = Layer.effect(
  ProjectionStoreV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    // For run upserts: a snapshot without `path` keeps the value another event recorded there.
    // Only a submission sets the output; a lifecycle write carries it as it was when read.
    const keepRecordedRunOutput = (payload: Statement.Fragment) => sql`
      CASE
        WHEN json_type(orchestration_v2_projection_runs.payload_json, '$.output') IS NOT NULL
        THEN json_set(
          ${payload},
          '$.output',
          json_extract(orchestration_v2_projection_runs.payload_json, '$.output')
        )
        ELSE ${payload}
      END
    `;
    const keepRecordedRunField = (payload: Statement.Fragment, path: string) => sql`
      CASE
        WHEN json_type(excluded.payload_json, ${path}) IS NULL
          AND json_type(orchestration_v2_projection_runs.payload_json, ${path}) IS NOT NULL
        THEN json_set(
          ${payload},
          ${path},
          json_extract(orchestration_v2_projection_runs.payload_json, ${path})
        )
        ELSE ${payload}
      END
    `;

    const apply: ProjectionStoreV2Shape["apply"] = (event) =>
      Effect.gen(function* () {
        switch (event.type) {
          case "thread.pull-request-link-updated": {
            const thread = yield* getThread(event.threadId);
            yield* apply({
              ...event,
              type: "thread.pull-request-synced",
              payload: applyThreadPullRequestLinkUpdate(thread, event.payload),
            });
            break;
          }
          case "thread.created":
          case "thread.archived":
          case "thread.unarchived":
          case "thread.deleted":
          case "thread.settled":
          case "thread.unsettled":
          case "thread.snoozed":
          case "thread.unsnoozed":
          case "thread.auto-settle-set":
          case "thread.pinned":
          case "thread.unpinned":
          case "thread.pin-reordered":
          case "thread.active-reordered":
          case "thread.visited":
          case "thread.marked-unread":
          case "thread.metadata-updated":
          case "thread.pull-request-synced":
          case "thread.runtime-mode-updated":
          case "thread.interaction-mode-updated":
          case "thread.model-selection-updated":
          case "thread.provider-switched": {
            // Give-back is a metadata event. While hidden, the worker's messages were
            // intentionally omitted by the FTS triggers, including those of a new delegate.
            const released =
              event.type === "thread.metadata-updated" &&
              event.payload.takenOver === null &&
              event.payload.lineage.relationshipToParent !== "subagent" &&
              (yield* sql`SELECT 1 FROM orchestration_v2_projection_threads
                WHERE thread_id = ${event.threadId}
                AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'`)
                .length > 0;
            const payloadJson = yield* encodeThreadPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id,
                project_id,
                title,
                default_provider,
                provider_instance_id,
                runtime_mode,
                interaction_mode,
                active_provider_thread_id,
                created_at,
                updated_at,
                archived_at,
                deleted_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.projectId},
                ${event.payload.title},
                ${event.payload.providerInstanceId},
                ${event.payload.providerInstanceId},
                ${event.payload.runtimeMode},
                ${event.payload.interactionMode},
                ${event.payload.activeProviderThreadId},
                ${stringField(payload, "createdAt")},
                ${stringField(payload, "updatedAt")},
                ${nullableStringField(payload, "archivedAt")},
                ${nullableStringField(payload, "deletedAt")},
                ${payloadJson}
              )
              ON CONFLICT(thread_id)
              DO UPDATE SET
                project_id = excluded.project_id,
                title = excluded.title,
                default_provider = excluded.default_provider,
                provider_instance_id = excluded.provider_instance_id,
                runtime_mode = excluded.runtime_mode,
                interaction_mode = excluded.interaction_mode,
                active_provider_thread_id = excluded.active_provider_thread_id,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                archived_at = excluded.archived_at,
                deleted_at = excluded.deleted_at,
                payload_json = excluded.payload_json
            `;
            if (released) yield* indexReleasedThreadMessages(sql, event.payload.id);
            break;
          }
          case "run.created":
          case "run.updated": {
            const payloadJson = yield* encodeRunPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_runs (
                run_id,
                thread_id,
                ordinal,
                provider,
                provider_instance_id,
                provider_thread_id,
                status,
                requested_at,
                completed_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.ordinal},
                ${event.payload.providerInstanceId},
                ${event.payload.providerInstanceId},
                ${event.payload.providerThreadId},
                ${event.payload.status},
                ${stringField(payload, "requestedAt")},
                ${nullableStringField(payload, "completedAt")},
                ${payloadJson}
              )
              ON CONFLICT(run_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                ordinal = excluded.ordinal,
                provider = excluded.provider,
                provider_instance_id = excluded.provider_instance_id,
                provider_thread_id = excluded.provider_thread_id,
                status = excluded.status,
                requested_at = excluded.requested_at,
                completed_at = excluded.completed_at,
                payload_json = ${keepRecordedRunOutput(
                  keepRecordedRunField(
                    keepRecordedRunField(
                      keepRecordedRunField(sql`excluded.payload_json`, "$.delegatedCompletion"),
                      "$.delegatedTaskId",
                    ),
                    "$.restartCancelledBackgroundWork",
                  ),
                )}
            `;
            break;
          }
          case "run.output-submitted": {
            // Only this field changes, so a concurrent lifecycle write is never regressed.
            const outputJson = yield* encodeRunOutput(event.payload.output);
            yield* sql`
              UPDATE orchestration_v2_projection_runs
              SET payload_json = json_set(payload_json, '$.output', json(${outputJson}))
              WHERE run_id = ${event.payload.runId} AND thread_id = ${event.threadId}
            `;
            break;
          }
          case "run.background-work-cancelled": {
            // Only this field changes, so a concurrent lifecycle write is never regressed.
            const workJson = yield* encodeRestartCancelledBackgroundWork(
              event.payload.restartCancelledBackgroundWork,
            );
            yield* sql`
              UPDATE orchestration_v2_projection_runs
              SET payload_json = json_set(
                payload_json,
                '$.restartCancelledBackgroundWork',
                json(${workJson})
              )
              WHERE run_id = ${event.payload.runId} AND thread_id = ${event.threadId}
            `;
            break;
          }
          case "run-attempt.created":
          case "run-attempt.updated": {
            const payloadJson = yield* encodeRunAttemptPayload(event.payload);
            yield* sql`
              INSERT INTO orchestration_v2_projection_run_attempts (
                attempt_id,
                thread_id,
                run_id,
                attempt_ordinal,
                root_node_id,
                provider,
                provider_instance_id,
                provider_thread_id,
                provider_turn_id,
                status,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.threadId},
                ${event.payload.runId},
                ${event.payload.attemptOrdinal},
                ${event.payload.rootNodeId},
                ${event.payload.providerInstanceId},
                ${event.payload.providerInstanceId},
                ${event.payload.providerThreadId},
                ${event.payload.providerTurnId},
                ${event.payload.status},
                ${payloadJson}
              )
              ON CONFLICT(attempt_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                attempt_ordinal = excluded.attempt_ordinal,
                root_node_id = excluded.root_node_id,
                provider = excluded.provider,
                provider_instance_id = excluded.provider_instance_id,
                provider_thread_id = excluded.provider_thread_id,
                provider_turn_id = excluded.provider_turn_id,
                status = excluded.status,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "node.updated": {
            const payloadJson = yield* encodeNodePayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_nodes (
                node_id,
                thread_id,
                run_id,
                parent_node_id,
                root_node_id,
                kind,
                status,
                provider_thread_id,
                provider_turn_id,
                runtime_request_id,
                checkpoint_scope_id,
                started_at,
                completed_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.runId},
                ${event.payload.parentNodeId},
                ${event.payload.rootNodeId},
                ${event.payload.kind},
                ${event.payload.status},
                ${event.payload.providerThreadId},
                ${event.payload.providerTurnId},
                ${event.payload.runtimeRequestId},
                ${event.payload.checkpointScopeId},
                ${nullableStringField(payload, "startedAt")},
                ${nullableStringField(payload, "completedAt")},
                ${payloadJson}
              )
              ON CONFLICT(node_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                parent_node_id = excluded.parent_node_id,
                root_node_id = excluded.root_node_id,
                kind = excluded.kind,
                status = excluded.status,
                provider_thread_id = excluded.provider_thread_id,
                provider_turn_id = excluded.provider_turn_id,
                runtime_request_id = excluded.runtime_request_id,
                checkpoint_scope_id = excluded.checkpoint_scope_id,
                started_at = excluded.started_at,
                completed_at = excluded.completed_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "subagent.updated": {
            const payloadJson = yield* encodeSubagentPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_subagents (
                subagent_id,
                thread_id,
                run_id,
                parent_node_id,
                provider,
                driver,
                provider_instance_id,
                provider_thread_id,
                child_thread_id,
                origin,
                status,
                started_at,
                completed_at,
                updated_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.runId},
                ${event.payload.parentNodeId},
                ${event.payload.providerInstanceId},
                ${event.payload.driver},
                ${event.payload.providerInstanceId},
                ${event.payload.providerThreadId},
                ${event.payload.childThreadId},
                ${event.payload.origin},
                ${event.payload.status},
                ${nullableStringField(payload, "startedAt")},
                ${nullableStringField(payload, "completedAt")},
                ${stringField(payload, "updatedAt")},
                ${payloadJson}
              )
              ON CONFLICT(subagent_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                parent_node_id = excluded.parent_node_id,
                provider = excluded.provider,
                driver = excluded.driver,
                provider_instance_id = excluded.provider_instance_id,
                provider_thread_id = excluded.provider_thread_id,
                child_thread_id = excluded.child_thread_id,
                origin = excluded.origin,
                status = excluded.status,
                started_at = excluded.started_at,
                completed_at = excluded.completed_at,
                updated_at = excluded.updated_at,
                payload_json = CASE
                  WHEN json_type(excluded.payload_json, '$.completionDelivery') IS NULL
                    AND json_type(orchestration_v2_projection_subagents.payload_json, '$.completionDelivery') IS NOT NULL
                  THEN json_set(
                    excluded.payload_json,
                    '$.completionDelivery',
                    json_extract(
                      orchestration_v2_projection_subagents.payload_json,
                      '$.completionDelivery'
                    )
                  )
                  ELSE excluded.payload_json
                END
            `;
            break;
          }
          case "provider-session.attached":
          case "provider-session.updated": {
            const payloadJson = yield* encodeProviderSessionPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_provider_sessions (
                provider_session_id,
                thread_id,
                provider,
                driver,
                provider_instance_id,
                status,
                model,
                updated_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.threadId},
                ${event.payload.providerInstanceId},
                ${event.payload.driver},
                ${event.payload.providerInstanceId},
                ${event.payload.status},
                ${event.payload.model},
                ${stringField(payload, "updatedAt")},
                ${payloadJson}
              )
              ON CONFLICT(provider_session_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                provider = excluded.provider,
                driver = excluded.driver,
                provider_instance_id = excluded.provider_instance_id,
                status = excluded.status,
                model = excluded.model,
                updated_at = excluded.updated_at,
                payload_json = excluded.payload_json
            `;
            if (event.type === "provider-session.attached") {
              yield* sql`
                INSERT OR IGNORE INTO orchestration_v2_projection_provider_session_bindings (
                  provider_session_id,
                  thread_id
                )
                VALUES (${event.payload.id}, ${event.threadId})
              `;
            }
            break;
          }
          case "provider-session.detached": {
            yield* sql`
              DELETE FROM orchestration_v2_projection_provider_session_bindings
              WHERE provider_session_id = ${event.payload.providerSessionId}
                AND thread_id = ${event.threadId}
            `;
            break;
          }
          case "provider-thread.updated": {
            const payloadJson = yield* encodeProviderThreadPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_provider_threads (
                provider_thread_id,
                thread_id,
                owner_node_id,
                provider,
                driver,
                provider_instance_id,
                provider_session_id,
                status,
                first_run_ordinal,
                last_run_ordinal,
                updated_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.appThreadId},
                ${event.payload.ownerNodeId},
                ${event.payload.providerInstanceId},
                ${event.payload.driver},
                ${event.payload.providerInstanceId},
                ${event.payload.providerSessionId},
                ${event.payload.status},
                ${event.payload.firstRunOrdinal},
                ${event.payload.lastRunOrdinal},
                ${stringField(payload, "updatedAt")},
                ${payloadJson}
              )
              ON CONFLICT(provider_thread_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                owner_node_id = excluded.owner_node_id,
                provider = excluded.provider,
                driver = excluded.driver,
                provider_instance_id = excluded.provider_instance_id,
                provider_session_id = excluded.provider_session_id,
                status = excluded.status,
                first_run_ordinal = excluded.first_run_ordinal,
                last_run_ordinal = excluded.last_run_ordinal,
                updated_at = excluded.updated_at,
                payload_json = excluded.payload_json
            `;
            if (
              event.payload.appThreadId !== null &&
              event.activate !== false &&
              !isQueuedProviderThreadPlaceholder(event.payload)
            ) {
              const threadRows = yield* sql<PayloadRow>`
                SELECT payload_json
                FROM orchestration_v2_projection_threads
                WHERE thread_id = ${event.payload.appThreadId}
                LIMIT 1
              `;
              const threadRow = threadRows[0];
              if (threadRow !== undefined) {
                const thread = yield* decodeThreadPayload(threadRow.payload_json);
                const updatedThread = {
                  ...thread,
                  activeProviderThreadId: event.payload.id,
                  updatedAt: event.payload.updatedAt,
                };
                const updatedThreadPayloadJson = yield* encodeThreadPayload(updatedThread);
                yield* sql`
                  UPDATE orchestration_v2_projection_threads
                  SET
                    active_provider_thread_id = ${event.payload.id},
                    updated_at = ${stringField(parseEncodedPayload(updatedThreadPayloadJson), "updatedAt")},
                    payload_json = ${updatedThreadPayloadJson}
                  WHERE thread_id = ${event.payload.appThreadId}
                `;
              }
            }
            break;
          }
          case "provider-turn.updated": {
            const existingRows =
              event.payload.tokenUsage === undefined
                ? yield* sql<PayloadRow>`
                    SELECT payload_json
                    FROM orchestration_v2_projection_provider_turns
                    WHERE provider_turn_id = ${event.payload.id}
                    LIMIT 1
                  `
                : [];
            const existing = existingRows[0];
            const providerTurn =
              existing === undefined
                ? event.payload
                : upsertProviderTurn(
                    [yield* decodeProviderTurnPayload(existing.payload_json)],
                    event.payload,
                  )[0]!;
            const payloadJson = yield* encodeProviderTurnPayload(providerTurn);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_provider_turns (
                provider_turn_id,
                thread_id,
                provider_thread_id,
                node_id,
                run_attempt_id,
                ordinal,
                status,
                started_at,
                completed_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.threadId},
                ${providerTurn.providerThreadId},
                ${providerTurn.nodeId},
                ${providerTurn.runAttemptId},
                ${providerTurn.ordinal},
                ${providerTurn.status},
                ${nullableStringField(payload, "startedAt")},
                ${nullableStringField(payload, "completedAt")},
                ${payloadJson}
              )
              ON CONFLICT(provider_turn_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                provider_thread_id = excluded.provider_thread_id,
                node_id = excluded.node_id,
                run_attempt_id = excluded.run_attempt_id,
                ordinal = excluded.ordinal,
                status = excluded.status,
                started_at = excluded.started_at,
                completed_at = excluded.completed_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "runtime-request.updated": {
            const payloadJson = yield* encodeRuntimeRequestPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_runtime_requests (
                runtime_request_id,
                thread_id,
                node_id,
                provider_turn_id,
                kind,
                status,
                created_at,
                resolved_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.threadId},
                ${event.payload.nodeId},
                ${event.payload.providerTurnId},
                ${event.payload.kind},
                ${event.payload.status},
                ${stringField(payload, "createdAt")},
                ${nullableStringField(payload, "resolvedAt")},
                ${payloadJson}
              )
              ON CONFLICT(runtime_request_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                node_id = excluded.node_id,
                provider_turn_id = excluded.provider_turn_id,
                kind = excluded.kind,
                status = excluded.status,
                created_at = excluded.created_at,
                resolved_at = excluded.resolved_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "message.updated": {
            const payloadJson = yield* encodeMessagePayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_messages (
                message_id,
                thread_id,
                run_id,
                node_id,
                role,
                streaming,
                created_at,
                updated_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.runId},
                ${event.payload.nodeId},
                ${event.payload.role},
                ${booleanInt(event.payload.streaming)},
                ${stringField(payload, "createdAt")},
                ${stringField(payload, "updatedAt")},
                ${payloadJson}
              )
              ON CONFLICT(message_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                node_id = excluded.node_id,
                role = excluded.role,
                streaming = excluded.streaming,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "plan.updated": {
            const payloadJson = yield* encodePlanPayload(event.payload);
            yield* sql`
              INSERT INTO orchestration_v2_projection_plans (
                plan_id,
                thread_id,
                run_id,
                node_id,
                kind,
                status,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.runId},
                ${event.payload.nodeId},
                ${event.payload.kind},
                ${event.payload.status},
                ${payloadJson}
              )
              ON CONFLICT(plan_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                node_id = excluded.node_id,
                kind = excluded.kind,
                status = excluded.status,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "turn-item.updated": {
            const payloadJson = yield* encodeTurnItemPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_turn_items (
                turn_item_id,
                thread_id,
                run_id,
                node_id,
                provider_thread_id,
                provider_turn_id,
                parent_item_id,
                ordinal,
                type,
                status,
                updated_at,
                inline_work_output,
                has_sent_message,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.runId},
                ${event.payload.nodeId},
                ${event.payload.providerThreadId},
                ${event.payload.providerTurnId},
                ${event.payload.parentItemId},
                ${event.payload.ordinal},
                ${event.payload.type},
                ${event.payload.status},
                ${stringField(payload, "updatedAt")},
                ${event.payload.type === "dynamic_tool" && isInlineWorkOutput(payloadJson) ? 1 : 0},
                ${event.payload.type === "dynamic_tool" && event.payload.status === "completed" && sentMessageFromToolItem(event.payload) !== undefined ? 1 : 0},
                ${payloadJson}
              )
              ON CONFLICT(turn_item_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                node_id = excluded.node_id,
                provider_thread_id = excluded.provider_thread_id,
                provider_turn_id = excluded.provider_turn_id,
                parent_item_id = excluded.parent_item_id,
                ordinal = excluded.ordinal,
                type = excluded.type,
                status = excluded.status,
                updated_at = excluded.updated_at,
                inline_work_output = excluded.inline_work_output,
                has_sent_message = excluded.has_sent_message,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "checkpoint-scope.created": {
            const payloadJson = yield* encodeCheckpointScopePayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_checkpoint_scopes (
                scope_id,
                thread_id,
                run_id,
                node_id,
                parent_scope_id,
                provider_thread_id,
                kind,
                ordinal_within_parent,
                advances_app_run_count,
                created_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.runId},
                ${event.payload.nodeId},
                ${event.payload.parentScopeId},
                ${event.payload.providerThreadId},
                ${event.payload.kind},
                ${event.payload.ordinalWithinParent},
                ${booleanInt(event.payload.advancesAppRunCount)},
                ${stringField(payload, "createdAt")},
                ${payloadJson}
              )
              ON CONFLICT(scope_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                run_id = excluded.run_id,
                node_id = excluded.node_id,
                parent_scope_id = excluded.parent_scope_id,
                provider_thread_id = excluded.provider_thread_id,
                kind = excluded.kind,
                ordinal_within_parent = excluded.ordinal_within_parent,
                advances_app_run_count = excluded.advances_app_run_count,
                created_at = excluded.created_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "checkpoint.captured": {
            const payloadJson = yield* encodeCheckpointPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_checkpoints (
                checkpoint_id,
                thread_id,
                scope_id,
                run_id,
                node_id,
                parent_checkpoint_id,
                ordinal_within_scope,
                app_run_ordinal,
                status,
                captured_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.scopeId},
                ${event.payload.runId},
                ${event.payload.nodeId},
                ${event.payload.parentCheckpointId},
                ${event.payload.ordinalWithinScope},
                ${event.payload.appRunOrdinal},
                ${event.payload.status},
                ${stringField(payload, "capturedAt")},
                ${payloadJson}
              )
              ON CONFLICT(checkpoint_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                scope_id = excluded.scope_id,
                run_id = excluded.run_id,
                node_id = excluded.node_id,
                parent_checkpoint_id = excluded.parent_checkpoint_id,
                ordinal_within_scope = excluded.ordinal_within_scope,
                app_run_ordinal = excluded.app_run_ordinal,
                status = excluded.status,
                captured_at = excluded.captured_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "checkpoint.rollback-requested":
            break;
          case "context-handoff.updated": {
            const payloadJson = yield* encodeContextHandoffPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_context_handoffs (
                context_handoff_id,
                thread_id,
                target_run_id,
                to_provider_thread_id,
                strategy,
                status,
                updated_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.threadId},
                ${event.payload.targetRunId},
                ${event.payload.toProviderThreadId},
                ${event.payload.strategy},
                ${event.payload.status},
                ${stringField(payload, "updatedAt")},
                ${payloadJson}
              )
              ON CONFLICT(context_handoff_id)
              DO UPDATE SET
                thread_id = excluded.thread_id,
                target_run_id = excluded.target_run_id,
                to_provider_thread_id = excluded.to_provider_thread_id,
                strategy = excluded.strategy,
                status = excluded.status,
                updated_at = excluded.updated_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
          case "context-transfer.created":
          case "context-transfer.updated": {
            const payloadJson = yield* encodeContextTransferPayload(event.payload);
            const payload = parseEncodedPayload(payloadJson);
            yield* sql`
              INSERT INTO orchestration_v2_projection_context_transfers (
                context_transfer_id,
                source_thread_id,
                target_thread_id,
                target_run_id,
                type,
                status,
                source_provider,
                target_provider,
                source_provider_instance_id,
                target_provider_instance_id,
                updated_at,
                payload_json
              )
              VALUES (
                ${event.payload.id},
                ${event.payload.sourceThreadId},
                ${event.payload.targetThreadId},
                ${event.payload.targetRunId},
                ${event.payload.type},
                ${event.payload.status},
                ${event.payload.sourceProviderInstanceId},
                ${event.payload.targetProviderInstanceId},
                ${event.payload.sourceProviderInstanceId},
                ${event.payload.targetProviderInstanceId},
                ${stringField(payload, "updatedAt")},
                ${payloadJson}
              )
              ON CONFLICT(context_transfer_id)
              DO UPDATE SET
                source_thread_id = excluded.source_thread_id,
                target_thread_id = excluded.target_thread_id,
                target_run_id = excluded.target_run_id,
                type = excluded.type,
                status = excluded.status,
                source_provider = excluded.source_provider,
                target_provider = excluded.target_provider,
                source_provider_instance_id = excluded.source_provider_instance_id,
                target_provider_instance_id = excluded.target_provider_instance_id,
                updated_at = excluded.updated_at,
                payload_json = excluded.payload_json
            `;
            break;
          }
        }

        if (
          event.type !== "thread.created" &&
          event.type !== "thread.archived" &&
          event.type !== "thread.unarchived" &&
          event.type !== "thread.deleted" &&
          event.type !== "thread.settled" &&
          event.type !== "thread.unsettled" &&
          event.type !== "thread.snoozed" &&
          event.type !== "thread.unsnoozed" &&
          event.type !== "thread.auto-settle-set" &&
          event.type !== "thread.pinned" &&
          event.type !== "thread.unpinned" &&
          event.type !== "thread.pin-reordered" &&
          event.type !== "thread.visited" &&
          event.type !== "thread.marked-unread" &&
          event.type !== "thread.metadata-updated" &&
          event.type !== "thread.runtime-mode-updated" &&
          event.type !== "thread.interaction-mode-updated" &&
          event.type !== "thread.model-selection-updated" &&
          event.type !== "thread.provider-switched"
        ) {
          // Only the activity timestamp changes. This runs for every streamed
          // run, node and turn-item event, so the thread row is patched in place
          // instead of being read, decoded and re-encoded each time.
          const updatedAt = yield* encodeThreadUpdatedAt(event.occurredAt);
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET
              updated_at = ${updatedAt},
              payload_json = json_set(payload_json, '$.updatedAt', ${updatedAt})
            WHERE thread_id = ${event.threadId}
          `;
        }
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectionStoreApplyEventError({
              eventType: event.type,
              cause,
            }),
        ),
      );

    const runIdsMatch = (
      threadId: ThreadId,
      ids: ReadonlyArray<RunId>,
      includeContinuations?: true,
    ) => {
      const knownIds = sql`SELECT value FROM json_each(${encodeIdList(ids)})`;
      if (includeContinuations !== true) return sql`AND run_id IN (${knownIds})`;
      // Full run reads are in ordinal order, so the first continuation wins if a run has two.
      // The unary + removes the CTE column's TEXT affinity so SQLite seeks both index keys.
      return sql`AND run_id IN (
        WITH RECURSIVE run_chain(run_id) AS (
          SELECT run_id FROM orchestration_v2_projection_runs
          WHERE +thread_id = ${threadId} AND run_id IN (${knownIds})
          UNION
          SELECT (
            SELECT continuation.run_id
            FROM orchestration_v2_projection_runs AS continuation
              INDEXED BY orchestration_v2_projection_runs_restart_continuation_idx
            WHERE continuation.thread_id = ${threadId} AND json_valid(continuation.payload_json)
              AND json_extract(continuation.payload_json, '$.restartContinuationOfRunId') = +run_chain.run_id
            ORDER BY continuation.ordinal ASC LIMIT 1
          ) FROM run_chain WHERE run_chain.run_id IS NOT NULL
        )
        SELECT run_id FROM run_chain WHERE run_id IS NOT NULL
      )`;
    };

    // With an exact id, use its index and check thread membership on those rows.
    // Otherwise SQLite may scan the whole thread just to preserve the sort order.
    const threadColumn = (ids: ReadonlyArray<unknown> | undefined) =>
      ids === undefined ? sql`thread_id` : sql`+thread_id`;

    const unsettledSubagentIds = (
      threadId: ThreadId,
      omit: ProjectionRecordFilter["omitSettledSubagents"],
    ) =>
      omit === undefined
        ? sql``
        : sql`AND rowid IN (
      SELECT rowid FROM orchestration_v2_projection_subagents
        INDEXED BY orchestration_v2_projection_subagents_unsettled_idx
      WHERE thread_id = ${threadId} AND ${sql.literal(UNSETTLED_SUBAGENT_CONDITION)}
      UNION ALL
      SELECT task.rowid FROM orchestration_v2_projection_runs AS run
      CROSS JOIN orchestration_v2_projection_subagents AS task
        ON task.thread_id = run.thread_id AND task.run_id = run.run_id
      WHERE run.thread_id = ${threadId}
        AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      ${
        omit === true
          ? sql``
          : sql`
        UNION ALL
        SELECT rowid FROM orchestration_v2_projection_subagents
        WHERE subagent_id IN (SELECT value FROM json_each(${encodeIdList(omit.except)}))
      `
      }
    )`;

    const readCanonicalProjection = (
      threadId: ThreadId,
      window?: {
        readonly rowLimit: number;
        readonly userTurnLimit?: number | undefined;
        readonly anchorItemId?: TurnItemId | undefined;
        readonly requiredRunId?: RunId | undefined;
        readonly suppressLocal?: boolean | undefined;
      },
      fields?: ReadonlyArray<ProjectionRecordField>,
      filter?: ProjectionRecordFilter & { readonly ancestorThroughRunId?: RunId },
    ) =>
      Effect.gen(function* () {
        const threadRows = yield* sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId}
          LIMIT 1
        `;
        const threadRow = threadRows[0];
        if (!threadRow) {
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        }

        const stopRunIds =
          filter?.stopRunIds === undefined
            ? undefined
            : yield* readStopRunIds(sql, threadId, filter.stopRunIds);
        const selectedRunIds = stopRunIds ?? filter?.runIds;
        const attemptRunIds = stopRunIds ?? filter?.attemptRunIds;
        const boundedTurnItemRows =
          fields !== undefined && !fields.includes("turnItems")
            ? []
            : window === undefined
              ? yield* sql<PayloadRow>`
                SELECT payload_json
                FROM orchestration_v2_projection_turn_items
                ${filter?.ancestorThroughRunId === undefined ? sql`` : sql`INDEXED BY orchestration_v2_projection_turn_items_window_ordinal_idx`}
                WHERE ${threadColumn(filter?.turnItemIds ?? filter?.turnItemNodeIds)} = ${threadId}
                  ${
                    filter?.ancestorThroughRunId === undefined
                      ? sql``
                      : // The covering index skips later payloads. Stored fork markers and
                        // runless imports can belong to the prefix regardless of run order.
                        sql`AND inline_work_output >= 0 AND (
                          type = 'fork' OR run_id IS NULL OR run_id IN (
                            SELECT run_id FROM orchestration_v2_projection_runs
                            WHERE thread_id = ${threadId} AND ordinal <= (
                              SELECT ordinal FROM orchestration_v2_projection_runs
                              WHERE thread_id = ${threadId} AND run_id = ${filter.ancestorThroughRunId}
                            )
                          )
                        )`
                  }
                  ${
                    filter?.firstUserMessageItemForMessageId === undefined
                      ? sql``
                      : sql`AND type = 'user_message'
                    AND run_id = (
                      SELECT run_id FROM orchestration_v2_projection_messages
                      WHERE +thread_id = ${threadId} AND message_id = ${filter.firstUserMessageItemForMessageId}
                    )
                    AND json_extract(payload_json, '$.messageId') = ${filter.firstUserMessageItemForMessageId}`
                  }
                  ${filter?.turnItemIds === undefined ? sql`` : sql`AND turn_item_id IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemIds)}))`}
                  ${filter?.turnItemNodeIds === undefined ? sql`` : sql`AND node_id IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemNodeIds)}))`}
                  ${
                    filter?.turnItemRequestIds === undefined
                      ? sql``
                      : sql`
                    AND type IN ('user_input_request', 'approval_request') AND json_valid(payload_json)
                    AND json_extract(payload_json, '$.requestId') IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemRequestIds)}))`
                  }
                  ${filter?.turnItemTypes === undefined ? sql`` : sql`AND type IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemTypes)}))`}
                  ${filter?.turnItemStatuses?.every((status) => ["pending", "running", "waiting"].includes(status)) ? sql`AND status IN ('pending', 'running', 'waiting')` : sql``}
                  ${filter?.turnItemStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemStatuses)}))`}
                  ${filter?.turnItemRunId === undefined ? sql`` : sql`AND run_id = ${filter.turnItemRunId}`}
                  ${filter?.turnItemRunIds === undefined ? sql`` : sql`AND (run_id IN (SELECT value FROM json_each(${encodeIdList(filter.turnItemRunIds.filter((id): id is RunId => id !== null))})) OR (${filter.turnItemRunIds.includes(null) ? 1 : 0} = 1 AND run_id IS NULL))`}
                ORDER BY ordinal ASC, turn_item_id ASC
                ${filter?.firstUserMessageItemForMessageId === undefined ? sql`` : sql`LIMIT 1`}
              `
              : yield* sql<PayloadRow>`
                WITH eligible AS NOT MATERIALIZED (
                  SELECT item.rowid AS item_rowid, item.payload_json, item.ordinal, item.turn_item_id,
                    item.run_id, item.node_id, item.type
                  FROM orchestration_v2_projection_turn_items AS item
                  LEFT JOIN orchestration_v2_projection_runs AS run
                    ON run.run_id = item.run_id
                  WHERE item.thread_id = ${threadId}
                    AND item.ordinal <= COALESCE(
                      (
                        SELECT ordinal
                        FROM orchestration_v2_projection_turn_items
                        WHERE thread_id = ${threadId}
                          AND turn_item_id = ${window.anchorItemId ?? null}
                        LIMIT 1
                      ),
                      9223372036854775807
                    )
                    AND (
                      ${window.requiredRunId ?? null} IS NOT NULL
                      OR (
                        (run.status IS NULL OR run.status <> 'rolled_back')
                        AND NOT (
                          item.type = 'user_message'
                          AND json_extract(item.payload_json, '$.inputIntent') = 'queued_turn'
                          AND run.status IS 'cancelled'
                        )
                      )
                    )
                    AND (
                      ${window.requiredRunId ?? null} IS NULL
                      OR (
                        item.run_id IS NULL
                        AND EXISTS (
                          SELECT 1
                          FROM orchestration_v2_projection_threads AS source_thread
                          WHERE source_thread.thread_id = item.thread_id
                            AND json_extract(source_thread.payload_json, '$.historyOrigin') = 'v1_import'
                        )
                      )
                      OR run.ordinal <= (
                        SELECT required_run.ordinal
                        FROM orchestration_v2_projection_runs AS required_run
                        WHERE required_run.thread_id = item.thread_id
                          AND required_run.run_id = ${window.requiredRunId ?? null}
                        LIMIT 1
                      )
                    )
                    AND NOT (
                      item.type = 'run_interrupt_result'
                      AND EXISTS (
                        SELECT 1
                        FROM orchestration_v2_projection_run_attempts AS attempt
                        WHERE attempt.run_id = item.run_id
                          AND attempt.root_node_id = item.node_id
                          AND attempt.status = 'superseded'
                      )
                      AND NOT EXISTS (
                        SELECT 1
                        FROM orchestration_v2_projection_turn_items AS request
                        WHERE request.thread_id = item.thread_id
                          AND request.run_id = item.run_id
                          AND request.type = 'run_interrupt_request'
                      )
                    )
                ), run_starts AS (
                  -- A wake (PR watch, task completion) starts its run with a
                  -- notification instead of a user message. Read the first
                  -- input of each run, newest run first, and add the
                  -- notifications to the user-message turn starts. A run
                  -- without an eligible first input (queued, rolled back) is
                  -- skipped, so it cannot hide older turns. CROSS JOIN keeps
                  -- the runs as the outer loop, and each probe reads only the
                  -- first rows of a run.
                  SELECT start.ordinal, start.type
                  FROM orchestration_v2_projection_runs AS recent_run
                  CROSS JOIN eligible AS start ON start.item_rowid = (
                    SELECT first_input.rowid
                    FROM orchestration_v2_projection_turn_items AS first_input
                    WHERE first_input.run_id = recent_run.run_id
                      AND first_input.type IN ('user_message', 'notification')
                    ORDER BY first_input.ordinal
                    LIMIT 1
                  )
                  WHERE recent_run.thread_id = ${threadId}
                    AND recent_run.ordinal <= COALESCE(
                      (
                        SELECT anchor_run.ordinal
                        FROM orchestration_v2_projection_turn_items AS anchor_item
                        JOIN orchestration_v2_projection_runs AS anchor_run
                          ON anchor_run.run_id = anchor_item.run_id
                        WHERE anchor_item.thread_id = ${threadId}
                          AND anchor_item.turn_item_id = ${window.anchorItemId ?? null}
                        LIMIT 1
                      ),
                      9223372036854775807
                    )
                    AND ${window.userTurnLimit ?? null} IS NOT NULL
                  ORDER BY recent_run.ordinal DESC
                  LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                ), turn_anchors AS (
                  SELECT ordinal, payload_json
                  FROM (
                    SELECT ordinal, payload_json
                    FROM eligible
                    WHERE type = 'user_message'
                      AND json_extract(payload_json, '$.inputIntent') IN ('turn_start', 'queued_turn')
                      AND ${window.userTurnLimit ?? null} IS NOT NULL
                    ORDER BY ordinal DESC
                    LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                  )
                  UNION ALL
                  SELECT ordinal, NULL FROM run_starts WHERE type = 'notification'
                  ORDER BY ordinal DESC
                  LIMIT ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                ), user_anchors AS (
                  SELECT ordinal
                  FROM turn_anchors
                  WHERE json_extract(payload_json, '$.createdBy') = 'user'
                  ORDER BY ordinal DESC
                  LIMIT ${(window.userTurnLimit ?? 0) + 2}
                ), boundary AS (
                  SELECT CASE
                    WHEN COUNT(*) >= ${(window.userTurnLimit ?? 0) + 2} THEN MIN(ordinal)
                    WHEN (SELECT COUNT(*) FROM turn_anchors) >= ${THREAD_HISTORY_MAX_RAW_TURNS + 2}
                      THEN (SELECT MIN(ordinal) FROM turn_anchors)
                    ELSE 0
                  END AS ordinal
                  FROM user_anchors
                ), latest_user_turn AS (
                  -- Mirrors selectOlderTimelinePage: whole turns while the
                  -- newest user turn fits the turn row budget, otherwise the
                  -- window pages from inside that turn with the row limit.
                  SELECT COUNT(*) AS row_count
                  FROM (
                    SELECT 1
                    FROM eligible
                    WHERE ordinal >= (SELECT MAX(ordinal) FROM user_anchors)
                    LIMIT ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems + 1}
                  )
                ), selected AS (
                  -- Choose and sort rows by ID, then fetch payloads in that
                  -- order. A turn window can hold megabytes of tool output, and
                  -- carrying it through the union and sort cost about a second.
                  SELECT item_rowid, ordinal, turn_item_id, run_id, type
                  FROM eligible
                  WHERE ordinal >= (SELECT ordinal FROM boundary)
                  ORDER BY ordinal DESC, turn_item_id DESC
                  LIMIT CASE
                    WHEN ${window.rowLimit} = 0 THEN 0
                    WHEN (SELECT row_count FROM latest_user_turn)
                      BETWEEN 1 AND ${THREAD_HISTORY_PAGE_POLICY.maxTurnItems}
                      THEN ${THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT}
                    ELSE ${window.rowLimit}
                  END
                ), retained AS MATERIALIZED (
                  SELECT item_rowid, ordinal, turn_item_id FROM selected
                  UNION
                  SELECT request.rowid AS item_rowid, request.ordinal, request.turn_item_id
                  FROM orchestration_v2_projection_turn_items AS request
                  WHERE request.run_id IN (
                      SELECT run_id FROM selected
                      WHERE type = 'run_interrupt_result' AND run_id IS NOT NULL
                    )
                    AND request.type = 'run_interrupt_request'
                  UNION
                  SELECT item.rowid AS item_rowid, item.ordinal, item.turn_item_id
                  FROM orchestration_v2_projection_turn_items AS item
                  JOIN orchestration_v2_projection_runtime_requests AS request
                    ON request.thread_id = item.thread_id
                    AND request.runtime_request_id = json_extract(item.payload_json, '$.requestId')
                  WHERE item.thread_id = ${threadId}
                    AND item.type IN ('user_input_request', 'approval_request')
                    AND request.status = 'pending'
                    AND ${window.requiredRunId ?? null} IS NULL
                  UNION
                  SELECT item.rowid AS item_rowid, item.ordinal, item.turn_item_id
                  FROM orchestration_v2_projection_turn_items AS item
                  WHERE item.thread_id = ${threadId}
                    AND item.status IN ('pending', 'running', 'waiting')
                    AND item.type = 'secret_request' AND item.status = 'waiting'
                    AND ${window.requiredRunId ?? null} IS NULL
                  UNION
                  SELECT latest.item_rowid, latest.ordinal, latest.turn_item_id
                  FROM (
                    SELECT rowid AS item_rowid, ordinal, turn_item_id
                    FROM orchestration_v2_projection_turn_items
                    WHERE thread_id = ${threadId}
                      AND ${window.anchorItemId ?? null} IS NULL
                      AND ${window.requiredRunId ?? null} IS NULL
                    ORDER BY ordinal DESC, turn_item_id DESC
                    LIMIT 1
                  ) AS latest
                  ORDER BY ordinal ASC, turn_item_id ASC
                )
                -- CROSS JOIN keeps the sorted IDs as the outer loop, so SQLite
                -- skips sorting again once the payloads are attached. Carry the
                -- rowid through selection to avoid a second string-key index lookup.
                SELECT item.payload_json
                FROM retained
                CROSS JOIN orchestration_v2_projection_turn_items AS item
                  ON item.rowid = retained.item_rowid
                ORDER BY retained.ordinal ASC, retained.turn_item_id ASC
              `;
        // Reuse the decoded items for cohort IDs and the resulting projection.
        // Parsing these rows separately duplicates every retained tool output.
        const turnItems = yield* decodeRows(decodeTurnItemPayload, threadId)(boundedTurnItemRows);
        const cohortJson = (field: string) =>
          JSON.stringify(
            turnItems.flatMap((payload) => {
              const value = nullableStringField(payload, field);
              return value === null ? [] : [value];
            }),
          );
        const cohortRunIds = cohortJson("runId");
        // A run can contain thousands of completed nodes. Load the visible
        // nodes and live control dependencies, then walk only their ancestors.
        const cohortNodeIds =
          window === undefined ||
          (fields !== undefined &&
            fields.every(
              (field) => field === "runs" || field === "attempts" || field === "turnItems",
            ))
            ? cohortJson("nodeId")
            : encodeIdList(
                (yield* sql<{ readonly node_id: string }>`
            WITH RECURSIVE retained(node_id) AS (
              SELECT value FROM json_each(${cohortJson("nodeId")})
              UNION
              SELECT node_id FROM orchestration_v2_projection_nodes
              WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
              UNION
              SELECT root_node_id FROM orchestration_v2_projection_run_attempts
              WHERE thread_id = ${threadId} AND (
                status IN ('pending','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR run_id = ${window.requiredRunId ?? null})
              UNION
              SELECT json_extract(payload_json, '$.rootNodeId') FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} AND (
                status IN ('queued','preparing','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR run_id = ${window.requiredRunId ?? null})
              UNION
              SELECT node_id FROM orchestration_v2_projection_runtime_requests
              WHERE thread_id = ${threadId} AND status IN ('pending','waiting')
              UNION
              SELECT parent_node_id FROM orchestration_v2_projection_subagents
              WHERE thread_id = ${threadId} AND status IN ('pending','starting','running','waiting')
              UNION
              SELECT node_id FROM orchestration_v2_projection_provider_turns
              WHERE thread_id = ${threadId} AND status IN ('starting','running','waiting')
              UNION
              SELECT parent.parent_node_id FROM orchestration_v2_projection_nodes AS parent
              INNER JOIN retained ON parent.node_id = retained.node_id
              WHERE parent.thread_id = ${threadId} AND parent.parent_node_id IS NOT NULL
            )
            -- Sort IDs before fetching bodies, so large payloads never enter
            -- SQLite's temporary sort. The node read restores this order by key.
            SELECT retained.node_id
            FROM retained
            LEFT JOIN orchestration_v2_projection_nodes AS node
              ON node.node_id = retained.node_id AND node.thread_id = ${threadId}
            WHERE retained.node_id IS NOT NULL
            ORDER BY COALESCE(node.started_at, ''), retained.node_id ASC
          `).map((row) => row.node_id),
              );
        const cohortProviderThreadIds = cohortJson("providerThreadId");
        const cohortProviderTurnIds = cohortJson("providerTurnId");
        const cohortMessageIds = cohortJson("messageId");
        const cohortPlanIds = cohortJson("planId");
        const cohortCheckpointIds = cohortJson("checkpointId");
        const cohortHandoffIds = cohortJson("contextHandoffId");

        const [
          thread,
          runRows,
          attemptRows,
          nodeRows,
          subagentRows,
          providerSessionRows,
          providerThreadRows,
          providerTurnRows,
          runtimeRequestRows,
          messageRows,
          planRows,
          checkpointScopeRows,
          checkpointRows,
          contextHandoffRows,
          contextTransferRows,
        ] = yield* Effect.all([
          decodeThreadPayload(threadRow.payload_json),
          fields !== undefined && !fields.includes("runs")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_runs
            WHERE ${filter?.latestStartedRunOnly ? sql`+thread_id` : threadColumn(selectedRunIds ?? (filter?.includeLatestExecutedRun && filter.runStatuses))} = ${threadId}
              ${selectedRunIds === undefined ? sql`` : runIdsMatch(threadId, selectedRunIds, filter?.includeRestartContinuations)}
              ${
                filter?.latestStartedRunOnly
                  ? sql`AND run_id = (
                SELECT run_id FROM orchestration_v2_projection_runs
                WHERE thread_id = ${threadId} AND +status <> 'queued'
                  AND NOT (+status = 'cancelled'
                    AND json_extract(payload_json, '$.startedAt') IS NULL
                    AND json_extract(payload_json, '$.restartContinuationOfRunId') IS NULL)
                ORDER BY ordinal DESC LIMIT 1
              )`
                  : sql``
              }
              ${
                filter?.runForMessageId === undefined
                  ? sql``
                  : sql`AND run_id = (
                  SELECT run_id FROM orchestration_v2_projection_messages
                  WHERE +thread_id = ${threadId} AND message_id = ${filter.runForMessageId}
                )`
              }
              ${
                filter?.latestRunLimit !== undefined
                  ? sql`AND run_id IN (
                      SELECT run_id FROM (
                        SELECT run_id FROM orchestration_v2_projection_runs
                        WHERE thread_id = ${threadId}
                        ORDER BY ordinal DESC
                        LIMIT ${filter.latestRunLimit}
                      )
                      ${filter.includeLatestExecutedRun ? sql`UNION SELECT run_id FROM (${lastExecutedRuns(sql, threadId, 1)})` : sql``}
                      ${
                        filter.runStatuses === undefined
                          ? sql``
                          : sql`UNION
                      SELECT run_id FROM orchestration_v2_projection_runs
                      WHERE thread_id = ${threadId}
                        AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))`
                      }
                    )`
                  : filter?.runStatuses === undefined
                    ? sql``
                    : filter.includeLatestExecutedRun
                      ? sql`AND run_id IN (
                        SELECT run_id FROM (${lastExecutedRuns(sql, threadId, 1)})
                        UNION ALL SELECT run_id FROM orchestration_v2_projection_runs
                        WHERE thread_id = ${threadId}
                          AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))
                      )`
                      : sql`AND (status IN (SELECT value FROM json_each(${encodeIdList(filter.runStatuses)}))
                    OR (${filter.includeLatestRun === true ? 1 : 0} = 1 AND run_id = (
                      SELECT run_id FROM orchestration_v2_projection_runs
                      WHERE thread_id = ${threadId}
                        AND (status <> 'cancelled' OR json_extract(payload_json, '$.startedAt') IS NOT NULL)
                      ORDER BY ordinal DESC
                      LIMIT 1
                    )))`
              }
            ORDER BY ordinal ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId}
              AND (status IN ('queued','preparing','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR run_id = ${window.requiredRunId ?? null}
                -- An unfinished task list outlives its turn; the composer needs its run.
                OR run_id IN (
                  SELECT run_id FROM orchestration_v2_projection_plans
                  WHERE thread_id = ${threadId} AND kind = 'todo_list' AND status = 'active'
                ))
            ORDER BY ordinal ASC
          `,
          fields !== undefined && !fields.includes("attempts")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_run_attempts
            WHERE thread_id = ${threadId}
              ${attemptRunIds === undefined ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(attemptRunIds)}))`}
            ORDER BY run_id ASC, attempt_ordinal ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_run_attempts
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohortRunIds})))
            ORDER BY run_id ASC, attempt_ordinal ASC
          `,
          fields !== undefined && !fields.includes("nodes")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_nodes
            WHERE ${threadColumn(filter?.nodeIds ?? stopRunIds)} = ${threadId}
              ${filter?.nodeIds === undefined ? sql`` : sql`AND node_id IN (SELECT value FROM json_each(${encodeIdList(filter.nodeIds)}))`}
              ${
                stopRunIds === undefined
                  ? sql``
                  : sql`AND rowid IN (
                SELECT rowid FROM orchestration_v2_projection_nodes
                WHERE thread_id = ${threadId} AND run_id IN (SELECT value FROM json_each(${encodeIdList(stopRunIds)}))
                UNION ALL SELECT rowid FROM orchestration_v2_projection_nodes
                WHERE thread_id = ${threadId} AND run_id IS NULL
                UNION ALL SELECT rowid FROM orchestration_v2_projection_nodes
                WHERE thread_id = ${threadId} AND status IN ('pending', 'starting', 'running', 'waiting')
              )`
              }
            ORDER BY COALESCE(started_at, ''), node_id ASC
              `
              : sql<PayloadRow & { readonly position: number }>`
            -- Keep retained IDs outermost so SQLite looks up each node by its
            -- primary key instead of scanning every historical node in the thread.
            SELECT node.payload_json, retained.key AS position
            FROM json_each(${cohortNodeIds}) AS retained
            CROSS JOIN orchestration_v2_projection_nodes AS node
              ON node.node_id = retained.value
            WHERE node.thread_id = ${threadId}
          `.pipe(
                  Effect.map((rows) =>
                    rows.toSorted((left, right) => left.position - right.position),
                  ),
                ),
          fields !== undefined && !fields.includes("subagents")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_subagents
            WHERE ${threadColumn(filter?.subagentIds ?? filter?.subagentChildThreadIds ?? (filter?.omitSettledSubagents && []))} = ${threadId}
              ${filter?.subagentIds === undefined ? sql`` : sql`AND subagent_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentIds)}))`}
              ${filter?.subagentRunIds === undefined ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentRunIds)}))`}
              ${filter?.subagentChildThreadIds === undefined ? sql`` : sql`AND child_thread_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentChildThreadIds)}))`}
              ${filter?.subagentStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.subagentStatuses)}))`}
              ${unsettledSubagentIds(threadId, filter?.omitSettledSubagents)}
            ORDER BY COALESCE(started_at, ''), subagent_id ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_subagents
            WHERE thread_id = ${threadId}
              ${filter?.subagentIds === undefined ? sql`` : sql`AND subagent_id IN (SELECT value FROM json_each(${encodeIdList(filter.subagentIds)}))`}
              AND (status IN ('pending','starting','running','waiting')
                OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR parent_node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
            ORDER BY COALESCE(started_at, ''), subagent_id ASC
          `,
          fields !== undefined && !fields.includes("providerSessions")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT sessions.payload_json
            FROM orchestration_v2_projection_provider_sessions AS sessions
            INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
              ON bindings.provider_session_id = sessions.provider_session_id
            WHERE bindings.thread_id = ${threadId}
            ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
          `
              : sql<PayloadRow>`
            SELECT DISTINCT sessions.payload_json
            FROM orchestration_v2_projection_provider_sessions AS sessions
            INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
              ON bindings.provider_session_id = sessions.provider_session_id
            LEFT JOIN orchestration_v2_projection_provider_threads AS threads
              ON threads.provider_session_id = sessions.provider_session_id
            WHERE bindings.thread_id = ${threadId}
              AND (sessions.status IN ('starting','running','waiting')
                OR threads.provider_thread_id IN (SELECT value FROM json_each(${cohortProviderThreadIds})))
            ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
          `,
          (fields !== undefined && !fields.includes("providerThreads")) ||
          (window === undefined && filter?.providerThreadIds?.length === 0)
            ? Effect.succeed([])
            : window === undefined
              ? filter?.providerThreadIds !== undefined
                ? sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_threads AS provider
            WHERE provider_thread_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerThreadIds)}))
              AND (thread_id = ${threadId}
                OR EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes
                  WHERE node_id = provider.owner_node_id AND +thread_id = ${threadId})
                OR EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents
                  WHERE provider_thread_id = provider.provider_thread_id AND +thread_id = ${threadId}))
            ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `
                : sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_provider_threads
            WHERE thread_id = ${threadId}
               OR owner_node_id IN (
                 SELECT node_id
                 FROM orchestration_v2_projection_nodes
                 WHERE thread_id = ${threadId}
               )
               OR provider_thread_id IN (
                 SELECT provider_thread_id
                 FROM orchestration_v2_projection_subagents
                 WHERE thread_id = ${threadId}
                   AND provider_thread_id IS NOT NULL
               )
            ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE (thread_id = ${threadId} AND status = 'active')
              OR provider_thread_id = (
                SELECT active_provider_thread_id FROM orchestration_v2_projection_threads
                WHERE thread_id = ${threadId}
              )
              OR provider_thread_id IN (SELECT value FROM json_each(${cohortProviderThreadIds}))
              OR owner_node_id IN (SELECT value FROM json_each(${cohortNodeIds}))
            ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
          `,
          fields !== undefined && !fields.includes("providerTurns")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_provider_turns
            ${
              filter?.latestProviderTurnOnly && filter.providerTurnThreadIds?.length === 1
                ? sql`INDEXED BY orchestration_v2_projection_provider_turns_thread_ordinal_idx`
                : sql``
            }
            WHERE ${threadColumn(filter?.providerTurnIds ?? filter?.providerTurnAttemptIds)} = ${threadId}
              ${filter?.providerTurnIds === undefined ? sql`` : sql`AND provider_turn_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnIds)}))`}
              ${filter?.providerTurnAttemptIds === undefined ? sql`` : sql`AND run_attempt_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnAttemptIds)}))`}
              ${filter?.providerTurnStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnStatuses)}))`}
              ${filter?.providerTurnThreadIds === undefined ? sql`` : sql`AND provider_thread_id IN (SELECT value FROM json_each(${encodeIdList(filter.providerTurnThreadIds)}))`}
              ${
                filter?.latestProviderTurnUsageOnly === true
                  ? sql`AND json_extract(payload_json, '$.tokenUsage') IS NOT NULL
            ORDER BY julianday(json_extract(payload_json, '$.tokenUsage.updatedAt')) DESC,
              provider_thread_id ASC, ordinal ASC
            LIMIT 1`
                  : filter?.latestProviderTurnOnly
                    ? sql`ORDER BY ordinal DESC LIMIT 1`
                    : sql`ORDER BY provider_thread_id ASC, ordinal ASC`
              }
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_provider_turns
            WHERE thread_id = ${threadId}
              AND (status IN ('starting','running','waiting')
                OR provider_turn_id IN (SELECT value FROM json_each(${cohortProviderTurnIds}))
                OR node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
            ORDER BY provider_thread_id ASC, ordinal ASC
          `,
          fields !== undefined && !fields.includes("runtimeRequests")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_runtime_requests
            WHERE thread_id = ${threadId}
              ${filter?.runtimeRequestStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.runtimeRequestStatuses)}))`}
            ORDER BY created_at ASC, runtime_request_id ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_runtime_requests
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','waiting')
                OR node_id IN (SELECT value FROM json_each(${cohortNodeIds}))
                OR provider_turn_id IN (SELECT value FROM json_each(${cohortProviderTurnIds})))
            ORDER BY created_at ASC, runtime_request_id ASC
          `,
          fields !== undefined && !fields.includes("messages")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
                SELECT payload_json FROM orchestration_v2_projection_messages
                WHERE thread_id = ${threadId}
                  ${filter?.messageIds === undefined ? sql`` : sql`AND message_id IN (SELECT value FROM json_each(${encodeIdList(filter.messageIds)}))`}
                  ${filter?.monitorNotificationsOnly === true ? sql`AND json_extract(payload_json, '$.notification.source.kind') = 'monitor'` : sql``}
                  ${filter?.delegatedTaskMessagesOnly === true ? sql`AND ${sql.literal(DELEGATED_TASK_MESSAGE_CONDITION)}` : sql``}
                  ${filter?.messageRoles === undefined ? sql`` : sql`AND role IN (SELECT value FROM json_each(${encodeIdList(filter.messageRoles)}))`}
                  ${filter?.messageRunIds === undefined ? sql`` : sql`AND run_id IN (SELECT value FROM json_each(${encodeIdList(filter.messageRunIds)}))`}
                ORDER BY created_at ASC, message_id ASC
              `
              : sql<PayloadRow>`
                SELECT payload_json FROM orchestration_v2_projection_messages AS message
                WHERE message.thread_id = ${threadId}
                  AND (
                    message.message_id IN (
                      SELECT value FROM json_each(${cohortMessageIds})
                    )
                    OR message.run_id IN (
                      SELECT run_id FROM orchestration_v2_projection_runs
                      WHERE thread_id = ${threadId}
                        AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                    )
                  )
                ORDER BY created_at ASC, message_id ASC
              `,
          fields !== undefined && !fields.includes("plans")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
                SELECT payload_json FROM orchestration_v2_projection_plans
                WHERE thread_id = ${threadId} ORDER BY plan_id ASC
              `
              : sql<PayloadRow>`
                SELECT payload_json FROM orchestration_v2_projection_plans AS plan
                WHERE plan.thread_id = ${threadId}
                  AND (
                    plan.status = 'active'
                    OR plan.plan_id IN (
                      SELECT value FROM json_each(${cohortPlanIds})
                    )
                  )
                ORDER BY plan_id ASC
              `,
          fields !== undefined && !fields.includes("checkpointScopes")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId}
            ORDER BY ordinal_within_parent ASC, scope_id ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId}
              AND (run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
            ORDER BY ordinal_within_parent ASC, scope_id ASC
          `,
          fields !== undefined && !fields.includes("checkpoints")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId}
            ORDER BY scope_id ASC, ordinal_within_scope ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId}
              AND (status IN ('pending','capturing')
                OR checkpoint_id IN (SELECT value FROM json_each(${cohortCheckpointIds}))
                OR run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR node_id IN (SELECT value FROM json_each(${cohortNodeIds})))
            ORDER BY scope_id ASC, ordinal_within_scope ASC
          `,
          fields !== undefined && !fields.includes("contextHandoffs")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
                SELECT payload_json FROM orchestration_v2_projection_context_handoffs
                WHERE thread_id = ${threadId} ORDER BY rowid ASC
              `
              : sql<PayloadRow>`
                SELECT payload_json FROM orchestration_v2_projection_context_handoffs AS handoff
                WHERE handoff.thread_id = ${threadId}
                  AND (
                    handoff.status IN ('pending', 'ready')
                    OR handoff.context_handoff_id IN (
                      SELECT value FROM json_each(${cohortHandoffIds})
                    )
                  )
                ORDER BY rowid ASC
              `,
          fields !== undefined && !fields.includes("contextTransfers")
            ? Effect.succeed([])
            : window === undefined
              ? sql<PayloadRow>`
            SELECT payload_json
            FROM orchestration_v2_projection_context_transfers
            WHERE (source_thread_id = ${threadId} OR target_thread_id = ${threadId})
              ${filter?.contextTransferStatuses === undefined ? sql`` : sql`AND status IN (SELECT value FROM json_each(${encodeIdList(filter.contextTransferStatuses)}))`}
            ORDER BY rowid ASC
          `
              : sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_context_transfers
            WHERE (source_thread_id = ${threadId} OR target_thread_id = ${threadId})
              AND (status IN ('pending','running','waiting')
                OR target_run_id IN (SELECT value FROM json_each(${cohortRunIds}))
                OR json_extract(payload_json, '$.contextHandoffId') IN
                  (SELECT value FROM json_each(${cohortHandoffIds})))
            ORDER BY rowid ASC
          `,
        ]);

        const [
          runs,
          attempts,
          nodes,
          subagents,
          providerSessions,
          providerThreads,
          providerTurns,
          runtimeRequests,
          messages,
          plans,
          checkpointScopes,
          checkpoints,
          contextHandoffs,
          contextTransfers,
        ] = yield* Effect.all([
          decodeRows(decodeRunPayload, threadId)(runRows),
          decodeRows(decodeRunAttemptPayload, threadId)(attemptRows),
          decodeRows(decodeNodePayload, threadId)(nodeRows),
          decodeRows(decodeSubagentPayload, threadId)(subagentRows),
          decodeRows(decodeProviderSessionPayload, threadId)(providerSessionRows),
          decodeRows(decodeProviderThreadPayload, threadId)(providerThreadRows),
          decodeRows(decodeProviderTurnPayload, threadId)(providerTurnRows),
          decodeRows(decodeRuntimeRequestPayload, threadId)(runtimeRequestRows),
          decodeRows(decodeMessagePayload, threadId)(messageRows),
          decodeRows(decodePlanPayload, threadId)(planRows),
          decodeRows(decodeCheckpointScopePayload, threadId)(checkpointScopeRows),
          decodeRows(decodeCheckpointPayload, threadId)(checkpointRows),
          decodeRows(decodeContextHandoffPayload, threadId)(contextHandoffRows),
          decodeRows(decodeContextTransferPayload, threadId)(contextTransferRows),
        ]);
        // A metadata read must preserve message ordering without decoding tool output.
        const messageOrdinals = new Map<string, number>();
        if (fields !== undefined && fields.includes("messages") && messages.length > 1) {
          const rows = yield* sql<{ message_id: string; ordinal: number }>`
            SELECT json_extract(payload_json, '$.messageId') AS message_id, MIN(ordinal) AS ordinal
            FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${threadId} AND type IN ('user_message', 'assistant_message')
            GROUP BY json_extract(payload_json, '$.messageId')
          `;
          for (const row of rows) messageOrdinals.set(row.message_id, row.ordinal);
        }
        const orderedMessages = sortMessagesByTurnItemOrder(messages, turnItems, messageOrdinals);
        const projection = {
          thread,
          runs,
          attempts,
          nodes,
          subagents,
          providerSessions,
          providerThreads,
          providerTurns,
          runtimeRequests,
          messages: orderedMessages,
          plans,
          turnItems,
          checkpointScopes,
          checkpoints,
          contextHandoffs,
          contextTransfers,
          visibleTurnItems: [],
          updatedAt: thread.updatedAt,
        } satisfies OrchestrationV2ThreadProjection;
        return projection;
      }).pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({
                threadId,
                cause,
              }),
        ),
      );

    const readProjection = (
      threadId: ThreadId,
      seenThreadIds: ReadonlySet<ThreadId>,
      window?: {
        readonly rowLimit: number;
        readonly userTurnLimit?: number | undefined;
        readonly anchorItemId?: TurnItemId | undefined;
        readonly requiredRunId?: RunId | undefined;
        readonly suppressLocal?: boolean | undefined;
        readonly historyAnchor?:
          | { readonly threadId: ThreadId; readonly itemId: TurnItemId }
          | undefined;
      },
      ancestorThroughRunId?: RunId,
    ): Effect.Effect<OrchestrationV2ThreadProjection, ProjectionStoreV2Error> =>
      Effect.gen(function* () {
        const localWindow =
          window?.suppressLocal === true ||
          (window?.historyAnchor !== undefined && window.historyAnchor.threadId !== threadId)
            ? { ...window, rowLimit: 0, anchorItemId: undefined }
            : window;
        // Ancestors contribute timeline items, not their provider/control state.
        // Keep their runs and attempts for fork boundaries and visibility.
        const projection = yield* readCanonicalProjection(
          threadId,
          localWindow,
          seenThreadIds.size > 0 ? ["runs", "attempts", "turnItems"] : undefined,
          ancestorThroughRunId === undefined ? undefined : { ancestorThroughRunId },
        );
        const forkedFrom = projection.thread.forkedFrom;
        if (forkedFrom?.type !== "run" || seenThreadIds.has(forkedFrom.threadId)) {
          return withLocalVisibleTurnItems(projection);
        }

        // A row-limited segment without turn anchors must finish paging locally
        // before inherited user turns can influence the page boundary.
        if (
          window?.userTurnLimit !== undefined &&
          localWindow !== undefined &&
          localWindow.rowLimit > 0 &&
          projection.turnItems.length >= localWindow.rowLimit &&
          !projection.turnItems.some(isThreadHistoryUserTurn)
        ) {
          return withLocalVisibleTurnItems(projection);
        }

        const sourceWindow =
          window === undefined
            ? undefined
            : yield* Effect.gen(function* () {
                const historyAnchor = window.historyAnchor;
                const anchorBelongsToSource = historyAnchor?.threadId === forkedFrom.threadId;
                const rows = yield* sql<{ readonly turn_item_id: string }>`
                  WITH fork_run AS (
                    SELECT ordinal
                    FROM orchestration_v2_projection_runs
                    WHERE thread_id = ${forkedFrom.threadId}
                      AND run_id = ${forkedFrom.runId}
                    LIMIT 1
                  ), fork_boundary AS (
                    SELECT (
                      SELECT item.ordinal
                      FROM orchestration_v2_projection_turn_items AS item
                      WHERE item.run_id = run.run_id
                      ORDER BY item.ordinal DESC
                      LIMIT 1
                    ) AS ordinal
                    FROM orchestration_v2_projection_runs AS run
                    WHERE run.thread_id = ${forkedFrom.threadId}
                      AND run.ordinal <= (SELECT ordinal FROM fork_run)
                      AND EXISTS (
                        SELECT 1
                        FROM orchestration_v2_projection_turn_items AS item
                        WHERE item.run_id = run.run_id
                        LIMIT 1
                      )
                    ORDER BY run.ordinal DESC
                    LIMIT 1
                  ), effective_boundary AS (
                    SELECT COALESCE(
                      (SELECT ordinal FROM fork_boundary),
                      (
                        SELECT ordinal
                        FROM orchestration_v2_projection_turn_items
                        WHERE thread_id = ${forkedFrom.threadId}
                          AND run_id IS NULL
                          AND json_extract(payload_json, '$.historyOrigin') = 'v1_import'
                        ORDER BY ordinal DESC, turn_item_id DESC
                        LIMIT 1
                      ),
                      -1
                    ) AS ordinal
                  )
                  SELECT turn_item_id
                  FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${forkedFrom.threadId}
                    AND ordinal <= COALESCE(
                      (SELECT ordinal FROM effective_boundary),
                      -1
                    )
                    AND (
                      ${anchorBelongsToSource ? 1 : 0} = 0
                      OR ordinal <= COALESCE(
                        (SELECT ordinal FROM orchestration_v2_projection_turn_items
                         WHERE thread_id = ${forkedFrom.threadId}
                           AND turn_item_id = ${historyAnchor?.itemId ?? null}
                         LIMIT 1),
                        (SELECT ordinal FROM effective_boundary),
                        -1
                      )
                    )
                  ORDER BY ordinal DESC, turn_item_id DESC
                  LIMIT 1
                `;
                const anchor = rows[0]?.turn_item_id;
                const anchorIsInDescendant =
                  historyAnchor !== undefined &&
                  historyAnchor.threadId !== threadId &&
                  historyAnchor.threadId !== forkedFrom.threadId;
                return {
                  rowLimit: window.rowLimit,
                  userTurnLimit: window.userTurnLimit,
                  requiredRunId: forkedFrom.runId,
                  suppressLocal: anchor === undefined || anchorIsInDescendant,
                  ...(anchor === undefined || anchorIsInDescendant
                    ? {}
                    : { anchorItemId: TurnItemId.make(anchor) }),
                  ...(historyAnchor === undefined || historyAnchor.threadId === threadId
                    ? {}
                    : { historyAnchor }),
                };
              });

        const sourceProjection = yield* readProjection(
          forkedFrom.threadId,
          new Set([...seenThreadIds, threadId]),
          sourceWindow,
          window === undefined ? forkedFrom.runId : undefined,
        );
        return {
          ...projection,
          visibleTurnItems: buildVisibleTurnItems({
            projection,
            sourceProjection,
          }),
        };
      }).pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

    const getLimitRecoveryCandidates = Effect.fn("ProjectionStore.getLimitRecoveryCandidates")(
      function* (options: Parameters<ProjectionStoreV2Shape["getLimitRecoveryCandidates"]>[0]) {
        // Indexed latest-run and root-error lookups avoid reading run histories,
        // counting transcript items, or walking fork ancestors on scheduler ticks.
        const rows = yield* sql<{
          readonly payload_json: string;
          readonly run_id: string;
          readonly completed_at: string | null;
          readonly failure_payload_json: string;
          readonly last_error: string | null;
        }>`
          SELECT t.payload_json, r.run_id, r.completed_at,
            item.payload_json AS failure_payload_json,
            (
              SELECT json_extract(session.payload_json, '$.lastError')
              FROM orchestration_v2_projection_provider_sessions session
              INNER JOIN orchestration_v2_projection_provider_session_bindings binding
                ON binding.provider_session_id = session.provider_session_id
              WHERE binding.thread_id = t.thread_id
                AND session.provider_instance_id = t.provider_instance_id
              ORDER BY session.updated_at DESC, session.provider_session_id DESC
              LIMIT 1
            ) AS last_error
          FROM orchestration_v2_projection_threads t
          INNER JOIN orchestration_v2_projection_runs r ON r.run_id = (
            SELECT latest.run_id FROM orchestration_v2_projection_runs latest
            WHERE latest.thread_id = t.thread_id
              AND latest.status <> 'queued'
              AND NOT (
                latest.status = 'cancelled'
                AND json_extract(latest.payload_json, '$.startedAt') IS NULL
              )
            ORDER BY latest.ordinal DESC, latest.run_id DESC LIMIT 1
          ) AND r.status = 'failed'
          INNER JOIN orchestration_v2_projection_turn_items item ON item.turn_item_id = (
            SELECT error.turn_item_id FROM orchestration_v2_projection_turn_items error
            WHERE error.thread_id = t.thread_id AND error.run_id = r.run_id
              AND error.type = 'error' AND error.status = 'failed'
              AND error.node_id IS json_extract(r.payload_json, '$.rootNodeId')
            ORDER BY error.updated_at DESC, error.ordinal DESC, error.turn_item_id DESC
            LIMIT 1
          )
          WHERE t.deleted_at IS NULL
            AND json_extract(t.payload_json, '$.archivedAt') IS NULL
            AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'
            AND json_extract(item.payload_json, '$.failure.class') = 'usage_limit'
            AND json_extract(item.payload_json, '$.failure.resetAt') IS NOT NULL
            AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) > julianday(COALESCE(r.completed_at, json_extract(t.payload_json, '$.updatedAt')))
            AND (
              (
                json_extract(t.payload_json, '$.limitRecovery.runId') IS r.run_id
                AND json_extract(t.payload_json, '$.limitRecovery.resetAt') IS json_extract(item.payload_json, '$.failure.resetAt')
                AND json_extract(t.payload_json, '$.limitRecovery.autoResume') = 1
                AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) <= julianday(${DateTime.formatIso(options.now)})
                AND (
                  json_extract(t.payload_json, '$.snoozedUntil') IS NULL
                  OR julianday(json_extract(t.payload_json, '$.snoozedUntil')) <= julianday(${DateTime.formatIso(options.now)})
                )
              )
              OR (
                (
                  json_extract(t.payload_json, '$.limitRecovery.runId') IS NOT r.run_id
                  OR json_extract(t.payload_json, '$.limitRecovery.resetAt') IS NOT json_extract(item.payload_json, '$.failure.resetAt')
                )
                AND (
                  ${booleanInt(options.autoResume)}
                  OR (${booleanInt(options.snooze)} AND julianday(json_extract(item.payload_json, '$.failure.resetAt')) > julianday(${DateTime.formatIso(options.now)}))
                )
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runtime_requests request
              WHERE request.thread_id = t.thread_id AND request.status = 'pending'
            )
          ORDER BY t.thread_id
        `;
        const candidates: Array<ProjectionLimitRecoveryCandidate> = [];
        for (const row of rows) {
          const thread = yield* decodeThreadPayload(row.payload_json);
          const item = yield* decodeTurnItemPayload(row.failure_payload_json);
          const summary = threadErrorSummary(
            item.type === "error" ? item.failure : null,
            row.last_error,
          );
          if (summary.lastErrorClass !== "usage_limit") continue;
          candidates.push({
            id: thread.id,
            status: "failed",
            lastErrorClass: summary.lastErrorClass,
            usageLimitResetAt: summary.usageLimitResetAt,
            latestRunId: RunId.make(row.run_id),
            latestRunCompletedAt:
              row.completed_at === null ? null : DateTime.makeUnsafe(row.completed_at),
            updatedAt: thread.updatedAt,
            archivedAt: thread.archivedAt,
            settledOverride: thread.settledOverride,
            pendingRuntimeRequest: null,
            limitRecovery: thread.limitRecovery ?? null,
            snoozedUntil: thread.snoozedUntil ?? null,
          });
        }
        return candidates;
      },
      Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
    );

    const getRecoveryThreadIds = Effect.fn("ProjectionStore.getRecoveryThreadIds")(
      function* (kind: ProjectionRecoveryKind) {
        const candidates = (() => {
          switch (kind) {
            case "queued-runs":
              return sql`
                SELECT thread_id FROM orchestration_v2_projection_runs
                WHERE status = 'queued'
                  AND NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_runs AS active
                    WHERE active.thread_id = orchestration_v2_projection_runs.thread_id
                      AND active.status IN ('preparing', 'starting', 'running', 'waiting')
                  )
              `;
            case "unread-steers":
              return sql`
                SELECT thread_id FROM orchestration_v2_projection_turn_items
                WHERE status = 'pending' AND type = 'notification' AND run_id IS NOT NULL
                  AND CASE WHEN json_valid(payload_json)
                    THEN json_extract(payload_json, '$.source.kind') = 'delegated_task'
                      AND json_extract(payload_json, '$.outcome') <> 'updated'
                    ELSE 0 END
              `;
            case "delegated-completions":
              return sql`
                SELECT thread_id FROM orchestration_v2_projection_runs
                WHERE CASE WHEN json_valid(payload_json)
                  THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
                  ELSE 0 END
              `;
            case "delegated-questions":
              return sql`
                SELECT request.thread_id FROM orchestration_v2_projection_runtime_requests AS request
                JOIN orchestration_v2_projection_threads AS child USING (thread_id)
                WHERE request.kind = 'user_input' AND request.status = 'pending'
                  AND CASE WHEN json_valid(child.payload_json) THEN
                    json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
                  ELSE 0 END
              `;
            case "subagent-results":
              return sql`
                SELECT child.thread_id FROM orchestration_v2_projection_threads AS child
                WHERE CASE WHEN json_valid(child.payload_json) THEN
                  json_extract(child.payload_json, '$.lineage.relationshipToParent') = 'subagent'
                  AND json_extract(child.payload_json, '$.lineage.parentThreadId') IS NOT NULL
                  AND (json_extract(child.payload_json, '$.forkedFrom.type') = 'node' OR json_extract(child.payload_json, '$.takenOver') IS NOT NULL)
                  AND (EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_runs AS requested
                      INDEXED BY orchestration_v2_projection_runs_delegated_task_idx
                    JOIN orchestration_v2_projection_subagents AS task
                      ON task.subagent_id = json_extract(requested.payload_json, '$.delegatedTaskId')
                    WHERE requested.thread_id = child.thread_id
                      AND json_valid(requested.payload_json)
                      AND json_extract(requested.payload_json, '$.delegatedTaskId') IS NOT NULL
                      AND requested.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                      AND task.child_thread_id = child.thread_id
                      AND json_extract(task.payload_json, '$.origin') = 'app_owned'
                      AND json_extract(task.payload_json, '$.result') IS NULL
                      AND json_extract(task.payload_json, '$.status') IS NOT 'cancelled'
                      AND task.thread_id = json_extract(child.payload_json, '$.lineage.parentThreadId')
                  ) OR (
                    json_extract(child.payload_json, '$.takenOver') IS NULL AND
                    -- The original task still waits for the latest unheld work.
                    (SELECT status FROM orchestration_v2_projection_runs
                     WHERE thread_id = child.thread_id
                       AND NOT (status = 'queued' AND json_extract(payload_json, '$.queueHeld') IS 1)
                     ORDER BY ordinal DESC LIMIT 1
                    ) IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                    AND NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_context_transfers
                    WHERE source_thread_id = child.thread_id
                      AND target_thread_id = json_extract(child.payload_json, '$.lineage.parentThreadId')
                      AND type = 'subagent_result'
                  )))
                  ELSE 0 END
              `;
            case "runtime":
              return sql`
                WITH pending_provider_threads AS MATERIALIZED (
                  SELECT provider_thread_id, thread_id, owner_node_id
                  FROM orchestration_v2_projection_provider_threads
                  WHERE status = 'active'
                    OR CASE WHEN json_valid(payload_json)
                      THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
                      ELSE 0 END
                )
                SELECT thread_id FROM orchestration_v2_projection_runs
                WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                UNION
                SELECT thread_id FROM orchestration_v2_projection_runtime_requests
                WHERE status = 'pending'
                UNION
                SELECT bindings.thread_id
                FROM orchestration_v2_projection_provider_sessions AS sessions
                CROSS JOIN orchestration_v2_projection_provider_session_bindings AS bindings
                  ON bindings.provider_session_id = sessions.provider_session_id
                WHERE sessions.status NOT IN ('stopped', 'error')
                UNION
                SELECT thread_id FROM pending_provider_threads
                UNION
                SELECT nodes.thread_id FROM pending_provider_threads
                CROSS JOIN orchestration_v2_projection_nodes AS nodes
                  ON nodes.node_id = pending_provider_threads.owner_node_id
                UNION
                SELECT subagents.thread_id FROM pending_provider_threads
                CROSS JOIN orchestration_v2_projection_subagents AS subagents
                  ON subagents.provider_thread_id = pending_provider_threads.provider_thread_id
                UNION
                SELECT subagents.child_thread_id FROM orchestration_v2_projection_subagents AS subagents
                WHERE subagents.child_thread_id IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_nodes AS node
                    WHERE node.thread_id = subagents.child_thread_id
                      AND node.run_id IS NULL
                      AND node.kind = 'root_turn'
                      AND node.status IN ('pending', 'running', 'waiting')
                  )
                UNION
                -- A Claude workflow's agents: runless subagents in its thread.
                SELECT thread_id FROM orchestration_v2_projection_subagents
                WHERE run_id IS NULL
                  AND origin = 'provider_native'
                  AND status IN ('pending', 'running', 'waiting')
                UNION
                SELECT item.thread_id FROM orchestration_v2_projection_turn_items AS item
                WHERE NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_runs AS run
                    WHERE run.run_id = item.run_id AND run.status = 'rolled_back'
                  )
                  AND type IN ('command_execution', 'dynamic_tool', 'subagent')
                  AND status IN ('pending', 'running', 'waiting')
                UNION
                SELECT thread_id FROM orchestration_v2_effect_outbox
                WHERE status IN ('pending', 'running')
              `;
          }
        })();
        const rows = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE ${
            kind === "subagent-results"
              ? // A stop right after a delete leaves the live parent waiting for this child's result.
                sql`(deleted_at IS NULL OR EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_subagents AS task
                    INDEXED BY orchestration_v2_projection_subagents_child_thread_idx
                  JOIN orchestration_v2_projection_threads AS parent
                    ON parent.thread_id = task.thread_id
                  WHERE task.child_thread_id = orchestration_v2_projection_threads.thread_id
                    AND task.origin = 'app_owned'
                    AND task.status IN ('idle', 'pending', 'running', 'waiting')
                    AND parent.deleted_at IS NULL
                ))`
              : sql`deleted_at IS NULL`
          }
            AND thread_id IN (${candidates})
            ${kind === "queued-runs" ? sql`AND archived_at IS NULL` : sql``}
          ORDER BY updated_at ASC, thread_id ASC
        `;
        return rows.map((row) => ThreadId.make(row.thread_id));
      },
      Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
    );

    // Decode every canonical row once. Full thread reads repeat shared sessions,
    // provider threads, transfers, and inherited fork histories for each owner.
    const getUnreadableThreadIds = Effect.fn("ProjectionStore.getUnreadableThreadIds")(
      function* () {
        const actualThreadIds = new Set<ThreadId>();
        const unreadable = new Set<ThreadId>();
        const forkChildren = new Map<ThreadId, Array<ThreadId>>();
        const tables: ReadonlyArray<{
          readonly name: string;
          readonly id: string;
          readonly decode: (payload: string, entityId: string) => Effect.Effect<unknown, unknown>;
        }> = [
          {
            name: "threads",
            id: "thread_id",
            decode: (payload: string, entityId: string) =>
              decodeThreadPayload(payload).pipe(
                Effect.tap((thread) =>
                  Effect.sync(() => {
                    if (thread.forkedFrom?.type !== "run") return;
                    const sourceId = thread.forkedFrom.threadId;
                    const children = forkChildren.get(sourceId) ?? [];
                    children.push(ThreadId.make(entityId));
                    forkChildren.set(sourceId, children);
                  }),
                ),
              ),
          },
          { name: "runs", id: "run_id", decode: (payload) => decodeRunPayload(payload) },
          {
            name: "run_attempts",
            id: "attempt_id",
            decode: (payload) => decodeRunAttemptPayload(payload),
          },
          { name: "nodes", id: "node_id", decode: (payload) => decodeNodePayload(payload) },
          {
            name: "subagents",
            id: "subagent_id",
            decode: (payload) => decodeSubagentPayload(payload),
          },
          {
            name: "provider_sessions",
            id: "provider_session_id",
            decode: (payload) => decodeProviderSessionPayload(payload),
          },
          {
            name: "provider_threads",
            id: "provider_thread_id",
            decode: (payload) => decodeProviderThreadPayload(payload),
          },
          {
            name: "provider_turns",
            id: "provider_turn_id",
            decode: (payload) => decodeProviderTurnPayload(payload),
          },
          {
            name: "runtime_requests",
            id: "runtime_request_id",
            decode: (payload) => decodeRuntimeRequestPayload(payload),
          },
          {
            name: "messages",
            id: "message_id",
            decode: (payload) => decodeMessagePayload(payload),
          },
          { name: "plans", id: "plan_id", decode: decodePlanPayload },
          {
            name: "turn_items",
            id: "turn_item_id",
            decode: (payload) => decodeTurnItemPayload(payload),
          },
          {
            name: "checkpoint_scopes",
            id: "scope_id",
            decode: (payload) => decodeCheckpointScopePayload(payload),
          },
          {
            name: "checkpoints",
            id: "checkpoint_id",
            decode: (payload) => decodeCheckpointPayload(payload),
          },
          {
            name: "context_handoffs",
            id: "context_handoff_id",
            decode: (payload) => decodeContextHandoffPayload(payload),
          },
          {
            name: "context_transfers",
            id: "context_transfer_id",
            decode: (payload) => decodeContextTransferPayload(payload),
          },
        ];
        const pageSize = 500;
        for (const table of tables) {
          let afterRowId = 0;
          while (true) {
            const rows = yield* sql<{
              readonly row_id: number;
              readonly entity_id: string;
              readonly thread_id: string | null;
              readonly target_thread_id: string | null;
              readonly payload_json: string;
            }>`
              SELECT rowid AS row_id, ${sql(table.id)} AS entity_id,
                ${sql(table.name === "context_transfers" ? "source_thread_id" : "thread_id")} AS thread_id,
                ${table.name === "context_transfers" ? sql`target_thread_id` : sql`NULL`} AS target_thread_id,
                payload_json
              FROM ${sql(`orchestration_v2_projection_${table.name}`)}
              WHERE rowid > ${afterRowId}
              ORDER BY rowid ASC LIMIT ${pageSize}
            `;
            for (const row of rows) {
              if (table.name === "threads") actualThreadIds.add(ThreadId.make(row.entity_id));
              const decoded = yield* Effect.exit(
                Effect.suspend(() => table.decode(row.payload_json, row.entity_id)),
              );
              if (decoded._tag === "Success") continue;
              if (table.name === "provider_sessions") {
                const bindings = yield* sql<{ readonly thread_id: string }>`
                  SELECT thread_id FROM orchestration_v2_projection_provider_session_bindings
                  WHERE provider_session_id = ${row.entity_id}
                `;
                for (const binding of bindings) unreadable.add(ThreadId.make(binding.thread_id));
              } else {
                if (row.thread_id !== null) unreadable.add(ThreadId.make(row.thread_id));
                if (row.target_thread_id !== null)
                  unreadable.add(ThreadId.make(row.target_thread_id));
              }
              if (table.name === "provider_threads") {
                const owners = yield* sql<{ readonly thread_id: string }>`
                  SELECT thread_id FROM orchestration_v2_projection_nodes
                  WHERE node_id = (
                    SELECT owner_node_id FROM orchestration_v2_projection_provider_threads
                    WHERE provider_thread_id = ${row.entity_id}
                  )
                  UNION
                  SELECT thread_id FROM orchestration_v2_projection_subagents
                  WHERE provider_thread_id = ${row.entity_id}
                `;
                for (const owner of owners) unreadable.add(ThreadId.make(owner.thread_id));
              }
            }
            if (rows.length < pageSize) break;
            afterRowId = rows[rows.length - 1]!.row_id;
            yield* Effect.yieldNow;
          }
        }
        // A full fork projection also reads its source. Propagate decode failures
        // and missing sources through the same ancestry without loading history.
        const pending = [
          ...unreadable,
          ...[...forkChildren.keys()].filter((sourceId) => !actualThreadIds.has(sourceId)),
        ];
        for (let index = 0; index < pending.length; index += 1) {
          for (const childId of forkChildren.get(pending[index]!) ?? []) {
            if (unreadable.has(childId)) continue;
            unreadable.add(childId);
            pending.push(childId);
          }
        }
        return [...unreadable].filter((threadId) => actualThreadIds.has(threadId)).sort();
      },
      Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })),
    );

    // SQLite trim defaults to ASCII spaces; compact recognition uses JavaScript trim.
    const javascriptTrimWhitespace =
      " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

    // Startup needs execution metadata, not the transcript or inherited fork history.
    const getTurnStartContext: ProjectionStoreV2Shape["getTurnStartContext"] = (threadId, runId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const thread = yield* getThread(threadId);
            const runs = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} ORDER BY ordinal ASC
            `.pipe(Effect.flatMap(decodeRows(decodeRunPayload, threadId)));
            const attempts = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_run_attempts
              WHERE thread_id = ${threadId} ORDER BY run_id ASC, attempt_ordinal ASC
            `.pipe(Effect.flatMap(decodeRows(decodeRunAttemptPayload, threadId)));
            const nodes = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_nodes
              WHERE thread_id = ${threadId} AND node_id IN (SELECT json_extract(payload_json, '$.rootNodeId') FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} AND run_id = ${runId}) ORDER BY node_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeNodePayload, threadId)));
            const subagents = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_subagents
              WHERE thread_id = ${threadId} AND status NOT IN ('interrupted','failed','cancelled') ORDER BY subagent_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeSubagentPayload, threadId)));
            const providerThreads = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_provider_threads
              WHERE thread_id = ${threadId} ORDER BY COALESCE(first_run_ordinal, 0), provider_thread_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeProviderThreadPayload, threadId)));
            const providerTurns = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_provider_turns
              WHERE thread_id = ${threadId} ORDER BY provider_thread_id ASC, ordinal ASC
            `.pipe(Effect.flatMap(decodeRows(decodeProviderTurnPayload, threadId)));
            const checkpointScopes = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
              WHERE thread_id = ${threadId} AND scope_id IN ${sql.in(nodes.flatMap((node) => (node.checkpointScopeId === null ? [] : [node.checkpointScopeId])))} ORDER BY ordinal_within_parent ASC, scope_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeCheckpointScopePayload, threadId)));
            const contextHandoffs = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_context_handoffs
              WHERE thread_id = ${threadId} ORDER BY rowid ASC
            `.pipe(Effect.flatMap(decodeRows(decodeContextHandoffPayload, threadId)));
            const contextTransfers = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_context_transfers
              WHERE source_thread_id = ${threadId} OR target_thread_id = ${threadId} ORDER BY rowid ASC
            `.pipe(Effect.flatMap(decodeRows(decodeContextTransferPayload, threadId)));
            const turnItems = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ${threadId} AND run_id = ${runId} ORDER BY ordinal ASC, turn_item_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeTurnItemPayload, threadId)));
            const providerSessions = yield* sql<PayloadRow>`
              SELECT sessions.payload_json FROM orchestration_v2_projection_provider_sessions AS sessions
              INNER JOIN orchestration_v2_projection_provider_session_bindings AS bindings
                ON bindings.provider_session_id = sessions.provider_session_id
              WHERE bindings.thread_id = ${threadId}
              ORDER BY sessions.updated_at ASC, sessions.provider_session_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeProviderSessionPayload, threadId)));
            // Compact retries need their original markers; emptiness is an existence check.
            const messages = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_messages
              WHERE thread_id = ${threadId} AND (
                message_id IN (SELECT json_extract(payload_json, '$.userMessageId') FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId} AND run_id = ${runId})
                OR (role = 'user' AND lower(trim(json_extract(payload_json, '$.text'), ${javascriptTrimWhitespace})) = '/compact')
              ) ORDER BY created_at ASC, message_id ASC
            `.pipe(Effect.flatMap(decodeRows(decodeMessagePayload, threadId)));
            const conversation = yield* sql<{ present: number }>`
              SELECT EXISTS(
                SELECT 1 FROM orchestration_v2_projection_messages
                WHERE thread_id = ${threadId} AND role = 'user'
                    AND (lower(trim(json_extract(payload_json, '$.text'), ${javascriptTrimWhitespace})) <> '/compact'
                      OR json_array_length(payload_json, '$.attachments') > 0)
              ) AS present
            `;
            return {
              hasConversation:
                conversation[0]?.present === 1 ||
                inheritsForkConversation({ thread, contextTransfers, contextHandoffs }),
              thread,
              runs,
              attempts,
              nodes,
              subagents,
              providerSessions,
              providerThreads,
              providerTurns,
              messages,
              checkpointScopes,
              contextHandoffs,
              contextTransfers,
              turnItems,
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isProjectionStoreThreadNotFoundError(cause)
              ? cause
              : new ProjectionStoreReadError({ threadId, cause }),
          ),
        );

    const readHandoffHistory = (
      mode: "all" | "turn-start",
      threadId: ThreadId,
      runIds?: ReadonlyArray<RunId | null>,
    ) =>
      Effect.gen(function* () {
        if (mode === "all") yield* getThread(threadId);
        const items: OrchestrationV2TurnItem[] = [];
        yield* visitHandoffHistory(sql, threadId, runIds, mode, (item) => {
          const compact = compactHandoffItem(item, mode);
          if (compact !== undefined) items.push(compact);
        });
        return items;
      }).pipe(Effect.mapError(controlReadError(threadId)));

    const sumTurnStartHistory: ProjectionStoreV2Shape["sumTurnStartHistory"] = (
      threadId,
      cost,
      limit = Infinity,
    ) =>
      Effect.gen(function* () {
        let sum = 0;
        yield* visitHandoffHistory(
          sql,
          threadId,
          undefined,
          "turn-start",
          (item) => {
            const measurable = nativeHandoffItem(item);
            if (measurable !== undefined) sum += cost(measurable);
          },
          () => sum >= limit,
        );
        return sum;
      }).pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })));

    const getThreadProjection: ProjectionStoreV2Shape["getThreadProjection"] = (threadId) =>
      readProjection(threadId, new Set());

    const getRuntimeRecoveryProjection: ProjectionStoreV2Shape["getRuntimeRecoveryProjection"] = (
      threadId,
    ) =>
      Effect.gen(function* () {
        const threadRows = yield* sql<PayloadRow>`
            SELECT payload_json FROM orchestration_v2_projection_threads
            WHERE thread_id = ${threadId}
          `;
        if (threadRows[0] === undefined) {
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        }
        const [
          thread,
          runRows,
          attemptRows,
          nodeRows,
          subagentRows,
          providerSessionRows,
          providerThreadRows,
          providerTurnRows,
          runtimeRequestRows,
          messageRows,
          turnItemRows,
        ] = yield* Effect.all([
          decodeThreadPayload(threadRows[0].payload_json),
          sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_runs AS run
              WHERE run.thread_id = ${threadId}
                AND (
                  run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  OR run.run_id = (
                    SELECT latest.run_id FROM orchestration_v2_projection_runs AS latest
                    WHERE latest.thread_id = ${threadId}
                    ORDER BY latest.ordinal DESC LIMIT 1
                  )
                  OR run.run_id IN (
                    SELECT (
                      SELECT ended.run_id FROM orchestration_v2_projection_runs AS ended
                      WHERE ended.thread_id = ${threadId}
                        AND ended.provider_thread_id = roster.provider_thread_id
                        -- Recovery can discover that the unfinished run never reached its provider.
                        AND ended.status NOT IN (
                          'queued', 'preparing', 'starting', 'running', 'waiting', 'rolled_back'
                        )
                        AND NOT (
                          json_type(ended.payload_json, '$.startedAt') = 'null'
                          AND json_type(ended.payload_json, '$.restartContinuationOfRunId') IS NULL
                        )
                      ORDER BY ended.ordinal DESC LIMIT 1
                    )
                    FROM orchestration_v2_projection_provider_threads AS roster
                    WHERE roster.thread_id = ${threadId}
                      AND CASE WHEN json_valid(roster.payload_json)
                        THEN json_array_length(roster.payload_json, '$.pendingBackgroundTasks') > 0
                        ELSE 0 END
                  )
                  OR run.run_id IN (
                    SELECT item.run_id FROM orchestration_v2_projection_turn_items AS item
                    WHERE item.thread_id = ${threadId}
                      AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                      AND item.status IN ('pending', 'running', 'waiting')
                      AND item.run_id IS NOT NULL
                  )
                )
              ORDER BY run.ordinal ASC
            `,
          sql<PayloadRow>`
              SELECT attempt.payload_json
              FROM orchestration_v2_projection_run_attempts AS attempt
              WHERE attempt.thread_id = ${threadId}
                AND attempt.run_id IN (
                  SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId}
                    AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
              ORDER BY attempt.run_id ASC, attempt.attempt_ordinal ASC
            `,
          sql<PayloadRow>`
              SELECT node.payload_json FROM orchestration_v2_projection_nodes AS node
              WHERE node.thread_id = ${threadId}
                AND node.status IN ('pending', 'starting', 'running', 'waiting')
                AND (
                  (node.run_id IS NULL AND node.kind = 'root_turn')
                  OR node.node_id IN (
                    SELECT node_id FROM orchestration_v2_projection_runtime_requests
                    WHERE thread_id = ${threadId} AND status = 'pending'
                  )
                  OR node.run_id IN (
                    SELECT run_id FROM orchestration_v2_projection_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR node.node_id IN (
                    SELECT item.node_id FROM orchestration_v2_projection_turn_items AS item
                    WHERE item.thread_id = ${threadId}
                      AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                  OR node.node_id IN (
                    SELECT json_extract(item.payload_json, '$.subagentId')
                    FROM orchestration_v2_projection_turn_items AS item
                    WHERE item.thread_id = ${threadId} AND item.type = 'subagent'
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                )
              ORDER BY COALESCE(node.started_at, ''), node.node_id ASC
            `,
          sql<PayloadRow>`
              SELECT subagent.payload_json FROM orchestration_v2_projection_subagents AS subagent
              WHERE subagent.thread_id = ${threadId}
                AND subagent.status IN ('pending', 'starting', 'running', 'waiting')
                AND (
                  subagent.run_id IN (
                    SELECT run_id FROM orchestration_v2_projection_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR subagent.subagent_id IN (
                    SELECT json_extract(item.payload_json, '$.subagentId')
                    FROM orchestration_v2_projection_turn_items AS item
                    WHERE item.thread_id = ${threadId} AND item.type = 'subagent'
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                )
              ORDER BY COALESCE(subagent.started_at, ''), subagent.subagent_id ASC
            `,
          sql<PayloadRow>`
              SELECT DISTINCT session.payload_json
              FROM orchestration_v2_projection_provider_sessions AS session
              JOIN orchestration_v2_projection_provider_session_bindings AS binding
                ON binding.provider_session_id = session.provider_session_id
              WHERE binding.thread_id = ${threadId}
                AND (
                  session.status NOT IN ('stopped', 'error')
                  OR session.provider_session_id IN (
                    SELECT provider_thread.provider_session_id
                    FROM orchestration_v2_projection_provider_threads AS provider_thread
                    WHERE provider_thread.provider_thread_id IN (
                      SELECT run.provider_thread_id
                      FROM orchestration_v2_projection_runs AS run
                      WHERE run.thread_id = ${threadId}
                        AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                    )
                  )
                )
              ORDER BY session.updated_at ASC, session.provider_session_id ASC
            `,
          sql<PayloadRow>`
              SELECT provider_thread.payload_json
              FROM orchestration_v2_projection_provider_threads AS provider_thread
              WHERE (
                  provider_thread.thread_id = ${threadId}
                  OR EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_nodes AS owner
                    WHERE owner.node_id = provider_thread.owner_node_id
                      AND owner.thread_id = ${threadId}
                  )
                  OR EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_subagents AS subagent
                    WHERE subagent.provider_thread_id = provider_thread.provider_thread_id
                      AND subagent.thread_id = ${threadId}
                  )
                )
                AND (
                  provider_thread.status = 'active'
                  OR CASE WHEN json_valid(provider_thread.payload_json)
                    THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
                    ELSE 0 END
                  OR provider_thread.provider_thread_id IN (
                    SELECT run.provider_thread_id FROM orchestration_v2_projection_runs AS run
                    WHERE run.thread_id = ${threadId}
                      AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR provider_thread.provider_thread_id IN (
                    SELECT item.provider_thread_id
                    FROM orchestration_v2_projection_turn_items AS item
                    WHERE item.thread_id = ${threadId}
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                  -- A native subagent's item names its own provider thread; the
                  -- run that waits on it (see awaitingProviderThreadId) is woken.
                  OR provider_thread.provider_thread_id IN (
                    SELECT run.provider_thread_id
                    FROM orchestration_v2_projection_turn_items AS item
                    JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
                    WHERE item.thread_id = ${threadId}
                      AND item.status IN ('pending', 'running', 'waiting')
                  )
                )
              ORDER BY COALESCE(provider_thread.first_run_ordinal, 0), provider_thread.provider_thread_id ASC
            `,
          sql<PayloadRow>`
              SELECT provider_turn.payload_json
              FROM orchestration_v2_projection_provider_turns AS provider_turn
              WHERE provider_turn.thread_id = ${threadId}
                AND provider_turn.status IN ('pending', 'starting', 'running', 'waiting')
                AND provider_turn.run_attempt_id IN (
                  SELECT attempt_id FROM orchestration_v2_projection_run_attempts
                  WHERE thread_id = ${threadId}
                    AND run_id IN (
                      SELECT run_id FROM orchestration_v2_projection_runs
                      WHERE thread_id = ${threadId}
                        AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                    )
                )
              ORDER BY provider_turn.provider_thread_id ASC, provider_turn.ordinal ASC
            `,
          sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_runtime_requests
              WHERE thread_id = ${threadId} AND status = 'pending'
              ORDER BY created_at ASC, runtime_request_id ASC
            `,
          sql<PayloadRow>`
              SELECT message.payload_json FROM orchestration_v2_projection_messages AS message
              WHERE message.thread_id = ${threadId} AND message.streaming = 1
                AND message.run_id IN (
                  SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${threadId}
                    AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                )
              ORDER BY message.created_at ASC, message.message_id ASC
            `,
          sql<PayloadRow>`
              SELECT item.payload_json FROM orchestration_v2_projection_turn_items AS item
              WHERE item.thread_id = ${threadId}
                AND item.status IN ('pending', 'running', 'waiting')
                AND (
                  item.run_id IN (
                    SELECT run_id FROM orchestration_v2_projection_runs
                    WHERE thread_id = ${threadId}
                      AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                  )
                  OR item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                  OR (
                    item.type IN ('approval_request', 'user_input_request')
                    AND json_extract(item.payload_json, '$.requestId') IN (
                      SELECT runtime_request_id FROM orchestration_v2_projection_runtime_requests
                      WHERE thread_id = ${threadId} AND status = 'pending'
                    )
                  )
                  OR (
                    item.run_id IS NULL
                    AND item.node_id IN (
                      SELECT node_id FROM orchestration_v2_projection_nodes
                      WHERE thread_id = ${threadId}
                        AND run_id IS NULL
                        AND kind = 'root_turn'
                        AND status IN ('pending', 'running', 'waiting')
                    )
                  )
                )
              ORDER BY item.ordinal ASC, item.turn_item_id ASC
            `,
        ]);
        const [
          runs,
          attempts,
          nodes,
          subagents,
          providerSessions,
          providerThreads,
          providerTurns,
          runtimeRequests,
          messages,
          turnItems,
        ] = yield* Effect.all([
          decodeRows(decodeRunPayload, threadId)(runRows),
          decodeRows(decodeRunAttemptPayload, threadId)(attemptRows),
          decodeRows(decodeNodePayload, threadId)(nodeRows),
          decodeRows(decodeSubagentPayload, threadId)(subagentRows),
          decodeRows(decodeProviderSessionPayload, threadId)(providerSessionRows),
          decodeRows(decodeProviderThreadPayload, threadId)(providerThreadRows),
          decodeRows(decodeProviderTurnPayload, threadId)(providerTurnRows),
          decodeRows(decodeRuntimeRequestPayload, threadId)(runtimeRequestRows),
          decodeRows(decodeMessagePayload, threadId)(messageRows),
          decodeRows(decodeTurnItemPayload, threadId)(turnItemRows),
        ]);
        return {
          thread,
          runs,
          attempts,
          nodes,
          subagents,
          providerSessions,
          providerThreads,
          providerTurns,
          runtimeRequests,
          messages,
          turnItems,
        } satisfies ProjectionRuntimeRecoveryState;
      }).pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

    const getThreadGroupMembers: ProjectionStoreV2Shape["getThreadGroupMembers"] = (groupId) =>
      Effect.gen(function* () {
        const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL AND
          CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END = ${groupId}
          ORDER BY thread_id
        `;
        return (yield* Effect.forEach(rows, (row) => decodeThreadPayload(row.payload_json))).filter(
          canRetainGroup,
        );
      }).pipe(Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })));

    const getThread: ProjectionStoreV2Shape["getThread"] = (threadId) =>
      Effect.gen(function* () {
        const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_threads
          WHERE thread_id = ${threadId}
        `;
        if (rows[0] === undefined) {
          return yield* new ProjectionStoreThreadNotFoundError({ threadId });
        }
        return yield* decodeThreadPayload(rows[0].payload_json);
      }).pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

    const requireThread = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId} LIMIT 1
      `;
        if (rows.length === 0) return yield* new ProjectionStoreThreadNotFoundError({ threadId });
      });
    const controlReadError = (threadId: ThreadId) => (cause: unknown) =>
      isProjectionStoreThreadNotFoundError(cause)
        ? cause
        : new ProjectionStoreReadError({ threadId, cause });

    const getPendingNativeRequests: ProjectionStoreV2Shape["getPendingNativeRequests"] = (
      threadId,
      providerTurnId,
      retained,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<PayloadRow>`
              SELECT request.payload_json FROM orchestration_v2_projection_runtime_requests request
              WHERE request.thread_id = ${threadId} AND request.provider_turn_id = ${providerTurnId}
                AND request.status = 'pending'
                AND ${sql.in("kind", ["user_input", ...ProviderRequestKind.literals])}
                -- A nested approval points to the top-level child even if that child has
                -- finished. Only the provider knows whether the descendant is still waiting.
                AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_nodes node
                  JOIN orchestration_v2_projection_subagents child ON child.subagent_id = node.parent_node_id
                  WHERE node.node_id = request.node_id AND node.thread_id = request.thread_id
                    AND node.kind = 'approval_request' AND child.thread_id = request.thread_id
                )
            `;
            const kept = new Set(retained);
            const runtimeRequests = (yield* decodeRows(
              decodeRuntimeRequestPayload,
              threadId,
            )(rows)).filter(
              (request) => request.responseCapability.type !== "message" && !kept.has(request.id),
            );
            if (runtimeRequests.length === 0) return { runtimeRequests, nodes: [], turnItems: [] };
            const nodeIds = runtimeRequests.map((request) => request.nodeId);
            const nodeRows = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_nodes
              WHERE thread_id = ${threadId} AND ${sql.in("node_id", nodeIds)}
                AND kind IN ('approval_request', 'user_input_request')
            `;
            const itemRows = yield* sql<PayloadRow>`
              SELECT payload_json FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ${threadId} AND provider_turn_id = ${providerTurnId}
                AND type IN ('approval_request', 'user_input_request')
                AND status IN ('pending', 'running', 'waiting')
            `;
            const requestIds = new Set(runtimeRequests.map((request) => request.id));
            return {
              runtimeRequests,
              nodes: yield* decodeRows(decodeNodePayload, threadId)(nodeRows),
              turnItems: (yield* decodeRows(decodeTurnItemPayload, threadId)(itemRows)).filter(
                (item) =>
                  (item.type === "user_input_request" || item.type === "approval_request") &&
                  requestIds.has(item.requestId),
              ),
            };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getPlan: ProjectionStoreV2Shape["getPlan"] = (threadId, planId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const rows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_plans
          WHERE thread_id = ${threadId} AND plan_id = ${planId}`;
            return rows[0] === undefined
              ? undefined
              : yield* decodePlanPayload(rows[0].payload_json);
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const hasUnpairedRunInterruptRequest: ProjectionStoreV2Shape["hasUnpairedRunInterruptRequest"] =
      (threadId, requestId, resultId) =>
        Effect.gen(function* () {
          const rows = yield* sql<{ pending: number }>`
        SELECT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND turn_item_id = ${requestId}
        ) AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND turn_item_id = ${resultId}
        ) AS pending
      `;
          return rows[0]?.pending === 1;
        }).pipe(Effect.mapError(controlReadError(threadId)));

    const getRuntimeRequest: ProjectionStoreV2Shape["getRuntimeRequest"] = (threadId, requestId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const rows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id = ${threadId} AND runtime_request_id = ${requestId}
        `;
            return rows[0] === undefined
              ? undefined
              : yield* decodeRuntimeRequestPayload(rows[0].payload_json);
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getProviderControlContext: ProjectionStoreV2Shape["getProviderControlContext"] = (
      threadId,
      target,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            // Match the full projection's ownership scope, but fetch only the target
            // records. Transcript items and fork ancestors are never read here.
            const [threadRows, turnRows, attemptRows, messageRows] = yield* Effect.all([
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id = ${target.providerThreadId} AND (
              thread_id = ${threadId}
              OR owner_node_id IN (SELECT node_id FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId})
              OR provider_thread_id IN (SELECT provider_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId})
            )`,
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_turns
            WHERE thread_id = ${threadId} AND provider_turn_id = ${target.providerTurnId}`,
              target.attemptId === undefined
                ? Effect.succeed([] as ReadonlyArray<PayloadRow>)
                : sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_run_attempts
              WHERE thread_id = ${threadId} AND attempt_id = ${target.attemptId}`,
              target.messageId === undefined
                ? Effect.succeed([] as ReadonlyArray<PayloadRow>)
                : sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_messages
              WHERE thread_id = ${threadId} AND message_id = ${target.messageId}`,
            ]);
            const providerThread =
              threadRows[0] === undefined
                ? undefined
                : yield* decodeProviderThreadPayload(threadRows[0].payload_json);
            const providerTurn =
              turnRows[0] === undefined
                ? undefined
                : yield* decodeProviderTurnPayload(turnRows[0].payload_json);
            const attempt =
              attemptRows[0] === undefined
                ? undefined
                : yield* decodeRunAttemptPayload(attemptRows[0].payload_json);
            const message =
              messageRows[0] === undefined
                ? undefined
                : yield* decodeMessagePayload(messageRows[0].payload_json);
            let run: OrchestrationV2Run | undefined;
            if (target.messageId !== undefined && providerTurn !== undefined) {
              const rows =
                yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_runs
            WHERE thread_id = ${threadId} AND json_extract(payload_json, '$.activeAttemptId') IS ${providerTurn.runAttemptId}
            ORDER BY ordinal ASC LIMIT 1`;
              if (rows[0] !== undefined) run = yield* decodeRunPayload(rows[0].payload_json);
            }
            return { providerThread, providerTurn, attempt, message, run };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getRunningTurnContext: ProjectionStoreV2Shape["getRunningTurnContext"] = (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const rows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} AND status = 'running' ORDER BY ordinal ASC LIMIT 1`;
            const run =
              rows[0] === undefined ? undefined : yield* decodeRunPayload(rows[0].payload_json);
            if (run === undefined)
              return { run, providerThread: undefined, providerTurn: undefined };
            const threadRows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = ${run.providerThreadId}`;
            const turnRows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_turns
          WHERE provider_thread_id = ${run.providerThreadId}
            AND run_attempt_id = ${run.activeAttemptId}
            AND node_id = ${run.rootNodeId}
            AND status = 'running'`;
            return {
              run,
              providerThread:
                threadRows[0] === undefined
                  ? undefined
                  : yield* decodeProviderThreadPayload(threadRows[0].payload_json),
              providerTurn:
                turnRows[0] === undefined
                  ? undefined
                  : yield* decodeProviderTurnPayload(turnRows[0].payload_json),
            };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getThreadProviderContext: ProjectionStoreV2Shape["getThreadProviderContext"] = (
      threadId,
      targetInstanceId,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const thread = yield* getThread(threadId);
            const sessionRows = yield* sql<PayloadRow>`
          SELECT session.payload_json FROM orchestration_v2_projection_provider_sessions AS session
          JOIN orchestration_v2_projection_provider_session_bindings AS binding
            ON binding.provider_session_id = session.provider_session_id
          WHERE binding.thread_id = ${threadId}
          ORDER BY session.updated_at ASC, session.provider_session_id ASC
        `;
            const threadRows =
              targetInstanceId === undefined
                ? []
                : yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_provider_threads
          WHERE provider_thread_id = ${thread.activeProviderThreadId}
             OR provider_thread_id = (
               SELECT provider_thread_id FROM orchestration_v2_projection_provider_threads
               WHERE thread_id = ${threadId} AND owner_node_id IS NULL
                 AND provider_instance_id = ${targetInstanceId}
               ORDER BY updated_at DESC, provider_thread_id ASC LIMIT 1
             )
          ORDER BY updated_at ASC, provider_thread_id ASC
        `;
            return {
              thread,
              providerSessions: yield* decodeRows(
                decodeProviderSessionPayload,
                threadId,
              )(sessionRows),
              providerThreads: yield* decodeRows(decodeProviderThreadPayload, threadId)(threadRows),
            };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getRuntimeResponseContext: ProjectionStoreV2Shape["getRuntimeResponseContext"] = (
      threadId,
      requestId,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const request = yield* getRuntimeRequest(threadId, requestId);
            if (request === undefined)
              return { request, node: undefined, item: undefined, session: undefined };
            const nodeRows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
          WHERE thread_id = ${threadId} AND node_id = ${request.nodeId}`;
            const itemRows =
              yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${threadId} AND node_id = ${request.nodeId} AND type IN ('approval_request', 'user_input_request')
            AND json_extract(payload_json, '$.requestId') = ${requestId}
          ORDER BY ordinal ASC LIMIT 1`;
            const sessionRows =
              request.responseCapability.type !== "live"
                ? []
                : yield* sql<PayloadRow>`
          SELECT session.payload_json FROM orchestration_v2_projection_provider_sessions AS session
          JOIN orchestration_v2_projection_provider_session_bindings AS binding
            ON binding.provider_session_id = session.provider_session_id
          WHERE binding.thread_id = ${threadId} AND session.provider_session_id = ${request.responseCapability.providerSessionId}`;
            return {
              request,
              node:
                nodeRows[0] === undefined
                  ? undefined
                  : yield* decodeNodePayload(nodeRows[0].payload_json),
              item:
                itemRows[0] === undefined
                  ? undefined
                  : yield* decodeTurnItemPayload(itemRows[0].payload_json),
              session:
                sessionRows[0] === undefined
                  ? undefined
                  : yield* decodeProviderSessionPayload(sessionRows[0].payload_json),
            };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getCheckpointContext: ProjectionStoreV2Shape["getCheckpointContext"] = (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const threads = yield* sql<{ readonly thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads
            WHERE thread_id = ${threadId} LIMIT 1
          `;
            if (threads.length === 0) {
              return yield* new ProjectionStoreThreadNotFoundError({ threadId });
            }
            // Checkpoint diffs need no transcript or fork ancestry. Select just the
            // metadata columns so large run/checkpoint JSON payloads stay in SQLite.
            const [runs, checkpointScopes, checkpoints] = yield* Effect.all([
              sql`
              SELECT run_id AS id, ordinal, status
              FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId}
              ORDER BY ordinal ASC
            `,
              sql`
              SELECT scope_id AS id, run_id AS "runId", kind,
                json_extract(payload_json, '$.cwd') AS cwd,
                json_extract(payload_json, '$.label') AS label,
                json_extract(payload_json, '$.relativePath') AS "relativePath"
              FROM orchestration_v2_projection_checkpoint_scopes
              WHERE thread_id = ${threadId}
              ORDER BY ordinal_within_parent ASC, scope_id ASC
            `,
              sql`
              SELECT scope_id AS "scopeId", run_id AS "runId",
                app_run_ordinal AS "appRunOrdinal",
                ordinal_within_scope AS "ordinalWithinScope", status,
                json_extract(payload_json, '$.ref') AS ref
              FROM orchestration_v2_projection_checkpoints
              WHERE thread_id = ${threadId}
              ORDER BY scope_id ASC, ordinal_within_scope ASC
            `,
            ]);
            return yield* decodeCheckpointContext({
              runs,
              // Only repository scopes carry these; SQLite reads an absent key as null.
              checkpointScopes: checkpointScopes.map(({ label, relativePath, ...scope }) => ({
                ...scope,
                ...(label == null ? {} : { label }),
                ...(relativePath == null ? {} : { relativePath }),
              })),
              checkpoints,
            });
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isProjectionStoreThreadNotFoundError(cause)
              ? cause
              : new ProjectionStoreReadError({ threadId, cause }),
          ),
        );

    const getCheckpointCaptureContext: ProjectionStoreV2Shape["getCheckpointCaptureContext"] = (
      threadId,
      target,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const runRows = yield* sql<PayloadRow>`
          SELECT payload_json FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} AND run_id = ${target.runId}`;
            const run =
              runRows[0] === undefined
                ? undefined
                : yield* decodeRunPayload(runRows[0].payload_json);
            const [nodeRows, scopeRows, providerRows, readyRows] = yield* Effect.all([
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_nodes
            WHERE thread_id = ${threadId} AND node_id = ${run?.rootNodeId ?? null}`,
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
            WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId}`,
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_provider_threads
            WHERE provider_thread_id = ${run?.providerThreadId ?? null}
              AND (thread_id = ${threadId}
                OR owner_node_id IN (SELECT node_id FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId})
                OR provider_thread_id IN (SELECT provider_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ${threadId}))`,
              sql<{ readonly ordinal: number }>`SELECT ordinal_within_scope AS ordinal
            FROM orchestration_v2_projection_checkpoints
            WHERE thread_id = ${threadId} AND scope_id = ${target.scopeId} AND status = 'ready'`,
            ]);
            const [threadRows, repositoryScopeRows, repositoryCheckpointRows] = yield* Effect.all([
              sql<{
                readonly project_id: ProjectId;
                readonly worktree_path: string | null;
                readonly side_chat: number | null;
              }>`SELECT project_id,
                json_extract(payload_json, '$.worktreePath') AS worktree_path,
                json_extract(payload_json, '$.lineage.sideChat') AS side_chat
              FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}`,
              sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes
              WHERE thread_id = ${threadId} AND kind = 'repository'`,
              sql<{ readonly scopeId: CheckpointScopeId; readonly ordinal: number }>`
              SELECT checkpoints.scope_id AS "scopeId", checkpoints.ordinal_within_scope AS ordinal
              FROM orchestration_v2_projection_checkpoints AS checkpoints
              JOIN orchestration_v2_projection_checkpoint_scopes AS scopes
                ON scopes.scope_id = checkpoints.scope_id
              WHERE checkpoints.thread_id = ${threadId} AND scopes.kind = 'repository'
                AND checkpoints.status = 'ready'`,
            ]);
            const threadRow = threadRows[0];
            return {
              run,
              rootNode:
                nodeRows[0] === undefined
                  ? undefined
                  : yield* decodeNodePayload(nodeRows[0].payload_json),
              scope:
                scopeRows[0] === undefined
                  ? undefined
                  : yield* decodeCheckpointScopePayload(scopeRows[0].payload_json),
              providerThread:
                providerRows[0] === undefined
                  ? undefined
                  : yield* decodeProviderThreadPayload(providerRows[0].payload_json),
              readyCheckpointOrdinals: readyRows.map(({ ordinal }) => ordinal),
              thread:
                threadRow === undefined || threadRow.side_chat
                  ? undefined
                  : { projectId: threadRow.project_id, worktreePath: threadRow.worktree_path },
              repositoryScopes: yield* Effect.forEach(repositoryScopeRows, (row) =>
                decodeCheckpointScopePayload(row.payload_json),
              ),
              repositoryCheckpoints: repositoryCheckpointRows.map((row) => ({
                scopeId: row.scopeId,
                ordinal: row.ordinal,
              })),
            };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getRunMessage: ProjectionStoreV2Shape["getRunMessage"] = (threadId, runId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const rows = yield* sql<PayloadRow>`
          SELECT message.payload_json FROM orchestration_v2_projection_messages AS message
          JOIN orchestration_v2_projection_runs AS run
            ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
          WHERE run.thread_id = ${threadId} AND run.run_id = ${runId}
            AND message.thread_id = ${threadId}`;
            return rows[0] === undefined
              ? undefined
              : yield* decodeMessagePayload(rows[0].payload_json);
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const canStartQueuedRun: ProjectionStoreV2Shape["canStartQueuedRun"] = (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireThread(threadId);
            const rows = yield* sql<{ readonly ready: number }>`
          SELECT 1 AS ready FROM orchestration_v2_projection_threads AS thread
          WHERE thread.thread_id = ${threadId} AND thread.archived_at IS NULL AND thread.deleted_at IS NULL
            AND EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId} AND status = 'queued'
                AND json_extract(payload_json, '$.queueHeld') IS NOT 1)
            AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
              WHERE thread_id = ${threadId}
                AND status IN ('preparing', 'starting', 'running', 'waiting'))`;
            return rows.length > 0;
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const getRunCount: ProjectionStoreV2Shape["getRunCount"] = (threadId) =>
      sql<{
        count: number;
      }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows[0]?.count ?? 0),
        Effect.mapError(controlReadError(threadId)),
      );
    /**
     * The roots a thread's family is stored under: its own, and the one of each thread a captain
     * took over, which a child that started during the move can still name.
     */
    const familyRootIds = (threadId: ThreadId) => {
      const ownRoot = sql`(
        SELECT json_extract(member.payload_json, '$.lineage.rootThreadId')
        FROM orchestration_v2_projection_threads member
        WHERE member.thread_id = ${threadId}
      )`;
      return sql`(
        SELECT ${ownRoot}
        UNION ALL
        SELECT json_extract(moved.payload_json, '$.takenOver.lineage.rootThreadId')
        FROM orchestration_v2_projection_threads moved
        WHERE CASE WHEN json_valid(moved.payload_json)
            THEN json_extract(moved.payload_json, '$.lineage.rootThreadId') END = ${ownRoot}
          AND json_type(moved.payload_json, '$.takenOver') = 'object'
      )`;
    };
    const getMessageCount: ProjectionStoreV2Shape["getMessageCount"] = (threadId) =>
      sql<{
        count: number;
      }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_messages WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => rows[0]?.count ?? 0),
        Effect.mapError(controlReadError(threadId)),
      );
    const getNextTurnItemOrdinal: ProjectionStoreV2Shape["getNextTurnItemOrdinal"] = (threadId) =>
      sql<{ ordinal: number | null }>`SELECT MAX(ordinal) AS ordinal
        FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`.pipe(
        Effect.map((rows) => (rows[0]?.ordinal ?? 0) + 1),
        Effect.mapError(controlReadError(threadId)),
      );

    const getTurnItem: ProjectionStoreV2Shape["getTurnItem"] = ({ threadId, itemId }) =>
      sql<{ payload_json: string }>`SELECT payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${itemId} AND thread_id = ${threadId}`.pipe(
        Effect.flatMap((rows) =>
          rows[0] === undefined
            ? Effect.succeed(null)
            : decodeTurnItemPayload(rows[0].payload_json),
        ),
        Effect.mapError(controlReadError(threadId)),
      );

    // A run fork shows its source's history through the fork run without copying it, and every
    // run fork below it shows that history too. Returns the last source run live forks show, with
    // and without `leavingForkId`.
    const lastRunsShownByLiveForks = (threadId: ThreadId, leavingForkId: ThreadId) =>
      sql<{ with_fork: number | null; without_fork: number | null }>`
        WITH RECURSIVE showing(thread_id, deleted_at, through) AS (
          SELECT fork.thread_id, fork.deleted_at, fork_run.ordinal
          FROM orchestration_v2_projection_context_transfers AS transfer
          JOIN orchestration_v2_projection_threads AS fork
            ON fork.thread_id = transfer.target_thread_id
          JOIN orchestration_v2_projection_runs AS fork_run
            ON fork_run.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
          WHERE transfer.source_thread_id = ${threadId}
            AND transfer.type = 'fork'
            AND fork_run.thread_id = ${threadId}
            AND json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
            AND json_extract(fork.payload_json, '$.forkedFrom.threadId') = ${threadId}
            AND json_extract(fork.payload_json, '$.lineage.sideChat') IS NOT 1
          UNION
          SELECT child.thread_id, child.deleted_at, showing.through
          FROM showing
          JOIN orchestration_v2_projection_context_transfers AS transfer
            ON transfer.source_thread_id = showing.thread_id AND transfer.type = 'fork'
          JOIN orchestration_v2_projection_threads AS child
            ON child.thread_id = transfer.target_thread_id
          WHERE json_extract(child.payload_json, '$.forkedFrom.type') = 'run'
            AND json_extract(child.payload_json, '$.forkedFrom.threadId') = showing.thread_id
            AND json_extract(child.payload_json, '$.lineage.sideChat') IS NOT 1
        )
        SELECT
          MAX(through) AS with_fork,
          MAX(CASE WHEN thread_id <> ${leavingForkId} THEN through END) AS without_fork
        FROM showing
        WHERE deleted_at IS NULL
      `.pipe(Effect.map((rows) => rows[0] ?? { with_fork: null, without_fork: null }));

    const isRunShownByLiveFork: ProjectionStoreV2Shape["isRunShownByLiveFork"] = Effect.fn(
      "ProjectionStore.isRunShownByLiveFork",
    )(
      function* (threadId, runId) {
        const shown = yield* lastRunsShownByLiveForks(threadId, threadId);
        const rows = yield* sql`
          SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id = ${threadId} AND run_id = ${runId} AND ordinal <= ${shown.with_fork}
        `;
        return rows.length > 0;
      },
      (effect, threadId) => effect.pipe(Effect.mapError(controlReadError(threadId))),
    );

    // A row with no run predates every run (-1), so any live fork shows it.
    const runOrdinalBetween = (runIdColumn: string, from: number, through: number) => sql`
      COALESCE((
        SELECT run.ordinal FROM orchestration_v2_projection_runs AS run
        WHERE run.run_id = ${sql.literal(runIdColumn)}
      ), -1) BETWEEN ${from} AND ${through}
    `;

    const runAttachmentIds = Effect.fn("ProjectionStore.runAttachmentIds")(function* (
      threadId: ThreadId,
      from: number,
      through: number,
    ) {
      // Every rendered page sets inline_work_output. A stopped recording does not, but
      // its result is a few short fields. Other tool outputs, gigabytes in a long thread, stay unread.
      const hasRenderMarker = sql`CASE
        WHEN item.inline_work_output = 1 THEN item.payload_json LIKE '%htmlRender%'
          OR item.payload_json LIKE '%preview_recording_stop%'
        WHEN octet_length(item.payload_json) <= 65536
          THEN item.payload_json LIKE '%preview_recording_stop%'
        ELSE 0 END`;
      const itemInRuns = runOrdinalBetween("item.run_id", from, through);
      // A window that skips early runs is usually a few runs, so check the run first and
      // skip reading the other runs' large tool outputs. CASE keeps SQLite to that order.
      const isRenderInRuns =
        from <= -1
          ? sql`${hasRenderMarker} AND ${itemInRuns}`
          : sql`CASE WHEN ${itemInRuns} THEN ${hasRenderMarker} ELSE 0 END`;
      const [messages, answerFiles] = yield* Effect.all([
        sql<{ id: string }>`
      SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
      FROM orchestration_v2_projection_messages AS message,
        json_each(message.payload_json, '$.attachments') AS attachment
      WHERE message.thread_id = ${threadId}
        AND ${runOrdinalBetween("message.run_id", from, through)}
    `,
        sql<{ id: string }>`
      SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
      FROM orchestration_v2_projection_turn_items AS item,
        json_each(item.payload_json, '$.questionAnswer.attachmentsByQuestionId') AS question,
        json_each(question.value) AS attachment
      WHERE item.thread_id = ${threadId}
        AND item.type = 'user_input_request'
        AND ${runOrdinalBetween("item.run_id", from, through)}
    `,
      ]);
      // A tool can quote a render marker in a large input or result. Only read
      // matching tools' results, never the HTML source in their arguments.
      const renders = yield* sql<{ readonly payload_json: string }>`
        SELECT json_object(
          'toolName', json_extract(item.payload_json, '$.toolName'),
          'output', json_extract(item.payload_json, '$.output')
        ) AS payload_json
        FROM orchestration_v2_projection_turn_items AS item
        WHERE item.thread_id = ${threadId}
          AND item.type = 'dynamic_tool'
          AND ${isRenderInRuns}
          AND (json_extract(item.payload_json, '$.toolName') LIKE '%html_render'
            OR json_extract(item.payload_json, '$.toolName') LIKE '%preview_recording_stop')
      `;
      return [
        ...messages.map((row) => row.id),
        ...answerFiles.map((row) => row.id),
        ...threadToolAttachmentIds(
          threadId,
          renders.map((row) => {
            const item = parseEncodedPayload(row.payload_json);
            return {
              toolName: typeof item.toolName === "string" ? item.toolName : null,
              output: item.output,
            };
          }),
        ),
      ];
    });

    const unshownRunAttachmentIds = Effect.fn("ProjectionStore.unshownRunAttachmentIds")(function* (
      threadId: ThreadId,
      from: number,
      through: number,
    ) {
      if (from > through) return [];
      const candidates = yield* runAttachmentIds(threadId, from, through);
      if (from <= -1 || candidates.length === 0) return candidates;
      const retained = new Set(yield* runAttachmentIds(threadId, -1, from - 1));
      return candidates.filter((id) => !retained.has(id));
    });

    // Deleting a fork also frees what its deleted sources kept only for it.
    const getThreadAttachmentIds: ProjectionStoreV2Shape["getThreadAttachmentIds"] = Effect.fn(
      "ProjectionStore.getThreadAttachmentIds",
    )(
      function* (threadId) {
        const deletedSources = yield* sql<{ thread_id: ThreadId }>`
          WITH RECURSIVE source(thread_id) AS (
            SELECT json_extract(thread.payload_json, '$.forkedFrom.threadId')
            FROM orchestration_v2_projection_threads AS thread
            WHERE thread.thread_id = ${threadId}
              AND json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
              AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
            UNION
            SELECT json_extract(thread.payload_json, '$.forkedFrom.threadId')
            FROM orchestration_v2_projection_threads AS thread
            JOIN source USING (thread_id)
            WHERE thread.deleted_at IS NOT NULL
              AND json_extract(thread.payload_json, '$.forkedFrom.type') = 'run'
              AND json_extract(thread.payload_json, '$.lineage.sideChat') IS NOT 1
          )
          SELECT thread.thread_id
          FROM source
          JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
          WHERE thread.deleted_at IS NOT NULL
        `;
        const afterRun = (ordinal: number | null) => (ordinal === null ? -1 : ordinal + 1);
        const own = yield* lastRunsShownByLiveForks(threadId, threadId);
        const released = yield* Effect.forEach(deletedSources, ({ thread_id: source }) =>
          lastRunsShownByLiveForks(source, threadId).pipe(
            Effect.flatMap((shown) =>
              shown.with_fork === null
                ? Effect.succeed([])
                : unshownRunAttachmentIds(source, afterRun(shown.without_fork), shown.with_fork),
            ),
          ),
        );
        return [
          ...new Set([
            ...(yield* unshownRunAttachmentIds(
              threadId,
              afterRun(own.with_fork),
              Number.MAX_SAFE_INTEGER,
            )),
            ...released.flat(),
          ]),
        ];
      },
      (effect, threadId) =>
        effect.pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause }))),
    );

    const getThreadRecords: ProjectionStoreV2Shape["getThreadRecords"] = (
      threadId,
      fields,
      filter,
    ) =>
      sql.withTransaction(readCanonicalProjection(threadId, undefined, fields, filter)).pipe(
        Effect.map(
          (projection) =>
            Object.fromEntries([
              ["thread", projection.thread],
              ...fields.map((field) => [field, projection[field]]),
            ]) as ProjectionRecords<(typeof fields)[number]>,
        ),
        Effect.mapError(controlReadError(threadId)),
      );

    const getDelegatedChildControls: ProjectionStoreV2Shape["getDelegatedChildControls"] = (
      threadId,
      input,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const records = yield* getThreadRecords(
              threadId,
              ["messages", "subagents", "providerThreads", "turnItems"],
              {
                delegatedTaskMessagesOnly: true,
                turnItemTypes: ["user_message", "notification"],
                turnItemStatuses: ["pending"],
                omitSettledSubagents: true,
              },
            );
            const { ids, floorId } = yield* readDelegatedRunIds(sql, threadId, input);
            const runIds = includeDelegatedWakes(ids, records.messages);
            const { runs, attempts } = yield* getThreadRecords(threadId, ["runs", "attempts"], {
              runIds,
              attemptRunIds: runIds,
            });
            const { providerTurns } = yield* getThreadRecords(threadId, ["providerTurns"], {
              providerTurnAttemptIds: attempts.map((attempt) => attempt.id),
            });
            return {
              ...records,
              runs,
              runsFloor: runs.find((run) => run.id === floorId),
              attempts,
              providerTurns,
            };
          }),
        )
        .pipe(Effect.mapError(controlReadError(threadId)));

    const hasRunForDelegatedTask: ProjectionStoreV2Shape["hasRunForDelegatedTask"] = (
      threadId,
      taskId,
    ) =>
      sql`
        SELECT 1 FROM orchestration_v2_projection_runs
          INDEXED BY orchestration_v2_projection_runs_delegated_task_idx
        WHERE thread_id = ${threadId} AND json_valid(payload_json)
          AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
          AND json_extract(payload_json, '$.delegatedTaskId') = ${taskId}
        LIMIT 1
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(controlReadError(threadId)),
      );

    const getThreadSnapshot: ProjectionStoreV2Shape["getThreadSnapshot"] = (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const projection = yield* getThreadProjection(threadId);
            const rows = yield* sql<{ readonly snapshot_sequence: number | null }>`
            SELECT MAX(sequence) AS snapshot_sequence
            FROM orchestration_events
            WHERE application_event_version = 2
              AND aggregate_kind = 'thread'
              AND stream_id = ${threadId}
          `;
            return {
              schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
              snapshotSequence: rows[0]?.snapshot_sequence ?? 0,
              projection,
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
              ? cause
              : new ProjectionStoreReadError({ threadId, cause }),
          ),
        );

    // Only the timeline index is assembled across fork ancestry. Payloads are read
    // after page selection, so a small MCP page never hydrates all tool output.
    type TimelineIndexItem = Pick<
      OrchestrationV2TurnItem,
      "id" | "threadId" | "runId" | "nodeId" | "type"
    > & {
      readonly inputIntent?: "queued_turn";
      readonly hasSentMessage?: true;
    };
    type TimelineIndexRow = {
      readonly sourceThreadId: ThreadId;
      readonly sourceItemId: TurnItemId;
      readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
      readonly item: TimelineIndexItem;
      readonly synthetic?: OrchestrationV2TurnItem;
    };
    const readTimelineIndex = (
      threadId: ThreadId,
      seen: ReadonlySet<ThreadId>,
    ): Effect.Effect<
      {
        readonly records: ProjectionRecords<"runs" | "attempts">;
        readonly local: ReadonlyArray<TimelineIndexRow>;
        readonly visible: ReadonlyArray<TimelineIndexRow>;
      },
      ProjectionStoreV2Error
    > =>
      Effect.gen(function* () {
        const records = yield* getThreadRecords(threadId, ["runs", "attempts"]);
        const rows = yield* sql<{
          turn_item_id: string;
          run_id: string | null;
          node_id: string | null;
          type: OrchestrationV2TurnItem["type"];
          input_intent: string | null;
          has_sent_message: number;
        }>`SELECT turn_item_id, run_id, node_id, type, has_sent_message,
          CASE WHEN type = 'user_message' THEN json_extract(payload_json, '$.inputIntent') END AS input_intent
        FROM orchestration_v2_projection_turn_items
          INDEXED BY orchestration_v2_projection_turn_items_window_ordinal_idx
        WHERE thread_id = ${threadId} AND inline_work_output >= 0
        ORDER BY ordinal ASC, turn_item_id ASC`;
        const items: Array<TimelineIndexItem> = rows.map((row) => ({
          id: TurnItemId.make(row.turn_item_id),
          threadId,
          runId: row.run_id === null ? null : RunId.make(row.run_id),
          nodeId: row.node_id === null ? null : NodeId.make(row.node_id),
          type: row.type,
          ...(row.has_sent_message === 1 ? { hasSentMessage: true as const } : {}),
          ...(row.input_intent === "queued_turn" ? { inputIntent: "queued_turn" as const } : {}),
        }));
        const local: Array<TimelineIndexRow> = items.map((item) => ({
          sourceThreadId: threadId,
          sourceItemId: item.id,
          visibility: "local",
          item,
        }));
        const isVisible = createOrchestrationV2TurnItemVisibility({
          runs: records.runs,
          attempts: records.attempts,
          items,
        });
        const visible = local.filter((row) => isVisible(row.item));
        const fork = records.thread.forkedFrom;
        if (fork?.type !== "run" || seen.has(fork.threadId)) return { records, local, visible };
        const source = yield* readTimelineIndex(fork.threadId, new Set([...seen, threadId]));
        const sourceRun = source.records.runs.find((run) => run.id === fork.runId);
        let inherited: Array<TimelineIndexRow> = [];
        if (sourceRun !== undefined) {
          const ordinals = new Map(source.records.runs.map((run) => [run.id, run.ordinal]));
          const sourceItems = source.local.map((row) => row.item);
          inherited = [
            ...source.visible.filter(
              (row) => row.item.threadId !== fork.threadId || row.item.type === "fork",
            ),
            ...source.local.filter(
              (row) =>
                !isOrchestrationV2SupersededInterrupt({
                  item: row.item,
                  attempts: source.records.attempts,
                  items: sourceItems,
                }) &&
                isTurnItemAtOrBeforeRun({
                  historyOrigin: source.records.thread.historyOrigin,
                  itemRunId: row.item.runId,
                  runOrdinalById: ordinals,
                  sourceRunOrdinal: sourceRun.ordinal,
                }),
            ),
          ].map((row) => ({ ...row, visibility: "inherited" }));
        }
        const marker = makeForkMarkerTurnItem({
          targetProjection: records,
          sourceThreadId: fork.threadId,
          sourceRunId: fork.runId,
        });
        return {
          records,
          local,
          visible: [
            ...inherited,
            {
              sourceThreadId: fork.threadId,
              sourceItemId: marker.id,
              visibility: "synthetic" as const,
              item: marker,
              synthetic: marker,
            },
            ...visible,
          ],
        };
      }).pipe(
        Effect.mapError((cause) =>
          isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
            ? cause
            : new ProjectionStoreReadError({ threadId, cause }),
        ),
      );

    const getTimelinePage: ProjectionStoreV2Shape["getTimelinePage"] = (threadId, options) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const index = yield* readTimelineIndex(threadId, new Set());
            const { page, hasMore, hasEarlier } = selectTimelinePage(
              index.visible.map((row, position) => ({ ...row, position })),
              options,
              (row) => row.item.hasSentMessage === true,
            );
            const items = yield* Effect.forEach(page, (row) =>
              Effect.gen(function* () {
                if (row.synthetic !== undefined)
                  return {
                    position: row.position,
                    sourceThreadId: row.sourceThreadId,
                    sourceItemId: row.sourceItemId,
                    visibility: row.visibility,
                    item: row.synthetic,
                  };
                const payloads =
                  yield* sql<PayloadRow>`SELECT payload_json FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${row.sourceThreadId} AND turn_item_id = ${row.sourceItemId}`;
                const decoded = yield* decodeRows(
                  decodeTurnItemPayload,
                  row.sourceThreadId,
                )(payloads);
                const item = decoded[0] && timelinePageItem(decoded[0], options);
                if (item === undefined)
                  return yield* new ProjectionStoreReadError({
                    threadId,
                    cause: "Timeline item disappeared during snapshot",
                  });
                return {
                  position: row.position,
                  sourceThreadId: row.sourceThreadId,
                  sourceItemId: row.sourceItemId,
                  visibility: row.visibility,
                  ...(row.item.hasSentMessage ? { sentByTool: true as const } : {}),
                  item,
                };
              }),
            );
            return {
              items,
              totalItems: index.visible.length,
              hasMore,
              hasEarlier,
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
              ? cause
              : new ProjectionStoreReadError({ threadId, cause }),
          ),
        );

    const getThreadSnapshotWindow: ProjectionStoreV2Shape["getThreadSnapshotWindow"] = (
      threadId,
      options,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const historyAnchor =
              options.anchorItemId === undefined
                ? undefined
                : {
                    itemId: options.anchorItemId,
                    threadId:
                      options.anchorThreadId ??
                      (yield* sql<{ readonly thread_id: string }>`
                        SELECT thread_id
                        FROM orchestration_v2_projection_turn_items
                        WHERE turn_item_id = ${options.anchorItemId}
                        LIMIT 1
                      `).map((row) => ThreadId.make(row.thread_id))[0] ??
                      threadId,
                  };
            const projection = yield* readProjection(threadId, new Set(), {
              rowLimit: options.rowLimit,
              userTurnLimit: options.userTurnLimit,
              ...(historyAnchor?.threadId === threadId
                ? { anchorItemId: historyAnchor.itemId }
                : {}),
              ...(historyAnchor === undefined ? {} : { historyAnchor }),
            });
            const rows = yield* sql<{ readonly snapshot_sequence: number | null }>`
              SELECT MAX(sequence) AS snapshot_sequence
              FROM orchestration_events
              WHERE application_event_version = 2
                AND aggregate_kind = 'thread'
                AND stream_id = ${threadId}
            `;
            return {
              schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
              snapshotSequence: rows[0]?.snapshot_sequence ?? 0,
              projection,
            };
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            isProjectionStoreThreadNotFoundError(cause) || isProjectionStoreReadError(cause)
              ? cause
              : new ProjectionStoreReadError({ threadId, cause }),
          ),
        );

    // A message's text trimmed of JavaScript trim whitespace.
    const trimmedMessageText = (alias: string) =>
      sql`trim(json_extract(${sql.literal(`${alias}.payload_json`)}, '$.text'),
        char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195,
          8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)
      )`;
    // Mirror idleCompactionOf.
    const isIdleCompactionMessage = (alias: string) => {
      const payload = sql.literal(`${alias}.payload_json`);
      return sql`(
        ${sql.literal(`${alias}.role`)} = 'user'
        AND lower(${trimmedMessageText(alias)}) = ${IDLE_COMPACTION_TEXT}
        AND coalesce(json_array_length(${payload}, '$.attachments'), 0) = 0
        AND (
          json_extract(${payload}, '$.idleCompaction') IS NOT NULL
          OR (
            json_extract(${payload}, '$.createdBy') = 'agent'
            AND json_extract(${payload}, '$.creationSource') = 'server'
          )
        )
      )`;
    };
    // Mirrors isSilentRunForShell.
    const isSilentShellRun = (alias: string) => {
      const run = sql.literal(alias);
      return sql`(
        ${run}.status <> 'failed'
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages prompt
          WHERE prompt.message_id = json_extract(${run}.payload_json, '$.userMessageId')
            AND ${isIdleCompactionMessage("prompt")}
        ) AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items compaction
          WHERE compaction.thread_id = ${run}.thread_id AND compaction.run_id = ${run}.run_id
            AND compaction.type = 'compaction'
            AND compaction.status = 'failed'
        )
      )`;
    };

    // Mirrors isBackgroundWakeRunForShell. Stored sources keep the legacy encoding, where a
    // command is background_command and a subagent is background_task with work "subagent".
    const isBackgroundWakeShellRun = (alias: string) => {
      const run = sql.literal(alias);
      return sql`EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages wake
        WHERE wake.message_id = json_extract(${run}.payload_json, '$.userMessageId')
          AND json_extract(wake.payload_json, '$.notification.source.kind')
            IN ('background_task', 'background_command', 'command', 'monitor')
          AND json_extract(wake.payload_json, '$.notification.source.work') IS NULL
          AND json_extract(wake.payload_json, '$.notification.outcome') = 'updated'
          AND json_extract(wake.payload_json, '$.delegatedCompletion') IS NULL
      ) AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages steer
        WHERE steer.run_id = ${run}.run_id
          AND json_extract(steer.payload_json, '$.createdBy') = 'user'
      )`;
    };

    // Mirrors isQuietRunForShell up to the tool check, which quietRunFromToolsJson finishes.
    // NULL when the run is not a quiet candidate, else a JSON array of its possible tool replies.
    // Keep ordinary dynamic tool results out of the payload. Only a rendered page can count.
    const quietShellRunTools = (alias: string) => {
      const run = sql.literal(alias);
      const shownByTools = sql`(
        SELECT json_group_array(json_object(
          'toolName', json_extract(shown.payload_json, '$.toolName'),
          'output', json(shown.payload_json -> '$.output')
        ))
        FROM orchestration_v2_projection_turn_items shown
        WHERE shown.run_id = ${run}.run_id
          AND shown.inline_work_output = 1
          AND shown.type = 'dynamic_tool'
          AND shown.status = 'completed'
          AND (shown.has_sent_message = 1 OR shown.payload_json LIKE '%htmlRender%')
      )`;
      return sql`CASE
        WHEN EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads captain
          WHERE captain.thread_id = ${run}.thread_id
            AND json_type(captain.payload_json, '$.captain') = 'object'
        ) THEN CASE WHEN ${run}.status = 'completed' THEN ${shownByTools} END
        WHEN NOT (
          ${run}.status = 'completed'
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_messages prompt
            WHERE prompt.message_id = json_extract(${run}.payload_json, '$.userMessageId')
              AND json_extract(prompt.payload_json, '$.scheduledTaskId') IS NOT NULL
          )
        ) THEN NULL
        WHEN EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages said
          WHERE said.run_id = ${run}.run_id
            AND said.message_id <> json_extract(${run}.payload_json, '$.userMessageId')
            AND (
              ${trimmedMessageText("said")} <> ''
              OR coalesce(json_array_length(said.payload_json, '$.attachments'), 0) > 0
            )
        ) THEN NULL
        ELSE ${shownByTools}
      END`;
    };

    const presentedShellRunId = (threadId: Statement.Fragment) => sql`(
      SELECT candidate.run_id
      FROM orchestration_v2_projection_runs candidate
      WHERE candidate.thread_id = ${threadId}
        AND NOT (
          candidate.status = 'queued'
          AND json_extract(candidate.payload_json, '$.queueHeld') IS 1
        )
        AND NOT (
          candidate.status = 'cancelled'
          AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
          AND candidate.completed_at IS NOT NULL
          -- A scalar subquery keeps ORDER BY, so the walk starts at the nearest earlier run,
          -- which usually settles it; EXISTS would scan from the oldest.
          AND (
            SELECT 1 FROM orchestration_v2_projection_runs earlier
            WHERE earlier.thread_id = candidate.thread_id
              AND earlier.ordinal < candidate.ordinal
              AND earlier.status <> 'queued'
              AND NOT ${isSilentShellRun("earlier")}
              AND (
                earlier.completed_at IS NULL
                OR julianday(earlier.completed_at) >= julianday(candidate.completed_at)
              )
            ORDER BY earlier.ordinal DESC
            LIMIT 1
          ) IS NOT NULL
        )
        AND NOT ${isSilentShellRun("candidate")}
      ORDER BY candidate.ordinal DESC, candidate.run_id DESC
      LIMIT 1
    )`;

    const permissionDeniedShellRun = (alias: string) => {
      const run = sql.literal(alias);
      return sql`(
        ${run}.status IS 'completed'
        AND json_extract(${run}.payload_json, '$.permissionDenied') IS 1
      )`;
    };

    // Matches the client's hasUnseenPermissionDenial.
    const unseenPermissionDenial = (alias: string) => sql`(
      ${permissionDeniedShellRun(alias)}
      AND COALESCE(
        julianday(json_extract(t.payload_json, '$.lastVisitedAt'))
          < julianday(${sql.literal(alias)}.completed_at),
        1
      )
    )`;

    const selectShellThreadRows = (
      threadId?: ThreadId,
      {
        location,
        projectId,
        unsettledOnly = false,
        familyOf,
        worktreePath,
        threadIds,
      }: ShellSnapshotOptions = {},
    ) =>
      sql<ShellThreadRow>`
            SELECT
              t.thread_id,
              t.payload_json,
              (SELECT item.payload_json FROM orchestration_v2_projection_turn_items item
               WHERE item.thread_id = t.thread_id AND item.type = 'todo_list'
                 AND json_extract(item.payload_json, '$.agentId') IS NULL
                 AND item.run_id = (SELECT r.run_id FROM orchestration_v2_projection_runs r
                   WHERE r.thread_id = t.thread_id AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                   ORDER BY r.ordinal DESC, r.run_id DESC LIMIT 1)
               ORDER BY item.ordinal DESC LIMIT 1) AS current_todo_payload_json,
              CASE
                WHEN json_extract(t.payload_json, '$.forkedFrom.type') = 'run'
                  THEN json_extract(t.payload_json, '$.forkedFrom.threadId')
                ELSE NULL
              END AS forked_from_run_source_thread_id,
              presented.run_id AS latest_run_id,
              presented.status AS latest_run_status,
              presented.requested_at AS latest_run_requested_at,
              json_extract(presented.payload_json, '$.startedAt') AS latest_run_started_at,
              presented.completed_at AS latest_run_completed_at,
              EXISTS (
                SELECT 1 FROM orchestration_v2_projection_turn_items stop_request
                  INDEXED BY orchestration_v2_projection_turn_items_stop_request_idx
                WHERE stop_request.thread_id = t.thread_id AND stop_request.run_id = presented.run_id
                  AND stop_request.type = 'run_interrupt_request' AND stop_request.status <> 'cancelled'
              ) AS latest_run_stop_requested,
              ${isBackgroundWakeShellRun("presented")} AS latest_run_background_wake,
              ${quietShellRunTools("presented")} AS latest_run_quiet_tools_json,
              ${permissionDeniedShellRun("presented")} AS latest_run_permission_denied,
              active.run_id AS active_run_id,
              active.status AS active_run_status,
              (
                SELECT r.status
                FROM orchestration_v2_projection_runs r
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND NOT ${isSilentShellRun("r")}
                ORDER BY r.ordinal DESC, r.run_id DESC
                LIMIT 1
              ) AS activity_run_status,
              (
                -- Mirrors orchestrationV2RunWorkStartedAt.
                SELECT COALESCE(
                  json_extract(r.payload_json, '$.workStartedAt'),
                  json_extract(r.payload_json, '$.startedAt'),
                  r.requested_at
                )
                FROM orchestration_v2_projection_runs r
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND NOT ${isSilentShellRun("r")}
                ORDER BY r.ordinal DESC, r.run_id DESC
                LIMIT 1
              ) AS activity_run_started_at,
              (
                SELECT json_extract(session.payload_json, '$.lastError')
                FROM orchestration_v2_projection_provider_sessions session
                INNER JOIN orchestration_v2_projection_provider_session_bindings binding
                  ON binding.provider_session_id = session.provider_session_id
                WHERE binding.thread_id = t.thread_id
                  AND session.provider_instance_id = t.provider_instance_id
                ORDER BY session.updated_at DESC, session.provider_session_id DESC
                LIMIT 1
              ) AS last_error,
              (
                SELECT item.payload_json
                FROM orchestration_v2_projection_turn_items item
                  INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
                INNER JOIN orchestration_v2_projection_runs r ON r.run_id = item.run_id
                WHERE r.run_id = presented.run_id
                  AND r.status = 'failed'
                  AND item.thread_id = t.thread_id
                  AND item.type = 'error' AND item.status = 'failed'
                  AND item.node_id IS json_extract(r.payload_json, '$.rootNodeId')
                ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
                LIMIT 1
              ) AS terminal_failure_payload_json,
              blocked.run_id AS blocking_run_id,
              blocked.requested_at AS blocking_run_requested_at,
              json_extract(blocked.payload_json, '$.startedAt') AS blocking_run_started_at,
              blocked.completed_at AS blocking_run_completed_at,
              (
                SELECT item.payload_json
                FROM orchestration_v2_projection_turn_items item
                  INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
                WHERE item.thread_id = t.thread_id
                  AND item.run_id = blocked.run_id
                  AND item.type = 'error' AND item.status = 'failed'
                  AND item.node_id IS json_extract(blocked.payload_json, '$.rootNodeId')
                ORDER BY item.updated_at DESC, item.ordinal DESC, item.turn_item_id DESC
                LIMIT 1
              ) AS blocking_failure_payload_json,
              (
                -- Older Codex requests stored their secret flag only on the matching question.
                SELECT CASE WHEN candidate.user_only
                  THEN json_set(candidate.payload_json, '$.userOnly', json('true'))
                  ELSE candidate.payload_json
                END
                FROM (
                  SELECT request.payload_json,
                    CASE WHEN request.kind = 'user_input' THEN
                      COALESCE(json_extract(request.payload_json, '$.userOnly'), EXISTS (
                        SELECT 1
                        FROM orchestration_v2_projection_turn_items legacy_input
                        CROSS JOIN json_each(legacy_input.payload_json, '$.questions') question
                        WHERE legacy_input.thread_id = request.thread_id
                          AND legacy_input.type IN ('user_input_request', 'approval_request')
                          AND json_valid(legacy_input.payload_json)
                          AND json_extract(legacy_input.payload_json, '$.requestId') = request.runtime_request_id
                          AND json_extract(question.value, '$.isSecret') = 1
                      ))
                    ELSE 0 END AS user_only
                  FROM orchestration_v2_projection_runtime_requests request
                  WHERE request.thread_id = t.thread_id AND request.status = 'pending'
                  ORDER BY (request.kind = 'user_input') ASC, user_only DESC,
                    request.created_at DESC, request.runtime_request_id DESC
                  LIMIT 1
                ) candidate
              ) AS pending_request_payload_json,
              (
                SELECT secret.payload_json
                -- Keep runs outermost so completed history is never scanned for a pending secret.
                FROM orchestration_v2_projection_runs r
                CROSS JOIN orchestration_v2_projection_turn_items secret
                  INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND secret.thread_id = t.thread_id AND secret.run_id = r.run_id
                  AND secret.type = 'secret_request' AND secret.status = 'waiting'
                ORDER BY secret.updated_at DESC, secret.turn_item_id DESC
                LIMIT 1
              ) AS pending_secret_request_payload_json,
              (
                SELECT message.updated_at
                FROM orchestration_v2_projection_messages message
                WHERE message.thread_id = t.thread_id
                  AND message.role = 'user'
                  AND NOT ${isIdleCompactionMessage("message")}
                ORDER BY message.updated_at DESC, message.message_id DESC
                LIMIT 1
              ) AS latest_user_message_at,
              EXISTS (
                SELECT 1
                FROM orchestration_v2_projection_plans plan
                WHERE plan.thread_id = t.thread_id
                  AND plan.kind = 'proposed_plan'
                  AND plan.status = 'active'
              ) AS has_actionable_proposed_plan,
              -- Count per run on the covering (thread_id, run_id) index, then
              -- look up each run once, instead of one run lookup per item.
              (
                SELECT COALESCE(SUM(per_run.item_count), 0)
                FROM (
                  SELECT i.run_id, COUNT(*) AS item_count
                  FROM orchestration_v2_projection_turn_items i
                  WHERE i.thread_id = t.thread_id
                  GROUP BY i.run_id
                ) per_run
                LEFT JOIN orchestration_v2_projection_runs r
                  ON r.run_id = per_run.run_id
                WHERE per_run.run_id IS NULL OR r.status <> 'rolled_back'
              ) AS item_count,
              (
                SELECT COUNT(*)
                FROM orchestration_v2_projection_turn_items i
                WHERE i.thread_id = t.thread_id
                  AND i.run_id IS NULL
              ) AS runless_item_count
            FROM orchestration_v2_projection_threads t
            LEFT JOIN orchestration_v2_projection_runs active ON active.run_id = (
              SELECT r.run_id
              FROM orchestration_v2_projection_runs r
              WHERE r.thread_id = t.thread_id
                AND r.status IN ('preparing', 'starting', 'running')
                AND NOT ${isSilentShellRun("r")}
              ORDER BY r.ordinal DESC, r.run_id DESC
              LIMIT 1
            )
            LEFT JOIN orchestration_v2_projection_runs presented
              ON presented.run_id = ${presentedShellRunId(sql.literal("t.thread_id"))}
            LEFT JOIN orchestration_v2_projection_runs blocked ON blocked.run_id = (
              SELECT candidate.run_id
              FROM orchestration_v2_projection_runs candidate
              WHERE candidate.thread_id = t.thread_id
                AND candidate.status <> 'queued'
                AND NOT (
                  candidate.status = 'cancelled'
                  AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
                )
              ORDER BY candidate.ordinal DESC, candidate.run_id DESC LIMIT 1
            ) AND blocked.status = 'failed'
            WHERE t.deleted_at IS NULL${threadId === undefined ? sql`` : sql` AND t.thread_id = ${threadId}`}${
              projectId === undefined ? sql`` : sql` AND t.project_id = ${projectId}`
            }${
              location === "active"
                ? sql` AND json_extract(t.payload_json, '$.archivedAt') IS NULL`
                : location === "archive"
                  ? sql` AND json_extract(t.payload_json, '$.archivedAt') IS NOT NULL`
                  : sql``
            }${
              unsettledOnly
                ? sql` AND json_extract(t.payload_json, '$.settledAt') IS NULL AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'`
                : sql``
            }${
              familyOf === undefined
                ? sql``
                : sql` AND (CASE WHEN json_valid(t.payload_json)
                    THEN json_extract(t.payload_json, '$.lineage.rootThreadId') END) IN ${familyRootIds(familyOf)}`
            }${
              worktreePath === undefined
                ? sql``
                : sql` AND (CASE WHEN json_valid(t.payload_json)
                    THEN json_extract(t.payload_json, '$.worktreePath') END) = ${worktreePath}`
            }${threadIds === undefined ? sql`` : sql` AND t.thread_id IN ${sql.in(threadIds)}`}
            ORDER BY t.updated_at ASC, t.thread_id ASC
          `;

    const selectShellRunRows = (threadIds?: ReadonlyArray<ThreadId>) =>
      threadIds === undefined
        ? sql<ShellRunRow>`
            SELECT thread_id, run_id, ordinal
            FROM orchestration_v2_projection_runs
          `
        : sql<ShellRunRow>`
            SELECT thread_id, run_id, ordinal
            FROM orchestration_v2_projection_runs
            WHERE thread_id IN ${sql.in(threadIds)}
          `;

    const selectShellRunItemCounts = (threadIds?: ReadonlyArray<ThreadId>) =>
      threadIds === undefined
        ? sql<ShellRunItemCountRow>`
            SELECT thread_id, run_id, COUNT(*) AS item_count
            FROM orchestration_v2_projection_turn_items
            WHERE run_id IS NOT NULL
            GROUP BY thread_id, run_id
          `
        : sql<ShellRunItemCountRow>`
            SELECT thread_id, run_id, COUNT(*) AS item_count
            FROM orchestration_v2_projection_turn_items
            WHERE run_id IS NOT NULL
              AND thread_id IN ${sql.in(threadIds)}
            GROUP BY thread_id, run_id
          `;

    const selectShellProviderThreadRows = (threadIds?: ReadonlyArray<ThreadId>) =>
      threadIds === undefined
        ? sql<PayloadRow & { readonly thread_id: string }>`
            SELECT thread_id, payload_json
            FROM orchestration_v2_projection_provider_threads
            WHERE thread_id IS NOT NULL
          `
        : sql<PayloadRow & { readonly thread_id: string }>`
            SELECT thread_id, payload_json
            FROM orchestration_v2_projection_provider_threads
            WHERE thread_id IN ${sql.in(threadIds)}
          `;

    const selectShellPendingTurnItemRows = (
      threadIds?: ReadonlyArray<ThreadId>,
      runningRunIds: ReadonlyArray<string> = [],
    ) => sql<ShellPendingTurnItemRow>`
      SELECT i.thread_id, i.payload_json, p.provider_instance_id AS owning_provider_instance_id
      FROM orchestration_v2_projection_turn_items i
      LEFT JOIN orchestration_v2_projection_provider_threads p
        ON p.provider_thread_id = i.provider_thread_id
      LEFT JOIN orchestration_v2_projection_runs r
        ON r.run_id = i.run_id
      WHERE i.type IN ('command_execution', 'dynamic_tool', 'subagent')
        AND i.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
        -- A rolled-back run's items are abandoned, not pending. Without
        -- this the shell reports Waiting for work no one will finish,
        -- matching the item_count query's exclusion above.
        AND (i.run_id IS NULL OR r.status <> 'rolled_back')
        ${threadIds === undefined ? sql`` : sql`AND i.thread_id IN ${sql.in(threadIds)}`}
      ${
        runningRunIds.length === 0
          ? sql``
          : sql`
        -- Preserve the pending-item partial index; read other execution work
        -- only from running runs, for deriveBlockedOnThreadWait.
        UNION ALL
        SELECT i.thread_id, i.payload_json, NULL AS owning_provider_instance_id
        FROM orchestration_v2_projection_turn_items i
        WHERE i.run_id IN (SELECT value FROM json_each(${encodeIdList(runningRunIds)}))
          AND i.type IN ('file_change', 'file_search', 'web_search', 'compaction')
          AND i.status IN ('running', 'waiting')
      `
      }
    `;

    /** Active run ids whose run is running: the only runs that can be blocked on a thread wait. */
    const runningActiveRunIds = (rows: Iterable<ShellThreadRow>) =>
      Array.from(rows).flatMap((row) =>
        row.active_run_id !== null && row.active_run_status === "running"
          ? [row.active_run_id]
          : [],
      );

    const runMapsByThreadId = (input: {
      readonly runRows: ReadonlyArray<ShellRunRow>;
      readonly itemCountRows: ReadonlyArray<ShellRunItemCountRow>;
    }) => {
      const runOrdinalsByThreadId = new Map<ThreadId, Map<RunId, number>>();
      for (const row of input.runRows) {
        const threadId = ThreadId.make(row.thread_id);
        const runId = RunId.make(row.run_id);
        const existing = runOrdinalsByThreadId.get(threadId) ?? new Map<RunId, number>();
        existing.set(runId, row.ordinal);
        runOrdinalsByThreadId.set(threadId, existing);
      }
      const itemCountsByThreadId = new Map<ThreadId, Map<RunId, number>>();
      for (const row of input.itemCountRows) {
        const threadId = ThreadId.make(row.thread_id);
        const runId = RunId.make(row.run_id);
        const existing = itemCountsByThreadId.get(threadId) ?? new Map<RunId, number>();
        existing.set(runId, row.item_count);
        itemCountsByThreadId.set(threadId, existing);
      }
      return { runOrdinalsByThreadId, itemCountsByThreadId };
    };

    const pendingBackgroundDataByThreadId = (input: {
      readonly providerThreadRows: ReadonlyArray<PayloadRow & { readonly thread_id: string }>;
      readonly pendingTurnItemRows: ReadonlyArray<ShellPendingTurnItemRow>;
    }) =>
      Effect.gen(function* () {
        const providerThreadsByThreadId = new Map<
          ThreadId,
          Array<OrchestrationV2ThreadProjection["providerThreads"][number]>
        >();
        for (const row of input.providerThreadRows) {
          const providerThread = yield* decodeProviderThreadPayload(row.payload_json);
          const threadId =
            row.thread_id.length > 0 ? ThreadId.make(row.thread_id) : providerThread.appThreadId;
          if (threadId === null) {
            continue;
          }
          const existing = providerThreadsByThreadId.get(threadId) ?? [];
          existing.push(providerThread);
          providerThreadsByThreadId.set(threadId, existing);
        }

        const pendingTurnItemsByThreadId = new Map<ThreadId, Array<OrchestrationV2TurnItem>>();
        for (const row of input.pendingTurnItemRows) {
          const turnItem = {
            ...(yield* decodeTurnItemPayload(row.payload_json)),
            ...(row.owning_provider_instance_id === null
              ? {}
              : {
                  owningProviderInstanceId: ProviderInstanceId.make(
                    row.owning_provider_instance_id,
                  ),
                }),
          };
          const threadId = ThreadId.make(row.thread_id);
          const existing = pendingTurnItemsByThreadId.get(threadId) ?? [];
          existing.push(turnItem);
          pendingTurnItemsByThreadId.set(threadId, existing);
        }

        return { providerThreadsByThreadId, pendingTurnItemsByThreadId };
      });

    // Every path can be an alias, so select only the binding and liveness.
    // No history, fork ancestry, shell joins, or provider state is needed.
    const listWorktreeOwners: ProjectionStoreV2Shape["listWorktreeOwners"] = () =>
      sql<{ thread_id: string; project_id: string; worktree_path: string; active: number }>`
        SELECT thread_id, project_id,
          json_extract(payload_json, '$.worktreePath') AS worktree_path,
          (json_extract(payload_json, '$.archivedAt') IS NULL
            AND json_extract(payload_json, '$.settledOverride') IS NOT 'settled') AS active
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL AND json_extract(payload_json, '$.worktreePath') IS NOT NULL
      `.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            id: ThreadId.make(row.thread_id),
            projectId: ProjectId.make(row.project_id),
            worktreePath: row.worktree_path,
            active: row.active === 1,
          })),
        ),
        Effect.mapError(
          (cause) =>
            new ProjectionStoreReadError({ threadId: ThreadId.make("thread:owners"), cause }),
        ),
      );

    const getSettlementCandidates: ProjectionStoreV2Shape["getSettlementCandidates"] = (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            // Settlement needs activity timestamps, not item counts, run history,
            // provider sessions or inherited fork rows. Reject parked and busy
            // threads before loading the remaining candidates' background work.
            const rows = yield* sql<SettlementThreadRow>`
            SELECT t.thread_id, t.payload_json,
              r.run_id AS latest_run_id,
              r.status AS latest_run_status,
              -- A final PR watch update reports the outcome. It cannot count as new work
              -- that resumed after the merge. Keep the run's completion for inactivity.
              CASE WHEN json_extract(r.payload_json, '$.userMessageId') GLOB 'message:pr-watch:*'
                THEN NULL ELSE r.requested_at END AS latest_run_requested_at,
              json_extract(r.payload_json, '$.startedAt') AS latest_run_started_at,
              r.completed_at AS latest_run_completed_at,
              (
                ${unseenPermissionDenial("r")}
                -- The sidebar shows the run before a held or never-started one. Only those look it up.
                OR (
                  r.status IN ('queued', 'cancelled')
                  AND EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_runs presented
                    WHERE presented.run_id = ${presentedShellRunId(sql.literal("t.thread_id"))}
                      AND ${unseenPermissionDenial("presented")}
                  )
                )
              ) AS unseen_permission_denial,
              (
                SELECT message.updated_at
                FROM orchestration_v2_projection_messages message
                WHERE message.thread_id = t.thread_id AND message.role = 'user'
                  AND NOT ${isIdleCompactionMessage("message")}
                  AND NOT (message.message_id GLOB 'message:pr-watch:*'
                    AND json_extract(message.payload_json, '$.notification.source.kind') IS 'monitor')
                ORDER BY message.updated_at DESC, message.message_id DESC
                LIMIT 1
              ) AS latest_user_message_at
            FROM orchestration_v2_projection_threads t
            LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = (
              SELECT latest.run_id FROM orchestration_v2_projection_runs latest
              WHERE latest.thread_id = t.thread_id
                AND NOT ${isSilentShellRun("latest")}
              ORDER BY latest.ordinal DESC, latest.run_id DESC
              LIMIT 1
            )
            WHERE t.deleted_at IS NULL${threadId === undefined ? sql`` : sql` AND t.thread_id = ${threadId}`}
              AND json_extract(t.payload_json, '$.archivedAt') IS NULL
              AND json_extract(t.payload_json, '$.settledOverride') IS NULL
              AND json_extract(t.payload_json, '$.pinnedAt') IS NULL
              AND json_extract(t.payload_json, '$.autoSettleDisabledAt') IS NULL
              AND (
                json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
                OR json_type(t.payload_json, '$.takenOver') = 'object'
                OR NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_threads parent
                  WHERE parent.thread_id = json_extract(t.payload_json, '$.lineage.parentThreadId')
                    AND parent.deleted_at IS NULL
                    AND parent.archived_at IS NULL
                    AND json_extract(parent.payload_json, '$.settledOverride') IS NOT 'settled'
                )
                -- A pinned or long-lived parent may never settle, so a child also settles once
                -- its own run has ended and its parent holds every result it produced. A
                -- provider-native child has no run of its own; its task record carries its state.
                OR (
                  (
                    r.status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
                    OR (
                      r.run_id IS NULL
                      AND EXISTS (
                        SELECT 1 FROM orchestration_v2_projection_subagents task
                        WHERE task.child_thread_id = t.thread_id
                      )
                    )
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM orchestration_v2_projection_subagents task
                    WHERE task.child_thread_id = t.thread_id
                      AND (
                        (
                          task.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')
                          -- A native task that went idle with a completion time has reported back.
                          AND NOT (
                            task.origin = 'provider_native' AND task.status = 'idle'
                            AND task.completed_at IS NOT NULL
                          )
                        )
                        OR json_extract(task.payload_json, '$.completionDelivery.state') IN ('pending', 'claimed')
                      )
                  )
                )
              )
              AND NOT EXISTS (
                SELECT 1 FROM orchestration_v2_projection_runs active
                WHERE active.thread_id = t.thread_id
                  AND active.status IN ('preparing', 'starting', 'running', 'waiting')
              )
              AND NOT EXISTS (
                SELECT 1 FROM orchestration_v2_projection_runtime_requests request
                WHERE request.thread_id = t.thread_id AND request.status = 'pending'
              )
            ORDER BY t.updated_at ASC, t.thread_id ASC
          `;
            if (rows.length === 0) return [];
            const threadIds = rows.map((row) => ThreadId.make(row.thread_id));
            const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
              yield* pendingBackgroundDataByThreadId({
                providerThreadRows: yield* selectShellProviderThreadRows(threadIds),
                pendingTurnItemRows: yield* selectShellPendingTurnItemRows(threadIds),
              });
            return yield* Effect.forEach(rows, (row) =>
              Effect.gen(function* () {
                const thread = yield* decodeThreadPayload(row.payload_json);
                const status = shellStatusFromStoredRunStatus(row.latest_run_status);
                const latestRunId =
                  row.latest_run_id === null ? null : RunId.make(row.latest_run_id);
                return {
                  ...thread,
                  pinnedAt: thread.pinnedAt ?? null,

                  autoSettleDisabledAt: thread.autoSettleDisabledAt ?? null,
                  snoozedUntil: thread.snoozedUntil ?? null,
                  snoozedAt: thread.snoozedAt ?? null,
                  status,
                  latestRunId,
                  latestRunRequestedAt:
                    row.latest_run_requested_at === null
                      ? null
                      : DateTime.makeUnsafe(row.latest_run_requested_at),
                  latestRunStartedAt:
                    row.latest_run_started_at === null
                      ? null
                      : DateTime.makeUnsafe(row.latest_run_started_at),
                  latestRunCompletedAt:
                    row.latest_run_completed_at === null
                      ? null
                      : DateTime.makeUnsafe(row.latest_run_completed_at),
                  latestUserMessageAt:
                    row.latest_user_message_at === null
                      ? null
                      : DateTime.makeUnsafe(row.latest_user_message_at),
                  activityRunStatus: null,
                  activityRunStartedAt: null,
                  pendingRuntimeRequest: null,
                  pendingBackgroundTasks: derivePendingBackgroundWork({
                    latestRun:
                      latestRunId === null || status === "idle"
                        ? null
                        : { id: latestRunId, ordinal: 0, status },
                    providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
                    turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
                    activeProviderThreadId: thread.activeProviderThreadId,
                    hasActiveRun: false,
                    pullRequests: thread.pullRequests,
                  }),
                  hasUnseenPermissionDenial: row.unseen_permission_denial === 1,
                } satisfies ProjectionSettlementCandidate;
              }),
            );
          }),
        )
        .pipe(Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })));

    const getThreadsWithPullRequests: ProjectionStoreV2Shape["getThreadsWithPullRequests"] = (
      threadId,
      options,
    ) =>
      Effect.gen(function* () {
        const rows = yield* sql<PayloadRow>`
          SELECT payload_json
          FROM orchestration_v2_projection_threads
          ${options?.watchedOnly ? sql`INDEXED BY orchestration_v2_projection_threads_pull_request_watch_idx` : sql``}
          WHERE ${
            options?.watchedOnly
              ? sql.literal(PULL_REQUEST_WATCH_CANDIDATE_CONDITION)
              : sql`deleted_at IS NULL AND archived_at IS NULL`
          }
            ${threadId === undefined ? sql`` : sql`AND thread_id = ${threadId}`}
            AND (CASE WHEN json_valid(payload_json)
                 THEN json_type(payload_json, '$.pullRequests[0]')
                 END) IS NOT NULL
            ${
              options?.watchedOnly
                ? sql`
              AND EXISTS (
                SELECT 1 FROM json_each(CASE WHEN json_valid(payload_json) THEN payload_json END, '$.pullRequests') link
                WHERE json_type(link.value, '$.watch') = 'object'
              )
            `
                : sql``
            }
          ORDER BY updated_at ASC, thread_id ASC
        `;
        return yield* Effect.forEach(rows, (row) =>
          decodeThreadPayload(row.payload_json).pipe(
            Effect.map((thread): ProjectionThreadPullRequests => ({
              pullRequestAutoLink: thread.pullRequestAutoLink,
              pullRequestAssociation: thread.pullRequestAssociation,
              id: thread.id,
              projectId: thread.projectId,
              lineage: thread.lineage,
              takenOver: thread.takenOver,
              settledOverride: thread.settledOverride,
              settledAt: thread.settledAt,
              pullRequests: thread.pullRequests ?? [],
            })),
          ),
        );
      }).pipe(Effect.mapError((cause) => new ProjectionStoreSetupError({ cause })));

    const shellThreadStateFromRow = (input: {
      readonly row: ShellThreadRow;
      readonly runOrdinalsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
      readonly itemCountsByThreadId: ReadonlyMap<ThreadId, Map<RunId, number>>;
      readonly providerThreadsByThreadId: ReadonlyMap<
        ThreadId,
        ReadonlyArray<OrchestrationV2ThreadProjection["providerThreads"][number]>
      >;
      readonly pendingTurnItemsByThreadId: ReadonlyMap<
        ThreadId,
        ReadonlyArray<OrchestrationV2TurnItem>
      >;
    }) =>
      Effect.gen(function* () {
        const {
          row,
          runOrdinalsByThreadId,
          itemCountsByThreadId,
          providerThreadsByThreadId,
          pendingTurnItemsByThreadId,
        } = input;
        const thread = yield* decodeThreadPayload(row.payload_json);
        const pendingRuntimeRequest = pendingRuntimeRequestSummary(
          row.pending_request_payload_json === null
            ? null
            : yield* decodeRuntimeRequestPayload(row.pending_request_payload_json),
          row.pending_secret_request_payload_json === null
            ? null
            : yield* decodeTurnItemPayload(row.pending_secret_request_payload_json),
        );
        let terminalFailureItem =
          row.terminal_failure_payload_json === null
            ? null
            : yield* decodeTurnItemPayload(row.terminal_failure_payload_json);
        let latestRunId = row.latest_run_id === null ? null : RunId.make(row.latest_run_id);
        let latestRunStatus = shellStatusFromStoredRunStatus(row.latest_run_status);
        let latestRunRequestedAt =
          row.latest_run_requested_at === null
            ? null
            : DateTime.makeUnsafe(row.latest_run_requested_at);
        let latestRunStartedAt =
          row.latest_run_started_at === null
            ? null
            : DateTime.makeUnsafe(row.latest_run_started_at);
        let latestRunCompletedAt =
          row.latest_run_completed_at === null
            ? null
            : DateTime.makeUnsafe(row.latest_run_completed_at);
        if (row.blocking_run_id !== null && row.blocking_failure_payload_json !== null) {
          const blockingFailure = yield* decodeTurnItemPayload(
            row.blocking_failure_payload_json,
          ).pipe(Effect.orElseSucceed(() => null));
          const blocksQueue =
            threadErrorSummary(
              blockingFailure?.type === "error" ? blockingFailure.failure : null,
              row.last_error,
            ).lastErrorClass === "usage_limit";
          if (blocksQueue && blockingFailure !== null) {
            terminalFailureItem = blockingFailure;
            latestRunId = RunId.make(row.blocking_run_id);
            latestRunStatus = "failed";
            latestRunRequestedAt =
              row.blocking_run_requested_at === null
                ? null
                : DateTime.makeUnsafe(row.blocking_run_requested_at);
            latestRunStartedAt =
              row.blocking_run_started_at === null
                ? null
                : DateTime.makeUnsafe(row.blocking_run_started_at);
            latestRunCompletedAt =
              row.blocking_run_completed_at === null
                ? null
                : DateTime.makeUnsafe(row.blocking_run_completed_at);
          }
        }
        const backgroundWork = {
          latestRun:
            latestRunId === null || latestRunStatus === "idle"
              ? null
              : { id: latestRunId, ordinal: 0, status: latestRunStatus },
          providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
          turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
          activeProviderThreadId: thread.activeProviderThreadId,
          hasActiveRun: row.active_run_id !== null,
          pullRequests: thread.pullRequests,
        };
        const pendingBackgroundTasks = [...derivePendingBackgroundWork(backgroundWork)];
        const runningSubagentCount = deriveRunningSubagentCount(backgroundWork);
        return {
          thread,
          planProgress:
            row.current_todo_payload_json == null
              ? null
              : rootPlanProgress(yield* decodeTurnItemPayload(row.current_todo_payload_json)),
          latestRunId,
          latestRunStatus,
          latestRunRequestedAt,
          latestRunStartedAt,
          latestRunCompletedAt,
          // A usage-limit failure can replace the presented run. It is always actionable.
          latestRunStopRequested:
            latestRunId === row.latest_run_id && row.latest_run_stop_requested === 1,
          latestRunBackgroundWake:
            latestRunId === row.latest_run_id && row.latest_run_background_wake === 1,
          latestRunQuiet:
            latestRunId === row.latest_run_id &&
            (yield* quietRunFromToolsJson(row.latest_run_quiet_tools_json)),
          latestRunPermissionDenied:
            latestRunId === row.latest_run_id && row.latest_run_permission_denied === 1,
          activeRunId: row.active_run_id === null ? null : RunId.make(row.active_run_id),
          blockedOnThreadWait: deriveBlockedOnThreadWait({
            activeRun:
              row.active_run_id === null || row.active_run_status !== "running"
                ? null
                : { id: RunId.make(row.active_run_id), status: "running" },
            turnItems: pendingTurnItemsByThreadId.get(thread.id) ?? [],
          }),
          activityRunStartedAt:
            row.activity_run_started_at === null
              ? null
              : DateTime.makeUnsafe(row.activity_run_started_at),
          activityRunStatus:
            row.activity_run_status === "preparing" ||
            row.activity_run_status === "starting" ||
            row.activity_run_status === "running" ||
            row.activity_run_status === "waiting"
              ? row.activity_run_status
              : null,
          ...threadErrorSummary(
            terminalFailureItem?.type === "error" ? terminalFailureItem.failure : null,
            row.last_error,
          ),
          pendingRuntimeRequest,
          latestUserMessageAt:
            row.latest_user_message_at === null
              ? null
              : DateTime.makeUnsafe(row.latest_user_message_at),
          hasActionableProposedPlan: row.has_actionable_proposed_plan === 1,
          pendingBackgroundTasks,
          runningSubagentCount,
          providerInstanceHistory: providerInstanceHistoryForShell({
            threadId: thread.id,
            providerThreads: providerThreadsByThreadId.get(thread.id) ?? [],
          }),
          goal: activeProviderGoalForShell(
            providerThreadsByThreadId.get(thread.id) ?? [],
            thread.activeProviderThreadId,
          ),
          itemCount: row.item_count,
          runlessItemCount: row.runless_item_count,
          updatedAt: thread.updatedAt,
          runOrdinalById: runOrdinalsByThreadId.get(ThreadId.make(row.thread_id)) ?? new Map(),
          itemCountByRunId: itemCountsByThreadId.get(ThreadId.make(row.thread_id)) ?? new Map(),
        } satisfies ShellThreadState;
      });

    const shellSnapshotReadError = (cause: unknown) =>
      new ProjectionStoreReadError({ threadId: ThreadId.make("thread:shell"), cause });

    const readShellSnapshotRows = (options: ShellSnapshotOptions | undefined) =>
      Effect.gen(function* () {
        const targetThreadRows = yield* selectShellThreadRows(undefined, options);
        const targetThreadIds = new Set(
          targetThreadRows.map((row) => ThreadId.make(row.thread_id)),
        );
        const rowsByThreadId = new Map(
          targetThreadRows.map((row) => [ThreadId.make(row.thread_id), row] as const),
        );
        const pendingSourceIds = targetThreadRows.flatMap((row) =>
          row.forked_from_run_source_thread_id === null
            ? []
            : [ThreadId.make(row.forked_from_run_source_thread_id)],
        );
        while (pendingSourceIds.length > 0) {
          const sourceId = pendingSourceIds.pop();
          if (sourceId === undefined || rowsByThreadId.has(sourceId)) continue;
          const source = (yield* selectShellThreadRows(sourceId))[0];
          if (source === undefined) continue;
          rowsByThreadId.set(sourceId, source);
          if (source.forked_from_run_source_thread_id !== null) {
            pendingSourceIds.push(ThreadId.make(source.forked_from_run_source_thread_id));
          }
        }
        const threadRows = [...rowsByThreadId.values()];
        const threadIds = [...rowsByThreadId.keys()];
        const forkSourceIds = shellForkSourceIds(threadRows);
        const readForThreadIds = <A>(
          read: (ids: ReadonlyArray<ThreadId>) => Effect.Effect<ReadonlyArray<A>, unknown>,
          ids: ReadonlyArray<ThreadId> = threadIds,
        ) => (ids.length === 0 ? Effect.succeed([] as ReadonlyArray<A>) : read(ids));
        const [runRows, itemCountRows, sequenceRows, providerThreadRows, pendingTurnItemRows] =
          yield* Effect.all([
            readForThreadIds(selectShellRunRows, forkSourceIds),
            readForThreadIds(selectShellRunItemCounts, forkSourceIds),
            sql<{ readonly snapshot_sequence: number | null }>`
        SELECT MAX(sequence) AS snapshot_sequence
        FROM orchestration_events
        WHERE application_event_version = 2
          AND aggregate_kind = 'thread'
      `,
            readForThreadIds(selectShellProviderThreadRows),
            readForThreadIds((ids) =>
              selectShellPendingTurnItemRows(ids, runningActiveRunIds(threadRows)),
            ),
          ]);
        return {
          targetThreadIds,
          threadRows,
          runRows,
          itemCountRows,
          sequenceRows,
          providerThreadRows,
          pendingTurnItemRows,
        };
      });

    const decodeShellSnapshot = ({
      targetThreadIds,
      threadRows,
      runRows,
      itemCountRows,
      sequenceRows,
      providerThreadRows,
      pendingTurnItemRows,
    }: Effect.Success<ReturnType<typeof readShellSnapshotRows>>) =>
      Effect.gen(function* () {
        const { runOrdinalsByThreadId, itemCountsByThreadId } = runMapsByThreadId({
          runRows,
          itemCountRows,
        });
        const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
          yield* pendingBackgroundDataByThreadId({ providerThreadRows, pendingTurnItemRows });
        const states = yield* Effect.forEach(threadRows, (row) =>
          shellThreadStateFromRow({
            row,
            runOrdinalsByThreadId,
            itemCountsByThreadId,
            providerThreadsByThreadId,
            pendingTurnItemsByThreadId,
          }),
        );
        const statesByThreadId = new Map(states.map((state) => [state.thread.id, state]));

        const shells = states
          .filter((state) => targetThreadIds.has(state.thread.id))
          .map((state) =>
            shellFromState({
              state,
              visibleItemCount: visibleItemCountForShell({
                threadId: state.thread.id,
                statesByThreadId,
              }),
            }),
          );

        return {
          schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
          snapshotSequence: sequenceRows[0]?.snapshot_sequence ?? 0,
          threads: shells.filter((thread) => thread.archivedAt === null),
          archivedThreads: shells.filter((thread) => thread.archivedAt !== null),
        };
      }).pipe(Effect.mapError(shellSnapshotReadError));

    const readShellSnapshot: ProjectionStoreV2Shape["readShellSnapshot"] = (options) =>
      readShellSnapshotRows(options).pipe(
        Effect.mapError(shellSnapshotReadError),
        Effect.map(decodeShellSnapshot),
      );

    const getShellSnapshot: ProjectionStoreV2Shape["getShellSnapshot"] = (options) =>
      sql
        .withTransaction(readShellSnapshotRows(options))
        .pipe(Effect.mapError(shellSnapshotReadError), Effect.flatMap(decodeShellSnapshot));

    // Per-thread shell for the live shell streams: reads only the target thread
    // plus its fork-source chain instead of materializing every thread. Returns
    // null when the thread is deleted or unknown.
    const listActiveShellIndex = Effect.fn("ProjectionStore.listActiveShellIndex")(function* () {
      const rows = yield* sql<{
        readonly thread_id: string;
        readonly project_id: string;
        readonly workflow_step: number | null;
        readonly side_chat: number | null;
        readonly relationship_to_parent: string | null;
        readonly parent_thread_id: string | null;
        readonly root_thread_id: string;
        readonly settled_override: string | null;
        readonly settled_at: string | null;
        readonly pinned_at: string | null;
        readonly pin_order_key: string | null;
        readonly created_at: string;
        readonly snoozed_until: string | null;
        readonly may_be_live: number;
      }>`
        SELECT
          t.thread_id,
          t.project_id,
          json_extract(t.payload_json, '$.lineage.workflowStep') AS workflow_step,
          json_extract(t.payload_json, '$.lineage.sideChat') AS side_chat,
          json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relationship_to_parent,
          json_extract(t.payload_json, '$.lineage.parentThreadId') AS parent_thread_id,
          json_extract(t.payload_json, '$.lineage.rootThreadId') AS root_thread_id,
          json_extract(t.payload_json, '$.settledOverride') AS settled_override,
          json_extract(t.payload_json, '$.settledAt') AS settled_at,
          json_extract(t.payload_json, '$.pinnedAt') AS pinned_at,
          json_extract(t.payload_json, '$.pinOrderKey') AS pin_order_key,
          json_extract(t.payload_json, '$.createdAt') AS created_at,
          json_extract(t.payload_json, '$.snoozedUntil') AS snoozed_until,
          -- A superset of isLiveSubagentShell: the sources of its run status, pending request,
          -- and pending background work.
          (
            EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs r
              WHERE r.thread_id = t.thread_id
                AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            )
            OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runtime_requests request
              WHERE request.thread_id = t.thread_id AND request.status = 'pending'
            )
            -- Waiting secrets already require a live run; pending work uses its shell index.
            OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_turn_items item
              WHERE item.thread_id = t.thread_id
                AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
                AND item.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
            )
            OR EXISTS (
              SELECT 1 FROM orchestration_v2_projection_provider_threads provider_thread
              WHERE provider_thread.thread_id = t.thread_id
                AND json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
            )
            OR EXISTS (
              SELECT 1 FROM json_each(t.payload_json, '$.pullRequests') link
              WHERE json_type(link.value, '$.watch') IS NOT NULL
            )
          ) AS may_be_live
        FROM orchestration_v2_projection_threads t
        WHERE t.deleted_at IS NULL
          AND json_extract(t.payload_json, '$.archivedAt') IS NULL
        ORDER BY t.updated_at ASC, t.thread_id ASC
      `;
      return rows.map((row): ActiveShellIndexEntry => ({
        id: ThreadId.make(row.thread_id),
        projectId: ProjectId.make(row.project_id),
        lineage: {
          parentThreadId:
            row.parent_thread_id === null ? null : ThreadId.make(row.parent_thread_id),
          relationshipToParent:
            row.relationship_to_parent === "fork" || row.relationship_to_parent === "subagent"
              ? row.relationship_to_parent
              : null,
          rootThreadId: ThreadId.make(row.root_thread_id),
          ...(row.workflow_step === 1 ? { workflowStep: true } : {}),
          ...(row.side_chat === 1 ? { sideChat: true } : {}),
        },
        settledOverride:
          row.settled_override === "settled" || row.settled_override === "active"
            ? row.settled_override
            : null,
        settledAt: row.settled_at === null ? null : DateTime.makeUnsafe(row.settled_at),
        pinnedAt: row.pinned_at === null ? null : DateTime.makeUnsafe(row.pinned_at),
        pinOrderKey: row.pin_order_key,
        createdAt: DateTime.makeUnsafe(row.created_at),
        snoozedUntil: row.snoozed_until === null ? null : DateTime.makeUnsafe(row.snoozed_until),
        mayBeLive: row.may_be_live === 1,
      }));
    }, Effect.mapError(shellSnapshotReadError));

    const listActiveSubagentThreadIds = Effect.fn("ProjectionStore.listActiveSubagentThreadIds")(
      function* () {
        const rows = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL
            AND json_extract(payload_json, '$.archivedAt') IS NULL
            AND json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
        `;
        return rows.map((row) => ThreadId.make(row.thread_id));
      },
      Effect.mapError(shellSnapshotReadError),
    );

    const listNestedChildren: ProjectionStoreV2Shape["listNestedChildren"] = (parentId) =>
      sql<{ readonly thread_id: string; readonly project_id: string }>`
        SELECT t.thread_id, t.project_id FROM orchestration_v2_projection_threads t
        WHERE (CASE WHEN json_valid(t.payload_json)
            THEN json_extract(t.payload_json, '$.lineage.parentThreadId') END) = ${parentId}
          AND t.deleted_at IS NULL
          AND (json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
            OR json_extract(t.payload_json, '$.lineage.sideChat') = 1)
        ORDER BY t.created_at, t.thread_id
      `.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            threadId: ThreadId.make(row.thread_id),
            projectId: ProjectId.make(row.project_id),
          })),
        ),
        Effect.mapError(controlReadError(parentId)),
      );

    const listAppOwnedChildThreadIds: ProjectionStoreV2Shape["listAppOwnedChildThreadIds"] = (
      parentId,
    ) =>
      sql<{ readonly thread_id: string }>`
        SELECT t.thread_id FROM orchestration_v2_projection_threads t
        WHERE (CASE WHEN json_valid(t.payload_json)
            THEN json_extract(t.payload_json, '$.lineage.parentThreadId') END) = ${parentId}
          AND t.deleted_at IS NULL
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
          AND json_extract(t.payload_json, '$.creationSource') IS NOT 'provider'
        ORDER BY t.created_at, t.thread_id
      `.pipe(
        Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))),
        Effect.mapError(controlReadError(parentId)),
      );

    const listOlderSettledThreads: ProjectionStoreV2Shape["listOlderSettledThreads"] = Effect.fn(
      "ProjectionStore.listOlderSettledThreads",
    )(function* ({ before, projectIds, limit }) {
      // ISO strings in one format, so string order is time order.
      const older = sql`
        SELECT t.thread_id, t.project_id,
          json_extract(t.payload_json, '$.settledAt') AS settled_at
        FROM orchestration_v2_projection_threads t
        WHERE t.deleted_at IS NULL
          AND json_extract(t.payload_json, '$.archivedAt') IS NULL
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
          AND json_extract(t.payload_json, '$.lineage.workflowStep') IS NOT 1
          AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          AND json_extract(t.payload_json, '$.settledOverride') = 'settled'
          AND json_extract(t.payload_json, '$.settledAt') IS NOT NULL${
            projectIds === undefined ? sql`` : sql` AND t.project_id IN ${sql.in(projectIds)}`
          }
      `;
      const belowCursor =
        before.threadId === undefined
          ? sql`older.settled_at < ${before.settledAt}`
          : sql`(older.settled_at < ${before.settledAt}
              OR (older.settled_at = ${before.settledAt} AND older.thread_id > ${before.threadId}))`;
      const pageRows =
        limit === 0
          ? []
          : yield* sql<{ readonly thread_id: string }>`
              WITH older AS (${older})
              SELECT older.thread_id FROM older
              WHERE ${belowCursor}
              ORDER BY older.settled_at DESC, older.thread_id ASC
              LIMIT ${limit}
            `;
      const countRows =
        limit !== 0
          ? []
          : yield* sql<{ readonly project_id: string; readonly count: number }>`
              WITH older AS (${older})
              SELECT older.project_id, COUNT(*) AS count FROM older
              WHERE ${belowCursor}
              GROUP BY older.project_id
            `;
      return {
        threadIds: pageRows.map((row) => ThreadId.make(row.thread_id)),
        counts: countRows.map((row) => ({
          projectId: ProjectId.make(row.project_id),
          count: row.count,
        })),
      };
    }, Effect.mapError(shellSnapshotReadError));

    const getThreadShell: ProjectionStoreV2Shape["getThreadShell"] = (threadId) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const rowsByThreadId = new Map<ThreadId, ShellThreadRow>();
            const pending: Array<ThreadId> = [threadId];
            while (pending.length > 0) {
              const nextId = pending.pop();
              if (nextId === undefined || rowsByThreadId.has(nextId)) {
                continue;
              }
              const rows = yield* selectShellThreadRows(nextId);
              const row = rows[0];
              if (row === undefined) {
                continue;
              }
              rowsByThreadId.set(nextId, row);
              if (row.forked_from_run_source_thread_id !== null) {
                pending.push(ThreadId.make(row.forked_from_run_source_thread_id));
              }
            }
            if (!rowsByThreadId.has(threadId)) {
              return null;
            }

            const threadIds = [...rowsByThreadId.keys()];
            const forkSourceIds = shellForkSourceIds([...rowsByThreadId.values()]);
            const [runRows, itemCountRows, providerThreadRows, pendingTurnItemRows] =
              yield* Effect.all([
                forkSourceIds.length === 0
                  ? Effect.succeed([] as ReadonlyArray<ShellRunRow>)
                  : selectShellRunRows(forkSourceIds),
                forkSourceIds.length === 0
                  ? Effect.succeed([] as ReadonlyArray<ShellRunItemCountRow>)
                  : selectShellRunItemCounts(forkSourceIds),
                selectShellProviderThreadRows(threadIds),
                selectShellPendingTurnItemRows(
                  threadIds,
                  runningActiveRunIds(rowsByThreadId.values()),
                ),
              ]);
            const { runOrdinalsByThreadId, itemCountsByThreadId } = runMapsByThreadId({
              runRows,
              itemCountRows,
            });
            const { providerThreadsByThreadId, pendingTurnItemsByThreadId } =
              yield* pendingBackgroundDataByThreadId({ providerThreadRows, pendingTurnItemRows });

            const states = yield* Effect.forEach([...rowsByThreadId.values()], (row) =>
              shellThreadStateFromRow({
                row,
                runOrdinalsByThreadId,
                itemCountsByThreadId,
                providerThreadsByThreadId,
                pendingTurnItemsByThreadId,
              }),
            );
            const statesByThreadId = new Map(states.map((state) => [state.thread.id, state]));
            const state = statesByThreadId.get(threadId);
            if (state === undefined) {
              return null;
            }
            return shellFromState({
              state,
              visibleItemCount: visibleItemCountForShell({ threadId, statesByThreadId }),
            });
          }),
        )
        .pipe(Effect.mapError((cause) => new ProjectionStoreReadError({ threadId, cause })));

    return {
      apply,
      getShellSnapshot,
      listActiveShellIndex,
      listActiveSubagentThreadIds,
      listNestedChildren,
      listAppOwnedChildThreadIds,
      listOlderSettledThreads,
      readShellSnapshot,
      getThreadShell,
      findAppOwnedTaskThreadId: (taskId) =>
        sql<{ readonly thread_id: string }>`SELECT thread_id
          FROM orchestration_v2_projection_subagents
          WHERE subagent_id = ${taskId} AND origin = 'app_owned'`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : ThreadId.make(rows[0].thread_id))),
          Effect.mapError(shellSnapshotReadError),
        ),
      getThreadGroupMembers,
      getThread,
      listWorktreeOwners,
      getSettlementCandidates,
      getThreadsWithPullRequests,
      getThreadProjection,
      getTurnStartContext,
      getTurnStartHistory: (threadId, runIds) => readHandoffHistory("turn-start", threadId, runIds),
      getHandoffItems: (threadId, runIds) => readHandoffHistory("all", threadId, runIds),
      sumTurnStartHistory,
      getRuntimeRecoveryProjection,
      getRunningTurnContext,
      getThreadProviderContext,
      getRuntimeResponseContext,
      getCheckpointContext,
      getCheckpointCaptureContext,
      getRunMessage,
      getDelegatedChildControls,
      hasRunForDelegatedTask,
      canStartQueuedRun,
      getPendingNativeRequests,
      hasUnpairedRunInterruptRequest,
      getRunCount,
      getMessageCount,
      getNextTurnItemOrdinal,
      getTurnItem,
      getThreadRecords,
      getRuntimeRequest,
      getPlan,
      getProviderControlContext,
      getLimitRecoveryCandidates,
      getRecoveryThreadIds,
      getUnreadableThreadIds,
      getThreadSnapshot,
      getThreadSnapshotWindow,
      getTimelinePage,
      isRunShownByLiveFork,
      getThreadAttachmentIds,
    } satisfies ProjectionStoreV2Shape;
  }),
);

// A surviving fork displays the prefixes of all its sources, including deleted intermediates.
function* forkSources({ projections }: ProjectionReplayState, threadId: ThreadId) {
  const seen = new Set<ThreadId>([threadId]);
  let thread = projections.get(threadId)?.thread;
  while (thread && thread.lineage.sideChat !== true && thread.forkedFrom?.type === "run") {
    const { threadId: source, runId } = thread.forkedFrom;
    if (seen.has(source)) break;
    seen.add(source);
    const projection = projections.get(source);
    const run = projection?.runs.find((row) => row.id === runId);
    if (!projection || !run) break;
    yield { projection, through: run.ordinal };
    thread = projection.thread;
  }
}

function liveForkPrefixes(state: ProjectionReplayState, leaving?: ThreadId) {
  const shown = new Map<ThreadId, number>();
  for (const { thread } of state.projections.values()) {
    if (thread.deletedAt !== null || thread.id === leaving) continue;
    for (const { projection, through } of forkSources(state, thread.id)) {
      const id = projection.thread.id;
      shown.set(id, Math.max(through, shown.get(id) ?? -1));
    }
  }
  return shown;
}

function releasedAttachments(state: ProjectionReplayState, own: OrchestrationV2ThreadProjection) {
  const before = liveForkPrefixes(state);
  const after = liveForkPrefixes(state, own.thread.id);
  const released = new Set<string>();
  const retained = new Set<string>();
  const collect = (projection: OrchestrationV2ThreadProjection, through: number) => {
    const id = projection.thread.id;
    const kept = after.get(id) ?? -2;
    if (kept >= through) return;
    const ordinals = new Map(projection.runs.map((run) => [run.id, run.ordinal]));
    const add = (runId: RunId | null, ids: ReadonlyArray<string>) => {
      const ordinal = runId === null ? -1 : (ordinals.get(runId) ?? -1);
      if (ordinal > through) return;
      for (const attachment of ids) (ordinal <= kept ? retained : released).add(attachment);
    };
    for (const message of projection.messages) {
      add(
        message.runId,
        message.attachments.map((attachment) => attachment.id),
      );
    }
    for (const item of projection.turnItems) {
      if (item.type === "dynamic_tool") add(item.runId, threadToolAttachmentIds(id, [item]));
      if (item.type === "user_input_request" && item.questionAnswer) {
        add(
          item.runId,
          Object.values(item.questionAnswer.attachmentsByQuestionId).flatMap((files) =>
            files.map((file) => file.id),
          ),
        );
      }
    }
  };
  collect(own, Infinity);
  for (const { projection } of forkSources(state, own.thread.id)) {
    if (projection.thread.deletedAt === null) break;
    const through = before.get(projection.thread.id);
    if (through !== undefined) collect(projection, through);
  }
  return [...released].filter((id) => !retained.has(id));
}

export const layerMemory: Layer.Layer<ProjectionStoreV2> = Layer.effect(
  ProjectionStoreV2,
  Effect.gen(function* () {
    const replayState = yield* Ref.make(makeProjectionReplayState());
    const sequence = yield* Ref.make(0);

    const service: ProjectionStoreV2Shape = {
      apply: (event) =>
        Effect.gen(function* () {
          const result = yield* Ref.modify(replayState, (existing) => {
            const next: ProjectionReplayState = {
              projections: new Map(existing.projections),
              providerSessionThreadIds: new Map(existing.providerSessionThreadIds),
              providerThreadOwners: new Map(existing.providerThreadOwners),
            };
            if (!applyToProjectionReplayState(next, event)) {
              return [
                new ProjectionStoreThreadNotFoundError({ threadId: event.threadId }),
                existing,
              ] as const;
            }
            return [undefined, next] as const;
          });

          if (result) {
            return yield* result;
          }
          yield* Ref.update(sequence, (current) => current + 1);
        }),
      getShellSnapshot: (options) =>
        Effect.gen(function* () {
          const existing = (yield* Ref.get(replayState)).projections;
          const selectedThreadIds = [...existing.entries()]
            .filter(([, projection]) => {
              if (
                options?.projectId !== undefined &&
                projection.thread.projectId !== options.projectId
              ) {
                return false;
              }
              if (
                options?.unsettledOnly &&
                (projection.thread.settledAt !== null ||
                  projection.thread.settledOverride === "settled")
              ) {
                return false;
              }
              if (options?.familyOf !== undefined) {
                const member = existing.get(options.familyOf)?.thread;
                if (
                  member === undefined ||
                  (projection.thread.lineage.rootThreadId !== member.lineage.rootThreadId &&
                    !Array.from(existing.values()).some(
                      ({ thread }) =>
                        thread.lineage.rootThreadId === member.lineage.rootThreadId &&
                        thread.takenOver?.lineage.rootThreadId ===
                          projection.thread.lineage.rootThreadId,
                    ))
                ) {
                  return false;
                }
              }
              if (
                options?.threadIds !== undefined &&
                !options.threadIds.includes(projection.thread.id)
              )
                return false;
              if (
                options?.worktreePath !== undefined &&
                projection.thread.worktreePath !== options.worktreePath
              ) {
                return false;
              }
              if (options?.location === "active") return projection.thread.archivedAt === null;
              if (options?.location === "archive") return projection.thread.archivedAt !== null;
              return true;
            })
            .map(([threadId]) => threadId);
          const shells = yield* Effect.forEach(
            selectedThreadIds.toSorted((left, right) => String(left).localeCompare(String(right))),
            (threadId) =>
              service.getThreadProjection(threadId).pipe(Effect.map(threadShellFromProjection)),
          );
          const visible = shells.filter((thread) => thread.deletedAt === null);
          return {
            schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
            snapshotSequence: yield* Ref.get(sequence),
            threads: visible.filter((thread) => thread.archivedAt === null),
            archivedThreads: visible.filter((thread) => thread.archivedAt !== null),
          };
        }),
      listActiveShellIndex: () =>
        service.getShellSnapshot({ location: "active" }).pipe(
          Effect.map((snapshot) =>
            snapshot.threads.map((thread) => ({
              ...thread,
              mayBeLive: isLiveSubagentShell(thread),
            })),
          ),
        ),
      listActiveSubagentThreadIds: () =>
        Ref.get(replayState).pipe(
          Effect.map(({ projections }) =>
            [...projections.values()]
              .filter(
                ({ thread }) =>
                  thread.deletedAt === null &&
                  thread.archivedAt === null &&
                  thread.lineage.relationshipToParent === "subagent",
              )
              .map(({ thread }) => thread.id),
          ),
        ),
      listNestedChildren: (parentId) =>
        Ref.get(replayState).pipe(
          Effect.map(({ projections }) =>
            [...projections.values()]
              .filter(
                ({ thread }) =>
                  thread.deletedAt === null &&
                  thread.lineage.parentThreadId === parentId &&
                  (thread.lineage.relationshipToParent === "subagent" ||
                    thread.lineage.sideChat === true),
              )
              .map(({ thread }) => ({ threadId: thread.id, projectId: thread.projectId })),
          ),
        ),
      listAppOwnedChildThreadIds: (parentId) =>
        Ref.get(replayState).pipe(
          Effect.map(({ projections }) =>
            [...projections.values()]
              .filter(
                ({ thread }) =>
                  thread.deletedAt === null &&
                  thread.lineage.parentThreadId === parentId &&
                  thread.lineage.relationshipToParent === "subagent" &&
                  thread.creationSource !== "provider",
              )
              .map(({ thread }) => thread.id),
          ),
        ),
      listOlderSettledThreads: Effect.fn("ProjectionStore.listOlderSettledThreads")(function* ({
        before,
        projectIds,
        limit,
      }) {
        const older = [...(yield* Ref.get(replayState)).projections.values()].flatMap(
          ({ thread }) => {
            if (
              thread.deletedAt !== null ||
              thread.archivedAt !== null ||
              thread.lineage.relationshipToParent === "subagent" ||
              thread.lineage.sideChat === true ||
              thread.settledOverride !== "settled" ||
              thread.settledAt === null ||
              (projectIds !== undefined && !projectIds.includes(thread.projectId))
            ) {
              return [];
            }
            const settledAt = DateTime.formatIso(thread.settledAt);
            const below =
              settledAt < before.settledAt ||
              (before.threadId !== undefined &&
                settledAt === before.settledAt &&
                thread.id > before.threadId);
            return below ? [{ thread, settledAt }] : [];
          },
        );
        const counts = new Map<ProjectId, number>();
        for (const { thread } of limit === 0 ? older : []) {
          counts.set(thread.projectId, (counts.get(thread.projectId) ?? 0) + 1);
        }
        return {
          threadIds: older
            .toSorted((left, right) =>
              left.settledAt !== right.settledAt
                ? left.settledAt > right.settledAt
                  ? -1
                  : 1
                : left.thread.id < right.thread.id
                  ? -1
                  : 1,
            )
            .slice(0, limit)
            .map(({ thread }) => thread.id),
          counts: Array.from(counts, ([projectId, count]) => ({ projectId, count })),
        };
      }),
      readShellSnapshot: (options) =>
        service.getShellSnapshot(options).pipe(Effect.map(Effect.succeed)),
      getThreadShell: (threadId) =>
        Effect.gen(function* () {
          const existing = (yield* Ref.get(replayState)).projections;
          if (!existing.has(threadId)) {
            return null;
          }
          const shell = yield* service
            .getThreadProjection(threadId)
            .pipe(Effect.map(threadShellFromProjection));
          return shell.deletedAt === null ? shell : null;
        }),
      findAppOwnedTaskThreadId: (taskId) =>
        Ref.get(replayState).pipe(
          Effect.map(({ projections }) => {
            for (const projection of projections.values()) {
              if (
                projection.subagents.some(
                  (task) => task.id === taskId && task.origin === "app_owned",
                )
              )
                return projection.thread.id;
            }
            return null;
          }),
        ),
      getThreadGroupMembers: (groupId) =>
        Ref.get(replayState).pipe(
          Effect.map(({ projections }) =>
            Array.from(projections.values(), (projection) => projection.thread)
              .filter(
                (thread) =>
                  thread.deletedAt === null &&
                  canRetainGroup(thread) &&
                  thread.group?.id === groupId,
              )
              .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
          ),
        ),
      getThread: (threadId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          return projection.thread;
        }),
      listWorktreeOwners: () =>
        Ref.get(replayState).pipe(
          Effect.map(({ projections }) =>
            [...projections.values()].flatMap(({ thread }) =>
              thread.deletedAt !== null || thread.worktreePath === null
                ? []
                : [
                    {
                      id: thread.id,
                      projectId: thread.projectId,
                      worktreePath: thread.worktreePath,
                      active: thread.archivedAt === null && thread.settledOverride !== "settled",
                    },
                  ],
            ),
          ),
        ),
      getSettlementCandidates: (threadId) =>
        Effect.gen(function* () {
          const projections = (yield* Ref.get(replayState)).projections;
          const workDelivered = ({ thread, runs }: OrchestrationV2ThreadProjection) => {
            if (thread.lineage.relationshipToParent !== "subagent" || thread.takenOver != null)
              return true;
            const parentId = thread.lineage.parentThreadId;
            const parent = parentId && projections.get(parentId);
            if (
              !parent ||
              parent.thread.deletedAt !== null ||
              parent.thread.archivedAt !== null ||
              parent.thread.settledOverride === "settled"
            )
              return true;
            const tasks = parent.subagents.filter((task) => task.childThreadId === thread.id);
            const latest = runs.at(-1);
            if (
              latest
                ? !["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
                    latest.status,
                  )
                : tasks.length === 0
            )
              return false;
            return tasks.every(
              (task) =>
                (["completed", "failed", "cancelled", "interrupted"].includes(task.status) ||
                  (task.origin === "provider_native" &&
                    task.status === "idle" &&
                    task.completedAt != null)) &&
                task.completionDelivery?.state !== "pending" &&
                task.completionDelivery?.state !== "claimed",
            );
          };
          return [...projections.values()]
            .filter(workDelivered)
            .filter(
              ({ thread, runs, runtimeRequests }) =>
                (threadId === undefined || thread.id === threadId) &&
                thread.deletedAt === null &&
                thread.archivedAt === null &&
                thread.settledOverride === null &&
                thread.pinnedAt == null &&
                thread.autoSettleDisabledAt == null &&
                !runs.some(isActivityRunForShell) &&
                !runtimeRequests.some((request) => request.status === "pending"),
            )
            .map((projection) => {
              const shell = threadShellFromProjection(projection);
              return {
                ...shell,
                settleOnMerge: projection.thread.settleOnMerge,
                takenOver: projection.thread.takenOver,
                hasUnseenPermissionDenial:
                  shell.latestRunPermissionDenied === true &&
                  (shell.lastVisitedAt == null ||
                    shell.latestRunCompletedAt == null ||
                    DateTime.toEpochMillis(shell.lastVisitedAt) <
                      DateTime.toEpochMillis(shell.latestRunCompletedAt)),
              };
            })
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(left.updatedAt) - DateTime.toEpochMillis(right.updatedAt) ||
                left.id.localeCompare(right.id),
            );
        }),
      getThreadsWithPullRequests: (threadId, options) =>
        Ref.get(replayState).pipe(
          Effect.map((state) =>
            [...state.projections.values()]
              .map(({ thread }) => thread)
              .filter(
                (thread) =>
                  (threadId === undefined || thread.id === threadId) &&
                  thread.deletedAt === null &&
                  thread.archivedAt === null &&
                  (thread.pullRequests ?? []).length > 0 &&
                  (!options?.watchedOnly ||
                    thread.pullRequests?.some((link) => link.watch !== undefined)),
              )
              .toSorted(
                (left, right) =>
                  DateTime.toEpochMillis(left.updatedAt) -
                    DateTime.toEpochMillis(right.updatedAt) || left.id.localeCompare(right.id),
              )
              .map((thread): ProjectionThreadPullRequests => ({
                pullRequestAutoLink: thread.pullRequestAutoLink,
                pullRequestAssociation: thread.pullRequestAssociation,
                id: thread.id,
                projectId: thread.projectId,
                lineage: thread.lineage,
                takenOver: thread.takenOver,
                settledOverride: thread.settledOverride,
                settledAt: thread.settledAt,
                pullRequests: thread.pullRequests ?? [],
              })),
          ),
        ),
      getLimitRecoveryCandidates: (options) =>
        Ref.get(replayState).pipe(
          Effect.map((state) =>
            [...state.projections.values()]
              .filter(
                ({ thread }) =>
                  thread.deletedAt === null &&
                  thread.archivedAt === null &&
                  thread.settledOverride !== "settled",
              )
              .map(threadShellFromProjection)
              .filter(
                (thread) =>
                  thread.status === "failed" &&
                  thread.lastErrorClass === "usage_limit" &&
                  thread.usageLimitResetAt !== null &&
                  thread.pendingRuntimeRequest === null,
              )
              .filter((thread) => {
                const resetMs = Date.parse(thread.usageLimitResetAt!);
                const nowMs = DateTime.toEpochMillis(options.now);
                if (
                  !Number.isFinite(resetMs) ||
                  resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
                )
                  return false;
                if (
                  thread.limitRecovery?.runId !== thread.latestRunId ||
                  thread.limitRecovery.resetAt !== thread.usageLimitResetAt
                ) {
                  return options.autoResume || (options.snooze && resetMs > nowMs);
                }
                return (
                  thread.limitRecovery.autoResume &&
                  resetMs <= nowMs &&
                  (thread.snoozedUntil == null ||
                    DateTime.toEpochMillis(thread.snoozedUntil) <= nowMs)
                );
              })
              .toSorted((left, right) => left.id.localeCompare(right.id)),
          ),
        ),
      getRecoveryThreadIds: (kind) =>
        Effect.gen(function* () {
          const projections = (yield* Ref.get(replayState)).projections;
          return [...projections.values()]
            .filter((projection) =>
              needsRecovery(
                projection,
                kind,
                projection.thread.lineage.parentThreadId === null
                  ? undefined
                  : projections.get(projection.thread.lineage.parentThreadId),
              ),
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(left.thread.updatedAt) -
                  DateTime.toEpochMillis(right.thread.updatedAt) ||
                left.thread.id.localeCompare(right.thread.id),
            )
            .map((projection) => projection.thread.id);
        }),
      getUnreadableThreadIds: () => Effect.succeed([]),
      getPendingNativeRequests: (threadId, providerTurnId, retained) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined) return { runtimeRequests: [], nodes: [], turnItems: [] };
          const kept = new Set(retained);
          const children = new Set(projection.subagents.map((subagent) => subagent.id));
          const nested = new Set(
            projection.nodes
              .filter(
                (node) =>
                  node.kind === "approval_request" &&
                  node.parentNodeId !== null &&
                  children.has(node.parentNodeId),
              )
              .map((node) => node.id),
          );
          const runtimeRequests = projection.runtimeRequests.filter(
            (request) =>
              request.providerTurnId === providerTurnId &&
              request.kind !== "dynamic_tool_call" &&
              request.kind !== "auth_refresh" &&
              !nested.has(request.nodeId) &&
              !kept.has(request.id) &&
              request.status === "pending" &&
              request.responseCapability.type !== "message",
          );
          const requestIds = new Set(runtimeRequests.map((request) => request.id));
          const nodeIds = new Set(runtimeRequests.map((request) => request.nodeId));
          return {
            runtimeRequests,
            nodes: projection.nodes.filter(
              (node) =>
                nodeIds.has(node.id) &&
                (node.kind === "approval_request" || node.kind === "user_input_request"),
            ),
            turnItems: projection.turnItems.filter(
              (item) =>
                item.providerTurnId === providerTurnId &&
                (item.status === "pending" ||
                  item.status === "running" ||
                  item.status === "waiting") &&
                (item.type === "user_input_request" || item.type === "approval_request") &&
                requestIds.has(item.requestId),
            ),
          };
        }),
      getPlan: (threadId, planId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          return projection.plans.find((plan) => plan.id === planId);
        }),
      hasUnpairedRunInterruptRequest: (threadId, requestId, resultId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          return (
            projection !== undefined &&
            projection.turnItems.some((item) => item.id === requestId) &&
            !projection.turnItems.some((item) => item.id === resultId)
          );
        }),
      getRunCount: (threadId) =>
        Ref.get(replayState).pipe(
          Effect.map((state) => state.projections.get(threadId)?.runs.length ?? 0),
        ),
      getMessageCount: (threadId) =>
        Ref.get(replayState).pipe(
          Effect.map((state) => state.projections.get(threadId)?.messages.length ?? 0),
        ),
      getNextTurnItemOrdinal: (threadId) =>
        Ref.get(replayState).pipe(
          Effect.map(
            (state) =>
              (state.projections
                .get(threadId)
                ?.turnItems.reduce((max, item) => Math.max(max, item.ordinal), 0) ?? 0) + 1,
          ),
        ),
      getTurnItem: ({ threadId, itemId }) =>
        Ref.get(replayState).pipe(
          Effect.map(
            (state) =>
              state.projections.get(threadId)?.turnItems.find((item) => item.id === itemId) ?? null,
          ),
        ),
      isRunShownByLiveFork: (threadId, runId) =>
        Ref.get(replayState).pipe(
          Effect.map((state) => {
            const run = state.projections.get(threadId)?.runs.find((r) => r.id === runId);
            const through = liveForkPrefixes(state).get(threadId);
            return run !== undefined && through !== undefined && run.ordinal <= through;
          }),
        ),
      getThreadAttachmentIds: (threadId) =>
        Effect.gen(function* () {
          const state = yield* Ref.get(replayState);
          const projection = state.projections.get(threadId);
          if (!projection) return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          return releasedAttachments(state, projection);
        }),
      getDelegatedChildControls: (threadId, input) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          return delegatedChildControlsFromProjection(projection, input);
        }),
      hasRunForDelegatedTask: (threadId, taskId) =>
        Ref.get(replayState).pipe(
          Effect.map(
            (state) =>
              state.projections.get(threadId)?.runs.some((run) => run.delegatedTaskId === taskId) ??
              false,
          ),
        ),
      getThreadRecords: (threadId, fields, filter) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const stopRunIds = filter?.stopRunIds && new Set(filter.stopRunIds);
          if (stopRunIds) {
            const latest = latestExecutedRun(projection.runs);
            const newest = projection.runs.findLast((run) => run.status !== "queued");
            for (const run of projection.runs) {
              // Replay has no effect outbox. Keep possible restart sources as well.
              if (
                run === latest ||
                run === newest ||
                run.delegatedCompletion?.delivery != null ||
                run.restartCancelledBackgroundWork !== undefined ||
                run.status === "cancelled" ||
                run.completedAt === null ||
                ["queued", "preparing", "starting", "running", "waiting"].includes(run.status)
              ) {
                stopRunIds.add(run.id);
              }
            }
          }
          const runIds = stopRunIds ?? (filter?.runIds && new Set(filter.runIds));
          if (runIds && filter?.includeRestartContinuations) {
            const followed = new Set<RunId>();
            for (const run of projection.runs) {
              const parent = run.restartContinuationOfRunId;
              if (parent && runIds.has(parent) && !followed.has(parent)) {
                followed.add(parent);
                runIds.add(run.id);
              }
            }
          }
          // Mirrors the SQL read: a cancelled run that never started is not the latest.
          const latestStartedRunId = filter?.latestStartedRunOnly
            ? projection.runs.reduce<OrchestrationV2Run | undefined>(
                (latest, run) =>
                  run.status !== "queued" &&
                  !cancelledBeforeStart(run) &&
                  (latest === undefined || run.ordinal > latest.ordinal)
                    ? run
                    : latest,
                undefined,
              )?.id
            : undefined;
          const extraRunId = filter?.includeLatestExecutedRun
            ? latestExecutedRun(projection.runs)?.id
            : projection.runs
                .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
                .reduce<(typeof projection.runs)[number] | undefined>(
                  (latest, run) =>
                    latest === undefined || run.ordinal > latest.ordinal ? run : latest,
                  undefined,
                )?.id;
          const providerTurns = projection.providerTurns.filter(
            (row) =>
              (filter?.providerTurnIds === undefined || filter.providerTurnIds.includes(row.id)) &&
              (filter?.providerTurnThreadIds === undefined ||
                filter.providerTurnThreadIds.includes(row.providerThreadId)) &&
              (filter?.providerTurnAttemptIds === undefined ||
                (row.runAttemptId !== null &&
                  filter.providerTurnAttemptIds.includes(row.runAttemptId))) &&
              (filter?.providerTurnStatuses === undefined ||
                filter.providerTurnStatuses.includes(row.status)),
          );
          const latestRunIds =
            filter?.latestRunLimit === undefined
              ? undefined
              : new Set(
                  projection.runs
                    .toSorted((a, b) => b.ordinal - a.ordinal)
                    .slice(0, filter.latestRunLimit)
                    .map((run) => run.id),
                );
          const messageRunId =
            filter?.runForMessageId === undefined
              ? undefined
              : projection.messages.find((message) => message.id === filter.runForMessageId)?.runId;
          const firstMessageItemId =
            filter?.firstUserMessageItemForMessageId === undefined
              ? undefined
              : projection.turnItems.find(
                  (item) =>
                    item.type === "user_message" &&
                    item.messageId === filter.firstUserMessageItemForMessageId &&
                    projection.messages.some(
                      (message) => message.id === item.messageId && message.runId === item.runId,
                    ),
                )?.id;
          const omit = filter?.omitSettledSubagents;
          const unsettled =
            omit === undefined ? undefined : unsettledSubagentFilter(projection.runs);
          const selected = {
            ...projection,
            providerThreads: projection.providerThreads.filter(
              (row) =>
                filter?.providerThreadIds === undefined ||
                filter.providerThreadIds.includes(row.id),
            ),
            attempts: projection.attempts.filter(
              (row) =>
                stopRunIds?.has(row.runId) ??
                (filter?.attemptRunIds === undefined || filter.attemptRunIds.includes(row.runId)),
            ),
            nodes: projection.nodes.filter(
              (row) =>
                (filter?.nodeIds === undefined || filter.nodeIds.includes(row.id)) &&
                (stopRunIds === undefined ||
                  row.runId === null ||
                  stopRunIds.has(row.runId) ||
                  ["pending", "starting", "running", "waiting"].includes(row.status)),
            ),
            subagents: projection.subagents.filter(
              (row) =>
                (filter?.subagentIds === undefined || filter.subagentIds.includes(row.id)) &&
                (unsettled === undefined ||
                  unsettled(row) ||
                  (omit !== undefined && omit !== true && omit.except.includes(row.id))) &&
                (filter?.subagentRunIds === undefined ||
                  (row.runId !== null && filter.subagentRunIds.includes(row.runId))) &&
                (filter?.subagentChildThreadIds === undefined ||
                  (row.childThreadId !== null &&
                    filter.subagentChildThreadIds.includes(row.childThreadId))) &&
                (filter?.subagentStatuses === undefined ||
                  filter.subagentStatuses.includes(row.status)),
            ),
            messages: projection.messages.filter(
              (row) =>
                (filter?.messageRunIds === undefined ||
                  (row.runId !== null && filter.messageRunIds.includes(row.runId))) &&
                (filter?.messageIds === undefined || filter.messageIds.includes(row.id)) &&
                (filter?.messageRoles === undefined || filter.messageRoles.includes(row.role)) &&
                (filter?.delegatedTaskMessagesOnly !== true || isDelegatedTaskMessage(row)) &&
                (filter?.monitorNotificationsOnly !== true ||
                  row.notification?.source.kind === "monitor"),
            ),
            runs: projection.runs.filter(
              (row) =>
                (runIds === undefined || runIds.has(row.id)) &&
                (filter?.latestStartedRunOnly !== true || row.id === latestStartedRunId) &&
                (filter?.runForMessageId === undefined || row.id === messageRunId) &&
                ((filter?.runStatuses === undefined && latestRunIds === undefined) ||
                  latestRunIds?.has(row.id) === true ||
                  filter?.runStatuses?.includes(row.status) === true ||
                  ((filter?.includeLatestRun === true ||
                    filter?.includeLatestExecutedRun === true) &&
                    row.id === extraRunId)),
            ),
            providerTurns:
              filter?.latestProviderTurnUsageOnly === true
                ? providerTurns
                    .filter((row) => row.tokenUsage !== undefined)
                    .toSorted(
                      (left, right) =>
                        Date.parse(right.tokenUsage!.updatedAt) -
                        Date.parse(left.tokenUsage!.updatedAt),
                    )
                    .slice(0, 1)
                : filter?.latestProviderTurnOnly
                  ? providerTurns.toSorted((a, b) => b.ordinal - a.ordinal).slice(0, 1)
                  : providerTurns,
            runtimeRequests:
              filter?.runtimeRequestStatuses === undefined
                ? projection.runtimeRequests
                : projection.runtimeRequests.filter((row) =>
                    filter.runtimeRequestStatuses!.includes(row.status),
                  ),
            contextTransfers:
              filter?.contextTransferStatuses === undefined
                ? projection.contextTransfers
                : projection.contextTransfers.filter((row) =>
                    filter.contextTransferStatuses!.includes(row.status),
                  ),
            turnItems: projection.turnItems.filter(
              (row) =>
                (filter?.firstUserMessageItemForMessageId === undefined ||
                  row.id === firstMessageItemId) &&
                (filter?.turnItemRunIds === undefined ||
                  filter.turnItemRunIds.includes(row.runId)) &&
                (filter?.turnItemIds === undefined || filter.turnItemIds.includes(row.id)) &&
                (filter?.turnItemNodeIds === undefined ||
                  (row.nodeId !== null && filter.turnItemNodeIds.includes(row.nodeId))) &&
                (filter?.turnItemRequestIds === undefined ||
                  ("requestId" in row && filter.turnItemRequestIds.includes(row.requestId))) &&
                (filter?.turnItemTypes === undefined || filter.turnItemTypes.includes(row.type)) &&
                (filter?.turnItemStatuses === undefined ||
                  filter.turnItemStatuses.includes(row.status)) &&
                (filter?.turnItemRunId === undefined || filter.turnItemRunId === row.runId),
            ),
          };
          return Object.fromEntries([
            ["thread", projection.thread],
            ...fields.map((field) => [field, selected[field]]),
          ]) as ProjectionRecords<(typeof fields)[number]>;
        }),
      getRuntimeRequest: (threadId, requestId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          return projection.runtimeRequests.find((request) => request.id === requestId);
        }),
      getProviderControlContext: (threadId, target) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const providerTurn = projection.providerTurns.find(
            (turn) => turn.id === target.providerTurnId,
          );
          return {
            providerThread: projection.providerThreads.find(
              (thread) => thread.id === target.providerThreadId,
            ),
            providerTurn,
            attempt:
              target.attemptId === undefined
                ? undefined
                : projection.attempts.find((attempt) => attempt.id === target.attemptId),
            message:
              target.messageId === undefined
                ? undefined
                : projection.messages.find((message) => message.id === target.messageId),
            run:
              target.messageId === undefined || providerTurn === undefined
                ? undefined
                : projection.runs.find((run) => run.activeAttemptId === providerTurn.runAttemptId),
          };
        }),
      getRunningTurnContext: (threadId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const run = projection.runs.find((run) => run.status === "running");
          return {
            run,
            providerThread: projection.providerThreads.find(
              (thread) => thread.id === run?.providerThreadId,
            ),
            providerTurn: projection.providerTurns.find(
              (turn) =>
                turn.providerThreadId === run?.providerThreadId &&
                turn.runAttemptId === run?.activeAttemptId &&
                turn.nodeId === run?.rootNodeId &&
                turn.status === "running",
            ),
          };
        }),
      getThreadProviderContext: (threadId, targetInstanceId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const target = projection.providerThreads
            .filter(
              (thread) =>
                thread.appThreadId === threadId &&
                thread.ownerNodeId === null &&
                thread.providerInstanceId === targetInstanceId,
            )
            .toSorted(
              (a, b) =>
                DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt) ||
                a.id.localeCompare(b.id),
            )[0];
          return {
            thread: projection.thread,
            providerSessions: projection.providerSessions,
            providerThreads:
              targetInstanceId === undefined
                ? []
                : projection.providerThreads.filter(
                    (thread) =>
                      thread.id === projection.thread.activeProviderThreadId ||
                      thread.id === target?.id,
                  ),
          };
        }),
      getRuntimeResponseContext: (threadId, requestId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const request = projection.runtimeRequests.find((request) => request.id === requestId);
          return {
            request,
            node: projection.nodes.find((node) => node.id === request?.nodeId),
            item: projection.turnItems.find(
              (item) =>
                item.nodeId === request?.nodeId &&
                (item.type === "approval_request" || item.type === "user_input_request") &&
                item.requestId === requestId,
            ),
            session: projection.providerSessions.find(
              (session) =>
                request?.responseCapability.type === "live" &&
                session.id === request.responseCapability.providerSessionId,
            ),
          };
        }),
      getCheckpointContext: (threadId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          return {
            runs: projection.runs.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
            checkpointScopes: projection.checkpointScopes.map(
              ({ id, runId, kind, cwd, label, relativePath }) => ({
                id,
                runId,
                kind,
                cwd,
                ...(label === undefined ? {} : { label }),
                ...(relativePath === undefined ? {} : { relativePath }),
              }),
            ),
            checkpoints: projection.checkpoints.map(
              ({ scopeId, runId, appRunOrdinal, ordinalWithinScope, status, ref }) => ({
                scopeId,
                runId,
                appRunOrdinal,
                ordinalWithinScope,
                status,
                ref,
              }),
            ),
          };
        }),
      getCheckpointCaptureContext: (threadId, target) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const run = projection.runs.find((candidate) => candidate.id === target.runId);
          return {
            run,
            rootNode: projection.nodes.find((candidate) => candidate.id === run?.rootNodeId),
            scope: projection.checkpointScopes.find((candidate) => candidate.id === target.scopeId),
            providerThread: projection.providerThreads.find(
              (candidate) => candidate.id === run?.providerThreadId,
            ),
            readyCheckpointOrdinals: projection.checkpoints
              .filter(
                (candidate) => candidate.scopeId === target.scopeId && candidate.status === "ready",
              )
              .map((candidate) => candidate.ordinalWithinScope),
            thread: projection.thread.lineage.sideChat
              ? undefined
              : {
                  projectId: projection.thread.projectId,
                  worktreePath: projection.thread.worktreePath,
                },
            repositoryScopes: projection.checkpointScopes.filter(
              (candidate) => candidate.kind === "repository",
            ),
            repositoryCheckpoints: projection.checkpoints.flatMap((candidate) =>
              candidate.status === "ready" &&
              projection.checkpointScopes.some(
                (scope) => scope.id === candidate.scopeId && scope.kind === "repository",
              )
                ? [{ scopeId: candidate.scopeId, ordinal: candidate.ordinalWithinScope }]
                : [],
            ),
          };
        }),
      getRunMessage: (threadId, runId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          const run = projection.runs.find((candidate) => candidate.id === runId);
          return projection.messages.find((message) => message.id === run?.userMessageId);
        }),
      canStartQueuedRun: (threadId) =>
        Effect.gen(function* () {
          const projection = (yield* Ref.get(replayState)).projections.get(threadId);
          if (projection === undefined)
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          return (
            projection.thread.archivedAt === null &&
            projection.thread.deletedAt === null &&
            projection.runs.some((run) => run.status === "queued" && run.queueHeld !== true) &&
            !projection.runs.some(
              (run) =>
                run.status === "preparing" ||
                run.status === "starting" ||
                run.status === "running" ||
                run.status === "waiting",
            )
          );
        }),
      getThreadProjection: (threadId) =>
        Effect.gen(function* () {
          const { projections: existing, providerThreadOwners } = yield* Ref.get(replayState);
          const readProjection = (
            targetThreadId: ThreadId,
            seenThreadIds: ReadonlySet<ThreadId>,
          ): OrchestrationV2ThreadProjection | null => {
            const projection = existing.get(targetThreadId);
            if (!projection) {
              return null;
            }
            const forkedFrom = projection.thread.forkedFrom;
            if (forkedFrom?.type !== "run" || seenThreadIds.has(forkedFrom.threadId)) {
              return withLocalVisibleTurnItems(projection);
            }
            const sourceProjection = readProjection(
              forkedFrom.threadId,
              new Set([...seenThreadIds, targetThreadId]),
            );
            return {
              ...projection,
              visibleTurnItems: buildVisibleTurnItems({
                projection,
                sourceProjection,
              }),
            };
          };
          const projection = readProjection(threadId, new Set());
          if (!projection) {
            return yield* new ProjectionStoreThreadNotFoundError({ threadId });
          }
          // Match the SQL shell join, including provider threads stored on child app threads.
          return {
            ...projection,
            turnItems: projection.turnItems.map((item) => {
              const owner =
                item.type !== "subagent" || item.providerThreadId === null
                  ? undefined
                  : providerThreadOwners.get(item.providerThreadId)?.providerInstanceId;
              return owner === undefined ? item : { ...item, owningProviderInstanceId: owner };
            }),
          };
        }),
      getTurnStartContext: (threadId, runId) =>
        service.getThreadProjection(threadId).pipe(
          Effect.map((projection) => ({
            ...projection,
            hasConversation:
              projection.messages.some(
                (message) =>
                  message.role === "user" &&
                  (message.text.trim().toLowerCase() !== "/compact" ||
                    message.attachments.length > 0),
              ) || inheritsForkConversation(projection),
            turnItems: projection.turnItems.filter((item) => item.runId === runId),
          })),
        ),
      getTurnStartHistory: (threadId, runIds) =>
        service.getThreadProjection(threadId).pipe(
          Effect.map((projection) =>
            projection.turnItems.flatMap((item) => {
              if (runIds !== undefined && (item.runId === null || !runIds.includes(item.runId)))
                return [];
              const compact = compactHandoffItem(item);
              return compact === undefined ? [] : [compact];
            }),
          ),
        ),
      getHandoffItems: (threadId, runIds) =>
        service.getThreadProjection(threadId).pipe(
          Effect.map((projection) =>
            projection.turnItems.flatMap((item) => {
              if (runIds !== undefined && !runIds.includes(item.runId)) return [];
              const compact = compactHandoffItem(item, "all");
              return compact === undefined ? [] : [compact];
            }),
          ),
        ),
      sumTurnStartHistory: (threadId, cost, limit = Infinity) =>
        service.getThreadProjection(threadId).pipe(
          Effect.map((projection) => {
            let sum = 0;
            for (const item of projection.turnItems) {
              if (sum >= limit) break;
              const measurable = nativeHandoffItem(item);
              if (measurable !== undefined) sum += cost(measurable);
            }
            return sum;
          }),
        ),
      getRuntimeRecoveryProjection: (threadId) => service.getThreadProjection(threadId),
      getThreadSnapshot: (threadId) =>
        service.getThreadProjection(threadId).pipe(
          Effect.flatMap((projection) =>
            Ref.get(sequence).pipe(
              Effect.map((snapshotSequence) => ({
                schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
                snapshotSequence,
                projection,
              })),
            ),
          ),
        ),
      getTimelinePage: (threadId, options) =>
        service.getThreadProjection(threadId).pipe(
          Effect.map((projection) => {
            const { page, hasMore, hasEarlier } = selectTimelinePage(
              projection.visibleTurnItems,
              options,
              (row) =>
                row.item.type === "dynamic_tool" && visibleMessageItem(row.item) !== undefined,
            );
            return {
              items: page.flatMap((row) => {
                const item = timelinePageItem(row.item, options);
                return item === undefined
                  ? []
                  : [
                      {
                        ...row,
                        item,
                        ...(row.item.type === "dynamic_tool" && item.type === "assistant_message"
                          ? { sentByTool: true as const }
                          : {}),
                      },
                    ];
              }),
              totalItems: projection.visibleTurnItems.length,
              hasMore,
              hasEarlier,
            };
          }),
        ),
      getThreadSnapshotWindow: (threadId, options) =>
        service.getThreadSnapshot(threadId).pipe(
          Effect.map((snapshot) => {
            const anchorIndex =
              options.anchorItemId === undefined
                ? snapshot.projection.visibleTurnItems.length
                : snapshot.projection.visibleTurnItems.findIndex(
                    (row) => row.sourceItemId === options.anchorItemId,
                  ) + 1;
            const candidates = snapshot.projection.visibleTurnItems.slice(0, anchorIndex);
            const turnStarts = threadHistoryTurnStarts(candidates.map((row) => row.item));
            const turnAnchors =
              options.userTurnLimit === undefined
                ? []
                : candidates.flatMap((_row, index) => (turnStarts[index] ? [index] : []));
            const rawStart = turnAnchors.at(-(THREAD_HISTORY_MAX_RAW_TURNS + 2)) ?? 0;
            const anchors = turnAnchors.filter(
              (index) => index >= rawStart && isThreadHistoryUserTurn(candidates[index]!.item),
            );
            const anchorLimit = (options.userTurnLimit ?? 0) + 2;
            const start =
              anchors.length > 0
                ? anchors.length < anchorLimit
                  ? rawStart
                  : anchors.at(-anchorLimit)!
                : Math.max(0, anchorIndex - options.rowLimit);
            const latestTurnRows = anchors.length > 0 ? anchorIndex - anchors.at(-1)! : 0;
            const rowLimit =
              options.rowLimit > 0 &&
              latestTurnRows > 0 &&
              latestTurnRows <= THREAD_HISTORY_PAGE_POLICY.maxTurnItems
                ? THREAD_HISTORY_TURN_SNAPSHOT_ROW_LIMIT
                : options.rowLimit;
            const visibleTurnItems = candidates.slice(
              Math.max(start, anchorIndex - Math.max(0, rowLimit)),
            );
            return {
              ...snapshot,
              projection: {
                ...snapshot.projection,
                visibleTurnItems: [
                  ...missingInterruptRequests(candidates, visibleTurnItems),
                  ...visibleTurnItems,
                ],
              },
            };
          }),
        ),
    };

    return service;
  }),
);
