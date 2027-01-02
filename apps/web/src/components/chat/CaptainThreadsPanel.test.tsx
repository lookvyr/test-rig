import {
  EnvironmentId,
  ThreadId,
  RunId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useRightPanelStore } from "../../rightPanelStore";
import { usePullRequestReviewStore } from "../pull-requests/reviewStore";
import { act, type ReactNode, type ReactElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  workers: [] as unknown[],
  failed: false,
  retry: vi.fn(),
  cards: [] as { id: string }[],
  captain: { pullRequests: [] as unknown[], source: { pendingRuntimeRequest: null } },
  settings: { threadDetailsItems: {}, screenReaderAnnouncements: "status" },
  canOperate: true,
  showRequest: vi.fn(),
  menu: vi.fn(),
  open: vi.fn(),
  move: vi.fn(),
  stop: vi.fn(),
  openLink: vi.fn(),
}));

vi.mock("@effect/atom-react", () => ({ useAtomValue: (value: unknown) => value }));
vi.mock("../../rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("@t3tools/client-runtime/state/threads", () => ({
  threadFamilyRead: () => (state.failed ? "failed" : "settled"),
}));
vi.mock("../../state/threads", () => ({
  threadFamilies: { familyAtom: () => null, refresh: state.retry },
  captainRequestsAtom: () =>
    state.cards.map((thread) => ({
      thread,
      kind: "question",
      question: { questions: [{ question: "Which region?" }] },
    })),
  environmentThreadShells: {
    captainWorkersAtom: () => state.workers,
    childThreadInputsAtom: () => state.cards,
    quietThreadShellAtom: () => state.captain,
  },
}));
vi.mock("../../localApi", () => ({ readLocalApi: () => ({ contextMenu: { show: state.menu } }) }));
vi.mock("../../lib/visibleAnimation", () => ({ observeVisibleAnimation: () => {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => state.canOperate }));
vi.mock("../../state/entities", () => ({
  readProject: () => ({ title: "Dispatch" }),
  useServerConfigs: () => new Map(),
}));
vi.mock("../../hooks/useMoveToCaptain", () => ({ useMoveToCaptain: () => state.move }));
vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: typeof state.settings) => unknown) =>
    select(state.settings),
}));
vi.mock("../../state/jira", () => ({ useThreadJira: () => ({ links: [] }) }));
vi.mock("../../lib/openPullRequestLink", () => ({ useOpenPrLink: () => state.openLink }));
vi.mock("../jira/ThreadIssuesPanel", () => ({ ThreadIssueRows: () => null }));
vi.mock("./ThreadPullRequestWatches", () => ({ useWatchedThreadPullRequests: () => [] }));
vi.mock("./ThreadRelationshipsControl", () => ({
  ThreadRelationshipsPanel: ({ mode }: { mode: string }) => <div data-relationships={mode} />,
}));
vi.mock("../RelativeTime", () => ({ RelativeTime: () => "1m ago" }));
vi.mock("../ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ render }: { render: ReactElement }) => render,
  TooltipPopup: () => null,
}));
vi.mock("../ui/input", () => ({ Input: "input" }));

import { CaptainThreadsPanel } from "./CaptainThreadsPanel";
import { CaptainStatusLine } from "./CaptainStatusLine";
import { v2Now, v2Projection } from "../../test/threadFixtures";

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("captain") };
const pr = {
  host: "github.com",
  repository: "example/dispatch",
  number: 48,
  url: "https://github.com/example/dispatch/pull/48",
  source: "manual",
  snapshot: null,
};
const worker = (id: string, model = "codex") => ({
  id,
  title: "Export " + id,
  environmentId: ref.environmentId,
  projectId: "app",
  modelSelection: { model, instanceId: model },
  pendingBackgroundTasks: [],
  pullRequests: [],
  source: { lineage: { relationshipToParent: "subagent", parentThreadId: ref.threadId } },
});

let renderer: ReactTestRenderer;
let mounted = false;
async function show(workers: unknown[], working = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.workers = workers;
  await act(async () => {
    const panel = (
      <CaptainThreadsPanel
        threadRef={ref}
        working={working}
        onStop={async () => {
          state.stop();
        }}
        onOpenThread={state.open}
        onShowRequest={state.showRequest}
      />
    );
    if (mounted) renderer.update(panel);
    else renderer = create(panel);
    mounted = true;
  });
}

