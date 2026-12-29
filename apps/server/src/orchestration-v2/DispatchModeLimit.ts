import { hasPendingBackgroundSubagent } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadShell,
  ThreadId,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

export function runtimeModeRank(mode: RuntimeMode): number {
  switch (mode) {
    case "approval-required":
      return 0;
    case "auto-accept-edits":
      return 1;
    // Test Rig permits Auto and Full access to control each other's work.
    // Auto still sends mutating tool calls through the provider's classifier.
    case "auto":
    case "full-access":
      return 2;
  }
}

export function interactionModeRank(mode: ProviderInteractionMode): number {
  return mode === "plan" ? 0 : 1;
}

/**
 * A caller's thread is live while it is not archived, runs on the caller's
 * provider instance, and has an active run or a background subagent that
 * instance started. A background subagent outlives its run and calls tools
 * with its thread's credential, which is revoked when the provider process
 * goes away.
 */
export const isLiveCallerShell = (
  shell: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "activeRunId" | "providerInstanceId" | "pendingBackgroundTasks"
  > | null,
  providerInstanceId: ProviderInstanceId | undefined,
) =>
  shell !== null &&
  shell.archivedAt === null &&
  shell.providerInstanceId === providerInstanceId &&
  (shell.activeRunId !== null ||
    hasPendingBackgroundSubagent(shell.pendingBackgroundTasks, providerInstanceId));

type Modes = Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode">;
type Actor = { readonly threadId: ThreadId; readonly providerInstanceId: ProviderInstanceId };

export class DispatchModeRefusal extends Data.TaggedError("DispatchModeRefusal")<{
  readonly threadId: ThreadId;
  readonly reason: "runtime" | "interaction" | "inactive";
}> {}

interface DispatchLimit extends Actor, Modes {
  readonly refused?: Ref.Ref<DispatchModeRefusal | undefined>;
  /** A self-stop terminates its own caller before it walks the rest of the tree. */
  readonly continuingSelfStop?: boolean;
  /** A watch registration can be waiting on its host while Stop replaces the caller's run. */
  readonly expectedCallerRunId?: OrchestrationV2ThreadShell["activeRunId"];
}

/** Only agent-initiated writes carry a limit. User Stop and server reactions are independent. */
export const DispatchModeLimit = Context.Reference<DispatchLimit | undefined>(
  "t3/orchestration-v2/DispatchModeLimit",
  { defaultValue: () => undefined },
);

/** Capture a value, never the rest of the invocation or its credentials. */
export const provideDispatchModeLimit = (
  actor: Actor,
  caller: Modes,
  options?: Pick<DispatchLimit, "refused" | "continuingSelfStop" | "expectedCallerRunId">,
) =>
  Effect.provideService(DispatchModeLimit, {
    threadId: actor.threadId,
    providerInstanceId: actor.providerInstanceId,
    runtimeMode: caller.runtimeMode,
    interactionMode: caller.interactionMode,
    ...options,
  });

/**
 * Run under the target lock. Check both the preflight limit and a fresh caller, so
 * neither raising the target nor lowering the caller during a call grants access.
 * For transfers the source isn't locked. Supply the exact snapshot being copied.
 */
export const checkDispatchModeLimit = <E>(
  command: OrchestrationV2ServerCommand,
  threadId: ThreadId,
  getShell: (id: ThreadId) => Effect.Effect<OrchestrationV2ThreadShell | null, E>,
  source?: Modes & { readonly id: ThreadId },
) =>
  Effect.gen(function* () {
    const limit = yield* DispatchModeLimit;
    if (limit === undefined) return;
    const refuse = (id: ThreadId, reason: DispatchModeRefusal["reason"]) => {
      const error = new DispatchModeRefusal({ threadId: id, reason });
      return limit.refused === undefined
        ? Effect.fail(error)
        : Ref.set(limit.refused, error).pipe(Effect.andThen(Effect.fail(error)));
    };
    const caller = yield* getShell(limit.threadId);
    const completing =
      (command.type === "thread.stop" && limit.continuingSelfStop === true) ||
      (command.type === "thread.settle" &&
        command.expectedRunId !== undefined &&
        command.threadId === limit.threadId);
    if (
      caller === null ||
      caller.deletedAt !== null ||
      caller.archivedAt !== null ||
      caller.providerInstanceId !== limit.providerInstanceId ||
      (limit.expectedCallerRunId !== undefined &&
        caller.activeRunId !== limit.expectedCallerRunId) ||
      (!completing && !isLiveCallerShell(caller, limit.providerInstanceId))
    ) {
      return yield* refuse(limit.threadId, "inactive");
    }
    const runtime = Math.min(
      runtimeModeRank(limit.runtimeMode),
      runtimeModeRank(caller.runtimeMode),
    );
    const interaction = Math.min(
      interactionModeRank(limit.interactionMode),
      interactionModeRank(caller.interactionMode),
    );
    const check = (id: ThreadId, modes: Partial<Modes>) => {
      if (modes.runtimeMode !== undefined && runtimeModeRank(modes.runtimeMode) > runtime) {
        return refuse(id, "runtime");
      }
      if (
        modes.interactionMode !== undefined &&
        interactionModeRank(modes.interactionMode) > interaction
      ) {
        return refuse(id, "interaction");
      }
      return Effect.void;
    };
    if (source !== undefined) return yield* check(source.id, source);
    const checkTarget = (id: ThreadId) =>
      Effect.gen(function* () {
        const target = id === limit.threadId ? caller : yield* getShell(id);
        if (target !== null) yield* check(id, target);
      });
    yield* checkTarget(threadId);
    switch (command.type) {
      case "thread.group.set":
        for (const member of command.additional ?? []) yield* checkTarget(member.threadId);
        break;
      case "thread.create":
      case "delegated_task.request":
      case "thread.runtime-mode.set":
      case "thread.interaction-mode.set":
        yield* check(threadId, command);
        break;
    }
  });
