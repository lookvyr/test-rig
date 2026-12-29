import {
  McpCapabilityUnavailableError,
  PositiveInt,
  ThreadId,
  OrchestratorMcpFailure,
  PullRequestState,
  PullRequestChecksState,
  PullRequestWatchUntil,
  ThreadPullRequestLinkSource,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/unstable/ai/McpSchema";
import * as Tool from "effect/unstable/ai/Tool";
import * as Toolkit from "effect/unstable/ai/Toolkit";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../../project/ProjectService.ts";

import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";

const dependencies = [
  ThreadManagementService,
  PullRequestSyncReactor,
  ServerSettingsService,
  McpInvocationContext.McpInvocationContext,
  Orchestrator.OrchestratorV2,
  ProjectService.ProjectService,
];

/**
 * Either the pull request's URL or its repository and number. Both forms
 * resolve to the same host-level identity, so the agent can pass whichever
 * the host CLI handed back.
 */
const threadId = Schema.optional(
  ThreadId.annotate({ description: "The target thread. Defaults to this thread." }),
);

export const PullRequestTargetInput = Schema.Struct({
  threadId,
  url: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "The pull request's web URL, for example https://github.com/owner/repo/pull/123. Preferred when you have it; host, repository and number are read from it.",
    }),
  ),
  repository: Schema.optional(
    TrimmedNonEmptyString.check(
      Schema.makeFilter((value) =>
        value.includes("://") || value.startsWith("//")
          ? "repository must be a path below the host, such as owner/repo. Pass a full pull request URL in url instead."
          : true,
      ),
    ).annotate({
      description:
        "GitHub repository path, for example owner/repo. Defaults to the target thread’s GitHub repository.",
    }),
  ),
  number: Schema.optional(
    PositiveInt.annotate({
      description: "PR number when no URL is supplied.",
    }),
  ),
  host: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Host the repository lives on, for example github.com. Defaults to the host of this thread's project.",
    }),
  ),
});
export type PullRequestTargetInput = typeof PullRequestTargetInput.Type;

export class PullRequestUrlInvalidError extends Schema.TaggedError<PullRequestUrlInvalidError>()(
  "PullRequestUrlInvalidError",
  {},
) {
  override get message(): string {
    return "This is not a recognised pull request URL. Pass repository and number instead.";
  }
}

export class PullRequestTargetIncompleteError extends Schema.TaggedError<PullRequestTargetIncompleteError>()(
  "PullRequestTargetIncompleteError",
  {},
) {
  override get message(): string {
    return "Pass either url, or both repository and number.";
  }
}

export class PullRequestHostRequiredError extends Schema.TaggedError<PullRequestHostRequiredError>()(
  "PullRequestHostRequiredError",
  {},
) {
  override get message(): string {
    return "This thread's project has no recognised remote. Pass host or url.";
  }
}

