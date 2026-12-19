import { beforeEach, expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  ToolsScopeId,
  type ThreadToolOverrides,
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

const { shells, dispatch } = vi.hoisted(() => ({
  shells: vi.fn(),
  dispatch: vi.fn(),
}));
vi.mock("../../state/entities", () => ({ useThreadShells: shells }));
vi.mock("../../state/threads", () => ({ threadEnvironment: { setToolOverrides: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => dispatch }));

import { ThreadToolSettings, ThreadToolEditor } from "./ThreadToolSettings";

const skill = "00000000-0000-4000-8000-000000000000";
const save = vi.fn<(value: ThreadToolOverrides) => Promise<void>>(async () => {});
const render = (overrides: Partial<Parameters<typeof ThreadToolEditor>[0]> = {}) => {
  hooks.beginRender();
  return ThreadToolEditor({
    entries: [
      { kind: "mcpServers", key: "docs", label: "docs", enabled: true },
      { kind: "skills", key: skill, label: "Notes", enabled: false },
    ],
    thread: {
      activeRunId: null,
      pendingRuntimeRequest: null,
      toolOverrides: { mcpServers: { hidden: true } },
    },
    disabled: false,
    save,
    ...overrides,
  });
};
const control = (tree: unknown, key: string) => {
  const entry = visitElements(
    tree,
    (element) => element.props.label === key || element.props.children === key,
  );
  expect(entry).not.toBeNull();
  return entry!.props;
};
beforeEach(() => {
  hooks.reset();
  vi.clearAllMocks();
});

it("saves server and skill choices together while retaining hidden overrides", () => {
  const docs = control(render(), "docs · MCP server");
  expect(docs.value).toEqual("inherit");
  (docs.onChange as (value: string) => void)("off");
  (control(render(), "Notes · Skill · 00000000").onChange as (value: string) => void)("on");
  const tree = render();
  expect(control(tree, "docs · MCP server").value).toBe("off");
  expect(control(tree, "Notes · Skill · 00000000").value).toBe("on");
  (control(tree, "Save thread tools").onClick as () => void)();
  expect(save).toHaveBeenCalledExactlyOnceWith({
    mcpServers: { hidden: true, docs: false },
    skills: { [skill]: true },
  });
});

it("resets every choice and protects a busy or read-only thread", () => {
  const initial = render();
  expect(control(initial, "Save thread tools").disabled).toBe(true);
  (control(initial, "Reset all to inherited").onClick as () => void)();
  expect(control(render({ disabled: true }), "Save thread tools").disabled).toBe(true);
  const busy = render({
    thread: {
      activeRunId: RunId.make("busy"),
      pendingRuntimeRequest: null,
      toolOverrides: { mcpServers: { hidden: true } },
    },
  });
  expect(control(busy, "docs · MCP server").disabled).toBe(true);
  expect(control(busy, "Save thread tools").disabled).toBe(true);
  (control(render(), "Save thread tools").onClick as () => void)();
  expect(save).toHaveBeenCalledExactlyOnceWith({});
});

it("only offers live local threads and scopes choices by project and provider", async () => {
  const environmentId = EnvironmentId.make("local");
  const instanceId = ProviderInstanceId.make("codex");
  const projectId = ProjectId.make("project");
  const threadId = ThreadId.make("review");
  const thread = {
    environmentId,
    id: threadId,
    projectId,
    providerInstanceId: instanceId,
    title: "Review",
    source: {
      lineage: { relationshipToParent: null },
      toolOverrides: { mcpServers: { docs: false } },
    },
  };
  shells.mockReturnValue([
    thread,
    { ...thread, environmentId: "other" },
    { ...thread, archivedAt: "yesterday" },
    {
      ...thread,
      source: { lineage: { relationshipToParent: "subagent" }, creationSource: "provider" },
    },
  ]);
  const assignment = { allProjects: true, projectIds: [], disabledProjectIds: [] };
  const shared = {
    enabled: true,
    providers: ["codex" as const],
    assignment,
    transport: { type: "stdio" as const, command: "docs", args: [], env: [] },
  };
  const panel = () => {
    hooks.beginRender();
    return ThreadToolSettings({
      environmentId,
      disabled: false,
      projects: [
        {
          id: ToolsScopeId.make(`git:${"a".repeat(64)}`),
          name: "Project",
          memberProjectIds: [projectId],
          workspaceRoot: "/project",
        },
      ],
      providers: [{ instanceId, driver: ProviderDriverKind.make("codex") }],
      filterProject: undefined,
      filterProvider: null,
      skills: [],
      servers: [
        ["docs", shared],
        ["other", { ...shared, providers: ["claudeAgent"] }],
        ["excluded", { ...shared, assignment: { ...assignment, disabledProjectIds: [projectId] } }],
      ],
    });
  };
  (control(panel(), "Choose thread").onClick as () => void)();
  const select = control(panel(), "Thread");
  expect(select.options).toHaveLength(2);
  (select.onChange as (value: string) => void)(threadId);
  const editor = visitElements(panel(), (element) => element.type === ThreadToolEditor);
  expect(editor?.props.entries).toMatchObject([{ key: "docs", kind: "mcpServers" }]);
  dispatch.mockResolvedValue({ _tag: "Success" });
  await (editor!.props.save as (selection: ThreadToolOverrides) => Promise<void>)({});
  expect(dispatch).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, toolOverrides: {}, expectedToolOverrides: thread.source.toolOverrides },
  });
});
