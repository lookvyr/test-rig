import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { useRightPanelStore } from "../../rightPanelStore";

// A direct selection replaces any parent or related issues visited from the previous selection.
export const useIssueSelection = create<Record<string, readonly string[]>>(() => ({}));
export function selectThreadIssue(
  ref: ScopedThreadRef,
  url: string | null,
  history: readonly string[] = [],
) {
  useIssueSelection.setState({ [scopedThreadKey(ref)]: url ? [...history.slice(-24), url] : [] });
}
export function backToPreviousIssue(ref: ScopedThreadRef) {
  const id = scopedThreadKey(ref);
  useIssueSelection.setState((state) => ({ [id]: state[id]?.slice(0, -1) ?? [] }));
}
export function openThreadIssues(ref: ScopedThreadRef, url?: string) {
  selectThreadIssue(ref, url ?? null);
  useRightPanelStore.getState().open(ref, "issues");
}
