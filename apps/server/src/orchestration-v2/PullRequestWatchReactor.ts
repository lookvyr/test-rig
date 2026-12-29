import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import { threadPullRequestsOf } from "@t3tools/shared/threadPullRequests";
import {
  CommandId,
  MessageId,
  type OrchestrationV2Notification,
  type ThreadId,
  isOrchestrationV2WorkActive,
  type PullRequestThreadCommentsResult,
  type PullRequestComment,
  type PullRequestDetail,
  type PullRequestRef,
  type PullRequestWakeSection,
  type ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FiberMap from "effect/FiberMap";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";

import type {
  ProviderChangeRequestWatchFingerprint,
  ProviderChangeRequestActivity,
  ProviderRemarkCursor,
} from "../pullRequest/PullRequestProvider.ts";
import {
  PullRequestProviderError,
  type ProviderWatchFeed,
} from "../pullRequest/PullRequestProvider.ts";
import { isTerminalRunStatus } from "./ThreadManagementService.ts";
import {
  changeRequestsClosedBy,
  isChangeRequestCloseCommand,
} from "../sourceControl/sourceControlDefinitions.ts";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  combinePullRequestWatchWakes,
  evaluatePullRequestWatch,
  pullRequestWatchEndMessage,
  pullRequestWatchMessage,
  PULL_REQUEST_WATCH_NO_CHECKS_MS,
} from "./pullRequestWatch.ts";

/**
 * Minutes between passes. Checks take minutes, so a faster pass mostly spends the host's rate
 * limit, which every machine on the same account shares.
 */
const SWEEP_MINUTES = 2;
const PUSH_GRACE_MS = 30_000;
/** Reads in a row that failed for a reason other than a rate limit before the watch ends. */
const READ_FAILURE_LIMIT = 8;
const CURSOR_FAILURE_LIMIT = 3;
/**
 * Without a host fingerprint, a pull request with nothing in flight is read again only when its
 * sync snapshot moves, or after this long, for news the snapshot cannot show, such as a bot
 * editing its review.
 */
const QUIET_REREAD_MS = 10 * 60_000;
/**
 * With a host fingerprint, how long until the activity is read again anyway: the fingerprint
 * does not see edits to comments inside review threads.
 */
const FINGERPRINT_REREAD_MS = 30 * 60_000;

const isProviderError = Schema.is(PullRequestProviderError);

const providerFailureReason = (cause: Cause.Cause<PullRequestService.PullRequestError>) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => null,
    onSome: (error) =>
      error._tag === "PullRequestOperationError" && isProviderError(error.cause)
        ? error.cause.reason
        : null,
  });

const logFailure =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...fields, cause });

interface WatchTarget {
  readonly thread: ProjectionStore.ProjectionThreadPullRequests;
  readonly link: ThreadPullRequestLink;
  readonly watch: ThreadPullRequestWatch;
}

/** Every thread of one project that watches one pull request, read once per pass. */
interface WatchGroup {
  readonly key: string;
  readonly targets: ReadonlyArray<WatchTarget>;
  /** What sync last saw of the pull request, to skip a read when nothing moved. */
  readonly fingerprint: string;
}

interface PendingRemarks {
  readonly failures: number;
  readonly startedAt: number;
  readonly fingerprint: string;
  readonly next: ProviderRemarkCursor;
  readonly seen: Set<string>;
  readonly comments: Map<string, PullRequestComment>;
  readonly reviewThreads: ProviderChangeRequestActivity["reviewThreads"];
}

/** The last successful read of a pull request, kept in memory: a restart reads each once. */
interface LastRead {
  readonly pending?: PendingRemarks;
  readonly deferredThrough?: number;
  /** When the activity was last read. */
  readonly at: number;
  readonly detailAt: number;
  /** The sync snapshot this read saw. */
  readonly fingerprint: string;
  /** A check was still running or mergeability unknown, so the detail can move unannounced. */
  readonly inFlight: boolean;
  /** The last activity read listed every remark; an incomplete one is read again. */
  readonly remarksComplete: boolean;
  /** The watches this read evaluated; a watch started since takes its first look next pass. */
  readonly watches: ReadonlySet<string>;
  /** The host fingerprint parts these reads answer, when the host gives one. */
  readonly status: string | null;
  readonly remarks: string | null;
}

/** Which reads a pass makes for one pull request. */
interface ReadPlan {
  readonly detail: boolean;
  readonly activity: boolean;
}

interface Wake {
  readonly text: string;
  readonly notification: OrchestrationV2Notification;
  readonly includesRemarks?: boolean;
  readonly remarksOnly?: PullRequestWakeSection;
}

/** A wake a pass holds back so each thread gets one for everything the pass found. */
interface HeldWake {
  readonly groupKey: string;
  readonly target: WatchTarget;
  readonly next: ThreadPullRequestWatch | null;
  readonly endedWatch?: ThreadPullRequestWatch;
  readonly wake: Wake;
  readonly reason?: WatchEndReason;
}

const watchKey = ({ thread, watch }: WatchTarget) =>
  `${thread.id} ${watch.startedAt} ${watch.requestedAt ?? ""}`;

/**
 * Why a watch ended. `stopped` is anything outside this reactor: the agent unwatched, the user
 * pressed Stop, or the thread was archived or deleted between passes.
 */
type WatchEndReason =
  | "merged"
  | "closed"
  | "unreadable"
  | "comment-limit"
  | "settled"
  | "subagent"
  | "stopped";

/**
 * What one watch did while this server ran, logged once when it ends so we can see how long
 * watches stay quiet. Kept in memory: a watch older than the server process only has partial
 * numbers, and one that ends while the server is down, or starts and ends between two passes,
 * is not logged.
 */
