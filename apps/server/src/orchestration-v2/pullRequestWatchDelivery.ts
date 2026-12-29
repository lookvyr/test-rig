import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  PullRequestWatchUntil,
  ThreadPullRequestKey,
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts";
import {
  threadPullRequestsOf,
  threadPullRequestKeysEqual,
} from "@t3tools/shared/threadPullRequests";
import * as DateTime from "effect/DateTime";
import { combinePullRequestWatchWakes, type PullRequestWatchWake } from "./pullRequestWatch.ts";

export function withUntil(
  watch: ThreadPullRequestWatch,
  until: PullRequestWatchUntil | undefined,
): ThreadPullRequestWatch {
  if (until === undefined || until === (watch.until ?? "checks")) return watch;
  if (until === "merged") return { ...watch, until };
  const { until: _checks, ...rest } = watch;
  return rest;
}

export function pullRequestSnapshotEndsWatch(
  snapshot: ThreadPullRequestLink["snapshot"],
  watchStartedAt: ThreadPullRequestWatch["startedAt"],
): boolean {
  return (
    snapshot?.state === "merged" ||
    // A restarted watch can see a closed snapshot from before the PR reopened.
    (snapshot?.state === "closed" &&
      DateTime.isGreaterThanOrEqualTo(
        DateTime.makeUnsafe(snapshot.syncedAt),
        DateTime.makeUnsafe(watchStartedAt),
      ))
  );
}

type MonitorPullRequestStamp = NonNullable<
  Extract<OrchestrationV2Notification["source"], { readonly kind: "monitor" }>["pullRequest"]
>;

function monitorPullRequestStamps(
  source: OrchestrationV2Notification["source"] | undefined,
): ReadonlyArray<MonitorPullRequestStamp> {
  if (source?.kind !== "monitor" || source.pullRequest === undefined) return [];
  return [source.pullRequest, ...(source.otherPullRequests ?? [])];
}

function currentWatchStamp(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  stamp: MonitorPullRequestStamp,
): MonitorPullRequestStamp | undefined {
  const link = threadPullRequestsOf(projection.thread).find(
    (candidate) =>
      candidate.source !== "stack-dismissed" && threadPullRequestKeysEqual(candidate, stamp),
  );
  if (link === undefined) return undefined;
  if (stamp.watchEnded === true) {
    // The final notice outlives its watch, but a replacement watch supersedes it.
    const latestWatch = link.watch ?? link.endedWatch;
    return latestWatch?.startedAt === stamp.watchStartedAt ? stamp : undefined;
  }
  if (link.watch === undefined) {
    // A watch the server ended with a final notice still owes the wakes it queued before it.
    const endedWithNotice = projection.messages.some((message) =>
      monitorPullRequestStamps(message.notification?.source).some(
        (ending) =>
          ending.watchEnded === true &&
          ending.watchStartedAt === stamp.watchStartedAt &&
          threadPullRequestKeysEqual(ending, stamp),
      ),
    );
    if (!endedWithNotice) return undefined;
  }
  const watch = link.watch ?? link.endedWatch;
  if (
    watch?.startedAt !== stamp.watchStartedAt ||
    pullRequestSnapshotEndsWatch(link.snapshot, stamp.watchStartedAt)
  )
    return undefined;
  const { remarksOnly, ...rest } = stamp;
  if (remarksOnly && (watch.headSha !== stamp.headSha || watch.checksPending === undefined)) {
    // A local push invalidates the last check result even before the host tells us its new SHA.
    return { ...rest, headSha: null, section: remarksOnly };
  }
  return stamp.headSha === null || stamp.headSha === watch.headSha ? stamp : undefined;
}

/**
 * A push cleared the answer of every watch this wake names, and none has read its new head yet. The
 * wake waits for those reads, which start the queue again; later queued work goes ahead of it. A
 * wake with any current news, such as another pull request's comments, does not wait.
 */
export function pullRequestWatchWakeAwaitsRead(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  // Sections already stale are dropped when the wake starts, so only the others decide.
  const stamps = monitorPullRequestStamps(
    projection.messages.find((message) => message.id === run.userMessageId)?.notification?.source,
  ).flatMap((stamp) => currentWatchStamp(projection, stamp) ?? []);
  return (
    stamps.length > 0 &&
    stamps.every(
      (stamp) =>
        // A wake with remarks has no head, since a push does not make its news stale.
        stamp.headSha !== null &&
        stamp.watchEnded !== true &&
        threadPullRequestsOf(projection.thread).some(
          (link) =>
            link.source !== "stack-dismissed" &&
            threadPullRequestKeysEqual(link, stamp) &&
            link.watch?.startedAt === stamp.watchStartedAt &&
            link.watch.checksPending === undefined,
        ),
    )
  );
}

