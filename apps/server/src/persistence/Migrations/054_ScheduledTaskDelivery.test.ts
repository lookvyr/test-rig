import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import freshSession from "./048_ScheduledTaskFreshSession.ts";
import delivery from "./054_ScheduledTaskDelivery.ts";
import original from "./OrchestrationV2/ScheduledTasks.ts";

it.effect("preserves schedule destinations, delivery and run history for pre-upgrade tasks", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* original;
    yield* freshSession;
    for (const [id, thread, fresh] of [
      ["a", null, 0],
      ["b", "thread:one", 1],
      ["c", "thread:two", 0],
    ] as const) {
      yield* sql`INSERT INTO scheduled_tasks
        (task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
         workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
         created_by, creation_source, created_at, updated_at, last_run_status, run_count, fresh_session)
        VALUES (${id}, 'Check builds', 'Review CI results', 1, '{"type":"interval","everyMs":3600000}',
                'project:a', ${thread}, '{"type":"root"}', '{"instanceId":"codex","model":"gpt-5.4"}',
                'auto', 'default', 'user', 'web', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z',
                'succeeded', 12, ${fresh})`;
    }
    yield* delivery;
    const rows = yield* sql`SELECT * FROM scheduled_tasks ORDER BY task_id`;
    assert.deepEqual(
      rows.map((row) => [row.thread_mode, row.thread_id]),
      [
        ["new_thread", null],
        ["fresh_session", "thread:one"],
        ["continue", "thread:two"],
      ],
    );
    for (const row of rows) {
      assert.equal(row.run_count, 12);
      assert.equal(row.last_run_status, "succeeded");
      assert.equal(row.send_mode, "queue");
      assert.equal(row.last_run_queued, 0);
      assert.isNull(row.gate_script);
      assert.isNull(row.pending_outcome_message_id);
      assert.isNull(row.pending_outcome_thread_id);
    }
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
