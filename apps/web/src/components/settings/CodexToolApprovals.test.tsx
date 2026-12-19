import { beforeEach, expect, it, vi } from "vite-plus/test";
import {
  ProjectId,
  ProviderInstanceId,
  ToolsScopeId,
  type CodexMcpToolApproval,
} from "@t3tools/contracts";
import { visitElements } from "../../test/reactElementTree";
import { reactHookHarness as hooks } from "../../test/reactHookHarness";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const { reactHookHarness } = await import("../../test/reactHookHarness");
  return { ...actual, useState: reactHookHarness.useState };
});
vi.mock("react/compiler-runtime", async () => {
  const { reactHookHarness } = await import("../../test/reactHookHarness");
  return { c: reactHookHarness.useMemoCache };
});

import { CodexToolApprovals } from "./CodexToolApprovals";

const grant = {
  projectId: ProjectId.make("first"),
  instanceId: ProviderInstanceId.make("codex-work"),
  server: "test_rig",
  tool: "t3_thread_send",
} as const;
const other = { ...grant, projectId: ProjectId.make("second") };
const secondTool = { ...grant, tool: "delegate_task" };
const scope = ToolsScopeId.make(`git:${"a".repeat(64)}`);
const revoke = vi.fn<(items: readonly CodexMcpToolApproval[]) => Promise<void>>(async () => {});

const render = (overrides: Partial<Parameters<typeof CodexToolApprovals>[0]> = {}) => {
  hooks.beginRender();
  return CodexToolApprovals({
    approvals: [grant, other, secondTool],
    projects: [
      { id: scope, name: "Review", memberProjectIds: [grant.projectId], workspaceRoot: "/review" },
    ],
    providers: [{ instanceId: grant.instanceId, displayName: "Work" }],
    projectFilter: undefined,
    query: "",
    disabled: false,
    onRevoke: revoke,
    ...overrides,
  });
};

beforeEach(() => {
  hooks.reset();
  vi.clearAllMocks();
});

it("names the tool, project and provider and revokes exactly the chosen grant", () => {
  const row = visitElements(
    render(),
    (entry) =>
      entry.props["aria-label"] ===
      "Revoke t3_thread_send in Review · Work (codex-work) · test_rig",
  );
  expect(row).not.toBeNull();
  (row!.props.onClick as () => void)();
  expect(revoke).toHaveBeenCalledExactlyOnceWith([grant]);
});

it("only revokes the currently displayed project's grants in bulk", () => {
  const button = visitElements(
    render({ projectFilter: scope }),
    (entry) => entry.props.children === "Revoke all shown",
  );
  expect(button).not.toBeNull();
  (button!.props.onClick as () => void)();
  expect(revoke).toHaveBeenCalledExactlyOnceWith([grant, secondTool]);
});

it("honors search and view-only access and hides empty sections", () => {
  const button = visitElements(
    render({ query: "delegate", disabled: true }),
    (entry) => entry.props.children === "Revoke",
  );
  expect(button?.props.disabled).toBe(true);
  expect(render({ query: "unknown" })).toBeNull();
  expect(render({ approvals: [] })).toBeNull();
});
