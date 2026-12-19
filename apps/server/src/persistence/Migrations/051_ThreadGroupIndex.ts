import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Include archived threads. Ungrouping or renaming must also apply after restore.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_group_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END,
      thread_id
    )
    WHERE deleted_at IS NULL AND
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END IS NOT NULL
  `;
});
