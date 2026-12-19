import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts";
import type { MembershipControls } from "./Sidebar.groups";
import type { SnoozeChoice } from "./CustomSnoozeDialog";

/** The sidebar owns visible ordering and the next-card plan after a successful park. */
interface SidebarControls {
  readonly membership?: MembershipControls | undefined;
  readonly settle: (ref: ScopedThreadRef) => void;
  readonly snooze: (ref: ScopedThreadRef, choice: SnoozeChoice) => void;
  readonly projectSettings: (ref: ScopedProjectRef) => void;
}

let sidebar: SidebarControls | null = null;

export function registerSidebarControls(controls: SidebarControls): () => void {
  sidebar = controls;
  return () => {
    if (sidebar === controls) sidebar = null;
  };
}

export function readSidebarControls() {
  return sidebar;
}

/** Kept-alive chats may have headers at once. Target the editor in the addressed chat. */
interface HeaderControls {
  readonly rename: () => void;
  readonly find: () => void;
}

const headers = new Map<string, HeaderControls>();

export function registerHeaderControls(ref: ScopedThreadRef, controls: HeaderControls): () => void {
  const key = scopedThreadKey(ref);
  headers.set(key, controls);
  return () => {
    if (headers.get(key) === controls) headers.delete(key);
  };
}

export function readHeaderControls(ref: ScopedThreadRef) {
  return headers.get(scopedThreadKey(ref));
}
