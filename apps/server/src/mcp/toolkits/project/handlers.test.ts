import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as ServerSettings from "../../../serverSettings.ts";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerConfig from "../../../config.ts";
import * as Project from "../../../project/ProjectService.ts";
import { makeProviderRegistryLayer } from "../../../provider/testUtils/providerRegistryMock.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import { v2Project } from "../../../orchestration-v2/testkit/fixtures.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ProjectHandlersLive } from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";

it("clamps an oversized project page for a captain choosing a worker’s project", () => {
  const read = Schema.decodeUnknownSync(ProjectToolkit.tools.t3_project_list.parametersSchema);
  expect(read({ limit: 200, cursor: 10 })).toEqual({ limit: 100, cursor: 10 });
  expect(() => read({ limit: 0 })).toThrow();
});

it.effect("attributes a launched thread's first message to the calling thread", () =>
  Effect.gen(function* () {
    const sourceThreadId = ThreadId.make("source-thread");
    const projectId = ProjectId.make("project");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const modelSelection = { instanceId: providerInstanceId, model: "gpt-5" };
    const caller = {
      id: sourceThreadId,
      toolOverrides: { mcpServers: { docs: false } },
      projectId,
      providerInstanceId,
      modelSelection: {
        ...modelSelection,
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "serviceTier", value: "priority" },
          { id: "fastMode", value: true },
        ],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      activeRunId: "active-run",
      archivedAt: null,
      deletedAt: null,
    } as unknown as OrchestrationV2ThreadShell;
    let launch: ThreadLaunch.ThreadLaunchInput | undefined;
    const dependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        threadId: sourceThreadId,
        providerSessionId: "session",
        providerInstanceId,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(caller),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) => {
          launch = input;
          expect(input.toolOverrides).toEqual(caller.toolOverrides);
          return Effect.succeed({
            threadId: input.threadId,
            projection: {
              thread: { id: input.threadId, projectId, modelSelection },
              runs: [],
            },
            resumed: false,
          } as unknown as ThreadLaunch.ThreadLaunchResult);
        },
      }),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      makeProviderRegistryLayer([
        {
          instanceId: providerInstanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          status: "ready",
          version: "1",
          checkedAt: "2026-10-17T00:00:00.000Z",
          models: [{ slug: "gpt-5", name: "gpt-5", isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        },
      ]),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([providerInstanceId]),
      }),
      TaskFolders.layerTest,
      Layer.mock(Project.ProjectService)({
        getById: (id) => Effect.succeed(Option.some({ ...v2Project, id, deletedAt: null })),
      }),
      ServerSettings.layerTest(),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
      NodeServices.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-source-link-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(ProjectHandlersLive.layer.pipe(Layer.provide(dependencies))),
    );
    for (const [selection, code] of [
      [{ ...modelSelection, model: "unknown" }, "model_unavailable"],
      [
        { ...modelSelection, instanceId: ProviderInstanceId.make("unregistered") },
        "provider_unavailable",
      ],
      [
        {
          ...modelSelection,
          options: [
            { id: "fastMode", value: true },
            { id: "fastMode", value: false },
          ],
        },
        "invalid_request",
      ],
    ] as const) {
      const rejected = yield* toolkit
        .handle("t3_thread_launch", {
          title: "Invalid selection",
          modelSelection: selection,
        })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
      expect(rejected.at(-1)?.result).toMatchObject({ code });
      expect(launch).toBeUndefined();
    }
    const result = yield* toolkit
      .handle("t3_thread_launch", {
        title: "Audit\u2028extra",
        message: "Review the change",
        generateTitle: true,
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(result.at(-1)?.result).toMatchObject({ projectId, modelSelection });
    expect(launch).toMatchObject({
      title: "Audit",
      generateTitle: true,
      initialMessage: { senderThreadId: sourceThreadId },
      modelSelection: { ...modelSelection, options: [{ id: "reasoningEffort", value: "high" }] },
    });
    const fast = { ...modelSelection, options: [{ id: "fastMode", value: true }] };
    yield* toolkit
      .handle("t3_thread_launch", { title: "Explicit", modelSelection: fast })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect(launch).toMatchObject({ modelSelection: fast });
  }),
);