export class PullRequestThreadNotFoundError extends Schema.TaggedError<PullRequestThreadNotFoundError>()(
  "PullRequestThreadNotFoundError",
  { threadId: Schema.String },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found.`;
  }
}

export class PullRequestLinkFailedError extends Schema.TaggedError<PullRequestLinkFailedError>()(
  "PullRequestLinkFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not link the pull request.";
  }
}

export class PullRequestUnlinkFailedError extends Schema.TaggedError<PullRequestUnlinkFailedError>()(
  "PullRequestUnlinkFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not unlink the pull request.";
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

export class PullRequestListFailedError extends Schema.TaggedError<PullRequestListFailedError>()(
  "PullRequestListFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not list the pull request.";
  }
}

export const PullRequestToolError = Schema.Union([
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  PullRequestUrlInvalidError,
  PullRequestTargetIncompleteError,
  PullRequestBranchHasNoneError,
  PullRequestHostRequiredError,
  PullRequestThreadNotFoundError,
  PullRequestLinkFailedError,
  PullRequestUnlinkFailedError,
  PullRequestListFailedError,
  PullRequestWatchFailedError,
  PullRequestWatchFromSubagentError,
]);
export type PullRequestToolError = typeof PullRequestToolError.Type;

const PullRequestIdentity = {
  host: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  url: Schema.String,
};

export const CHILD_PULL_REQUEST_REPORT_NEXT =
  "End your reply with PR <full URL>, head <SHA>, checks and reviews <state>. Your parent handles the watch.";
export const OPENED_PULL_REQUEST_NEXT =
  "Test Rig linked the PR. If the user wants no links, unlink it. If they want the thread open after merge, call unlink_pull_request and t3_thread_organize with action unsettle before merging.";
export const UNLINKED_PULL_REQUEST_NEXT =
  "Leave the PR unlinked. If the user wants this thread open after merging, call t3_thread_organize with action unsettle before merging.";

export const LinkPullRequestResult = Schema.Struct({
  ...PullRequestIdentity,
  alreadyLinked: Schema.Boolean,
  next: Schema.optional(Schema.String),
});
export type LinkPullRequestResult = typeof LinkPullRequestResult.Type;

export const UnlinkPullRequestResult = Schema.Struct({
  host: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  wasLinked: Schema.Boolean,
  next: Schema.optional(Schema.String),
});
export type UnlinkPullRequestResult = typeof UnlinkPullRequestResult.Type;

export const WatchPullRequestResult = Schema.Struct({
  ...PullRequestIdentity,
  watching: Schema.Boolean,
  wasWatching: Schema.Boolean,
  state: Schema.optional(
    Schema.Literals(["merged", "closed"]).annotate({
      description: "The PR already ended, so nothing was watched.",
    }),
  ),
  checksState: Schema.optional(PullRequestChecksState),
  snoozedUntil: Schema.optional(
    Schema.String.annotate({
      description: "The thread stays snoozed until this time, so it is not back in the inbox yet.",
    }),
  ),
  next: Schema.optional(Schema.String),
});
export type WatchPullRequestResult = typeof WatchPullRequestResult.Type;

export const alreadyEndedWatchNext = (state: "merged" | "closed") =>
  `This PR is already ${state}, so there is nothing to watch. Report that and end your turn.`;

export const snoozedUnwatchNext = (snoozedUntil: string) =>
  `This thread stays snoozed until ${snoozedUntil}, so it is not back in the user's inbox. If you hand the work back, tell the user the thread remains snoozed.`;

export const CHECKS_ALREADY_PASSED_WATCH_NEXT =
  "Checks already pass on this head, so no wake will come for them. Act on that now. The watch still wakes you on later changes.";

export const ThreadPullRequestEntry = Schema.Struct({
  ...PullRequestIdentity,
  source: ThreadPullRequestLinkSource,
  watching: Schema.Boolean,
  state: Schema.NullOr(PullRequestState),
  title: Schema.NullOr(Schema.String),
  headBranch: Schema.NullOr(Schema.String),
  baseBranch: Schema.NullOr(Schema.String),
  isDraft: Schema.NullOr(Schema.Boolean),
  stack: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["native", "derived"]),
      /** 1-based, bottom of the stack first. */
      position: Schema.Int,
      size: Schema.Int,
    }),
  ),
});
export type ThreadPullRequestEntry = typeof ThreadPullRequestEntry.Type;

const ListThreadPullRequestsInput = Schema.Struct({
  threadId,
  states: Schema.optional(Schema.Array(PullRequestState)),
  cursor: Schema.optional(Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,8}$/u))),
});
export type ListThreadPullRequestsInput = typeof ListThreadPullRequestsInput.Type;
export const ListThreadPullRequestsResult = Schema.Struct({
  nextCursor: Schema.NullOr(Schema.String),
  pullRequests: Schema.Array(ThreadPullRequestEntry),
  chains: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["native", "derived"]),
      /** Bottom to top. */
      numbers: Schema.Array(Schema.Int),
    }),
  ),
});
export type ListThreadPullRequestsResult = typeof ListThreadPullRequestsResult.Type;

