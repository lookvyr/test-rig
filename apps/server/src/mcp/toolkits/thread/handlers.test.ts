import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  MessageId,
  type ServerProvider,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ProviderAdapters from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { Tool } from "effect/unstable/ai";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { DispatchModeLimit } from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ThreadToolkitHandlersLive, normalizeAnswerKeys } from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

function organizeFixture(
  target: "omitted" | "self" | "other",
  threadGroups = false,
  current?: OrchestrationV2ThreadShell["group"],
) {
  return Effect.gen(function* () {
    const callerId = ThreadId.make("thread:caller");
    const targetId = target === "other" ? ThreadId.make("thread:other") : callerId;
    const providerInstanceId = ProviderInstanceId.make("codex");
    const caller = {
      ...(current ? { group: current } : {}),
      id: callerId,
      projectId: ProjectId.make("project:caller"),
      activeRunId: RunId.make("run:caller"),
      providerInstanceId,
      archivedAt: null,
      deletedAt: null,
      modelSelection: { instanceId: providerInstanceId, model: "current" },
      runtimeMode: "full-access",
      interactionMode: "default",
    } as OrchestrationV2ThreadShell;
    const commands: OrchestrationV2ServerCommand[] = [];
    const settled: { threadId: ThreadId; byOwnAgent: boolean }[] = [];
    const runId = RunId.make("run:queued");
    const messageId = MessageId.make("message:queued");
    const requestId = RuntimeRequestId.make("request:question");
    const filters: unknown[] = [];
    const provider = {
      instanceId: providerInstanceId,
      driver: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      supportedRuntimeModes: ["full-access"],
      models: [
        {
          slug: "updated",
          capabilities: { optionDescriptors: [{ id: "fastMode", type: "boolean" }] },
        },
      ],
    } as unknown as ServerProvider;
    const dependencies = Layer.mergeAll(
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([provider]) }),
      Layer.mock(ProviderAdapters.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([providerInstanceId]),
      }),
      Layer.mock(ThreadSearch.ThreadSearch)({
        searchThreads: ({ projectId }) =>
          Effect.succeed({
            matches: [{ projectId, threadId: targetId, source: "title", title: "Found" }],
          }),
      }),
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:test"),
        threadId: callerId,
        providerSessionId: "session:test",
        providerInstanceId,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
        threadGroups,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) => Effect.succeed({ ...caller, id }),
        listActiveShellIndex: () =>
          Effect.succeed([
            { ...caller, pinnedAt: DateTime.makeUnsafe(1), pinOrderKey: "0b", mayBeLive: true },
            { ...caller, pinnedAt: DateTime.makeUnsafe(2), pinOrderKey: null, mayBeLive: true },
          ]),
        getProjectThreadRecords: ({ threadId }, _fields, filter) => {
          filters.push(filter);
          return Effect.succeed({
            thread: { ...caller, id: threadId },
            runs: [{ id: runId, status: "queued", userMessageId: messageId }],
            contextTransfers: [],
            runtimeRequests: [
              { id: requestId, kind: "user_input", status: "pending" },
              { id: "approval", kind: "approval", status: "pending" },
              { id: "legacy-secret", kind: "user_input", status: "pending" },
              { id: "user-only", kind: "user_input", status: "pending", userOnly: true },
              { id: "old", kind: "user_input", status: "resolved" },
            ],
            turnItems: [requestId, "old", "legacy-secret", "user-only"].map((id) => ({
              type: "user_input_request",
              requestId: id,
              questions: [
                {
                  id: "0",
                  header: "Pick",
                  question: "Which?",
                  options: [{ label: "Green", description: "Use green", preview: "#00ff00" }],
                  initialAnswer: "Green",
                  multiSelect: true,
                  minSelections: 1,
                  ...(id === "legacy-secret" ? { isSecret: true } : {}),
                },
              ],
            })),
          } as never);
        },
        getThreadRecords: (_threadId, _fields, filter) => {
          filters.push(filter);
          return Effect.succeed({
            messages: [{ id: messageId, text: "a".repeat(999) + "🇫🇷" }],
          } as never);
        },
        submitRunOutput: (input) =>
          Effect.sync(() => {
            expect(input.threadId).toBe(caller.id);
            expect(input.json).toBe('{"ok":true}');
            return { runId: caller.activeRunId! };
          }),
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
        steerQueuedRun: ({ threadId, queuedRunId }) =>
          Effect.gen(function* () {
            expect(yield* DispatchModeLimit).toMatchObject({
              threadId: caller.id,
              runtimeMode: caller.runtimeMode,
            });
            expect(threadId).toBe(targetId);
            return queuedRunId === runId;
          }),
        settleThread: (input) =>
          Effect.sync(() => {
            settled.push(input);
            return input.byOwnAgent ? { settlesWhenTurnEnds: true as const } : { sequence: 1 };
          }),
      }),
    );
    const toolkit = yield* ThreadToolkit.pipe(
      Effect.provide(ThreadToolkitHandlersLive.layer.pipe(Layer.provide(dependencies))),
    );

    const handle = <Name extends keyof typeof ThreadToolkit.tools>(
      name: Name,
      params: Tool.ParametersEncoded<(typeof ThreadToolkit.tools)[Name]>,
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.provide(dependencies),
        Effect.map((chunks) => chunks.at(-1)?.result),
      );
    return {
      targetId,
      settled,
      commands,
      dependencies,
      toolkit,
      handle,
      filters,
      runId,
      messageId,
      requestId,
      caller,
    };
  });
}

