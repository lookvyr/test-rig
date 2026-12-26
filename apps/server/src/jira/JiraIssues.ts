import {
  jiraSearchReference,
  parseJiraReference,
  type JiraAccount,
  type JiraBinding,
  type JiraCreateInput,
  type JiraDetail,
  type JiraIssue,
  type JiraListInput,
  type JiraOptionsInput,
  type JiraPerson,
  type JiraReadInput,
  type JiraStatus,
  type JiraUpdateInput,
  type ThreadIssueLink,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import { adfToMarkdown, hasUnwritableContent, markdownToAdf } from "./adf.ts";
import {
  fail,
  fieldFormat,
  type Issue,
  type JiraApi,
  type Related,
  type Status,
  type User,
} from "./JiraApi.ts";

const statusOf = (status: Status): JiraStatus => ({
  name: status.name,
  category:
    status.statusCategory?.key === "done"
      ? "done"
      : status.statusCategory?.key === "indeterminate"
        ? "inProgress"
        : "todo",
});
const personOf = (user: User): JiraPerson => ({
  id: user.accountId,
  name: user.displayName?.trim() || user.accountId,
});
const actorOf = (user?: User | null) => (user ? personOf(user) : null);
const iso = (value: string) => {
  const time = DateTime.make(value.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2"));
  return Option.match(time, { onNone: () => value, onSome: DateTime.formatIso });
};
const reference = ({ key, fields }: Related) => ({
  key,
  title: fields.summary,
  type: fields.issuetype?.name ?? "Issue",
  status: statusOf(fields.status),
});
function summarize(host: string, issue: Issue): JiraIssue {
  const { key, id, fields } = issue;
  return {
    ...reference(issue),
    id,
    url: `https://${host}/browse/${key}`,
    project: fields.project.key,
    labels: fields.labels ?? [],
    assignee: actorOf(fields.assignee),
    reporter: actorOf(fields.reporter),
    createdAt: iso(fields.created),
    updatedAt: iso(fields.updated),
    closedAt: fields.resolutiondate ? iso(fields.resolutiondate) : null,
  };
}

const quoted = (value: string) => '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
export function searchJql(projects: readonly string[], input: JiraListInput) {
  const clauses = [`project IN (${projects.map(quoted).join(", ")})`];
  if (input.keys?.length)
    return clauses.concat(`key IN (${input.keys.map(quoted).join(", ")})`).join(" AND ");
  if (input.state !== "all")
    clauses.push("statusCategory " + (input.state === "closed" ? "=" : "!=") + " Done");
  switch (input.involvement) {
    case "assigned":
      clauses.push("assignee = currentUser()");
      break;
    case "authored":
      clauses.push("reporter = currentUser()");
      break;
    case "watching":
      clauses.push("watcher = currentUser()");
      break;
  }
  if (input.assignee) clauses.push("assignee = " + quoted(input.assignee));
  for (const label of input.labels ?? []) clauses.push("labels = " + quoted(label));
  if (input.query) {
    const ref = jiraSearchReference(input.query, projects);
    const number = /^#?([1-9]\d*)$/u.exec(input.query)?.[1];
    if (ref) clauses.push("key = " + quoted(ref.key));
    else if (number && projects.length === 1)
      clauses.push(
        `(text ~ ${quoted(input.query)} OR key = ${quoted(projects[0] + "-" + number)})`,
      );
    else clauses.push("text ~ " + quoted(input.query));
  }
  return (
    clauses.join(" AND ") +
    " ORDER BY " +
    (input.sort === "created" ? "created" : "updated") +
    " DESC, key DESC"
  );
}

function changeLog(issue: Issue, criteriaId?: string) {
  return (issue.changelog?.histories ?? []).flatMap((entry) =>
    entry.items.flatMap((item, index) => {
      const to = item.toString?.trim();
      const description = (() => {
        if (criteriaId && item.fieldId === criteriaId) return "updated the acceptance criteria";
        switch (item.field) {
          case "status":
            return to ? `changed status to ${to}` : null;
          case "labels":
            return to ? `set labels to ${to}` : "cleared labels";
          case "assignee":
            return to ? `assigned this to ${to}` : "removed the assignee";
          case "summary":
            return to ? `changed the title to “${to}”` : null;
          case "description":
            return "updated the description";
          default:
            return null;
        }
      })();
      return description
        ? [
            {
              id: `${entry.id}:${index}`,
              author: actorOf(entry.author),
              createdAt: iso(entry.created),
              description,
            },
          ]
        : [];
    }),
  );
}

function editable(issue: Issue, canEdit: boolean, field: string) {
  const meta = issue.editmeta?.fields[field];
  return canEdit && !!meta && (meta.operations === undefined || meta.operations.includes("set"));
}
function textEditable(value: unknown, markdown: string) {
  if (value == null) return true;
  if (typeof value !== "object" || !("type" in value) || value.type !== "doc") return false;
  return !hasUnwritableContent(value, markdown);
}
function labelNames(values: readonly string[] | undefined) {
  const names = [...new Set(values?.map((name) => name.trim()))];
  return names.some((name) => !name || /\s/u.test(name))
    ? Effect.fail(fail("invalid", "Jira labels cannot contain spaces."))
    : Effect.succeed(names);
}

const wrongProject = () =>
  fail("denied", "Choose an issue from a Jira project connected to this Test Rig project.");
const noEdit = () =>
  fail(
    "denied",
    "This field cannot be edited safely here. Check permissions and formatting in Jira.",
  );
const stale = () =>
  fail("stale", "The issue has changed. Refresh it and review your edit before saving.");

// Enhanced JQL search is eventually consistent. Ask Jira to reconcile only the
// last minute of writes on this account, never IDs from another site.
export function recentWrites() {
  let writes: { accountId: string; id: number; time: number }[] = [];
  return {
    note: (accountId: string, issueId: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((time) => {
          const id = Number(issueId);
          if (!Number.isSafeInteger(id) || id <= 0) return;
          writes = writes.filter((i) => i.accountId !== accountId || i.id !== id).slice(-49);
          writes.push({ accountId, id, time });
        }),
      ),
    ids: (accountId: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) =>
          writes.filter((i) => i.accountId === accountId && now - i.time < 60_000).map((i) => i.id),
        ),
      ),
  };
}

