import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { assert, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  type OrchestrationV2Run,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ScheduledTaskId,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { OrchestrationEffectRequestV2 } from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { makeOrchestratorV2ReplayLayerWithRegistry } from "./testkit/ProviderReplayHarness.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapterV2Shape;
const database = SqlitePersistenceMemory;
// No effect worker: runs stay unstarted, so Stop ends them without a provider.
const testLayer = ThreadManagementService.layer.pipe(
  Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
  Layer.provideMerge(
    Layer.mergeAll(
      database,
      ProjectStore.layer.pipe(Layer.provide(database)),
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-stop-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
      NodeServices.layer,
      ProjectionStore.layer.pipe(Layer.provide(database)),
      makeOrchestratorV2ReplayLayerWithRegistry(
        { name: "thread-stop" },
        ProviderAdapterRegistry.makeLayer([adapter]),
        { databaseLayer: database, runEffectWorker: false, threadGroupsEnabled: true },
      ),
    ),
  ),
);

const encodeEffectRequest = Schema.encodeSync(Schema.fromJsonString(OrchestrationEffectRequestV2));

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

/** Delegates `task` from the parent's latest run and returns the child thread. */
const delegate = (parentThreadId: ThreadId, task: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${task}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const projection = yield* orchestrator.getThreadProjection(parentThreadId);
    return projection.subagents.find((candidate) => candidate.prompt === task)!.childThreadId!;
  });

const threadState = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return {
      runs: projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
      watched: (projection.thread.pullRequests ?? [])
        .filter((link) => link.watch !== undefined)
        .map((link) => link.number),
    };
  });

it.effect("delegated children and grandchildren inherit both thread tool choices", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parent = ThreadId.make("thread:tools-parent");
    yield* createWatchingThread(parent, 1);
    const toolOverrides = {
      mcpServers: { docs: false },
      skills: { "00000000-0000-4000-8000-000000000000": true },
    };
    yield* orchestrator.dispatch({
      type: "thread.tool-overrides.set",
      commandId: CommandId.make("parent-tools"),
      threadId: parent,
      toolOverrides,
    });
    yield* send(parent, "first", "start_immediately");
    const child = yield* delegate(parent, "review");
    const grandchild = yield* delegate(child, "check");
    for (const id of [child, grandchild]) {
      assert.deepEqual((yield* orchestrator.getThreadShell(id))?.toolOverrides, toolOverrides);
      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(id)).thread.toolOverrides,
        toolOverrides,
      );
    }
  }).pipe(Effect.provide(testLayer)),
);

