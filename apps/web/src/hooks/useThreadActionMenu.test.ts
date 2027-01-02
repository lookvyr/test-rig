import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { registerHeaderControls, registerSidebarControls } from "../components/threadMenuControls";
import { useUiStateStore } from "../uiStateStore";
import { useThreadActionMenu } from "./useThreadActionMenu";

const mocks = vi.hoisted(() => ({
  matches: [] as Array<{ params: object }>,
  configs: new Map(),
  readThreadShell: vi.fn(),
  canOperate: vi.fn(),
  writeClipboard: vi.fn(),
  writeText: vi.fn(),
  confirm: vi.fn(),
  menu: vi.fn(),
  update: vi.fn(),
  refreshStatus: vi.fn(),
  nextThread: vi.fn(),
  customSnooze: vi.fn(),
  linkPr: vi.fn(),
  toast: vi.fn(),
  actions: {
    pinThread: vi.fn(),
    confirmAndUnpinThread: vi.fn(),
    archiveThread: vi.fn(),
    deleteThread: vi.fn(),
    settleThread: vi.fn(),
    snoozeThread: vi.fn(),
    unsnoozeThread: vi.fn(),
  },
}));
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ state: { matches: mocks.matches } }),
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: string) => (atom === "keys" ? DEFAULT_RESOLVED_KEYBINDINGS : mocks.configs),
  },
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: "configs",
  primaryServerKeybindingsAtom: "keys",
}));
vi.mock("../state/session", () => ({ readEnvironmentScope: mocks.canOperate }));
vi.mock("../state/entities", () => ({
  readEnvironmentCaptainsEnabled: () => false,
  readThreadShell: mocks.readThreadShell,
  readProject: (ref: ScopedProjectRef) => ({ workspaceRoot: `/${ref.environmentId}/project` }),
}));
vi.mock("../state/threads", () => ({ threadEnvironment: { updateMetadata: {} } }));
vi.mock("../state/vcs", () => ({ vcsEnvironment: { refreshStatus: "refresh" } }));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "refresh" ? mocks.refreshStatus : mocks.update,
}));
vi.mock("./useMoveToCaptain", () => ({
  useMoveToCaptain: () => vi.fn(),
  captainMenuItem: () => null,
  readCaptainsFor: () => [],
}));
vi.mock("./useSetThreadCaptain", () => ({ useSetThreadCaptain: () => vi.fn() }));
vi.mock("./useThreadActions", () => ({ useThreadActions: () => mocks.actions }));
vi.mock("./useHandleNewThread", () => ({ useNewThreadHandler: () => mocks.nextThread }));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (state: object) => unknown) =>
    select({ timestampFormat: "24-hour", confirmThreadArchive: true, confirmThreadDelete: true }),
}));
vi.mock("../components/CustomSnoozeDialog", () => ({ requestCustomSnooze: mocks.customSnooze }));
vi.mock("../components/LinkThreadPullRequestDialog", () => ({
  openLinkThreadPullRequest: mocks.linkPr,
}));
vi.mock("../components/Sidebar.snooze", () => ({
  resolveSnoozePresets: () => [],
  snoozeWakeDescription: () => "tomorrow",
  pickSnoozePreset: vi.fn(),
}));
vi.mock("../components/ui/toast", () => ({
  toastManager: { add: mocks.toast },
  stackedThreadToast: (options: unknown) => options,
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({ contextMenu: { show: mocks.menu }, dialogs: { confirm: mocks.confirm } }),
}));

const current = scopeThreadRef(EnvironmentId.make("one"), ThreadId.make("same-thread"));
const background = scopeThreadRef(EnvironmentId.make("two"), current.threadId);
const completedAt = "2026-09-01T15:00:00.000Z";
const wakeAt = "2026-09-01T17:00:00.000Z";
const success = { _tag: "Success", value: undefined };
const shell = (ref: ScopedThreadRef) => ({
  lineage: { parentThreadId: null, rootThreadId: ref.threadId, relationshipToParent: null },
  source: {},
  id: ref.threadId,
  environmentId: ref.environmentId,
  projectId: "project",
  title: `Review ${ref.environmentId}`,
  branch: `feature/${ref.environmentId}`,
  worktreePath: ref.environmentId === "two" ? "/two/worktree" : null,
  latestRun: { status: "completed", completedAt },
  latestUserMessageAt: null,
  runtime: null,
  pinnedAt: null,
  settledOverride: null,
  settledAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  titleRegeneration: null,
  archivedAt: null,
});

