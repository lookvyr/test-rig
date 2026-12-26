import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  jiraSearchReference,
  type EnvironmentId,
  type JiraIssue,
  type JiraListInput,
  type JiraListResult,
  type JiraProject,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { JiraConnection, JiraProjectConnection } from "../../state/jira";

export interface IssueSource {
  id: string;
  connection: JiraProjectConnection;
  scope: JiraProject;
  origin: string;
}

export const issueSourceId = (connection: JiraConnection, projectKey: string) =>
  JSON.stringify([connection.environmentId, connection.account.id, projectKey]);

export function issueSources(
  connections: readonly JiraProjectConnection[],
  environments?: ReadonlyMap<EnvironmentId, string>,
) {
  const unique = new Map<string, IssueSource>();
  for (const connection of connections) {
    const { account, environmentId } = connection;
    const origin = [account.host, account.name, environments?.get(environmentId)]
      .filter(Boolean)
      .join(" · ");
    for (const scope of connection.binding.projects) {
      const id = issueSourceId(connection, scope.key);
      const previous = unique.get(id);
      if (!previous || (!previous.scope.acceptanceCriteria && scope.acceptanceCriteria)) {
        unique.set(id, { id, connection, scope, origin });
      }
    }
  }
  return [...unique.values()];
}

export const IssueFilters = Schema.Struct({
  source: Schema.String,
  query: Schema.String,
  state: Schema.Literals(["open", "all", "closed"]),
  involvement: Schema.Literals(["all", "assigned", "authored", "watching"]),
  label: Schema.String,
  assignee: Schema.String,
  sort: Schema.Literals(["updated", "created"]),
});
export type IssueFilters = typeof IssueFilters.Type;
export const SavedViews = Schema.Array(
  Schema.Struct({ name: Schema.String, filters: IssueFilters }),
);
export const defaults: IssueFilters = {
  source: "",
  query: "",
  state: "open",
  involvement: "all",
  label: "",
  assignee: "",
  sort: "updated",
};

export function filteredSources(sources: readonly IssueSource[], filters: IssueFilters) {
  const ref = jiraSearchReference(
    filters.query,
    sources.map((s) => s.scope.key),
  );
  return sources.filter(
    ({ id, scope, connection }) =>
      (!filters.source || id === filters.source) &&
      (!ref || (scope.key === ref.project && (!ref.host || ref.host === connection.account.host))),
  );
}

export function listInput(
  source: IssueSource,
  filters: IssueFilters,
  cursor?: string,
): JiraListInput {
  const { state, query, involvement, sort, label, assignee } = filters;
  const labels = mergeLabels([], label);
  return {
    bindingId: source.connection.binding.id,
    project: source.scope.key,
    query: query.trim() || undefined,
    state: jiraSearchReference(query, [source.scope.key]) ? "all" : state,
    involvement,
    sort,
    labels: labels.length ? labels : undefined,
    assignee: assignee || undefined,
    cursor,
    limit: 40,
  };
}

/** Only refresh a bounded set of active links, grouped by connection rather than by row. */
export function statusBatches(
  threads: readonly EnvironmentThreadShell[],
  connections: readonly JiraProjectConnection[],
) {
  const groups = new Map<string, { connection: JiraProjectConnection; keys: Set<string> }>();
  if (!connections.length) return [];
  const seen = new Set<string>();
  for (const thread of threads) {
    if (
      !thread.issues?.length ||
      thread.archivedAt ||
      thread.settledAt ||
      thread.settledOverride === "settled"
    )
      continue;
    const connection = connections.find(
      (c) => c.environmentId === thread.environmentId && c.project.id === thread.projectId,
    );
    if (!connection) continue;
    for (const link of thread.issues) {
      if (
        link.tracker !== "jira" ||
        link.host !== connection.account.host ||
        !connection.binding.projects.some((p) => p.key === link.scope)
      )
        continue;
      const identity = thread.environmentId + "|" + connection.account.id + "|" + link.key;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const id = thread.environmentId + "|" + connection.binding.id;
      const group = groups.get(id) ?? { connection, keys: new Set<string>() };
      group.keys.add(link.key);
      groups.set(id, group);
      if (seen.size >= 100) break;
    }
    if (seen.size >= 100) break;
  }
  return [...groups.values()].map(({ connection, keys }) => ({
    connection,
    keys: [...keys].sort(),
  }));
}

export function mergeLabels(labels: readonly string[], text: string) {
  return [...new Set([...labels, ...text.split(/[,\s]+/u).filter(Boolean)])];
}

export const statusKey = (connection: JiraConnection, key: string) =>
  connection.environmentId + "|" + connection.binding.id + "|" + key;

// Changing one link changes the entire batch's query key. Carry matching
// statuses only through loading, never past a failed or incomplete response.
export function linkedStatuses(
  previous: ReadonlyMap<string, JiraIssue>,
  batches: ReturnType<typeof statusBatches>,
  queries: readonly { data: JiraListResult | null; error: string | null }[],
) {
  const next = new Map<string, JiraIssue>();
  batches.forEach(({ connection, keys }, index) => {
    const query = queries[index];
    if (!query || query.error) return;
    if (query.data) {
      for (const issue of query.data.issues) next.set(statusKey(connection, issue.key), issue);
    } else {
      for (const key of keys) {
        const id = statusKey(connection, key);
        const issue = previous.get(id);
        if (issue) next.set(id, issue);
      }
    }
  });
  return next.size === previous.size && [...next].every(([id, issue]) => previous.get(id) === issue)
    ? previous
    : next;
}
