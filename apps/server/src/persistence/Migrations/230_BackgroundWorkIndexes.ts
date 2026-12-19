import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep-awake rechecks on work transitions. Keep historical payloads out of
  // these reads, even on machines with years of settled threads.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_threads_pending_tasks_idx
    ON orchestration_v2_projection_provider_threads(thread_id)
    WHERE (CASE WHEN json_valid(payload_json)
           THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
           ELSE 0 END)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_pull_requests_idx
    ON orchestration_v2_projection_threads(thread_id)
    WHERE deleted_at IS NULL AND archived_at IS NULL
      AND (CASE WHEN json_valid(payload_json)
           THEN json_type(payload_json, '$.pullRequests[0]')
           END) IS NOT NULL
  `;
});
