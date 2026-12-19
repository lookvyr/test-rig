import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

// Only live settlement events enqueue work. Historical settlements must not
// launch user scripts on upgrade or when projections are rebuilt.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE pending_settle_scripts (
      thread_id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      settled_at TEXT NOT NULL
    )
  `;
});