it.effect.each([undefined, "2099-12-12T10:00:00.000Z"])(
  "accepts snooze with wake time %s",
  (snoozedUntil) =>
    Effect.gen(function* () {
      const { targetId, commands, dependencies, toolkit } = yield* organizeFixture("omitted");
      yield* toolkit
        .handle("t3_thread_organize", {
          action: "snooze",
          ...(snoozedUntil ? { snoozedUntil } : {}),
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({
        type: "thread.snooze",
        threadId: targetId,
        snoozedUntil: snoozedUntil ?? INDEFINITE_SNOOZE_UNTIL,
      });
    }),
);

it.effect.each(["omitted", "self", "other"] as const)(
  "routes settlement of %s to the correct lifecycle behavior",
  (target) =>
    Effect.gen(function* () {
      const { targetId, settled, dependencies, toolkit } = yield* organizeFixture(target);
      const result = yield* toolkit
        .handle("t3_thread_organize", {
          action: "settle",
          ...(target === "omitted" ? {} : { threadId: targetId }),
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(settled).toHaveLength(1);
      expect(settled[0]).toMatchObject({ threadId: targetId, byOwnAgent: target !== "other" });
      expect(result.at(-1)?.result).toEqual(
        target === "other" ? { sequence: 1 } : { settlesWhenTurnEnds: true },
      );
    }),
);

it.effect(
  "joins a named group, protects existing membership and rejects direct calls while disabled",
  () =>
    Effect.gen(function* () {
      const group = {
        id: "release",
        name: "Release",
        icon: { kind: "lucide", name: "rocket", color: "blue" },
      } as const;
      for (const enabled of [true, false]) {
        const { targetId, toolkit, dependencies, commands } = yield* organizeFixture(
          "other",
          enabled,
        );
        const result = yield* toolkit
          .handle("t3_thread_group", { action: "group", group, threadId: targetId })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies), Effect.result);
        if (enabled) {
          expect(result._tag).toBe("Success");
          expect(commands).toHaveLength(1);
          expect(commands[0]).toMatchObject({
            type: "thread.group.set",
            threadId: targetId,
            expectedGroup: null,
            change: { kind: "join", group },
          });
        } else expect(commands).toHaveLength(0);
      }
      const { toolkit, dependencies, commands } = yield* organizeFixture("self", true, group);
      yield* toolkit
        .handle("t3_thread_group", { action: "group", group: { ...group, id: "different" } })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies), Effect.result);
      expect(commands).toHaveLength(0);
      yield* toolkit
        .handle("t3_thread_group", { action: "group", group: { ...group, name: "Release 2" } })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      yield* toolkit
        .handle("t3_thread_group", { action: "ungroup" })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(
        commands.map((command) =>
          command.type === "thread.group.set" ? command.change.kind : null,
        ),
      ).toEqual(["rename", "remove"]);
    }),
);

