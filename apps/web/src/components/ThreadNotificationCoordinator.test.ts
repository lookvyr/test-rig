import type { ClientSettings } from "@t3tools/contracts/settings";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startThreadNotifications } from "./ThreadNotificationCoordinator";

const client = vi.hoisted(() => ({
  mode: "off" as ClientSettings["notificationMode"],
  inApp: false,
  scope: [] as string[],
  scopeListener: undefined as (() => void) | undefined,
  settingsListener: undefined as (() => void) | undefined,
  show: vi.fn(() => "toast"),
  close: vi.fn(),
  play: vi.fn(),
  badges: vi.fn(),
  navigate: vi.fn(),
  revealWindow: vi.fn(async () => undefined),
}));
vi.mock("../hooks/useSettings", () => ({
  getClientSettings: () => ({
    notificationMode: client.mode,
    inAppNotificationsEnabled: client.inApp,
  }),
  subscribeClientSettings: (listener: () => void) => {
    client.settingsListener = listener;
    return () => {
      client.settingsListener = undefined;
    };
  },
}));
vi.mock("../hooks/useSidebarProjectScope", async (original) => ({
  ...(await original<typeof import("../hooks/useSidebarProjectScope")>()),
  readSidebarProjectScopeKeys: () => client.scope,
  subscribeSidebarProjectScope: (listener: () => void) => {
    client.scopeListener = listener;
    return () => {
      client.scopeListener = undefined;
    };
  },
}));
vi.mock("../state/projects", () => ({ environmentProjects: { projectsAtom: "projects" } }));
vi.mock("../state/primaryEnvironment", () => ({ primaryEnvironmentIdAtom: "primary" }));
vi.mock("../sidebarProjectGrouping", () => ({
  buildSidebarProjectSnapshots: () => [
    {
      projectKey: "only",
      memberProjectRefs: [{ environmentId: "local", projectId: "project:allowed" }],
    },
  ],
}));
vi.mock("../logicalProject", () => ({ selectProjectGroupingSettings: () => ({}) }));
vi.mock("../connection/catalog", () => ({ environmentCatalog: { catalogValueAtom: "catalog" } }));
vi.mock("../state/shell", () => ({ environmentShell: { stateValueAtom: (id: string) => id } }));
vi.mock("../threadNotifications", async (original) => ({
  ...(await original<typeof import("../threadNotifications")>()),
  setNotificationBadge: client.badges,
  playNotificationSound: client.play,
  unlockNotificationAudio: vi.fn(),
}));
vi.mock("./ui/toast", () => ({ toastManager: { add: client.show, close: client.close } }));

const at = DateTime.makeUnsafe("2026-10-01T09:00:00Z");
const environmentId = "local";
const threadId = "review";
const params = { environmentId, threadId };
const openRoute = { to: "/$environmentId/$threadId", params };

function row(overrides: Record<string, unknown> = {}): OrchestrationV2ThreadShell {
  return {
    id: threadId,
    projectId: "project:other",
    title: "Review builds",
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    createdAt: at,
    updatedAt: at,
    latestUserMessageAt: null,
    pendingRuntimeRequest: null,
    interactionMode: "default",
    status: "running",
    activeRunId: "run:1",
    latestRunId: "run:1",
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

const done = { activeRunId: null, status: "completed", latestRunCompletedAt: at };
const requests = { id: "request:1", kind: "approval", createdAt: at };
const visible: DesktopAlert[] = [];
class DesktopAlert extends EventTarget {
  static permission: NotificationPermission = "granted";
  close = vi.fn();
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    visible.push(this);
  }
}

let focused = true;
let stop: (() => void) | undefined;

function harness(active = "different") {
  const listeners = new Map<string, (snapshot: unknown) => void>();
  const registry = {
    get: () => ({ entries: new Map([[environmentId, {}]]) }),
    subscribe: (atom: string, listener: (snapshot: unknown) => void) => {
      listeners.set(atom, listener);
      return () => listeners.delete(atom);
    },
  };
  const route = {
    state: { matches: [{ params: { environmentId, threadId: active } }] },
    subscribe: () => vi.fn(),
    navigate: client.navigate,
  };
  stop = startThreadNotifications(registry as never, route as never);
  const emit = (rows: OrchestrationV2ThreadShell[], status = "live") => {
    listeners.get(environmentId)?.({ status, snapshot: Option.some({ threads: rows }) });
  };
  return { emit, listeners };
}

beforeEach(() => {
  vi.clearAllMocks();
  client.mode = "off";
  client.inApp = false;
  client.scope = [];
  focused = true;
  visible.length = 0;
  DesktopAlert.permission = "granted";
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => focused }),
  );
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      focus: vi.fn(),
      desktopBridge: { revealWindow: client.revealWindow },
    }),
  );
  vi.stubGlobal("navigator", { platform: "Linux" });
  vi.stubGlobal("Notification", DesktopAlert);
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