it.effect("Stop ends watches, holds queues, and stops the delegated tasks under the thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
    const parentThreadId = ThreadId.make("thread:stop-parent");
    yield* createWatchingThread(parentThreadId, 1);
    yield* send(parentThreadId, "first", "start_immediately");
    const childThreadId = yield* delegate(parentThreadId, "child task");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(childThreadId, 2))));
    const child = yield* projections.getThread(childThreadId);
    const parentLink = (yield* projections.getThread(parentThreadId)).pullRequests![0]!;
    yield* projections.apply({
      id: EventId.make("event:legacy-child-watch"),
      type: "thread.metadata-updated",
      threadId: childThreadId,
      occurredAt: yield* DateTime.now,
      payload: { ...child, pullRequests: [{ ...parentLink, ...pullRequest(2) }] },
    });
    const grandchildThreadId = yield* delegate(childThreadId, "grandchild task");
    yield* send(childThreadId, "child follow-up", "queue_after_active");

    // The run that delegated the child ends before the run the user stops, so
    // only a Stop that covers earlier runs keeps the stopped child from waking it.
    const now = yield* DateTime.now;
    const firstRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
    yield* projections.apply({
      id: EventId.make("event:stop-parent:first-run-completed"),
      type: "run.updated",
      threadId: parentThreadId,
      runId: firstRun.id,
      occurredAt: now,
      payload: { ...firstRun, status: "completed", completedAt: now },
    });
    yield* send(parentThreadId, "second", "start_immediately");
    const secondRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    const childWatch = (yield* orchestrator.getThreadProjection(childThreadId)).thread
      .pullRequests?.[0]?.watch;
    assert.isDefined(childWatch);

    const stopCommandId = CommandId.make("stop-parent");
    yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: stopCommandId,
      threadId: parentThreadId,
      runId: secondRun.id,
      holdQueue: true,
    });

    assert.deepEqual(yield* threadState(parentThreadId), {
      runs: ["completed", "interrupted"],
      watched: [],
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    assert.equal(parent.subagents[0]?.completionDelivery?.state, "disposed");
    assert.equal(parent.thread.pullRequests?.[0]?.endedWatch?.stoppedAt, DateTime.formatIso(now));
    const effects = yield* sql<{ readonly effect_type: string }>`
      SELECT effect_type FROM orchestration_v2_effect_outbox WHERE command_id = ${stopCommandId}
    `;
    assert.include(
      effects.map((row) => row.effect_type),
      "delegated-tasks.stop",
    );

    // What the delegated-tasks.stop effect runs once the Stop commits.
    yield* threads.stopDelegatedTasks({ threadId: parentThreadId, commandId: stopCommandId });
    assert.deepEqual(yield* threadState(childThreadId), {
      runs: ["interrupted", "queued:held"],
      watched: [],
    });
    assert.deepEqual((yield* threadState(grandchildThreadId)).runs, ["interrupted"]);

    // A watch read that raced the Stop cannot wake the stopped child.
    const lateWake = yield* Effect.exit(
      orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("late-watch-wake"),
        threadId: childThreadId,
        ...pullRequest(2),
        startedAt: childWatch!.startedAt,
        watch: null,
        wake: {
          messageId: MessageId.make("message:late-watch-wake"),
          text: "Checks passed.",
          notification: { source: { kind: "monitor" }, outcome: "completed", summary: "#2" },
        },
      }),
    );
    assert.isTrue(Exit.isFailure(lateWake));
    assert.deepEqual((yield* threadState(childThreadId)).runs, ["interrupted", "queued:held"]);

    // A retried effect stops nothing twice.
    yield* threads.stopDelegatedTasks({ threadId: parentThreadId, commandId: stopCommandId });
    assert.deepEqual((yield* threadState(childThreadId)).runs, ["interrupted", "queued:held"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "thread.stop ends an idle thread's watches and accepts a thread with nothing to stop",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:stop-idle");
      yield* createWatchingThread(threadId, 3);

      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-idle"),
        threadId,
      });
      assert.deepEqual(yield* threadState(threadId), { runs: [], watched: [] });

      const again = yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-idle-again"),
        threadId,
      });
      assert.lengthOf(again.storedEvents, 0);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("an idle parent's Stop reaches current descendants even without a run or task", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
    const parent = ThreadId.make("thread:idle-parent");
    const child = ThreadId.make("thread:idle-child");
    const worker = ThreadId.make("thread:busy-worker");
    const fork = ThreadId.make("thread:independent");
    const native = ThreadId.make("thread:native");
    const later = ThreadId.make("thread:later");
    yield* createWatchingThread(parent, 11);
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("end-original-watch"),
      threadId: parent,
    });
    const addChild = (id: ThreadId, owner: ThreadId) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* projections.apply({
          id: EventId.make(`event:create:${id}`),
          type: "thread.created",
          threadId: id,
          occurredAt: now,
          payload: {
            ...(yield* projections.getThread(parent)),
            id,
            createdAt: now,
            creationSource: id === native ? "provider" : "mcp",
            lineage: {
              rootThreadId: parent,
              parentThreadId: owner,
              relationshipToParent: id === fork ? "fork" : "subagent",
            },
          },
        });
      });
    yield* addChild(child, parent);
    yield* addChild(fork, parent);
    yield* addChild(native, parent);
    yield* addChild(worker, child);
    yield* send(worker, "worker task", "start_immediately");
    yield* send(worker, "queued by user", "queue_after_active");
    yield* send(fork, "independent", "start_immediately");
    assert.deepEqual(yield* threads.listAppOwnedChildThreadIds(parent), [child]);
    const stop = { threadId: parent, commandId: CommandId.make("stop-idle-parent") };
    const receipt = yield* orchestrator.dispatch({ type: "thread.stop", ...stop });
    assert.lengthOf(receipt.storedEvents, 0);
    assert.isAbove(receipt.sequence, 0);
    yield* TestClock.adjust("1 second");
    const replay = yield* orchestrator.dispatch({ type: "thread.stop", ...stop });
    assert.equal(replay.sequence, receipt.sequence);
    assert.equal(replay.stopRequestedAt, receipt.stopRequestedAt);
    const effects = yield* sql<{ readonly created_at: string }>`
      SELECT created_at FROM orchestration_v2_effect_outbox
      WHERE command_id = ${stop.commandId} AND effect_type = 'delegated-tasks.stop'
    `;
    assert.lengthOf(effects, 1);
    assert.equal(receipt.stopRequestedAt, effects[0]!.created_at);
    // Restart can pick up a grandchild's continuation before the walk has left the root.
    const workerThread = yield* projections.getThread(worker);
    assert.isTrue(yield* threads.wasStoppedByParent(workerThread, workerThread.createdAt));
    assert.isFalse(
      yield* threads.wasStoppedByParent(yield* projections.getThread(fork), workerThread.createdAt),
    );
    assert.isFalse(yield* threads.wasStoppedByParent(workerThread, yield* DateTime.now));
    yield* addChild(later, child);
    yield* send(later, "new task", "start_immediately");
    yield* threads.stopDelegatedTasks({ ...stop, requestedAt: effects[0]!.created_at });
    assert.deepEqual((yield* threadState(worker)).runs, ["interrupted", "queued:held"]);
    assert.deepEqual((yield* threadState(fork)).runs, ["starting"]);
    assert.deepEqual((yield* threadState(later)).runs, ["starting"]);
    const walks = yield* sql`
      SELECT * FROM orchestration_v2_effect_outbox WHERE effect_type = 'delegated-tasks.stop'
    `;
    assert.lengthOf(walks, 1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a stale run cannot stop new work and a child Stop leaves its siblings running", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parent = ThreadId.make("thread:stale");
    yield* createWatchingThread(parent, 12);
    yield* send(parent, "original", "start_immediately");
    const original = (yield* orchestrator.getThreadProjection(parent)).runs[0]!;
    const now = yield* DateTime.now;
    yield* projections.apply({
      id: EventId.make("event:stale:completed"),
      type: "run.updated",
      threadId: parent,
      runId: original.id,
      occurredAt: now,
      payload: { ...original, status: "completed", completedAt: now },
    });
    yield* send(parent, "next", "start_immediately");
    const first = yield* delegate(parent, "first");
    const second = yield* delegate(parent, "second");
    const nested = yield* delegate(first, "nested");
    // A lagging provider turn must not make its old run eligible to stop the new one.
    yield* projections.apply({
      id: EventId.make("event:stale:provider-turn"),
      type: "provider-turn.updated",
      threadId: parent,
      occurredAt: now,
      payload: {
        id: ProviderTurnId.make("provider-turn:stale"),
        providerThreadId: original.providerThreadId!,
        nodeId: original.rootNodeId!,
        runAttemptId: original.activeAttemptId!,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });
    yield* orchestrator
      .dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stale-explicit-stop"),
        threadId: parent,
        runId: original.id,
        holdQueue: true,
      })
      .pipe(Effect.flip);
    const stop = { commandId: CommandId.make("stop-first"), threadId: first };
    yield* orchestrator.dispatch({ type: "thread.stop", ...stop });
    yield* threads.stopDelegatedTasks(stop);
    assert.deepEqual(yield* threadState(parent), {
      runs: ["completed", "starting"],
      watched: [12],
    });
    assert.deepEqual((yield* threadState(first)).runs, ["interrupted"]);
    assert.deepEqual((yield* threadState(nested)).runs, ["interrupted"]);
    assert.deepEqual((yield* threadState(second)).runs, ["starting"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("an ancestor Stop rejects a child delegation before the delayed walk arrives", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parent = ThreadId.make("thread:ancestor-stop");
    yield* createWatchingThread(parent, 16);
    yield* send(parent, "delegate", "start_immediately");
    const child = yield* delegate(parent, "existing child");
    const grandchild = yield* delegate(child, "existing grandchild");
    const stop = { commandId: CommandId.make("stop-ancestor"), threadId: parent };
    const receipt = yield* orchestrator.dispatch({ type: "thread.stop", ...stop });
    yield* TestClock.adjust("1 second");
    const rejected = yield* delegate(grandchild, "late great-grandchild").pipe(Effect.flip);
    assert.include(String("cause" in rejected && rejected.cause), "stopping");
    yield* threads.stopDelegatedTasks({ ...stop, requestedAt: receipt.stopRequestedAt });
    assert.deepEqual((yield* threadState(grandchild)).runs, ["interrupted"]);
    assert.isEmpty(yield* threads.listAppOwnedChildThreadIds(grandchild));
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["same tick", "later"] as const)(
  "a delayed tree Stop preserves a new turn on an existing child (%s)",
  (timing) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const parent = ThreadId.make("thread:stop-and-resume");
      yield* createWatchingThread(parent, 17);
      yield* send(parent, "start", "start_immediately");
      const child = yield* delegate(parent, "child before stop");
      const oldDescendant = yield* delegate(child, "earlier grandchild");
      const original = (yield* projections.getThreadProjection(child)).runs[0]!;
      const stop = { commandId: CommandId.make("stop-before-resume"), threadId: parent };
      const receipt = yield* orchestrator.dispatch({ type: "thread.stop", ...stop });
      if (timing === "later") yield* TestClock.adjust("1 second");
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("ended-before-walk"),
        type: "run.updated",
        threadId: child,
        runId: original.id,
        occurredAt: now,
        payload: { ...original, status: "completed", completedAt: now },
      });
      yield* send(child, "separate request", "start_immediately");
      const next = yield* delegate(child, "new grandchild");
      yield* threads.stopDelegatedTasks({ ...stop, requestedAt: receipt.stopRequestedAt });
      assert.deepEqual((yield* threadState(child)).runs, ["completed", "starting"]);
      assert.deepEqual((yield* threadState(oldDescendant)).runs, ["interrupted"]);
      assert.deepEqual((yield* threadState(next)).runs, ["starting"]);
      yield* delegate(next, "continues");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("a delayed Stop ignores a former worker and its descendants", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parent = ThreadId.make("thread:before-return");
    yield* createWatchingThread(parent, 13);
    yield* send(parent, "delegate", "start_immediately");
    const former = yield* delegate(parent, "former");
    const sibling = yield* delegate(parent, "sibling");
    const nested = yield* delegate(former, "nested");
    const stop = { commandId: CommandId.make("before-return"), threadId: parent };
    const receipt = yield* orchestrator.dispatch({ type: "thread.stop", ...stop });
    // Keep the historical task row but restore the worker's independent fork lineage.
    const thread = yield* projections.getThread(former);
    yield* projections.apply({
      id: EventId.make("event:worker-independent"),
      type: "thread.metadata-updated",
      threadId: former,
      occurredAt: yield* DateTime.now,
      payload: {
        ...thread,
        lineage: { ...thread.lineage, relationshipToParent: "fork" },
      },
    });
    yield* threads.stopDelegatedTasks({ ...stop, requestedAt: receipt.stopRequestedAt });
    assert.deepEqual((yield* threadState(former)).runs, ["starting"]);
    assert.deepEqual((yield* threadState(nested)).runs, ["starting"]);
    assert.deepEqual((yield* threadState(sibling)).runs, ["interrupted"]);
    assert.isFalse(
      yield* threads.wasStoppedByParent(yield* projections.getThread(nested), thread.createdAt),
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a run Stop reached cannot delegate or start a watch, even after it ends", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-barrier");
    yield* createWatchingThread(threadId, 4);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = { ...(yield* orchestrator.getThreadProjection(threadId)).runs[0]!, startedAt: now };
    yield* projections.apply({
      id: EventId.make("event:stop-barrier:running"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "running" },
    });
    // A queued message the user cancelled does not count as the latest run.
    yield* send(threadId, "queued", "queue_after_active");
    const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make("cancel-queued"),
      threadId,
      runId: queued.id,
    });
    // Stop reached the run, but its provider has not stopped it yet.
    yield* projections.apply({
      id: EventId.make("event:stop-barrier:interrupt-request"),
      type: "turn-item.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: TurnItemId.make("turn-item:stop-barrier:interrupt-request"),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId!,
        providerThreadId: run.providerThreadId!,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1_000,
        status: "completed",
        title: "Interrupt requested",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "run_interrupt_request",
        message: "Stop",
      },
    });

    assert.isTrue(Exit.isFailure(yield* Effect.exit(delegate(threadId, "late task"))));
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 5))));

    // A slow watch_pull_request call can land after the stopped run ended.
    yield* projections.apply({
      id: EventId.make("event:stop-barrier:interrupted"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "interrupted", completedAt: now },
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 5))));
    assert.deepEqual(yield* threadState(threadId), {
      runs: ["interrupted", "cancelled"],
      watched: [4],
    });

    // The user can still stop and restart a watch by hand.
    for (const watching of [false, true]) {
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`manual-watch:${watching}`),
        threadId,
        ...pullRequest(4),
        watching,
      });
    }
    assert.deepEqual((yield* threadState(threadId)).watched, [4]);
  }).pipe(Effect.provide(testLayer)),
);