it.effect(
  "search defaults to the calling project and supports an explicit project with links",
  () =>
    Effect.gen(function* () {
      const { handle, caller, targetId } = yield* organizeFixture("other");
      for (const projectId of [undefined, ProjectId.make("project:elsewhere")]) {
        const result = yield* handle("t3_thread_search", {
          query: "found",
          ...(projectId ? { projectId } : {}),
        });
        expect(result).toMatchObject({
          currentThreadId: caller.id,
          matches: [
            {
              title: "Found",
              source: "title",
              threadId: targetId,
              projectId: projectId ?? caller.projectId,
              link: expect.stringContaining("Found"),
            },
          ],
        });
      }
    }),
);

it.effect("agent pin goes before the user's existing manual and date-based pins", () =>
  Effect.gen(function* () {
    const { handle, targetId, commands } = yield* organizeFixture("other");
    yield* handle("t3_thread_organize", { threadId: targetId, action: "pin" });
    const command = commands[0];
    expect(command).toMatchObject({
      type: "thread.pin",
      threadId: targetId,
      orderKey: expect.any(String),
    });
    expect(command?.type === "thread.pin" && command.orderKey && command.orderKey < "0b").toBe(
      true,
    );
  }),
);

it.effect("transfers use the named source and default to its latest stable point", () =>
  Effect.gen(function* () {
    const { handle, targetId, commands, caller } = yield* organizeFixture("other");
    expect(yield* handle("t3_thread_transfer", { threadId: targetId, action: "status" })).toEqual({
      transfers: [],
    });
    expect(
      yield* handle("t3_thread_transfer", { action: "merge_back", threadId: targetId }),
    ).toMatchObject({ code: "invalid_request" });
    yield* handle("t3_thread_transfer", {
      action: "fork",
      threadId: targetId,
      title: "Fix\nNotes",
    });
    yield* handle("t3_thread_transfer", {
      action: "merge_back",
      threadId: targetId,
      targetThreadId: caller.id,
    });
    const common = { sourceThreadId: targetId, sourcePoint: { type: "latest_stable" } };
    expect(commands).toMatchObject([
      { type: "thread.fork", ...common, title: "Fix" },
      { type: "thread.merge_back", ...common, targetThreadId: caller.id },
    ]);
  }),
);

it.effect(
  "configuration reads without writing and preserves permissions on supported model changes",
  () =>
    Effect.gen(function* () {
      const { handle, targetId, commands, caller } = yield* organizeFixture("other");
      const modelSelection = { instanceId: caller.providerInstanceId, model: "updated" };
      expect(yield* handle("t3_thread_configure", { threadId: targetId })).toMatchObject({
        threadId: targetId,
        modelSelection: caller.modelSelection,
        runtimeMode: "full-access",
      });
      for (const [changes, code] of [
        [{ model: "missing" }, "model_unavailable"],
        [{ instanceId: "unregistered" }, "provider_unavailable"],
        [{ options: { mode: "read" } }, "invalid_request"],
      ] as const) {
        expect(
          yield* handle("t3_thread_configure", {
            threadId: targetId,
            modelSelection: { ...modelSelection, ...changes },
          }),
        ).toMatchObject({ code });
      }
      yield* handle("t3_thread_configure", {
        threadId: targetId,
        modelSelection: { ...modelSelection, options: { fastMode: true } },
      });
      expect(commands).toMatchObject([
        {
          type: "thread.model-selection.set",
          threadId: targetId,
          modelSelection: { ...modelSelection, options: [{ id: "fastMode", value: true }] },
        },
      ]);
      expect(commands[0]).not.toHaveProperty("runtimeMode");
    }),
);

