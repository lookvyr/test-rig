import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useMemo } from "react";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useLocalStorage } from "./useLocalStorage";

const PROJECT_SCOPE_KEY = "t3code:sidebar:project-scope";
const ProjectScopeKeys = Schema.Array(Schema.String);
const ALL_PROJECTS: readonly string[] = [];

type ProjectGroup = Pick<
  SidebarProjectSnapshot,
  "id" | "environmentId" | "projectKey" | "memberProjectRefs"
>;

/** Resolve against live groups. A temporarily disconnected project's choice survives reconnects. */
export function resolveSidebarProjectScope<Group extends ProjectGroup>(
  groups: readonly Group[],
  keys: readonly string[],
) {
  const selected = new Set(keys);
  const scopedProjectGroups = groups.filter((group) => selected.has(group.projectKey));
  const projectScopeKeys = scopedProjectGroups.map((group) => group.projectKey).sort();
  const refs = scopedProjectGroups.flatMap((group) => group.memberProjectRefs);
  const projects = new Map<EnvironmentId, ProjectId[]>();
  for (const { environmentId, projectId } of refs) {
    const ids = projects.get(environmentId);
    if (ids) ids.push(projectId);
    else projects.set(environmentId, [projectId]);
  }
  const projectIdsByEnvironment =
    scopedProjectGroups.length === 0
      ? undefined
      : Object.fromEntries(
          [...projects.keys()].sort().map((id) => [id, projects.get(id)!.sort()] as const),
        );
  return {
    projectScopeKeys,
    scopedProjectGroups,
    scopedProjectGroup: scopedProjectGroups.length === 1 ? scopedProjectGroups[0]! : null,
    scopedProjectKeys:
      scopedProjectGroups.length === 0 ? null : new Set(refs.map(scopedProjectKey)),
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

export function useSidebarProjectScope(groups: readonly SidebarProjectSnapshot[]) {
  const [keys, setProjectScopeKeys] = useLocalStorage(
    PROJECT_SCOPE_KEY,
    ALL_PROJECTS,
    ProjectScopeKeys,
  );
  const scope = useMemo(() => resolveSidebarProjectScope(groups, keys), [groups, keys]);
  return { ...scope, setProjectScopeKeys };
}
