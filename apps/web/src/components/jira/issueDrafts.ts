import type { JiraIssue, JiraPerson } from "@t3tools/contracts";
import { create } from "zustand";
import type { JiraConnection } from "../../state/jira";
import type { IssueSource } from "./issueList";

export type Field = "title" | "description" | "acceptanceCriteria";
export type FieldDraft = { field: Field; value: string; original: string; issueId: string };
export type CommentDraft = { body: string; internal: boolean };
export type CreateDraft = {
  title: string;
  description: string;
  labels: string[];
  labelText: string;
  type: string;
  person: JiraPerson | null;
};

// Keep unsent Jira text in memory only. Opening the same issue from the page and
// from a thread should restore it, even when the two use different project bindings.
export function issueDraftKey(
  connection: JiraConnection,
  issue: Pick<JiraIssue, "id" | "project">,
  field?: Field,
) {
  const mapping =
    field === "acceptanceCriteria"
      ? connection.binding.projects.find((p) => p.key === issue.project)?.acceptanceCriteria
      : null;
  return JSON.stringify([connection.environmentId, connection.account.id, issue.id, mapping?.id]);
}

function draftStore<T>() {
  const useDrafts = create<ReadonlyMap<string, T>>(() => new Map());
  function put(key: string, next: T | null, saved?: T) {
    useDrafts.setState((previous) => {
      // A slow save can finish after the user has switched panels and typed more.
      if (saved !== undefined && previous.get(key) !== saved) return previous;
      const updated = new Map(previous);
      if (next === null) updated.delete(key);
      else updated.set(key, next);
      return updated;
    }, true);
  }
  return { useDrafts, put };
}

export const fieldDrafts = draftStore<FieldDraft>();
export const commentDrafts = draftStore<CommentDraft>();
export const createDrafts = draftStore<CreateDraft>();

// An explicit project correction can carry the ticket text, but a different
// account or an existing destination draft must stay separate.
export function moveCreateDraft(from: IssueSource, to: IssueSource) {
  if (
    from.connection.environmentId !== to.connection.environmentId ||
    from.connection.account.id !== to.connection.account.id
  )
    return;
  const drafts = createDrafts.useDrafts.getState();
  const draft = drafts.get(from.id);
  if (!draft || drafts.has(to.id)) return;
  createDrafts.put(to.id, { ...draft, person: null, type: "" });
  createDrafts.put(from.id, null, draft);
}
