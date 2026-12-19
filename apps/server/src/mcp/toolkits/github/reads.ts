import { type PullRequestActivity, type PullRequestCheck, PositiveInt } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import { requireGitHubEnabled } from "./access.ts";
import {
  currentHead,
  failed,
  gitHubContext,
  invalid,
  json,
  readPull,
  type Repository,
} from "./client.ts";
import type { ListPullsInput, ReadPullInput } from "./tools.ts";

export const listPulls = Effect.fn("GitHubTools.listPulls")(function* (
  input: typeof ListPullsInput.Type,
) {
  const { repo } = yield* gitHubContext();
  const service = yield* PullRequestService;
  const key = `${repo.host} ${repo.repository}`;
  const result = yield* service
    .list({
      projectId: repo.projectId,
      host: repo.host,
      state: input.state ?? "open",
      involvement: input.involvement ?? "all",
      limit: input.limit ?? 30,
      ...(input.query ? { query: input.query } : {}),
      ...(input.cursor ? { cursors: { [key]: input.cursor } } : {}),
    })
    .pipe(Effect.mapError(() => failed("GitHub could not list this project's pull requests.")));
  if (result.errors.length)
    return yield* failed(
      "The GitHub repository could not be listed. Check authentication and project access.",
    );
  return {
    pullRequests: result.entries
      .filter(
        (entry) =>
          entry.provider === "github" &&
          entry.projectId === repo.projectId &&
          entry.host === repo.host &&
          entry.repository.toLowerCase() === repo.repository,
      )
      .map((entry) => ({
        number: entry.number,
        title: entry.title,
        url: entry.url,
        author: entry.author?.login ?? null,
        headBranch: entry.headBranch,
        baseBranch: entry.baseBranch,
        state: entry.state,
        isDraft: entry.isDraft,
        reviewDecision: entry.reviewDecision ?? null,
        checksState: entry.checksState ?? null,
        updatedAt: entry.updatedAt,
      })),
    truncated: result.truncated,
    nextCursor: result.nextCursors[key] ?? null,
  };
});

const runs = json(
  Schema.Struct({
    total_count: Schema.Int,
    workflow_runs: Schema.Array(Schema.Struct({ id: PositiveInt, head_sha: Schema.String })),
  }),
);
const artifacts = json(
  Schema.Struct({
    total_count: Schema.Int,
    artifacts: Schema.Array(
      Schema.Struct({
        id: PositiveInt,
        name: Schema.String,
        updated_at: Schema.String,
        expired: Schema.Boolean,
      }),
    ),
  }),
);

const readArtifacts = Effect.fn("GitHubTools.readArtifacts")(function* (
  repo: Repository,
  headSha: string,
  input: typeof ReadPullInput.Type,
) {
  // A two-part cursor advances through runs, then through a large run's artifact pages.
  const match = /^artifacts:(\d{1,6}):(\d{1,6})$/u.exec(input.cursor ?? "artifacts:1:1");
  if (!match || !Number(match[1]) || !Number(match[2]))
    return yield* invalid("Invalid artifact cursor.");
  let runOffset = Number(match[1]);
  let page = Number(match[2]);
  const result = yield* runs(
    repo,
    "listHeadRuns",
    `actions/runs?head_sha=${headSha}&per_page=10&page=${Math.floor((runOffset - 1) / 10) + 1}`,
  );
  const items: Array<{
    number: number;
    name: string;
    runId: number;
    commitSha: string;
    updatedAt: string;
    expired: boolean;
    url: string;
  }> = [];
  for (const run of result.workflow_runs.slice((runOffset - 1) % 10)) {
    if (run.head_sha !== headSha)
      return yield* failed("GitHub returned a run from another revision.");
    const batch = yield* artifacts(
      repo,
      "listRunArtifacts",
      `actions/runs/${run.id}/artifacts?per_page=50&page=${page}`,
    );
    for (const item of batch.artifacts) {
      if (
        input.artifact !== undefined &&
        input.artifact !== item.name &&
        input.artifact !== item.id
      )
        continue;
      items.push({
        number: item.id,
        name: item.name,
        runId: run.id,
        commitSha: headSha,
        updatedAt: item.updated_at,
        expired: item.expired,
        url: `https://${repo.host}/${repo.repository}/actions/runs/${run.id}/artifacts/${item.id}`,
      });
    }
    if (batch.total_count > page * 50) {
      page++;
      break;
    }
    runOffset++;
    page = 1;
    if (items.length >= 50) break;
  }
  const more = result.workflow_runs.length > 0 && runOffset <= result.total_count;
  return { items, nextCursor: more ? `artifacts:${runOffset}:${page}` : null, truncated: more };
});

