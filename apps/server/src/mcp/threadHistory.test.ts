import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ConversationMessage,
  type OrchestratorMcpThreadReadResult,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { v2ThreadShell as shell, v2Now } from "../orchestration-v2/testkit/fixtures.ts";
import { timelineItemsWithinBudget, threadListRowsWithinBudget } from "./threadHistory.ts";

const thread = {
  threadId: shell.id,
  projectId: shell.projectId,
  title: shell.title,
  createdBy: shell.createdBy,
  creationSource: shell.creationSource,
  status: "idle",
  latestRunId: null,
  activeRunId: null,
  providerInstanceId: shell.providerInstanceId,
  model: shell.modelSelection.model,
  runtimeMode: shell.runtimeMode,
  interactionMode: shell.interactionMode,
  linkedPullRequest: null,
  titleRegeneration: null,
  branch: null,
  worktreePath: null,
  parentThreadId: null,
  relationshipToParent: null,
  runCount: 0,
  itemCount: 1,
  pendingRequestCount: 0,
  archived: false,
  settled: false,
  settledAt: null,
  snoozed: false,
  snoozedUntil: null,
  createdAt: DateTime.formatIso(v2Now),
  updatedAt: DateTime.formatIso(v2Now),
} satisfies OrchestratorMcpThreadReadResult["thread"];
const envelope = { thread, recentRuns: [], nextPosition: null, hasMore: false };
const base = {
  id: TurnItemId.make("row"),
  threadId: shell.id,
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  startedAt: v2Now,
  completedAt: v2Now,
  updatedAt: v2Now,
};
function input(
  item: OrchestrationV2TurnItem,
  maxChars = 20_000,
  textOffset = 0,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [],
) {
  return {
    row: {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: shell.id,
      sourceItemId: item.id,
      item,
    },
    maxChars,
    textOffset,
    messagesByThreadId: new Map([[shell.id, messages]]),
  };
}
function read(...args: Parameters<typeof input>) {
  return timelineItemsWithinBudget(envelope, [input(...args)], false).items[0]!;
}

it("exposes the workflow coordinator and the thread that sent a message", () => {
  const subagentId = NodeId.make("coordinator");
  const child = read({
    ...base,
    type: "subagent",
    subagentId,
    origin: "provider_native",
    driver: ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: shell.providerInstanceId,
    childThreadId: null,
    prompt: "Summarize",
    result: null,
  });
  assert.equal(child.subagentId, subagentId);
  assert.equal(child.itemId, base.id);
  const messageId = MessageId.make("followup");
  const senderThreadId = ThreadId.make("caller");
  const sent = read(
    {
      ...base,
      type: "user_message",
      messageId,
      createdBy: "agent",
      creationSource: "mcp",
      inputIntent: "steer",
      text: "Continue",
      attachments: [],
    },
    500,
    0,
    [
      {
        id: messageId,
        threadId: shell.id,
        runId: null,
        nodeId: null,
        role: "user",
        text: "Continue",
        attachments: [],
        streaming: false,
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId,
        createdAt: v2Now,
        updatedAt: v2Now,
      },
    ],
  );
  assert.equal(sent.senderThreadId, senderThreadId);
});

it("pages a command and its output on grapheme boundaries", () => {
  const cmd = {
    ...base,
    type: "command_execution" as const,
    input: "echo 👨‍👩‍👦",
    output: "e\u0301\r\n🚀",
    description: "Smoke test",
  };
  let offset = 0,
    combined = "",
    command = "",
    output = "";
  for (let i = 0; i < 30; i++) {
    const part = read(cmd, 1, offset);
    if (offset === 0) {
      assert.equal(part.commandDescription, "S");
      assert.isTrue(part.commandDescriptionTruncated);
    } else assert.isUndefined(part.commandDescription);
    assert.lengthOf([...new Intl.Segmenter().segment(part.text!)], 1);
    combined += part.text;
    command += part.commandInput;
    output += part.commandOutput ?? "";
    if (!part.textTruncated) break;
    assert.isAbove(part.nextTextOffset!, offset);
    offset = part.nextTextOffset!;
  }
  assert.equal(command, cmd.input);
  assert.equal(output, cmd.output);
  assert.equal(combined, "$ " + cmd.input + "\n" + cmd.output);
  const file = read({
    ...base,
    type: "file_change",
    fileName: "new",
    changes: [{ path: "new", oldPath: "old", operation: "update" }],
  });
  assert.equal(file.fileOperation, "move");
});

it("shows prior answers while omitting secret values, private file data and secret tool payloads", () => {
  const item = read({
    ...base,
    type: "user_input_request",
    requestId: RuntimeRequestId.make("request"),
    questions: [
      { id: "name", header: "Name", question: "Which project?", options: [] },
      { id: "token", header: "Secret", question: "Key?", options: [], isSecret: true },
    ],
    questionAnswer: {
      requestId: "request",
      answers: { name: "Test Rig", token: "secret_answer" },
      attachmentsByQuestionId: {},
    },
  });
  assert.include(item.text!, "Test Rig");
  assert.notInclude(item.text!, "secret_answer");
  const tool = read({
    ...base,
    type: "dynamic_tool",
    toolName: "request_secret",
    input: { value: "private" },
    output: { secretRef: "one-use" },
  });
  assert.notInclude(tool.text!, "private");
  assert.notInclude(tool.text!, "one-use");
  const other = read({
    ...base,
    type: "dynamic_tool",
    toolName: "custom",
    input: { authorization: "private" },
    output: { nested: { api_key: "hidden" } },
  });
  assert.notInclude(other.text!, "private");
  assert.notInclude(other.text!, "hidden");
});

it("keeps the requested end of a page in the byte budget and always advances", () => {
  const rows = Array.from({ length: 20 }, (_, index) =>
    input({
      ...base,
      id: TurnItemId.make("row-" + index),
      type: "command_execution",
      input: "print",
      output: "界".repeat(1500),
    }),
  );
  for (const newest of [false, true]) {
    const { items, start } = timelineItemsWithinBudget(envelope, rows, newest);
    assert.isAbove(items.length, 0);
    assert.isBelow(items.length, rows.length);
    assert.equal(start, newest ? rows.length - items.length : 0);
    assert.equal(items[0]?.itemId, rows[start]!.row.sourceItemId);
    assert.isAtMost(Buffer.byteLength(JSON.stringify({ ...envelope, items })), 30000);
  }
  const oversized = read({
    ...base,
    type: "command_execution",
    input: "logs",
    output: "💡".repeat(20_000),
    title: "界".repeat(20_000),
  });
  assert.isTrue(oversized.textTruncated);
  assert.isAbove(oversized.nextTextOffset!, 0);
  assert.isAtMost(Buffer.byteLength(JSON.stringify({ ...envelope, items: [oversized] })), 30000);
  assert.equal(
    threadListRowsWithinBudget(
      { projectId: shell.projectId, currentThreadId: shell.id, total: 2 },
      [{ ...thread, title: "x".repeat(75_000) }, thread],
    ),
    1,
  );
});
