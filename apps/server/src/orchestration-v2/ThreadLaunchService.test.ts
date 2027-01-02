import * as Result from "effect/Result";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";
import { assert, it, vi } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ChatAttachmentId,
  ComposerContextId,
  type ChatAttachment,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EventId,
  EnvironmentId,
  GitCommandError,
  MessageId,
  ProjectId,
  RunId,
  ProviderDriverKind,
  ProviderInstanceId,
  OrchestrationV2ThreadProjectionJson,
  ScheduledTaskId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import { makeProviderRegistryLayer } from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { DispatchModeLimit, provideDispatchModeLimit } from "./DispatchModeLimit.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "./IdAllocator.ts";
import type { ProviderAdapterV2Shape } from "./ProviderAdapter.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as McpInvocation from "../mcp/McpInvocationContext.ts";
import { ProjectHandlersLive } from "../mcp/toolkits/project/handlers.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import { ProviderInstanceRegistry } from "../provider/Services/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadTitleRegeneration from "./ThreadTitleRegenerationService.ts";
import { makeOrchestratorV2ReplayLayerWithRegistry } from "./testkit/ProviderReplayHarness.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const projectId = ProjectId.make("project:launch-test");
const otherProjectId = ProjectId.make("project:launch-other");
const encodeThreadProjection = Schema.encodeEffect(OrchestrationV2ThreadProjectionJson);
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;
const project = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/repo",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: modelSelection,
  defaultThreadEnvMode: null,
  scripts: [],
  addedFolders: [],
  createdAt: "2026-06-20T00:00:00.000Z",
  updatedAt: "2026-06-20T00:00:00.000Z",
  deletedAt: null,
} as const;

const otherProject = {
  ...project,
  id: otherProjectId,
  title: "Other",
  workspaceRoot: "/elsewhere",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
} as ProviderAdapterV2Shape;

interface HarnessOptions {
  readonly workspaceRoot?: string;
  readonly cloning?: ProjectId;
  readonly preparationThreads?: (
    service: ThreadManagement.ThreadManagementService["Service"],
  ) => ThreadManagement.ThreadManagementService["Service"];
  readonly managedFolders?: Layer.Layer<ManagedProjectFolders.ManagedProjectFolders>;
  readonly removeWorktree?: GitWorkflow.GitWorkflowService["Service"]["removeWorktree"];
  readonly deleteLocalBranch?: GitWorkflow.GitWorkflowService["Service"]["deleteLocalBranch"];
  readonly closeTerminal?: TerminalManager.TerminalManager["Service"]["close"];
  readonly createWorktree?: GitWorkflow.GitWorkflowService["Service"]["createWorktree"];
  readonly hasCommit?: GitWorkflow.GitWorkflowService["Service"]["hasCommit"];
  readonly fetchRemote?: GitWorkflow.GitWorkflowService["Service"]["fetchRemote"];
  readonly renameBranch?: GitWorkflow.GitWorkflowService["Service"]["renameBranch"];
  readonly currentBranch?: GitWorkflow.GitWorkflowService["Service"]["currentBranch"];
  readonly refreshLocalStatus?: VcsStatusBroadcaster.VcsStatusBroadcaster["Service"]["refreshLocalStatus"];
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly generateTitle?: TextGeneration.TextGeneration["Service"]["generateThreadTitle"];
  readonly generateBranchName?: TextGeneration.TextGeneration["Service"]["generateBranchName"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly providers?: ReadonlyArray<ServerProvider>;
}

function makeHarness(options: HarnessOptions = {}) {
  const harnessProject = {
    ...project,
    workspaceRoot: options.workspaceRoot ?? project.workspaceRoot,
  };
  const database = SqlitePersistenceMemory;
  const registry = ProviderAdapterRegistry.makeLayer([adapter]);
  const orchestrator = makeOrchestratorV2ReplayLayerWithRegistry(
    { name: "thread-launch" },
    registry,
    {
      databaseLayer: database,
      runEffectWorker: false,
      threadGroupsEnabled: options.serverSettings?.threadGroupsEnabled ?? false,
    },
  );
  const threadManagement = ThreadManagement.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(orchestrator),
  );
  const receipts = CommandReceiptStore.layer.pipe(Layer.provide(database));
  const outbox = EffectOutbox.layer.pipe(Layer.provide(database));
  const createWorktree = vi.fn(
    options.createWorktree ??
      ((input) =>
        Effect.succeed({
          worktree: { path: "/repo-worktrees/feature", refName: input.newRefName, headSha: "abc" },
        } as never)),
  );
  const renameBranch = vi.fn(
    options.renameBranch ?? ((input) => Effect.succeed({ branch: input.newBranch })),
  );
  const refreshLocalStatus = vi.fn(
    options.refreshLocalStatus ??
      (() =>
        Effect.succeed({
          isRepo: false,
          hasPrimaryRemote: false,
          isDefaultRef: false,
          refName: null,
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
        })),
  );
  const runSetup = vi.fn(
    options.runSetup ?? (() => Effect.succeed({ status: "no-script" as const })),
  );
  const generateBranchName = vi.fn(
    options.generateBranchName ?? (() => Effect.succeed({ branch: "test-rig/generated-branch" })),
  );
  const generateThreadTitle = vi.fn(
    options.generateTitle ?? (() => Effect.succeed({ title: "Generated title" })),
  );
  const removeWorktree = vi.fn(options.removeWorktree ?? (() => Effect.void));
  const currentBranch = vi.fn(options.currentBranch ?? (() => Effect.succeed(null)));
  const closeTerminal = vi.fn(options.closeTerminal ?? (() => Effect.void));
  const externalServices = Layer.mergeAll(
    WorktreeSetupTracker.layer,
    Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({
      get: (id) =>
        Effect.succeed(
          id === options.cloning
            ? {
                projectId: id,
                remoteUrl: "https://example.org/repo.git",
                destinationPath: "/elsewhere",
                repository: null,
                phase: "running",
                stage: "receiving",
                percent: null,
                detail: null,
                error: null,
                startedAt: project.createdAt,
                endedAt: null,
                sequence: 1,
              }
            : null,
        ),
    }),
    Layer.mock(TerminalManager.TerminalManager)({ close: closeTerminal }),
    Layer.succeed(ProjectService.ProjectService, {
      create: () => Effect.die("unused"),
      bootstrap: () => Effect.die("unused"),
      update: () => Effect.die("unused"),
      delete: () => Effect.die("unused"),
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some(harnessProject)
            : id === otherProjectId
              ? Option.some(otherProject)
              : Option.none(),
        ),
      getByWorkspaceRoot: () => Effect.succeed(Option.some(harnessProject)),
      snapshot: Effect.die("unused"),
      getShell: () => Effect.die("unused"),
      listShells: () => Effect.die("unused"),
    }),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      createWorktree,
      currentBranch,
      hasCommit: options.hasCommit ?? (() => Effect.succeed(false)),
      renameBranch,
      fetchRemote: options.fetchRemote ?? (() => Effect.void),
      remoteExists: () => Effect.succeed(true),
      remoteBranchExists: () => Effect.succeed(true),
      removeWorktree,
      deleteLocalBranch:
        options.deleteLocalBranch ?? (() => Effect.die("Unexpected branch deletion")),
      resolveRemoteTrackingCommit: () =>
        Effect.succeed({ commitSha: "remote-main-sha", remoteRefName: "origin/main" }),
    }),
    Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({ refreshLocalStatus }),
    Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
      runForThread: runSetup,
    }),
    Layer.mock(TextGeneration.TextGeneration)({
      generateThreadTitle,
      generateBranchName,
    }),
    ServerSettings.layerTest(options.serverSettings),
    makeProviderRegistryLayer(options.providers),
    options.managedFolders ??
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        folderForThread: () => Effect.succeed(Option.none()),
      }),
    TaskFolders.layerTest,
  );
  const preparationThreads =
    options.preparationThreads === undefined
      ? threadManagement
      : Layer.effect(
          ThreadManagement.ThreadManagementService,
          Effect.map(ThreadManagement.ThreadManagementService, options.preparationThreads),
        ).pipe(Layer.provide(threadManagement));
  const launch = ThreadLaunch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(externalServices, preparationThreads, receipts, IdAllocator.layer),
    ),
  );
  const projectedProjects = Layer.mock(ProjectStore.ProjectStoreV2)({
    getShell: (id) =>
      Effect.succeed(
        id === projectId
          ? Option.some({ ...harnessProject, autoPull: false, projectIcon: null })
          : id === otherProjectId
            ? Option.some({ ...otherProject, autoPull: false, projectIcon: null })
            : Option.none(),
      ),
    get: (requestedProjectId) =>
      Effect.succeed(
        requestedProjectId === projectId
          ? Option.some({
              projectId,
              title: project.title,
              workspaceRoot: harnessProject.workspaceRoot,
              defaultModelSelection: project.defaultModelSelection,
              defaultThreadEnvMode: null,
              autoPull: false,
              faviconPath: null,
              projectIcon: null,
              scripts: project.scripts,
              addedFolders: [],
              pinnedAt: null,
              archivedAt: null,
              createdAt: project.createdAt,
              updatedAt: project.updatedAt,
              deletedAt: project.deletedAt,
            })
          : Option.none(),
      ),
  });
  const titleRegeneration = ThreadTitleRegeneration.layer.pipe(
    Layer.provide(
      Layer.merge(threadManagement, externalServices).pipe(Layer.provideMerge(projectedProjects)),
    ),
  );
  return {
    layer: Layer.mergeAll(
      registry,
      launch,
      orchestrator,
      threadManagement,
      titleRegeneration,
      outbox,
      database,
      externalServices,
    ).pipe(
      Layer.provideMerge(projectedProjects),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-launch-" })),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
    createWorktree,
    currentBranch,
    removeWorktree,
    closeTerminal,
    renameBranch,
    refreshLocalStatus,
    generateBranchName,
    generateThreadTitle,
    runSetup,
  };
}

