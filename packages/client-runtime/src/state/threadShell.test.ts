import {
  EnvironmentId,
  RunId,
  ThreadId,
  RuntimeRequestId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { PrimaryConnectionTarget } from "../connection/model.ts";
import {
  createEnvironmentThreadShellAtoms,
  pendingSubagentRequestsByThread,
} from "./threadShell.ts";
import { presentThreadShell } from "./models.ts";
import { hasUnseenPermissionDenial } from "./threadSettled.ts";
import { v2Now, v2ThreadShell, v2ShellSnapshot } from "./orchestrationV2TestFixtures.ts";

describe("quiet thread shell subscriptions", () => {
  it("keeps a blocked finish visible over background work until the user opens it", () => {
    const shell = {
      ...v2ThreadShell,
      status: "completed" as const,
      latestRunId: RunId.make("denied-run"),
      latestRunCompletedAt: v2Now,
      latestRunPermissionDenied: true,
      pendingBackgroundTasks: [{ taskId: "build", kind: "subagent" as const }],
    };
    const denied = presentThreadShell(EnvironmentId.make("environment"), shell);
    expect(denied.runtime?.status).toBe("completed");
    expect(hasUnseenPermissionDenial({ ...denied, lastVisitedAt: null })).toBe(true);
    expect(hasUnseenPermissionDenial({ ...denied, lastVisitedAt: "2026-06-19T23:59:59Z" })).toBe(
      true,
    );
    expect(hasUnseenPermissionDenial({ ...denied, lastVisitedAt: DateTime.formatIso(v2Now) })).toBe(
      false,
    );
    expect(hasUnseenPermissionDenial({ ...denied, source: {} })).toBe(false);
  });

  it("holds the list through opens and streaming while search, visits and order stay current", () => {
    const environmentId = EnvironmentId.make("environment");
    const target = new PrimaryConnectionTarget({
      environmentId,
      label: "Test",
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    });
    const idle = { ...v2ThreadShell, lastVisitedAt: v2Now };
    const running = {
      ...v2ThreadShell,
      id: ThreadId.make("other"),
      status: "running" as const,
      activeRunId: RunId.make("run"),
      latestRunId: RunId.make("run"),
      itemCount: 1,
      visibleItemCount: 1,
    };
    const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
      ...v2ShellSnapshot,
      threads: [idle, running],
    });
    const atoms = createEnvironmentThreadShellAtoms({
      catalogValueAtom: Atom.make({
        isReady: true,
        entries: new Map([[environmentId, { target, profile: Option.none() }]]),
      }),
      snapshotAtom: () => snapshot,
    });
    const registry = AtomRegistry.make();
    const list = atoms.quietThreadShellsAtom;
    const quiet = atoms.quietThreadShellAtom({ environmentId, threadId: idle.id });
    const read = () => registry.get(list);
    const set = (...threads: OrchestrationV2ThreadShell[]) =>
      registry.set(snapshot, { ...v2ShellSnapshot, threads });
    const release = [registry.mount(list), registry.mount(quiet)];
    try {
      const initial = read();
      const first = registry.get(quiet);
      const opened = { ...idle, opens: { openedAt: 1000, score: 1, picks: [] } };
      const tick = { ...running, updatedAt: DateTime.add(v2Now, { seconds: 1 }), itemCount: 2 };
      set(opened, tick);
      expect(read()).toBe(initial);
      expect(registry.get(quiet)).toBe(first);
      expect(registry.get(atoms.threadShellsAtom)[0]?.opens?.openedAt).toBe(1000);
      expect(registry.get(atoms.threadShellsAtom)[1]?.itemCount).toBe(2);

      const linked = {
        ...tick,
        issues: [
          {
            tracker: "jira",
            projectId: tick.projectId,
            host: "team.atlassian.net",
            scope: "APP",
            key: "APP-42",
            displayKey: "APP-42",
            title: "Offline routes",
            url: "https://team.atlassian.net/browse/APP-42",
            source: "agent",
          },
        ],
      } satisfies OrchestrationV2ThreadShell;
      set(opened, linked);
      expect(read()[1]?.issues).toEqual(linked.issues);
      const withIssue = read();
      set(opened, { ...linked, itemCount: 3, issues: [{ ...linked.issues[0]! }] });
      expect(read()).toBe(withIssue);
      set(opened, tick);
      expect(read()[1]?.issues?.length ?? 0).toBe(0);
      const unlinked = read()[1];

      const visited = { ...opened, lastVisitedAt: DateTime.add(v2Now, { seconds: 2 }) };
      set(visited, tick);
      expect(read()[0]).not.toBe(first);
      expect(registry.get(quiet)?.lastVisitedAt).toBe(read()[0]?.lastVisitedAt);
      expect(read()[1]).toBe(unlinked);
      set({ ...visited, activeOrderKey: "first" }, tick);
      expect(read()[0]?.activeOrderKey).toBe("first");
      set(visited, { ...tick, snoozedUntil: DateTime.add(v2Now, { minutes: 1 }) });
      expect(read()[1]?.snoozedUntil).toBeDefined();
      set(visited, {
        ...tick,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("approval"),
          createdAt: v2Now,
          kind: "command",
        },
      });
      expect(read()[1]?.hasPendingApprovals).toBe(true);
      set(tick);
      expect(read().map((thread) => thread.id)).toEqual([tick.id]);
      const navigation = () => registry.get(atoms.navigationThreadShellsAtom).map((row) => row.id);
      const child = {
        ...tick,
        lineage: {
          rootThreadId: idle.id,
          parentThreadId: idle.id,
          relationshipToParent: "subagent" as const,
        },
      };
      set(idle, child);
      expect(navigation()).toEqual([idle.id]);
      set(idle, tick);
      expect(navigation()).toEqual([idle.id, tick.id]);
      set({ ...idle, deletedAt: v2Now }, { ...tick, archivedAt: v2Now });
      expect(navigation()).toEqual([]);
    } finally {
      for (const unmount of release) unmount();
      registry.dispose();
    }
  });

  it("suppresses 100 streaming notifications while preserving metadata, first content and completion", () => {
    const environmentId = EnvironmentId.make("environment");
    const runId = RunId.make("run");
    const running = {
      ...v2ThreadShell,
      activeRunId: runId,
      latestRunId: runId,
      status: "running" as const,
    };
    const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
      ...v2ShellSnapshot,
      threads: [running],
    });
    const atoms = createEnvironmentThreadShellAtoms({
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
      snapshotAtom: () => snapshot,
    });
    const registry = AtomRegistry.make();
    const ref = { environmentId, threadId: running.id };
    let rawChanges = 0;
    let quietChanges = 0;
    const unsubRaw = registry.subscribe(atoms.threadShellAtom(ref), () => rawChanges++);
    const unsubQuiet = registry.subscribe(atoms.quietThreadShellAtom(ref), () => quietChanges++);
    const set = (thread: typeof running) => {
      registry.set(snapshot, { ...v2ShellSnapshot, threads: [thread] });
      registry.get(atoms.threadShellAtom(ref));
      registry.get(atoms.quietThreadShellAtom(ref));
    };
    try {
      set({ ...running, itemCount: 1, visibleItemCount: 1 });
      expect(quietChanges).toBe(1);
      const first = registry.get(atoms.quietThreadShellAtom(ref));
      for (let tick = 1; tick <= 100; tick++) {
        set({
          ...running,
          itemCount: tick + 1,
          visibleItemCount: tick + 1,
          updatedAt: DateTime.add(v2Now, { seconds: tick }),
        });
      }
      expect(rawChanges).toBe(101);
      expect(quietChanges).toBe(1);
      expect(registry.get(atoms.quietThreadShellAtom(ref))).toBe(first);
      set({ ...running, branch: "feature", itemCount: 101, visibleItemCount: 101 });
      expect(registry.get(atoms.quietThreadShellAtom(ref))?.branch).toBe("feature");
      expect(quietChanges).toBe(2);
      registry.set(snapshot, {
        ...v2ShellSnapshot,
        threads: [
          {
            ...running,
            status: "completed",
            activeRunId: null,
            itemCount: 101,
            visibleItemCount: 101,
          },
        ],
      });
      registry.get(atoms.quietThreadShellAtom(ref));
      expect(quietChanges).toBe(3);
      registry.set(snapshot, null);
      expect(registry.get(atoms.quietThreadShellAtom(ref))).toBeNull();
    } finally {
      unsubRaw();
      unsubQuiet();
      registry.dispose();
    }
  });
});

