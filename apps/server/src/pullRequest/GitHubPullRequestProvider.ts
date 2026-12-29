import { AllowGitHubReserve, isGitHubRequestRejected } from "../sourceControl/GitHubApi.ts";
import * as Effect from "effect/Effect";
import type {
  PullRequestActor,
  PullRequestCapabilities,
  PullRequestCheck,
  PullRequestReaction,
  PullRequestViewerPermissions,
} from "@t3tools/contracts";

import * as GitHubPullRequestCli from "./GitHubPullRequestCli.ts";
import {
  PullRequestProviderError,
  type PullRequestProviderFailure,
  type ProviderChangeRequestActivity,
  type ProviderChangeRequestDetail,
  type PullRequestProviderApi,
  type ProviderRepositoryRef,
} from "./PullRequestProvider.ts";
import {
  reviewBody,
  workflowRunIdOf,
  type GitHubPullRequestCore,
  type GitHubUnfinishedWorkflowRun,
  type GitHubViewerAccess,
  type GitHubWorkflowRunApproval,
} from "./gitHubPullRequestJson.ts";

const CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: [
    "merge",
    "ready",
    "draft",
    "close",
    "reopen",
    "update-branch",
    "enable-auto-merge",
    "disable-auto-merge",
    "revert",
    "approve-workflows",
  ],
  mergeMethods: ["merge", "squash", "rebase"],
  updateMethods: ["merge", "rebase"],
  search: true,
  reactions: true,
  viewedFiles: "host",
  review: {
    inlineComment: true,
    rangeComments: true,
    reply: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
  },
  reviewers: { request: true, listCandidates: true },
  edit: { changeRequest: true, comment: true },
  stacks: true,
  stackActions: true,
  labels: true,
};

/**
 * What the signed-in account may do here, from the three things GitHub says about it.
 *
 * Merging needs a role that can push, which is the one thing a stranger on an open-source
 * repository never has. The other four actions go by `viewerCanUpdate`, because the author of a
 * pull request may close it, reopen it and move it in and out of draft with no more than read
 * access on the repository it was opened against.
 *
 * Commenting and reviewing are not gated at all: read access is enough to say something and
 * enough to approve or ask for changes, which is what open-source review consists of. Resolving a
 * conversation is the exception — GitHub allows it to whoever can write, and to the author of the
 * pull request the conversation is on.
 *
 * Asking somebody else for a review needs write access, which is the one thing here an author
 * cannot do on their own pull request: GitHub shows an outside contributor the reviewer control
 * and refuses the request behind it.
 */
export function gitHubViewerPermissions(access: GitHubViewerAccess): PullRequestViewerPermissions {
  return {
    ...(access.canWrite ? { stackRebase: true } : {}),
    actions: [
      // Arming a merge and taking the arming back are the merge, deferred: whoever may not
      // merge here may not leave an instruction to merge later either.
      ...(access.canWrite
        ? ([
            "merge",
            "enable-auto-merge",
            "disable-auto-merge",
            "revert",
            "approve-workflows",
          ] as const)
        : []),
      ...(access.canUpdate ? (["ready", "draft", "close", "reopen"] as const) : []),
      // Whether this viewer may update the branch is GitHub's own answer, read with the
      // comparison; without it the action is offered to nobody rather than to everybody.
      ...(access.canUpdateBranch === true ? (["update-branch"] as const) : []),
    ],
    comment: true,
    resolve: access.canWrite || access.didAuthor,
    // Anyone may review a pull request they can see, except their own: GitHub refuses an author's
    // approval and their request for changes ("Can not approve your own pull request"), and
    // leaves them commenting, which is what an author has to say about their own change anyway.
    verdicts: access.didAuthor ? (["comment"] as const) : CAPABILITIES.review.verdicts,
    requestReviewers: access.canWrite,
    ...(access.canUpdateBranch === true ? { updateMethods: CAPABILITIES.updateMethods } : {}),
    // Triage is the one role that labels without writing, which is what triage is for.
    labels: access.canTriage,
  };
}

