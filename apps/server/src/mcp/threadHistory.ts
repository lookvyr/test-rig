import {
  idleCompactionOf,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type OrchestratorMcpThreadListItem,
  type OrchestratorMcpThreadListResult,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadTimelineItem,
  type ThreadId,
} from "@t3tools/contracts";
import { fileChangeOperation } from "@t3tools/shared/toolActivity";
import * as DateTime from "effect/DateTime";
import { hasPrivateToolDetails } from "../orchestration-v2/privateToolActivity.ts";
import { graphemePrefix, graphemeSegmenter } from "../utils/graphemePrefix.ts";

const COMMAND_PREFIX = "$ ";
export const THREAD_READ_TRUNCATED_NOTE =
  "Some items are cut off (`textTruncated`). For the rest, raise `maxCharsPerItem`, or read again with that `itemId` and `textOffset=nextTextOffset`.";
// Claude Code saves MCP results over ~25k tokens to a file instead of showing them. Bytes, not
// chars: CJK text runs near one token per char, which a char budget lets through at 30k tokens.
const THREAD_RESULT_MAX_BYTES = 30_000;

function jsonText(value: unknown, protectToolFields = false): string {
  try {
    if (!protectToolFields) return JSON.stringify(value, null, 2);
    return JSON.stringify(
      value,
      (key, nested: unknown) =>
        /^(?:authorization|password|secret|secretRef|secretValue|accessToken|refreshToken|apiKey|clientSecret|token)$/iu.test(
          key.replaceAll("_", "").replaceAll("-", ""),
        )
          ? "[withheld]"
          : nested,
      2,
    );
  } catch {
    return protectToolFields ? "[unavailable]" : String(value);
  }
}

function turnItemText(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "notification":
      return [item.summary, item.detail].filter((part) => part !== undefined).join("\n");
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return item.text;
    case "proposed_plan":
      return item.markdown;
    case "todo_list":
      return [item.explanation, ...item.steps.map((step) => `[${step.status}] ${step.text}`)]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "user_input_request": {
      if (item.questionAnswer === undefined) return jsonText(item.questions);
      const publicIds = new Set(
        item.questions.filter((question) => !question.isSecret).map((question) => question.id),
      );
      const answers = Object.fromEntries(
        Object.entries(item.questionAnswer.answers).filter(([id]) => publicIds.has(id)),
      );
      const attachmentsByQuestionId = Object.fromEntries(
        Object.entries(item.questionAnswer.attachmentsByQuestionId).flatMap(
          ([questionId, attachments]) =>
            !publicIds.has(questionId) || attachments === undefined || attachments.length === 0
              ? []
              : [
                  [
                    questionId,
                    attachments.map(({ type, id, name, mimeType, sizeBytes }) => ({
                      type,
                      id,
                      name,
                      mimeType,
                      sizeBytes,
                    })),
                  ],
                ],
        ),
      );
      return jsonText({
        answers,
        ...(Object.keys(attachmentsByQuestionId).length === 0 ? {} : { attachmentsByQuestionId }),
        questions: item.questions,
      });
    }
    case "file_change":
      return [
        item.fileName,
        item.additions === undefined && item.deletions === undefined
          ? undefined
          : `+${item.additions ?? 0} -${item.deletions ?? 0}`,
        item.diffStr ?? item.newStr,
      ]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "command_execution":
      return [COMMAND_PREFIX + item.input, item.output]
        .filter((line): line is string => line !== undefined)
        .join("\n");
    case "file_search":
      return jsonText({ pattern: item.pattern, results: item.results });
    case "web_search":
      return jsonText({ patterns: item.patterns, results: item.results });
    case "secret_request":
      return `${item.label}: ${item.secretStatus}`;
    case "approval_request":
      return item.prompt ?? item.requestKind;
    case "checkpoint":
      return jsonText(item.files);
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
      return item.message;
    case "error":
      return item.failure.message;
    case "compaction":
      return item.summary ?? null;
    case "handoff":
      return item.summary ?? `${item.strategy} handoff to ${item.toProviderInstanceId}`;
    case "fork":
      return `Forked to thread ${item.targetThreadId}.`;
    case "thread_created":
      return `Created thread ${item.targetThreadId} with ${item.targetProviderInstanceId} (${item.targetModel}).`;
    case "subagent":
      return item.result ?? item.progress ?? item.prompt;
    case "dynamic_tool":
      // A supplied value or single-use handle for a secret must not be recoverable via history.
      if (hasPrivateToolDetails(item.toolName)) return jsonText({ toolName: item.toolName });
      return jsonText({ toolName: item.toolName, input: item.input, output: item.output }, true);
  }
}

