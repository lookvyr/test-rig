import { workflowRunsAboutIssue } from "@t3tools/client-runtime/workflows";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { WorkflowRunsAbout } from "../workflows/WorkflowRunsAbout";
import type { JiraChange, JiraDetail, ScopedThreadRef } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  PencilIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { jiraEnvironment, type JiraConnection, useJiraProjects } from "../../state/jira";
import { useEnvironmentQuery } from "../../state/query";
import { PullRequestMarkdown as Markdown } from "../pull-requests/PullRequestMarkdown";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { IssueActivity, issueDate } from "./IssueActivity";
import {
  AssigneePicker,
  IssueLabels,
  IssueTypeIcon,
  StatusIcon,
  StatusMenu,
} from "./IssueControls";
import { IssueThreadLinks } from "./IssueThreadLinks";
import { fieldDrafts, issueDraftKey, type Field, type FieldDraft } from "./issueDrafts";
import { useJiraAction } from "./useJiraAction";

interface DetailProps {
  connection: JiraConnection;
  issueKey: string;
  threadRef?: ScopedThreadRef | undefined;
  open: (connection: JiraConnection, key: string) => void;
  onClose: () => void;
  onBack?: (() => void) | undefined;
}

function EditableText({
  field,
  label,
  value,
  editable,
  singleLine = false,
  draft,
  onDraft,
  keepDraft,
  save,
  busy,
}: {
  field: Field;
  label: string;
  value: string;
  editable: boolean;
  singleLine?: boolean;
  draft: FieldDraft | null;
  onDraft: (next: string | null) => void;
  keepDraft: () => void;
  save: () => void;
  busy: boolean;
}) {
  const title = field === "title";
  const editing = draft?.field === field;
  const changed = editing && draft.original !== value;
  const edit = editable && !draft && (
    <Button
      variant="ghost-muted"
      size="icon-xs"
      aria-label={`Edit ${label.toLowerCase()}`}
      title={`Edit ${label.toLowerCase()}`}
      className="shrink-0"
      disabled={busy}
      onClick={() => onDraft(value)}
    >
      <PencilIcon className="size-3" />
    </Button>
  );
  const inputProps = {
    "aria-label": label,
    autoFocus: true,
    disabled: busy,
    value: draft?.value ?? "",
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onDraft(event.target.value),
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        onDraft(null);
      }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey || singleLine)) {
        event.preventDefault();
        save();
      }
    },
  };
  return (
    <section className="min-w-0">
      {!title && (
        <div className="mb-1.5 flex items-center gap-1.5">
          <h3 className="text-[13px] font-semibold">{label}</h3>
          {edit}
        </div>
      )}
      {editing ? (
        <div className="space-y-2">
          {!editable ? (
            <p role="alert" className="text-xs text-destructive">
              This field can no longer be edited. Copy your draft before cancelling.
            </p>
          ) : changed ? (
            <div
              role="alert"
              className="space-y-2 rounded-md border border-amber-500/35 bg-amber-500/5 p-3 text-xs"
            >
              <p className="font-medium">
                This field changed in Jira. Review the latest text before saving your draft.
              </p>
              <p className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                {value || "Empty field"}
              </p>
              <Button size="xs" variant="outline" disabled={busy} onClick={keepDraft}>
                Keep my draft
              </Button>
            </div>
          ) : null}
          {singleLine ? (
            <Input {...inputProps} maxLength={255} />
          ) : (
            <Textarea
              {...inputProps}
              rows={4}
              maxLength={65536}
              className="w-full [&_textarea]:max-h-80 [&_textarea]:min-h-28"
            />
          )}
          <div className="flex items-center justify-end gap-2">
            {!singleLine && (
              <span className="mr-auto text-2xs text-muted-foreground">Markdown supported</span>
            )}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDraft(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={
                busy ||
                !editable ||
                changed ||
                (title && !draft.value.trim()) ||
                draft.value === draft.original
              }
              onClick={save}
            >
              Save
            </Button>
          </div>
        </div>
      ) : title ? (
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-xl font-semibold tracking-tight wrap-anywhere">
            {value}
          </h2>
          {edit}
        </div>
      ) : value ? (
        <div className="min-w-0 text-foreground/90 [overflow-wrap:anywhere]">
          {singleLine ? (
            <p className="whitespace-pre-wrap text-sm">{value}</p>
          ) : (
            <Markdown text={value} />
          )}
        </div>
      ) : editable ? (
        <button
          type="button"
          disabled={!!draft || busy}
          className="text-sm text-muted-foreground hover:underline"
          onClick={() => onDraft("")}
        >
          Add {label.toLowerCase()}…
        </button>
      ) : (
        <p className="text-sm text-muted-foreground">None</p>
      )}
    </section>
  );
}

