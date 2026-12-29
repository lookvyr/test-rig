// Shared project-bound requests. Agent tools obtain a one-time approval and pin the
// credential before writing. Trusted definitions use the same target and response checks.
import { PositiveInt } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { denied } from "../github/access.ts";
import { failed, graphql, invalid, json, type Repository } from "../github/client.ts";
import type { TargetInput } from "./tools.ts";

export function identity(repo: Repository, number: number) {
  return {
    projectId: repo.projectId,
    tracker: "github" as const,
    host: repo.host,
    scope: repo.repository,
    key: String(number),
    url: `https://${repo.host}/${repo.repository}/issues/${number}`,
  };
}

/** Accept a full URL or a number. Never silently substitute a different project, key or host. */
export const targetNumber = Effect.fn("GitHubIssues.targetNumber")(function* (
  repo: Repository,
  target: Pick<typeof TargetInput.Type, "projectId" | "key" | "url">,
) {
  if (target.projectId !== undefined && target.projectId !== repo.projectId)
    return yield* denied("Select an issue in the target thread's project.");
  const key = target.key?.replace(/^#/u, "");
  let number = key;
  if (target.url !== undefined) {
    if (!URL.canParse(target.url)) return yield* invalid("Invalid GitHub issue URL.");
    const url = new URL(target.url);
    const parts = /^\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)\/?$/u.exec(url.pathname);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.host !== repo.host ||
      !parts ||
      parts[1]?.toLowerCase() !== repo.repository ||
      (key !== undefined && parts[2] !== key)
    )
      return yield* denied(
        "Use the same GitHub issue in the selected project for the URL and key.",
      );
    number = parts[2];
  }
  if (!number || !/^[1-9]\d*$/u.test(number) || Number(number) > 2147483647)
    return yield* invalid("Pass a GitHub issue number or its HTTPS issue URL.");
  return Number(number);
});

const Login = Schema.Struct({ login: Schema.String });
const Label = Schema.Struct({ name: Schema.String });
const states = [
  { category: "open", name: "Open" },
  { category: "closed", name: "Completed", closeReason: "completed" },
  { category: "closed", name: "Not planned", closeReason: "not-planned" },
  { category: "closed", name: "Duplicate", closeReason: "duplicate" },
] as const;
const source = {
  id: Schema.String,
  number: PositiveInt,
  url: Schema.String,
  title: Schema.String,
  state: Schema.Literals(["OPEN", "CLOSED"]),
  stateReason: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
};
const fields = {
  ...source,
  author: Schema.NullOr(Login),
  labels: Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Label)) })),
  assignees: Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Login)) }),
};
const base = "id number url title state stateReason updatedAt";
const summaryFields = `${base} author { login } labels(first:50) { nodes { name } } assignees(first:25) { nodes { login } }`;
const Summary = Schema.Struct({
  ...fields,
  createdAt: Schema.optional(Schema.String),
  closedAt: Schema.optional(Schema.NullOr(Schema.String)),
  comments: Schema.Struct({ totalCount: Schema.Int }),
});
const node = Schema.Struct(source);
const issueQuery = graphql(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(Schema.Struct({ issue: Schema.NullOr(node) })),
    }),
  }),
);
const readQuery = graphql(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          issue: Schema.NullOr(
            Schema.Struct({
              ...fields,
              createdAt: Schema.String,
              closedAt: Schema.NullOr(Schema.String),
              body: Schema.String,
              comments: Schema.Struct({
                totalCount: Schema.Int,
                nodes: Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      id: Schema.String,
                      body: Schema.String,
                      createdAt: Schema.String,
                      author: Schema.NullOr(Login),
                    }),
                  ),
                ),
              }),
              closedByPullRequestsReferences: Schema.Struct({
                pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
                nodes: Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      url: Schema.String,
                      title: Schema.String,
                      state: Schema.String,
                    }),
                  ),
                ),
              }),
              timelineItems: Schema.Struct({
                pageInfo: Schema.Struct({ hasPreviousPage: Schema.Boolean }),
                nodes: Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      source: Schema.NullOr(
                        Schema.Struct({
                          __typename: Schema.String,
                          url: Schema.optional(Schema.String),
                          title: Schema.optional(Schema.String),
                          state: Schema.optional(Schema.String),
                        }),
                      ),
                    }),
                  ),
                ),
              }),
            }),
          ),
        }),
      ),
    }),
  }),
);
const searchQuery = graphql(
  Schema.Struct({
    data: Schema.Struct({
      search: Schema.Struct({
        pageInfo: Schema.Struct({
          hasNextPage: Schema.Boolean,
          endCursor: Schema.NullOr(Schema.String),
        }),
        nodes: Schema.Array(Schema.NullOr(Summary)),
      }),
    }),
  }),
);

