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
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProviderAdapter from "./ProviderAdapter.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeOrchestratorV2ReplayLayerWithRegistry } from "./testkit/ProviderReplayHarness.ts";

const makeForkSource = (driverName: "codex" | "claudeAgent") => {
  const driver = ProviderDriverKind.make(driverName);
  const instanceId = ProviderInstanceId.make(driver);
  const modelSelection = { instanceId, model: "test-model" };
  const dispatchFork = (status: "failed" | "interrupted" | "cancelled" | "completed") =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("fork-boundary-source");
      const targetThreadId = ThreadId.make("fork-boundary-target");
      const providerThreadId = ProviderThreadId.make("fork-boundary-native-thread");
      const sourceRunId = RunId.make("fork-boundary-source-run");
      const boundary = status === "completed" ? 2 : 1;
      const attemptId = RunAttemptId.make("source-attempt");
      const providerTurnId = ProviderTurnId.make("source-turn");
      const rootNodeId = NodeId.make("source-root");

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-boundary-project"),
        title: "Fork boundary source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("source-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver,
              providerInstanceId: instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-source", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: boundary + 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      // A cancelled queue entry has no provider turn; an early interruption
      // can have a turn but no native assistant cursor.
      if (status === "interrupted" || status === "completed") {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("source-attempt"),
              type: "run-attempt.created",
              threadId: sourceThreadId,
              runId: sourceRunId,
              occurredAt: now,
              payload: {
                id: attemptId,
                runId: sourceRunId,
                attemptOrdinal: 1,
                rootNodeId,
                providerInstanceId: instanceId,
                providerThreadId,
                providerTurnId,
                reason: "initial",
                status,
                startedAt: now,
                completedAt: now,
              },
            },
            {
              id: EventId.make("source-provider-turn"),
              type: "provider-turn.updated",
              threadId: sourceThreadId,
              occurredAt: now,
              payload: {
                id: providerTurnId,
                providerThreadId,
                nodeId: rootNodeId,
                runAttemptId: attemptId,
                nativeTurnRef: {
                  driver,
                  nativeId: "turn:synthetic",
                  strength: status === "completed" ? "strong" : "weak",
                },
                ordinal: 1,
                status,
                startedAt: now,
                completedAt: now,
              },
            },
          ],
        });
      }
      // A successful source starts a fresh conversation before the chosen reply.
      for (let ordinal = 1; ordinal <= boundary + 1; ordinal++) {
        const runId = ordinal === boundary ? sourceRunId : RunId.make(`other-run-${ordinal}`);
        const messageId = MessageId.make(`source-message-${ordinal}`);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`run-${ordinal}`),
              type: "run.created",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: sourceThreadId,
                ordinal,
                providerInstanceId: instanceId,
                modelSelection,
                providerThreadId,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId:
                  ordinal === boundary && (status === "interrupted" || status === "completed")
                    ? attemptId
                    : null,
                status: ordinal === boundary ? status : "completed",
                ...(ordinal === 2 && boundary === 2 ? { freshContext: true } : {}),
                queuePosition: null,
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
            {
              id: EventId.make(`item-${ordinal}`),
              type: "turn-item.updated",
              threadId: sourceThreadId,
              runId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`item-${ordinal}`),
                threadId: sourceThreadId,
                runId,
                nodeId: null,
                providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                createdBy: "user",
                creationSource: "web",
                inputIntent: "turn_start",
                messageId,
                text:
                  ordinal === boundary
                    ? "INCLUDED_SOURCE_MARKER"
                    : ordinal > boundary
                      ? "EXCLUDED_LATER_MARKER"
                      : "EXCLUDED_BEFORE_CLEAR",
                attachments: [],
              },
            },
          ],
        });
      }
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-source"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("continue-fork"),
        threadId: targetThreadId,
        messageId: MessageId.make("continue-fork"),
        text: "Continue from the selected source run",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      return { sourceThreadId, targetThreadId };
    });

  return { driver, instanceId, modelSelection, dispatchFork };
};

