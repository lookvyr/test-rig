import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { PULL_REQUEST_WATCH_CANDIDATE_CONDITION } from "../../orchestration-v2/pullRequestWatch.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_pull_request_watch_idx
    ON orchestration_v2_projection_threads(updated_at, thread_id)
    WHERE ${PULL_REQUEST_WATCH_CANDIDATE_CONDITION}
  `);

  // Before the checks default, every active watch held Working through merge.
  // Keep that promise without rewriting history, ended watches or unrelated thread fields.
  yield* sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(payload_json, '$.pullRequests', (
      SELECT json_group_array(json(
        CASE WHEN json_type(link.value, '$.watch') = 'object'
               AND json_type(link.value, '$.watch.until') IS NULL
          THEN json_set(link.value, '$.watch.until', 'merged')
          ELSE link.value END
      ))
      FROM json_each(payload_json, '$.pullRequests') AS link
    ))
    WHERE ${sql.literal(PULL_REQUEST_WATCH_CANDIDATE_CONDITION)}
      AND EXISTS (
        SELECT 1 FROM json_each(CASE WHEN json_valid(payload_json) THEN payload_json END, '$.pullRequests') AS link
        WHERE json_type(link.value, '$.watch') = 'object'
          AND json_type(link.value, '$.watch.until') IS NULL
      )
  `;
});
