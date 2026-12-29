import { IssueCreateResult } from "@t3tools/contracts/issue";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { sha256 } from "../sha256.ts";
import { WorkflowForgeError } from "./WorkflowForge.ts";

// The engine journals a step when it finishes. This smaller record covers a request that
// reached a tracker before the step finished, including an interruption during the request.
export class TrackerWrites extends Context.Service<
  TrackerWrites,
  {
    readonly sql: SqlClient.SqlClient;
    readonly runId: string;
    readonly step: string;
    readonly next: () => number;
  }
>()("t3/workflows/WorkflowWrites/TrackerWrites") {}

export const writesForStep = (sql: SqlClient.SqlClient, runId: string, step: string) => {
  let ordinal = 0;
  return TrackerWrites.of({ sql, runId, step, next: () => ordinal++ });
};

/** Only cancellation cleanup cannot be resumed by a person. Record skipped writes in its step. */
export const CancelCleanup = Context.Reference<((warning: string) => void) | undefined>(
  "t3/workflows/WorkflowWrites/CancelCleanup",
  { defaultValue: () => undefined },
);

const encodeTarget = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const receipt = Schema.fromJsonString(Schema.NullOr(IssueCreateResult));
const encode = Schema.encodeSync(receipt);
const decode = Schema.decodeSync(receipt);

const unconfirmed = (operation: string, cause?: WorkflowForgeError) =>
  new WorkflowForgeError({
    reason: `Could not confirm ${operation}. Check the tracker before resuming. Resume repeats this request.`,
    needsReview: true,
    cause,
  });

const once = Effect.fn("WorkflowWrites.once")(function* (
  operation: string,
  target: unknown,
  action: Effect.Effect<IssueCreateResult | null, WorkflowForgeError>,
) {
  const context = yield* Effect.serviceOption(TrackerWrites);
  if (Option.isNone(context)) return yield* action;
  const { sql, runId, step, next } = context.value;
  if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
    return yield* new WorkflowForgeError({
      reason:
        "Move tracker writes outside store.transaction so a rollback cannot erase their receipt.",
    });
  }
  // A retry must ask for the same writes in the same order. Avoid persisting comment bodies.
  const cancelled = (yield* CancelCleanup) !== undefined;
  // The body and cancellation can both enter onEnd with different outcomes. Negative
  // positions journal the latter separately without reserving any user step names.
  const position = cancelled ? -1 - next() : next();
  const fingerprint = sha256(encodeTarget([operation, target]));
  if (cancelled) {
    // A cancellation may reach a request the body already sent. Never send it twice,
    // even if the cancelled branch puts the same request at a different position.
    const [sent] = yield* sql<{ result_json: string | null }>`
      SELECT result_json FROM workflow_tracker_writes
      WHERE run_id = ${runId} AND step = ${step} AND position >= 0 AND fingerprint = ${fingerprint}
      ORDER BY position LIMIT 1
    `.pipe(Effect.orDie);
    if (sent) {
      if (sent.result_json === null) return yield* unconfirmed(operation);
      return decode(sent.result_json);
    }
  }
  const rows = yield* sql`
    INSERT INTO workflow_tracker_writes (run_id, step, position, fingerprint)
    VALUES (${runId}, ${step}, ${position}, ${fingerprint})
    ON CONFLICT DO NOTHING RETURNING position
  `.pipe(Effect.orDie);
  if (rows.length === 0) {
    const [previous] = yield* sql<{ fingerprint: string; result_json: string | null }>`
      SELECT fingerprint, result_json FROM workflow_tracker_writes
      WHERE run_id = ${runId} AND step = ${step} AND position = ${position}
    `.pipe(Effect.orDie);
    if (previous?.fingerprint !== fingerprint) {
      return yield* new WorkflowForgeError({
        reason:
          "The tracker request changed since this step last ran. Restore the original inputs before resuming, or cancel the run and reconcile the change in the tracker.",
        needsReview: true,
      });
    }
    if (previous.result_json === null) return yield* unconfirmed(operation);
    return decode(previous.result_json);
  }
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const result = yield* restore(action).pipe(
        Effect.catch((cause) => {
          if (!cause.writeRejected) return Effect.fail(unconfirmed(operation, cause));
          // An explicit refusal made no change. Release only this attempt for retry or step.try.
          return sql`
            DELETE FROM workflow_tracker_writes
            WHERE run_id = ${runId} AND step = ${step} AND position = ${position}
              AND fingerprint = ${fingerprint} AND result_json IS NULL
          `.pipe(Effect.orDie, Effect.andThen(Effect.fail(cause)));
        }),
      );
      yield* sql`
      UPDATE workflow_tracker_writes SET result_json = ${encode(result)}
      WHERE run_id = ${runId} AND step = ${step} AND position = ${position}
    `.pipe(Effect.orDie);
      return result;
    }),
  );
});

export const writeOnce = (
  operation: string,
  target: unknown,
  action: Effect.Effect<void, WorkflowForgeError>,
) =>
  once(operation, target, Effect.as(action, null)).pipe(
    Effect.asVoid,
    Effect.catchIf(
      (error) => error.needsReview === true,
      (error) =>
        Effect.gen(function* () {
          const skipped = yield* CancelCleanup;
          if (!skipped) return yield* error;
          // No human can resume a cancelled run. Keep its other cleanup work reachable.
          const warning = `Skipped an unconfirmed or changed ${operation} during cancellation. Check the tracker manually.`;
          skipped(warning);
          yield* Effect.logWarning(warning);
        }),
    ),
  );

export const createOnce = (
  target: unknown,
  action: Effect.Effect<IssueCreateResult, WorkflowForgeError>,
) =>
  once("issue creation", target, action).pipe(
    // A caller needs a real issue key. It is never safe to invent one to let cleanup proceed.
    Effect.catchIf(
      (error) => error.needsReview === true,
      (error) =>
        Effect.flatMap(CancelCleanup, (skipped) =>
          Effect.fail(
            skipped
              ? new WorkflowForgeError({
                  reason:
                    "Issue creation during cancellation could not be confirmed. Check the tracker manually.",
                })
              : error,
          ),
        ),
    ),
    Effect.flatMap((result) =>
      result === null ? Effect.fail(unconfirmed("issue creation")) : Effect.succeed(result),
    ),
  );