const forkCases = (["codex", "claudeAgent"] as const).flatMap((driverName) => {
  const { driver, instanceId, dispatchFork } = makeForkSource(driverName);
  const adapter: ProviderAdapterV2Shape = {
    instanceId,
    driver,
    getCapabilities: () =>
      Effect.succeed(
        driver === "codex" ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
      ),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("Execution is paused after dispatch for handoff inspection"),
  };
  const layer = makeOrchestratorV2ReplayLayerWithRegistry(
    { name: `fork-boundary-${driver}` },
    ProviderAdapterRegistry.makeLayer([adapter]),
    { runEffectWorker: false },
  );

  return (["failed", "interrupted", "cancelled"] as const).map((status) => ({
    driver,
    status,
    dispatchFork,
    layer,
  }));
});

it.effect.each(forkCases)(
  "bounds $driver context when continuing a fork of a $status run",
  ({ dispatchFork, status, layer }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { targetThreadId } = yield* dispatchFork(status);
      const target = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.equal(target.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.lengthOf(target.contextHandoffs, 1);
      const handoff = target.contextHandoffs[0]!;
      const history = handoff.history?.messages.map((message) => message.text).join("\n") ?? "";
      assert.include(`${handoff.summaryText}\n${history}`, "INCLUDED_SOURCE_MARKER");
      assert.notInclude(`${handoff.summaryText}\n${history}`, "EXCLUDED_LATER_MARKER");
      assert.isNull(target.providerThreads[0]?.forkedFrom);
    }).pipe(Effect.provide(layer)),
);

const runNativeFork = (outcome: "retry" | "recover" | "stop" | "fail" | "busy") => {
  const { driver, instanceId, modelSelection, dispatchFork } = makeForkSource("claudeAgent");
  const started = Deferred.makeUnsafe<ProviderAdapter.ProviderAdapterV2TurnInput>();
  const replacing = Deferred.makeUnsafe<void>();
  const resumeReplacement = Deferred.makeUnsafe<void>();
  let forkCalls = 0;
  const adapter: ProviderAdapterV2Shape = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd: "/tmp/fork-missing-native-source",
            model: modelSelection.model,
            capabilities: ClaudeProviderCapabilitiesV2,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.never,
          ensureThread: ({ threadId, existingProviderThread }) =>
            Effect.gen(function* () {
              assert.isNull(existingProviderThread?.nativeThreadRef);
              assert.isNull(existingProviderThread?.forkedFrom);
              if (outcome === "stop") {
                yield* Deferred.succeed(replacing, undefined);
                yield* Deferred.await(resumeReplacement);
              }
              if (outcome === "fail") {
                return yield* new ProviderAdapter.ProviderAdapterEnsureThreadError({
                  driver,
                  threadId,
                  cause: "Replacement refused",
                });
              }
              return {
                ...existingProviderThread!,
                appThreadId: threadId,
                nativeThreadRef: {
                  driver,
                  nativeId: "native-fresh-fork",
                  strength: "strong" as const,
                },
                status: "idle" as const,
                updatedAt: now,
              };
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) => Deferred.succeed(started, turn).pipe(Effect.asVoid),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: ({ sourceProviderThread, targetThreadId }) =>
            ++forkCalls === 1 || outcome !== "retry"
              ? Effect.fail(
                  new ProviderAdapter.ProviderAdapterForkThreadError({
                    driver,
                    providerThreadId: sourceProviderThread.id,
                    cause:
                      "Session not found: native-deleted-source; authorization=BearerSyntheticSecret",
                  }),
                )
              : Effect.succeed({
                  ...sourceProviderThread,
                  appThreadId: targetThreadId,
                  nativeThreadRef: { driver, nativeId: "native-forked", strength: "strong" },
                  updatedAt: now,
                }),
        } satisfies ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }),
  };
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const { sourceThreadId, targetThreadId } = yield* dispatchFork("completed");
    if (outcome === "busy") {
      const source = yield* orchestrator.getThreadProjection(sourceThreadId);
      const later = source.runs.at(-1)!;
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          {
            id: EventId.make("source-became-busy"),
            type: "run.updated",
            threadId: sourceThreadId,
            runId: later.id,
            occurredAt: yield* DateTime.now,
            payload: { ...later, status: "running", completedAt: null },
          },
        ],
      });
    }
    const drain = Effect.gen(function* () {
      for (let attempt = 0; attempt < 5; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
      }
    });
    if (outcome === "stop") {
      const fiber = yield* Effect.forkScoped(drain);
      yield* Deferred.await(replacing);
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stop-fork"),
        threadId: targetThreadId,
      });
      yield* Deferred.succeed(resumeReplacement, undefined);
      yield* Fiber.join(fiber);
    } else {
      yield* drain;
    }
    const projection = yield* orchestrator.getThreadProjection(targetThreadId);
    const notices = projection.turnItems.flatMap((item) =>
      item.type === "system_notice" ? [item.message] : [],
    );
    const turn =
      projection.runs[0]?.status === "running" ? yield* Deferred.await(started) : undefined;
    return { projection, notices, turn, forkCalls };
  }).pipe(
    Effect.provide(
      makeOrchestratorV2ReplayLayerWithRegistry(
        { name: "fork-missing-native-source" },
        ProviderAdapterRegistry.makeLayer([adapter]),
        { runEffectWorker: false },
      ),
    ),
  );
};

