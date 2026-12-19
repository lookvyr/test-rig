import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  ThreadId,
  RunId,
  NodeId,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import { ProviderInstanceRegistry } from "../provider/Services/ProviderInstanceRegistry.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/Services/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

const threadId = ThreadId.make("grouped-input-caller");
const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("grouped-input-test"),
  threadId,
  providerSessionId: "grouped-input-test",
  providerInstanceId: "claude" as never,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const request = {
  label: "Command sign-in",
  reason: "Enter command credentials",
  fields: [
    { name: "account", label: "Account", secret: false },
    { name: "key", label: "Key" },
  ],
  clientRequestId: "form",
};
const files = { account: "/private/a", key: "/private/b" };
const serviceWith = (
  outcome: "saved" | "declined" | "restart" | "pending" | "cancelled",
  commands: Array<OrchestrationV2ServerCommand>,
  waitForSteer: (id: ThreadId) => Effect.Effect<void> = () =>
    Effect.die("Unexpected steering wait"),
) => {
  const runId = RunId.make("run:request");
  const nodeId = NodeId.make("node:initial");
  return OrchestratorMcpService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(SecretRequests.SecretRequests)({ saveToFiles: () => Effect.succeed(files) }),
        Layer.mock(ProviderInstanceRegistry)({}),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        TaskFolders.layerTest,
        Layer.mock(ProviderRegistry.ProviderRegistry)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          awaitActiveSteerDelivery: waitForSteer,
          getThreadRecords: () =>
            Effect.sync(() => {
              const command = commands[0];
              return {
                thread: {
                  id: threadId,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  deletedAt: null,
                  archivedAt: null,
                  providerInstanceId: scope.providerInstanceId,
                },
                runs: [
                  {
                    id: runId,
                    status: "running",
                    ordinal: 1,
                    rootNodeId:
                      outcome === "restart" && command !== undefined
                        ? NodeId.make("node:replacement")
                        : nodeId,
                    providerInstanceId: scope.providerInstanceId,
                  },
                ],
                turnItems:
                  command?.type === "secret_request.record"
                    ? [
                        {
                          ...command,
                          type: "secret_request",
                          id: command.turnItemId,
                          secretStatus: outcome === "restart" ? "pending" : outcome,
                        },
                      ]
                    : [],
              } as never;
            }),
          dispatch: (command) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: commands.length, storedEvents: [] };
            }),
        }),
      ),
    ),
  );
};
it.effect.each(["saved", "declined", "restart"] as const)(
  "request_secret closes the grouped card correctly after %s",
  (outcome) =>
    Effect.gen(function* () {
      const commands: Array<OrchestrationV2ServerCommand> = [];
      const response = yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        return yield* service.requestSecret(scope, request);
      }).pipe(Effect.provide(serviceWith(outcome, commands)));
      assert.deepInclude(commands[0], {
        type: "secret_request.record",
        fields: request.fields,
        delivery: "file",
        secretStatus: "pending",
      });
      if (outcome === "saved") assert.deepEqual(response, { status: "saved", files });
      else assert.equal(response.status, outcome === "restart" ? "cancelled" : "declined");
      if (outcome === "restart")
        assert.deepInclude(commands[1], {
          type: "secret_request.record",
          secretStatus: "cancelled",
        });
    }),
);
it.effect("rejects a grouped ref or an inline value before creating a card", () =>
  Effect.gen(function* () {
    const commands: Array<OrchestrationV2ServerCommand> = [];
    yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      for (const extra of [{ delivery: "secretRef" as const }, { value: "synthetic-test-only" }]) {
        const error = yield* service
          .requestSecret(scope, { ...request, ...extra })
          .pipe(Effect.flip);
        assert.equal(error.code, "invalid_request");
      }
    }).pipe(Effect.provide(serviceWith("saved", commands)));
    assert.deepEqual(commands, []);
  }),
);

it.effect.each(["timeout", "interruption"] as const)("a %s closes a private wait", (reason) =>
  Effect.gen(function* () {
    const commands: Array<OrchestrationV2ServerCommand> = [];
    yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const waiting = yield* service
        .requestSecret(scope, { ...request, timeoutMs: 1000 })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("500 millis");
      assert.deepInclude(commands[0], { secretStatus: "pending" });
      if (reason === "interruption") yield* Fiber.interrupt(waiting);
      else {
        yield* TestClock.adjust("500 millis");
        assert.equal((yield* Fiber.join(waiting)).status, "timed_out");
      }
    }).pipe(Effect.provide(serviceWith("pending", commands)));
    assert.lengthOf(commands, 2);
    assert.deepInclude(commands[1], { secretStatus: "cancelled" });
  }),
);

it.effect("a manual steer can take at most 500 ms to release a cancelled card", () =>
  Effect.gen(function* () {
    const commands: Array<OrchestrationV2ServerCommand> = [];
    const waitingOn: ThreadId[] = [];
    let returned = false;
    yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const waiting = yield* service.requestSecret(scope, request).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            returned = true;
          }),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("499 millis");
      assert.deepEqual(waitingOn, [threadId]);
      assert.isFalse(returned);
      yield* TestClock.adjust("1 millis");
      assert.equal((yield* Fiber.join(waiting)).status, "cancelled");
      assert.isTrue(returned);
    }).pipe(
      Effect.provide(
        serviceWith("cancelled", commands, (id) => {
          waitingOn.push(id);
          return Effect.never;
        }),
      ),
    );
    assert.lengthOf(commands, 1);
  }),
);
