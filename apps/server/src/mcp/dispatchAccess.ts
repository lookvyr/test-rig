import { OrchestratorMcpFailure, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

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
