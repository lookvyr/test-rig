import { DispatchModeRefusal } from "../orchestration-v2/DispatchModeLimit.ts";
import {
  withDispatchModeLimit,
  dispatchRefusal,
  awaitingCallerRun,
  loadAfterPendingWake,
} from "./dispatchAccess.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
} from "../orchestration-v2/ProjectionStore.ts";
import {
  CommandId,
  OrchestratorMcpFailure,
  type ThreadId,
  type OrchestrationV2ThreadShell,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import type { OrchestratorV2Error } from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationMcp from "./OrchestratorMcpService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

export const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "The operation could not be completed.",
  });

/** Decider string rejections are public; wrapped storage and hydration causes are not. */
export const dispatchFailure = (error: OrchestratorV2Error) => {
  if (
    error._tag === "OrchestratorCommandRejectedError" &&
    error.cause instanceof DispatchModeRefusal
  ) {
    return dispatchRefusal(error.cause);
  }
  return (error._tag === "OrchestratorDispatchError" ||
    error._tag === "OrchestratorCommandRejectedError") &&
    typeof error.cause === "string" &&
    error.cause.length > 0
    ? new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: Array.from(error.cause).slice(0, 1000).join(""),
      })
    : unavailable();
};

/**
 * Modes whose tool calls are not each approved by a person: full access, and auto, where
 * the provider's classifier reviews every call. Tools that change the app itself (launching
 * threads, editing projects, running scheduled tasks, environment preferences) need one.
 */
export const runsUnattended = (mode: RuntimeMode) => mode === "full-access" || mode === "auto";

/** A live, unarchived caller in an unattended mode outside Plan mode. */
export const assertUnattendedCaller = (
  caller: OrchestrationV2ThreadShell,
  action: string,
): Effect.Effect<void, OrchestratorMcpFailure> =>
  caller.archivedAt === null &&
  runsUnattended(caller.runtimeMode) &&
  caller.interactionMode === "default"
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `${action} require a live auto or full-access thread outside Plan mode.`,
        }),
      );

export const readCaller = Effect.fn("mcp.readCaller")(function* (
  capability: McpInvocationContext.McpCapability = "orchestration",
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (!scope.capabilities.has(capability)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential cannot control threads.",
    });
  }
  const threads = yield* ThreadManagement.ThreadManagementService;
  const caller = yield* threads.getThreadShell(scope.threadId).pipe(Effect.mapError(unavailable));
  if (caller === null || caller.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The calling thread was not found.",
    });
  }
  return { scope, threads, caller };
});

export type Caller = Effect.Success<ReturnType<typeof readCaller>>;

export function assertLiveCaller({
  caller,
  scope,
}: {
  caller: OrchestrationV2ThreadShell;
  scope: McpInvocationContext.McpInvocationScope;
}) {
  return OrchestrationMcp.isLiveCallerShell(caller, scope.providerInstanceId)
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "The calling provider no longer owns an active thread run.",
        }),
      );
}
export const readMutationCaller = Effect.fn("mcp.readMutationCaller")(function* (
  capability: McpInvocationContext.McpCapability = "orchestration",
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const context = yield* loadAfterPendingWake(scope, readCaller(capability), ({ caller }) =>
    awaitingCallerRun(scope, caller),
  );
  yield* assertLiveCaller(context);
  return context;
});

export const readTarget = Effect.fn("mcp.readTarget")(function* (
  { caller, threads }: Pick<Caller, "caller" | "threads">,
  threadId?: ThreadId,
) {
  const target =
    threadId === undefined || threadId === caller.id
      ? caller
      : yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  if (target === null || target.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "The target thread was not found.",
    });
  }
  return target;
});

/** A local thread ID identifies its owning project. Never trust a caller-supplied project ID. */
export const readThread = Effect.fn("mcp.readThread")(function* <
  K extends ProjectionRecordField = never,
>(threadId?: ThreadId, fields: ReadonlyArray<K> = [], filter?: ProjectionRecordFilter) {
  const { scope, threads, caller } = yield* readCaller();
  const target = yield* readTarget({ caller, threads }, threadId);
  const projection = yield* threads
    .getProjectThreadRecords({ projectId: target.projectId, threadId: target.id }, fields, {
      turnItemTypes: ["user_input_request"],
      ...filter,
    })
    .pipe(
      Effect.mapError((error) =>
        error._tag === "ThreadManagementThreadNotFoundError"
          ? new OrchestratorMcpFailure({
              code: "thread_not_found",
              message: "The target thread was not found.",
            })
          : unavailable(),
      ),
    );
  return { scope, threads, caller, projection };
});

type Modes = Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode">;

export const assertTargetWithinLimits = Effect.fn("mcp.assertTargetWithinLimits")(function* (
  caller: Modes,
  target: Modes,
) {
  yield* OrchestrationMcp.resolveRuntimeMode(caller.runtimeMode, target.runtimeMode);
  yield* OrchestrationMcp.resolveInteractionMode(caller.interactionMode, target.interactionMode);
});

/** A write only needs shell state for preflight. Fetch history separately when an operation uses it. */
export const readWritableThread = Effect.fn("mcp.readWritableThread")(function* (
  threadId?: ThreadId,
) {
  const context = yield* readMutationCaller();
  const thread = yield* readTarget(context, threadId);
  yield* assertTargetWithinLimits(context.caller, thread);
  return { ...context, thread, guard: withDispatchModeLimit(context.scope, context.caller) };
});

export const newCommandId = Effect.fn("mcp.newCommandId")(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  return CommandId.make(`mcp:${yield* crypto.uuidV4().pipe(Effect.orDie)}`);
});