function launchInput(input: {
  readonly command: string;
  readonly thread: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchWorkspaceStrategy;
}) {
  return {
    commandId: CommandId.make(input.command),
    threadId: ThreadId.make(input.thread),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    workspaceStrategy: input.workspace ?? { type: "root" as const },
    ...(input.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${input.message}:id`),
            text: input.message,
            attachments: [],
          },
        }),
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
}

it.effect(
  "keeps a launched thread's initial tools independent of later edits to the caller",
  () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const toolOverrides = {
        mcpServers: { docs: false },
        skills: { "00000000-0000-4000-8000-000000000000": true },
      };
      const parent = yield* launches.launch({
        ...launchInput({ command: "tools-parent", thread: "tools-parent" }),
        toolOverrides,
      });
      const childInput = {
        ...launchInput({ command: "tools-child", thread: "tools-child" }),
        toolOverrides: parent.projection.thread.toolOverrides!,
      };
      const child = yield* launches.launch(childInput);
      assert.deepEqual(child.projection.thread.toolOverrides, toolOverrides);
      yield* threads.dispatch({
        type: "thread.tool-overrides.set",
        commandId: CommandId.make("change-parent"),
        threadId: parent.threadId,
        toolOverrides: {},
      });
      assert.isUndefined((yield* threads.getThreadShell(parent.threadId))?.toolOverrides);
      assert.deepEqual(
        (yield* threads.getThreadShell(child.threadId))?.toolOverrides,
        toolOverrides,
      );
      // A retry follows the original receipt, even if its parent has since changed.
      const replay = yield* launches.launch({ ...childInput, toolOverrides: {} });
      assert.deepEqual(replay.projection.thread.toolOverrides, toolOverrides);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect(
  "launches a grouped draft in one creation event and rejects group assignment on reuse",
  () => {
    const harness = makeHarness({ serverSettings: { threadGroupsEnabled: true } });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const owner = launchInput({ command: "group-owner", thread: "group-owner" });
      yield* launches.launch(owner);
      const group = { id: "delivery", name: "Delivery" };
      yield* threads.dispatch({
        type: "thread.group.set",
        threadId: owner.threadId,
        commandId: CommandId.make("group-members"),
        expectedGroup: null,
        change: { kind: "create", group },
      });
      const draft = {
        ...launchInput({ command: "group-draft", thread: "group-draft" }),
        initialGroupId: group.id,
      };
      const result = yield* launches.launch(draft);
      assert.deepEqual(result.projection.thread.group, group);
      assert.deepEqual((yield* threads.getThreadProjection(draft.threadId)).thread.group, group);
      yield* launches
        .launch({
          ...draft,
          commandId: CommandId.make("group-reuse"),
          reuseExistingThread: true,
        })
        .pipe(Effect.flip);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect.each(["resume", "prompt", "pause"] as const)(
  "commits worktree binding and %s together, refusing a stale handoff",
  (mode) => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const sink = yield* EventSink.EventSinkV2;
      const input = launchInput({
        command: "create-initial",
        thread: "worktree-handoff",
        message: "Make this change",
      });
      const threadId = input.threadId;
      yield* launches.launch(input);
      yield* waitUntil(() =>
        threads
          .getThreadProjection(threadId)
          .pipe(Effect.map((state) => state.runs[0]?.status === "starting")),
      );
      const run = (yield* threads.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            id: EventId.make("handoff-running"),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "running", startedAt: now },
          },
        ],
      });
      const messageId = MessageId.make("continue-in-worktree");
      const command = {
        type: "thread.metadata.update" as const,
        commandId: CommandId.make("move-worktree"),
        threadId,
        expectedActiveRunId: run.id,
        expectedWorktreePath: null,
        worktreePath: "/worktrees/feature",
        branch: "feature",
        ...(mode === "pause"
          ? {}
          : {
              continuation:
                mode === "resume"
                  ? { messageId, resumeRunId: run.id }
                  : { messageId, text: "Continue in the new worktree." },
            }),
      };
      const stale = yield* threads
        .dispatch({
          ...command,
          commandId: CommandId.make("stale-handoff"),
          expectedActiveRunId: RunId.make("previous-run"),
        })
        .pipe(Effect.flip);
      assert.match(String("cause" in stale ? stale.cause : stale), /another run took over/);
      assert.isNull((yield* threads.getThreadProjection(threadId)).thread.worktreePath);
      const accepted = yield* threads.dispatch(command);
      assert.isTrue(
        accepted.storedEvents.some(({ event }) => event.type === "thread.metadata-updated"),
      );
      assert.equal(
        accepted.storedEvents.filter(({ event }) => event.type === "run.created").length,
        mode === "pause" ? 0 : 1,
      );
      yield* threads.dispatch(command);
      const after = yield* threads.getThreadProjection(threadId);
      assert.equal(after.thread.worktreePath, command.worktreePath);
      assert.equal(after.runs.length, mode === "pause" ? 1 : 2);
      if (mode === "pause") return;
      const next = after.runs.find((run) => run.userMessageId === messageId);
      assert.equal(next?.status, "queued");
      const message = after.messages.find((message) => message.id === messageId);
      if (mode === "prompt") assert.equal(message?.text, "Continue in the new worktree.");
      else {
        assert.equal(message?.notification?.sourceRunId, run.id);
        assert.equal(message?.notification?.source.kind, "system");
      }
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect("rejects a new launch of an existing conversation without resetting its context", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const input = launchInput({
      command: "command:launch:original-context",
      thread: "thread:launch:original-context",
      message: "Remember the original context",
    });
    yield* launches.launch(input);
    yield* threads.streamStoredEventsFrom({ threadId: input.threadId }).pipe(
      Stream.filter(
        (stored) =>
          stored.commandId === CommandId.make(`${input.commandId}:release`) &&
          stored.event.type === "run.updated",
      ),
      Stream.runHead,
    );
    const before = yield* threads.getThreadProjection(input.threadId);
    assert.isNotNull(before.thread.activeProviderThreadId);

    const result = yield* Effect.result(
      launches.launch({
        ...input,
        commandId: CommandId.make("command:launch:stale-draft"),
        title: "Resume message mistaken for a new conversation",
        initialMessage: {
          messageId: MessageId.make("message:stale-draft"),
          text: "Do you remember the original context?",
          attachments: [],
        },
      }),
    );
    assert.equal(result._tag, "Failure");
    assert.deepEqual(yield* threads.getThreadProjection(input.threadId), before);

    // Retrying the original command remains idempotent after the thread exists.
    yield* launches.launch(input);
    assert.deepEqual(yield* threads.getThreadProjection(input.threadId), before);
  }).pipe(Effect.provide(harness.layer));
});

function waitUntil<E, R>(predicate: () => Effect.Effect<boolean, E, R>): Effect.Effect<void, E, R> {
  return Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (yield* predicate()) return;
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            setImmediate(resolve);
          }),
      );
    }
    assert.fail("Condition was not reached before timeout.");
  });
}

it.effect.each(
  (["root", "existing_worktree", "worktree"] as const).flatMap((workspaceType) =>
    [undefined, true, false].map((runSetupScript) => ({ workspaceType, runSetupScript })),
  ),
)(
  "limits automatic setup to new worktrees ($workspaceType, runSetupScript=$runSetupScript)",
  ({ workspaceType, runSetupScript }) => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const input = {
        ...launchInput({
          command: "command:launch:automatic-setup",
          thread: "thread:launch:automatic-setup",
          message: "Start in the selected checkout",
          workspace:
            workspaceType === "worktree"
              ? { type: "worktree", baseRef: "main", branch: "explicit-name" }
              : workspaceType === "existing_worktree"
                ? { type: "existing_worktree", worktreePath: "/existing-worktree" }
                : { type: "root" },
        }),
        ...(runSetupScript === undefined ? {} : { runSetupScript }),
      };
      const launched = yield* launches.launch(input);
      yield* threads.streamStoredEventsFrom({ threadId: launched.threadId }).pipe(
        Stream.filter(
          (stored) =>
            stored.commandId === CommandId.make(`${input.commandId}:release`) &&
            stored.event.type === "run.updated",
        ),
        Stream.runHead,
      );
      const shouldRunSetup = workspaceType === "worktree" && runSetupScript !== false;
      assert.equal(harness.runSetup.mock.calls.length, shouldRunSetup ? 1 : 0);
      assert.equal(harness.createWorktree.mock.calls.length, workspaceType === "worktree" ? 1 : 0);
      if (shouldRunSetup) {
        assert.equal(harness.runSetup.mock.calls[0]?.[0]?.worktreePath, "/repo-worktrees/feature");
      }
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(projection.runs[0]?.status, "starting");
      assert.equal(
        projection.thread.worktreePath,
        workspaceType === "worktree"
          ? "/repo-worktrees/feature"
          : workspaceType === "existing_worktree"
            ? "/existing-worktree"
            : null,
      );
      assert.lengthOf(
        yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)),
        1,
      );
      if (workspaceType === "worktree" && runSetupScript === false) {
        const setup = yield* tracker.get(launched.threadId);
        assert.equal(setup?.stages.find((stage) => stage.id === "setup-script")?.status, "skipped");
      }
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect.each(
  (["new", "existing"] as const).flatMap((target) =>
    (["user", "agent"] as const).map((createdBy) => ({ target, createdBy })),
  ),
)(
  "attributes $createdBy-configured automations in $target threads without changing their prompt",
  ({ target, createdBy }) => {
    const harness = makeHarness();
    const scheduledTasks = ScheduledTasks.layer.pipe(
      Layer.provide(Layer.mergeAll(harness.layer, NodeCrypto.layer, Scheduler.layer)),
    );
    return Effect.gen(function* () {
      const tasks = yield* ScheduledTasks.ScheduledTaskService;
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const existing =
        target === "existing"
          ? yield* launches.launch(
              launchInput({ command: "command:existing", thread: "thread:existing" }),
            )
          : null;
      const { task } = yield* tasks.upsert({
        id: ScheduledTaskId.make("scheduled-task:attribution"),
        title: "Daily audit",
        prompt: "Audit performance and crashes.",
        enabled: false,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        threadId: existing?.threadId ?? null,
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy,
        creationSource: createdBy === "agent" ? "mcp" : "web",
      });
      const result = yield* tasks.runNow({ id: task.id });
      assert.equal(result.task.lastRunStatus, "succeeded");
      const projectThreads = yield* threads.listProjectThreads({
        projectId,
        includeSubagents: false,
      });
      const thread =
        projectThreads.find((candidate) => candidate.id === existing?.threadId) ??
        projectThreads[0];
      assert.isDefined(thread);
      const projection = yield* threads.getThreadProjection(thread!.id);
      // Encoding the persisted projection exercises both message and turn-item wire schemas.
      const wire = yield* encodeThreadProjection(projection);
      assert.equal(wire.messages[0]?.text, task.prompt);
      assert.equal(wire.messages[0]?.scheduledTaskId, task.id);
      assert.equal(wire.messages[0]?.createdBy, createdBy);
      const turnItem = wire.turnItems.find((item) => item.type === "user_message");
      assert.equal(turnItem?.text, task.prompt);
      assert.equal(turnItem?.scheduledTaskId, task.id);
    }).pipe(Effect.provide(Layer.mergeAll(harness.layer, scheduledTasks)));
  },
);

it.effect("retains automation and sender attribution while a message waits in the queue", () => {
  const harness = makeHarness({ runSetup: () => Effect.never });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const launched = yield* launches.launch(
      launchInput({
        command: "command:automation:queue",
        thread: "thread:automation:queue",
        message: "First message",
        workspace: { type: "worktree", baseRef: "main" },
      }),
    );
    const scheduledTaskId = ScheduledTaskId.make("scheduled-task:queued");
    const senderThreadId = ThreadId.make("thread:agent-sender");
    const queued = yield* threads.sendToThread({
      projectId,
      commandId: CommandId.make("command:automation:queued"),
      threadId: launched.threadId,
      messageId: MessageId.make("message:automation:queued"),
      scheduledTaskId,
      senderThreadId,
      text: "Run the audit",
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.equal(queued.delivery, "queued");
    const projection = yield* threads.getThreadProjection(launched.threadId);
    const message = projection.messages.find((item) => item.id === queued.message.id);
    assert.equal(message?.scheduledTaskId, scheduledTaskId);
    assert.equal(message?.senderThreadId, senderThreadId);
    assert.equal(message?.text, "Run the audit");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("returns a visible preparing message while provisioning is still blocked", () =>
  Effect.gen(function* () {
    const worktreeEntered = yield* Deferred.make<void>();
    const allowWorktree = yield* Deferred.make<void>();
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      createWorktree: () =>
        Deferred.succeed(worktreeEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowWorktree)),
          Effect.as({
            worktree: { path: "/repo-worktrees/feature", refName: "feature", headSha: "abc" },
          } as never),
        ),
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:launch:blocked",
        thread: "thread:launch:blocked",
        message: "Build the feature",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch(input);
      assert.equal(launched.projection.messages[0]?.text, "Build the feature");
      assert.equal(launched.projection.runs[0]?.status, "preparing");
      assert.equal(
        launched.projection.turnItems.find((item) => item.type === "command_execution")?.status,
        "running",
      );
      yield* Deferred.await(worktreeEntered);
      let current = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(
        current.turnItems.find((item) => item.type === "command_execution")?.title,
        "Preparing worktree",
      );
      yield* Deferred.succeed(allowWorktree, undefined);
      const entered = yield* Deferred.await(setupEntered).pipe(
        Effect.timeoutOption(Duration.seconds(2)),
      );
      if (Option.isNone(entered)) {
        current = yield* threads.getThreadProjection(launched.threadId);
        assert.fail(
          `Setup was not reached; run=${current.runs[0]?.status ?? "missing"}, worklog=${current.turnItems.find((item) => item.type === "command_execution")?.title ?? "missing"}.`,
        );
      }
      current = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(
        current.turnItems.find((item) => item.type === "command_execution")?.title,
        "Starting setup script",
      );
      const prematureEffects = yield* outbox.listByCommandId(
        CommandId.make("command:launch:blocked:initial-message"),
      );
      assert.isEmpty(prematureEffects);
      yield* Deferred.succeed(allowSetup, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("provisions independent launches concurrently instead of behind a global semaphore", () =>
  Effect.gen(function* () {
    const setupCount = yield* Ref.make(0);
    const bothEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Ref.updateAndGet(setupCount, (count) => count + 1).pipe(
          Effect.tap((count) =>
            count === 2 ? Deferred.succeed(bothEntered, undefined) : Effect.void,
          ),
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const results = yield* Effect.all(
        [
          launches.launch(
            launchInput({
              command: "command:launch:concurrent-a",
              thread: "thread:launch:concurrent-a",
              message: "First",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          ),
          launches.launch(
            launchInput({
              command: "command:launch:concurrent-b",
              thread: "thread:launch:concurrent-b",
              message: "Second",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );
      assert.deepEqual(
        results.map((result) => result.projection.runs[0]?.status),
        ["preparing", "preparing"],
      );
      yield* Deferred.await(bothEntered);
      assert.equal(yield* Ref.get(setupCount), 2);
      yield* Deferred.succeed(allowSetup, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each(["auto", "approval-required", "plan"] as const)(
  "checks a launched thread's current permissions after checkout (%s)",
  (mode) =>
    Effect.gen(function* () {
      const checkout = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const harness = makeHarness({
        createWorktree: () =>
          Deferred.succeed(checkout, undefined).pipe(
            Effect.andThen(Deferred.await(finish)),
            Effect.as({
              worktree: { path: "/repo-worktrees/feature", refName: "feature", headSha: "abc" },
            } as never),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const { threadId } = yield* launches.launch({
          ...launchInput({
            command: "launch-before-mode-change",
            thread: "launch-before-mode-change",
            message: "Start in the new checkout",
            workspace: { type: "worktree", baseRef: "main", branch: "feature" },
          }),
          runSetupScript: true,
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* Deferred.await(checkout);
        const change = { threadId, commandId: CommandId.make("change-while-checking-out") };
        yield* threads.dispatch(
          mode === "plan"
            ? { ...change, type: "thread.interaction-mode.set", interactionMode: mode }
            : { ...change, type: "thread.runtime-mode.set", runtimeMode: mode },
        );
        yield* Deferred.succeed(finish, undefined);
        yield* waitUntil(() =>
          threads
            .getThreadProjection(threadId)
            .pipe(Effect.map(({ runs }) => runs[0]?.status === "starting")),
        );
        assert.lengthOf(harness.runSetup.mock.calls, mode === "auto" ? 1 : 0);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect.each(["release", "fail", "stop"] as const)(
  "keeps accepted worktree preparation independent of the launching run (%s)",
  (outcome) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<boolean>();
      const finish = yield* Deferred.make<void>();
      const harness = makeHarness({
        runSetup: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, (yield* DispatchModeLimit) !== undefined);
            yield* Deferred.await(finish);
            if (outcome === "fail") return yield* Effect.fail(new Error("setup failed") as never);
            return { status: "no-script" as const };
          }),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const parent = yield* launches.launch(
          launchInput({
            command: "launch-parent",
            thread: "parent",
            message: "Start independent work",
          }),
        );
        const child = yield* launches
          .launch({
            ...launchInput({
              command: "launch-child",
              thread: "child",
              message: "Prepare a checkout",
              workspace: { type: "worktree", baseRef: "main", branch: "child" },
            }),
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(
            provideDispatchModeLimit(
              {
                threadId: parent.threadId,
                providerInstanceId: modelSelection.instanceId,
              },
              parent.projection.thread,
            ),
          );
        assert.isFalse(yield* Deferred.await(entered));
        yield* threads.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop-parent"),
          threadId: parent.threadId,
        });
        if (outcome === "stop") {
          yield* threads.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("stop-child"),
            threadId: child.threadId,
          });
        }
        yield* Deferred.succeed(finish, undefined);
        yield* waitUntil(() =>
          threads
            .getThreadProjection(child.threadId)
            .pipe(Effect.map(({ runs }) => runs[0]?.status !== "preparing")),
        );
        const projection = yield* threads.getThreadProjection(child.threadId);
        assert.equal(
          projection.runs[0]?.status,
          outcome === "release" ? "starting" : outcome === "fail" ? "failed" : "interrupted",
        );
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        assert.lengthOf(
          yield* outbox.listByCommandId(CommandId.make("launch-child:release")),
          outcome === "release" ? 1 : 0,
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("enqueues provider work only after setup has been initiated", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({
            status: "started" as const,
            async: false,
            scriptId: "setup",
            scriptName: "Setup",
            scriptCommand: "vp install",
            terminalId: "setup",
            cwd: "/repo",
          }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:launch:release",
        thread: "thread:launch:release",
        message: "Start after setup",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch(input);
      yield* Deferred.await(setupEntered);
      assert.isEmpty(
        yield* outbox.listByCommandId(CommandId.make("command:launch:release:release")),
      );
      yield* Deferred.succeed(allowSetup, undefined);
      yield* waitUntil(() =>
        outbox
          .listByCommandId(CommandId.make("command:launch:release:release"))
          .pipe(Effect.map((effects) => effects.length === 1)),
      );
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(projection.runs[0]?.status, "starting");
      assert.equal(projection.checkpointScopes[0]?.cwd, "/repo-worktrees/feature");
      assert.equal(
        projection.turnItems.find((item) => item.type === "command_execution")?.status,
        "completed",
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect(
  "queues follow-up messages behind preparation and checkpoints them in the final workspace",
  () =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const failSetup = yield* Deferred.make<void>();
      const harness = makeHarness({
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(failSetup)),
            Effect.andThen(Effect.fail(new Error("setup failed") as never)),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const launched = yield* launches.launch(
          launchInput({
            command: "command:launch:queued-during-preparation",
            thread: "thread:launch:queued-during-preparation",
            message: "Prepare the workspace",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        yield* Deferred.await(setupEntered);

        const followUp = yield* threads.sendToThread({
          projectId,
          commandId: CommandId.make("command:launch:queued-follow-up"),
          threadId: launched.threadId,
          messageId: MessageId.make("message:launch:queued-follow-up"),
          text: "Run after preparation",
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "web",
        });
        assert.equal(followUp.delivery, "queued");
        assert.equal(followUp.run.status, "queued");
        assert.equal(
          (yield* threads.getThreadRecords(launched.threadId, ["nodes"])).nodes.find(
            (node) => node.runId === followUp.run.id && node.kind === "root_turn",
          )?.checkpointScopeId,
          null,
        );

        yield* Deferred.succeed(failSetup, undefined);
        yield* waitUntil(() =>
          threads
            .getThreadProjection(launched.threadId)
            .pipe(
              Effect.map(
                (projection) =>
                  projection.runs.find((run) => run.id === followUp.run.id)?.status === "starting",
              ),
            ),
        );

        const projection = yield* threads.getThreadProjection(launched.threadId);
        const rootNode = projection.nodes.find(
          (node) => node.runId === followUp.run.id && node.kind === "root_turn",
        );
        assert.isNotNull(rootNode?.checkpointScopeId);
        assert.equal(
          projection.checkpointScopes.find((scope) => scope.id === rootNode?.checkpointScopeId)
            ?.cwd,
          "/repo-worktrees/feature",
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect.each([" /COMPACT ", "/logout"])(
  "uses the first conversation message for a title after %s",
  (nativeCommand) =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const launched = yield* launches.launch({
          ...launchInput({
            command: "compact-title",
            thread: "compact-title-thread",
            message: nativeCommand,
          }),
          generateTitle: true,
        });
        assert.isUndefined(
          (yield* threads.getThreadProjection(launched.threadId)).thread.titleRegeneration,
        );
        assert.isFalse(
          (yield* outbox.listByCommandId(CommandId.make("compact-title:initial-message"))).some(
            (effect) => effect.request.type === "thread-title.generate",
          ),
        );
        const commandId = CommandId.make("compact-title-conversation");
        const messageId = MessageId.make("compact-title-conversation-message");
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId,
          threadId: launched.threadId,
          messageId,
          createdBy: "user",
          creationSource: "web",
          text: "Fix the failing parser",
          attachments: [],
          dispatchMode: { type: "defer_start" },
        });
        assert.equal(
          (yield* threads.getThreadProjection(launched.threadId)).thread.titleRegeneration
            ?.requestId,
          commandId,
        );
        assert.deepEqual(
          (yield* outbox.listByCommandId(commandId))
            .filter((effect) => effect.request.type === "thread-title.generate")
            .map((effect) => effect.request),
          [{ type: "thread-title.generate", kind: { type: "initial", messageId } }],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("keeps native maintenance commands out of steering and restart messages", () =>
  Effect.gen(function* () {
    const harness = makeHarness();
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      for (const scenario of [
        {
          name: "compact-steer",
          first: "Fix the parser",
          next: " /COMPACT ",
          mode: "steer_active",
        },
        {
          name: "compact-restart",
          first: "Fix the parser",
          next: "/compact",
          mode: "restart_active",
        },
        {
          name: "logout-steer",
          first: "Fix the parser",
          next: "/logout",
          mode: "steer_active",
        },
        {
          name: "logout-restart",
          first: "Fix the parser",
          next: "/logout",
          mode: "restart_active",
        },
        {
          name: "steer-logout",
          first: "/logout",
          next: "Continue with the parser",
          mode: "steer_active",
        },
        // Steering into a running /compact stops it and sends the message next; see
        // SteeringCompletion.integration.test.ts.
      ] as const) {
        const launched = yield* launches.launch(
          launchInput({
            command: `${scenario.name}:launch`,
            thread: scenario.name,
            message: scenario.first,
          }),
        );
        const before = yield* threads.getThreadProjection(launched.threadId);
        const targetRun = before.runs[0];
        if (targetRun === undefined) return yield* Effect.die("Launch must create a run");
        const commandId = CommandId.make(`${scenario.name}:message`);
        const failure = yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId,
            threadId: launched.threadId,
            messageId: MessageId.make(`${scenario.name}:message`),
            createdBy: "user",
            creationSource: "web",
            text: scenario.next,
            attachments: [],
            dispatchMode: { type: scenario.mode, targetRunId: targetRun.id },
          })
          .pipe(Effect.flip);
        assert.include(
          String(failure.cause).toLowerCase(),
          scenario.name.includes("logout") ? "sign" : "context compaction",
        );
        const after = yield* threads.getThreadProjection(launched.threadId);
        assert.deepEqual(after.messages, before.messages);
        assert.deepEqual(after.thread.titleRegeneration, before.thread.titleRegeneration);
        assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
      }
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("arms durable title generation after accepting the first message", () =>
  Effect.gen(function* () {
    const harness = makeHarness({
      generateTitle: (input) =>
        Effect.succeed({
          title: input.previousTitle === undefined ? "Generated title" : "Regenerated title",
        }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
      const input = {
        ...launchInput({
          command: "command:launch:title-generation",
          thread: "thread:launch:title-generation",
          message: "Generate my title",
        }),
        title: "Generate my title",
        generateTitle: true,
      };
      const launched = yield* launches.launch(input);
      const generationCommandId = CommandId.make("command:launch:title-generation:initial-message");

      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(projection.thread.title, "Generate my title");
      assert.equal(projection.thread.titleRegeneration?.requestId, generationCommandId);
      assert.deepEqual(
        (yield* outbox.listByCommandId(generationCommandId)).map((effect) => effect.request),
        [
          {
            type: "thread-title.generate",
            kind: { type: "initial", messageId: MessageId.make("Generate my title:id") },
          },
        ],
      );
      yield* titleRegeneration.execute({
        threadId: launched.threadId,
        requestId: generationCommandId,
        kind: { type: "initial", messageId: MessageId.make("Generate my title:id") },
      });
      const generated = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(generated.thread.title, "Generated title");
      assert.deepEqual(
        harness.generateThreadTitle.mock.calls[0]?.[0]?.modelSelection,
        DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      );

      const manualRequestId = CommandId.make("command:title-generation:manual");
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: manualRequestId,
        threadId: launched.threadId,
        regenerateTitle: true,
      });
      assert.deepEqual(
        (yield* outbox.listByCommandId(manualRequestId)).map((effect) => effect.request),
        [{ type: "thread-title.generate", kind: { type: "regenerate" } }],
      );
      yield* titleRegeneration.execute({
        threadId: launched.threadId,
        requestId: manualRequestId,
        kind: { type: "regenerate" },
      });
      const regenerated = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(regenerated.thread.title, "Regenerated title");
      assert.equal(
        harness.generateThreadTitle.mock.calls[1]?.[0]?.previousTitle,
        "Generated title",
      );

      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("command:title-generation:user-rename"),
        threadId: launched.threadId,
        title: "Keep my title",
      });
      const renamed = yield* threads.getThreadProjection(launched.threadId);
      yield* TestClock.adjust(Duration.seconds(1));
      yield* threads.dispatch({
        type: "thread.title.regeneration.complete",
        commandId: CommandId.make("command:title-generation:stale-completion"),
        threadId: launched.threadId,
        requestId: generationCommandId,
        title: "Stale generated title",
      });
      const afterStaleCompletion = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(afterStaleCompletion.thread.title, "Keep my title");
      assert.equal(
        DateTime.toEpochMillis(afterStaleCompletion.thread.updatedAt),
        DateTime.toEpochMillis(renamed.thread.updatedAt),
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("does not update a reused thread title when the initial message is rejected", () =>
  Effect.gen(function* () {
    const harness = makeHarness();
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:launch:reused-title-failure");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:launch:reused-title-failure:create"),
        threadId,
        projectId,
        title: "Original title",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const commandId = CommandId.make("command:launch:reused-title-failure");
      const failed = yield* launches
        .launch({
          ...launchInput({
            command: commandId,
            thread: threadId,
            message: "Generate a provisional title",
          }),
          reuseExistingThread: true,
          title: "Generate a provisional title",
          generateTitle: true,
          modelSelection: {
            instanceId: ProviderInstanceId.make("missing-provider"),
            model: "missing-model",
          },
        })
        .pipe(Effect.exit);

      assert.isTrue(Exit.isFailure(failed));
      const projection = yield* threads.getThreadProjection(threadId);
      assert.equal(projection.thread.title, "Original title");
      assert.isUndefined(projection.thread.titleRegeneration);
      assert.isEmpty(projection.messages);
      assert.isEmpty(yield* outbox.listByCommandId(CommandId.make(`${commandId}:initial-message`)));
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("generates an initial title for an attachment-only message", () =>
  Effect.gen(function* () {
    const harness = makeHarness();
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
      const messageId = MessageId.make("message:image-only");
      const input = {
        ...launchInput({
          command: "command:launch:image-only",
          thread: "thread:launch:image-only",
        }),
        title: "Image: screenshot.png",
        generateTitle: true,
        initialMessage: {
          messageId,
          text: "",
          attachments: [
            {
              type: "image" as const,
              id: "attachment-image-only",
              name: "screenshot.png",
              mimeType: "image/png",
              sizeBytes: 128,
            },
          ],
        },
      };

      const launched = yield* launches.launch(input);
      yield* titleRegeneration.execute({
        threadId: launched.threadId,
        requestId: CommandId.make("command:launch:image-only:initial-message"),
        kind: { type: "initial", messageId },
      });

      assert.equal(harness.generateThreadTitle.mock.calls[0]?.[0]?.message, "");
      assert.equal(
        harness.generateThreadTitle.mock.calls[0]?.[0]?.attachments?.[0]?.name,
        "screenshot.png",
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("uses the available source control writer for generated worktree branches", () =>
  Effect.gen(function* () {
    const writerInstanceId = ProviderInstanceId.make("source-control-writer");
    const writerModelSelection = {
      instanceId: writerInstanceId,
      model: "branch-writer-model",
    } as const;
    const harness = makeHarness({
      serverSettings: {
        providerInstances: {
          [writerInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            config: {},
          },
        },
        sourceControlWriterModelSelection: writerModelSelection,
      },
      providers: [
        {
          instanceId: writerInstanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-07-28T00:00:00.000Z",
          availability: "available",
          models: [],
          slashCommands: [],
          skills: [],
        },
      ],
    });

    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.launch(
        launchInput({
          command: "command:launch:source-control-writer",
          thread: "thread:launch:source-control-writer",
          message: "Generate a branch with the configured writer",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* waitUntil(() => Effect.sync(() => harness.generateBranchName.mock.calls.length === 1));
      assert.deepEqual(
        harness.generateBranchName.mock.calls[0]?.[0]?.modelSelection,
        writerModelSelection,
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("falls back when the source control writer is unavailable", () =>
  Effect.gen(function* () {
    const writerInstanceId = ProviderInstanceId.make("missing-source-control-writer");
    const harness = makeHarness({
      serverSettings: {
        providerInstances: {
          [writerInstanceId]: {
            driver: ProviderDriverKind.make("missing-driver"),
            config: {},
          },
        },
        sourceControlWriterModelSelection: {
          instanceId: writerInstanceId,
          model: "missing-branch-writer-model",
        },
      },
      providers: [],
    });

    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.launch(
        launchInput({
          command: "command:launch:source-control-writer-fallback",
          thread: "thread:launch:source-control-writer-fallback",
          message: "Generate a branch with the available writer",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* waitUntil(() => Effect.sync(() => harness.generateBranchName.mock.calls.length === 1));
      assert.deepEqual(
        harness.generateBranchName.mock.calls[0]?.[0]?.modelSelection,
        DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("runs a Scratch thread launched at the root in its own folder", () =>
  Effect.gen(function* () {
    // Only `projectId` stands in for the Scratch project here.
    const claimed: Array<{ readonly threadId: ThreadId; readonly text: string }> = [];
    const harness = makeHarness({
      managedFolders: Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        folderForThread: (input) =>
          Effect.sync(() => {
            if (input.projectId !== projectId) return Option.none();
            claimed.push({ threadId: input.threadId, text: input.text });
            return Option.some(`/scratch/folder-${claimed.length}`);
          }),
      }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:launch:scratch",
        thread: "thread:launch:scratch",
        message: "Convert these PNGs",
      });
      const launched = yield* launches.launch(input);
      assert.deepEqual(claimed, [{ threadId: launched.threadId, text: "Convert these PNGs" }]);
      assert.equal(launched.projection.thread.worktreePath, "/scratch/folder-1");
      yield* threads.streamStoredEventsFrom({ threadId: launched.threadId }).pipe(
        Stream.filter(
          (stored) =>
            stored.commandId === CommandId.make(`${input.commandId}:release`) &&
            stored.event.type === "run.updated",
        ),
        Stream.runHead,
      );
      assert.equal(harness.runSetup.mock.calls.length, 0);
      assert.equal(harness.createWorktree.mock.calls.length, 0);

      // A retry replays the first attempt and claims no second folder.
      const retried = yield* launches.launch(input);
      assert.isTrue(retried.resumed);
      assert.lengthOf(claimed, 1);
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.worktreePath,
        "/scratch/folder-1",
      );

      const other = yield* launches.launch({
        ...launchInput({
          command: "command:launch:scratch-other",
          thread: "thread:launch:scratch-other",
          message: "Elsewhere",
        }),
        projectId: otherProjectId,
      });
      assert.lengthOf(claimed, 1);
      assert.isNull(other.projection.thread.worktreePath);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect(
  "a Scratch launch retried between thread creation and message acceptance keeps its folder",
  () =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "scratch:retry",
        thread: "thread:scratch:retry",
        message: "Check the files",
      });
      const folder = "/scratch/first";
      // The creator stopped here. Only thread.create has a receipt.
      yield* threads.dispatch({
        type: "thread.create",
        commandId: input.commandId,
        threadId: input.threadId,
        projectId,
        title: input.title,
        modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        branch: null,
        worktreePath: folder,
        createdBy: input.createdBy,
        creationSource: input.creationSource,
      });
      const { threadId, resumed } = yield* launches.launch(input);
      assert.isTrue(resumed);
      yield* threads.streamStoredEventsFrom({ threadId, eventType: "run.updated" }).pipe(
        Stream.filter(
          ({ event }) => event.type === "run.updated" && event.payload.status === "starting",
        ),
        Stream.runHead,
      );
      const result = yield* threads.getThreadProjection(threadId);
      assert.equal(result.thread.worktreePath, folder);
      assert.equal(result.checkpointScopes[0]?.cwd, folder);
      assert.lengthOf(result.runs, 1);
      assert.deepEqual(result.runs[0]?.workspacePreparation, {
        type: "existing_worktree",
        worktreePath: folder,
      });
    }).pipe(
      Effect.provide(
        makeHarness({
          workspaceRoot: "/scratch",
          managedFolders: Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            folderForThread: () => Effect.die("A retry cannot allocate a second folder"),
          }),
        }).layer,
      ),
    ),
);

it.effect("records the checked-out branch for a root launch that names none", () =>
  Effect.gen(function* () {
    const harness = makeHarness({ currentBranch: () => Effect.succeed("feature/current") });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const prepared = (input: ReturnType<typeof launchInput>, threadId: ThreadId) =>
        threads.streamStoredEventsFrom({ threadId }).pipe(
          Stream.filter(
            (stored) =>
              stored.commandId === CommandId.make(`${input.commandId}:release`) &&
              stored.event.type === "run.updated",
          ),
          Stream.runHead,
          Effect.andThen(threads.getThreadProjection(threadId)),
        );

      const fresh = launchInput({
        command: "command:launch:root-branch",
        thread: "thread:launch:root-branch",
        message: "Work on the checkout",
      });
      const launched = yield* launches.launch(fresh);
      const freshThread = (yield* prepared(fresh, launched.threadId)).thread;
      assert.equal(freshThread.branch, "feature/current");
      assert.isNull(freshThread.worktreePath);

      // The first message into an existing empty thread takes the same path.
      const reusedId = ThreadId.make("thread:launch:root-branch-reused");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:launch:root-branch-reused:create"),
        threadId: reusedId,
        projectId,
        title: "New thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const reused = {
        ...launchInput({
          command: "command:launch:root-branch-reused",
          thread: reusedId,
          message: "Continue here",
        }),
        reuseExistingThread: true,
      };
      yield* launches.launch(reused);
      assert.equal((yield* prepared(reused, reusedId)).thread.branch, "feature/current");
      assert.deepEqual(harness.currentBranch.mock.calls, [
        [project.workspaceRoot],
        [project.workspaceRoot],
      ]);

      // An explicit branch from the client wins without a lookup.
      const explicit = launchInput({
        command: "command:launch:root-explicit",
        thread: "thread:launch:root-explicit",
        message: "Stay on main",
        workspace: { type: "root", branch: "main" },
      });
      const explicitLaunch = yield* launches.launch(explicit);
      assert.equal((yield* prepared(explicit, explicitLaunch.threadId)).thread.branch, "main");
      assert.lengthOf(harness.currentBranch.mock.calls, 2);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("names the worktree itself when the client provides no branch", () =>
  Effect.gen(function* () {
    const harness = makeHarness();
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:server-named-branch",
          thread: "thread:launch:server-named-branch",
          message: "Build the feature",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* waitUntil(() => Effect.sync(() => harness.createWorktree.mock.calls.length === 1));
      assert.match(
        harness.createWorktree.mock.calls[0]?.[0]?.newRefName ?? "",
        /^test-rig\/_worktree\/[0-9a-f]{8}$/u,
      );
      yield* waitUntil(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(
            Effect.map((projection) => projection.thread.branch === "test-rig/generated-branch"),
          ),
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each(["test-rig", "test-rig/_worktree"])(
  "flattens only server-invented worktree refs when %s already exists",
  (conflictingBranch) =>
    Effect.gen(function* () {
      const claimed = yield* Deferred.make<string | null>();
      const harness = makeHarness({
        hasCommit: ({ refName }) => Effect.succeed(refName === `refs/heads/${conflictingBranch}`),
        createWorktree: (input) =>
          Deferred.succeed(claimed, input.newRefName ?? null).pipe(
            Effect.as({
              worktree: {
                path: "/repo-worktrees/flat",
                refName: input.newRefName ?? input.refName,
              },
            }),
          ),
      });
      yield* Effect.gen(function* () {
        yield* (yield* ThreadLaunch.ThreadLaunchService).launch(
          launchInput({
            command: `command:flat:${conflictingBranch}`,
            thread: `thread:flat:${conflictingBranch}`,
            message: "Start isolated work",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        assert.match((yield* Deferred.await(claimed)) ?? "", /^test-rig-_worktree-[0-9a-f]{8}$/u);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("passes an explicitly requested branch through without collision rewriting", () =>
  Effect.gen(function* () {
    const claimed = yield* Deferred.make<string | null>();
    const requested = "test-rig/_worktree/deadbeef";
    const harness = makeHarness({
      hasCommit: () => Effect.succeed(true),
      createWorktree: (input) =>
        Deferred.succeed(claimed, input.newRefName ?? null).pipe(
          Effect.andThen(
            Effect.fail(
              new GitCommandError({
                operation: "createWorktree",
                command: "git",
                cwd: "/repo",
                detail: "namespace collision",
              }),
            ),
          ),
        ),
    });
    yield* Effect.gen(function* () {
      yield* (yield* ThreadLaunch.ThreadLaunchService).launch(
        launchInput({
          command: "command:explicit-collision",
          thread: "thread:explicit-collision",
          message: "Use the exact branch",
          workspace: { type: "worktree", baseRef: "main", branch: requested },
        }),
      );
      assert.equal(yield* Deferred.await(claimed), requested);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each([false, true])(
  "refreshes a late automatic rename after the turn ends, preserving metadata on refresh failure=%s",
  (refreshFails) =>
    Effect.gen(function* () {
      const generationStarted = yield* Deferred.make<void>();
      const finishGeneration = yield* Deferred.make<void>();
      const refreshed = yield* Deferred.make<void>();
      const temporaryBranch = "test-rig/_worktree/abcd1234";
      let checkedOutBranch = temporaryBranch;
      let cachedBranch = temporaryBranch;
      const harness = makeHarness({
        generateBranchName: () =>
          Deferred.succeed(generationStarted, undefined).pipe(
            Effect.andThen(Deferred.await(finishGeneration)),
            Effect.as({ branch: "test-rig/late-name" }),
          ),
        renameBranch: (input) =>
          Effect.sync(() => {
            checkedOutBranch = input.newBranch;
            return { branch: input.newBranch };
          }),
        refreshLocalStatus: () =>
          Effect.gen(function* () {
            if (refreshFails) return yield* Effect.die("status unavailable");
            cachedBranch = checkedOutBranch;
            return {
              isRepo: true,
              hasPrimaryRemote: false,
              isDefaultRef: false,
              refName: cachedBranch,
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            };
          }).pipe(Effect.ensuring(Deferred.succeed(refreshed, undefined))),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const sink = yield* EventSink.EventSinkV2;
        const launched = yield* launches.launch(
          launchInput({
            command: `command:launch:late-rename:${refreshFails}`,
            thread: `thread:launch:late-rename:${refreshFails}`,
            message: "Finish before naming",
            workspace: { type: "worktree", baseRef: "main", branch: temporaryBranch },
          }),
        );
        yield* Deferred.await(generationStarted);
        yield* tracker.stream(launched.threadId).pipe(
          Stream.filter(
            (snapshot) =>
              snapshot?.stages.some((stage) => stage.id === "agent" && stage.status === "done") ===
              true,
          ),
          Stream.runHead,
        );
        const projection = yield* threads.getThreadProjection(launched.threadId);
        const run = projection.runs[0]!;
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make(`event:late-rename:completed:${refreshFails}`),
              type: "run.updated",
              threadId: launched.threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
        assert.equal(cachedBranch, temporaryBranch);
        assert.equal(harness.refreshLocalStatus.mock.calls.length, 0);
        yield* Deferred.succeed(finishGeneration, undefined);
        yield* Deferred.await(refreshed);
        const renamed = yield* threads.getThreadProjection(launched.threadId);
        assert.equal(renamed.runs[0]?.status, "completed");
        assert.equal(renamed.thread.branch, "test-rig/late-name");
        assert.equal(checkedOutBranch, "test-rig/late-name");
        assert.equal(cachedBranch, refreshFails ? temporaryBranch : "test-rig/late-name");
        assert.deepEqual(harness.refreshLocalStatus.mock.calls, [
          ["/repo-worktrees/feature", { onlyIfBranchChanged: true }],
        ]);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("renames a temporary t3code/<hash> branch off the provisioning critical path", () =>
  Effect.gen(function* () {
    const branchNameStarted = yield* Deferred.make<void>();
    const allowBranchName = yield* Deferred.make<void>();
    const harness = makeHarness({
      createWorktree: (input) =>
        Effect.succeed({
          worktree: { path: "/repo-worktrees/temp", refName: input.newRefName, headSha: "abc" },
        } as never),
      generateBranchName: () =>
        Deferred.succeed(branchNameStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowBranchName)),
          Effect.as({ branch: "test-rig/generated-branch" }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:temp-branch",
          thread: "thread:launch:temp-branch",
          message: "Build the feature",
          workspace: { type: "worktree", baseRef: "main", branch: "t3code/abcd1234" },
        }),
      );
      yield* Deferred.await(branchNameStarted);
      assert.equal(harness.createWorktree.mock.calls[0]?.[0]?.newRefName, "t3code/abcd1234");
      yield* waitUntil(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(Effect.map((projection) => projection.runs[0]?.status === "starting")),
      );
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.branch,
        "t3code/abcd1234",
      );
      yield* Deferred.succeed(allowBranchName, undefined);
      yield* waitUntil(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(
            Effect.map((projection) => projection.thread.branch === "test-rig/generated-branch"),
          ),
      );
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: "/repo-worktrees/temp",
        oldBranch: "t3code/abcd1234",
        newBranch: "test-rig/generated-branch",
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("captures the naming policy before generation and ignores the temporary namespace", () =>
  Effect.gen(function* () {
    const generationStarted = yield* Deferred.make<void>();
    const finishGeneration = yield* Deferred.make<void>();
    const renamed = yield* Deferred.make<void>();
    const harness = makeHarness({
      serverSettings: { branchNamePrefix: "example/team" },
      generateBranchName: (input) =>
        Deferred.succeed(generationStarted, undefined).pipe(
          Effect.andThen(Deferred.await(finishGeneration)),
          Effect.as({ branch: `${input.naming!.prefix}/fix-reconnect` }),
        ),
      renameBranch: (input) =>
        Deferred.succeed(renamed, undefined).pipe(Effect.as({ branch: input.newBranch })),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* launches.launch(
        launchInput({
          command: "command:launch:configured-prefix",
          thread: "thread:launch:configured-prefix",
          message: "Fix reconnect",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* Deferred.await(generationStarted);
      const temporaryBranch = harness.createWorktree.mock.calls[0]?.[0]?.newRefName ?? "";
      assert.match(temporaryBranch, /^test-rig\/_worktree\/[0-9a-f]{8}$/u);
      yield* settings.updateSettings({ branchNamePrefix: "changed" });
      yield* Deferred.succeed(finishGeneration, undefined);
      yield* Deferred.await(renamed);
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: "/repo-worktrees/feature",
        oldBranch: temporaryBranch,
        newBranch: "example/team/fix-reconnect",
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("preserves custom exact branch names without adding the temporary prefix", () =>
  Effect.gen(function* () {
    const renamed = yield* Deferred.make<void>();
    const harness = makeHarness({
      serverSettings: {
        branchNamingMode: "custom",
        branchNamePrefix: "",
        branchNameInstructions: "Use the exact issue identifier without a prefix.",
      },
      generateBranchName: () => Effect.succeed({ branch: "LOO-22" }),
      renameBranch: (input) =>
        Deferred.succeed(renamed, undefined).pipe(Effect.as({ branch: input.newBranch })),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.launch(
        launchInput({
          command: "command:launch:custom-exact-branch",
          thread: "thread:launch:custom-exact-branch",
          message: "Fix the issue",
          workspace: {
            type: "existing_worktree",
            worktreePath: "/repo-worktrees/feature",
            branch: "example/team/_worktree/abcd1234",
          },
        }),
      );
      yield* Deferred.await(renamed);
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: "/repo-worktrees/feature",
        oldBranch: "example/team/_worktree/abcd1234",
        newBranch: "LOO-22",
        exactName: true,
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("keeps an explicit branch name instead of generating one", () =>
  Effect.gen(function* () {
    const harness = makeHarness();
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.launch(
        launchInput({
          command: "command:launch:explicit-branch",
          thread: "thread:launch:explicit-branch",
          message: "Build the feature",
          workspace: { type: "worktree", baseRef: "main", branch: "my-feature" },
        }),
      );
      yield* waitUntil(() => Effect.sync(() => harness.createWorktree.mock.calls.length === 1));
      assert.equal(harness.generateBranchName.mock.calls.length, 0);
      assert.equal(harness.createWorktree.mock.calls[0]?.[0]?.newRefName, "my-feature");
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("keeps the temporary branch when branch generation fails", () =>
  Effect.gen(function* () {
    const harness = makeHarness({
      createWorktree: (input) =>
        Effect.succeed({
          worktree: { path: "/repo-worktrees/temp", refName: input.newRefName, headSha: "abc" },
        } as never),
      generateBranchName: () => Effect.die("branch generation is down"),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:branch-fallback",
          thread: "thread:launch:branch-fallback",
          message: "Build the feature",
          workspace: { type: "worktree", baseRef: "main", branch: "t3code/abcd1234" },
        }),
      );
      yield* waitUntil(() => Effect.sync(() => harness.generateBranchName.mock.calls.length === 1));
      assert.equal(harness.createWorktree.mock.calls[0]?.[0]?.newRefName, "t3code/abcd1234");
      yield* waitUntil(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(Effect.map((projection) => projection.runs[0]?.status === "starting")),
      );
      assert.equal(harness.renameBranch.mock.calls.length, 0);
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.branch,
        "t3code/abcd1234",
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("renames a temporary branch on an existing worktree to a generated name", () =>
  Effect.gen(function* () {
    const harness = makeHarness();
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:existing-worktree-rename",
          thread: "thread:launch:existing-worktree-rename",
          message: "Build the feature",
          workspace: {
            type: "existing_worktree",
            worktreePath: "/repo-worktrees/t3code-abcd1234",
            branch: "t3code/abcd1234",
          },
        }),
      );
      yield* waitUntil(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(
            Effect.map((projection) => projection.thread.branch === "test-rig/generated-branch"),
          ),
      );
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: "/repo-worktrees/t3code-abcd1234",
        oldBranch: "t3code/abcd1234",
        newBranch: "test-rig/generated-branch",
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("shows the fetch diagnosis when preparing a worktree from origin fails", () => {
  const detail =
    "Git could not authenticate with the remote. Check Git credentials or SSH access on the server, then retry.";
  const harness = makeHarness({
    fetchRemote: () =>
      Effect.fail(
        new GitCommandError({
          operation: "GitVcsDriver.fetchRemote",
          command: "git",
          cwd: project.workspaceRoot,
          detail,
          exitCode: 128,
        }),
      ),
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const launched = yield* launches.launch(
      launchInput({
        command: "command:launch:fetch-failure",
        thread: "thread:launch:fetch-failure",
        message: "Start from origin",
        workspace: { type: "worktree", baseRef: "main", startFromOrigin: true },
      }),
    );
    yield* threads.streamStoredEventsFrom({ threadId: launched.threadId }).pipe(
      Stream.filter(
        (stored) => stored.event.type === "run.updated" && stored.event.payload.status === "failed",
      ),
      Stream.runHead,
    );
    const projection = yield* threads.getThreadProjection(launched.threadId);
    assert.equal(projection.messages[0]?.text, "Start from origin");
    assert.equal(projection.runs[0]?.status, "failed");
    assert.equal(projection.thread.worktreePath, null);
    assert.equal(
      projection.turnItems.find((item) => item.type === "command_execution")?.status,
      "failed",
    );
    assert.include(
      projection.turnItems.find((item) => item.type === "error")?.failure.message ?? "",
      detail,
    );
    assert.equal(harness.createWorktree.mock.calls.length, 0);
    assert.equal(harness.runSetup.mock.calls.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect(
  "a failed worktree retries once through command intake with the original run and message",
  () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      harness.createWorktree.mockImplementationOnce(() =>
        Effect.fail(new Error("checkout failed") as never),
      );
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const { threadId } = yield* launches.launch({
          ...launchInput({
            command: "launch:retry",
            thread: "thread:retry",
            message: "Run the checks",
            workspace: { type: "worktree", baseRef: "only-in-child" },
          }),
          projectBaseRef: "HEAD",
          runSetupScript: false,
        });
        const awaitStatus = (status: "failed" | "starting") =>
          threads.streamStoredEventsFrom({ threadId, eventType: "run.updated" }).pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" && stored.event.payload.status === status,
            ),
            Stream.runHead,
          );
        yield* awaitStatus("failed");
        yield* TestClock.adjust(0);
        const before = yield* threads.getThreadProjection(threadId);
        const run = before.runs[0]!;
        const retry = {
          type: "prepared-run.retry" as const,
          threadId,
          runId: run.id,
          commandId: CommandId.make("retry:checkout"),
        };
        const first = yield* ThreadMessageIntake.dispatchCommand(retry);
        const replay = yield* ThreadMessageIntake.dispatchCommand(retry);
        assert.equal(replay.sequence, first.sequence);
        assert.isTrue(replay.replayed);
        yield* awaitStatus("starting");
        const after = yield* threads.getThreadProjection(threadId);
        assert.equal(after.thread.worktreePath, "/repo-worktrees/feature");
        assert.lengthOf(after.runs, 1);
        assert.equal(after.runs[0]?.id, run.id);
        assert.deepEqual(after.messages, before.messages);
        assert.equal(after.checkpointScopes[0]?.cwd, after.thread.worktreePath);
        assert.isFalse(
          after.turnItems.some((item) => item.type === "error" && item.status === "failed"),
        );
        assert.equal(harness.createWorktree.mock.calls.length, 2);
        for (const [request] of harness.createWorktree.mock.calls) {
          assert.equal(request.refName, "HEAD");
          assert.equal(request.baseRefName, "only-in-child");
        }
        assert.equal(harness.runSetup.mock.calls.length, 0);
        const starts = yield* outbox.listByCommandId(CommandId.make(`${retry.commandId}:release`));
        assert.deepEqual(
          starts.map((effect) => effect.request),
          [{ type: "provider-turn.start", runId: run.id }],
        );
        const stale = yield* ThreadMessageIntake.dispatchCommand({
          ...retry,
          commandId: CommandId.make("retry:stale"),
        }).pipe(Effect.flip);
        assert.equal(stale._tag, "OrchestratorDispatchError");
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect.each(["worktree", "setup"] as const)(
  "%s failure keeps the thread and message visible and emits failure items",
  (failurePoint) =>
    Effect.gen(function* () {
      const failure = new Error(`${failurePoint} failed`);
      const harness = makeHarness(
        failurePoint === "worktree"
          ? { createWorktree: () => Effect.fail(failure as never) }
          : { runSetup: () => Effect.fail(failure as never) },
      );
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const input = launchInput({
          command: `command:launch:${failurePoint}-failure`,
          thread: `thread:launch:${failurePoint}-failure`,
          message: `Fail during ${failurePoint}`,
          workspace: { type: "worktree", baseRef: "main" },
        });
        const launched = yield* launches.launch(input);
        yield* threads.streamStoredEventsFrom({ threadId: launched.threadId }).pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" && stored.event.payload.status === "failed",
          ),
          Stream.runHead,
        );
        const projection = yield* threads.getThreadProjection(launched.threadId);
        assert.equal(projection.messages[0]?.text, `Fail during ${failurePoint}`);
        assert.equal(projection.runs[0]?.status, "failed");
        assert.equal(
          projection.turnItems.find((item) => item.type === "command_execution")?.status,
          "failed",
        );
        assert.match(
          projection.turnItems.find((item) => item.type === "error")?.failure.message ?? "",
          new RegExp(`${failurePoint} failed`, "u"),
        );
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        assert.isEmpty(
          yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:initial-message`)),
        );
        assert.isEmpty(yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)));
        assert.isEmpty(projection.providerSessions);
        assert.isEmpty(projection.providerTurns);
        const staleRelease = yield* threads
          .dispatch({
            type: "prepared-run.release",
            commandId: CommandId.make(`${input.commandId}:stale-release`),
            threadId: launched.threadId,
            runId: projection.runs[0]!.id,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(staleRelease));
        assert.isEmpty(
          yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:stale-release`)),
        );
        assert.equal(
          projection.thread.worktreePath,
          failurePoint === "worktree" ? null : "/repo-worktrees/feature",
        );
        if (failurePoint === "worktree") assert.equal(harness.runSetup.mock.calls.length, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("replays a server-allocated launch", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { threadId: _unusedThreadId, ...rest } = launchInput({
        command: "command:launch:allocated-retry",
        thread: "unused",
        message: "Only once",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const first = yield* launches.launch(rest);
      yield* Deferred.await(setupEntered);
      const retry = yield* launches.launch(rest);
      assert.equal(first.threadId, retry.threadId);
      assert.isFalse(first.resumed);
      assert.isTrue(retry.resumed);
      assert.equal(harness.runSetup.mock.calls.length, 1);
      assert.equal(retry.projection.messages.length, 1);
      assert.equal(retry.projection.runs.length, 1);
      assert.equal(retry.projection.messages[0]?.id, first.projection.messages[0]?.id);
      assert.equal(retry.projection.runs[0]?.id, first.projection.runs[0]?.id);
      yield* Deferred.succeed(allowSetup, undefined);
      yield* threads.streamStoredEventsFrom({ threadId: first.threadId }).pipe(
        Stream.filter(
          (stored) =>
            stored.commandId === CommandId.make(`${rest.commandId}:release`) &&
            stored.event.type === "run.updated",
        ),
        Stream.runHead,
      );
      const settled = yield* launches.launch(rest);
      assert.equal(settled.threadId, first.threadId);
      assert.isTrue(settled.resumed);
      assert.equal(settled.projection.messages[0]?.id, first.projection.messages[0]?.id);
      assert.equal(settled.projection.runs[0]?.id, first.projection.runs[0]?.id);
      assert.equal(harness.runSetup.mock.calls.length, 1);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("rejects a server-allocated launch replay with a mismatching thread id", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const { threadId: _unusedThreadId, ...rest } = launchInput({
      command: "command:launch:allocated-mismatch",
      thread: "unused",
      message: "Mismatch",
    });
    const first = yield* launches.launch(rest);
    const failed = yield* launches
      .launch({
        ...rest,
        threadId: ThreadId.make("thread:launch:allocated-mismatch"),
      })
      .pipe(Effect.flip);
    assert.notEqual(first.threadId, ThreadId.make("thread:launch:allocated-mismatch"));
    assert.equal(failed._tag, "ThreadLaunchError");
    assert.equal(failed.operation, "create-thread");
    assert.include(String(failed.cause), "cannot be replayed");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("rejects a server-allocated launch receipt from another project", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const { threadId: _unusedThreadId, ...rest } = launchInput({
      command: "command:launch:allocated-wrong-project",
      thread: "unused",
      message: "Wrong project",
    });
    const first = yield* launches.launch(rest);
    const failed = yield* launches
      .launch({
        ...rest,
        projectId: otherProjectId,
      })
      .pipe(Effect.flip);
    assert.equal(failed._tag, "ThreadLaunchError");
    assert.equal(failed.operation, "resolve-project");
    assert.equal(failed.threadId, first.threadId);
    assert.equal(failed.cause, "Project identity changed.");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("rejects a server-allocated launch retry after the thread is deleted", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const { threadId: _unusedThreadId, ...rest } = launchInput({
      command: "command:launch:allocated-deleted",
      thread: "unused",
      message: "Deleted before retry",
    });
    const first = yield* launches.launch(rest);
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:launch:allocated-deleted:delete"),
      threadId: first.threadId,
    });
    const failed = yield* launches.launch(rest).pipe(Effect.flip);
    assert.equal(failed._tag, "ThreadLaunchError");
    assert.equal(failed.operation, "create-thread");
    assert.equal(failed.threadId, first.threadId);
    assert.equal(failed.cause, "Thread not found.");
    const shells = yield* threads.listProjectThreads({ projectId, includeSubagents: true });
    assert.equal(shells.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("does not treat an unrelated accepted command receipt as a launch", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const threadId = ThreadId.make("thread:launch:unrelated-receipt");
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make("command:launch:unrelated-receipt:create"),
      threadId,
      projectId,
      title: "Existing",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("command:launch:unrelated-receipt"),
      threadId,
      expectedEmpty: true,
    });
    const { threadId: _unusedThreadId, ...rest } = launchInput({
      command: "command:launch:unrelated-receipt",
      thread: "unused",
      message: "Should not become a launch",
    });
    const failed = yield* launches.launch(rest).pipe(Effect.flip);
    assert.equal(failed._tag, "ThreadLaunchError");
    assert.equal(failed.operation, "create-thread");
    assert.include(String(failed.cause), "cannot be replayed");
    const projection = yield* threads.getThreadProjection(threadId);
    assert.equal(projection.messages.length, 0);
    assert.equal(projection.runs.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("bounds concurrent first launches to one thread per command", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { threadId: _unusedThreadId, ...rest } = launchInput({
        command: "command:launch:concurrent-allocated",
        thread: "unused",
        message: "Race me",
        workspace: { type: "worktree", baseRef: "main" },
      });
      // The command receipt is reserved atomically with the winning create, so
      // a loser either replays the winner's stored events or surfaces a
      // transient replay conflict that the next attempt resolves — the race
      // can never persist a second thread.
      const results = yield* Effect.all(
        [launches.launch(rest).pipe(Effect.exit), launches.launch(rest).pipe(Effect.exit)],
        { concurrency: "unbounded" },
      );
      const winner = results.find(Exit.isSuccess);
      assert.isDefined(winner);
      const threadId = winner!.value.threadId;
      for (const result of results) {
        if (Exit.isSuccess(result)) {
          assert.equal(result.value.threadId, threadId);
          continue;
        }
        const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
        assert.equal(error._tag, "ThreadLaunchError");
        assert.equal(error.operation, "create-thread");
        assert.include(String(error.cause), "cannot be replayed");
        const retried = yield* launches.launch(rest);
        assert.equal(retried.threadId, threadId);
      }
      const projectThreads = yield* threads.listProjectThreads({
        projectId,
        includeSubagents: false,
      });
      assert.equal(projectThreads.length, 1);
      const projection = yield* threads.getThreadProjection(threadId);
      assert.equal(projection.messages.length, 1);
      assert.equal(projection.runs.length, 1);
      yield* Deferred.await(setupEntered);
      assert.equal(harness.runSetup.mock.calls.length, 1);
      yield* Deferred.succeed(allowSetup, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("deduplicates retried launch side effects in-process", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const input = launchInput({
        command: "command:launch:retry",
        thread: "thread:launch:retry",
        message: "Only once",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const [first, retry] = yield* Effect.all([launches.launch(input), launches.launch(input)], {
        concurrency: "unbounded",
      });
      yield* Deferred.await(setupEntered);
      assert.equal(first.threadId, retry.threadId);
      assert.isFalse(first.resumed);
      assert.isTrue(retry.resumed);
      assert.equal(harness.runSetup.mock.calls.length, 1);
      yield* Deferred.succeed(allowSetup, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("does not let a failing same-command caller strand a concurrent durable launch", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const command = "command:launch:failed-owner-race";
      const [failed, launched] = yield* Effect.all(
        [
          launches
            .launch({
              ...launchInput({
                command,
                thread: "thread:launch:failed-owner-race",
                message: "This invalid reuse fails",
                workspace: { type: "worktree", baseRef: "main" },
              }),
              reuseExistingThread: true,
            })
            .pipe(Effect.exit),
          launches.launch(
            launchInput({
              command,
              thread: "thread:launch:successful-peer",
              message: "This peer persists",
              workspace: { type: "worktree", baseRef: "main" },
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );
      assert.isTrue(Exit.isFailure(failed));
      assert.equal(launched.projection.runs[0]?.status, "preparing");
      const entered = yield* Deferred.await(setupEntered).pipe(
        Effect.timeoutOption(Duration.seconds(2)),
      );
      assert.isTrue(Option.isSome(entered));
      assert.equal(harness.runSetup.mock.calls.length, 1);
      yield* Deferred.succeed(allowSetup, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("schedules an accepted preparing message exactly once across concurrent retries", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:launch:accepted-before-fork",
        thread: "thread:launch:accepted-before-fork",
        message: "Resume preparation",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const messageId = MessageId.make("message:launch:accepted-before-fork");

      yield* threads.dispatch({
        type: "thread.create",
        commandId: input.commandId,
        threadId: input.threadId,
        projectId: input.projectId,
        title: input.title,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        branch: null,
        worktreePath: null,
        createdBy: input.createdBy,
        creationSource: input.creationSource,
      });
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${input.commandId}:initial-message`),
        threadId: input.threadId,
        messageId,
        text: "Resume preparation",
        attachments: [],
        modelSelection: input.modelSelection,
        dispatchMode: { type: "defer_start" },
        createdBy: input.createdBy,
        creationSource: input.creationSource,
      });
      const preparing = yield* threads.getThreadProjection(input.threadId);
      assert.equal(preparing.runs[0]?.status, "preparing");

      const [first, second] = yield* Effect.all([launches.launch(input), launches.launch(input)], {
        concurrency: "unbounded",
      });
      yield* Deferred.await(setupEntered);
      assert.isTrue(first.resumed);
      assert.isTrue(second.resumed);
      assert.equal(harness.runSetup.mock.calls.length, 1);
      yield* Deferred.succeed(allowSetup, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect(
  "prepares a run from its run and message records without reading the full projection",
  () =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const reads: Array<string> = [];
      const harness = makeHarness({
        preparationThreads: (threads) => ({
          ...threads,
          getThreadProjection: () => Effect.die("prepareRun must not read the full projection"),
          getThreadRecords: (threadId, fields, filter) => {
            reads.push(fields.join(","));
            assert.equal(fields.length, 1);
            if (fields[0] === "runs" && reads.length === 1)
              assert.lengthOf(filter?.runIds ?? [], 1);
            if (fields[0] === "messages") assert.lengthOf(filter?.messageIds ?? [], 1);
            return threads.getThreadRecords(threadId, fields, filter);
          },
        }),
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(allowSetup)),
            Effect.as({ status: "no-script" as const }),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const input = launchInput({
          command: "command:launch:accepted-before-fork",
          thread: "thread:launch:accepted-before-fork",
          message: "Resume preparation",
          workspace: { type: "worktree", baseRef: "main" },
        });
        const messageId = MessageId.make("message:launch:accepted-before-fork");

        yield* threads.dispatch({
          type: "thread.create",
          commandId: input.commandId,
          threadId: input.threadId,
          projectId: input.projectId,
          title: input.title,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          branch: null,
          worktreePath: null,
          createdBy: input.createdBy,
          creationSource: input.creationSource,
        });
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${input.commandId}:initial-message`),
          threadId: input.threadId,
          messageId,
          text: "Resume preparation",
          attachments: [],
          modelSelection: input.modelSelection,
          dispatchMode: {
            type: "defer_start",
            workspaceStrategy: { type: "worktree", baseRef: "main" },
          },
          createdBy: input.createdBy,
          creationSource: input.creationSource,
        });
        const preparing = yield* threads.getThreadProjection(input.threadId);
        assert.equal(preparing.runs[0]?.status, "preparing");

        const runId = preparing.runs[0]!.id;
        yield* launches.prepareRun({
          commandId: CommandId.make("command:narrow-prepare"),
          threadId: input.threadId,
          runId,
        });
        yield* Deferred.await(setupEntered);
        assert.deepEqual(reads.slice(0, 2), ["runs", "messages"]);
        assert.equal(harness.runSetup.mock.calls.length, 1);
        yield* Deferred.succeed(allowSetup, undefined);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.effect("creates a strong provider-thread mapping for an imported native session", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const input = {
      ...launchInput({
        command: "command:launch:imported-native-session",
        thread: "thread:launch:imported-native-session",
      }),
      importedNativeThread: {
        ref: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: "native-session-42",
          strength: "strong" as const,
        },
        metadata: {
          title: "Native session",
          updatedAt: "2026-08-23T00:00:00Z",
        },
      },
    };

    const launched = yield* launches.launch(input);

    assert.deepInclude(launched.projection.providerThreads[0], {
      id: IdAllocator.deriveProviderThread({
        driver: input.importedNativeThread.ref.driver,
        providerInstanceId: modelSelection.instanceId,
        nativeThreadId: input.importedNativeThread.ref.nativeId,
      }),
      driver: input.importedNativeThread.ref.driver,
      providerInstanceId: modelSelection.instanceId,
      appThreadId: input.threadId,
      nativeThreadRef: input.importedNativeThread.ref,
      status: "not_loaded",
      nativeMetadata: input.importedNativeThread.metadata,
    });
    assert.equal(
      launched.projection.thread.activeProviderThreadId,
      launched.projection.providerThreads[0]?.id,
    );
  }).pipe(Effect.provide(harness.layer));
});

it.effect("shared intake preserves durable attachment bytes after a lost launch result", () => {
  const harness = makeHarness();
  const files = ServerConfig.layerTest(process.cwd(), { prefix: "t3-message-intake-" }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const pendingId = createPendingAttachmentId();
    assert.isNotNull(pendingId);
    const attachment: ChatAttachment = {
      type: "image",
      id: ChatAttachmentId.make(pendingId),
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 4,
    };
    const pendingPath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment,
    });
    assert.isNotNull(pendingPath);
    yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
    yield* fs.writeFile(pendingPath, new Uint8Array([1, 2, 3, 4]));
    const input = {
      ...launchInput({ command: "intake-launch", thread: "intake-thread" }),
      initialMessage: {
        messageId: MessageId.make("intake-first"),
        text: "First [file](t3-context://v1/file/intake-file)",
        context: {
          version: 1 as const,
          records: [
            {
              version: 1 as const,
              contextId: ComposerContextId.make("intake-file"),
              kind: "file" as const,
              label: attachment.name,
              attachmentId: attachment.id,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
            },
          ],
        },
        attachments: [attachment],
      },
    };
    const failed = yield* ThreadMessageIntake.launchThread(input).pipe(
      Effect.provideService(ThreadLaunch.ThreadLaunchService, {
        ...launches,
        launch: (request) =>
          launches.launch(request).pipe(
            Effect.andThen(
              new ThreadLaunch.ThreadLaunchError({
                operation: "create-thread",
                commandId: request.commandId,
                projectId,
                cause: "lost result after acceptance",
              }),
            ),
          ),
      }),
      Effect.flip,
    );
    assert.equal(failed._tag, "ThreadLaunchError");
    // The observer failed, but the real V2 message and its bytes were accepted.
    const accepted = yield* threads.getThreadProjection(input.threadId);
    const stored = accepted.messages.find(
      (message) => message.id === input.initialMessage.messageId,
    );
    assert.isDefined(stored);
    assert.notEqual(stored.attachments[0]?.id, attachment.id);
    assert.include(stored.context?.records[0], {
      kind: "file",
      attachmentId: stored.attachments[0]?.id,
    });
    const userItem = accepted.turnItems.find(
      (item) => item.type === "user_message" && item.messageId === stored.id,
    );
    assert.ok(userItem?.type === "user_message");
    assert.deepEqual(userItem.context, stored.context);
    const storedPath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: stored.attachments[0]!,
    });
    assert.isNotNull(storedPath);
    assert.deepEqual(yield* fs.readFile(storedPath), new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(yield* fs.readFile(pendingPath), new Uint8Array([1, 2, 3, 4]));

    const replayed = yield* ThreadMessageIntake.launchThread(input);
    assert.equal(replayed.projection.messages[0]?.id, stored.id);
    assert.deepEqual(replayed.projection.messages[0]?.attachments, stored.attachments);
    const claimedFiles = Effect.map(fs.readDirectory(config.attachmentsDir), (files) =>
      files.filter((name) => !name.startsWith("pending-")),
    );
    assert.equal((yield* claimedFiles).length, 1);

    const missingProject = yield* ThreadMessageIntake.launchThread({
      ...input,
      commandId: CommandId.make("intake-no-project"),
      projectId: ProjectId.make("missing-project"),
    }).pipe(Effect.flip);
    assert.equal(missingProject._tag, "ThreadLaunchError");
    assert.equal((yield* claimedFiles).length, 1);
    const missingThread = yield* ThreadMessageIntake.dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("intake-no-thread"),
      threadId: ThreadId.make("missing-thread"),
      messageId: MessageId.make("intake-missing"),
      text: "Missing",
      attachments: [attachment],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.equal(missingThread._tag, "OrchestratorProjectionError");
    assert.equal((yield* claimedFiles).length, 1);

    // Both ordinary command intake (RPC) and send intake (MCP) use the same store.
    const dispatch = ThreadMessageIntake.dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("intake-dispatch"),
      threadId: input.threadId,
      messageId: MessageId.make("intake-second"),
      text: "Second",
      attachments: [attachment],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* dispatch;
    yield* dispatch;
    const queuedProjection = yield* threads.getThreadProjection(input.threadId);
    const queuedRun = queuedProjection.runs.find(
      (run) => run.userMessageId === MessageId.make("intake-second"),
    );
    assert.isDefined(queuedRun);
    assert.equal(queuedRun.status, "queued");
    const queuedMessage = queuedProjection.messages.find(
      (message) => message.id === queuedRun.userMessageId,
    );
    assert.isDefined(queuedMessage);
    const file: ChatAttachment = {
      type: "file",
      id: ChatAttachmentId.make(createPendingAttachmentId("pdf")),
      name: "queued.pdf",
      mimeType: "application/pdf",
      sizeBytes: 4,
    };
    const filePath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: file,
    });
    assert.isNotNull(filePath);
    yield* fs.writeFile(filePath, new Uint8Array([5, 6, 7, 8]));
    const edit = ThreadMessageIntake.dispatchCommand({
      type: "queued-run.edit",
      commandId: CommandId.make("intake-edit"),
      threadId: input.threadId,
      runId: queuedRun.id,
      text: "Edited with a file",
      attachments: [...queuedMessage.attachments, file],
    });
    yield* edit;
    yield* edit;
    const editedProjection = yield* threads.getThreadProjection(input.threadId);
    const editedMessage = editedProjection.messages.find(
      (message) => message.id === queuedRun.userMessageId,
    );
    assert.isDefined(editedMessage);
    assert.equal(editedMessage.attachments.length, 2);
    assert.deepEqual(editedMessage.attachments[0], queuedMessage.attachments[0]);
    assert.notEqual(editedMessage.attachments[1]?.id, file.id);
    const durableFilePath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: editedMessage.attachments[1]!,
    });
    assert.isNotNull(durableFilePath);
    assert.deepEqual(yield* fs.readFile(durableFilePath), new Uint8Array([5, 6, 7, 8]));
    assert.deepEqual(yield* fs.readFile(filePath), new Uint8Array([5, 6, 7, 8]));
    const beforeRejectedEdit = (yield* claimedFiles).length;
    const rejectedEdit = yield* ThreadMessageIntake.dispatchCommand({
      type: "queued-run.edit",
      commandId: CommandId.make("intake-edit-rejected"),
      threadId: input.threadId,
      runId: queuedRun.id,
      text: "",
      attachments: [file],
    }).pipe(Effect.flip);
    assert.equal(rejectedEdit._tag, "OrchestratorCommandRejectedError");
    assert.equal((yield* claimedFiles).length, beforeRejectedEdit);
    assert.deepEqual(yield* fs.readFile(filePath), new Uint8Array([5, 6, 7, 8]));
    const send = ThreadMessageIntake.sendToThread({
      commandId: CommandId.make("intake-send"),
      projectId,
      threadId: input.threadId,
      messageId: MessageId.make("intake-third"),
      text: "Third",
      attachments: [attachment],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
    yield* send;
    yield* send;
    assert.equal((yield* claimedFiles).length, 4);
    const final = yield* threads.getThreadProjection(input.threadId);
    assert.equal(final.messages.length, 3);
    for (const message of final.messages) {
      const path = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment: message.attachments[0]!,
      });
      assert.isNotNull(path);
      assert.deepEqual(yield* fs.readFile(path), new Uint8Array([1, 2, 3, 4]));
    }
  }).pipe(Effect.provide(Layer.mergeAll(harness.layer, files)));
});

it.effect("stops and retries a named worktree against a real Git checkout", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "test-rig-named-setup-" });
    const repo = `${root}/repo`;
    const checkout = `${root}/checkout`;
    yield* fs.makeDirectory(repo);
    const git = (args: ReadonlyArray<string>) =>
      driver.execute({ operation: "setup-test", cwd: repo, args });
    yield* git(["init", "-b", "main"]);
    yield* git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "root",
    ]);
    const entered = yield* Deferred.make<void>();
    const harness = makeHarness({
      workspaceRoot: repo,
      createWorktree: (input, options) =>
        driver.createWorktree({ ...input, path: checkout }, options),
      removeWorktree: driver.removeWorktree,
      deleteLocalBranch: driver.deleteLocalBranch,
    });
    harness.runSetup.mockImplementationOnce(() =>
      Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
    );
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const { threadId } = yield* launches.launch(
        launchInput({
          command: "launch:named",
          thread: "thread:named",
          message: "Check this branch",
          workspace: { type: "worktree", branch: "named", baseRef: "main" },
        }),
      );
      yield* Deferred.await(entered);
      assert.isTrue(yield* tracker.cancel(threadId));
      const failed = yield* threads.getThreadProjection(threadId);
      assert.equal(failed.runs[0]?.status, "failed");
      assert.isFalse(yield* fs.exists(checkout));
      assert.notInclude(yield* driver.listLocalBranchNames(repo), "named");
      yield* ThreadMessageIntake.dispatchCommand({
        type: "prepared-run.retry",
        commandId: CommandId.make("retry:named"),
        threadId,
        runId: failed.runs[0]!.id,
      });
      yield* threads.streamStoredEventsFrom({ threadId, eventType: "run.updated" }).pipe(
        Stream.filter(
          ({ event }) => event.type === "run.updated" && event.payload.status === "starting",
        ),
        Stream.runHead,
      );
      const retried = yield* threads.getThreadProjection(threadId);
      assert.lengthOf(retried.runs, 1);
      assert.equal(retried.thread.worktreePath, checkout);
      assert.equal(retried.thread.branch, "named");
      assert.equal(retried.checkpointScopes[0]?.cwd, checkout);
      assert.include(yield* driver.listLocalBranchNames(repo), "named");
    }).pipe(Effect.provide(harness.layer));
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "named-setup-" })),
        Layer.provide(VcsProcess.layer),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("cancels tracked setup before provider work is released", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const harness = makeHarness({
      runSetup: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const input = launchInput({
        command: "launch:cancel-tracked",
        thread: "thread:cancel-tracked",
        message: "Start",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const attachment: ChatAttachment = {
        type: "image",
        id: ChatAttachmentId.make("cancel-setup-image"),
        name: "context.png",
        mimeType: "image/png",
        sizeBytes: 4,
      };
      const withContext = {
        ...input,
        initialMessage: {
          ...input.initialMessage!,
          attachments: [attachment],
          context: {
            version: 1 as const,
            records: [
              {
                version: 1 as const,
                contextId: ComposerContextId.make("cancel-setup-file"),
                kind: "file" as const,
                label: attachment.name,
                attachmentId: attachment.id,
                name: attachment.name,
                mimeType: attachment.mimeType,
                sizeBytes: attachment.sizeBytes,
              },
            ],
          },
        },
      };
      const launched = yield* launches.launch(withContext);
      yield* Deferred.await(entered);
      assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
      const followUp = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("cancel-tracked:queued"),
        threadId: launched.threadId,
        messageId: MessageId.make("cancel-tracked:queued"),
        text: "Follow up",
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      });
      assert.isTrue(yield* tracker.cancel(launched.threadId));
      assert.equal((yield* tracker.get(launched.threadId))?.phase, "cancelled");
      const setupTerminal = harness.runSetup.mock.calls[0]?.[0]?.preferredTerminalId;
      assert.isDefined(setupTerminal);
      assert.equal(harness.closeTerminal.mock.calls[0]?.[0].terminalId, setupTerminal);
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(projection.runs[0]?.status, "failed");
      assert.include(projection.runs[1], {
        id: followUp.run.id,
        status: "queued",
        queueHeld: true,
      });
      assert.isNull(projection.thread.worktreePath);
      assert.isEmpty(yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)));
      const original = projection.messages.find((message) => message.role === "user")!;
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("cancel-tracked:continue-locally"),
        workLocallyAfterRunId: projection.runs[0]!.id,
        threadId: launched.threadId,
        messageId: MessageId.make("cancel-tracked:local-message"),
        text: original.text,
        attachments: original.attachments,
        ...(original.context ? { context: original.context } : {}),
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const continued = yield* threads.getThreadProjection(launched.threadId);
      assert.isNull(continued.thread.worktreePath);
      assert.equal(continued.thread.runtimeMode, input.runtimeMode);
      assert.equal(continued.thread.interactionMode, input.interactionMode);
      assert.equal(continued.runs[0]?.status, "failed");
      assert.include(continued.runs[1], {
        id: followUp.run.id,
        status: "queued",
        queueHeld: false,
      });
      assert.equal(continued.runs[2]?.status, "starting");
      const resent = continued.messages.find((message) => message.runId === continued.runs[2]?.id);
      assert.equal(resent?.text, original.text);
      assert.deepEqual(resent?.attachments, original.attachments);
      assert.deepEqual(resent?.context, original.context);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each([0, 1])("releases an async setup before its completion with exit %s", (exitCode) =>
  Effect.gen(function* () {
    const completion = yield* Deferred.make<{ exitCode: number | null; durationMs: number }>();
    const harness = makeHarness({
      runSetup: () =>
        Effect.succeed({
          status: "started" as const,
          async: true,
          scriptId: "setup",
          scriptName: "Setup",
          scriptCommand: "vp install",
          terminalId: "setup",
          cwd: "/repo-worktrees/feature",
          completion: Deferred.await(completion),
        }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const launched = yield* launches.launch(
        launchInput({
          command: `command:launch:async-${exitCode}`,
          thread: `thread:launch:async-${exitCode}`,
          message: "Start during setup",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* tracker.stream(launched.threadId).pipe(
        Stream.filter(
          (snapshot) =>
            snapshot?.stages.some((stage) => stage.id === "agent" && stage.status === "done") ===
            true,
        ),
        Stream.runHead,
      );
      const running = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(running.runs[0]?.status, "starting");
      assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
      yield* Deferred.succeed(completion, { exitCode, durationMs: 1 });
      yield* tracker.stream(launched.threadId).pipe(
        Stream.filter((snapshot) => snapshot?.phase === "done"),
        Stream.runHead,
      );
      const settled = yield* tracker.get(launched.threadId);
      assert.equal(
        settled?.stages.find((stage) => stage.id === "setup-script")?.status,
        exitCode === 0 ? "done" : "failed",
      );
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).runs[0]?.status,
        "starting",
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("a synchronous setup failure in a new worktree never releases provider execution", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const completeSetup = yield* Deferred.make<{ exitCode: number | null; durationMs: number }>();
    const harness = makeHarness({
      runSetup: (input) =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.as({
            status: "started" as const,
            async: false,
            scriptId: "setup",
            scriptName: "Setup",
            scriptCommand: "prepare-project",
            terminalId: "setup",
            cwd: input.worktreePath,
            // Match the real runner: callers must request completion to see failures.
            ...(input.observeCompletion ? { completion: Deferred.await(completeSetup) } : {}),
          }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const input = launchInput({
        command: "command:launch:sync-setup-failure",
        thread: "thread:launch:sync-setup-failure",
        message: "Start only after setup succeeds",
        workspace: { type: "worktree", baseRef: "main", branch: "explicit-name" },
      });
      const launched = yield* launches.launch(input);
      yield* Deferred.await(setupEntered);
      const setupInput = harness.runSetup.mock.calls[0]?.[0];
      assert.isDefined(setupInput?.observeCompletion);
      assert.equal(setupInput?.worktreePath, "/repo-worktrees/feature");
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).runs[0]?.status,
        "preparing",
      );
      assert.isEmpty(yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)));
      yield* Deferred.succeed(completeSetup, { exitCode: 17, durationMs: 1 });
      yield* threads.streamStoredEventsFrom({ threadId: launched.threadId }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "run.updated" && stored.event.payload.status === "failed",
        ),
        Stream.runHead,
      );
      const failed = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(failed.runs[0]?.status, "failed");
      assert.equal(failed.messages[0]?.text, input.initialMessage?.text);
      assert.include(
        failed.turnItems.find((item) => item.type === "error")?.failure.message ?? "",
        "Setup script exited with 17",
      );
      assert.isEmpty(
        yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:initial-message`)),
      );
      assert.isEmpty(yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)));
      assert.isEmpty(failed.providerSessions);
      assert.isEmpty(failed.providerTurns);
      assert.equal(failed.thread.worktreePath, "/repo-worktrees/feature");
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("uses project semantic naming without adding a temporary or global prefix", () =>
  Effect.gen(function* () {
    const renamed = yield* Deferred.make<void>();
    const harness = makeHarness({
      serverSettings: {
        branchNamePrefix: "global",
        projectSettingsOverrides: { [projectId]: { branchNamingMode: "semantic" } },
      },
      generateBranchName: (input) => {
        assert.equal(input.naming?.mode, "semantic");
        return Effect.succeed({ branch: "fix/login-timeout" });
      },
      renameBranch: (input) =>
        Deferred.succeed(renamed, undefined).pipe(Effect.as({ branch: input.newBranch })),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.launch(
        launchInput({
          command: "command:semantic",
          thread: "thread:semantic",
          message: "Fix login",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* Deferred.await(renamed);
      assert.equal(harness.renameBranch.mock.calls[0]?.[0]?.newBranch, "fix/login-timeout");
    }).pipe(Effect.provide(harness.layer));
  }),
);

const delegationProvider: ServerProvider = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-17T00:00:00.000Z",
  models: [
    { slug: modelSelection.model, name: modelSelection.model, isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
};

it.effect(
  "replays accepted MCP work across catalog changes and user edits to queued messages",
  () => {
    const providers: Array<ServerProvider> = [delegationProvider];
    const harness = makeHarness({ providers });
    const layer = OrchestratorMcpService.layer.pipe(
      Layer.provideMerge(harness.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
      Layer.provide(Layer.mock(ProviderInstanceRegistry)({})),
      Layer.provide(Layer.mock(ScheduledTasks.ScheduledTaskService)({})),
      Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
    );
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const parent = launchInput({
        command: "delegation-parent",
        thread: "parent-for-retries",
        message: "Review the project",
      });
      yield* launches.launch(parent);
      const scope = {
        environmentId: EnvironmentId.make("mcp-retry-test"),
        threadId: parent.threadId,
        providerSessionId: "parent-session",
        providerInstanceId: modelSelection.instanceId,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
      };
      const input = {
        task: "/plugin:review src",
        role: "review" as const,
        target: { model: modelSelection.model },
        clientRequestId: "review-child",
      };
      const first = yield* service.delegateTask(scope, input);
      const threadId = first.childThreadId;
      const child = yield* threads.getThreadProjection(threadId);
      assert.equal(child.messages[0]?.text, input.task);
      assert.equal(child.thread.runtimeMode, parent.runtimeMode);
      providers[0] = {
        ...delegationProvider,
        models: [{ slug: "new", name: "New", isCustom: false, capabilities: null }],
      };
      const retried = yield* service.delegateTask(scope, input);
      assert.equal(retried.taskId, first.taskId);
      assert.equal(retried.childThreadId, threadId);
      const refused = yield* service
        .delegateTask(scope, { ...input, clientRequestId: "new-review" })
        .pipe(Effect.flip);
      assert.equal(refused.code, "model_unavailable");
      assert.lengthOf((yield* threads.getThreadProjection(parent.threadId)).subagents, 1);

      const all = yield* service.listThreads(scope, {});
      assert.include(
        all.threads.map((thread) => thread.threadId),
        threadId,
      );
      const roots = yield* service.listThreads(scope, { excludeLocalSubagents: true });
      assert.deepEqual(
        roots.threads.map((thread) => thread.threadId),
        [parent.threadId],
      );

      const send = {
        threadId,
        mode: "queue" as const,
        message: "Review docs",
        clientRequestId: "docs",
      };
      const sent = yield* service.sendToThread(scope, send);
      assert.equal(sent.delivery, "queued");
      assert.isUndefined(sent.read);
      assert.include(sent.next ?? "", '"action":"promote_to_steer"');
      assert.include(sent.next ?? "", sent.runId);
      assert.isFalse(
        yield* threads.steerQueuedRun({
          threadId,
          commandId: CommandId.make("promote-review"),
          queuedRunId: sent.runId,
        }),
      );
      yield* threads.dispatch({
        type: "queued-run.edit",
        threadId,
        commandId: CommandId.make("edit-review"),
        runId: sent.runId,
        text: "Edited by user",
      });
      assert.equal((yield* service.sendToThread(scope, send)).runId, sent.runId);
      const conflict = yield* service
        .sendToThread(scope, { ...send, message: "Something else" })
        .pipe(Effect.flip);
      assert.equal(conflict.code, "invalid_request");
      assert.include(conflict.message, "different message");
      const updated = yield* threads.getThreadProjection(threadId);
      assert.deepEqual(
        updated.messages.map((message) => message.text),
        [input.task, "Edited by user"],
      );
      const fresh = yield* service.sendToThread(scope, {
        ...send,
        message: "Review in fresh context",
        clientRequestId: "fresh-review",
        freshContext: true,
      });
      assert.equal(fresh.delivery, "queued");
      assert.isUndefined(fresh.next);
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "replays a single MCP launch across a lost response without changing the user's group or title",
  () => {
    const folderChecks: ThreadId[] = [];
    const harness = makeHarness({
      providers: [delegationProvider],
      managedFolders: Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/projects",
        folderForThread: ({ threadId }) =>
          Effect.sync(() => {
            folderChecks.push(threadId);
            return Option.none<string>();
          }),
      }),
      serverSettings: { threadGroupsEnabled: true },
    });
    const scope = {
      environmentId: EnvironmentId.make("launch-retry-test"),
      threadId: ThreadId.make("thread:launch-parent"),
      providerSessionId: "parent-session",
      providerInstanceId: modelSelection.instanceId,
      capabilities: new Set(["orchestration", "pull-requests"] as const),
      issuedAt: 1,
    };
    const dependencies = Layer.mergeAll(
      harness.layer,
      NodeCrypto.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "mcp-launch-retry-" }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
      Layer.succeed(McpInvocation.McpInvocationContext, scope),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
      Layer.mock(ProviderInstanceRegistry)({}),
      Layer.mock(ScheduledTasks.ScheduledTaskService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
    );
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const parent = launchInput({
        command: "create-parent",
        thread: scope.threadId,
        message: "Start a review",
      });
      yield* launches.launch(parent);
      yield* waitUntil(() =>
        threads
          .getThreadShell(scope.threadId)
          .pipe(Effect.map((thread) => thread?.activeRunId != null)),
      );
      const toolkit = yield* ProjectToolkit.pipe(Effect.provide(ProjectHandlersLive.layer));
      const launch = (params: Parameters<typeof toolkit.handle<"t3_thread_launch">>[1]) =>
        toolkit.handle("t3_thread_launch", params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((result) => result.at(-1)!.result),
        );
      const input = {
        title: "Review code\nMore details",
        message: "Inspect test coverage",
        clientRequestId: "first-review",
        reviewPullRequest: "https://github.com/Example/Repo/pull/42/files?variant=diff",
      };
      for (const reviewPullRequest of [
        "https://github.com/Example/Repo/issues/42",
        "https://github.com.example.test/Example/Repo/pull/42",
        "https://user@github.com/Example/Repo/pull/42",
        "https://gitlab.com/Example/Repo/-/merge_requests/42",
      ]) {
        assert.include(yield* launch({ ...input, reviewPullRequest }), { code: "invalid_request" });
      }
      const denied = yield* launch(input).pipe(
        Effect.provideService(McpInvocation.McpInvocationContext, {
          ...scope,
          capabilities: new Set(["orchestration"] as const),
        }),
      );
      assert.include(denied, { code: "capability_denied" });
      const disabled = yield* launch(input).pipe(
        Effect.provide(ServerSettings.layerTest({ sourceControlProviders: { github: false } })),
      );
      assert.include(disabled, { code: "capability_denied" });
      const [first, raced] = yield* Effect.all([launch(input), launch(input)], {
        concurrency: "unbounded",
      });
      if (!("threadId" in first)) throw new Error("The first launch failed.");
      assert.include(raced, { threadId: first.threadId, runId: first.runId });
      assert.include(first.link, first.threadId);
      const threadId = first.threadId;
      assert.equal(folderChecks.filter((id) => id === threadId).length, 1);
      const original = yield* threads.getThreadProjection(threadId);
      assert.equal(original.thread.title, "Review code");
      const review = original.thread.pullRequests?.[0];
      if (review === undefined) throw new Error("The review thread has no review link.");
      assert.include(review, {
        source: "agent",
        reviewTarget: true,
        host: "github.com",
        repository: "example/repo",
        number: 42,
        url: "https://github.com/example/repo/pull/42",
      });
      assert.deepEqual((yield* threads.getThreadShell(threadId))?.pullRequests, [review]);
      assert.equal(original.runs.length, 1);
      assert.equal(original.messages[0]?.senderThreadId, scope.threadId);
      const group = { id: "reviewers", name: "Reviewers" };
      yield* threads.dispatch({
        type: "thread.group.set",
        threadId,
        commandId: CommandId.make("group-review"),
        expectedGroup: null,
        change: { kind: "create", group },
      });
      yield* threads.dispatch({
        type: "thread.metadata.update",
        threadId,
        commandId: CommandId.make("rename-review"),
        title: "New name",
      });
      const retry = yield* launch(input);
      assert.include(retry, { threadId, runId: first.runId });
      const replayed = yield* threads.getThreadProjection(threadId);
      assert.equal(replayed.thread.title, "New name");
      assert.deepEqual(replayed.thread.group, group);
      assert.equal(replayed.runs.length, 1);
      assert.equal(replayed.messages.length, 1);
      const query = { clientRequestId: input.clientRequestId };
      const found = yield* service.listThreads(scope, { ...query, statuses: [] });
      assert.deepEqual(
        found.threads.map((thread) => thread.threadId),
        [threadId],
      );
      assert.equal(
        (yield* service.listThreads(scope, { ...query, projectId: otherProjectId })).total,
        0,
      );
      assert.equal((yield* service.listThreads({ ...scope, threadId }, query)).total, 0);
      const otherKey = "launch-in-other-project";
      const other = yield* launch({
        title: "Other project",
        clientRequestId: otherKey,
        projectId: otherProjectId,
      });
      if (!("threadId" in other)) throw new Error("Cross-project launch failed");
      assert.equal((yield* service.listThreads(scope, { clientRequestId: otherKey })).total, 0);
      const across = yield* service.listThreads(scope, {
        clientRequestId: otherKey,
        allProjects: true,
        statuses: [],
      });
      assert.deepEqual(
        across.threads.map((thread) => thread.threadId),
        [other.threadId],
      );
      assert.include(yield* launch({ ...input, projectId: otherProjectId }), {
        code: "invalid_request",
      });
      assert.include(yield* launch({ title: "Generate", message: "   ", generateTitle: true }), {
        code: "invalid_request",
      });
      yield* threads.dispatch({
        type: "thread.pull-request.unlink",
        threadId,
        commandId: CommandId.make("unlink-review-target"),
        host: "github.com",
        repository: "example/repo",
        number: 42,
      });
      const unlinked = yield* threads.getThreadShell(threadId);
      assert.isFalse(unlinked?.pullRequests?.some((link) => link.reviewTarget === true) ?? false);
      const idleKey = "archive-this-launch";
      const idle = yield* launch({
        title: "Café Straße",
        message: "  \n",
        clientRequestId: idleKey,
      });
      assert.include(idle, { status: null, runId: null });
      if (!("threadId" in idle)) throw new Error("Expected the idle launch to succeed.");
      yield* threads.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-idle"),
        threadId: idle.threadId,
      });
      const archivedQuery = { titleContains: "CAFE strasse" };
      assert.equal((yield* service.listThreads(scope, archivedQuery)).total, 0);
      const archived = yield* service.listThreads(scope, { ...archivedQuery, archived: true });
      assert.equal(archived.total, 1);
      assert.equal(archived.threads[0]?.threadId, idle.threadId);
      assert.isString(archived.threads[0]?.archivedAt);
      assert.equal((yield* service.listThreads(scope, { clientRequestId: idleKey })).total, 0);
      const exact = yield* service.listThreads(scope, { clientRequestId: idleKey, archived: true });
      assert.deepEqual(exact.threads, archived.threads);

      // A retry may have reached thread.create but not the first message.
      // Never send that first message to a thread broader than requested.
      const resume = {
        title: "Retry the first prompt",
        clientRequestId: otherKey,
        projectId: otherProjectId,
        message: "Plan a review",
      };
      assert.include(yield* launch({ ...resume, interactionMode: "plan" }), {
        code: "interaction_mode_escalation_denied",
      });
      const untouched = yield* threads.getThreadProjection(other.threadId);
      assert.isEmpty(untouched.messages);
      assert.isEmpty(untouched.runs);
      const resumed = yield* launch(resume);
      assert.include(resumed, { threadId: other.threadId });
      assert.lengthOf((yield* threads.getThreadProjection(other.threadId)).runs, 1);

      const follow = {
        title: "Report back",
        message: "Run focused checks",
        clientRequestId: "report-back",
        notifyOnCompletion: true,
      };
      const reporting = yield* launch(follow);
      if (!("threadId" in reporting)) throw new Error("Could not launch a reporting thread");
      assert.include(yield* launch(follow), {
        threadId: reporting.threadId,
        runId: reporting.runId,
      });
      yield* threads.dispatch({
        type: "thread.stop",
        threadId: reporting.threadId,
        commandId: CommandId.make("finish-reporting"),
      });
      const notices = threads
        .getThreadProjection(scope.threadId)
        .pipe(
          Effect.map((projection) =>
            projection.messages.filter((message) => message.notification?.source.kind === "system"),
          ),
        );
      yield* waitUntil(() => notices.pipe(Effect.map((messages) => messages.length > 0)));
      const reported = yield* notices;
      assert.lengthOf(reported, 1);
      assert.include(reported[0]?.text ?? "", reporting.threadId);
      assert.equal(reported[0]?.notification?.outcome, "cancelled");

      // The listener can see an active caller just before Stop commits.
      // Delivery must check again under the lock and record only a receipt.
      const callerRunId = (yield* threads.getThreadShell(scope.threadId))?.activeRunId;
      if (callerRunId == null) throw new Error("Expected a live caller");
      yield* threads.dispatch({
        type: "thread.stop",
        threadId: scope.threadId,
        commandId: CommandId.make("stop-before-notice"),
      });
      const lateNotice = {
        type: "message.dispatch",
        threadId: scope.threadId,
        commandId: CommandId.make("late-notice"),
        messageId: MessageId.make("late-notice"),
        text: "Review complete",
        createdBy: "agent",
        creationSource: "server",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        notification: {
          source: { kind: "system", requestedByRunId: callerRunId },
          outcome: "completed",
          summary: "Launched thread completed",
        },
      } as const;
      yield* threads.dispatch(lateNotice);
      yield* threads.dispatch(lateNotice);
      const stopped = yield* threads.getThreadProjection(scope.threadId);
      assert.isFalse(stopped.messages.some((message) => message.id === lateNotice.messageId));
    }).pipe(Effect.provide(OrchestratorMcpService.layer.pipe(Layer.provideMerge(dependencies))));
  },
);

