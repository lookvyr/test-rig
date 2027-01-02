import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { isAutoSettlementCandidate, resolveAutoSettlementAt } from "./ThreadSettlementService.ts";

const SqlLayer = ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistenceMemory));
const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
const old = DateTime.subtract(now, { days: 10 });
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "test-model" };
const encodeNumbers = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.Number)));

const createThread = Effect.fn(function* (
  name: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:settlement:${name}`);
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make("project:settlement"),
    title: name,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feature",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: old,
    updatedAt: old,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
  yield* store.apply({
    id: EventId.make(`event:${threadId}`),
    type: "thread.created",
    threadId,
    occurredAt: old,
    payload: thread,
  });
  return threadId;
});

const createRun = Effect.fn(function* (
  threadId: ThreadId,
  status: OrchestrationV2Run["status"] = "completed",
  ordinal = 1,
  overrides: Partial<OrchestrationV2Run> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const runId = RunId.make(`run:${threadId}:${ordinal}`);
  yield* store.apply({
    id: EventId.make(`event:${runId}`),
    type: "run.created",
    threadId,
    occurredAt: old,
    payload: {
      id: runId,
      threadId,
      ordinal,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: old,
      startedAt: status === "queued" ? null : old,
      completedAt: ["completed", "rolled_back", "failed"].includes(status) ? old : null,
      checkpointId: null,
      contextHandoffId: null,
      ...overrides,
    },
  });
  return runId;
});

const createItem = Effect.fn(function* (
  threadId: ThreadId,
  runId: RunId,
  status: "idle" | "running" | "completed",
  persistent = false,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.apply({
    id: EventId.make(`event:item:${runId}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: old,
    payload: {
      id: TurnItemId.make(`item:${runId}`),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "dynamic_tool",
      status,
      title: null,
      startedAt: old,
      completedAt: status === "completed" ? old : null,
      updatedAt: old,
      toolName: "background",
      input: persistent ? { persistent: true } : null,
      output: null,
    },
  });
});

