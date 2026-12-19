import { PositiveInt, type ThreadId, type ThreadIssueLink } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { provideDispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { ProjectService } from "../../../project/ProjectService.ts";
import { requireMcpCapability } from "../../McpInvocationContext.ts";
import {
  readThread,
  readWritableThread,
  assertUnattendedCaller,
  dispatchFailure,
  unavailable,
  newCommandId,
} from "../../threadAccess.ts";
import { denied, projectGitHub, requireGitHubEnabled } from "../github/access.ts";
import {
  failed,
  gitHubContext,
  invalid,
  json,
  requestApproval,
  revalidate,
  type GitHubContext,
} from "../github/client.ts";
import {
  IssuesToolkit,
  type CommentInput,
  type CreateInput,
  type LinkInput,
  type SetStateInput,
} from "./tools.ts";
import { fetchIssue, identity, listIssues, readIssue, targetNumber } from "./reads.ts";

const changeIssue = json(
  Schema.Struct({
    number: PositiveInt,
    html_url: Schema.String,
    node_id: Schema.String,
    state: Schema.String,
    state_reason: Schema.NullOr(Schema.String),
    pull_request: Schema.optional(Schema.Unknown),
  }),
);
const addComment = json(Schema.Struct({ html_url: Schema.String }));

const createIssue = Effect.fn("GitHubIssues.create")(function* (input: typeof CreateInput.Type) {
  const ctx = yield* gitHubContext(true, { projectId: input.projectId, repository: input.scope });
  const body = {
    title: input.title,
    body: input.body ?? "",
    labels: input.labels ?? [],
    assignees: input.assignees ?? [],
  };
  const pin = yield* requestApproval(ctx, "Create this issue on GitHub?", body);
  const issue = yield* changeIssue(ctx.repo, "createIssue", "issues", {
    method: "POST",
    body,
  }).pipe(pin);
  const target = identity(ctx.repo, issue.number);
  if (issue.pull_request || issue.html_url.toLowerCase() !== target.url)
    return yield* failed(
      "Could not verify the newly created GitHub issue. Check the repository before retrying.",
    );
  return { ...target, displayKey: "#" + issue.number };
});

const approvedIssue = Effect.fn("GitHubIssues.approvedIssue")(function* (
  ctx: GitHubContext,
  number: number,
  action: string,
  details: Readonly<Record<string, unknown>>,
) {
  const before = yield* fetchIssue(ctx.repo, number);
  const pin = yield* requestApproval(ctx, action, {
    issue: before.url,
    title: before.title,
    currentState: before.state,
    ...details,
  });
  const after = yield* fetchIssue(ctx.repo, number).pipe(pin);
  if (
    before.id !== after.id ||
    before.title !== after.title ||
    before.updatedAt !== after.updatedAt ||
    before.state !== after.state ||
    before.stateReason !== after.stateReason
  )
    return yield* denied(
      "This issue changed during approval. Read the current issue and request approval again.",
    );
  yield* revalidate(ctx);
  return { pin, issue: after };
});

const comment = Effect.fn("GitHubIssues.comment")(function* (input: typeof CommentInput.Type) {
  const ctx = yield* gitHubContext(true, input);
  const number = yield* targetNumber(ctx.repo, input);
  const body = { body: input.body };
  const { pin } = yield* approvedIssue(
    ctx,
    number,
    "Post this GitHub comment to everyone with access to the issue?",
    body,
  );
  const result = yield* addComment(ctx.repo, "commentOnIssue", `issues/${number}/comments`, {
    method: "POST",
    body,
  }).pipe(pin);
  const target = identity(ctx.repo, number);
  if (!result.html_url.toLowerCase().startsWith(target.url + "#issuecomment-"))
    return yield* failed(
      "GitHub did not confirm the comment location. Check the issue before retrying.",
    );
  return target;
});

const changeState = Effect.fn("GitHubIssues.setState")(function* (
  input: typeof SetStateInput.Type,
) {
  const ctx = yield* gitHubContext(true, input);
  const number = yield* targetNumber(ctx.repo, input);
  const state = input.state.trim().toLowerCase().replace(/[ -]/gu, "_");
  const reason = state === "open" ? "reopened" : state === "closed" ? "completed" : state;
  if (!["completed", "not_planned", "duplicate", "reopened"].includes(reason))
    return yield* invalid("Choose Open, Completed, Not planned or Duplicate.");
  const body = { state: reason === "reopened" ? "open" : "closed", state_reason: reason };
  const { issue, pin } = yield* approvedIssue(
    ctx,
    number,
    "Change the state of this GitHub issue?",
    body,
  );
  const response = yield* changeIssue(ctx.repo, "setIssueState", `issues/${number}`, {
    method: "PATCH",
    body,
  }).pipe(pin);
  const target = identity(ctx.repo, number);
  if (
    response.pull_request ||
    response.node_id !== issue.id ||
    response.number !== number ||
    response.html_url.toLowerCase() !== target.url ||
    response.state !== body.state ||
    (body.state === "closed" && response.state_reason !== reason)
  )
    return yield* failed(
      "GitHub did not confirm the requested state. Check the issue before retrying.",
    );
  return target;
});

const listLinks = Effect.fn("GitHubIssues.listLinks")(function* (input: {
  readonly threadId?: ThreadId | undefined;
}) {
  yield* requireMcpCapability("pull-requests");
  const { projection } = yield* readThread(input.threadId);
  return { issues: projection.thread.issues ?? [] };
});

const setLink = Effect.fn("GitHubIssues.setLink")(function* (
  input: typeof LinkInput.Type,
  linked: boolean,
) {
  const scope = yield* requireMcpCapability("pull-requests");
  const { caller, projection } = yield* readWritableThread(input.threadId);
  const thread = projection.thread;
  if (thread.id !== caller.id)
    yield* assertUnattendedCaller(caller, "Changes to another thread's issues");
  if (linked) yield* requireGitHubEnabled;
  const links = thread.issues ?? [];
  const projects = yield* ProjectService;
  const project = yield* projects.getShell(thread.projectId).pipe(Effect.mapError(unavailable));
  const remote = projectGitHub(Option.getOrUndefined(project));
  // An existing link can be cleaned up by URL even after a project switches remotes.
  const saved =
    !linked && input.url ? links.find((link) => link.url === input.url?.toLowerCase()) : undefined;
  const loc = saved ? { host: saved.host, repository: saved.scope } : remote;
  if (!loc)
    return yield* denied(
      "No GitHub repository was found. Use the saved URL to remove a local link.",
    );
  const repo = { ...loc, projectId: thread.projectId };
  const number = yield* targetNumber(repo, input);
  const ref = identity(repo, number);
  const previous = links.find((item) => item.url === ref.url);
  let issue: ThreadIssueLink | undefined = previous;
  if (linked) {
    const detail = yield* fetchIssue(repo, number);
    issue = { ...ref, title: detail.title, source: "agent", displayKey: "#" + number };
  }
  if (issue && (!linked || !previous || previous.title !== issue.title)) {
    const engine = yield* OrchestratorV2;
    yield* engine
      .dispatch({
        type: "thread.issue.set",
        commandId: yield* newCommandId(),
        threadId: thread.id,
        linked,
        issue,
      })
      .pipe(provideDispatchModeLimit(scope, caller), Effect.mapError(dispatchFailure));
  }
  return { ref, existed: previous !== undefined };
});

export const IssuesHandlersLive = IssuesToolkit.toLayer({
  list_issues: listIssues,
  read_issue: readIssue,
  create_issue: createIssue,
  comment_on_issue: comment,
  set_issue_state: changeState,
  list_thread_issues: listLinks,
  link_issue: (input) =>
    setLink(input, true).pipe(
      Effect.map(({ ref, existed }) => ({ ...ref, alreadyLinked: existed })),
    ),
  unlink_issue: (input) =>
    setLink(input, false).pipe(Effect.map(({ ref, existed }) => ({ ...ref, wasLinked: existed }))),
});
