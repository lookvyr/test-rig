import { CommandId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { canShareGroup, newGroupFor } from "../orchestration-v2/threadGroups.ts";
import type { ThreadManagementServiceShape } from "../orchestration-v2/ThreadManagementService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

/**
 * A launch already succeeded. Add both members in one transaction for a first
 * launch, or join its existing group. If concurrent launches raced to claim a
 * group, follow the winner once. Never displace a user's subsequent choice.
 */
export const groupSpawnedThread = Effect.fn("mcp.groupSpawnedThread")(
  function* (
    scope: McpInvocationScope,
    threads: Pick<ThreadManagementServiceShape, "getThreadShell" | "dispatch">,
    threadId: ThreadId,
  ) {
    if (scope.threadGroups !== true || threadId === scope.threadId) return;
    const parent = yield* threads.getThreadShell(scope.threadId);
    if (!parent || !canShareGroup(parent) || parent.archivedAt !== null) return;
    const target = { threadId, expectedGroup: null };
    const join = (group: NonNullable<typeof parent.group>) =>
      threads.dispatch({
        type: "thread.group.set",
        commandId: CommandId.make("mcp:spawn:join:" + threadId),
        ...target,
        change: { kind: "move", group },
      });
    if (parent.group) {
      yield* join(parent.group);
      return;
    }
    const created = yield* threads
      .dispatch({
        type: "thread.group.set",
        commandId: CommandId.make("mcp:spawn:group:" + threadId),
        threadId: parent.id,
        expectedGroup: null,
        additional: [target],
        change: { kind: "create", group: yield* newGroupFor(parent.title) },
      })
      .pipe(Effect.option);
    if (Option.isSome(created)) return;
    const winner = yield* threads.getThreadShell(parent.id);
    if (winner?.group && canShareGroup(winner) && winner.archivedAt === null)
      yield* join(winner.group);
  },
  (effect) => Effect.ignore(effect),
);