it.effect.each([
  "shared",
  "other-shared",
  "other-worktree",
  "other-scratch",
  "other-cloning",
  "other-missing",
  "other-cancel",
  "root",
  "worktree",
  "skip-setup",
  "fail-resolve",
  "foreign-checkout",
  "fail-setup",
  "cancel-setup",
  "cancel-checkout",
  "cancel-async",
  "cleanup-fails",
  "partial-cleanup-fails",
  "parent-stop",
] as const)("delegated workspace lifecycle: %s", (scenario) =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const checkoutEntered = yield* Deferred.make<void>();
    const terminalClosed = yield* Deferred.make<void>();
    const removalAttempted = yield* Deferred.make<void>();
    const other = scenario.startsWith("other-");
    const folders: ThreadId[] = [];
    const parentWorktree = scenario === "root" ? null : "/repo-worktrees/parent";
    const resolveCommit = vi.fn((input: { readonly cwd: string; readonly revision: string }) =>
      scenario === "fail-resolve" || (scenario === "foreign-checkout" && input.cwd === "/repo")
        ? Effect.fail(
            new GitCommandError({
              operation: "resolveCommit",
              command: "git rev-parse " + input.revision,
              cwd: input.cwd,
              detail: "No commit",
            }),
          )
        : Effect.succeed({ commitSha: "parent-local-commit" }),
    );
    const harness = makeHarness({
      ...(scenario === "other-cloning" ? { cloning: otherProjectId } : {}),
      ...(scenario === "other-scratch"
        ? {
            managedFolders: Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              folderForThread: ({ threadId }) => {
                folders.push(threadId);
                return Effect.succeed(Option.some("/scratch/child"));
              },
            }),
          }
        : {}),
      providers: [delegationProvider],
      ...(!["cancel-checkout", "partial-cleanup-fails"].includes(scenario)
        ? {}
        : {
            createWorktree: (_, options) =>
              Effect.gen(function* () {
                yield* options!.progress!.onWorktreeClaimed!("/repo-worktrees/partial");
                yield* Deferred.succeed(checkoutEntered, undefined);
                return yield* Effect.never;
              }),
          }),
      closeTerminal: () => Deferred.succeed(terminalClosed, undefined).pipe(Effect.asVoid),
      removeWorktree: () =>
        Deferred.succeed(removalAttempted, undefined).pipe(
          Effect.andThen(
            ["cleanup-fails", "partial-cleanup-fails"].includes(scenario)
              ? Effect.fail(
                  new GitCommandError({
                    operation: "removeWorktree",
                    command: "git worktree remove",
                    cwd: "/repo",
                    detail: "busy",
                  }),
                )
              : Effect.void,
          ),
        ),
      runSetup: () =>
        Deferred.succeed(setupEntered, undefined).pipe(
          Effect.as({
            status: "started" as const,
            scriptId: "setup",
            scriptName: "Setup",
            scriptCommand: "setup",
            terminalId: "setup-terminal",
            cwd: "/repo-worktrees/feature",
            async: scenario === "cancel-async",
            completion: Deferred.await(allowSetup).pipe(
              Effect.as({ exitCode: scenario === "fail-setup" ? 1 : 0, durationMs: 1 }),
            ),
          }),
        ),
    });
    const serviceLayer = OrchestratorMcpService.layer.pipe(
      Layer.provide(harness.layer),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          resolveCommit,
          resolvePrimaryRemoteName: () => Effect.succeed("origin"),
          resolveDefaultBranchName: () => Effect.succeed("release"),
        }),
      ),
      Layer.provide(Layer.mock(ProviderInstanceRegistry)({})),
      Layer.provide(Layer.mock(ScheduledTasks.ScheduledTaskService)({})),
      Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
    );
    yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      if (other && scenario !== "other-missing") {
        // The orchestrator checks the durable project again under the destination lock.
        yield* Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
          projects.apply({
            sequence: 0,
            eventId: EventId.make("seed:destination"),
            aggregateKind: "project",
            aggregateId: otherProjectId,
            occurredAt: otherProject.createdAt,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
            type: "project.created",
            payload: {
              projectId: otherProjectId,
              title: otherProject.title,
              workspaceRoot: otherProject.workspaceRoot,
              defaultModelSelection: modelSelection,
              scripts: [],
              createdAt: otherProject.createdAt,
              updatedAt: otherProject.updatedAt,
            },
          }),
        ).pipe(Effect.provide(ProjectStore.layer));
      }
      const parentThreadId = ThreadId.make("thread:delegated-parent");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("delegate:create-parent"),
        threadId: parentThreadId,
        projectId,
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "parent-feature",
        worktreePath: parentWorktree,
        createdBy: "user",
        creationSource: "web",
      });
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("delegate:start-parent"),
        threadId: parentThreadId,
        messageId: MessageId.make("delegate:parent-message"),
        text: "Delegate work",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const scope = {
        environmentId: EnvironmentId.make("delegated-worktree-test"),
        threadId: parentThreadId,
        providerSessionId: "parent-session",
        providerInstanceId: modelSelection.instanceId,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 1,
      };
      const input = {
        task: "Implement the child task",
        clientRequestId: "isolated-child",
        ...(other
          ? {
              target: {
                projectId:
                  scenario === "other-missing" ? ProjectId.make("missing") : otherProjectId,
              },
            }
          : {}),
        ...(scenario === "shared" || scenario === "other-shared"
          ? {}
          : { isolation: "worktree" as const }),
        ...(scenario === "skip-setup" ? { runSetupScript: false } : {}),
      };
      if (
        scenario === "fail-resolve" ||
        scenario === "foreign-checkout" ||
        scenario === "other-cloning" ||
        scenario === "other-missing"
      ) {
        const error = yield* service.delegateTask(scope, input).pipe(Effect.flip);
        assert.equal(error.code, "invalid_request");
        if (scenario === "other-cloning") assert.include(error.message, "still being cloned");
        assert.isEmpty((yield* threads.getThreadProjection(parentThreadId)).subagents);
        assert.equal(harness.createWorktree.mock.calls.length, 0);
        return;
      }
      const delegated = yield* service.delegateTask(scope, input);
      const childId = delegated.childThreadId;
      if (other) {
        const child = yield* threads.getThreadProjection(childId);
        assert.equal(child.thread.projectId, otherProjectId);
        assert.equal(child.thread.lineage.parentThreadId, parentThreadId);
        assert.equal((yield* service.delegateTask(scope, input)).taskId, delegated.taskId);
        if (scenario === "other-shared") {
          assert.isNull(child.thread.worktreePath);
          assert.isNull(child.thread.branch);
          assert.isEmpty(harness.createWorktree.mock.calls);
          assert.isEmpty(resolveCommit.mock.calls);
          assert.equal(child.runs[0]?.status, "starting");
          return;
        }
        if (scenario === "other-scratch") {
          assert.deepEqual(folders, [childId]);
          assert.equal(child.thread.worktreePath, "/scratch/child");
          assert.isEmpty(harness.createWorktree.mock.calls);
          assert.isEmpty(harness.runSetup.mock.calls);
          return;
        }
      }
      if (scenario === "shared") {
        const child = yield* threads.getThreadProjection(childId);
        assert.equal(child.thread.worktreePath, parentWorktree);
        assert.equal(child.thread.branch, "parent-feature");
        assert.equal(child.runs[0]?.status, "starting");
        assert.equal(harness.createWorktree.mock.calls.length, 0);
        assert.equal(harness.runSetup.mock.calls.length, 0);
        assert.equal(resolveCommit.mock.calls.length, 0);
        return;
      }
      const assertCannotBypassPreparation = Effect.gen(function* () {
        const error = yield* threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("unsafe-isolated-resume"),
            threadId: childId,
            messageId: MessageId.make("unsafe-isolated-resume"),
            text: "Continue",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.flip);
        assert.include(
          String("cause" in error ? error.cause : error),
          "did not finish workspace preparation",
        );
        assert.equal((yield* threads.getThreadProjection(childId)).runs.length, 1);
      });
      const waitStatus = (status: string) =>
        threads.streamStoredEventsFrom({ threadId: childId, eventType: "run.updated" }).pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" && stored.event.payload.status === status,
          ),
          Stream.runHead,
        );
      if (["cancel-checkout", "partial-cleanup-fails"].includes(scenario))
        yield* Deferred.await(checkoutEntered);
      else if (scenario === "skip-setup") yield* waitStatus("starting");
      else yield* Deferred.await(setupEntered);
      if (scenario === "cancel-async") yield* waitStatus("starting");
      assert.equal((yield* service.delegateTask(scope, input)).taskId, delegated.taskId);
      assert.equal(harness.createWorktree.mock.calls.length, 1);
      if (other) {
        assert.deepEqual(resolveCommit.mock.calls, [
          [{ cwd: "/elsewhere", revision: "refs/remotes/origin/release" }],
        ]);
        assert.deepInclude(harness.createWorktree.mock.calls[0]?.[0], {
          cwd: "/elsewhere",
          refName: "remote-main-sha",
        });
      } else {
        assert.deepEqual(resolveCommit.mock.calls, [
          [{ cwd: parentWorktree ?? "/repo", revision: "HEAD" }],
          ...(parentWorktree === null ? [] : [[{ cwd: "/repo", revision: "parent-local-commit" }]]),
        ]);
        assert.equal(harness.createWorktree.mock.calls[0]?.[0].refName, "parent-local-commit");
      }
      assert.equal(
        (yield* threads.getThreadProjection(parentThreadId)).thread.worktreePath,
        parentWorktree,
      );
      if (
        [
          "cancel-setup",
          "other-cancel",
          "cancel-checkout",
          "cancel-async",
          "cleanup-fails",
          "partial-cleanup-fails",
          "parent-stop",
        ].includes(scenario)
      ) {
        if (scenario === "parent-stop") {
          yield* threads.dispatch({
            type: "thread.stop",
            commandId: CommandId.make("delegate:stop-parent"),
            threadId: parentThreadId,
          });
          yield* threads.stopDelegatedTasks({
            threadId: parentThreadId,
            commandId: CommandId.make("delegate:stop-parent"),
          });
        } else yield* service.cancelTask(scope, { taskId: delegated.taskId });
        if (!["cancel-checkout", "partial-cleanup-fails"].includes(scenario))
          yield* Deferred.await(terminalClosed);
        if (scenario === "cancel-async") {
          const stopped = yield* threads.getThreadProjection(childId);
          assert.equal(stopped.thread.worktreePath, "/repo-worktrees/feature");
          assert.equal(stopped.checkpointScopes[0]?.cwd, "/repo-worktrees/feature");
          assert.equal(harness.removeWorktree.mock.calls.length, 0);
        } else {
          yield* Deferred.await(removalAttempted);
          if (scenario === "partial-cleanup-fails") {
            yield* threads
              .streamStoredEventsFrom({ threadId: childId, eventType: "thread.metadata-updated" })
              .pipe(
                Stream.filter(
                  (stored) =>
                    stored.event.type === "thread.metadata-updated" &&
                    stored.event.payload.worktreePath === "/repo-worktrees/partial",
                ),
                Stream.runHead,
              );
          } else if (scenario !== "cleanup-fails") {
            yield* threads
              .streamStoredEventsFrom({ threadId: childId, eventType: "thread.metadata-updated" })
              .pipe(
                Stream.filter(
                  (stored) =>
                    stored.event.type === "thread.metadata-updated" &&
                    stored.event.payload.worktreePath === null,
                ),
                Stream.runHead,
              );
          }
          const stopped = yield* threads.getThreadProjection(childId);
          assert.equal(
            stopped.thread.worktreePath,
            scenario === "cleanup-fails"
              ? "/repo-worktrees/feature"
              : scenario === "partial-cleanup-fails"
                ? "/repo-worktrees/partial"
                : null,
          );
          assert.isEmpty(stopped.checkpointScopes);
          assert.equal(harness.removeWorktree.mock.calls.length, 1);
        }
        const stopped = yield* threads.getThreadProjection(childId);
        assert.equal(stopped.runs[0]?.status, "interrupted");
        if (scenario !== "cancel-async") yield* assertCannotBypassPreparation;
        return;
      }
      yield* Deferred.succeed(allowSetup, undefined);
      yield* waitStatus(scenario === "fail-setup" ? "failed" : "starting");
      const prepared = yield* threads.getThreadProjection(childId);
      assert.equal(prepared.thread.worktreePath, "/repo-worktrees/feature");
      assert.equal(harness.runSetup.mock.calls.length, scenario === "skip-setup" ? 0 : 1);
      if (scenario === "fail-setup") {
        yield* assertCannotBypassPreparation;
        assert.isEmpty(prepared.checkpointScopes);
        assert.equal(harness.removeWorktree.mock.calls.length, 0);
        assert.equal((yield* service.delegateTask(scope, input)).taskId, delegated.taskId);
        assert.equal(harness.createWorktree.mock.calls.length, 1);
        const retry = yield* service.delegateTask(scope, {
          ...input,
          clientRequestId: "retry-after-failure",
        });
        assert.notEqual(retry.taskId, delegated.taskId);
      } else assert.equal(prepared.checkpointScopes[0]?.cwd, "/repo-worktrees/feature");
    }).pipe(Effect.provide(Layer.merge(harness.layer, serviceLayer)));
  }),
);

