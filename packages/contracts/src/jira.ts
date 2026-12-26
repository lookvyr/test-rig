import * as Schema from "effect/Schema";

import { PositiveInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const shortText = TrimmedNonEmptyString.check(Schema.isMaxLength(255));
const body = Schema.String.check(Schema.isMaxLength(65536));
const labels = Schema.Array(shortText).check(Schema.isMaxLength(100));
const projectKey = TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Z][A-Z0-9_]{0,254}$/u));
export const JiraKey = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]{0,254}-[1-9]\d{0,19}$/u),
);
const fieldId = TrimmedNonEmptyString.check(Schema.isPattern(/^customfield_\d+$/u));

export class JiraError extends Schema.TaggedError<JiraError>()("JiraError", {
  reason: Schema.Literals([
    "disabled",
    "unavailable",
    "unauthenticated",
    "denied",
    "not-found",
    "rate-limited",
    "invalid",
    "stale",
  ]),
  message: Schema.String,
}) {}

export const JiraAccount = Schema.Struct({
  id: shortText,
  host: shortText,
  name: Schema.String,
});
export type JiraAccount = typeof JiraAccount.Type;
export const JiraTextField = Schema.Struct({
  id: fieldId,
  name: Schema.String,
  format: Schema.Literals(["paragraph", "text"]),
});
export type JiraTextField = typeof JiraTextField.Type;
const project = { key: projectKey, name: Schema.String };
export const JiraProject = Schema.Struct({
  ...project,
  acceptanceCriteria: Schema.NullOr(JiraTextField),
});
export type JiraProject = typeof JiraProject.Type;
export const JiraBinding = Schema.Struct({
  // Changes on reconfiguration, so an editor never silently saves against a new account or field.
  id: shortText,
  accountId: shortText,
  projectId: ProjectId,
  projects: Schema.Array(JiraProject),
  agentTools: Schema.Boolean,
});
export type JiraBinding = typeof JiraBinding.Type;
export const JiraConfiguration = Schema.Struct({
  accounts: Schema.Array(JiraAccount),
  bindings: Schema.Array(JiraBinding),
});
export type JiraConfiguration = typeof JiraConfiguration.Type;
export const JiraConfigureInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("connect"),
    site: TrimmedNonEmptyString,
    email: shortText,
    token: TrimmedNonEmptyString,
  }),
  Schema.Struct({ action: Schema.Literal("disconnect"), accountId: shortText }),
  Schema.Struct({
    action: Schema.Literal("bind"),
    accountId: shortText,
    projectId: ProjectId,
    projects: Schema.Array(
      Schema.Struct({ key: projectKey, acceptanceCriteriaId: Schema.NullOr(fieldId) }),
    ).check(Schema.isMaxLength(100)),
    agentTools: Schema.Boolean,
  }),
  Schema.Struct({ action: Schema.Literal("unbind"), projectId: ProjectId }),
]);
export type JiraConfigureInput = typeof JiraConfigureInput.Type;
export const JiraCatalogInput = Schema.Struct({
  accountId: shortText,
  query: Schema.optional(shortText),
});
export const JiraCatalog = Schema.Struct({
  projects: Schema.Array(Schema.Struct(project)),
  fields: Schema.Array(
    Schema.Struct({ ...JiraTextField.fields, projectKey: Schema.optional(projectKey) }),
  ),
  truncated: Schema.Boolean,
});
export type JiraCatalog = typeof JiraCatalog.Type;