it.effect.each([
  ["sql", SqlLayer],
  ["memory", ProjectionStore.layerMemory],
] as const)(
  "%s: discovers settlement work with the same activity and background semantics as the shell",
  ([, testLayer]) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const idle = yield* createThread("idle");
      const completed = yield* createThread("completed");
      yield* createRun(completed);
      for (const [name, overrides] of [
        ["archived", { archivedAt: old }],
        ["deleted", { deletedAt: old }],
        ["settled", { settledOverride: "settled" }],
        ["unsettled", { settledOverride: "active" }],
        ["pinned", { pinnedAt: old }],
        ["auto-settle-disabled", { autoSettleDisabledAt: old }],
      ] satisfies ReadonlyArray<readonly [string, Partial<OrchestrationV2AppThread>]>) {
        yield* createRun(yield* createThread(name, overrides));
      }
      for (const status of ["preparing", "starting", "running", "waiting"] as const) {
        yield* createRun(yield* createThread(status), status);
      }
      const queued = yield* createThread("queued");
      yield* createRun(queued, "queued");
      const blocked = yield* createThread("blocked");
      yield* store.apply({
        id: EventId.make("event:settlement:request"),
        type: "runtime-request.updated",
        threadId: blocked,
        occurredAt: old,
        payload: {
          id: RuntimeRequestId.make("request:settlement"),
          nodeId: NodeId.make("node:settlement"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "not_resumable", reason: "Process stopped" },
          createdAt: old,
          resolvedAt: null,
        },
      });
      const recent = yield* createThread("recent-message");
      yield* createRun(recent);
      yield* store.apply({
        id: EventId.make("event:settlement:message"),
        type: "message.updated",
        threadId: recent,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: MessageId.make("message:settlement:recent"),
          threadId: recent,
          runId: null,
          nodeId: null,
          role: "user",
          text: "Next turn",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* createRun(
        yield* createThread("snoozed", {
          snoozedUntil: DateTime.add(now, { days: 1 }),
          snoozedAt: now,
        }),
      );
      const snoozedBeforeRun = {
        snoozedUntil: DateTime.add(now, { days: 1 }),
        snoozedAt: DateTime.subtract(old, { days: 1 }),
      };
      yield* createRun(yield* createThread("quiet-completion", snoozedBeforeRun));
      const woke = yield* createThread("woke", snoozedBeforeRun);
      yield* createRun(woke, "failed");
      const background = yield* createThread("idle-background");
      yield* createItem(background, yield* createRun(background), "idle");
      const persistent = yield* createThread("persistent-monitor");
      yield* createItem(persistent, yield* createRun(persistent), "running", true);
      const rolledBack = yield* createThread("rolled-back-background");
      yield* createItem(rolledBack, yield* createRun(rolledBack, "rolled_back"), "running");
      yield* createRun(rolledBack, "completed", 2);
      const roster = yield* createThread("provider-roster");
      const awaitedRoster = yield* createThread("awaited-provider-roster");
      for (const threadId of [roster, awaitedRoster]) {
        yield* createRun(threadId);
        yield* store.apply({
          id: EventId.make(`event:settlement:roster:${threadId}`),
          type: "provider-thread.updated",
          threadId,
          occurredAt: old,
          payload: {
            id: ProviderThreadId.make(`provider-thread:${threadId}`),
            appThreadId: threadId,
            ownerNodeId: null,
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId,
            providerSessionId: null,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: old,
            updatedAt: old,
            pendingBackgroundTasks: [
              {
                taskId: "running-task",
                kind: "command",
                ...(threadId === awaitedRoster ? { awaited: true as const } : {}),
              },
            ],
          },
        });
      }
      const candidates = yield* store.getSettlementCandidates();
      const shell = yield* store.getShellSnapshot({ location: "active" });
      const eligible = candidates.filter((thread) =>
        isAutoSettlementCandidate(thread, DateTime.toEpochMillis(now)),
      );
      assert.deepEqual(
        new Set(eligible.map((thread) => thread.id)),
        new Set([idle, completed, queued, woke, background, persistent, rolledBack, roster]),
      );
      assert.deepEqual(
        new Set(eligible.map((thread) => thread.id)),
        new Set(
          shell.threads
            .filter((thread) => isAutoSettlementCandidate(thread, DateTime.toEpochMillis(now)))
            .map((thread) => thread.id),
        ),
      );
      for (const candidate of candidates) {
        const expected = shell.threads.find((thread) => thread.id === candidate.id)!;
        assert.deepEqual(candidate.pendingBackgroundTasks, expected.pendingBackgroundTasks);
        const settings = {
          pullRequest: null,
          nowMs: DateTime.toEpochMillis(now),
          autoSettleAfterDays: 7,
          autoSettleOnMerge: false,
        };
        assert.deepEqual(
          resolveAutoSettlementAt({ ...settings, thread: candidate }),
          resolveAutoSettlementAt({ ...settings, thread: expected }),
        );
      }
      assert.equal(
        DateTime.formatIso((yield* store.getThread(completed)).createdAt),
        DateTime.formatIso(old),
      );
      assert.equal(
        (yield* store.getThread(ThreadId.make("missing")).pipe(Effect.flip))._tag,
        "ProjectionStoreThreadNotFoundError",
      );
    }).pipe(Effect.provide(testLayer)),
);

const pullRequestLink = (number: number) => ({
  host: "github.com",
  repository: "owner/repository",
  number,
  url: `https://github.com/owner/repository/pull/${number}`,
  source: "manual" as const,
  linkedAt: DateTime.formatIso(old),
  snapshot: null,
  stack: null,
});

