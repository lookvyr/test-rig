import type { ArchivedSnapshotEntry } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { v2Project, v2ThreadShell } from "../../test/threadFixtures";
import { filterArchivedThreads, groupArchivedThreads } from "./archiveSearch";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const labels = new Map([
  [local, "Desktop"],
  [remote, "Laptop"],
]);
const archivedAt = DateTime.makeUnsafe("2026-10-01T00:00:00Z");
const same = { ...v2ThreadShell, title: "Café repair", archivedAt };
const newer = {
  ...v2ThreadShell,
  title: "Repairing permissions",
  id: ThreadId.make("newer"),
  branch: "chore/fix-access",
  worktreePath: "/worktrees/special-checkout",
  archivedAt: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
};
const localSnapshot: ArchivedSnapshotEntry = {
  environmentId: local,
  snapshot: {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [{ ...v2Project, title: "Château", workspaceRoot: "C:\\work\\orchard" }],
    threads: [same, newer],
  },
};
const remoteSnapshot: ArchivedSnapshotEntry = {
  environmentId: remote,
  snapshot: { schemaVersion: 1, snapshotSequence: 1, projects: [v2Project], threads: [same] },
};
const groups = groupArchivedThreads([localSnapshot, remoteSnapshot], labels);

it("keeps archive order and thread identity for duplicate titles and project ids", () => {
  const result = filterArchivedThreads(groups, "repair");
  expect(result.map(({ threads }) => threads.map(({ id }) => id))).toEqual([
    [newer.id, same.id],
    [same.id],
  ]);
  expect(result[0]?.threads[1]).toBe(groups[0]?.threads[1]);
  expect(result[0]?.key).not.toEqual(result[1]?.key);
  expect(result[1]?.threads[0]?.environmentId).toEqual(remote);
  expect(filterArchivedThreads(groups, "   ")).toBe(groups);
});

it("matches accents, branch, paths and project context with typo fallback", () => {
  expect(filterArchivedThreads(groups, "cafe")).toHaveLength(2);
  expect(filterArchivedThreads(groups, "CHATEAU")).toEqual([groups[0]]);
  expect(filterArchivedThreads(groups, "work/orchard")).toEqual([groups[0]]);
  expect(filterArchivedThreads(groups, "special-checkout")[0]?.threads).toEqual([
    groups[0]?.threads[0],
  ]);
  expect(filterArchivedThreads(groups, "chateau access")[0]?.threads).toEqual([
    groups[0]?.threads[0],
  ]);
  expect(filterArchivedThreads(groups, "permissinos")[0]?.threads).toEqual([groups[0]?.threads[0]]);
  expect(filterArchivedThreads(groups, "nonexistent")).toEqual([]);
});

it("does not match a lone environment name or keep a concurrently restored row", () => {
  expect(filterArchivedThreads(groups, "laptop")).toEqual([groups[1]]);
  const refreshed = groupArchivedThreads([remoteSnapshot], labels);
  expect(filterArchivedThreads(refreshed, "laptop")).toEqual([]);
  expect(filterArchivedThreads(refreshed, "cafe").map(({ key }) => key)).toEqual([groups[1]?.key]);
});
