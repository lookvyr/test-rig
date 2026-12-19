import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  resolveSidebarProjectScope,
  resolveScopedNewThreadProjectRef,
} from "./useSidebarProjectScope";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const app = ProjectId.make("project:app");
const docs = ProjectId.make("docs");
const localApp = scopeProjectRef(local, app);
const remoteApp = scopeProjectRef(remote, app);
const remoteDocs = scopeProjectRef(remote, docs);
const groups = [
  { projectKey: "app", id: app, environmentId: local, memberProjectRefs: [localApp, remoteApp] },
  { projectKey: "docs", id: docs, environmentId: remote, memberProjectRefs: [remoteDocs] },
  {
    projectKey: "other",
    id: docs,
    environmentId: local,
    memberProjectRefs: [scopeProjectRef(local, docs)],
  },
];

it("keeps selected grouped projects scoped by environment across menu reordering", () => {
  const scope = resolveSidebarProjectScope(groups, ["app", "docs"]);
  expect(scope.projectIdsByEnvironment).toEqual({ local: [app], remote: [docs, app] });
  expect(scope.scopedProjectKeys).toEqual(
    new Set(["local:project:app", "remote:project:app", "remote:docs"]),
  );
  expect(scope.scopedProjectGroup).toBeNull();
  expect(resolveSidebarProjectScope(groups.toReversed(), ["docs", "app"]).projectScopeKey).toBe(
    scope.projectScopeKey,
  );
});

it("falls back to all when the last selected group disappears", () => {
  const scope = resolveSidebarProjectScope(groups.slice(1), ["app", "docs"]);
  expect(scope.projectScopeKeys).toEqual(["docs"]);
  expect(scope.scopedProjectGroup).toBe(groups[1]);
  expect(resolveSidebarProjectScope(groups.slice(2), ["app", "docs"]).scopedProjectKeys).toBeNull();
  expect(resolveSidebarProjectScope(groups, []).projectIdsByEnvironment).toBeUndefined();
});

it("restricts rows, search and settled pages to visible projects with All selected", () => {
  const scope = resolveSidebarProjectScope(groups.slice(1), [], true);
  expect(scope.scopedProjectKeys).toBeNull();
  expect(scope.visibleProjectKeys).toEqual(new Set(["local:docs", "remote:docs"]));
  expect(scope.projectIdsByEnvironment).toEqual({ local: [docs], remote: [docs] });
  const empty = resolveSidebarProjectScope([], [], true);
  expect(empty.visibleProjectKeys).toEqual(new Set());
  expect(empty.projectIdsByEnvironment).toEqual({});
});

it("starts New in the viewed member only when it belongs to the one filtered group", () => {
  const single = resolveSidebarProjectScope(groups, ["app"]);
  expect(resolveScopedNewThreadProjectRef(single.scopedProjectGroup, remoteApp)).toEqual(remoteApp);
  expect(resolveScopedNewThreadProjectRef(single.scopedProjectGroup, remoteDocs)).toEqual(localApp);
  expect(resolveScopedNewThreadProjectRef(single.scopedProjectGroup, null)).toEqual(localApp);
  expect(resolveScopedNewThreadProjectRef(null, remoteDocs)).toBeNull();
});
