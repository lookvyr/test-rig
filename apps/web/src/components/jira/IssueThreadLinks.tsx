import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  canManageIssueLinks,
  type JiraIssue,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronRightIcon,
  Link2Icon,
  Link2OffIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useState } from "react";
import { useQuietThreadShells } from "../../state/entities";
import { jiraEnvironment, type JiraConnection, useJiraProjects } from "../../state/jira";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { openThreadIssues } from "./threadIssues";
import { useJiraAction } from "./useJiraAction";

export function IssueThreadLinks({
  connection,
  issue,
  threadRef,
}: {
  connection: JiraConnection;
  issue: JiraIssue;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const { environmentId } = connection;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const link = useJiraAction(environmentId, jiraEnvironment.link);
  const { connections } = useJiraProjects();
  const matching = connections.filter(
    (c) =>
      c.environmentId === environmentId &&
      c.account.id === connection.account.id &&
      c.binding.projects.some((p) => p.key === issue.project),
  );
  const local = useQuietThreadShells().filter((t) => t.environmentId === environmentId);
  const byId = new Map(local.map((t) => [t.id, t]));
  const threads = local.filter(
    (t) =>
      t.archivedAt === null &&
      canManageIssueLinks(
        t.source,
        t.lineage.parentThreadId ? byId.get(t.lineage.parentThreadId) : null,
      ),
  );
  const linked = (id: ThreadId) =>
    threads.find((t) => t.id === id)?.issues?.some((i) => i.url === issue.url);
  const linkedThreads = threads.filter((t) =>
    t.issues?.some((i) => i.tracker === "jira" && i.url === issue.url),
  );
  const linkedHere = threadRef && linked(threadRef.threadId);
  function toggle(id: ThreadId) {
    const thread = threads.find((t) => t.id === id);
    const binding = matching.find((c) => c.binding.projectId === thread?.projectId)?.binding;
    if (linked(id)) void link.submit({ threadId: id, url: issue.url, linked: false });
    else if (binding)
      void link.submit({ threadId: id, bindingId: binding.id, key: issue.key, linked: true }, () =>
        setOpen(false),
      );
  }
  const available = threads
    .filter(
      (t) =>
        matching.some((c) => c.binding.projectId === t.projectId) &&
        t.title.toLowerCase().includes(query.toLowerCase()),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 40);
  const canLinkHere =
    threadRef &&
    threads.some(
      (t) =>
        t.id === threadRef.threadId && matching.some((c) => c.binding.projectId === t.projectId),
    );
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1">
        {canLinkHere && (
          <Button
            variant={linkedHere ? "ghost-muted" : "outline"}
            size="xs"
            disabled={link.busy}
            onClick={() => toggle(threadRef.threadId)}
          >
            {linkedHere ? (
              <>
                <Link2OffIcon />
                Unlink from this thread
              </>
            ) : (
              <>
                <Link2Icon />
                Link to this thread
              </>
            )}
          </Button>
        )}
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setQuery("");
            link.clearError();
          }}
        >
          <PopoverTrigger
            render={
              <Button
                size="xs"
                variant={canLinkHere ? "ghost-muted" : "outline"}
                aria-label="Link issue to a thread"
              />
            }
          >
            <Link2Icon />
            {canLinkHere ? "Other threads" : "Link thread"}
          </PopoverTrigger>
          <PopoverPopup align="start" width="md" padding="compact">
            <p className="mb-2 text-sm font-medium">Link {issue.key} to a thread</p>
            <Input
              autoFocus
              size="sm"
              aria-label="Search threads"
              placeholder="Search threads…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="mt-2 max-h-60 space-y-0.5 overflow-y-auto">
              {available.map((t) => (
                <Button
                  key={t.id}
                  variant="ghost"
                  size="sm"
                  className="flex w-full justify-start"
                  disabled={link.busy}
                  aria-pressed={!!linked(t.id)}
                  onClick={() => toggle(t.id)}
                >
                  <MessageSquareIcon className="shrink-0" />
                  <span className="truncate">{t.title}</span>
                  {matching.length > 1 && (
                    <span className="ml-auto max-w-24 truncate text-2xs text-muted-foreground">
                      {matching.find((c) => c.project.id === t.projectId)?.project.title}
                    </span>
                  )}
                  {linked(t.id) && <CheckIcon className="ml-auto shrink-0" />}
                </Button>
              ))}
              {!available.length && (
                <p className="p-2 text-xs text-muted-foreground">
                  {query
                    ? "No matching threads."
                    : "Start a thread in a connected project to link it here."}
                </p>
              )}
            </div>
            {link.error && (
              <p role="alert" className="text-xs text-destructive">
                {link.error}
              </p>
            )}
          </PopoverPopup>
        </Popover>
      </div>
      {linkedThreads
        .filter((t) => t.id !== threadRef?.threadId)
        .map((t) => (
          <div key={t.id} className="flex items-center gap-1">
            <button
              type="button"
              className="inline-flex min-w-0 items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                const target = scopeThreadRef(environmentId, t.id);
                openThreadIssues(target, issue.url);
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(target),
                });
              }}
            >
              <MessageSquareIcon className="size-3 shrink-0" />
              <span className="truncate">{t.title}</span>
              <ChevronRightIcon className="size-3 shrink-0" />
            </button>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={`Unlink ${t.title}`}
              disabled={link.busy}
              onClick={() => toggle(t.id)}
            >
              <Link2OffIcon />
            </Button>
          </div>
        ))}
      {!open && link.error && (
        <p role="alert" className="text-xs text-destructive">
          {link.error}
        </p>
      )}
    </div>
  );
}