interface WatchLife {
  readonly threadId: string;
  readonly pullRequest: string;
  readonly startedAt: number;
  /** The head commit the last successful read saw. */
  readonly headSha: string | null;
  /** When a pass last saw the head commit move, or the start. */
  readonly pushedAt: number;
  /** Longest time between pushes, not counting the time since the last one. */
  readonly longestQuietMs: number;
  readonly wakes: number;
  readonly reads: number;
}

const lifeKey = ({ thread, link, watch }: WatchTarget) =>
  `${thread.id} ${threadPullRequestKeyOf(link)} ${watch.startedAt}`;

const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

const snapshotFingerprint = ({ link }: WatchTarget) => {
  const snapshot = link.snapshot;
  return snapshot === null
    ? ""
    : [
        snapshot.state,
        snapshot.updatedAt,
        snapshot.checksState,
        snapshot.mergeability,
        snapshot.reviewDecision,
        snapshot.isDraft,
      ].join(" ");
};

/**
 * With a host fingerprint, the detail (1 point on GitHub) is read when anything moved or a check
 * is still running, since check counts by state cannot tell which check finished, and the
 * activity (15 points) only when the remarks moved. Without one, both are read whenever the sync
 * snapshot moved or something is in flight.
 */
function planRead(
  group: WatchGroup,
  last: LastRead | undefined,
  fingerprint: ProviderChangeRequestWatchFingerprint | null,
  now: number,
): ReadPlan {
  // A watch takes its first look with everything.
  if (last === undefined || group.targets.some((target) => !last.watches.has(watchKey(target)))) {
    return { detail: true, activity: true };
  }
  // Nothing on the host changes when the no-checks deadline passes, or when a push to another
  // branch clears a watch's answer, so either alone prompts a read.
  const checksDue = group.targets.some(
    ({ watch }) =>
      watch.checksPending === undefined ||
      (watch.checksAwaitedSince != null &&
        now - Date.parse(watch.checksAwaitedSince) >= PULL_REQUEST_WATCH_NO_CHECKS_MS),
  );
  if (fingerprint === null) {
    const read =
      last.inFlight ||
      !last.remarksComplete ||
      last.fingerprint !== group.fingerprint ||
      now - last.at >= QUIET_REREAD_MS;
    return { detail: read || checksDue, activity: read };
  }
  const activity =
    last.remarks !== fingerprint.remarks ||
    !last.remarksComplete ||
    now - last.at >= FINGERPRINT_REREAD_MS;
  return {
    detail:
      activity ||
      checksDue ||
      last.status !== fingerprint.status ||
      (fingerprint.checksTruncated === true &&
        now - last.detailAt >= QUIET_REREAD_MS &&
        group.targets.some(({ watch }) => watch.failedAttemptIds !== undefined)) ||
      last.inFlight,
    activity,
  };
}

const watchesEqual = Schema.toEquivalence(ThreadPullRequestWatch);

/**
 * Wakes a thread's agent when a pull request it watches (`watch_pull_request`) needs a look:
 * checks finished on the head commit, someone else commented, or the branch started to
 * conflict. A pass every two minutes looks at each watched pull request once for all the threads
 * of a project that watch it. Where the host has a fingerprint, one batched read of those tells
 * the pass which pull requests moved, and only those are read; elsewhere a pull request is read
 * unless its sync snapshot has not moved while nothing is in flight.
 * Settling or archiving ends watches; a merged or closed pull request ends its watch. Each
 * ended watch is logged once with why it ended and how long it went without a push.
 */
