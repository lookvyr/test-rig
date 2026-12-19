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
  PullRequestHostRequiredError,
  PullRequestUnlinkFailedError,
  PullRequestListFailedError,
  PullRequestNotOpenError,
  PullRequestWatchFromSubagentError,
  type PullRequestTargetInput,
  PullRequestWatchFailedError,
  PullRequestThreadNotFoundError,
  PullRequestsToolkit,
  type ThreadPullRequestEntry,
} from "./tools.ts";

type LinkedThread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "pullRequests" | "linkedPullRequest" | "pullRequestAssociation"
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

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;

  const projects = yield* ProjectService.ProjectService;
  const crypto = yield* Crypto.Crypto;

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
    if (threadId !== undefined && threadId !== scope.threadId) {
      const { caller, projection } = yield* writing
        ? readWritableThread(threadId)
        : readThread(threadId);
      if (writing) yield* assertUnattendedCaller(caller, "Changes to another thread's PRs");
      return { caller, thread: projection.thread, guard: provideDispatchModeLimit(scope, caller) };
    }
    const thread = yield* engine
      .getThreadShell(scope.threadId)
      .pipe(Effect.mapError((cause) => new Failure({ cause })));
    if (!thread || thread.deletedAt !== null) {
      return yield* new PullRequestThreadNotFoundError({ threadId: scope.threadId });
    }
    if (writing) yield* readMutationCaller();
    return { caller: thread, thread, guard: provideDispatchModeLimit(scope, thread) };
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
    input: PullRequestTargetInput,
    watching: boolean,
  ) {
    const { thread, caller, guard } = yield* requireThread(
      PullRequestWatchFailedError,
      input.threadId,
    );
    const project = yield* projectOf(thread, PullRequestWatchFailedError);
    const target = yield* resolveTarget(input, project);
    const watchedLink = (shell: LinkedThread) =>
      threadPullRequestsOf(shell).find(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
      );
    if (watching) {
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
    const before = watchedLink(thread);
    // A closed PR may have reopened since its saved snapshot; the first host read decides.
    if (watching && before?.snapshot?.state === "merged") {
      return yield* new PullRequestNotOpenError({ state: "merged" });
    }
    yield* engine
      .dispatch({
        type: "thread.pull-request.watch",
        commandId: yield* commandId("mcp-pr-watch", thread.id),
        threadId: thread.id,
        host: target.host,
        repository: target.repository,
        number: target.number,
        watching,
        ...(watching ? { link: { url: target.url, source: "agent" as const } } : {}),
      })
      .pipe(guard, Effect.catchCause(dispatchFailure(PullRequestWatchFailedError)));
    const { thread: after } = yield* requireThread(
      PullRequestWatchFailedError,
      input.threadId,
      false,
    );
    return {
      host: target.host,
      repository: target.repository,
      number: target.number,
      url: target.url,
      watching: watchedLink(after)?.watch !== undefined,
      wasWatching: before?.watch !== undefined,
    };
  });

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
    return { host, repository, number, wasLinked };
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
        return yield* link(thread, target, guard);
      }),
    link_pull_requests: (input) =>
      Effect.gen(function* () {
        const { thread, guard } = yield* requireThread(PullRequestLinkFailedError, input.threadId);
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
