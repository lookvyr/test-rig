import { assert, it } from "@effect/vitest";
import { CommandId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { V2SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as EffectOutbox from "./EffectOutbox.ts";

const TestLayer = EffectOutbox.layer.pipe(Layer.provide(V2SqlitePersistenceMemory));

it.effect.each(["success", "failure", "cancellation"] as const)(
  "wakes concurrent effect readers after %s",
  (result) =>
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const id = "effect:restart-continuation:example";
      const threadId = ThreadId.make("thread:wait");
      yield* outbox.awaitSettled(id);
      yield* outbox.enqueue([
        {
          id,
          threadId,
          commandId: CommandId.make("test:wait"),
          request: { type: "provider-runtime.continue", sourceRunId: RunId.make("example") },
        },
      ]);
      const workerId = "test-worker";
      const row = yield* outbox.claimNext({ workerId, leaseDurationMs: 10000 });
      assert.isTrue(Option.isSome(row));
      const readers = yield* Effect.forEach([1, 2], () =>
        Effect.forkChild(outbox.awaitSettled(id)),
      );
      yield* Effect.yieldNow;
      if (result === "success") {
        assert.isTrue(yield* outbox.succeed({ effectId: id, workerId }));
      } else if (result === "failure") {
        assert.isTrue(yield* outbox.fail({ effectId: id, workerId, error: "stopped" }));
      } else {
        const cancelled = yield* outbox.cancelUnsettled({
          threadId,
          effectTypes: ["provider-runtime.continue"],
          reason: "stopped",
        });
        yield* outbox.signalCancellations(cancelled);
      }
      yield* Effect.forEach(readers, Fiber.join);
      yield* outbox.awaitSettled(id);
    }).pipe(Effect.provide(TestLayer)),
);
