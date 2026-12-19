import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";

import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: OrchestrationV2ThreadProjection["turnItems"],
): boolean {
  if (run.freshContext !== true) return false;
  // Steering may replace userMessageId. Only the first prompt records who started the run.
  let first: OrchestrationV2ThreadProjection["turnItems"][number] | undefined;
  for (const item of turnItems) {
    if (item.type !== "user_message") continue;
    if (item.runId === run.id) {
      if (first?.runId !== run.id || item.ordinal < first.ordinal) first = item;
    } else if (first === undefined && item.messageId === run.userMessageId) {
      first = item;
    }
  }
  return first?.type === "user_message" && first.scheduledTaskId !== undefined;
}

/** Ordinal of the latest started fresh-context run. Conversations before it never resume. */
export function contextBoundaryOrdinal(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
): number {
  let boundary = 0;
  for (const run of projection.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      !cancelledBeforeStart(run) &&
      run.ordinal > boundary &&
      !isScheduledFreshRun(run, projection.turnItems)
    ) {
      boundary = run.ordinal;
    }
  }
  return boundary;
}

/** Threads with no started run (reserved by a queued run) never cross it. */
export function providerThreadPredatesBoundary(
  providerThread: Pick<OrchestrationV2ProviderThread, "firstRunOrdinal">,
  boundary: number,
): boolean {
  return (
    boundary > 0 &&
    (providerThread.firstRunOrdinal === null || providerThread.firstRunOrdinal < boundary)
  );
}

/**
 * Whether a run's conversation reaches a provider again after the context boundary. Queued runs
 * keep their queue ordinal, so one that started after the fresh run counts by its provider thread.
 */
export function runAfterContextBoundary(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  run: Pick<OrchestrationV2Run, "ordinal" | "providerThreadId">,
  boundary: number,
): boolean {
  if (boundary === 0 || run.ordinal >= boundary) return true;
  const providerThread = projection.providerThreads.find(
    (candidate) => candidate.id === run.providerThreadId,
  );
  return providerThread !== undefined && !providerThreadPredatesBoundary(providerThread, boundary);
}

/**
 * Filter a portable copy, never the transcript. Scope runs to the requested fork point
 * before finding the boundary so an explicit fork of an earlier reply still works.
 * Imported rows have no run and therefore predate any fresh session.
 */
export function conversationSinceBoundary(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems" | "providerThreads">,
) {
  const boundary = contextBoundaryOrdinal(projection);
  if (boundary === 0) return { boundary, turnItems: projection.turnItems };
  const kept = new Set(
    projection.runs
      .filter((run) => runAfterContextBoundary(projection, run, boundary))
      .map((run) => run.id),
  );
  return {
    boundary,
    turnItems: projection.turnItems.filter((item) => item.runId !== null && kept.has(item.runId)),
  };
}