/** Keep the cursor in UTF-16 units and avoid splitting a grapheme. A single large
 * cluster still advances, even for a one-character page. */
function textPageEnd(text: string | null, offset: number, maxChars: number) {
  const end = offset + maxChars;
  if (text === null || end >= text.length) return end;
  const rest = text.slice(offset);
  const length = graphemePrefix(rest, maxChars).length;
  return offset + (length || graphemeSegmenter().segment(rest).containing(0)!.segment.length);
}

function textPageStart(text: string | null, offset: number) {
  if (text === null || offset <= 0 || offset >= text.length) return offset;
  if (
    text.charCodeAt(offset - 1) < 128 &&
    text.charCodeAt(offset) < 128 &&
    !(text[offset - 1] === "\r" && text[offset] === "\n")
  )
    return offset;
  return graphemeSegmenter()
    .segment(text.slice(0, offset + 2))
    .containing(offset)!.index;
}

function commandPage(
  item: Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
  text: string,
  offset: number,
  end: number,
) {
  // The transcript cursor includes the "$ " prompt and the separating newline.
  const inputEnd = COMMAND_PREFIX.length + item.input.length;
  return {
    commandInput: text.slice(Math.max(offset, COMMAND_PREFIX.length), Math.min(end, inputEnd)),
    ...(item.output !== undefined && end > inputEnd
      ? { commandOutput: text.slice(Math.max(offset, inputEnd + 1), end) }
      : {}),
  };
}

