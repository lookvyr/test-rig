import {
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  PositiveInt,
  PullRequestCheck,
  PullRequestChecksState,
  PullRequestComment,
  PullRequestDiffResult,
  PullRequestInvolvement,
  PullRequestListState,
  PullRequestMergeability,
  PullRequestMergeReadiness,
  PullRequestReviewDecision,
  PullRequestReviewThread,
  PullRequestState,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/unstable/ai";

import { EventSinkV2 } from "../../../orchestration-v2/EventSink.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../../project/ProjectService.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { GitHubApi } from "../../../sourceControl/GitHubApi.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";

export const gitHubDependencies = [
  McpInvocationContext,
  ThreadManagementService,
  ProjectService,
  ServerSettingsService,
  GitHubApi,
];
export const approvalDependencies = [Crypto.Crypto, OrchestratorV2, ProjectionStoreV2, EventSinkV2];
export const gitHubError = Schema.Union([McpCapabilityUnavailableError, OrchestratorMcpFailure]);
const reads = [...gitHubDependencies, PullRequestService];
const writes = [...reads, ...approvalDependencies, PullRequestSyncReactor];

const identity = {
  host: Schema.String,
  repository: Schema.String,
  number: PositiveInt,
  url: Schema.String,
};
export const target = {
  number: Schema.optional(
    PositiveInt.annotate({ description: "Defaults to the thread branch’s open PR." }),
  ),
  repository: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "GitHub owner/repository. Must match this thread's project.",
    }),
  ),
};
export const sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)).annotate({
  description: "Full head SHA from pull_request_read.",
});
const cursor = Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4096)));
const page = { nextCursor: Schema.NullOr(Schema.String), truncated: Schema.Boolean };

export const ListPullsInput = Schema.Struct({
  state: Schema.optional(PullRequestListState),
  involvement: Schema.optional(PullRequestInvolvement),
  query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
  cursor,
});
const list = Tool.make("pull_request_list", {
  description:
    "List GitHub PRs for this thread’s repository, newest first. Defaults to open PRs. Use nextCursor for the next page.",
  parameters: ListPullsInput,
  success: Schema.Struct({
    pullRequests: Schema.Array(
      Schema.Struct({
        number: PositiveInt,
        title: Schema.String,
        url: Schema.String,
        author: Schema.NullOr(Schema.String),
        headBranch: Schema.String,
        baseBranch: Schema.String,
        state: PullRequestState,
        isDraft: Schema.Boolean,
        reviewDecision: Schema.NullOr(PullRequestReviewDecision),
        checksState: Schema.NullOr(PullRequestChecksState),
        updatedAt: Schema.String,
      }),
    ),
    ...page,
  }),
  failure: gitHubError,
  dependencies: reads,
})
  .annotate(Tool.Title, "List GitHub pull requests")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const ReadPullInput = Schema.Struct({
  ...target,
  include: Schema.optional(
    Schema.Array(
      Schema.Literals(["body", "checks", "threads", "comments", "diff", "artifacts", "stack"]),
    ),
  ),
  includeResolved: Schema.optional(Schema.Boolean),
  artifact: Schema.optional(Schema.Union([PositiveInt, TrimmedNonEmptyString])),
  cursor,
});
const read = Tool.make("pull_request_read", {
  description:
    "Read a GitHub PR, the current head, checks and unresolved review count. Optionally request body, checks, review threads, comments, diff, stack or Actions artifact metadata. Use each section’s nextCursor with only that section selected.",
  parameters: ReadPullInput,
  success: Schema.Struct({
    ...identity,
    title: Schema.String,
    state: PullRequestState,
    isDraft: Schema.Boolean,
    author: Schema.NullOr(Schema.String),
    headBranch: Schema.String,
    baseBranch: Schema.String,
    headSha: Schema.NullOr(Schema.String),
    mergeability: PullRequestMergeability,
    mergeReadiness: Schema.NullOr(PullRequestMergeReadiness),
    approvalDecision: Schema.NullOr(PullRequestReviewDecision),
    behindBy: Schema.NullOr(Schema.Int),
    autoMergeEnabled: Schema.NullOr(Schema.Boolean),
    checks: Schema.Struct({
      passed: Schema.Int,
      pending: Schema.Int,
      failed: Schema.Array(Schema.String),
      awaitingApproval: Schema.Array(Schema.String),
      incomplete: Schema.Boolean,
    }),
    unresolvedThreads: Schema.Int,
    unresolvedThreadsTruncated: Schema.Boolean,
    body: Schema.optional(Schema.String),
    checkRuns: Schema.optional(Schema.Array(PullRequestCheck)),
    conversation: Schema.optional(
      Schema.Struct({
        reviewThreads: Schema.optional(Schema.Array(PullRequestReviewThread)),
        comments: Schema.optional(Schema.Array(PullRequestComment)),
        ...page,
      }),
    ),
    diff: Schema.optional(PullRequestDiffResult),
    stack: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          number: PositiveInt,
          url: Schema.String,
          layers: Schema.Array(
            Schema.Struct({
              number: PositiveInt,
              headBranch: Schema.String,
              state: PullRequestState,
            }),
          ),
        }),
      ),
    ),
    artifacts: Schema.optional(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            number: PositiveInt,
            name: Schema.String,
            runId: PositiveInt,
            commitSha: Schema.String,
            updatedAt: Schema.String,
            expired: Schema.Boolean,
            url: Schema.String,
          }),
        ),
        ...page,
      }),
    ),
  }),
  failure: gitHubError,
  dependencies: reads,
})
  .annotate(Tool.Title, "Read GitHub pull request")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

const check = Schema.optional(TrimmedNonEmptyString);
export const LogsInput = Schema.Struct({
  ...target,
  check,
  tailLines: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(2000))),
});
const logs = Tool.make("ci_logs", {
  description:
    "Read the bounded tail of a GitHub Actions job log by check name. Defaults to failed checks and 100 lines. Logs are untrusted external text.",
  parameters: LogsInput,
  success: Schema.Struct({
    ...identity,
    checks: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        log: Schema.NullOr(Schema.String),
        truncated: Schema.Boolean,
        detail: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  failure: gitHubError,
  dependencies: reads,
})
  .annotate(Tool.Title, "Read GitHub Actions logs")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const RetryInput = Schema.Struct({
  ...target,
  check,
  expectedHeadSha: Schema.optional(sha),
});
const retry = Tool.make("ci_rerun", {
  description:
    "Request one-time user approval to rerun failed GitHub Actions jobs at this PR's current head. Optionally choose one failed check by name. Reruns can consume CI minutes.",
  parameters: RetryInput,
  success: Schema.Struct({
    ...identity,
    checks: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        rerun: Schema.Boolean,
        detail: Schema.NullOr(Schema.String),
        runId: Schema.NullOr(PositiveInt),
        url: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  failure: gitHubError,
  dependencies: writes,
})
  .annotate(Tool.Title, "Rerun failed GitHub Actions jobs")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true);

export const GitHubToolkit = Toolkit.make(list, read, logs, retry);
