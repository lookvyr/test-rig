// Run in apps/server/scripts, including against a checkout without this file:
// node --experimental-strip-types --input-type=module < /path/to/benchmark-delegate-launches.mjs
//
// The SQLite outbox, claims, availability deadlines and committed provider
// events are real. A virtual clock and deterministic fake provider model
// startup and completion. No credentials, provider calls or user state.
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { V2SqlitePersistenceMemory } from "../src/persistence/Layers/V2Sqlite.ts";
import * as EffectOutbox from "../src/orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as EventStore from "../src/orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";

const pool = 4;
const jobs = [24, 12, 8, 4].flatMap((count, parent) =>
  Array.from({ length: count }, (_, index) => {
    const id = `job:${parent}:${String(index).padStart(2, "0")}`;
    return {
      id,
      commandId: `command:${id}`,
      threadId: `thread:${id}`,
      request: {
        type: "provider-turn.start",
        runId: `run:${id}`,
        delegate: {
          instanceId: parent === 3 ? "claude" : "codex",
          parentThreadId: `parent:${parent}`,
        },
      },
    };
  }),
);
const stop = {
  id: "stop",
  threadId: "thread:foreground",
  commandId: "command:stop",
  request: {
    type: "provider-turn.interrupt",
    providerSessionId: "session:foreground",
    providerThreadId: "provider:foreground",
    providerTurnId: "turn:foreground",
  },
};
const stopAt = 40;
const backoffMs = 2000;
const startupMs = [160, 220, 340, 180, 260, 400, 300, 240];
const jobsById = new Map(
  jobs.map((job, i) => [job.id, { ...job, duration: startupMs[i % startupMs.length] }]),
);

const testLayer = Layer.merge(
  EffectOutbox.layer,
  EventSink.layer.pipe(Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer))),
).pipe(Layer.provide(V2SqlitePersistenceMemory));

function limited(now) {
  const threadId = "thread:foreground";
  const runId = "run:foreground";
  return {
    commandId: "command:overloaded",
    effects: [],
    events: [
      {
        id: "event:overloaded",
        type: "turn-item.updated",
        threadId,
        runId,
        providerInstanceId: "codex",
        occurredAt: now,
        payload: {
          id: "item:overloaded",
          type: "error",
          threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: "Retrying",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          failure: { class: "provider_error", code: "429", message: "HTTP 429", retryable: true },
          retry: { attempt: 1, maxAttempts: 4, retryDelayMs: backoffMs },
        },
      },
    ],
  };
}

function completed(job, when) {
  const threadId = job.threadId;
  const id = job.request.runId;
  const providerInstanceId = job.request.delegate.instanceId;
  return {
    commandId: `terminal:${job.id}`,
    effects: [],
    events: [
      {
        id: `event:${job.id}`,
        type: "run.updated",
        threadId,
        runId: id,
        occurredAt: when,
        providerInstanceId,
        payload: {
          id,
          threadId,
          ordinal: 1,
          providerInstanceId,
          modelSelection: {
            instanceId: providerInstanceId,
            model: providerInstanceId === "codex" ? "gpt-5.4" : "claude-sonnet-4-6",
          },
          providerThreadId: null,
          userMessageId: `message:${job.id}`,
          rootNodeId: null,
          activeAttemptId: null,
          status: "completed",
          requestedAt: when,
          startedAt: when,
          completedAt: when,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ],
  };
}

const run = (overloaded) =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const sink = yield* EventSink.EventSinkV2;
    const origin = DateTime.toEpochMillis(yield* DateTime.now);
    const claim = outbox.claimNext({
      workerId: "bench",
      leaseDurationMs: 30000,
      workerConcurrency: pool,
    });
    const active = new Map();
    const terminal = new Map();
    const launches = [];
    const first = {};
    let stopEnqueued = false;
    let stopDelayMs;
    let now = 0;
    yield* outbox.enqueue(jobs);
    if (overloaded) yield* sink.writeWithEffects(limited(yield* DateTime.now));
    for (let step = 0; step < 500; step++) {
      if (!stopEnqueued && now >= stopAt) {
        yield* outbox.enqueue([stop]);
        stopEnqueued = true;
      }
      for (const [id, due] of active) {
        if (due > now) continue;
        active.delete(id);
        yield* outbox.succeed({ effectId: id, workerId: "bench" });
        // The fake provider acknowledges startup before the task finishes.
        if (id !== stop.id) terminal.set(id, now + 1200);
      }
      for (const [id, due] of terminal) {
        if (due > now) continue;
        terminal.delete(id);
        yield* sink.writeWithEffects(completed(jobsById.get(id), yield* DateTime.now));
      }
      while (active.size < pool) {
        const next = yield* claim;
        if (Option.isNone(next)) break;
        const { id } = next.value;
        if (id === stop.id) {
          stopDelayMs = now - stopAt;
          active.set(id, now + 10);
          continue;
        }
        const job = jobsById.get(id);
        const { instanceId, parentThreadId } = job.request.delegate;
        first[parentThreadId] ??= now;
        launches.push({ id, now, instanceId });
        active.set(id, now + job.duration);
      }
      if (launches.length === jobs.length && stopDelayMs !== undefined) break;
      const due = yield* outbox.nextClaimableAt;
      const wakeAt = Option.isSome(due) ? DateTime.toEpochMillis(due.value) - origin : Infinity;
      const next = Math.min(
        ...active.values(),
        ...terminal.values(),
        stopEnqueued ? Infinity : stopAt,
        wakeAt > now ? wakeAt : Infinity,
      );
      if (!Number.isFinite(next) || next <= now) throw new Error(`No runnable work at ${now}`);
      yield* TestClock.adjust(`${next - now} millis`);
      now = next;
    }
    const unique = new Set(launches.map((job) => job.id)).size;
    if (unique !== jobs.length || unique !== launches.length || stopDelayMs === undefined)
      throw new Error("Lost or duplicate launch");
    return {
      scenario: overloaded ? "codex-429" : "healthy",
      jobs: unique,
      workers: pool,
      firstLaunchByParentMs: first,
      slowestFirstLaunchMs: Math.max(...Object.values(first)),
      stopClaimDelayMs: stopDelayMs,
      launchesDuringCodexBackoff: overloaded
        ? launches.filter((job) => job.instanceId === "codex" && job.now < backoffMs).length
        : null,
      p95LaunchMs: launches[Math.ceil(launches.length * 0.95) - 1].now,
      lastLaunchMs: launches.at(-1).now,
    };
  }).pipe(Effect.provide(testLayer), Effect.provide(TestClock.layer()));

for (const overloaded of [false, true])
  process.stdout.write(JSON.stringify(await Effect.runPromise(run(overloaded))) + "\n");