/** The CLI tags that mean the tool itself is unusable, rather than one request failing. */
export function gitHubProviderFailure(
  error: GitHubPullRequestCli.GitHubPullRequestCliError,
): PullRequestProviderFailure {
  switch (error._tag) {
    case "GitHubCliMissingError":
      return { reason: "missing-tool" };
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubApiAuthenticationError":
      return { reason: "unauthenticated" };
    case "GitHubApiRateLimitError":
      return {
        reason: "rate-limited",
        ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
      };
    case "SourceControlRateLimitPausedError":
      return { reason: "rate-limited", retryAt: error.retryAt };
    case "GitHubApiNotFoundError":
      return { reason: "not-found" };
    case "GitHubApiResponseError":
      // GraphQL can refuse access on HTTP 200. Mixed transient errors still merit a retry.
      return {
        reason:
          error.status === 403 ||
          (error.githubErrorTypes?.includes("FORBIDDEN") === true &&
            error.githubErrorTypes.every((type) => type === "FORBIDDEN" || type === "NOT_FOUND"))
            ? "forbidden"
            : "failed",
      };
    default:
      return { reason: "failed" };
  }
}

/**
 * `gh pr view --json` reports no avatar for anyone, so the ones the GraphQL read collected are
 * applied here by login. An actor already carrying one keeps it.
 *
 * A login GitHub did not answer for falls back to the picture every GitHub install serves at
 * `/<login>.png`. The lookup is one more request per repository and can be refused — a rate
 * limit, a slow host — and a face that comes and goes between two loads of the same page reads
 * as a bug in the page rather than as a request that failed quietly.
 */
function withAvatar(
  actor: PullRequestActor | null,
  avatarsByLogin: ReadonlyMap<string, string>,
  host: string,
  botLogins?: ReadonlySet<string>,
): PullRequestActor | null {
  if (actor === null) return actor;
  if (botLogins?.has(actor.login)) actor = { ...actor, isBot: true };
  if (actor.avatarUrl !== null) return actor;
  const avatarUrl = avatarsByLogin.get(actor.login) ?? loginAvatarUrl(actor.login, host);
  return avatarUrl === null ? actor : { ...actor, avatarUrl };
}

function withWorkflowApprovals(
  checks: ReadonlyArray<PullRequestCheck>,
  runs: ReadonlyArray<GitHubWorkflowRunApproval>,
  unavailable: boolean,
): ReadonlyArray<PullRequestCheck> {
  const representedRunIds = new Set<number>();
  for (const check of checks) {
    if (check.status !== "action-required" || check.url === null) continue;
    const id = workflowRunIdOf(check.url);
    if (id !== null) representedRunIds.add(Number(id));
  }
  const approvalChecks = runs
    .filter((run) => !representedRunIds.has(run.id))
    .map((run): PullRequestCheck => ({
      name: run.name,
      status: "action-required",
      description: "A maintainer must approve this workflow before it can run.",
      url: run.url,
    }));
  return [
    ...checks,
    ...approvalChecks,
    ...(unavailable
      ? [
          {
            name: "Workflow approval status",
            status: "action-required" as const,
            description: "GitHub could not determine whether workflows are awaiting approval.",
            url: null,
            placeholder: true,
          },
        ]
      : []),
  ];
}

// GitHub adds a run's check runs only as its jobs start, so a queued run can have none yet.
function withUnfinishedWorkflowRuns(
  checks: ReadonlyArray<PullRequestCheck>,
  runs: ReadonlyArray<GitHubUnfinishedWorkflowRun>,
): ReadonlyArray<PullRequestCheck> {
  const runningRunIds = new Set<number>();
  for (const check of checks) {
    if (check.status !== "pending" && check.status !== "action-required") continue;
    const id = workflowRunIdOf(check.url);
    if (id !== null) runningRunIds.add(Number(id));
  }
  return [
    ...checks,
    ...runs
      .filter((run) => !runningRunIds.has(run.id))
      .map((run): PullRequestCheck => ({
        name: run.name,
        status: run.status,
        description:
          run.status === "action-required"
            ? "This job is waiting for its environment's reviewers."
            : "This workflow run has not finished.",
        url: run.url,
      })),
  ];
}

/**
 * Null for anything that is not a plain user login: an app posts as `dependabot[bot]`, which
 * names no page, and a guessed URL that 404s is worse than the initials it would replace.
 */
export function loginAvatarUrl(login: string, host: string): string | null {
  return /^[a-z0-9][a-z0-9-]{0,38}$/iu.test(login) ? `https://${host}/${login}.png?size=80` : null;
}

