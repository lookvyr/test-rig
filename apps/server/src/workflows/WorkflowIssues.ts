// Workflows may write through explicitly enabled trackers. They never borrow an agent's
// identity or its approval channel. All targets are resolved against the named project.
import {
  JiraError,
  type JiraIssue,
  type JiraPerson,
  type JiraStatus,
  type ProjectId,
  parseJiraReference,
} from "@t3tools/contracts";
import {
  IssueTrackerKind,
  type IssueDetail,
  type IssueLinkedPullRequest,
  type IssueListEntry,
  type IssueRef,
} from "@t3tools/contracts/issue";
import { parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { JiraService } from "../jira/JiraService.ts";
import { projectGitHub } from "../mcp/toolkits/github/access.ts";
import { readRepository } from "../mcp/toolkits/github/client.ts";
import * as GitHub from "../mcp/toolkits/issues/github.ts";
import { ProjectService } from "../project/ProjectService.ts";
import type { GitHubApi } from "../sourceControl/GitHubApi.ts";
import { createOnce, writeOnce } from "./WorkflowWrites.ts";
import { noteReference, issueReference } from "./runReferences.ts";
import {
  type IssueAddress,
  type IssueQuery,
  type Tracker,
  type WorkflowForge,
  WorkflowForgeError,
} from "./WorkflowForge.ts";

const github = IssueTrackerKind.make("github");
const jira = IssueTrackerKind.make("jira");
const refuse = (reason: string) => new WorkflowForgeError({ reason });
const isJiraError = Schema.is(JiraError);
const failure = (cause: { readonly message: string }) =>
  new WorkflowForgeError({
    reason: cause.message,
    cause,
    writeRejected:
      ("writeRejected" in cause && cause.writeRejected === true) ||
      (isJiraError(cause) && cause.reason !== "unavailable"),
  });

const jiraActor = (person: JiraPerson) => ({
  login: person.id,
  name: person.name,
  avatarUrl: null,
});
const jiraState = (status: JiraStatus) => ({
  category: status.category === "done" ? ("closed" as const) : ("open" as const),
  name: status.name,
});
const jiraEntry = (
  projectId: ProjectId,
  projectTitle: string,
  host: string,
  item: JiraIssue,
  commentCount = 0,
): IssueListEntry => ({
  projectId,
  projectTitle,
  tracker: jira,
  host,
  scope: item.project,
  key: item.key,
  displayKey: item.key,
  title: item.title,
  url: item.url,
  author: item.reporter ? jiraActor(item.reporter) : null,
  state: jiraState(item.status),
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  closedAt: item.closedAt,
  assignees: item.assignee ? [jiraActor(item.assignee)] : [],
  labels: item.labels.map((name) => ({ name, color: null })),
  commentCount,
});
const githubActor = (login: string) => ({ login, name: null, avatarUrl: null });
type GitHubIssue = Effect.Success<ReturnType<typeof GitHub.listRepositoryIssues>>["issues"][number];
const githubEntry = (projectTitle: string, item: GitHubIssue): IssueListEntry => ({
  ...item,
  projectTitle,
  tracker: github,
  author: item.author ? githubActor(item.author) : null,
  createdAt: item.createdAt ?? item.updatedAt,
  closedAt: item.closedAt ?? null,
  assignees: item.assignees.map(githubActor),
  labels: item.labels.map((name) => ({ name, color: null })),
});
const linked = (item: {
  url: string;
  state: string;
  title: string;
  closesIssue: boolean;
}): IssueLinkedPullRequest[] => {
  const target = parseChangeRequestUrl(item.url);
  if (!target || (item.state !== "closed" && item.state !== "open" && item.state !== "merged"))
    return [];
  return [
    {
      ...item,
      state: item.state,
      number: target.number,
      repository: target.repository,
      isDraft: false,
    },
  ];
};

export const makeWorkflowIssues = Effect.fn("WorkflowForge.makeIssues")(function* (
  projectIdOf: (project: string) => Effect.Effect<ProjectId, WorkflowForgeError>,
) {
  const projects = yield* ProjectService;
  const service = yield* JiraService;
  const provide = Effect.provide(
    yield* Effect.context<Effect.Services<ReturnType<typeof readRepository>> | GitHubApi>(),
  );
  const resolve = Effect.fn("WorkflowForge.tracker")(function* (name: string, tracker?: Tracker) {
    const id = yield* projectIdOf(name);
    const found = yield* projects
      .getShell(id, { waitForRepository: tracker === undefined })
      .pipe(Effect.mapError(failure));
    if (Option.isNone(found)) return yield* refuse("Choose a registered project.");
    const project = found.value;
    // Keep the default stable if an integration is temporarily disabled. Never redirect a
    // write to a different tracker after a settings change.
    const selected = tracker ?? (projectGitHub(project) ? "github" : "jira");
    if (selected === "github") {
      const repo = yield* readRepository(id).pipe(provide, Effect.mapError(failure));
      return { kind: "github" as const, repo, project: repo.project };
    }
    if (selected !== "jira") return yield* refuse("Choose GitHub or Jira.");
    const { binding, account } = yield* service
      .resolve({ projectId: id, agent: "full" })
      .pipe(Effect.mapError(failure));
    return { kind: "jira" as const, project, binding, account };
  });

  const target = Effect.fn("WorkflowForge.issueTarget")(function* (address: IssueAddress) {
    const byUrl = "project" in address;
    const parsed = byUrl ? parseJiraReference(address.url) : undefined;
    if (!byUrl && address.tracker !== github && address.tracker !== jira)
      return yield* refuse("Choose a GitHub or Jira issue.");
    const tracker = byUrl
      ? parsed?.host
        ? "jira"
        : "github"
      : address.tracker === jira
        ? "jira"
        : "github";
    const ctx = yield* resolve(byUrl ? address.project : address.projectId, tracker);
    const projectId = ctx.project.id;
    if (ctx.kind === "jira") {
      const ref = byUrl ? parsed : parseJiraReference(address.key);
      if (
        !ref ||
        (byUrl
          ? ref.host !== ctx.account.host
          : address.host !== ctx.account.host || address.scope !== ref.project) ||
        !ctx.binding.projects.some((p) => p.key === ref.project)
      )
        return yield* refuse(
          "Choose a Jira ticket from this project's connected site and project keys.",
        );
      const identity: IssueRef = {
        projectId,
        tracker: jira,
        host: ctx.account.host,
        scope: ref.project,
        key: ref.key,
      };
      return { ...ctx, identity, key: ref.key };
    }
    const { repo } = ctx;
    if (!byUrl && (address.host !== repo.host || address.scope.toLowerCase() !== repo.repository))
      return yield* refuse("Select an issue in this project's GitHub repository.");
    const number = yield* GitHub.targetNumber(
      repo,
      byUrl ? { url: address.url } : { key: address.key },
    ).pipe(Effect.mapError(failure));
    const identity: IssueRef = {
      projectId,
      tracker: github,
      host: repo.host,
      scope: repo.repository,
      key: String(number),
    };
    return { ...ctx, identity, number };
  });

  const listPage = Effect.fn("WorkflowForge.issues.listPage")(function* (query: IssueQuery) {
    const ctx = yield* resolve(query.project, query.tracker);
    const limit = query.limit ?? 40;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      return yield* refuse("Choose an issue limit from 1 to 100.");
    if (ctx.kind === "github") {
      const page = yield* GitHub.listRepositoryIssues(ctx.repo, { ...query, limit }).pipe(
        provide,
        Effect.mapError(failure),
      );
      return {
        entries: page.issues.map((item) => githubEntry(ctx.project.title, item)),
        incomplete: false,
      };
    }
    const page = yield* service
      .list({
        bindingId: ctx.binding.id,
        state: query.state ?? "open",
        limit,
        query: query.query,
        labels: query.labels,
        assignee: query.assignee,
        sort: query.sort,
      })
      .pipe(Effect.mapError(failure));
    return {
      entries: page.issues.map((item) =>
        jiraEntry(ctx.project.id, ctx.project.title, ctx.account.host, item),
      ),
      incomplete: false,
    };
  });

  const read = Effect.fn("WorkflowForge.issues.read")(function* (address: IssueAddress) {
    const ctx = yield* target(address);
    let detail: IssueDetail;
    if (ctx.kind === "github") {
      const item = yield* GitHub.readRepositoryIssue(ctx.repo, ctx.number).pipe(
        provide,
        Effect.mapError(failure),
      );
      detail = {
        ...githubEntry(ctx.project.title, item),
        writable: true,
        states: item.states,
        capabilities: item.capabilities,
        viewerPermissions: {
          comment: true,
          setState: true,
          edit: false,
          labels: true,
          assignees: true,
        },
        viewer: null,
        body: item.body,
        comments: item.comments.map((c) => ({
          ...c,
          author: c.author ? githubActor(c.author) : null,
          url: null,
        })),
        commentsCursor: null,
        events: [],
        linkedPullRequests: item.linkedPullRequests.flatMap(linked),
      };
    } else {
      const item = yield* service
        .read({ bindingId: ctx.binding.id, key: ctx.key })
        .pipe(Effect.mapError(failure));
      detail = {
        ...jiraEntry(ctx.project.id, ctx.project.title, ctx.account.host, item, item.commentCount),
        writable: true,
        states: [jiraState(item.status), ...item.transitions.map((t) => jiraState(t.to))],
        viewerPermissions: {
          comment: item.permissions.comment,
          setState: item.transitions.length > 0,
          edit: item.permissions.editDescription,
          labels: item.permissions.editLabels,
          assignees: item.permissions.assign,
        },
        capabilities: {
          create: true,
          edit: true,
          comment: true,
          labels: true,
          assignees: true,
          reactions: false,
          templates: false,
          linkedPullRequests: false,
          events: false,
          search: true,
          internalComments: item.serviceDesk,
        },
        viewer: ctx.account.name || null,
        body: item.description,
        commentAudiences: item.serviceDesk,
        comments: item.comments.map((c) => ({
          ...c,
          author: c.author ? jiraActor(c.author) : null,
          url: null,
        })),
        commentsCursor: null,
        events: [],
        linkedPullRequests: [],
      };
    }
    yield* noteReference(issueReference(ctx.identity, detail));
    return detail;
  });

  const change = Effect.fn("WorkflowForge.issues.change")(function* (
    address: IssueAddress,
    action: { body: string } | { state: string },
  ) {
    const ctx = yield* target(address);
    if (ctx.kind === "github") {
      // A GitHub PR and an issue share the same REST namespace. Verify it is an issue first.
      const issue = yield* GitHub.fetchIssue(ctx.repo, ctx.number).pipe(
        provide,
        Effect.mapError(failure),
      );
      if ("body" in action) {
        yield* writeOnce(
          "GitHub comment",
          [ctx.identity, issue.id, action],
          GitHub.comment(ctx.repo, ctx.number, action).pipe(
            provide,
            Effect.mapError(failure),
            Effect.asVoid,
          ),
        );
      } else {
        const body = yield* GitHub.stateChange(action.state).pipe(Effect.mapError(failure));
        yield* writeOnce(
          "GitHub state change",
          [ctx.identity, issue.id, body],
          GitHub.setState(ctx.repo, issue, body).pipe(
            provide,
            Effect.mapError(failure),
            Effect.asVoid,
          ),
        );
      }
    } else {
      const bindingId = ctx.binding.id;
      const item = yield* service.read({ bindingId, key: ctx.key }).pipe(Effect.mapError(failure));
      const revision = { bindingId, key: item.key, issueId: item.id, updatedAt: item.updatedAt };
      if ("body" in action) {
        if (!item.permissions.comment)
          return yield* refuse("This account cannot comment on this issue.");
        const audience = item.serviceDesk ? "internal" : "public";
        yield* writeOnce(
          "Jira comment",
          [bindingId, item.id, action, audience],
          service
            .update({ ...revision, change: { kind: "comment", body: action.body, audience } })
            .pipe(Effect.mapError(failure), Effect.asVoid),
        );
      } else {
        const matches = item.transitions.filter(
          (t) => t.to.name.toLowerCase() === action.state.trim().toLowerCase(),
        );
        // A replay after a successful transition sees the destination instead of the old choices.
        if (
          matches.length !== 1 &&
          item.status.name.toLowerCase() !== action.state.trim().toLowerCase()
        )
          return yield* refuse("Choose a unique Jira destination status.");
        yield* writeOnce(
          "Jira transition",
          [bindingId, item.id, action],
          matches.length === 1 && matches[0]
            ? service
                .update({
                  ...revision,
                  change: { kind: "transition", transitionId: matches[0].id },
                })
                .pipe(Effect.mapError(failure), Effect.asVoid)
            : Effect.void,
        );
      }
    }
    yield* noteReference({
      ...issueReference(ctx.identity),
      ...("title" in address && typeof address.title === "string" ? { title: address.title } : {}),
      ...("url" in address && typeof address.url === "string" ? { url: address.url } : {}),
    });
  });

  const result: WorkflowForge["Service"]["issues"] = {
    list: (query) => Effect.map(listPage(query), (page) => page.entries),
    listPage,
    read,
    comment: (address, body) => change(address, { body }),
    setState: (address, state) => change(address, { state }),
    create: Effect.fn("WorkflowForge.issues.create")(function* (input) {
      const ctx = yield* resolve(input.project, input.tracker);
      const projectId = ctx.project.id;
      if (ctx.kind === "github") {
        if (input.scope !== undefined && input.scope.toLowerCase() !== ctx.repo.repository)
          return yield* refuse("Create issues only in the named project's repository.");
        const payload = {
          title: input.title,
          body: input.body ?? "",
          labels: input.labels ?? [],
          assignees: input.assignees ?? [],
        };
        const { host, repository } = ctx.repo;
        const created = yield* createOnce(
          [github, projectId, host, repository, payload],
          GitHub.create(ctx.repo, payload).pipe(provide, Effect.mapError(failure)),
        );
        yield* noteReference({
          ...issueReference({
            tracker: github,
            host,
            scope: repository,
            projectId,
            key: created.key,
          }),
          title: input.title,
          url: created.url,
          state: "open",
        });
        return { key: created.key, displayKey: created.displayKey, url: created.url };
      }
      const bindingId = ctx.binding.id;
      const project =
        input.scope?.trim().toUpperCase() ??
        (ctx.binding.projects.length === 1 ? ctx.binding.projects[0]?.key : undefined);
      if (!project || !ctx.binding.projects.some((p) => p.key === project))
        return yield* refuse("Set scope to a connected Jira project key.");
      const [assignee, ...others] = input.assignees ?? [];
      if (others.length) return yield* refuse("A Jira ticket has one assignee.");
      const candidates = assignee
        ? (yield* service
            .options({ bindingId, project, query: assignee })
            .pipe(Effect.mapError(failure))).assignees.filter(
            (user) => user.id === assignee || user.name.toLowerCase() === assignee.toLowerCase(),
          )
        : [];
      if (assignee && candidates.length !== 1)
        return yield* refuse("Choose a unique assignable Jira user.");
      const payload = {
        bindingId,
        project,
        title: input.title,
        description: input.body,
        labels: input.labels,
        assigneeId: candidates[0]?.id,
      };
      const created = yield* createOnce(
        [jira, projectId, payload],
        service.create(payload).pipe(
          Effect.mapError(failure),
          Effect.map((item) => ({ ...item, displayKey: item.key })),
        ),
      );
      yield* noteReference({
        ...issueReference({
          projectId,
          tracker: jira,
          host: ctx.account.host,
          scope: project,
          key: created.key,
        }),
        title: input.title,
        url: created.url,
        state: "open",
      });
      return { ...created, displayKey: created.key };
    }),
  };
  return result;
});