it("finds pending approvals in nested owned children, excluding independent forks", () => {
  const environmentId = EnvironmentId.make("environment");
  const parent = v2ThreadShell;
  const child = {
    ...parent,
    id: ThreadId.make("child"),
    lineage: {
      ...parent.lineage,
      parentThreadId: parent.id,
      relationshipToParent: "subagent" as const,
    },
  };
  const grandchild = {
    ...child,
    id: ThreadId.make("grandchild"),
    status: "running" as const,
    lineage: { ...child.lineage, parentThreadId: child.id },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("approval"),
      createdAt: v2Now,
      kind: "command" as const,
    },
  };
  const fork = {
    ...grandchild,
    id: ThreadId.make("fork"),
    lineage: {
      ...parent.lineage,
      parentThreadId: parent.id,
      relationshipToParent: "fork" as const,
    },
  };
  const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
    ...v2ShellSnapshot,
    threads: [parent, child, grandchild, fork],
  });
  const atoms = createEnvironmentThreadShellAtoms({
    catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    snapshotAtom: () => snapshot,
  });
  const registry = AtomRegistry.make();
  const atom = atoms.childThreadInputsAtom({ environmentId, threadId: parent.id });
  const badge = atoms.quietThreadShellAtom({ environmentId, threadId: parent.id });
  expect(registry.get(atom).map((thread) => thread.id)).toEqual([grandchild.id]);
  expect(registry.get(badge)?.pendingSubagentRequest).toBe("approval");
  registry.set(snapshot, {
    ...v2ShellSnapshot,
    threads: [parent, child, { ...grandchild, pendingRuntimeRequest: null }, fork],
  });
  expect(registry.get(atom)).toEqual([]);
  expect(registry.get(badge)?.pendingSubagentRequest).toBeNull();
  const sideChat = {
    ...fork,
    lineage: { ...fork.lineage, sideChat: true },
  };
  const question = {
    ...sideChat,
    id: ThreadId.make("question"),
    pendingRuntimeRequest: { ...sideChat.pendingRuntimeRequest, kind: "user_input" as const },
  };
  registry.set(snapshot, { ...v2ShellSnapshot, threads: [parent, sideChat, question] });
  expect(registry.get(badge)?.pendingSubagentRequest).toBe("approval");
  registry.set(snapshot, { ...v2ShellSnapshot, threads: [parent, question] });
  expect(registry.get(badge)?.pendingSubagentRequest).toBe("user_input");
  registry.set(snapshot, { ...v2ShellSnapshot, threads: [parent] });
  expect(registry.get(badge)?.pendingSubagentRequest).toBeNull();
  registry.dispose();
});

