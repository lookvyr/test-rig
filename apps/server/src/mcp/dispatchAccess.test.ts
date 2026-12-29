import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type { ProviderAdapterV2Shape } from "../orchestration-v2/ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import { makeOrchestratorV2ReplayLayerWithRegistry } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { V2SqlitePersistenceMemory as database } from "../persistence/Layers/V2Sqlite.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { dispatchFailure, readWritableThread } from "./threadAccess.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ThreadToolkitHandlersLive } from "./toolkits/thread/handlers.ts";
import * as Metadata from "./ThreadMetadataMcpService.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process should run"),
} as ProviderAdapterV2Shape;

const layer = ThreadManagement.layer.pipe(
  Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
  Layer.provideMerge(
    Layer.mergeAll(
      database,
      ProjectStore.layer.pipe(Layer.provide(database)),
      ServerConfig.layerTest(process.cwd(), { prefix: "test-rig-mode-race-" }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
      makeOrchestratorV2ReplayLayerWithRegistry(
        { name: "mode-race" },
        ProviderAdapterRegistry.makeLayer([adapter]),
        { databaseLayer: database, runEffectWorker: false },
      ),
    ),
  ),
);

const createThread = (threadId: ThreadId, runtimeMode: RuntimeMode) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make(`project:${threadId}`),
      title: "Before",
      modelSelection: { instanceId, model: "gpt-5.1-codex" },
      runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const prepare = (name: string, mode: RuntimeMode) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const caller = ThreadId.make(`caller:${name}`);
    const target = ThreadId.make(`target:${name}`);
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:race"),
      threadId: caller,
      providerSessionId: "session:race",
      providerInstanceId: instanceId,
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };
    yield* createThread(caller, mode);
    yield* createThread(target, mode);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`start:${caller}`),
      threadId: caller,
      messageId: MessageId.make(`message:${caller}`),
      text: "Investigate",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const preflight = yield* readWritableThread(target).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    );
    const updateMode = (threadId: ThreadId, runtimeMode: RuntimeMode) =>
      orchestrator
        .dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`raise:${threadId}`),
          threadId,
          runtimeMode,
        })
        .pipe(Effect.provideService(DispatchModeLimit, undefined));
    const rename = preflight.threads
      .dispatch({
        type: "thread.metadata.update",
        threadId: target,
        commandId: CommandId.make(`rename:${target}`),
        title: "Renamed",
      })
      .pipe(Effect.mapError(dispatchFailure), preflight.guard);
    return { caller, target, preflight, scope, updateMode, rename, orchestrator };
  });

it.layer(layer)("MCP writes rechecked inside orchestration dispatch", (it) => {
  for (const [mode, destination] of [
    ["auto", "full-access"],
    ["full-access", "auto"],
  ] as const) {
    it.effect(
      `a live ${mode} caller pins and unpins a ${destination} thread in another project through the MCP toolkit`,
      () =>
        Effect.gen(function* () {
          const { scope, target, updateMode, orchestrator } = yield* prepare(`peer-${mode}`, mode);
          yield* updateMode(target, destination);
          const toolkit = yield* ThreadToolkit.pipe(
            Effect.provide(ThreadToolkitHandlersLive.layer),
          );
          for (const action of ["pin", "unpin"] as const) {
            const results = yield* toolkit
              .handle("t3_thread_organize", { action, threadId: target })
              .pipe(
                Stream.unwrap,
                Stream.runCollect,
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );
            assert.property(results.at(-1)?.result, "sequence");
            const shell = yield* orchestrator.getThreadShell(target);
            assert.equal(shell?.runtimeMode, destination);
            assert.equal(shell?.pinnedAt != null, action === "pin");
          }
        }),
    );
  }

  it.effect("a user raising the target after preflight blocks a manual-mode caller", () =>
    Effect.gen(function* () {
      const { target, updateMode, rename, orchestrator } = yield* prepare(
        "raised",
        "approval-required",
      );
      yield* updateMode(target, "full-access");
      assert.equal((yield* rename.pipe(Effect.flip)).code, "runtime_mode_escalation_denied");
      assert.equal((yield* orchestrator.getThreadShell(target))?.title, "Before");
    }),
  );

  it.effect("Auto still controls a Full access target across projects", () =>
    Effect.gen(function* () {
      const { target, updateMode, rename, orchestrator } = yield* prepare("allowed", "auto");
      yield* updateMode(target, "full-access");
      yield* rename;
      assert.equal((yield* orchestrator.getThreadShell(target))?.title, "Renamed");
    }),
  );

  it.effect("lowering or stopping the caller during a call withdraws permission", () =>
    Effect.gen(function* () {
      const { caller, updateMode, rename, orchestrator } = yield* prepare("lowered", "auto");
      yield* updateMode(caller, "approval-required");
      assert.equal((yield* rename.pipe(Effect.flip)).code, "runtime_mode_escalation_denied");
      yield* orchestrator.dispatch({
        type: "thread.stop",
        threadId: caller,
        commandId: CommandId.make("stop:lowered"),
      });
      assert.equal((yield* rename.pipe(Effect.flip)).code, "parent_not_active");
    }),
  );

  it.effect("one elevated additional group member blocks the whole write", () =>
    Effect.gen(function* () {
      const { preflight, target, orchestrator } = yield* prepare("group", "approval-required");
      const other = ThreadId.make("other:group");
      yield* createThread(other, "auto");
      const error = yield* preflight.threads
        .dispatch({
          type: "thread.group.set",
          commandId: CommandId.make("group:batch"),
          threadId: target,
          expectedGroup: null,
          additional: [{ threadId: other, expectedGroup: null }],
          change: { kind: "create", group: { id: "review", name: "Review" } },
        })
        .pipe(Effect.mapError(dispatchFailure), preflight.guard, Effect.flip);
      assert.equal(error.code, "runtime_mode_escalation_denied");
      assert.isNull((yield* orchestrator.getThreadShell(target))?.group ?? null);
    }),
  );

  it.effect("the metadata tool reports an interaction-mode race through wrapped errors", () =>
    Effect.gen(function* () {
      const { caller, target, scope, orchestrator } = yield* prepare("plan", "auto");
      const threads = yield* ThreadManagement.ThreadManagementService;
      const service = yield* Metadata.ThreadMetadataMcpService.pipe(
        Effect.provide(
          Metadata.layer.pipe(
            Layer.provide(
              Layer.succeed(ThreadManagement.ThreadManagementService, {
                ...threads,
                dispatch: (command) =>
                  orchestrator
                    .dispatch({
                      type: "thread.interaction-mode.set",
                      commandId: CommandId.make("change:plan"),
                      threadId: caller,
                      interactionMode: "plan",
                    })
                    .pipe(
                      Effect.provideService(DispatchModeLimit, undefined),
                      Effect.andThen(threads.dispatch(command)),
                    ),
              }),
            ),
          ),
        ),
      );
      const error = yield* service
        .update(scope, { action: "rename", threadId: target, title: "Renamed" })
        .pipe(Effect.flip);
      assert.equal(error.code, "interaction_mode_escalation_denied");
      assert.equal((yield* orchestrator.getThreadShell(target))?.title, "Before");
    }),
  );
});
