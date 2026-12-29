import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ThreadToolkitHandlersLive } from "./handlers.ts";
import { ThreadToolkit } from "./tools.ts";

it.effect.each([
  { runtimeMode: "auto", interactionMode: "default", allowed: true },
  { runtimeMode: "full-access", interactionMode: "default", allowed: true },
  { runtimeMode: "approval-required", interactionMode: "default", allowed: false },
  { runtimeMode: "full-access", interactionMode: "plan", allowed: false },
] as const)(
  "run_scheduled_task_now checks an active $runtimeMode / $interactionMode caller and returns the receiving thread",
  ({ runtimeMode, interactionMode, allowed }) =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("environment:local");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const callerId = ThreadId.make("thread:caller");
      const threadId = ThreadId.make("thread:launched");
      const taskId = ScheduledTaskId.make("task:other");
      const task = {
        id: taskId,
        threadId: null,
        projectId: ProjectId.make("project:other"),
        lastRunStatus: "succeeded",
        lastRunQueued: true,
        lastRunInProgress: true,
        lastRunError: null,
        runCount: 1,
        nextRunAt: null,
      } as never;
      let runs = 0;
      const dependencies = Layer.mergeAll(
        NodeCrypto.layer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          threadId: callerId,
          providerSessionId: "session:test",
          providerInstanceId,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () =>
            Effect.succeed({
              id: callerId,
              projectId: ProjectId.make("project:own"),
              activeRunId: RunId.make("run:caller"),
              archivedAt: null,
              deletedAt: null,
              providerInstanceId,
              runtimeMode,
              interactionMode,
            } as never),
        }),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({
          find: (id) => Effect.succeed(id === taskId ? task : null),
          runNow: () =>
            Effect.sync(() => {
              runs++;
              return { task, threadId };
            }),
        }),
      );
      const toolkit = yield* ThreadToolkit.pipe(
        Effect.provide(ThreadToolkitHandlersLive.layer.pipe(Layer.provide(dependencies))),
      );
      const result = yield* toolkit
        .handle("run_scheduled_task_now", { taskId })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(runs).toBe(allowed ? 1 : 0);
      if (allowed)
        expect(result.at(-1)?.result).toEqual({
          taskId,
          threadId,
          link: formatThreadLink({ environmentId, threadId }),
          lastRunStatus: "running",
          lastRunQueued: true,
          lastRunError: null,
          runCount: 1,
          nextRunAt: null,
        });
      else expect(result.at(-1)?.result).toMatchObject({ code: "capability_denied" });
    }),
);