it.effect.each([
  ["sql", SqlLayer],
  ["memory", ProjectionStore.layerMemory],
] as const)(
  "%s: lists only active threads with pull request links, oldest first",
  ([, testLayer]) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* createThread("no-links");
      yield* createThread("empty-links", { pullRequests: [] });
      yield* createThread("archived-link", {
        archivedAt: old,
        pullRequests: [pullRequestLink(1)],
      });
      const settled = yield* createThread("settled-link", {
        settledOverride: "settled",
        settledAt: old,
        updatedAt: DateTime.subtract(now, { days: 12 }),
        pullRequests: [pullRequestLink(2)],
      });
      const open = yield* createThread("open-link", {
        pullRequests: [pullRequestLink(3), pullRequestLink(4)],
      });

      const threads = yield* store.getThreadsWithPullRequests();
      assert.deepEqual(
        threads.map((thread) => [thread.id, thread.settledOverride, thread.pullRequests?.length]),
        [
          [settled, "settled", 1],
          [open, null, 2],
        ],
      );
      assert.deepEqual(
        (yield* store.getThreadsWithPullRequests(open)).map((thread) => thread.id),
        [open],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  ["sql", SqlLayer],
  ["memory", ProjectionStore.layerMemory],
] as const)("%s: an unsettled-only shell read skips settled threads", ([, testLayer]) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const open = yield* createThread("unsettled-open");
    const reopened = yield* createThread("unsettled-reopened", { settledOverride: "active" });
    yield* createThread("unsettled-manual", { settledOverride: "settled", settledAt: old });
    yield* createThread("unsettled-auto", { settledAt: old });
    yield* createThread("unsettled-archived", { archivedAt: old });

    const shell = yield* store.getShellSnapshot({ location: "active", unsettledOnly: true });
    assert.deepEqual(new Set(shell.threads.map((thread) => thread.id)), new Set([open, reopened]));
    assert.equal(shell.archivedThreads.length, 0);
    const all = yield* store.getShellSnapshot({ location: "active" });
    assert.equal(all.threads.length, 4);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "reads settlement candidates and thread metadata without loading historical or archived payloads",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const source = yield* createThread("historical-source", { archivedAt: old });
      const sourceRun = yield* createRun(source);
      const threadId = yield* createThread("fork", {
        forkedFrom: { type: "run", threadId: source, runId: sourceRun },
      });
      const runId = yield* createRun(threadId);
      yield* createItem(threadId, runId, "completed");
      yield* sql`UPDATE orchestration_v2_projection_turn_items SET payload_json = '{broken' WHERE thread_id = ${threadId}`;
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{broken' WHERE thread_id = ${source}`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
        parent_item_id, ordinal, type, status, updated_at, payload_json
      )
      SELECT 'history:' || value, i.thread_id, i.run_id, i.node_id, i.provider_thread_id, i.provider_turn_id,
        i.parent_item_id, i.ordinal + value, i.type, i.status, i.updated_at, i.payload_json
      FROM orchestration_v2_projection_turn_items i, json_each(${encodeNumbers(Array.from({ length: 2000 }, (_, i) => i + 1))})
      WHERE i.thread_id = ${threadId}`;
      const queries: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      const record: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          queries.push(statement.compile());
          return statement;
        });
      const candidates = yield* store
        .getSettlementCandidates()
        .pipe(Effect.provideService(Statement.CurrentTransformer, record));
      assert.deepEqual(
        candidates.map((thread) => thread.id),
        [threadId],
      );
      assert.isTrue(queries.every(([query]) => !query.includes("COUNT(")));
      const pendingQuery = queries.find(([query]) =>
        // The candidate query also checks turn items to skip idle compactions.
        query.includes("FROM orchestration_v2_projection_turn_items i"),
      );
      assert.isDefined(pendingQuery);
      const metadata = yield* store.getThread(threadId);
      assert.equal(metadata.id, threadId);
      assert.equal((yield* store.getThreadProjection(threadId).pipe(Effect.exit))._tag, "Failure");
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${pendingQuery![0]}`,
        pendingQuery![1],
      );
      assert.isTrue(plan.some((row) => row.detail.includes("turn_items_shell_pending_idx")));
      const countsPlan = yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN
      SELECT thread_id, run_id, COUNT(*) FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId} AND run_id IS NOT NULL GROUP BY thread_id, run_id`;
      assert.isTrue(
        countsPlan.some((row) =>
          row.detail.includes(
            "COVERING INDEX orchestration_v2_projection_turn_items_thread_run_idx",
          ),
        ),
      );
      assert.isFalse(countsPlan.some((row) => row.detail.includes("TEMP B-TREE")));
      const messagePlan = yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN
      SELECT updated_at FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND role = 'user' ORDER BY updated_at DESC, message_id DESC LIMIT 1`;
      assert.isTrue(messagePlan.some((row) => row.detail.includes("messages_latest_user_idx")));
      assert.isFalse(messagePlan.some((row) => row.detail.includes("TEMP B-TREE")));
    }).pipe(Effect.provide(SqlLayer)),
);