it.effect("recovers a missing native fork once with only the selected conversation", () =>
  Effect.gen(function* () {
    const { projection, notices, turn, forkCalls } = yield* runNativeFork("recover");
    assert.equal(forkCalls, 5);
    assert.equal(projection.runs[0]?.status, "running");
    assert.lengthOf(projection.contextHandoffs, 1);
    const handoff = projection.contextHandoffs[0]!;
    assert.equal(projection.runs[0]?.contextHandoffId, handoff.id);
    assert.equal(projection.contextTransfers[0]?.status, "resolved_portable");
    assert.deepEqual(projection.contextTransfers[0]?.resolution, {
      strategy: "portable_context",
      contextHandoffId: handoff.id,
    });
    assert.isNull(projection.providerThreads[0]?.forkedFrom);
    assert.deepEqual(projection.providerThreads[0]?.handoffIds, [handoff.id]);
    assert.equal(turn?.providerThread.nativeThreadRef?.nativeId, "native-fresh-fork");
    const prompt = turn?.message.text ?? "";
    assert.include(prompt, "INCLUDED_SOURCE_MARKER");
    assert.include(prompt, "Continue from the selected source run");
    assert.notInclude(prompt, "EXCLUDED_LATER_MARKER");
    assert.notInclude(prompt, "EXCLUDED_BEFORE_CLEAR");
    assert.lengthOf(notices, 1);
    assert.include(notices[0], "Session not found: native-deleted-source");
    assert.notInclude(notices[0], "BearerSyntheticSecret");
  }),
);

it.effect("a transient failure retries natively without extra history or notices", () =>
  Effect.gen(function* () {
    const { projection, notices, turn, forkCalls } = yield* runNativeFork("retry");
    assert.equal(forkCalls, 2);
    assert.equal(projection.contextTransfers[0]?.status, "consumed");
    assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "native_fork");
    assert.equal(turn?.providerThread.nativeThreadRef?.nativeId, "native-forked");
    assert.isEmpty(projection.contextHandoffs);
    assert.isEmpty(notices);
  }),
);

it.effect(
  "uses portable history without a failure notice when the source became busy after dispatch",
  () =>
    Effect.gen(function* () {
      const { projection, notices, turn, forkCalls } = yield* runNativeFork("busy");
      assert.equal(forkCalls, 0);
      assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
      assert.include(turn?.message.text ?? "", "INCLUDED_SOURCE_MARKER");
      assert.notInclude(turn?.message.text ?? "", "EXCLUDED_LATER_MARKER");
      assert.isEmpty(notices);
    }),
);

it.effect.each(["stop", "fail"] as const)(
  "preserves the pending fork when replacement cannot start (%s)",
  (outcome) =>
    Effect.gen(function* () {
      const { projection, notices, turn } = yield* runNativeFork(outcome);
      assert.equal(projection.runs[0]?.status, outcome === "stop" ? "interrupted" : "failed");
      assert.equal(projection.contextTransfers[0]?.status, "pending");
      assert.isEmpty(projection.contextHandoffs);
      assert.isEmpty(notices);
      assert.isUndefined(turn);
      if (outcome === "fail") {
        assert.isTrue(
          projection.turnItems.some(
            (item) => item.type === "error" && item.failure?.message === "Replacement refused",
          ),
        );
      }
    }),
);

