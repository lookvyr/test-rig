import { OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Struct from "effect/Struct";
import type { Tool, Toolkit } from "effect/ai";

import * as Invocation from "./McpInvocationContext.ts";
import {
  assertLiveCaller,
  assertTargetWithinLimits,
  assertUnattendedCaller,
  type Caller,
  readCaller,
  readMutationCaller,
  readTarget,
  readWritableThread,
} from "./threadAccess.ts";

// A declaration is not callable. Only the toolkit builder unwraps the checked handler.
const checked = Symbol("McpToolAccess.checked");
interface Declaration<out Handler> {
  readonly [checked]: Handler;
}
type Declarations<Handlers> = {
  readonly [Name in keyof Handlers]: Declaration<Handlers[Name]>;
};
export type Handlers<Tools extends Record<string, Tool.Any>> = Declarations<
  Toolkit.HandlersFrom<Tools>
>;

const declare = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) => ({
  [checked]: handle,
});

export const reads = declare;

/** The only write rule for tools scoped to a locally issued workflow session. */
export const writesOwnerWork = <P, A, E, R>(
  action: string,
  handle: (params: P) => Effect.Effect<A, E, R>,
) =>
  declare((params: P) =>
    Effect.gen(function* () {
      const client = yield* Invocation.WorkflowClientContext;
      if (client.access !== "operate")
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "This read-only client cannot " + action + ".",
        });
      return yield* handle(params);
    }),
  );

// Leave SQLite readers available to the UI during bursts of large history reads.
const historyReads = Semaphore.makeUnsafe(2);
export const readsHistory = <P, A, E, R>(handle: (params: P) => Effect.Effect<A, E, R>) =>
  reads((params: P) => historyReads.withPermits(1)(handle(params)));

export const readsAsCaller = <P, A, E, R>(
  handle: (params: P, scope: Invocation.McpInvocationScope) => Effect.Effect<A, E, R>,
) =>
  declare((params: P) =>
    Effect.flatMap(Invocation.McpInvocationContext, (scope) => handle(params, scope)),
  );

type Write<P, A, E, R> = (params: P, caller: Caller) => Effect.Effect<A, E, R>;

export const actsAsCaller = <P, A, E, R>(handle: Write<P, A, E, R>) =>
  declare((params: P) => Effect.flatMap(readMutationCaller(), (caller) => handle(params, caller)));

// Local uploads and schedules have the same live-caller requirement as thread-owned actions.
export const writes = actsAsCaller;

export const writesWithCapability = <C extends "preview" | "pull-requests", P, A, E, R>(
  capability: C,
  handle: Write<P, A, E, R>,
) =>
  declare((params: P) =>
    Invocation.requireMcpCapability(capability).pipe(
      Effect.andThen(readMutationCaller(capability)),
      Effect.flatMap((caller) => handle(params, caller)),
    ),
  );

export type ThreadAccess = Effect.Success<ReturnType<typeof readWritableThread>>;

/** Check named threads up front. The orchestrator checks again under the dispatch lock. */
export const writesThreads = <P, A, E, R>(
  threads: (params: P) => readonly [ThreadId | undefined, ...(ThreadId | undefined)[]],
  handle: (params: P, access: ThreadAccess) => Effect.Effect<A, E, R>,
) =>
  declare((params: P) =>
    Effect.gen(function* () {
      const [primary, ...others] = threads(params);
      const context = yield* readWritableThread(primary);
      for (const id of others) {
        if (id === undefined || id === context.thread.id) continue;
        yield* assertTargetWithinLimits(context.caller, yield* readTarget(context, id));
      }
      return yield* handle(params, context).pipe(context.guard);
    }),
  );

export const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P, access: ThreadAccess) => Effect.Effect<A, E, R>,
) => writesThreads((params: P) => [params.threadId], handle);

/** A wake needs the thread lock to start. Wait before locking and only re-read inside. */
export const writesEnvironment = <P, A, E, R>(
  action: string,
  handle: (params: P, caller: Caller, recheck: typeof recheckCaller) => Effect.Effect<A, E, R>,
) => {
  const allow = ({ caller }: Caller) => assertUnattendedCaller(caller, action);
  const recheck = recheckCaller.pipe(Effect.tap(allow));
  return actsAsCaller((params: P, caller) =>
    allow(caller).pipe(Effect.andThen(() => handle(params, caller, recheck))),
  );
};

const recheckCaller = readCaller().pipe(Effect.tap(assertLiveCaller));

/** Tools that inspect and change the same resource choose the rule for each invocation. */
export const either = <P, A, E, R, A2, E2, R2>(
  useFirst: (params: P) => boolean,
  first: Declaration<(params: P) => Effect.Effect<A, E, R>>,
  second: Declaration<(params: P) => Effect.Effect<A2, E2, R2>>,
) =>
  declare((params: P): Effect.Effect<A | A2, E | E2, R | R2> =>
    useFirst(params) ? first[checked](params) : second[checked](params),
  );

/** Start ordering before authorization so a slow lookup cannot overtake a later stop or retry. */
export const around = <P, A, E, R, A2, E2, R2>(
  declaration: Declaration<(params: P) => Effect.Effect<A, E, R>>,
  run: (params: P, checkedCall: Effect.Effect<A, E, R>) => Effect.Effect<A2, E2, R2>,
) => declare((params: P) => run(params, declaration[checked](params)));

type HandlerOf<D> = D extends Declaration<infer Handler> ? Handler : never;
interface Unwrap extends Struct.Lambda {
  <Handler>(declaration: Declaration<Handler>): Handler;
  readonly "~lambda.out": HandlerOf<this["~lambda.in"]>;
}
const unwrap = Struct.lambda<Unwrap>((declaration) => declaration[checked]);
const checkedHandlers = <H>(declarations: Declarations<H>): H => Struct.map(declarations, unwrap);

/** Registration accepts only a toolkit paired with its own checked handlers. */
export interface HandlersLayer<Tools extends Record<string, Tool.Any>, EX, RX> {
  readonly [checked]: true;
  readonly toolkit: Toolkit.Toolkit<Tools>;
  readonly layer: Layer.Layer<Tool.HandlersFor<Tools>, EX, RX>;
}

export const toLayer = <Tools extends Record<string, Tool.Any>, EX = never, RX = never>(
  toolkit: Toolkit.Toolkit<Tools>,
  build: Handlers<Tools> | Effect.Effect<Handlers<Tools>, EX, RX>,
): HandlersLayer<Tools, EX, Exclude<RX, Scope.Scope>> => ({
  [checked]: true,
  toolkit,
  layer: toolkit.toLayer(
    Effect.isEffect(build) ? Effect.map(build, checkedHandlers) : checkedHandlers(build),
  ),
});
