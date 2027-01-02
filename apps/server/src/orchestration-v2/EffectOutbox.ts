import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  MessageId,
  ProviderSessionId,
  ProviderInstanceId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  RunAttemptId,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { makeDelegateLaunches } from "./DelegateLaunches.ts";
import * as SqlClient from "effect/sql/SqlClient";

/** Record lineage once at enqueue. Legacy effects and ordinary threads stay immediately eligible. */
export function providerStartRequest(thread: OrchestrationV2AppThread, run: OrchestrationV2Run) {
  const parent = thread.lineage.parentThreadId;
  return {
    type: "provider-turn.start" as const,
    runId: run.id,
    ...(thread.lineage.relationshipToParent !== "subagent" || parent === null
      ? {}
      : {
          delegate: { parentThreadId: parent, instanceId: run.providerInstanceId },
        }),
  };
}

export const OrchestrationEffectRequestV2 = Schema.Union([
  /** Retired with temporary side chats. Kept so old outbox rows still decode. */
  Schema.Struct({
    type: Schema.Literal("thread.side.open"),
    parentThreadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-runtime.continue"),
    sourceRunId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.detach"),
    providerSessionId: ProviderSessionId,
    detail: Schema.optional(Schema.String),
    /** Set on terminal detaches (thread archive/delete): revoke the thread's MCP credentials. */
    revokeMcpCredential: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.start"),
    runId: RunId,
    delegate: Schema.optional(
      Schema.Struct({
        parentThreadId: ThreadId,
        instanceId: ProviderInstanceId,
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.interrupt"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.steer"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    messageId: MessageId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.restart"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    interruptedAttemptId: RunAttemptId,
    runId: RunId,
    sessionTransition: Schema.optional(
      Schema.Union([
        Schema.Struct({
          type: Schema.Literal("replace"),
          replacementProviderSessionId: ProviderSessionId,
        }),
        Schema.Struct({ type: Schema.Literal("detach") }),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    providerSessionId: ProviderSessionId,
    requestId: RuntimeRequestId,
    decision: Schema.optional(ProviderApprovalDecision),
    feedback: Schema.optional(Schema.String),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-thread.rollback"),
    restoreFiles: Schema.optional(Schema.Boolean),
    providerThreadId: ProviderThreadId,
    checkpointId: CheckpointId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("checkpoint.capture"),
    runId: RunId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("scheduled-tasks.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("terminal.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("attachment.cleanup"),
    attachmentIds: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("thread-title.generate"),
    kind: Schema.Union([
      Schema.Struct({ type: Schema.Literal("initial"), messageId: MessageId }),
      Schema.Struct({ type: Schema.Literal("regenerate") }),
    ]),
  }),
  /** Follows a Stop: sends `thread.stop` to every delegated task under the stopped thread. */
  Schema.Struct({
    type: Schema.Literal("delegated-tasks.stop"),
    reason: Schema.optional(Schema.String),
  }),
]);
export type OrchestrationEffectRequestV2 = typeof OrchestrationEffectRequestV2.Type;

export const REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS = [
  "provider-runtime.continue",
  "provider-session.detach",
  "provider-thread.rollback",
  "checkpoint.capture",
  "scheduled-tasks.cleanup",
  "terminal.cleanup",
  "attachment.cleanup",
  "thread-title.generate",
  "delegated-tasks.stop",
] as const satisfies ReadonlyArray<OrchestrationEffectRequestV2["type"]>;

export const PROCESS_BOUND_EFFECT_TYPES = [
  "thread.side.open",
  "provider-turn.start",
  "provider-turn.interrupt",
  "provider-turn.steer",
  "provider-turn.restart",
  "runtime-request.respond",
] as const satisfies ReadonlyArray<OrchestrationEffectRequestV2["type"]>;

export const OrchestrationEffectStatusV2 = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type OrchestrationEffectStatusV2 = typeof OrchestrationEffectStatusV2.Type;

export interface OrchestrationEffectV2 {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequestV2;
  readonly status: OrchestrationEffectStatusV2;
  readonly attemptCount: number;
  readonly availableAt: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

export interface PendingOrchestrationEffectV2 {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequestV2;
  readonly availableAt?: DateTime.Utc;
}

export class EffectOutboxError extends Schema.TaggedError<EffectOutboxError>()(
  "EffectOutboxError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Orchestration effect outbox ${this.operation} failed${this.effectId === undefined ? "" : ` for ${this.effectId}`}.`;
  }
}

const isEffectOutboxError = Schema.is(EffectOutboxError);

export interface EffectOutboxV2Shape {
  /** Whether a committed Stop reached this owner's tree after a child requested work. */
  readonly hasDelegatedStopSince: (
    threadId: ThreadId,
    since: DateTime.Utc,
    run?: { readonly threadId: ThreadId; readonly id: RunId },
  ) => Effect.Effect<boolean, EffectOutboxError>;
  readonly hasNewerChildRun: (
    threadId: ThreadId,
    sequence: number,
    runId?: RunId,
  ) => Effect.Effect<boolean, EffectOutboxError>;
  readonly hasPendingWorkspaceEffects: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<boolean, EffectOutboxError>;
  readonly hasPendingRestartContinuation: (
    threadId: ThreadId,
  ) => Effect.Effect<boolean, EffectOutboxError>;
  /** Wake subscribers on completion, failure or cancellation, including effects that emitted no event. */
  /** With a message id, only the steers that deliver that message. */
  readonly listUnsettledSteerEffectIds: (
    threadId: ThreadId,
    messageId?: MessageId,
  ) => Effect.Effect<ReadonlyArray<string>, EffectOutboxError>;
  readonly awaitSettled: (effectId: string) => Effect.Effect<void, EffectOutboxError>;
  readonly awaitAvailable: Effect.Effect<void>;
  readonly notifyAvailable: (count?: number) => Effect.Effect<void>;
  /** Persist rows only. Notify workers after the surrounding transaction commits. */
  readonly enqueue: (
    effects: ReadonlyArray<PendingOrchestrationEffectV2>,
  ) => Effect.Effect<void, EffectOutboxError>;
  readonly get: (
    effectId: string,
  ) => Effect.Effect<Option.Option<OrchestrationEffectV2>, EffectOutboxError>;
  readonly listByCommandId: (
    commandId: CommandId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationEffectV2>, EffectOutboxError>;
  readonly cancelUnsettled: (input: {
    readonly threadId: ThreadId;
    readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
    readonly reason: string;
  }) => Effect.Effect<ReadonlyArray<string>, EffectOutboxError>;
  readonly signalCancellations: (effectIds: ReadonlyArray<string>) => Effect.Effect<void>;
  readonly awaitCancellation: (effectId: string) => Effect.Effect<void>;
  readonly clearCancellation: (effectId: string) => Effect.Effect<void>;
  readonly reconcileAfterProcessLoss: Effect.Effect<
    { readonly requeued: number; readonly cancelled: number },
    EffectOutboxError
  >;
  /** Only committed local provider events can change admission. */
  readonly observeLaunchEvents?: (
    events: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) => Effect.Effect<void>;
  readonly claimNext: (input: {
    readonly workerConcurrency?: number;
    readonly workerId: string;
    readonly leaseDurationMs: number;
    readonly excludeRestartContinuations?: boolean;
  }) => Effect.Effect<Option.Option<OrchestrationEffectV2>, EffectOutboxError>;
  readonly nextClaimableAt: Effect.Effect<Option.Option<DateTime.Utc>, EffectOutboxError>;
  readonly succeed: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly retry: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly delayMs: number;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly fail: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
}

export class EffectOutboxV2 extends Context.Service<EffectOutboxV2, EffectOutboxV2Shape>()(
  "t3/orchestration-v2/EffectOutbox/EffectOutboxV2",
) {}

type EffectRow = {
  readonly effect_id: string;
  readonly command_id: string;
  readonly thread_id: string;
  readonly effect_type: string;
  readonly payload_json: string;
  readonly status: string;
  readonly attempt_count: number;
  readonly available_at: string;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
  readonly last_error: string | null;
};

const encodeRequest = Schema.encodeSync(Schema.fromJsonString(OrchestrationEffectRequestV2));
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationEffectRequestV2),
);

const rowToEffect = (row: EffectRow) =>
  decodeRequest(row.payload_json).pipe(
    Effect.map((request): OrchestrationEffectV2 => ({
      id: row.effect_id,
      commandId: CommandId.make(row.command_id),
      threadId: ThreadId.make(row.thread_id),
      request,
      status: row.status as OrchestrationEffectStatusV2,
      attemptCount: row.attempt_count,
      availableAt: row.available_at,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      lastError: row.last_error,
    })),
  );

export const layer: Layer.Layer<EffectOutboxV2, never, SqlClient.SqlClient> = Layer.effect(
  EffectOutboxV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // A replacement turn and Stop can share a millisecond. Read only the
    // child's events after the receipt, using the stream/sequence index.
    const hasNewerChildRun: EffectOutboxV2Shape["hasNewerChildRun"] = (threadId, sequence, runId) =>
      sql`
        SELECT 1 FROM orchestration_events AS event
        JOIN orchestration_v2_projection_runs AS run
          ON run.run_id = json_extract(event.payload_json, '$.id')
        WHERE event.aggregate_kind = 'thread' AND event.application_event_version = 2
          AND event.stream_id = ${threadId} AND event.sequence > ${sequence}
          AND event.event_type = 'run.created'
          AND run.thread_id = ${threadId} AND run.status <> 'queued'
          ${runId === undefined ? sql`` : sql`AND run.run_id = ${runId}`}
        LIMIT 1
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError((cause) => new EffectOutboxError({ operation: "newer-child-run", cause })),
      );
    // Availability is only a bounded latency hint; durable rows remain
    // authoritative. Retaining a small burst lets multiple worker slots wake
    // for distinct threads without allowing notifications to grow unbounded.
    const available = yield* Queue.dropping<void>(64);
    const cancellationSignals = new Map<string, Deferred.Deferred<void>>();
    const settledSignals = new Map<string, Set<Deferred.Deferred<void>>>();
    const signalSettled = (effectId: string) =>
      Effect.forEach(
        settledSignals.get(effectId) ?? [],
        (signal) => Deferred.succeed(signal, undefined),
        { discard: true },
      );
    const launches = makeDelegateLaunches();
    // Serialize the SQL claim and local reservation, never provider work.
    const admission = yield* Semaphore.make(1);
    const eligible = ({ saturated, blocked }: ReturnType<typeof launches.policy>) =>
      saturated
        ? sql`(candidate.effect_type != 'provider-turn.start' OR json_type(candidate.payload_json, '$.delegate') IS NULL)`
        : blocked.length === 0
          ? sql`1 = 1`
          : sql`(candidate.effect_type != 'provider-turn.start' OR json_type(candidate.payload_json, '$.delegate') IS NULL OR json_extract(candidate.payload_json, '$.delegate.instanceId') NOT IN ${sql.in(blocked)})`;
    const priority = (parents: ReadonlyArray<ThreadId>) =>
      parents.length === 0
        ? sql``
        : sql`CASE WHEN candidate.effect_type = 'provider-turn.start' AND json_type(candidate.payload_json, '$.delegate') IS NOT NULL THEN
        1 + COALESCE((SELECT CAST(turn.key AS INTEGER)+1 FROM json_each(${JSON.stringify(parents)}) AS turn
          WHERE turn.value=json_extract(candidate.payload_json, '$.delegate.parentThreadId')),0)
        ELSE 0 END ASC,`;
    const notifyAvailable = (count = 1) =>
      Queue.offerAll(
        available,
        Array.from({ length: Math.min(64, Math.max(0, Math.floor(count))) }, () => undefined),
      ).pipe(Effect.asVoid);
    // Each thread runs its effects one at a time, in enqueue (rowid) order. An earlier
    // effect waiting out a retry backoff still blocks later ones, so a turn
    // cannot start while a failed rollback is about to restore files. A claim
    // that skips restart continuations is not blocked by them either.
    // Title generation is correlated metadata work, so it has its own
    // per-thread lane and cannot delay provider lifecycle effects.
    const claimableCandidatePredicate = (
      availableBefore?: string,
      excludeRestartContinuations = false,
    ) =>
      sql`
        ${
          availableBefore === undefined
            ? sql`1 = 1`
            : sql`candidate.available_at <= ${availableBefore}`
        }
        AND candidate.status = 'pending'
        AND NOT EXISTS (
          SELECT 1
          FROM orchestration_v2_effect_outbox AS active
          WHERE active.thread_id = candidate.thread_id
            AND (
              active.status = 'running'
              OR (
                active.status = 'pending'
                AND active.rowid < candidate.rowid
                AND ${
                  excludeRestartContinuations
                    ? sql`active.effect_type != 'provider-runtime.continue'`
                    : sql`1 = 1`
                }
              )
            )
            AND (
              (
                candidate.effect_type = 'thread-title.generate'
                AND active.effect_type = 'thread-title.generate'
              )
              OR
              (
                candidate.effect_type != 'thread-title.generate'
                AND active.effect_type != 'thread-title.generate'
              )
            )
        )
      `;

    const cancellationSignal = (effectId: string) => {
      const existing = cancellationSignals.get(effectId);
      if (existing !== undefined) return existing;
      const created = Deferred.makeUnsafe<void>();
      cancellationSignals.set(effectId, created);
      return created;
    };

    const decodeRows = (operation: string, rows: ReadonlyArray<EffectRow>) =>
      Effect.forEach(rows, rowToEffect).pipe(
        Effect.mapError((cause) => new EffectOutboxError({ operation, cause })),
      );

    const service: EffectOutboxV2Shape = {
      observeLaunchEvents: (events) =>
        Effect.suspend(() => (launches.observe(events) ? notifyAvailable() : Effect.void)),
      enqueue: (effects) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          yield* Effect.forEach(
            effects,
            (effect) => sql`
              INSERT INTO orchestration_v2_effect_outbox (
                effect_id,
                command_id,
                thread_id,
                effect_type,
                payload_json,
                status,
                attempt_count,
                available_at,
                created_at,
                updated_at
              )
              VALUES (
                ${effect.id},
                ${effect.commandId},
                ${effect.threadId},
                ${effect.request.type},
                ${encodeRequest(effect.request)},
                'pending',
                0,
                ${DateTime.formatIso(effect.availableAt ?? now)},
                ${nowIso},
                ${nowIso}
              )
              ON CONFLICT(effect_id) DO NOTHING
            `,
            { concurrency: 1, discard: true },
          );
          // Do not signal here: callers enqueue inside a larger transaction,
          // and workers must only observe availability after that transaction
          // commits. EventSink owns the corresponding post-commit notification.
        }).pipe(Effect.mapError((cause) => new EffectOutboxError({ operation: "enqueue", cause }))),
      get: (effectId) =>
        sql<EffectRow>`
          SELECT *
          FROM orchestration_v2_effect_outbox
          WHERE effect_id = ${effectId}
          LIMIT 1
        `.pipe(
          Effect.flatMap((rows) => {
            const row = rows[0];
            return row === undefined
              ? Effect.succeed(Option.none())
              : rowToEffect(row).pipe(Effect.map(Option.some));
          }),
          Effect.mapError((cause) => new EffectOutboxError({ operation: "get", effectId, cause })),
        ),
      // An idle parent may have neither a run nor a task to mark. A user Stop queues a
      // durable walk. MCP walks the tree itself, so its durable intent is the Stop receipt.
      hasNewerChildRun,
      hasDelegatedStopSince: (threadId, since, run) =>
        sql<{ sequence: number | null }>`
          SELECT MAX(sequence) AS sequence FROM (
            SELECT COALESCE(receipt.result_sequence, 0) AS sequence
            FROM orchestration_v2_effect_outbox AS effect
            LEFT JOIN orchestration_command_receipts AS receipt USING (command_id)
            WHERE effect.thread_id = ${threadId} AND effect.effect_type = 'delegated-tasks.stop'
              AND effect.created_at >= ${DateTime.formatIso(since)}
            UNION ALL
            SELECT result_sequence FROM orchestration_command_receipts
            WHERE aggregate_kind = 'thread' AND aggregate_id = ${threadId}
              AND command_type = 'thread.stop' AND status = 'accepted'
              AND accepted_at >= ${DateTime.formatIso(since)}
          )
        `.pipe(
          Effect.mapError((cause) => new EffectOutboxError({ operation: "delegated-stop", cause })),
          Effect.flatMap(([row]) => {
            if (row?.sequence == null) return Effect.succeed(false);
            if (!run || row.sequence === 0) return Effect.succeed(true);
            return Effect.map(
              hasNewerChildRun(run.threadId, row.sequence, run.id),
              (newer) => !newer,
            );
          }),
        ),
      hasPendingRestartContinuation: (threadId) =>
        sql`SELECT 1 FROM orchestration_v2_effect_outbox
          WHERE thread_id = ${threadId} AND status IN ('pending', 'running')
            AND effect_type = 'provider-runtime.continue' LIMIT 1`.pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.mapError(
            (cause) =>
              new EffectOutboxError({ operation: "has-pending-restart-continuation", cause }),
          ),
        ),
      hasPendingWorkspaceEffects: (threadIds) =>
        threadIds.length === 0
          ? Effect.succeed(false)
          : sql`SELECT 1 FROM orchestration_v2_effect_outbox
          WHERE thread_id IN ${sql.in(threadIds)} AND status IN ('pending', 'running')
            AND effect_type IN ('checkpoint.capture', 'provider-thread.rollback') LIMIT 1`.pipe(
              Effect.map((rows) => rows.length > 0),
              Effect.mapError(
                (cause) => new EffectOutboxError({ operation: "workspace-pending", cause }),
              ),
            ),
      awaitSettled: Effect.fn("EffectOutbox.awaitSettled")(function* (effectId) {
        // Register before reading the durable state so a concurrent settle always wakes the reader.
        const signal = yield* Deferred.make<void>();
        const signals = settledSignals.get(effectId) ?? new Set<Deferred.Deferred<void>>();
        signals.add(signal);
        settledSignals.set(effectId, signals);
        yield* service.get(effectId).pipe(
          Effect.flatMap((row) =>
            Option.exists(row, ({ status }) => status === "pending" || status === "running")
              ? Deferred.await(signal)
              : Effect.void,
          ),
          Effect.ensuring(
            Effect.sync(() => {
              signals.delete(signal);
              if (signals.size === 0) settledSignals.delete(effectId);
            }),
          ),
        );
      }),
      listUnsettledSteerEffectIds: Effect.fn("EffectOutbox.listUnsettledSteerEffectIds")(
        (threadId, messageId) =>
          sql<{ readonly effect_id: string }>`
            SELECT effect_id
            FROM orchestration_v2_effect_outbox
            WHERE thread_id = ${threadId}
              AND status IN ('pending', 'running')
              AND effect_type = 'provider-turn.steer'
              ${messageId === undefined ? sql`` : sql`AND json_extract(payload_json, '$.messageId') = ${messageId}`}
            ORDER BY created_at ASC, effect_id ASC
          `,
        (effect) =>
          effect.pipe(
            Effect.map((rows) => rows.map(({ effect_id }) => effect_id)),
            Effect.mapError(
              (cause) => new EffectOutboxError({ operation: "list-unsettled-steers", cause }),
            ),
          ),
      ),
      awaitAvailable: Queue.take(available),
      notifyAvailable,
      listByCommandId: (commandId) =>
        sql<EffectRow>`
          SELECT *
          FROM orchestration_v2_effect_outbox
          WHERE command_id = ${commandId}
          ORDER BY created_at ASC, effect_id ASC
        `.pipe(
          Effect.flatMap((rows) => decodeRows("list", rows)),
          Effect.mapError((cause) =>
            isEffectOutboxError(cause)
              ? cause
              : new EffectOutboxError({ operation: "list", cause }),
          ),
        ),
      cancelUnsettled: ({ threadId, effectTypes, reason }) =>
        Effect.gen(function* () {
          if (effectTypes.length === 0) return [];
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'cancelled',
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = ${reason}
            WHERE thread_id = ${threadId}
              AND status IN ('pending', 'running')
              AND effect_type IN ${sql.in(effectTypes)}
            RETURNING effect_id
          `;
          return rows.map(({ effect_id }) => effect_id);
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "cancel-unsettled", cause }),
          ),
        ),
      signalCancellations: (effectIds) =>
        Effect.gen(function* () {
          yield* Effect.forEach(
            effectIds,
            (effectId) => {
              launches.release(effectId);
              const signal = cancellationSignals.get(effectId);
              return signal === undefined ? Effect.void : Deferred.succeed(signal, undefined);
            },
            { discard: true },
          );
          yield* Effect.forEach(effectIds, signalSettled, { discard: true });
          // Cancellation can unblock other pending work on the same thread.
          // This method is deliberately post-commit, so it is also the safe
          // place to wake claimers after the durable status change.
          if (effectIds.length > 0) yield* notifyAvailable(effectIds.length);
        }),
      awaitCancellation: (effectId) => Deferred.await(cancellationSignal(effectId)),
      clearCancellation: (effectId) =>
        Effect.sync(() => {
          cancellationSignals.delete(effectId);
        }),
      reconcileAfterProcessLoss: Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const cancelledRows = yield* sql<{ readonly effect_id: string }>`
          UPDATE orchestration_v2_effect_outbox
          SET
            status = 'cancelled',
            lease_owner = NULL,
            lease_expires_at = NULL,
            completed_at = ${now},
            updated_at = ${now},
            last_error = 'Cancelled because the server process ended before the effect completed.'
          WHERE status IN ('pending', 'running')
            AND effect_type IN ${sql.in(PROCESS_BOUND_EFFECT_TYPES)}
          RETURNING effect_id
        `;
        const requeuedRows = yield* sql<{ readonly effect_id: string }>`
          UPDATE orchestration_v2_effect_outbox
          SET
            status = 'pending',
            lease_owner = NULL,
            lease_expires_at = NULL,
            available_at = ${now},
            updated_at = ${now},
            last_error = 'Requeued after the previous server process ended.'
          WHERE status = 'running'
            AND effect_type IN ${sql.in(REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS)}
          RETURNING effect_id
        `;
        yield* Effect.forEach(cancelledRows, (row) => signalSettled(row.effect_id), {
          discard: true,
        });
        if (requeuedRows.length > 0) yield* notifyAvailable(requeuedRows.length);
        return { requeued: requeuedRows.length, cancelled: cancelledRows.length };
      }).pipe(
        Effect.mapError(
          (cause) => new EffectOutboxError({ operation: "reconcile-process-loss", cause }),
        ),
      ),
      claimNext: ({
        workerId,
        workerConcurrency,
        leaseDurationMs,
        excludeRestartContinuations = false,
      }) =>
        admission
          .withPermit(
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const gate = launches.policy(DateTime.toEpochMillis(now), workerConcurrency);
              const nowIso = DateTime.formatIso(now);
              const leaseExpiresAt = DateTime.formatIso(
                DateTime.add(now, { milliseconds: Math.max(1, leaseDurationMs) }),
              );
              // Empty safety claims are expected while the daemon is idle. Tracing
              // this query records the full SQL text on every poll and can dominate
              // the local trace without adding actionable information.
              const claimStatement = sql<EffectRow>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'running',
              attempt_count = attempt_count + 1,
              lease_owner = ${workerId},
              lease_expires_at = ${leaseExpiresAt},
              updated_at = ${nowIso},
              last_error = NULL
            WHERE effect_id = (
              SELECT candidate.effect_id
              FROM orchestration_v2_effect_outbox AS candidate
              WHERE ${claimableCandidatePredicate(nowIso, excludeRestartContinuations)}
                AND ${eligible(gate)}
                AND ${excludeRestartContinuations ? sql`candidate.effect_type != 'provider-runtime.continue'` : sql`1 = 1`}
              ORDER BY ${priority(gate.parents)} candidate.available_at ASC, candidate.created_at ASC, candidate.effect_id ASC
              LIMIT 1
            )
            RETURNING *
          `;
              const rows = yield* claimStatement.pipe(Effect.withTracerEnabled(false));
              const row = rows[0];
              if (row === undefined) return Option.none();
              cancellationSignals.set(row.effect_id, Deferred.makeUnsafe<void>());
              const effect = yield* rowToEffect(row);
              if (
                effect.request.type === "provider-turn.start" &&
                effect.request.delegate !== undefined
              ) {
                launches.launch(
                  effect.id,
                  effect.request.runId,
                  effect.request.delegate.instanceId,
                  effect.request.delegate.parentThreadId,
                  DateTime.toEpochMillis(now),
                );
              }
              return Option.some(effect);
            }),
          )
          .pipe(Effect.mapError((cause) => new EffectOutboxError({ operation: "claim", cause }))),
      nextClaimableAt: Effect.gen(function* () {
        const gate = launches.policy(DateTime.toEpochMillis(yield* DateTime.now));
        const rows = yield* sql<{ readonly available_at: string | null }>`
          SELECT MIN(candidate.available_at) AS available_at
          FROM orchestration_v2_effect_outbox AS candidate
          WHERE ${claimableCandidatePredicate()}
            AND ${eligible(gate)}
        `.pipe(Effect.withTracerEnabled(false));
        const availableAt = rows[0]?.available_at;
        if (
          Number.isFinite(gate.nextAt) &&
          (availableAt == null || Date.parse(availableAt) > gate.nextAt)
        ) {
          return Option.some(DateTime.makeUnsafe(gate.nextAt));
        }
        if (availableAt === undefined || availableAt === null) return Option.none();
        const parsed = DateTime.make(availableAt);
        if (Option.isNone(parsed)) {
          return yield* new EffectOutboxError({
            operation: "next-claimable",
            cause: `Invalid available_at timestamp: ${availableAt}`,
          });
        }
        return parsed;
      }).pipe(
        Effect.mapError((cause) =>
          isEffectOutboxError(cause)
            ? cause
            : new EffectOutboxError({ operation: "next-claimable", cause }),
        ),
      ),
      succeed: ({ effectId, workerId }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'succeeded',
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = NULL
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            launches.release(effectId, Date.parse(now));
            cancellationSignals.delete(effectId);
            yield* signalSettled(effectId);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "succeed", effectId, cause }),
          ),
        ),
      retry: ({ effectId, workerId, error, delayMs }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const availableAt = DateTime.formatIso(
            DateTime.add(now, { milliseconds: Math.max(0, delayMs) }),
          );
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'pending',
              available_at = ${availableAt},
              lease_owner = NULL,
              lease_expires_at = NULL,
              updated_at = ${nowIso},
              last_error = ${error}
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            launches.release(effectId);
            cancellationSignals.delete(effectId);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "retry", effectId, cause }),
          ),
        ),
      fail: ({ effectId, workerId, error }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'failed',
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = ${error}
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            launches.release(effectId);
            cancellationSignals.delete(effectId);
            yield* signalSettled(effectId);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          Effect.mapError((cause) => new EffectOutboxError({ operation: "fail", effectId, cause })),
        ),
    };

    return service;
  }),
);
