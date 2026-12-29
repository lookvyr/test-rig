import {
  type OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { SEND_TO_USER_TOOL_NAME, visibleMessageItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import { hasPrivateToolDetails } from "./privateToolActivity.ts";

const HISTORY_TYPES: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  "user_message",
  "assistant_message",
  "command_execution",
  "dynamic_tool",
  "web_search",
  "error",
  "run_interrupt_result",
  "file_change",
  "proposed_plan",
];

const COMMAND_CHARS = 2_000;
const encodeRowIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.Number)));
const encodeRunIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeItem = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2TurnItemJson));

// A small V8 slice can otherwise retain a whole command payload through selection.
const copyText = (value: string) => Buffer.from(value, "utf16le").toString("utf16le");

function commandPrefix(text: string) {
  return text.length <= COMMAND_CHARS
    ? text
    : copyText(text.slice(0, COMMAND_CHARS).replace(/[\uD800-\uDBFF]$/u, "") + "\n[truncated]");
}

export function isHandoffToolReference(toolName: string | null) {
  // A failed send must never masquerade as a reply or re-enter history as a reference.
  if (toolName === null || hasPrivateToolDetails(toolName)) return false;
  return !(resolveT3McpToolId(toolName) ?? toolName.trim().toLowerCase()).endsWith(
    SEND_TO_USER_TOOL_NAME,
  );
}

/** Count complete command output when estimating what the native thread already holds. */
export function nativeHandoffItem(item: OrchestrationV2TurnItem) {
  return item.type === "command_execution" ? item : compactHandoffItem(item);
}

/** Retain recoverable references, never raw tool arguments, result envelopes or file diffs. */
export function compactHandoffItem(
  item: OrchestrationV2TurnItem,
  mode: "turn-start" | "all" = "turn-start",
): OrchestrationV2TurnItem | undefined {
  switch (item.type) {
    case "command_execution": {
      const { input, title, output } = item;
      return {
        ...item,
        input: commandPrefix(input),
        title: title === null ? null : commandPrefix(title),
        ...(output !== undefined && output.length > COMMAND_CHARS
          ? {
              output: copyText(
                "[truncated]\n" + output.slice(-COMMAND_CHARS).replace(/^[\uDC00-\uDFFF]/u, ""),
              ),
            }
          : {}),
      };
    }
    case "file_change": {
      const { diffStr: _diff, oldStr: _old, newStr: _new, ...paths } = item;
      return paths;
    }
    case "web_search":
      return item.results === undefined
        ? item
        : {
            ...item,
            results: item.results.map(({ url }) => (url === undefined ? {} : { url })),
          };
    case "dynamic_tool": {
      const sent = visibleMessageItem(item);
      if (sent !== undefined) return sent;
      if (!isHandoffToolReference(item.toolName)) return undefined;
      const { output: _output, ...tool } = item;
      return { ...tool, title: null, input: null };
    }
    case "secret_request":
      return undefined;
    case "reasoning":
      return mode === "all" ? { ...item, text: "" } : undefined;
    case "subagent": {
      const { progress: _progress, ...task } = item;
      return mode === "all" ? { ...task, prompt: "", result: null } : undefined;
    }
    default:
      // Forks need the item identities for visibility, including interrupt requests.
      return mode === "all" || HISTORY_TYPES.includes(item.type) ? item : undefined;
  }
}

/**
 * Sort only keys. An estimate can stop as soon as it fills the window. A single
 * transaction keeps rowids stable, and one oversized item gets a page of its own.
 */
export function visitHandoffHistory(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runIds: ReadonlyArray<RunId | null> | undefined,
  mode: "turn-start" | "all",
  visit: (item: OrchestrationV2TurnItem) => void,
  done: () => boolean = () => false,
) {
  return sql.withTransaction(
    Effect.gen(function* () {
      if (runIds?.length === 0 || done()) return;
      const selected = runIds?.filter((id) => id !== null);
      const selection =
        selected === undefined
          ? sql``
          : selected.length === 0
            ? sql`AND run_id IS NULL`
            : sql`AND (run_id IN (SELECT value FROM json_each(${encodeRunIds(selected)}))
          ${runIds?.includes(null) ? sql`OR run_id IS NULL` : sql``})`;
      const keys = yield* sql<{ rowid: number; bytes: number }>`
      SELECT rowid, octet_length(payload_json) AS bytes
      FROM orchestration_v2_projection_turn_items
      ${runIds === undefined ? sql`` : sql`INDEXED BY orchestration_v2_projection_turn_items_thread_run_idx`}
      WHERE thread_id = ${threadId}
        ${mode === "all" ? sql`` : sql`AND type IN ${sql.in(HISTORY_TYPES)}`}
        ${selection}
      ORDER BY ordinal, turn_item_id
    `;
      for (let start = 0; start < keys.length && !done();) {
        const ids: number[] = [];
        let bytes = 0;
        while (start < keys.length && ids.length < 1024) {
          const key = keys[start]!;
          if (ids.length > 0 && bytes + key.bytes > 4 * 1024 * 1024) break;
          ids.push(key.rowid);
          bytes += key.bytes;
          start++;
        }
        const rows = yield* sql<{ rowid: number; payload_json: string }>`
        SELECT rowid, CASE
          WHEN has_sent_message = 1 THEN json_set(payload_json, '$.input', NULL, '$.title', NULL)
          WHEN type = 'dynamic_tool' THEN json_remove(json_set(payload_json, '$.input', NULL, '$.title', NULL), '$.output')
          WHEN type = 'file_change' THEN json_remove(payload_json, '$.diffStr', '$.oldStr', '$.newStr')
          ELSE payload_json END AS payload_json
        FROM orchestration_v2_projection_turn_items
        WHERE rowid IN (SELECT value FROM json_each(${encodeRowIds(ids)}))
      `;
        const byId = new Map(rows.map((row) => [row.rowid, row.payload_json]));
        for (const id of ids) {
          if (done()) return;
          visit(yield* decodeItem(byId.get(id)));
        }
      }
    }),
  );
}