it.effect.each([
  { execution: "portable_context", rejected: true },
  { execution: "portable_context", rejected: false },
  { execution: "native_fork", rejected: false },
] as const)(
  "a $execution fork's first /compact is rejected only when no history reaches it: $rejected",
  ({ execution, rejected }) => {
    const opened: Array<ProviderInstanceId> = [];
    const adapter = (driverName: "claudeAgent" | "codex") => {
      const driver = ProviderDriverKind.make(driverName);
      const instanceId = ProviderInstanceId.make(driverName);
      return {
        instanceId,
        driver,
        getCapabilities: () =>
          Effect.succeed(
            driver === "codex" ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
          ),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (input) =>
          Effect.sync(() => opened.push(instanceId)).pipe(
            Effect.andThen(
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver,
                providerSessionId: input.providerSessionId,
              }),
            ),
          ),
      } satisfies ProviderAdapterV2Shape;
    };
    const claude = adapter("claudeAgent");
    const target = execution === "portable_context" ? adapter("codex") : claude;
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const sourceThreadId = ThreadId.make("fork-compact-source");
      const targetThreadId = ThreadId.make("fork-compact-target");
      const providerThreadId = ProviderThreadId.make("fork-compact-native-thread");
      const sourceRunId = RunId.make("fork-compact-source-run");
      const userMessageId = MessageId.make("fork-compact-source-message");
      const sourceSelection = { instanceId: claude.instanceId, model: "test-model" };

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("fork-compact-create-source"),
        threadId: sourceThreadId,
        projectId: ProjectId.make("fork-compact-project"),
        title: "Fork compact source",
        modelSelection: sourceSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const item = {
        threadId: sourceThreadId,
        runId: sourceRunId,
        nodeId: null,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      } as const;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("fork-compact-provider-thread"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            occurredAt: now,
            payload: {
              id: providerThreadId,
              driver: claude.driver,
              providerInstanceId: claude.instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver: claude.driver,
                nativeId: "native-fork-compact-source",
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("fork-compact-source-run"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              id: sourceRunId,
              threadId: sourceThreadId,
              ordinal: 1,
              providerInstanceId: claude.instanceId,
              modelSelection: sourceSelection,
              providerThreadId,
              userMessageId,
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          // Each message alone exceeds the default 16k handoff budget, so a
          // portable handoff omits both whole items.
          {
            id: EventId.make("fork-compact-user-item"),
            type: "turn-item.updated",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              ...item,
              id: TurnItemId.make("fork-compact-user-item"),
              ordinal: 1,
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              inputIntent: "turn_start",
              messageId: userMessageId,
              text: rejected ? "u".repeat(17_000) : "Source conversation",
              attachments: [],
            },
          },
          {
            id: EventId.make("fork-compact-assistant-item"),
            type: "turn-item.updated",
            threadId: sourceThreadId,
            runId: sourceRunId,
            occurredAt: now,
            payload: {
              ...item,
              id: TurnItemId.make("fork-compact-assistant-item"),
              ordinal: 2,
              type: "assistant_message",
              messageId: MessageId.make("fork-compact-assistant-message"),
              text: rejected ? "a".repeat(17_000) : "Source response",
              streaming: false,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("fork-compact-fork"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("fork-compact-compact"),
        threadId: targetThreadId,
        messageId: MessageId.make("fork-compact-compact"),
        text: "/compact",
        attachments: [],
        modelSelection: { instanceId: target.instanceId, model: "test-model" },
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();

      const projection = yield* orchestrator.getThreadProjection(targetThreadId);
      if (execution === "portable_context") {
        assert.equal(projection.contextTransfers[0]?.resolution?.strategy, "portable_context");
        assert.equal((projection.contextHandoffs[0]?.history?.messages.length ?? 0) > 0, !rejected);
      } else {
        assert.isEmpty(projection.contextHandoffs);
      }
      const emptyCompaction = projection.turnItems.some(
        (turnItem) =>
          turnItem.type === "error" &&
          turnItem.failure.message === "Start a conversation before compacting this thread.",
      );
      assert.equal(emptyCompaction, rejected);
      assert.deepEqual(opened, rejected ? [] : [target.instanceId]);
    }).pipe(
      Effect.provide(
        makeOrchestratorV2ReplayLayerWithRegistry(
          { name: `fork-compact-${execution}` },
          ProviderAdapterRegistry.makeLayer(target === claude ? [claude] : [claude, target]),
        ),
      ),
    );
  },
);