it.effect("launches a scratch thread into the Scratch project", () =>
  Effect.gen(function* () {
    const sourceThreadId = ThreadId.make("source-thread");
    const scratchProjectId = ProjectId.make("project:scratch");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const modelSelection = { instanceId: providerInstanceId, model: "gpt-5" };
    const caller = {
      id: sourceThreadId,
      projectId: ProjectId.make("project:caller"),
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      activeRunId: "active-run",
      archivedAt: null,
      deletedAt: null,
    } as OrchestrationV2ThreadShell;
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const dependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        threadId: sourceThreadId,
        providerSessionId: "session",
        providerInstanceId,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(caller),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) => {
          launched.push(input);
          return Effect.succeed({
            threadId: input.threadId,
            projection: {
              thread: { id: input.threadId, projectId: input.projectId, modelSelection },
              runs: [],
            },
            resumed: false,
          } as unknown as ThreadLaunch.ThreadLaunchResult);
        },
      }),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      makeProviderRegistryLayer(),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([providerInstanceId]),
      }),
      TaskFolders.layerTest,
      Layer.mock(Project.ProjectService)({
        getById: (id) => Effect.succeed(Option.some({ ...v2Project, id, deletedAt: null })),
      }),
      ServerSettings.layerTest(),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
      }),
      NodeServices.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-scratch-launch-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(ProjectHandlersLive.layer.pipe(Layer.provide(dependencies))),
    );
    const handle = (params: Parameters<typeof toolkit.handle<"t3_thread_launch">>[1]) =>
      toolkit
        .handle("t3_thread_launch", params)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    const result = yield* handle({ title: "Notes", scratch: true, message: "Draft a list" });
    expect(result.at(-1)?.result).toMatchObject({ projectId: scratchProjectId });
    expect(launched.map((input) => [input.projectId, input.workspaceStrategy])).toEqual([
      [scratchProjectId, { type: "root" }],
    ]);

    const rejected = yield* handle({
      title: "Notes",
      scratch: true,
      projectId: caller.projectId,
    });
    expect(rejected.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    expect(launched).toHaveLength(1);
  }),
);

it.effect("starts a project from just a title when workspaceRoot is omitted", () =>
  Effect.gen(function* () {
    const sourceThreadId = ThreadId.make("source-thread");
    const createdProjectId = ProjectId.make("project:named");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const caller = {
      id: sourceThreadId,
      projectId: ProjectId.make("project:caller"),
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      activeRunId: "active-run",
      archivedAt: null,
      deletedAt: null,
    } as OrchestrationV2ThreadShell;
    const named: Array<string> = [];
    const registered: Array<string> = [];
    const trackedFolders = [{ path: "/docs", name: "Docs" }];
    const deleted: Array<ProjectId> = [];
    const createdProject = {
      id: createdProjectId,
      title: "Pinball Stats",
      workspaceRoot: "/projects/pinball-stats",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      deletedAt: null,
    };
    const dependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        threadId: sourceThreadId,
        providerSessionId: "session",
        providerInstanceId,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(caller),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
      Layer.mock(Project.ProjectService)({
        create: (input) =>
          Effect.sync(() => {
            registered.push(input.workspaceRoot);
            expect(input.trackedFolders).toEqual(trackedFolders);
            return { ...createdProject, id: input.projectId, workspaceRoot: input.workspaceRoot };
          }),
        delete: (input) =>
          Effect.sync(() => {
            deleted.push(input.projectId);
            return createdProject;
          }),
        getById: (projectId) =>
          Effect.succeed(
            projectId === createdProjectId ? Option.some(createdProject) : Option.none(),
          ),
      }),
      ServerSettings.layerTest(),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        isScratchProject: (projectId) => Effect.succeed(projectId === caller.projectId),
        createNamedProject: (input) =>
          Effect.sync(() => {
            named.push(input.name);
            expect(input.trackedFolders).toEqual(trackedFolders);
            return {
              projectId: createdProjectId,
              workspaceRoot: createdProject.workspaceRoot,
              commitError: "Git has no name or email on this machine.",
            };
          }),
      }),
      NodeServices.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-named-project-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(ProjectHandlersLive.layer.pipe(Layer.provide(dependencies))),
    );
    const handle = (params: Parameters<typeof toolkit.handle<"t3_project_create">>[1]) =>
      toolkit
        .handle("t3_project_create", params)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));

    const result = yield* handle({ title: "Pinball Stats", trackedFolders });
    expect(result.at(-1)?.result).toMatchObject({
      id: createdProjectId,
      workspaceRoot: "/projects/pinball-stats",
      commitError: "Git has no name or email on this machine.",
    });
    expect(named).toEqual(["Pinball Stats"]);

    // A path still registers that folder, and never makes a named project.
    yield* handle({ title: "Existing", workspaceRoot: "/work/existing", trackedFolders });
    const invalidDefault = yield* handle({
      title: "Invalid",
      workspaceRoot: "/work/model",
      defaultModelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    });
    expect(invalidDefault.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    expect(registered).toEqual(["/work/existing"]);

    const remove = (projectId: ProjectId) =>
      toolkit
        .handle("t3_project_delete", { projectId, force: true })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    expect((yield* remove(caller.projectId)).at(-1)?.result).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("Scratch"),
    });
    yield* remove(createdProjectId);
    expect(deleted).toEqual([createdProjectId]);

    // Fields this mode cannot apply are rejected, not dropped.
    for (const extra of [
      { scripts: [] },
      { defaultModelSelection: { instanceId: providerInstanceId, model: "gpt-5" } },
    ]) {
      const rejected = yield* handle({ title: "Configured", ...extra });
      expect(rejected.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    }
    expect(named).toEqual(["Pinball Stats"]);
  }),
);

