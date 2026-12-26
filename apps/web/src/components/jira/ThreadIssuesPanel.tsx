import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { parseJiraReference, type ScopedThreadRef, type ThreadIssueLink } from "@t3tools/contracts";
import { ChevronRightIcon, Link2Icon, Link2OffIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import {
  jiraEnvironment,
  useJiraProjects,
  useThreadJira,
  type JiraConnection,
} from "../../state/jira";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { JiraIcon } from "../Icons";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { IssueDetail } from "./IssueDetail";
import { useLinkedIssueSummaries } from "./SidebarIssues";
import { IssueTypeIcon, StatusBadge, StatusIcon } from "./IssueControls";
import {
  backToPreviousIssue,
  openThreadIssues,
  selectThreadIssue,
  useIssueSelection,
} from "./threadIssues";
import { useJiraAction } from "./useJiraAction";

export function ThreadIssueRows({
  threadRef,
  jira,
}: {
  threadRef: ScopedThreadRef;
  jira: ReturnType<typeof useThreadJira>;
}) {
  const summary = useLinkedIssueSummaries(threadRef);
  const { links, connection } = jira;
  if (!links.length && !connection) return null;
  return (
    <ThreadDetailsSection headingId="thread-details-issues" title="Issues" showHeading={false}>
      {links.map((link) => {
        const current = summary(link);
        return (
          <ThreadDetailsControl
            key={link.url}
            title={[current?.title ?? link.title, current?.status.name].filter(Boolean).join(" · ")}
            onClick={() => openThreadIssues(threadRef, link.url)}
          >
            {current ? <StatusIcon status={current.status} /> : <JiraIcon />}
            <span className="shrink-0">{link.key}</span>
            <span className="min-w-0 truncate text-muted-foreground">
              {current?.title ?? link.title}
            </span>
          </ThreadDetailsControl>
        );
      })}
      <ThreadDetailsControl onClick={() => openThreadIssues(threadRef)}>
        <Link2Icon />
        {links.length ? "Manage issues" : "Link Jira issue"}
      </ThreadDetailsControl>
    </ThreadDetailsSection>
  );
}

function matchingKey(value: string, connection: JiraConnection | null) {
  const ref = parseJiraReference(value);
  return ref &&
    connection &&
    (!ref.host || ref.host === connection.account.host) &&
    connection.binding.projects.some((p) => p.key === ref.project)
    ? ref.key
    : null;
}

function ThreadIssueSearch({
  threadRef,
  connection,
  links,
}: {
  threadRef: ScopedThreadRef;
  connection: JiraConnection;
  links: readonly ThreadIssueLink[];
}) {
  const { environmentId, threadId } = threadRef;
  const link = useJiraAction(environmentId, jiraEnvironment.link);
  const [search, setSearch] = useState("");
  const query = useDebouncedValue(search.trim(), 250);
  const key = matchingKey(search, connection);
  const bindingId = connection.binding.id;
  const saved = key && links.find((l) => l.key === key && l.host === connection.account.host);
  const mismatch = !!parseJiraReference(query)?.host && !matchingKey(query, connection);
  const results = useEnvironmentQuery(
    mismatch
      ? null
      : jiraEnvironment.list({
          environmentId,
          input: { bindingId, query: query || undefined, state: query ? "all" : "open", limit: 15 },
        }),
  );
  function attach(key: string) {
    const url = `https://${connection.account.host}/browse/${key}`;
    void link.submit({ bindingId, key, threadId, linked: true }, () =>
      selectThreadIssue(threadRef, url),
    );
  }
  return (
    <div className="space-y-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (saved) selectThreadIssue(threadRef, saved.url);
          else if (key) attach(key);
        }}
      >
        <div className="relative min-w-0 flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="[&_input]:pl-8"
            aria-label="Find Jira issue"
            value={search}
            placeholder="Search, paste a URL or enter a key"
            maxLength={255}
            onChange={(event) => {
              setSearch(event.target.value);
              link.clearError();
            }}
          />
        </div>
        {key && (
          <Button type="submit" size="sm" disabled={link.busy}>
            <Link2Icon />
            {saved ? "Open" : "Link"} {key}
          </Button>
        )}
      </form>
      {(link.error || results.error || mismatch) && (
        <p role="alert" className="text-xs text-destructive">
          {link.error ?? results.error ?? "Use an issue from a connected Jira project."}
        </p>
      )}
      <p className="text-xs font-medium text-muted-foreground">
        {query ? "Search results" : "Recently updated"} ·{" "}
        {connection.binding.projects.map((p) => p.key).join(", ")}
      </p>
      <div className="space-y-0.5">
        {results.data?.issues.map((issue) => (
          <div
            key={issue.key}
            className="group flex items-center gap-1 rounded-lg pr-1 hover:bg-muted"
          >
            <button
              className="flex min-w-0 flex-1 flex-col gap-1 px-2 py-2 text-left"
              type="button"
              onClick={() => selectThreadIssue(threadRef, issue.url)}
            >
              <span className="flex w-full items-center gap-1.5 text-xs text-muted-foreground">
                <IssueTypeIcon type={issue.type} />
                {issue.key}
                <StatusBadge status={issue.status} />
              </span>
              <span className="w-full truncate text-sm">{issue.title}</span>
            </button>
            {links.some((l) => l.url === issue.url) ? (
              <span className="pr-1 text-xs text-muted-foreground">Linked</span>
            ) : key === issue.key ? null : (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                disabled={link.busy}
                aria-label={`Link ${issue.key}`}
                title="Link to this thread"
                onClick={() => attach(issue.key)}
              >
                <PlusIcon />
              </Button>
            )}
          </div>
        ))}
        {results.isPending && !results.data ? (
          <p className="py-3 text-xs text-muted-foreground">Loading issues…</p>
        ) : (
          results.data?.issues.length === 0 && (
            <p className="py-3 text-xs text-muted-foreground">No matching issues.</p>
          )
        )}
      </div>
    </div>
  );
}