const bound = { bindingId: shortText };
const target = { ...bound, key: JiraKey };
export const JiraListInput = Schema.Struct({
  ...bound,
  project: Schema.optional(projectKey),
  state: Schema.optional(Schema.Literals(["open", "closed", "all"])),
  involvement: Schema.optional(Schema.Literals(["assigned", "authored", "watching", "all"])),
  query: Schema.optional(shortText),
  assignee: Schema.optional(shortText),
  labels: Schema.optional(labels),
  sort: Schema.optional(Schema.Literals(["updated", "created"])),
  cursor: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(8192))),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(100))),
  // A single batch for the visible linked tickets, independent of search and state filters.
  keys: Schema.optional(
    Schema.Array(JiraKey).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  ),
});
export type JiraListInput = typeof JiraListInput.Type;
export const JiraStatus = Schema.Struct({
  name: Schema.String,
  category: Schema.Literals(["todo", "inProgress", "done"]),
});
export type JiraStatus = typeof JiraStatus.Type;
export const JiraPerson = Schema.Struct({ id: Schema.String, name: Schema.String });
export type JiraPerson = typeof JiraPerson.Type;
export const JiraReference = Schema.Struct({
  key: JiraKey,
  title: Schema.String,
  type: Schema.String,
  status: JiraStatus,
});
export const JiraIssue = Schema.Struct({
  ...JiraReference.fields,
  id: Schema.String,
  url: Schema.String,
  project: projectKey,
  labels: Schema.Array(Schema.String),
  assignee: Schema.NullOr(JiraPerson),
  reporter: Schema.NullOr(JiraPerson),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  closedAt: Schema.NullOr(Schema.String),
});
export type JiraIssue = typeof JiraIssue.Type;
export const JiraListResult = Schema.Struct({
  issues: Schema.Array(JiraIssue),
  nextCursor: Schema.NullOr(Schema.String),
});
export type JiraListResult = typeof JiraListResult.Type;
export const JiraReadInput = Schema.Struct({
  ...target,
  commentOffset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type JiraReadInput = typeof JiraReadInput.Type;
export const JiraComment = Schema.Struct({
  id: Schema.String,
  author: Schema.NullOr(JiraPerson),
  createdAt: Schema.String,
  body: Schema.String,
  internal: Schema.Boolean,
});
export const JiraTransition = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  to: JiraStatus,
});
export const JiraDetail = Schema.Struct({
  ...JiraIssue.fields,
  description: Schema.String,
  acceptanceCriteria: Schema.NullOr(
    Schema.Struct({ ...JiraTextField.fields, value: Schema.String, editable: Schema.Boolean }),
  ),
  parent: Schema.NullOr(JiraReference),
  related: Schema.Array(Schema.Struct({ ...JiraReference.fields, relationship: Schema.String })),
  transitions: Schema.Array(JiraTransition),
  comments: Schema.Array(JiraComment),
  commentCount: Schema.Int,
  changes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      author: Schema.NullOr(JiraPerson),
      createdAt: Schema.String,
      description: Schema.String,
    }),
  ),
  serviceDesk: Schema.Boolean,
  permissions: Schema.Struct({
    editTitle: Schema.Boolean,
    editDescription: Schema.Boolean,
    editLabels: Schema.Boolean,
    comment: Schema.Boolean,
    assign: Schema.Boolean,
  }),
});
export type JiraDetail = typeof JiraDetail.Type;
export const JiraOptionsInput = Schema.Struct({
  ...bound,
  project: projectKey,
  query: Schema.optional(shortText),
});
export type JiraOptionsInput = typeof JiraOptionsInput.Type;
export const JiraOptions = Schema.Struct({
  issueTypes: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(JiraPerson),
});
export type JiraOptions = typeof JiraOptions.Type;
export const JiraCreateInput = Schema.Struct({
  ...bound,
  project: Schema.optional(projectKey),
  issueTypeId: Schema.optional(shortText),
  title: shortText,
  description: Schema.optional(body),
  labels: Schema.optional(labels),
  assigneeId: Schema.optional(shortText),
});
export type JiraCreateInput = typeof JiraCreateInput.Type;
export const JiraCreated = Schema.Struct({ key: JiraKey, url: Schema.String });
export const JiraChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("title"), value: shortText }),
  Schema.Struct({ kind: Schema.Literal("description"), value: body }),
  Schema.Struct({ kind: Schema.Literal("acceptanceCriteria"), value: body }),
  Schema.Struct({ kind: Schema.Literal("labels"), value: labels }),
  Schema.Struct({ kind: Schema.Literal("assignee"), value: Schema.NullOr(shortText) }),
  Schema.Struct({ kind: Schema.Literal("transition"), transitionId: shortText }),
  Schema.Struct({
    kind: Schema.Literal("comment"),
    body: TrimmedNonEmptyString.check(Schema.isMaxLength(65536)),
    audience: Schema.optional(Schema.Literals(["internal", "public"])),
  }),
]);
export type JiraChange = typeof JiraChange.Type;
export const JiraUpdateInput = Schema.Struct({
  ...target,
  issueId: shortText,
  updatedAt: shortText,
  change: JiraChange,
});
export type JiraUpdateInput = typeof JiraUpdateInput.Type;
export const JiraLinkInput = Schema.Union([
  Schema.Struct({ ...target, threadId: ThreadId, linked: Schema.Literal(true) }),
  // Remove by saved identity, including after a project has been unbound.
  Schema.Struct({ url: TrimmedNonEmptyString, threadId: ThreadId, linked: Schema.Literal(false) }),
]);
export type JiraLinkInput = typeof JiraLinkInput.Type;

const isJiraKey = Schema.is(JiraKey);

function issueKeyInUrl(url: URL) {
  const pathKey = /^\/browse\/([^/]+)\/?$/u.exec(url.pathname)?.[1];
  if (pathKey) return pathKey;
  // Copying the address bar while the issue drawer is open keeps the board URL.
  if (
    !/^\/jira\/(?:software\/)?(?:c\/)?projects\/[^/]+\/(?:boards\/\d+|backlog)(?:\/|$)/u.test(
      url.pathname,
    )
  )
    return;
  const selected = url.searchParams.getAll("selectedIssue");
  return selected.length === 1 ? selected[0] : undefined;
}

/** A saved URL and a typed key must agree on both the issue and the Jira site. */
export function parseJiraReference(value: string) {
  const text = value.trim();
  const url = URL.parse(text);
  if (
    url &&
    (url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !/^([a-z0-9-]+)\.atlassian\.net$/u.test(url.hostname))
  )
    return null;
  const key = (url ? issueKeyInUrl(url) : text)?.toUpperCase();
  if (!key || !isJiraKey(key)) return null;
  return { key, project: key.slice(0, key.lastIndexOf("-")), host: url?.hostname };
}

/** In searches, terms like UTF-8 are text unless the prefix names a connected project.
 * An explicit Jira URL always identifies a site and issue, even outside the connection. */
export function jiraSearchReference(value: string, projects: readonly string[]) {
  const ref = parseJiraReference(value);
  return ref && (ref.host || projects.includes(ref.project)) ? ref : null;
}