it("surfaces a background sign-in as pending input until the agent clears the mark", () => {
  const task = { taskId: "sign-in", kind: "command" as const, awaited: true as const };
  const requested = DateTime.formatIso(v2Now);
  const environment = EnvironmentId.make("local");
  const waiting = presentThreadShell(environment, {
    ...v2ThreadShell,
    pendingBackgroundTasks: [{ ...task, needsUserAction: true, needsUserActionAt: requested }],
  });
  expect(waiting.hasPendingUserInput).toBe(true);
  expect(waiting.pendingRuntimeRequestAt).toBe(requested);
  const running = presentThreadShell(environment, {
    ...v2ThreadShell,
    pendingBackgroundTasks: [task],
  });
  expect(running.hasPendingUserInput).toBe(false);
  expect(running.pendingRuntimeRequestAt).toBeNull();
});

it("keeps asynchronous questions across completion and lets the parent answer first", () => {
  const parent = {
    ...v2ThreadShell,
    latestRunRequestedAt: DateTime.subtract(v2Now, { seconds: 1 }),
  };
  const child = {
    ...v2ThreadShell,
    id: ThreadId.make("child"),
    status: "completed" as const,
    activityRunStatus: null,
    lineage: {
      ...parent.lineage,
      parentThreadId: parent.id,
      relationshipToParent: "subagent" as const,
    },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("input"),
      kind: "user_input" as const,
      createdAt: v2Now,
      blocking: false,
    },
  };
  const afterWake = { ...parent, status: "completed" as const, latestRunRequestedAt: v2Now };
  const stopped = { ...parent, status: "interrupted" as const, latestRunCompletedAt: v2Now };
  const live = { ...afterWake, activityRunStatus: "running" as const };
  const requests = (
    owner: OrchestrationV2ThreadShell,
    worker: OrchestrationV2ThreadShell = child,
  ) =>
    pendingSubagentRequestsByThread([owner, worker])
      .get(parent.id)
      ?.map(({ id }) => id) ?? [];
  expect(requests(parent)).toEqual([]);
  expect(requests(live)).toEqual([]);
  expect(requests({ ...afterWake, status: "queued" })).toEqual([]);
  expect(requests(afterWake)).toEqual(["input"]);
  expect(requests(stopped)).toEqual(["input"]);
  expect(
    requests(afterWake, {
      ...child,
      pendingRuntimeRequest: { ...child.pendingRuntimeRequest, blocking: true },
    }),
  ).toEqual([]);
  expect(requests(afterWake, { ...child, creationSource: "provider" })).toEqual([]);
  expect(requests(afterWake, { ...child, archivedAt: v2Now })).toEqual([]);
  expect(requests(afterWake, { ...child, deletedAt: v2Now })).toEqual([]);
});

