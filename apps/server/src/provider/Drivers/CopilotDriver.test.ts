import { describe, it, assert } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { DateTime, Effect, Layer, Stream, Schema, Queue } from "effect";
import {
  ThreadId,
  EnvironmentId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  MessageId,
  NodeId,
  RunAttemptId,
  RunId,
  ProjectId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import { setMcpProviderSession, clearMcpProviderSession } from "../../mcp/McpProviderSession.ts";
import { listMcpRuntimeStatuses, reconnectMcpServer } from "../../mcp/ProviderMcpRuntime.ts";
import { ServerConfig } from "../../config.ts";
import { BackgroundPolicy } from "../../background/BackgroundPolicy.ts";
import * as Ports from "../../preview/PortScanner.ts";
import * as Settings from "../../serverSettings.ts";
import { ProviderAdapterV2Event } from "../../orchestration-v2/ProviderAdapter.ts";
import { CopilotDriver } from "./CopilotDriver.ts";
import {
  copilotCall,
  copilotInstanceEnvironment,
} from "../../orchestration-v2/Adapters/copilot/sdk.ts";
import { nativeRef } from "../../orchestration-v2/Adapters/copilot/projection.ts";
import { HostProcessEnvironment } from "@t3tools/shared/hostProcess";

const services = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "copilot-test-" }),
  Ports.layerTest,
  Settings.layerTest(),
  Layer.mock(BackgroundPolicy)({ shouldRunScopeWork: () => Effect.succeed(false) }),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
const binaryPath = new URL("../testFixtures/copilot.mjs", import.meta.url).pathname;
const instanceId = ProviderInstanceId.make("githubCopilot");
const threadId = ThreadId.make("copilot-test");
const modelSelection = { instanceId, model: "auto" };
const runtimePolicy = {
  runtimeMode: "auto",
  interactionMode: "default",
  cwd: process.cwd(),
} as const;
const openInput = {
  threadId,
  modelSelection,
  runtimePolicy,
  providerSessionId: ProviderSessionId.make("session"),
};
const create = (enabled = true, command = binaryPath, auth = true, catalog = "") =>
  CopilotDriver.create({
    instanceId,
    displayName: undefined,
    environment: [
      { sensitive: false, name: "FIXTURE_AUTH", value: auth ? "on" : "off" },
      { sensitive: false, name: "FIXTURE_CATALOG", value: catalog },
    ],
    enabled,
    config: { ...CopilotDriver.defaultConfig(), binaryPath: command, enabled },
  });
function makeAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: "Copilot test",
    providerInstanceId: instanceId,
    modelSelection: modelSelection,
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}
const decodeEvent = Schema.decodeUnknownSync(ProviderAdapterV2Event);
const decodeFixtureResult = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const setup = Effect.gen(function* () {
  const instance = yield* create();
  const adapter = instance.orchestrationAdapter!;
  const session = yield* adapter.openSession(openInput);
  const providerThread = yield* session.ensureThread(openInput);
  const queue = yield* Queue.unbounded<ProviderAdapterV2Event>();
  yield* session.events.pipe(
    Stream.runForEach((event) => Queue.offer(queue, event)),
    Effect.orDie,
    Effect.forkScoped,
  );
  const seen: ProviderAdapterV2Event[] = [];
  const until = Effect.fnUntraced(function* <T extends ProviderAdapterV2Event["type"]>(type: T) {
    while (true) {
      const event = yield* Queue.take(queue);
      decodeEvent(event);
      seen.push(event);
      if (event.type === type) return event as Extract<ProviderAdapterV2Event, { type: T }>;
    }
  });
  const message = (text: string) => ({
    messageId: MessageId.make(text),
    attachments: [],
    createdBy: "user" as const,
    creationSource: "web" as const,
    text,
  });
  const turn = {
    ...openInput,
    providerThread,
    runId: RunId.make("run"),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: RunAttemptId.make("attempt"),
    rootNodeId: NodeId.make("node"),
    appThread: makeAppThread({ threadId, providerThread, now: yield* DateTime.now }),
  };
  const start = (text: string) => session.startTurn({ ...turn, message: message(text) });
  return { instance, adapter, session, providerThread, turn, start, message, until, seen };
});
describe("Copilot driver", () => {
  it.live("still refuses to resume a parent with another writer", () =>
    Effect.gen(function* () {
      const { session, providerThread } = yield* setup;
      const error = yield* Effect.flip(
        session.resumeThread({
          providerThread: { ...providerThread, nativeThreadRef: nativeRef("busy-parent") },
        }),
      );
      assert.equal(error._tag, "ProviderAdapterResumeThreadError");
      assert.include(String(error.cause), "open in another GitHub Copilot client");
    }).pipe(Effect.provide(services)),
  );
  it.effect.each([
    ["sessions.readPersistedEvents", "Persisted event journal is unavailable for session gone"],
    ["sessions.fork", "Cannot fork session gone: no persisted or in-memory events found"],
  ] as const)("recognizes missing Copilot history in %s", ([operation, message]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        copilotCall(operation, () => Promise.reject(new Error(message))),
      );
      assert.equal(error.reason, "session_missing");
    }),
  );
  it.effect("keeps inherited GitHub credentials out of the CLI environment", () =>
    Effect.gen(function* () {
      const env = yield* copilotInstanceEnvironment([
        { sensitive: false, name: "COPILOT_HOME", value: "/isolated" },
      ]).pipe(
        Effect.provideService(HostProcessEnvironment, {
          GH_TOKEN: "a",
          GITHUB_TOKEN: "b",
          COPILOT_GITHUB_TOKEN: "c",
          HOME: "/home",
        }),
      );
      assert.deepEqual(env, { HOME: "/home", COPILOT_HOME: "/isolated" });
    }),
  );
  it.layer(services)((it) => {
    it.effect("supports Free's Auto-only catalog only when the default tier is enabled", () =>
      Effect.gen(function* () {
        const free = yield* create(true, binaryPath, true, "free");
        const snapshot = yield* free.snapshot.refresh;
        assert.equal(snapshot.status, "ready", snapshot.message);
        assert.deepEqual(
          snapshot.models.map((model) => model.slug),
          ["auto"],
        );
        assert.isTrue(snapshot.models[0]?.isDefault);
        const blocked = yield* create(true, binaryPath, true, "blocked");
        assert.equal((yield* blocked.snapshot.refresh).status, "error");
      }),
    );
    it.effect("fails closed when disabled and distinguishes missing CLI and signed out", () =>
      Effect.gen(function* () {
        const disabled = yield* create(false);
        assert.equal((yield* disabled.snapshot.refresh).status, "disabled");
        assert.isTrue(
          yield* Effect.isFailure(disabled.orchestrationAdapter!.openSession(openInput)),
        );
        const missing = yield* create(true, "/not-a-copilot-install/copilot");
        const status = yield* missing.snapshot.refresh;
        assert.isFalse(status.installed);
        assert.match(status.message ?? "", /not found/);
        const signedOut = yield* create(true, binaryPath, false);
        assert.equal((yield* signedOut.snapshot.refresh).auth.status, "unauthenticated");
      }),
    );
    it.effect(
      "uses the native SDK, filters managed models, streams tool calls, resumes and forks",
      () =>
        Effect.gen(function* () {
          const { instance, session, adapter, providerThread, start, until, seen } = yield* setup;
          const snapshot = yield* instance.snapshot.refresh;
          assert.equal(snapshot.status, "ready", snapshot.message);
          assert.deepEqual(
            snapshot.models.map((m) => m.slug),
            ["auto", "fixture"],
          );
          yield* start("hello");
          assert.equal((yield* until("turn.terminal")).status, "completed");
          assert.isTrue(
            seen.some(
              (e) =>
                e.type === "turn_item.updated" &&
                e.turnItem.type === "command_execution" &&
                e.turnItem.exitCode === 0,
            ),
          );
          assert.isTrue(seen.some((e) => e.type === "message.updated" && e.message.streaming));
          assert.isTrue(
            seen.some(
              (e) =>
                e.type === "message.updated" && e.message.text === "Hello from the local fixture",
            ),
          );
          const fork = yield* session.forkThread({
            sourceProviderThread: providerThread,
            targetThreadId: ThreadId.make("fork"),
          });
          assert.notEqual(fork.nativeThreadRef?.nativeId, providerThread.nativeThreadRef?.nativeId);
          yield* session.unloadThread!({ providerThread });
          const next = yield* adapter.openSession({
            ...openInput,
            providerSessionId: ProviderSessionId.make("session-2"),
          });
          assert.equal((yield* next.resumeThread({ providerThread })).id, providerThread.id);
        }),
    );
    it.effect("forks an open parent at the head or before the next root message across pages", () =>
      Effect.gen(function* () {
        const { adapter, providerThread, start, until } = yield* setup;
        yield* start("hello");
        const { providerTurn: keep } = yield* until("provider_turn.updated");
        yield* until("turn.terminal");
        const targetThreadId = ThreadId.make("fork");
        const child = yield* adapter.openSession({
          ...openInput,
          threadId: targetThreadId,
          providerSessionId: ProviderSessionId.make("child-session"),
        });
        const sourceProviderThread = {
          ...providerThread,
          nativeThreadRef: nativeRef("busy-parent"),
        };
        const later = {
          ...keep,
          id: ProviderTurnId.make("later"),
          ordinal: keep.ordinal + 1,
          nativeTurnRef: nativeRef("later"),
        };
        const fork = {
          sourceProviderThread,
          targetThreadId,
          providerTurnId: keep.id,
          sourceProviderTurns: [keep, later],
        };
        const head = yield* child.forkThread({ ...fork, providerTurnId: later.id });
        assert.equal(head.nativeThreadRef?.nativeId, "fork-busy-parent-head");
        const earlier = yield* child.forkThread(fork);
        assert.equal(earlier.nativeThreadRef?.nativeId, "fork-busy-parent-next-root");
        assert.equal(earlier.forkedFrom?.providerTurnId, keep.id);
        assert.isTrue(
          yield* Effect.isFailure(
            child.forkThread({
              ...fork,
              sourceProviderThread: {
                ...providerThread,
                nativeThreadRef: nativeRef("expired-parent"),
              },
            }),
          ),
        );
        assert.isTrue(
          yield* Effect.isFailure(
            child.forkThread({
              ...fork,
              sourceProviderTurns: [keep, { ...later, nativeTurnRef: nativeRef("missing") }],
            }),
          ),
        );
      }),
    );
    it.effect("generates a structured title in a separate SDK session", () =>
      Effect.gen(function* () {
        const instance = yield* create();
        const result = yield* instance.textGeneration.generateThreadTitle({
          cwd: process.cwd(),
          message: "Translate greeting.txt",
          modelSelection,
        });
        assert.equal(result.title, "Translate the greeting");
      }),
    );
    it.effect("passes delegated PR instructions and supported background waits to the SDK", () =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => clearMcpProviderSession(threadId)));
        setMcpProviderSession({
          threadId,
          providerSessionId: "mcp-worker-session",
          providerInstanceId: instanceId,
          environmentId: EnvironmentId.make("local"),
          endpoint: "http://localhost:4321/mcp",
          authorizationHeader: "Bearer scoped",
          browserToolsAvailable: false,
          githubEnabled: true,
          subagent: true,
          capabilities: new Set(["background-wait"]),
        });
        const { start, until, seen } = yield* setup;
        yield* start("instructions");
        yield* until("turn.terminal");
        const instructions =
          seen
            .flatMap((event) => (event.type === "message.updated" ? [event.message.text] : []))
            .at(-1) ?? "";
        assert.include(instructions, "PR <full URL>");
        assert.include(instructions, "t3_background_wait");
        assert.notInclude(instructions, "watch_pull_request");
        assert.notInclude(instructions, "preview_status");
        assert.notInclude(instructions, "Bearer scoped");
      }),
    );
    it.effect("refreshes Copilot trust and role guidance when resuming an idle conversation", () =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => clearMcpProviderSession(threadId)));
        const { session, turn, message, until, seen } = yield* setup;
        const inputs = [
          { method: "session.create", mode: "full-access", subagent: false, captain: false },
          { method: "session.resume", mode: "auto", subagent: true, captain: false },
          { method: "session.resume", mode: "full-access", subagent: false, captain: true },
          { method: "session.resume", mode: "auto", subagent: false, captain: true },
          { method: "session.resume", mode: "auto", subagent: false, captain: false },
        ] as const;
        for (const [index, { method, mode, subagent, captain }] of inputs.entries()) {
          const ordinal = index + 1;
          setMcpProviderSession({
            threadId,
            providerSessionId: `mcp-${ordinal}`,
            providerInstanceId: instanceId,
            environmentId: EnvironmentId.make("local"),
            endpoint: "http://localhost:4321/mcp",
            authorizationHeader: `Bearer scoped-${ordinal}`,
            browserToolsAvailable: false,
            githubEnabled: true,
            subagent,
            capabilities: new Set(captain ? ["captain"] : []),
          });
          yield* session.startTurn({
            ...turn,
            runId: RunId.make(`run-${ordinal}`),
            attemptId: RunAttemptId.make(`attempt-${ordinal}`),
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            runtimePolicy: { ...turn.runtimePolicy, runtimeMode: mode },
            message: { ...message("trust"), messageId: MessageId.make(`trust-${ordinal}`) },
          });
          assert.equal((yield* until("turn.terminal")).status, "completed");
          const output = seen
            .flatMap((event) => (event.type === "message.updated" ? [event.message.text] : []))
            .at(-1);
          const trusted = !captain && mode === "full-access";
          assert.deepEqual(yield* decodeFixtureResult(output), {
            method,
            workspace: trusted ? "session" : null,
            hooks: trusted,
            lsp: trusted,
            discovery: !captain,
            skills: !captain,
            tools: captain ? ["mcp:*"] : null,
            ownsPrWait: !subagent && !captain,
          });
        }
      }),
    );
    it.effect("routes HTTP tools through this thread's Test Rig MCP credential", () =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => clearMcpProviderSession(threadId)));
        setMcpProviderSession({
          threadId,
          providerSessionId: "mcp-session",
          providerInstanceId: instanceId,
          environmentId: EnvironmentId.make("local"),
          endpoint: "http://localhost:4321/mcp",
          authorizationHeader: "Bearer scoped",
          browserToolsAvailable: false,
          appMcpServers: [
            {
              name: "docs",
              transport: {
                type: "http",
                url: "https://example.invalid/private",
                headers: [{ name: "Token", value: "upstream-secret", sensitive: true }],
              },
            },
          ],
        });
        const { session, providerThread, start, until, seen } = yield* setup;
        yield* start("mcp");
        yield* until("turn.terminal");
        const outputs = seen.flatMap((e) => (e.type === "message.updated" ? [e.message.text] : []));
        const output = outputs.at(-1) ?? "";
        assert.include(output, "test_rig");
        assert.include(output, "http://localhost:4321/mcp/app/docs");
        assert.include(output, "Bearer scoped");
        assert.notInclude(output, "upstream-secret");
        assert.notInclude(output, "example.invalid");
        assert.include(output, '"timeout":3900000');
        const statuses = yield* listMcpRuntimeStatuses({ serverName: "docs" });
        assert.equal(statuses[0]?.state, "connected");
        assert.equal(statuses[0]?.provider, "githubCopilot");
        yield* reconnectMcpServer({ threadId, serverName: "docs" });
        yield* session.unloadThread!({ providerThread });
        assert.deepEqual(yield* listMcpRuntimeStatuses({ serverName: "docs" }), []);
      }),
    );
    it.effect(
      "tracks and cancels a native background shell and marks only this thread's task awaited",
      () =>
        Effect.gen(function* () {
          const { session, providerThread, start, until, seen } = yield* setup;
          yield* start("background");
          yield* until("turn.terminal");
          if (
            !seen.some(
              (e) =>
                e.type === "provider_thread.updated" &&
                e.providerThread.pendingBackgroundTasks?.length,
            )
          )
            while (
              !(yield* until("provider_thread.updated")).providerThread.pendingBackgroundTasks
                ?.length
            )
              continue;
          assert.isTrue(yield* session.hasPendingBackgroundWorkForThread!(providerThread));
          const result = yield* session.awaitBackgroundTasks!({
            providerThread,
            taskIds: ["unknown", "shell-1"],
            awaited: true,
            needsUserAction: true,
          });
          assert.deepEqual(result.matched, ["shell-1"]);
          const task = (yield* until("provider_thread.updated")).providerThread
            .pendingBackgroundTasks?.[0];
          assert.isTrue(task?.awaited);
          assert.isTrue(task?.needsUserAction);
          yield* session.stopTask!({ providerThread, taskId: "shell-1" });
          assert.deepEqual(
            (yield* until("provider_thread.updated")).providerThread.pendingBackgroundTasks,
            [],
          );
          assert.isFalse(yield* session.hasPendingBackgroundWorkForThread!(providerThread));
        }),
    );
    it.effect.each(["ask", "edit", "launch"])("answers a live %s request", (text) =>
      Effect.gen(function* () {
        const { session, start, until, seen } = yield* setup;
        yield* start(text);
        const { runtimeRequest } = yield* until("runtime_request.updated");
        assert.equal(runtimeRequest.status, "pending");
        yield* session.respondToRuntimeRequest({
          requestId: runtimeRequest.id,
          ...(text === "ask" ? { answers: { answer: "Blue" } } : { decision: "decline" as const }),
        });
        assert.equal((yield* until("turn.terminal")).status, "completed");
        assert.isTrue(
          seen.some(
            (e) =>
              e.type === "message.updated" &&
              e.message.text.includes(text === "ask" ? "Blue" : "reject"),
          ),
        );
      }),
    );
    it.effect("publishes the final shell roster to the session after Stop ends run ingestion", () =>
      Effect.gen(function* () {
        const { session, turn, start, until } = yield* setup;
        yield* start("background-hold");
        const { providerTurn } = yield* until("provider_turn.updated");
        while (
          !(yield* until("provider_thread.updated")).providerThread.pendingBackgroundTasks?.length
        )
          continue;
        yield* session.interruptTurn({
          ...turn,
          providerTurnId: providerTurn.id,
          requestRuntimeRestart: true,
        });
        assert.equal((yield* until("turn.terminal")).status, "interrupted");
        const cleared = yield* until("provider_thread.updated");
        assert.isTrue(cleared.sessionScoped);
        assert.deepEqual(cleared.providerThread.pendingBackgroundTasks, []);
      }),
    );
    it.effect.each(["steer", "stop"])("handles %s during a running turn", (action) =>
      Effect.gen(function* () {
        const { session, turn, message, start, until, seen } = yield* setup;
        yield* start("hold");
        const { providerTurn } = yield* until("provider_turn.updated");
        const input = { ...turn, providerTurnId: providerTurn.id };
        if (action === "steer")
          yield* session.steerTurn({ ...input, message: message("continue") });
        else yield* session.interruptTurn({ ...input, requestRuntimeRestart: true });
        assert.equal(
          (yield* until("turn.terminal")).status,
          action === "steer" ? "completed" : "interrupted",
        );
        if (action === "steer")
          assert.isTrue(seen.some((e) => e.type === "steer.updated" && e.status === "read"));
      }),
    );
  });
});
