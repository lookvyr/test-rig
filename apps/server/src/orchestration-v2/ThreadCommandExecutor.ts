import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import { makeKeyedSerialExecutor, type KeyedSerialExecutor } from "./KeyedSerialExecutor.ts";

export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedSerialExecutor<ThreadId> & {
    /** Exclude delegation into a project during removal, before taking thread locks. */
    readonly withProjectLock: KeyedSerialExecutor<ProjectId>["withLock"];
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. A fork takes it too, as it can add to what is kept.
     * Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  const projects = yield* makeKeyedSerialExecutor<ProjectId>();
  return ThreadCommandExecutor.of({
    withProjectLock: projects.withLock,
    ...(yield* makeKeyedSerialExecutor<ThreadId>()),
    withDeletionLock: deletion.withPermit,
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
