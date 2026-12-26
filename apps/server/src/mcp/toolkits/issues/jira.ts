import {
  parseJiraReference,
  type JiraDetail,
  type JiraError,
  type JiraIssue,
  type JiraStatus,
  type ProjectId,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { JiraService } from "../../../jira/JiraService.ts";
import { requireMcpCapability } from "../../McpInvocationContext.ts";
import { requestToolApproval } from "../../requestToolApproval.ts";
import { assertUnattendedCaller, readCaller, readMutationCaller } from "../../threadAccess.ts";
import { denied } from "../github/access.ts";
import { failed, invalid } from "../github/client.ts";
import type {
  CommentInput,
  CreateInput,
  LinkInput,
  ListInput,
  SetStateInput,
  TargetInput,
} from "./tools.ts";

const failure = (error: JiraError) => {
  switch (error.reason) {
    case "disabled":
    case "denied":
    case "stale":
      return denied(error.message);
    case "invalid":
      return invalid(error.message);
    default:
      return failed(error.message);
  }
};

export const isJira = (input: typeof TargetInput.Type) =>
  !!((input.key && parseJiraReference(input.key)) || (input.url && parseJiraReference(input.url)));
export const useJira = Effect.fn("IssueTools.tracker")(function* (
  tracker: "github" | "jira" | undefined,
) {
  const scope = yield* requireMcpCapability("pull-requests");
  return (
    tracker === "jira" ||
    (tracker === undefined && scope.githubEnabled === false && scope.jiraAccess === "full")
  );
});

function targetKey(input: typeof TargetInput.Type, host: string) {
  const key = input.key === undefined ? undefined : parseJiraReference(input.key);
  const url = input.url === undefined ? undefined : parseJiraReference(input.url);
  if (
    key === null ||
    url === null ||
    (input.url && !url?.host) ||
    (url && url.host !== host) ||
    (key?.host && key.host !== host) ||
    (key && url && key.key !== url.key) ||
    (!url && !key)
  )
    return Effect.fail(invalid("Use the same issue key and HTTPS URL on the connected Jira site."));
  return Effect.succeed((key ?? url)!.key);
}
export const jiraLink = Effect.fn("IssueTools.jiraLink")(function* (
  projectId: ProjectId,
  input: typeof LinkInput.Type,
  linked: boolean,
  links: readonly ThreadIssueLink[],
) {
  if (input.projectId && input.projectId !== projectId)
    return yield* denied("Use the thread's own project.");
  const jira = yield* JiraService;
  if (!linked) {
    // No network lookup for removal. A saved URL can disambiguate old and new sites.
    yield* jira.configuration.pipe(Effect.mapError(failure));
    const matches = links.filter(
      (i) =>
        i.tracker === "jira" &&
        (!input.url || i.host === parseJiraReference(input.url)?.host) &&
        i.key === parseJiraReference(input.url ?? input.key ?? "")?.key,
    );
    const saved = matches[0];
    if (matches.length > 1) return yield* invalid("Use the full URL of the link to remove.");
    if (saved) {
      yield* targetKey(input, saved.host);
      return saved;
    }
  }
  const ctx = yield* jira.resolve({ projectId, agent: "links" }).pipe(Effect.mapError(failure));
  const key = yield* targetKey(input, ctx.account.host);
  if (!linked)
    return {
      tracker: "jira" as const,
      projectId,
      host: ctx.account.host,
      scope: key.split("-")[0]!,
      key,
      url: `https://${ctx.account.host}/browse/${key}`,
      source: "agent" as const,
      displayKey: key,
      title: "",
    };
  const issue = yield* ctx.issues.link(key, "agent").pipe(Effect.mapError(failure));
  yield* ctx.guard.pipe(Effect.mapError(failure));
  return issue;
});

const context = Effect.fn("IssueTools.jiraContext")(function* (
  projectId?: ProjectId,
  write = false,
) {
  yield* requireMcpCapability("pull-requests");
  const { caller } = yield* write ? readMutationCaller() : readCaller();
  if (projectId !== undefined && projectId !== caller.projectId)
    return yield* denied("Use the thread's own Jira project.");
  if (write) yield* assertUnattendedCaller(caller, "Jira changes");
  const jira = yield* JiraService;
  const ctx = yield* jira
    .resolve({ projectId: caller.projectId, agent: "full" })
    .pipe(Effect.mapError(failure));
  return { ...ctx, caller };
});
type JiraContext = Effect.Success<ReturnType<typeof context>>;

const approve = Effect.fn("IssueTools.jiraApproval")(function* (
  ctx: JiraContext,
  action: string,
  details: Readonly<Record<string, unknown>>,
) {
  yield* requestToolApproval("Jira", ctx.caller, action, {
    site: ctx.account.host,
    account: ctx.account.name,
    ...details,
  });
  const current = yield* context(ctx.binding.projectId, true);
  if (
    ctx.binding.id !== current.binding.id ||
    ctx.workspaceRoot !== current.workspaceRoot ||
    ctx.caller.id !== current.caller.id ||
    ctx.caller.providerInstanceId !== current.caller.providerInstanceId ||
    ctx.caller.activeRunId !== current.caller.activeRunId ||
    ctx.caller.worktreePath !== current.caller.worktreePath
  )
    return yield* denied(
      "The caller or Jira connection changed during approval. Request approval again.",
    );
});
const identity = ({ account, binding }: JiraContext, key: string) => ({
  tracker: "jira" as const,
  projectId: binding.projectId,
  host: account.host,
  scope: key.split("-")[0]!,
  key,
  url: `https://${account.host}/browse/${key}`,
});
const state = (status: JiraStatus) => ({
  name: status.name,
  category: status.category === "done" ? ("closed" as const) : ("open" as const),
});
const summary = (ctx: JiraContext, issue: JiraIssue) => ({
  ...identity(ctx, issue.key),
  displayKey: issue.key,
  title: issue.title,
  state: state(issue.status),
  labels: issue.labels,
  assignees: issue.assignee ? [issue.assignee.name] : [],
  author: issue.reporter?.name ?? null,
  updatedAt: issue.updatedAt,
  commentCount: null,
});

export const list = Effect.fn("IssueTools.listJira")(function* (input: typeof ListInput.Type) {
  const ctx = yield* context(input.projectId);
  const cursorKey = "jira/" + ctx.binding.id;
  const page = yield* ctx.issues
    .list({
      bindingId: ctx.binding.id,
      query: input.query,
      state: input.state,
      limit: input.limit,
      cursor: input.cursors?.[cursorKey],
    })
    .pipe(Effect.mapError(failure));
  return {
    issues: page.issues.map((issue) => summary(ctx, issue)),
    errors: [],
    nextCursors: page.nextCursor ? { [cursorKey]: page.nextCursor } : {},
  };
});
const detail = Effect.fn("IssueTools.jiraDetail")(function* (
  input: typeof TargetInput.Type,
  write: boolean,
) {
  const ctx = yield* context(input.projectId, write);
  const key = yield* targetKey(input, ctx.account.host);
  const issue = yield* ctx.issues
    .read({ bindingId: ctx.binding.id, key })
    .pipe(Effect.mapError(failure));
  return { ctx, issue };
});

export const read = Effect.fn("IssueTools.readJira")(function* (input: typeof TargetInput.Type) {
  const { ctx, issue } = yield* detail(input, false);
  const writable =
    !!ctx.caller.activeRunId &&
    (yield* Effect.result(assertUnattendedCaller(ctx.caller, "Jira changes")))._tag === "Success";
  let remaining = 96000;
  const comments = [];
  for (const comment of issue.comments) {
    remaining -= comment.body.length;
    if (remaining < 0) break;
    comments.unshift({ ...comment, author: comment.author?.name ?? null });
  }
  return {
    ...summary(ctx, issue),
    createdAt: issue.createdAt,
    closedAt: issue.closedAt,
    body: issue.description,
    issueType: issue.type,
    acceptanceCriteria: issue.acceptanceCriteria?.value,
    parent: issue.parent,
    related: issue.related,
    writable,
    states: issue.transitions.map((t) => state(t.to)),
    comments,
    commentCount: issue.commentCount,
    commentsTruncated: comments.length < issue.commentCount,
    linkedPullRequests: [],
    linkedPullRequestsTruncated: false,
    capabilities: {
      create: true,
      edit: false,
      comment: issue.permissions.comment,
      labels: true,
      assignees: true,
      reactions: false,
      templates: false,
      linkedPullRequests: false,
      events: false,
      search: true,
      internalComments: issue.serviceDesk,
    },
  };
});

export const create = Effect.fn("IssueTools.createJira")(function* (
  input: typeof CreateInput.Type,
) {
  const ctx = yield* context(input.projectId, true);
  const project = input.scope?.trim().toUpperCase() ?? ctx.binding.projects[0]?.key;
  if (!project || input.title.length > 255)
    return yield* invalid("Choose a Jira project and a title of up to 255 characters.");
  const [named, ...rest] = input.assignees ?? [];
  if (rest.length) return yield* invalid("A Jira issue has at most one assignee.");
  const bindingId = ctx.binding.id;
  const candidates = named
    ? (yield* ctx.issues
        .options({ project, bindingId, query: named })
        .pipe(Effect.mapError(failure))).assignees.filter(
        (a) => a.id === named || a.name.toLowerCase() === named.toLowerCase(),
      )
    : [];
  if (named && candidates.length !== 1)
    return yield* invalid("Specify a unique assignable Jira user or omit the assignee.");
  const assignee = candidates[0];
  const createInput = {
    bindingId,
    project,
    title: input.title,
    labels: input.labels,
    description: input.body,
    assigneeId: assignee?.id,
  };
  const { type, labels } = yield* ctx.issues
    .prepareCreate(createInput)
    .pipe(Effect.mapError(failure));
  yield* approve(ctx, "Create this Jira issue?", {
    project,
    issueType: type.name,
    title: input.title,
    description: input.body ?? "",
    labels,
    assignee: assignee?.name ?? "Project default",
  });
  const created = yield* ctx.issues
    .create({ ...createInput, issueTypeId: type.id })
    .pipe(Effect.mapError(failure));
  return { ...identity(ctx, created.key), displayKey: created.key };
});

const before = (issue: JiraDetail) => ({
  issue: issue.url,
  title: issue.title,
  currentStatus: issue.status.name,
});
const revision = (ctx: JiraContext, issue: JiraDetail) => ({
  bindingId: ctx.binding.id,
  key: issue.key,
  issueId: issue.id,
  updatedAt: issue.updatedAt,
});

export const comment = Effect.fn("IssueTools.commentJira")(function* (
  input: typeof CommentInput.Type,
) {
  const { ctx, issue } = yield* detail(input, true);
  if (!issue.permissions.comment)
    return yield* denied("This account cannot comment on this issue.");
  if (!issue.serviceDesk && input.audience === "internal")
    return yield* invalid("Only Service Management issues support internal notes.");
  const audience = input.audience ?? (issue.serviceDesk ? "internal" : "public");
  const action =
    audience === "internal"
      ? "Add this internal Jira note?"
      : issue.serviceDesk
        ? "Send this public reply to the customer?"
        : "Post this Jira comment?";
  yield* approve(ctx, action, { ...before(issue), audience, body: input.body });
  yield* ctx.issues
    .update({ ...revision(ctx, issue), change: { kind: "comment", body: input.body, audience } })
    .pipe(Effect.mapError(failure));
  return identity(ctx, issue.key);
});
export const changeState = Effect.fn("IssueTools.transitionJira")(function* (
  input: typeof SetStateInput.Type,
) {
  const { ctx, issue } = yield* detail(input, true);
  const matches = issue.transitions.filter(
    (t) => t.to.name.toLowerCase() === input.state.trim().toLowerCase(),
  );
  const transition = matches[0];
  if (!transition || matches.length !== 1)
    return yield* invalid(
      "Choose a unique available destination from read_issue. Use the issue panel for ambiguous transitions.",
    );
  yield* approve(ctx, "Change this Jira issue's status?", {
    ...before(issue),
    transition: transition.name,
    newStatus: transition.to.name,
  });
  yield* ctx.issues
    .update({
      ...revision(ctx, issue),
      change: { kind: "transition", transitionId: transition.id },
    })
    .pipe(Effect.mapError(failure));
  return identity(ctx, issue.key);
});
