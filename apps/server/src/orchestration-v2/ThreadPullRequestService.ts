import {
  threadPullRequestsOf,
  threadPullRequestAutoLinkEnabled,
  threadPullRequestKeysEqual,
  legacyThreadPullRequestKey,
} from "@t3tools/shared/threadPullRequests";
import {
  canonicalRepositoryKey,
  sourceControlRepositorySelector,
} from "@t3tools/shared/sourceControl";
import {
  CommandId,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ThreadId,
  type ThreadLinkedPullRequest,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import { parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as GitManager from "../git/GitManager.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";

class ThreadPullRequestServiceV2 extends Context.Service<
  ThreadPullRequestServiceV2,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/ThreadPullRequestService/ThreadPullRequestServiceV2") {}

function samePullRequest(
  left: ThreadLinkedPullRequest | null | undefined,
  right: ThreadLinkedPullRequest | null,
): boolean {
  if (left == null || right === null) return left == null && right === null;
  return (
    left.projectId === right.projectId &&
    left.repository.toLowerCase() === right.repository.toLowerCase() &&
    left.number === right.number &&
    left.url === right.url
  );
}

function pullRequestMatchesProject(
  pullRequest: GitManager.GitBranchPullRequest,
  project: OrchestrationProjectShell,
): boolean {
  return (
    pullRequest.repositoryKey !== null &&
    project.repositoryIdentity != null &&
    canonicalRepositoryKey(pullRequest.repositoryKey) ===
      canonicalRepositoryKey(project.repositoryIdentity.canonicalKey)
  );
}

export const resolveProjectForPullRequestDiscovery = Effect.fn(
  "ThreadPullRequestServiceV2.resolveProject",
)(function* (
  project: OrchestrationProjectShell,
  repositoryIdentities: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"],
  options?: { readonly refresh?: boolean },
) {
  // Identities stay cached for 15 minutes. A finished turn may have added the
  // remote its pull request lives on, so post-turn discovery refreshes.
  const repositoryIdentity = yield* repositoryIdentities.resolve(project.workspaceRoot, {
    refresh: options?.refresh ?? false,
  });
  return {
    project: { ...project, repositoryIdentity },
    repository: sourceControlRepositorySelector(repositoryIdentity),
  };
});

export function projectWorkspaceMatchesSnapshot(
  currentProject: Option.Option<Pick<OrchestrationProjectShell, "workspaceRoot">>,
  expectedWorkspaceRoot: string,
): boolean {
  return (
    Option.isSome(currentProject) && currentProject.value.workspaceRoot === expectedWorkspaceRoot
  );
}

const BACKFILL_ATTEMPTS = 5;
const REPOSITORY_LOOKUP_CONCURRENCY = 4;

interface RefreshRequest {
  readonly threadId: ThreadId | null;
  readonly refresh: boolean;
  readonly backfill?: boolean;
  /** Set when a run finished: ask the host again about the thread's repositories' branches. */
  readonly repositories?: boolean;
}

export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitManager.GitManager;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const crypto = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const pendingBackfill = new Map<ThreadId, number>();

  const finishBackfill = (threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>) => {
    for (const thread of threads) pendingBackfill.delete(thread.id);
  };
  const failBackfill = (threads: ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id">>) => {
    for (const thread of threads) {
      const remaining = pendingBackfill.get(thread.id);
      if (remaining === undefined) continue;
      if (remaining <= 1) pendingBackfill.delete(thread.id);
      else pendingBackfill.set(thread.id, remaining - 1);
    }
  };

  /**
   * A sweep for one thread reads only that thread's shell, not every thread's.
   * Finished runs and checkpoints queue one of these each. A sweep over all
   * threads reads only active, unsettled ones, since discovery skips the rest;
   * backfill looks up settled threads, so its passes read every active thread.
   */
  const readThreadSnapshot = ({ threadId, backfill }: RefreshRequest) =>
    threadId === null
      ? orchestrator.getShellSnapshot({
          location: "active",
          unsettledOnly: !(backfill || pendingBackfill.size > 0),
        })
      : Effect.gen(function* () {
          // Read the sequence first. The thread is then at least this new, so a
          // sync guarded by the sequence is rejected rather than missing a change.
          const snapshotSequence = yield* orchestrator.getThreadEventSequence(threadId);
          const thread = yield* orchestrator.getThreadShell(threadId);
          return { snapshotSequence, threads: thread === null ? [] : [thread] };
        });

  // The project's other repositories a thread changed each have their own branch, so an open
  // pull request there is linked like one the thread opened. Only a thread's own events ask: the
  // sweep would query the host for every repository of every thread each minute.
  const linkRepositoryPullRequests = Effect.fn(
    "ThreadPullRequestServiceV2.linkRepositoryPullRequests",
  )(function* (thread: OrchestrationV2ThreadShell, refresh: boolean) {
    if (thread.archivedAt !== null || !threadPullRequestAutoLinkEnabled(thread)) return;
    const { checkpointScopes } = yield* orchestrator.getCheckpointContext(thread.id);
    const cwds = new Set(
      checkpointScopes.flatMap((scope) => (scope.kind === "repository" ? [scope.cwd] : [])),
    );
    yield* Effect.forEach(
      cwds,
      (cwd) =>
        Effect.gen(function* () {
          const local = yield* git.localStatus({ cwd });
          if (!local.isRepo || local.refName === null || local.isDefaultRef) return;
          // A worktree thread's repositories are on its branch. A scope recorded before the
          // thread moved still names the shared checkout, whose branch is someone else's.
          if (thread.worktreePath !== null && local.refName !== thread.branch) return;
          const detected = yield* git.branchPullRequest(
            { cwd, branch: local.refName },
            { refresh },
          );
          if (detected === null || detected.state !== "open") return;
          const parsed = parseChangeRequestUrl(detected.url);
          const key =
            parsed === null
              ? undefined
              : { host: parsed.host, repository: parsed.repository, number: parsed.number };
          // A link the user removed stays as a tombstone and is not added back.
          if (
            key === undefined ||
            threadPullRequestsOf(thread).some((link) => threadPullRequestKeysEqual(link, key))
          ) {
            return;
          }
          yield* orchestrator.dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.make(
              `server:thread-repository-pull-request:${thread.id}:${key.host}/${key.repository}#${key.number}`,
            ),
            threadId: thread.id,
            host: key.host,
            repository: key.repository,
            number: key.number,
            url: detected.url,
            source: "created",
          });
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("repository pull request lookup failed", {
                threadId: thread.id,
                cwd,
                cause: Cause.pretty(cause),
              }),
          ),
        ),
      { concurrency: REPOSITORY_LOOKUP_CONCURRENCY, discard: true },
    );
  });

  const synchronize = Effect.fn("ThreadPullRequestServiceV2.synchronize")(function* (
    request: RefreshRequest,
  ) {
    const [threadSnapshot, projectShells] = yield* Effect.all([
      readThreadSnapshot(request),
      projectStore.listShells(),
    ]);
    const projects = new Map(projectShells.map((project) => [project.id, project]));
    if (request.backfill) {
      for (const thread of threadSnapshot.threads) {
        if (
          (thread.settledOverride === "settled" || thread.settledAt !== null) &&
          thread.branchPullRequest == null
        ) {
          pendingBackfill.set(thread.id, BACKFILL_ATTEMPTS);
        }
      }
    }
    // A single-thread read only shows whether its own thread is gone. A thread
    // with no branch has nothing to look up, and its entry would keep every
    // periodic pass on the full read.
    const visibleThreadIds = new Set(
      threadSnapshot.threads.filter((thread) => thread.branch !== null).map((thread) => thread.id),
    );
    const checkedIds = request.threadId === null ? [...pendingBackfill.keys()] : [request.threadId];
    for (const threadId of checkedIds) {
      if (!visibleThreadIds.has(threadId)) pendingBackfill.delete(threadId);
    }
    const threads = threadSnapshot.threads.filter(
      (thread) =>
        thread.archivedAt === null &&
        threadPullRequestAutoLinkEnabled(thread) &&
        ((thread.settledOverride !== "settled" && thread.settledAt === null) ||
          request.threadId !== null ||
          pendingBackfill.has(thread.id)) &&
        (thread.branch !== null || thread.branchPullRequest != null),
    );
    const groups = Map.groupBy(threads, (thread) =>
      JSON.stringify([thread.projectId, thread.worktreePath, thread.branch]),
    );

    yield* Effect.forEach(
      groups.values(),
      (group) =>
        Effect.gen(function* () {
          const first = group[0]!;
          const project = projects.get(first.projectId);
          if (project === undefined) return finishBackfill(group);
          const { project: resolvedProject, repository } =
            yield* resolveProjectForPullRequestDiscovery(project, repositoryIdentities, {
              refresh: request.refresh,
            });
          if (first.branch !== null && repository === null) return finishBackfill(group);
          const worktreeExists =
            first.worktreePath !== null && (yield* fileSystem.exists(first.worktreePath));
          const cwd =
            worktreeExists && first.worktreePath !== null
              ? first.worktreePath
              : project.workspaceRoot;
          const detected =
            first.branch === null
              ? null
              : yield* git.branchPullRequest(
                  { cwd, branch: first.branch },
                  { refresh: request.refresh },
                );
          if (detected !== null && !pullRequestMatchesProject(detected, resolvedProject)) {
            return finishBackfill(group);
          }
          const detectedReference =
            detected !== null && repository !== null
              ? {
                  projectId: project.id,
                  repository,
                  number: detected.number,
                  url: detected.url,
                }
              : null;

          const plans = yield* Effect.forEach(group, (thread) =>
            Effect.gen(function* () {
              let branchPullRequest = detectedReference;
              if (
                branchPullRequest === null &&
                thread.branch !== null &&
                thread.worktreePath === null &&
                thread.branchPullRequest != null
              ) {
                const previous = yield* pullRequests.summary(thread.branchPullRequest, {
                  recoverTransientFailure: false,
                });
                if (previous.state === "merged" || previous.state === "closed") {
                  branchPullRequest = thread.branchPullRequest;
                }
              }

              if (
                samePullRequest(thread.branchPullRequest, branchPullRequest) &&
                (branchPullRequest === null ||
                  threadPullRequestsOf(thread).some((link) =>
                    threadPullRequestKeysEqual(link, legacyThreadPullRequestKey(branchPullRequest)),
                  ))
              ) {
                pendingBackfill.delete(thread.id);
                return null;
              }
              return { thread, branchPullRequest };
            }).pipe(
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  Effect.logWarning("thread pull request discovery failed", {
                    threadId: thread.id,
                    cause: Cause.pretty(cause),
                  }).pipe(
                    Effect.tap(() => Effect.sync(() => failBackfill([thread]))),
                    Effect.as(null),
                  ),
              ),
            ),
          );
          const updates = plans.filter((plan) => plan !== null);
          if (updates.length === 0) return;

          if (detected !== null && first.branch !== null) {
            const current = yield* git.branchPullRequest({ cwd, branch: first.branch });
            const currentIdentity = yield* repositoryIdentities.resolve(project.workspaceRoot, {
              refresh: true,
            });
            if (
              current === null ||
              current.number !== detected.number ||
              current.url !== detected.url ||
              current.state !== detected.state ||
              current.repositoryKey !== detected.repositoryKey ||
              !pullRequestMatchesProject(current, {
                ...project,
                repositoryIdentity: currentIdentity,
              })
            ) {
              return failBackfill(updates.map((update) => update.thread));
            }
          }

          yield* Effect.forEach(
            updates,
            ({ thread, branchPullRequest }) =>
              Effect.gen(function* () {
                // Discovery can perform network I/O. Re-read the project at
                // the transaction boundary so a deleted project or changed
                // workspace root cannot apply a result from the old checkout.
                const currentProject = yield* projectStore.getShell(project.id);
                if (!projectWorkspaceMatchesSnapshot(currentProject, project.workspaceRoot)) {
                  return failBackfill([thread]);
                }
                const uuid = yield* crypto.uuidV4();
                yield* orchestrator.dispatch({
                  type: "thread.pull-request.sync",
                  commandId: CommandId.make(`server:thread-pull-request:${thread.id}:${uuid}`),
                  threadId: thread.id,
                  projectId: project.id,
                  snapshotSequence: threadSnapshot.snapshotSequence,
                  expected: {
                    workspaceRoot: project.workspaceRoot,
                    branch: thread.branch,
                    worktreePath: thread.worktreePath,
                    linkedPullRequest: thread.linkedPullRequest ?? null,
                    branchPullRequest: thread.branchPullRequest ?? null,
                  },
                  branchPullRequest,
                });
                pendingBackfill.delete(thread.id);
              }).pipe(
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logWarning("thread pull request update failed", {
                        threadId: thread.id,
                        cause: Cause.pretty(cause),
                      }).pipe(Effect.tap(() => Effect.sync(() => failBackfill([thread])))),
                ),
              ),
            { discard: true },
          );
        }).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning("thread branch pull request lookup failed", {
                threadIds: group.map((thread) => thread.id),
                cause: Cause.pretty(cause),
              }).pipe(Effect.tap(() => Effect.sync(() => failBackfill(group)))),
          ),
        ),
      // Wide enough that a sweep's GitHub branch lookups reach GitHubCli together and share one
      // GraphQL document, instead of one `gh pr list` per branch.
      { concurrency: 32, discard: true },
    );
    // After the thread's own sync, whose sequence guard a new link would otherwise invalidate.
    const requested =
      request.threadId === null
        ? undefined
        : threadSnapshot.threads.find((thread) => thread.id === request.threadId);
    if (requested !== undefined) {
      yield* linkRepositoryPullRequests(requested, request.repositories === true).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("repository pull request discovery failed", {
              threadId: requested.id,
              cause: Cause.pretty(cause),
            }),
        ),
      );
    }
  });

  const worker = yield* makeDrainableWorker((request: RefreshRequest) =>
    synchronize(request).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("thread pull request refresh failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  const processEvent = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "thread.created":
      case "thread.unarchived":
      case "thread.metadata-updated":
        return worker.enqueue({ threadId: event.threadId, refresh: false });
      case "thread.unsettled":
      case "checkpoint.captured":
        return worker.enqueue({ threadId: event.threadId, refresh: true });
      case "run.updated":
        if (
          event.payload.status === "completed" ||
          event.payload.status === "failed" ||
          event.payload.status === "cancelled" ||
          event.payload.status === "interrupted"
        ) {
          return worker.enqueue({
            threadId: event.threadId,
            refresh: true,
            repositories: event.payload.status === "completed",
          });
        }
        break;
    }
    return Effect.void;
  };

  const start: ThreadPullRequestServiceV2["Service"]["start"] = Effect.fn(
    "ThreadPullRequestServiceV2.start",
  )(function* () {
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, processEvent));
    yield* forkParked(
      Effect.gen(function* () {
        yield* worker.enqueue({ threadId: null, refresh: false, backfill: true });
        yield* worker.drain;
        yield* Effect.gen(function* () {
          // The sweep only catches pull requests opened outside a turn, which
          // nobody sees without a client. Thread events still refresh headless work.
          if (!(yield* backgroundPolicy.shouldRunOpportunisticWork)) return;
          yield* worker.enqueue({ threadId: null, refresh: false });
          yield* worker.drain;
        }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.delay("1 minute"));
      }).pipe(Effect.asVoid),
    );
  });

  return { start, drain: worker.drain } satisfies ThreadPullRequestServiceV2["Service"];
});

const layer = Layer.effect(ThreadPullRequestServiceV2, make);
