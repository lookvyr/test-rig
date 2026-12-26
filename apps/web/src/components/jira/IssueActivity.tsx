import type { JiraChange, JiraDetail } from "@t3tools/contracts";
import { ArrowUpIcon, HistoryIcon, LockIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { jiraEnvironment, type JiraConnection } from "../../state/jira";
import { useEnvironmentQuery } from "../../state/query";
import { PullRequestMarkdown as Markdown } from "../pull-requests/PullRequestMarkdown";
import { PullRequestSelect as Select } from "../pull-requests/PullRequestSelect";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Avatar } from "./IssueControls";
import { commentDrafts, issueDraftKey } from "./issueDrafts";

export const issueDate = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function Comments({
  connection,
  issue,
  offset,
}: {
  connection: JiraConnection;
  issue: JiraDetail;
  offset: number;
}) {
  const [more, setMore] = useState(false);
  const page = useEnvironmentQuery(
    offset
      ? jiraEnvironment.read({
          environmentId: connection.environmentId,
          input: { bindingId: connection.binding.id, key: issue.key, commentOffset: offset },
        })
      : null,
  );
  const current = offset ? page.data : issue;
  if (!current)
    return <div className="text-xs text-muted-foreground">{page.error ?? "Loading comments…"}</div>;
  const end = offset + current.comments.length;
  return (
    <>
      {current.comments.map((comment) => (
        <article key={comment.id} className="space-y-1.5 pt-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Avatar person={comment.author} />
            <span className="font-medium">{comment.author?.name ?? "Jira user"}</span>
            {comment.internal && (
              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300">
                <LockIcon className="size-3" />
                Internal
              </span>
            )}
            <time className="text-muted-foreground" dateTime={comment.createdAt}>
              {issueDate(comment.createdAt)}
            </time>
          </div>
          <div className="pl-6">
            <Markdown text={comment.body} />
          </div>
        </article>
      ))}
      {end > offset &&
        end < issue.commentCount &&
        (more ? (
          <Comments connection={connection} issue={issue} offset={end} />
        ) : (
          <Button className="mt-3" variant="ghost" size="xs" onClick={() => setMore(true)}>
            Load older comments
          </Button>
        ))}
    </>
  );
}

export function IssueActivity({
  connection,
  issue,
  save,
  busy,
}: {
  connection: JiraConnection;
  issue: JiraDetail;
  save: (change: JiraChange) => Promise<boolean>;
  busy: boolean;
}) {
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const draftKey = issueDraftKey(connection, issue);
  const current = commentDrafts.useDrafts((all) => all.get(draftKey));
  const draft = current?.body ?? "";
  const internal = issue.serviceDesk && (current?.internal ?? true);
  const [focused, setFocused] = useState(false);
  const submit = async () => {
    if (!current || !draft.trim() || busy) return;
    if (
      await save({
        kind: "comment",
        body: draft.trim(),
        audience: internal ? "internal" : "public",
      })
    ) {
      commentDrafts.put(draftKey, null, current);
      setFocused(false);
    }
  };
  return (
    <section className="border-t border-border/70 pt-4">
      <div className="mb-3 flex items-center gap-4">
        <button
          type="button"
          className={cn(
            "inline-flex items-center gap-1.5 text-xs font-medium",
            tab !== "comments" && "text-muted-foreground",
          )}
          aria-pressed={tab === "comments"}
          onClick={() => setTab("comments")}
        >
          <MessageSquareIcon className="size-3.5" />
          Comments <span className="text-muted-foreground">{issue.commentCount}</span>
        </button>
        <button
          type="button"
          className={cn(
            "inline-flex items-center gap-1.5 text-xs font-medium",
            tab !== "history" && "text-muted-foreground",
          )}
          aria-pressed={tab === "history"}
          onClick={() => setTab("history")}
        >
          <HistoryIcon className="size-3.5" />
          History
        </button>
      </div>
      {tab === "comments" ? (
        <>
          {issue.permissions.comment ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <Textarea
                aria-label="Comment"
                className="w-full [&_textarea]:max-h-56 [&_textarea]:min-h-12"
                maxLength={65536}
                placeholder={
                  issue.serviceDesk
                    ? internal
                      ? "Add an internal note…"
                      : "Reply to the customer…"
                    : "Add a comment…"
                }
                value={draft}
                onChange={(event) =>
                  commentDrafts.put(draftKey, { body: event.target.value, internal })
                }
                onFocus={() => setFocused(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
              {(focused || draft || issue.serviceDesk) && (
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                  {issue.serviceDesk && (
                    <Select
                      className="mr-auto"
                      aria-label="Comment visibility"
                      value={internal ? "internal" : "public"}
                      onChange={(e) =>
                        commentDrafts.put(draftKey, {
                          body: draft,
                          internal: e.target.value === "internal",
                        })
                      }
                    >
                      <option value="internal">Internal note</option>
                      <option value="public">Customer reply</option>
                    </Select>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      commentDrafts.put(draftKey, null);
                      setFocused(false);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" disabled={!draft.trim() || busy}>
                    <ArrowUpIcon />
                    {issue.serviceDesk
                      ? internal
                        ? "Add note"
                        : "Reply to customer"
                      : "Post comment"}
                  </Button>
                </div>
              )}
            </form>
          ) : (
            <p className="text-xs text-muted-foreground">
              Commenting is unavailable for this account.
            </p>
          )}
          <Comments connection={connection} issue={issue} offset={0} />
        </>
      ) : (
        <div className="space-y-3">
          {issue.changes
            .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
            .map((change) => (
              <div key={change.id} className="flex items-start gap-2 text-xs text-muted-foreground">
                <Avatar person={change.author} />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="font-medium text-foreground">
                    {change.author?.name ?? "Jira"}
                  </span>{" "}
                  {change.description}
                </span>
                <time className="shrink-0" dateTime={change.createdAt}>
                  {issueDate(change.createdAt)}
                </time>
              </div>
            ))}
          <div className="text-xs text-muted-foreground">
            Created {issueDate(issue.createdAt)}
            {issue.reporter ? ` by ${issue.reporter.name}` : ""}
          </div>
        </div>
      )}
    </section>
  );
}