it("prioritizes approvals and human-only steps even while a parent is working", () => {
  const parent = { ...v2ThreadShell, status: "running" as const };
  const child = (id: string): OrchestrationV2ThreadShell => ({
    ...parent,
    id: ThreadId.make(id),
    lineage: { ...parent.lineage, parentThreadId: parent.id, relationshipToParent: "subagent" },
  });
  const rows: OrchestrationV2ThreadShell[] = [
    parent,
    {
      ...child("question"),
      pendingRuntimeRequest: {
        kind: "user_input",
        createdAt: v2Now,
        id: RuntimeRequestId.make("question"),
      },
    },
    {
      ...child("secret"),
      pendingRuntimeRequest: {
        kind: "user_input",
        createdAt: v2Now,
        id: RuntimeRequestId.make("secret"),
        blocking: true,
        userOnly: true,
      },
    },
    {
      ...child("sign-in"),
      status: "completed",
      pendingBackgroundTasks: [{ kind: "command", taskId: "login", needsUserAction: true }],
    },
    {
      ...child("approval"),
      status: "completed",
      runningSubagentCount: 1,
      pendingRuntimeRequest: {
        kind: "command",
        createdAt: v2Now,
        id: RuntimeRequestId.make("approval"),
      },
    },
  ];
  expect(
    pendingSubagentRequestsByThread(rows)
      .get(parent.id)
      ?.map(({ id }) => id),
  ).toEqual(["approval", "secret", "login"]);
});

it("uses the foreground count when supplied and falls back to older task rosters", () => {
  const environment = EnvironmentId.make("local");
  const old = {
    ...v2ThreadShell,
    pendingBackgroundTasks: [{ taskId: "review", kind: "subagent" as const }],
  };
  expect(presentThreadShell(environment, old).runningSubagentCount).toBe(1);
  expect(
    presentThreadShell(environment, { ...old, runningSubagentCount: 0 }).runningSubagentCount,
  ).toBe(0);
  expect(
    presentThreadShell(environment, { ...v2ThreadShell, runningSubagentCount: 2 })
      .runningSubagentCount,
  ).toBe(2);
});

