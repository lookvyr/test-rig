import { createJSONStorage } from "zustand/middleware";
import { createMemoryStorage } from "./lib/storage";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  hostRightPanel,
  migratePersistedRightPanelState,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

beforeEach(() => {
  useRightPanelStore.setState({ byThreadKey: {} });
});

describe("rightPanelStore", () => {
  it("hosts a worker's files, attachments and review in the Captain panel without changing the worker panel", () => {
    const panel = useRightPanelStore.getState();
    const active = (ref: typeof refA) =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref);
    panel.open(refB, "issues");
    panel.openFile(refA, "README.md");
    panel.openThread(refA, refB.threadId);
    const unhost = hostRightPanel(refB, refA);
    try {
      panel.openFile(refB, "README.md", 17);
      expect(active(refA)).toMatchObject({
        kind: "file",
        sourceThreadId: refB.threadId,
        revealLine: 17,
      });
      panel.open(refB, "diff");
      expect(active(refA)).toMatchObject({ kind: "diff", sourceThreadId: refB.threadId });
      panel.openAttachment(refB, { id: "attachment", name: "report.txt" } as never);
      expect(active(refA)).toMatchObject({ kind: "file", id: "attachment:attachment" });
      expect(active(refB)?.kind).toBe("issues");
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
      ).toHaveLength(5);
    } finally {
      unhost();
    }
    panel.openFile(refB, "README.md");
    expect(active(refB)).toMatchObject({ id: "file:README.md" });
  });
  it("does not conflate the captain's PRs with a worker's PRs", () => {
    const panel = useRightPanelStore.getState();
    const active = () =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA);
    panel.open(refA, "pull-request");
    panel.openPullRequest(refA, refB.threadId);
    expect(active()).toMatchObject({ kind: "pull-request", sourceThreadId: refB.threadId });
    panel.closeSurface(refA, active()!.id);
    expect(active()).toEqual({ id: "pull-request", kind: "pull-request" });
  });
  it("keeps a single Issues tab per thread and closes it without losing other tabs", () => {
    const panel = useRightPanelStore.getState();
    panel.open(refA, "pull-request");
    panel.open(refA, "issues");
    panel.open(refA, "issues");
    panel.open(refB, "issues");
    const state = () => useRightPanelStore.getState().byThreadKey;
    expect(selectThreadRightPanelState(state(), refA).surfaces.map((s) => s.kind)).toEqual([
      "pull-request",
      "issues",
    ]);
    panel.closeSurface(refA, "issues");
    expect(selectActiveRightPanelSurface(state(), refA)?.kind).toBe("pull-request");
    expect(selectActiveRightPanelSurface(state(), refB)?.kind).toBe("issues");
  });

  it("opens one PR summary surface while preserving other panels and threads", () => {
    const panel = useRightPanelStore.getState();
    panel.openBrowser(refA, "browser-tab");
    panel.openFile(refA, "src/main.ts", 9);
    panel.open(refA, "pull-request");
    panel.open(refA, "agents");
    panel.open(refB, "pull-request");
    const others = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.filter((surface) => surface.kind !== "pull-request");
    panel.open(refA, "pull-request");
    panel.open(refA, "pull-request");
    const result = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(result.surfaces.filter((surface) => surface.kind !== "pull-request")).toEqual(others);
    expect(result.surfaces.map((surface) => surface.kind)).toEqual([
      "preview",
      "file",
      "pull-request",
      "agents",
    ]);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "pull-request",
      kind: "pull-request",
    });
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refB)).toEqual({
      id: "pull-request",
      kind: "pull-request",
    });
  });

  it("persists PR panel visibility without storing a separate PR association", async () => {
    const originalOptions = useRightPanelStore.persist.getOptions();
    const storage = createJSONStorage(() => createMemoryStorage())!;
    useRightPanelStore.persist.setOptions({ storage });
    try {
      const panel = useRightPanelStore.getState();
      panel.open(refA, "pull-request");
      panel.close(refA);
      const saved = await storage.getItem(originalOptions.name!);
      useRightPanelStore.setState({ byThreadKey: {} });
      await storage.setItem(originalOptions.name!, saved!);
      await useRightPanelStore.persist.rehydrate();
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).isOpen,
      ).toBe(false);
      panel.open(refA, "pull-request");
      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
      ).toEqual({
        id: "pull-request",
        kind: "pull-request",
      });
    } finally {
      useRightPanelStore.persist.setOptions(originalOptions);
    }
  });

  it("drops the legacy PR workspace association while preserving panel visibility", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "pull-request",
            surfaces: [{ id: "pull-request", kind: "pull-request", workspaceKey: "old-pr-link" }],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "pull-request",
          surfaces: [{ id: "pull-request", kind: "pull-request" }],
        },
      },
    });
  });

  it("keeps independent side-chat tabs and preserves drafts when switching tabs", async () => {
    const { useComposerDraftStore } = await import("./composerDraftStore");
    const childRef = scopeThreadRef(refA.environmentId, ThreadId.make("side-child"));
    useComposerDraftStore.getState().setPrompt(childRef, "An unfinished side question");
    const panel = useRightPanelStore.getState();
    panel.openBrowser(refA, "browser-tab");
    panel.openSideChat(refA, childRef.threadId);
    panel.openSideChat(refA, childRef.threadId);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.kind,
      ),
    ).toEqual(["preview", "side-chat"]);
    panel.closeSurface(refA, `side-chat:${childRef.threadId}`);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("preview");
    panel.openSideChat(refA, childRef.threadId);
    expect(useComposerDraftStore.getState().getComposerDraft(childRef)?.prompt).toBe(
      "An unfinished side question",
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe(
      "side-chat",
    );
    useComposerDraftStore.getState().clearComposerContent(childRef);
  });

  it("reconciles side chats without reopening closed tabs, and remembers closed chats", async () => {
    const { useClosedViewStore } = await import("./closedViewStore");
    useClosedViewStore.setState({ entries: [] });
    const first = ThreadId.make("side-first");
    const second = ThreadId.make("side-second");
    const panel = useRightPanelStore.getState();
    panel.openSideChat(refA, first);
    panel.openSideChat(refA, second);
    panel.close(refA);
    panel.reconcileSideChatSurfaces(refA, [first, second]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).isOpen,
    ).toBe(false);
    panel.show(refA);
    // Closing keeps the side chat, so the tab can be reopened from closed-tab history.
    panel.closeSurface(refA, `side-chat:${second}`);
    panel.reconcileSideChatSurfaces(refA, [first, second]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([{ id: `side-chat:${first}`, kind: "side-chat", threadId: first }]);
    expect(useClosedViewStore.getState().entries.map((entry) => entry.kind)).toEqual(["panel-tab"]);
    // A deleted side chat's tab closes.
    panel.reconcileSideChatSurfaces(refA, []);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([]);
  });

  it("drops old singleton side chats during migration and preserves identified chats", () => {
    const result = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "side-chat",
          surfaces: [
            { kind: "side-chat", id: "side-chat" },
            { kind: "side-chat", id: "side-chat:one", threadId: "one" },
          ],
        },
      },
    });
    expect(result.byThreadKey["env-1:thread-A"]?.surfaces).toEqual([
      { kind: "side-chat", id: "side-chat:one", threadId: "one" },
    ]);
  });

  it("drops the legacy singleton terminal surface during migration", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            activeSurfaceId: "terminal",
            surfaces: [
              { id: "browser:tab-a", kind: "preview", resourceId: "tab-a" },
              { id: "terminal", kind: "terminal" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [{ id: "browser:tab-a", kind: "preview", resourceId: "tab-a" }],
        },
      },
    });
  });

  it("upgrades saved single-session terminal surfaces to split-capable surfaces", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "terminal:term-1",
            surfaces: [{ id: "terminal:term-1", kind: "terminal", resourceId: "term-1" }],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "terminal:term-1",
          surfaces: [
            {
              id: "terminal:term-1",
              kind: "terminal",
              resourceId: "term-1",
              terminalIds: ["term-1"],
              activeTerminalId: "term-1",
            },
          ],
        },
      },
    });
  });

  it("upgrades saved file surfaces with neutral reveal state", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "file:src/index.ts",
            surfaces: [{ id: "file:src/index.ts", kind: "file", relativePath: "src/index.ts" }],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:src/index.ts",
          surfaces: [
            {
              id: "file:src/index.ts",
              kind: "file",
              relativePath: "src/index.ts",
              revealLine: null,
              revealRequestId: 0,
            },
          ],
        },
      },
    });
  });

  it("drops persisted plan surfaces and does not reopen an empty panel", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "plan",
            surfaces: [{ id: "plan", kind: "plan" }],
          },
          "env-1:thread-B": {
            isOpen: true,
            activeSurfaceId: "plan",
            surfaces: [
              { id: "plan", kind: "plan" },
              { id: "diff", kind: "diff" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [],
        },
        "env-1:thread-B": {
          isOpen: true,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
    });
  });

  it("open sets the active panel for a thread", () => {
    useRightPanelStore.getState().open(refA, "preview");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("preview");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refB)).toBeNull();
  });

  it("opening a different kind keeps both surfaces and activates the new one", () => {
    useRightPanelStore.getState().open(refA, "agents");
    useRightPanelStore.getState().open(refA, "preview");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("preview");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toHaveLength(2);
  });

  it("reopening an inactive singleton activates its existing surface", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().open(refA, "agents");
    useRightPanelStore.getState().open(refA, "diff");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [
        { id: "diff", kind: "diff" },
        { id: "agents", kind: "agents" },
      ],
    });
  });

  it("keeps files as a singleton surface", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().open(refA, "files");
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "files",
      surfaces: [{ id: "files", kind: "files" }],
    });
  });

  it("replaces the standalone explorer with peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 2,
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: 1,
        },
      ],
    });
  });

  it("updates line reveal requests when reopening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 42);
    useRightPanelStore.getState().openFile(refA, "src/index.ts", 87);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: 87,
          revealRequestId: 2,
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 3,
        },
      ],
    });
  });

  it("removes persisted file surfaces when their workspace no longer exists", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().open(refA, "agents");
    useRightPanelStore.getState().openFile(refA, "README.md");

    useRightPanelStore.getState().reconcileFileSurfaces(refA, false);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "agents",
      surfaces: [{ id: "agents", kind: "agents" }],
    });

    useRightPanelStore.getState().openFile(refB, "conductor.json");
    useRightPanelStore.getState().reconcileFileSurfaces(refB, false);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("close hides the panel without clearing its selected surface", () => {
    useRightPanelStore.getState().open(refA, "agents");
    useRightPanelStore.getState().close(refA);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: "agents",
      surfaces: [{ id: "agents", kind: "agents" }],
    });
  });

  it("toggles empty panel visibility without creating a surface", () => {
    useRightPanelStore.getState().toggleVisibility(refA);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: null,
      surfaces: [],
    });

    useRightPanelStore.getState().toggleVisibility(refA);
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });

  it("toggle hides the panel without discarding the active surface", () => {
    useRightPanelStore.getState().toggle(refA, "diff");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    useRightPanelStore.getState().toggle(refA, "diff");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
    });
  });

  it("toggle to a different kind switches active", () => {
    useRightPanelStore.getState().toggle(refA, "preview");
    useRightPanelStore.getState().toggle(refA, "agents");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("agents");
  });

  it("removeThread clears persisted state", () => {
    useRightPanelStore.getState().open(refA, "agents");
    useRightPanelStore.getState().removeThread(refA);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();
  });

  it("close on never-opened thread is a no-op", () => {
    useRightPanelStore.getState().close(refA);
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});
  });

  it("tracks one surface per browser session", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openBrowser(refA, "tab-b");

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual(["browser:tab-a", "browser:tab-b"]);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "browser:tab-b",
      kind: "preview",
      resourceId: "tab-b",
    });
  });

  it("tracks one surface per terminal session", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().openTerminal(refA, "term-2");

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces).toEqual([
      {
        id: "terminal:term-1",
        kind: "terminal",
        resourceId: "term-1",
        terminalIds: ["term-1"],
        activeTerminalId: "term-1",
      },
      {
        id: "terminal:term-2",
        kind: "terminal",
        resourceId: "term-2",
        terminalIds: ["term-2"],
        activeTerminalId: "term-2",
      },
    ]);
    expect(state.activeSurfaceId).toBe("terminal:term-2");
  });

  it("tracks split panes and the active pane within a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().splitTerminal(refA, "terminal:term-1", "term-2");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
    });

    useRightPanelStore.getState().activateTerminal(refA, "terminal:term-1", "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-2"],
      activeTerminalId: "term-2",
    });
  });

  it("tracks vertical layout for a terminal surface", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().splitTerminal(refA, "terminal:term-1", "term-2", "vertical");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "terminal:term-1",
      kind: "terminal",
      resourceId: "term-1",
      terminalIds: ["term-1", "term-2"],
      activeTerminalId: "term-2",
      splitDirection: "vertical",
    });
  });

  it("closing the final terminal pane removes its surface and closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing the active surface activates a neighboring surface", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "browser:tab-a",
    );
  });

  it("closing the final surface closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing other surfaces keeps the selected surface active", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().closeOtherSurfaces(refA, "file:src/index.ts");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 1,
        },
      ],
    });
  });

  it("closing surfaces to the right activates the selected surface when active was removed", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().closeSurfacesToRight(refA, "browser:tab-a");

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "browser:tab-a",
      surfaces: [{ id: "browser:tab-a", kind: "preview", resourceId: "tab-a" }],
    });
  });

  it("closing all surfaces closes the panel", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");

    useRightPanelStore.getState().closeAllSurfaces(refA);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("keeps mixed tab order and selection stable when browser sessions update", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    store.open(refA, "files");
    store.openBrowser(refA, "tab-b");
    store.openTerminal(refA, "term-1");
    store.activateSurface(refA, "browser:tab-a");

    store.reconcileBrowserSurfaces(refA, ["tab-b", "tab-a", "tab-c"]);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "browser:tab-a",
      "files",
      "browser:tab-b",
      "terminal:term-1",
      "browser:tab-c",
    ]);
    expect(state.activeSurfaceId).toBe("browser:tab-a");
  });

  it("reconciles browser surfaces without deleting other surface kinds", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openBrowser(refA, "tab-b");
    useRightPanelStore.getState().reconcileBrowserSurfaces(refA, ["tab-b", "tab-c"]);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.id,
      ),
    ).toEqual(["terminal:term-1", "browser:tab-b", "browser:tab-c"]);
  });

  it("keeps hidden tabs' existing surfaces without adding new ones", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore
      .getState()
      .reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"], new Set(["tab-a", "tab-b"]));

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.id,
      ),
    ).toEqual(["browser:tab-a"]);
  });
});

it("keeps attachment tab order on reopen and preserves attachments without a workspace", () => {
  const store = useRightPanelStore.getState();
  const attachment = {
    type: "file" as const,
    id: "chart-id",
    name: "Chart.html",
    mimeType: "text/html",
    sizeBytes: 0,
    htmlRender: true,
  };
  store.openAttachment(refA, attachment);
  store.openFile(refA, "src/main.ts");
  store.open(refA, "diff");
  store.openAttachment(refA, attachment);
  const read = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
  expect(read().surfaces.map((surface) => surface.id)).toEqual([
    "attachment:chart-id",
    "file:src/main.ts",
    "diff",
  ]);
  store.reconcileFileSurfaces(refA, false);
  expect(read().surfaces.map((surface) => surface.id)).toEqual(["attachment:chart-id", "diff"]);
  expect(read().activeSurfaceId).toBe("attachment:chart-id");
  store.closeSurface(refA, "attachment:chart-id");
  expect(read().activeSurfaceId).toBe("diff");
});
