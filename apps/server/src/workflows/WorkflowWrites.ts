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
    readonly positionOf: (fingerprint: string) => number;
  }
>()("t3/workflows/WorkflowWrites/TrackerWrites") {}

export const writesForStep = (sql: SqlClient.SqlClient, runId: string, step: string) => {
  // Retrying one request inside a step must not renumber the writes after it.
  const positions = new Map<string, number>();
  return TrackerWrites.of({
    sql,
    runId,
    step,
    positionOf(fingerprint) {
      const known = positions.get(fingerprint);
      if (known !== undefined) return known;
      const index = positions.size;
      positions.set(fingerprint, index);
      return index;
    },
  });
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
  const { sql, runId, step, positionOf } = context.value;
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
  const fingerprint = sha256(encodeTarget([operation, target]));
  const index = positionOf(fingerprint);
  const position = cancelled ? -1 - index : index;
  // Also check other positions, including a request normal cleanup already sent before
  // cancellation. Claim both keys in one statement so concurrent callers cannot both send.
  const rows = yield* sql`
    INSERT INTO workflow_tracker_writes (run_id, step, position, fingerprint)
    SELECT ${runId}, ${step}, ${position}, ${fingerprint}
    WHERE NOT EXISTS (
      SELECT 1 FROM workflow_tracker_writes
      WHERE run_id = ${runId} AND step = ${step} AND fingerprint = ${fingerprint}
    )
    ON CONFLICT DO NOTHING RETURNING position
  `.pipe(Effect.orDie);
  if (rows.length === 0) {
    const [previous] = yield* sql<{ fingerprint: string; result_json: string | null }>`
      SELECT fingerprint, result_json FROM workflow_tracker_writes
      WHERE run_id = ${runId} AND step = ${step}
        AND (fingerprint = ${fingerprint} OR position = ${position})
      ORDER BY fingerprint = ${fingerprint} DESC LIMIT 1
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