it("lets the captain answer a worker for up to 30 seconds, without hiding user-only requests", () => {
  const lead = {
    ...v2ThreadShell,
    captain: { promotedAt: DateTime.formatIso(v2Now) },
    status: "running" as const,
    activityRunStatus: "running" as const,
  };
  const request = {
    id: RuntimeRequestId.make("decide"),
    kind: "user_input" as const,
    createdAt: v2Now,
  };
  const worker = {
    ...v2ThreadShell,
    id: ThreadId.make("worker"),
    lineage: {
      ...lead.lineage,
      parentThreadId: lead.id,
      relationshipToParent: "subagent" as const,
    },
    pendingRuntimeRequest: request,
    activityRunStatus: null,
  };
  const start = DateTime.toEpochMillis(v2Now);
  const deadlines: number[] = [];
  expect(
    pendingSubagentRequestsByThread([lead, worker], start, (at) => deadlines.push(at)).get(lead.id),
  ).toBeUndefined();
  expect(deadlines).toEqual([start + 30_000]);
  expect(
    pendingSubagentRequestsByThread([lead, worker], start + 30_000).get(lead.id)?.[0]?.id,
  ).toBe(request.id);
  expect(
    pendingSubagentRequestsByThread(
      [lead, { ...worker, pendingRuntimeRequest: { ...request, userOnly: true } }],
      start,
    ).get(lead.id)?.[0]?.id,
  ).toBe(request.id);
  expect(
    pendingSubagentRequestsByThread(
      [
        { ...lead, activityRunStatus: null, status: "completed", latestRunCompletedAt: v2Now },
        worker,
      ],
      start,
    ).get(lead.id)?.[0]?.id,
  ).toBe(request.id);
});

it("shows a nested worker's question to its captain after the direct parent's grace period", () => {
  const captain = {
    ...v2ThreadShell,
    captain: { promotedAt: DateTime.formatIso(v2Now) },
    activityRunStatus: "running" as const,
  };
  const owner = {
    ...v2ThreadShell,
    id: ThreadId.make("owner"),
    activityRunStatus: "running" as const,
    lineage: {
      ...captain.lineage,
      parentThreadId: captain.id,
      relationshipToParent: "subagent" as const,
    },
  };
  const asking = {
    ...owner,
    id: ThreadId.make("nested"),
    lineage: { ...owner.lineage, parentThreadId: owner.id },
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("choice"),
      createdAt: v2Now,
      kind: "user_input" as const,
    },
  };
  const now = DateTime.toEpochMillis(v2Now);
  const deadlines: number[] = [];
  const threads = [captain, owner, asking];
  expect(pendingSubagentRequestsByThread(threads, now, (at) => deadlines.push(at)).size).toBe(0);
  expect(deadlines).toEqual([now + 30_000]);
  const visible = pendingSubagentRequestsByThread(threads, now + 30_000);
  expect(visible.get(captain.id)?.[0]?.threadId).toBe(asking.id);
  expect(visible.has(owner.id)).toBe(false);
  // If the immediate parent already had a chance, the captain's own turn doesn't delay the card.
  const done = {
    ...owner,
    activityRunStatus: null,
    status: "completed" as const,
    latestRunRequestedAt: v2Now,
  };
  expect(
    pendingSubagentRequestsByThread([captain, done, asking], now).get(captain.id)?.[0]?.threadId,
  ).toBe(asking.id);
  expect(
    pendingSubagentRequestsByThread(
      [
        captain,
        owner,
        {
          ...asking,
          activityRunStatus: null,
          pendingRuntimeRequest: { ...asking.pendingRuntimeRequest, blocking: false },
        },
      ],
      now + 30_000,
    ).get(captain.id)?.[0]?.threadId,
  ).toBe(asking.id);
});

