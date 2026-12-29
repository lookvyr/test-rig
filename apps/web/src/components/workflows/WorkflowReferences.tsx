import { useState } from "react";
import { useProjects } from "../../state/entities";
import { useJiraProjects, type JiraConnection } from "../../state/jira";
import { IssueDetail } from "../jira/IssueDetail";
import { issueSourceId } from "../jira/issueList";
import { PullRequestInspector } from "../pull-requests/PullRequestInspector";
import { usePullRequestQueueStore } from "../pull-requests/workspaceStore";
import {
  workflowReferenceIssue,
  workflowReferenceLabel,
  workflowReferencePullRequest,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRunReference, WorkflowRunSubject } from "@t3tools/contracts/workflow";
import { useNavigate } from "@tanstack/react-router";
import { CircleCheckIcon, CircleDotIcon, ExternalLinkIcon, LinkIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { PULL_REQUEST_STATE_PRESENTATION } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";

/** A reference, or a run's subject, which says nothing of where it stands. */
type Shown = WorkflowRunSubject & Partial<Pick<WorkflowRunReference, "state">>;

/**
 * The mark a reference wears: its kind's icon, in the ink its state has on its own page. A
 * subject says nothing of its state, so its mark wears none.
 */
function referenceGlyph(reference: Shown) {
  const unknown = reference.state === undefined ? { toneClassName: "text-muted-foreground" } : {};
  if (workflowReferencePullRequest(reference) !== null) {
    const state =
      reference.state === "closed" || reference.state === "merged" ? reference.state : "open";
    return { ...PULL_REQUEST_STATE_PRESENTATION[state], ...unknown };
  }
  if (workflowReferenceIssue(reference) !== null) {
    return reference.state === "closed"
      ? {
          Icon: CircleCheckIcon,
          toneClassName: PULL_REQUEST_STATE_PRESENTATION.merged.toneClassName,
        }
      : {
          Icon: CircleDotIcon,
          toneClassName: PULL_REQUEST_STATE_PRESENTATION.open.toneClassName,
          ...unknown,
        };
  }
  return { Icon: LinkIcon, toneClassName: "text-muted-foreground" };
}

function WorkflowReferenceMark({ reference }: { readonly reference: Shown }) {
  const glyph = referenceGlyph(reference);
  return <glyph.Icon aria-hidden className={cn("size-3 shrink-0", glyph.toneClassName)} />;
}

/** A thing the run touched, as a chip that opens it beside the run. */
export function WorkflowReferenceChip({
  reference,
  open,
  small = false,
  onOpen,
}: {
  readonly reference: Shown;
  /** It shows in the pane now, so another click closes it. */
  readonly open: boolean;
  /** On a step, where the label is enough. */
  readonly small?: boolean;
  readonly onOpen: (opener: HTMLButtonElement) => void;
}) {
  const label = workflowReferenceLabel(reference);
  const title = reference.title === label ? "" : reference.title;
  const name = title === "" ? label : `${label} ${title}`;
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-label={name}
      className={cn(
        "inline-flex min-w-0 max-w-72 cursor-pointer items-center gap-1.5 rounded-full border bg-card text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
        small ? "py-px ps-1.5 pe-2 text-2xs" : "py-0.5 ps-2 pe-2.5 text-xs",
        open ? "border-primary ring-1 ring-primary" : "border-border",
      )}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <WorkflowReferenceMark reference={reference} />
      <span className="shrink-0 text-muted-foreground">{label}</span>
      {small || title === "" ? null : (
        <span dir={textDirection(title)} className="min-w-0 truncate">
          {title}
        </span>
      )}
    </button>
  );
}

function useReferenceTarget(environmentId: EnvironmentId) {
  const projects = useProjects();
  const { connections } = useJiraProjects();
  return (reference: WorkflowRunReference) => {
    const issue = workflowReferenceIssue(reference);
    if (issue?.tracker === "jira") {
      const connection = connections.find(
        (c) =>
          c.environmentId === environmentId &&
          c.project.id === issue.projectId &&
          c.account.host === issue.host &&
          c.binding.projects.some((scope) => scope.key === issue.scope),
      );
      if (connection) return { kind: "jira" as const, issue, connection };
    }
    const pr = workflowReferencePullRequest(reference);
    if (pr) {
      const project = projects.find(
        (p) => p.environmentId === environmentId && p.id === pr.projectId,
      );
      if (project)
        return {
          kind: "pullRequest" as const,
          selection: {
            environmentId,
            projectId: project.id,
            projectName: project.title,
            cwd: project.workspaceRoot,
            reference:
              reference.url ??
              "https://" + (pr.host ?? "github.com") + "/" + pr.repository + "/pull/" + pr.number,
          },
        };
    }
    return null;
  };
}

export function useOpenReferencePage(
  environmentId: EnvironmentId,
): (reference: WorkflowRunReference) => (() => void) | null {
  const navigate = useNavigate();
  const resolve = useReferenceTarget(environmentId);
  return (reference) => {
    const target = resolve(reference);
    if (target?.kind === "jira")
      return () =>
        void navigate({
          to: "/issues",
          search: {
            source: issueSourceId(target.connection, target.issue.scope),
            issue: target.issue.key,
          },
        });
    if (target?.kind === "pullRequest")
      return () => {
        usePullRequestQueueStore.getState().select(target.selection);
        void navigate({ to: "/pull-requests" });
      };
    return null;
  };
}

export function WorkflowReferencePanel({
  environmentId,
  reference,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly reference: WorkflowRunReference;
  readonly onClose: () => void;
}) {
  const target = useReferenceTarget(environmentId)(reference);
  const [item, setItem] = useState<{ connection: JiraConnection; key: string } | null>(null);
  const [layer, setLayer] = useState<string | null>(null);
  if (target?.kind === "jira")
    return (
      <IssueDetail
        key={item?.key ?? target.issue.key}
        connection={item?.connection ?? target.connection}
        issueKey={item?.key ?? target.issue.key}
        onClose={onClose}
        onBack={item ? () => setItem(null) : undefined}
        open={(connection, key) => setItem({ connection, key })}
      />
    );
  if (target?.kind === "pullRequest")
    return (
      <PullRequestInspector
        selection={{ ...target.selection, reference: layer ?? target.selection.reference }}
        onClose={onClose}
        onSelectStackLayer={(url) => setLayer(url)}
        {...(layer ? { onBack: () => setLayer(null) } : {})}
      />
    );
  // A GitHub issue or disconnected tracker still has the title, state and original web link.
  return (
    <div className="space-y-2 p-4">
      <h3 className="text-base font-semibold break-words">
        {reference.title === "" ? workflowReferenceLabel(reference) : reference.title}
      </h3>
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <WorkflowReferenceMark reference={reference} />
        <span>{reference.kind}</span>
        {reference.state === null ? null : (
          <>
            <span aria-hidden>·</span>
            <span>{reference.state}</span>
          </>
        )}
      </p>
      {reference.url === null ? null : (
        <Button
          size="sm"
          variant="outline"
          render={<a href={reference.url} target="_blank" rel="noreferrer" />}
        >
          Open
          <ExternalLinkIcon aria-hidden />
        </Button>
      )}
    </div>
  );
}