export function isStalePullRequestWatchWake(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  const stamps = monitorPullRequestStamps(
    projection.messages.find((message) => message.id === run.userMessageId)?.notification?.source,
  );
  return (
    stamps.length > 0 && stamps.every((stamp) => currentWatchStamp(projection, stamp) === undefined)
  );
}

/**
 * Rebuild a queued wake from its current sections, including comments whose checks are stale.
 */
export function currentPullRequestWatchWake(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  run: OrchestrationV2Run,
): OrchestrationV2ConversationMessage | undefined {
  const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
  const stamps = monitorPullRequestStamps(message?.notification?.source);
  if (message === undefined || stamps.length === 0) return undefined;
  const current = stamps.flatMap((stamp) => currentWatchStamp(projection, stamp) ?? []);
  const [first, ...rest] = current;
  if (first === undefined || stamps.every((stamp, index) => stamp === current[index]))
    return undefined;
  const sections = current.flatMap(({ section }) => (section === undefined ? [] : [section]));
  if (sections.length !== current.length) return undefined;
  const wake = combinePullRequestWatchWakes(
    sections.map(({ text, outcome, summary }) => ({
      text,
      notification: { source: { kind: "monitor" }, outcome, summary },
    })) as [PullRequestWatchWake, ...Array<PullRequestWatchWake>],
  );
  return {
    ...message,
    text: wake.text,
    notification: {
      ...wake.notification,
      source: {
        kind: "monitor",
        pullRequest: rest.length === 0 ? withoutSection(first) : first,
        ...(rest.length === 0 ? {} : { otherPullRequests: rest }),
      },
    },
  };
}

function withoutSection(entry: MonitorPullRequestStamp) {
  const { section: _, ...stamp } = entry;
  return stamp;
}

/**
 * A queued wake moved from an ended watch to the one that resumes it, or undefined when it has no
 * news from the ended watch. A final notice stays behind: the new watch supersedes it.
 */
export function resumedPullRequestWatchWake(
  message: OrchestrationV2ConversationMessage,
  key: ThreadPullRequestKey,
  endedStartedAt: ThreadPullRequestWatch["startedAt"],
  startedAt: ThreadPullRequestWatch["startedAt"],
): OrchestrationV2ConversationMessage | undefined {
  const { notification } = message;
  if (notification?.source.kind !== "monitor") return undefined;
  const { source } = notification;
  const resumes = (stamp: MonitorPullRequestStamp) =>
    stamp.watchEnded !== true &&
    stamp.watchStartedAt === endedStartedAt &&
    threadPullRequestKeysEqual(stamp, key);
  if (source.pullRequest === undefined || !monitorPullRequestStamps(source).some(resumes)) {
    return undefined;
  }
  const resumed = (stamp: MonitorPullRequestStamp) =>
    resumes(stamp) ? { ...stamp, watchStartedAt: startedAt } : stamp;
  return {
    ...message,
    notification: {
      ...notification,
      source: {
        ...source,
        pullRequest: resumed(source.pullRequest),
        ...(source.otherPullRequests && {
          otherPullRequests: source.otherPullRequests.map(resumed),
        }),
      },
    },
  };
}

type QueuedRunEvent<E = OrchestrationV2DomainEvent> = E extends OrchestrationV2DomainEvent
  ? Omit<E, "id">
  : never;

export function queuedRunCancellationEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "nodes" | "attempts">,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<QueuedRunEvent> {
  const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const events: Array<QueuedRunEvent> = [
    {
      type: "run.updated",
      threadId: run.threadId,
      runId: run.id,
      ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
    },
  ];
  if (attempt !== undefined && rootNode !== undefined) {
    events.push({
      type: "run-attempt.updated",
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...attempt, status: "cancelled", completedAt: now },
    });
  }
  if (rootNode !== undefined) {
    events.push({
      type: "node.updated",
      threadId: run.threadId,
      runId: run.id,
      nodeId: rootNode.id,
      providerInstanceId: run.providerInstanceId,
      occurredAt: now,
      payload: { ...rootNode, status: "cancelled", completedAt: now },
    });
  }
  return events;
}