function checkSummary(checks: ReadonlyArray<PullRequestCheck>) {
  const real = checks.filter((check) => !check.placeholder);
  return {
    passed: real.filter((check) => check.status === "success").length,
    pending: real.filter((check) => check.status === "pending").length,
    failed: real
      .filter((check) => check.status === "failure" || check.status === "cancelled")
      .map((check) => check.name),
    awaitingApproval: real
      .filter((check) => check.status === "action-required")
      .map((check) => check.name),
    incomplete: checks.length !== real.length,
  };
}

const conversation = (activity: PullRequestActivity, input: typeof ReadPullInput.Type) =>
  Effect.gen(function* () {
    const include = input.include ?? [];
    const offset =
      input.cursor === undefined ? 0 : Number(/^conversation:(\d{1,8})$/u.exec(input.cursor)?.[1]);
    if (!Number.isSafeInteger(offset)) return yield* invalid("Invalid conversation cursor.");
    const allThreads = include.includes("threads")
      ? activity.reviewThreads.filter((thread) => input.includeResolved || !thread.isResolved)
      : [];
    const allComments = include.includes("comments") ? activity.comments : [];
    const end = offset + 20;
    const more = Math.max(allThreads.length, allComments.length) > end;
    return {
      ...(include.includes("threads") ? { reviewThreads: allThreads.slice(offset, end) } : {}),
      ...(include.includes("comments") ? { comments: allComments.slice(offset, end) } : {}),
      truncated: more || activity.commentsTruncated || !!activity.reviewThreadsTruncated,
      nextCursor: more ? `conversation:${end}` : null,
    };
  });

export const readPullRequest = Effect.fn("GitHubTools.readPullRequest")(function* (
  input: typeof ReadPullInput.Type,
) {
  const ctx = yield* gitHubContext(false, input);
  const include = input.include ?? [];
  const discussion = include.includes("threads") || include.includes("comments");
  const wantsArtifacts = include.includes("artifacts") || input.artifact !== undefined;
  if (
    input.cursor &&
    [discussion, wantsArtifacts, include.includes("diff")].filter(Boolean).length !== 1
  )
    return yield* invalid("Pass only one paged section with a cursor.");
  const { service, detail, ref, pr } = yield* readPull(ctx, input);
  yield* requireGitHubEnabled;
  const activity = yield* service
    .activity(ref)
    .pipe(Effect.mapError(() => failed("GitHub could not read PR comments and review threads.")));
  const summary = checkSummary(detail.checks);
  const unresolved = activity.reviewThreads.filter((thread) => !thread.isResolved);
  const conversationPage = discussion ? yield* conversation(activity, input) : undefined;
  const diff = include.includes("diff")
    ? yield* service
        .diff({ ...ref, ...(input.cursor ? { cursor: input.cursor } : {}) })
        .pipe(Effect.mapError(() => failed("GitHub could not read this diff page.")))
    : undefined;
  const stack = include.includes("stack")
    ? yield* service
        .stack(ref, { includeDetails: true })
        .pipe(Effect.mapError(() => failed("GitHub could not read this PR stack.")))
    : undefined;
  const files = wantsArtifacts
    ? yield* readArtifacts(ctx.repo, yield* currentHead(detail), input)
    : undefined;
  return {
    ...pr,
    title: detail.title,
    state: detail.state,
    isDraft: detail.isDraft,
    author: detail.author?.login ?? null,
    headBranch: detail.headBranch,
    baseBranch: detail.baseBranch,
    headSha: detail.headSha ?? null,
    mergeability: detail.mergeability,
    mergeReadiness: detail.mergeReadiness ?? null,
    approvalDecision: detail.approvalDecision ?? null,
    behindBy: detail.behindBy ?? null,
    autoMergeEnabled: detail.autoMergeEnabled ?? null,
    checks: summary,
    unresolvedThreads: unresolved.length,
    unresolvedThreadsTruncated: activity.reviewThreadsTruncated ?? activity.commentsTruncated,
    ...(include.includes("body") ? { body: detail.body } : {}),
    ...(include.includes("checks") ? { checkRuns: detail.checks } : {}),
    ...(conversationPage ? { conversation: conversationPage } : {}),
    ...(diff ? { diff } : {}),
    ...(stack !== undefined ? { stack } : {}),
    ...(files ? { artifacts: files } : {}),
  };
});
