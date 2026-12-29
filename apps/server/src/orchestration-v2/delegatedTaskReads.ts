import {
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

/**
 * A user message that marks its run as a monitor update or a delegated-completion wake: what
 * `delegatedTaskProgress` and `delegatedTaskRuns` read. The partial index on it is only used when
 * the read spells this text the same way.
 */
export const DELEGATED_TASK_MESSAGE_CONDITION = `role = 'user' AND json_valid(payload_json) AND (
  json_extract(payload_json, '$.notification.source.kind') = 'monitor'
  OR json_extract(payload_json, '$.delegatedCompletion') IS NOT NULL
)`;

// Alongside these rows, commands also need ended tasks whose run is still active.
// Keep this predicate and the sparse index identical to skip historical prompts.
const delivery =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.completionDelivery.state') END";
export const UNSETTLED_SUBAGENT_CONDITION = `(
  status IN ('idle', 'pending', 'running', 'waiting')
  OR (${delivery} IS NULL AND origin = 'app_owned')
  OR ${delivery} IN ('pending', 'claimed')
)`;

export function isDelegatedTaskMessage(message: OrchestrationV2ConversationMessage) {
  return (
    message.role === "user" &&
    (message.notification?.source.kind === "monitor" || message.delegatedCompletion !== undefined)
  );
}

function isLiveRun(run: OrchestrationV2Run) {
  return ["queued", "preparing", "starting", "running", "waiting"].includes(run.status);
}

export function unsettledSubagentFilter(runs: ReadonlyArray<OrchestrationV2Run>) {
  const active = new Set(runs.filter(isLiveRun).map((run) => run.id));
  return (task: OrchestrationV2Subagent) =>
    ["idle", "pending", "running", "waiting"].includes(task.status) ||
    (task.runId !== null && active.has(task.runId)) ||
    (task.completionDelivery === undefined
      ? task.origin === "app_owned"
      : ["pending", "claimed"].includes(task.completionDelivery.state));
}

const encodeTaskIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(NodeId)));

interface TaskWindow {
  readonly taskIds: ReadonlyArray<NodeId>;
  readonly windowSize: number;
}

/** Wakes can chain. Follow their parent links once and hydrate the resulting IDs together. */
export function includeDelegatedWakes(
  selected: ReadonlyArray<RunId>,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
) {
  const wakes = new Map<RunId, RunId[]>();
  for (const message of messages) {
    if (message.runId === null || message.delegatedCompletion === undefined) continue;
    const parent = message.delegatedCompletion.parentRunId;
    const children = wakes.get(parent);
    if (children === undefined) wakes.set(parent, [message.runId]);
    else children.push(message.runId);
  }
  const ids = new Set(selected);
  // Set iteration visits newly inserted ids and guards against cycles.
  for (const id of ids) {
    for (const child of wakes.get(id) ?? []) ids.add(child);
  }
  return [...ids];
}

/** Matches the last-executed index in migration 057, including the cancellation predicate. */
export function lastExecutedRuns(sql: SqlClient.SqlClient, threadId: ThreadId, limit: number) {
  return sql<{ run_id: string; completed_at: string | null }>`
      SELECT run_id, completed_at FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId}
        AND status <> 'queued'
        AND NOT (status = 'cancelled' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.startedAt') END) IS NULL)
      ORDER BY (completed_at IS NULL) DESC, completed_at DESC, ordinal DESC, run_id DESC
      LIMIT ${limit}
    `;
}

/** Tasks that ended before the recent window may still own a result. */
export function readDelegatedRunIds(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  { taskIds, windowSize }: TaskWindow,
) {
  return Effect.gen(function* () {
    const window = yield* lastExecutedRuns(sql, threadId, windowSize);
    const last = window.length < windowSize ? undefined : window.at(-1);
    // If unfinished runs fill the window, no completion time bounds it.
    const rest = yield* last?.completed_at === null
      ? sql<{ run_id: string }>`
        SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}
      `
      : sql<{ run_id: string }>`
        SELECT run_id FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
        UNION ALL
        SELECT run_id FROM orchestration_v2_projection_runs
          INDEXED BY orchestration_v2_projection_runs_delegated_task_idx
        WHERE thread_id = ${threadId} AND json_valid(payload_json)
          AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
          AND json_extract(payload_json, '$.delegatedTaskId') IN (SELECT value FROM json_each(${encodeTaskIds(taskIds)}))
        UNION ALL
        SELECT run_id FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status = 'cancelled'
          ${last === undefined ? sql`` : sql`AND (completed_at IS NULL OR completed_at >= ${last.completed_at})`}
      `;
    return {
      ids: [...window, ...rest].map((row) => RunId.make(row.run_id)),
      floorId: last?.completed_at == null ? undefined : RunId.make(last.run_id),
    };
  });
}