const launchFrom = (
  runtimeMode: OrchestrationV2ThreadShell["runtimeMode"],
  requested?: "auto" | "full-access",
) =>
  Effect.gen(function* () {
    const sourceThreadId = ThreadId.make("auto-source-thread");
    const projectId = ProjectId.make("project");
    const providerInstanceId = ProviderInstanceId.make("claudeAgent");
    const modelSelection = { instanceId: providerInstanceId, model: "claude-opus" };
    const caller = {
      id: sourceThreadId,
      projectId,
      providerInstanceId,
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      activeRunId: "active-run",
      archivedAt: null,
      deletedAt: null,
    } as OrchestrationV2ThreadShell;
    const launched: Array<ThreadLaunch.ThreadLaunchInput["runtimeMode"]> = [];
    const dependencies = Layer.mergeAll(
      NodeCrypto.layer,
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        threadId: sourceThreadId,
        providerSessionId: "session",
        providerInstanceId,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(caller),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) => {
          launched.push(input.runtimeMode);
          return Effect.succeed({
            threadId: input.threadId,
            projection: { thread: { id: input.threadId, projectId, modelSelection }, runs: [] },
            resumed: false,
          } as unknown as ThreadLaunch.ThreadLaunchResult);
        },
      }),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      makeProviderRegistryLayer(),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        list: () => Effect.succeed([providerInstanceId]),
      }),
      TaskFolders.layerTest,
      Layer.mock(Project.ProjectService)({
        getById: (id) => Effect.succeed(Option.some({ ...v2Project, id, deletedAt: null })),
      }),
      ServerSettings.layerTest(),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
      NodeServices.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-auto-launch-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    );
    const toolkit = yield* ProjectToolkit.pipe(
      Effect.provide(ProjectHandlersLive.layer.pipe(Layer.provide(dependencies))),
    );
    const result = yield* toolkit
      .handle("t3_thread_launch", {
        title: "Audit",
        message: "Review the change",
        ...(requested === undefined ? {} : { runtimeMode: requested }),
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(dependencies));
    return { result: result.at(-1), launched };
  });

it.effect("an auto thread launches threads that inherit Auto", () =>
  Effect.gen(function* () {
    const { result, launched } = yield* launchFrom("auto");
    expect(result?.isFailure).toBe(false);
    expect(launched).toEqual(["auto"]);
  }),
);

it.effect("an auto thread may launch a full-access thread when it asks for one", () =>
  Effect.gen(function* () {
    const { launched } = yield* launchFrom("auto", "full-access");
    expect(launched).toEqual(["full-access"]);
  }),
);

it.effect.each(["approval-required", "auto-accept-edits"] as const)(
  "a %s thread cannot launch threads",
  (mode) =>
    Effect.gen(function* () {
      const { result, launched } = yield* launchFrom(mode);
      expect(result?.isFailure).toBe(true);
      expect(result?.result).toMatchObject({ code: "capability_denied" });
      expect(launched).toEqual([]);
    }),
);