it.effect(
  "isolated delegation uses the parent's real HEAD and leaves dirty files in the parent",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "test-rig-delegation-" });
      const repo = `${root}/repo`;
      const parent = `${root}/parent`;
      const child = `${root}/child`;
      yield* fs.makeDirectory(repo);
      const git = (cwd: string, args: ReadonlyArray<string>) =>
        driver.execute({ operation: "delegation-test", cwd, args });
      yield* git(repo, ["init", "-b", "main"]);
      yield* git(repo, ["config", "user.name", "Delegation test"]);
      yield* git(repo, ["config", "user.email", "delegation@example.invalid"]);
      yield* fs.writeFileString(`${repo}/tracked.txt`, "root commit\n");
      yield* git(repo, ["add", "."]);
      yield* git(repo, ["commit", "-m", "root"]);
      yield* git(repo, ["worktree", "add", "-b", "parent-feature", parent]);
      yield* fs.writeFileString(`${parent}/tracked.txt`, "parent commit\n");
      yield* git(parent, ["commit", "-am", "parent"]);
      const parentHead = yield* driver.resolveCommit({ cwd: parent, revision: "HEAD" });
      yield* fs.writeFileString(`${parent}/tracked.txt`, "uncommitted parent edit\n");
      yield* fs.writeFileString(`${parent}/untracked.txt`, "parent only\n");
      const harness = makeHarness({
        workspaceRoot: repo,
        providers: [delegationProvider],
        createWorktree: (input, options) =>
          driver.createWorktree({ ...input, path: child }, options),
        generateBranchName: () => Effect.never,
      });
      const serviceLayer = OrchestratorMcpService.layer.pipe(
        Layer.provide(harness.layer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(Layer.succeed(GitVcsDriver.GitVcsDriver, driver)),
        Layer.provide(Layer.mock(ProviderInstanceRegistry)({})),
        Layer.provide(Layer.mock(ScheduledTasks.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
      );
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const parentId = ThreadId.make("git:parent");
        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make("git:create-parent"),
          threadId: parentId,
          projectId,
          title: "Parent",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "parent-feature",
          worktreePath: parent,
          createdBy: "user",
          creationSource: "web",
        });
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("git:parent-message"),
          threadId: parentId,
          messageId: MessageId.make("git:parent-message"),
          text: "Delegate",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const scope = {
          environmentId: EnvironmentId.make("git:environment"),
          threadId: parentId,
          providerSessionId: "git:session",
          providerInstanceId: modelSelection.instanceId,
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 1,
        };
        const task = yield* service.delegateTask(scope, {
          task: "Inspect files",
          isolation: "worktree",
          runSetupScript: false,
          clientRequestId: "git:child",
        });
        yield* threads
          .streamStoredEventsFrom({ threadId: task.childThreadId, eventType: "run.updated" })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" && stored.event.payload.status === "starting",
            ),
            Stream.runHead,
          );
        assert.equal(
          (yield* driver.resolveCommit({ cwd: child, revision: "HEAD" })).commitSha,
          parentHead.commitSha,
        );
        assert.equal(yield* fs.readFileString(`${child}/tracked.txt`), "parent commit\n");
        assert.isFalse(yield* fs.exists(`${child}/untracked.txt`));
        assert.equal(
          yield* fs.readFileString(`${parent}/tracked.txt`),
          "uncommitted parent edit\n",
        );
        assert.equal(yield* fs.readFileString(`${parent}/untracked.txt`), "parent only\n");
        assert.equal(harness.runSetup.mock.calls.length, 0);
        yield* service.cancelTask(scope, { taskId: task.taskId });
        assert.isTrue(yield* fs.exists(child));
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("git:child-followup"),
          threadId: task.childThreadId,
          messageId: MessageId.make("git:child-followup"),
          text: "Continue in the existing checkout",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const continued = yield* threads.getThreadProjection(task.childThreadId);
        assert.equal(continued.runs.at(-1)?.status, "starting");
        assert.equal(continued.checkpointScopes.at(-1)?.cwd, child);
      }).pipe(Effect.provide(Layer.merge(harness.layer, serviceLayer)));
    }).pipe(
      Effect.provide(
        GitVcsDriver.layer.pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "delegation-git-" })),
          Layer.provide(VcsProcess.layer),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect("cleans up when Stop wins release before its event reaches preparation", () =>
  Effect.gen(function* () {
    const releasing = yield* Deferred.make<void>();
    const allowRelease = yield* Deferred.make<void>();
    const harness = makeHarness({
      preparationThreads: (threads) => ({
        ...threads,
        streamStoredEventsFrom: () => Stream.never,
        dispatch: (command) =>
          command.type === "prepared-run.release"
            ? Deferred.succeed(releasing, undefined).pipe(
                Effect.andThen(Deferred.await(allowRelease)),
                Effect.andThen(threads.dispatch(command)),
              )
            : threads.dispatch(command),
      }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "release-race",
          thread: "release-race",
          message: "Start after setup",
          workspace: { type: "worktree", baseRef: "main", branch: "test-release-race" },
        }),
      );
      yield* Deferred.await(releasing);
      yield* threads.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("release-race:stop"),
        threadId: launched.threadId,
      });
      yield* Deferred.succeed(allowRelease, undefined);
      yield* threads
        .streamStoredEventsFrom({
          threadId: launched.threadId,
          eventType: "thread.metadata-updated",
        })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "thread.metadata-updated" &&
              stored.event.payload.worktreePath === null,
          ),
          Stream.runHead,
        );
      const stopped = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(stopped.runs[0]?.status, "interrupted");
      assert.isEmpty(stopped.checkpointScopes);
      assert.equal(harness.removeWorktree.mock.calls.length, 1);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("a run asked for a result stores what its agent submits once it fits the schema", () => {
  const harness = makeHarness({ runSetup: () => Effect.never });
  const outputSchema = {
    type: "object",
    properties: { verdict: { enum: ["merge", "fix-first"] } },
    required: ["verdict"],
  };
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const input = launchInput({
      command: "command:output:launch",
      thread: "thread:output",
      message: "Review it",
      workspace: { type: "worktree", baseRef: "main" },
    });
    const launched = yield* launches.launch({
      ...input,
      initialMessage: { ...input.initialMessage!, outputSchema },
    });
    const submit = (command: string, json: string) =>
      threads.submitRunOutput({
        threadId: launched.threadId,
        commandId: CommandId.make(command),
        json,
      });

    const rejected = yield* submit("command:output:bad", '{"verdict":"maybe"}').pipe(Effect.flip);
    assert.equal(rejected._tag, "ThreadManagementRunOutputRejectedError");
    // What did not fit is kept as the cause, for the agent that wrote it and nobody's logs.
    assert.equal(rejected.message, "The result does not match the schema.");
    assert.include(
      String((rejected as { cause?: { message?: string } }).cause?.message),
      "verdict",
    );
    const unparsed = yield* submit("command:output:text", "merge").pipe(Effect.flip);
    assert.include(unparsed.message, "not valid JSON");

    const accepted = yield* submit("command:output:good", '{"verdict":"merge","note":"kept"}');
    const stored = (yield* threads.getThreadProjection(launched.threadId)).runs.find(
      (run) => run.id === accepted.runId,
    );
    assert.deepStrictEqual(stored?.outputSchema, outputSchema);
    // Kept as submitted, including what the schema does not name.
    assert.deepStrictEqual(stored?.output?.value, { verdict: "merge", note: "kept" });

    // Asking for a result never joins the running turn, and a plain turn has nothing to submit to.
    const next = yield* threads.sendToThread({
      projectId,
      commandId: CommandId.make("command:output:next"),
      threadId: launched.threadId,
      messageId: MessageId.make("message:output:next"),
      text: "Review it again",
      attachments: [],
      mode: "steer",
      outputSchema,
      createdBy: "agent",
      creationSource: "mcp",
    });
    assert.equal(next.delivery, "queued");
    assert.deepStrictEqual(next.run.outputSchema, outputSchema);
    assert.isUndefined(next.run.output);
    const unusable = yield* threads
      .sendToThread({
        projectId,
        commandId: CommandId.make("command:output:unusable"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:output:unusable"),
        text: "Review it again",
        attachments: [],
        mode: "queue",
        outputSchema: { $ref: "#/$defs/Missing" },
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(Effect.result);
    assert.isTrue(Result.isFailure(unusable));
  }).pipe(Effect.provide(harness.layer));
});

it.effect("a run that was not asked for a result rejects a submission", () => {
  const harness = makeHarness({ runSetup: () => Effect.never });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const launched = yield* launches.launch(
      launchInput({
        command: "command:no-output:launch",
        thread: "thread:no-output",
        message: "Just talk",
        workspace: { type: "worktree", baseRef: "main" },
      }),
    );
    const rejected = yield* threads
      .submitRunOutput({
        threadId: launched.threadId,
        commandId: CommandId.make("command:no-output:submit"),
        json: "{}",
      })
      .pipe(Effect.flip);
    assert.include(rejected.message, "not asked for a result");
  }).pipe(Effect.provide(harness.layer));
});