export class PullRequestWatchReactor extends Context.Service<
  PullRequestWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** One pass over every watched pull request. */
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/PullRequestWatchReactor") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const crypto = yield* SecureRandom.SecureRandom;
  const bootedAt = yield* Clock.currentTimeMillis;
  const lives = new Map<string, WatchLife>();

  const lifeOf = (target: WatchTarget): WatchLife => {
    const existing = lives.get(lifeKey(target));
    if (existing !== undefined) return existing;
    const startedAt = Date.parse(target.watch.startedAt);
    const life: WatchLife = {
      threadId: target.thread.id,
      pullRequest: threadPullRequestKeyOf(target.link),
      startedAt,
      headSha: target.watch.headSha,
      pushedAt: startedAt,
      longestQuietMs: 0,
      wakes: 0,
      reads: 0,
    };
    lives.set(lifeKey(target), life);
    return life;
  };
  const woke = (target: WatchTarget) =>
    Effect.sync(() => {
      const life = lifeOf(target);
      lives.set(lifeKey(target), { ...life, wakes: life.wakes + 1 });
    });

  const reportEnd = (key: string, life: WatchLife, reason: WatchEndReason) =>
    Effect.gen(function* () {
      lives.delete(key);
      const now = yield* Clock.currentTimeMillis;
      const quietMs = now - life.pushedAt;
      yield* Effect.logInfo("pull request watch ended", {
        threadId: life.threadId,
        pullRequest: life.pullRequest,
        reason,
        minutes: minutes(now - life.startedAt),
        quietMinutes: minutes(quietMs),
        longestQuietMinutes: minutes(Math.max(life.longestQuietMs, quietMs)),
        wakes: life.wakes,
        reads: life.reads,
        partial: life.startedAt < bootedAt,
      });
    });
  const ended = (target: WatchTarget, reason: WatchEndReason) =>
    Effect.suspend(() => reportEnd(lifeKey(target), lifeOf(target), reason));

  // Each registration gets its own failure budget even when several watches share host reads.
  const readFailures = new Map<string, Map<string, number>>();
  const lastReads = new Map<string, LastRead>();
  const passes = yield* Semaphore.make(1);
  let held: Array<HeldWake> = [];
  const { byThread: agentEnds } = yield* AgentPullRequestEnds.AgentPullRequestEnds;
  const agentEndsOf = (target: WatchTarget) =>
    [...(agentEnds.get(target.thread.id)?.values() ?? [])].filter((end) => {
      // A number alone is ambiguous if this thread tracks multiple repositories.
      const candidates = visibleThreadPullRequests(threadPullRequestsOf(target.thread)).filter(
        (link) => link.watch !== undefined && AgentPullRequestEnds.endsPullRequest(end, link),
      );
      return candidates.length === 1 && candidates[0] === target.link;
    });

  // Host-level identity, with the repository as linked, the way pull request sync reads it.
  const threadTails = new Map<
    string,
    {
      readonly fetchedAt: number;
      readonly visibleThrough: number;
      readonly tails: ReadonlyMap<
        string,
        { readonly count: number; readonly comments: ReadonlyArray<PullRequestComment> }
      >;
    }
  >();

  const identityOf = (link: ThreadPullRequestLink) => ({
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
  });

  /**
   * Records what a pass saw, and wakes the agent with it. The orchestrator applies this only
   * while the same watch is on, so a stop or restart that lands during the host read wins.
   */
  const record = (
    target: WatchTarget,
    next: ThreadPullRequestWatch | null,
    wake?: Wake,
    endedWatch?: ThreadPullRequestWatch,
  ) =>
    Effect.gen(function* () {
      const uuid = yield* crypto.uuidV4();
      yield* engine.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`server:pr-watch:${target.thread.id}:${uuid}`),
        threadId: target.thread.id,
        ...identityOf(target.link),
        startedAt: target.watch.startedAt,
        expectedWatch: target.watch,
        expectedProjectId: target.thread.projectId,
        watch: next,
        ...(endedWatch && { endedWatch }),
        ...(wake === undefined
          ? {}
          : { wake: { ...wake, messageId: MessageId.make(`message:pr-watch:${uuid}`) } }),
      });
    });

  // A watch that cannot read its pull request ends with a wake saying so, rather than showing
  // "Watching" while it learns nothing.
  const giveUp = (target: WatchTarget) =>
    record(target, null, {
      text: `Test Rig stopped watching pull request #${target.link.number} (${target.link.url}) because it failed to read it from the host ${READ_FAILURE_LIMIT} times in a row. Check it yourself, and call watch_pull_request to watch it again.`,
      notification: {
        source: { kind: "monitor" },
        outcome: "failed",
        summary: `#${target.link.number}: stopped watching, could not read it`,
      },
    }).pipe(
      Effect.tap(() => woke(target)),
      Effect.catch(() => record(target, null)),
      Effect.tap(() => ended(target, "unreadable")),
    );

  const readRemarks = Effect.fn("PullRequestWatchReactor.readRemarks")(
    function* (
      key: string,
      reference: PullRequestRef,
      comments: ReadonlyArray<PullRequestComment>,
      reviewThreads: ProviderChangeRequestActivity["reviewThreads"],
      now: number,
      rereadMs: number,
    ) {
      // Some reads already include inline replies in the flat comments. Keep each id once.
      const byId = new Map(comments.map((comment) => [comment.id, comment]));
      for (const thread of reviewThreads) {
        if (!thread.nextCommentsCursor && thread.comments.length < (thread.commentCount ?? 0))
          return null;
        for (const comment of thread.comments) {
          byId.set(comment.id, {
            ...comment,
            kind: "review-comment",
            path: thread.path,
            reviewState: null,
          });
        }
      }
      const remarks = [...byId.values()];
      const visibleThrough = remarks.reduce(
        (latest, comment) => Math.max(latest, Date.parse(comment.editedAt ?? comment.createdAt)),
        0,
      );
      const paginated = reviewThreads.filter((thread) => thread.nextCommentsCursor != null);
      const cached = threadTails.get(key);
      // All tails share one watermark, so newer visible remarks or a changed thread must
      // refresh the entire group before any remarks can advance it.
      const reuse =
        cached !== undefined &&
        now - cached.fetchedAt < rereadMs &&
        cached.visibleThrough === visibleThrough &&
        cached.tails.size === paginated.length &&
        paginated.every(
          (thread) => cached.tails.get(thread.id)?.count === (thread.commentCount ?? 0),
        );
      const tails = new Map<
        string,
        { count: number; comments: ReadonlyArray<PullRequestComment> }
      >();
      for (const thread of paginated) {
        let cursor = thread.nextCommentsCursor ?? null;
        const count = thread.commentCount ?? 0;
        let tail = reuse ? cached.tails.get(thread.id) : undefined;
        if (tail === undefined) {
          const comments = new Map<string, PullRequestComment>();
          const cursors = new Set<string>();
          let hidden = 0;
          while (cursor !== null) {
            if (cursors.has(cursor)) return null;
            cursors.add(cursor);
            const page: PullRequestThreadCommentsResult = yield* pullRequests.threadComments(
              {
                ...reference,
                threadId: thread.id,
                cursor,
              },
              "conversation",
            );
            for (const comment of page.comments) {
              comments.set(comment.id, {
                ...comment,
                kind: "review-comment",
                path: thread.path,
                reviewState: null,
              });
            }
            hidden += page.hiddenCount ?? 0;
            cursor = page.nextCursor;
          }
          const ids = new Set(thread.comments.map((comment) => comment.id));
          for (const id of comments.keys()) ids.add(id);
          if (ids.size + hidden < count) return null;
          tail = { count, comments: [...comments.values()] };
        }
        tails.set(thread.id, tail);
        remarks.push(...tail.comments);
      }
      threadTails.set(key, {
        fetchedAt: reuse ? cached.fetchedAt : now,
        visibleThrough,
        tails,
      });
      return remarks.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    },
    (effect, key) =>
      effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            // A retry must refresh every tail before advancing the shared remark watermark.
            if (Exit.isFailure(exit) || exit.value === null) threadTails.delete(key);
          }),
        ),
      ),
  );

  const hold = (wake: HeldWake) => Effect.sync(() => void held.push(wake));

  const sendOne = (item: HeldWake) =>
    record(item.target, item.next, item.wake, item.endedWatch).pipe(
      Effect.tap(() => woke(item.target)),
      Effect.tap(() => (item.reason === undefined ? Effect.void : ended(item.target, item.reason))),
      Effect.catchCause((cause) => {
        lastReads.delete(item.groupKey);
        return logFailure("pull request watch update failed", {
          threadId: item.target.thread.id,
          pullRequest: item.groupKey,
        })(cause);
      }),
    );

  const sendTogether = Effect.fn("PullRequestWatchReactor.sendTogether")(function* (
    items: readonly [HeldWake, ...ReadonlyArray<HeldWake>],
  ) {
    const [first, ...rest] = items;
    const uuid = yield* crypto.uuidV4();
    yield* engine.dispatch({
      type: "thread.pull-request-watch.sync",
      commandId: CommandId.make(`server:pr-watch:${first.target.thread.id}:${uuid}`),
      threadId: first.target.thread.id,
      ...identityOf(first.target.link),
      startedAt: first.target.watch.startedAt,
      watch: first.next,
      expectedProjectId: first.target.thread.projectId,
      expectedWatch: first.target.watch,
      ...(first.endedWatch === undefined ? {} : { endedWatch: first.endedWatch }),
      others: rest.map((item) => ({
        ...identityOf(item.target.link),
        startedAt: item.target.watch.startedAt,
        watch: item.next,
        expectedWatch: item.target.watch,
        ...(item.endedWatch === undefined ? {} : { endedWatch: item.endedWatch }),
        ...(item.wake.includesRemarks === true ? { includesRemarks: true } : {}),
        ...(item.wake.remarksOnly && { remarksOnly: item.wake.remarksOnly }),
      })),
      wake: {
        ...combinePullRequestWatchWakes([first.wake, ...rest.map((item) => item.wake)]),
        ...(first.wake.includesRemarks === true ? { includesRemarks: true } : {}),
        ...(first.wake.remarksOnly && { remarksOnly: first.wake.remarksOnly }),
        sections: items.map(({ wake }) => ({
          text: wake.text,
          outcome: wake.notification.outcome,
          summary: wake.notification.summary,
        })),
        messageId: MessageId.make(`message:pr-watch:${uuid}`),
      },
    });
    yield* Effect.forEach(
      items,
      (item) =>
        woke(item.target).pipe(
          Effect.andThen(item.reason === undefined ? Effect.void : ended(item.target, item.reason)),
        ),
      { discard: true },
    );
  });

  const sendHeld = Effect.suspend(() => {
    const byThread = new Map<string, Array<HeldWake>>();
    for (const item of held) {
      byThread.set(item.target.thread.id, [...(byThread.get(item.target.thread.id) ?? []), item]);
    }
    held = [];
    return Effect.forEach(
      byThread.values(),
      ([first, ...rest]) =>
        rest.length === 0
          ? sendOne(first!)
          : // A watch that ended or moved during the pass fails the whole command; each then
            // goes on its own, as the orchestrator decides for it alone.
            sendTogether([first!, ...rest]).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                () => Effect.forEach([first!, ...rest], sendOne, { discard: true }),
              ),
            ),
      { discard: true },
    );
  });

  const finished = (
    groupKey: string,
    target: WatchTarget,
    detail: Pick<PullRequestDetail, "state" | "baseBranch" | "mergeCommitSha" | "mergedBy">,
  ) => {
    const reason = detail.state === "merged" ? "merged" : "closed";
    const agentCommands = agentEndsOf(target).filter(
      (end) => end.state === undefined || end.state === reason,
    );
    // The agent needs no wake for a merge or close it made itself. Anything ending later, as a
    // `--auto` merge does, is news.
    const endedByAgent = agentCommands.some(({ succeeded }) => succeeded);
    // A running command can still fail because someone else ended it first. Its end reads again.
    if (!endedByAgent && agentCommands.length > 0) return Effect.void;
    return endedByAgent
      ? record(target, null).pipe(Effect.tap(() => ended(target, reason)))
      : hold({
          groupKey,
          target,
          next: null,
          wake: pullRequestWatchEndMessage({
            number: target.link.number,
            url: target.link.url,
            detail,
          }),
          reason,
        });
  };

  /**
   * Runs one thread's step for each thread in a group, so one refusal does not skip the rest.
   * Succeeds with whether every step landed.
   */
  const eachTarget = <E>(
    group: WatchGroup,
    step: (target: WatchTarget) => Effect.Effect<void, E>,
  ) =>
    Effect.forEach(group.targets, (target) =>
      step(target).pipe(
        Effect.as(true),
        Effect.catchCause((cause) => {
          // A thread that did not get its update must not wait for the quiet reread.
          lastReads.delete(group.key);
          return logFailure("pull request watch update failed", {
            threadId: target.thread.id,
            pullRequest: group.key,
          })(cause).pipe(Effect.as(false));
        }),
      ),
    ).pipe(Effect.map((landed) => landed.every(Boolean)));

  // A merged PR's watch holds its thread from settling, so it must not wait out the host.
  const endMergedSnapshots = (group: WatchGroup) => {
    const merged = group.targets.filter((target) => target.link.snapshot?.state === "merged");
    return eachTarget({ ...group, targets: merged }, (target) =>
      target.link.snapshot ? finished(group.key, target, target.link.snapshot) : Effect.void,
    ).pipe(
      Effect.as({ ...group, targets: group.targets.filter((target) => !merged.includes(target)) }),
    );
  };

  const referenceOf = (group: WatchGroup) => {
    const first = group.targets[0]!;
    return { projectId: first.thread.projectId, ...identityOf(first.link) };
  };

  /**
   * The host fingerprint of a watched pull request, read for every group at once so they share
   * one batched request. Null, for a host without one or one that gave no answer, keeps the
   * sync-snapshot gating; "paused" skips the pass while the host is rate limited, since every
   * read would be refused.
   */
  const fingerprintOf = (group: WatchGroup) =>
    pullRequests.watchFingerprint(referenceOf(group)).pipe(
      Effect.catchCause(
        (cause): Effect.Effect<ProviderChangeRequestWatchFingerprint | null | "paused"> =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : providerFailureReason(cause) === "rate-limited"
              ? Effect.succeed("paused")
              : // The snapshot-gated reads report a host that cannot be read, and count toward
                // giving up.
                Effect.logDebug("pull request watch fingerprint failed", {
                  pullRequest: group.key,
                  cause,
                }).pipe(Effect.as(null)),
      ),
    );

  const readGroup = Effect.fn("PullRequestWatchReactor.readGroup")(function* (
    group: WatchGroup,
    fingerprint: ProviderChangeRequestWatchFingerprint | null,
    signalled = false,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const last = lastReads.get(group.key);
    // A subscription hint still matters when the host supplied no usable fingerprint.
    const plan =
      signalled && fingerprint === null
        ? { detail: true, activity: true }
        : planRead(group, last, fingerprint, now);
    if (!plan.detail) return;
    const newWatch =
      last === undefined || group.targets.some((target) => !last.watches.has(watchKey(target)));
    let pending = newWatch ? undefined : last.pending;
    const restart = last?.remarksComplete === false && !pending;
    if (newWatch || restart || (fingerprint !== null && last.remarks !== fingerprint.remarks)) {
      // A new watch or changed host remarks needs a fresh view of every tail.
      threadTails.delete(group.key);
    }
    const reference = referenceOf(group);
    // The reads are recorded against this fingerprint, so a cached answer older than it must not
    // stand in for them. Clients are not told: this only drops this pull request's cached reads.
    if (
      fingerprint !== null ||
      restart ||
      group.targets.some(
        (target) =>
          target.watch.checksResetId !== undefined || target.link.snapshot?.state === "merged",
      )
    )
      yield* pullRequests.invalidate({ reference });
    const [detailRead, activityRead] = yield* Effect.all(
      [
        Effect.exit(pullRequests.detail({ ...reference, allowStale: false })),
        Effect.exit(
          plan.activity &&
            !group.targets.every((target) => target.link.snapshot?.state === "merged")
            ? pullRequests.watchActivity(reference, pending?.next).pipe(Effect.asSome)
            : Effect.succeedNone,
        ),
      ],
      { concurrency: 2 },
    );
    if (Exit.isFailure(detailRead)) {
      if (Cause.hasInterruptsOnly(detailRead.cause))
        return yield* Effect.failCause(detailRead.cause);
      if (!pending) lastReads.delete(group.key);
      const unended = yield* endMergedSnapshots(group);
      if (unended.targets.length === 0) {
        readFailures.delete(group.key);
        return;
      }
      const reason = providerFailureReason(detailRead.cause);
      if (reason === "rate-limited") return;
      // Transport and host failures can outlast the failure limit; keep the watch for recovery.
      if (reason === "failed") {
        readFailures.delete(group.key);
        return yield* Effect.failCause(detailRead.cause);
      }
      const previous = readFailures.get(group.key);
      const failures = new Map<string, number>();
      const exhausted = unended.targets.filter((target) => {
        const key = watchKey(target);
        const failed = (previous?.get(key) ?? 0) + 1;
        failures.set(key, failed);
        return failed >= READ_FAILURE_LIMIT;
      });
      readFailures.set(group.key, failures);
      if (exhausted.length > 0) yield* eachTarget({ ...group, targets: exhausted }, giveUp);
      return yield* Effect.failCause(detailRead.cause);
    }
    readFailures.delete(group.key);
    const detail = detailRead.value;
    if (Exit.isFailure(activityRead) && Cause.hasInterruptsOnly(activityRead.cause))
      return yield* Effect.failCause(activityRead.cause);
    // A host may still serve the previous head shortly after a push. Do not advance
    // its comment watermark or record its check results during that window.
    const targets = group.targets.filter(
      ({ watch }) =>
        !watch.pushedAt ||
        !watch.headSha ||
        (detail.headSha && watch.headSha !== detail.headSha) ||
        now - Date.parse(watch.pushedAt) >= PUSH_GRACE_MS,
    );
    if (targets.length === 0) {
      lastReads.delete(group.key);
      return;
    }
    const ready = { ...group, targets };
    for (const target of targets) {
      const life = lifeOf(target);
      const headSha = detail.headSha ?? life.headSha;
      // The first read only learns the head, so it is not a push.
      const pushed = life.headSha !== null && headSha !== life.headSha;
      lives.set(lifeKey(target), {
        ...life,
        headSha,
        reads: life.reads + 1,
        ...(pushed
          ? { pushedAt: now, longestQuietMs: Math.max(life.longestQuietMs, now - life.pushedAt) }
          : {}),
      });
    }
    if (detail.state !== "open") {
      lastReads.delete(group.key);
      return yield* eachTarget(ready, (target) => finished(group.key, target, detail));
    }

    // A failed comments read leaves remarks incomplete, so the next pass reads them again;
    // checks, head and conflicts from the detail still reach the evaluator.
    const readFailed = (cause: Cause.Cause<PullRequestService.PullRequestError>) => {
      threadTails.delete(group.key);
      if (providerFailureReason(cause) === "rate-limited") return Effect.void;
      if (pending) {
        const failures = pending.failures + 1;
        pending = failures >= CURSOR_FAILURE_LIMIT ? undefined : { ...pending, failures };
      }
      return logFailure("pull request watch activity read failed", { pullRequest: group.key })(
        cause,
      );
    };
    if (Exit.isFailure(activityRead)) yield* readFailed(activityRead.cause);
    const page = Exit.isSuccess(activityRead)
      ? Option.getOrUndefined(activityRead.value)
      : undefined;
    let remarks: ReadonlyArray<PullRequestComment> | null = null;
    let reread = false;
    let deferredThrough = last?.deferredThrough;
    // Only top-level remarks have continuation cursors. Missing threads require a fresh read.
    if (page && (!page.commentsTruncated || page.reviewThreadsTruncated === false)) {
      const next = page.nextRemarks;
      const stamp = fingerprint?.remarks ?? group.fingerprint;
      if (next && !pending) {
        pending = {
          // Without a host date, only timestamps already seen before this scan are safe.
          startedAt: Math.max(page.remarksReadAt ?? 0, deferredThrough ?? 0),
          failures: 0,
          fingerprint: stamp,
          next,
          seen: new Set(),
          comments: new Map(),
          reviewThreads: page.reviewThreads,
        };
      }
      // A cycle invalidates the scan. A fresh prefix can give us a usable cursor again.
      const cursor = [next?.commentsAfter, next?.reviewsAfter].join("\n");
      if (next && pending?.seen.has(cursor)) {
        pending = undefined;
      } else if (pending) {
        const since = Math.min(
          ...group.targets.map(({ watch }) => Date.parse(watch.remarksThrough)),
        );
        for (const comment of page.comments) {
          if (Date.parse(comment.editedAt ?? comment.createdAt) >= since) {
            pending.comments.set(comment.id, comment);
          }
        }
        if (next) {
          pending.seen.add(cursor);
          pending = { ...pending, next, failures: 0 };
        }
      }
      if (!next) {
        const result = yield* Effect.exit(
          readRemarks(
            group.key,
            reference,
            pending ? [...pending.comments.values()] : page.comments,
            pending?.reviewThreads ?? page.reviewThreads,
            now,
            fingerprint === null ? QUIET_REREAD_MS : FINGERPRINT_REREAD_MS,
          ),
        );
        if (Exit.isFailure(result)) yield* readFailed(result.cause);
        else if (result.value === null) pending = undefined;
        else remarks = result.value;
        if (pending && remarks) {
          // A newer tail must not advance past an edit to a page read in an earlier sweep.
          const { startedAt } = pending;
          const snapshot = remarks.filter((comment) => {
            const at = Date.parse(comment.editedAt ?? comment.createdAt);
            if (at <= startedAt) return true;
            deferredThrough = Math.max(deferredThrough ?? 0, at);
            return false;
          });
          reread = snapshot.length !== remarks.length || pending.fingerprint !== stamp;
          remarks = snapshot;
          pending = undefined;
        }
      }
    }
    lastReads.set(group.key, {
      ...(pending && { pending }),
      ...(deferredThrough !== undefined && { deferredThrough }),
      detailAt: now,
      at:
        plan.activity || last === undefined
          ? (threadTails.get(group.key)?.fetchedAt ?? now)
          : last.at,
      fingerprint: group.fingerprint,
      inFlight:
        detail.mergeability === "unknown" ||
        detail.mergeReadiness?.status === "unknown" ||
        detail.checks.some(
          (check) =>
            check.status === "pending" ||
            (check.status === "action-required" && !check.placeholder),
        ),
      // Comments a partial read could not see are read again next pass.
      remarksComplete: plan.activity
        ? remarks !== null && !reread
        : (last?.remarksComplete ?? false),
      watches: new Set(targets.map(watchKey)),
      status: fingerprint?.status ?? null,
      remarks: fingerprint?.remarks ?? null,
    });
    yield* eachTarget(ready, (target) => {
      const report = evaluatePullRequestWatch(target.watch, detail, remarks, now);
      if (report.changes.length > 0) {
        const input = {
          number: target.link.number,
          url: target.link.url,
          baseBranch: detail.baseBranch,
          headSha: report.next.headSha,
          report,
        };
        const remarks = report.changes.filter((change) => change.kind === "remarks");
        const mixed = remarks.length > 0 && remarks.length < report.changes.length;
        const comments = mixed
          ? pullRequestWatchMessage({
              ...input,
              headSha: null,
              report: { ...report, changes: remarks },
            })
          : undefined;
        const wake = {
          ...pullRequestWatchMessage(input),
          includesRemarks: remarks.length > 0,
          ...(comments && {
            remarksOnly: {
              text: comments.text,
              outcome: comments.notification.outcome,
              summary: comments.notification.summary,
            },
          }),
        };
        // An ending watch keeps what this pass saw, so watching again starts from it.
        return hold(
          report.exhausted
            ? {
                groupKey: group.key,
                target,
                next: null,
                endedWatch: report.next,
                wake,
                reason: "comment-limit",
              }
            : { groupKey: group.key, target, next: report.next, wake },
        );
      }
      return watchesEqual(report.next, target.watch) ? Effect.void : record(target, report.next);
    });
  });

  const pullRequestOf = (group: WatchGroup) => threadPullRequestKeyOf(group.targets[0]!.link);

  type Trigger = "sweep" | "lifecycle" | { readonly pullRequest: string };
  const pass = (
    trigger: Trigger,
    follow?: (groups: ReadonlyArray<WatchGroup>) => Effect.Effect<void>,
  ) =>
    passes
      .withPermit(
        Effect.gen(function* () {
          held = [];
          if (!(yield* settings.getSettings).sourceControlProviders.github) return;
          const threads = yield* projections.getThreadsWithPullRequests(undefined, {
            watchedOnly: true,
          });
          const targets = threads.flatMap((thread) =>
            visibleThreadPullRequests(threadPullRequestsOf(thread)).flatMap((link) =>
              link.watch === undefined ? [] : [{ thread, link, watch: link.watch }],
            ),
          );
          // A watch seen last pass and gone now was ended outside this reactor.
          const present = new Set(targets.map(lifeKey));
          yield* Effect.forEach(
            [...lives].filter(([key]) => !present.has(key)),
            ([key, life]) => reportEnd(key, life, "stopped"),
            { discard: true },
          );
          for (const target of targets) lifeOf(target);
          const byPullRequest = new Map<string, Array<WatchTarget>>();
          const ending: Array<readonly [WatchTarget, WatchEndReason]> = [];
          for (const target of targets) {
            const reason =
              target.thread.settledOverride === "settled" || target.thread.settledAt !== null
                ? "settled"
                : target.thread.lineage.relationshipToParent === "subagent"
                  ? "subagent"
                  : undefined;
            if (reason !== undefined) {
              ending.push([target, reason]);
              continue;
            }
            // Grouped per project too: each project reads through its own checkout, so one that cannot
            // read the pull request must not end another project's watches.
            const key = `${target.thread.projectId} ${threadPullRequestKeyOf(target.link)}`;
            byPullRequest.set(key, [...(byPullRequest.get(key) ?? []), target]);
          }
          const groups = [...byPullRequest].map(([key, members]): WatchGroup => ({
            key,
            targets: members,
            fingerprint: [...new Set(members.map(snapshotFingerprint))].toSorted().join("\n"),
          }));
          for (const cache of [readFailures, lastReads, threadTails]) {
            for (const key of cache.keys()) if (!byPullRequest.has(key)) cache.delete(key);
          }
          yield* Effect.forEach(
            ending,
            ([target, reason]) =>
              record(target, null).pipe(
                Effect.tap(() => ended(target, reason)),
                Effect.catchCause(
                  logFailure("pull request watch stop failed", {
                    threadId: target.thread.id,
                    pullRequest: threadPullRequestKeyOf(target.link),
                  }),
                ),
              ),
            { discard: true },
          );
          // Resolve subscriptions independently of host reads. A refusal never delays polling.
          if (follow) yield* follow(groups);
          const selected =
            trigger === "sweep"
              ? groups
              : groups.filter((group) =>
                  trigger === "lifecycle"
                    ? group.targets.some(
                        (target) =>
                          target.watch.checksResetId !== undefined ||
                          !lastReads.get(group.key)?.watches.has(watchKey(target)),
                      )
                    : pullRequestOf(group) === trigger.pullRequest,
                );
          const reads = yield* Semaphore.make(4);
          yield* Effect.forEach(
            selected,
            (group) =>
              (trigger === "sweep"
                ? Effect.void
                : pullRequests.invalidate({ reference: referenceOf(group) })
              ).pipe(
                Effect.andThen(fingerprintOf(group)),
                Effect.tap((fingerprint) => {
                  const last = lastReads.get(group.key);
                  return typeof trigger === "object" &&
                    fingerprint !== null &&
                    fingerprint !== "paused" &&
                    (last === undefined ||
                      last.status !== fingerprint.status ||
                      last.remarks !== fingerprint.remarks)
                    ? pullRequests.invalidate(
                        { reference: referenceOf(group) },
                        { notifyReaders: true },
                      )
                    : Effect.void;
                }),
                Effect.flatMap((fingerprint) =>
                  fingerprint === "paused"
                    ? endMergedSnapshots(group).pipe(Effect.asVoid)
                    : reads.withPermit(
                        readGroup(group, fingerprint, typeof trigger === "object").pipe(
                          Effect.catchCause(
                            logFailure("pull request watch check failed", {
                              pullRequest: group.key,
                            }),
                          ),
                        ),
                      ),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          );
          yield* sendHeld;
        }),
      )
      .pipe(
        Effect.catchCause(logFailure("pull request watch sweep failed", {})),
        Effect.withSpan("PullRequestWatchReactor.sweep"),
      );

  const sweep = pass("sweep");
  const readOnChange = (pullRequest: string) => pass({ pullRequest });

  // A full read, since an unchanged fingerprint or snapshot would otherwise skip the detail.
  const readThreadWatches = (threadId: ThreadId) =>
    projections.getThreadsWithPullRequests(threadId).pipe(
      Effect.flatMap((threads) =>
        Effect.forEach(
          threads.flatMap((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? [])
              .filter((link) => link.watch !== undefined)
              .map((link) => [thread.projectId, threadPullRequestKeyOf(link)] as const),
          ),
          ([projectId, pullRequest]) =>
            // After any pass in flight, which could record a read from before the merge.
            passes
              .withPermit(Effect.sync(() => lastReads.delete(`${projectId} ${pullRequest}`)))
              .pipe(Effect.andThen(readOnChange(pullRequest))),
          { discard: true },
        ),
      ),
      Effect.catchCause(logFailure("pull request watch read after a merge failed", { threadId })),
    );

  const start: PullRequestWatchReactor["Service"]["start"] = Effect.fn(
    "PullRequestWatchReactor.start",
  )(function* () {
    // Reading a thread's watches as its agent's merge or close ends lets them end at once.
    const agentReads = yield* FiberMap.make<string>();
    const finished = new Set<string>();
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        if (event.type === "run.updated") {
          // A run can stop before its command reports that it ended.
          const commands = agentEnds.get(event.threadId);
          if (commands === undefined || !isTerminalRunStatus(event.payload.status)) {
            return Effect.void;
          }
          for (const id of commands.keys()) if (!finished.has(id)) commands.delete(id);
          if (commands.size === 0) agentEnds.delete(event.threadId);
          return Effect.void;
        }
        if (event.type !== "turn-item.updated") return Effect.void;
        const item = event.payload;
        if (finished.has(item.id)) return Effect.void;
        const closes =
          item.type === "command_execution" && isChangeRequestCloseCommand(item.input)
            ? {
                named: changeRequestsClosedBy(item.input),
                // Some providers report a command that failed as completed.
                succeeded: item.status === "completed" && !commandIndicatesFailure(item),
              }
            : item.type === "dynamic_tool"
              ? AgentPullRequestEnds.endByTool(item)
              : undefined;
        if (closes === undefined) {
          // An update can reveal `auto` after an earlier one, without the input, counted it.
          const commands = agentEnds.get(event.threadId);
          if (commands?.delete(item.id) === true && commands.size === 0) {
            agentEnds.delete(event.threadId);
          }
          return Effect.void;
        }
        const commands = agentEnds.get(event.threadId) ?? new Map();
        agentEnds.set(event.threadId, commands);
        commands.set(item.id, closes);
        if (isOrchestrationV2WorkActive(item.status)) return Effect.void;
        finished.add(item.id);
        if (finished.size > 1024) finished.delete(finished.values().next().value!);
        const done = Effect.sync(() => {
          commands.delete(item.id);
          if (commands.size === 0 && agentEnds.get(event.threadId) === commands) {
            agentEnds.delete(event.threadId);
          }
        });
        return Effect.andThen(
          closes.succeeded ? Effect.void : done,
          FiberMap.run(
            agentReads,
            item.id,
          )(readThreadWatches(event.threadId).pipe(Effect.ensuring(done))),
        );
      }).pipe(Effect.catchCause(logFailure("pull request watch command stream failed", {}))),
    );
    // A GitHub subscription belongs to the account and PR, even across projects.
    const feeds = yield* FiberMap.make<string>();
    const registrations = new Map<ThreadId, Map<string, string>>();
    const registration = (project: string, watch: ThreadPullRequestWatch) =>
      [project, watch.startedAt, watch.requestedAt, watch.checksResetId].join("\n");
    const follow = Effect.fn("PullRequestWatchReactor.follow")(function* (
      groups: ReadonlyArray<WatchGroup>,
    ) {
      const wanted = new Map<string, { pullRequest: string; feed: ProviderWatchFeed }>();
      registrations.clear();
      for (const group of groups) {
        for (const { thread, watch } of group.targets) {
          const current = registrations.get(thread.id) ?? new Map<string, string>();
          current.set(pullRequestOf(group), registration(thread.projectId, watch));
          registrations.set(thread.id, current);
        }
      }
      yield* Effect.forEach(
        groups,
        (group) =>
          Effect.gen(function* () {
            const reference = referenceOf(group);
            if (reference.host !== "github.com") return;
            const feed = yield* pullRequests.watchFeed(reference);
            if (!feed) return;
            const pullRequest = pullRequestOf(group);
            wanted.set(`${pullRequest}\n${feed.account}`, { pullRequest, feed });
          }),
        { concurrency: 4, discard: true },
      );
      for (const [key] of feeds) {
        if (!wanted.has(key)) yield* FiberMap.remove(feeds, key);
      }
      for (const [key, { pullRequest, feed }] of wanted) {
        if (yield* FiberMap.has(feeds, key)) continue;
        yield* FiberMap.run(
          feeds,
          key,
        )(
          feed.changes.pipe(
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
            Stream.runForEach(() => readOnChange(pullRequest)),
            Effect.catchCause(logFailure("pull request watch event stream failed", {})),
          ),
        );
      }
    });
    // Refresh only when the set of watches changes or a push or retry clears an answer.
    const refresh = pass("lifecycle", follow);
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) => {
        switch (event.type) {
          case "thread.pull-request-synced": {
            const prior = registrations.get(event.threadId);
            const watched = visibleThreadPullRequests(threadPullRequestsOf(event.payload)).filter(
              (link) => link.watch !== undefined,
            );
            const changed =
              (prior?.size ?? 0) !== watched.length ||
              watched.some(
                (link) =>
                  prior?.get(threadPullRequestKeyOf(link)) !==
                  registration(event.payload.projectId, link.watch!),
              );
            return changed ? refresh : Effect.void;
          }
          case "thread.archived":
          case "thread.deleted":
          case "thread.settled":
            return registrations.has(event.threadId) ? refresh : Effect.void;
          case "thread.pull-request-link-updated": {
            const { watch } = event.payload;
            const prior = registrations.get(event.threadId);
            const key = threadPullRequestKeyOf(event.payload);
            if (watch === undefined) return prior?.has(key) ? refresh : Effect.void;
            if (watch.checksResetId !== undefined && watch.checksPending === undefined)
              return refresh;
            return Effect.void;
          }
          default:
            return Effect.void;
        }
      }).pipe(Effect.catchCause(logFailure("pull request watch lifecycle stream failed", {}))),
    );
    const changes = yield* settings.subscribeChanges;
    yield* forkParked(
      Stream.runForEach(
        changes.pipe(
          Stream.map((settings) => settings.sourceControlProviders.github),
          Stream.changes,
        ),
        (enabled) => (enabled ? pass("sweep", follow) : passes.withPermit(follow([]))),
      ),
    );
    yield* forkParked(
      pass("sweep", follow).pipe(
        Effect.repeat(Schedule.spaced(`${SWEEP_MINUTES} minutes`)),
        Effect.asVoid,
      ),
    );
  });

  return { start, sweep } satisfies PullRequestWatchReactor["Service"];
});

export const layer = Layer.effect(PullRequestWatchReactor, make).pipe(
  Layer.provide(AgentPullRequestEnds.layer),
);
