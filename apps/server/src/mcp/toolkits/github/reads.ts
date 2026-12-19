import { type PullRequestActivity, type PullRequestCheck, PositiveInt } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { GitHubApi } from "../../../sourceControl/GitHubApi.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import { requireGitHubEnabled } from "./access.ts";
import {
  currentHead,
  failed,
  gitHubContext,
  invalid,
  decode,
  gitHubFailure,
  staleHead,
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

const artifactPage = decode(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        number: PositiveInt,
        name: Schema.String,
        type: Schema.String,
        body: Schema.String,
        commit_oid: Schema.NullOr(Schema.String),
        updated_at: Schema.String,
      }),
    ),
  ),
);
const artifactCursor = Schema.fromJsonString(
  Schema.Struct({
    number: PositiveInt,
    headSha: Schema.String,
    page: PositiveInt.check(Schema.isLessThanOrEqualTo(1000000)),
    artifact: Schema.optional(Schema.Union([PositiveInt, Schema.String])),
  }),
);
const encodeCursor = Schema.encodeSync(artifactCursor);
const decodeCursor = Schema.decodeUnknownEffect(artifactCursor);

const readArtifacts = Effect.fn("GitHubTools.readArtifacts")(function* (
  repo: Repository,
  number: number,
  headSha: string,
  input: typeof ReadPullInput.Type,
) {
  let page = 1;
  let selector = input.artifact;
  if (input.cursor !== undefined) {
    if (!input.cursor.startsWith("artifacts:"))
      return yield* invalid("Invalid PR artifact cursor.");
    const cursor = yield* decodeCursor(input.cursor.slice("artifacts:".length)).pipe(
      Effect.mapError(() => invalid("Invalid PR artifact cursor.")),
    );
    if (cursor.number !== number || cursor.headSha !== headSha) return yield* staleHead();
    if (selector !== undefined && cursor.artifact !== selector)
      return yield* invalid("The selected artifact changed.");
    page = cursor.page;
    selector = cursor.artifact;
  }
  yield* requireGitHubEnabled;
  // PR reports have a number, type and text body. They are separate from
  // the downloadable archives of an Actions workflow run.
  const result = yield* (yield* GitHubApi)
    .rest({
      host: repo.host,
      operation: "getPullRequestArtifacts",
      path: `repos/${repo.repository}/pulls/${number}/artifacts?per_page=5&page=${page}&commit_oid=${headSha}`,
      maxResponseBytes: 64 * 1024 * 1024,
    })
    .pipe(Effect.result);
  if (result._tag === "Failure") {
    const error = result.failure;
    if (
      error._tag === "GitHubApiNotFoundError" ||
      (error._tag === "GitHubApiResponseError" && error.status === 403)
    )
      return undefined;
    return yield* gitHubFailure(error);
  }
  const response = result.success;
  if (response.truncated || response.invalidUtf8)
    return yield* failed("GitHub returned an unreadable PR artifact page.");
  const rows = yield* artifactPage(response.body);
  if (rows.some((item) => item.commit_oid !== null && item.commit_oid !== headSha))
    return yield* staleHead();
  const selected =
    selector === undefined
      ? rows
      : rows.filter((row) => row.number === selector || row.name === selector).slice(0, 1);
  const items = selected.map((item) => ({
    number: item.number,
    name: item.name,
    type: item.type,
    commitSha: item.commit_oid,
    updatedAt: item.updated_at,
    ...(selector === undefined
      ? {}
      : {
          body: item.body.slice(0, 32000).toWellFormed(),
          truncated: item.body.length > 32000,
        }),
  }));
  const more =
    response.headers.link?.includes('rel="next"') === true &&
    (selector === undefined || items.length === 0);
  return {
    items,
    truncated: more,
    nextCursor: more
      ? "artifacts:" + encodeCursor({ number, headSha, page: page + 1, artifact: selector })
      : null,
  };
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
  const wantsArtifacts =
    include.includes("artifacts") ||
    input.artifact !== undefined ||
    input.cursor?.startsWith("artifacts:") === true;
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
    ? yield* readArtifacts(ctx.repo, pr.number, yield* currentHead(detail), input)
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