function summary(repo: Repository, issue: typeof Summary.Type) {
  const state =
    issue.state === "OPEN"
      ? states[0]
      : issue.stateReason === "COMPLETED"
        ? states[1]
        : issue.stateReason === "NOT_PLANNED"
          ? states[2]
          : issue.stateReason === "DUPLICATE"
            ? states[3]
            : { category: "closed" as const, name: "Closed" };
  return {
    ...identity(repo, issue.number),
    displayKey: "#" + issue.number,
    title: issue.title,
    state,
    author: issue.author?.login ?? null,
    labels: issue.labels?.nodes.flatMap((label) => (label ? [label.name] : [])) ?? [],
    assignees: issue.assignees.nodes.flatMap((assignee) => (assignee ? [assignee.login] : [])),
    updatedAt: issue.updatedAt,
    commentCount: issue.comments.totalCount,
  };
}

const queryFor = (
  fields: string,
) => `query ThreadIssue($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { ${fields} } }
}`;
function parameters(repo: Repository, number: number) {
  const [owner, name] = repo.repository.split("/");
  return { owner, name, number };
}

function verify<T extends typeof node.Type>(
  repo: Repository,
  issue: T | null | undefined,
  number: number,
) {
  if (!issue)
    return Effect.fail(
      failed(
        "GitHub could not find this issue. Check the repository and use a GitHub issue number, not a PR number.",
      ),
    );
  if (issue.number !== number || issue.url.toLowerCase() !== identity(repo, number).url)
    return Effect.fail(denied("This issue has moved outside the requested GitHub repository."));
  return Effect.succeed(issue);
}

/** repository.issue deliberately excludes GitHub pull requests sharing the issues REST namespace. */
export const fetchIssue = Effect.fn("GitHubIssues.fetchIssue")(function* (
  repo: Repository,
  number: number,
) {
  const result = yield* issueQuery(repo, "verifyIssue", queryFor(base), parameters(repo, number));
  return yield* verify(repo, result.data.repository?.issue, number);
});