const cleanups: Array<() => void> = [];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.matches = [{ params: current }];
  mocks.readThreadShell.mockImplementation(shell);
  mocks.canOperate.mockReturnValue(true);
  mocks.confirm.mockResolvedValue(true);
  mocks.customSnooze.mockResolvedValue({ snoozedUntil: "2099-09-01T17:00:00.000Z" });
  mocks.update.mockResolvedValue(success);
  mocks.refreshStatus.mockImplementation(async ({ environmentId }) => ({
    _tag: "Success",
    value: { isRepo: true, refName: `feature/${environmentId}` },
  }));
  for (const action of Object.values(mocks.actions)) action.mockResolvedValue(success);
  for (const environmentId of ["one", "two"]) {
    mocks.configs.set(environmentId, {
      settings: { sourceControlProviders: { github: environmentId === "one" } },
      environment: {
        capabilities: {
          threadSettlement: true,
          threadSnooze: true,
          threadPinning: true,
          threadTitleRegeneration: true,
        },
      },
    });
  }
  useUiStateStore.setState({ threadLastVisitedAtById: {} });
  vi.stubGlobal("window", {});
  vi.stubGlobal("navigator", { clipboard: { writeText: mocks.writeText }, platform: "Linux" });
});
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  vi.unstubAllGlobals();
});