export function delegatedChildControlsFromProjection(
  projection: OrchestrationV2ThreadProjection,
  { taskIds, windowSize }: TaskWindow,
) {
  const ended = (run: OrchestrationV2Run) =>
    run.completedAt === null ? Infinity : DateTime.toEpochMillis(run.completedAt);
  const window = projection.runs
    .filter(
      (run) => run.status !== "queued" && !(run.status === "cancelled" && run.startedAt === null),
    )
    .toSorted((a, b) => ended(b) - ended(a) || b.ordinal - a.ordinal)
    .slice(0, windowSize);
  const last = window.length < windowSize ? undefined : window.at(-1);
  const runsFloor = last?.completedAt === null ? undefined : last;
  const messages = projection.messages.filter(isDelegatedTaskMessage);
  const selected = projection.runs.filter(
    (run) =>
      runsFloor === undefined ||
      isLiveRun(run) ||
      (run.status === "cancelled" && ended(run) >= ended(runsFloor)) ||
      (run.delegatedTaskId !== undefined && taskIds.includes(run.delegatedTaskId)),
  );
  const ids = new Set(
    includeDelegatedWakes(
      [...window, ...selected].map((run) => run.id),
      messages,
    ),
  );
  const attempts = projection.attempts.filter((attempt) => ids.has(attempt.runId));
  const attemptIds = new Set(attempts.map((attempt) => attempt.id));
  return {
    thread: projection.thread,
    runs: projection.runs
      .filter((run) => ids.has(run.id))
      .toSorted((a, b) => a.ordinal - b.ordinal),
    runsFloor,
    messages,
    subagents: projection.subagents.filter(unsettledSubagentFilter(projection.runs)),
    providerThreads: projection.providerThreads,
    turnItems: projection.turnItems.filter(
      (item) =>
        item.status === "pending" && (item.type === "user_message" || item.type === "notification"),
    ),
    attempts,
    providerTurns: projection.providerTurns.filter(
      (turn) => turn.runAttemptId !== null && attemptIds.has(turn.runAttemptId),
    ),
  };
}

/** Stop must still reach work that outlived its initiating run. */
export function readStopRunIds(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  keep: ReadonlyArray<RunId>,
) {
  return Effect.gen(function* () {
    const rows = yield* sql<{ run_id: string }>`
      SELECT run_id FROM orchestration_v2_projection_runs
        INDEXED BY orchestration_v2_projection_runs_recovery_idx
      WHERE thread_id = ${threadId} AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      UNION ALL
      SELECT run_id FROM orchestration_v2_projection_runs
        INDEXED BY orchestration_v2_projection_runs_last_executed_idx
      WHERE thread_id = ${threadId} AND (completed_at IS NULL) = 1 AND status <> 'queued'
        AND NOT (status = 'cancelled' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.startedAt') END) IS NULL)
      UNION ALL
      SELECT run_id FROM (
        SELECT run_id FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND status <> 'queued' ORDER BY ordinal DESC LIMIT 1
      )
      UNION ALL
      SELECT run_id FROM (${lastExecutedRuns(sql, threadId, 1)})
      UNION ALL
      SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND CASE WHEN json_valid(payload_json)
        THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
        ELSE 0 END
      UNION ALL
      SELECT substr(effect_id, length('effect:restart-continuation:') + 1)
      FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${threadId} AND status IN ('pending', 'running')
        AND effect_type = 'provider-runtime.continue'
        AND effect_id GLOB 'effect:restart-continuation:*'
    `;
    return [...new Set([...keep, ...rows.map((row) => RunId.make(row.run_id))])];
  });
}