const cutForRestart = (run: OrchestrationV2Run, pending: boolean, workOwner?: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const threadId = run.threadId;
    yield* sink.writeWithEffects({
      events: [
        {
          id: EventId.make(`event:cut:${run.id}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload:
            workOwner === undefined
              ? { ...run, status: "cancelled", startedAt: null, completedAt: now }
              : {
                  ...run,
                  status: "completed",
                  startedAt: now,
                  completedAt: now,
                  restartCancelledBackgroundWork: [
                    { kind: "shell", label: "build", awaited: true, runId: workOwner.id },
                  ],
                },
        },
      ],
      effects: pending
        ? [
            {
              id: `effect:restart-continuation:${run.id}`,
              commandId: CommandId.make(`restart:${run.id}`),
              threadId,
              request: { type: "provider-runtime.continue", sourceRunId: run.id },
            },
          ]
        : [],
    });
  });

const continueRun = (run: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`continue:${run.id}`),
      threadId: run.threadId,
      messageId: MessageId.make(`message:continue:${run.id}`),
      text: "Continue.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
      restartContinuationOfRunId: run.id,
    });
  });

const interruptFollowingRestart = (run: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return yield* threads.interruptThread({
      commandId: CommandId.make(`interrupt:${run.id}`),
      projectId: ProjectId.make("project:thread-stop"),
      threadId: run.threadId,
      runId: run.id,
      followRestart: true,
    });
  });

it.effect("thread.stop keeps a restart continuation of the stopped run from starting", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:stop-restart");
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "work", "start_immediately");
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* cutForRestart(run, true);
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-restart"),
      threadId,
    });
    yield* continueRun(run);
    assert.deepEqual(yield* threadState(threadId), { runs: ["cancelled"], watched: [] });
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["pending", "starting", "finished"] as const)(
  "a targeted interrupt follows repeated restarts while the last continuation is %s",
  (phase) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:targeted-restart");
      yield* createWatchingThread(threadId, 8);
      yield* send(threadId, "work", "start_immediately");
      const latest = orchestrator
        .getThreadProjection(threadId)
        .pipe(Effect.map((p) => p.runs.at(-1)!));
      const source = yield* latest;
      yield* cutForRestart(source, false);
      yield* continueRun(source);
      const second = yield* latest;
      assert.notEqual(second.id, source.id);
      yield* cutForRestart(second, phase === "pending");
      if (phase !== "pending") yield* continueRun(second);
      const target = yield* latest;
      if (phase === "finished") {
        yield* finishRun(target);
        yield* send(threadId, "unrelated", "start_immediately");
      }
      const result = yield* interruptFollowingRestart(source);
      assert.equal(result.type, phase === "finished" ? "already_terminal" : "interrupt_requested");
      if (phase === "pending") yield* continueRun(second);
      assert.deepEqual(yield* threadState(threadId), {
        runs: [
          "cancelled",
          "cancelled",
          ...(phase === "pending"
            ? []
            : phase === "finished"
              ? ["completed", "starting"]
              : ["interrupted"]),
        ],
        watched: [8],
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([true, false])(
  "a targeted interrupt follows the owner of lost work (pending %s)",
  (pending) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const threadId = ThreadId.make("thread:lost-work");
      yield* createWatchingThread(threadId, 8);
      yield* send(threadId, "await build", "start_immediately");
      const owner = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* finishRun(owner);
      yield* send(threadId, "unrelated", "start_immediately");
      const later = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
      yield* cutForRestart(later, pending, owner);
      if (!pending) yield* continueRun(later);
      assert.equal((yield* interruptFollowingRestart(later)).type, "already_terminal");
      assert.equal((yield* interruptFollowingRestart(owner)).type, "interrupt_requested");
      if (pending) yield* continueRun(later);
      assert.deepEqual(yield* threadState(threadId), {
        runs: ["completed", "completed", ...(pending ? [] : ["interrupted"])],
        watched: [8],
      });
      if (!pending) {
        const result = yield* threads.waitForThread({
          threadId,
          projectId: ProjectId.make("project:thread-stop"),
          runId: later.id,
          timeoutMs: 0,
        });
        assert.equal(result.run?.id, later.id);
        assert.equal(result.run?.status, "completed");
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect("a targeted interrupt cancels just the named queued run", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:targeted-queue");
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "active", "start_immediately");
    yield* send(threadId, "cancel", "queue_after_active");
    yield* send(threadId, "keep", "queue_after_active");
    const queued = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
    assert.equal((yield* interruptFollowingRestart(queued)).type, "interrupt_requested");
    assert.deepEqual(yield* threadState(threadId), {
      runs: ["starting", "cancelled", "queued"],
      watched: [8],
    });
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["thread.stop", "run.interrupt", "mcp"] as const)(
  "a committed %s prevents a child restart before the cascade reaches it",
  (kind) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parent = ThreadId.make("thread:parent-stop");
      yield* createWatchingThread(parent, 17);
      yield* send(parent, "delegate", "start_immediately");
      const child = yield* delegate(parent, "child");
      const parentRun = (yield* orchestrator.getThreadProjection(parent)).runs[0]!;
      const source = (yield* orchestrator.getThreadProjection(child)).runs[0]!;
      const stop = { threadId: parent, commandId: CommandId.make("stop-parent-before-crash") };
      yield* orchestrator.dispatch(
        kind === "run.interrupt"
          ? { type: "run.interrupt", ...stop, runId: parentRun.id, holdQueue: true }
          : {
              type: "thread.stop",
              ...stop,
              ...(kind === "mcp" && { stopDelegatedTasks: false as const }),
            },
      );
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("event:child-restart:cancelled"),
        type: "run.updated",
        threadId: child,
        runId: source.id,
        occurredAt: now,
        payload: { ...source, status: "cancelled", startedAt: null, completedAt: now },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("child-restart-continuation"),
        threadId: child,
        messageId: MessageId.make("message:child-restart-continuation"),
        text: "Continue.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: source.id,
      });
      assert.deepEqual((yield* threadState(child)).runs, ["cancelled"]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["thread.stop", "run.interrupt"] as const)(
  "a successful %s blocks a newer restart continuation when completion timestamps tie",
  (stopType) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:stop-resumed-queue");
      yield* createWatchingThread(threadId, 12);
      yield* send(threadId, "first", "start_immediately");
      yield* send(threadId, "queued", "queue_after_active");
      const now = yield* DateTime.now;
      const [first, queued] = (yield* orchestrator.getThreadProjection(threadId)).runs;
      assert.isDefined(first);
      assert.isDefined(queued);
      for (const run of [first!, queued!]) {
        yield* projections.apply({
          id: EventId.make(`event:stop-resumed-queue:hold:${run.id}`),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload:
            run.id === first!.id
              ? { ...run, status: "completed", completedAt: now }
              : { ...run, queueHeld: true },
        });
      }
      // A later turn runs ahead of the held queue, then recovery cancels it.
      yield* send(threadId, "restart source", "start_immediately");
      const source = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* projections.apply({
        id: EventId.make("event:stop-resumed-queue:restart-cancelled"),
        type: "run.updated",
        threadId,
        runId: source.id,
        occurredAt: now,
        payload: { ...source, status: "cancelled", startedAt: now, completedAt: now },
      });
      const at = DateTime.formatIso(now);
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          ${`effect:restart-continuation:${source.id}`}, 'command:restart', ${threadId},
          'provider-runtime.continue',
          ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: source.id })},
          'pending', 0, ${at}, ${at}, ${at}
        )
      `;
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-older-queue"),
        threadId,
      });
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.id === queued!.id,
        )?.status,
        "starting",
      );
      yield* orchestrator.dispatch(
        stopType === "thread.stop"
          ? { type: "thread.stop", commandId: CommandId.make("stop-resumed-queue"), threadId }
          : {
              type: "run.interrupt",
              commandId: CommandId.make("stop-resumed-queue"),
              threadId,
              runId: queued!.id,
              holdQueue: true,
            },
      );
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      const interrupted = stopped.runs.find((run) => run.id === queued!.id)!;
      assert.equal(interrupted.status, "interrupted");
      const interruptResult = stopped.turnItems.find(
        (item) => item.runId === interrupted.id && item.type === "run_interrupt_result",
      );
      assert.equal(interruptResult?.type, "run_interrupt_result");
      assert.equal(
        interruptResult?.type === "run_interrupt_result" ? interruptResult.message : undefined,
        "Stopped by user",
      );
      assert.equal(DateTime.toEpochMillis(interrupted.completedAt!), DateTime.toEpochMillis(now));
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("restart-after-stop"),
        threadId,
        messageId: MessageId.make("message:restart-after-stop"),
        text: "Continue.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: source.id,
      });
      assert.deepEqual(yield* threadState(threadId), {
        runs: ["completed", "interrupted", "cancelled"],
        watched: [],
      });
    }).pipe(Effect.provide(testLayer.pipe(Layer.provideMerge(TestClock.layer())))),
);