afterEach(async () => {
  if (mounted) await act(async () => renderer.unmount());
  mounted = false;
  state.failed = false;
  state.canOperate = true;
  state.captain.pullRequests = [];
  state.settings.screenReaderAnnouncements = "status";
  state.workers = [];
  state.cards = [];
  useRightPanelStore.setState({ byThreadKey: {} });
  usePullRequestReviewStore.setState({ selectedByThread: {} });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const buttons = () => renderer.root.findAllByType("button");
const byLabel = (label: string) => buttons().find((button) => button.props["aria-label"] === label);
const group = (name: string) => buttons().find((button) => button.children[0] === name);
const ids = () => buttons().flatMap((button) => button.props["data-captain-thread"] ?? []);
async function click(button: ReactTestInstance | undefined) {
  expect(button).toBeDefined();
  await act(async () => {
    button!.props.onClick({});
  });
}

it("shows a common model once and keeps ordinary workspace controls off the roster", async () => {
  await show([worker("one"), worker("two")]);
  expect(renderer.root.findByType("h3").children).toEqual(["2 threads"]);
  expect(
    renderer.root.findAllByType("span").filter((el) => el.children[0] === "codex"),
  ).toHaveLength(1);
  expect(byLabel("Find a thread")).toBeUndefined();
  expect(byLabel("Stop all threads")).toBeUndefined();
  expect(byLabel("Show captain activity")).toBeDefined();
  expect(renderer.root.findAllByProps({ "data-relationships": "forks" })).toHaveLength(0);
  expect(JSON.stringify(renderer.toJSON())).not.toMatch(
    /Open in editor|Open PR details|Choose what to show/,
  );
  await click(buttons().find((b) => b.props["data-captain-thread"] === "two"));
  expect(state.open).toHaveBeenCalledWith("two", "panel");
  await show([worker("one"), worker("two", "opus")]);
  expect(renderer.root.findAllByType("span").some((el) => el.children[0] === "opus")).toBe(true);
  expect(renderer.root.findByType("h3").parent?.findAllByType("span")).toHaveLength(0);
});

it("offers a retry when the team cannot load", async () => {
  state.failed = true;
  await show([]);
  await click(
    buttons().find((button) => button.children.includes("Could not load threads. Retry")),
  );
  expect(state.retry).toHaveBeenCalledWith(expect.anything(), ref.environmentId, ref.threadId);
});

it("puts requests first, hides finished work and preserves a manual fold when the team goes idle", async () => {
  const work = worker("active");
  state.cards = [{ id: "ask" }];
  const done = worker("done");
  await show(
    [
      done,
      { ...work, runtime: { status: "running" } },
      { ...worker("ask"), hasPendingUserInput: true },
    ],
    true,
  );
  expect(ids()).toEqual(["ask", "active"]);
  expect(group("Done")?.props["aria-expanded"]).toBe(false);
  await click(byLabel("Stop all threads"));
  expect(state.stop).toHaveBeenCalledTimes(1);
  expect(byLabel("Stop all threads")!.props.disabled).toBe(false);
  await click(group("Done"));
  expect(ids()).toEqual(["ask", "active", "done"]);
  await click(group("Done"));
  await show([done, work]);
  expect(group("Done")?.props["aria-expanded"]).toBe(false);
  expect(ids()).toEqual([]);
});

it("matches the question cards in order without flagging a nested worker’s parent twice", async () => {
  state.cards = [{ id: "second" }, { id: "first" }];
  await show([
    { ...worker("parent"), pendingSubagentRequest: "user_input" },
    { ...worker("first"), hasPendingUserInput: true },
    { ...worker("second"), hasPendingApprovals: true },
    { ...worker("routine"), hasPendingUserInput: true },
  ]);
  expect(ids()).toEqual(["second", "first", "parent", "routine"]);
  expect(JSON.stringify(renderer.toJSON())).toContain("Which region?");
  await click(buttons().find((button) => button.props["data-captain-thread"] === "second"));
  expect(state.showRequest).toHaveBeenCalledWith("second");
  await click(group("Needs you"));
  expect(ids()).toEqual(["parent", "routine"]);
});

it("keeps the latest finished worker on the first page of a long list", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ...worker(String(i)),
    updatedAt: new Date(i * 1000).toISOString(),
  }));
  await show(rows);
  expect(ids()).toEqual(["9", "8", "7", "6", "5", "4", "3", "2"]);
});

