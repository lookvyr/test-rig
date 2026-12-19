import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // NULL remains readable for legacy rows inserted by an older writer.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN thread_mode TEXT`;
  yield* sql`
    UPDATE scheduled_tasks SET thread_mode = CASE
      WHEN thread_id IS NULL THEN 'new_thread'
      WHEN fresh_session = 1 THEN 'fresh_session'
      ELSE 'continue'
    END
  `;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN send_mode TEXT NOT NULL DEFAULT 'queue'`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN gate_script TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN last_run_queued INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN pending_outcome_thread_id TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN pending_outcome_message_id TEXT`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_thread ON scheduled_tasks(thread_id)
    WHERE thread_id IS NOT NULL`;
});
