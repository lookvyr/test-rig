import { expect, it } from "@effect/vitest";
import { type OrchestrationV2Run, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { v2Now, v2ThreadShell } from "../../../orchestration-v2/testkit/fixtures.ts";
import { notifyWhenLaunchEnds } from "./launchNotice.ts";

it.effect.each(["deliver", "timeout", "archived", "deleted", "stopped", "missing"] as const)(
  "waits for delegated work before queuing an independent launch notice: %s",
  (scenario) =>
    Effect.gen(function* () {
      const launched = {
        callerId: v2ThreadShell.id,
        requestedByRunId: RunId.make("caller-run"),
        callerProjectId: v2ThreadShell.projectId,
        threadId: ThreadId.make("launched"),
        projectId: v2ThreadShell.projectId,
        runId: RunId.make("first"),
        link: "[Review](t3://thread/launched)",
      };
      const calls: Array<Parameters<ThreadManagement.ThreadManagementServiceShape["dispatch"]>[0]> =
        [];
      const threads = yield* ThreadManagement.ThreadManagementService.pipe(
        Effect.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            waitForThread: (request) => {
              expect(request).toEqual({
                projectId: launched.projectId,
                threadId: launched.threadId,
                runId: launched.runId,
                timeoutMs: 86_400_000,
                untilDelegatedWorkSettled: true,
              });
              return Effect.succeed({
                threadId: launched.threadId,
                run: { status: "completed" } as OrchestrationV2Run,
                resultRun: { status: "failed" } as OrchestrationV2Run,
                timedOut: scenario === "timeout",
              });
            },
            getThreadShell: () =>
              Effect.succeed(
                scenario === "missing"
                  ? null
                  : {
                      ...v2ThreadShell,
                      status: scenario === "stopped" ? "interrupted" : "idle",
                      archivedAt: scenario === "archived" ? v2Now : null,
                      deletedAt: scenario === "deleted" ? v2Now : null,
                    },
              ),
            dispatch: (command) => {
              calls.push(command);
              return Effect.succeed({ sequence: 1, storedEvents: [] });
            },
          }),
        ),
      );
      yield* notifyWhenLaunchEnds(threads, launched);
      if (scenario !== "deliver") {
        expect(calls).toHaveLength(0);
        return;
      }
      expect(calls[0]).toMatchObject({
        type: "message.dispatch",
        threadId: launched.callerId,
        dispatchMode: { type: "queue_after_active" },
        notification: {
          source: { kind: "system", requestedByRunId: launched.requestedByRunId },
          outcome: "failed",
        },
        text: expect.stringContaining(launched.link),
      });
      yield* notifyWhenLaunchEnds(threads, launched);
      expect(calls[1]).toEqual(calls[0]);
    }),
);