function timelineItem(input: {
  readonly row: OrchestrationV2ThreadProjection["visibleTurnItems"][number];
  readonly maxChars: number;
  readonly textOffset?: number;
  readonly messagesByThreadId: ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection["messages"]>;
}): OrchestratorMcpThreadTimelineItem {
  const { item } = input.row;
  const text = turnItemText(item);
  const offset = textPageStart(text, input.textOffset ?? 0);
  const end = textPageEnd(text, offset, input.maxChars);
  const textTruncated = text !== null && text.length > end;
  const operation =
    input.row.item.type === "file_change" ? fileChangeOperation(input.row.item) : undefined;
  const messageId =
    input.row.item.type === "user_message" || input.row.item.type === "assistant_message"
      ? input.row.item.messageId
      : null;
  const message =
    messageId === null
      ? undefined
      : input.messagesByThreadId
          .get(input.row.sourceThreadId)
          ?.find((candidate) => candidate.id === messageId);
  const activity = input.row.item;
  const description =
    offset === 0 && activity.type === "command_execution" && activity.description !== undefined
      ? activity.description
      : undefined;
  const descriptionEnd = textPageEnd(description ?? null, 0, input.maxChars);
  return {
    position: input.row.position,
    visibility: input.row.visibility,
    sourceThreadId: input.row.sourceThreadId,
    itemId: input.row.sourceItemId,
    ...(input.row.item.type === "subagent" ? { subagentId: input.row.item.subagentId } : {}),
    runId: input.row.item.runId,
    messageId,
    createdBy:
      message === undefined ? null : idleCompactionOf(message) ? "system" : message.createdBy,
    creationSource: message?.creationSource ?? null,
    ...(message?.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
    type: input.row.item.type,
    ...(operation === undefined ? {} : { fileOperation: operation }),
    status: input.row.item.status,
    title: input.row.item.title,
    ...(description === undefined
      ? {}
      : { commandDescription: description.slice(0, descriptionEnd) }),
    ...(description !== undefined && description.length > descriptionEnd
      ? { commandDescriptionTruncated: true }
      : {}),
    text: text === null ? null : text.slice(offset, end),
    ...(item.type === "command_execution" && text !== null
      ? commandPage(item, text, offset, end)
      : {}),
    textTruncated,
    nextTextOffset: textTruncated ? end : null,
    updatedAt: DateTime.formatIso(input.row.item.updatedAt),
  };
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** The longest prefix length in [low, high] that `fits`, or `low - 1`. */
function longestFitting(low: number, high: number, fits: (length: number) => boolean): number {
  let best = low - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/** The item with its text cut, and an oversized title too, until its JSON fits `maxBytes`. */
function timelineItemWithin(
  input: Parameters<typeof timelineItem>[0],
  maxBytes: number,
): OrchestratorMcpThreadTimelineItem {
  const longestText = (title: string | null) => {
    const withText = (maxChars: number) => ({ ...timelineItem({ ...input, maxChars }), title });
    const chars = longestFitting(2, input.maxChars - 1, (n) => jsonBytes(withText(n)) <= maxBytes);
    return withText(Math.max(chars, 1));
  };
  const item = longestText(input.row.item.title);
  const title = item.title;
  if (title === null || jsonBytes(item) <= maxBytes) return item;
  // Half the budget for the title keeps `textOffset` pages of the text useful.
  const cutTitle = (chars: number) =>
    title.slice(0, chars === 0 ? 0 : textPageEnd(title, 0, chars));
  const titleChars = longestFitting(
    1,
    title.length - 1,
    (n) => jsonBytes({ ...item, title: cutTitle(n) }) <= maxBytes / 2,
  );
  return longestText(cutTitle(Math.max(titleChars, 0)));
}

/**
 * The items, read from the end the caller pages toward, whose result fits
 * THREAD_RESULT_MAX_BYTES; `start` is the first kept index. Never empty for a non-empty page.
 */
export function timelineItemsWithinBudget(
  envelope: Omit<OrchestratorMcpThreadReadResult, "items">,
  inputs: ReadonlyArray<Parameters<typeof timelineItem>[0]>,
  newestFirst: boolean,
): { readonly items: Array<OrchestratorMcpThreadTimelineItem>; readonly start: number } {
  // An oversized envelope (say, a huge thread title) must not starve items to one char per read.
  const budget = Math.max(
    THREAD_RESULT_MAX_BYTES - jsonBytes({ ...envelope, items: [] }),
    THREAD_RESULT_MAX_BYTES / 2,
  );
  const items: Array<OrchestratorMcpThreadTimelineItem> = [];
  let bytes = 0;
  for (const input of newestFirst ? inputs.toReversed() : inputs) {
    const item = timelineItem(input);
    bytes += jsonBytes(item) + (items.length === 0 ? 0 : 1);
    if (bytes <= budget) {
      items.push(item);
      continue;
    }
    if (items.length === 0) items.push(timelineItemWithin(input, budget));
    break;
  }
  return newestFirst
    ? { items: items.toReversed(), start: inputs.length - items.length }
    : { items, start: 0 };
}

/**
 * How many leading rows of a thread list page fit THREAD_RESULT_MAX_BYTES. Never zero for a
 * non-empty page, so paging always moves on.
 */
export function threadListRowsWithinBudget(
  envelope: Omit<OrchestratorMcpThreadListResult, "threads" | "nextCursor">,
  rows: ReadonlyArray<OrchestratorMcpThreadListItem>,
): number {
  // The page ends with `null` or a cursor below `total`: count the wider of the two.
  let bytes = Math.max(
    jsonBytes({ ...envelope, threads: [], nextCursor: null }),
    jsonBytes({ ...envelope, threads: [], nextCursor: envelope.total }),
  );
  let count = 0;
  for (const row of rows) {
    bytes += jsonBytes(row) + (count === 0 ? 0 : 1);
    if (count > 0 && bytes > THREAD_RESULT_MAX_BYTES) break;
    count += 1;
  }
  return count;
}
