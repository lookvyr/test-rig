import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import type * as Statement from "effect/unstable/sql/Statement";
import {
  DELEGATED_TASK_MESSAGE_CONDITION,
  lastExecutedRuns,
  UNSETTLED_SUBAGENT_CONDITION,
} from "../../orchestration-v2/delegatedTaskReads.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { runV2Migrations } from "../V2Migrations.ts";

it.effect("upgrades populated 056 stores and seeks family, task and sent-message indexes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runV2Migrations({ toMigrationInclusive: 56 });
    yield* sql`CREATE TEMP TABLE sample AS
      WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n < 10000)
      SELECT n FROM numbers`;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      SELECT 'th-' || n, 'p', 't', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01',
        json_object('lineage', json_object('rootThreadId', 'root-' || n, 'parentThreadId', 'parent-' || n))
      FROM sample
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
      SELECT 'run-' || n, 'th-1', n, 'codex', 'completed', '2026-01-01', '2026-01-01',
        CASE WHEN n = 1 THEN '{"delegatedTaskId":"first"}' ELSE '{}' END
      FROM sample
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json)
      SELECT 'item-' || n, 'th-1', n, 'dynamic_tool',
        CASE WHEN n = 135 THEN 'failed' ELSE 'completed' END, '2026-01-01',
        CASE
          WHEN n <= 130 OR n = 135 THEN '{"toolName":"mcp__test_rig__send_to_user","output":{"sentMessage":"Sent"}}'
          WHEN n = 131 THEN '{"toolName":"send_to_user","output":{"isError":true,"sentMessage":"Failed"}}'
          WHEN n = 132 THEN '{"toolName":"mcp__other__send_to_user","output":{"sentMessage":"Unrelated"}}'
          WHEN n = 133 THEN '{"toolName":"html_render","output":{"htmlRender":{}}}'
          WHEN n = 134 THEN '{"toolName":"delegate_task"}'
          WHEN n = 136 THEN '{"toolName":"send_to_user",broken'
          WHEN n = 137 THEN '{"viewedImagePath":"/tmp/old.png"}'
          ELSE '{"toolName":"shell","output":"unrelated"}'
        END
      FROM sample
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_subagents
        (subagent_id, thread_id, run_id, parent_node_id, provider, origin, status, updated_at, payload_json)
      SELECT 'task-' || n, 'th-1', 'run-' || n, 'parent', 'codex', 'app_owned', 'completed',
        '2026-01-01', CASE WHEN n = 1 THEN '{}' ELSE '{"completionDelivery":{"state":"delivered"}}' END
      FROM sample
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      SELECT 'msg-' || n, 'th-1', 'user', 0, '2026-01-01', '2026-01-01',
        CASE WHEN n = 2 THEN '{"notification":{"source":{"kind":"monitor"}}}' ELSE '{}' END
      FROM sample
    `;
    const migrated = yield* runV2Migrations({ toMigrationInclusive: 57 });
    assert.deepEqual(
      migrated.map(([id]) => id),
      [57],
    );
    assert.isEmpty(yield* runV2Migrations({ toMigrationInclusive: 57 }));
    const results = yield* sql`
      SELECT count(*) AS total, sum(has_sent_message) AS replies, sum(inline_work_output) AS visible
      FROM orchestration_v2_projection_turn_items`;
    assert.deepEqual(results[0], { total: 10000, replies: 130, visible: 137 });
    const legacy =
      yield* sql`SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'item-136'`;
    assert.equal(legacy[0]?.payload_json, '{"toolName":"send_to_user",broken');
    yield* sql`ANALYZE`;
    const plan = (statement: Statement.Statement<unknown>, index: string) =>
      Effect.gen(function* () {
        const [query, params] = statement.compile();
        const rows = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, params);
        const detail = rows.map((row) => row.detail).join("\n");
        assert.include(detail, index);
        assert.notInclude(detail, "USE TEMP B-TREE");
      });
    yield* plan(
      sql`SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END) = 'root-5'`,
      "projection_threads_root_thread_idx",
    );
    yield* plan(
      sql`SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.parentThreadId') END) = 'parent-5'`,
      "projection_threads_parent_thread_idx",
    );
    yield* plan(
      sql`SELECT turn_item_id FROM orchestration_v2_projection_turn_items
      WHERE has_sent_message = 1 ORDER BY updated_at DESC, turn_item_id LIMIT 1000`,
      "turn_items_sent_message_idx",
    );
    yield* plan(
      sql`SELECT turn_item_id, run_id, node_id, type, has_sent_message
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id = 'th-1' AND inline_work_output >= 0 ORDER BY ordinal, turn_item_id`,
      "COVERING INDEX orchestration_v2_projection_turn_items_window_ordinal_idx",
    );
    yield* plan(
      sql`SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = 'th-1' AND json_valid(payload_json)
        AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
        AND json_extract(payload_json, '$.delegatedTaskId') = 'first'`,
      "runs_delegated_task_idx",
    );
    yield* plan(lastExecutedRuns(sql, ThreadId.make("th-1"), 8), "runs_last_executed_idx");
    yield* plan(
      sql`SELECT payload_json FROM orchestration_v2_projection_messages
      WHERE thread_id = 'th-1' AND ${sql.literal(DELEGATED_TASK_MESSAGE_CONDITION)}
      ORDER BY created_at, message_id`,
      "messages_delegated_task_idx",
    );
    yield* plan(
      sql`SELECT rowid FROM orchestration_v2_projection_subagents
      WHERE thread_id = 'th-1' AND ${sql.literal(UNSETTLED_SUBAGENT_CONDITION)}`,
      "subagents_unsettled_idx",
    );
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