it.effect(
  "pending questions cannot expose approvals, double-answer or override a direct answer",
  () =>
    Effect.gen(function* () {
      const { handle, targetId, commands, requestId, filters } = yield* organizeFixture("other");
      expect(yield* handle("t3_pending_request", { action: "list" })).toEqual({
        requestIds: [requestId],
      });
      expect(yield* handle("t3_pending_request", { action: "read", requestId })).toMatchObject({
        requestId,
        questions: [
          { id: "0", initialAnswer: "Green", minSelections: 1, options: [{ preview: "#00ff00" }] },
        ],
      });
      expect(filters.at(-1)).toMatchObject({ turnItemRequestIds: [requestId] });
      for (const requestId of ["legacy-secret", "user-only", "secret-card"]) {
        expect(yield* handle("t3_pending_request", { action: "read", requestId })).toMatchObject({
          code: "invalid_request",
        });
        expect(
          yield* handle("t3_pending_request", {
            action: "respond",
            requestId,
            answers: { 0: "no" },
          }),
        ).toMatchObject({ code: "invalid_request" });
      }
      expect(
        yield* handle("t3_pending_request", { action: "read", requestId: "old" }),
      ).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("already answered"),
      });
      expect(
        yield* handle("t3_pending_request", {
          action: "respond",
          requestId: "approval",
          answers: { 0: "yes" },
        }),
      ).toMatchObject({ code: "invalid_request" });
      yield* handle("t3_pending_request", {
        action: "respond",
        threadId: targetId,
        requestId,
        answers: { '"0"': "green" },
      });
      expect(filters.at(-1)).toMatchObject({ turnItemRequestIds: [requestId] });
      expect(commands).toMatchObject([
        {
          type: "runtime-request.respond",
          threadId: targetId,
          requestId,
          answers: { 0: "green" },
          createdBy: "agent",
          creationSource: "mcp",
          answeredBy: { threadId: "thread:caller", environmentId: "environment:test" },
        },
      ]);
      const both = { 0: "direct", '"0"': "quoted" };
      expect(normalizeAnswerKeys(both, new Set(["0"]))).toEqual(both);
    }),
);

it.effect(
  "queue reads only selected messages, preserves emoji, and validates action arguments",
  () =>
    Effect.gen(function* () {
      const { handle, targetId, commands, runId, messageId, filters } =
        yield* organizeFixture("other");
      expect(yield* handle("t3_queue", { action: "list", threadId: targetId })).toMatchObject({
        items: [{ queuedRunId: runId, text: "a".repeat(999), truncated: true }],
        nextCursor: null,
      });
      expect(filters).toMatchObject([{ runStatuses: ["queued"] }, { messageIds: [messageId] }]);
      const common = { threadId: targetId, queuedRunId: runId };
      expect(yield* handle("t3_queue", { ...common, action: "read" })).toMatchObject({
        queuedRunId: runId,
        text: "a".repeat(999) + "🇫🇷",
        truncated: false,
      });
      expect(yield* handle("t3_queue", { ...common, action: "reorder" })).toMatchObject({
        code: "invalid_request",
      });
      yield* handle("t3_queue", { ...common, action: "reorder", beforeRunId: null });
      yield* handle("t3_queue", { ...common, action: "edit", text: "Updated" });
      expect(yield* handle("t3_queue", { ...common, action: "promote_to_steer" })).toEqual({
        delivery: "steered",
      });
      expect(
        yield* handle("t3_queue", {
          ...common,
          action: "promote_to_steer",
          queuedRunId: "run:cannot-steer",
        }),
      ).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("stays queued"),
      });
      yield* handle("t3_queue", {
        ...common,
        action: "promote_to_steer",
        targetRunId: "run:active",
      });
      yield* handle("t3_queue", { ...common, action: "cancel" });
      expect(commands).toMatchObject([
        { type: "queued-run.reorder", threadId: targetId, runId, beforeRunId: null },
        { type: "queued-run.edit", threadId: targetId, runId, text: "Updated" },
        { type: "queued-message.promote-to-steer", ...common, targetRunId: "run:active" },
        { type: "queued-run.cancel", threadId: targetId, runId },
      ]);
    }),
);

it.effect("accepts a structured result only on the caller even if a target is supplied", () =>
  Effect.gen(function* () {
    const { handle, caller } = yield* organizeFixture("other");
    const supplied = { json: '{"ok":true}', threadId: "thread:other" };
    expect(yield* handle("t3_submit_output", supplied)).toEqual({ runId: caller.activeRunId });
  }),
);

it.effect("shows Markdown on the calling thread without sending a new turn", () =>
  Effect.gen(function* () {
    const { handle, commands } = yield* organizeFixture("self");
    const message = "Draft\n\n> This is a full response.\n\n    npm test";
    expect(yield* handle("send_to_user", { message })).toMatchObject({ sentMessage: message });
    expect(commands).toHaveLength(0);
  }),
);