it("limits long groups, searches hidden rows by PR, and restores the fold after search", async () => {
  const workers = [
    ...Array.from({ length: 8 }, (_, i) => worker(String(i))),
    { ...worker("last"), pullRequests: [pr] },
  ];
  await show(workers);
  expect(ids()).toHaveLength(8);
  await click(buttons().find((b) => b.children.join("") === "Show 1 more"));
  expect(ids()).toHaveLength(9);
  await click(group("Done"));
  await click(byLabel("Find a thread"));
  const input = renderer.root.findByType("input");
  await act(async () => input.props.onChange({ target: { value: "DISPATCH#48" } }));
  expect(ids()).toEqual(["last"]);
  await click(buttons().find((b) => b.props["aria-label"]?.includes("PR #48")));
  expect(state.openLink).toHaveBeenCalledWith(expect.anything(), pr.url, {
    panel: { environmentId: ref.environmentId, open: expect.any(Function) },
  });
  const panel = state.openLink.mock.calls[0]![2].panel;
  panel.open();
  expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)]?.activeSurfaceId).toBe(
    "pull-request:last",
  );
  const key = scopedThreadKey({ ...ref, threadId: ThreadId.make("last") });
  expect(usePullRequestReviewStore.getState().selectedByThread[key]).toBe(pr.url);
  expect(state.open).not.toHaveBeenCalled();
  await click(byLabel("Find a thread"));
  expect(ids()).toEqual([]);
});

it("keeps the roster focused on the team and offers removal only on eligible worker context menus", async () => {
  const direct = worker("direct");
  const nested = {
    ...worker("nested"),
    source: { lineage: { relationshipToParent: "subagent", parentThreadId: direct.id } },
  };
  state.captain.pullRequests = [pr];
  await show([direct, nested], true);
  expect(JSON.stringify(renderer.toJSON())).not.toContain("Open PR details");
  const button = (id: string) =>
    buttons().find((button) => button.props["data-captain-thread"] === id)!;
  const menu = (id: string) =>
    act(async () =>
      button(id).props.onContextMenu({
        clientX: 1,
        clientY: 1,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      }),
    );
  state.menu.mockResolvedValueOnce("remove").mockResolvedValue(null);
  await menu("direct");
  expect(state.move).toHaveBeenCalledWith([{ ...ref, threadId: direct.id }], {
    from: ref.threadId,
  });
  expect(state.menu.mock.calls[0]![0]).toHaveLength(3);
  await menu("nested");
  expect(state.menu.mock.calls[1]![0]).toHaveLength(2);
  button("nested").props.onClick({ metaKey: true });
  expect(state.open).toHaveBeenCalledWith("nested", "main");
  state.canOperate = false;
  await show([direct, nested], true);
  await menu("direct");
  expect(state.menu.mock.calls[2]![0]).toHaveLength(2);
  expect(byLabel("Stop all threads")).toBeUndefined();
});

it.each(["status", "messages", "everything"])(
  "announces a captain turn once at %s detail",
  async (level) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    state.settings.screenReaderAnnouncements = level;
    const spoken: string[] = [];
    const region = {
      set textContent(text: string) {
        if (text) spoken.push(text);
      },
    };
    const runId = RunId.make("run");
    const showStatus = async (working: boolean, toolName?: string) => {
      const step = {
        item: { type: "dynamic_tool", status: "running", toolName, runId, updatedAt: v2Now },
      } as OrchestrationV2ProjectedTurnItem;
      const line = (
        <CaptainStatusLine
          threadRef={ref}
          projection={{
            ...v2Projection,
            thread: { ...v2Projection.thread, captain: { promotedAt: "2026-06-01T00:00:00Z" } },
            visibleTurnItems: toolName ? [step] : [],
          }}
          run={{
            runId: mounted ? runId : RunId.make("previous"),
            status: working ? "running" : "completed",
            startedAt: "2026-06-20T00:00:00Z",
          }}
          working={working}
          sending={false}
        />
      );
      await act(async () => {
        if (mounted) renderer.update(line);
        else
          renderer = create(line, {
            createNodeMock: (element) => (element.type === "span" ? region : null),
          });
        mounted = true;
      });
    };
    await showStatus(false);
    expect(spoken).toEqual([]);
    expect(renderer.root.findByProps({ "aria-live": "polite" }).instance).toBe(region);
    await showStatus(true);
    await showStatus(true, "mcp__test_rig__t3_thread_send");
    await showStatus(true, "mcp__test_rig__t3_thread_send");
    const visible = renderer.root.findByProps({ "data-captain-status": "working" });
    expect(JSON.stringify(renderer.toJSON())).toContain("Messaging a thread");
    expect(visible.props.role).toBeUndefined();
    expect(visible.props["aria-live"]).toBeUndefined();
    await showStatus(false);
    await showStatus(false);
    expect(spoken).toEqual(
      level === "everything" ? ["Working", "Messaging a thread", "Done"] : ["Working", "Done"],
    );
  },
);
