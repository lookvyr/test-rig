import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { DEFAULT_MODEL, ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";

import * as ServerConfig from "./config.ts";
import * as Layer from "effect/Layer";
import * as ProjectService from "./project/ProjectService.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ThreadLaunch from "./orchestration-v2/ThreadLaunchService.ts";
import { v2Projection, v2Project, v2ThreadShell } from "./orchestration-v2/testkit/fixtures.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";

it("uses the canonical Codex default for auto-bootstrapped model selection", () => {
  assert.deepStrictEqual(ServerRuntimeStartup.getAutoBootstrapDefaultModelSelection(), {
    instanceId: ProviderInstanceId.make("codex"),
    model: DEFAULT_MODEL,
  });
});

it.effect("enqueueCommand waits for readiness and then drains queued work", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const executionCount = yield* Ref.make(0);
      const commandGate = yield* ServerRuntimeStartup.makeCommandGate;

      const queuedCommandFiber = yield* commandGate
        .enqueueCommand(Ref.updateAndGet(executionCount, (count) => count + 1))
        .pipe(Effect.forkScoped);

      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(executionCount), 0);

      yield* commandGate.signalCommandReady;

      const result = yield* Fiber.join(queuedCommandFiber);
      assert.equal(result, 1);
      assert.equal(yield* Ref.get(executionCount), 1);
    }),
  ),
);

it.effect("enqueueCommand fails queued work when readiness fails", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const commandGate = yield* ServerRuntimeStartup.makeCommandGate;
      const failure = yield* Deferred.make<void, never>();

      const queuedCommandFiber = yield* commandGate
        .enqueueCommand(Deferred.await(failure).pipe(Effect.as("should-not-run")))
        .pipe(Effect.forkScoped);

      yield* commandGate.failCommandReady(
        new ServerRuntimeStartup.ServerRuntimeStartupError({
          mode: "web",
          host: "127.0.0.1",
          port: 3773,
          cause: new Error("test startup failure"),
        }),
      );

      const error = yield* Effect.flip(Fiber.join(queuedCommandFiber));
      assert.equal(error.message, "Server runtime startup failed before command readiness.");
    }),
  ),
);

it.effect("resolveWelcomeBase derives cwd and project name from server config", () =>
  Effect.gen(function* () {
    const welcome = yield* ServerRuntimeStartup.resolveWelcomeBase.pipe(
      Effect.provideService(ServerConfig.ServerConfig, {
        cwd: "/tmp/startup-project",
      } as never),
    );

    assert.deepStrictEqual(welcome, {
      cwd: "/tmp/startup-project",
      projectName: "startup-project",
    });
  }),
);

const project = { ...v2Project, deletedAt: null };
function bootstrapLayer(input: {
  existing: boolean;
  launch?: ThreadLaunch.ThreadLaunchService["Service"]["launch"];
}) {
  return Layer.mergeAll(
    Layer.mock(ProjectService.ProjectService)({
      bootstrap: () => Effect.succeed({ project, created: !input.existing }),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getShellSnapshot: () =>
        Effect.succeed({
          schemaVersion: 1,
          snapshotSequence: 0,
          threads: input.existing ? [v2ThreadShell] : [],
          archivedThreads: [],
        }),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      launch: input.launch ?? (() => Effect.die("Unexpected thread launch")),
    }),
    Layer.succeed(ServerConfig.ServerConfig, {
      cwd: "/tmp/startup-project",
      autoBootstrapProjectFromCwd: true,
    } as never),
  );
}

it.effect("resolveAutoBootstrapWelcomeTargets returns existing project and thread ids", () =>
  Effect.gen(function* () {
    const targets = yield* ServerRuntimeStartup.resolveAutoBootstrapWelcomeTargets;
    assert.deepStrictEqual(targets, {
      bootstrapProjectId: project.id,
      bootstrapThreadId: v2ThreadShell.id,
    });
  }).pipe(
    Effect.provide(
      Layer.merge(
        bootstrapLayer({ existing: true }),
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
      ),
    ),
  ),
);

it.effect(
  "resolveAutoBootstrapWelcomeTargets launches a missing root thread with the canonical default",
  () => {
    const launches: ThreadLaunch.ThreadLaunchInput[] = [];
    return Effect.gen(function* () {
      const targets = yield* ServerRuntimeStartup.resolveAutoBootstrapWelcomeTargets;
      assert.equal(targets.bootstrapProjectId, project.id);
      assert.equal(targets.bootstrapThreadId, v2ThreadShell.id);
      assert.equal(launches.length, 1);
      assert.deepStrictEqual(
        launches[0]?.modelSelection,
        ServerRuntimeStartup.getAutoBootstrapDefaultModelSelection(),
      );
      assert.deepStrictEqual(launches[0]?.workspaceStrategy, { type: "root" });
      assert.equal(launches[0]?.createdBy, "system");
    }).pipe(
      Effect.provide(
        bootstrapLayer({
          existing: false,
          launch: (input) =>
            Effect.sync(() => {
              launches.push(input);
              return { threadId: v2ThreadShell.id, projection: v2Projection, resumed: false };
            }),
        }).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
      ),
    );
  },
);

it.effect("a failure generating the initial ID prevents a thread launch", () =>
  Effect.gen(function* () {
    const failure = new Error("UUID generation unavailable");
    const launches: ThreadLaunch.ThreadLaunchInput[] = [];
    const exit = yield* ServerRuntimeStartup.resolveAutoBootstrapWelcomeTargets.pipe(
      Effect.provide(
        bootstrapLayer({
          existing: false,
          launch: (input) =>
            Effect.sync(() => {
              launches.push(input);
              return { threadId: v2ThreadShell.id, projection: v2Projection, resumed: false };
            }),
        }),
      ),
      Effect.provideService(
        SecureRandom.SecureRandom,
        SecureRandom.make(() => {
          throw failure;
        }),
      ),
      Effect.exit,
    );
    assert.isTrue(Exit.isFailure(exit));
    if (Exit.isFailure(exit)) assert.strictEqual(Cause.squash(exit.cause), failure);
    assert.deepStrictEqual(launches, []);
  }).pipe(Effect.provide(NodeServices.layer)),
);
