import { EventId, ProjectId, ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export interface PendingScript {
  readonly threadId: ThreadId;
  readonly eventId: EventId;
  readonly projectId: ProjectId;
  readonly worktreePath: string;
  readonly settledAt: string;
}

/** Called in EventSink's live projection transaction, never during replay.
 * A checkout move invalidates the original job even if the thread later
 * moves back with the same (activity-based) settledAt timestamp. */
export function recordSettlement(sql: SqlClient.SqlClient, event: OrchestrationV2DomainEvent) {
  switch (event.type) {
    case "thread.settled": {
      const thread = event.payload;
      // A settled captain can still use this checkout.
      if (
        thread.captain != null ||
        thread.worktreePath === null ||
        thread.settledAt === null ||
        thread.deletedAt !== null
      )
        return sql`DELETE FROM pending_settle_scripts WHERE thread_id = ${event.threadId}`;
      return sql`
        INSERT INTO pending_settle_scripts (thread_id, event_id, project_id, worktree_path, settled_at)
        VALUES (${thread.id}, ${event.id}, ${thread.projectId}, ${thread.worktreePath}, ${DateTime.formatIso(thread.settledAt)})
        ON CONFLICT(thread_id) DO UPDATE SET event_id = excluded.event_id,
          project_id = excluded.project_id, worktree_path = excluded.worktree_path,
          settled_at = excluded.settled_at
      `;
    }
    case "thread.unsettled":
    case "thread.deleted":
    case "thread.archived":
      return sql`DELETE FROM pending_settle_scripts WHERE thread_id = ${event.threadId}`;
    case "thread.metadata-updated":
      return sql`
        DELETE FROM pending_settle_scripts WHERE thread_id = ${event.threadId}
          AND (project_id IS NOT ${event.payload.projectId}
            OR worktree_path IS NOT ${event.payload.worktreePath})
      `;
    default:
      return undefined;
  }
}

export class PendingSettleScripts extends Context.Service<
  PendingSettleScripts,
  {
    readonly list: Effect.Effect<ReadonlyArray<PendingScript>, SqlError>;
    readonly acknowledge: (jobs: ReadonlyArray<PendingScript>) => Effect.Effect<void, SqlError>;
    readonly hasWork: (ids: ReadonlyArray<ThreadId>) => Effect.Effect<boolean, SqlError>;
    /** Keep cleanup off the checkout after delivery until the command completes. */
    readonly begin: (ids: ReadonlyArray<ThreadId>) => () => void;
  }
>()("t3/orchestration-v2/PendingSettleScripts") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const running = new Map<ThreadId, number>();
  return PendingSettleScripts.of({
    list: sql<{
      thread_id: string;
      event_id: string;
      project_id: string;
      worktree_path: string;
      settled_at: string;
    }>`
        SELECT * FROM pending_settle_scripts ORDER BY rowid
      `.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({
          threadId: ThreadId.make(row.thread_id),
          eventId: EventId.make(row.event_id),
          projectId: ProjectId.make(row.project_id),
          worktreePath: row.worktree_path,
          settledAt: row.settled_at,
        })),
      ),
    ),
    acknowledge: (jobs) =>
      jobs.length === 0
        ? Effect.void
        : sql`DELETE FROM pending_settle_scripts WHERE event_id IN ${sql.in(jobs.map((job) => job.eventId))}`.pipe(
            Effect.asVoid,
          ),
    hasWork: (ids) =>
      ids.length === 0
        ? Effect.succeed(false)
        : sql`SELECT 1 FROM pending_settle_scripts WHERE thread_id IN ${sql.in(ids)} LIMIT 1`.pipe(
            Effect.map((rows) => rows.length > 0 || ids.some((id) => running.has(id))),
          ),
    begin: (ids) => {
      for (const id of ids) running.set(id, (running.get(id) ?? 0) + 1);
      return () => {
        for (const id of ids) {
          const count = (running.get(id) ?? 1) - 1;
          if (count === 0) running.delete(id);
          else running.set(id, count);
        }
      };
    },
  });
});

export const layer = Layer.effect(PendingSettleScripts, make);
