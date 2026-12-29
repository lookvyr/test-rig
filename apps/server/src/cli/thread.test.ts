import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type OrchestrationV2Run,
  type ServerProvider,
} from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Command } from "effect/cli";

import {
  v2Now,
  v2Project,
  v2Projection,
  v2ThreadId,
  v2ThreadShell,
} from "../orchestration-v2/testkit/fixtures.ts";
import {
  cliAnswer,
  modelFromFlags,
  projectAt,
  resolveThreadModel,
  threadCommand,
  threadOutcome,
} from "./thread.ts";
import { localThreadSocket, threadCliScopes } from "./threadConnection.ts";

it("pins the connection to a canonical local origin with the matching runtime port", () => {
  expect(localThreadSocket("http://127.0.0.1:2345", 2345)).toMatch(
    /^ws:\/\/127\.0\.0\.1:2345\/ws\?/,
  );
  expect(localThreadSocket("http://localhost:2345", 2345)).toContain("127.0.0.1:2345/ws?");
  expect(localThreadSocket("http://[::1]:2345", 2345)).toContain("[::1]:2345/ws?");
  for (const url of [
    "ws://127.0.0.1:2345",
    "http://127.0.0.1:2345/path",
    "http://127.0.0.1@elsewhere.test:2345",
    "http://0.0.0.0:2345",
    "http://remote.test:2345",
    "http://127.0.0.1:2345?x=1",
    "http://[::]:2345",
    "http://127.0.0.1:2344",
    "http://localhost.:2345",
    "http://127.0.0.1:2345#x",
  ])
    expect(localThreadSocket(url, 2345)).toBeUndefined();
  expect(localThreadSocket("http://localhost:0", 0)).toBeUndefined();
  expect(localThreadSocket("http://127.0.0.1:65536", 65536)).toBeUndefined();
  expect(threadCliScopes(false)).toEqual([AuthOrchestrationReadScope]);
  expect(threadCliScopes(true)).toEqual([
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
  ]);
});

it.effect("resolves the innermost project by folder or exact ID and never by a string prefix", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const other = { ...v2Project, workspaceRoot: "/workspace/project/core" };
    const projects = [v2Project, other];
    expect(projectAt(path, projects, "/workspace/project/core/src")).toBe(other);
    expect(projectAt(path, projects, "/workspace/project-old")).toBeUndefined();
    expect(projectAt(path, [v2Project], v2Project.id)).toBe(v2Project);
    expect(projectAt(path, [other, other], other.workspaceRoot)).toBeUndefined();
  }).pipe(Effect.provide(Path.layer)),
);

const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-10T00:00:00.000Z",
  models: [{ slug: "model-a", name: "Example", capabilities: null, isCustom: false }],
  slashCommands: [],
  skills: [],
};

it.effect(
  "checks explicit model options, instance availability and permission support without falling through to another provider",
  () =>
    Effect.gen(function* () {
      const flags = {
        provider: Option.some("codex"),
        model: Option.some("model-a"),
        option: ["fastMode=false", "text=a=b"],
      };
      expect(yield* modelFromFlags(flags)).toMatchObject({
        instanceId: "codex",
        model: "model-a",
        options: [
          { id: "fastMode", value: false },
          { id: "text", value: "a=b" },
        ],
      });
      yield* Effect.flip(modelFromFlags({ ...flags, option: ["effort=x", "effort=y"] }));
      yield* Effect.flip(modelFromFlags({ ...flags, provider: Option.none() }));
      const selection = { instanceId: codex.instanceId, model: "model-a" };
      expect(yield* resolveThreadModel([codex], null, "auto")).toEqual(selection);
      for (const blocked of [
        { enabled: false },
        { installed: false },
        { auth: { status: "unauthenticated" as const } },
        { driver: ProviderDriverKind.make("legacy") },
        { supportedRuntimeModes: ["full-access" as const] },
      ])
        yield* Effect.flip(resolveThreadModel([{ ...codex, ...blocked }], selection, "auto"));
      yield* Effect.flip(
        resolveThreadModel([codex], { ...selection, model: "not-listed" }, "auto"),
      );
    }),
);

it("refuses secret values and invalid choices, and maps an allowed choice to the provider value", () => {
  const question = {
    id: "target",
    header: "Folder",
    question: "Choose a folder",
    options: [{ label: "Src", description: "Source", value: "src" }],
  };
  expect(cliAnswer({ ...question, isSecret: true }, "Src")).toBeUndefined();
  expect(cliAnswer({ ...question, allowCustomAnswer: false }, "Elsewhere")).toBeUndefined();
  expect(cliAnswer({ ...question, multiSelect: true }, "Src")).toEqual(["src"]);
  expect(cliAnswer({ ...question, multiSelect: true, minSelections: 2 }, "Src")).toBeUndefined();
  expect(cliAnswer(question, "Custom")).toBe("Custom");
});

const run: OrchestrationV2Run = {
  id: RunId.make("run-a"),
  threadId: v2ThreadId,
  ordinal: 1,
  providerInstanceId: codex.instanceId,
  modelSelection: v2ThreadShell.modelSelection,
  providerThreadId: null,
  userMessageId: MessageId.make("message-a"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: v2Now,
  startedAt: v2Now,
  completedAt: v2Now,
  checkpointId: null,
  contextHandoffId: null,
  output: { value: { count: 2 }, submittedAt: "2026-11-11T00:00:00.000Z" },
};
it("follows recorded wakes and preserves typed output without attributing another user's result to the original run", () => {
  const other = {
    ...run,
    id: RunId.make("run-b"),
    ordinal: 2,
    userMessageId: MessageId.make("message-b"),
    output: { ...run.output!, value: { count: 9 } },
  };
  const later = {
    ...other,
    ordinal: 3,
    id: RunId.make("run-c"),
    userMessageId: MessageId.make("message-c"),
  };
  const message = {
    id: other.userMessageId,
    threadId: v2ThreadId,
    runId: other.id,
    nodeId: null,
    role: "user" as const,
    createdBy: "user" as const,
    creationSource: "web" as const,
    text: "A later request",
    attachments: [],
    streaming: false,
    createdAt: v2Now,
    updatedAt: v2Now,
  };
  expect(
    threadOutcome(
      {
        ...v2Projection,
        runs: [other, run, { ...later, restartContinuationOfRunId: run.id }],
        messages: [message],
      },
      run.id,
    ),
  ).toMatchObject({ runId: run.id, output: { count: 2 } });
  expect(
    threadOutcome(
      { ...v2Projection, runs: [run, { ...other, restartContinuationOfRunId: run.id }] },
      run.id,
    ),
  ).toMatchObject({ runId: other.id, output: { count: 2 } });
  expect(
    threadOutcome({ ...v2Projection, runs: [{ ...run, status: "running" }] }, run.id),
  ).toBeUndefined();
  expect(threadOutcome(v2Projection, run.id)).toBe("missing");
});

it.effect("rejects invalid combinations before trying to reach an app", () =>
  Effect.gen(function* () {
    const invoke = Command.runWith(threadCommand, { version: "test" });
    for (const [args, message] of [
      [["start", ".", "review", "--branch", "feature"], "--branch needs --worktree"],
      [["start", ".", "--title", "Draft", "--wait"], "need a message"],
      [["send", "id", " "], "message is empty"],
      [["configure", "id", "--provider", "codex"], "together"],
    ] as const) {
      const failure = yield* invoke(args).pipe(Effect.flip);
      expect(failure.message).toContain(message);
    }
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))),
);
