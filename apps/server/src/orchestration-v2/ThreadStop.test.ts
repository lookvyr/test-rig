import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ServerConfig from "../config.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { assert, it } from "@effect/vitest";
import {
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
  type RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { OrchestrationEffectRequestV2 } from "./EffectOutbox.ts";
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

it.effect("thread.stop keeps a restart continuation of the stopped run from starting", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:stop-restart");
    yield* createWatchingThread(threadId, 8);
    yield* send(threadId, "work", "start_immediately");
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    // A server restart cut the run before its provider started; its continuation is pending.
    yield* projections.apply({
      id: EventId.make("event:stop-restart:cancelled"),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: "cancelled", startedAt: null, completedAt: now },
    });
    const at = DateTime.formatIso(now);
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        attempt_count, available_at, created_at, updated_at
      ) VALUES (
        ${`effect:restart-continuation:${run.id}`}, 'command:restart', ${threadId},
        'provider-runtime.continue',
        ${encodeEffectRequest({ type: "provider-runtime.continue", sourceRunId: run.id })},
        'pending', 0, ${at}, ${at}, ${at}
      )
    `;

    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-restart"),
      threadId,
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("restart-continuation"),
      threadId,
      messageId: MessageId.make("message:restart-continuation"),
      text: "Continue.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
      restartContinuationOfRunId: run.id,
    });
    assert.deepEqual(yield* threadState(threadId), { runs: ["cancelled"], watched: [] });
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
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const parentThreadId = ThreadId.make("thread:stop-partial");
    yield* createWatchingThread(parentThreadId, 6);
    yield* send(parentThreadId, "work", "start_immediately");
    const childThreadId = yield* delegate(parentThreadId, "stoppable task");
    const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
    // A task whose thread is gone, listed before the one that can stop.
    yield* projections.apply({
      id: EventId.make("event:stop-partial:missing-task"),
      type: "subagent.updated",
      threadId: parentThreadId,
      runId: task.runId!,
      nodeId: NodeId.make("node:stop-partial:missing"),
      providerInstanceId: instanceId,
      occurredAt: yield* DateTime.now,
      payload: {
        ...task,
        id: NodeId.make("node:stop-partial:missing"),
        childThreadId: ThreadId.make("thread:stop-partial:missing"),
        startedAt: DateTime.subtract(task.startedAt!, { hours: 1 }),
      },
    });

    const walked = yield* Effect.exit(
      threads.stopDelegatedTasks({
        threadId: parentThreadId,
        commandId: CommandId.make("stop-partial"),
      }),
    );
    assert.isTrue(Exit.isFailure(walked));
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
      assert.equal((yield* request)?.status, question);
      assert.equal((yield* request)?.decision, question === "resolved" ? "cancel" : undefined);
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
