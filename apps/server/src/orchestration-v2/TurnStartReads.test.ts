import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  ContextTransferId,
  ContextHandoffId,
  ProviderThreadId,
  NodeId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Statement from "effect/unstable/sql/Statement";
import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { historicalMessage } from "./ContextHandoffBudget.ts";
import { createAttachmentId } from "../attachmentStore.ts";

const databaseLayer = Layer.mergeAll(
  SqlitePersistenceMemory,
  ProjectionStore.layer.pipe(Layer.provide(SqlitePersistenceMemory)),
);

it.effect.each(["sqlite", "memory"] as const)(
  "loads startup state without obsolete transcript payloads in %s",
  (storage) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:completion-reads");
      const runId = RunId.make("run:completion-reads");
      const messageId = MessageId.make("message:completion-reads");
      const instanceId = ProviderInstanceId.make("codex");
      const thread: OrchestrationV2AppThread = {
        id: threadId,
        projectId: ProjectId.make("project:completion-reads"),
        title: "Completion controls",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const run: OrchestrationV2Run = {
        id: runId,
        threadId,
        ordinal: 2,
        providerInstanceId: instanceId,
        modelSelection: thread.modelSelection,
        providerThreadId: null,
        userMessageId: messageId,
        rootNodeId: NodeId.make("startup:root"),
        activeAttemptId: null,
        status: "queued",
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const putThread = (value: OrchestrationV2AppThread) =>
        store.apply({
          id: EventId.make(`event:thread:${value.id}`),
          type: "thread.created",
          threadId: value.id,
          occurredAt: now,
          payload: value,
        });
      const putRun = (value: OrchestrationV2Run) =>
        store.apply({
          id: EventId.make(`event:run:${value.id}:${value.status}`),
          type: "run.updated",
          threadId,
          runId: value.id,
          occurredAt: now,
          payload: value,
        });
      yield* putThread(thread);
      yield* putRun(run);
      const scopeId = CheckpointScopeId.make("startup:shared-scope");
      yield* store.apply({
        id: EventId.make("startup:root-event"),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: run.rootNodeId!,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: run.rootNodeId!,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: scopeId,
          startedAt: null,
          completedAt: null,
        },
      });
      yield* store.apply({
        id: EventId.make("startup:scope-event"),
        type: "checkpoint-scope.created",
        threadId,
        occurredAt: now,
        payload: {
          id: scopeId,
          threadId,
          runId: RunId.make("run:old"),
          nodeId: NodeId.make("startup:earlier-root"),
          parentScopeId: null,
          providerThreadId: null,
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/repo/worktree",
          createdAt: now,
        },
      });
      const message = {
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "user" as const,
        text: "Continue",
        attachments: [],
        streaming: false,
        createdBy: "agent" as const,
        creationSource: "server" as const,
        createdAt: now,
        updatedAt: now,
        delegatedCompletion: { parentRunId: RunId.make("parent-run"), generation: 1, taskIds: [] },
      };
      yield* store.apply({
        id: EventId.make("event:input"),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: message,
      });
      const oldRunId = RunId.make("run:old");
      yield* putRun({ ...run, id: oldRunId, ordinal: 1, status: "completed" });
      const item = {
        id: TurnItemId.make("item:history"),
        threadId,
        runId: oldRunId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed" as const,
        title: "old command",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "command_execution" as const,
        input: "echo history",
        output: "historical result",
      };
      yield* store.apply({
        id: EventId.make("item-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: item,
      });
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO orchestration_v2_projection_messages
          (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
          VALUES ('obsolete-history', ${threadId}, NULL, NULL, 'assistant', 0,
            ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
            type, status, ordinal, updated_at, payload_json)
          VALUES ('obsolete-tool', ${threadId}, ${oldRunId}, NULL, NULL, NULL,
            'tool_call', 'completed', 2, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
        assert.equal((yield* Effect.exit(store.getThreadProjection(threadId)))._tag, "Failure");
      }
      const selected = yield* store.getThreadRecords(threadId, ["runs", "messages"], {
        runIds: [runId],
        messageIds: [messageId],
      });
      assert.deepEqual(Object.keys(selected).sort(), ["messages", "runs", "thread"]);
      assert.deepEqual(
        selected.runs.map((r) => r.id),
        [runId],
      );
      assert.deepEqual(
        selected.messages.map((m) => m.id),
        [messageId],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], { messageIds: [] })).messages,
        [],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunId: oldRunId,
        })).turnItems,
        [item],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunId: runId,
        })).turnItems,
        [],
      );
      assert.equal(yield* store.getNextTurnItemOrdinal(threadId), storage === "sqlite" ? 3 : 2);
      assert.equal(yield* store.getMessageCount(threadId), storage === "sqlite" ? 2 : 1);
      assert.equal(yield* store.getRunCount(threadId), 2);
      const recent = yield* store.getThreadRecords(threadId, ["runs"], {
        latestRunLimit: 1,
        runStatuses: ["running"],
      });
      assert.deepEqual(
        recent.runs.map((run) => run.id),
        [runId],
      );
      const active = yield* store.getThreadRecords(threadId, ["runs"], {
        latestRunLimit: 0,
        runStatuses: ["queued"],
      });
      assert.deepEqual(
        active.runs.map((run) => run.id),
        [runId],
      );
      const sent = yield* store.getThreadRecords(threadId, ["messages", "runs", "turnItems"], {
        messageIds: [messageId],
        runForMessageId: messageId,
        firstUserMessageItemForMessageId: messageId,
      });
      assert.deepEqual(
        sent.runs.map((run) => run.id),
        [runId],
      );
      assert.deepEqual(
        sent.messages.map((message) => message.id),
        [messageId],
      );
      assert.deepEqual(sent.turnItems, []);
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], {
          messageRunIds: [runId],
        })).messages.map((message) => message.id),
        [messageId],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["messages"], { messageRunIds: [] })).messages,
        [],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["command_execution"],
          turnItemRunIds: [oldRunId],
        })).turnItems,
        [item],
      );
      assert.deepEqual(
        (yield* store.getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: [] })).turnItems,
        [],
      );
      assert.deepEqual(yield* store.getThreadAttachmentIds(threadId), []);
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = json_object('text', ${"x".repeat(512_000)}, 'attachments', json_array(json_object('id', 'attachment:old'))) WHERE message_id = 'obsolete-history'`;
        assert.deepEqual(yield* store.getThreadAttachmentIds(threadId), ["attachment:old"]);
      }
      const page = yield* store.getTimelinePage(threadId, { view: "activity", limit: 1 });
      assert.deepEqual(
        page.items.map((row) => row.item),
        [item],
      );
      assert.equal(page.hasMore, storage === "sqlite");
      assert.equal(page.totalItems, storage === "sqlite" ? 2 : 1);
      assert.deepEqual(
        (yield* store.getTimelinePage(threadId, { view: "messages", limit: 1 })).items,
        [],
      );
      const context = yield* store.getTurnStartContext(threadId, runId);
      assert.equal(context.thread.id, threadId);
      assert.deepEqual(
        context.checkpointScopes.map((scope) => scope.id),
        [scopeId],
      );
      assert.equal(context.messages.find((m) => m.id === messageId)?.text, "Continue");
      assert.isTrue(context.hasConversation);
      assert.deepEqual(context.turnItems, []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId), [item]);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [oldRunId]), [item]);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, [runId]), []);
      assert.deepEqual(yield* store.getTurnStartHistory(threadId, []), []);
      // Pairing depends on IDs, not payload decoding or item status.
      const resultId = TurnItemId.make("interrupt-result");
      assert.isTrue(yield* store.hasUnpairedRunInterruptRequest(threadId, item.id, resultId));
      assert.isFalse(yield* store.hasUnpairedRunInterruptRequest(threadId, resultId, item.id));
      assert.isFalse(
        yield* store.hasUnpairedRunInterruptRequest(
          ThreadId.make("other-thread"),
          item.id,
          resultId,
        ),
      );
      yield* store.apply({
        id: EventId.make("interrupt-result-event"),
        type: "turn-item.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: { ...item, id: resultId },
      });
      assert.isFalse(yield* store.hasUnpairedRunInterruptRequest(threadId, item.id, resultId));
      if (storage === "sqlite") {
        const sql = yield* SqlClient.SqlClient;
        const original = yield* sql<{ payload_json: string }>`SELECT payload_json
          FROM orchestration_v2_projection_turn_items WHERE turn_item_id = ${item.id}`;
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json = 'invalid JSON' WHERE turn_item_id = ${item.id}`;
        assert.isTrue(
          yield* store.hasUnpairedRunInterruptRequest(
            threadId,
            item.id,
            TurnItemId.make("absent-result"),
          ),
        );
        yield* sql`UPDATE orchestration_v2_projection_turn_items
          SET payload_json = ${original[0]!.payload_json} WHERE turn_item_id = ${item.id}`;
      }
      for (const text of ["/compact", " \t/COMPACT\n", "\u00a0/compact\u3000"]) {
        yield* store.apply({
          id: EventId.make("compact-input"),
          type: "message.updated",
          threadId,
          runId,
          occurredAt: now,
          payload: { ...message, text },
        });
        assert.isFalse((yield* store.getTurnStartContext(threadId, runId)).hasConversation);
      }
      const marker = {
        ...message,
        id: MessageId.make("old-compact"),
        runId: oldRunId,
        text: "\t/COMPACT\n",
      };
      yield* store.apply({
        id: EventId.make("old-compact-input"),
        type: "message.updated",
        threadId,
        runId: oldRunId,
        occurredAt: now,
        payload: marker,
      });
      assert.include(
        (yield* store.getTurnStartContext(threadId, runId)).messages.map((m) => m.id),
        marker.id,
      );
      const encodeRecording = Schema.encodeEffect(
        Schema.fromJsonString(Schema.Struct({ id: Schema.String, path: Schema.String })),
      );
      const recordingId = createAttachmentId(threadId, "webm")!;
      const sourceRecordingId = createAttachmentId("source-thread", "webm")!;
      for (const [index, id] of [recordingId, recordingId, sourceRecordingId].entries()) {
        const recordingOutput = yield* encodeRecording({ id, path: "/retained/recording.webm" });
        yield* store.apply({
          id: EventId.make(`recording-output-event-${index}`),
          type: "turn-item.updated",
          threadId,
          runId: oldRunId,
          occurredAt: now,
          payload: {
            ...item,
            type: "dynamic_tool",
            id: TurnItemId.make(`recording-output-${index}`),
            ordinal: 10 + index,
            toolName: "mcp__test_rig__preview_recording_stop",
            input: {},
            output: {
              content: [{ type: "text", text: recordingOutput }],
            },
          },
        });
      }
      assert.deepEqual(
        [...(yield* store.getThreadAttachmentIds(threadId))].sort(),
        (storage === "sqlite" ? ["attachment:old", recordingId] : [recordingId]).sort(),
      );
      const tool = {
        ...item,
        type: "dynamic_tool" as const,
        input: { privateArgument: "do not copy" },
        output: { privateResponse: "do not copy" },
      };
      const more: OrchestrationV2TurnItem[] = [
        { ...tool, toolName: "Read" },
        { ...tool, toolName: "mcp__test_rig__request_secret" },
        {
          ...tool,
          toolName: "mcp__test_rig__send_to_user",
          status: "failed",
          output: { sentMessage: "do not copy" },
        },
        { ...tool, toolName: "send_to_user", output: { sentMessage: "Shared with the user" } },
        {
          ...item,
          type: "web_search",
          patterns: ["upstream"],
          results: [{ url: "https://example.org/path", snippet: "do not copy" }],
        },
        {
          ...item,
          input: "A".repeat(3000),
          title: "B".repeat(3000),
          output: "C".repeat(3000) + "final verdict",
        },
      ];
      for (const [offset, payload] of more.entries()) {
        yield* store.apply({
          id: EventId.make("event-handoff-" + offset),
          type: "turn-item.updated",
          threadId,
          runId: oldRunId,
          occurredAt: now,
          payload: { ...payload, id: TurnItemId.make("handoff-" + offset), ordinal: 20 + offset },
        });
      }
      const kept = (yield* store.getTurnStartHistory(threadId, [oldRunId])).filter(
        (entry) => entry.ordinal >= 20,
      );
      assert.deepEqual(
        kept.map((entry) => entry.id),
        ["handoff-0", "handoff-3", "handoff-4", "handoff-5"],
      );
      const texts = kept.map((entry) => historicalMessage(entry)?.text);
      assert.include(texts[0]!, "Tool call: Read");
      assert.equal(texts[1], "Shared with the user");
      assert.include(texts[2]!, "https://example.org/path");
      assert.include(texts[2]!, "upstream");
      assert.include(texts[3]!, "final verdict");
      assert.include(texts[3]!, "[truncated]");
      assert.isBelow(texts[3]!.length, 4_100);
      assert.notInclude(texts.join("\n"), "do not copy");
      assert.notProperty(kept[0]!, "output");
      assert.notProperty(kept[1]!, "input");
      // Native estimates stop at the window, even when many rows are available.
      let calls = 0;
      assert.equal(
        yield* store.sumTurnStartHistory(
          threadId,
          () => {
            calls++;
            return 12;
          },
          10,
        ),
        12,
      );
      assert.equal(calls, 1);
      const counted: string[] = [];
      yield* store.sumTurnStartHistory(threadId, (entry) => {
        if (entry.ordinal >= 20) counted.push(entry.id);
        return 1;
      });
      assert.deepEqual(
        counted,
        kept.map((entry) => entry.id),
      );
      for (const [index, owner] of [null, runId].entries()) {
        yield* store.apply({
          id: EventId.make("event:portable-" + index),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...tool,
            id: TurnItemId.make("portable-" + index),
            runId: owner,
            ordinal: 100 + index,
            toolName: "send_to_user",
            output: { sentMessage: "Visible reply " + index },
          },
        });
      }
      const imported = yield* store.getHandoffItems(threadId, [null]);
      assert.deepEqual(
        imported.map((entry) => historicalMessage(entry)?.text),
        ["Visible reply 0"],
      );
      const both = yield* store.getHandoffItems(threadId, [runId, null]);
      assert.deepEqual(
        both.map((entry) => entry.id),
        ["portable-0", "portable-1"],
      );
      assert.isTrue(both.every((entry) => entry.type === "assistant_message"));
      assert.isEmpty(yield* store.getHandoffItems(threadId, []));
      const other = ThreadId.make("other");
      yield* putThread({ ...thread, id: other });
      assert.deepEqual((yield* store.getTurnStartContext(other, runId)).messages, []);
      assert.deepEqual(yield* store.getTurnStartHistory(other, [oldRunId]), []);
      assert.isFalse((yield* store.getTurnStartContext(other, runId)).hasConversation);
      assert.instanceOf(
        yield* store.getTurnStartContext(ThreadId.make("missing"), runId).pipe(Effect.flip),
        ProjectionStore.ProjectionStoreThreadNotFoundError,
      );
    }).pipe(
      Effect.provide(
        storage === "sqlite"
          ? databaseLayer
          : Layer.merge(SqlitePersistenceMemory, ProjectionStore.layerMemory),
      ),
    ),
);

