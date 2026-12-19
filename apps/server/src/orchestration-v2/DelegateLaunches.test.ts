import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { V2SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer);
const testLayer = Layer.mergeAll(
  EffectOutbox.layer,
  EventSink.layer.pipe(Layer.provide(stores)),
).pipe(Layer.provide(V2SqlitePersistenceMemory));
const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claude");
const workerId = "delegate-test-worker";
function launch(id: string, parent: string, instanceId = codex) {
  return {
    id,
    commandId: CommandId.make(`command:${id}`),
    threadId: ThreadId.make(`thread:${id}`),
    request: {
      type: "provider-turn.start" as const,
      runId: RunId.make(`run:${id}`),
      delegate: { instanceId, parentThreadId: ThreadId.make(`parent:${parent}`) },
    },
  };
}
function interrupt(id: string) {
  return {
    id,
    commandId: CommandId.make(`command:${id}`),
    threadId: ThreadId.make(`thread:${id}`),
    request: {
      type: "provider-turn.interrupt" as const,
      providerSessionId: ProviderSessionId.make("session:stop"),
      providerThreadId: ProviderThreadId.make("thread:stop"),
      providerTurnId: ProviderTurnId.make("turn:stop"),
    },
  };
}

const overload = Effect.fnUntraced(function* (code: string, delayMs?: number) {
  const sink = yield* EventSink.EventSinkV2;
  const occurredAt = yield* DateTime.now;
  const threadId = ThreadId.make("thread:foreground");
  const runId = RunId.make("run:foreground");
  yield* sink.writeWithEffects({
    commandId: CommandId.make(`command:pressure:${code}`),
    effects: [],
    events: [
      {
        id: EventId.make(`event:pressure:${code}`),
        type: "turn-item.updated",
        threadId,
        runId,
        providerInstanceId: codex,
        occurredAt,
        payload: {
          id: TurnItemId.make(`item:pressure:${code}`),
          type: "error",
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: delayMs === undefined ? "failed" : "running",
          title: "Local provider failure",
          startedAt: occurredAt,
          completedAt: delayMs === undefined ? occurredAt : null,
          updatedAt: occurredAt,
          failure: {
            class: "provider_error",
            code,
            message: "The provider refused a request.",
            retryable: true,
          },
          ...(delayMs === undefined
            ? {}
            : { retry: { attempt: 1, maxAttempts: 4, retryDelayMs: delayMs } }),
        },
      },
    ],
  });
});

it.effect(
  "shares a burst between parents, reserves a Stop slot and releases cancelled starts",
  () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const claim = outbox.claimNext({ workerId, leaseDurationMs: 30_000, workerConcurrency: 2 });
      yield* overload("429", 5000);
      const jobs = [
        launch("a1", "a", claude),
        launch("a2", "a", claude),
        launch("a3", "a", claude),
        launch("b1", "b", claude),
        launch("b2", "b", claude),
        launch("c1", "c", claude),
      ];
      yield* outbox.enqueue(jobs);
      const claims = yield* Effect.all([claim, claim, claim], { concurrency: "unbounded" });
      assert.deepEqual(
        claims.flatMap(Option.toArray).map((row) => row.id),
        ["a1"],
      );
      assert.equal(
        DateTime.toEpochMillis(Option.getOrThrow(yield* outbox.nextClaimableAt)),
        DateTime.toEpochMillis(yield* DateTime.now) + 5000,
      );
      yield* outbox.enqueue([interrupt("urgent-stop")]);
      assert.equal(Option.getOrThrow(yield* claim).id, "urgent-stop");
      const cancelled = yield* outbox.cancelUnsettled({
        threadId: jobs[0]!.threadId,
        effectTypes: ["provider-turn.start"],
        reason: "Stopped by user",
      });
      yield* outbox.signalCancellations(cancelled);
      for (const id of ["b1", "c1", "a2", "b2", "a3"]) {
        const next = Option.getOrThrow(yield* claim);
        assert.equal(next.id, id);
        assert.equal(next.attemptCount, 1);
        yield* outbox.succeed({ effectId: next.id, workerId });
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "backs off a single provider from local retry events, then widens the launch window on success",
  () =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const sink = yield* EventSink.EventSinkV2;
      const claim = outbox.claimNext({ workerId, leaseDurationMs: 30_000, workerConcurrency: 4 });
      const start = DateTime.toEpochMillis(yield* DateTime.now);
      const first = launch("first", "a");
      yield* outbox.enqueue([
        first,
        launch("second", "b"),
        launch("third", "c"),
        launch("unaffected", "d", claude),
      ]);
      yield* overload("429", 5000);
      assert.equal(Option.getOrThrow(yield* claim).id, "unaffected");
      assert.isTrue(Option.isNone(yield* claim));
      assert.equal(
        DateTime.toEpochMillis(Option.getOrThrow(yield* outbox.nextClaimableAt)),
        start + 5000,
      );
      assert.equal(Option.getOrThrow(yield* outbox.get(first.id)).attemptCount, 0);
      yield* TestClock.adjust("4999 millis");
      assert.isTrue(Option.isNone(yield* claim));
      yield* TestClock.adjust("1 millis");
      assert.equal(Option.getOrThrow(yield* claim).id, first.id);
      yield* outbox.succeed({ effectId: first.id, workerId });
      // Receipt releases the worker, while the 30-second sample still limits a burst.
      yield* TestClock.adjust("2 seconds");
      assert.isTrue(Option.isNone(yield* claim));
      const now = yield* DateTime.now;
      const threadId = first.threadId;
      const runId = first.request.runId;
      yield* sink.writeWithEffects({
        commandId: CommandId.make("command:first-completed"),
        effects: [],
        events: [
          {
            id: EventId.make("event:first-completed"),
            type: "run.updated",
            threadId,
            runId,
            occurredAt: now,
            providerInstanceId: codex,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: codex,
              modelSelection: { instanceId: codex, model: "gpt-5.4" },
              providerThreadId: null,
              userMessageId: MessageId.make("message:first"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              requestedAt: now,
              startedAt: now,
              completedAt: now,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      assert.equal(Option.getOrThrow(yield* claim).id, "second");
      assert.isTrue(Option.isNone(yield* claim));
      yield* TestClock.adjust("1 second");
      assert.equal(Option.getOrThrow(yield* claim).id, "third");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("does not mistake unrelated provider failures for overload", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* outbox.enqueue([launch("normal", "a")]);
    yield* overload("bad_prompt");
    assert.equal(
      Option.getOrThrow(yield* outbox.claimNext({ workerId, leaseDurationMs: 30_000 })).id,
      "normal",
    );
  }).pipe(Effect.provide(testLayer)),
);
