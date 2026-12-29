import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  ScheduledTaskId,
} from "@t3tools/contracts";

import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";

type Prompt = Extract<OrchestrationV2TurnItem, { type: "user_message" }>;
type PromptIndex = { byRun: Map<string, Prompt>; byMessage: Map<string, Prompt> };

// Projection turnItems arrays are replaced rather than mutated in place, so each list is indexed once.
const promptIndexes = new WeakMap<ReadonlyArray<OrchestrationV2TurnItem>, PromptIndex>();

/** A fresh-session schedule run starts a side conversation; the thread's own one continues past it. */
export function isScheduledFreshRun(
  run: Pick<OrchestrationV2Run, "id" | "freshContext" | "userMessageId">,
  turnItems: OrchestrationV2ThreadProjection["turnItems"],
): boolean {
  return run.freshContext === true && scheduledRunTaskId(run, turnItems) !== undefined;
}

/** The schedule that sent the run's prompt, when one did. */
export function scheduledRunTaskId(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  turnItems: OrchestrationV2ThreadProjection["turnItems"],
): ScheduledTaskId | undefined {
  // A steering restart replaces userMessageId; the run's first prompt still records its origin.
  // A command read loads these prompts for every fresh-context run and the thread's first run.
  if (turnItems.length === 0) return undefined;
  let index = promptIndexes.get(turnItems);
  if (index === undefined) {
    index = { byRun: new Map(), byMessage: new Map() };
    for (const item of turnItems) {
      if (item.type !== "user_message") continue;
      // A notification can start the run, leaving a steer as its first user message.
      if (item.inputIntent !== "turn_start" && item.inputIntent !== "queued_turn") continue;
      if (item.runId !== null) {
        const first = index.byRun.get(item.runId);
        if (first === undefined || item.ordinal < first.ordinal) index.byRun.set(item.runId, item);
      }
      if (!index.byMessage.has(item.messageId)) index.byMessage.set(item.messageId, item);
    }
    promptIndexes.set(turnItems, index);
  }
  return (index.byRun.get(run.id) ?? index.byMessage.get(run.userMessageId))?.scheduledTaskId;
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
