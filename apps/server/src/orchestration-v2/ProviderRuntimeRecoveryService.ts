import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  CommandId,
  isProviderNativeSubagentThread,
  type OrchestrationV2DomainEvent,
  type RunAttemptId,
  type ProviderThreadId,
  type OrchestrationV2RestartCancelledBackgroundWork,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2Subagent,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as SqlClient from "effect/sql/SqlClient";
import { adoptStepTurn } from "../workflows/WorkflowStore.ts";
import { wasStoppedByAncestor } from "./DelegatedStop.ts";
import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { restartContinuationRun } from "./RestartContinuation.ts";
import { isBufferedProviderNotification, isDelegatedResultItem } from "./NotificationMailbox.ts";
import {
  awaitingProviderThreadId,
  isAwaitedWork,
  neverStarted,
  restartContinuationBlockReason,
  latestStartedRun,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  mergeRestartCancelledBackgroundWork,
} from "./RestartBackgroundNote.ts";

export class ProviderRuntimeRecoveryError extends Schema.TaggedError<ProviderRuntimeRecoveryError>()(
  "ProviderRuntimeRecoveryError",
  {
    operation: Schema.Literals(["read-projections", "reconcile", "drain-outbox"]),
    threadId: Schema.optional(ThreadId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Provider runtime recovery failed during ${this.operation}.`;
  }
}

const MAX_RESENDS = 3;
// A prompt from a previous session must stay held after a normal quit.
const MAX_USER_RESEND_AGE_MS = 5 * 60 * 1_000;

export interface ProviderRuntimeRecoverySummary {
  readonly terminalizedRuns: number;
  readonly stoppedSessions: number;
  readonly closedRequests: number;
  readonly retiredEffects: number;
  readonly requeuedEffects: number;
}

export interface ProviderRuntimeReconciliationSummary {
  readonly terminalizedRuns: number;
  readonly stoppedSessions: number;
  readonly closedRequests: number;
  readonly retiredEffects: number;
  readonly requeuedEffects: number;
}

export class ProviderRuntimeRecoveryService extends Context.Service<
  ProviderRuntimeRecoveryService,
  {
    readonly reconcile: (
      trigger: "startup" | "shutdown",
    ) => Effect.Effect<ProviderRuntimeReconciliationSummary, ProviderRuntimeRecoveryError>;
    readonly prepareForShutdown: Effect.Effect<void, ProviderRuntimeRecoveryError>;
    readonly recover: Effect.Effect<ProviderRuntimeRecoverySummary, ProviderRuntimeRecoveryError>;
  }
>()("t3/orchestration-v2/ProviderRuntimeRecoveryService") {}

function nonterminalRuns(projection: ProjectionStore.ProjectionRuntimeRecoveryState) {
  return projection.runs.filter((run) => {
    const status: string = run.status;
    return (
      status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting"
    );
  });
}

/** A new worktree is left out: its message must wait for the worktree, so its setup is retried. */
function preparesExistingWorkspace(run: OrchestrationV2ThreadProjection["runs"][number]): boolean {
  return (
    run.status === "preparing" &&
    (run.workspacePreparation?.type === "root" ||
      run.workspacePreparation?.type === "existing_worktree")
  );
}

function isBackgroundCapableTurnItemType(type: string): boolean {
  return type === "command_execution" || type === "dynamic_tool" || type === "subagent";
}

function isNonterminalTurnItemStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function isNonterminalSubagentStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function isNonterminalNodeStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

/** App-owned children have their own recovered runs; the child reports its outcome. */
function isAppOwnedDelegation(task: {
  readonly origin: OrchestrationV2Subagent["origin"];
  readonly childThreadId: ThreadId | null;
}): boolean {
  return task.origin === "app_owned" && task.childThreadId !== null;
}

function isAppOwnedDelegationItem(
  item: OrchestrationV2ThreadProjection["turnItems"][number],
): boolean {
  return item.type === "subagent" && isAppOwnedDelegation(item);
}

function providerThreadHasPendingBackgroundTasks(
  providerThread: OrchestrationV2ThreadProjection["providerThreads"][number],
): boolean {
  return (providerThread.pendingBackgroundTasks?.length ?? 0) > 0;
}

/**
 * Resolve providerInstanceId for a stale background-capable turn item whose
 * run is missing/null (or not found). Prefer an existing run, then a subagent
 * item's own instance id, then the item's provider thread, then a last-resort
 * first provider thread, then the thread's selected provider.
 */
function resolveStaleBackgroundItemProviderInstanceId(
  item: OrchestrationV2ThreadProjection["turnItems"][number],
  projection: ProjectionStore.ProjectionRuntimeRecoveryState,
): OrchestrationV2ThreadProjection["thread"]["providerInstanceId"] {
  if (item.runId !== null) {
    const run = projection.runs.find((candidate) => candidate.id === item.runId);
    if (run !== undefined) {
      return run.providerInstanceId;
    }
  }
  if (item.type === "subagent") {
    return item.providerInstanceId;
  }
  if (item.providerThreadId !== null && item.providerThreadId !== undefined) {
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === item.providerThreadId,
    );
    if (providerThread !== undefined) {
      return providerThread.providerInstanceId;
    }
  }
  return projection.providerThreads[0]?.providerInstanceId ?? projection.thread.providerInstanceId;
}

/**
 * Provider threads with background work reconciliation would cancel and
 * record for their next turn.
 */
function providerThreadsWithOpenBackgroundWork(
  projection: ProjectionStore.ProjectionRuntimeRecoveryState,
): ReadonlySet<ProviderThreadId> {
  const ids = new Set<ProviderThreadId>();
  for (const item of projection.turnItems ?? []) {
    if (
      !isBackgroundCapableTurnItemType(item.type) ||
      !isNonterminalTurnItemStatus(item.status) ||
      isAppOwnedDelegationItem(item)
    )
      continue;
    const work = cancelledTurnItemWork(item);
    const providerThreadId = awaitingProviderThreadId(item, projection.runs);
    if (work !== undefined && isAwaitedWork(work) && providerThreadId != null)
      ids.add(providerThreadId);
  }
  for (const thread of projection.providerThreads ?? []) {
    if (
      thread.ownerNodeId === null &&
      thread.pendingBackgroundTasks?.some((task) => isAwaitedWork(cancelledRosterTaskWork(task)))
    )
      ids.add(thread.id);
  }
  return ids;
}

const cancelledItem = (
  item: OrchestrationV2ThreadProjection["turnItems"][number],
  now: DateTime.Utc,
): OrchestrationV2ThreadProjection["turnItems"][number] =>
  item.type === "secret_request" && item.secretStatus === "pending"
    ? { ...item, status: "cancelled", secretStatus: "cancelled", completedAt: now, updatedAt: now }
    : { ...item, status: "cancelled", completedAt: now, updatedAt: now };

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  type RecoverySession = ProjectionStore.ProjectionRuntimeRecoveryState["providerSessions"][number];
  /**
   * A session shared by several threads (one Codex app server) is stopped by the
   * first thread recovery reaches. It was live when the server went down, so a
   * later thread still decides its wake as if it were.
   */
  const sessionsLiveAtStart = (
    projection: ProjectionStore.ProjectionRuntimeRecoveryState,
    stoppedThisPass: ReadonlyMap<string, RecoverySession>,
  ) => {
    const sessions = new Map(projection.providerSessions.map((session) => [session.id, session]));
    for (const providerThread of projection.providerThreads) {
      const stopped =
        providerThread.providerSessionId === null
          ? undefined
          : stoppedThisPass.get(providerThread.providerSessionId);
      if (stopped !== undefined) sessions.set(stopped.id, stopped);
    }
    return [...sessions.values()];
  };

  /**
   * A run is marked running before its provider accepts the prompt, so only a provider turn of
   * one of its attempts proves the prompt arrived. Recovery treats the others as never started.
   */
  const rewindUnacceptedRuns = Effect.fn("ProviderRuntimeRecoveryService.rewindUnacceptedRuns")(
    function* (projection: ProjectionStore.ProjectionRuntimeRecoveryState) {
      const runIdByAttempt = new Map(
        projection.runs.flatMap((run) =>
          run.usageLimitContinuationOfRunId === undefined &&
          (run.status === "running" || (run.status === "starting" && run.startedAt !== null)) &&
          run.activeAttemptId != null
            ? [[run.activeAttemptId, run.id] as const]
            : [],
        ),
      );
      if (runIdByAttempt.size === 0) return projection;
      const unaccepted = new Set(runIdByAttempt.values());
      const accept = (turns: ReadonlyArray<{ readonly runAttemptId: RunAttemptId | null }>) => {
        for (const turn of turns) {
          const runId =
            turn.runAttemptId === null ? undefined : runIdByAttempt.get(turn.runAttemptId);
          if (runId !== undefined) unaccepted.delete(runId);
        }
      };
      accept(projection.providerTurns);
      if (unaccepted.size === 0) return projection;
      for (const attempt of projection.attempts) {
        if (unaccepted.has(attempt.runId)) runIdByAttempt.set(attempt.id, attempt.runId);
      }
      // The recovery projection omits ended provider turns, such as one a steer replaced.
      accept(
        (yield* projections
          .getThreadRecords(projection.thread.id, ["providerTurns"], {
            providerTurnAttemptIds: [...runIdByAttempt].flatMap(([attemptId, runId]) =>
              unaccepted.has(runId) ? [attemptId] : [],
            ),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderRuntimeRecoveryError({
                  operation: "read-projections",
                  threadId: projection.thread.id,
                  cause,
                }),
            ),
          )).providerTurns,
      );
      return {
        ...projection,
        runs: projection.runs.map((run) =>
          unaccepted.has(run.id) ? { ...run, status: "starting" as const, startedAt: null } : run,
        ),
      };
    },
  );

  const reconcileProjection = Effect.fn("ProviderRuntimeRecoveryService.reconcileProjection")(
    function* (
      stored: ProjectionStore.ProjectionRuntimeRecoveryState,
      trigger: "startup" | "shutdown",
      continueAfterRestart: boolean,
      workflowsEnabled: boolean,
      stoppedThisPass: ReadonlyMap<string, RecoverySession> = new Map(),
    ) {
      const now = yield* DateTime.now;
      const projection = yield* rewindUnacceptedRuns(stored);
      let runs = [] as Array<OrchestrationV2ThreadProjection["runs"][number]>;
      for (const run of nonterminalRuns(projection)) {
        if (run.status === "waiting") {
          const checkpointEffects = yield* outbox
            .listByCommandId(CommandId.make(`command:effect:checkpoint.capture:${run.id}`))
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderRuntimeRecoveryError({
                    operation: "reconcile",
                    threadId: projection.thread.id,
                    cause,
                  }),
              ),
            );
          const hasReplayableCheckpoint = checkpointEffects.some(
            (effect) =>
              effect.request.type === "checkpoint.capture" &&
              effect.request.runId === run.id &&
              (effect.status === "pending" || effect.status === "running"),
          );
          if (hasReplayableCheckpoint) continue;
        }
        runs.push(run);
      }
      const pendingRequests = projection.runtimeRequests.filter(
        (request) => request.status === "pending",
      );
      const questionItems = new Map(
        (projection.turnItems ?? []).flatMap((item) =>
          item.type === "user_input_request" ? [[item.requestId, item] as const] : [],
        ),
      );
      // A lost callback can only fall back to chat if none of its fields is secret.
      // This includes mixed and legacy questions already marked as message-mode.
      const canReplyInChat = (request: (typeof pendingRequests)[number]) => {
        const item = questionItems.get(request.id);
        return (
          item?.nodeId === request.nodeId && !item.questions.some((question) => question.isSecret)
        );
      };
      const questions = pendingRequests.filter((request) => {
        const item = questionItems.get(request.id);
        return (
          request.kind === "user_input" &&
          request.responseCapability.type === "live" &&
          canReplyInChat(request) &&
          item !== undefined &&
          item.questions.length > 0 &&
          item.questions.every((question) => question.question.trim().length > 0) &&
          !isProviderNativeSubagentThread(projection.thread)
        );
      });
      const recoveredRequestIds = new Set(questions.map((request) => request.id));
      // An orphaned message-mode question has no card to answer or dismiss.
      const messageRequests = pendingRequests.filter(
        (request) =>
          recoveredRequestIds.has(request.id) ||
          (request.responseCapability.type === "message" &&
            (request.kind !== "user_input" || canReplyInChat(request))),
      );
      const messageRequestIds = new Set(messageRequests.map((request) => request.id));
      const messageRequestNodeIds = new Set(messageRequests.map((request) => request.nodeId));
      const requests = pendingRequests.filter((request) => !messageRequestIds.has(request.id));
      // Delegated task rows, items and nodes stay open: the child settles them.
      const delegatedTaskNodeIds = new Set([
        ...(projection.subagents ?? []).filter(isAppOwnedDelegation).map((task) => task.id),
        ...(projection.turnItems ?? []).flatMap((item) =>
          item.type === "subagent" && isAppOwnedDelegation(item) ? [item.subagentId] : [],
        ),
      ]);
      const detail = `Cancelled because the server ${trigger === "startup" ? "restarted" : "shut down"} before the provider work completed.`;
      const commandId = CommandId.make(
        `command:runtime-reconcile:${trigger}:${projection.thread.id}:${DateTime.formatIso(now)}`,
      );
      const allocateEventId = () =>
        ids.allocate.event({ threadId: projection.thread.id, commandId }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "reconcile",
                threadId: projection.thread.id,
                cause,
              }),
          ),
        );
      const events: Array<OrchestrationV2DomainEvent> = [];
      // Background work that outlived its settled turn. The provider transcript
      // cannot record its death, so the next provider turn is told instead.
      // Shutdown records it too: a graceful restart cancels it there first.
      // Keyed by the provider thread that lost the work: only its turns are told.
      const cancelledBackgroundWork = new Map<
        ProviderThreadId,
        Array<OrchestrationV2RestartCancelledBackgroundWork>
      >();
      const cancelledBackgroundNativeIds = new Set<string>();
      const recordCancelledBackgroundWork = (
        providerThreadId: ProviderThreadId | null | undefined,
        work: OrchestrationV2RestartCancelledBackgroundWork,
      ) => {
        if (providerThreadId == null) return;
        const existing = cancelledBackgroundWork.get(providerThreadId);
        if (existing === undefined) cancelledBackgroundWork.set(providerThreadId, [work]);
        else existing.push(work);
      };
      const recordCancelledBackgroundItem = (
        item: OrchestrationV2ThreadProjection["turnItems"][number],
      ) => {
        if (!isBackgroundCapableTurnItemType(item.type)) return;
        const awaitingId = awaitingProviderThreadId(item, projection.runs);
        const ownProviderThread =
          item.providerThreadId === awaitingId
            ? undefined
            : (projection.providerThreads ?? []).find(
                (candidate) => candidate.id === item.providerThreadId,
              );
        const work = cancelledTurnItemWork(
          item,
          ownProviderThread?.nativeThreadRef?.nativeId ?? undefined,
        );
        if (work === undefined) return;
        recordCancelledBackgroundWork(awaitingId, work);
        if (item.nativeItemRef?.nativeId != null) {
          cancelledBackgroundNativeIds.add(item.nativeItemRef.nativeId);
        }
      };
      const unstartedRuns = runs.filter(
        (run) =>
          (run.status === "starting" || preparesExistingWorkspace(run)) &&
          neverStarted(run) &&
          run.usageLimitContinuationOfRunId === undefined &&
          !projection.providerTurns.some((turn) => turn.runAttemptId === run.activeAttemptId) &&
          !projection.runtimeRequests.some(
            (request) =>
              request.status === "pending" &&
              projection.nodes.some((node) => node.id === request.nodeId && node.runId === run.id),
          ),
      );
      const queuedRuns = projection.runs.filter((run) => run.status === "queued");
      const pendingRuns = [...unstartedRuns, ...queuedRuns];
      const queuedMessages =
        pendingRuns.length === 0
          ? []
          : (yield* projections
              .getThreadRecords(projection.thread.id, ["messages"], {
                messageIds: pendingRuns.map((run) => run.userMessageId),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderRuntimeRecoveryError({
                      operation: "read-projections",
                      threadId: projection.thread.id,
                      cause,
                    }),
                ),
              )).messages;
      const bufferedMessageIds = new Set(
        queuedMessages.filter(isBufferedProviderNotification).map((message) => message.id),
      );
      // Agent launches in a user's own thread are reviewable. A delegated task reports to its parent.
      const preparingMessageIds = new Set(
        unstartedRuns.flatMap((run) => (run.status === "preparing" ? [run.userMessageId] : [])),
      );
      const retryableMessageIds = new Set(
        queuedMessages
          .filter(
            (message) =>
              // Server-authored usage-limit resumes have their own recovery path, including older untagged runs.
              !(message.creationSource === "server" && message.id.startsWith("limit-resume:")) &&
              (message.createdBy === "user" ||
                (message.createdBy === "agent" &&
                  preparingMessageIds.has(message.id) &&
                  projection.thread.workflowRun == null &&
                  projection.thread.lineage.relationshipToParent !== "subagent")) &&
              message.scheduledTaskId === undefined &&
              message.notification === undefined &&
              message.delegatedCompletion === undefined,
          )
          .map((message) => message.id),
      );
      const systemMessageIds = new Set(
        queuedMessages
          .filter(
            (message) =>
              message.createdBy === "system" &&
              message.creationSource === "server" &&
              message.scheduledTaskId === undefined,
          )
          .map((message) => message.id),
      );
      const resendCandidates = continueAfterRestart
        ? unstartedRuns.filter((run) => {
            if (run.status === "preparing") return false;
            if (retryableMessageIds.has(run.userMessageId)) {
              // Only the first send, before even a speculative start that recovery rewound.
              return (
                run.ordinal === 1 &&
                stored.runs.length === 1 &&
                stored.runs[0]?.status === "starting" &&
                stored.runs[0].startedAt === null &&
                run.queueHeld !== true &&
                pendingRequests.length === 0
              );
            }
            // A system prompt must still belong to a running workflow step when reclaimed below.
            return queuedMessages.some(
              (message) =>
                message.id === run.userMessageId &&
                message.notification === undefined &&
                message.delegatedCompletion === undefined &&
                (message.scheduledTaskId !== undefined ||
                  message.creationSource === "mcp" ||
                  (workflowsEnabled && systemMessageIds.has(message.id))),
            );
          })
        : [];
      const resentRuns: Array<OrchestrationV2ThreadProjection["runs"][number]> = [];
      const resends: Array<EffectOutbox.PendingOrchestrationEffectV2> = [];
      for (const run of resendCandidates) {
        if (restartContinuationBlockReason(projection, run, now, false)) continue;
        const stopRequested = yield* Effect.gen(function* () {
          const { turnItems } = yield* projections.getThreadRecords(
            projection.thread.id,
            ["turnItems"],
            {
              turnItemRunIds: [run.id],
              turnItemTypes: ["run_interrupt_request"],
              turnItemStatuses: ["completed"],
            },
          );
          if (turnItems.length > 0) return true;
          return yield* wasStoppedByAncestor(
            projections,
            outbox,
            projection.thread,
            run.requestedAt,
            run.id,
          );
        }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "read-projections",
                threadId: projection.thread.id,
                cause,
              }),
          ),
        );
        if (stopRequested) continue;
        const resendCommandId = CommandId.make(`command:restart-resend:${run.id}`);
        const earlierResends = yield* outbox.listByCommandId(resendCommandId).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "reconcile",
                threadId: projection.thread.id,
                cause,
              }),
          ),
        );
        // Shutdown leaves an unclaimed resend after the worker stops. A crash or stale quit needs review.
        if (
          trigger === "startup" &&
          retryableMessageIds.has(run.userMessageId) &&
          !earlierResends.some(
            (effect) =>
              effect.status === "pending" &&
              effect.attemptCount === 0 &&
              Date.parse(effect.createdAt) <= DateTime.toEpochMillis(now) &&
              DateTime.toEpochMillis(now) - Date.parse(effect.createdAt) <= MAX_USER_RESEND_AGE_MS,
          )
        )
          continue;
        // A prompt whose start keeps crashing the server would otherwise be sent forever.
        if (earlierResends.filter((effect) => effect.attemptCount > 0).length >= MAX_RESENDS) {
          yield* Effect.logWarning("Not resending a prompt that restarts cut too many times", {
            threadId: projection.thread.id,
            runId: run.id,
          });
          continue;
        }
        if (
          systemMessageIds.has(run.userMessageId) &&
          !(yield* adoptStepTurn({
            messageId: run.userMessageId,
            threadId: projection.thread.id,
            turnId: run.id,
          }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.mapError(
              (cause) =>
                new ProviderRuntimeRecoveryError({
                  operation: "reconcile",
                  threadId: projection.thread.id,
                  cause,
                }),
            ),
          ))
        )
          continue;
        resentRuns.push(run);
        resends.push({
          id: `effect:restart-resend:${run.id}:${commandId}`,
          commandId: resendCommandId,
          threadId: projection.thread.id,
          request: EffectOutbox.providerStartRequest(projection.thread, run),
        });
      }
      for (const run of resentRuns) {
        events.push({
          id: yield* allocateEventId(),
          type: "run.updated",
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: run,
        });
      }
      const retryableRuns = unstartedRuns.filter(
        (run) => retryableMessageIds.has(run.userMessageId) && !resentRuns.includes(run),
      );
      const keptRuns = [...retryableRuns, ...resentRuns];
      for (const run of keptRuns) {
        for (const attempt of projection.attempts.filter(
          (candidate) => candidate.id === run.activeAttemptId && candidate.status === "running",
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "run-attempt.updated",
            threadId: projection.thread.id,
            runId: run.id,
            nodeId: attempt.rootNodeId,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...attempt, status: "pending", startedAt: null },
          });
        }
        for (const node of projection.nodes.filter(
          (candidate) => candidate.id === run.rootNodeId && candidate.status === "running",
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "node.updated",
            threadId: projection.thread.id,
            runId: run.id,
            nodeId: node.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...node, status: "pending", startedAt: null },
          });
        }
      }
      for (const run of retryableRuns) {
        const workspace = run.workspacePreparation;
        if (run.status !== "preparing" || workspace === undefined) continue;
        const worktreePath = workspace.type === "existing_worktree" ? workspace.worktreePath : null;
        if (projection.thread.worktreePath === worktreePath) continue;
        // A launch into an existing empty thread binds its workspace only while preparing.
        events.push({
          id: yield* allocateEventId(),
          type: "thread.metadata-updated",
          threadId: projection.thread.id,
          occurredAt: now,
          payload: {
            ...projection.thread,
            worktreePath,
            branch: workspace.branch ?? null,
            updatedAt: now,
          },
        });
      }
      const retryableItems =
        retryableRuns.length === 0
          ? []
          : (yield* projections
              .getThreadRecords(projection.thread.id, ["turnItems"], {
                turnItemTypes: ["user_message"],
                turnItemRunIds: retryableRuns.map((run) => run.id),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderRuntimeRecoveryError({
                      operation: "read-projections",
                      threadId: projection.thread.id,
                      cause,
                    }),
                ),
              )).turnItems;
      for (const item of retryableItems) {
        if (item.type !== "user_message" || !retryableMessageIds.has(item.messageId)) continue;
        events.push({
          id: yield* allocateEventId(),
          type: "turn-item.updated",
          threadId: projection.thread.id,
          ...(item.runId === null ? {} : { runId: item.runId }),
          occurredAt: now,
          payload: {
            ...item,
            inputIntent: "queued_turn",
            status: "pending",
            startedAt: null,
            completedAt: null,
            updatedAt: now,
          },
        });
      }
      runs = runs.filter((run) => !keptRuns.some((kept) => kept.id === run.id));
      const heldRuns = [
        ...retryableRuns,
        ...queuedRunsInDeliveryOrder({ runs: queuedRuns, messages: queuedMessages }),
      ];
      for (const [index, run] of heldRuns.entries()) {
        if (bufferedMessageIds.has(run.userMessageId)) {
          runs.push(run);
          continue;
        }
        if (run.queueHeld === true && retryableRuns.length === 0) continue;
        events.push({
          id: yield* allocateEventId(),
          type: "run.updated",
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: {
            ...run,
            status: "queued",
            queueHeld: true,
            ...(retryableRuns.length === 0 ? {} : { queuePosition: index + 1 }),
          },
        });
      }
      const unsentResumeRunIds = runs.flatMap((run) =>
        run.startedAt === null && run.usageLimitContinuationOfRunId !== undefined ? [run.id] : [],
      );
      const limitRecovery = projection.thread.limitRecovery;
      // The unsent resume spent the worker's request id, so a fresh one lets it send again. An
      // untagged resume from an older server stays cancelled: its copy couldn't be hidden.
      if (limitRecovery?.autoResume === true && unsentResumeRunIds.length > 0) {
        events.push({
          id: yield* allocateEventId(),
          type: "thread.metadata-updated",
          threadId: projection.thread.id,
          occurredAt: now,
          payload: {
            ...projection.thread,
            limitRecovery: { ...limitRecovery, requestId: commandId },
            updatedAt: now,
          },
        });
      }
      // The worker sends the auto-resume again, so the unsent copy leaves the transcript the way
      // cancelled queued input does.
      const unsentResumePrompts =
        unsentResumeRunIds.length === 0
          ? []
          : (yield* projections
              .getThreadRecords(projection.thread.id, ["turnItems"], {
                turnItemTypes: ["user_message"],
                turnItemRunIds: unsentResumeRunIds,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderRuntimeRecoveryError({
                      operation: "read-projections",
                      threadId: projection.thread.id,
                      cause,
                    }),
                ),
              )).turnItems;
      const unsentResumePromptIds = new Set(unsentResumePrompts.map((item) => item.id));
      for (const item of unsentResumePrompts) {
        if (item.type !== "user_message") continue;
        const active =
          item.status === "pending" || item.status === "running" || item.status === "waiting";
        events.push({
          id: yield* allocateEventId(),
          type: "turn-item.updated",
          threadId: projection.thread.id,
          ...(item.runId === null ? {} : { runId: item.runId }),
          occurredAt: now,
          payload: {
            ...item,
            ...(active ? { status: "cancelled", completedAt: now } : {}),
            inputIntent: "queued_turn",
            updatedAt: now,
          },
        });
      }
      for (const question of questions) {
        events.push({
          id: yield* allocateEventId(),
          type: "runtime-request.updated",
          threadId: projection.thread.id,
          nodeId: question.nodeId,
          occurredAt: now,
          payload: { ...question, responseCapability: { type: "message" } },
        });
      }
      const cutRunIds = new Set(runs.map((run) => run.id));
      for (const request of requests) {
        events.push({
          id: yield* allocateEventId(),
          type: "runtime-request.updated",
          threadId: projection.thread.id,
          nodeId: request.nodeId,
          occurredAt: now,
          payload: {
            ...request,
            status: trigger === "startup" ? "expired" : "cancelled",
            responseCapability: {
              type: "not_resumable",
              reason: `The server ${trigger === "startup" ? "restarted" : "shut down"} before this runtime request was resolved.`,
            },
            resolvedAt: now,
          },
        });
        // A run this pass cuts ends its own cards below. A background subagent's belong to no run.
        const node = projection.nodes.find((candidate) => candidate.id === request.nodeId);
        if (
          node !== undefined &&
          !messageRequestNodeIds.has(node.id) &&
          (node.runId === null || !cutRunIds.has(node.runId))
        ) {
          events.push({
            id: yield* allocateEventId(),
            type: "node.updated",
            threadId: projection.thread.id,
            ...(node.runId === null ? {} : { runId: node.runId }),
            nodeId: node.id,
            occurredAt: now,
            payload: { ...node, status: "cancelled", completedAt: now },
          });
        }
        const card = projection.turnItems?.find(
          (item) =>
            (item.type === "approval_request" || item.type === "user_input_request") &&
            item.requestId === request.id,
        );
        if (card !== undefined && (card.runId === null || !cutRunIds.has(card.runId))) {
          events.push({
            id: yield* allocateEventId(),
            type: "turn-item.updated",
            threadId: projection.thread.id,
            ...(card.runId === null ? {} : { runId: card.runId }),
            ...(card.nodeId === null ? {} : { nodeId: card.nodeId }),
            occurredAt: now,
            payload: cancelledItem(card, now),
          });
        }
      }
      for (const run of runs) {
        // A cancelled run is skipped by the next send. Keep an unbound worktree setup
        // retryable like Stop does, or that send would start in the project checkout.
        const status =
          run.status === "preparing" &&
          run.workspacePreparation?.type === "worktree" &&
          projection.thread.worktreePath === null
            ? "interrupted"
            : "cancelled";
        events.push({
          id: yield* allocateEventId(),
          type: "run.updated",
          threadId: projection.thread.id,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: now,
          payload: { ...run, status, queuePosition: null, completedAt: now },
        });
        for (const attempt of projection.attempts.filter(
          (candidate) =>
            candidate.runId === run.id &&
            (candidate.status === "pending" || candidate.status === "running"),
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "run-attempt.updated",
            threadId: projection.thread.id,
            runId: run.id,
            nodeId: attempt.rootNodeId,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...attempt, status, completedAt: now },
          });
        }
        for (const node of projection.nodes.filter(
          (candidate) =>
            candidate.runId === run.id &&
            !messageRequestNodeIds.has(candidate.id) &&
            !delegatedTaskNodeIds.has(candidate.id) &&
            (candidate.status === "pending" ||
              candidate.status === "running" ||
              candidate.status === "waiting"),
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "node.updated",
            threadId: projection.thread.id,
            runId: run.id,
            nodeId: node.id,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...node, status, completedAt: now },
          });
        }
        for (const subagent of projection.subagents.filter(
          (candidate) =>
            candidate.runId === run.id &&
            !isAppOwnedDelegation(candidate) &&
            (candidate.status === "pending" ||
              candidate.status === "running" ||
              candidate.status === "waiting"),
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "subagent.updated",
            threadId: projection.thread.id,
            runId: run.id,
            nodeId: subagent.id,
            driver: subagent.driver,
            providerInstanceId: subagent.providerInstanceId,
            occurredAt: now,
            payload: { ...subagent, status: "cancelled", completedAt: now, updatedAt: now },
          });
        }
        for (const providerTurn of projection.providerTurns.filter(
          (candidate) =>
            candidate.runAttemptId !== null &&
            projection.attempts.some(
              (attempt) => attempt.id === candidate.runAttemptId && attempt.runId === run.id,
            ) &&
            (candidate.status === "pending" || candidate.status === "running"),
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "provider-turn.updated",
            threadId: projection.thread.id,
            runId: run.id,
            nodeId: providerTurn.nodeId,
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...providerTurn, status: "cancelled", completedAt: now },
          });
        }
        for (const message of projection.messages.filter(
          (candidate) => candidate.runId === run.id && candidate.streaming,
        )) {
          events.push({
            id: yield* allocateEventId(),
            type: "message.updated",
            threadId: projection.thread.id,
            runId: run.id,
            ...(message.nodeId === null ? {} : { nodeId: message.nodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: { ...message, streaming: false, updatedAt: now },
          });
        }
        for (const item of projection.turnItems.filter(
          (candidate) =>
            candidate.runId === run.id &&
            !unsentResumePromptIds.has(candidate.id) &&
            (candidate.nodeId === null || !messageRequestNodeIds.has(candidate.nodeId)) &&
            !isAppOwnedDelegationItem(candidate) &&
            // A pending result is the sole receipt that its parent still needs it.
            !(candidate.status === "pending" && isDelegatedResultItem(candidate)) &&
            (candidate.status === "pending" ||
              candidate.status === "running" ||
              candidate.status === "waiting"),
        )) {
          // A waiting run's provider turn already settled; its open items are
          // background work. A running run's items die with its turn.
          if (
            run.status === "waiting" ||
            (item.type === "subagent" && item.origin === "provider_native")
          )
            recordCancelledBackgroundItem(item);
          events.push({
            id: yield* allocateEventId(),
            type: "turn-item.updated",
            threadId: projection.thread.id,
            runId: run.id,
            ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload:
              status === "interrupted" && item.type === "command_execution"
                ? {
                    ...item,
                    status,
                    title: "Workspace preparation interrupted",
                    output: detail,
                    completedAt: now,
                    updatedAt: now,
                  }
                : cancelledItem(item, now),
          });
        }
        if (status === "interrupted") {
          events.push({
            id: yield* allocateEventId(),
            type: "turn-item.updated",
            threadId: projection.thread.id,
            runId: run.id,
            ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal: "interrupt-result" }),
              type: "run_interrupt_result",
              threadId: projection.thread.id,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              status,
              title: "Interrupted",
              message: `The server ${trigger === "startup" ? "restarted" : "shut down"} during worktree setup.`,
            },
          });
        }
      }
      // Process loss also orphans background-capable turn items on already-
      // settled runs (e.g. post-settle Waiting work). Skip items already
      // cancelled above for recovered nonterminal runs to avoid duplicate
      // cancellation events.
      const recoveredNonterminalRunIds = new Set(runs.map((run) => run.id));
      const cancelledStaleNodeIds = new Set<string>();
      for (const item of projection.turnItems ?? []) {
        if (item.runId !== null && recoveredNonterminalRunIds.has(item.runId)) {
          continue;
        }
        if (!isBackgroundCapableTurnItemType(item.type)) {
          continue;
        }
        if (!isNonterminalTurnItemStatus(item.status) || isAppOwnedDelegationItem(item)) {
          continue;
        }
        const providerInstanceId = resolveStaleBackgroundItemProviderInstanceId(item, projection);
        // The step of a held message's preparation: not agent work, and its node starts later.
        const heldPreparation = retryableRuns.some(
          (run) => run.id === item.runId && run.status === "preparing",
        );
        if (!heldPreparation) recordCancelledBackgroundItem(item);
        events.push({
          id: yield* allocateEventId(),
          type: "turn-item.updated",
          threadId: projection.thread.id,
          ...(item.runId === null ? {} : { runId: item.runId }),
          ...(item.nodeId === null || item.nodeId === undefined ? {} : { nodeId: item.nodeId }),
          providerInstanceId,
          occurredAt: now,
          payload: cancelledItem(item, now),
        });
        if (!heldPreparation && item.nodeId !== null && item.nodeId !== undefined) {
          const staleItemNode = projection.nodes.find(
            (candidate) =>
              candidate.id === item.nodeId && isNonterminalNodeStatus(candidate.status),
          );
          if (staleItemNode !== undefined && !cancelledStaleNodeIds.has(staleItemNode.id)) {
            cancelledStaleNodeIds.add(staleItemNode.id);
            events.push({
              id: yield* allocateEventId(),
              type: "node.updated",
              threadId: projection.thread.id,
              ...(item.runId === null ? {} : { runId: item.runId }),
              nodeId: staleItemNode.id,
              providerInstanceId,
              occurredAt: now,
              payload: { ...staleItemNode, status: "cancelled", completedAt: now },
            });
          }
        }
        if (item.type !== "subagent") {
          continue;
        }
        // Cancelling only the turn item would leave the linked subagent entity
        // non-terminal forever, since the dead provider process can no longer
        // emit its terminal event. Match the exact linked id so a subagent
        // that already finished is never overwritten.
        const staleSubagent = projection.subagents.find(
          (candidate) =>
            candidate.id === item.subagentId && isNonterminalSubagentStatus(candidate.status),
        );
        if (staleSubagent !== undefined) {
          events.push({
            id: yield* allocateEventId(),
            type: "subagent.updated",
            threadId: projection.thread.id,
            ...(item.runId === null ? {} : { runId: item.runId }),
            nodeId: staleSubagent.id,
            driver: staleSubagent.driver,
            providerInstanceId: staleSubagent.providerInstanceId,
            occurredAt: now,
            payload: { ...staleSubagent, status: "cancelled", completedAt: now, updatedAt: now },
          });
        }
        const staleSubagentNode = projection.nodes.find(
          (candidate) =>
            candidate.id === item.subagentId && isNonterminalNodeStatus(candidate.status),
        );
        if (staleSubagentNode !== undefined && !cancelledStaleNodeIds.has(staleSubagentNode.id)) {
          cancelledStaleNodeIds.add(staleSubagentNode.id);
          events.push({
            id: yield* allocateEventId(),
            type: "node.updated",
            threadId: projection.thread.id,
            ...(item.runId === null ? {} : { runId: item.runId }),
            nodeId: staleSubagentNode.id,
            providerInstanceId,
            occurredAt: now,
            payload: { ...staleSubagentNode, status: "cancelled", completedAt: now },
          });
        }
      }
      // A Claude workflow's agents are runless subagents in the workflow's
      // thread. Only the dead provider process could settle them.
      for (const subagent of projection.subagents ?? []) {
        if (
          subagent.runId !== null ||
          subagent.origin !== "provider_native" ||
          !isNonterminalNodeStatus(subagent.status)
        ) {
          continue;
        }
        events.push({
          id: yield* allocateEventId(),
          type: "subagent.updated",
          threadId: projection.thread.id,
          nodeId: subagent.id,
          driver: subagent.driver,
          providerInstanceId: subagent.providerInstanceId,
          occurredAt: now,
          payload: { ...subagent, status: "cancelled", completedAt: now, updatedAt: now },
        });
        const node = (projection.nodes ?? []).find(
          (candidate) =>
            candidate.id === subagent.id &&
            candidate.runId === null &&
            isNonterminalNodeStatus(candidate.status),
        );
        if (node === undefined || cancelledStaleNodeIds.has(node.id)) continue;
        cancelledStaleNodeIds.add(node.id);
        events.push({
          id: yield* allocateEventId(),
          type: "node.updated",
          threadId: projection.thread.id,
          nodeId: node.id,
          providerInstanceId: subagent.providerInstanceId,
          occurredAt: now,
          payload: { ...node, status: "cancelled", completedAt: now },
        });
      }
      // A provider-native subagent thread has no runs: its work is a runless
      // root turn, plus items under it (Claude's live progress item), that
      // only the dead provider process could settle. Left running, the child
      // would show as working forever.
      const cancelledStaleItemIds = new Set(
        events.flatMap((event) => (event.type === "turn-item.updated" ? [event.payload.id] : [])),
      );
      for (const node of projection.nodes) {
        if (
          node.kind !== "root_turn" ||
          node.runId !== null ||
          !isNonterminalNodeStatus(node.status) ||
          cancelledStaleNodeIds.has(node.id)
        ) {
          continue;
        }
        cancelledStaleNodeIds.add(node.id);
        events.push({
          id: yield* allocateEventId(),
          type: "node.updated",
          threadId: projection.thread.id,
          nodeId: node.id,
          providerInstanceId: projection.thread.providerInstanceId,
          occurredAt: now,
          payload: { ...node, status: "cancelled", completedAt: now },
        });
        for (const item of projection.turnItems) {
          if (
            item.nodeId !== node.id ||
            item.runId !== null ||
            !isNonterminalTurnItemStatus(item.status) ||
            cancelledStaleItemIds.has(item.id)
          ) {
            continue;
          }
          cancelledStaleItemIds.add(item.id);
          events.push({
            id: yield* allocateEventId(),
            type: "turn-item.updated",
            threadId: projection.thread.id,
            nodeId: node.id,
            providerInstanceId: projection.thread.providerInstanceId,
            occurredAt: now,
            payload: {
              ...item,
              status: "cancelled",
              completedAt: now,
              updatedAt: now,
              ...(item.type === "reasoning" || item.type === "assistant_message"
                ? { streaming: false }
                : {}),
            },
          });
        }
      }
      // All provider processes are gone on startup/shutdown: clear any
      // persisted Waiting roster (including idle threads from settled roots)
      // and idle active threads without resurrecting active status.
      for (const providerThread of projection.providerThreads ?? []) {
        const needsIdle = providerThread.status === "active";
        const needsRosterClear = providerThreadHasPendingBackgroundTasks(providerThread);
        if (!needsIdle && !needsRosterClear) {
          continue;
        }
        if (providerThread.ownerNodeId === null) {
          for (const task of providerThread.pendingBackgroundTasks ?? []) {
            // A subagent already recorded covers the shells it started.
            if (
              cancelledBackgroundNativeIds.has(task.taskId) ||
              (task.parentTaskId !== undefined &&
                cancelledBackgroundNativeIds.has(task.parentTaskId))
            )
              continue;
            cancelledBackgroundNativeIds.add(task.taskId);
            recordCancelledBackgroundWork(providerThread.id, cancelledRosterTaskWork(task));
          }
        }
        events.push({
          id: yield* allocateEventId(),
          type: "provider-thread.updated",
          threadId: projection.thread.id,
          driver: providerThread.driver,
          providerInstanceId: providerThread.providerInstanceId,
          occurredAt: now,
          payload: {
            ...providerThread,
            status: needsIdle ? "idle" : providerThread.status,
            pendingBackgroundTasks: [],
            updatedAt: now,
          },
        });
      }
      for (const session of projection.providerSessions.filter(
        (candidate) => candidate.status !== "stopped" && candidate.status !== "error",
      )) {
        events.push({
          id: yield* allocateEventId(),
          type: "provider-session.updated",
          threadId: projection.thread.id,
          driver: session.driver,
          providerInstanceId: session.providerInstanceId,
          occurredAt: now,
          payload: { ...session, status: "stopped", updatedAt: now, lastError: null },
        });
      }
      for (const [providerThreadId, work] of cancelledBackgroundWork) {
        const noteRun = latestStartedRun(projection.runs, providerThreadId);
        if (noteRun === undefined) continue;
        // Its own event: a run snapshot read before this commit could regress
        // a lifecycle change (e.g. a checkpoint completing the run) made since.
        events.push({
          id: yield* allocateEventId(),
          type: "run.background-work-cancelled",
          threadId: projection.thread.id,
          runId: noteRun.id,
          providerInstanceId: noteRun.providerInstanceId,
          occurredAt: now,
          payload: {
            runId: noteRun.id,
            restartCancelledBackgroundWork: mergeRestartCancelledBackgroundWork(
              noteRun.restartCancelledBackgroundWork ?? [],
              work,
            ),
          },
        });
      }
      const continuationRun =
        continueAfterRestart && trigger === "startup"
          ? restartContinuationRun(
              { ...projection, providerSessions: sessionsLiveAtStart(projection, stoppedThisPass) },
              now,
              new Set(
                [...cancelledBackgroundWork]
                  .filter(([, work]) => work.some(isAwaitedWork))
                  .map(([id]) => id),
              ),
            )
          : undefined;
      const effects: Array<EffectOutbox.PendingOrchestrationEffectV2> = continuationRun
        ? [
            {
              id: `effect:restart-continuation:${continuationRun.id}`,
              commandId,
              threadId: projection.thread.id,
              request: { type: "provider-runtime.continue", sourceRunId: continuationRun.id },
            },
          ]
        : [];
      const stoppedSessions = projection.providerSessions.filter(
        (candidate) => candidate.status !== "stopped" && candidate.status !== "error",
      ).length;
      let retiredEffects: number;
      if (events.length === 0) {
        const retiredEffectIds = yield* outbox
          .cancelUnsettled({
            threadId: projection.thread.id,
            effectTypes: EffectOutbox.PROCESS_BOUND_EFFECT_TYPES,
            reason: detail,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderRuntimeRecoveryError({
                  operation: "reconcile",
                  threadId: projection.thread.id,
                  cause: { detail, cause },
                }),
            ),
          );
        yield* outbox.signalCancellations(retiredEffectIds);
        retiredEffects = retiredEffectIds.length;
      } else {
        const result = yield* eventSink
          .commitCommand({
            commandId,
            threadId: projection.thread.id,
            commandType: "provider-runtime.reconcile",
            acceptedAt: now,
            events,
            effects,
            cancelUnsettledEffects: {
              effectTypes: EffectOutbox.PROCESS_BOUND_EFFECT_TYPES,
              reason: detail,
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ProviderRuntimeRecoveryError({
                  operation: "reconcile",
                  threadId: projection.thread.id,
                  cause,
                }),
            ),
          );
        retiredEffects = result.cancelledEffectCount;
      }
      return {
        terminalizedRuns: runs.length,
        stoppedSessions,
        closedRequests: requests.length,
        retiredEffects,
        resends,
      };
    },
  );

  const reconcile = (trigger: "startup" | "shutdown") =>
    Effect.gen(function* () {
      const continueAfterRestart = yield* settings.getSettings.pipe(
        Effect.orElseSucceed(() => null),
      );
      const threadIds = yield* projections
        .getRecoveryThreadIds("runtime")
        .pipe(
          Effect.mapError(
            (cause) => new ProviderRuntimeRecoveryError({ operation: "read-projections", cause }),
          ),
        );
      let terminalizedRuns = 0;
      let stoppedSessions = 0;
      let closedRequests = 0;
      let retiredEffects = 0;
      const resends: Array<EffectOutbox.PendingOrchestrationEffectV2> = [];
      const stoppedThisPass = new Map<string, RecoverySession>();
      for (const threadId of threadIds) {
        const projection = yield* projections.getRuntimeRecoveryProjection(threadId).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderRuntimeRecoveryError({
                operation: "read-projections",
                threadId,
                cause,
              }),
          ),
        );
        const enabled =
          continueAfterRestart !== null &&
          resolveProjectSettings(continueAfterRestart, projection.thread.projectId).settings
            .continueThreadsAfterServerUpdate;
        const result = yield* reconcileProjection(
          projection,
          trigger,
          enabled,
          continueAfterRestart?.workflowsEnabled === true,
          stoppedThisPass,
        );
        for (const session of projection.providerSessions) {
          if (session.status !== "stopped" && session.status !== "error") {
            stoppedThisPass.set(session.id, session);
          }
        }
        terminalizedRuns += result.terminalizedRuns;
        stoppedSessions += result.stoppedSessions;
        closedRequests += result.closedRequests;
        retiredEffects += result.retiredEffects;
        resends.push(...result.resends);
      }
      const outboxReconciliation = yield* outbox.reconcileAfterProcessLoss.pipe(
        Effect.mapError(
          (cause) => new ProviderRuntimeRecoveryError({ operation: "drain-outbox", cause }),
        ),
      );
      // The drain cancels every unsettled provider start, including resends prepared at shutdown.
      if (resends.length > 0) {
        yield* eventSink
          .writeWithEffects({ events: [], effects: resends })
          .pipe(
            Effect.mapError(
              (cause) => new ProviderRuntimeRecoveryError({ operation: "reconcile", cause }),
            ),
          );
      }
      return {
        terminalizedRuns,
        stoppedSessions,
        closedRequests,
        retiredEffects: retiredEffects + outboxReconciliation.cancelled,
        requeuedEffects: outboxReconciliation.requeued,
      } satisfies ProviderRuntimeReconciliationSummary;
    });

  // Snapshot intent only while providers are live. A provider may finish while
  // this commits; reconciliation reads fresh state after shutdown, and delivery
  // rejects any source run that actually completed.
  const prepareForShutdown = Effect.gen(function* () {
    const enabled = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (!enabled) return;
    const threadIds = yield* projections.getRecoveryThreadIds("runtime");
    for (const threadId of threadIds) {
      const projection = yield* projections.getRuntimeRecoveryProjection(threadId);
      if (
        !resolveProjectSettings(enabled, projection.thread.projectId).settings
          .continueThreadsAfterServerUpdate
      )
        continue;
      // Shutdown reconciliation cancels the background work below, so a
      // settled thread's continuation must be captured while it is still open.
      const run = restartContinuationRun(
        yield* rewindUnacceptedRuns(projection),
        yield* DateTime.now,
        providerThreadsWithOpenBackgroundWork(projection),
      );
      if (!run) continue;
      const commandId = CommandId.make(`command:restart-prepare:${run.id}`);
      yield* eventSink.writeWithEffects({
        commandId,
        events: [],
        effects: [
          {
            id: `effect:restart-continuation:${run.id}`,
            commandId,
            threadId,
            request: { type: "provider-runtime.continue", sourceRunId: run.id },
          },
        ],
      });
    }
  }).pipe(
    Effect.mapError((cause) => new ProviderRuntimeRecoveryError({ operation: "reconcile", cause })),
  );

  const recover = Effect.gen(function* () {
    return (yield* reconcile("startup")) satisfies ProviderRuntimeRecoverySummary;
  });

  return ProviderRuntimeRecoveryService.of({ reconcile, prepareForShutdown, recover });
});

export const layer = Layer.effect(ProviderRuntimeRecoveryService, make);