it.effect(
  "pages large handoff payloads in ordinal order and stops hydration at a native window",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:large-handoff");
      const runId = RunId.make("run:large-handoff");
      const now = DateTime.formatIso(yield* DateTime.now);
      // Below the item cap, above the 4 MiB page budget. Insert in reverse order.
      yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json)
      WITH RECURSIVE items(n) AS (VALUES(1000) UNION ALL SELECT n - 1 FROM items WHERE n > 1)
      SELECT 'item:' || n, ${threadId}, ${runId}, n, 'command_execution', 'completed', ${now},
        json_object('id', 'item:' || n, 'threadId', ${threadId}, 'runId', ${runId}, 'nodeId', NULL,
          'providerThreadId', NULL, 'providerTurnId', NULL, 'nativeItemRef', NULL, 'parentItemId', NULL,
          'ordinal', n, 'status', 'completed', 'title', 'command', 'startedAt', ${now},
          'completedAt', ${now}, 'updatedAt', ${now}, 'type', 'command_execution',
          'input', 'echo', 'output', printf('%04200d', n))
      FROM items
    `;
      let pages = 0;
      const countPages: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          if (statement.compile()[0].includes("WHERE rowid IN")) pages++;
          return statement;
        });
      const estimate = yield* store
        .sumTurnStartHistory(
          threadId,
          (entry) => (entry.type === "command_execution" ? (entry.output?.length ?? 0) : 0),
          1,
        )
        .pipe(Effect.provideService(Statement.CurrentTransformer, countPages));
      assert.equal(estimate, 4200);
      assert.equal(pages, 1);
      pages = 0;
      const items = yield* store
        .getTurnStartHistory(threadId, [runId])
        .pipe(Effect.provideService(Statement.CurrentTransformer, countPages));
      assert.equal(pages, 2);
      assert.equal(items.length, 1000);
      assert.isTrue(
        items.every(
          (entry, index) =>
            entry.ordinal === index + 1 &&
            entry.type === "command_execution" &&
            entry.output?.startsWith("[truncated]\n") &&
            entry.output.endsWith(String(index + 1)),
        ),
      );
    }).pipe(Effect.provide(databaseLayer)),
);

const imageFile = (id: string) => ({
  type: "image" as const,
  id,
  name: "draft.png",
  mimeType: "image/png",
  sizeBytes: 128,
});

const seedRunFork = (inheritance: "native" | "portable-empty" | "portable-history") =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const sourceId = ThreadId.make("thread:fork-source");
    const forkId = ThreadId.make("thread:fork-target");
    const sourceRunId = RunId.make("run:fork-source-third");
    const forkRunId = RunId.make("run:fork-compact");
    const source: OrchestrationV2AppThread = {
      id: sourceId,
      projectId: ProjectId.make("project:fork-compact"),
      title: "Source",
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "claude-opus-5-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: sourceId },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const fork: OrchestrationV2AppThread = {
      ...source,
      id: forkId,
      title: "Fork",
      lineage: { parentThreadId: sourceId, relationshipToParent: "fork", rootThreadId: sourceId },
      forkedFrom: { type: "run", threadId: sourceId, runId: sourceRunId },
    };
    const run = (threadId: ThreadId, id: RunId, status: OrchestrationV2Run["status"]) =>
      ({
        id,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: source.modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make(`message:${id}`),
        rootNodeId: NodeId.make(`node:${id}`),
        activeAttemptId: null,
        status,
        requestedAt: now,
        startedAt: null,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      }) satisfies OrchestrationV2Run;
    const userMessage = (threadId: ThreadId, runId: RunId, text: string, ids: string[] = []) =>
      store.apply({
        id: EventId.make(`event:message:${runId}`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: MessageId.make(`message:${runId}`),
          threadId,
          runId,
          nodeId: null,
          role: "user",
          text,
          attachments: ids.map(imageFile),
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        },
      });
    for (const thread of [source, fork]) {
      yield* store.apply({
        id: EventId.make(`event:thread:${thread.id}`),
        type: "thread.created",
        threadId: thread.id,
        occurredAt: now,
        payload: thread,
      });
    }
    for (const [threadId, value] of [
      [sourceId, run(sourceId, sourceRunId, "completed")],
      [forkId, run(forkId, forkRunId, "queued")],
    ] as const) {
      yield* store.apply({
        id: EventId.make(`event:run:${value.id}`),
        type: "run.updated",
        threadId,
        runId: value.id,
        occurredAt: now,
        payload: value,
      });
    }
    yield* userMessage(sourceId, sourceRunId, "THIRD");
    yield* store.apply({
      id: EventId.make("event:fork-transfer"),
      type: "context-transfer.created",
      threadId: forkId,
      occurredAt: now,
      payload: {
        id: ContextTransferId.make("transfer:fork-compact"),
        type: "fork",
        sourceThreadId: sourceId,
        targetThreadId: forkId,
        sourcePoint: { threadId: sourceId, runId: sourceRunId },
        basePoint: null,
        sourceProviderInstanceId: instanceId,
        targetProviderInstanceId: instanceId,
        targetRunId: forkRunId,
        status: "pending",
        resolution:
          inheritance === "native"
            ? {
                strategy: "native_fork",
                providerThreadRef: {
                  driver: ProviderDriverKind.make("claudeAgent"),
                  nativeId: "native-fork-source",
                  strength: "strong",
                },
              }
            : {
                strategy: "portable_context",
                contextHandoffId: ContextHandoffId.make("fork-handoff"),
              },
        createdBy: "user",
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: null,
      },
    });
    return {
      store,
      now,
      source,
      sourceId,
      sourceRunId,
      forkId,
      forkRunId,
      instanceId,
      userMessage,
      run,
    };
  });

it.effect.each(["sqlite", "memory"] as const)(
  "releases only files past a live fork, then the remaining source files on last deletion in %s",
  (storage) =>
    Effect.gen(function* () {
      const { store, now, source, sourceId, sourceRunId, forkId, userMessage, run } =
        yield* seedRunFork("native");
      const later = RunId.make("run:later");
      yield* store.apply({
        id: EventId.make("event:later"),
        type: "run.created",
        threadId: sourceId,
        runId: later,
        occurredAt: now,
        payload: { ...run(sourceId, later, "completed"), ordinal: 2 },
      });
      yield* userMessage(sourceId, sourceRunId, "Shared", ["shared"]);
      yield* userMessage(sourceId, later, "Later", ["shared", "later"]);
      for (const [runId, id] of [
        [sourceRunId, "answer"],
        [later, "later-answer"],
      ] as const) {
        yield* store.apply({
          id: EventId.make("event:" + id),
          type: "turn-item.updated",
          threadId: sourceId,
          runId,
          occurredAt: now,
          payload: {
            type: "user_input_request",
            id: TurnItemId.make(id),
            threadId: sourceId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            title: null,
            status: "completed",
            startedAt: now,
            updatedAt: now,
            completedAt: now,
            requestId: RuntimeRequestId.make(id),
            questions: [],
            questionAnswer: {
              requestId: id,
              answers: {},
              attachmentsByQuestionId: { question: [imageFile(id)] },
            },
          },
        });
      }
      assert.isTrue(yield* store.isRunShownByLiveFork(sourceId, sourceRunId));
      assert.isFalse(yield* store.isRunShownByLiveFork(sourceId, later));
      assert.deepEqual([...(yield* store.getThreadAttachmentIds(sourceId))].sort(), [
        "later",
        "later-answer",
      ]);
      yield* store.apply({
        id: EventId.make("delete:source"),
        type: "thread.deleted",
        threadId: sourceId,
        occurredAt: now,
        payload: { ...source, deletedAt: now },
      });
      assert.deepEqual([...(yield* store.getThreadAttachmentIds(forkId))].sort(), [
        "answer",
        "shared",
      ]);
    }).pipe(Effect.provide(storage === "sqlite" ? databaseLayer : ProjectionStore.layerMemory)),
);

it.effect.each(
  (["sqlite", "memory"] as const).flatMap((storage) =>
    (["native", "portable-empty", "portable-history"] as const).map((inheritance) => ({
      storage,
      inheritance,
    })),
  ),
)(
  "checks $inheritance inherited conversation for a first /compact in $storage",
  ({ storage, inheritance }) =>
    Effect.gen(function* () {
      const { store, now, sourceId, sourceRunId, forkId, forkRunId, instanceId, userMessage } =
        yield* seedRunFork(inheritance);
      if (inheritance !== "native") {
        yield* store.apply({
          id: EventId.make("event:fork-handoff"),
          type: "context-handoff.updated",
          threadId: forkId,
          occurredAt: now,
          payload: {
            id: ContextHandoffId.make("fork-handoff"),
            threadId: forkId,
            targetRunId: forkRunId,
            fromProviderThreadIds: [],
            toProviderThreadId: ProviderThreadId.make("fork-provider"),
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "full_thread_summary",
            status: "ready",
            summaryMessageId: null,
            summaryText: "",
            createdByProviderInstanceId: instanceId,
            createdAt: now,
            updatedAt: now,
            history: {
              coverage: "source",
              omittedItems: 0,
              messages:
                inheritance === "portable-empty"
                  ? []
                  : [
                      {
                        role: "user",
                        text: "Inherited conversation",
                        threadId: sourceId,
                        runId: sourceRunId,
                        itemId: TurnItemId.make("source-user"),
                        providerThreadId: null,
                        status: "completed",
                        kind: "user_message",
                      },
                    ],
            },
          },
        });
      }
      yield* userMessage(forkId, forkRunId, "/compact");

      assert.equal(
        (yield* store.getTurnStartContext(forkId, forkRunId)).hasConversation,
        inheritance !== "portable-empty",
      );
    }).pipe(
      Effect.provide(
        storage === "sqlite"
          ? databaseLayer
          : Layer.merge(SqlitePersistenceMemory, ProjectionStore.layerMemory),
      ),
    ),
);