export function ThreadIssuesPanel({ threadRef }: { threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  const summary = useLinkedIssueSummaries(threadRef);
  const { connection, config, enabled, links } = useThreadJira(threadRef);
  const { connections } = useJiraProjects();
  const history = useIssueSelection((state) => state[scopedThreadKey(threadRef)]);
  const selected = history?.at(-1);
  const unlink = useJiraAction(threadRef.environmentId, jiraEnvironment.link);
  // A related issue can belong to another mapped project on the same account.
  const current =
    selected && history && history.length > 1 && connection && !matchingKey(selected, connection)
      ? (connections.find(
          (c) =>
            c.environmentId === connection.environmentId &&
            c.account.id === connection.account.id &&
            matchingKey(selected, c),
        ) ?? null)
      : connection;
  const key = selected ? matchingKey(selected, current) : null;
  // A configuration subscription keeps waiting for the next change after its first value.
  const loading = !config.data && !config.error;
  if (!enabled) return null;
  if (key && current) {
    return (
      <IssueDetail
        key={current.binding.id + key}
        connection={current}
        issueKey={key}
        threadRef={threadRef}
        open={(next, key) =>
          selectThreadIssue(threadRef, `https://${next.account.host}/browse/${key}`, history)
        }
        onBack={() => backToPreviousIssue(threadRef)}
        onClose={() => selectThreadIssue(threadRef, null)}
      />
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-4">
        <JiraIcon className="size-4 text-blue-500" />
        <h2 className="text-sm font-medium">Thread issues</h2>
        <Button
          size="xs"
          variant="ghost-muted"
          className="ml-auto"
          onClick={() => void navigate({ to: "/issues" })}
        >
          All issues
          <ChevronRightIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {links.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-xs font-medium text-muted-foreground">Linked to this thread</h3>
            {links.map((item) => {
              const available = !!matchingKey(item.url, connection);
              const current = summary(item);
              return (
                <div className="flex items-center gap-2 rounded-lg border px-3 py-2" key={item.url}>
                  <button
                    className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                    type="button"
                    disabled={!available}
                    onClick={() => selectThreadIssue(threadRef, item.url)}
                  >
                    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Link2Icon className="size-3" />
                      {item.key}
                      {current && <StatusBadge status={current.status} />}
                      {!available && config.data && " · Project disconnected"}
                    </span>
                    <span className="w-full truncate text-sm font-medium">
                      {current?.title ?? item.title}
                    </span>
                  </button>
                  <Button
                    variant="ghost-muted"
                    size="icon-sm"
                    title="Unlink from thread"
                    aria-label={`Unlink ${item.key}`}
                    disabled={unlink.busy}
                    onClick={() =>
                      void unlink.submit({
                        linked: false,
                        threadId: threadRef.threadId,
                        url: item.url,
                      })
                    }
                  >
                    <Link2OffIcon />
                  </Button>
                </div>
              );
            })}
            {unlink.error && (
              <p role="alert" className="text-xs text-destructive">
                {unlink.error}
              </p>
            )}
          </section>
        )}
        {connection ? (
          <ThreadIssueSearch
            key={connection.binding.id}
            threadRef={threadRef}
            connection={connection}
            links={links}
          />
        ) : (
          <div className="space-y-3 text-sm text-muted-foreground">
            <p>
              {config.error ??
                (loading
                  ? "Loading connections…"
                  : "Connect this project to Jira to browse and link issues.")}
            </p>
            {!loading && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/source-control" })}
              >
                Jira settings
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
