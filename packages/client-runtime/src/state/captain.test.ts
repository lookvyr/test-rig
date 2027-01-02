import { Atom, AtomRegistry } from "effect/reactivity";
import type { PendingThreadRequests, ThreadPendingUserInput } from "./threadRequests.ts";
import {
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  captainCountsText,
  composerQuestions,
  createCaptainRequestAtoms,
  pickCaptainRequest,
  captainMenuState,
  captainsFor,
  groupThreadsForNewCaptain,
  selectCaptainConversation,
  captainStatus,
} from "./captain.ts";
import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { presentThreadShell } from "./models.ts";

const environment = EnvironmentId.make("local");
const lead = presentThreadShell(environment, {
  ...v2ThreadShell,
  captain: { promotedAt: DateTime.formatIso(v2Now) },
});
const group = { id: "release", name: "Release" };
const worker = {
  ...presentThreadShell(environment, { ...v2ThreadShell, id: ThreadId.make("worker") }),
  group,
};

it("only moves regular threads on the same machine, retaining demotion when Labs is off", () => {
  const remote = { ...worker, environmentId: EnvironmentId.make("other") };
  expect(captainMenuState(lead, false)).toBe(true);
  expect(captainMenuState(worker, false)).toBeUndefined();
  expect(captainMenuState(worker, true)).toBe(false);
  expect(captainsFor([lead, worker], [lead])).toEqual([lead]);
  expect(captainsFor([remote, worker], [lead])).toEqual([]);
  expect(captainsFor([{ ...worker, archivedAt: "2027-01-02" }], [lead])).toEqual([]);
  expect(
    groupThreadsForNewCaptain(
      { ...lead, group },
      [worker, remote, { ...worker, settledOverride: "settled" as const }],
      DateTime.formatIso(v2Now),
    ),
  ).toEqual([worker]);
});

it("keeps pre-promotion history, explicit replies and user messages, excluding worker reports and private activity", () => {
  const row = (fields: object) =>
    ({
      item: { updatedAt: v2Now, status: "completed", ...fields },
    }) as OrchestrationV2ProjectedTurnItem;
  const old = row({
    type: "assistant_message",
    updatedAt: DateTime.subtract(v2Now, { seconds: 1 }),
  });
  const user = row({
    type: "user_message",
    createdBy: "user",
    text: "What shipped?",
    attachments: [],
  });
  const report = row({ type: "user_message", createdBy: "agent", text: "Worker reported" });
  const hidden = row({ type: "assistant_message" });
  const reply = row({
    type: "dynamic_tool",
    toolName: "mcp__test_rig__message_user",
    output: { sentMessage: "Shipped" },
  });
  const handoff = {
    type: "handoff",
    fromProviderInstanceIds: ["codex"],
    fromModelSelections: [{ model: "gpt-6" }],
    toProviderInstanceId: "codex",
    toModel: "gpt-6",
  };
  const recovered = row(handoff);
  const changedModel = row({ ...handoff, toModel: "gpt-6.3-astra" });
  const changedProvider = row({ ...handoff, toProviderInstanceId: "other" });
  const rows = [old, user, report, hidden, recovered, changedModel, changedProvider, reply];
  const shown = selectCaptainConversation(rows, lead.captain);
  expect(shown).toEqual([old, user, changedModel, changedProvider, reply]);
  expect(selectCaptainConversation(rows, lead.captain)).toBe(shown);
  expect(selectCaptainConversation(rows, null)).toBe(rows);
  const idle = {
    rows,
    shown,
    working: false,
    sending: false,
    counts: { working: 0, asks: false, needsYou: 0 },
  };
  const active = { ...idle, working: true };
  const delegate = row({ type: "dynamic_tool", toolName: "mcp__test_rig__delegate_task" });
  expect(captainStatus(active)).toEqual({ kind: "working", label: "Working", step: null });
  expect(captainStatus({ ...active, rows: [...rows, delegate] })).toEqual({
    kind: "working",
    label: "Starting a thread",
    step: "Starting a thread",
  });
  expect(captainStatus({ ...active, sending: true, rows: [...rows, delegate] })).toEqual({
    kind: "working",
    label: null,
    step: null,
  });
  expect(captainStatus(idle)).toBeNull();
  expect(captainStatus({ ...idle, shown: [user] })).toEqual({ kind: "unanswered" });
});

it("labels the working count in the chat and sidebar", () => {
  expect(captainCountsText({ asks: false, needsYou: 0, working: 1 })).toBe("1 thread working");
  expect(captainCountsText({ asks: true, needsYou: 0, working: 2 })).toBe(
    "Needs your answer · 2 threads working",
  );
  expect(captainCountsText({ asks: false, needsYou: 2, working: 1 })).toBe(
    "2 threads need you · 1 working",
  );
});

it("keeps the chosen request and fold through newer questions, approvals and detail reloads", () => {
  const registry = AtomRegistry.make();
  const ref = { environmentId: environment, threadId: lead.id };
  const question = (id: string): ThreadPendingUserInput => ({
    isBlocking: false,
    requestId: RuntimeRequestId.make(id),
    createdAt: DateTime.formatIso(v2Now),
    questions: [],
    responseCapability: "live",
    dismissible: true,
  });
  const direct = question("codex");
  const message = { ...question("ask"), responseMode: "message" as const };
  expect(composerQuestions([direct, message])).toEqual([direct]);
  const first = question("first");
  const second = question("second");
  const own = Atom.make<PendingThreadRequests | null>({
    approvals: [],
    userInputs: [direct, message],
  });
  const child = Atom.make<PendingThreadRequests | null>({ approvals: [], userInputs: [first] });
  const children = Atom.make([worker]);
  const captain = Atom.make(lead);
  const rows = Atom.make<readonly OrchestrationV2ProjectedTurnItem[]>([]);
  const atoms = createCaptainRequestAtoms({
    childThreadInputsAtom: () => children,
    threadShellAtom: () => captain,
    visibleTurnItemsAtom: () => rows,
    pendingRequestsAtom: ({ threadId }) => (threadId === lead.id ? own : child),
  });
  const cards = atoms.captainRequestsAtom(ref);
  const shown = atoms.shownCaptainRequestAtom(ref);
  try {
    registry.mount(shown);
    const original = registry.get(cards);
    expect(original.map(({ thread }) => thread.id)).toEqual([lead.id, worker.id]);
    const current = original[1]!;
    pickCaptainRequest(registry, ref, current.key, true);
    expect(registry.get(shown)).toEqual({ index: 1, request: current, folded: true });
    registry.set(child, null);
    expect(registry.get(cards)).toBe(original);
    const approval = {
      requestId: RuntimeRequestId.make("approve"),
      requestKind: "command" as const,
      createdAt: first.createdAt,
      responseCapability: "live" as const,
    };
    registry.set(child, { approvals: [approval], userInputs: [second, first] });
    expect(registry.get(cards).map((r) => r.kind)).toEqual([
      "question",
      "question",
      "approval",
      "question",
    ]);
    registry.set(own, { approvals: [], userInputs: [direct] });
    expect(registry.get(shown)).toEqual({ index: 0, request: current, folded: true });
    registry.set(child, { approvals: [approval], userInputs: [second] });
    expect(registry.get(shown)).toMatchObject({
      index: 0,
      request: { kind: "approval" },
      folded: false,
    });
    registry.set(children, []);
    expect(registry.get(shown).request).toBeUndefined();
  } finally {
    registry.dispose();
  }
});
