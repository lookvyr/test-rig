import {
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  canRunIdleThreadCommand,
  getUserQueuedThreadRuns,
  canSendThreadFollowUp,
  deriveThreadQueueWorkflowState,
  resolveLatestForkTarget,
} from "./threadWorkflows.ts";

// Only steering-relevant fields vary in these projection fixtures.
function runningProjection(): OrchestrationV2ThreadProjection {
  const providerThreadId = ProviderThreadId.make("active-thread");
  const providerSessionId = ProviderSessionId.make("active-session");
  const rootNodeId = NodeId.make("root");
  const activeAttemptId = RunAttemptId.make("attempt");
  return {
    ...v2Projection,
    runs: [
      {
        id: RunId.make("run"),
        status: "running",
        providerThreadId,
        rootNodeId,
        activeAttemptId,
        userMessageId: MessageId.make("message"),
      },
    ],
    providerThreads: [{ id: providerThreadId, providerSessionId }],
    providerSessions: [
      {
        id: providerSessionId,
        status: "running",
        capabilities: {
          turns: { supportsActiveSteering: true, supportsSteeringByInterruptRestart: true },
        },
      },
    ],
    providerTurns: [
      { providerThreadId, nodeId: rootNodeId, runAttemptId: activeAttemptId, status: "running" },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("interactive thread follow-up readiness", () => {
  it("allows unknown and idle projections", () => {
    expect(canSendThreadFollowUp(null)).toBe(true);
    expect(canSendThreadFollowUp(undefined)).toBe(true);
    expect(canSendThreadFollowUp(v2Projection)).toBe(true);
    const p = runningProjection();
    expect(canSendThreadFollowUp({ ...p, runs: [{ ...p.runs[0]!, status: "queued" }] })).toBe(true);
  });
  it("lets a captain accept a message before the provider is ready", () => {
    const p = runningProjection();
    expect(
      canSendThreadFollowUp({
        ...p,
        thread: { ...p.thread, captain: { promotedAt: "2027-01-01T00:00:00Z" } },
        runs: [{ ...p.runs[0]!, status: "starting" }],
      }),
    ).toBe(true);
  });
  it("keeps worker reports and runs awaiting attribution out of a captain’s editable queue", () => {
    const p = runningProjection();
    const runs = ["user", "worker", "missing"].map((id, ordinal) => ({
      ...p.runs[0]!,
      ordinal,
      id: RunId.make(id),
      userMessageId: MessageId.make(id),
      status: "queued" as const,
    }));
    const messages = [
      { ...v2Projection.messages[0]!, id: runs[0]!.userMessageId, createdBy: "user" as const },
      { ...v2Projection.messages[0]!, id: runs[1]!.userMessageId, createdBy: "agent" as const },
    ];
    const projection = {
      ...p,
      thread: { ...p.thread, captain: { promotedAt: "2027-01-01T00:00:00Z" } },
      runs,
      messages,
    };
    expect(getUserQueuedThreadRuns(projection)).toEqual([runs[0]]);
    expect(deriveThreadQueueWorkflowState(projection).queuedRuns.map((r) => r.run.id)).toEqual([
      "user",
    ]);
    expect(getUserQueuedThreadRuns({ ...projection, thread: p.thread })).toHaveLength(3);
  });
  it("allows native steering on the active root turn", () => {
    expect(canSendThreadFollowUp(runningProjection())).toBe(true);
  });
  it.each(["preparing", "starting", "waiting"] as const)("blocks an active %s run", (status) => {
    const p = runningProjection();
    expect(canSendThreadFollowUp({ ...p, runs: [{ ...p.runs[0]!, status }] })).toBe(false);
  });
  it("does not treat interrupt/restart as native steering", () => {
    const p = runningProjection();
    const session = p.providerSessions[0]!;
    expect(
      canSendThreadFollowUp({
        ...p,
        providerSessions: [
          {
            ...session,
            capabilities: {
              ...session.capabilities,
              turns: { ...session.capabilities.turns, supportsActiveSteering: false },
            },
          },
        ],
      }),
    ).toBe(false);
  });
  it.each(["starting", "stopped", "error"] as const)(
    "blocks an unavailable %s session",
    (status) => {
      const p = runningProjection();
      expect(
        canSendThreadFollowUp({ ...p, providerSessions: [{ ...p.providerSessions[0]!, status }] }),
      ).toBe(false);
    },
  );
  it("requires the active run's exact session", () => {
    const p = runningProjection();
    expect(canSendThreadFollowUp({ ...p, providerThreads: [] })).toBe(false);
    expect(
      canSendThreadFollowUp({
        ...p,
        providerThreads: [{ ...p.providerThreads[0]!, providerSessionId: null }],
      }),
    ).toBe(false);
    expect(
      canSendThreadFollowUp({
        ...p,
        providerSessions: [{ ...p.providerSessions[0]!, id: ProviderSessionId.make("unrelated") }],
      }),
    ).toBe(false);
  });
  it("requires a running provider turn on the active root and attempt", () => {
    const p = runningProjection();
    const turn = p.providerTurns[0]!;
    expect(canSendThreadFollowUp({ ...p, providerTurns: [] })).toBe(false);
    for (const replacement of [
      { ...turn, status: "completed" as const },
      { ...turn, runAttemptId: RunAttemptId.make("previous") },
      { ...turn, nodeId: NodeId.make("subagent") },
      { ...turn, providerThreadId: ProviderThreadId.make("other") },
    ])
      expect(canSendThreadFollowUp({ ...p, providerTurns: [replacement] })).toBe(false);
    expect(canSendThreadFollowUp({ ...p, runs: [{ ...p.runs[0]!, activeAttemptId: null }] })).toBe(
      false,
    );
    expect(canSendThreadFollowUp({ ...p, runs: [{ ...p.runs[0]!, rootNodeId: null }] })).toBe(
      false,
    );
  });
  it("blocks steering into a sign-out", () => {
    const p = runningProjection();
    const withSignOut = {
      ...p,
      messages: [
        { id: p.runs[0]!.userMessageId, role: "user", text: "  /LOGOUT  ", attachments: [] },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(canSendThreadFollowUp(withSignOut)).toBe(false);
    expect(canSendThreadFollowUp({ ...withSignOut, runs: [] })).toBe(true);
  });
  it("sends past a running compaction, even when the provider cannot steer", () => {
    const p = runningProjection();
    const session = p.providerSessions[0]!;
    const compacting = {
      ...p,
      messages: [{ id: p.runs[0]!.userMessageId, role: "user", text: "/compact", attachments: [] }],
      providerSessions: [
        {
          ...session,
          capabilities: {
            ...session.capabilities,
            turns: { ...session.capabilities.turns, supportsActiveSteering: false },
          },
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    expect(canSendThreadFollowUp(compacting)).toBe(true);
    const state = deriveThreadQueueWorkflowState(compacting);
    expect(state.canPromoteToSteer).toBe(true);
    expect(state.promoteSkipsCompaction).toBe(true);
  });
});

describe("idle composer commands", () => {
  const source = runningProjection();
  const run = { ...source.runs[0]!, status: "completed" as const };
  const response = (runId: string, threadId = source.thread.id) =>
    ({
      sourceThreadId: threadId,
      item: {
        type: "assistant_message",
        status: "completed",
        runId: RunId.make(runId),
        providerThreadId: run.providerThreadId,
      },
    }) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"][number];
  const idle = {
    ...source,
    runs: [run],
    providerSessions: [],
    visibleTurnItems: [response(run.id)],
  };
  it.each(["preparing", "starting", "running", "waiting", "queued"] as const)(
    "keeps commands hidden while a %s run exists",
    (status) => {
      const projection = { ...idle, runs: [run, { ...run, status, id: RunId.make("active") }] };
      expect(canRunIdleThreadCommand(projection)).toBe(false);
      expect(resolveLatestForkTarget(projection)).toBeNull();
    },
  );
  it("rejects absent, incomplete and failed replies", () => {
    expect(resolveLatestForkTarget(null)).toBeNull();
    expect(resolveLatestForkTarget(v2Projection)).toBeNull();
    expect(resolveLatestForkTarget({ ...idle, runs: [{ ...run, status: "failed" }] })).toBeNull();
    const projected = response(run.id);
    expect(
      resolveLatestForkTarget({
        ...idle,
        visibleTurnItems: [{ ...projected, item: { ...projected.item, status: "running" } }],
      }),
    ).toBeNull();
  });
  it("resolves the latest completed reply including its original source", () => {
    const inherited = response("previous", ThreadId.make("original"));
    const projection = {
      ...idle,
      runs: [...idle.runs, { ...run, id: RunId.make("failed"), status: "failed" as const }],
      visibleTurnItems: [inherited, ...idle.visibleTurnItems, response("failed")],
    };
    expect(resolveLatestForkTarget(projection)).toEqual({
      sourceThreadId: source.thread.id,
      runId: run.id,
    });
    expect(resolveLatestForkTarget({ ...idle, visibleTurnItems: [inherited] })).toEqual({
      sourceThreadId: "original",
      runId: "previous",
    });
  });
  it.each(["native", "portable", "neither"])("honors %s fork capability", (support) => {
    const session = source.providerSessions[0]!;
    const projection = {
      ...idle,
      providerSessions: [
        {
          ...session,
          capabilities: {
            ...session.capabilities,
            threads: {
              ...session.capabilities.threads,
              canForkThread: support === "native",
              canForkFromTurn: support === "native",
            },
            identity: { ...session.capabilities.identity, nativeThreadIds: "strong" as const },
            context: {
              ...session.capabilities.context,
              supportsFullThreadHandoff: support === "portable",
            },
          },
        },
      ],
    };
    expect(resolveLatestForkTarget(projection) !== null).toBe(support !== "neither");
  });
});