describe("scoped thread command dispatch", () => {
  it("uses the clicked search hit across colliding IDs and never offers unavailable mutations", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    const search = createThreadMenu({ surface: "sidebar", threadRef: background });
    expect(search?.items.some((item) => item.detail)).toBe(false);
    expect(search?.items.find((item) => item.id === "rename")?.disabled).toBe(true);
    expect(search?.items.some((item) => item.id === "link-pr")).toBe(false);
    await search?.run("link-pr");
    expect(mocks.linkPr).not.toHaveBeenCalled();
    mocks.menu.mockResolvedValueOnce("pin");
    await search?.show({ x: 18, y: 23 });
    expect(mocks.actions.pinThread).toHaveBeenCalledWith(background);
    expect(mocks.actions.pinThread).not.toHaveBeenCalledWith(current);
    await search?.run("new-thread-on-branch");
    expect(mocks.nextThread).toHaveBeenCalledWith(
      { environmentId: "two", projectId: "project" },
      {
        branch: "feature/two",
        worktreePath: "/two/worktree",
        envMode: "worktree",
        startFromOrigin: false,
      },
    );
  });

  it("checks the actual checkout for local and linked drafts without switching branches", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    const linked = createThreadMenu({ surface: "sidebar", threadRef: background });
    mocks.refreshStatus.mockResolvedValueOnce({
      _tag: "Success",
      value: { isRepo: true, refName: "main" },
    });
    await linked?.run("new-thread-on-branch");
    expect(mocks.refreshStatus).toHaveBeenCalledWith({
      environmentId: "two",
      input: { cwd: "/two/worktree" },
    });
    expect(mocks.nextThread).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Checkout is on main",
        description: expect.stringContaining("feature/two"),
      }),
    );
    const local = createThreadMenu({ surface: "header", threadRef: current });
    mocks.refreshStatus.mockResolvedValueOnce({
      _tag: "Success",
      value: { isRepo: true, refName: null },
    });
    await local?.run("new-thread-on-branch");
    expect(mocks.nextThread).not.toHaveBeenCalled();
    await local?.run("new-thread-on-branch");
    expect(mocks.refreshStatus).toHaveBeenLastCalledWith({
      environmentId: "one",
      input: { cwd: "/one/project" },
    });
    expect(mocks.nextThread).toHaveBeenCalledWith(
      { environmentId: "one", projectId: "project" },
      { branch: "feature/one", worktreePath: null, envMode: "local", startFromOrigin: false },
    );
  });

  it("drops a stale branch request when the checkout, row or permissions change", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    const menu = createThreadMenu({ surface: "sidebar", threadRef: background });
    const pending = menu?.run("new-thread-on-branch");
    mocks.readThreadShell.mockImplementation(() => ({ ...shell(background), branch: "new" }));
    await pending;
    expect(mocks.nextThread).not.toHaveBeenCalled();
    mocks.readThreadShell.mockImplementation(shell);
    const revoked = menu?.run("new-thread-on-branch");
    mocks.canOperate.mockReturnValue(false);
    await revoked;
    expect(mocks.nextThread).not.toHaveBeenCalled();
  });

  it("copies the unprefixed ID, branch, worktree or project root using the correct clipboard", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    const menu = createThreadMenu({ surface: "sidebar", threadRef: background });
    await menu?.run("copy-thread-id");
    await menu?.run("copy-branch");
    await menu?.run("copy-path");
    expect(mocks.writeText.mock.calls).toEqual([
      ["same-thread"],
      ["feature/two"],
      ["/two/worktree"],
    ]);
    vi.stubGlobal("window", { desktopBridge: { writeClipboard: mocks.writeClipboard } });
    await createThreadMenu({ surface: "header", threadRef: current })?.run("copy-path");
    expect(mocks.writeClipboard).toHaveBeenCalledWith({ text: "/one/project" });
  });

  it("advances through the sidebar for successful palette parks and keeps header parks in place", async () => {
    const controls = { settle: vi.fn(), snooze: vi.fn(), projectSettings: vi.fn() };
    cleanups.push(registerSidebarControls(controls));
    const { createThreadMenu } = useThreadActionMenu();
    const palette = createThreadMenu({ surface: "palette", threadRef: current });
    await palette?.run("settle");
    await palette?.run("snooze:custom");
    expect(controls.settle).toHaveBeenCalledWith(current);
    expect(controls.snooze).toHaveBeenCalledWith(current, {
      snoozedUntil: "2099-09-01T17:00:00.000Z",
    });
    expect(mocks.actions.settleThread).not.toHaveBeenCalled();
    expect(mocks.actions.snoozeThread).not.toHaveBeenCalled();
    const header = createThreadMenu({ surface: "header", threadRef: current });
    await header?.run("settle");
    await header?.run("snooze:custom");
    expect(mocks.actions.settleThread).toHaveBeenCalledWith(current);
    expect(mocks.actions.snoozeThread).toHaveBeenCalledWith(current, "2099-09-01T17:00:00.000Z");
    expect(controls.settle).toHaveBeenCalledTimes(1);
    expect(controls.snooze).toHaveBeenCalledTimes(1);
  });

  it("keeps confirmation, scope, busy title and disappearance checks at dispatch", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    const palette = createThreadMenu({ surface: "palette", threadRef: current });
    mocks.confirm.mockResolvedValueOnce(false);
    await palette?.run("archive");
    expect(mocks.confirm).toHaveBeenCalledWith('Archive thread "Review one"?');
    expect(mocks.actions.archiveThread).not.toHaveBeenCalled();
    mocks.canOperate.mockReturnValue(false);
    await palette?.run("pin");
    expect(mocks.actions.pinThread).not.toHaveBeenCalled();
    mocks.canOperate.mockReturnValue(true);
    mocks.readThreadShell.mockReturnValue({ ...shell(current), titleRegeneration: {} });
    await palette?.run("regenerate-title");
    expect(mocks.update).not.toHaveBeenCalled();
    mocks.readThreadShell.mockReturnValue(null);
    await palette?.run("delete");
    expect(mocks.actions.deleteThread).not.toHaveBeenCalled();
    expect(createThreadMenu({ surface: "palette", threadRef: current })).toBeNull();
  });

  it("rechecks the route after a dialog and an older result's visibility before dispatch", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    let visible = true;
    const search = createThreadMenu({
      surface: "sidebar",
      threadRef: background,
      isRowVisible: () => visible,
    });
    visible = false;
    await search?.run("pin");
    expect(mocks.actions.pinThread).not.toHaveBeenCalled();
    const palette = createThreadMenu({ surface: "palette", threadRef: current });
    mocks.customSnooze.mockImplementationOnce(async () => {
      mocks.matches[0] = { params: background };
      return { snoozedUntil: "2099-09-01T17:00:00.000Z" };
    });
    await palette?.run("snooze:custom");
    expect(mocks.customSnooze).toHaveBeenCalledOnce();
    expect(mocks.actions.snoozeThread).not.toHaveBeenCalled();
  });

  it("targets the current editor for Find and Rename and honors actual shortcut hints", async () => {
    const editor = { rename: vi.fn(), find: vi.fn() };
    const hidden = { rename: vi.fn(), find: vi.fn() };
    cleanups.push(
      registerHeaderControls(current, editor),
      registerHeaderControls(background, hidden),
    );
    const menu = useThreadActionMenu().createThreadMenu({ surface: "palette", threadRef: current });
    await menu?.run("find");
    await menu?.run("rename");
    expect(editor.find).toHaveBeenCalledOnce();
    expect(editor.rename).toHaveBeenCalledOnce();
    expect(hidden.rename).not.toHaveBeenCalled();
    expect(menu?.items.find((item) => item.id === "pin")?.detail).toBeTruthy();
    expect(menu?.items.find((item) => item.id === "regenerate-title")?.detail).toBeUndefined();
  });

  it("toggles a completed thread's local watermark without losing a later timer wake", async () => {
    const { createThreadMenu } = useThreadActionMenu();
    const key = scopedThreadKey(current);
    mocks.readThreadShell.mockReturnValue({
      ...shell(current),
      snoozedUntil: wakeAt,
      snoozedAt: "2026-09-01T16:00:00.000Z",
    });
    await createThreadMenu({ surface: "header", threadRef: current })?.run("mark-unread");
    expect(useUiStateStore.getState().threadLastVisitedAtById[key]).toBe(
      "2026-09-01T14:59:59.999Z",
    );
    await createThreadMenu({ surface: "header", threadRef: current })?.run("mark-read");
    expect(useUiStateStore.getState().threadLastVisitedAtById[key]).toBe(wakeAt);
  });
});
