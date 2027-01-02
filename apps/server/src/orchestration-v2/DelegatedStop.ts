import {
  isProviderNativeSubagentThread,
  type OrchestrationV2AppThread,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { EffectOutboxV2 } from "./EffectOutbox.ts";
import type { ProjectionStoreV2 } from "./ProjectionStore.ts";

/** A historical task can still point to a thread that now runs independently. */
export function isAppOwnedChildOf(thread: OrchestrationV2AppThread, parentId: ThreadId): boolean {
  return (
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId === parentId &&
    !isProviderNativeSubagentThread(thread)
  );
}

/** A committed Stop remains authoritative even if the server exits before the cascade arrives. */
export const wasStoppedByAncestor = Effect.fnUntraced(function* (
  projectionStore: ProjectionStoreV2["Service"],
  effectOutbox: EffectOutboxV2["Service"],
  thread: OrchestrationV2AppThread,
  requestedAt: DateTime.Utc,
  runId?: RunId,
) {
  const visited = new Set<ThreadId>([thread.id]);
  let current = thread;
  while (current.lineage.parentThreadId !== null) {
    const parentId = current.lineage.parentThreadId;
    if (!isAppOwnedChildOf(current, parentId) || visited.has(parentId)) break;
    if (
      current.takenOver != null &&
      Date.parse(current.takenOver.at) > DateTime.toEpochMillis(requestedAt)
    ) {
      // A stop before the handoff could not have included this worker. Work
      // already in progress may, however, have been stopped *after* the handoff.
      requestedAt = DateTime.makeUnsafe(current.takenOver.at);
    }
    if (
      yield* effectOutbox.hasDelegatedStopSince(
        parentId,
        requestedAt,
        runId === undefined ? undefined : { threadId: thread.id, id: runId },
      )
    )
      return true;
    visited.add(parentId);
    current = yield* projectionStore.getThread(parentId);
  }
  return false;
});
