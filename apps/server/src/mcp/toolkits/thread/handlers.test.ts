import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ThreadToolkitHandlersLive } from "./handlers.ts";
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
      runtimeMode: "full-access",
      interactionMode: "default",
    } as OrchestrationV2ThreadShell;
    const commands: OrchestrationV2ServerCommand[] = [];
    const settled: { threadId: ThreadId; byOwnAgent: boolean }[] = [];
    const dependencies = Layer.mergeAll(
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
        getThreadShell: () => Effect.succeed(caller),
        getProjectThreadRecords: () =>
          Effect.succeed({ thread: { ...caller, id: targetId } } as never),
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
        settleThread: (input) =>
          Effect.sync(() => {
            settled.push(input);
            return input.byOwnAgent ? { settlesWhenTurnEnds: true as const } : { sequence: 1 };
          }),
      }),
    );
    const toolkit = yield* ThreadToolkit.pipe(
      Effect.provide(ThreadToolkitHandlersLive.pipe(Layer.provide(dependencies))),
    );

    return { targetId, settled, commands, dependencies, toolkit };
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