it.effect("shell failure lookups stay on the thread's own turn items", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const failed = yield* createThread("failed-latest");
    yield* createRun(failed, "failed");
    const queries: Array<readonly [string, ReadonlyArray<unknown>]> = [];
    const record: Statement.Transformer = (statement) =>
      Effect.sync(() => {
        queries.push(statement.compile());
        return statement;
      });
    const shell = yield* store
      .getShellSnapshot()
      .pipe(Effect.provideService(Statement.CurrentTransformer, record));
    assert.deepEqual(
      shell.threads.map((thread) => thread.id),
      [failed],
    );
    const shellQuery = queries.find(([query]) =>
      query.includes("AS blocking_failure_payload_json"),
    );
    assert.isDefined(shellQuery);
    const plan = yield* sql.unsafe<{ readonly detail: string }>(
      `EXPLAIN QUERY PLAN ${shellQuery![0]}`,
      shellQuery![1],
    );
    // A failed run's root node is often null, and every runless item shares that
    // node_id, so a node_ordinal lookup walks the whole history once per thread.
    const legacyInputs = plan.filter((row) => row.detail.startsWith("SEARCH legacy_input "));
    assert.lengthOf(legacyInputs, 1);
    assert.include(legacyInputs[0]!.detail, "turn_items_request_idx");
    const itemLookups = plan.filter((row) => row.detail.startsWith("SEARCH item "));
    // The current todo adds one run-ordinal lookup; both failure lookups must
    // still constrain the search by thread and run.
    assert.lengthOf(itemLookups, 3);
    assert.lengthOf(
      itemLookups.filter((row) => row.detail.includes("turn_items_thread_run_idx")),
      2,
    );
    assert.lengthOf(
      itemLookups.filter((row) => row.detail.includes("turn_items_run_ordinal_idx")),
      1,
    );
  }).pipe(Effect.provide(SqlLayer)),
);