it.effect("a delegated task that cannot be stopped fails the walk after its siblings stop", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parentThreadId = ThreadId.make("thread:stop-partial");
    yield* createWatchingThread(parentThreadId, 6);
    yield* send(parentThreadId, "work", "start_immediately");
    const failingChild = yield* delegate(parentThreadId, "unstoppable task");
    yield* TestClock.adjust("1 second");
    const childThreadId = yield* delegate(parentThreadId, "stoppable task");
    // The first child's Stop was already rejected. A retry must still reach its sibling.
    yield* orchestrator
      .dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`stop-partial:stop:${failingChild}`),
        threadId: failingChild,
        expectedParentThreadId: ThreadId.make("thread:wrong-parent"),
      })
      .pipe(Effect.flip);

    const walked = yield* Effect.exit(
      threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("stop-partial"),
      }),
    );
    assert.isTrue(Exit.isFailure(walked));
    assert.deepEqual((yield* threadState(failingChild)).runs, ["starting"]);
    assert.deepEqual((yield* threadState(childThreadId)).runs, ["interrupted"]);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("thread.stop on a finished thread refuses a late agent watch", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-finished");
    yield* createWatchingThread(threadId, 9);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* projections.apply({
      id: EventId.make("event:stop-finished:completed"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", startedAt: now, completedAt: now },
    });

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-finished"),
      threadId,
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 10))));
    assert.deepEqual(yield* threadState(threadId), { runs: ["completed"], watched: [] });
  }).pipe(Effect.provide(testLayer)),
);

it.effect("thread.stop marks a turn it cannot interrupt so a late agent watch is refused", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:stop-lost-session");
    yield* createWatchingThread(threadId, 11);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    // The turn is running, but its provider session is gone, so the interrupt fails.
    yield* projections.apply({
      id: EventId.make("event:stop-lost-session:running"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "running", startedAt: now },
    });
    yield* projections.apply({
      id: EventId.make("event:stop-lost-session:turn"),
      type: "provider-turn.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: ProviderTurnId.make("provider-turn:stop-lost-session"),
        providerThreadId: run.providerThreadId!,
        nodeId: run.rootNodeId!,
        runAttemptId: run.activeAttemptId!,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    });

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-lost-session"),
      threadId,
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 12))));
    assert.deepEqual(yield* threadState(threadId), { runs: ["running"], watched: [] });
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["settle", "archive"] as const)(
  "%s ends watches and rejects new ones until restored",
  (action) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(`thread:watch-${action}`);
      yield* createWatchingThread(threadId, 20);
      const previous = (yield* orchestrator.getThreadProjection(threadId)).thread.pullRequests![0]!
        .watch!;
      yield* orchestrator.dispatch({
        type: action === "settle" ? "thread.settle" : "thread.archive",
        commandId: CommandId.make(`watch-${action}`),
        threadId,
      });
      assert.deepEqual((yield* threadState(threadId)).watched, []);
      assert.isTrue(Exit.isFailure(yield* Effect.exit(watch(threadId, 21))));
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.pull-request-watch.sync",
              commandId: CommandId.make(`late-${action}`),
              threadId,
              ...pullRequest(20),
              startedAt: previous.startedAt,
              watch: previous,
            }),
          ),
        ),
      );
      yield* orchestrator.dispatch({
        ...(action === "settle"
          ? { type: "thread.unsettle" as const, reason: "user" as const }
          : { type: "thread.unarchive" as const }),
        commandId: CommandId.make(`watch-restore-${action}`),
        threadId,
      });
      assert.deepEqual((yield* threadState(threadId)).watched, []);
      yield* watch(threadId, 22);
      assert.deepEqual((yield* threadState(threadId)).watched, [22]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  ["thread.stop", false],
  ["thread.stop", true],
  ["run.interrupt", false],
  ["run.interrupt", true],
] as const)(
  "%s cancels buffered wakes (already held: %s) and preserves durable queued messages",
  ([type, queueHeld]) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(`thread:stop-buffered:${type}:${queueHeld}`);
      yield* createWatchingThread(threadId, 5);
      yield* send(threadId, "active", "start_immediately");
      yield* send(threadId, "user follow-up", "queue_after_active");
      for (const creationSource of ["provider", "server"] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`notification:${type}:${creationSource}`),
          threadId,
          messageId: MessageId.make(`notification:${type}:${creationSource}`),
          text: "Background activity updated",
          attachments: [],
          createdBy: "agent",
          creationSource,
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
          dispatchMode: { type: "queue_after_active" },
        });
      }
      const before = yield* orchestrator.getThreadProjection(threadId);
      const buffered = before.runs.find((run) =>
        before.messages.some(
          (message) => message.id === run.userMessageId && message.creationSource === "provider",
        ),
      )!;
      if (queueHeld) {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        yield* projections.apply({
          id: EventId.make(`held:${type}`),
          type: "run.updated",
          threadId,
          runId: buffered.id,
          occurredAt: yield* DateTime.now,
          payload: { ...buffered, queueHeld: true },
        });
      }
      const stop = { commandId: CommandId.make(`stop:${type}`), threadId };
      yield* orchestrator.dispatch(
        type === "run.interrupt"
          ? { ...stop, type, runId: before.runs[0]!.id, holdQueue: true }
          : { ...stop, type },
      );
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(stopped.runs.find((run) => run.id === buffered.id)?.status, "cancelled");
      assert.equal(
        stopped.attempts.find((attempt) => attempt.runId === buffered.id)?.status,
        "cancelled",
      );
      assert.equal(
        stopped.nodes.find((node) => node.id === buffered.rootNodeId)?.status,
        "cancelled",
      );
      assert.deepEqual(
        stopped.runs.filter((run) => run.status === "queued").map((run) => run.queueHeld),
        [true, true],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  { ending: "cancelled", question: "resolved" },
  { ending: "interrupted", question: "resolved" },
  { ending: "completed", question: "pending" },
  { ending: "failed", question: "pending" },
] as const)(
  "a $ending delegated task leaves its async question $question",
  ({ ending, question }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parentThreadId = ThreadId.make(`thread:stop-question-parent:${ending}`);
      yield* createWatchingThread(parentThreadId, 20);
      yield* send(parentThreadId, "first", "start_immediately");
      const childThreadId = yield* delegate(parentThreadId, `question task ${ending}`);
      const childRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
      assert.equal(
        (yield* orchestrator.getThreadProjection(childThreadId)).nodes.find(
          (node) => node.id === childRun.rootNodeId,
        )?.runId,
        childRun.id,
      );
      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("event:stop-question:request"),
        type: "runtime-request.updated",
        threadId: childThreadId,
        runId: childRun.id,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make("request:stop-question"),
          nodeId: childRun.rootNodeId!,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      });
      const request = Effect.map(
        orchestrator.getThreadProjection(childThreadId),
        (projection) => projection.runtimeRequests[0],
      );

      // While the task runs, its question stays open.
      yield* orchestrator.recoverDelegatedTask(childThreadId, childRun.id);
      assert.equal((yield* request)?.status, "pending");
      if (ending === "interrupted") {
        // What task_cancel dispatches.
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop-question-child"),
          threadId: childThreadId,
        });
      } else {
        yield* projections.apply({
          id: EventId.make(`event:stop-question:${ending}`),
          type: "run.updated",
          threadId: childThreadId,
          runId: childRun.id,
          occurredAt: now,
          payload: { ...childRun, status: ending, startedAt: now, completedAt: now },
        });
      }
      yield* orchestrator.recoverDelegatedTask(childThreadId, childRun.id);
      if (ending === "cancelled") {
        // A process-loss cancellation keeps the question and its task open. An explicit
        // Stop still reaches the run, even after its provider disappeared.
        assert.equal((yield* request)?.status, "pending");
        assert.isTrue(yield* orchestrator.delegatedTaskResultPending(childThreadId));
        const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
        assert.isNull(task.result);
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop-cut-question-child"),
          threadId: childThreadId,
          cancelTask: { parentThreadId, taskId: task.id },
        });
      }
      assert.equal((yield* request)?.status, question);
      assert.equal((yield* request)?.decision, question === "resolved" ? "cancel" : undefined);
    }).pipe(Effect.provide(testLayer)),
);