const LinkPullRequestTool = Tool.make("link_pull_request", {
  description:
    "Link each PR you create, take over or push to, including every stack layer, unless the user wants no links or the thread kept open. Skip background references and read-only reviews. Pass the full URL or repository and number. Repeating a link refreshes it.",
  parameters: PullRequestTargetInput,
  success: LinkPullRequestResult,
  failure: PullRequestToolError,
  dependencies,
})
  .annotate(Tool.Title, "Link pull request to thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const UnlinkPullRequestTool = Tool.make("unlink_pull_request", {
  description:
    "Remove a PR link from this thread. Succeeds with `wasLinked=false` when it was not linked.",
  parameters: PullRequestTargetInput,
  success: UnlinkPullRequestResult,
  failure: PullRequestToolError,
  dependencies,
})
  .annotate(Tool.Title, "Unlink pull request from thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const byRepository = {
  host: Schema.String,
  repository: Schema.String,
  numbers: Schema.Array(Schema.Int),
};
const LinkPullRequestsTool = Tool.make("link_pull_requests", {
  description:
    "Link up to 100 GitHub PRs to a thread. Repeated links refresh their snapshots. Returns invalid URLs separately.",
  parameters: Schema.Struct({
    threadId,
    urls: Schema.Array(TrimmedNonEmptyString).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
  success: Schema.Struct({
    linked: Schema.Array(Schema.Struct(byRepository)),
    alreadyLinked: Schema.Array(Schema.Struct(byRepository)),
    linkedCount: Schema.Int,
    invalidUrls: Schema.optional(Schema.Array(Schema.String)),
    next: Schema.optional(Schema.String),
  }),
  failure: PullRequestToolError,
  dependencies,
})
  .annotate(Tool.Title, "Link pull requests to thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const UnlinkPullRequestsTool = Tool.make("unlink_pull_requests", {
  description:
    "Remove all thread links in the selected last known states. PRs without a known state stay linked. This also stops their watches.",
  parameters: Schema.Struct({
    threadId,
    states: Schema.Array(PullRequestState).check(Schema.isMinLength(1)),
  }),
  success: Schema.Struct({
    unlinked: Schema.Array(Schema.Struct({ ...byRepository, state: PullRequestState })),
    unlinkedCount: Schema.Int,
    remaining: Schema.Int,
  }),
  failure: PullRequestToolError,
  dependencies,
})
  .annotate(Tool.Title, "Unlink pull requests by state")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ListThreadPullRequestsTool = Tool.make("list_thread_pull_requests", {
  description: `List the PRs linked to a thread with last known host state and stack order (bottom to top). Filter by states and pass nextCursor as cursor for the next page.`,
  parameters: ListThreadPullRequestsInput,
  success: ListThreadPullRequestsResult,
  failure: PullRequestToolError,
  dependencies,
})
  .annotate(Tool.Title, "List thread pull requests")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const WatchPullRequestInput = Schema.Struct({
  ...PullRequestTargetInput.fields,
  until: Schema.optional(
    PullRequestWatchUntil.annotate({
      description:
        'How long to keep the thread Working. Use "checks" for handoff after checks finish and "merged" when responsible for merging or waiting for merge. Omit to keep the current setting. New watches default to "checks". Both continue monitoring until merge, close or unwatch.',
    }),
  ),
});

const WatchPullRequestTool = Tool.make("watch_pull_request", {
  description:
    "Watch an open GitHub PR for this thread, linking it if needed. Omit the target for the thread’s branch PR. Handle existing comments first. Test Rig wakes you on new comments and reviews, check results, conflicts, approval and merge readiness changes, and when the PR ends. After registering, end your turn. Act on a returned final state or passing checks immediately. Verify the head, reviews, comments and requirements before any authorized merge. Unwatch before handoff. Delegated tasks report to the parent.",
  parameters: WatchPullRequestInput,
  success: WatchPullRequestResult,
  failure: PullRequestToolError,
  dependencies: [...dependencies, PullRequestService],
})
  .annotate(Tool.Title, "Watch pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const UnwatchPullRequestTool = Tool.make("unwatch_pull_request", {
  description:
    "Stop watching a PR for this thread. Omit the target for its branch PR. It stays linked.",
  parameters: PullRequestTargetInput,
  success: WatchPullRequestResult,
  failure: PullRequestToolError,
  dependencies: [...dependencies, PullRequestService],
})
  .annotate(Tool.Title, "Stop watching pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const PullRequestsToolkit = Toolkit.make(
  LinkPullRequestTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.githubEnabled),
  LinkPullRequestsTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.githubEnabled),
  UnlinkPullRequestTool,
  UnlinkPullRequestsTool,
  ListThreadPullRequestsTool,
  WatchPullRequestTool.annotate(
    McpSchema.EnabledWhen,
    () => McpInvocationContext.githubEnabled() && McpInvocationContext.hiddenFromSubagents(),
  ),
  UnwatchPullRequestTool.annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents),
);
