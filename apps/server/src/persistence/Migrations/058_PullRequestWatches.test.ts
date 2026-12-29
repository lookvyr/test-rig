import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { PULL_REQUEST_WATCH_CANDIDATE_CONDITION } from "../../orchestration-v2/pullRequestWatch.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { runV2Migrations } from "../V2Migrations.ts";

it.effect("retains active watch duration and finds it among 10,000 historical links", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runV2Migrations({ toMigrationInclusive: 57 });
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n < 10000)
      SELECT 't-' || n, 'p', 'title', 'claude', 'auto', 'default', '2026-01-01', '2026-01-01',
        CASE n
          WHEN 1 THEN '{"custom":true,"pullRequests":[{"number":1,"watch":{"startedAt":"original","checksPending":false,"failedChecks":["lint"]}},{"number":2,"endedWatch":{"startedAt":"old"}},{"number":3,"watch":{"startedAt":"active"}}]}'
          WHEN 2 THEN '{"pullRequests":[{"watch":'
          ELSE '{"pullRequests":[{"number":4,"endedWatch":{"startedAt":"old"}}]}'
        END
      FROM numbers
    `;
    yield* runV2Migrations();
    const first = yield* sql`
      SELECT
        json_extract(payload_json, '$.custom') AS custom,
        json_extract(payload_json, '$.pullRequests[0].watch.until') AS duration,
        json_extract(payload_json, '$.pullRequests[0].watch.checksPending') AS pending,
        json_extract(payload_json, '$.pullRequests[0].watch.failedChecks[0]') AS failure,
        json_extract(payload_json, '$.pullRequests[1].endedWatch.until') AS stopped,
        json_extract(payload_json, '$.pullRequests[2].watch.until') AS third
      FROM orchestration_v2_projection_threads WHERE thread_id = 't-1'
    `;
    assert.deepEqual(first[0], {
      custom: 1,
      duration: "merged",
      pending: 0,
      failure: "lint",
      stopped: null,
      third: "merged",
    });
    const plans = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE ${sql.literal(PULL_REQUEST_WATCH_CANDIDATE_CONDITION)}
      ORDER BY updated_at, thread_id
    `;
    assert.isTrue(plans.some((row) => row.detail.includes("threads_pull_request_watch_idx")));
    assert.isFalse(plans.some((row) => row.detail.includes("TEMP B-TREE")));
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = '{"pullRequests":[{"watch":{"checksPending":false}}]}' WHERE thread_id = 't-3'`;
    assert.lengthOf(yield* runV2Migrations(), 0);
    const later =
      yield* sql`SELECT json_extract(payload_json, '$.pullRequests[0].watch.until') AS duration FROM orchestration_v2_projection_threads WHERE thread_id = 't-3'`;
    assert.isNull(later[0]?.duration);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