const seedAsyncChoice = (threadId: ThreadId, original: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const sink = yield* EventSink.EventSinkV2;
    const requestId = RuntimeRequestId.make("request:cut-choice");
    const nodeId = NodeId.make("node:cut-choice");
    const base = { threadId, runId: original.id, occurredAt: now, nodeId };
    yield* sink.write({
      commandId: CommandId.make("command:runtime-reconcile:cut-choice"),
      events: [
        {
          ...base,
          id: EventId.make("event:cut-choice-node"),
          type: "node.updated",
          payload: {
            id: nodeId,
            threadId,
            runId: original.id,
            parentNodeId: original.rootNodeId,
            rootNodeId: original.rootNodeId!,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: original.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          ...base,
          id: EventId.make("event:cut-choice-request"),
          type: "runtime-request.updated",
          payload: {
            id: requestId,
            nodeId,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        },
        {
          ...base,
          id: EventId.make("event:cut-choice-item"),
          type: "turn-item.updated",
          payload: {
            id: TurnItemId.make("item:cut-choice"),
            type: "user_input_request",
            threadId,
            runId: original.id,
            nodeId,
            providerThreadId: original.providerThreadId,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            requestId,
            responseMode: "message",
            questions: [{ id: "color", header: "Color", question: "Which color?", options: [] }],
          },
        },
      ],
    });
    return requestId;
  });

const finishRun = (run: OrchestrationV2Run) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = run.threadId;
    const now = yield* DateTime.now;
    yield* projections.apply({
      type: "run.updated",
      id: EventId.make("event:completed:" + run.id),
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", startedAt: now, completedAt: now },
    });
  });
it.effect.each(["before", "after"] as const)(
  "Stop invalidates a Codex wake pause arriving %s its receipt",
  (timing) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:goal-stop");
      yield* createWatchingThread(threadId, 18);
      yield* send(threadId, "keep working", "start_immediately");
      const original = yield* orchestrator.getThreadProjection(threadId);
      const run = original.runs[0]!;
      const provider = original.providerThreads.find((row) => row.id === run.providerThreadId)!;
      yield* finishRun(run);
      const paused = {
        ...provider,
        lastRunOrdinal: run.ordinal,
        status: "idle" as const,
        goal: { objective: "Fix this", status: "paused" as const, resumeOnWake: true as const },
      };
      const update = (id: string) =>
        sink.write({
          events: [
            {
              id: EventId.make(id),
              type: "provider-thread.updated",
              threadId,
              driver: provider.driver,
              occurredAt: original.thread.updatedAt,
              payload: paused,
            },
          ],
        });
      const read = () =>
        orchestrator
          .getThreadProjection(threadId)
          .pipe(
            Effect.map(
              (state) => state.providerThreads.find((row) => row.id === provider.id)?.goal,
            ),
          );
      if (timing === "before") {
        yield* update("paused");
        assert.isTrue((yield* read())?.resumeOnWake);
      }
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-goal"),
        threadId,
      });
      if (timing === "after") yield* update("pause-completed");
      assert.deepEqual(yield* read(), { objective: "Fix this", status: "paused" });
      yield* update("stale-provider-echo");
      yield* send(threadId, "unrelated question", "start_immediately");
      assert.isUndefined((yield* read())?.resumeOnWake);
    }).pipe(Effect.provide(testLayer)),
);

const sendFreshScheduledTurn = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      threadId,
      commandId: CommandId.make("command:scheduled-question"),
      messageId: MessageId.make("message:scheduled-question"),
      text: "Check the build",
      createdBy: "user",
      creationSource: "mcp",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      scheduledTaskId: ScheduledTaskId.make("schedule:choice"),
      freshContext: true,
    });
  });