describe("live thread notifications", () => {
  it("does not watch threads by default and unsubscribes when disabled", () => {
    const { emit, listeners } = harness();
    expect(listeners.has(environmentId)).toBe(false);
    client.inApp = true;
    client.settingsListener?.();
    expect(listeners.has(environmentId)).toBe(true);
    emit([row(done)]);
    expect(client.show).not.toHaveBeenCalled();
    client.inApp = false;
    client.settingsListener?.();
    expect(listeners.has(environmentId)).toBe(false);
    stop?.();
    stop = undefined;
    expect(listeners.size).toBe(0);
    expect(client.settingsListener).toBeUndefined();
  });
  it("alerts once in the foreground and opens the linked thread", () => {
    client.inApp = true;
    const { emit } = harness();
    emit([row()]);
    emit([row(done)]);
    emit([row({ ...done, title: "Renamed" })]);
    expect(client.show).toHaveBeenCalledTimes(1);
    expect(client.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "success",
        title: "Thread completed",
        description: "Review builds",
      }),
    );
    const toast = vi.mocked(client.show).mock.calls.at(0) as unknown as [
      { actionProps: { onClick: () => void } },
    ];
    toast[0].actionProps.onClick();
    expect(client.navigate).toHaveBeenCalledWith(openRoute);
    expect(client.close).toHaveBeenCalledWith("toast");
    expect(visible).toHaveLength(0);
  });
  it("suppresses toasts for the foreground thread but respects the separate sound setting", () => {
    client.inApp = true;
    client.mode = "sound";
    const { emit } = harness(threadId);
    emit([row()]);
    emit([row({ pendingRuntimeRequest: requests })]);
    emit([row({ pendingRuntimeRequest: requests, latestRunId: "run:2" })]);
    expect(client.play).toHaveBeenCalledTimes(1);
    expect(client.show).not.toHaveBeenCalled();
    expect(visible).toHaveLength(0);
  });
  it("routes an agent question to the visible parent and suppresses repeats", () => {
    client.inApp = true;
    const { emit } = harness();
    const parent = row({ ...done, latestRunRequestedAt: at });
    const child = row({
      id: "subagent",
      lineage: {
        relationshipToParent: "subagent",
        rootThreadId: threadId,
        parentThreadId: threadId,
      },
      pendingRuntimeRequest: { ...requests, kind: "user_input" },
    });
    emit([parent]);
    emit([parent, child]);
    emit([parent, { ...child, title: "New child title" }]);
    expect(client.show).toHaveBeenCalledTimes(1);
    expect(client.show).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Input needed",
        description: parent.title,
      }),
    );
  });
  it("reveals the desktop and clears the badge when a failure notification is opened", () => {
    focused = false;
    client.mode = "notifications-and-sound";
    const { emit } = harness();
    emit([row()]);
    emit([row({ ...done, status: "failed" })]);
    expect(visible).toHaveLength(1);
    expect(visible[0]?.title).toBe("Thread failed");
    expect(visible[0]?.options).toMatchObject({ body: "Review builds", silent: true });
    expect(client.badges).toHaveBeenCalledWith(1);
    visible[0]?.dispatchEvent(new Event("click"));
    expect(client.revealWindow).toHaveBeenCalledOnce();
    expect(client.navigate).toHaveBeenCalledWith(openRoute);
    expect(visible[0]?.close).toHaveBeenCalledOnce();
    expect(client.badges).toHaveBeenLastCalledWith(0);
  });
  it("does not request permission automatically or send refused browser alerts", () => {
    focused = false;
    client.mode = "notifications";
    DesktopAlert.permission = "denied";
    const { emit } = harness();
    emit([row()]);
    emit([row(done)]);
    expect(visible).toHaveLength(0);
    expect(client.badges).not.toHaveBeenCalled();
  });
  it("suppresses cached, interrupted, archived and snoozed finishes", () => {
    client.inApp = true;
    const { emit } = harness();
    emit([row()]);
    emit([row(done)], "cached");
    emit([row({ ...done, status: "interrupted" })]);
    emit([row({ ...done, archivedAt: at })]);
    emit([
      row({
        ...done,
        latestRunId: "run:2",
        latestRunCompletedAt: DateTime.makeUnsafe("2026-10-01T10:00:00Z"),
        snoozedAt: at,
        snoozedUntil: DateTime.makeUnsafe("2026-10-02T09:00:00Z"),
      }),
    ]);
    expect(client.show).not.toHaveBeenCalled();
  });
  it("clears queued system alerts on focus and on preference changes", () => {
    focused = false;
    client.mode = "notifications";
    const { emit } = harness();
    emit([row()]);
    emit([row({ pendingRuntimeRequest: requests })]);
    expect(visible[0]?.title).toBe("Approval needed");
    focused = true;
    window.dispatchEvent(new Event("focus"));
    expect(visible[0]?.close).toHaveBeenCalledOnce();
    focused = false;
    emit([row(done)]);
    client.mode = "off";
    client.settingsListener?.();
    expect(visible[1]?.close).toHaveBeenCalledOnce();
    expect(client.badges).toHaveBeenLastCalledWith(0);
  });

  it("follows the sidebar project filter and dismisses alerts that leave it", () => {
    client.inApp = true;
    const { emit } = harness();
    emit([row()]);
    emit([row({ pendingRuntimeRequest: requests })]);
    expect(client.show).toHaveBeenCalledOnce();
    client.scope = ["only"];
    client.scopeListener?.();
    expect(client.close).toHaveBeenCalledWith("toast");
    emit([row(done)]);
    expect(client.show).toHaveBeenCalledOnce();
    emit([row({ projectId: "project:allowed", pendingRuntimeRequest: requests })]);
    expect(client.show).toHaveBeenCalledTimes(2);
  });

  it.each(["latestRunQuiet", "latestRunStopRequested"] as const)(
    "silences a completion marked %s",
    (field) => {
      client.inApp = true;
      const { emit } = harness();
      emit([row()]);
      emit([row({ ...done, [field]: true })]);
      expect(client.show).not.toHaveBeenCalled();
    },
  );
  it("asks for input once after a blocked completion, even while another job is running", () => {
    client.inApp = true;
    client.mode = "sound";
    const { emit } = harness();
    emit([row()]);
    const blocked = {
      ...done,
      latestRunPermissionDenied: true,
      pendingBackgroundTasks: [{ kind: "subagent", taskId: "build" }],
    };
    emit([row(blocked)]);
    expect(client.show).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Input needed", type: "warning" }),
    );
    expect(client.play).toHaveBeenCalledWith("input", expect.any(Function));
    emit([row({ ...blocked, lastVisitedAt: at })]);
    emit([row({ ...blocked, lastVisitedAt: at, pendingBackgroundTasks: [] })]);
    expect(client.show).toHaveBeenCalledOnce();
    expect(client.play).toHaveBeenCalledOnce();
  });
  it("keeps a pull request watch quiet while the thread is still working", () => {
    client.inApp = true;
    const { emit } = harness();
    emit([row()]);
    emit([
      row({
        ...done,
        pendingBackgroundTasks: [
          { kind: "monitor", taskId: "pull-request-watch:sample", awaited: true },
        ],
      }),
    ]);
    expect(client.show).not.toHaveBeenCalled();
  });
  it("holds monitor progress until the last wake, then waits for possible follow-ups", () => {
    vi.useFakeTimers();
    try {
      client.inApp = true;
      const { emit } = harness();
      emit([row()]);
      emit([
        row({
          ...done,
          latestRunBackgroundWake: true,
          pendingBackgroundTasks: [{ kind: "monitor", taskId: "monitor:build" }],
        }),
      ]);
      vi.advanceTimersByTime(6000);
      expect(client.show).not.toHaveBeenCalled();
      emit([row({ ...done, latestRunBackgroundWake: true, pendingBackgroundTasks: [] })]);
      vi.advanceTimersByTime(4999);
      expect(client.show).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(client.show).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("announces a person-only action from a delegated background task once", () => {
    client.inApp = true;
    const { emit } = harness();
    emit([row()]);
    const pendingBackgroundTasks = [
      { kind: "background_task", taskId: "auth", needsUserAction: true },
    ];
    emit([row({ ...done, pendingBackgroundTasks })]);
    emit([row({ ...done, pendingBackgroundTasks })]);
    expect(client.show).toHaveBeenCalledOnce();
    expect(client.show).toHaveBeenCalledWith(expect.objectContaining({ title: "Input needed" }));
  });

  it("gives a live or waking parent the chance to answer a child question", () => {
    client.inApp = true;
    const { emit } = harness();
    const child = row({
      id: "child",
      lineage: { relationshipToParent: "subagent", parentThreadId: threadId },
      pendingRuntimeRequest: { ...requests, kind: "user_input" },
    });
    const before = row({ ...done, latestRunRequestedAt: DateTime.subtract(at, { seconds: 1 }) });
    emit([before]);
    emit([before, child]);
    emit([row({ latestRunRequestedAt: at }), child]);
    expect(client.show).not.toHaveBeenCalled();
    emit([row({ ...done, latestRunRequestedAt: at }), child]);
    expect(client.show).toHaveBeenCalledWith(expect.objectContaining({ title: "Input needed" }));
  });
  it("alerts for an unanswered worker question at 30s without another shell update", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(DateTime.toEpochMillis(at));
      client.inApp = true;
      const { emit } = harness();
      const captain = row({
        captain: { promotedAt: DateTime.formatIso(at) },
        activityRunStatus: "running",
      });
      const child = row({
        id: "child",
        lineage: { relationshipToParent: "subagent", parentThreadId: threadId },
        pendingRuntimeRequest: { ...requests, kind: "user_input" },
      });
      emit([captain]);
      emit([captain, child]);
      vi.advanceTimersByTime(29_999);
      expect(client.show).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(client.show).toHaveBeenCalledWith(expect.objectContaining({ title: "Input needed" }));
      emit([{ ...captain }, child]);
      expect(client.show).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("immediately surfaces a delegated secret and a later asynchronous question", () => {
    client.inApp = true;
    const { emit } = harness();
    const parent = row();
    const child = row({
      id: "child",
      lineage: { relationshipToParent: "subagent", parentThreadId: threadId },
      pendingRuntimeRequest: { ...requests, kind: "user_input", userOnly: true, blocking: true },
    });
    emit([parent]);
    emit([parent, child]);
    expect(client.show).toHaveBeenCalledOnce();
    expect(client.show).toHaveBeenCalledWith(expect.objectContaining({ title: "Input needed" }));
    const asyncQuestion = row({
      ...child,
      ...done,
      pendingRuntimeRequest: { ...requests, id: "question", kind: "user_input", blocking: false },
    });
    emit([parent, asyncQuestion]);
    expect(client.show).toHaveBeenCalledOnce();
    emit([row({ ...done, latestRunRequestedAt: at }), asyncQuestion]);
    expect(client.show).toHaveBeenCalledTimes(2);
  });

  it("routes a nested child approval to the visible fork even while it works", () => {
    client.inApp = true;
    const { emit } = harness();
    const parent = row({
      lineage: { rootThreadId: "root", parentThreadId: "root", relationshipToParent: "fork" },
    });
    const child = row({
      id: "child",
      lineage: { rootThreadId: "root", relationshipToParent: "subagent", parentThreadId: threadId },
    });
    const nested = row({
      id: "nested",
      lineage: { rootThreadId: "root", relationshipToParent: "subagent", parentThreadId: "child" },
      pendingRuntimeRequest: requests,
    });
    emit([parent, child]);
    emit([parent, child, nested]);
    expect(client.show).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Approval needed", description: parent.title }),
    );
  });
  it("surfaces a side chat question and a delegated action even with a busy parent", () => {
    client.inApp = true;
    const { emit } = harness();
    const parent = row();
    const side = row({
      id: "side",
      lineage: { sideChat: true, parentThreadId: threadId },
      pendingRuntimeRequest: { ...requests, kind: "user_input" },
    });
    const action = row({
      id: "action",
      lineage: { relationshipToParent: "subagent", parentThreadId: threadId },
      pendingBackgroundTasks: [{ taskId: "auth", kind: "background_task", needsUserAction: true }],
    });
    emit([parent]);
    emit([parent, side]);
    emit([parent, action]);
    expect(client.show).toHaveBeenCalledTimes(2);
    expect(client.show).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Input needed", description: parent.title }),
    );
  });
  it("drops orphaned approvals from provider-native, completed and cyclic child rows", () => {
    client.inApp = true;
    const { emit } = harness();
    const parent = row();
    const child = {
      id: "child",
      lineage: {
        rootThreadId: threadId,
        relationshipToParent: "subagent",
        parentThreadId: threadId,
      },
      pendingRuntimeRequest: requests,
    };
    emit([parent]);
    emit([parent, row({ ...child, creationSource: "provider" })]);
    emit([parent, row({ ...child, ...done })]);
    emit([parent, row({ ...child, lineage: { ...child.lineage, parentThreadId: "child" } })]);
    expect(client.show).not.toHaveBeenCalled();
  });
});