it("lists the captain's direct workers and only nested work that is live or needs attention", () => {
  const captain = { ...v2ThreadShell, captain: { promotedAt: DateTime.formatIso(v2Now) } };
  const worker = (
    key: string,
    parentThreadId: ThreadId,
    status: OrchestrationV2ThreadShell["status"],
  ): OrchestrationV2ThreadShell => ({
    ...v2ThreadShell,
    id: ThreadId.make(key),
    creationSource: "mcp",
    status,
    lineage: { rootThreadId: captain.id, parentThreadId, relationshipToParent: "subagent" },
  });
  const own = worker("own", captain.id, "completed");
  const nested = { ...worker("native", own.id, "running"), creationSource: "provider" as const };
  const failed = worker("failed", own.id, "failed");
  const done = worker("old", own.id, "completed");
  const asking = {
    ...worker("asking", done.id, "idle"),
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("approval"),
      kind: "command" as const,
      createdAt: v2Now,
    },
  };
  const sideChat = {
    ...nested,
    id: ThreadId.make("chat"),
    lineage: { ...nested.lineage, sideChat: true as const },
  };
  const unrelated = worker("unrelated", sideChat.id, "running");
  const threads = [captain, own, failed, done, asking, sideChat, unrelated];
  const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
    ...v2ShellSnapshot,
    threads: [...threads, nested],
  });
  const atoms = createEnvironmentThreadShellAtoms({
    catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    snapshotAtom: () => snapshot,
  });
  const roster = atoms.captainWorkersAtom({
    environmentId: EnvironmentId.make("local"),
    threadId: captain.id,
  });
  const registry = AtomRegistry.make();
  const ids = () => registry.get(roster).map((t) => t.id);
  try {
    registry.mount(roster);
    expect(ids()).toEqual([own.id, failed.id, asking.id, nested.id]);
    registry.set(snapshot, {
      ...v2ShellSnapshot,
      threads: [...threads, { ...nested, status: "completed" }],
    });
    expect(ids()).toEqual([own.id, failed.id, asking.id]);
  } finally {
    registry.dispose();
  }
});

it("keeps the current card through a captain wake and puts a new approval last", () => {
  vi.useFakeTimers();
  vi.setSystemTime(DateTime.toEpochMillis(v2Now));
  const registry = AtomRegistry.make();
  try {
    const captain = {
      ...v2ThreadShell,
      captain: { promotedAt: DateTime.formatIso(v2Now) },
      status: "completed" as const,
      latestRunCompletedAt: v2Now,
      activityRunStatus: null,
    };
    const first = {
      ...v2ThreadShell,
      id: ThreadId.make("first-worker"),
      lineage: {
        ...captain.lineage,
        parentThreadId: captain.id,
        relationshipToParent: "subagent" as const,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("question"),
        kind: "user_input" as const,
        createdAt: v2Now,
      },
    };
    const second = {
      ...first,
      id: ThreadId.make("second-worker"),
      activityRunStatus: "running" as const,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("approval"),
        kind: "command" as const,
        createdAt: v2Now,
      },
    };
    const snapshot = Atom.make<OrchestrationV2ShellSnapshot | null>({
      ...v2ShellSnapshot,
      threads: [captain, first],
    });
    const atoms = createEnvironmentThreadShellAtoms({
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
      snapshotAtom: () => snapshot,
    });
    const ref = { environmentId: EnvironmentId.make("local"), threadId: captain.id };
    const cards = atoms.childThreadInputsAtom(ref);
    registry.mount(cards);
    const badge = atoms.quietThreadShellAtom(ref);
    const ids = () => registry.get(cards).map((t) => t.id);
    expect(ids()).toEqual([first.id]);
    const busy = { ...captain, status: "running" as const, activityRunStatus: "running" as const };
    registry.set(snapshot, { ...v2ShellSnapshot, threads: [busy, second, first] });
    expect(ids()).toEqual([first.id, second.id]);
    expect(registry.get(badge)?.pendingSubagentRequest).toBe("approval");
    const next = {
      ...first,
      pendingRuntimeRequest: { ...first.pendingRuntimeRequest, id: RuntimeRequestId.make("next") },
    };
    registry.set(snapshot, { ...v2ShellSnapshot, threads: [busy, second, next] });
    expect(ids()).toEqual([first.id, second.id]);
    vi.advanceTimersByTime(30_000);
    expect(ids()).toEqual([first.id, second.id]);

    // After the worker has no requests, a fresh one starts a new grace period.
    registry.set(snapshot, {
      ...v2ShellSnapshot,
      threads: [busy, second, { ...next, pendingRuntimeRequest: null }],
    });
    expect(ids()).toEqual([second.id]);
    const fresh = {
      ...next,
      pendingRuntimeRequest: {
        ...next.pendingRuntimeRequest,
        id: RuntimeRequestId.make("fresh"),
        createdAt: DateTime.add(v2Now, { seconds: 30 }),
      },
    };
    registry.set(snapshot, { ...v2ShellSnapshot, threads: [busy, second, fresh] });
    expect(ids()).toEqual([second.id]);
    vi.advanceTimersByTime(30_000);
    expect(ids()).toEqual([second.id, first.id]);
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