it.effect.each(["scheduled", "ordinary"] as const)(
  "the %s session gets its child results after a different session runs",
  (owner) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:scheduled-result");
      yield* createWatchingThread(threadId, 34);
      yield* send(threadId, "ordinary", "start_immediately");
      const first = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      if (owner === "scheduled") {
        yield* finishRun(first);
        yield* sendFreshScheduledTurn(threadId);
      }
      const parent = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      const childThreadId = yield* delegate(threadId, "check the build");
      yield* finishRun(parent);
      if (owner === "scheduled") yield* send(threadId, "continue ordinary", "start_immediately");
      else yield* sendFreshScheduledTurn(threadId);
      const other = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      assert.notEqual(other.providerThreadId, parent.providerThreadId);
      const child = (yield* orchestrator.getThreadProjection(childThreadId)).runs.at(-1)!;
      yield* finishRun(child);
      yield* orchestrator.recoverDelegatedTask(childThreadId, child.id);
      const cohort = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === parent.id,
      )?.delegatedCompletion;
      const delivery = cohort?.delivery;
      if (!delivery) return assert.fail("Expected a delegated delivery");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make("command:scheduled-result"),
        messageId: delivery.messageId,
        text: "A task completed.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: {
          parentRunId: parent.id,
          generation: delivery.generation,
          taskIds: delivery.taskIds,
        },
      });
      yield* finishRun(other);
      yield* orchestrator.resumeQueuedRuns;
      const wake = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.userMessageId === delivery.messageId,
      );
      assert.equal(wake?.status, "starting");
      assert.equal(wake?.providerThreadId, parent.providerThreadId);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("a queued answer waits for the scheduled session that asked it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:answer-scheduled");
    yield* createWatchingThread(threadId, 33);
    yield* send(threadId, "ordinary", "start_immediately");
    const initial = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
    yield* finishRun(initial);
    yield* sendFreshScheduledTurn(threadId);
    const scheduled = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
    assert.notEqual(scheduled.providerThreadId, initial.providerThreadId);
    const requestId = yield* seedAsyncChoice(threadId, scheduled);
    yield* finishRun(scheduled);
    yield* send(threadId, "continue ordinary", "start_immediately");
    const active = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
    assert.equal(active.providerThreadId, initial.providerThreadId);
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      threadId,
      commandId: CommandId.make("command:answer-schedule"),
      requestId,
      answers: { color: "green" },
      createdBy: "user",
      creationSource: "web",
    });
    const answered = yield* orchestrator.getThreadProjection(threadId);
    const answer = answered.runs.at(-1)!;
    assert.equal(answer.status, "queued");
    assert.equal(
      answered.messages.find((row) => row.id === answer.userMessageId)?.askingProviderThreadId,
      scheduled.providerThreadId,
    );
    const refused = yield* orchestrator
      .dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("command:steer-schedule"),
        threadId,
        queuedRunId: answer.id,
        targetRunId: active.id,
      })
      .pipe(Effect.flip);
    if (refused._tag !== "OrchestratorDispatchError")
      return assert.fail("Expected a steering refusal");
    assert.match(String(refused.cause), /scheduled task's question/);
    yield* finishRun(active);
    yield* orchestrator.resumeQueuedRuns;
    const resumed = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
      (run) => run.id === answer.id,
    );
    assert.equal(resumed?.status, "starting");
    assert.equal(resumed?.providerThreadId, scheduled.providerThreadId);
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  { stopping: true, olderHold: false, answerHeld: false },
  { stopping: true, olderHold: true, answerHeld: true },
  { stopping: false, olderHold: true, answerHeld: false },
])(
  "an async answer preserves a previous queue hold (stopping=$stopping, older hold=$olderHold)",
  ({ stopping, olderHold, answerHeld }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:answer-during-stop");
      yield* createWatchingThread(threadId, 31);
      yield* send(threadId, "ask", "start_immediately");
      const active = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const requestId = yield* seedAsyncChoice(threadId, active);
      const now = yield* DateTime.now;
      const base = { threadId, runId: active.id, occurredAt: now };
      yield* projections.apply({
        ...base,
        id: EventId.make("event:answer-running"),
        type: "run.updated",
        payload: { ...active, status: "running", startedAt: now },
      });
      if (olderHold) {
        yield* send(threadId, "paused", "queue_after_active");
        const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
        yield* projections.apply({
          ...base,
          id: EventId.make("event:older-hold"),
          type: "run.updated",
          runId: queued.id,
          payload: { ...queued, queueHeld: true },
        });
      }
      if (stopping) {
        yield* projections.apply({
          ...base,
          id: EventId.make("event:answer-stop"),
          type: "turn-item.updated",
          payload: {
            id: TurnItemId.make("item:answer-stop"),
            threadId,
            runId: active.id,
            nodeId: active.rootNodeId!,
            providerThreadId: active.providerThreadId!,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 12,
            status: "completed",
            title: "Interrupt requested",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "run_interrupt_request",
            message: "Stop",
          },
        });
      }
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        threadId,
        commandId: CommandId.make("command:answer-card"),
        requestId,
        answers: { color: "red" },
        createdBy: "user",
        creationSource: "web",
        modelSelection: { ...modelSelection, model: "ignored-when-busy" },
      });
      const answer = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      assert.equal(answer.status, "queued");
      assert.equal(answer.queueHeld === true, answerHeld);
      assert.deepEqual(answer.modelSelection, modelSelection);
      yield* projections.apply({
        ...base,
        id: EventId.make("event:answer-end"),
        type: "run.updated",
        payload: {
          ...active,
          status: stopping ? "interrupted" : "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* orchestrator.resumeQueuedRuns;
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        after.runs.find((run) => run.id === answer.id)?.status,
        answerHeld ? "queued" : "starting",
      );
      if (olderHold) assert.isTrue(after.runs[1]?.queueHeld);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("an image can answer an async question without accompanying text", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:answer-image");
    yield* createWatchingThread(threadId, 32);
    yield* send(threadId, "ask", "start_immediately");
    const active = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    const requestId = yield* seedAsyncChoice(threadId, active);
    const image = {
      type: "image" as const,
      id: ChatAttachmentId.make("image-id"),
      name: "red.png",
      mimeType: "image/png",
      sizeBytes: 20,
    };
    yield* orchestrator.dispatch({
      type: "runtime-request.respond",
      threadId,
      commandId: CommandId.make("command:answer-image"),
      requestId,
      answers: { color: "" },
      attachmentsByQuestionId: { color: [image] },
      createdBy: "user",
      creationSource: "web",
    });
    const answered = yield* orchestrator.getThreadProjection(threadId);
    const message = answered.messages.find((row) => row.id === "async-answer:" + requestId);
    assert.deepEqual(message?.attachments, [image]);
    assert.equal(message?.text, "Which color?");
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "a wait follows the answer to a restart-cut delegated question through output submission",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const sink = yield* EventSink.EventSinkV2;
      const parent = ThreadId.make("thread:recovered-question-parent");
      yield* createWatchingThread(parent, 21);
      yield* send(parent, "choose a color", "start_immediately");
      const threadId = yield* delegate(parent, "return a color");
      const { thread, runs } = yield* orchestrator.getThreadProjection(threadId);
      const original = runs[0]!;
      const now = yield* DateTime.now;
      const requestId = yield* seedAsyncChoice(threadId, original);
      const outputSchema = {
        type: "object",
        properties: { color: { type: "string" } },
        required: ["color"],
      };
      yield* sink.write({
        commandId: CommandId.make("command:runtime-reconcile:cancel-cut-choice"),
        events: [
          {
            threadId,
            runId: original.id,
            occurredAt: now,
            nodeId: original.rootNodeId!,
            id: EventId.make("event:cut-choice-cancel"),
            type: "run.updated",
            payload: {
              ...original,
              outputSchema,
              status: "cancelled",
              startedAt: now,
              completedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.recoverDelegatedTask(threadId, original.id);
      const input = {
        threadId,
        projectId: thread.projectId,
        runId: original.id,
        timeoutMs: 1000,
        untilOutput: true,
      };
      const waiting = yield* threads.waitForThread(input).pipe(Effect.forkChild);
      yield* TestClock.adjust(0);
      assert.isTrue(yield* orchestrator.delegatedTaskResultPending(threadId));
      const selection = { ...modelSelection, model: "gpt-5.4" };
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make("command:cut-choice-answer"),
        threadId,
        requestId,
        answers: { color: "red" },
        modelSelection: selection,
        createdBy: "user",
        creationSource: "web",
      });
      const answered = yield* orchestrator.getThreadProjection(threadId);
      const answer = answered.runs.at(-1)!;
      assert.notEqual(answer.id, original.id);
      assert.deepEqual(answer.modelSelection, selection);
      assert.deepEqual(answer.outputSchema, outputSchema);
      assert.equal(answered.messages.at(-1)?.creationSource, "web");
      const submitted = yield* threads.submitRunOutput({
        threadId,
        commandId: CommandId.make("command:cut-choice-output"),
        json: encodeJson({ color: "red" }),
      });
      assert.equal(submitted.runId, answer.id);
      const completed = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
      yield* sink.write({
        commandId: CommandId.make("command:cut-choice-complete"),
        events: [
          {
            id: EventId.make("event:cut-choice-complete"),
            threadId,
            runId: completed.id,
            occurredAt: now,
            type: "run.updated",
            payload: { ...completed, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      for (const result of [yield* Fiber.join(waiting), yield* threads.waitForThread(input)]) {
        assert.isFalse(result.timedOut);
        assert.equal(result.run?.id, answer.id);
        assert.deepEqual(result.run?.output?.value, { color: "red" });
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect("a hidden delegate inherits neither the group nor its parent's pin and PR watch", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:group-owner");
    const group = { id: "release", name: "Release" };
    yield* createWatchingThread(threadId, 5);
    yield* orchestrator.dispatch({
      type: "thread.group.set",
      commandId: CommandId.make("group-create"),
      threadId,
      expectedGroup: null,
      change: { kind: "create", group },
    });
    yield* orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin-parent"),
      threadId,
    });
    yield* send(threadId, "Check release", "start_immediately");
    const childId = yield* delegate(threadId, "Check release notes");
    const child = yield* projections.getThread(childId);
    const ownerTask = (yield* orchestrator.getThreadProjection(threadId)).subagents[0]!;
    assert.equal(yield* orchestrator.findAppOwnedTaskThreadId(ownerTask.id), threadId);
    assert.isNull(yield* orchestrator.findAppOwnedTaskThreadId(NodeId.make("unknown")));
    assert.isNotOk(child.group);
    assert.isNull(child.pinnedAt);
    assert.deepEqual(child.pullRequests, []);
    assert.equal(child.lineage.parentThreadId, threadId);

    // Restore a legacy child payload that inherited its parent's group.
    yield* projections.apply({
      id: EventId.make("event:legacy-child-group"),
      type: "thread.metadata-updated",
      threadId: childId,
      occurredAt: yield* DateTime.now,
      payload: { ...child, group },
    });
    assert.isNotOk((yield* projections.getThread(childId)).group);
    assert.deepEqual(
      (yield* projections.getThreadGroupMembers(group.id)).map((member) => member.id),
      [threadId],
    );
    yield* orchestrator.dispatch({
      type: "thread.group.set",
      commandId: CommandId.make("group-rename"),
      threadId,
      expectedGroup: group,
      change: { kind: "rename", name: "Release 2" },
    });
    yield* orchestrator.dispatch({
      type: "thread.group.set",
      commandId: CommandId.make("group-dissolve"),
      threadId,
      expectedGroup: { ...group, name: "Release 2" },
      change: { kind: "dissolve" },
    });
    const parent = yield* projections.getThread(threadId);
    assert.isNotOk(parent.group);
    assert.isOk(parent.pinnedAt);
    assert.equal(parent.pullRequests?.length, 1);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("archive rejects a running delegated task but allows a terminal one", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:archive-owner");
    yield* createWatchingThread(threadId, 6);
    yield* send(threadId, "Check release", "start_immediately");
    yield* delegate(threadId, "Inspect changelog");
    const archive = {
      type: "thread.archive",
      commandId: CommandId.make("archive-parent"),
      threadId,
    } as const;
    const error = yield* Effect.flip(orchestrator.dispatch(archive));
    assert.match(String(error.cause), /running delegated tasks/);
    assert.isNull((yield* projections.getThread(threadId)).archivedAt);
    const task = (yield* orchestrator.getThreadProjection(threadId)).subagents[0]!;
    const now = yield* DateTime.now;
    yield* projections.apply({
      id: EventId.make("event:worker-finished"),
      type: "subagent.updated",
      threadId,
      occurredAt: now,
      payload: { ...task, status: "completed", updatedAt: now },
    });
    yield* orchestrator.dispatch({ ...archive, commandId: CommandId.make("archive-after-worker") });
    assert.isNotNull((yield* projections.getThread(threadId)).archivedAt);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("deletion follows nested and archived children, preserving separate forks", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:delete-parent");
    yield* createWatchingThread(threadId, 7);
    yield* send(threadId, "Check release", "start_immediately");
    const childId = yield* delegate(threadId, "Check release suite");
    const child = yield* projections.getThread(childId);
    const nestedId = ThreadId.make("thread:archived-child");
    const forkId = ThreadId.make("thread:independent-fork");
    const now = yield* DateTime.now;
    for (const id of [nestedId, forkId]) {
      yield* projections.apply({
        id: EventId.make(`event:create:${id}`),
        type: "thread.created",
        threadId: id,
        occurredAt: now,
        payload: {
          ...child,
          id,
          archivedAt: now,
          lineage: {
            rootThreadId: threadId,
            parentThreadId: childId,
            relationshipToParent: id === forkId ? "fork" : "subagent",
          },
        },
      });
    }
    yield* orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete-parent"),
      threadId,
    });
    for (const id of [threadId, childId, nestedId])
      assert.isNotNull((yield* projections.getThread(id)).deletedAt);
    assert.isNull((yield* projections.getThread(forkId)).deletedAt);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("only a live provider-native subagent can delegate from a settled parent run", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:background-parent");
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "Inspect", "start_immediately");
    const initial = yield* orchestrator.getThreadProjection(threadId);
    const run = initial.runs[0]!;
    const now = yield* DateTime.now;
    const providerThreadId = ProviderThreadId.make("provider:background-parent");
    const driver = ProviderDriverKind.make("codex");
    yield* projections.apply({
      id: EventId.make("event:foreground-complete"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "completed", providerThreadId, completedAt: now },
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(delegate(threadId, "No active worker"))));
    yield* projections.apply({
      id: EventId.make("event:native-roster"),
      type: "provider-thread.updated",
      threadId,
      driver,
      providerInstanceId: instanceId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: run.rootNodeId,
        nativeThreadRef: { driver, nativeId: "native-1", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        pendingBackgroundTasks: [{ taskId: "native-worker", kind: "subagent", runId: run.id }],
      },
    });
    yield* projections.apply({
      id: EventId.make("event:native-active"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: now,
      payload: { ...initial.thread, activeProviderThreadId: providerThreadId },
    });
    const child = yield* delegate(threadId, "Follow the incident");
    assert.equal((yield* projections.getThread(child)).lineage.parentThreadId, threadId);
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-native-parent"),
      threadId,
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(delegate(threadId, "A late call after stop"))));
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([
  "stop",
  "idle",
  "interrupt",
  "bound",
  "restart",
  "working",
  "background",
  "question",
  "returned",
  "unreadable",
] as const)("a parent Stop repairs only idle unbound follow-up cards (%s)", (kind) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const parentId = ThreadId.make("thread:orphan-owner");
    yield* createWatchingThread(parentId, 1);
    yield* send(parentId, "Review", "start_immediately");
    const childId = yield* delegate(parentId, "Initial report");
    const now = yield* DateTime.now;
    const first = (yield* store.getThreadRecords(childId, ["runs"])).runs[0]!;
    yield* store.apply({
      id: EventId.make("event:first-answer"),
      type: "message.updated",
      threadId: childId,
      runId: first.id,
      occurredAt: now,
      payload: {
        id: MessageId.make("first-answer"),
        threadId: childId,
        runId: first.id,
        nodeId: null,
        role: "assistant",
        text: "Done",
        attachments: [],
        streaming: false,
        createdBy: "agent",
        creationSource: "server",
        createdAt: now,
        updatedAt: now,
      },
    });
    yield* finishRun(first);
    yield* orchestrator.recoverDelegatedTasks;
    const original = (yield* store.getThreadRecords(parentId, ["subagents"])).subagents[0]!;
    assert.equal(original.result, "Done");
    yield* send(childId, "Follow up", "start_immediately");
    // Drain the start event's parent sync before simulating an old projection
    // directly. Otherwise it can observe our artificial completion and repair it.
    yield* TestClock.adjust(0);
    const child = yield* store.getThreadRecords(childId, ["runs", "providerThreads"]);
    const followup = child.runs.at(-1)!;
    const taskId = followup.delegatedTaskId!;
    assert.isDefined(taskId);
    const parent = yield* store.getThreadRecords(parentId, ["runs", "subagents"]);
    const task = parent.subagents.find((row) => row.id === taskId)!;
    assert.isDefined(task);
    if (kind !== "working") {
      yield* finishRun(followup);
      for (const provider of child.providerThreads) {
        yield* store.apply({
          id: EventId.make("event:idle:" + provider.id),
          type: "provider-thread.updated",
          threadId: childId,
          driver: provider.driver,
          occurredAt: now,
          payload: {
            ...provider,
            status: "idle",
            pendingBackgroundTasks:
              kind === "background"
                ? [{ taskId: "monitor", kind: "monitor", runId: followup.id }]
                : [],
          },
        });
      }
    }
    if (kind !== "bound") {
      // Reproduce an old projection that lost the follow-up's task binding.
      yield* sql`UPDATE orchestration_v2_projection_runs
          SET payload_json = json_remove(payload_json, '$.delegatedTaskId')
          WHERE run_id = ${followup.id}`;
    }
    if (kind === "idle") {
      yield* finishRun(parent.runs[0]!);
    } else if (kind === "question") {
      yield* seedAsyncChoice(childId, followup);
    } else if (kind === "restart") {
      const at = DateTime.formatIso(now);
      yield* sql`INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          ${"effect:restart-continuation:" + followup.id}, 'command:restart', ${childId},
          'provider-runtime.continue',
          ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: followup.id })},
          'pending', 0, ${at}, ${at}, ${at}
        )`;
    } else if (kind === "returned") {
      yield* store.apply({
        id: EventId.make("event:returned"),
        type: "thread.metadata-updated",
        threadId: childId,
        occurredAt: now,
        payload: {
          ...child.thread,
          lineage: { ...child.thread.lineage, relationshipToParent: "fork" },
        },
      });
    } else if (kind === "unreadable") {
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'running', payload_json = '{}'
          WHERE run_id = ${followup.id}`;
    } else if (kind === "interrupt") {
      // Unrelated parent history must stay unread even when disposing a completion.
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns
          (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status, payload_json)
          VALUES ('old:turn', ${parentId}, 'old:provider', 'old:node', 1, 'completed', '{}')`;
    }
    const commandId = CommandId.make("repair-" + kind);
    yield* orchestrator.dispatch(
      kind === "interrupt" || kind === "unreadable"
        ? {
            type: "run.interrupt",
            holdQueue: true,
            threadId: parentId,
            runId: parent.runs[0]!.id,
            commandId,
          }
        : { type: "thread.stop", threadId: parentId, commandId },
    );
    const stopped = yield* store.getThreadRecords(parentId, [
      "runs",
      "nodes",
      "subagents",
      "turnItems",
    ]);
    assert.equal(stopped.runs[0]!.status, kind === "idle" ? "completed" : "interrupted");
    assert.equal(stopped.subagents.find((row) => row.id === original.id)?.result, "Done");
    const updated = stopped.subagents.find((row) => row.id === taskId)!;
    assert.equal(updated.completionDelivery?.state, "disposed");
    const expected =
      kind === "stop" || kind === "interrupt" || kind === "idle" ? "cancelled" : task.status;
    assert.equal(updated.status, expected);
    assert.equal(stopped.nodes.find((row) => row.id === taskId)?.status, expected);
    assert.equal(
      stopped.turnItems.find((item) => item.type === "subagent" && item.subagentId === taskId)
        ?.status,
      expected,
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each(["orphan", "held", "native"] as const)(
  "task_cancel settles %s work without resuming the user's held queue or waking its parent",
  (kind) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const parentThreadId = ThreadId.make(`thread:cancel-${kind}-parent`);
      yield* createWatchingThread(parentThreadId, 1);
      yield* send(parentThreadId, "Review", "start_immediately");
      const threadId = yield* delegate(parentThreadId, "Cancel my report");
      const sql = yield* SqlClient.SqlClient;
      const [launch] = yield* sql<{ readonly parent: string }>`
        SELECT json_extract(payload_json,'$.delegate.parentThreadId') AS parent
        FROM orchestration_v2_effect_outbox
        WHERE effect_type='provider-turn.start' AND thread_id=${threadId}
      `;
      assert.equal(launch?.parent, parentThreadId);
      const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
      if (kind === "orphan") {
        // Simulate a legacy/imported child whose execution row did not survive.
        yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId}`;
      } else if (kind === "held") {
        yield* send(threadId, "Preserve this user note", "queue_after_active");
        const child = yield* orchestrator.getThreadProjection(threadId);
        for (const run of child.runs) {
          yield* projections.apply({
            id: EventId.make(`event:hold-${run.id}`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: yield* DateTime.now,
            payload: { ...run, status: "queued", queueHeld: true, startedAt: null },
          });
        }
      } else {
        const initial = yield* orchestrator.getThreadProjection(threadId);
        const run = initial.runs[0]!;
        const now = yield* DateTime.now;
        const providerThreadId = run.providerThreadId!;
        const driver = ProviderDriverKind.make("codex");
        yield* projections.apply({
          id: EventId.make("event:foreground-complete"),
          type: "run.updated",
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "completed", providerThreadId, completedAt: now },
        });

        yield* projections.apply({
          id: EventId.make("event:background-provider-turn"),
          type: "provider-turn.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: ProviderTurnId.make("provider-turn:background"),
            providerThreadId,
            nodeId: run.rootNodeId!,
            runAttemptId: run.activeAttemptId!,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        });
        yield* projections.apply({
          id: EventId.make("event:native-roster"),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: run.rootNodeId,
            nativeThreadRef: { driver, nativeId: "native-1", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            pendingBackgroundTasks: [{ taskId: "native-worker", kind: "subagent", runId: run.id }],
          },
        });
        yield* projections.apply({
          id: EventId.make("event:native-active"),
          type: "thread.metadata-updated",
          threadId,
          occurredAt: now,
          payload: { ...initial.thread, activeProviderThreadId: providerThreadId },
        });
      }
      const cancel = {
        type: "thread.stop" as const,
        commandId: CommandId.make(`cancel-${kind}`),
        threadId,
        cancelTask: { parentThreadId, taskId: task.id },
      };
      // Replacing the task ID cannot stop this or a sibling's work.
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              ...cancel,
              commandId: CommandId.make(`wrong-owner-${kind}`),
              cancelTask: { parentThreadId, taskId: NodeId.make("node:wrong-owner") },
            }),
          ),
        ),
      );
      yield* orchestrator.dispatch(cancel);
      yield* orchestrator.dispatch(cancel);
      if (kind === "native") {
        const child = yield* orchestrator.getThreadProjection(threadId);
        assert.isTrue(child.turnItems.some((item) => item.type === "run_interrupt_request"));
        assert.isTrue(
          child.providerThreads.every(
            (provider) => (provider.pendingBackgroundTasks?.length ?? 0) === 0,
          ),
        );
        assert.equal(child.runs[0]?.status, "completed");
      }
      if (kind === "held") {
        const child = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(child.runs[0]?.status, "cancelled");
        assert.equal(child.runs[1]?.status, "queued");
        assert.isTrue(child.runs[1]?.queueHeld);
      }
      const parent = yield* orchestrator.getThreadProjection(parentThreadId);
      const settled = parent.subagents.find((row) => row.id === task.id);
      assert.equal(settled?.completionDelivery?.state, "disposed");
      assert.equal(settled?.status, kind === "native" ? "interrupted" : "cancelled");
      assert.equal(parent.nodes.find((row) => row.id === task.id)?.status, settled?.status);
      assert.equal(
        parent.turnItems.find((row) => row.type === "subagent" && row.subagentId === task.id)
          ?.status,
        settled?.status,
      );
      assert.isTrue(parent.runs[0]?.delegatedCompletion?.delivery == null);
    }).pipe(Effect.provide(testLayer)),
);

const privateCard = (threadId: ThreadId, runId: RunId, nodeId: NodeId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const card = {
      type: "secret_request.record" as const,
      threadId,
      runId,
      nodeId,
      turnItemId: TurnItemId.make("item:private-card"),
      label: "Command inputs",
      reason: "Sign in",
      delivery: "file" as const,
      fields: [
        { name: "account", label: "Account", secret: false },
        { name: "token", label: "Token" },
      ],
    };
    yield* orchestrator.dispatch({
      ...card,
      commandId: CommandId.make("card:pending"),
      secretStatus: "pending",
    });
    return card;
  });

it.effect(
  "Stop closes pending private fields and refuses a late answer in the superseded run",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:grouped-private-card");
      yield* createWatchingThread(threadId, 4);
      yield* send(threadId, "Prepare the command", "start_immediately");
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const card = yield* privateCard(threadId, run.id, run.rootNodeId!);
      yield* orchestrator.dispatch({
        type: "thread.stop",
        threadId,
        commandId: CommandId.make("card:stop"),
      });
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      const item = stopped.turnItems.find((row) => row.id === card.turnItemId);
      assert.deepInclude(item, {
        fields: card.fields,
        secretStatus: "cancelled",
        status: "cancelled",
      });
      assert.isTrue(
        Exit.isFailure(
          yield* Effect.exit(
            orchestrator.dispatch({
              ...card,
              commandId: CommandId.make("card:late-answer"),
              secretStatus: "saved",
            }),
          ),
        ),
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "only the winning private submission reaches files and no field value reaches SQLite",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const requests = yield* SecretRequests.SecretRequests;
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("thread:private-persistence");
      yield* createWatchingThread(threadId, 8);
      yield* send(threadId, "Authenticate the command", "start_immediately");
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const { turnItemId } = yield* privateCard(threadId, run.id, run.rootNodeId!);
      const submissions = [
        { account: "synthetic-account-1", token: "synthetic-token-1" },
        { account: "synthetic-account-2", token: "synthetic-token-2" },
      ];
      const attempts = yield* Effect.forEach(
        submissions,
        (values) =>
          Effect.exit(requests.answer({ threadId, turnItemId, answer: { type: "save", values } })),
        { concurrency: 2 },
      );
      assert.lengthOf(attempts.filter(Exit.isSuccess), 1);
      const winning = submissions[attempts.findIndex(Exit.isSuccess)]!;
      const files = yield* requests.saveToFiles({ threadId, turnItemId });
      assert.equal(yield* fs.readFileString(files.account!), winning.account);
      assert.equal(yield* fs.readFileString(files.token!), winning.token);
      const records = {
        events: yield* sql<{
          readonly payload_json: string;
        }>`SELECT * FROM orchestration_events WHERE stream_id = ${threadId}`,
        turns:
          yield* sql`SELECT * FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}`,
        receipts:
          yield* sql`SELECT * FROM orchestration_command_receipts WHERE aggregate_id = ${threadId}`,
        effects: yield* sql`SELECT * FROM orchestration_v2_effect_outbox`,
      };
      assert.isTrue(
        records.events.some((event) => event.payload_json.includes('"secretStatus":"saved"')),
      );
      assert.isNotEmpty(records.turns);
      assert.isNotEmpty(records.receipts);
      for (const submission of submissions) {
        assert.notInclude(encodeJson(records), submission.account);
        assert.notInclude(encodeJson(records), submission.token);
      }
      yield* orchestrator.dispatch({
        type: "thread.stop",
        threadId,
        commandId: CommandId.make("card:stop-after-answer"),
      });
      const error = yield* requests.saveToFiles({ threadId, turnItemId }).pipe(Effect.flip);
      assert.equal(error.reason, "agent_stopped");
    }).pipe(
      Effect.provide(
        SecretRequests.layer.pipe(
          Layer.provideMerge(
            ServerSecretStore.layer.pipe(
              Layer.provideMerge(testLayer),
              Layer.provide(NodeCrypto.layer),
            ),
          ),
        ),
      ),
    ),
);

it.effect(
  "a child the user resumes after the parent's Stop wakes the parent when it finishes",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const parentThreadId = ThreadId.make("thread:stop-resume-parent");
      yield* createWatchingThread(parentThreadId, 3);
      yield* send(parentThreadId, "first", "start_immediately");
      const childThreadId = yield* delegate(parentThreadId, "resumed child task");
      const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
      const stopCommandId = CommandId.make("stop-resume-parent");
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: stopCommandId,
        threadId: parentThreadId,
        runId: parentRun.id,
        holdQueue: true,
      });
      yield* threads.stopDelegatedTasks({ threadId: parentThreadId, commandId: stopCommandId });
      yield* orchestrator.recoverDelegatedTasks;
      const interrupted = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
      assert.equal(interrupted.status, "interrupted");
      const childTask = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
      assert.equal(childTask.status, "interrupted");

      // The user presses Resume on the stopped child.
      const resumeMessageId = MessageId.make("message:stop-resume-child:resume");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("resume:stop-resume-child"),
        threadId: childThreadId,
        messageId: resumeMessageId,
        text: "",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        manualContinuationOfRunId: interrupted.id,
        createdBy: "user",
        creationSource: "web",
      });
      const resumed = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
        (run) => run.userMessageId === resumeMessageId,
      )!;
      assert.isDefined(resumed.delegatedTaskId);

      const now = yield* DateTime.now;
      yield* projections.apply({
        id: EventId.make("event:stop-resume-child:answer"),
        type: "message.updated",
        threadId: childThreadId,
        runId: resumed.id,
        occurredAt: now,
        payload: {
          id: MessageId.make("message:stop-resume-child:answer"),
          threadId: childThreadId,
          runId: resumed.id,
          nodeId: null,
          role: "assistant",
          text: "CHILD_DONE",
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "server",
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make("event:stop-resume-child:completed"),
        type: "run.updated",
        threadId: childThreadId,
        runId: resumed.id,
        occurredAt: now,
        payload: { ...resumed, status: "completed", startedAt: now, completedAt: now },
      });
      yield* orchestrator.recoverDelegatedTasks;

      const followup = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
        (task) => task.id === resumed.delegatedTaskId,
      );
      assert.equal(followup?.status, "completed");
      // The resume came after the Stop, so its result is owed to the parent like any follow-up's.
      assert.notEqual(followup?.completionDelivery?.state, "disposed");
      // Reopening the cohort for the follow-up must not drop the Stop note for the interrupted task.
      const parentProjection = yield* orchestrator.getThreadProjection(parentThreadId);
      const cohort = parentProjection.runs.find(
        (run) => run.id === parentRun.id,
      )?.delegatedCompletion;
      assert.isTrue(cohort?.reopenedAfterStop);
      assert.equal(cohort?.disposition, "open");
      assert.deepEqual(cohort?.delivery?.taskIds, [resumed.delegatedTaskId]);
      assert.equal(
        parentProjection.subagents.find((task) => task.id === childTask.id)?.completionDelivery
          ?.state,
        "disposed",
      );
    }).pipe(Effect.provide(testLayer)),
);
