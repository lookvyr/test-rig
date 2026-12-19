import {
  presentThreadShell,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadSearchSubject } from "@t3tools/client-runtime/state/thread-search";
import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId } from "@t3tools/contracts";
import { foldSearchQuery, scoreSidebarThreadSearch } from "@t3tools/shared/paletteSearch";

export function groupArchivedThreads(
  snapshots: readonly ArchivedSnapshotEntry[],
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
) {
  return snapshots.flatMap(({ environmentId, snapshot }) => {
    const byProject = new Map(
      snapshot.projects.map((project) => {
        const threads: EnvironmentThreadShell[] = [];
        return [
          project.id,
          {
            key: JSON.stringify([environmentId, project.id]),
            project: {
              name: project.title,
              cwd: project.workspaceRoot,
              environmentId,
              environmentLabel: environmentLabels.get(environmentId) ?? environmentId,
            },
            threads,
          },
        ] as const;
      }),
    );
    for (const thread of snapshot.threads) {
      byProject.get(thread.projectId)?.threads.push(presentThreadShell(environmentId, thread));
    }
    const groups = [...byProject.values()].filter((group) => group.threads.length > 0);
    for (const { threads } of groups) {
      threads.sort((left, right) => {
        const leftKey = left.archivedAt ?? left.createdAt;
        const rightKey = right.archivedAt ?? right.createdAt;
        return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
      });
    }
    return groups;
  });
}

type ArchivedGroup = ReturnType<typeof groupArchivedThreads>[number];

/** Filter local snapshot metadata only. Never change archive order or copy action targets. */
export function filterArchivedThreads(groups: readonly ArchivedGroup[], search: string) {
  const query = foldSearchQuery(search).replaceAll("\\", "/");
  if (!query) return groups;
  const includes = (value: string | null) =>
    Boolean(value && foldSearchQuery(value).replaceAll("\\", "/").includes(query));
  const multipleEnvironments = new Set(groups.map(({ project }) => project.environmentId)).size > 1;
  const collect = (typos: boolean) =>
    groups.flatMap((group) => {
      const { project } = group;
      const environment = multipleEnvironments ? project.environmentLabel : null;
      if (includes(project.name) || includes(project.cwd) || includes(environment)) return [group];
      const threads = group.threads.filter((thread) => {
        if (includes(thread.title) || includes(thread.branch) || includes(thread.worktreePath))
          return true;
        const subject = threadSearchSubject(thread, project.name, environment);
        return scoreSidebarThreadSearch(query, subject, 0, { typos }) !== null;
      });
      return threads.length ? [{ ...group, threads }] : [];
    });
  const direct = collect(false);
  return direct.length ? direct : collect(true);
}
