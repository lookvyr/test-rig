import {
  ThreadWorktreeRestore,
  WorktreeRestoreError,
  layerTest as worktreeRestoreTest,
} from "../workspace/restoreMissingWorktree.ts";
import { isRunBy } from "./captain.ts";
import * as Result from "effect/Result";
import { checkOutput, outputRequestProblem, wasCutOwingOutput } from "./runOutput.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import { makePrepareScratchWorkspace } from "../orchestration/ScratchWorkspace.ts";
import * as ProjectStore from "./ProjectStore.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ShellSnapshotOptions,
} from "./ProjectionStore.ts";
import {
  type ChatAttachment,
  CommandId,
  isListedThreadLineage,
  isCompactionCommandMessage,
  MessageId,
  type ModelSelection,
  type NodeId,
  RuntimeRequestId,
  type OrchestrationV2Actor,
  type OrchestrationV2Command,
  type OrchestrationV2GetTurnItemResult,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2CreationSource,
  type OrchestrationV2Run,
  type OrchestrationV2StopWorkflowError,
  type OrchestrationV2StopWorkflowInput,
  type OrchestrationV2ThreadShellSnapshot,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  RunId,
  type ScheduledTaskId,
  ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { providerTurnCapabilities } from "./CommandPolicy.ts";
import { isAppOwnedChildOf } from "./DelegatedStop.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  answeringRestartContinuation,
  neverStarted,
  cancelledBeforeStart,
} from "./RestartBackgroundNote.ts";
import { latestUnheldRun, runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { delegatedTaskProgress } from "./SubagentProjection.ts";
import { projectTurnItemForDetail } from "./WireProjection.ts";
import { stopWorkflow } from "./WorkflowStop.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";

const isRuntimeRequestId = Schema.is(RuntimeRequestId);

export type ThreadManagementSendMode = "auto" | "queue" | "steer" | "restart";

export interface ThreadManagementProvenance {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export function withCreationProvenance(
  command: OrchestrationV2Command,
  provenance: ThreadManagementProvenance,
): OrchestrationV2Command {
  switch (command.type) {
    case "thread.create": {
      // Clients cannot claim workflow provenance or grant a linked PR control of settlement.
      const { reviewPullRequest: _reviewPullRequest, workflowRun: _workflowRun, ...rest } = command;
      return { ...rest, ...provenance };
    }
    case "thread.metadata.update": {
      // Only the handoff tool may enqueue an agent continuation on a binding change.
      const { continuation: _continuation, ...rest } = command;
      return rest;
    }
    case "runtime-request.respond": {
      // A client cannot claim that another thread answered a question.
      const { answeredBy: _answeredBy, ...rest } = command;
      return { ...rest, ...provenance };
    }
    case "message.dispatch":
    case "thread.fork":
    case "thread.merge_back":
    case "delegated_task.request":
      return { ...command, ...provenance };
    default:
      return command;
  }
}

export function existingThreadIdsForCommand(
  command: OrchestrationV2ServerCommand,
): ReadonlyArray<ThreadId> {
  switch (command.type) {
    case "thread.create":
      return [];
    // Read-state commands only rewrite the thread payload's visited/unread
    // watermark; they never touch messages, so they do not need the imported
    // v1 transcript hydrated first. Visits fire on every thread-activity bump
    // while a thread is open, so keeping them off the import path matters.
    case "thread.worktree-cleanup.set":
    case "thread.visit":
    case "thread.mark-unread":
      return [];
    case "thread.fork":
      return [command.sourceThreadId];
    case "thread.merge_back":
      return command.sourceThreadId === command.targetThreadId
        ? [command.sourceThreadId]
        : [command.sourceThreadId, command.targetThreadId];
    case "delegated_task.request":
    case "delegated_task.wake-policy":
    case "delegated_task.completion-delivery.acknowledge":
    case "delegated_task.completion-delivery.dispose":
      return [command.parentThreadId];
    case "thread.created.record":
      return command.parentThreadId === command.targetThreadId
        ? [command.parentThreadId]
        : [command.parentThreadId, command.targetThreadId];
    default:
      return [command.threadId];
  }
}

export type ThreadManagementTerminalRunStatus = Extract<
  OrchestrationV2Run["status"],
  "completed" | "failed" | "cancelled" | "interrupted" | "rolled_back"
>;

export interface ThreadManagementSendInput {
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly scheduledTaskId?: ScheduledTaskId;
  readonly senderThreadId?: ThreadId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly modelSelection?: ModelSelection;
  readonly mode: ThreadManagementSendMode;
  /** Start a new provider session without earlier context. Never steers: it queues instead. */
  readonly freshContext?: boolean;
  /** Ask the run for a result as data matching this JSON Schema; it is queued, never steered. */
  readonly outputSchema?: Readonly<Record<string, Schema.Json>>;
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export interface ThreadManagementSendResult {
  readonly dispatch: Orchestrator.OrchestratorV2DispatchResult;
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "turnItems"
  >;
  readonly message: OrchestrationV2ConversationMessage;
  readonly run: OrchestrationV2Run;
  /** Null for queued sends: the user turn item materializes when the queued turn starts. */
  readonly turnItem: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> | null;
  readonly delivery: "started" | "queued" | "steered" | "restarted";
  readonly read?: boolean;
}

export interface ThreadManagementWaitInput {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly timeoutMs: number;
  /** Also wait for the thread's delegated and background work and their completions. */
  readonly untilDelegatedWorkSettled?: boolean;
  /** Internal scheduler signal that a queued run started or its message was promoted. */
  readonly untilStarted?: boolean;
  /**
   * Also wait until the run has the result it was asked for. A turn may end without one while
   * its agent waits to be woken, and submit it from a later turn.
   */
  readonly untilOutput?: boolean;
}

export interface ThreadManagementWaitResult {
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run | null;
  readonly timedOut: boolean;
  /** With `untilDelegatedWorkSettled`, once settled: the run with the thread's final answer. */
  readonly resultRun?: OrchestrationV2Run;
}

export type ThreadManagementInterruptInput = {
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly reason?: string;
} & (
  | { readonly runId?: RunId; readonly followRestart?: false }
  /** Only internal callers targeting a named run opt into following restarts. */
  | { readonly runId: RunId; readonly followRestart: true }
);

export type ThreadManagementInterruptResult =
  | {
      readonly type: "interrupt_requested";
      readonly run: OrchestrationV2Run;
      readonly dispatch: Orchestrator.OrchestratorV2DispatchResult;
    }
  | { readonly type: "no_active_run" }
  | {
      readonly type: "already_terminal";
      readonly run: OrchestrationV2Run & { readonly status: ThreadManagementTerminalRunStatus };
    };

export class ThreadManagementThreadNotFoundError extends Schema.TaggedError<ThreadManagementThreadNotFoundError>()(
  "ThreadManagementThreadNotFoundError",
  {
    projectId: ProjectId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found in project ${this.projectId}.`;
  }
}

export class ThreadManagementRunNotFoundError extends Schema.TaggedError<ThreadManagementRunNotFoundError>()(
  "ThreadManagementRunNotFoundError",
  {
    threadId: ThreadId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} does not belong to thread ${this.threadId}.`;
  }
}

export class ThreadManagementThreadArchivedError extends Schema.TaggedError<ThreadManagementThreadArchivedError>()(
  "ThreadManagementThreadArchivedError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} is archived and cannot receive messages.`;
  }
}

export class ThreadManagementRunOutputRejectedError extends Schema.TaggedError<ThreadManagementRunOutputRejectedError>()(
  "ThreadManagementRunOutputRejectedError",
  {
    threadId: ThreadId,
    /** One of a few fixed sentences. What a submission got wrong is in `cause`. */
    problem: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export class ThreadManagementNoSteerableRunError extends Schema.TaggedError<ThreadManagementNoSteerableRunError>()(
  "ThreadManagementNoSteerableRunError",
  {
    threadId: ThreadId,
    mode: Schema.Literals(["steer", "restart"]),
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} has no running turn that can be ${this.mode === "steer" ? "steered" : "restarted"}.`;
  }
}

export class ThreadManagementThreadNotInterruptibleError extends Schema.TaggedError<ThreadManagementThreadNotInterruptibleError>()(
  "ThreadManagementThreadNotInterruptibleError",
  {
    threadId: ThreadId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} is not currently interruptible.`;
  }
}

export class ThreadManagementProjectionLoadError extends Schema.TaggedError<ThreadManagementProjectionLoadError>()(
  "ThreadManagementProjectionLoadError",
  {
    projectId: ProjectId,
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Unable to load thread ${this.threadId} in project ${this.projectId}.`;
  }
}

export class ThreadManagementProjectThreadsListError extends Schema.TaggedError<ThreadManagementProjectThreadsListError>()(
  "ThreadManagementProjectThreadsListError",
  {
    /** Absent when listing every project. */
    projectId: Schema.optional(ProjectId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.projectId === undefined
      ? "Unable to list threads."
      : `Unable to list threads in project ${this.projectId}.`;
  }
}

export class ThreadManagementDurableRunProjectionError extends Schema.TaggedError<ThreadManagementDurableRunProjectionError>()(
  "ThreadManagementDurableRunProjectionError",
  {
    threadId: ThreadId,
    messageId: MessageId,
  },
) {
  override get message(): string {
    return `Message ${this.messageId} was accepted on thread ${this.threadId} without a durable run projection.`;
  }
}

export class ThreadManagementBackgroundWaitError extends Schema.TaggedError<ThreadManagementBackgroundWaitError>()(
  "ThreadManagementBackgroundWaitError",
  {
    threadId: ThreadId,
    reason: Schema.Literals(["unsupported", "unmatched", "unavailable", "failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "unsupported":
        return "This provider cannot mark background work as awaited.";
      case "unmatched":
        return "None of those task IDs are running on this thread. Check the task IDs or inspect the completed work.";
      case "unavailable":
        return "This thread has no live provider session.";
      case "failed":
        return "Failed to update the awaited background work.";
    }
  }
}

export const ThreadManagementError = Schema.Union([
  ThreadManagementThreadNotFoundError,
  ThreadManagementRunNotFoundError,
  ThreadManagementThreadArchivedError,
  ThreadManagementRunOutputRejectedError,
  ThreadManagementNoSteerableRunError,
  WorktreeRestoreError,
  ThreadManagementThreadNotInterruptibleError,
  ThreadManagementProjectionLoadError,
  ThreadManagementProjectThreadsListError,
  ThreadManagementDurableRunProjectionError,
]);
export type ThreadManagementError = typeof ThreadManagementError.Type;

type ThreadManagementFailure = ThreadManagementError | Orchestrator.OrchestratorV2Error;

export interface ThreadManagementServiceShape {
  readonly ensureLegacyTranscript: (
    threadId: ThreadId,
  ) => Effect.Effect<void, LegacyV1ThreadImporter.LegacyV1ThreadImportError>;
  readonly dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult, Orchestrator.OrchestratorV2Error>;
  readonly getCommandResult: Orchestrator.OrchestratorV2["Service"]["getCommandResult"];
  readonly getTimelinePage: Orchestrator.OrchestratorV2["Service"]["getTimelinePage"];
  readonly getRunCount: Orchestrator.OrchestratorV2["Service"]["getRunCount"];
  readonly getMessageCount: Orchestrator.OrchestratorV2["Service"]["getMessageCount"];
  /**
   * One turn item with the input and output the thread stream withholds,
   * bounded for the wire. Clients fetch it when a tool row is expanded.
   */
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2GetTurnItemResult, Orchestrator.OrchestratorV2Error>;
  readonly hasUnreadSteer: Orchestrator.OrchestratorV2["Service"]["hasUnreadSteer"];
  readonly awaitActiveSteerDelivery: Orchestrator.OrchestratorV2["Service"]["awaitActiveSteerDelivery"];
  readonly findAppOwnedTaskThreadId: Orchestrator.OrchestratorV2["Service"]["findAppOwnedTaskThreadId"];
  readonly getThreadRecords: Orchestrator.OrchestratorV2["Service"]["getThreadRecords"];
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, Orchestrator.OrchestratorV2Error>;
  readonly getCheckpointContext: Orchestrator.OrchestratorV2["Service"]["getCheckpointContext"];
  readonly getThreadSnapshot: Orchestrator.OrchestratorV2["Service"]["getThreadSnapshot"];
  readonly getThreadSnapshotWindow: Orchestrator.OrchestratorV2["Service"]["getThreadSnapshotWindow"];
  readonly getProjectThreadRecords: <K extends ProjectionRecordField>(
    input: { readonly projectId: ProjectId; readonly threadId: ThreadId },
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<
    ProjectionRecords<K>,
    ThreadManagementProjectionLoadError | ThreadManagementThreadNotFoundError
  >;
  readonly getProjectThread: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<OrchestrationV2ThreadProjection, ThreadManagementError>;
  readonly getShellSnapshot: (options?: {
    readonly location?: "active" | "archive";
    readonly threadIds?: ReadonlyArray<ThreadId>;
  }) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, Orchestrator.OrchestratorV2Error>;
  readonly listActiveShellIndex: Orchestrator.OrchestratorV2["Service"]["listActiveShellIndex"];
  readonly listActiveSubagentThreadIds: Orchestrator.OrchestratorV2["Service"]["listActiveSubagentThreadIds"];
  readonly listOlderSettledThreads: Orchestrator.OrchestratorV2["Service"]["listOlderSettledThreads"];
  readonly readShellSnapshot: (
    options?: Pick<ShellSnapshotOptions, "location" | "familyOf" | "worktreePath" | "threadIds">,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, Orchestrator.OrchestratorV2Error>,
    Orchestrator.OrchestratorV2Error
  >;
  readonly getThreadShell: Orchestrator.OrchestratorV2["Service"]["getThreadShell"];
  /** Omit `projectId` to list every project's threads. */
  readonly listProjectThreads: (input: {
    readonly projectId?: ProjectId | undefined;
    readonly includeSubagents: boolean;
    readonly archived?: boolean;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2ThreadShell>, ThreadManagementError>;
  readonly sendToThread: (
    input: ThreadManagementSendInput,
  ) => Effect.Effect<ThreadManagementSendResult, ThreadManagementFailure>;
  /** Asks a captain's user something its turn does not wait for. */
  readonly askCaptainUser: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly question: string;
    readonly choices: ReadonlyArray<string>;
  }) => Effect.Effect<void, Orchestrator.OrchestratorV2Error>;
  /** Shows the user where a captain's work stands, on its card in the thread lists. */
  readonly setCaptainStatus: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly status: string;
  }) => Effect.Effect<void, Orchestrator.OrchestratorV2Error>;
  /** Stores what the thread's running turn returns, once it fits the schema that turn declared. */
  readonly submitRunOutput: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly json: string;
  }) => Effect.Effect<{ readonly runId: RunId }, ThreadManagementFailure>;
  /**
   * Move a queued message into the running turn only if the provider can steer
   * without interrupting it. False or a refused dispatch leaves it queued.
   */
  readonly steerQueuedRun: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly queuedRunId: RunId;
  }) => Effect.Effect<boolean, Orchestrator.OrchestratorV2Error>;
  readonly waitForThread: (
    input: ThreadManagementWaitInput,
  ) => Effect.Effect<ThreadManagementWaitResult, ThreadManagementError>;
  /**
   * Waits for `runId` to end, then settles the thread if the run completed.
   * Settling stops the provider session, so an agent that settles its own
   * thread uses this to wait for its turn to end. A run that ends any other
   * way leaves the thread active, as does anything `thread.settle` refuses
   * then, such as a queued message.
   */
  readonly settleAfterRun: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<void, ThreadManagementFailure>;
  /**
   * Settles a thread. When the thread's own agent asks, it is mid-turn, so
   * the thread settles through `settleAfterRun` once that turn ends.
   */
  readonly settleThread: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly byOwnAgent: boolean;
  }) => Effect.Effect<
    { readonly sequence: number } | { readonly settlesWhenTurnEnds: true },
    Orchestrator.OrchestratorV2Error
  >;
  readonly interruptThread: (
    input: ThreadManagementInterruptInput,
  ) => Effect.Effect<ThreadManagementInterruptResult, ThreadManagementFailure>;
  readonly awaitBackgroundTasks: (input: {
    readonly threadId: ThreadId;
    readonly taskIds: ReadonlyArray<string>;
    readonly awaited: boolean;
    readonly needsUserAction?: boolean;
  }) => Effect.Effect<
    { readonly matched: ReadonlyArray<string>; readonly unmatched: ReadonlyArray<string> },
    ThreadManagementBackgroundWaitError
  >;
  /** Every local app-owned child, including those with a published result and later work. */
  readonly listAppOwnedChildThreadIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, Orchestrator.OrchestratorV2Error>;
  /**
   * Sends `thread.stop` to every delegated task under a thread, depth first. Their command IDs
   * derive from `commandId`, so a retry repeats nothing that already stopped. A task that
   * cannot be stopped does not keep the others running: all are tried, then it fails.
   */
  readonly stopDelegatedTasks: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly requestedAt?: string | undefined;
    readonly reason?: string | undefined;
  }) => Effect.Effect<void, Orchestrator.OrchestratorV2Error>;
  /** Stops one running provider-native workflow without ending the turn that launched it. */
  readonly stopWorkflow: (
    input: OrchestrationV2StopWorkflowInput,
  ) => Effect.Effect<void, OrchestrationV2StopWorkflowError>;
  readonly getThreadEventSequence: Orchestrator.OrchestratorV2["Service"]["getThreadEventSequence"];
  readonly recoverDelegatedTask: Orchestrator.OrchestratorV2["Service"]["recoverDelegatedTask"];
  readonly wasStoppedByParent: Orchestrator.OrchestratorV2["Service"]["wasStoppedByParent"];
  readonly recoveredQuestionPending: Orchestrator.OrchestratorV2["Service"]["recoveredQuestionPending"];
  readonly delegatedTaskResultPending: Orchestrator.OrchestratorV2["Service"]["delegatedTaskResultPending"];
  readonly streamStoredEvents: Orchestrator.OrchestratorV2["Service"]["streamStoredEvents"];
  readonly streamStoredEventsFrom: Orchestrator.OrchestratorV2["Service"]["streamStoredEventsFrom"];
  readonly streamDomainEvents: Orchestrator.OrchestratorV2["Service"]["streamDomainEvents"];
}

export class ThreadManagementService extends Context.Service<
  ThreadManagementService,
  ThreadManagementServiceShape
>()("t3/orchestration-v2/ThreadManagementService") {}

export const ACTIVE_RUN_STATUSES = ["preparing", "starting", "running", "waiting"] as const;
export function isActiveRun(run: OrchestrationV2Run): boolean {
  return ACTIVE_RUN_STATUSES.some((status) => status === run.status);
}

export function isTerminalRunStatus(
  status: OrchestrationV2Run["status"],
): status is ThreadManagementTerminalRunStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

export function latestRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestActiveRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

function latestSteerableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(
      (run) =>
        run.status === "running" &&
        run.activeAttemptId !== null &&
        projection.providerTurns.some(
          (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
        ),
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

const SETTLE_AFTER_RUN_WAIT_MS = 24 * 60 * 60 * 1_000;

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const layerScope = yield* Effect.scope;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const prepareWorkspace = yield* makePrepareScratchWorkspace;
  const worktreeRestore = yield* ThreadWorktreeRestore;
  const legacyImporter = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;

  const ensureLegacyTranscript = Effect.fn(
    "orchestrationV2.threadManagement.ensureLegacyTranscript",
  )(function* (threadId: ThreadId) {
    yield* legacyImporter.ensureTranscript(threadId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Unable to hydrate migrated v1 thread transcript", {
          threadId,
          cause,
        }),
      ),
    );
  });

  const ensureProjectionTranscript = (threadId: ThreadId) =>
    ensureLegacyTranscript(threadId).pipe(
      Effect.mapError(
        (cause) =>
          new Orchestrator.OrchestratorProjectionError({
            threadId,
            cause,
          }),
      ),
    );

  const ensureCommandTranscripts = Effect.fn(
    "orchestrationV2.threadManagement.ensureCommandTranscripts",
  )(function* (command: OrchestrationV2ServerCommand) {
    yield* Effect.forEach(
      existingThreadIdsForCommand(command),
      (threadId) => ensureLegacyTranscript(threadId),
      { discard: true },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new Orchestrator.OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause,
          }),
      ),
    );
  });

  const getThreadProjection: ThreadManagementServiceShape["getThreadProjection"] = (threadId) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getThreadProjection(threadId)),
    );

  const getCheckpointContext: ThreadManagementServiceShape["getCheckpointContext"] = (threadId) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getCheckpointContext(threadId)),
    );

  const getThreadSnapshot: ThreadManagementServiceShape["getThreadSnapshot"] = (threadId) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getThreadSnapshot(threadId)),
    );
  const getThreadSnapshotWindow: ThreadManagementServiceShape["getThreadSnapshotWindow"] = (
    threadId,
    options,
  ) =>
    ensureProjectionTranscript(threadId).pipe(
      Effect.andThen(orchestrator.getThreadSnapshotWindow(threadId, options)),
    );

  const dispatch: ThreadManagementServiceShape["dispatch"] = Effect.fn(function* (command) {
    yield* ensureCommandTranscripts(command);
    if (command.type === "thread.create" && command.worktreePath === null) {
      const project = yield* projects.getShell(command.projectId).pipe(
        Effect.mapError(
          (cause) =>
            new Orchestrator.OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
        ),
      );
      if (Option.isSome(project)) {
        const worktreePath = yield* prepareWorkspace({
          threadId: command.threadId,
          workspaceRoot: project.value.workspaceRoot,
          worktreePath: null,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause,
              }),
          ),
        );
        return yield* orchestrator.dispatch({ ...command, worktreePath });
      }
    }
    return yield* orchestrator.dispatch(command);
  });

  const getProjectThread: ThreadManagementServiceShape["getProjectThread"] = (input) =>
    getThreadProjection(input.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadManagementProjectionLoadError({
            projectId: input.projectId,
            threadId: input.threadId,
            cause,
          }),
      ),
      Effect.flatMap((projection) =>
        projection.thread.projectId === input.projectId && projection.thread.deletedAt === null
          ? Effect.succeed(projection)
          : Effect.fail(
              new ThreadManagementThreadNotFoundError({
                projectId: input.projectId,
                threadId: input.threadId,
              }),
            ),
      ),
    );

  const getProjectThreadRecords: ThreadManagementServiceShape["getProjectThreadRecords"] = (
    input,
    fields,
    filter,
  ) =>
    ensureProjectionTranscript(input.threadId)
      .pipe(Effect.andThen(orchestrator.getThreadRecords(input.threadId, fields, filter)))
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadManagementProjectionLoadError({
              projectId: input.projectId,
              threadId: input.threadId,
              cause,
            }),
        ),
        Effect.flatMap((projection) =>
          projection.thread.projectId === input.projectId && projection.thread.deletedAt === null
            ? Effect.succeed(projection)
            : Effect.fail(
                new ThreadManagementThreadNotFoundError({
                  projectId: input.projectId,
                  threadId: input.threadId,
                }),
              ),
        ),
      );

  const listProjectThreads: ThreadManagementServiceShape["listProjectThreads"] = (input) =>
    orchestrator
      .getShellSnapshot({
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        location: input.archived ? "archive" : "active",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ThreadManagementProjectThreadsListError({
              ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
              cause,
            }),
        ),
        Effect.map((snapshot) =>
          (input.archived ? snapshot.archivedThreads : snapshot.threads)
            .filter((thread) =>
              // Side chats are never listed; they live inside their parent's view.
              input.includeSubagents
                ? thread.lineage.sideChat !== true && thread.lineage.workflowStep !== true
                : isListedThreadLineage(thread.lineage),
            )
            .toSorted(
              (left, right) =>
                DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt) ||
                right.id.localeCompare(left.id),
            ),
        ),
      );

  const sendToThread: ThreadManagementServiceShape["sendToThread"] = (input) =>
    Effect.gen(function* () {
      const target = yield* getProjectThreadRecords(input, ["runs", "providerTurns"], {
        runStatuses: ["running"],
        providerTurnStatuses: ["running"],
      });
      const command = {
        type: "message.dispatch",
        commandId: input.commandId,
        threadId: input.threadId,
        messageId: input.messageId,
        ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
        ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
        text: input.text,
        attachments: input.attachments,
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        ...(input.freshContext === true ? { freshContext: true } : {}),
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        dispatchMode: { type: "start_immediately" },
        createdBy: input.createdBy,
        creationSource: input.creationSource,
      } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      // Retry accepted sends before checking transient target state. The receipt
      // also rejects a key previously used for a different target or rejected command.
      const replay = yield* orchestrator.getCommandResult(command);
      const dispatch = yield* Option.isSome(replay)
        ? Effect.succeed({ ...replay.value, replayed: true as const })
        : Effect.gen(function* () {
            if (target.thread.archivedAt !== null) {
              return yield* new ThreadManagementThreadArchivedError({
                threadId: input.threadId,
              });
            }

            const schemaProblem =
              input.outputSchema === undefined
                ? null
                : outputRequestProblem(input.outputSchema, input);
            if (schemaProblem !== null) {
              return yield* new ThreadManagementRunOutputRejectedError({
                threadId: input.threadId,
                problem: schemaProblem,
              });
            }
            const startsNewTurn = input.freshContext === true || input.outputSchema !== undefined;
            const mode =
              startsNewTurn && (input.mode === "steer" || input.mode === "restart")
                ? "queue"
                : input.mode;
            const steerableRun = mode === "queue" ? undefined : latestSteerableRun(target);
            if (mode === "restart" && steerableRun === undefined) {
              return yield* new ThreadManagementNoSteerableRunError({
                threadId: input.threadId,
                mode,
              });
            }
            // The target can finish while a follow-up travels. Start or queue it when there's
            // nothing left to steer, and let dispatch decide again under the thread lock.
            const deliveryIntent = mode === "steer" && steerableRun === undefined ? "auto" : mode;
            const dispatchMode: Extract<
              OrchestrationV2Command,
              { readonly type: "message.dispatch" }
            >["dispatchMode"] =
              !startsNewTurn && mode !== "queue" && steerableRun !== undefined
                ? {
                    type: mode === "restart" ? "restart_active" : "steer_active",
                    targetRunId: steerableRun.id,
                  }
                : {
                    type:
                      mode === "queue" || (startsNewTurn && steerableRun !== undefined)
                        ? "queue_after_active"
                        : "start_immediately",
                  };
            if (
              dispatchMode.type !== "steer_active" &&
              !isCompactionCommandMessage({
                role: "user",
                text: input.text,
                attachments: input.attachments,
              })
            ) {
              yield* worktreeRestore
                .restore(target.thread)
                .pipe(
                  Effect.catch((cause) =>
                    orchestrator
                      .getCommandResult(command)
                      .pipe(
                        Effect.flatMap((receipt) =>
                          Option.isSome(receipt) ? Effect.void : Effect.fail(cause),
                        ),
                      ),
                  ),
                );
            }
            return yield* orchestrator.dispatch({
              ...command,
              dispatchMode,
              ...(mode === "queue" ? { explicitQueue: true } : {}),
              ...(deliveryIntent === "auto" || deliveryIntent === "steer"
                ? { deliveryIntent }
                : {}),
            });
          });
      const projection = yield* getProjectThreadRecords(input, ["runs", "messages", "turnItems"], {
        messageIds: [input.messageId],
        runForMessageId: input.messageId,
        firstUserMessageItemForMessageId: input.messageId,
      });
      const message = projection.messages.find((candidate) => candidate.id === input.messageId);
      const run =
        message?.runId === null || message?.runId === undefined
          ? undefined
          : projection.runs.find((candidate) => candidate.id === message.runId);
      const turnItem =
        projection.turnItems.find(
          (
            candidate,
          ): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
            candidate.type === "user_message" && candidate.messageId === input.messageId,
        ) ?? null;
      // A queued message's user turn item is deliberately not emitted at
      // dispatch time — it materializes when the queued turn actually starts,
      // so it can map onto the provider turn. Every other dispatch mode still
      // produces its turn item transactionally with the run.
      if (
        message === undefined ||
        run === undefined ||
        (turnItem === null && run.status !== "queued")
      ) {
        return yield* new ThreadManagementDurableRunProjectionError({
          threadId: input.threadId,
          messageId: input.messageId,
        });
      }
      const delivery: ThreadManagementSendResult["delivery"] =
        turnItem === null || turnItem.inputIntent === "queued_turn"
          ? "queued"
          : turnItem.inputIntent === "turn_start"
            ? "started"
            : input.mode === "restart"
              ? "restarted"
              : "steered";
      return {
        dispatch,
        projection,
        message,
        run,
        turnItem,
        delivery,
        ...(delivery === "steered" ? { read: turnItem?.steerDelivery === "read" } : {}),
      };
    });

  const steerQueuedRun: ThreadManagementServiceShape["steerQueuedRun"] = Effect.fn(
    "ThreadManagementService.steerQueuedRun",
  )(function* (input) {
    const target = yield* orchestrator.getThreadRecords(input.threadId, [
      "runs",
      "providerTurns",
      "runtimeRequests",
      "providerThreads",
      "providerSessions",
    ]);
    const steerableRun = latestSteerableRun(target);
    // Early exits only; the orchestrator decides again under the thread lock.
    if (steerableRun === undefined) return false;
    const turns = providerTurnCapabilities(target, steerableRun);
    if (
      turns?.supportsActiveSteering !== true ||
      turns.activeSteeringInterruptsTools === true ||
      target.runtimeRequests.some((request) => request.status === "pending")
    ) {
      return false;
    }
    yield* dispatch({
      type: "queued-message.promote-to-steer",
      commandId: input.commandId,
      threadId: input.threadId,
      queuedRunId: input.queuedRunId,
      targetRunId: steerableRun.id,
      unattended: true,
    });
    return true;
  });

  /** Untraced: the lookup is part of its caller's span. */
  const activeCaptainRun = Effect.fnUntraced(function* (
    input: { readonly threadId: ThreadId; readonly commandId: CommandId },
    commandType: "captain_question.record" | "captain_status.record",
  ) {
    const run = latestActiveRun(
      yield* orchestrator.getThreadRecords(input.threadId, ["runs"], {
        runStatuses: ACTIVE_RUN_STATUSES,
      }),
    );
    if (run !== undefined) return run.id;
    return yield* new Orchestrator.OrchestratorDispatchError({
      commandId: input.commandId,
      commandType,
      cause: "The captain has no active turn.",
    });
  });

  const askCaptainUser: ThreadManagementServiceShape["askCaptainUser"] = Effect.fn(
    "ThreadManagementService.askCaptainUser",
  )(function* (input) {
    const type = "captain_question.record";
    yield* orchestrator.dispatch({ type, runId: yield* activeCaptainRun(input, type), ...input });
  });

  const setCaptainStatus: ThreadManagementServiceShape["setCaptainStatus"] = Effect.fn(
    "ThreadManagementService.setCaptainStatus",
  )(function* (input) {
    const type = "captain_status.record";
    yield* orchestrator.dispatch({ type, runId: yield* activeCaptainRun(input, type), ...input });
  });

  const submitRunOutput: ThreadManagementServiceShape["submitRunOutput"] = Effect.fn(
    "ThreadManagementService.submitRunOutput",
  )(function* (input) {
    const records = yield* orchestrator.getThreadRecords(input.threadId, ["runs"]);
    // A retry of a submission already taken answers for the run it went to, which a run asked for
    // a result since may have followed. Replaying the receipt ignores the command's run and value.
    const anyRun = records.runs[0];
    if (anyRun !== undefined) {
      const replay = yield* orchestrator.getCommandResult({
        type: "run.output.submit",
        threadId: input.threadId,
        commandId: input.commandId,
        runId: anyRun.id,
        value: null,
      });
      if (Option.isSome(replay)) {
        const runId = replay.value.storedEvents.find(
          ({ event }) => event.type === "run.output-submitted",
        )?.event.runId;
        if (runId !== undefined) return { runId };
      }
    }
    const active = latestActiveRun(records);
    // A turn that ended without its result still owes it: the agent may have ended it to wait
    // for something, and answer from the turn that woke it. Only the newest started run asked for
    // one can owe it, and only while the agent's conversation still reaches it.
    const asked = records.runs
      .filter(
        (candidate) =>
          candidate.outputSchema !== undefined &&
          candidate.status !== "queued" &&
          !cancelledBeforeStart(candidate),
      )
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    const owing = asked?.status === "completed" && asked.output === undefined ? asked : undefined;
    const forgotten =
      owing !== undefined &&
      records.runs.some((later) => later.freshContext === true && later.ordinal > owing.ordinal) &&
      contextBoundaryOrdinal(
        yield* orchestrator.getThreadRecords(input.threadId, ["runs", "turnItems"]),
      ) > owing.ordinal;
    const owed = forgotten ? undefined : owing;
    const run = active?.outputSchema !== undefined ? active : owed;
    if (active === undefined || run?.outputSchema === undefined) {
      return yield* new ThreadManagementRunOutputRejectedError({
        threadId: input.threadId,
        problem: "This turn was not asked for a result. Reply in your message instead.",
      });
    }
    const checked = yield* checkOutput(run.outputSchema, input.json);
    if (Result.isFailure(checked)) {
      return yield* new ThreadManagementRunOutputRejectedError({
        threadId: input.threadId,
        problem: checked.failure.problem,
        ...(checked.failure.cause === undefined ? {} : { cause: checked.failure.cause }),
      });
    }
    yield* dispatch({
      type: "run.output.submit",
      commandId: input.commandId,
      threadId: input.threadId,
      runId: run.id,
      value: checked.success,
    });
    return { runId: run.id };
  });

  const waitForThread: ThreadManagementServiceShape["waitForThread"] = Effect.fn(
    "ThreadManagementService.waitForThread",
  )(function* (input) {
    const loadError = (cause: unknown) =>
      new ThreadManagementProjectionLoadError({
        projectId: input.projectId,
        threadId: input.threadId,
        cause,
      });
    // Taken before the first read, so a run update between that read and
    // the subscription below still replays.
    const afterSequence = yield* orchestrator
      .getThreadEventSequence(input.threadId)
      .pipe(Effect.mapError(loadError));
    const readRunsWith = (runIds: ReadonlyArray<RunId> | undefined) =>
      getProjectThreadRecords(
        input,
        ["runs"],
        runIds === undefined ? undefined : { runIds, includeRestartContinuations: true },
      ).pipe(Effect.map(({ runs }) => runs));
    // Send now cancels a queued run and moves its message into the running turn, which then
    // answers for it.
    let steeredIntoRunId: RunId | undefined;
    const readRuns = Effect.gen(function* () {
      if (steeredIntoRunId !== undefined && input.runId !== undefined) {
        return yield* readRunsWith([input.runId, steeredIntoRunId]);
      }
      const runs = yield* readRunsWith(input.runId === undefined ? undefined : [input.runId]);
      const requested = runs.find((candidate) => candidate.id === input.runId);
      if (requested === undefined || requested.status !== "cancelled") return runs;
      const { messages } = yield* getProjectThreadRecords(input, ["messages"], {
        messageIds: [requested.userMessageId],
      });
      const movedTo = messages[0]?.runId;
      if (movedTo == null || movedTo === requested.id) return runs;
      steeredIntoRunId = movedTo;
      return yield* readRunsWith([requested.id, movedTo]);
    });
    const runs = yield* readRuns;
    const selectedRun =
      input.runId === undefined
        ? (latestUnheldRun(runs) ?? undefined)
        : runs.find((candidate) => candidate.id === input.runId);
    if (input.runId !== undefined && selectedRun === undefined) {
      return yield* new ThreadManagementRunNotFoundError({
        threadId: input.threadId,
        runId: input.runId,
      });
    }
    if (selectedRun === undefined) {
      return { threadId: input.threadId, run: null, timedOut: false };
    }
    // A restart cuts a run and continues it as a new run. Follow that chain,
    // so a cut run is not the answer while its continuation is pending.
    let targetRunId = selectedRun.id;
    // Work counts from the run that answers, so sends queued after it are left out.
    let anchorRun = selectedRun;
    const runInterrupts = yield* Queue.sliding<OrchestrationV2Run>(1);
    const continuations = yield* Queue.sliding<OrchestrationV2Run>(1);
    let followsAnswers = false;
    /** The runs, with their continuations, that the answers to a cut run's questions started. */
    const readAnswerRuns = Effect.fnUntraced(function* (cut: OrchestrationV2Run) {
      const { turnItems } = yield* getProjectThreadRecords(input, ["turnItems"], {
        turnItemRunIds: [cut.id],
        turnItemTypes: ["user_input_request"],
        turnItemStatuses: ["completed"],
      });
      const messageIds = turnItems.flatMap((item) =>
        item.type === "user_input_request"
          ? [MessageId.make(`async-answer:${item.requestId}`)]
          : [],
      );
      if (messageIds.length === 0) return undefined;
      const { messages } = yield* getProjectThreadRecords(input, ["messages"], { messageIds });
      const runIds = messages.flatMap(({ runId }) =>
        runId === null || runId === cut.id ? [] : [runId],
      );
      if (runIds.length === 0) return undefined;
      const runs = yield* readRunsWith(runIds);
      const answers = runs.filter(
        (run) => messageIds.includes(run.userMessageId) && run.outputSchema !== undefined,
      );
      const answer = answers.find((run) => run.output !== undefined) ?? answers.at(-1);
      return answer === undefined ? undefined : { runs, answer };
    });
    const outcome = Effect.fnUntraced(function* (runs: ReadonlyArray<OrchestrationV2Run>) {
      const found = runs.find((candidate) => candidate.id === targetRunId);
      if (found === undefined) {
        return yield* new ThreadManagementRunNotFoundError({
          threadId: input.threadId,
          runId: targetRunId,
        });
      }
      const current =
        found.id === input.runId && steeredIntoRunId !== undefined
          ? (runs.find((candidate) => candidate.id === steeredIntoRunId) ?? found)
          : input.runId === undefined && found.status === "cancelled"
            ? (latestUnheldRun(runs.filter((candidate) => candidate.ordinal <= found.ordinal)) ??
              found)
            : found;
      if (current.id === steeredIntoRunId) anchorRun = current;
      targetRunId = current.id;
      let run = answeringRestartContinuation(runs, current);
      let questionPending = false;
      const followed = new Set<RunId>([run.id]);
      while (input.runId !== undefined && wasCutOwingOutput(run)) {
        // Read the pending state first: if an answer commits in between, the next
        // read already finds its run. Unrelated messages do not inherit the schema.
        followsAnswers = true;
        questionPending = yield* orchestrator
          .recoveredQuestionPending(input.threadId, run)
          .pipe(Effect.mapError(loadError));
        const answered = yield* readAnswerRuns(run);
        if (answered === undefined || followed.has(answered.answer.id)) break;
        questionPending = false;
        followed.add(answered.answer.id);
        run = answeringRestartContinuation(answered.runs, answered.answer);
      }
      if (questionPending) Queue.offerUnsafe(runInterrupts, run);
      const continuationPending =
        isTerminalRunStatus(run.status) && (yield* orchestrator.restartContinuationPending(run));
      if (continuationPending) Queue.offerUnsafe(continuations, run);
      const pending = questionPending || continuationPending;
      return {
        run,
        pending,
        settled:
          (isTerminalRunStatus(run.status) &&
            !pending &&
            !(
              input.untilOutput === true &&
              run.status === "completed" &&
              run.outputSchema !== undefined &&
              run.output === undefined
            )) ||
          (input.untilStarted === true && run.status !== "queued"),
      };
    });
    const untilDelegatedWorkSettled = input.untilDelegatedWorkSettled === true;
    const delegatedWorkResult = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
      // A named run removed before it started has no work; another run's reply is not its answer.
      if (input.runId !== undefined && neverStarted(run)) return { resultRun: run, runs: [] };
      const all = yield* getProjectThreadRecords(
        input,
        ["runs", "messages", "subagents", "providerThreads", "runtimeRequests"],
        {
          messageRoles: ["user"],
          monitorNotificationsOnly: true,
          runtimeRequestStatuses: ["pending"],
        },
      );
      // A run's work is its own tasks and the wakes they lead to, not what a message sent to the
      // thread after it started: that would hold it until the whole queue drains. A later run
      // counts when it continues a counted run or wakes for one. Notifications without a source
      // run still count when they start a run on their own.
      const laterRuns = all.runs
        .filter((run) => input.runId !== undefined && run.ordinal > anchorRun.ordinal)
        .toSorted((a, b) => a.ordinal - b.ordinal);
      const laterMessages =
        laterRuns.length === 0
          ? []
          : (yield* getProjectThreadRecords(input, ["messages"], {
              messageRoles: ["user"],
              messageRunIds: laterRuns.map((run) => run.id),
            })).messages;
      // Clients choose message ids, so the suffix may not be a request id.
      const answerRequestIds = laterMessages
        .filter((message) => message.id.startsWith("async-answer:"))
        .map((message) => message.id.slice("async-answer:".length))
        .filter(isRuntimeRequestId);
      const answeredRunByMessageId = new Map<string, RunId>();
      if (answerRequestIds.length > 0) {
        const { turnItems } = yield* getProjectThreadRecords(input, ["turnItems"], {
          turnItemRequestIds: answerRequestIds,
          turnItemTypes: ["user_input_request"],
          turnItemStatuses: ["completed"],
        });
        const nodeIdsWithoutRun = turnItems.flatMap((item) =>
          item.type === "user_input_request" && item.runId === null && item.nodeId !== null
            ? [item.nodeId]
            : [],
        );
        const nodeRunById =
          nodeIdsWithoutRun.length === 0
            ? new Map<NodeId, RunId>()
            : new Map(
                (yield* getProjectThreadRecords(input, ["nodes"], {
                  nodeIds: nodeIdsWithoutRun,
                })).nodes.flatMap((node) =>
                  node.runId === null ? [] : [[node.id, node.runId] as const],
                ),
              );
        for (const item of turnItems) {
          if (item.type !== "user_input_request") continue;
          const runId =
            item.runId ?? (item.nodeId === null ? undefined : nodeRunById.get(item.nodeId));
          if (runId !== undefined)
            answeredRunByMessageId.set(`async-answer:${item.requestId}`, runId);
        }
      }
      const messagesByRun = Map.groupBy(laterMessages, (message) => message.runId);
      const dropped = new Set<RunId>();
      // Work an earlier run left open is that run's, unless the answering run continues it.
      if (input.runId !== undefined) {
        const runsById = new Map(all.runs.map((run) => [run.id, run]));
        const continued = new Set<RunId>();
        for (
          let ancestor = anchorRun.restartContinuationOfRunId;
          ancestor !== undefined && !continued.has(ancestor);
          ancestor = runsById.get(ancestor)?.restartContinuationOfRunId
        ) {
          continued.add(ancestor);
        }
        for (const run of all.runs) {
          if (run.ordinal < anchorRun.ordinal && !continued.has(run.id)) dropped.add(run.id);
        }
      }
      for (const run of laterRuns) {
        if (run.restartContinuationOfRunId !== undefined) {
          if (dropped.has(run.restartContinuationOfRunId)) dropped.add(run.id);
          continue;
        }
        const own = messagesByRun.get(run.id) ?? [];
        const sourceRunIdOf = (message: (typeof own)[number]) =>
          message.delegatedCompletion?.parentRunId ??
          message.notification?.sourceRunId ??
          answeredRunByMessageId.get(message.id);
        if (
          own.some((message) => {
            const source = sourceRunIdOf(message);
            return source !== undefined && !dropped.has(source);
          })
        )
          continue;
        // A steer into a background wake does not change whose work it reports.
        const starter = own.find((message) => message.id === run.userMessageId);
        if (starter && (starter.notification === undefined || sourceRunIdOf(starter) !== undefined))
          dropped.add(run.id);
      }
      const kept = (runId: RunId | null | undefined) => runId == null || !dropped.has(runId);
      const records = {
        ...all,
        runs: all.runs.filter((run) => kept(run.id)),
        // A held answer keeps the task open. A held notification does not.
        messages: [...all.messages, ...laterMessages].filter((message) => kept(message.runId)),
        subagents: all.subagents.filter((task) => kept(task.runId)),
        providerThreads: all.providerThreads.map((thread) => ({
          ...thread,
          pendingBackgroundTasks: thread.pendingBackgroundTasks?.filter((task) => kept(task.runId)),
        })),
      };
      const progress = delegatedTaskProgress(records);
      // A thread rolled back past all its work, with nothing left running, has no answer to wait for.
      if (
        progress.resultRun === undefined &&
        records.runs.every((run) => isTerminalRunStatus(run.status))
      ) {
        return { resultRun: latestRun(records), runs: records.runs };
      }
      if (progress.state !== "result_available" || progress.resultRun === undefined)
        return { resultRun: undefined, runs: records.runs };
      // The thread-wide check would count the runs left out above, so check the kept runs from
      // the result on, as that check does.
      const resultRun = progress.resultRun;
      if (
        resultRun.status === "cancelled" &&
        (yield* orchestrator
          .recoveredQuestionPending(input.threadId, resultRun, all.runtimeRequests)
          .pipe(Effect.mapError(loadError)))
      ) {
        Queue.offerUnsafe(runInterrupts, resultRun);
        return { resultRun: undefined, runs: records.runs };
      }
      const pending =
        dropped.size === 0
          ? yield* orchestrator
              .delegatedTaskResultPending(input.threadId)
              .pipe(Effect.mapError(loadError))
          : (yield* Effect.forEach(
              records.runs.filter((run) => run.id === resultRun.id || runRanAfter(run, resultRun)),
              orchestrator.restartContinuationPending,
            )).includes(true);
      return { resultRun: pending ? undefined : resultRun, runs: records.runs };
    });
    const evaluate = Effect.fn("orchestrationV2.threadManagement.evaluate")(function* (
      runs: ReadonlyArray<OrchestrationV2Run>,
    ) {
      const current = yield* outcome(runs);
      const delegated =
        current.settled && untilDelegatedWorkSettled
          ? yield* delegatedWorkResult(current.run)
          : undefined;
      if (!delegated) return { ...current, resultRun: undefined };
      return {
        ...current,
        settled: delegated.resultRun !== undefined,
        resultRun: delegated.resultRun,
      };
    });
    const settledResult = (current: Effect.Success<ReturnType<typeof evaluate>>) => ({
      threadId: input.threadId,
      run: current.run,
      timedOut: !current.settled,
      ...(current.resultRun === undefined ? {} : { resultRun: current.resultRun }),
    });
    const initial = yield* evaluate(runs);
    if (initial.settled) return settledResult(initial);

    // A declined continuation records no event, so its effect settling wakes
    // the wait too.
    const wait = Stream.merge(
      Stream.mergeAll(
        (
          [
            "run.updated",
            "thread.deleted",
            ...(untilDelegatedWorkSettled || followsAnswers
              ? (["runtime-request.updated"] as const)
              : []),
            ...(input.untilOutput === true ? (["run.output-submitted"] as const) : []),
            // What delegated work reads besides runs: tasks and their
            // deliveries, and a provider thread's background tasks.
            ...(untilDelegatedWorkSettled
              ? (["subagent.updated", "provider-thread.updated"] as const)
              : []),
          ] as const
        ).map((eventType) =>
          orchestrator.streamStoredEventsFrom({
            threadId: input.threadId,
            afterSequence,
            eventType,
          }),
        ),
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapError(loadError),
        Stream.filter(
          (stored) =>
            untilDelegatedWorkSettled ||
            stored.event.type !== "run.updated" ||
            stored.event.payload.id === targetRunId ||
            (followsAnswers && stored.event.payload.userMessageId.startsWith("async-answer:")) ||
            (input.runId === undefined && stored.event.payload.ordinal < selectedRun.ordinal) ||
            stored.event.payload.restartContinuationOfRunId !== undefined,
        ),
      ),
      Stream.merge(
        Stream.fromQueue(continuations).pipe(
          Stream.switchMap((run) => Stream.fromEffect(orchestrator.awaitRestartContinuation(run))),
        ),
        Stream.fromQueue(runInterrupts).pipe(
          Stream.switchMap((run) =>
            Stream.fromEffect(orchestrator.awaitRunInterrupt(input.threadId, run.id)),
          ),
        ),
      ),
    ).pipe(
      Stream.mapEffect(() => readRuns.pipe(Effect.flatMap(evaluate))),
      Stream.filter((current) => current.settled),
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(Math.max(1, input.timeoutMs))),
    );
    const waited = Option.flatten(yield* wait);
    if (Option.isSome(waited)) return settledResult(waited.value);
    // The run may have reached a terminal status while the timeout was
    // winning the race; the final projection read decides what actually
    // happened, so only a still-active run counts as timed out.
    return settledResult(yield* readRuns.pipe(Effect.flatMap(evaluate)));
  });

  const settleAfterRun: ThreadManagementServiceShape["settleAfterRun"] = Effect.fn(
    "orchestrationV2.threadManagement.settleAfterRun",
  )(function* (input) {
    // A turn that outlives this wait leaves its thread active.
    const { run } = yield* waitForThread({ ...input, timeoutMs: SETTLE_AFTER_RUN_WAIT_MS });
    if (run?.status !== "completed") return;
    yield* dispatch({
      type: "thread.settle",
      commandId: CommandId.make(`server:settle-after-run:${input.runId}`),
      threadId: input.threadId,
      expectedRunId: input.runId,
    });
  });

  const settleThread: ThreadManagementServiceShape["settleThread"] = Effect.fn(
    "orchestrationV2.threadManagement.settleThread",
  )(function* (input) {
    const shell = input.byOwnAgent ? yield* orchestrator.getThreadShell(input.threadId) : null;
    if (shell != null && shell.activeRunId !== null) {
      yield* settleAfterRun({
        projectId: shell.projectId,
        threadId: shell.id,
        runId: shell.activeRunId,
      }).pipe(Effect.ignoreCause({ log: true }), Effect.forkIn(layerScope));
      return { settlesWhenTurnEnds: true } as const;
    }
    const result = yield* dispatch({
      type: "thread.settle",
      commandId: input.commandId,
      threadId: input.threadId,
    });
    return { sequence: result.sequence };
  });

  const interruptThread: ThreadManagementServiceShape["interruptThread"] = (input) =>
    Effect.gen(function* () {
      const target = yield* getProjectThreadRecords(
        input,
        ["runs"],
        input.runId === undefined
          ? { runStatuses: ACTIVE_RUN_STATUSES }
          : input.followRestart === true
            ? { runIds: [input.runId] }
            : undefined,
      );
      const explicitRun =
        input.runId === undefined
          ? undefined
          : target.runs.find((candidate) => candidate.id === input.runId);
      if (input.runId !== undefined && explicitRun === undefined) {
        return yield* new ThreadManagementRunNotFoundError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      if (input.followRestart === true && explicitRun !== undefined) {
        const result = yield* orchestrator.interruptRunFollowingRestart({
          type: "run.interrupt",
          threadId: input.threadId,
          commandId: input.commandId,
          runId: explicitRun.id,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        });
        if (result.dispatch !== undefined) {
          return {
            type: "interrupt_requested",
            run: result.run,
            dispatch: result.dispatch,
          } as const;
        }
        if (!isTerminalRunStatus(result.run.status)) {
          return yield* new ThreadManagementThreadNotInterruptibleError({
            threadId: input.threadId,
            runId: result.run.id,
          });
        }
        return {
          type: "already_terminal",
          run: { ...result.run, status: result.run.status },
        } as const;
      }
      if (explicitRun !== undefined && isTerminalRunStatus(explicitRun.status)) {
        return {
          type: "already_terminal",
          run: explicitRun as OrchestrationV2Run & {
            readonly status: ThreadManagementTerminalRunStatus;
          },
        } as const;
      }
      const interruptibleRun = latestActiveRun(target);
      if (interruptibleRun === undefined) {
        if (input.runId === undefined) {
          return { type: "no_active_run" } as const;
        }
        return yield* new ThreadManagementThreadNotInterruptibleError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      if (input.runId !== undefined && interruptibleRun.id !== input.runId) {
        return yield* new ThreadManagementThreadNotInterruptibleError({
          threadId: input.threadId,
          runId: input.runId,
        });
      }
      const dispatch = yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: input.commandId,
        threadId: input.threadId,
        runId: interruptibleRun.id,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      });
      return { type: "interrupt_requested", run: interruptibleRun, dispatch } as const;
    });

  const listAppOwnedChildThreadIds = orchestrator.listAppOwnedChildThreadIds;

  const stopDelegatedTasks: ThreadManagementServiceShape["stopDelegatedTasks"] = (input) =>
    Effect.gen(function* () {
      const requestedAt = input.requestedAt ?? DateTime.formatIso(yield* DateTime.now);
      const children = yield* listAppOwnedChildThreadIds(input.threadId);
      const failures: Array<Orchestrator.OrchestratorV2Error> = [];
      for (const threadId of children) {
        yield* Effect.gen(function* () {
          // A delayed or retried walk must not reach a later delegation or an independent fork.
          const { thread } = yield* orchestrator.getThreadRecords(threadId, []);
          if (
            thread.deletedAt !== null ||
            !isAppOwnedChildOf(thread, input.threadId) ||
            DateTime.toEpochMillis(thread.createdAt) > Date.parse(requestedAt) ||
            (thread.takenOver != null && Date.parse(thread.takenOver.at) > Date.parse(requestedAt))
          )
            return;
          yield* dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`${input.commandId}:stop:${threadId}`),
            threadId,
            expectedParentThreadId: input.threadId,
            ancestorStopCommandId: input.commandId,
            stopDelegatedTasks: false,
            ...(input.reason === undefined ? {} : { reason: input.reason }),
          });
          yield* stopDelegatedTasks({ ...input, threadId, requestedAt });
        }).pipe(
          // The user can take it back at any moment, and then it goes on.
          Effect.catch((error) =>
            orchestrator
              .getThreadShell(threadId)
              .pipe(
                Effect.flatMap((shell) =>
                  shell !== null && isRunBy(shell.lineage, input.threadId)
                    ? Effect.fail(error)
                    : Effect.void,
                ),
              ),
          ),
          Effect.catch((error) =>
            Effect.logWarning("Unable to stop a delegated task", {
              parentThreadId: input.threadId,
              threadId,
              error,
            }).pipe(Effect.andThen(Effect.sync(() => failures.push(error)))),
          ),
        );
      }
      if (failures[0] !== undefined) return yield* Effect.fail(failures[0]);
    });

  const awaitBackgroundTasks: ThreadManagementServiceShape["awaitBackgroundTasks"] = Effect.fn(
    "ThreadManagementService.awaitBackgroundTasks",
  )(function* (input) {
    const unavailable = (cause?: unknown) =>
      new ThreadManagementBackgroundWaitError({
        threadId: input.threadId,
        reason: "unavailable",
        ...(cause === undefined ? {} : { cause }),
      });
    const records = yield* orchestrator
      .getThreadRecords(input.threadId, ["providerThreads"])
      .pipe(Effect.mapError(unavailable));
    const providerThread = records.providerThreads.find(
      (candidate) =>
        candidate.id === records.thread.activeProviderThreadId &&
        candidate.appThreadId === input.threadId,
    );
    if (records.thread.deletedAt !== null || providerThread?.providerSessionId == null) {
      return yield* unavailable();
    }
    const runtime = yield* sessions
      .get(providerThread.providerSessionId)
      .pipe(Effect.mapError(unavailable));
    if (Option.isNone(runtime)) {
      return yield* unavailable();
    }
    if (runtime.value.awaitBackgroundTasks === undefined) {
      return yield* new ThreadManagementBackgroundWaitError({
        threadId: input.threadId,
        reason: "unsupported",
      });
    }
    const { matched } = yield* runtime.value
      .awaitBackgroundTasks({
        providerThread,
        taskIds: input.taskIds,
        awaited: input.awaited,
        needsUserAction: input.awaited && input.needsUserAction === true,
      })
      .pipe(
        Effect.timeout("15 seconds"),
        Effect.mapError(
          (cause) =>
            new ThreadManagementBackgroundWaitError({
              threadId: input.threadId,
              reason: "failed",
              cause,
            }),
        ),
      );
    if (input.awaited && matched.length === 0) {
      return yield* new ThreadManagementBackgroundWaitError({
        threadId: input.threadId,
        reason: "unmatched",
      });
    }
    const matchedIds = new Set(matched);
    return { matched, unmatched: input.taskIds.filter((taskId) => !matchedIds.has(taskId)) };
  });

  return ThreadManagementService.of({
    ensureLegacyTranscript,
    dispatch,
    getCommandResult: orchestrator.getCommandResult,
    getTimelinePage: (threadId, options) =>
      ensureProjectionTranscript(threadId).pipe(
        Effect.andThen(orchestrator.getTimelinePage(threadId, options)),
      ),
    getRunCount: (threadId) =>
      ensureProjectionTranscript(threadId).pipe(Effect.andThen(orchestrator.getRunCount(threadId))),
    getMessageCount: (threadId) =>
      ensureProjectionTranscript(threadId).pipe(
        Effect.andThen(orchestrator.getMessageCount(threadId)),
      ),
    getTurnItem: (input) =>
      ensureProjectionTranscript(input.threadId).pipe(
        Effect.andThen(orchestrator.getTurnItem(input)),
        Effect.map((item) => ({ item: item === null ? null : projectTurnItemForDetail(item) })),
      ),
    hasUnreadSteer: orchestrator.hasUnreadSteer,
    awaitActiveSteerDelivery: orchestrator.awaitActiveSteerDelivery,
    getThreadRecords: (threadId, fields, filter) =>
      ensureProjectionTranscript(threadId).pipe(
        Effect.andThen(orchestrator.getThreadRecords(threadId, fields, filter)),
      ),
    getThreadProjection,
    getCheckpointContext,
    getThreadSnapshot,
    getThreadSnapshotWindow,
    getProjectThreadRecords,
    getProjectThread,
    getShellSnapshot: orchestrator.getShellSnapshot,
    listActiveShellIndex: orchestrator.listActiveShellIndex,
    listActiveSubagentThreadIds: orchestrator.listActiveSubagentThreadIds,
    listOlderSettledThreads: orchestrator.listOlderSettledThreads,
    readShellSnapshot: orchestrator.readShellSnapshot,
    findAppOwnedTaskThreadId: (taskId) => orchestrator.findAppOwnedTaskThreadId(taskId),
    getThreadShell: orchestrator.getThreadShell,
    listProjectThreads,
    sendToThread,
    askCaptainUser,
    setCaptainStatus,
    submitRunOutput,
    steerQueuedRun,
    waitForThread,
    settleAfterRun,
    settleThread,
    interruptThread,
    listAppOwnedChildThreadIds,
    stopDelegatedTasks,
    awaitBackgroundTasks,
    stopWorkflow: (input) =>
      stopWorkflow(input).pipe(
        Effect.provideService(Orchestrator.OrchestratorV2, orchestrator),
        Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, sessions),
      ),
    getThreadEventSequence: orchestrator.getThreadEventSequence,
    recoverDelegatedTask: orchestrator.recoverDelegatedTask,
    wasStoppedByParent: orchestrator.wasStoppedByParent,
    recoveredQuestionPending: orchestrator.recoveredQuestionPending,
    delegatedTaskResultPending: orchestrator.delegatedTaskResultPending,
    streamStoredEvents: orchestrator.streamStoredEvents,
    streamStoredEventsFrom: orchestrator.streamStoredEventsFrom,
    streamDomainEvents: orchestrator.streamDomainEvents,
  });
});

const legacyV1ThreadImporterNoopLayer = Layer.succeed(
  LegacyV1ThreadImporter.LegacyV1ThreadImporter,
  LegacyV1ThreadImporter.LegacyV1ThreadImporter.of({
    pendingThreadCount: Effect.succeed(0),
    reconcileShells: Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
    ensureTranscript: () => Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
    importPendingTranscripts: Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
  }),
);

export const layer = Layer.effect(ThreadManagementService, make).pipe(
  Layer.provide(legacyV1ThreadImporterNoopLayer),
  Layer.provide(worktreeRestoreTest),
);
export const layerWithLegacyImporter = Layer.effect(ThreadManagementService, make);