it.effect.each([
  ["SQL", SqlLayer],
  ["memory", ProjectionStore.layerMemory],
] as const)("%s blocked tool calls hold settlement until the user opens the thread", ([, layer]) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const denied = yield* createThread("denied");
    const deniedRun = yield* createRun(denied, "completed", 1, { permissionDenied: true });
    const held = yield* createThread("denied-held-successor");
    const heldBehind = yield* createRun(held, "completed", 1, { permissionDenied: true });
    yield* createRun(held, "queued", 2, { queueHeld: true });
    const opened = yield* createThread("denied-opened", { lastVisitedAt: old });
    yield* createRun(opened, "completed", 1, { permissionDenied: true });
    const reopened = yield* createThread("denied-visited-before", {
      lastVisitedAt: DateTime.subtract(old, { minutes: 1 }),
    });
    yield* createRun(reopened, "completed", 1, { permissionDenied: true });
    const answered = yield* createThread("denied-answered");
    yield* createRun(answered, "completed", 1, { permissionDenied: true });
    const answer = yield* createRun(answered, "completed", 2);

    const captain = yield* createThread("captain", {
      captain: { promotedAt: DateTime.formatIso(old) },
    });

    const candidates = yield* store.getSettlementCandidates();
    // The sweep skips captains, so it has to be able to tell.
    assert.isDefined(candidates.find((thread) => thread.id === captain)?.captain);
    const settles = (threadId: ThreadId) =>
      resolveAutoSettlementAt({
        thread: candidates.find((thread) => thread.id === threadId)!,
        pullRequest: null,
        nowMs: DateTime.toEpochMillis(now),
        autoSettleAfterDays: 7,
        autoSettleOnMerge: false,
      }) !== null;
    assert.deepEqual([denied, held, reopened, opened, answered].map(settles), [
      false,
      false,
      false,
      true,
      true,
    ]);
    // A delegated thread's outcome goes to its parent, so nobody has to open it.
    const blocked = candidates.find((thread) => thread.id === denied)!;
    const lineage = { ...blocked.lineage, relationshipToParent: "subagent" as const };
    assert.isTrue(isAutoSettlementCandidate({ ...blocked, lineage }, DateTime.toEpochMillis(now)));

    const { threads } = yield* store.getShellSnapshot({ location: "active" });
    for (const [threadId, runId, permissionDenied] of [
      [denied, deniedRun, true],
      [held, heldBehind, true],
      [answered, answer, false],
    ] as const) {
      const memory = ProjectionStore.threadShellFromProjection(
        yield* store.getThreadProjection(threadId),
      );
      for (const shell of [threads.find((thread) => thread.id === threadId)!, memory]) {
        assert.equal(shell.latestRunId, runId);
        assert.equal(shell.latestRunPermissionDenied, permissionDenied);
      }
    }
  }).pipe(Effect.provide(layer)),
);

it.effect.each([
  ["SQL", SqlLayer],
  ["memory", ProjectionStore.layerMemory],
] as const)("%s holds a worker until its captain receives the result", ([, layer]) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* createThread("parent", {
      captain: { promotedAt: DateTime.formatIso(old) },
    });
    const runId = yield* createRun(threadId);
    const lineage = {
      parentThreadId: threadId,
      rootThreadId: threadId,
      relationshipToParent: "subagent" as const,
    };
    const childThreadId = yield* createThread("worker", { lineage });
    const id = NodeId.make("task-settle");
    const driver = ProviderDriverKind.make("codex");
    const update = (state: "pending" | "claimed" | "acknowledged") =>
      store.apply({
        id: EventId.make("event:task:" + state),
        type: "subagent.updated",
        threadId,
        runId,
        nodeId: id,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: {
          id,
          threadId,
          runId,
          parentNodeId: NodeId.make("parent-task"),
          origin: "app_owned",
          createdBy: "agent",
          driver,
          providerInstanceId,
          providerThreadId: null,
          childThreadId,
          nativeTaskRef: null,
          prompt: "Test",
          title: null,
          model: null,
          completionWake: "settled_only",
          completionDelivery: { state, observedByRunId: state === "pending" ? null : runId },
          status: "completed",
          result: "Done",
          startedAt: old,
          completedAt: now,
          updatedAt: now,
        },
      });
    assert.lengthOf(yield* store.getSettlementCandidates(childThreadId), 0);
    yield* createRun(childThreadId);
    for (const state of ["pending", "claimed", "acknowledged"] as const) {
      yield* update(state);
      assert.lengthOf(
        yield* store.getSettlementCandidates(childThreadId),
        state === "acknowledged" ? 1 : 0,
      );
    }
    const moved = yield* createThread("moved", {
      lineage,
      takenOver: {
        at: DateTime.formatIso(old),
        lineage: {
          parentThreadId: null,
          rootThreadId: ThreadId.make("original"),
          relationshipToParent: null,
        },
      },
    });
    assert.isDefined((yield* store.getSettlementCandidates(moved))[0]?.takenOver);
    yield* createRun(childThreadId, "running", 2);
    assert.lengthOf(yield* store.getSettlementCandidates(childThreadId), 0);
  }).pipe(Effect.provide(layer)),
);
