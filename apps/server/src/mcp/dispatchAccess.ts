import { OrchestratorMcpFailure, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Option from "effect/Option";
import { ProviderContinuationRequests } from "../orchestration-v2/ProviderContinuationRequests.ts";
import { credentialIsCurrent } from "./McpInvocationContext.ts";

import {
  DispatchModeRefusal,
  provideDispatchModeLimit,
} from "../orchestration-v2/DispatchModeLimit.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

export const dispatchRefusal = (refusal: DispatchModeRefusal) =>
  refusal.reason === "inactive"
    ? new OrchestratorMcpFailure({
        code: "parent_not_active",
        message: "The calling provider no longer owns an active thread run.",
      })
    : new OrchestratorMcpFailure({
        code:
          refusal.reason === "runtime"
            ? "runtime_mode_escalation_denied"
            : "interaction_mode_escalation_denied",
        message: `Thread ${refusal.threadId} exceeds the caller's ${refusal.reason} permissions. Recheck both threads' modes before trying again.`,
      });

/**
 * A native provider turn may call a tool before the server records its run. Capture
 * the next transition before each read, outside any lock needed to start the run.
 * A timeout is only a last read. The normal ownership checks still decide access.
 */
export const loadAfterPendingWake = Effect.fn("mcp.loadAfterPendingWake")(function* <A, E, R>(
  scope: McpInvocationScope,
  load: Effect.Effect<A, E, R>,
  idle: (current: A) => boolean,
) {
  const wakes = yield* ProviderContinuationRequests;
  const first = wakes.settled?.(scope.threadId);
  if (first === undefined) return yield* load;
  const current = yield* Effect.gen(function* () {
    let next: Effect.Effect<void> | undefined = first;
    while (true) {
      const value = yield* load;
      if (next === undefined || !idle(value)) return value;
      yield* next;
      next = wakes.settled?.(scope.threadId);
    }
  }).pipe(
    Effect.timeoutOption("60 seconds"),
    Effect.flatMap(Option.match({ onSome: Effect.succeed, onNone: () => load })),
  );
  if (!(yield* yield* credentialIsCurrent)) {
    return yield* new OrchestratorMcpFailure({
      code: "parent_not_active",
      message: "The calling provider session is no longer active.",
    });
  }
  return current;
});

export const awaitingCallerRun = (
  scope: McpInvocationScope,
  shell: OrchestrationV2ThreadShell | null,
) =>
  shell !== null &&
  shell.deletedAt === null &&
  shell.archivedAt === null &&
  shell.providerInstanceId === scope.providerInstanceId &&
  shell.activeRunId === null;

/** Preserve a typed refusal through services which wrap or translate dispatch errors. */
export const withDispatchModeLimit =
  (
    scope: McpInvocationScope,
    caller: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode">,
    options?: { readonly continuingSelfStop: boolean },
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
      return yield* effect.pipe(
        provideDispatchModeLimit(scope, caller, { ...options, refused }),
        Effect.catch((error) =>
          Effect.flatMap(Ref.get(refused), (refusal) =>
            Effect.fail<E | OrchestratorMcpFailure>(
              refusal === undefined ? error : dispatchRefusal(refusal),
            ),
          ),
        ),
      );
    });
