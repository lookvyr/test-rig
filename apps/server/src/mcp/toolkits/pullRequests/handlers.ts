import {
  threadPullRequestsOf,
  threadPullRequestKeysEqual,
} from "@t3tools/shared/threadPullRequests";
import {
  CommandId,
  pullRequestHostOf,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type SourceControlProviderKind,
  type PullRequestState,
  type PullRequestDetail,
  type PullRequestWatchUntil,
  type PullRequestChecksState,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { changeRequestUrlFor, parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import {
  normalizeThreadPullRequestKey,
  resolveThreadPullRequestChains,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import * as Semaphore from "effect/Semaphore";
import * as RcMap from "effect/RcMap";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";

import { provideDispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import {
  assertUnattendedCaller,
  readMutationCaller,
  readThread,
  readWritableThread,
} from "../../threadAccess.ts";
import { isGitHubTarget, projectGitHub, requireGitHubEnabled } from "../github/access.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  type ListThreadPullRequestsResult,
  type ListThreadPullRequestsInput,
  PullRequestLinkFailedError,
  PullRequestUrlInvalidError,
  PullRequestTargetIncompleteError,
  PullRequestBranchHasNoneError,
  PullRequestHostRequiredError,
  PullRequestUnlinkFailedError,
  PullRequestListFailedError,
  alreadyEndedWatchNext,
  CHECKS_ALREADY_PASSED_WATCH_NEXT,
  CHILD_PULL_REQUEST_REPORT_NEXT,
  UNLINKED_PULL_REQUEST_NEXT,
  snoozedUnwatchNext,
  PullRequestWatchFromSubagentError,
  type PullRequestTargetInput,
  PullRequestWatchFailedError,
  PullRequestThreadNotFoundError,
  PullRequestsToolkit,
  type ThreadPullRequestEntry,
} from "./tools.ts";

type LinkedThread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "pullRequests" | "linkedPullRequest" | "pullRequestAssociation" | "lineage"
>;

interface ResolvedTarget {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

/** The project's host and provider supply defaults for a repository-and-number input. */
function projectHostAndProvider(project: OrchestrationProjectShell | undefined): {
  readonly host: string | null;
  readonly kind: SourceControlProviderKind | null;
} {
  const identity = project?.repositoryIdentity;
  const kind = (identity?.provider as SourceControlProviderKind | undefined) ?? null;
  if (!identity || kind === null) return { host: null, kind: null };
  return {
    host: pullRequestHostOf(identity, kind),
    kind,
  };
}

/**
 * Turns whichever shape the agent passed into one host-level identity. A URL
 * wins outright; otherwise the repository and number are completed with the
 * thread's project host, which is where an agent working in that checkout
 * almost always opened the pull request.
 */
const resolveTarget = Effect.fn("PullRequestsToolkit.resolveTarget")(function* (
  input: PullRequestTargetInput,
  project: OrchestrationProjectShell | undefined,
) {
  if (input.url !== undefined) {
    const parsed = parseChangeRequestUrl(input.url);
    if (parsed === null) {
      return yield* new PullRequestUrlInvalidError({});
    }
    return { ...normalizeThreadPullRequestKey(parsed), url: input.url } satisfies ResolvedTarget;
  }
  const repository = input.repository?.toLowerCase() ?? projectGitHub(project)?.repository;
  if (repository === undefined || input.number === undefined) {
    return yield* new PullRequestTargetIncompleteError({});
  }
  const projectHost = projectHostAndProvider(project);
  const host = (input.host ?? projectHost.host)?.toLowerCase();
  if (host === undefined) {
    return yield* new PullRequestHostRequiredError({});
  }

  const url =
    changeRequestUrlFor(
      // The project's kind only describes its own host; another host gets no URL guess.
      host === projectHost.host ? projectHost.kind : null,
      host,
      repository,
      input.number,
      project?.repositoryIdentity?.locator.remoteUrl,
    ) ?? `https://${host}/${repository}/pull/${input.number}`;
  return {
    ...normalizeThreadPullRequestKey({ host, repository, number: input.number, url }),
    url,
  } satisfies ResolvedTarget;
});

function entryOf(
  link: ThreadPullRequestLink,
  chains: ReturnType<typeof resolveThreadPullRequestChains>,
): ThreadPullRequestEntry {
  const key = threadPullRequestKeyOf(link);
  let stack: ThreadPullRequestEntry["stack"] = null;
  for (const chain of chains) {
    if (chain.layers.length < 2) continue;
    const index = chain.layers.findIndex((layer) => threadPullRequestKeyOf(layer) === key);
    if (index !== -1) {
      stack = { kind: chain.kind, position: index + 1, size: chain.layers.length };
      break;
    }
  }
  return {
    host: normalizeThreadPullRequestKey(link).host,
    repository: link.repository,
    number: link.number,
    url: link.url,
    source: link.source,
    watching: link.watch !== undefined,
    state: link.snapshot?.state ?? null,
    title: link.snapshot?.title ?? null,
    headBranch: link.snapshot?.headBranch ?? null,
    baseBranch: link.snapshot?.baseBranch ?? null,
    isDraft: link.snapshot?.isDraft ?? null,
    stack,
  };
}

const pageSize = 50;

export function listThreadPullRequests(
  thread: Pick<OrchestrationV2ThreadShell, "pullRequests">,
  input: ListThreadPullRequestsInput = {},
): ListThreadPullRequestsResult {
  const links = visibleThreadPullRequests(thread.pullRequests ?? []);
  const chains = resolveThreadPullRequestChains(links);
  const filtered = links.filter(
    (link) =>
      !input.states?.length || (link.snapshot && input.states.includes(link.snapshot.state)),
  );
  const offset = Number(input.cursor ?? 0);
  const page = filtered.slice(offset, offset + pageSize);
  const keys = new Set(page.map(threadPullRequestKeyOf));
  return {
    pullRequests: page.map((link) => entryOf(link, chains)),
    // Keep the whole stack, even when the state filter selects only one layer.
    chains: chains
      .filter((chain) => chain.layers.some((link) => keys.has(threadPullRequestKeyOf(link))))
      .map((chain) => ({
        kind: chain.kind,
        numbers: chain.layers.map((layer) => layer.number),
      })),
    nextCursor: offset + pageSize < filtered.length ? String(offset + pageSize) : null,
  };
}

type Group = { host: string; repository: string; numbers: number[] };

function groupByRepository<A extends Group>(
  groups: Map<string, A>,
  group: A,
  number: number,
  suffix = "",
) {
  const key = `${group.host}/${group.repository}/${suffix}`;
  const existing = groups.get(key) ?? group;
  existing.numbers.push(number);
  groups.set(key, existing);
}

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

const reportingInstruction = (caller: Pick<OrchestrationV2ThreadShell, "lineage">) =>
  caller.lineage.relationshipToParent === "subagent"
    ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
    : {};

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;

  const projects = yield* ProjectService.ProjectService;
  const crypto = yield* Crypto.Crypto;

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

  const commandId = (tag: string, threadId: ThreadId) =>
    crypto.randomUUIDv4.pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:${tag}:${threadId}:${uuid}`)),
    );

  const requireThread = Effect.fn("PullRequestsToolkit.requireThread")(function* (
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestListFailedError
      | typeof PullRequestWatchFailedError,
    threadId?: ThreadId,
    writing = true,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const guardFor = (caller: OrchestrationV2ThreadShell) =>
      provideDispatchModeLimit(
        scope,
        caller,
        Failure === PullRequestWatchFailedError
          ? { expectedCallerRunId: caller.activeRunId }
          : undefined,
      );
    if (threadId !== undefined && threadId !== scope.threadId) {
      const { caller, projection } = yield* writing
        ? readWritableThread(threadId)
        : readThread(threadId);
      if (writing) yield* assertUnattendedCaller(caller, "Changes to another thread's PRs");
      return { caller, thread: projection.thread, guard: guardFor(caller) };
    }
    const thread = yield* engine
      .getThreadShell(scope.threadId)
      .pipe(Effect.mapError((cause) => new Failure({ cause })));
    if (!thread || thread.deletedAt !== null) {
      return yield* new PullRequestThreadNotFoundError({ threadId: scope.threadId });
    }
    const caller = writing ? (yield* readMutationCaller()).caller : thread;
    return { caller, thread, guard: guardFor(caller) };
  });

  const projectOf = (
    thread: LinkedThread,
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestWatchFailedError,
  ) =>
    projects.getShell(thread.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.mapError((cause) => new Failure({ cause })),
    );

  const dispatchFailure =
    (
      Failure:
        | typeof PullRequestLinkFailedError
        | typeof PullRequestUnlinkFailedError
        | typeof PullRequestWatchFailedError,
    ) =>
    <E>(
      cause: Cause.Cause<E>,
    ): Effect.Effect<
      never,
      PullRequestLinkFailedError | PullRequestUnlinkFailedError | PullRequestWatchFailedError
    > =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause as Cause.Cause<never>)
        : Effect.fail(new Failure({ cause }));

  /**
   * Starts or stops a watch. One command links an unlinked pull request and watches it, and the
   * result reports the state the thread holds afterwards.
   */
  const setWatching = Effect.fn("PullRequestsToolkit.setWatching")(function* (
    input: PullRequestTargetInput & { readonly until?: PullRequestWatchUntil | undefined },
    watching: boolean,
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
    const { thread, caller, guard } = yield* requireThread(
      PullRequestWatchFailedError,
      input.threadId,
    );
    const project = yield* projectOf(thread, PullRequestWatchFailedError);
    // An incomplete explicit target must never pick an unrelated PR from the thread.
    const implicit =
      input.url === undefined &&
      input.repository === undefined &&
      input.number === undefined &&
      input.host === undefined;
    const opened =
      implicit && thread.branchPullRequest == null
        ? threadPullRequestsOf(thread).findLast(
            (link) =>
              link.source === "created" &&
              (link.snapshot === null || link.snapshot.headBranch === thread.branch),
          )
        : undefined;
    const known = implicit ? (thread.branchPullRequest ?? opened) : undefined;
    if (implicit && !known) return yield* new PullRequestBranchHasNoneError();
    const target = yield* resolveTarget(known ? { url: known.url } : input, project);
    // Before the first status sync only the host knows which branch the new PR used.
    const confirmBranch = opened?.snapshot === null;
    if (watching || confirmBranch) {
      yield* requireGitHubEnabled;
      if (!isGitHubTarget(target, project)) return yield* new PullRequestUrlInvalidError({});
    }
    if (
      ((watching || caller.id !== thread.id) &&
        caller.lineage.relationshipToParent === "subagent") ||
      (watching && thread.lineage.relationshipToParent === "subagent")
    ) {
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
      next: alreadyEndedWatchNext(state),
    });
    // A closed snapshot still gets a read below, since the PR may have reopened.
    if (watching && !confirmBranch && before?.snapshot?.state === "merged")
      return alreadyEnded("merged");
    // A pending rollup has no failure yet, so any failure the first read finds is news.
    let checksPendingAtStart: boolean | undefined;
    let checksStateAtStart: PullRequestChecksState | undefined;
    if (confirmBranch || (watching && !wasWatching)) {
      const service = yield* PullRequestService;
      const ref = {
        projectId: thread.projectId,
        host: target.host,
        repository: target.repository,
        number: target.number,
        allowStale: false,
      };
      const read = yield* service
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
        const detail = yield* service.detail(ref, { bypassCache: true }).pipe(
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
          commandId: yield* commandId("mcp-pr-watch", thread.id),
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
    const { thread: after } = yield* lock.withPermit(
      (watching ? update : Effect.uninterruptible(update)).pipe(
        Effect.andThen(requireThread(PullRequestWatchFailedError, input.threadId, false)),
      ),
    );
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
      ...(snoozedUntil !== undefined && { snoozedUntil, next: snoozedUnwatchNext(snoozedUntil) }),
      ...(checksStateAtStart === "passing" && { next: CHECKS_ALREADY_PASSED_WATCH_NEXT }),
    };
  }, Effect.scoped);

  const link = Effect.fn("PullRequestsToolkit.link")(function* (
    thread: LinkedThread,
    target: ResolvedTarget,
    guard: ReturnType<typeof provideDispatchModeLimit>,
  ) {
    const existing = visibleThreadPullRequests(threadPullRequestsOf(thread)).some((item) =>
      threadPullRequestKeysEqual(item, target),
    );
    if (existing) {
      yield* (yield* PullRequestSyncReactor).requestSync(target);
    } else {
      yield* engine
        .dispatch({
          type: "thread.pull-request.link",
          commandId: yield* commandId("mcp-pr-link", thread.id),
          threadId: thread.id,
          ...target,
          source: "agent",
        })
        .pipe(guard, Effect.catchCause(dispatchFailure(PullRequestLinkFailedError)));
    }
    return { ...target, alreadyLinked: existing };
  });

  const unlink = Effect.fn("PullRequestsToolkit.unlink")(function* (
    thread: LinkedThread,
    target: ResolvedTarget,
    guard: ReturnType<typeof provideDispatchModeLimit>,
  ) {
    const { host, repository, number } = target;
    const wasLinked = visibleThreadPullRequests(threadPullRequestsOf(thread)).some((item) =>
      threadPullRequestKeysEqual(item, target),
    );
    if (wasLinked) {
      yield* engine
        .dispatch({
          type: "thread.pull-request.unlink",
          commandId: yield* commandId("mcp-pr-unlink", thread.id),
          threadId: thread.id,
          host,
          repository,
          number,
        })
        .pipe(guard, Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError)));
    }
    return { host, repository, number, wasLinked, next: UNLINKED_PULL_REQUEST_NEXT };
  });

  return PullRequestsToolkit.of({
    link_pull_request: (input) =>
      Effect.gen(function* () {
        const { thread, caller, guard } = yield* requireThread(
          PullRequestLinkFailedError,
          input.threadId,
        );
        const project = yield* projectOf(thread, PullRequestLinkFailedError);
        const target = yield* resolveTarget(input, project);
        yield* requireGitHubEnabled;
        // Retain the old passive local link format. New cross-thread controls are GitHub-only.
        if (
          (caller.id !== thread.id || target.host === "github.com" || projectGitHub(project)) &&
          !isGitHubTarget(target, project)
        ) {
          return yield* new PullRequestUrlInvalidError({});
        }
        return { ...(yield* link(thread, target, guard)), ...reportingInstruction(caller) };
      }),
    link_pull_requests: (input) =>
      Effect.gen(function* () {
        const { thread, caller, guard } = yield* requireThread(
          PullRequestLinkFailedError,
          input.threadId,
        );
        const project = yield* projectOf(thread, PullRequestLinkFailedError);
        yield* requireGitHubEnabled;
        const linked = new Map<string, Group>();
        const alreadyLinked = new Map<string, Group>();
        const invalidUrls: string[] = [];
        const seen = new Set<string>();
        let linkedCount = 0;
        for (const url of input.urls) {
          const parsed = parseChangeRequestUrl(url);
          const target = parsed && { ...normalizeThreadPullRequestKey(parsed), url };
          if (!target || !isGitHubTarget(target, project)) {
            invalidUrls.push(url);
            continue;
          }
          const key = threadPullRequestKeyOf(target);
          if (seen.has(key)) continue;
          seen.add(key);
          const result = yield* link(thread, target, guard);
          if (!result.alreadyLinked) linkedCount++;
          groupByRepository(
            result.alreadyLinked ? alreadyLinked : linked,
            { host: target.host, repository: target.repository, numbers: [] },
            target.number,
          );
        }
        return {
          linked: [...linked.values()],
          alreadyLinked: [...alreadyLinked.values()],
          linkedCount,
          ...(invalidUrls.length ? { invalidUrls } : {}),
          ...reportingInstruction(caller),
        };
      }),
    unlink_pull_request: (input) =>
      Effect.gen(function* () {
        const { thread, guard } = yield* requireThread(
          PullRequestUnlinkFailedError,
          input.threadId,
        );
        const project = yield* projectOf(thread, PullRequestUnlinkFailedError);
        return yield* unlink(thread, yield* resolveTarget(input, project), guard);
      }),
    unlink_pull_requests: (input) =>
      Effect.gen(function* () {
        const { thread, guard } = yield* requireThread(
          PullRequestUnlinkFailedError,
          input.threadId,
        );
        const visible = visibleThreadPullRequests(threadPullRequestsOf(thread));
        const unlinked = new Map<string, Group & { state: PullRequestState }>();
        let unlinkedCount = 0;
        for (const item of visible) {
          const state = item.snapshot?.state;
          if (!state || !input.states.includes(state)) continue;
          const { host, repository, number } = yield* unlink(
            thread,
            {
              ...normalizeThreadPullRequestKey(item),
              url: item.url,
            },
            guard,
          );
          groupByRepository(unlinked, { host, repository, state, numbers: [] }, number, state);
          unlinkedCount++;
        }
        return {
          unlinked: [...unlinked.values()],
          unlinkedCount,
          remaining: visible.length - unlinkedCount,
        };
      }),
    list_thread_pull_requests: (input) =>
      requireThread(PullRequestListFailedError, input.threadId, false).pipe(
        Effect.map(({ thread }) => listThreadPullRequests(thread, input)),
      ),
    watch_pull_request: (input) => setWatching(input, true),
    unwatch_pull_request: (input) => setWatching(input, false),
  });
});

export const PullRequestsToolkitHandlersLive = PullRequestsToolkit.toLayer(make);
