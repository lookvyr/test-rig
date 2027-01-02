import { RunId, EnvironmentId, ThreadId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { v2ThreadShell } from "../test/threadFixtures";
import { eligibleForGroupAction, groupRoster, groupShelf, membershipMenu } from "./Sidebar.groups";
import type { ThreadActionState } from "./threadActionMenu.logic";

const local = EnvironmentId.make("local");
const group = { id: "launch", name: "Launch checklist" };
const thread = (id: string) =>
  presentThreadShell(local, {
    ...v2ThreadShell,
    id: ThreadId.make(id),
    projectId: ProjectId.make("p-" + id),
    group,
  });
const one = thread("one");
const two = thread("two");
const three = thread("three");
const other = { ...two, environmentId: EnvironmentId.make("other") };
const ungrouped = { ...thread("solo"), group: null };

describe("manual groups", () => {
  it("keeps original rows when disabled and groups only local members across projects", () => {
    const all = [one, ungrouped, two, other, three];
    expect(groupShelf(all, null, new Set([group.id]))).toBe(all);
    expect(groupShelf(all, local, new Set())).toEqual([
      { heading: group, members: [one, two, three], collapsed: false, attention: 0 },
      one,
      two,
      three,
      ungrouped,
      other,
    ]);
    expect(groupShelf(all, local, new Set([group.id]))).toEqual([
      { heading: group, members: [one, two, three], collapsed: true, attention: 0 },
      ungrouped,
      other,
    ]);
  });
  it("keeps approvals, questions and actionable plans visible inside a collapsed group", () => {
    const approval = { ...one, hasPendingApprovals: true };
    const question = { ...two, pendingSubagentRequest: "user_input" as const };
    const plan = {
      ...three,
      interactionMode: "plan" as const,
      hasActionableProposedPlan: true,
      latestRun: {
        runId: RunId.make("plan-run"),
        status: "completed" as const,
        requestedAt: null,
        startedAt: null,
        completedAt: three.createdAt,
        assistantMessageId: null,
      },
    };
    expect(
      groupShelf([approval, question, plan, thread("quiet")], local, new Set([group.id])),
    ).toEqual([
      {
        heading: group,
        members: [approval, question, plan, thread("quiet")],
        collapsed: true,
        attention: 3,
      },
      approval,
      question,
      plan,
    ]);
  });
  it("does not collect archived, side, subagent or other-server threads", () => {
    const side = { ...two, sideOfThreadId: one.id };
    const sideChat = { ...two, lineage: { ...two.lineage, sideChat: true } };
    const child = {
      ...two,
      lineage: {
        ...two.lineage,
        relationshipToParent: "subagent" as const,
        parentThreadId: one.id,
      },
    };
    const archive = { ...two, archivedAt: one.createdAt };
    expect(groupRoster([one, side, sideChat, child, archive, other], local).get(group.id)).toEqual([
      one,
    ]);
  });
  it("offers one destination per group, with a checked location and a way to remove a member", () => {
    const roster = groupRoster([one, ungrouped, two], local);
    const menu = membershipMenu([one, two], roster);
    expect(menu.children?.map((i) => i.id)).toEqual([
      "group:new",
      "group:move:launch",
      "group:remove",
    ]);
    expect(menu.children?.[1]).toMatchObject({ checked: true, disabled: true });
    expect(membershipMenu([one, ungrouped], roster).children?.[1]?.disabled).toBe(false);
    expect(membershipMenu([ungrouped], roster).children?.some((i) => i.id === "group:remove")).toBe(
      false,
    );
  });
  it("excludes parked and read-only members from actions that would promote them", () => {
    const state: ThreadActionState = {
      canOperate: true,
      isPinned: false,
      isSettled: false,
      canSettleNow: true,
      isSnoozed: false,
      canSnoozeNow: true,
      isRegeneratingTitle: false,
      canToggleRead: true,
      isUnread: false,
      supports: {
        settlement: true,
        autoSettleOptOut: true,
        snooze: true,
        pinning: true,
        titleRegeneration: true,
        github: false,
      },
    };
    for (const action of ["pin", "settle", "snooze"] as const) {
      expect(eligibleForGroupAction(action, state)).toBe(true);
      expect(eligibleForGroupAction(action, { ...state, isSnoozed: true })).toBe(false);
      expect(eligibleForGroupAction(action, { ...state, isSettled: true })).toBe(false);
      expect(eligibleForGroupAction(action, { ...state, canOperate: false })).toBe(false);
    }
    expect(eligibleForGroupAction("snooze", { ...state, canSnoozeNow: false })).toBe(false);
    expect(eligibleForGroupAction("unpin", { ...state, isPinned: true })).toBe(true);
    expect(eligibleForGroupAction("wake", { ...state, isSnoozed: true })).toBe(true);
    expect(eligibleForGroupAction("unsettle", { ...state, isSettled: true })).toBe(true);
  });
});