export function IssueDetail({
  connection,
  issueKey,
  threadRef,
  onClose,
  onBack,
  open,
}: DetailProps) {
  const { environmentId, binding } = connection;
  const { connections } = useJiraProjects();
  const target = { bindingId: binding.id, key: issueKey };
  const query = useEnvironmentQuery(jiraEnvironment.read({ environmentId, input: target }));
  const issue = query.data;
  const update = useJiraAction(environmentId, jiraEnvironment.update);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: "issue URL" });
  const draft = fieldDrafts.useDrafts((all) =>
    issue
      ? (all.get(issueDraftKey(connection, issue)) ??
        all.get(issueDraftKey(connection, issue, "acceptanceCriteria")) ??
        null)
      : null,
  );
  const url = `https://${connection.account.host}/browse/${issueKey}`;
  const busy = update.busy || query.isPending;
  const save = async (change: JiraChange) => {
    if (!issue || busy) return false;
    return update.submit({
      ...target,
      issueId: draft?.issueId ?? issue.id,
      updatedAt: issue.updatedAt,
      change,
    });
  };
  const editor = (
    field: Field,
    label: string,
    value: string,
    editable: boolean,
    singleLine = false,
  ) =>
    issue && (
      <EditableText
        field={field}
        label={label}
        value={value}
        editable={editable && (!draft || draft.issueId === issue.id)}
        singleLine={singleLine}
        busy={busy}
        draft={draft}
        onDraft={(next) => {
          update.clearError();
          fieldDrafts.put(
            issueDraftKey(connection, issue, field),
            next === null
              ? null
              : draft
                ? { ...draft, value: next }
                : {
                    field,
                    value: next,
                    original: value,
                    issueId: issue.id,
                  },
          );
        }}
        keepDraft={() => {
          if (draft && draft.issueId === issue.id)
            fieldDrafts.put(issueDraftKey(connection, issue, field), { ...draft, original: value });
        }}
        save={async () => {
          if (
            !draft ||
            !editable ||
            draft.issueId !== issue.id ||
            draft.original !== value ||
            draft.value === draft.original ||
            (field === "title" && !draft.value.trim())
          )
            return;
          if (await save({ kind: field, value: draft.value }))
            fieldDrafts.put(issueDraftKey(connection, issue, field), null, draft);
        }}
      />
    );
  function issueLink(item: NonNullable<JiraDetail["parent"]>, relationship: string) {
    const project = item.key.split("-")[0];
    const linked = binding.projects.some((p) => p.key === project)
      ? connection
      : connections.find(
          (c) =>
            c.environmentId === environmentId &&
            c.account.id === connection.account.id &&
            c.binding.projects.some((p) => p.key === project),
        );
    const row = (
      <>
        <IssueTypeIcon type={item.type} />
        <span className="shrink-0 text-xs text-muted-foreground">{item.key}</span>
        <span className="min-w-0 flex-1 truncate text-left text-xs">{item.title}</span>
        <StatusIcon status={item.status} />
        {linked ? (
          <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
        )}
      </>
    );
    const style = "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted";
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        <span className="shrink-0 text-xs text-muted-foreground">{relationship}</span>
        <div className="min-w-0 flex-1 basis-48">
          {linked ? (
            <button
              type="button"
              title={item.title}
              aria-label={`Open ${item.key} ${item.title}`}
              className={style}
              disabled={busy}
              onClick={() => open(linked, item.key)}
            >
              {row}
            </button>
          ) : (
            <a
              className={style}
              title="Open in Jira"
              href={`https://${connection.account.host}/browse/${item.key}`}
              target="_blank"
              rel="noreferrer"
            >
              {row}
            </a>
          )}
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col bg-background"
      aria-label={`Jira issue ${issueKey}`}
    >
      <header className="flex min-h-11 shrink-0 items-center gap-1 border-b px-3">
        {onBack && (
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label="Back to previous issue"
            onClick={onBack}
          >
            <ArrowLeftIcon />
          </Button>
        )}
        {issue && (
          <>
            <IssueTypeIcon type={issue.type} />
            <span className="max-w-24 truncate text-xs text-muted-foreground">{issue.type}</span>
            <span className="mx-0.5 text-xs text-muted-foreground/60">/</span>
          </>
        )}
        <button
          type="button"
          className="group inline-flex min-w-0 items-center gap-1.5 text-xs font-medium hover:underline"
          aria-label="Copy issue URL"
          title="Copy issue URL"
          onClick={() => copyToClipboard(url)}
        >
          <span className="truncate">{issueKey}</span>
          {isCopied ? (
            <CheckIcon className="size-3 text-emerald-500" />
          ) : (
            <CopyIcon className="size-3 text-muted-foreground" />
          )}
        </button>
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label="Refresh issue"
            title="Refresh"
            disabled={busy}
            onClick={() => {
              update.clearError();
              query.refresh();
            }}
          >
            <RefreshCwIcon className={cn(query.isPending && "motion-safe:animate-spin")} />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label="Open in Jira"
            title="Open in Jira"
            render={<a href={url} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label="Close issue"
            title="Close"
            onClick={onClose}
          >
            <XIcon />
          </Button>
        </div>
      </header>
      {(query.error || update.error) && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b bg-destructive/5 px-4 py-2 text-xs text-destructive"
        >
          <span className="flex-1">{query.error ?? update.error}</span>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              update.clearError();
              query.refresh();
            }}
          >
            Refresh
          </Button>
        </div>
      )}
      {!issue ? (
        !query.error && (
          <div className="space-y-4 p-6" role="status" aria-label="Loading issue">
            <div className="h-6 w-4/5 rounded-md bg-muted" />
            <div className="h-4 w-1/3 rounded bg-muted" />
            <div className="h-16 rounded-md bg-muted/70" />
          </div>
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          <div className="mx-auto max-w-3xl space-y-5">
            <div className="space-y-2">
              {issue.parent && issueLink(issue.parent, "Parent")}
              {editor("title", "Title", issue.title, issue.permissions.editTitle, true)}
              <WorkflowRunsAbout
                item={workflowRunsAboutIssue(
                  {
                    projectId: binding.projectId,
                    tracker: IssueTrackerKind.make("jira"),
                    scope: issue.project,
                    key: issue.key,
                  },
                  { url: issue.url, host: connection.account.host },
                )}
              />
              <div className="-ml-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatusMenu issue={issue} disabled={busy || !!draft} save={save} />
                <AssigneePicker
                  connection={connection}
                  project={issue.project}
                  value={issue.assignee}
                  disabled={busy || !!draft}
                  {...(issue.permissions.assign
                    ? {
                        onSelect: (person) =>
                          void save({ kind: "assignee", value: person?.id ?? null }),
                      }
                    : {})}
                />
                <IssueLabels
                  key={issue.updatedAt}
                  connection={connection}
                  issue={issue}
                  save={save}
                  disabled={busy || !!draft}
                />
              </div>
              <IssueThreadLinks connection={connection} issue={issue} threadRef={threadRef} />
            </div>
            {editor(
              "description",
              "Description",
              issue.description,
              issue.permissions.editDescription,
            )}
            {(issue.acceptanceCriteria || draft?.field === "acceptanceCriteria") &&
              editor(
                "acceptanceCriteria",
                "Acceptance criteria",
                issue.acceptanceCriteria?.value ?? "",
                issue.acceptanceCriteria?.editable ?? false,
                issue.acceptanceCriteria?.format === "text",
              )}
            {issue.related.length > 0 && (
              <section className="space-y-1.5">
                <h3 className="text-[13px] font-semibold">Related issues</h3>
                {issue.related.map((item) => (
                  <div key={item.key + item.relationship}>{issueLink(item, item.relationship)}</div>
                ))}
              </section>
            )}
            <IssueActivity
              connection={connection}
              issue={issue}
              save={save}
              busy={busy || !!draft}
            />
            <div className="flex flex-wrap justify-between gap-2 pb-4 text-2xs text-muted-foreground">
              <span>{connection.account.host}</span>
              <span>Updated {issueDate(issue.updatedAt)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