export const make = Effect.gen(function* () {
  const cli = yield* GitHubPullRequestCli.GitHubPullRequestCli;

  const fail =
    (operation: string, singleWrite = false) =>
    (error: GitHubPullRequestCli.GitHubPullRequestCliError) =>
      new PullRequestProviderError({
        provider: "github",
        operation,
        ...gitHubProviderFailure(error),
        ...(singleWrite && isGitHubRequestRejected(error) ? { writeRejected: true } : {}),
        detail: error.message,
        cause: error,
      });

  type NumberedRef = ProviderRepositoryRef & { readonly number: number };
  const isRateLimited = (error: GitHubPullRequestCli.GitHubPullRequestCliError) =>
    error._tag === "GitHubApiRateLimitError" || error._tag === "SourceControlRateLimitPausedError";

  const readApprovals = (
    input: NumberedRef,
    pullRequest: GitHubPullRequestCore,
  ): Effect.Effect<
    { readonly runs: ReadonlyArray<GitHubWorkflowRunApproval>; readonly unavailable: boolean },
    GitHubPullRequestCli.GitHubPullRequestCliError
  > => {
    if (pullRequest.state !== "open" || pullRequest.workflowRuns?.awaitingApproval === false) {
      return Effect.succeed({ runs: [], unavailable: false });
    }
    if (pullRequest.headSha == null || pullRequest.headRepositoryOwner == null) {
      return Effect.succeed({ runs: [], unavailable: true });
    }
    return cli
      .listWorkflowRunsRequiringApproval({
        ...input,
        headSha: pullRequest.headSha,
        headBranch: pullRequest.headBranch,
        headRepositoryOwner: pullRequest.headRepositoryOwner,
        isCrossRepository: pullRequest.isCrossRepository === true,
      })
      .pipe(
        Effect.map((runs) => ({ runs, unavailable: false })),
        Effect.catchIf(
          (error) => !isRateLimited(error),
          () => Effect.succeed({ runs: [], unavailable: true }),
        ),
      );
  };

  const readUnfinishedRuns = (
    input: NumberedRef,
    pullRequest: Pick<GitHubPullRequestCore, "state" | "headSha" | "workflowRuns">,
  ) =>
    pullRequest.state !== "open" ||
    pullRequest.headSha == null ||
    pullRequest.workflowRuns?.unfinished.length === 0
      ? Effect.succeed([])
      : cli
          .listUnfinishedWorkflowRuns({
            ...input,
            headSha: pullRequest.headSha,
            runs: pullRequest.workflowRuns?.unfinished,
          })
          .pipe(
            Effect.catchIf(
              (error) => !isRateLimited(error),
              () => Effect.succeed([]),
            ),
          );

  const readChecks = Effect.fn("GitHubPullRequestProvider.readChecks")(function* (
    input: NumberedRef,
  ) {
    const pullRequest = yield* cli.getPullRequestDetail(input);
    const [approvals, unfinishedRuns] = yield* Effect.zip(
      readApprovals(input, pullRequest),
      readUnfinishedRuns(input, pullRequest),
      { concurrent: true },
    );
    const checks = withWorkflowApprovals(
      withUnfinishedWorkflowRuns(pullRequest.checks, unfinishedRuns),
      approvals.runs,
      approvals.unavailable,
    );
    const incomplete = pullRequest.checksTruncated || pullRequest.checkRulesTruncated;
    return {
      ...pullRequest,
      author: withAvatar(pullRequest.author, new Map(), input.host),
      checks: incomplete
        ? [
            ...checks,
            {
              name: "Additional checks",
              placeholder: true,
              status: "pending" as const,
              description: "GitHub returned only part of the checks or branch rules.",
              url: null,
            },
          ]
        : checks,
      ...(approvals.unavailable ? {} : { workflowApprovalsRequired: approvals.runs.length }),
    };
  });

  const provider: PullRequestProviderApi = {
    kind: "github",
    capabilities: CAPABILITIES,
    getRoutingIdentity: (input) =>
      cli.getRoutingIdentity(input).pipe(Effect.mapError(fail("routeIdentity"))),
    withVerifiedCredential: (input, use) =>
      cli
        .withVerifiedCredential(input, (identity) => use(identity).pipe(Effect.result))
        .pipe(Effect.mapError(fail("routeIdentity")), Effect.flatMap(Effect.fromResult)),

    getViewer: (input) =>
      cli
        .getViewerLogin({ cwd: input.cwd, host: input.host ?? "github.com" })
        .pipe(Effect.mapError(fail("getViewer"))),

    listChangeRequests: (input) =>
      cli
        .listPullRequests({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          state: input.state,
          involvement: input.involvement,
          viewer: input.viewer,
          limit: input.limit,
          query: input.query,
          cursor: input.cursor,
          filters: input.filters,
        })
        .pipe(
          Effect.mapError(fail("listChangeRequests")),
          Effect.flatMap((page) =>
            cli
              .listActorAvatars({
                cwd: input.cwd,
                repository: input.repository,
                host: input.host,
                ids: [...new Set(page.items.flatMap((item) => item.authorId ?? []))],
              })
              // A listing without faces is still a listing, so a failed lookup falls back to
              // the initials rather than taking the rows down with it.
              .pipe(
                Effect.orElseSucceed(() => new Map<string, string>()),
                Effect.map((avatarsByLogin) => ({
                  ...page,
                  items: page.items.map((item) => ({
                    ...item,
                    author: withAvatar(item.author, avatarsByLogin, input.host),
                  })),
                })),
              ),
          ),
        ),

    /**
     * The same listing for a whole host in one search. The avatar lookup the per-repository read
     * needs is not here: a search reports an author's picture itself, so a face costs no request
     * of its own — `withAvatar` still stands behind it for the login GitHub answered nothing for.
     */
    listChangeRequestsAcross: (input) =>
      cli
        .searchPullRequests({
          cwd: input.cwd,
          host: input.host,
          repositories: input.repositories,
          state: input.state,
          involvement: input.involvement,
          viewer: input.viewer,
          limit: input.limit,
          query: input.query,
          cursor: input.cursor,
          filters: input.filters,
        })
        .pipe(
          Effect.mapError(fail("listChangeRequestsAcross")),
          Effect.map((batch) => ({
            truncated: batch.truncated,
            items: batch.items.map((item) => ({
              ...item,
              author: withAvatar(item.author, new Map<string, string>(), input.host),
            })),
          })),
        ),

    listChangeRequestStats: (input) =>
      cli
        .listPullRequestStats({
          cwd: input.cwd,
          host: input.host,
          changeRequests: input.changeRequests,
        })
        .pipe(Effect.mapError(fail("listChangeRequestStats"))),

    getChangeRequestSummary: (input) =>
      cli.getPullRequestSummary(input).pipe(
        // `gh pr view` names the author without an avatar; the login-shaped URL every user
        // has stands in, without the second request the listing spends on it.
        Effect.map((summary) => ({
          ...summary,
          ...(summary.author === undefined
            ? {}
            : { author: withAvatar(summary.author, new Map(), input.host) }),
        })),
        Effect.mapError(fail("getChangeRequestSummary")),
      ),

    getChangeRequestStack: (input) =>
      cli.getPullRequestStack(input).pipe(Effect.mapError(fail("getChangeRequestStack"))),

    getChangeRequestWatchFingerprint: (input) =>
      cli
        .getPullRequestWatchFingerprint(input)
        .pipe(Effect.mapError(fail("getChangeRequestWatchFingerprint"))),

    getChangeRequestPreview: (input) =>
      cli.getPullRequestPreview(input).pipe(Effect.mapError(fail("getChangeRequestPreview"))),

    getChangeRequestChecks: (input) =>
      cli.revalidateChecks(input, readChecks(input)).pipe(
        Effect.map(({ state, checks }) => ({ state, checks })),
        Effect.mapError(fail("getChangeRequestChecks")),
      ),

    getChangeRequest: (input) =>
      readChecks(input).pipe(
        Effect.map((pullRequest): ProviderChangeRequestDetail => ({
          ...pullRequest,
          author: withAvatar(pullRequest.author, new Map<string, string>(), input.host),
          reviewers: pullRequest.reviewRequestLogins.map((login) => ({
            login,
            name: null,
            avatarUrl: null,
          })),
          mergeCapabilities: pullRequest.viewerAccess.mergeCapabilities,
          viewerPermissions: gitHubViewerPermissions({
            ...pullRequest.viewerAccess,
            canUpdateBranch: pullRequest.comparison?.viewerCanUpdate === true,
          }),
          baseComparison:
            pullRequest.comparison === null || pullRequest.comparison.behindBy === null
              ? "unknown"
              : pullRequest.comparison.behindBy > 0
                ? "behind"
                : "up-to-date",
          ...(pullRequest.comparison?.behindBy == null
            ? {}
            : { behindBy: pullRequest.comparison.behindBy }),
        })),
        Effect.mapError(fail("getChangeRequest")),
      ),

    getChangeRequestActivity: (input, mode) =>
      mode !== undefined
        ? cli
            .getPullRequestConversation(input, mode === "conversation" ? undefined : mode)
            .pipe(Effect.mapError(fail("getPullRequestActivity")))
        : Effect.all(
            [
              cli.getPullRequestActivity(input),
              // Line comments live on review threads, which `gh pr view --json` cannot reach. A
              // GraphQL hiccup degrades to a truncated conversation rather than blanking activity.
              cli.listReviewThreadComments(input).pipe(
                Effect.orElseSucceed(() => ({
                  comments: [],
                  dismissalsByReviewId: new Map<string, string>(),
                  reactions: [],
                  reactionsById: new Map<string, ReadonlyArray<PullRequestReaction>>(),
                  editedAtById: new Map<string, string>(),
                  reviewThreads: [],
                  commentCount: 0,
                  truncated: true,
                  reviewThreadsTruncated: true,
                  reviewers: [],
                  avatarsByLogin: new Map<string, string>(),
                  botLogins: new Set<string>(),
                  commitStats: new Map<
                    string,
                    { readonly additions: number; readonly deletions: number }
                  >(),
                  commits: [],
                  viewer: { canUpdate: true, didAuthor: false },
                })),
              ),
            ],
            { concurrency: 2 },
          ).pipe(
            Effect.mapError(fail("getChangeRequestActivity")),
            Effect.map(([pullRequest, reviewThreads]): ProviderChangeRequestActivity => ({
              author: withAvatar(
                pullRequest.author,
                reviewThreads.avatarsByLogin,
                input.host,
                reviewThreads.botLogins,
              ),
              reviewers: reviewThreads.reviewers,
              reactions: reviewThreads.reactions,
              commits: (reviewThreads.commits.length > 0
                ? reviewThreads.commits
                : pullRequest.commits
              ).map((commit) => ({
                ...commit,
                ...reviewThreads.commitStats.get(commit.oid),
                authors: commit.authors?.map(
                  (author) =>
                    withAvatar(
                      author,
                      reviewThreads.avatarsByLogin,
                      input.host,
                      reviewThreads.botLogins,
                    ) ?? author,
                ),
              })),
              comments: [...pullRequest.comments, ...reviewThreads.comments]
                .map((comment) => ({
                  ...comment,
                  body: reviewBody(comment, reviewThreads.dismissalsByReviewId),
                  author: withAvatar(
                    comment.author,
                    reviewThreads.avatarsByLogin,
                    input.host,
                    reviewThreads.botLogins,
                  ),
                  // A comment out of `gh pr view --json` carries none of its own: that read
                  // reports no reaction at all, so they arrive from the GraphQL page by node id.
                  reactions: comment.reactions ?? reviewThreads.reactionsById.get(comment.id) ?? [],
                  editedAt: reviewThreads.editedAtById.get(comment.id) ?? comment.editedAt ?? null,
                }))
                .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt)),
              // Preserve the host count if a capped conversation stopped before its last page.
              commentCount:
                Math.max(pullRequest.commentCount ?? 0, pullRequest.comments.length) +
                reviewThreads.commentCount,
              commentsTruncated: pullRequest.truncated === true || reviewThreads.truncated,
              ...(reviewThreads.reviewThreadsTruncated === undefined
                ? {}
                : { reviewThreadsTruncated: reviewThreads.reviewThreadsTruncated }),
              reviewThreads: reviewThreads.reviewThreads.map((thread) => ({
                ...thread,
                comments: thread.comments.map((comment) => ({
                  ...comment,
                  author: withAvatar(
                    comment.author,
                    reviewThreads.avatarsByLogin,
                    input.host,
                    reviewThreads.botLogins,
                  ),
                })),
              })),
            })),
          ),

    getReviewThreadComments: (input, mode) =>
      cli
        .getReviewThreadComments(input, mode)
        .pipe(Effect.mapError(fail("getReviewThreadComments"))),

    getViewerPermissions: (input) => {
      const lightAccess = cli
        .getViewerAccess({ ...input, allowReserve: true })
        .pipe(Effect.map((access) => gitHubViewerPermissions(access)));
      if (input.includeUpdateBranch === false) {
        return lightAccess.pipe(Effect.mapError(fail("getViewerPermissions")));
      }
      // The core detail already carries the viewer's access, the merge settings, and the base
      // comparison, so one read usually answers what used to take three. When that heavier read
      // fails, the light access read still answers, withholding only update-branch.
      return cli.getPullRequestDetail(input).pipe(
        Effect.provideService(AllowGitHubReserve, true),
        Effect.map((pullRequest) =>
          gitHubViewerPermissions({
            ...pullRequest.viewerAccess,
            canUpdateBranch:
              pullRequest.state === "open" && pullRequest.comparison?.viewerCanUpdate === true,
          }),
        ),
        Effect.catchIf(
          (error) =>
            error._tag !== "GitHubApiRateLimitError" &&
            error._tag !== "SourceControlRateLimitPausedError",
          () => lightAccess,
        ),
        Effect.mapError(fail("getViewerPermissions")),
      );
    },

    getDiff: (input) => cli.getPullRequestDiff(input).pipe(Effect.mapError(fail("getDiff"))),

    getDiffFileContents: (input) =>
      cli.getPullRequestDiffFileContents(input).pipe(Effect.mapError(fail("getDiffFileContents"))),

    getFilesViewed: (input) =>
      cli.getPullRequestFilesViewed(input).pipe(Effect.mapError(fail("getFilesViewed"))),

    setFilesViewed: (input) =>
      cli.setPullRequestFilesViewed(input).pipe(Effect.mapError(fail("setFilesViewed"))),

    completions: (input) => cli.completions(input).pipe(Effect.mapError(fail("completions"))),
    listReviewerCandidates: (input) =>
      cli.listReviewerCandidates(input).pipe(Effect.mapError(fail("listReviewerCandidates"))),

    setReviewerRequest: (input) =>
      cli
        .setReviewerRequest({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          reviewers: input.reviewers,
          requested: input.requested,
        })
        .pipe(Effect.mapError(fail("setReviewerRequest"))),

    listLabelCandidates: (input) =>
      cli.listLabelCandidates(input).pipe(Effect.mapError(fail("listLabelCandidates"))),

    setLabels: (input) =>
      cli
        .setLabels({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          labels: input.labels,
          applied: input.applied,
        })
        .pipe(Effect.mapError(fail("setLabels"))),

    runAction: (input) =>
      cli
        .runPullRequestAction({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          action: input.action,
          ...(input.stackNumber === undefined ? {} : { stackNumber: input.stackNumber }),
          ...(input.expectedStackHeads === undefined
            ? {}
            : { expectedStackHeads: input.expectedStackHeads }),
          ...(input.mergeMethod === undefined ? {} : { mergeMethod: input.mergeMethod }),
          ...(input.updateMethod === undefined ? {} : { updateMethod: input.updateMethod }),
          ...(input.removeAgentCreditsOnMerge ? { removeAgentCreditsOnMerge: true } : {}),
        })
        // A stack or a batch of workflow approvals may have made some changes already.
        .pipe(
          Effect.mapError(
            fail(
              "runAction",
              input.stackNumber === undefined && input.action !== "approve-workflows",
            ),
          ),
        ),

    updateChangeRequest: (input) =>
      cli
        .updatePullRequest({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.body === undefined ? {} : { body: input.body }),
        })
        .pipe(Effect.mapError(fail("updateChangeRequest"))),

    comment: (input) =>
      cli.commentOnPullRequest(input).pipe(Effect.mapError(fail("comment", true))),

    updateComment: (input) =>
      cli
        .updateComment({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          commentId: input.commentId,
          kind: input.kind,
          body: input.body,
        })
        .pipe(Effect.mapError(fail("updateComment"))),

    submitReview: (input) => cli.submitReview(input).pipe(Effect.mapError(fail("submitReview"))),

    replyToThread: (input) =>
      cli
        .replyToReviewThread({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          threadId: input.threadId,
          body: input.body,
        })
        .pipe(Effect.mapError(fail("replyToThread"))),

    setReaction: (input) =>
      cli
        .setReaction({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          ...(input.subjectId === undefined ? {} : { subjectId: input.subjectId }),
          content: input.content,
          reacted: input.reacted,
        })
        .pipe(Effect.mapError(fail("setReaction"))),

    setThreadResolution: (input) =>
      cli
        .setReviewThreadResolution({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          threadId: input.threadId,
          resolved: input.resolved,
        })
        .pipe(Effect.mapError(fail("setThreadResolution"))),
  };

  return provider;
});
