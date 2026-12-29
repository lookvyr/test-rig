import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  ProviderAdapterSteerRunError,
  type ProviderAdapterV2Event,
  type ProviderAdapterV2Shape,
  type ProviderAdapterV2TurnInput,
} from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { makeOrchestratorV2ReplayLayerWithRegistry } from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "./testkit/ReplayFixtureWorkspace.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

it.effect.each(
  [false, true]
    .flatMap((mailbox) =>
      (
        [
          "before delivery",
          "during delivery",
          "before dispatch",
          "after delivery",
          "with unread steer",
          "with dropped steer",
          "with confirmed steer",
          "without native steering",
          "with interrupting native steering",
          "settled only",
        ] as const
      ).map((timing) => ({
        mailbox,
        timing,
        label: mailbox ? "mailbox notification" : "steering",
      })),
    )
    .filter(({ mailbox, timing }) =>
      mailbox
        ? !timing.endsWith(" steer")
        : timing !== "without native steering" &&
          timing !== "with interrupting native steering" &&
          timing !== "settled only",
    ),
)("delivers $label when completion wins $timing", ({ mailbox, timing }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`steering-completion-${timing.replaceAll(" ", "-")}`);
      const events = yield* Queue.unbounded<ProviderAdapterV2Event>();
      const started: ProviderAdapterV2TurnInput[] = [];
      const steerEntered = yield* Deferred.make<void>();
      const rejectSteer = yield* Deferred.make<void>();
      let steerCalls = 0;
      const capabilities = {
        ...CodexProviderCapabilitiesV2,
        turns: {
          ...CodexProviderCapabilitiesV2.turns,
          supportsActiveSteering: timing !== "without native steering",
          activeSteeringInterruptsTools: timing === "with interrupting native steering",
        },
      };
      const adapter: ProviderAdapterV2Shape = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(capabilities),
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
                cwd,
                model: modelSelection.model,
                capabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                      providerThreadId: turn.providerThread.id,
                      nodeId: turn.rootNodeId,
                      runAttemptId: turn.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${turn.attemptId}`,
                        strength: "strong",
                      },
                      ordinal: turn.providerTurnOrdinal,
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  });
                }),
              steerTurn: (turn) =>
                Effect.gen(function* () {
                  steerCalls += 1;
                  if (timing === "after delivery") return;
                  if (timing.endsWith(" steer")) {
                    const receipt = {
                      type: "steer.updated",
                      driver,
                      threadId: turn.threadId,
                      runId: turn.runId,
                      messageId: turn.message.messageId,
                    } as const;
                    yield* Queue.offer(events, { ...receipt, status: "pending" });
                    if (timing !== "with unread steer") {
                      yield* Queue.offer(events, {
                        ...receipt,
                        status: timing === "with dropped steer" ? "dropped" : "read",
                      });
                    }
                    return;
                  }
                  yield* Deferred.succeed(steerEntered, undefined);
                  yield* Deferred.await(rejectSteer);
                  return yield* new ProviderAdapterSteerRunError({
                    driver,
                    providerThreadId: turn.providerThread.id,
                    providerTurnId: turn.providerTurnId,
                    cause: "turn already completed",
                  });
                }),
              interruptTurn: () => Effect.void,
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:steering-completion");
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:steering-completion"),
          title: "Steering race",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("first"),
          threadId,
          messageId: MessageId.make("message:first"),
          text: "first",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const running = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* worker.drain();
        yield* Fiber.join(running);
        const first = started[0]!;
        const messageId = MessageId.make("message:steering");
        const taskId = NodeId.make("task:mailbox");
        if (mailbox) {
          const sink = yield* EventSink.EventSinkV2;
          const current = yield* orchestrator.getThreadProjection(threadId);
          const parentRun = current.runs.find((run) => run.id === first.runId)!;
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("mailbox:cohort"),
                type: "run.updated",
                threadId,
                runId: first.runId,
                occurredAt: now,
                payload: {
                  ...parentRun,
                  delegatedCompletion: {
                    disposition: "open",
                    nextGeneration: 2,
                    delivery: { generation: 1, messageId, taskIds: [taskId] },
                  },
                },
              },
              {
                id: EventId.make("mailbox:task"),
                type: "subagent.updated",
                threadId,
                runId: first.runId,
                nodeId: taskId,
                occurredAt: now,
                payload: {
                  id: taskId,
                  threadId,
                  runId: first.runId,
                  parentNodeId: first.rootNodeId,
                  origin: "app_owned",
                  createdBy: "agent",
                  driver,
                  providerInstanceId: instanceId,
                  providerThreadId: null,
                  childThreadId: null,
                  nativeTaskRef: null,
                  prompt: "Do background work",
                  title: "Background test",
                  model: null,
                  completionWake: timing === "settled only" ? "settled_only" : "always",
                  completionDelivery: { state: "claimed", observedByRunId: null },
                  status: "completed",
                  result: "done",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
        }
        // A manual steer supersedes a prompt. A delegated completion sharing
        // the same delivery path must leave the user's open form intact.
        if (timing === "after delivery") {
          yield* orchestrator.dispatch({
            type: "secret_request.record",
            commandId: CommandId.make("request-private-fields"),
            turnItemId: TurnItemId.make("item:private-fields"),
            threadId,
            runId: first.runId,
            nodeId: first.rootNodeId,
            label: "Command sign-in",
            reason: "Authenticate the command",
            fields: [{ name: "token", label: "Token" }],
            delivery: "file",
            secretStatus: "pending",
          });
        }
        const dispatchSteer = orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId,
          text: "fix the popover",
          attachments: [
            {
              type: "image",
              id: "steering-screenshot",
              name: "image.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
          dispatchMode: mailbox
            ? { type: "queue_after_active" }
            : { type: "steer_active", targetRunId: first.runId },
          createdBy: mailbox ? "agent" : "user",
          creationSource: mailbox ? "server" : "web",
          ...(mailbox
            ? {
                delegatedCompletion: {
                  parentRunId: first.runId,
                  generation: 1,
                  taskIds: [taskId],
                },
              }
            : {}),
        });
        if (timing !== "before dispatch") yield* dispatchSteer;
        if (timing === "after delivery") {
          const steered = yield* orchestrator.getThreadProjection(threadId);
          const card = steered.turnItems.find((item) => item.type === "secret_request");
          assert.equal(card?.secretStatus, mailbox ? "pending" : "cancelled");
        }
        if (timing === "after delivery") yield* worker.drain();
        if (timing.endsWith(" steer")) {
          const expectedStatus =
            timing === "with dropped steer"
              ? "dropped"
              : timing === "with unread steer"
                ? "pending"
                : "read";
          const receipt = yield* watch(
            (event) =>
              event.type === "turn-item.updated" &&
              event.payload.type === "user_message" &&
              event.payload.steerDelivery === expectedStatus,
          );
          yield* worker.drain();
          yield* Fiber.join(receipt);
          assert.equal(
            yield* orchestrator.hasUnreadSteer(threadId, messageId),
            expectedStatus !== "read",
          );
        }
        const settled =
          timing === "with dropped steer" || timing === "with unread steer"
            ? yield* watch(
                (event) =>
                  event.type === "turn-item.updated" &&
                  ((event.payload.type === "user_message" &&
                    event.payload.messageId === messageId &&
                    event.payload.runId !== first.runId) ||
                    (event.payload.type === "system_notice" &&
                      event.payload.title === "Follow-up delivery unconfirmed")),
              )
            : null;
        const delivery =
          timing === "during delivery" ? yield* worker.runOnce.pipe(Effect.forkScoped) : null;
        if (delivery !== null) yield* Deferred.await(steerEntered);
        const completed = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "waiting",
        );
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turn = projection.providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(completed);
        if (delivery !== null) {
          yield* Deferred.succeed(rejectSteer, undefined);
          yield* Fiber.join(delivery);
        }
        if (timing === "before dispatch") yield* dispatchSteer;
        yield* worker.drain();
        if (settled !== null) yield* Fiber.join(settled);
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        if (timing === "with unread steer" || timing === "with confirmed steer") {
          assert.equal(steerCalls, 1);
          assert.equal(started.length, 1);
          const final = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            final.turnItems.filter(
              (item) =>
                item.type === "system_notice" && item.title === "Follow-up delivery unconfirmed",
            ).length,
            timing === "with unread steer" ? 1 : 0,
          );
          return;
        }
        if (timing === "after delivery") {
          assert.equal(steerCalls, 1);
          assert.equal(started.length, 1);
          if (mailbox) {
            const delivered = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(delivered.subagents[0]?.completionDelivery?.state, "delivered");
            assert.equal(delivered.subagents[0]?.completionDelivery?.observedByRunId, null);
            assert.equal(delivered.runs[0]?.delegatedCompletion?.delivery, null);
            assert.equal(
              delivered.turnItems.filter((item) => item.type === "notification").length,
              1,
            );
            yield* orchestrator.dispatch({
              type: "notification.delivery.accept",
              commandId: CommandId.make("duplicate-acceptance"),
              threadId,
              messageId,
            });
            yield* worker.drain();
            assert.equal(steerCalls, 1);
            yield* orchestrator.dispatch({
              type: "delegated_task.completion-delivery.acknowledge",
              commandId: CommandId.make("read-result"),
              parentThreadId: threadId,
              taskId,
              observedByRunId: first.runId,
            });
            const acknowledged = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(acknowledged.subagents[0]?.completionDelivery?.state, "acknowledged");
          }
          return;
        }
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, messageId);
        if (mailbox) {
          assert.include(
            started[1]?.message.text ?? "",
            'Delegated task "Background test" [completed]',
          );
          assert.include(started[1]?.message.text ?? "", "\ndone");
        } else assert.equal(started[1]?.message.text, "fix the popover");
        assert.deepEqual(started[1]?.message.attachments, [
          {
            type: "image",
            id: "steering-screenshot",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ]);
        assert.equal(
          steerCalls,
          timing === "during delivery" || timing === "with dropped steer" ? 1 : 0,
        );
        const final = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(final.messages.filter((message) => message.id === messageId).length, 1);
        assert.equal(
          final.messages.find((message) => message.id === messageId)?.runId,
          started[1]?.runId,
        );
        assert.equal(
          final.turnItems.filter((item) =>
            mailbox
              ? item.type === "notification"
              : item.type === "user_message" && item.messageId === messageId,
          ).length,
          1,
        );
        yield* worker.drain();
        assert.equal(started.length, 2);
      }).pipe(
        Effect.provide(
          makeOrchestratorV2ReplayLayerWithRegistry(
            { name: `steering-completion-${timing}` },
            ProviderAdapterRegistry.makeSingleLayer(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);

// A changed selection the provider applies on its next turn waits there as the
// thread's saved selection. That holds for a provider that can restart the
// turn (Codex) too: restarting it would end the turn's native subagents.
const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};
const composerSelection = {
  ...runSelection,
  options: [...runSelection.options, { id: "fastMode", value: false }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  canRestart = false,
) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapterV2Event>();
  const started: ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: canRestart,
    },
  };
  const adapter: ProviderAdapterV2Shape = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const startTurn = (turn: ProviderAdapterV2TurnInput) =>
          Effect.gen(function* () {
            started.push(turn);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: {
                id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                providerThreadId: turn.providerThread.id,
                nodeId: turn.rootNodeId,
                runAttemptId: turn.attemptId,
                nativeTurnRef: {
                  driver,
                  nativeId: `native:${turn.attemptId}`,
                  strength: "strong",
                },
                ordinal: turn.providerTurnOrdinal,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            });
          });
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn,
          compactThread: startTurn,
          steerTurn: (turn) =>
            Effect.sync(() => {
              steered.push(turn.message.text);
            }),
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = makeOrchestratorV2ReplayLayerWithRegistry(
    { name },
    ProviderAdapterRegistry.makeSingleLayer(adapter),
    { runEffectWorker: false },
  );
  // Creates the thread and starts its first turn on `runSelection`.
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make(`project:${name}`),
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* worker.drain();
    yield* Fiber.join(running);
    return threadId;
  });
  const finishTurn = Effect.fnUntraced(function* (threadId: ThreadId, index: number) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const current = started[index]!;
    const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns.find(
      (row) => row.runAttemptId === current.attemptId,
    )!;
    const settled = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "run.updated" &&
          event.payload.id === current.runId &&
          event.payload.status === "waiting",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* Queue.offer(events, {
      type: "provider_turn.updated",
      driver,
      providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
    });
    yield* Queue.offer(events, {
      type: "turn.terminal",
      driver,
      providerThreadId: turn.providerThreadId,
      providerTurnId: turn.id,
      runOrdinal: current.runOrdinal,
      status: "completed",
      failure: null,
      threadDisposition: "reusable",
    });
    yield* Fiber.join(settled);
    yield* worker.drain();
    yield* orchestrator.resumeQueuedRuns;
    yield* worker.drain();
  });
  return { events, started, steered, layer, startFirstTurn, finishTurn };
});

it.effect.each([{ canRestart: false }, { canRestart: true }])(
  "steers a changed turn-scoped selection into the running turn (canRestart=$canRestart)",
  ({ canRestart }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
          `steering-selection-change-${canRestart}`,
          canRestart,
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const steer = (id: string, selection: ModelSelection) =>
            orchestrator
              .dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(id),
                threadId,
                messageId: MessageId.make(`message:${id}`),
                text: id,
                attachments: [],
                modelSelection: selection,
                dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
                createdBy: "user",
                creationSource: "web",
              })
              .pipe(Effect.andThen(worker.drain()));

          yield* steer("steer-changed", composerSelection);
          const changed = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, ["steer-changed"]);
          assert.equal(started.length, 1);
          assert.lengthOf(changed.attempts, 1);
          assert.equal(changed.runs[0]?.status, "running");
          assert.deepEqual(changed.runs[0]?.modelSelection, runSelection);
          assert.deepEqual(changed.thread.modelSelection, composerSelection);

          // Choosing the running run's selection again replaces the saved choice.
          yield* steer("steer-reverted", runSelection);
          const reverted = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, ["steer-changed", "steer-reverted"]);
          assert.lengthOf(reverted.attempts, 1);
          assert.deepEqual(reverted.thread.modelSelection, runSelection);

          // The saved choice moves to another instance while the run keeps going.
          // Steering with the run's selection brings the thread's instance back too.
          const otherSelection = {
            instanceId: ProviderInstanceId.make("codex-work"),
            model: "other",
          };
          const sink = yield* EventSink.EventSinkV2;
          yield* sink.write({
            events: [
              {
                id: EventId.make("switched-away"),
                type: "thread.provider-switched",
                threadId,
                providerInstanceId: otherSelection.instanceId,
                occurredAt: yield* DateTime.now,
                payload: {
                  ...reverted.thread,
                  providerInstanceId: otherSelection.instanceId,
                  modelSelection: otherSelection,
                },
              },
            ],
          });
          yield* steer("steer-back", runSelection);
          const back = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, ["steer-changed", "steer-reverted", "steer-back"]);
          assert.equal(back.thread.providerInstanceId, instanceId);
          assert.deepEqual(back.thread.modelSelection, runSelection);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("keeps the last result through queued and immediate empty checks until settled", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { started, layer, startFirstTurn, finishTurn } =
        yield* nextTurnSelectionHarness("quiet-checks");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const check = (mode: "queue_after_active" | "start_immediately") =>
          orchestrator.dispatch({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make(mode),
            messageId: MessageId.make(mode),
            modelSelection: runSelection,
            text: "Check for changes",
            attachments: [],
            createdBy: "agent",
            creationSource: "server",
            scheduledTaskId: ScheduledTaskId.make("nightly"),
            dispatchMode: { type: mode },
          });
        yield* check("queue_after_active");
        yield* TestClock.adjust("1 second");
        yield* finishTurn(threadId, 0);
        const previous = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!.completedAt!;
        assert.lengthOf(started, 2);
        yield* TestClock.adjust("1 second");
        yield* finishTurn(threadId, 1);
        const first = yield* orchestrator.getThreadShell(threadId);
        assert.isTrue(first?.latestRunQuiet);
        assert.deepEqual(first?.lastResultAt, previous);
        yield* check("start_immediately");
        yield* worker.drain();
        yield* TestClock.adjust("1 second");
        yield* finishTurn(threadId, 2);
        const second = yield* orchestrator.getThreadShell(threadId);
        assert.isTrue(second?.latestRunQuiet);
        assert.deepEqual(second?.lastResultAt, previous);
        assert.isTrue(DateTime.isGreaterThan(second!.latestRunCompletedAt!, previous));
        yield* orchestrator.dispatch({
          type: "thread.mark-unread",
          commandId: CommandId.make("unread"),
          threadId,
        });
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.lastVisitedAt,
          DateTime.subtract(previous, { milliseconds: 1 }),
        );
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle"),
          threadId,
        });
        assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.lastResultAt);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect("starts a steer that missed the turn on the saved next-turn selection", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn, finishTurn } =
        yield* nextTurnSelectionHarness("steering-selection-follow-up");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "late steer",
          attachments: [],
          modelSelection: composerSelection,
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        // The turn ends before the worker delivers the steer, so the steer
        // becomes a follow-up turn.
        yield* finishTurn(threadId, 0);

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, []);
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, MessageId.make("message:steer"));
        assert.deepEqual(started[1]?.modelSelection, composerSelection);
        assert.deepEqual(projection.thread.modelSelection, composerSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect(
  "blocks MCP steering into a live question and queues unattended sends without interrupting the turn",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, started, steered, startFirstTurn } =
          yield* nextTurnSelectionHarness("blocked-question");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const first = started[0]!;
          const requestId = RuntimeRequestId.make("request:shipping");
          const now = yield* DateTime.now;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("event:shipping"),
                type: "runtime-request.updated",
                threadId,
                runId: first.runId,
                occurredAt: now,
                payload: {
                  id: requestId,
                  nodeId: NodeId.make("question:shipping"),
                  providerTurnId: projection.providerTurns[0]!.id,
                  nativeRequestRef: null,
                  kind: "user_input",
                  status: "pending",
                  responseCapability: {
                    type: "live",
                    providerSessionId: projection.providerSessions[0]!.id,
                  },
                  createdAt: now,
                  resolvedAt: null,
                },
              },
            ],
          });
          const send = {
            type: "message.dispatch",
            threadId,
            text: "Continue",
            attachments: [],
            createdBy: "agent",
            modelSelection: runSelection,
            dispatchMode: { type: "steer_active", targetRunId: first.runId },
            deliveryIntent: "auto",
          } as const;
          const blocked = yield* orchestrator
            .dispatch({
              ...send,
              commandId: CommandId.make("agent"),
              messageId: MessageId.make("agent"),
              creationSource: "mcp",
            })
            .pipe(Effect.flip);
          assert.equal(blocked._tag, "OrchestratorSteerBlockedByQuestionError");
          assert.include(blocked.message, requestId);
          assert.include(blocked.message, "t3_pending_request");
          yield* orchestrator.dispatch({
            ...send,
            commandId: CommandId.make("scheduled"),
            messageId: MessageId.make("scheduled"),
            creationSource: "server",
            scheduledTaskId: ScheduledTaskId.make("nightly"),
          });
          yield* worker.drain();
          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, []);
          assert.lengthOf(started, 1);
          assert.equal(after.runtimeRequests[0]?.status, "pending");
          assert.equal(
            after.runs.find((run) => run.userMessageId === "scheduled")?.status,
            "queued",
          );
          assert.isFalse(after.messages.some((message) => message.id === "agent"));
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("steers a delegated task question notice into the running parent turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "delegated-question-steer",
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("event:composer-selection"),
              type: "thread.model-selection-updated",
              threadId,
              providerInstanceId: instanceId,
              occurredAt: yield* DateTime.now,
              payload: { ...thread, modelSelection: composerSelection },
            },
          ],
        });
        const first = started[0]!;
        const now = yield* DateTime.now;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("question:task"),
              type: "subagent.updated",
              threadId,
              runId: first.runId,
              nodeId: NodeId.make("task:question"),
              occurredAt: now,
              payload: {
                id: NodeId.make("task:question"),
                threadId,
                runId: first.runId,
                parentNodeId: first.rootNodeId,
                origin: "app_owned",
                createdBy: "agent",
                driver,
                providerInstanceId: instanceId,
                providerThreadId: null,
                childThreadId: ThreadId.make("thread:question-child"),
                nativeTaskRef: null,
                prompt: "Ask a question",
                title: "Question task",
                model: null,
                completionWake: "always",
                completionDelivery: { state: "pending", observedByRunId: null },
                status: "running",
                result: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
              },
            },
          ],
        });
        const messageId = MessageId.make("message:delegated-task-question:child-question");
        const notification = {
          source: {
            kind: "delegated_task" as const,
            taskIds: [NodeId.make("task:question")],
            childThreadId: ThreadId.make("thread:question-child"),
          },
          outcome: "updated" as const,
          summary: "Delegated task has a question",
        };
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("question-wake"),
          threadId,
          messageId,
          text: "Delegated task asked a question",
          notification,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        });
        yield* worker.drain();
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["Delegated task asked a question"]);
        assert.lengthOf(started, 1);
        assert.isFalse(after.runs.some((run) => run.status === "queued"));
        const message = after.messages.find((candidate) => candidate.id === messageId);
        assert.equal(message?.runId, started[0]?.runId);
        assert.deepEqual(message?.notification, notification);
        assert.deepEqual(after.thread.modelSelection, composerSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each(["promote", "steer"] as const)(
  "a %s into a compaction stops it and sends the message next",
  (delivery) =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = `compaction-${delivery}`;
        const { events, layer, started, steered, startFirstTurn } =
          yield* nextTurnSelectionHarness(name);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const queue = (id: string, text: string) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(id),
              threadId,
              messageId: MessageId.make(`message:${id}`),
              text,
              attachments: [],
              modelSelection: runSelection,
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            });
          yield* queue("compact", "/compact");
          yield* queue("queued", "queued");
          if (delivery === "promote") yield* queue("next", "next");
          const compacting = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          const settled = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.id === started[0]!.runId &&
                event.payload.status === "waiting",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThreadId,
            providerTurnId: turn.id,
            runOrdinal: started[0]!.runOrdinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(settled);
          yield* worker.drain();
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();
          yield* Fiber.join(compacting);
          const runFor = (id: string) =>
            orchestrator
              .getThreadProjection(threadId)
              .pipe(
                Effect.map((projection) =>
                  projection.runs.find(
                    (run) => run.userMessageId === MessageId.make(`message:${id}`),
                  )!,
                ),
              );
          const compactRun = yield* runFor("compact");
          if (delivery === "promote") {
            const nextRun = yield* runFor("next");
            yield* orchestrator.dispatch({
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make("promote"),
              threadId,
              queuedRunId: nextRun.id,
              targetRunId: compactRun.id,
            });
          } else {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("next"),
              threadId,
              messageId: MessageId.make("message:next"),
              text: "next",
              attachments: [],
              modelSelection: runSelection,
              dispatchMode: { type: "steer_active", targetRunId: compactRun.id },
              createdBy: "user",
              creationSource: "web",
            });
          }
          // The adapter answers the interrupt with the compaction turn's terminal.
          const draining = yield* worker.drain().pipe(Effect.forkScoped);
          const compactTurn = (yield* orchestrator.getThreadProjection(
            threadId,
          )).providerTurns.find(
            (candidate) => candidate.runAttemptId === compactRun.activeAttemptId,
          )!;
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              ...compactTurn,
              status: "interrupted",
              completedAt: yield* DateTime.now,
            },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: compactTurn.providerThreadId,
            providerTurnId: compactTurn.id,
            runOrdinal: compactRun.ordinal,
            status: "interrupted",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(draining);
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(steered, []);
          assert.isTrue(
            projection.turnItems.some(
              (item) => item.type === "run_interrupt_request" && item.runId === compactRun.id,
            ),
          );
          const textOf = (run: (typeof projection.runs)[number]) =>
            projection.messages.find((message) => message.id === run.userMessageId)?.text;
          assert.deepEqual(
            projection.runs
              .filter((run) => run.status === "queued")
              .toSorted((left, right) => (left.queuePosition ?? 0) - (right.queuePosition ?? 0))
              .map(textOf),
            ["queued"],
          );
          assert.deepEqual(
            started.map((turn) => turn.message.text),
            ["first", "/compact", "next"],
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);
