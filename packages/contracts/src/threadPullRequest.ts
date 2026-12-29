import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  PullRequestActor,
  PullRequestChecksState,
  PullRequestMergeability,
  PullRequestMergeReadiness,
  PullRequestReviewDecision,
  PullRequestState,
} from "./pullRequest.ts";

/**
 * Legacy single-PR link. Still emitted as the thread's derived current pull
 * request (see `@t3tools/shared/threadPullRequests`) so clients from before
 * `pullRequests` keep working independently of their release schedule.
 */
export const ThreadLinkedPullRequest = Schema.Struct({
  projectId: ProjectId,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
});
export type ThreadLinkedPullRequest = typeof ThreadLinkedPullRequest.Type;

/** Who created a thread ↔ pull request link. `stack-dismissed` is a tombstone
 * for a pull request the user unlinked, so the sync reactor does not
 * re-add it; clients hide it. */
export const ThreadPullRequestLinkSource = Schema.Literals([
  "manual",
  "branch",
  "created",
  "agent",
  "stack",
  "stack-dismissed",
]);
export type ThreadPullRequestLinkSource = typeof ThreadPullRequestLinkSource.Type;

/**
 * Host state persisted on a link by the sync reactor; null until first sync. The overview
 * fields are optional: a host whose cheap read lacks them leaves them out, and snapshots
 * written before they existed still decode.
 */
export const ThreadPullRequestSnapshot = Schema.Struct({
  state: PullRequestState,
  title: TrimmedNonEmptyString,
  headBranch: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  isDraft: Schema.Boolean,
  updatedAt: Schema.NullOr(IsoDateTime),
  syncedAt: IsoDateTime,
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  author: Schema.optional(Schema.NullOr(PullRequestActor)),
  additions: Schema.optional(NonNegativeInt),
  deletions: Schema.optional(NonNegativeInt),
  changedFiles: Schema.optional(NonNegativeInt),
  reviewDecision: Schema.optional(Schema.NullOr(PullRequestReviewDecision)),
  checksState: Schema.optional(Schema.NullOr(PullRequestChecksState)),
  mergeability: Schema.optional(PullRequestMergeability),
});
export type ThreadPullRequestSnapshot = typeof ThreadPullRequestSnapshot.Type;

export const ThreadPullRequestStackLayer = Schema.Struct({
  number: PositiveInt,
  headBranch: TrimmedNonEmptyString,
  state: PullRequestState,
});
export type ThreadPullRequestStackLayer = typeof ThreadPullRequestStackLayer.Type;

/** A host-native stack the pull request belongs to. Layers run bottom to top. */
export const ThreadPullRequestStack = Schema.Struct({
  kind: Schema.Literal("native"),
  id: TrimmedNonEmptyString,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
  base: TrimmedNonEmptyString,
  layers: Schema.Array(ThreadPullRequestStackLayer),
});
export type ThreadPullRequestStack = typeof ThreadPullRequestStack.Type;

/** Identity of a pull request as a thread link sees it: host-level, so the
 * same PR linked from two projects (or two environments) compares equal. */
export const ThreadPullRequestKey = Schema.Struct({
  host: TrimmedNonEmptyString,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
});
export type ThreadPullRequestKey = typeof ThreadPullRequestKey.Type;

/**
 * Present while the server watches the pull request for its thread. The server wakes the
 * thread's agent when checks finish on the head commit, someone else comments, or the branch
 * starts to conflict. The other fields record what the agent was last told, so each change is
 * reported once.
 */
export const ThreadPullRequestWatch = Schema.Struct({
  startedAt: IsoDateTime,
  /** When the agent last renewed this watch without resetting its history. */
  requestedAt: Schema.optionalKey(IsoDateTime),
  /** By default only pending checks hold the thread in Working. */
  until: Schema.optionalKey(Schema.Literal("merged")),
  /** Recorded by an explicit Stop, so the next turn can explain why monitoring ended. */
  stoppedAt: Schema.optionalKey(IsoDateTime),
  /** Head commit at the last pass; null where the host does not report one. */
  headSha: Schema.NullOr(TrimmedNonEmptyString),
  /** Failed checks on that commit the agent was told about; a rerun that fails again is news. */
  failedChecks: Schema.Array(TrimmedNonEmptyString),
  /** In failedChecks order. The same job can fail again between two reads. */
  failedAttemptIds: Schema.optionalKey(Schema.Array(Schema.NullOr(TrimmedNonEmptyString))),
  /** Last known running checks. A push or a CI retry clears this until the host answers. */
  checksPending: Schema.optionalKey(Schema.Boolean),
  /** Wait briefly for the host to catch up after a push before reporting on the old head. */
  pushedAt: Schema.optionalKey(IsoDateTime),
  /** The unique operation that invalidated the last read, used to reject stale in-flight updates. */
  checksResetId: Schema.optionalKey(TrimmedNonEmptyString),
  awaitingApproval: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  mergeQueueRemovalId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  /** The agent was told the required checks on that commit passed. */
  passed: Schema.Boolean,
  /** Names in the passing gate; absent from historical watch records. */
  passedChecks: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** Last observed host verdicts; absent on historical watches and unsupported hosts. */
  approvalDecision: Schema.optionalKey(Schema.NullOr(PullRequestReviewDecision)),
  mergeReadiness: Schema.optionalKey(PullRequestMergeReadiness),
  /** One completion notice is owed after an early pass or a failure while other jobs run. */
  owedChecks: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /** Remarks from others created or edited up to this host time were reported. */
  remarksThrough: IsoDateTime,
  /** Remarks active exactly at `remarksThrough` that were reported, so a late one still counts. */
  remarkIds: Schema.Array(TrimmedNonEmptyString),
  /** Failures can recur verbatim in edits to the same CodeRabbit walkthrough. */
  reportedPreMergeFailures: Schema.optionalKey(
    Schema.Struct({ remarkId: TrimmedNonEmptyString, digest: TrimmedNonEmptyString }),
  ),
  conflicting: Schema.Boolean,
  /** Comment-only wakes in a row. Watching stops at a limit, so bots cannot loop it. */
  wakes: NonNegativeInt,
  /** Seed a fresh watch from the first reliable read, retrying incomplete check data. */
  awaitingBaseline: Schema.optionalKey(Schema.Literals(["all", "checks"])),
  /** Checks were running before a push and have not yet appeared on its new head. */
  checksExpected: Schema.optionalKey(Schema.Boolean),
  /**
   * When the head was first read without any check, until a check shows up or the agent is told
   * none did. Null once either happened; absent on watches saved before it existed.
   */
  checksAwaitedSince: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type ThreadPullRequestWatch = typeof ThreadPullRequestWatch.Type;

export const PullRequestWatchUntil = Schema.Literals(["checks", "merged"]);
export type PullRequestWatchUntil = typeof PullRequestWatchUntil.Type;

export const ThreadPullRequestLink = Schema.Struct({
  ...ThreadPullRequestKey.fields,
  url: TrimmedNonEmptyString,
  source: ThreadPullRequestLinkSource,
  /** A dedicated review launched for this PR. Ordinary references never set this. */
  reviewTarget: Schema.optional(Schema.Literal(true)),
  linkedAt: IsoDateTime,
  snapshot: Schema.NullOr(ThreadPullRequestSnapshot),
  stack: Schema.NullOr(ThreadPullRequestStack),
  watch: Schema.optional(ThreadPullRequestWatch),
  /** Last stopped watch, retained so rewatching does not repeat notifications. */
  endedWatch: Schema.optional(ThreadPullRequestWatch),
});
export type ThreadPullRequestLink = typeof ThreadPullRequestLink.Type;
