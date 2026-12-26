import type { JiraIssue, ScopedThreadRef, ThreadIssueLink } from "@t3tools/contracts";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useEffectEvent,
  useState,
  type ReactNode,
} from "react";
import { jiraEnvironment, useJiraProjects } from "../../state/jira";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentQueries } from "../../state/query";
import { StatusIcon } from "./IssueControls";
import { linkedStatuses, statusBatches, statusKey } from "./issueList";
import { openThreadIssues } from "./threadIssues";

const LiveIssues = createContext<ReadonlyMap<string, JiraIssue>>(new Map());

export function LinkedIssueStatuses({ children }: { children: ReactNode }) {
  const { connections } = useJiraProjects();
  const threads = useQuietThreadShells(connections.length > 0);
  const batches = useMemo(() => statusBatches(threads, connections), [threads, connections]);
  const atoms = useMemo(
    () =>
      batches.map(({ connection, keys }) =>
        jiraEnvironment.list({
          environmentId: connection.environmentId,
          input: { bindingId: connection.binding.id, keys },
        }),
      ),
    [batches],
  );
  const queries = useEnvironmentQueries(atoms);
  const [previous, setPrevious] = useState<ReadonlyMap<string, JiraIssue>>(() => new Map());
  const current = linkedStatuses(previous, batches, queries);
  if (current !== previous) setPrevious(current);
  const refresh = useEffectEvent(() => {
    if (!document.hidden) for (const q of queries) if (!q.isPending) q.refresh();
  });
  const active = queries.length > 0;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(refresh, 90_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active]);
  const issues = useMemo(() => {
    const byProject = new Map<string, JiraIssue>();
    for (const { connection: source, keys } of batches) {
      for (const key of keys) {
        const issue = current.get(statusKey(source, key));
        if (!issue) continue;
        for (const c of connections) {
          if (
            c.environmentId === source.environmentId &&
            c.account.id === source.account.id &&
            c.binding.projects.some((p) => p.key === issue.project)
          ) {
            byProject.set(c.environmentId + "|" + c.project.id + "|" + issue.url, issue);
          }
        }
      }
    }
    return byProject;
  }, [current, batches, connections]);
  return <LiveIssues.Provider value={issues}>{children}</LiveIssues.Provider>;
}

export function useLinkedIssueSummaries(threadRef: ScopedThreadRef) {
  const all = useContext(LiveIssues);
  return (link: ThreadIssueLink) =>
    all.get(threadRef.environmentId + "|" + link.projectId + "|" + link.url);
}

export function SidebarIssueBadge({
  links,
  threadRef,
  activate,
}: {
  links: readonly ThreadIssueLink[];
  threadRef: ScopedThreadRef;
  activate: () => void;
}) {
  const summary = useLinkedIssueSummaries(threadRef);
  const first = links[0];
  if (!first) return null;
  const issue = summary(first);
  const label = [first.key, issue?.title ?? first.title, issue?.status.name]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      title={label}
      aria-label={`Open ${label}`}
      className="inline-flex max-w-32 min-w-4 items-center gap-1 rounded text-xs tabular-nums text-muted-foreground hover:text-foreground hover:underline @max-[12rem]/linked-row:shrink-0"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        openThreadIssues(threadRef, links.length === 1 ? first.url : undefined);
        activate();
      }}
    >
      <StatusIcon className="size-3" status={issue?.status} />
      <span className="truncate @max-[12rem]/linked-row:hidden" dir="rtl">
        <bdi>{first.key}</bdi>
      </span>
      {links.length > 1 && <span>+{links.length - 1}</span>}
    </button>
  );
}