export const listRepositoryIssues = Effect.fn("GitHubIssues.listRepositoryIssues")(function* (
  repo: Repository,
  input: {
    readonly query?: string | undefined;
    readonly labels?: ReadonlyArray<string> | undefined;
    readonly assignee?: string | undefined;
    readonly sort?: "created" | "updated" | undefined;
    readonly state?: "open" | "closed" | "all" | undefined;
    readonly limit?: number | undefined;
    readonly cursors?: Readonly<Record<string, string>> | undefined;
  },
) {
  const cursorKey = repo.host + "/" + repo.repository;
  const state = input.state ?? "open";
  if (
    [input.query, ...(input.labels ?? []), input.assignee].some(
      (term) => term && /["\\\r\n]/u.test(term),
    )
  )
    return yield* invalid("Search for plain text without quotes or backslashes.");
  const query = [
    "repo:" + repo.repository,
    "is:issue",
    state === "all" ? "" : "is:" + state,
    input.query ? '"' + input.query + '"' : "",
    ...(input.labels ?? []).map((label) => 'label:"' + label + '"'),
    input.assignee ? 'assignee:"' + input.assignee + '"' : "",
    input.sort === "created" ? "sort:created-desc" : "sort:updated-desc",
  ]
    .filter(Boolean)
    .join(" ");
  const result = yield* searchQuery(
    repo,
    "listIssues",
    `query ThreadIssues($query: String!, $limit: Int!, $after: String) {
    search(query: $query, type: ISSUE, first: $limit, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ... on Issue { ${summaryFields} createdAt closedAt comments { totalCount } } }
    }
  }`,
    { query, limit: input.limit ?? 30, after: input.cursors?.[cursorKey] ?? null },
  );
  const { nodes, pageInfo } = result.data.search;
  const issues = [];
  for (const item of nodes) {
    if (!item) continue;
    issues.push({
      ...summary(repo, yield* verify(repo, item, item.number)),
      createdAt: item.createdAt,
      closedAt: item.closedAt,
    });
  }
  const nextCursors: Record<string, string> = {};
  if (pageInfo.hasNextPage && pageInfo.endCursor) nextCursors[cursorKey] = pageInfo.endCursor;
  return { issues, nextCursors, errors: [] };
});

export const readRepositoryIssue = Effect.fn("GitHubIssues.readRepositoryIssue")(function* (
  repo: Repository,
  number: number,
) {
  const result = yield* readQuery(
    repo,
    "readIssue",
    queryFor(`
    ${summaryFields} createdAt closedAt body
    comments(last:20) { totalCount nodes { id body createdAt author { login } } }
    closedByPullRequestsReferences(first:50, includeClosedPrs:true) {
      pageInfo { hasNextPage } nodes { url title state }
    }
    timelineItems(last:50, itemTypes:[CROSS_REFERENCED_EVENT]) {
      pageInfo { hasPreviousPage }
      nodes { ... on CrossReferencedEvent { source { __typename ... on PullRequest { url title state } } } }
    }
  `),
    parameters(repo, number),
  );
  const issue = yield* verify(repo, result.data.repository?.issue, number);
  const pulls = new Map<
    string,
    { url: string; title: string; state: string; closesIssue: boolean }
  >();
  for (const item of issue.timelineItems.nodes) {
    const source = item?.source;
    if (source?.__typename === "PullRequest" && source.url && source.title && source.state)
      pulls.set(source.url, {
        url: source.url,
        title: source.title,
        state: source.state.toLowerCase(),
        closesIssue: false,
      });
  }
  for (const pull of issue.closedByPullRequestsReferences.nodes)
    if (pull)
      pulls.set(pull.url, {
        url: pull.url,
        title: pull.title,
        state: pull.state.toLowerCase(),
        closesIssue: true,
      });
  let budget = 96000;
  const comments = [];
  for (const comment of issue.comments.nodes.toReversed()) {
    if (!comment) continue;
    if (budget < comment.body.length) break;
    budget -= comment.body.length;
    comments.unshift({ ...comment, author: comment.author?.login ?? null });
  }
  return {
    ...summary(repo, issue),
    createdAt: issue.createdAt,
    closedAt: issue.closedAt,
    body: issue.body,
    states,
    capabilities: {
      create: true,
      edit: false,
      comment: true,
      labels: true,
      assignees: true,
      reactions: false,
      templates: false,
      linkedPullRequests: true,
      events: false,
      search: true,
      internalComments: false,
    },
    comments,
    commentsTruncated: comments.length < issue.comments.totalCount,
    linkedPullRequests: Array.from(pulls.values()),
    linkedPullRequestsTruncated:
      issue.closedByPullRequestsReferences.pageInfo.hasNextPage ||
      issue.timelineItems.pageInfo.hasPreviousPage,
  };
});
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

export const create = Effect.fn("GitHubIssues.postIssue")(function* (
  repo: Repository,
  body: {
    readonly title: string;
    readonly body: string;
    readonly labels: ReadonlyArray<string>;
    readonly assignees: ReadonlyArray<string>;
  },
) {
  const issue = yield* changeIssue(repo, "createIssue", "issues", {
    method: "POST",
    body,
  });
  const target = identity(repo, issue.number);
  if (issue.pull_request || issue.html_url.toLowerCase() !== target.url)
    return yield* failed(
      "Could not verify the newly created GitHub issue. Check the repository before retrying.",
    );
  return { ...target, displayKey: "#" + issue.number };
});

export const comment = Effect.fn("GitHubIssues.postComment")(function* (
  repo: Repository,
  number: number,
  body: { readonly body: string },
) {
  const result = yield* addComment(repo, "commentOnIssue", `issues/${number}/comments`, {
    method: "POST",
    body,
  });
  const target = identity(repo, number);
  if (!result.html_url.toLowerCase().startsWith(target.url + "#issuecomment-"))
    return yield* failed(
      "GitHub did not confirm the comment location. Check the issue before retrying.",
    );
  return target;
});

export const stateChange = Effect.fn("GitHubIssues.stateChange")(function* (value: string) {
  const state = value.trim().toLowerCase().replace(/[ -]/gu, "_");
  const reason = state === "open" ? "reopened" : state === "closed" ? "completed" : state;
  if (!["completed", "not_planned", "duplicate", "reopened"].includes(reason))
    return yield* invalid("Choose Open, Completed, Not planned or Duplicate.");
  return { state: reason === "reopened" ? "open" : "closed", state_reason: reason };
});

export const setState = Effect.fn("GitHubIssues.patchIssue")(function* (
  repo: Repository,
  issue: { readonly number: number; readonly id: string },
  body: { readonly state: string; readonly state_reason: string },
) {
  const { number } = issue;
  const response = yield* changeIssue(repo, "setIssueState", `issues/${number}`, {
    method: "PATCH",
    body,
  });
  const target = identity(repo, number);
  if (
    response.pull_request ||
    response.node_id !== issue.id ||
    response.number !== number ||
    response.html_url.toLowerCase() !== target.url ||
    response.state !== body.state ||
    (body.state === "closed" && response.state_reason !== body.state_reason)
  )
    return yield* failed(
      "GitHub did not confirm the requested state. Check the issue before retrying.",
    );
  return target;
});