export function makeIssues(
  api: JiraApi,
  account: JiraAccount,
  binding: JiraBinding,
  recent: ReturnType<typeof recentWrites>,
) {
  const { host } = account;
  const projectFor = (key: string | undefined) => {
    const project =
      key === undefined ? binding.projects[0] : binding.projects.find((p) => p.key === key);
    return project ? Effect.succeed(project) : Effect.fail(wrongProject());
  };
  const target = (key: string) => {
    const ref = parseJiraReference(key);
    if (!ref || ref.key !== key)
      return Effect.fail(fail("invalid", "Enter a Jira issue key such as APP-123."));
    return projectFor(ref.project);
  };
  const checked = Effect.fn("JiraIssues.checked")(function* (
    key: string,
    detail: boolean,
    history = true,
  ) {
    const project = yield* target(key);
    const issue = yield* api.get(
      key,
      detail,
      detail ? project.acceptanceCriteria?.id : undefined,
      history,
    );
    // Jira can resolve an old key to a moved issue. Never follow that redirect into another project.
    if (issue.key !== key || issue.fields.project.key !== project.key) return yield* wrongProject();
    return { issue, project };
  });
  const link = Effect.fn("JiraIssues.link")(function* (
    key: string,
    source: ThreadIssueLink["source"],
  ) {
    const { issue } = yield* checked(key, false);
    const summary = summarize(host, issue);
    return {
      projectId: binding.projectId,
      tracker: "jira",
      host,
      scope: summary.project,
      key,
      displayKey: key,
      url: summary.url,
      title: summary.title,
      source,
    } satisfies ThreadIssueLink;
  });
  const list = Effect.fn("JiraIssues.list")(function* (input: JiraListInput) {
    const projects = input.project
      ? [(yield* projectFor(input.project)).key]
      : binding.projects.map((p) => p.key);
    const ref = input.query ? jiraSearchReference(input.query, projects) : null;
    if (ref && ((ref.host && ref.host !== host) || !projects.includes(ref.project)))
      return yield* wrongProject();
    for (const key of input.keys ?? [])
      if (!projects.includes((yield* target(key)).key)) return yield* wrongProject();
    const page = yield* api.search(
      searchJql(projects, input),
      input.keys?.length ?? input.limit ?? 40,
      input.cursor,
      yield* recent.ids(account.id),
    );
    const issues = page.issues
      .filter(
        (i) =>
          projects.includes(i.fields.project.key) &&
          i.key.startsWith(i.fields.project.key + "-") &&
          (!input.keys || input.keys.includes(i.key)),
      )
      .map((i) => summarize(host, i));
    return { issues, nextCursor: page.nextPageToken ?? null };
  });
  const read = Effect.fn("JiraIssues.read")(function* (input: JiraReadInput, activity = true) {
    const { issue, project } = yield* checked(input.key, true, activity);
    const [page, permissions] = yield* Effect.all(
      [
        activity
          ? api.comments(issue.id, input.commentOffset ?? 0)
          : Effect.succeed({ comments: [], total: 0 }),
        api.permissions(issue.key).pipe(
          Effect.map(({ permissions }) => permissions),
          Effect.orElseSucceed(() => null),
        ),
      ],
      { concurrency: 2 },
    );
    const allowed = (name: string) => permissions?.[name]?.havePermission === true;
    const canEdit = allowed("EDIT_ISSUES");
    const { fields } = issue;
    const field = project.acceptanceCriteria;
    const raw = field ? fields[field.id] : undefined;
    const description = adfToMarkdown(fields.description);
    const criteria = adfToMarkdown(raw);
    const meta = field ? issue.editmeta?.fields[field.id] : undefined;
    const ac =
      field &&
      (raw != null || meta) &&
      (meta?.schema === undefined || fieldFormat(meta.schema) === field.format)
        ? {
            ...field,
            value: criteria,
            editable:
              editable(issue, canEdit, field.id) &&
              (field.format === "text"
                ? raw == null || typeof raw === "string"
                : textEditable(raw, criteria)),
          }
        : null;
    const transitions = (allowed("TRANSITION_ISSUES") ? (issue.transitions ?? []) : []).map(
      (t) => ({ id: t.id, name: t.name, to: statusOf(t.to) }),
    );
    const rank = { todo: 0, inProgress: 1, done: 2 };
    transitions.sort((a, b) => rank[a.to.category] - rank[b.to.category]);
    const related = [
      ...(fields.subtasks ?? []).map((i) => ({ ...reference(i), relationship: "Subtask" })),
      ...(fields.issuelinks ?? []).flatMap((l) => [
        ...(l.outwardIssue ? [{ ...reference(l.outwardIssue), relationship: l.type.outward }] : []),
        ...(l.inwardIssue ? [{ ...reference(l.inwardIssue), relationship: l.type.inward }] : []),
      ]),
    ];
    return {
      ...summarize(host, issue),
      description,
      acceptanceCriteria: ac,
      parent: fields.parent ? reference(fields.parent) : null,
      related,
      transitions,
      serviceDesk: fields.project.projectTypeKey === "service_desk",
      comments: page.comments.map((c) => ({
        id: c.id,
        author: actorOf(c.author),
        createdAt: iso(c.created),
        body: adfToMarkdown(c.body),
        internal: c.jsdPublic === false,
      })),
      commentCount: page.total,
      changes: changeLog(issue, field?.id),
      permissions: {
        editTitle: editable(issue, canEdit, "summary"),
        editDescription:
          editable(issue, canEdit, "description") && textEditable(fields.description, description),
        editLabels: editable(issue, canEdit, "labels"),
        comment: allowed("ADD_COMMENTS") && !!fields.project.projectTypeKey,
        assign: editable(issue, allowed("ASSIGN_ISSUES"), "assignee"),
      },
    } satisfies JiraDetail;
  });
  const options = Effect.fn("JiraIssues.options")(function* (input: JiraOptionsInput) {
    const project = yield* projectFor(input.project);
    const [types, labels, users] = yield* Effect.all(
      [
        input.query
          ? Effect.succeed([])
          : api.types(project.key).pipe(Effect.orElseSucceed(() => [])),
        input.query
          ? Effect.succeed([])
          : api.labels.pipe(
              Effect.map((l) => l.values),
              Effect.orElseSucceed(() => []),
            ),
        api.users(project.key, input.query).pipe(Effect.orElseSucceed(() => [])),
      ],
      { concurrency: 3 },
    );
    return {
      issueTypes: types,
      labels,
      assignees: users.filter((u) => u.active !== false && u.accountType !== "app").map(personOf),
    };
  });
  const prepareCreate = Effect.fn("JiraIssues.prepareCreate")(function* (input: JiraCreateInput) {
    const project = yield* projectFor(input.project);
    const types = yield* api.types(project.key);
    const type = input.issueTypeId
      ? types.find((t) => t.id === input.issueTypeId)
      : (types.find((t) => t.name === "Task") ?? types[0]);
    if (!type)
      return yield* fail("invalid", "Choose an available issue type in this Jira project.");
    const labels = yield* labelNames(input.labels);
    return { project: project.key, type, labels };
  });
  const create = Effect.fn("JiraIssues.create")(function* (input: JiraCreateInput) {
    const { project, type, labels } = yield* prepareCreate(input);
    const { id, key } = yield* api.create({
      project: { key: project },
      issuetype: { id: type.id },
      summary: input.title,
      ...(input.description?.trim() ? { description: markdownToAdf(input.description) } : {}),
      ...(labels.length ? { labels } : {}),
      ...(input.assigneeId ? { assignee: { accountId: input.assigneeId } } : {}),
    });
    if (!key.startsWith(project + "-"))
      return yield* fail(
        "unavailable",
        "Jira did not confirm the new issue's location. Refresh before retrying.",
      );
    yield* recent.note(account.id, id);
    return { key, url: `https://${host}/browse/${key}` };
  });
  const update = Effect.fn("JiraIssues.update")(
    function* (input: JiraUpdateInput) {
      const { change } = input;
      const current = yield* read(input, false);
      if (current.id !== input.issueId || current.updatedAt !== input.updatedAt)
        return yield* stale();
      const { permissions: p, id } = current;
      switch (change.kind) {
        case "title":
          if (!p.editTitle) return yield* noEdit();
          return yield* api.edit(id, { summary: change.value });
        case "description":
          if (!p.editDescription) return yield* noEdit();
          return yield* api.edit(id, {
            description: change.value.trim() ? markdownToAdf(change.value) : null,
          });
        case "acceptanceCriteria": {
          const field = current.acceptanceCriteria;
          if (!field?.editable) return yield* noEdit();
          if (
            field.format === "text" &&
            (change.value.length > 255 || /[\r\n]/u.test(change.value))
          )
            return yield* fail("invalid", "Use a single line of up to 255 characters.");
          return yield* api.edit(id, {
            [field.id]: !change.value.trim()
              ? null
              : field.format === "text"
                ? change.value
                : markdownToAdf(change.value),
          });
        }
        case "labels":
          if (!p.editLabels) return yield* noEdit();
          return yield* api.edit(id, { labels: yield* labelNames(change.value) });
        case "assignee":
          if (!p.assign) return yield* noEdit();
          return yield* api.edit(id, {
            assignee: change.value ? { accountId: change.value } : null,
          });
        case "transition":
          if (!current.transitions.some((t) => t.id === change.transitionId))
            return yield* fail(
              "stale",
              "This transition is no longer available. Refresh the issue.",
            );
          return yield* api.transition(id, change.transitionId);
        case "comment":
          if (!p.comment) return yield* fail("denied", "This account cannot comment on the issue.");
          if (!current.serviceDesk && change.audience === "internal")
            return yield* fail("invalid", "This issue does not support internal notes.");
          return yield* api.comment(
            id,
            markdownToAdf(change.body),
            current.serviceDesk ? change.audience !== "public" : undefined,
          );
      }
    },
    (effect, input) => Effect.tap(effect, () => recent.note(account.id, input.issueId)),
  );
  return { link, list, read, options, create, prepareCreate, update };
}
