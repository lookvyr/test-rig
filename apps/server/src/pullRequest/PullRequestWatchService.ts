import {
  CommandId,
  type OrchestrationV2ThreadShell,
  type PullRequestChecksState,
  type PullRequestDetail,
  type PullRequestWatchUntil,
  type ThreadPullRequestKey,
} from "@t3tools/contracts";
import { parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import {
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { provideDispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { PullRequestService } from "./PullRequestService.ts";

export class PullRequestThreadNotFoundError extends Schema.TaggedError<PullRequestThreadNotFoundError>()(
  "PullRequestThreadNotFoundError",
  { threadId: Schema.String },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found.`;
  }
}

export class PullRequestBranchHasNoneError extends Schema.TaggedError<PullRequestBranchHasNoneError>()(
  "PullRequestBranchHasNoneError",
  {},
) {
  override get message(): string {
    return "This thread's branch has no known PR. Pass number, or open one with pull_request_create.";
  }
}

export class PullRequestWatchFailedError extends Schema.TaggedError<PullRequestWatchFailedError>()(
  "PullRequestWatchFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not change whether the pull request is watched.";
  }
}

export class PullRequestWatchFromSubagentError extends Schema.TaggedError<PullRequestWatchFromSubagentError>()(
  "PullRequestWatchFromSubagentError",
  {},
) {
  override get message(): string {
    return "This thread is a subagent, so it cannot watch pull requests. Its parent thread owns the pull request: finish your task and report back instead.";
  }
}

type Target = ThreadPullRequestKey & { readonly url: string };

interface WatchRequest {
  readonly caller: Pick<OrchestrationV2ThreadShell, "id" | "lineage">;
  readonly thread: Pick<
    OrchestrationV2ThreadShell,
    | "id"
    | "projectId"
    | "lineage"
    | "branch"
    | "pullRequests"
    | "linkedPullRequest"
    | "pullRequestAssociation"
  >;
  readonly guard: ReturnType<typeof provideDispatchModeLimit>;
  readonly target: Target;
  /** Only the host knows the branch of a newly opened, unsynced PR. */
  readonly confirmBranch: boolean;
  readonly watching: boolean;
  readonly until?: PullRequestWatchUntil | undefined;
}

export class PullRequestWatchService extends Context.Service<
  PullRequestWatchService,
  {
    /** Resolve the authorized target inside the ordered call, before taking its dispatch lock. */
    readonly setWatching: <E, R>(
      resolve: Effect.Effect<WatchRequest, E, R>,
    ) => Effect.Effect<
      Target & {
        readonly watching: boolean;
        readonly wasWatching: boolean;
        readonly state?: "merged" | "closed";
        readonly checksState?: PullRequestChecksState;
        readonly snoozedUntil?: string;
      },
      | E
      | PullRequestWatchFailedError
      | PullRequestWatchFromSubagentError
      | PullRequestThreadNotFoundError
      | PullRequestBranchHasNoneError,
      R
    >;
  }
>()("t3/pullRequest/PullRequestWatchService") {}

function verifiedChecksState(detail: PullRequestDetail): PullRequestChecksState | undefined {
  const { checks, workflowApprovalsRequired } = detail;
  if (
    checks.some(
      (check) => !check.placeholder && (check.status === "failure" || check.status === "cancelled"),
    )
  )
    return "failing";
  if (
    (workflowApprovalsRequired ?? 0) > 0 ||
    checks.some(
      (check) =>
        check.placeholder || check.status === "action-required" || check.status === "pending",
    )
  )
    return "pending";
  return checks.length > 0 ? "passing" : undefined;
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const pullRequests = yield* PullRequestService;
  const crypto = yield* SecureRandom.SecureRandom;

  // Calls are ordered as they arrive. A start must not register its watch after a later stop
  // for the same thread and pull request, or it would undo a stop that already returned.
  let lastCall = 0;
  const inFlight = new Set<number>();
  const stoppedBy = new Map<string, number>();
  // Only a service stop that ended the exact watch a concurrent start saw can authorize its restart.
  const lastStop = new Map<
    string,
    { readonly call: number; readonly through: number; readonly endedStartedAt: string }
  >();
  const dispatchLocks = yield* RcMap.make({ lookup: (_key: string) => Semaphore.make(1) });

  const setWatching = Effect.fn("PullRequestsToolkit.setWatching")(function* <E, R>(
    resolve: Effect.Effect<WatchRequest, E, R>,
  ) {
    const call = yield* Effect.acquireRelease(
      Effect.sync(() => {
        inFlight.add(++lastCall);
        return lastCall;
      }),
      (call) =>
        Effect.sync(() => {
          inFlight.delete(call);
          const oldest = Math.min(...inFlight);
          for (const [key, stop] of stoppedBy) if (stop < oldest) stoppedBy.delete(key);
          for (const [key, stop] of lastStop) if (stop.through < oldest) lastStop.delete(key);
        }),
    );
    const input = yield* resolve;
    const { caller, thread, guard, target, confirmBranch, watching } = input;
    // Check the live parent even if an earlier provider session advertised the tool.
    for (const subject of caller.id === thread.id
      ? watching
        ? [thread]
        : []
      : watching
        ? [caller, thread]
        : [caller]) {
      if (subject.lineage.relationshipToParent !== "subagent") continue;
      const parentId = subject.lineage.parentThreadId;
      const parent =
        parentId === null
          ? null
          : yield* engine
              .getThreadShell(parentId)
              .pipe(Effect.mapError((cause) => new PullRequestWatchFailedError({ cause })));
      if (parent?.captain == null || parent.deletedAt !== null)
        return yield* new PullRequestWatchFromSubagentError();
    }
    const visibleLinks = visibleThreadPullRequests(threadPullRequestsOf(thread));
    // A link made before a repository rename keeps the old name, while its URL names the new one.
    const before =
      visibleLinks.find((link) => threadPullRequestKeysEqual(link, target)) ??
      visibleLinks.find((link) => {
        const named = parseChangeRequestUrl(link.url);
        return named !== null && threadPullRequestKeysEqual(named, target);
      });
    const key = before ?? target;
    const callKey = `${thread.id}\u0000${threadPullRequestKeyOf(key)}`;
    if (!watching) stoppedBy.set(callKey, Math.max(stoppedBy.get(callKey) ?? 0, call));
    const watchedLink = (shell: Parameters<typeof threadPullRequestsOf>[0]) =>
      threadPullRequestsOf(shell).find(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, key),
      );
    const wasWatching = before?.watch !== undefined;
    // A watch on an ended PR could only report that it ended, so report it now instead.
    const alreadyEnded = (state: "merged" | "closed") => ({
      ...target,
      watching: false,
      wasWatching,
      state,
    });
    // A closed snapshot still gets a read below, since the PR may have reopened.
    if (watching && !confirmBranch && before?.snapshot?.state === "merged")
      return alreadyEnded("merged");
    // A pending rollup has no failure yet, so any failure the first read finds is news.
    let checksPendingAtStart: boolean | undefined;
    let checksStateAtStart: PullRequestChecksState | undefined;
    if (confirmBranch || (watching && !wasWatching)) {
      const ref = {
        projectId: thread.projectId,
        host: target.host,
        repository: target.repository,
        number: target.number,
        allowStale: false,
      };
      const read = yield* pullRequests
        .summary(ref, { recoverTransientFailure: false, bypassCache: true })
        .pipe(
          Effect.catchTags({ PullRequestOperationError: () => Effect.undefined }),
          Effect.mapError((cause) => new PullRequestWatchFailedError({ cause })),
        );
      if (confirmBranch && (!read || read.headBranch !== thread.branch)) {
        return yield* new PullRequestBranchHasNoneError();
      }
      if (watching && (read?.state === "merged" || read?.state === "closed"))
        return alreadyEnded(read.state);
      checksStateAtStart = read?.checksState ?? undefined;
      // Only the detailed read includes held workflows and missing checks. Never give
      // the agent a green light from a summary or fall back to cached evidence.
      if (watching && !wasWatching && checksStateAtStart === "passing") {
        const detail = yield* pullRequests.detail(ref, { bypassCache: true }).pipe(
          Effect.catchTags({ PullRequestOperationError: () => Effect.undefined }),
          Effect.mapError((cause) => new PullRequestWatchFailedError({ cause })),
        );
        if (confirmBranch && detail && detail.headBranch !== thread.branch)
          return yield* new PullRequestBranchHasNoneError();
        if (detail?.state === "closed" || detail?.state === "merged")
          return alreadyEnded(detail.state);
        checksStateAtStart = detail ? verifiedChecksState(detail) : undefined;
      }
      checksPendingAtStart =
        checksStateAtStart === undefined ? undefined : checksStateAtStart === "pending";
    }
    const uuid = yield* crypto.uuidV4().pipe(Effect.orDie);
    const update = Effect.gen(function* () {
      if (watching && (stoppedBy.get(callKey) ?? 0) > call) {
        checksStateAtStart = undefined;
        return;
      }
      const stop = lastStop.get(callKey);
      const expectedEndedWatch =
        before?.watch !== undefined &&
        stop !== undefined &&
        stop.call < call &&
        stop.through >= call &&
        stop.endedStartedAt === before.watch.startedAt
          ? before.watch.startedAt
          : (before?.endedWatch?.startedAt ?? null);
      const result = yield* engine
        .dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`server:mcp-pr-watch:${thread.id}:${uuid}`),
          threadId: thread.id,
          host: key.host,
          repository: key.repository,
          number: key.number,
          watching,
          ...(watching ? { link: { url: target.url, source: "agent" as const } } : {}),
          ...(watching && input.until !== undefined && { until: input.until }),
          ...(watching && { expectedEndedWatch }),
          ...(watching && checksPendingAtStart !== undefined
            ? { checksPending: checksPendingAtStart }
            : {}),
        })
        .pipe(
          guard,
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause as Cause.Cause<never>)
              : Effect.fail(new PullRequestWatchFailedError({ cause })),
          ),
        );
      if (watching || result.replayed) return;
      for (const { event } of result.storedEvents) {
        if (event.type !== "thread.pull-request-synced") continue;
        const link = watchedLink(event.payload);
        if (link?.watch === undefined && link?.endedWatch) {
          lastStop.set(callKey, {
            call,
            through: lastCall,
            endedStartedAt: link.endedWatch.startedAt,
          });
        }
      }
    });
    // A cancellation after commit must not lose the stop before a waiting start sees it.
    const lock = yield* RcMap.get(dispatchLocks, callKey);
    const after = yield* lock.withPermit(
      (watching ? update : Effect.uninterruptible(update)).pipe(
        Effect.andThen(
          engine
            .getThreadShell(thread.id)
            .pipe(Effect.mapError((cause) => new PullRequestWatchFailedError({ cause }))),
        ),
      ),
    );
    if (after === null || after.deletedAt !== null)
      return yield* new PullRequestThreadNotFoundError({ threadId: thread.id });
    const now = yield* DateTime.now;
    const snoozedUntil =
      !watching && after.snoozedUntil != null && DateTime.isGreaterThan(after.snoozedUntil, now)
        ? DateTime.formatIso(after.snoozedUntil)
        : undefined;
    return {
      ...target,
      watching: watchedLink(after)?.watch !== undefined,
      wasWatching,
      ...(checksStateAtStart !== undefined && { checksState: checksStateAtStart }),
      ...(snoozedUntil !== undefined && { snoozedUntil }),
    };
  }, Effect.scoped);

  return PullRequestWatchService.of({ setWatching });
});

export const layer = Layer.effect(PullRequestWatchService, make);
