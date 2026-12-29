import { sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  DELEGATED_TASK_MESSAGE_CONDITION,
  UNSETTLED_SUBAGENT_CONDITION,
} from "../../orchestration-v2/delegatedTaskReads.ts";

const readCall = Schema.decodeSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.Unknown])),
);

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Keep the broad inline marker in sync with ProjectionStore. The narrower flag
  // lets a paged transcript skip failures without hydrating every tool result.
  yield* sql`
    ALTER TABLE orchestration_v2_projection_turn_items
    ADD COLUMN inline_work_output INTEGER NOT NULL DEFAULT 0
  `;
  yield* sql`
    ALTER TABLE orchestration_v2_projection_turn_items
    ADD COLUMN has_sent_message INTEGER NOT NULL DEFAULT 0
  `;
  yield* sql`
    UPDATE orchestration_v2_projection_turn_items
    SET inline_work_output = 1
    WHERE type = 'dynamic_tool' AND (
      payload_json LIKE '%htmlRender%' OR payload_json LIKE '%"viewedImagePath"%'
      OR payload_json LIKE '%"toolName":"%delegate_task"%'
      OR payload_json LIKE '%"toolName":"%send_to_user"%'
      OR payload_json LIKE '%sentMessage%')
  `;

  // Only parse successful send candidates, in small pages. Never copy the
  // original arguments or the reply into a second persisted transcript.
  let after = 0;
  for (;;) {
    const batch = yield* sql<{ readonly rowid: number; readonly call: string }>`
      SELECT rowid, json_extract(payload_json, '$.toolName', '$.output') AS call
      FROM orchestration_v2_projection_turn_items
      WHERE rowid > ${after} AND inline_work_output = 1 AND status = 'completed'
        AND CASE WHEN json_valid(payload_json)
          THEN json_type(payload_json, '$.toolName') = 'text'
            AND json_extract(payload_json, '$.toolName') LIKE '%send_to_user%' END
      ORDER BY rowid LIMIT 64
    `;
    const last = batch.at(-1);
    if (last === undefined) break;
    after = last.rowid;
    const sent = batch.flatMap((row) => {
      const [toolName, output] = readCall(row.call);
      return sentMessageFromToolItem({ toolName, output }) === undefined ? [] : [row.rowid];
    });
    if (sent.length > 0) {
      yield* sql`
        UPDATE orchestration_v2_projection_turn_items
        SET has_sent_message = 1 WHERE rowid IN ${sql.in(sent)}
      `;
    }
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_sent_message_idx
    ON orchestration_v2_projection_turn_items(updated_at DESC, turn_item_id, thread_id, run_id)
    WHERE has_sent_message = 1
  `;

  // Timeline metadata should not read through large tool results to reach the
  // new flags. Only window queries opt in with the nonnegative marker predicate.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_window_ordinal_idx
    ON orchestration_v2_projection_turn_items(
      thread_id, ordinal, turn_item_id, run_id, type, status, node_id, inline_work_output, has_sent_message
    )
    WHERE inline_work_output >= 0
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_request_idx
    ON orchestration_v2_projection_turn_items(thread_id, json_extract(payload_json, '$.requestId'))
    WHERE type IN ('user_input_request', 'approval_request') AND json_valid(payload_json)
  `;

  // The guarded expressions match the family and worktree shell reads.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_root_thread_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_parent_thread_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.parentThreadId') END
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_worktree_path_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_last_executed_idx
    ON orchestration_v2_projection_runs(
      thread_id, (completed_at IS NULL) DESC, completed_at DESC, ordinal DESC, run_id DESC
    )
    WHERE status <> 'queued'
      AND NOT (status = 'cancelled' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.startedAt') END) IS NULL)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_pending_delivery_idx
    ON orchestration_v2_projection_runs(thread_id, run_id)
    WHERE CASE WHEN json_valid(payload_json)
      THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
      ELSE 0 END
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_delegated_task_idx
    ON orchestration_v2_projection_runs(thread_id, json_extract(payload_json, '$.delegatedTaskId'))
    WHERE json_valid(payload_json) AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
  `;
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_delegated_task_idx
    ON orchestration_v2_projection_messages(thread_id, created_at, message_id)
    WHERE ${DELEGATED_TASK_MESSAGE_CONDITION}
  `);
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_unsettled_idx
    ON orchestration_v2_projection_subagents(thread_id)
    WHERE ${UNSETTLED_SUBAGENT_CONDITION}
  `);
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_thread_run_idx
    ON orchestration_v2_projection_subagents(thread_id, run_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_attempt_idx
    ON orchestration_v2_projection_provider_turns(run_attempt_id)
  `;
});
