import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useMemo } from "react";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { getLocalStorageItem, subscribeLocalStorage, useLocalStorage } from "./useLocalStorage";

const PROJECT_SCOPE_KEY = "t3code:sidebar:project-scope";
const ProjectScopeKeys = Schema.Array(Schema.String);
const ALL_PROJECTS: readonly string[] = [];

/** The notification coordinator follows the same project filter outside React. */
export function readSidebarProjectScopeKeys() {
  try {
    return getLocalStorageItem(PROJECT_SCOPE_KEY, ProjectScopeKeys) ?? ALL_PROJECTS;
  } catch {
    return ALL_PROJECTS;
  }
}
export const subscribeSidebarProjectScope = (listener: () => void) =>
  subscribeLocalStorage(PROJECT_SCOPE_KEY, listener);

type ProjectGroup = Pick<
  SidebarProjectSnapshot,
  "id" | "environmentId" | "projectKey" | "memberProjectRefs"
>;

/** Resolve against live groups. A temporarily disconnected project's choice survives reconnects. */
export function resolveSidebarProjectScope<Group extends ProjectGroup>(
  groups: readonly Group[],
  keys: readonly string[],
  hasArchivedProjects = false,
) {
  const selected = new Set(keys);
  const scopedProjectGroups = groups.filter((group) => selected.has(group.projectKey));
  const projectScopeKeys = scopedProjectGroups.map((group) => group.projectKey).sort();
  // Exclude archived projects even with All projects selected. History queries
  // need the same filter as live rows, including when every project is hidden.
  const restricted = scopedProjectGroups.length > 0 || hasArchivedProjects;
  const visibleGroups = scopedProjectGroups.length > 0 ? scopedProjectGroups : groups;
  const refs = restricted ? visibleGroups.flatMap((group) => group.memberProjectRefs) : [];
  const visibleProjectKeys = restricted ? new Set(refs.map(scopedProjectKey)) : null;
  const projects = new Map<EnvironmentId, ProjectId[]>();
  for (const { environmentId, projectId } of refs) {
    const ids = projects.get(environmentId);
    if (ids) ids.push(projectId);
    else projects.set(environmentId, [projectId]);
  }
  const projectIdsByEnvironment = !restricted
    ? undefined
    : Object.fromEntries(
        [...projects.keys()].sort().map((id) => [id, projects.get(id)!.sort()] as const),
      );
  return {
    projectScopeKeys,
    scopedProjectGroups,
    scopedProjectGroup: scopedProjectGroups.length === 1 ? scopedProjectGroups[0]! : null,
    scopedProjectKeys: scopedProjectGroups.length === 0 ? null : visibleProjectKeys,
    visibleProjectKeys,
    projectIdsByEnvironment,
    // Keep the shelf page and bulk selection when an unrelated project moves in the menu.
    projectScopeKey: JSON.stringify([projectScopeKeys, projectIdsByEnvironment]),
  };
}

/** Keep the viewed checkout for a grouped project, otherwise use its representative. */
export function resolveScopedNewThreadProjectRef(
  group: ProjectGroup | null,
  viewed: ScopedProjectRef | null | undefined,
): ScopedProjectRef | null {
  if (!group) return null;
  return (
    group.memberProjectRefs.find(
      (ref) => ref.environmentId === viewed?.environmentId && ref.projectId === viewed.projectId,
    ) ?? scopeProjectRef(group.environmentId, group.id)
  );
}

export function useSidebarProjectScope(
  groups: readonly SidebarProjectSnapshot[],
  hasArchivedProjects = false,
) {
  const [keys, setProjectScopeKeys] = useLocalStorage(
    PROJECT_SCOPE_KEY,
    ALL_PROJECTS,
    ProjectScopeKeys,
  );
  const scope = useMemo(
    () => resolveSidebarProjectScope(groups, keys, hasArchivedProjects),
    [groups, keys, hasArchivedProjects],
  );
  return { ...scope, setProjectScopeKeys };
}
