import { cleanupSchedulesTest } from "./testkit/ScheduledTaskCleanup.ts";
import { layerTest as worktreeRestoreTest } from "../workspace/restoreMissingWorktree.ts";
import * as CaptainReply from "./CaptainReplyReactor.ts";
import { markMovesTold, readUntoldMoves } from "./captain.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { EnvironmentToolkit } from "../mcp/toolkits/environment/tools.ts";
import { EnvironmentHandlersLive } from "../mcp/toolkits/environment/handlers.ts";
import { requestToolApproval } from "../mcp/requestToolApproval.ts";
import { requestGitHubApproval } from "../mcp/toolkits/github/approval.ts";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import { runFinalizationDependenciesTestLayer } from "./RunFinalizationService.testkit.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";
import { createOrchestrationV2TurnItemVisibility } from "@t3tools/shared/orchestrationV2Timeline";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  type ApplicationStoredEvent,
  type ThreadIssueLink,
  CheckpointId,
  EnvironmentId,
  ScheduledTaskId,
  CheckpointRef,
  CommandId,
  ContextTransferId,
  EventId,
  MessageId,
  NodeId,
  RuntimeRequestId,
  type OrchestrationV2RuntimeRequest,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2Run,
  ProjectId,
  type PullRequestDetail,
  PullRequestOperationError,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RunAttemptId,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../attachmentStore.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as ResourceCleanupService from "./ResourceCleanupService.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ServerConfig from "../config.ts";
import { V2SqlitePersistenceMemory as SqlitePersistenceMemory } from "../persistence/Layers/V2Sqlite.ts";
import * as OrchestrationEventStore from "./Services/OrchestrationEventStore.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as ProviderInstanceRegistry from "../provider/Services/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { groupSpawnedThread } from "../mcp/spawnGroup.ts";
import { ROLLBACK_FAILED_MESSAGE } from "./CheckpointRollbackService.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as ProviderContinuationRequests from "./ProviderContinuationRequests.ts";
import * as ProviderContinuationService from "./ProviderContinuationService.ts";
import * as IdAllocator from "./IdAllocator.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import { evaluatePullRequestWatch } from "./pullRequestWatch.ts";
import * as GitHubApi from "../sourceControl/GitHubApi.ts";
import * as GitHubPullRequestProvider from "../pullRequest/GitHubPullRequestProvider.ts";
import * as GitHubPullRequestCli from "../pullRequest/GitHubPullRequestCli.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ProjectStore from "./ProjectStore.ts";
import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2SessionRuntime,
  ProviderAdapterV2Shape,
} from "./ProviderAdapter.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import {
  OrchestrationEventInfrastructureLayerLive,
  OrchestrationV2EventSinkLayerLive,
  OrchestrationV2LayerLive,
  ProjectServiceLayerLive,
  RunExecutionServiceLayerLive,
  RunFinalizationServiceLayerLive,
} from "./runtimeLayer.ts";
import { shellStreamItemFromThreadShell } from "./ShellStream.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { provideDispatchModeLimit } from "./DispatchModeLimit.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const encodeJsonText = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const PlatformTestLayer = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({}),
);

const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-runtime-layer-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const alternateInstanceId = ProviderInstanceId.make("codex_alternate");

const VcsDriverRegistryTestLayer = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(ServerConfigLayer),
  Layer.provide(PlatformTestLayer),
);

const CheckpointStoreTestLayer = CheckpointStore.layer.pipe(
  Layer.provide(VcsDriverRegistryTestLayer),
);
const GitWorkflowTestLayer = Layer.mock(GitWorkflow.GitWorkflowService)({
  pruneWorktrees: () => Effect.void,
  createWorktree: () => Effect.succeed({} as never),
});
const ProjectServiceTestLayer = Layer.mock(ProjectService.ProjectService)({
  getById: () => Effect.succeed(Option.none()),
});

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by lifecycle tests"),
} as ProviderAdapterV2Shape;
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  // No supportedRuntimeModes: every runtime mode runs as stored.
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  adapter: {} as ProviderInstance["adapter"],
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;
const alternateProviderInstance = {
  ...providerInstance,
  instanceId: alternateInstanceId,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test:alternate",
  },
  displayName: "Codex alternate test",
  orchestrationAdapter: {
    ...orchestrationAdapter,
    instanceId: alternateInstanceId,
  },
} satisfies ProviderInstance;

const TestProviderInstanceRegistry = Layer.succeed(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  {
    getInstance: (instanceId) =>
      Effect.succeed(
        [providerInstance, alternateProviderInstance].find(
          (instance) => instanceId === instance.instanceId,
        ),
      ),
    listInstances: Effect.succeed([providerInstance, alternateProviderInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  },
);

/** Seed a project row the way a committed `project.created` event folds into it. */
const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: input.defaultModelSelection,
        scripts: [],
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    }),
  );

/** Move a seeded project the way a committed `project.meta-updated` event does. */
const moveProject = (projectId: ProjectId, workspaceRoot: string, updatedAt: string) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`move:${projectId}:${workspaceRoot}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: updatedAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.meta-updated",
      payload: { projectId, workspaceRoot, updatedAt },
    }),
  );

const makeTestLayer = (
  refreshDependencies: typeof runFinalizationDependenciesTestLayer = runFinalizationDependenciesTestLayer,
) =>
  Layer.mergeAll(
    OrchestrationV2LayerLive.pipe(
      Layer.provide(Layer.merge(worktreeRestoreTest, cleanupSchedulesTest)),
    ),
    OrchestrationV2EventSinkLayerLive,
    ProjectionStore.layer,
    EffectOutbox.layer,
    RunExecutionServiceLayerLive,
    RunFinalizationServiceLayerLive,
  ).pipe(
    Layer.provide(refreshDependencies),
    Layer.provide(McpSessionRegistryTestkit.layer),
    Layer.provideMerge(ProjectStore.layer),
    Layer.provide(SqlitePersistenceMemory),
    Layer.provide(CheckpointStoreTestLayer),
    Layer.provide(ServerConfigLayer),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provide(TestProviderInstanceRegistry),
    Layer.provide(GitWorkflowTestLayer),
    Layer.provide(ProjectServiceTestLayer),
    Layer.provide(PlatformTestLayer),
  );

const TestLayer = Layer.merge(makeTestLayer(), AgentPullRequestEnds.layer);

it.effect(
  "production run services refresh branches before turn end and workspace after capture",
  () =>
    Effect.gen(function* () {
      const toolRefreshed = yield* Deferred.make<void>();
      const turnRefreshed = yield* Deferred.make<void>();
      const ingestionDone = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<ProviderAdapterV2Event>();
      const localRefreshes: Array<{ cwd: string; branchOnly: boolean }> = [];
      const workspaceRefreshes: string[] = [];
      const projectRefreshes: ProjectId[] = [];
      const refreshDependencies = Layer.mergeAll(
        Layer.mock(WorkspaceEntries.WorkspaceEntries)({
          refresh: (cwd) =>
            Effect.sync(() => {
              workspaceRefreshes.push(cwd);
            }),
        }),
        Layer.mock(PullRequestService.PullRequestService)({
          refreshAfterTurn: (projectId) =>
            Effect.sync(() => {
              projectRefreshes.push(projectId);
            }).pipe(Effect.andThen(Deferred.succeed(turnRefreshed, undefined))),
        }),
        Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          refreshLocalStatus: (cwd, options) =>
            Effect.gen(function* () {
              localRefreshes.push({ cwd, branchOnly: options?.onlyIfBranchChanged === true });
              if (options?.onlyIfBranchChanged) yield* Deferred.succeed(toolRefreshed, undefined);
              return {
                isRepo: false,
                hasPrimaryRemote: false,
                isDefaultRef: false,
                refName: null,
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              };
            }),
        }),
      );
      yield* Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "test-rig-branch-refresh-" });
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const execution = yield* RunExecutionService.RunExecutionServiceV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const finalization = yield* RunFinalizationService.RunFinalizationService;
        const threadId = ThreadId.make("runtime-branch-refresh");
        const projectId = ProjectId.make("runtime-branch-refresh-project");
        const messageId = MessageId.make("runtime-branch-refresh-message");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("runtime-branch-refresh-create"),
          threadId,
          projectId,
          title: "Branch refresh",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("runtime-branch-refresh-start"),
          threadId,
          messageId,
          text: "Change the branch",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const startingRun = projection.runs[0]!;
        assert.equal(startingRun.status, "starting");
        const startedAt = yield* DateTime.now;
        const run = { ...startingRun, status: "running" as const, startedAt };
        const providerTurnId = ProviderTurnId.make("runtime-branch-refresh-provider-turn");
        const attempt = {
          ...projection.attempts[0]!,
          status: "running" as const,
          startedAt,
          providerTurnId,
        };
        const rootNode = {
          ...projection.nodes.find((node) => node.id === run.rootNodeId)!,
          status: "running" as const,
          startedAt,
        };
        const checkpointScope = projection.checkpointScopes[0]!;
        const providerThread = {
          ...projection.providerThreads[0]!,
          status: "active" as const,
          lastRunOrdinal: run.ordinal,
        };
        // This fixture calls execution directly; mirror the admission normally
        // committed by ProviderTurnStartService before its terminal writes.
        const admitted = yield* eventSink.writeIfRunCurrent({
          threadId,
          runId: run.id,
          activeAttemptId: attempt.id,
          expectedStatus: "starting",
          events: [
            {
              id: EventId.make("runtime-branch-refresh-running"),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: startedAt,
              payload: run,
            },
            {
              id: EventId.make("runtime-branch-refresh-attempt-running"),
              type: "run-attempt.updated",
              threadId,
              runId: run.id,
              occurredAt: startedAt,
              payload: attempt,
            },
            {
              id: EventId.make("runtime-branch-refresh-node-running"),
              type: "node.updated",
              threadId,
              runId: run.id,
              occurredAt: startedAt,
              payload: rootNode,
            },
            {
              id: EventId.make("runtime-branch-refresh-provider-active"),
              type: "provider-thread.updated",
              threadId,
              occurredAt: startedAt,
              payload: providerThread,
            },
          ],
        });
        assert.isTrue(admitted.committed);
        yield* execution.startRootRun({
          commandId: CommandId.make("runtime-branch-refresh-execute"),
          appThread: projection.thread,
          providerSessionId: ProviderSessionId.make("runtime-branch-refresh-session"),
          session: {
            events: Stream.fromQueue(events),
            subscribeEvents: Effect.succeed({
              events: Stream.fromQueue(events),
              close: Deferred.succeed(ingestionDone, undefined),
            }),
            startTurn: () => Effect.void,
          } as unknown as ProviderAdapterV2SessionRuntime,
          run,
          rootNode,
          checkpointScope,
          providerThread,
          attempt: { ...attempt, providerTurnId },
          attemptId: attempt.id,
          providerTurnOrdinal: 1,
          shouldFinalizeRun: () => Effect.succeed(true),
          message: {
            messageId,
            text: "Change the branch",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          modelSelection,
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd,
            approvalPolicy: "never",
            sandboxPolicy: {
              type: "readOnly",
              access: { type: "fullAccess" },
              networkAccess: false,
            },
          },
        });
        const now = yield* DateTime.now;
        yield* Queue.offer(events, {
          type: "turn_item.updated",
          driver,
          turnItem: {
            id: TurnItemId.make("runtime-branch-refresh-command"),
            threadId,
            runId: run.id,
            nodeId: rootNode.id,
            providerThreadId: providerThread.id,
            providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: "Change branch",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "command_execution",
            input: "git switch feature",
          },
        });
        yield* Deferred.await(toolRefreshed);
        assert.deepEqual(localRefreshes, [{ cwd, branchOnly: true }]);
        assert.deepEqual(projectRefreshes, []);
        assert.deepEqual(workspaceRefreshes, []);

        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: providerThread.id,
          providerTurnId,
          runOrdinal: run.ordinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Deferred.await(turnRefreshed);
        yield* Deferred.await(ingestionDone);
        const terminal = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(terminal.runs.find((row) => row.id === run.id)?.status, "waiting");
        yield* finalization.finalize({ threadId, runId: run.id, scopeId: checkpointScope.id });
        const finalized = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(finalized.runs.find((row) => row.id === run.id)?.status, "completed");
        assert.deepEqual(projectRefreshes, [projectId]);
        assert.deepEqual(workspaceRefreshes, [cwd]);
        assert.deepEqual(localRefreshes, [
          { cwd, branchOnly: true },
          { cwd, branchOnly: false },
        ]);
      }).pipe(
        Effect.provide(
          makeTestLayer(refreshDependencies).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    }),
);

const LegacyImportTestLayer = OrchestrationV2LayerLive.pipe(
  Layer.provide(Layer.merge(worktreeRestoreTest, cleanupSchedulesTest)),
  Layer.provide(runFinalizationDependenciesTestLayer),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provide(CheckpointStoreTestLayer),
  Layer.provide(ServerConfigLayer),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(TestProviderInstanceRegistry),
  Layer.provide(GitWorkflowTestLayer),
  Layer.provide(ProjectServiceTestLayer),
  Layer.provide(PlatformTestLayer),
);

const ProjectDeletionTestLayer = Layer.mergeAll(
  OrchestrationV2LayerLive.pipe(
    Layer.provide(Layer.merge(worktreeRestoreTest, cleanupSchedulesTest)),
    Layer.provide(ProjectServiceLayerLive),
  ),
  ProjectServiceLayerLive,
  OrchestrationV2EventSinkLayerLive,
  ProjectionStore.layer,
).pipe(
  Layer.provide(
    Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
    }),
  ),
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(runFinalizationDependenciesTestLayer),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provide(SqlitePersistenceMemory),
  Layer.provide(CheckpointStoreTestLayer),
  Layer.provide(
    ResourceCleanupService.live.pipe(
      Layer.provide(Layer.mock(TerminalManager.TerminalManager)({ close: () => Effect.void })),
    ),
  ),
  Layer.provideMerge(ServerConfigLayer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(TestProviderInstanceRegistry),
  Layer.provide(GitWorkflowTestLayer),
  Layer.provideMerge(PlatformTestLayer),
);

const writeHtmlRenderRun = Effect.fn("test.writeHtmlRenderRun")(function* (input: {
  readonly threadId: ThreadId;
  readonly key: string;
  readonly ordinal: number;
}) {
  const eventSink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const runId = RunId.make(`html-fork-run:${input.key}`);
  const messageId = MessageId.make(`html-fork-message:${input.key}`);
  const attachmentId = createAttachmentId(input.threadId, "html")!;
  const fileSystem = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const pagePath = (yield* Path.Path).join(attachmentsDir, `${attachmentId}.html`);
  yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
  yield* fileSystem.writeFileString(pagePath, "<p>Page</p>");
  yield* eventSink.write({
    commandId: CommandId.make(`seed-fork:${input.key}`),
    events: [
      {
        id: EventId.make(`html-fork-run:${input.key}`),
        type: "run.created",
        providerInstanceId: modelSelection.instanceId,
        threadId: input.threadId,
        runId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId: input.threadId,
          ordinal: input.ordinal,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          providerThreadId: null,
          userMessageId: messageId,
          rootNodeId: null,
          activeAttemptId: null,
          status: "completed",
          queuePosition: null,
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
      {
        id: EventId.make(`html-fork-message:${input.key}`),
        type: "message.updated",
        threadId: input.threadId,
        runId,
        occurredAt: now,
        payload: {
          id: messageId,
          threadId: input.threadId,
          runId,
          nodeId: null,
          role: "user",
          text: "Publish a page",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        id: EventId.make(`html-fork-item:${input.key}`),
        type: "turn-item.updated",
        threadId: input.threadId,
        runId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`html-fork-item:${input.key}`),
          type: "dynamic_tool",
          threadId: input.threadId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 0,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          toolName: "mcp__t3-code__html_render",
          input: {},
          output: [
            {
              type: "text",
              text: yield* encodeJsonText({
                htmlRender: { attachmentId, title: "Page", height: 300 },
              }),
            },
          ],
        },
      },
    ],
  });
  return { runId, pagePath };
});

it.layer(ProjectDeletionTestLayer)("project deletion during thread commands", (it) => {
  it.effect("waits for an in-flight thread update before planning deletion", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const projectId = ProjectId.make("runtime-project-delete-concurrent");
      const threadId = ThreadId.make("runtime-thread-delete-concurrent");
      const updateCommandId = CommandId.make("runtime-thread-delete-concurrent-update");
      yield* projects.create({
        commandId: CommandId.make("runtime-project-delete-concurrent-create"),
        projectId,
        title: "Concurrent deletion",
        workspaceRoot: "/work/concurrent-deletion",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("runtime-thread-delete-concurrent-create"),
        createdBy: "user",
        creationSource: "web",
        threadId,
        projectId,
        title: "Original title",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });

      const updateReady = yield* Deferred.make<void>();
      const releaseUpdate = yield* Deferred.make<void>();
      const deletionQueued = yield* Deferred.make<void>();
      const commitCommand = eventSink.commitCommand;
      const withLock = executor.withLock;
      let threadLockRequests = 0;
      const commitSpy = vi
        .spyOn(eventSink, "commitCommand")
        .mockImplementation((input) =>
          input.commandId === updateCommandId
            ? Deferred.succeed(updateReady, undefined).pipe(
                Effect.andThen(Deferred.await(releaseUpdate)),
                Effect.andThen(commitCommand(input)),
              )
            : commitCommand(input),
        );
      const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] = (
        key,
        effect,
      ) => {
        if (key !== threadId || ++threadLockRequests !== 2) return withLock(key, effect);
        return Deferred.succeed(deletionQueued, undefined).pipe(
          Effect.andThen(withLock(key, effect)),
        );
      };
      const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observeLock);
      yield* Effect.gen(function* () {
        const updateFiber = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: updateCommandId,
            threadId,
            title: "Updated before deletion",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.raceFirst(
          Deferred.await(updateReady),
          Fiber.join(updateFiber).pipe(
            Effect.andThen(Effect.die("The update completed before reaching its commit barrier.")),
          ),
        );
        const deleteFiber = yield* projects
          .delete({
            commandId: CommandId.make("runtime-project-delete-concurrent-delete"),
            projectId,
            force: true,
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.raceFirst(
          Deferred.await(deletionQueued),
          Fiber.join(deleteFiber).pipe(
            Effect.andThen(Effect.die("Project deletion bypassed the in-flight thread command.")),
          ),
        );
        yield* Deferred.succeed(releaseUpdate, undefined);
        yield* Fiber.join(updateFiber);
        const deletedProject = yield* Fiber.join(deleteFiber);
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.isNotNull(deletedProject.deletedAt);
        assert.isNotNull(projection.thread.deletedAt);
        assert.equal(projection.thread.title, "Updated before deletion");
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            commitSpy.mockRestore();
            lockSpy.mockRestore();
          }),
        ),
      );
    }),
  );
  for (const removal of ["thread", "project"] as const) {
    it.effect(
      "deletes all attached conversations and descendants when deleting a captain's " + removal,
      () =>
        Effect.gen(function* () {
          const projects = yield* ProjectService.ProjectService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
            captainsEnabled: true,
          });
          let serial = 0;
          const id = () => CommandId.make("return-" + removal + "-" + ++serial);
          const home = ProjectId.make(id());
          const away = ProjectId.make(id());
          const captain = ThreadId.make(id());
          const worker = ThreadId.make(id());
          for (const [projectId, threadId] of [
            [home, captain],
            [away, worker],
          ] as const) {
            yield* projects.create({
              commandId: id(),
              projectId,
              title: projectId,
              workspaceRoot: "/work/" + projectId,
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: id(),
              threadId,
              projectId,
              title: threadId,
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
              captain: threadId === captain,
            });
          }
          const read = (threadId: ThreadId) => orchestrator.getThreadProjection(threadId);
          const delegate = Effect.fnUntraced(function* (threadId: ThreadId) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: id(),
              threadId,
              messageId: MessageId.make(id()),
              text: "Check the release",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const run = (yield* read(threadId)).runs[0]!;
            const receipt = yield* orchestrator.dispatch({
              type: "delegated_task.request",
              commandId: id(),
              parentThreadId: threadId,
              parentRunId: run.id,
              parentNodeId: run.rootNodeId!,
              projectId: away,
              task: "Check the release",
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              createdBy: "agent",
              creationSource: "mcp",
            });
            return receipt.storedEvents.find(({ event }) => event.type === "thread.created")!.event
              .threadId;
          });
          const nested = yield* delegate(worker);
          const owned = yield* delegate(captain);
          yield* orchestrator.dispatch({
            type: "thread.captain.assign",
            commandId: id(),
            threadId: worker,
            captainThreadId: captain,
          });
          assert.equal((yield* read(nested)).thread.lineage.rootThreadId, captain);
          const remove =
            removal === "thread"
              ? orchestrator
                  .dispatch({ type: "thread.delete", commandId: id(), threadId: captain })
                  .pipe(Effect.asVoid)
              : projects
                  .delete({ commandId: id(), projectId: home, force: true })
                  .pipe(Effect.asVoid);
          yield* remove;
          yield* remove;
          assert.isNotNull((yield* read(captain)).thread.deletedAt);
          assert.isNotNull((yield* read(owned)).thread.deletedAt);
          assert.isNotNull((yield* read(worker)).thread.deletedAt);
          assert.isNotNull((yield* read(nested)).thread.deletedAt);
        }),
    );
  }

  it.effect("a task in another project starts clean there and goes with its parent's project", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const [home, away, third, closing] = ["home", "away", "third", "closing"].map((name) =>
        ProjectId.make(`cross-${name}`),
      ) as [ProjectId, ProjectId, ProjectId, ProjectId];
      for (const projectId of [home, away, third, closing])
        yield* projects.create({
          commandId: CommandId.make(projectId),
          projectId,
          title: projectId,
          workspaceRoot: `/work/${projectId}`,
        });
      const parentId = ThreadId.make("cross-parent");
      const bystanderId = ThreadId.make("cross-bystander");
      for (const [threadId, projectId] of [
        [parentId, home],
        [bystanderId, away],
      ] as const)
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(threadId),
          threadId,
          projectId,
          title: threadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "feature/parent",
          worktreePath: "/work/parent-worktree",
          createdBy: "user",
          creationSource: "web",
        });
      const parent = (yield* orchestrator.getThreadProjection(parentId)).thread;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("cross-parent-pr"),
            type: "thread.metadata-updated",
            threadId: parentId,
            occurredAt: yield* DateTime.now,
            payload: {
              ...parent,
              issues: [
                {
                  projectId: home,
                  tracker: "jira",
                  host: "jira.example.com",
                  scope: "HOME",
                  key: "HOME-1",
                  url: "https://jira.example.com/browse/HOME-1",
                  source: "user",
                  displayKey: "HOME-1",
                  title: "Home only",
                },
              ],
              branchPullRequest: {
                projectId: home,
                repository: "acme/app",
                number: 1,
                url: "https://github.com/acme/app/pull/1",
              },
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("cross-start"),
        threadId: parentId,
        messageId: MessageId.make("cross-start"),
        text: "Delegate.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const delegate = Effect.fnUntraced(function* (
        parentThreadId: ThreadId,
        projectId: ProjectId,
        key: string,
      ) {
        const run = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
        const { storedEvents } = yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make(key),
          parentThreadId,
          projectId,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "Work there.",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const created = storedEvents.find(({ event }) => event.type === "thread.created")!.event;
        return (yield* orchestrator.getThreadProjection(created.threadId)).thread;
      });

      yield* Effect.flip(delegate(parentId, ProjectId.make("cross-missing"), "cross-missing"));
      const child = yield* delegate(parentId, away, "cross-child");
      assert.deepInclude(child, {
        projectId: away,
        branch: null,
        worktreePath: null,
        branchPullRequest: null,
      });
      assert.equal(child.lineage.parentThreadId, parentId);
      assert.equal(child.lineage.rootThreadId, parentId);
      assert.deepEqual(child.issues ?? [], []);
      assert.deepEqual(child.pullRequests, []);
      assert.isNull(child.linkedPullRequest);
      const grandchild = yield* delegate(child.id, third, "cross-grandchild");
      const deletedAt = (threadId: ThreadId) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ thread }) => thread.deletedAt);

      // Removing the destination waits for a child that was admitted but not yet committed.
      const admitted = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const removalQueued = yield* Deferred.make<void>();
      const { commitCommand } = eventSink;
      const { withProjectLock } = executor;
      const commitSpy = vi
        .spyOn(eventSink, "commitCommand")
        .mockImplementation((input) =>
          input.commandId === "cross-late"
            ? Deferred.succeed(admitted, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(commitCommand(input)),
              )
            : commitCommand(input),
        );
      const late = yield* Effect.gen(function* () {
        const delegating = yield* delegate(parentId, closing, "cross-late").pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(admitted);
        const observe: typeof withProjectLock = (key, effect) =>
          Effect.andThen(Deferred.succeed(removalQueued, undefined), withProjectLock(key, effect));
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.spyOn(executor, "withProjectLock").mockImplementation(observe)),
          (spy) => Effect.sync(() => spy.mockRestore()),
        );
        const removing = yield* projects
          .delete({ commandId: CommandId.make("cross-close"), projectId: closing, force: true })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.raceFirst(Deferred.await(removalQueued), Fiber.await(removing));
        yield* Deferred.succeed(release, undefined);
        const late = yield* Fiber.join(delegating);
        yield* Fiber.join(removing);
        return late;
      }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(() => commitSpy.mockRestore())));
      assert.isNotNull(yield* deletedAt(late.id));
      // Removing the destination cancels the child's task back in its surviving parent.
      yield* orchestrator
        .streamStoredEventsFrom({ threadId: parentId, eventType: "subagent.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "subagent.updated" &&
              event.payload.childThreadId === late.id &&
              event.payload.status === "cancelled",
          ),
          Stream.runHead,
        );
      yield* Effect.flip(delegate(parentId, closing, "cross-closed"));
      assert.isNull(yield* deletedAt(parentId));

      yield* projects.delete({
        commandId: CommandId.make("cross-remove"),
        projectId: home,
        force: true,
      });
      assert.isNotNull(yield* deletedAt(child.id));
      assert.isNotNull(yield* deletedAt(grandchild.id));
      assert.isNull(yield* deletedAt(bystanderId));
    }),
  );

  it.effect("deleted sources keep the html_render pages any live fork shows", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const fileSystem = yield* FileSystem.FileSystem;
      const projectId = ProjectId.make("html-fork-project");
      const sourceThreadId = ThreadId.make("html-fork-source");
      const forkThreadId = ThreadId.make("html-fork-target");
      yield* projects.create({
        commandId: CommandId.make("html-fork-project"),
        projectId,
        title: "Page family",
        workspaceRoot: "/work/html-fork",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("html-fork-create"),
        threadId: sourceThreadId,
        projectId,
        title: "Page source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const inherited = yield* writeHtmlRenderRun({
        threadId: sourceThreadId,
        key: "inherited",
        ordinal: 1,
      });
      const fork = (sourceThreadId: ThreadId, runId: RunId, targetThreadId: ThreadId) =>
        orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`html-fork:${targetThreadId}`),
          sourceThreadId,
          targetThreadId,
          sourcePoint: { type: "run", runId },
          createdBy: "user",
          creationSource: "web",
        });
      yield* fork(sourceThreadId, inherited.runId, forkThreadId);
      const forkPage = yield* writeHtmlRenderRun({
        threadId: forkThreadId,
        key: "fork",
        ordinal: 1,
      });
      const [first, second] = [ThreadId.make("html-fork-first"), ThreadId.make("html-fork-second")];
      yield* fork(forkThreadId, forkPage.runId, first);
      // Project deletion goes newest first, so it reaches `second` before `first`.
      yield* TestClock.adjust("1 second");
      yield* fork(forkThreadId, forkPage.runId, second);
      const firstRun = yield* writeHtmlRenderRun({ threadId: first, key: "first", ordinal: 1 });
      const later = yield* writeHtmlRenderRun({
        threadId: sourceThreadId,
        key: "later",
        ordinal: 2,
      });
      const deleteThread = (threadId: ThreadId) =>
        orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make(`html-fork-delete:${threadId}`),
          threadId,
        });
      const pagesOnDisk = Effect.gen(function* () {
        yield* worker.drain();
        return yield* Effect.forEach([inherited, forkPage, later], (page) =>
          fileSystem.exists(page.pagePath),
        );
      });
      yield* deleteThread(forkThreadId);
      yield* deleteThread(sourceThreadId);
      assert.deepEqual(yield* pagesOnDisk, [true, true, false]);

      // `first` still shows the deleted source's inherited response, but nothing shows its later one.
      yield* fork(sourceThreadId, inherited.runId, ThreadId.make("html-fork-of-inherited"));
      const forkOfUnshown = yield* fork(
        sourceThreadId,
        later.runId,
        ThreadId.make("html-fork-of-unshown"),
      ).pipe(Effect.flip);
      assert.include(String("cause" in forkOfUnshown && forkOfUnshown.cause), "was deleted");

      // `first`'s delete pauses after reading what to free. A fork of it and the project delete,
      // which reaches `second`, must each wait on a lock it holds rather than decide on the same
      // state; `blocked` hears each request for one.
      const firstPlanned = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const blocked = yield* Queue.unbounded<void>();
      const readAttachmentIds = projections.getThreadAttachmentIds;
      const attachmentSpy = vi
        .spyOn(projections, "getThreadAttachmentIds")
        .mockImplementation((threadId) =>
          threadId === first
            ? readAttachmentIds(threadId).pipe(
                Effect.tap(() => Deferred.succeed(firstPlanned, undefined)),
                Effect.tap(() => Deferred.await(releaseFirst)),
              )
            : readAttachmentIds(threadId),
        );
      const deletionHeld = yield* Ref.make(false);
      const requestsHeld = (held: Effect.Effect<boolean>) =>
        Effect.all([Deferred.isDone(firstPlanned), held]).pipe(
          Effect.flatMap(([planned, isHeld]) =>
            planned && isHeld ? Queue.offer(blocked, undefined) : Effect.void,
          ),
        );
      const { withLock, withDeletionLock } = executor;
      const observeLock: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withLock"] = (
        key,
        effect,
      ) => requestsHeld(Effect.succeed(key === first)).pipe(Effect.andThen(withLock(key, effect)));
      const observeDeletion: ThreadCommandExecutor.ThreadCommandExecutor["Service"]["withDeletionLock"] =
        (effect) =>
          requestsHeld(Ref.get(deletionHeld)).pipe(
            Effect.andThen(
              withDeletionLock(
                Ref.set(deletionHeld, true).pipe(
                  Effect.andThen(effect),
                  Effect.ensuring(Ref.set(deletionHeld, false)),
                ),
              ),
            ),
          );
      const lockSpy = vi.spyOn(executor, "withLock").mockImplementation(observeLock);
      const deletionSpy = vi
        .spyOn(executor, "withDeletionLock")
        .mockImplementation(observeDeletion);
      const forkOfDeleted = yield* Effect.gen(function* () {
        const firstFiber = yield* deleteThread(first).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(firstPlanned);
        const forkFiber = yield* fork(first, firstRun.runId, ThreadId.make("html-fork-late")).pipe(
          Effect.match({
            onSuccess: () => "created",
            onFailure: (error) => ("cause" in error ? String(error.cause) : error._tag),
          }),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Effect.raceFirst(Queue.take(blocked), Fiber.await(forkFiber));
        const projectFiber = yield* projects
          .delete({ commandId: CommandId.make("html-fork-project-delete"), projectId, force: true })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.raceFirst(Queue.take(blocked), Fiber.await(projectFiber));
        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Fiber.join(firstFiber);
        yield* Fiber.join(projectFiber);
        return yield* Fiber.join(forkFiber);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            lockSpy.mockRestore();
            deletionSpy.mockRestore();
            attachmentSpy.mockRestore();
          }),
        ),
      );
      assert.deepEqual(
        { afterLastForks: yield* pagesOnDisk, forkOfDeleted },
        { afterLastForks: [false, false, false], forkOfDeleted: `Thread ${first} was deleted.` },
      );
    }),
  );
});

const SharedApplicationDataPlaneTestLayer = Layer.mergeAll(
  OrchestrationV2LayerLive.pipe(
    Layer.provide(Layer.merge(worktreeRestoreTest, cleanupSchedulesTest)),
    Layer.provide(ProjectServiceLayerLive),
  ),
  ProjectServiceLayerLive,
  OrchestrationV2EventSinkLayerLive,
  OrchestrationEventInfrastructureLayerLive,
).pipe(
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      request: () => Effect.void,
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(runFinalizationDependenciesTestLayer),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provide(CheckpointStoreTestLayer),
  Layer.provide(ServerConfigLayer),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(TestProviderInstanceRegistry),
  Layer.provide(GitWorkflowTestLayer),
  Layer.provide(PlatformTestLayer),
);

it.layer(TestLayer)("OrchestrationV2LayerLive", (it) => {
  it.effect("emits model updates separately from provider switches", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-model-selection-events");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-model-selection-events-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-model-selection-events-project"),
        title: "Model selection events",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });

      const sameInstance = yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("runtime-layer-model-selection-events-update"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-5.5" },
      });
      assert.deepEqual(
        sameInstance.storedEvents.map((stored) => stored.event.type),
        ["thread.model-selection-updated"],
      );

      const differentInstance = yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("runtime-layer-model-selection-events-switch"),
        threadId,
        modelSelection: { instanceId: alternateInstanceId, model: "gpt-5.5" },
      });
      assert.deepEqual(
        differentInstance.storedEvents.map((stored) => stored.event.type),
        ["thread.provider-switched"],
      );
    }),
  );

  it.effect("rejects branch adoption after concurrent metadata or a newer run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("branch-adoption-cas");
      yield* seedProject({
        projectId: ProjectId.make("branch-cas-project"),
        title: "CAS",
        workspaceRoot: "/tmp/branch-cas",
        defaultModelSelection: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("branch-cas-create"),
        threadId,
        projectId: ProjectId.make("branch-cas-project"),
        title: "Original",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const expected = yield* projections.getThread(threadId);
      const now = yield* DateTime.now;
      const event = {
        id: EventId.make("branch-cas-adopt"),
        type: "thread.metadata-updated" as const,
        threadId,
        occurredAt: now,
        payload: { ...expected, branch: "feature", updatedAt: now },
      };
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("branch-cas-title"),
        threadId,
        title: "Renamed concurrently",
      });
      const rejected = yield* sink.writeIfThreadUnchanged({
        expected,
        runId: RunId.make("old-run"),
        events: [event],
      });
      assert.equal(rejected.committed, false);
      assert.equal((yield* projections.getThread(threadId)).title, "Renamed concurrently");
      const current = yield* projections.getThread(threadId);
      const accepted = yield* sink.writeIfThreadUnchanged({
        expected: current,
        runId: RunId.make("old-run"),
        events: [{ ...event, payload: { ...current, branch: "feature", updatedAt: now } }],
      });
      assert.equal(accepted.committed, true);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("branch-cas-run"),
        threadId,
        messageId: MessageId.make("branch-cas-message"),
        text: "New run",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const newerRun = yield* sink.writeIfThreadUnchanged({
        expected: yield* projections.getThread(threadId),
        runId: RunId.make("old-run"),
        events: [{ ...event, id: EventId.make("branch-cas-stale-run") }],
      });
      assert.equal(newerRun.committed, false);
      assert.equal((yield* projections.getThread(threadId)).branch, "feature");
    }),
  );

  /**
   * Seeds already-persisted rollback requests to exercise old outbox records.
   * New rollback commands are rejected before they can create these effects.
   */
  const seedLegacyRollbackThread = (name: string) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make(name);
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${name}-create`),
        threadId,
        projectId: ProjectId.make(`${name}-project`),
        title: "Rollback failure",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        // Its own path, so other rollback tests keep an isolated worktree.
        worktreePath: `/tmp/t3-${name}`,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${name}-message`),
        threadId,
        messageId: MessageId.make(`${name}-message`),
        text: "Create the provider thread and checkpoint scope.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const scope = (yield* orchestrator.getThreadProjection(threadId)).checkpointScopes[0]!;
      const now = yield* DateTime.now;
      const checkpointId = CheckpointId.make(`${name}-checkpoint`);
      yield* eventSink.write({
        commandId: CommandId.make(`${name}-seed`),
        events: [
          {
            id: EventId.make(`${name}-checkpoint-event`),
            type: "checkpoint.captured",
            threadId,
            occurredAt: now,
            payload: {
              id: checkpointId,
              threadId,
              scopeId: scope.id,
              runId: null,
              nodeId: scope.nodeId,
              parentCheckpointId: null,
              ordinalWithinScope: 0,
              appRunOrdinal: null,
              ref: CheckpointRef.make(`refs/t3/${name}`),
              status: "ready",
              files: [],
              capturedAt: now,
            },
          },
        ],
      });
      // These tests cover rollback only, so drop the first message's start.
      yield* outbox.cancelUnsettled({
        threadId,
        effectTypes: ["provider-turn.start"],
        reason: "not under test",
      });
      return {
        threadId,
        rollback: (commandId: CommandId) =>
          Effect.gen(function* () {
            const projection = yield* orchestrator.getThreadProjection(threadId);
            const requestedAt = yield* DateTime.now;
            return yield* eventSink.writeWithEffects({
              commandId,
              events: [
                {
                  id: EventId.make(`${commandId}-request`),
                  type: "thread.metadata-updated",
                  threadId,
                  occurredAt: requestedAt,
                  payload: {
                    ...projection.thread,
                    rollbackRequestId: commandId,
                    rollbackFailure: null,
                    updatedAt: requestedAt,
                  },
                },
              ],
              effects: [
                {
                  id: `effect:${commandId}:provider-thread.rollback`,
                  commandId,
                  threadId,
                  request: {
                    type: "provider-thread.rollback",
                    providerThreadId: projection.thread.activeProviderThreadId!,
                    checkpointId,
                    scopeId: scope.id,
                    restoreFiles: false,
                  },
                },
              ],
            });
          }),
      };
    });

  it.effect(
    "settles historical rollback effects as unsupported and clears superseded failures",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const { threadId, rollback } = yield* seedLegacyRollbackThread("runtime-rollback-failure");

        const rollbackCommandId = CommandId.make("runtime-rollback-failure-rollback");
        yield* rollback(rollbackCommandId);
        // Retries back off on the clock; advance it until the worker gives up.
        for (let attempt = 0; attempt < 5; attempt++) {
          yield* worker.drain();
          yield* TestClock.adjust("30 seconds");
        }

        const [rollbackEffect] = yield* outbox.listByCommandId(rollbackCommandId);
        assert.equal(rollbackEffect?.status, "failed");
        const failed = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(failed.thread.rollbackFailure, {
          requestId: rollbackCommandId,
          message: ROLLBACK_FAILED_MESSAGE,
        });

        yield* rollback(CommandId.make("runtime-rollback-failure-retry"));
        const retried = yield* orchestrator.getThreadProjection(threadId);
        assert.isNull(retried.thread.rollbackFailure);
      }),
  );

  it.effect("ignores a late failure from a superseded historical rollback", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const { threadId, rollback } = yield* seedLegacyRollbackThread("runtime-rollback-superseded");

      const olderCommandId = CommandId.make("runtime-rollback-superseded-older");
      yield* rollback(olderCommandId);
      // Spend every attempt but the last.
      for (let attempt = 0; attempt < 4; attempt++) {
        yield* worker.drain();
        yield* TestClock.adjust("30 seconds");
      }
      const newerCommandId = CommandId.make("runtime-rollback-superseded-newer");
      yield* rollback(newerCommandId);
      // The older rollback's last attempt fails after the newer one started.
      yield* worker.drain();

      const [olderEffect] = yield* outbox.listByCommandId(olderCommandId);
      assert.equal(olderEffect?.status, "failed");
      const superseded = yield* orchestrator.getThreadProjection(threadId);
      assert.isNull(superseded.thread.rollbackFailure);

      for (let attempt = 0; attempt < 5; attempt++) {
        yield* TestClock.adjust("30 seconds");
        yield* worker.drain();
      }
      const [newerEffect] = yield* outbox.listByCommandId(newerCommandId);
      assert.equal(newerEffect?.status, "failed");
      const failed = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(failed.thread.rollbackFailure, {
        requestId: newerCommandId,
        message: ROLLBACK_FAILED_MESSAGE,
      });
    }),
  );

  it.effect("rejects every rollback target before persisting events or effects", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("runtime-rollback-readiness");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-rollback-readiness-create"),
        threadId,
        projectId: ProjectId.make("runtime-rollback-readiness-project"),
        title: "Rollback readiness",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-rollback-readiness-message"),
        threadId,
        messageId: MessageId.make("runtime-rollback-readiness-message"),
        text: "Create the provider thread and checkpoint scope.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const scope = projection.checkpointScopes[0]!;
      const now = yield* DateTime.now;

      for (const status of ["missing", "error", "stale", "ready"] as const) {
        const checkpointId = CheckpointId.make("runtime-rollback-checkpoint");
        const commandId = CommandId.make(`runtime-rollback-${status}`);
        yield* eventSink.write({
          commandId: CommandId.make(`runtime-rollback-${status}-seed`),
          events: [
            {
              id: EventId.make(`runtime-rollback-${status}-event`),
              type: "checkpoint.captured",
              threadId,
              occurredAt: now,
              payload: {
                id: checkpointId,
                threadId,
                scopeId: scope.id,
                runId: null,
                nodeId: scope.nodeId,
                parentCheckpointId: null,
                ordinalWithinScope: 0,
                appRunOrdinal: null,
                ref: CheckpointRef.make(`refs/t3/runtime-rollback-${status}`),
                status,
                files: [],
                capturedAt: now,
              },
            },
          ],
        });
        const previousSequence = yield* orchestrator.getThreadEventSequence(threadId);
        const rollback = orchestrator.dispatch({
          type: "checkpoint.rollback",
          commandId,
          threadId,
          checkpointId,
          scopeId: scope.id,
        });

        const error = yield* rollback.pipe(Effect.flip);
        assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
        assert.equal(error.cause, ROLLBACK_FAILED_MESSAGE);
        assert.equal(yield* orchestrator.getThreadEventSequence(threadId), previousSequence);
        assert.deepEqual(
          yield* eventSink.readByCommandId({ commandId }).pipe(Stream.runCollect),
          [],
        );
        assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
      }
    }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  const seedActiveToolTurn = (key: string, captain = false) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make(key);
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${key}-create`),
        threadId,
        projectId: ProjectId.make(`${key}-project`),
        title: "Delivery intent",
        captain,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${key}-first`),
        threadId,
        messageId: MessageId.make(`${key}-first`),
        text: "Start work.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const initial = yield* orchestrator.getThreadProjection(threadId);
      const run = initial.runs[0]!;
      const providerThread = initial.providerThreads[0]!;
      const now = yield* DateTime.now;
      const providerSession = {
        id: providerThread.providerSessionId!,
        driver,
        providerInstanceId: modelSelection.instanceId,
        status: "running" as const,
        cwd: process.cwd(),
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const providerTurn = {
        id: ProviderTurnId.make(`${key}-turn`),
        providerThreadId: providerThread.id,
        nodeId: run.rootNodeId!,
        runAttemptId: run.activeAttemptId,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running" as const,
        startedAt: now,
        completedAt: null,
      };
      yield* eventSink.write({
        commandId: CommandId.make(`${key}-running`),
        events: [
          {
            id: EventId.make(`${key}-run-event`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "running", startedAt: now },
          },
          {
            id: EventId.make(`${key}-session-event`),
            type: "provider-session.attached",
            threadId,
            occurredAt: now,
            payload: providerSession,
          },
          {
            id: EventId.make(`${key}-turn-event`),
            type: "provider-turn.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: providerTurn,
          },
        ],
      });

      return {
        threadId,
        orchestrator,
        eventSink,
        outbox,
        providerSession,
        providerTurn,
        providerThread,
        run,
        now,
      };
    });

  it.effect.each(["cancel", "hold", "start"] as const)(
    "tracks a queued provider turn until it can start or the user intervenes (%s)",
    (mode) =>
      Effect.gen(function* () {
        const { threadId, orchestrator, eventSink, providerThread, run, now } =
          yield* seedActiveToolTurn(`continuation-${mode}`);
        const wakes = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const retired = yield* Deferred.make<void>();
        yield* wakes.offer({
          threadId,
          providerThreadId: providerThread.id,
          driver,
          detail: null,
          onRunEndedWithoutStarting: () => Deferred.succeed(retired, undefined).pipe(Effect.asVoid),
        });
        const dispatched = wakes.settled!(threadId);
        assert.isDefined(dispatched);
        yield* dispatched;
        const queued = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs.at(-1)!;
        assert.equal(queued.status, "queued");
        assert.isNull(queued.startedAt);
        const transition = wakes.settled!(threadId);
        assert.isDefined(transition);
        if (mode === "hold") {
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}-hold`),
                type: "run.updated",
                threadId,
                runId: queued.id,
                occurredAt: now,
                payload: { ...queued, queueHeld: true },
              },
            ],
          });
          yield* transition;
          assert.isUndefined(wakes.settled!(threadId));
          assert.isFalse(yield* Deferred.isDone(retired));
        }
        if (mode === "start") {
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`${threadId}-end`),
                type: "run.updated",
                threadId,
                runId: run.id,
                occurredAt: now,
                payload: { ...run, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
          for (;;) {
            const next = wakes.settled!(threadId);
            if (!next) break;
            yield* next;
          }
          assert.equal((yield* orchestrator.getThreadShell(threadId))?.activeRunId, queued.id);
          assert.isFalse(yield* Deferred.isDone(retired));
        } else {
          yield* orchestrator.dispatch({
            type: "queued-run.cancel",
            threadId,
            commandId: CommandId.make(`${threadId}-cancel`),
            runId: queued.id,
          });
          yield* Deferred.await(retired);
          assert.isUndefined(wakes.settled!(threadId));
        }
      }).pipe(
        Effect.provide(
          ProviderContinuationService.workerLive.pipe(
            Layer.provide(IdAllocator.layer),
            Layer.provideMerge(ProviderContinuationRequests.layer),
          ),
        ),
      ),
  );

  it.effect("provides the dispatch lock to live preference tools", () =>
    Effect.gen(function* () {
      const { threadId, providerSession } = yield* seedActiveToolTurn("preference-tool-test");
      const environmentId = EnvironmentId.make("preference-tool-test");
      const settings = yield* ServerSettings.ServerSettingsService;
      const enabled = !(yield* settings.getSettings).newWorktreesStartFromOrigin;
      const toolkit = yield* EnvironmentToolkit.pipe(Effect.provide(EnvironmentHandlersLive.layer));
      const results = yield* toolkit
        .handle("t3_environment_preferences_update", { newWorktreesStartFromOrigin: enabled })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId,
            threadId,
            providerInstanceId: providerSession.providerInstanceId,
            providerSessionId: providerSession.id,
            capabilities: new Set(["orchestration" as const]),
            issuedAt: 0,
          }),
          Effect.provide(
            Layer.mock(Environment.ServerEnvironment)({
              getDescriptor: Effect.succeed({
                environmentId,
                label: "Test",
                serverVersion: "test",
                platform: { os: "darwin", arch: "arm64" },
                capabilities: { repositoryIdentity: true },
              }),
            }),
          ),
        );
      assert.propertyVal(results.at(-1)?.result, "newWorktreesStartFromOrigin", enabled);
      assert.equal((yield* settings.getSettings).newWorktreesStartFromOrigin, enabled);
    }),
  );

  for (const tracker of ["GitHub", "Jira"] as const)
    it.effect(
      `records one-time ${tracker} approval in the live turn without forwarding it to a provider`,
      () =>
        Effect.gen(function* () {
          const { threadId, orchestrator, eventSink, outbox } = yield* seedActiveToolTurn(
            tracker.toLowerCase() + "-approval-test",
          );
          const caller = yield* orchestrator.getThreadShell(threadId);
          assert.isNotNull(caller);
          if (!caller) return;
          const afterSequence = yield* eventSink.latestSequence({ threadId });
          const approval = yield* (
            tracker === "Jira"
              ? requestToolApproval("Jira", caller, "Post this Jira comment?", {
                  issue: "APP-1",
                  body: "Ready to land",
                })
              : requestGitHubApproval(caller, "Post this review?", {
                  head: "a".repeat(40),
                  body: "Ready to land",
                })
          ).pipe(
            Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            Effect.forkChild({ startImmediately: true }),
          );
          const observed = yield* eventSink.stream({ threadId, afterSequence }).pipe(
            Stream.map(({ event }) => event),
            Stream.filter(
              (event) =>
                event.type === "turn-item.updated" && event.payload.type === "approval_request",
            ),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.raceFirst(
              Fiber.join(approval).pipe(
                Effect.andThen(Effect.die("Approval did not wait for the user.")),
              ),
            ),
          );
          assert.equal(observed.type, "turn-item.updated");
          if (observed.type !== "turn-item.updated" || observed.payload.type !== "approval_request")
            return;
          assert.include(observed.payload.prompt!, "Ready to land");
          assert.deepEqual(
            observed.payload.options?.map((option) => option.decision),
            ["accept", "decline"],
          );
          const requestId = observed.payload.requestId;
          assert.isTrue(String(requestId).startsWith(tracker.toLowerCase() + "-approval:"));
          const commandId = CommandId.make(tracker.toLowerCase() + "-approval-answer");
          yield* orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId,
            requestId,
            decision: "accept",
          });
          yield* Fiber.join(approval);
          assert.isEmpty(yield* outbox.listByCommandId(commandId));
          const final = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            final.runtimeRequests.find((item) => item.id === requestId)?.decision,
            "accept",
          );
          assert.equal(final.runs.length, 1);
        }),
    );

  it.effect("resolves delivery intent against the active run and starts after it completes", () =>
    Effect.gen(function* () {
      const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const {
        threadId,
        orchestrator,
        eventSink,
        outbox,
        providerSession,
        providerTurn,
        providerThread,
        run,
        now,
      } = yield* seedActiveToolTurn("runtime-delivery-intent");
      const sessionSpy = vi
        .spyOn(sessions, "get")
        .mockReturnValue(
          Effect.succeed(Option.some({ providerSession } as ProviderAdapterV2SessionRuntime)),
        );
      yield* Effect.addFinalizer(() => Effect.sync(() => sessionSpy.mockRestore()));

      const steerCommandId = CommandId.make("runtime-delivery-intent-auto");
      const steerMessageId = MessageId.make("runtime-delivery-intent-auto");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: steerCommandId,
        threadId,
        messageId: steerMessageId,
        text: "Include this in the active work.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "auto",
      });
      const steered = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(steered.runs, 1);
      assert.equal(
        steered.messages.find((message) => message.id === steerMessageId)?.runId,
        run.id,
      );
      assert.deepEqual(
        (yield* outbox.listByCommandId(steerCommandId)).map((effect) => effect.request),
        [
          {
            type: "provider-turn.steer",
            providerSessionId: providerSession.id,
            providerThreadId: providerThread.id,
            providerTurnId: providerTurn.id,
            messageId: steerMessageId,
          },
        ],
      );

      yield* eventSink.write({
        commandId: CommandId.make("runtime-delivery-intent-completed"),
        events: [
          {
            id: EventId.make("runtime-delivery-intent-run-completed"),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", startedAt: now, completedAt: now },
          },
          {
            id: EventId.make("runtime-delivery-intent-turn-completed"),
            type: "provider-turn.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...providerTurn, status: "completed", completedAt: now },
          },
        ],
      });
      const nextCommandId = CommandId.make("runtime-delivery-intent-next");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: nextCommandId,
        threadId,
        messageId: MessageId.make("runtime-delivery-intent-next"),
        text: "The previous run finished before this arrived.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "restart",
      });
      const restarted = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        restarted.runs.map((candidate) => candidate.status),
        ["completed", "starting"],
      );
      assert.deepEqual(
        (yield* outbox.listByCommandId(nextCommandId)).map((effect) => effect.request.type),
        ["provider-turn.start"],
      );
    }),
  );

  const seedPendingQuestion = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: RunId | null,
    responseCapability: OrchestrationV2RuntimeRequest["responseCapability"],
    secret = false,
  ) {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const requestId = RuntimeRequestId.make(`${threadId}:request`);
    const nodeId = NodeId.make(`${threadId}:node`);
    const itemId = TurnItemId.make(`${threadId}:item`);
    yield* eventSink.write({
      commandId: CommandId.make(`${threadId}:seed`),
      events: [
        {
          id: EventId.make(`${threadId}:node-event`),
          type: "node.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        {
          id: EventId.make(`${threadId}:request-event`),
          type: "runtime-request.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability,
            createdAt: now,
            resolvedAt: null,
          },
        },
        {
          id: EventId.make(`${threadId}:item-event`),
          type: "turn-item.updated",
          threadId,
          nodeId,
          occurredAt: now,
          payload: {
            id: itemId,
            type: "user_input_request",
            threadId,
            runId,
            nodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            requestId,
            questions: [
              { id: "color", header: "Color", question: "Which color?", options: [] },
              {
                id: "sizes",
                header: "Sizes",
                question: "Which sizes?",
                options: [],
                multiSelect: true,
              },
              {
                id: "note",
                ...(secret ? { isSecret: true } : {}),
                header: "Note",
                question: "Anything else?",
                options: [],
                required: false,
              },
            ],
          },
        },
      ],
    });
    return { requestId, nodeId, itemId };
  });

  it.effect("settles a running captain without ending its turn or losing queued updates", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.updateSettings({ captainsEnabled: true });
      const { threadId, orchestrator, providerSession, outbox, run } = yield* seedActiveToolTurn(
        "captain-mid-turn",
        true,
      );
      const { requestId } = yield* seedPendingQuestion(threadId, run.id, {
        type: "live",
        providerSessionId: providerSession.id,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(threadId + "-queue"),
        messageId: MessageId.make(threadId + "-queue"),
        threadId,
        createdBy: "agent",
        creationSource: "server",
        text: "Background work finished",
        attachments: [],
        notification: {
          source: { kind: "background_task" },
          outcome: "updated",
          summary: "Work finished",
        },
        dispatchMode: { type: "queue_after_active" },
      });
      yield* Effect.flip(
        orchestrator.dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make(threadId + "-auto"),
          threadId,
          snapshotAt: yield* DateTime.now,
        }),
      );
      const commandId = CommandId.make(threadId + "-settle");
      yield* orchestrator.dispatch({ type: "thread.settle", commandId, threadId });
      const result = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(result.thread.settledOverride, "settled");
      assert.deepEqual(
        result.runs.map((item) => item.status),
        ["running", "queued"],
      );
      assert.deepEqual(
        (yield* outbox.listByCommandId(commandId)).map(({ request }) => request),
        [
          {
            type: "runtime-request.respond",
            providerSessionId: providerSession.id,
            requestId,
            decision: "decline",
          },
        ],
      );
      assert.equal(result.providerSessions[0]?.status, "running");
    }),
  );

  it.effect.each(["live", "message"] as const)(
    "never turns a lost %s secret callback into chat history",
    (type) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("recovered-secret-" + type);
        yield* seedProject({
          projectId: ProjectId.make("recovered-secret"),
          title: "Secret recovery",
          workspaceRoot: "/workspace/restart",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          threadId,
          commandId: CommandId.make("create-" + type),
          projectId: ProjectId.make("recovered-secret"),
          title: "Secret question",
          modelSelection,
          runtimeMode: "auto",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        const { requestId, itemId } = yield* seedPendingQuestion(
          threadId,
          null,
          type === "message"
            ? { type }
            : { type, providerSessionId: ProviderSessionId.make("lost") },
          true,
        );
        const answer = (key: string) =>
          orchestrator
            .dispatch({
              type: "runtime-request.respond",
              threadId,
              commandId: CommandId.make(key + type),
              requestId,
              answers: { color: "Red", sizes: ["M"], note: "synthetic-private-value" },
            })
            .pipe(Effect.flip);
        if (type === "message") {
          // A restored legacy question can already be in message mode before the next recovery.
          const refused = yield* answer("legacy");
          assert.include(String("cause" in refused && refused.cause), "secret");
        }
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        yield* recovery.reconcile("startup");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(projection.runtimeRequests[0]?.status, "expired");
        assert.equal(projection.runtimeRequests[0]?.responseCapability.type, "not_resumable");
        assert.equal(projection.turnItems.find((item) => item.id === itemId)?.status, "cancelled");
        yield* answer("recovered");
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.isEmpty(after.messages);
        assert.isEmpty(after.runs);
        assert.notInclude(yield* encodeJsonText(after), "synthetic-private-value");
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect.each([
    { trigger: "startup", scope: "run" },
    { trigger: "shutdown", scope: "session" },
  ] as const)(
    "recovers only reconstructable user questions and keeps their cards pending on $trigger ($scope)",
    ({ trigger, scope }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`runtime-recovered-question-${trigger}-${scope}`);
        yield* seedProject({
          projectId: ProjectId.make(`runtime-recovered-question-project-${trigger}-${scope}`),
          title: "Restart",
          workspaceRoot: "/workspace/restart",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`runtime-recovered-question-create-${trigger}-${scope}`),
          createdBy: "user",
          creationSource: "web",
          threadId,
          projectId: ProjectId.make(`runtime-recovered-question-project-${trigger}-${scope}`),
          title: "Async question",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        if (scope === "run") {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${threadId}:run`),
            threadId,
            messageId: MessageId.make(`${threadId}:message`),
            text: "Ask me a question",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
        }
        const runId = (yield* orchestrator.getThreadProjection(threadId)).runs[0]?.id ?? null;
        const { requestId, nodeId, itemId } = yield* seedPendingQuestion(threadId, runId, {
          type: "live",
          providerSessionId: ProviderSessionId.make(`lost-session-${trigger}-${scope}`),
        });
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const original = yield* orchestrator.getThreadProjection(threadId);
        const request = original.runtimeRequests[0]!;
        const questionItem = original.turnItems.find((item) => item.type === "user_input_request")!;
        const nativeThreadId = ThreadId.make(`runtime-recovered-native-child-${trigger}-${scope}`);
        const nativeRequestId = RuntimeRequestId.make(
          `runtime-recovered-native-request-${trigger}-${scope}`,
        );
        const approvalId = RuntimeRequestId.make(`runtime-recovered-approval-${trigger}-${scope}`);
        const missingTextId = RuntimeRequestId.make(
          `runtime-recovered-missing-text-${trigger}-${scope}`,
        );
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`recovery-approval-${trigger}-${scope}`),
              type: "runtime-request.updated",
              threadId,
              occurredAt: now,
              payload: { ...request, id: approvalId, kind: "command" },
            },
            {
              id: EventId.make(`recovery-missing-text-${trigger}-${scope}`),
              type: "runtime-request.updated",
              threadId,
              occurredAt: now,
              payload: { ...request, id: missingTextId },
            },
            {
              id: EventId.make(`recovery-native-thread-${trigger}-${scope}`),
              type: "thread.created",
              threadId: nativeThreadId,
              occurredAt: now,
              payload: {
                ...original.thread,
                id: nativeThreadId,
                creationSource: "provider",
                lineage: {
                  parentThreadId: threadId,
                  rootThreadId: threadId,
                  relationshipToParent: "subagent",
                },
              },
            },
            {
              id: EventId.make(`recovery-native-request-${trigger}-${scope}`),
              type: "runtime-request.updated",
              threadId: nativeThreadId,
              occurredAt: now,
              payload: { ...request, id: nativeRequestId },
            },
            {
              id: EventId.make(`recovery-native-item-${trigger}-${scope}`),
              type: "turn-item.updated",
              threadId: nativeThreadId,
              occurredAt: now,
              payload: {
                ...questionItem,
                id: TurnItemId.make(`recovery-native-item-${trigger}-${scope}`),
                type: "user_input_request",
                threadId: nativeThreadId,
                runId: null,
                requestId: nativeRequestId,
                questions: [
                  { id: "color", header: "Color", question: "Which color?", options: [] },
                ],
              },
            },
          ],
        });
        yield* recovery.reconcile(trigger);
        const recovered = yield* orchestrator.getThreadProjection(threadId);
        if (scope === "run") {
          assert.equal(recovered.runs[0]?.status, "cancelled");
        } else {
          assert.isEmpty(recovered.runs);
        }
        assert.deepEqual(
          recovered.runtimeRequests.find((row) => row.id === requestId),
          {
            ...request,
            responseCapability: { type: "message" },
          },
        );
        assert.equal(recovered.nodes.find((row) => row.id === nodeId)?.status, "waiting");
        assert.equal(recovered.turnItems.find((row) => row.id === itemId)?.status, "waiting");
        for (const id of [approvalId, missingTextId]) {
          const closed = recovered.runtimeRequests.find((row) => row.id === id);
          assert.equal(closed?.status, trigger === "startup" ? "expired" : "cancelled");
          assert.equal(closed?.responseCapability.type, "not_resumable");
        }
        const native = yield* orchestrator.getThreadProjection(nativeThreadId);
        assert.equal(
          native.runtimeRequests[0]?.status,
          trigger === "startup" ? "expired" : "cancelled",
        );
        assert.equal(native.runtimeRequests[0]?.responseCapability.type, "not_resumable");
        yield* recovery.reconcile("shutdown");
        yield* recovery.reconcile("startup");
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(threadId)).runtimeRequests,
          recovered.runtimeRequests,
        );
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`recovery-answer-${trigger}-${scope}`),
          threadId,
          requestId,
          answers: { color: "Blue", sizes: ["Small", "Large"] },
        });
        const answered = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          answered.runtimeRequests.find((row) => row.id === requestId)?.status,
          "resolved",
        );
        assert.equal(answered.nodes.find((row) => row.id === nodeId)?.status, "completed");
        assert.equal(answered.turnItems.find((row) => row.id === itemId)?.status, "completed");
        assert.lengthOf(answered.runs, recovered.runs.length + 1);
        assert.equal(answered.messages.at(-1)?.runId, answered.runs.at(-1)?.id);
        assert.equal(
          answered.messages.at(-1)?.text,
          "Which color?\nBlue\n\nWhich sizes?\nSmall, Large",
        );
        assert.deepEqual(
          (yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(
            CommandId.make(`recovery-answer-${trigger}-${scope}`),
          )).map((effect) => effect.request.type),
          ["provider-turn.start"],
        );
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect("answers an async question after its provider exits and commits the answer once", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("runtime-async-question");
      const requestId = RuntimeRequestId.make("runtime-async-question-request");
      const nodeId = NodeId.make("runtime-async-question-node");
      const itemId = TurnItemId.make("runtime-async-question-item");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("runtime-async-question-create"),
        createdBy: "user",
        creationSource: "web",
        threadId,
        projectId: ProjectId.make("runtime-async-question-project"),
        title: "Async question",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      yield* eventSink.write({
        commandId: CommandId.make("runtime-async-question-seed"),
        events: [
          {
            id: EventId.make("runtime-async-question-node-event"),
            type: "node.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: nodeId,
              threadId,
              runId: null,
              parentNodeId: null,
              rootNodeId: nodeId,
              kind: "user_input_request",
              status: "waiting",
              countsForRun: false,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: requestId,
              checkpointScopeId: null,
              startedAt: now,
              completedAt: null,
            },
          },
          {
            id: EventId.make("runtime-async-question-request-event"),
            type: "runtime-request.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: requestId,
              nodeId,
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "user_input",
              status: "pending",
              responseCapability: { type: "message" },
              createdAt: now,
              resolvedAt: null,
            },
          },
          {
            id: EventId.make("runtime-async-question-item-event"),
            type: "turn-item.updated",
            threadId,
            nodeId,
            occurredAt: now,
            payload: {
              id: itemId,
              type: "user_input_request",
              threadId,
              runId: null,
              nodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "waiting",
              title: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
              requestId,
              responseMode: "message",
              questions: [{ id: "color", header: "Color", question: "Which color?", options: [] }],
            },
          },
        ],
      });
      const invalid = yield* orchestrator
        .dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make("runtime-async-question-blank"),
          threadId,
          requestId,
          answers: { color: " " },
        })
        .pipe(Effect.result);
      assert.equal(invalid._tag, "Failure");
      const unanswered = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(unanswered.runtimeRequests[0]?.status, "pending");
      assert.deepEqual(unanswered.messages, []);

      const command = {
        type: "runtime-request.respond" as const,
        commandId: CommandId.make("runtime-async-question-answer"),
        threadId,
        requestId,
        answers: { color: "  Blue  " },
      };
      const accepted = yield* orchestrator.dispatch(command);
      const repeated = yield* orchestrator.dispatch(command);
      assert.equal(repeated.sequence, accepted.sequence);
      const answered = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(answered.runtimeRequests[0]?.status, "resolved");
      assert.deepEqual(answered.runtimeRequests[0]?.answers, command.answers);
      assert.equal(answered.nodes.find((node) => node.id === nodeId)?.status, "completed");
      assert.equal(answered.turnItems.find((item) => item.id === itemId)?.status, "completed");
      const answeredItem = answered.turnItems.find((item) => item.id === itemId);
      assert.equal(answeredItem?.type, "user_input_request");
      if (answeredItem?.type === "user_input_request") {
        assert.deepEqual(answeredItem.questionAnswer, {
          requestId,
          answers: command.answers,
          attachmentsByQuestionId: {},
          questionTextById: { color: "Which color?" },
        });
      }
      assert.equal(answered.messages.length, 1);
      assert.equal(answered.messages[0]?.text, "Which color?\nBlue");
      assert.equal(answered.messages[0]?.role, "user");
      assert.equal(answered.runs.length, 1);

      const duplicate = yield* orchestrator
        .dispatch({
          ...command,
          commandId: CommandId.make("runtime-async-question-duplicate"),
        })
        .pipe(Effect.result);
      assert.equal(duplicate._tag, "Failure");
      assert.equal((yield* orchestrator.getThreadProjection(threadId)).messages.length, 1);
    }),
  );

  it.effect("dismisses message-capable questions directly and while settling", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;

      const seedQuestion = Effect.fn("runtimeLayerTest.seedQuestion")(function* (name: string) {
        const threadId = ThreadId.make(`${name}-thread`);
        const requestId = RuntimeRequestId.make(`${name}-request`);
        const nodeId = NodeId.make(`${name}-node`);
        const itemId = TurnItemId.make(`${name}-item`);
        const now = yield* DateTime.now;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${name}-create`),
          createdBy: "user",
          creationSource: "web",
          threadId,
          projectId: ProjectId.make(`${name}-project`),
          title: "Dismissible question",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* eventSink.write({
          commandId: CommandId.make(`${name}-seed`),
          events: [
            {
              id: EventId.make(`${name}-node-event`),
              type: "node.updated",
              threadId,
              nodeId,
              occurredAt: now,
              payload: {
                id: nodeId,
                threadId,
                runId: null,
                parentNodeId: null,
                rootNodeId: nodeId,
                kind: "user_input_request",
                status: "waiting",
                countsForRun: false,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                runtimeRequestId: requestId,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: null,
              },
            },
            {
              id: EventId.make(`${name}-request-event`),
              type: "runtime-request.updated",
              threadId,
              nodeId,
              occurredAt: now,
              payload: {
                id: requestId,
                nodeId,
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "user_input",
                status: "pending",
                responseCapability: { type: "message" },
                createdAt: now,
                resolvedAt: null,
              },
            },
            {
              id: EventId.make(`${name}-item-event`),
              type: "turn-item.updated",
              threadId,
              nodeId,
              occurredAt: now,
              payload: {
                id: itemId,
                type: "user_input_request",
                threadId,
                runId: null,
                nodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 0,
                status: "waiting",
                title: null,
                startedAt: now,
                completedAt: null,
                updatedAt: now,
                requestId,
                responseMode: "message",
                questions: [{ id: "choice", header: "Choice", question: "Continue?", options: [] }],
              },
            },
          ],
        });
        return { threadId, requestId, nodeId, itemId };
      });

      const dismissed = yield* seedQuestion("runtime-dismiss-question");
      yield* orchestrator.dispatch({
        type: "thread.user-input.dismiss",
        commandId: CommandId.make("runtime-dismiss-question-command"),
        threadId: dismissed.threadId,
        requestId: dismissed.requestId,
      });
      const dismissedProjection = yield* orchestrator.getThreadProjection(dismissed.threadId);
      assert.equal(dismissedProjection.runtimeRequests[0]?.status, "resolved");
      assert.equal(dismissedProjection.runtimeRequests[0]?.decision, "cancel");
      assert.equal(
        dismissedProjection.nodes.find((node) => node.id === dismissed.nodeId)?.status,
        "cancelled",
      );
      assert.equal(
        dismissedProjection.turnItems.find((item) => item.id === dismissed.itemId)?.status,
        "cancelled",
      );
      assert.lengthOf(dismissedProjection.messages, 0);

      const settled = yield* seedQuestion("runtime-settle-question");
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("runtime-settle-question-command"),
        threadId: settled.threadId,
      });
      const settledProjection = yield* orchestrator.getThreadProjection(settled.threadId);
      assert.equal(settledProjection.thread.settledOverride, "settled");
      assert.equal(settledProjection.runtimeRequests[0]?.status, "resolved");
      assert.equal(settledProjection.runtimeRequests[0]?.decision, "cancel");
      assert.equal(
        settledProjection.nodes.find((node) => node.id === settled.nodeId)?.status,
        "cancelled",
      );
      assert.equal(
        settledProjection.turnItems.find((item) => item.id === settled.itemId)?.status,
        "cancelled",
      );
    }),
  );

  it.effect("merges an explicit provider-finished run while checkpoint capture is pending", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const projectId = ProjectId.make("runtime-layer-waiting-merge-project");
      const targetThreadId = ThreadId.make("runtime-layer-waiting-merge-target");
      const sourceThreadId = ThreadId.make("runtime-layer-waiting-merge-source");
      const baseRunId = RunId.make("runtime-layer-waiting-merge-base-run");
      const sourceRunId = RunId.make("runtime-layer-waiting-merge-source-run");
      const sourceProviderThreadId = ProviderThreadId.make(
        "runtime-layer-waiting-merge-provider-thread",
      );
      const forkTransferId = ContextTransferId.make("runtime-layer-waiting-merge-fork-transfer");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-waiting-merge-create-target"),
        threadId: targetThreadId,
        projectId,
        title: "Waiting merge target",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        // Its own path, so a turn can start without a registered project.
        worktreePath: "/tmp/t3-runtime-layer-waiting-merge",
      });
      const target = yield* orchestrator.getThreadProjection(targetThreadId);

      yield* eventSink.write({
        commandId: CommandId.make("runtime-layer-waiting-merge-seed"),
        events: [
          {
            id: EventId.make("runtime-layer-waiting-merge-source-thread-event"),
            type: "thread.created",
            threadId: sourceThreadId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              ...target.thread,
              id: sourceThreadId,
              title: "Waiting merge source",
              activeProviderThreadId: null,
              lineage: {
                parentThreadId: targetThreadId,
                relationshipToParent: "fork",
                rootThreadId: targetThreadId,
              },
              forkedFrom: {
                type: "run",
                threadId: targetThreadId,
                runId: baseRunId,
              },
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("runtime-layer-waiting-merge-fork-transfer-event"),
            type: "context-transfer.created",
            threadId: sourceThreadId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: forkTransferId,
              type: "fork",
              sourceThreadId: targetThreadId,
              targetThreadId: sourceThreadId,
              sourcePoint: { threadId: targetThreadId, runId: baseRunId },
              basePoint: null,
              sourceProviderInstanceId: modelSelection.instanceId,
              targetProviderInstanceId: modelSelection.instanceId,
              targetRunId: null,
              status: "consumed",
              resolution: null,
              createdBy: "user",
              error: null,
              createdAt: now,
              updatedAt: now,
              consumedAt: now,
            },
          },
          {
            id: EventId.make("runtime-layer-waiting-merge-provider-thread-event"),
            type: "provider-thread.updated",
            threadId: sourceThreadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: sourceProviderThreadId,
              driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId: null,
              appThreadId: sourceThreadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver,
                nativeId: "native-waiting-merge-source",
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            id: EventId.make("runtime-layer-waiting-merge-source-run-event"),
            type: "run.created",
            threadId: sourceThreadId,
            runId: sourceRunId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: sourceRunId,
              threadId: sourceThreadId,
              ordinal: 1,
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              providerThreadId: sourceProviderThreadId,
              userMessageId: MessageId.make("runtime-layer-waiting-merge-message"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "waiting",
              queuePosition: null,
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });

      yield* orchestrator.dispatch({
        type: "thread.merge_back",
        createdBy: "user",
        creationSource: "mobile",
        commandId: CommandId.make("runtime-layer-waiting-merge"),
        sourceThreadId,
        targetThreadId,
        sourcePoint: { type: "run", runId: sourceRunId },
        createdAt: now,
      });

      const mergedTarget = yield* orchestrator.getThreadProjection(targetThreadId);
      const transfer = mergedTarget.contextTransfers.find(
        (candidate) => candidate.type === "merge_back",
      );
      assert.isDefined(transfer);
      assert.equal(transfer.status, "pending");
      assert.equal(transfer.sourceThreadId, sourceThreadId);
      assert.equal(transfer.targetThreadId, targetThreadId);
      assert.equal(transfer.sourcePoint.runId, sourceRunId);
      assert.isUndefined(transfer.sourcePoint.checkpointId);
      assert.equal(transfer.sourcePoint.providerThreadRef?.nativeId, "native-waiting-merge-source");
      assert.equal(transfer.basePoint?.runId, baseRunId);
      assert.isNull(transfer.error);

      // Only the user's next ordinary message carries the merge-back; a turn the
      // server starts (a wake or delegated result) leaves it pending.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "agent",
        creationSource: "server",
        commandId: CommandId.make("runtime-layer-waiting-merge-server-turn"),
        threadId: targetThreadId,
        messageId: MessageId.make("runtime-layer-waiting-merge-server-message"),
        text: "Background work finished.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const afterServerTurn = yield* orchestrator.getThreadProjection(targetThreadId);
      assert.equal(
        afterServerTurn.contextTransfers.find((candidate) => candidate.id === transfer.id)?.status,
        "pending",
      );
    }),
  );
});

it.layer(LegacyImportTestLayer)("OrchestrationV2 legacy import", (it) => {
  it.effect("hydrates imported transcripts before commands and propagates hydration failures", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const metadataThreadId = ThreadId.make("runtime-layer-legacy-metadata-thread");
      const failureThreadId = ThreadId.make("runtime-layer-legacy-failure-thread");
      const projectId = ProjectId.make("runtime-layer-legacy-project");

      yield* sql`
        INSERT INTO projection_projects (
          project_id,
          title,
          workspace_root,
          default_model_selection_json,
          scripts_json,
          created_at,
          updated_at,
          deleted_at
        ) VALUES (
          ${projectId},
          'Legacy project',
          '/tmp/runtime-layer-legacy-project',
          '{"instanceId":"codex","model":"gpt-5.4"}',
          '[]',
          '2026-01-01T00:00:00.000Z',
          '2026-01-04T00:00:00.000Z',
          NULL
        )
      `;
      yield* sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          branch,
          worktree_path,
          latest_turn_id,
          created_at,
          updated_at,
          archived_at,
          settled_override,
          settled_at,
          deleted_at
        ) VALUES
          (
            ${metadataThreadId},
            ${projectId},
            'Legacy metadata title',
            '{"instanceId":"codex","model":"gpt-5.4"}',
            'full-access',
            'default',
            'main',
            '/tmp/runtime-layer-legacy-project',
            NULL,
            '2026-01-01T00:00:00.000Z',
            '2026-01-04T00:00:00.000Z',
            NULL,
            NULL,
            NULL,
            NULL
          ),
          (
            ${failureThreadId},
            ${projectId},
            'Legacy failure title',
            '{"instanceId":"codex","model":"gpt-5.4"}',
            'full-access',
            'default',
            'main',
            '/tmp/runtime-layer-legacy-project',
            NULL,
            '2026-01-01T00:00:00.000Z',
            '2026-01-04T00:00:00.000Z',
            NULL,
            NULL,
            NULL,
            NULL
          )
      `;
      yield* sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          attachments_json,
          is_streaming,
          created_at,
          updated_at
        ) VALUES
          (
            'message:runtime-layer-legacy:1',
            ${metadataThreadId},
            NULL,
            'user',
            'First imported question',
            '[]',
            0,
            '2026-01-01T01:00:00.000Z',
            '2026-01-01T01:00:00.000Z'
          ),
          (
            'message:runtime-layer-legacy:2',
            ${metadataThreadId},
            NULL,
            'assistant',
            'First imported answer',
            '[]',
            0,
            '2026-01-02T01:00:00.000Z',
            '2026-01-02T01:00:00.000Z'
          ),
          (
            'message:runtime-layer-legacy:3',
            ${metadataThreadId},
            NULL,
            'user',
            'Latest imported question',
            '[]',
            0,
            '2026-01-03T01:00:00.000Z',
            '2026-01-03T01:00:00.000Z'
          ),
          (
            'message:runtime-layer-legacy:failure',
            ${failureThreadId},
            NULL,
            'user',
            'Imported context must load before archive',
            '[]',
            0,
            '2026-01-03T01:00:00.000Z',
            '2026-01-03T01:00:00.000Z'
          )
      `;

      yield* importer.reconcileShells;
      assert.isTrue((yield* maintenance.verify).valid);

      yield* threadManagement.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("runtime-layer-legacy-metadata-update"),
        threadId: metadataThreadId,
        title: "Updated after import",
      });
      const updatedProjection = yield* threadManagement.getThreadProjection(metadataThreadId);
      assert.equal(updatedProjection.thread.title, "Updated after import");
      assert.deepEqual(
        updatedProjection.messages.map((message) => message.text),
        ["First imported question", "First imported answer", "Latest imported question"],
      );

      yield* sql`
        ALTER TABLE projection_thread_messages
        RENAME TO projection_thread_messages_unavailable
      `;
      const { projectionFailure, hydrationFailure } = yield* Effect.all({
        projectionFailure: threadManagement.getThreadProjection(failureThreadId).pipe(Effect.flip),
        hydrationFailure: threadManagement
          .dispatch({
            type: "thread.archive",
            commandId: CommandId.make("runtime-layer-legacy-failed-archive"),
            threadId: failureThreadId,
          })
          .pipe(Effect.flip),
      }).pipe(
        Effect.ensuring(
          sql`
            ALTER TABLE projection_thread_messages_unavailable
            RENAME TO projection_thread_messages
          `.pipe(Effect.orDie),
        ),
      );
      assert.instanceOf(projectionFailure, Orchestrator.OrchestratorProjectionError);
      assert.instanceOf(projectionFailure.cause, LegacyV1ThreadImporter.LegacyV1ThreadImportError);
      assert.instanceOf(hydrationFailure, Orchestrator.OrchestratorDispatchError);
      assert.instanceOf(hydrationFailure.cause, LegacyV1ThreadImporter.LegacyV1ThreadImportError);

      const projectionAfterFailure = yield* orchestrator.getThreadProjection(failureThreadId);
      assert.isNull(projectionAfterFailure.thread.archivedAt);

      yield* threadManagement.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("runtime-layer-legacy-retried-archive"),
        threadId: failureThreadId,
      });
      const projectionAfterRetry = yield* threadManagement.getThreadProjection(failureThreadId);
      assert.isNotNull(projectionAfterRetry.thread.archivedAt);
    }),
  );
});

it.layer(TestLayer)("OrchestrationV2LayerLive lifecycle", (it) => {
  it.effect("startup recovery cancels a task whose thread was deleted right before the stop", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parentThreadId = ThreadId.make("delegate-deleted-before-stop");
      yield* seedProject({
        projectId: ProjectId.make(`${parentThreadId}:project`),
        title: "Delegation recovery",
        workspaceRoot: process.cwd(),
        defaultModelSelection: modelSelection,
        createdAt: "2026-11-02T01:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${parentThreadId}:create`),
        threadId: parentThreadId,
        projectId: ProjectId.make(`${parentThreadId}:project`),
        title: "Delegating parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${parentThreadId}:message`),
        threadId: parentThreadId,
        messageId: MessageId.make(`${parentThreadId}:message`),
        text: "Delegate a review",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make(`${parentThreadId}:delegate`),
        parentThreadId,
        parentRunId: parentRun.id,
        parentNodeId: parentRun.rootNodeId!,
        task: "Review the diff",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const childThreadId = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!
        .childThreadId!;
      // The task's own delegate is deleted with it and must not hold its result back.
      const childRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make(`${childThreadId}:delegate`),
        parentThreadId: childThreadId,
        parentRunId: childRun.id,
        parentNodeId: childRun.rootNodeId!,
        task: "Review the tests",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      // Startup recovery's command prefix skips the reaction that tells the parent, as a stop does.
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make(`command:runtime-reconcile:${childThreadId}:delete`),
        threadId: childThreadId,
      });
      const child = yield* orchestrator.getThreadProjection(childThreadId);
      assert.isNotNull(child.thread.deletedAt);
      assert.deepEqual(
        child.runs.map((run) => run.status),
        ["cancelled"],
      );

      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const waiting = yield* projections.getRecoveryThreadIds("subagent-results");
      assert.include(waiting, childThreadId);
      assert.notInclude(waiting, child.subagents[0]!.childThreadId!);
      yield* orchestrator.recoverDelegatedTasks;
      const parent = yield* orchestrator.getThreadProjection(parentThreadId);
      assert.deepEqual(
        parent.subagents.map((task) => task.status),
        ["cancelled"],
      );
      assert.notInclude(yield* projections.getRecoveryThreadIds("subagent-results"), childThreadId);
    }),
  );

  it.effect("applies lifecycle commands idempotently and emits archive/removal shell deltas", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-lifecycle-thread");
      const projectId = ProjectId.make("runtime-layer-lifecycle-project");
      const project = {
        projectId,
        title: "Lifecycle project",
        workspaceRoot: "/workspace/project",
        defaultModelSelection: null,
        createdAt: "2026-09-07T00:00:00.000Z",
      } as const;
      yield* seedProject(project);
      const create = {
        type: "thread.create" as const,
        createdBy: "user" as const,
        creationSource: "web" as const,
        commandId: CommandId.make("runtime-layer-lifecycle-create"),
        threadId,
        projectId,
        title: "Lifecycle thread",
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
      };

      const firstCreate = yield* orchestrator.dispatch(create);
      const retriedCreate = yield* orchestrator.dispatch(create);
      assert.equal(retriedCreate.sequence, firstCreate.sequence);
      assert.lengthOf(retriedCreate.storedEvents, 1);

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("runtime-layer-lifecycle-metadata"),
        threadId,
        title: "Renamed lifecycle thread",
        branch: "feature/v2",
        worktreePath: "/tmp/t3-v2-worktree",
      });
      const staleWorkspaceUpdate = yield* orchestrator
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("runtime-layer-lifecycle-stale-workspace"),
          threadId,
          branch: "feature/stale",
          worktreePath: "/tmp/stale-worktree",
          expectedWorktreePath: null,
        })
        .pipe(Effect.flip);
      assert.instanceOf(staleWorkspaceUpdate, Orchestrator.OrchestratorDispatchError);
      const projectionAfterStaleWorkspaceUpdate = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projectionAfterStaleWorkspaceUpdate.thread.branch, "feature/v2");
      assert.equal(projectionAfterStaleWorkspaceUpdate.thread.worktreePath, "/tmp/t3-v2-worktree");
      const pullRequestSnapshot = yield* orchestrator.getShellSnapshot();
      const pullRequest = {
        projectId,
        repository: "owner/repository",
        number: 24,
        url: "https://github.com/owner/repository/pull/24",
      };
      yield* moveProject(projectId, "/workspace/moved", "2026-09-07T00:01:00.000Z");
      const staleProjectWorkspace = yield* orchestrator
        .dispatch({
          type: "thread.pull-request.sync",
          commandId: CommandId.make("runtime-layer-lifecycle-pr-sync-stale-project-workspace"),
          threadId,
          projectId,
          snapshotSequence: pullRequestSnapshot.snapshotSequence,
          expected: {
            workspaceRoot: "/workspace/project",
            branch: "feature/v2",
            worktreePath: "/tmp/t3-v2-worktree",
            linkedPullRequest: null,
            branchPullRequest: null,
          },
          branchPullRequest: pullRequest,
        })
        .pipe(Effect.flip);
      assert.instanceOf(staleProjectWorkspace, Orchestrator.OrchestratorDispatchError);
      yield* moveProject(projectId, project.workspaceRoot, "2026-09-07T00:02:00.000Z");
      yield* orchestrator.dispatch({
        type: "thread.pull-request.sync",
        commandId: CommandId.make("runtime-layer-lifecycle-pr-sync"),
        threadId,
        projectId,
        snapshotSequence: pullRequestSnapshot.snapshotSequence,
        expected: {
          workspaceRoot: "/workspace/project",
          branch: "feature/v2",
          worktreePath: "/tmp/t3-v2-worktree",
          linkedPullRequest: null,
          branchPullRequest: null,
        },
        branchPullRequest: pullRequest,
      });
      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(threadId)).thread.branchPullRequest,
        pullRequest,
      );
      const stalePullRequestSync = yield* orchestrator
        .dispatch({
          type: "thread.pull-request.sync",
          commandId: CommandId.make("runtime-layer-lifecycle-pr-sync-stale"),
          threadId,
          projectId,
          snapshotSequence: pullRequestSnapshot.snapshotSequence,
          expected: {
            workspaceRoot: "/workspace/project",
            branch: "feature/v2",
            worktreePath: "/tmp/t3-v2-worktree",
            linkedPullRequest: null,
            branchPullRequest: null,
          },
          branchPullRequest: null,
        })
        .pipe(Effect.flip);
      assert.instanceOf(stalePullRequestSync, Orchestrator.OrchestratorDispatchError);
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("runtime-layer-lifecycle-runtime"),
        threadId,
        runtimeMode: "approval-required",
      });
      yield* orchestrator.dispatch({
        type: "thread.interaction-mode.set",
        commandId: CommandId.make("runtime-layer-lifecycle-interaction"),
        threadId,
        interactionMode: "plan",
      });
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("runtime-layer-lifecycle-model"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-5.5" },
      });
      yield* orchestrator.dispatch({
        type: "thread.active.reorder",
        commandId: CommandId.make("runtime-layer-lifecycle-active-order"),
        threadId,
        orderKey: "a0",
      });
      const reordered = (yield* orchestrator.getThreadProjection(threadId)).thread;
      assert.equal(reordered.activeOrderKey, "a0");
      assert.isDefined(reordered.activeOrderAt);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.activeOrderAt,
        reordered.activeOrderAt,
      );

      // Automatic settlement (#8600): a stale snapshot loses to any change
      // made after it, and a fresh one settles like a user settle would.
      const preAutoProjection = yield* orchestrator.getThreadProjection(threadId);
      const staleAutoSettle = yield* orchestrator
        .dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make("runtime-layer-lifecycle-auto-settle-stale"),
          threadId,
          snapshotAt: DateTime.makeUnsafe(
            DateTime.toEpochMillis(preAutoProjection.thread.updatedAt) - 1,
          ),
        })
        .pipe(Effect.flip);
      assert.instanceOf(staleAutoSettle, Orchestrator.OrchestratorDispatchError);
      yield* orchestrator.dispatch({
        type: "thread.auto-settle",
        commandId: CommandId.make("runtime-layer-lifecycle-auto-settle"),
        threadId,
        snapshotAt: preAutoProjection.thread.updatedAt,
      });
      const autoSettledProjection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(autoSettledProjection.thread.settledOverride, "settled");
      assert.isNull(autoSettledProjection.thread.activeOrderKey);
      yield* orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make("runtime-layer-lifecycle-auto-unsettle"),
        threadId,
        reason: "user",
      });
      // An explicit un-settle outranks the sweep even with a fresh snapshot.
      const postUnsettleProjection = yield* orchestrator.getThreadProjection(threadId);
      const overriddenAutoSettle = yield* orchestrator
        .dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make("runtime-layer-lifecycle-auto-settle-overridden"),
          threadId,
          snapshotAt: postUnsettleProjection.thread.updatedAt,
        })
        .pipe(Effect.flip);
      assert.instanceOf(overriddenAutoSettle, Orchestrator.OrchestratorDispatchError);

      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("runtime-layer-lifecycle-settle"),
        threadId,
      });
      const settledProjection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(settledProjection.thread.settledOverride, "settled");
      assert.isNotNull(settledProjection.thread.settledAt);

      yield* orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make("runtime-layer-lifecycle-unsettle"),
        threadId,
        reason: "user",
      });
      const activeProjection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(activeProjection.thread.settledOverride, "active");
      assert.isNull(activeProjection.thread.settledAt);
      assert.isNotNull(activeProjection.thread.unsettledAt);
      const activeShell = (yield* orchestrator.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.deepEqual(activeShell?.unsettledAt, activeProjection.thread.unsettledAt);

      const archive = yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("runtime-layer-lifecycle-archive"),
        threadId,
      });
      const archivedShell = yield* orchestrator.getShellSnapshot();
      assert.notInclude(
        archivedShell.threads.map((thread) => thread.id),
        threadId,
      );
      assert.include(
        archivedShell.archivedThreads.map((thread) => thread.id),
        threadId,
      );
      const activeOnlyShell = yield* orchestrator.getShellSnapshot({ location: "active" });
      assert.notInclude(
        activeOnlyShell.threads.map((thread) => thread.id),
        threadId,
      );
      assert.lengthOf(activeOnlyShell.archivedThreads, 0);
      const archiveOnlyShell = yield* orchestrator.getShellSnapshot({ location: "archive" });
      assert.lengthOf(archiveOnlyShell.threads, 0);
      assert.include(
        archiveOnlyShell.archivedThreads.map((thread) => thread.id),
        threadId,
      );
      assert.deepEqual(
        shellStreamItemFromThreadShell({
          stored: archive.storedEvents[0]!,
          shell: yield* orchestrator.getThreadShell(threadId),
        }),
        {
          kind: "thread.removed",
          sequence: archive.sequence,
          location: "active",
          threadId,
        },
      );

      const remove = yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("runtime-layer-lifecycle-delete"),
        threadId,
      });
      const deletedShell = yield* orchestrator.getShellSnapshot();
      assert.notInclude(
        deletedShell.threads.map((thread) => thread.id),
        threadId,
      );
      assert.notInclude(
        deletedShell.archivedThreads.map((thread) => thread.id),
        threadId,
      );
      assert.deepEqual(
        shellStreamItemFromThreadShell({
          stored: remove.storedEvents[0]!,
          shell: yield* orchestrator.getThreadShell(threadId),
        }),
        {
          kind: "thread.removed",
          sequence: remove.sequence,
          location: "active",
          threadId,
        },
      );

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.thread.title, "Renamed lifecycle thread");
      assert.equal(projection.thread.branch, "feature/v2");
      assert.equal(projection.thread.worktreePath, "/tmp/t3-v2-worktree");
      assert.equal(projection.thread.runtimeMode, "approval-required");
      assert.equal(projection.thread.interactionMode, "plan");
      assert.equal(projection.thread.modelSelection.model, "gpt-5.5");
      assert.isNotNull(projection.thread.archivedAt);
      assert.isNotNull(projection.thread.deletedAt);
    }),
  );

  it.effect("persists linked pull requests through projection rebuilds and unlinking", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const threadId = ThreadId.make("runtime-layer-linked-pull-request-thread");
      const linkedPullRequest = {
        projectId: ProjectId.make("runtime-layer-linked-pull-request-project"),
        repository: "pingdotgg/t3code",
        number: 8160,
        url: "https://github.com/pingdotgg/t3code/pull/8160",
      } as const;

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-linked-pull-request-create"),
        threadId,
        projectId: linkedPullRequest.projectId,
        title: "Linked pull request thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("runtime-layer-linked-pull-request-link"),
        threadId,
        linkedPullRequest,
      });

      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(threadId)).thread.linkedPullRequest,
        linkedPullRequest,
      );
      const linkedShell = yield* orchestrator.getThreadShell(threadId);
      assert.isNotNull(linkedShell);
      assert.deepEqual(linkedShell.linkedPullRequest, linkedPullRequest);

      const rebuilt = yield* maintenance.rebuild;
      assert.isTrue(rebuilt.valid);
      assert.deepEqual(
        (yield* orchestrator.getThreadProjection(threadId)).thread.linkedPullRequest,
        linkedPullRequest,
      );

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("runtime-layer-linked-pull-request-unlink"),
        threadId,
        linkedPullRequest: null,
      });
      assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.linkedPullRequest);
      const unlinkedShell = yield* orchestrator.getThreadShell(threadId);
      assert.isNotNull(unlinkedShell);
      assert.isNull(unlinkedShell.linkedPullRequest);
    }),
  );

  it.effect(
    "persists Jira and GitHub issue links in thread shells and replays removal without changing PR state",
    () =>
      Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const threadId = ThreadId.make("issue-links");
        const projectId = ProjectId.make("issue-project");
        yield* engine.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("issue-create-thread"),
          threadId,
          projectId,
          title: "Issue links",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const issue = {
          projectId,
          tracker: "github",
          host: "github.com",
          scope: "owner/repo",
          key: "31",
          url: "https://github.com/owner/repo/issues/31",
          source: "agent",
          displayKey: "#31",
          title: "Improve keyboard navigation",
        } as const;
        const jira = {
          ...issue,
          tracker: "jira",
          host: "example.atlassian.net",
          scope: "APP",
          key: "APP-31",
          url: "https://example.atlassian.net/browse/APP-31",
          source: "user",
          displayKey: "APP-31",
        } as const;
        const set = (id: string, linked: boolean, link: ThreadIssueLink = issue) =>
          engine.dispatch({
            type: "thread.issue.set",
            commandId: CommandId.make(id),
            threadId,
            issue: link,
            linked,
          });
        yield* set("link-issue", true);
        yield* set("link-issue-duplicate", true);
        yield* set("link-jira", true, jira);
        assert.deepEqual((yield* engine.getThreadShell(threadId))?.issues, [issue, jira]);
        assert.isTrue((yield* maintenance.rebuild).valid);
        const linked = (yield* engine.getThreadProjection(threadId)).thread;
        assert.deepEqual(linked.issues, [issue, jira]);
        assert.deepEqual((yield* engine.getThreadShell(threadId))?.issues, [issue, jira]);
        yield* set("unlink-jira", false, jira);
        assert.deepEqual((yield* engine.getThreadShell(threadId))?.issues, [issue]);
        assert.deepEqual(linked.pullRequests ?? [], []);
        yield* set("unlink-issue", false);
        assert.isTrue((yield* maintenance.rebuild).valid);
        assert.deepEqual((yield* engine.getThreadProjection(threadId)).thread.issues, []);
      }),
  );

  it.effect(
    "migrates a legacy link, keeps manual links with discovery disabled, and persists dismissals",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const threadId = ThreadId.make("legacy-multiple-pr");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("legacy-multiple-create"),
          threadId,
          projectId: ProjectId.make("multi-pr-project"),
          title: "Legacy links",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("legacy-multiple-association"),
          threadId,
          pullRequestAssociation: {
            mode: "linked",
            provider: "github",
            reference: "https://github.com/owner/repo/pull/1",
          },
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("legacy-multiple-disable"),
          threadId,
          pullRequestAutoLink: false,
        });
        for (const [number, source] of [
          [2, "manual"],
          [3, "stack"],
          [4, "agent"],
        ] as const) {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.link",
            commandId: CommandId.make(`legacy-multiple-link-${number}`),
            threadId,
            host: "github.com",
            repository: "owner/repo",
            number,
            source,
            url: `https://github.com/owner/repo/pull/${number}`,
          });
        }
        yield* orchestrator.dispatch({
          type: "thread.pull-request.unlink",
          commandId: CommandId.make("legacy-multiple-unlink"),
          threadId,
          host: "github.com",
          repository: "owner/repo",
          number: 2,
        });
        assert.isTrue((yield* maintenance.rebuild).valid);
        const result = yield* orchestrator.getThreadShell(threadId);
        assert.isNull(result?.pullRequestAssociation);
        assert.isFalse(result?.pullRequestAutoLink);
        assert.deepEqual(
          result?.pullRequests?.map(({ number, source }) => ({ number, source })),
          [
            { number: 1, source: "manual" },
            { number: 2, source: "stack-dismissed" },
            { number: 4, source: "agent" },
          ],
        );
      }),
  );

  it.effect("keeps the branch pull request when linking another pull request", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const threadId = ThreadId.make("branch-pr-link");
      const projectId = ProjectId.make("branch-pr-project");
      yield* seedProject({
        projectId,
        title: "PR links",
        workspaceRoot: "/workspace/pr-links",
        defaultModelSelection: null,
        createdAt: "2026-09-17T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("branch-pr-create"),
        threadId,
        projectId,
        title: "PR links",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/pr-links",
        worktreePath: null,
      });
      const snapshot = yield* orchestrator.getShellSnapshot();
      yield* orchestrator.dispatch({
        type: "thread.pull-request.sync",
        commandId: CommandId.make("branch-pr-discover"),
        threadId,
        projectId,
        snapshotSequence: snapshot.snapshotSequence,
        expected: {
          workspaceRoot: "/workspace/pr-links",
          branch: "feature/pr-links",
          worktreePath: null,
          linkedPullRequest: null,
          branchPullRequest: null,
        },
        branchPullRequest: {
          projectId,
          repository: "pingdotgg/t3code",
          number: 1,
          url: "https://github.com/pingdotgg/t3code/pull/1",
        },
      });
      for (const [index, number] of [2, 2, 1, 3].entries()) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`branch-pr-link-${index}`),
          threadId,
          host: "GitHub.com",
          repository: "Pingdotgg/T3code",
          number,
          url: `https://github.com/pingdotgg/t3code/pull/${number}`,
          source: "manual",
        });
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.map((link) => link.number),
          number === 3 ? [1, 2, 3] : [1, 2],
        );
      }
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("branch-pr-unlink"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 1,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("branch-pr-link-after-unlink"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 4,
        url: "https://github.com/pingdotgg/t3code/pull/4",
        source: "manual",
      });
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests
          ?.filter((link) => link.source !== "stack-dismissed")
          .map((link) => link.number),
        [2, 3, 4],
      );
    }),
  );

  it.effect("retains multiple pull requests and dismissed stack members through rebuilds", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const threadId = ThreadId.make("runtime-multiple-pull-requests");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("multi-pr-create"),
        threadId,
        projectId: ProjectId.make("multi-pr-project"),
        title: "Stack",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "GitHub.com", repository: "Pingdotgg/T3code" };
      for (const number of [1, 2]) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`multi-pr-link-${number}`),
          threadId,
          ...key,
          number,
          url: `https://github.com/pingdotgg/t3code/pull/${number}`,
          source: number === 1 ? "manual" : "stack",
        });
      }
      const linked = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(
        linked?.pullRequests?.map(({ host, repository, number }) => ({ host, repository, number })),
        [1, 2].map((number) => ({ host: "github.com", repository: "pingdotgg/t3code", number })),
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("multi-pr-dismiss"),
        threadId,
        ...key,
        number: 2,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.unlink",
        commandId: CommandId.make("multi-pr-unlink"),
        threadId,
        ...key,
        number: 1,
      });
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.map(({ number, source }) => ({
          number,
          source,
        })),
        [
          { number: 1, source: "stack-dismissed" },
          { number: 2, source: "stack-dismissed" },
        ],
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("multi-pr-rediscover"),
        threadId,
        ...key,
        number: 2,
        url: "https://github.com/pingdotgg/t3code/pull/2",
        source: "stack",
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "stack-dismissed",
      );
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "stack-dismissed",
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("multi-pr-restore"),
        threadId,
        ...key,
        number: 2,
        url: "https://github.com/pingdotgg/t3code/pull/2",
        source: "manual",
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.find(
          (link) => link.number === 2,
        )?.source,
        "manual",
      );
    }),
  );

  // regression: #23701 a head no check runs on never woke the watch
  it.effect("wakes once when no checks report on the head, without saying they passed", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-no-checks");
      const projectId = ProjectId.make("pr-watch-no-checks-project");
      yield* seedProject({
        projectId,
        title: "Watch no checks",
        workspaceRoot: "/workspace/watch-no-checks",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-no-checks-create"),
        threadId,
        projectId,
        title: "Watch no checks",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 14 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-no-checks-start"),
        threadId,
        ...key,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/14", source: "agent" },
      });

      // A docs-only push that path filters keep every workflow off.
      let headSha = "6074dd48ff";
      let checks: PullRequestDetail["checks"] = [];
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: () => Effect.succeed(null),
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 14,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha,
              checks,
            })),
          watchActivity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const wakes = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) =>
          messages.filter(
            (message) => message.notification !== undefined && message.notification !== null,
          ),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      const anHourOfSweeps = Effect.gen(function* () {
        for (let pass = 0; pass < 6; pass++) {
          yield* reactor.sweep;
          yield* TestClock.adjust("10 minutes");
        }
        yield* reactor.sweep;
      });

      yield* anHourOfSweeps;
      const told = yield* wakes;
      assert.equal(told.length, 1, "one wake for a head with no checks");
      assert.notMatch(told[0]!.text, /\bpass/i);
      assert.notEqual(told[0]!.notification?.outcome, "completed");
      // A restart and explicit rewatch retain the one-shot informational notice.
      const restarted = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-no-checks-pause"),
        threadId,
        ...key,
        watching: false,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-no-checks-resume"),
        threadId,
        ...key,
        watching: true,
      });
      yield* restarted.sweep;
      assert.equal((yield* wakes).length, 1);

      // An empty read on a head whose checks were seen is a failed read, not "no checks".
      headSha = "7777777777";
      checks = [{ name: "lint", status: "pending", description: null, url: null, required: true }];
      // Without a fingerprint, a quiet pull request is read again only once the reread is due.
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      checks = [];
      yield* anHourOfSweeps;
      assert.equal((yield* wakes).length, 1);

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-no-checks-end"),
        threadId,
        ...key,
        watching: false,
      });
    }),
  );

  it.effect("wakes for checks that complete after the no-checks notice on the same head", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-late-checks");
      const projectId = ProjectId.make("pr-watch-late-checks-project");
      yield* seedProject({
        projectId,
        title: "Watch late checks",
        workspaceRoot: "/workspace/watch-late-checks",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-late-checks-create"),
        threadId,
        projectId,
        title: "Watch late checks",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 14 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-late-checks-start"),
        threadId,
        ...key,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/14", source: "agent" },
      });

      const headSha = "6074dd48ff";
      let checks: PullRequestDetail["checks"] = [];
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: () => Effect.succeed(null),
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 14,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha,
              checks,
            })),
          watchActivity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const wakes = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) =>
          messages.filter(
            (message) => message.notification !== undefined && message.notification !== null,
          ),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sweep = reactor.sweep.pipe(Effect.andThen(worker.drain()));
      yield* sweep;
      assert.lengthOf(yield* wakes, 0);
      yield* TestClock.adjust("20 minutes");
      yield* sweep;
      const noChecks = yield* wakes;
      assert.lengthOf(noChecks, 1);
      assert.include(noChecks[0]!.text, "No checks have reported");
      assert.equal(noChecks[0]!.notification?.outcome, "updated");

      checks = [{ name: "lint", status: "pending", description: null, url: null, required: true }];
      yield* TestClock.adjust("10 minutes");
      yield* sweep;
      assert.lengthOf(yield* wakes, 1);

      checks = [{ name: "lint", status: "success", description: null, url: null, required: true }];
      yield* TestClock.adjust("10 minutes");
      yield* sweep;
      const completed = yield* wakes;
      assert.lengthOf(completed, 2);
      assert.equal(completed[1]!.notification?.summary, "#14: checks passed");
      assert.include(completed[1]!.text, "All 1 required check passed on 6074dd4.");
      assert.equal(completed[1]!.notification?.outcome, "completed");

      yield* TestClock.adjust("1 hour");
      yield* sweep;
      const settled = yield* wakes;
      assert.lengthOf(settled, 2);
      assert.lengthOf(
        settled.filter((message) => message.text.includes("No checks have reported")),
        1,
      );
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-late-checks-end"),
        threadId,
        ...key,
        watching: false,
      });
      yield* worker.drain();
    }),
  );
  it.effect("finishes owed checks once after pending sweeps, a restart, and a re-watch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-owed");
      const projectId = ProjectId.make("pr-watch-owed-project");
      yield* seedProject({
        projectId,
        title: "Watch owed",
        workspaceRoot: "/workspace/watch-owed",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-owed-create"),
        threadId,
        projectId,
        title: "Watch owed",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const watch = (on: boolean, id: string) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-owed-${id}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 12,
          watching: on,
          link: { url: "https://github.com/pingdotgg/t3code/pull/12", source: "agent" },
        });
      yield* watch(true, "start");

      let lintPending = true;
      let remainingStatus: "pending" | "success" = "pending";
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          watchFingerprint: () => Effect.succeed(null),
          detail: () =>
            Effect.sync(() => ({
              ...watchedPullRequestDetail({
                projectId,
                number: 12,
                at: "2026-10-02T12:00:00.000Z",
              }),
              headSha: "ad70160aaa",
              checks: ["lint", "test"].map((name) => ({
                name,
                status:
                  name === "test"
                    ? remainingStatus
                    : lintPending
                      ? ("pending" as const)
                      : ("success" as const),
                description: null,
                url: null,
                required: name === "lint",
              })),
            })),
          watchActivity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const summaries = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) => messages.flatMap((message) => message.notification?.summary ?? []),
      );

      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, []);
      lintPending = false;
      yield* TestClock.adjust("10 minutes");
      yield* reactor.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.owedChecks,
        ["test"],
      );
      // The fresh reactor reloads the nonempty obligation from the persisted watch.
      const restarted = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      // A new watch on the same pull request knows what the last one told.
      yield* watch(false, "stop");
      yield* watch(true, "again");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed"]);

      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.owedChecks,
        ["test"],
      );
      remainingStatus = "success";
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed", "#12: checks passed"]);
      yield* TestClock.adjust("10 minutes");
      yield* restarted.sweep;
      yield* worker.drain();
      assert.deepEqual(yield* summaries, ["#12: checks passed", "#12: checks passed"]);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch?.owedChecks,
        [],
      );
      yield* watch(false, "end");
    }),
  );

  it.effect("starts, records, and stops a pull request watch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const threadId = ThreadId.make("runtime-pull-request-watch");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-project"),
        title: "Watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );

      // Watching an unlinked pull request links it in the same command.
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-start"),
        threadId,
        ...key,
        watching: true,
        link: { url, source: "agent" },
      });
      assert.equal(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.source,
        "agent",
      );
      const started = yield* watchOf;
      assert.isDefined(started);
      if (started === undefined) return;

      // A legacy client re-linking the same pull request keeps its watch.
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("pr-watch-legacy-relink"),
        threadId,
        linkedPullRequest: { projectId: ProjectId.make("pr-watch-project"), ...key, url },
      });
      assert.deepEqual(yield* watchOf, started);

      const recorded = { ...started, headSha: "abc123", failedChecks: ["lint"], wakes: 1 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("pr-watch-record"),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: recorded,
      });
      assert.deepEqual(yield* watchOf, recorded);
      // A host read that started before a push cannot overwrite the new observation.
      const stale = yield* orchestrator
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("pr-watch-pre-push"),
          threadId,
          ...key,
          startedAt: started.startedAt,
          expectedWatch: started,
          watch: started,
          wake: {
            messageId: MessageId.make("stale-watch-wake"),
            text: "Old head passed",
            notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7" },
          },
        })
        .pipe(Effect.flip);
      assert.equal(stale._tag, "OrchestratorDispatchError");
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(yield* watchOf, recorded);

      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-stop"),
        threadId,
        ...key,
        watching: false,
      });
      // A wake read before the stop must neither wake the agent nor bring the watch back.
      const late = yield* orchestrator
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("pr-watch-late-record"),
          threadId,
          ...key,
          startedAt: started.startedAt,
          watch: { ...recorded, wakes: 2 },
          wake: {
            messageId: MessageId.make("pr-watch-late-wake"),
            text: "Update",
            notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7" },
          },
        })
        .pipe(Effect.flip);
      assert.equal(late._tag, "OrchestratorDispatchError");
      assert.isUndefined(yield* watchOf);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(messages, []);
    }),
  );

  it.effect.each(["missing", "forbidden", "graph", "outage", "rate-limited"] as const)(
    "bounds permanent watch failures and keeps recoverable ones (%s)",
    (kind) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("runtime-pull-request-watch-unreadable");
        const projectId = ProjectId.make("pr-watch-unreadable-project");
        yield* seedProject({
          projectId,
          title: "Watch unreadable",
          workspaceRoot: "/workspace/watch-unreadable",
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("pr-watch-unreadable-create"),
          threadId,
          projectId,
          title: "Watch unreadable",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make("pr-watch-unreadable-start"),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 8,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/8", source: "agent" },
        });
        const ref = { host: "github.com", operation: "detail" };
        const failure =
          kind === "missing"
            ? new GitHubApi.GitHubApiNotFoundError(ref)
            : kind === "rate-limited"
              ? new GitHubApi.GitHubApiRateLimitError(ref)
              : new GitHubApi.GitHubApiResponseError({
                  ...ref,
                  status: kind === "graph" ? 200 : kind === "outage" ? 503 : 403,
                  ...(kind === "graph" ? { githubErrorTypes: ["FORBIDDEN", "NOT_FOUND"] } : {}),
                });
        const provider = yield* GitHubPullRequestProvider.make.pipe(
          Effect.provide(
            Layer.mock(GitHubPullRequestCli.GitHubPullRequestCli)({
              getPullRequestDetail: () => Effect.fail(failure),
            }),
          ),
        );
        const cause = yield* provider
          .getChangeRequest({
            cwd: "/workspace/watch-unreadable",
            repository: "pingdotgg/t3code",
            host: ref.host,
            number: 8,
          })
          .pipe(Effect.flip);
        const error = new PullRequestOperationError({
          operation: "detail",
          detail: cause.detail,
          cause,
        });
        const reactor = yield* PullRequestWatchReactor.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(PullRequestService.PullRequestService)({
                watchFingerprint: () => Effect.succeed(null),
                detail: () => Effect.fail(error),
                watchActivity: () => Effect.fail(error),
              }),
            ),
          ),
        );
        for (let pass = 0; pass < 7; pass += 1) yield* reactor.sweep;
        assert.isDefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
        yield* reactor.sweep;
        yield* reactor.sweep;

        const thread = yield* orchestrator.getThreadShell(threadId);
        const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        if (kind === "rate-limited" || kind === "outage") {
          assert.isDefined(thread?.pullRequests?.[0]?.watch);
          assert.isEmpty(messages);
          return;
        }
        assert.isUndefined(thread?.pullRequests?.[0]?.watch);
        assert.deepEqual(
          messages.flatMap((message) => message.notification?.summary ?? []),
          ["#8: stopped watching, could not read it"],
        );
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect("wakes a watched thread once for failed checks and a review comment", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-wake");
      const projectId = ProjectId.make("pr-watch-wake-project");
      yield* seedProject({
        projectId,
        title: "Watch wake",
        workspaceRoot: "/workspace/watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-wake-create"),
        threadId,
        projectId,
        title: "Watch wake",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
      const url = "https://github.com/pingdotgg/t3code/pull/7";
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("pr-watch-wake-link"),
        threadId,
        ...key,
        url,
        source: "agent",
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-wake-start"),
        threadId,
        ...key,
        watching: true,
        // The fresh watch summary saw CI in progress. Its first detailed read sees the failure.
        checksPending: true,
      });

      const at = "2026-10-02T12:00:00.000Z";
      const detail: PullRequestDetail = {
        provider: "github",
        capabilities: {
          diff: true,
          comment: true,
          actions: [],
          mergeMethods: [],
          search: false,
          review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
          reviewers: { request: false, listCandidates: false },
        },
        viewerPermissions: {
          actions: [],
          comment: true,
          resolve: true,
          verdicts: [],
          requestReviewers: false,
        },
        projectId,
        projectTitle: "Watch wake",
        workspaceRoot: "/workspace/watch",
        repository: key.repository,
        number: key.number,
        title: "Watched pull request",
        body: "",
        url,
        author: { login: "agent-user", name: null, avatarUrl: null },
        state: "open",
        isDraft: false,
        mergeability: "mergeable",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        headBranch: "feature",
        headSha: "abc1234def",
        baseBranch: "main",
        createdAt: at,
        updatedAt: at,
        mergedAt: null,
        closedAt: null,
        reviewers: [],
        labels: [],
        checks: [{ name: "lint", status: "failure", description: null, url: null }],
        mergeCapabilities: { merge: true, squash: true, rebase: true },
        viewer: "agent-user",
      };
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              watchFingerprint: () => Effect.succeed(null),
              detail: () => Effect.succeed(detail),
              watchActivity: () =>
                Effect.succeed({
                  comments: [
                    {
                      id: "review-1",
                      kind: "review-comment",
                      author: { login: "reviewer", name: null, avatarUrl: null },
                      body: "One more thing.",
                      createdAt: "2999-01-01T00:00:00.000Z",
                      url: null,
                      path: "src/index.ts",
                      reviewState: null,
                    },
                  ],
                  commentCount: 1,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
            }),
          ),
        ),
      );
      yield* reactor.sweep;
      yield* reactor.sweep;

      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        messages.flatMap((message) =>
          message.notification === undefined ? [] : [message.notification.summary],
        ),
        ["#7: checks failed, new comments"],
      );
      const watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.deepEqual(
        { headSha: watch?.headSha, failedChecks: watch?.failedChecks, wakes: watch?.wakes },
        { headSha: "abc1234def", failedChecks: ["lint"], wakes: 0 },
      );
    }),
  );

  const createWatchedThread = Effect.fnUntraced(function* (name: string, reopened = false) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`pr-wake-${name}`);
    yield* seedProject({
      projectId: ProjectId.make(`${threadId}-project`),
      title: "Watch wake",
      workspaceRoot: "/workspace/watch",
      defaultModelSelection: null,
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`${threadId}-create`),
      threadId,
      projectId: ProjectId.make(`${threadId}-project`),
      title: "Watch wake",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`${threadId}-watch`),
      threadId,
      ...key,
      watching: true,
      link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
    });
    let watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
    assert.isDefined(watch);
    const snapshotSyncedAt = reopened
      ? DateTime.formatIso(yield* DateTime.now)
      : "2026-10-02T12:00:00.000Z";
    if (reopened) {
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`${threadId}-end-watch`),
        threadId,
        ...key,
        startedAt: watch.startedAt,
        watch: null,
      });
      yield* TestClock.adjust("1 millis");
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`${threadId}-rewatch`),
        threadId,
        ...key,
        watching: true,
      });
      watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isDefined(watch);
    }
    return { threadId, key, watch, snapshotSyncedAt };
  });

  it.effect.each([0, 1_000])(
    "reports each comment once across a rewatch when GitHub is %i ms ahead",
    (aheadMs) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        // Start and rewatch partway through the same GitHub timestamp.
        yield* TestClock.adjust(1_200 - (DateTime.toEpochMillis(yield* DateTime.now) % 1_000));
        const { threadId, key, watch } = yield* createWatchedThread(`rewatch-comments-${aheadMs}`);
        const detail = watchedPullRequestDetail({
          projectId: ProjectId.make(`${threadId}-project`),
          number: key.number,
          at: watch.startedAt,
        });
        const second = DateTime.startOf(yield* DateTime.now, "second");
        const comment = (id: string, offset = aheadMs) => ({
          id,
          kind: "issue-comment" as const,
          author: { login: "reviewer", name: null, avatarUrl: null },
          body: id,
          createdAt: DateTime.formatIso(DateTime.add(second, { milliseconds: offset })),
          url: null,
          path: null,
          reviewState: null,
        });
        const seen = comment("seen");
        const first = evaluatePullRequestWatch(watch, detail, [seen]);
        assert.deepEqual(first.changes, [{ kind: "remarks", remarks: [seen] }]);
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-record`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: first.next,
        });
        const toggle = (watching: boolean) =>
          orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`${threadId}-${watching}`),
            threadId,
            ...key,
            watching,
          });
        yield* toggle(false);
        yield* TestClock.adjust("100 millis");
        yield* toggle(true);
        const restarted = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
        assert.isDefined(restarted);
        const other = comment("other");
        const next = evaluatePullRequestWatch(restarted, detail, [
          comment("older", -1_000),
          seen,
          other,
        ]);
        assert.deepEqual(next.changes, [{ kind: "remarks", remarks: [other] }]);
      }),
  );

  it.effect("batches approvals and failures separately per watched head", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId, key } = yield* createWatchedThread("approval-batches");
      let headSha = "aaaaaaaaaa";
      let checks: PullRequestDetail["checks"] = [];
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              invalidate: () => Effect.void,
              watchActivity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
              watchFingerprint: () =>
                Effect.succeed({
                  status: [
                    headSha,
                    ...checks.map((check) => [check.name, check.status, check.url].join(" ")),
                  ].join("/"),
                  remarks: "",
                }),
              detail: () =>
                Effect.sync(() => ({
                  ...watchedPullRequestDetail({
                    projectId: ProjectId.make(`${threadId}-project`),
                    number: key.number,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  headSha,
                  checks,
                })),
            }),
          ),
        ),
      );
      const approval = (name: string) => ({
        name,
        status: "action-required" as const,
        description: null,
        url: null,
      });
      // Keep the first notification active while the next two arrive in separate sweeps.
      checks = [approval("Build")];
      yield* reactor.sweep;
      checks = [approval("Test")];
      yield* reactor.sweep;
      checks = [approval("Test"), approval("Preview")];
      yield* reactor.sweep;
      const notices = Effect.map(
        orchestrator.getThreadRecords(threadId, ["runs", "messages"]),
        ({ runs, messages }) =>
          runs.map((run) => ({
            status: run.status,
            text: messages.find((message) => message.id === run.userMessageId)?.text ?? "",
          })),
      );
      const pending = yield* notices;
      assert.deepEqual(
        pending.map((notice) => notice.status),
        ["starting", "queued"],
      );
      assert.include(pending[0]!.text, "Build");
      assert.notInclude(pending[0]!.text, "Preview");
      assert.include(pending[1]!.text, "Test");
      assert.include(pending[1]!.text, "Preview");
      assert.notInclude(pending[1]!.text, "Build");

      checks = Array.from({ length: 28 }, (_, index) => approval(`Job ${index}`));
      yield* reactor.sweep;
      const batched = yield* notices;
      assert.lengthOf(batched, 2);
      assert.include(batched[1]!.text, "and 20 more");

      headSha = "bbbbbbbbbb";
      checks = [approval("Deploy")];
      yield* reactor.sweep;
      const pushed = yield* notices;
      assert.lengthOf(pushed, 3);
      assert.include(pushed[2]!.text, "Deploy");
      assert.notInclude(pushed[2]!.text, "Preview");

      const failure = (name: string, attemptId: string) => ({
        name,
        status: "failure" as const,
        description: null,
        attemptId,
        url: `https://github.com/o/r/actions/runs/1/job/${attemptId}`,
      });
      const pendingJob = { ...approval("Deploy"), status: "pending" as const };
      checks = [failure("Lint", "1"), pendingJob];
      yield* reactor.sweep;
      checks = [failure("Lint", "1"), failure("Test", "2"), pendingJob];
      yield* reactor.sweep;
      const red = yield* notices;
      assert.lengthOf(red, 4);
      assert.deepEqual(red.slice(0, 3), pushed);
      assert.include(red[3]!.text, "/job/1");
      assert.include(red[3]!.text, "/job/2");

      const others = [
        { ...approval("Lint"), status: "failure" as const, url: "https://ci.example/lint" },
        ...Array.from({ length: 9 }, (_, i) => failure(`Job ${i}`, String(60 + i))),
      ];
      checks = [...others, failure("Lint", "3"), failure("Test", "2"), pendingJob];
      yield* reactor.sweep;
      checks = [...others, failure("Lint", "4"), failure("Test", "2"), pendingJob];
      yield* reactor.sweep;
      // The final read must keep the recent retry above the cutoff even in host order.
      checks = [...others, failure("Lint", "4"), { ...pendingJob, status: "success" }];
      yield* reactor.sweep;
      const retried = yield* notices;
      assert.lengthOf(retried, 4);
      assert.include(retried[3]!.text, "1 passed, 11 still failing");
      assert.include(retried[3]!.text, "/job/4");
      assert.include(retried[3]!.text, "/job/68");
      assert.notInclude(retried[3]!.text, "https://ci.example/lint");
      assert.include(retried[3]!.text, "and 1 more");
      assert.notInclude(retried[3]!.text, "/job/3");
      assert.notInclude(retried[3]!.text, "/job/2");

      headSha = "cccccccccc";
      checks = [failure("Deploy", "5")];
      yield* reactor.sweep;
      const next = yield* notices;
      assert.lengthOf(next, 5);
      assert.include(next[4]!.text, "/job/5");
      assert.notInclude(next[4]!.text, "/job/4");
    }),
  );

  it.effect("holds a wake queued before a push until the watch reads the new head", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const { threadId, key, watch } = yield* createWatchedThread("push-hold");
      const send = (name: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}-${name}`),
          threadId,
          messageId: MessageId.make(`${threadId}-${name}`),
          text: name,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
      const runOf = (name: string) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
          runs.find((run) => run.userMessageId === `${threadId}-${name}`),
        );
      const end = Effect.fnUntraced(function* (name: string) {
        const run = (yield* runOf(name))!;
        const now = yield* DateTime.now;
        yield* eventSink.commitCommand({
          commandId: CommandId.make(`${threadId}-${name}-end`),
          threadId,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events: [
            {
              id: EventId.make(`${threadId}-${name}-end`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
          effects: [],
        });
      });
      const read = (headSha: string, wake?: string, checksPendingBefore?: boolean) =>
        orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-read-${wake ?? headSha}`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: { ...watch, headSha, checksPending: false, wakes: 1 },
          ...(checksPendingBefore === undefined
            ? {}
            : {
                expectedWatch: {
                  ...watch,
                  headSha: "aaaaaaaaaa",
                  checksPending: checksPendingBefore,
                  wakes: 1,
                },
              }),
          ...(wake === undefined
            ? {}
            : {
                wake: {
                  messageId: MessageId.make(`${threadId}-${wake}`),
                  text: "Checks failed",
                  notification: {
                    source: { kind: "monitor" as const },
                    outcome: "updated" as const,
                    summary: "#7: checks failed",
                  },
                },
              }),
        });

      yield* send("work");
      yield* read("aaaaaaaaaa", "wake");
      yield* send("later");
      assert.equal((yield* runOf("wake"))?.status, "queued");
      // The agent pushes and ends its turn before the watch reads the new head.
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        ...key,
        startedAt: watch.startedAt,
        watch: { ...watch, headSha: "aaaaaaaaaa", checksResetId: "push", wakes: 1 },
        commandId: CommandId.make(`${threadId}-push`),
        threadId,
      });
      const laterId = (yield* runOf("later"))!.id;
      const beforeEnd = yield* eventSink.latestSequence({ threadId });
      yield* end("work");
      // The queue starts in its own fiber after the run ends; the replay cannot miss its event.
      yield* eventSink.stream({ threadId, afterSequence: beforeEnd }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.updated" &&
            event.payload.id === laterId &&
            event.payload.status !== "queued",
        ),
        Stream.take(1),
        Stream.runDrain,
      );
      // The held wake lets later work go ahead of it.
      assert.equal((yield* runOf("wake"))?.status, "queued");
      assert.equal((yield* runOf("later"))?.status, "starting");

      yield* end("later");
      // A read that started before the push reports the old head, so its wake never starts.
      yield* Effect.flip(read("aaaaaaaaaa", "raced", false));
      assert.equal(yield* runOf("raced"), undefined);
      yield* read("bbbbbbbbbb");
      assert.equal((yield* runOf("wake"))?.status, "cancelled");
    }),
  );

  it.effect.each(["left on", "turned off and on"] as const)(
    "tells a busy thread of a failed check after its turn with the watch %s",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const { threadId, key } = yield* createWatchedThread(`failed-${mode.replaceAll(" ", "-")}`);
        let status: "pending" | "failure" = "pending";
        const reactor = yield* PullRequestWatchReactor.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(PullRequestService.PullRequestService)({
                invalidate: () => Effect.void,
                watchActivity: () =>
                  Effect.succeed({
                    comments: [],
                    commentCount: 0,
                    commentsTruncated: false,
                    reviewThreads: [],
                    commits: [],
                  }),
                watchFingerprint: () => Effect.succeed({ status, remarks: "" }),
                detail: () =>
                  Effect.sync(() => ({
                    ...watchedPullRequestDetail({
                      projectId: ProjectId.make(`${threadId}-project`),
                      number: key.number,
                      at: "2026-10-02T12:00:00.000Z",
                    }),
                    checks: [{ name: "lint", status, description: null, url: null }],
                  })),
              }),
            ),
          ),
        );
        const send = (name: string) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}-${name}`),
            threadId,
            messageId: MessageId.make(`${threadId}-${name}`),
            text: name,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "queue_after_active" },
          });
        const lintNotices = Effect.map(
          orchestrator.getThreadRecords(threadId, ["runs", "messages"]),
          ({ runs, messages }) =>
            runs
              .filter((run) =>
                messages.find((message) => message.id === run.userMessageId)?.text.includes("lint"),
              )
              .map((run) => run.status)
              .filter((runStatus) => runStatus !== "cancelled"),
        );

        yield* send("work");
        yield* reactor.sweep;
        status = "failure";
        yield* reactor.sweep;
        assert.deepEqual(yield* lintNotices, ["queued"]);
        yield* send("later");
        if (mode === "turned off and on") {
          for (const watching of [false, true]) {
            yield* TestClock.adjust("1 millis");
            yield* orchestrator.dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make(`${threadId}-watching-${watching}`),
              threadId,
              ...key,
              watching,
            });
          }
        }

        const work = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const beforeEnd = yield* eventSink.latestSequence({ threadId });
        const now = yield* DateTime.now;
        yield* eventSink.commitCommand({
          commandId: CommandId.make(`${threadId}-work-end`),
          threadId,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events: [
            {
              id: EventId.make(`${threadId}-work-end`),
              type: "run.updated",
              threadId,
              runId: work.id,
              occurredAt: now,
              payload: { ...work, status: "completed", completedAt: now },
            },
          ],
          effects: [],
        });
        yield* eventSink.stream({ threadId, afterSequence: beforeEnd }).pipe(
          Stream.filter(
            ({ event }) => event.type === "run.updated" && event.payload.status === "starting",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
        yield* reactor.sweep;
        assert.lengthOf(yield* lintNotices, 1);
      }),
  );

  it.effect.each(["left on", "turned off and on"] as const)(
    "tells the agent a push got no checks after checks ran, with the watch %s",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key } = yield* createWatchedThread(
          `no-checks-${mode.replaceAll(" ", "-")}`,
        );
        const detail = watchedPullRequestDetail({
          projectId: ProjectId.make(`${threadId}-project`),
          number: key.number,
          at: "2026-10-02T12:00:00.000Z",
        });
        let pushed = false;
        const reactor = yield* PullRequestWatchReactor.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(PullRequestService.PullRequestService)({
                invalidate: () => Effect.void,
                watchActivity: () =>
                  Effect.succeed({
                    comments: [],
                    commentCount: 0,
                    commentsTruncated: false,
                    reviewThreads: [],
                    commits: [],
                  }),
                watchFingerprint: () => Effect.succeed(null),
                detail: () =>
                  Effect.sync(() => ({
                    ...detail,

                    headSha: pushed ? "def5678abc" : detail.headSha,
                    checks: pushed
                      ? []
                      : [{ name: "ci", status: "pending" as const, description: null, url: null }],
                  })),
              }),
            ),
          ),
        );

        yield* reactor.sweep;
        pushed = true;
        yield* TestClock.adjust("1 minute");
        yield* reactor.sweep;
        if (mode === "turned off and on") {
          for (const watching of [false, true]) {
            yield* TestClock.adjust("1 millis");
            yield* orchestrator.dispatch({
              type: "thread.pull-request.watch",
              commandId: CommandId.make(`${threadId}-watching-${watching}`),
              threadId,
              ...key,
              watching,
            });
          }
        }
        yield* TestClock.adjust("16 minutes");
        yield* reactor.sweep;

        const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
        assert.lengthOf(
          messages.filter((message) => message.text.includes("No checks")),
          1,
        );
      }),
  );

  it.effect.each(["open", "merged", "closed", "closed notice", "reopened"] as const)(
    "revalidates a pull-request wake before idle dispatch: %s",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key, watch, snapshotSyncedAt } = yield* createWatchedThread(
          `idle-${mode}`,
          mode === "reopened",
        );
        yield* orchestrator.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`${threadId}-snapshot`),
          threadId,
          ...key,
          snapshot: {
            state: mode === "closed notice" || mode === "reopened" ? "closed" : mode,
            title: "Watched pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: null,
            syncedAt: snapshotSyncedAt,
          },
          stack: null,
        });
        const wakeMessageId = MessageId.make(`${threadId}-wake`);
        yield* orchestrator.dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make(`${threadId}-wake`),
          threadId,
          ...key,
          startedAt: watch.startedAt,
          watch: mode === "closed notice" ? null : { ...watch, headSha: "abc123", wakes: 1 },
          wake: {
            messageId: wakeMessageId,
            text: mode === "closed notice" ? "Closed, stopped watching" : "Checks failed",
            notification: {
              source: { kind: "monitor" },
              outcome: "updated",
              summary:
                mode === "closed notice" ? "#7: closed, stopped watching" : "#7: checks failed",
            },
          },
        });
        const after = yield* orchestrator.getThreadProjection(threadId);
        const deliverable = mode === "open" || mode === "closed notice" || mode === "reopened";
        assert.deepEqual(
          after.runs.map((run) => [run.userMessageId, run.status]),
          deliverable ? [[wakeMessageId, "starting"]] : [],
        );
        assert.deepEqual(
          after.messages.map((message) => message.id),
          deliverable ? [wakeMessageId] : [],
        );
      }),
  );

  it.effect.each([
    "immediate",
    "auto",
    "close",
    "other-repo",
    "other-host",
    "other-pr",
    "failed-close",
    "merged-during-close",
    "mcp-merge",
  ] as const)("only suppresses an agent’s own successful immediate merge or close (%s)", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const { byThread } = yield* AgentPullRequestEnds.AgentPullRequestEnds;
      const { threadId, key } = yield* createWatchedThread(`agent-merge-${mode}`);
      const baselineRead = yield* Deferred.make<void>();
      const mergeRead = yield* Deferred.make<void>();
      const hostAnswers = yield* Deferred.make<void>();
      const shell = mode === "immediate" || mode === "auto";
      const closing = !shell && mode !== "mcp-merge";
      const endedState = closing && mode !== "merged-during-close" ? "closed" : "merged";
      const ownEnd = mode === "immediate" || mode === "mcp-merge" || mode === "close";
      let merged = false;
      let waitingForAuto = mode === "auto";
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              invalidate: () => Effect.void,
              watchFingerprint: () => Effect.succeed(null),
              watchActivity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
              detail: (reference) =>
                Effect.gen(function* () {
                  const detail = watchedPullRequestDetail({
                    projectId: ProjectId.make(`${threadId}-project`),
                    number: key.number,
                    at: "2026-10-02T12:00:00.000Z",
                  });
                  if (reference.projectId !== detail.projectId) return detail;
                  if (!merged) {
                    yield* Deferred.succeed(baselineRead, undefined);
                    return detail;
                  }
                  yield* Deferred.succeed(mergeRead, undefined);
                  yield* Deferred.await(hostAnswers);
                  return waitingForAuto ? detail : { ...detail, state: endedState };
                }),
              watchFeed: () => Effect.succeed(null),
            }),
          ),
        ),
      );
      yield* reactor.start();
      yield* Deferred.await(baselineRead);
      merged = true;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}-merge-command`),
            type: "turn-item.updated",
            threadId,
            driver,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`${threadId}-merge-command`),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              ...(shell
                ? {
                    type: "command_execution" as const,
                    input: `gh pr merge ${key.number} --squash${mode === "auto" ? " --auto" : ""}`,
                    output: "",
                    exitCode: 0,
                  }
                : {
                    type: "dynamic_tool" as const,
                    toolName: closing
                      ? "mcp__t3-code__pull_request_update"
                      : "t3-code.pull_request_merge",
                    input: { args: closing ? { state: "closed" } : { number: key.number } },
                    output: {
                      isError: mode === "failed-close",
                      structuredContent: {
                        ...key,
                        ...(mode === "other-repo" && { repository: "other/repo" }),
                        ...(mode === "other-host" && { host: "github.example" }),
                        ...(mode === "other-pr" && { number: 8 }),
                      },
                    },
                  }),
            },
          },
        ],
      });
      yield* Deferred.await(mergeRead);
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );
      assert.isDefined(yield* watchOf);
      const ends = [...(byThread.get(threadId)?.values() ?? [])];
      assert.strictEqual(
        ends.some((end) => AgentPullRequestEnds.endsPullRequest(end, key)),
        ownEnd || mode === "auto" || mode === "merged-during-close",
      );

      yield* Deferred.succeed(hostAnswers, undefined);
      // Waits for the read in flight.
      yield* reactor.sweep;
      if (mode === "auto") {
        assert.isDefined(yield* watchOf);
        waitingForAuto = false;
        yield* TestClock.adjust("11 minutes");
        yield* reactor.sweep;
      }
      assert.isUndefined(yield* watchOf);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.lengthOf(messages, ownEnd ? 0 : 1);
      if (!ownEnd) assert.include(messages[0]!.text, endedState);
    }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect(
    "prevents an in-flight GitHub result or new registration after hosting is disabled but still allows local cleanup",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const settings = yield* ServerSettings.ServerSettingsService;
        const { threadId, key, watch } = yield* createWatchedThread("hosting-disabled");
        yield* settings.updateSettings({ sourceControlProviders: { github: false } });
        const set = (watching: boolean) =>
          orchestrator.dispatch({
            type: "thread.pull-request.watch",
            threadId,
            ...key,
            watching,
            commandId: CommandId.make(`${threadId}-set-${watching}`),
          });
        yield* Effect.flip(
          orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            threadId,
            ...key,
            commandId: CommandId.make(`${threadId}-late`),
            startedAt: watch.startedAt,
            watch: { ...watch, checksPending: false, headSha: "old" },
            wake: {
              messageId: MessageId.make("hosting-disabled-wake"),
              text: "Checks passed",
              notification: {
                source: { kind: "monitor" },
                outcome: "updated",
                summary: "#7 passed",
              },
            },
          }),
        );
        assert.isEmpty((yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages);
        yield* set(false);
        yield* Effect.flip(set(true));
        assert.isUndefined(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch,
        );
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  const drainWatchNotice = Effect.fnUntraced(function* (threadId: ThreadId) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const [work, notice] = (yield* orchestrator.getThreadRecords(threadId, ["runs"])).runs;
    assert.isDefined(work);
    assert.isDefined(notice);
    assert.equal(notice.status, "queued");
    const afterSequence = yield* sink.latestSequence({ threadId });
    const now = yield* DateTime.now;
    yield* sink.commitCommand({
      commandId: CommandId.make(`${threadId}-end`),
      commandType: "provider-runtime.reconcile",
      threadId,
      acceptedAt: now,
      events: [
        {
          id: EventId.make(`${threadId}-end`),
          type: "run.updated",
          threadId,
          runId: work.id,
          occurredAt: now,
          payload: { ...work, status: "completed", completedAt: now },
        },
      ],
      effects: [],
    });
    yield* sink.stream({ threadId, afterSequence }).pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.payload.id === notice.id &&
          event.payload.status !== "queued",
      ),
      Stream.take(1),
      Stream.runDrain,
    );
  });

  it.effect.each(["same", "pending", "reset", "unknown"] as const)(
    "keeps comments but only delivers checks for the current PR head (%s)",
    (mode) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key, watch } = yield* createWatchedThread(`remarks-${mode}`);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make(`${threadId}-busy`),
          messageId: MessageId.make(`${threadId}-busy`),
          createdBy: "user",
          creationSource: "web",
          text: "Work",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
        let status: "pending" | "success" = "pending";
        const reactor = yield* PullRequestWatchReactor.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.mock(PullRequestService.PullRequestService)({
                invalidate: () => Effect.void,
                watchFingerprint: () => Effect.succeed(null),
                watchActivity: () =>
                  Effect.succeed({
                    comments:
                      status === "pending"
                        ? []
                        : [
                            {
                              id: "review-1",
                              kind: "review-comment",
                              author: { login: "reviewer", name: null, avatarUrl: null },
                              body: "Please update the migration.",
                              createdAt: "2999-01-01T00:00:00.000Z",
                              url: null,
                              path: "src/index.ts",
                              reviewState: null,
                            },
                          ],
                    commentCount: status === "pending" ? 0 : 1,
                    commentsTruncated: false,
                    reviewThreads: [],
                    commits: [],
                  }),
                detail: () =>
                  Effect.succeed({
                    ...watchedPullRequestDetail({
                      projectId: ProjectId.make(`${threadId}-project`),
                      number: key.number,
                      at: "2026-10-02T12:00:00.000Z",
                    }),
                    headSha: mode === "unknown" ? undefined : "aaa1111",
                    checks: [{ name: "lint", status, description: null, url: null }],
                  }),
              }),
            ),
          ),
        );
        yield* reactor.sweep;
        status = "success";
        yield* reactor.sweep;
        const queued = yield* orchestrator.getThreadProjection(threadId);
        const notice = queued.messages.find(
          (message) => message.notification?.source.kind === "monitor",
        );
        assert.isDefined(notice);
        assert.include(notice.text, "check passed");
        assert.include(notice.text, "Please update the migration.");
        if (mode !== "same") {
          const previous = queued.thread.pullRequests![0]!.watch!;
          const { checksPending: _, ...reset } = previous;
          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            ...key,
            threadId,
            commandId: CommandId.make(`${threadId}-push`),
            startedAt: watch.startedAt,
            watch:
              mode === "reset"
                ? { ...reset, checksResetId: "pushed" }
                : { ...previous, headSha: "bbb2222", checksPending: true },
          });
        }
        yield* drainWatchNotice(threadId);
        const { messages, runs } = yield* orchestrator.getThreadRecords(threadId, [
          "messages",
          "runs",
        ]);
        const delivered = messages.find((message) => message.id === notice.id)!;
        assert.equal(runs.at(-1)?.status, "starting");
        assert.include(delivered.text, "Please update the migration.");
        if (mode === "same") assert.equal(delivered.text, notice.text);
        else {
          assert.notInclude(delivered.text, "check passed");
          assert.notInclude(delivered.text, "aaa1111");
          assert.equal(delivered.notification?.summary, "#7: new comments");
          assert.equal(delivered.notification?.outcome, "updated");
        }
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect.each(["unwatch", "new head"] as const)(
    "only delivers still-current news from a multi-PR wake after %s",
    (change) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId, key, watch } = yield* createWatchedThread(
          change === "unwatch" ? "dropped" : "different",
        );
        const command = (name: string) => CommandId.make(`${threadId}-${name}`);
        const other = { ...key, number: 8 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          threadId,
          ...other,
          watching: true,
          commandId: command("other"),
          link: { url: "https://github.com/pingdotgg/t3code/pull/8", source: "agent" },
        });
        const watch8 = (yield* orchestrator.getThreadShell(threadId))!.pullRequests!.find(
          (pr) => pr.number === 8,
        )!.watch!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: command("busy"),
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make(`${threadId}-busy`),
          text: "Work",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
        const next = { ...watch, checksPending: false, headSha: "aaa", wakes: 1 };
        const sections = ["Build failed on #7", "Lint failed on #8"].map((text) => ({
          text,
          outcome: "updated" as const,
          summary: text,
        }));
        const batch = {
          type: "thread.pull-request-watch.sync" as const,
          threadId,
          ...key,
          startedAt: watch.startedAt,
          expectedWatch: watch,
          watch: next,
          others: [
            {
              ...other,
              startedAt: watch8.startedAt,
              expectedWatch: watch8,
              watch: { ...next, startedAt: watch8.startedAt, headSha: "bbb" },
            },
          ],
          wake: {
            messageId: MessageId.make(`${threadId}-batch`),
            text: sections.map((s) => s.text).join("\n"),
            sections,
            notification: {
              source: { kind: "monitor" as const },
              outcome: "updated" as const,
              summary: "Two updates",
            },
          },
        };
        yield* Effect.flip(
          orchestrator.dispatch({
            ...batch,
            commandId: command("wrong-project"),
            expectedProjectId: ProjectId.make("wrong-project"),
          }),
        );
        yield* orchestrator.dispatch({ ...batch, commandId: command("batch") });
        const queued = yield* orchestrator.getThreadProjection(threadId);
        const [, notice] = queued.runs;
        assert.equal(notice?.status, "queued");
        assert.deepEqual(
          queued.thread.pullRequests?.map((pr) => pr.watch?.headSha),
          ["aaa", "bbb"],
        );
        if (change === "unwatch") {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: command("remove"),
            threadId,
            ...key,
            watching: false,
          });
        } else {
          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            threadId,
            ...key,
            commandId: command("other-head"),
            startedAt: watch.startedAt,
            watch: { ...next, headSha: "ccc" },
          });
        }
        yield* drainWatchNotice(threadId);
        const final = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs"]);
        assert.equal(final.runs.at(-1)?.status, "starting");
        const delivered = final.messages.find((message) => message.id === batch.wake.messageId)!;
        assert.equal(delivered.text, "Lint failed on #8");
        const source = delivered.notification?.source;
        assert.isTrue(
          source?.kind === "monitor" &&
            source.pullRequest?.number === 8 &&
            source.otherPullRequests === undefined,
        );
      }),
  );

  it.effect("persists rejected command receipts across retries", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const command = {
        type: "thread.archive" as const,
        commandId: CommandId.make("runtime-layer-rejected-command"),
        threadId: ThreadId.make("runtime-layer-missing-thread"),
      };

      const first = yield* orchestrator.dispatch(command).pipe(Effect.flip);
      const retry = yield* orchestrator.dispatch(command).pipe(Effect.flip);

      assert.equal(first._tag, "OrchestratorProjectionError");
      assert.equal(retry._tag, "OrchestratorCommandPreviouslyRejectedError");
    }),
  );

  it.effect(
    "admits restart continuations once and rejects a stale continuation behind newer work",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const threadId = ThreadId.make("runtime-layer-restart-continuation");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("restart-create"),
          threadId,
          projectId: ProjectId.make("restart-project"),
          title: "Restart",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: "/tmp/runtime-layer-restart",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("restart-user-message"),
          threadId,
          messageId: MessageId.make("restart-user-message"),
          text: "Original work",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const original = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("restart-running-event"),
              type: "run.updated",
              threadId,
              runId: original.id,
              occurredAt: now,
              payload: { ...original, status: "running", startedAt: now },
            },
            {
              id: EventId.make(`${threadId}:accepted`),
              type: "provider-turn.updated",
              threadId,
              runId: original.id,
              occurredAt: yield* DateTime.now,
              payload: {
                id: ProviderTurnId.make(`${threadId}:turn`),
                providerThreadId: original.providerThreadId!,
                nodeId: original.rootNodeId!,
                runAttemptId: original.activeAttemptId,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: yield* DateTime.now,
                completedAt: null,
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("restart-buffered-wake"),
          threadId,
          messageId: MessageId.make("restart-buffered-wake"),
          text: "Background activity updated",
          attachments: [],
          createdBy: "agent",
          creationSource: "provider",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
          dispatchMode: { type: "queue_after_active" },
        });
        yield* recovery.reconcile("startup");
        const recovered = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          recovered.runs.map((run) => run.status),
          ["cancelled", "cancelled"],
        );
        assert.isNull(recovered.runs[1]!.startedAt);
        const command = {
          type: "message.dispatch" as const,
          createdBy: "agent" as const,
          creationSource: "server" as const,
          commandId: CommandId.make("restart-automatic-message"),
          threadId,
          messageId: MessageId.make("restart-automatic-message"),
          text: "Continue where you left off.",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" as const },
          restartContinuationOfRunId: original.id,
        };
        yield* orchestrator.dispatch(command);
        yield* orchestrator.dispatch(command);
        const admitted = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(admitted.runs, 3);
        assert.equal(admitted.runs[2]?.restartContinuationOfRunId, original.id);
        // A differently identified stale delivery still must not create another run.
        yield* orchestrator.dispatch({
          ...command,
          commandId: CommandId.make("restart-stale-race"),
          messageId: MessageId.make("restart-stale-race"),
        });
        const raced = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(raced.runs, 3);
        assert.isFalse(raced.messages.some((message) => message.id === "restart-stale-race"));
      }),
  );

  it.effect("does not admit a restart continuation of a failed run that lost background work", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-restart-failed-source");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("restart-failed-create"),
        threadId,
        projectId: ProjectId.make("restart-project"),
        title: "Restart",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-restart-failed",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("restart-failed-user-message"),
        threadId,
        messageId: MessageId.make("restart-failed-user-message"),
        text: "Original work",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const original = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const now = yield* DateTime.now;
      yield* eventSink.commitCommand({
        commandId: CommandId.make("restart-failed-reconcile"),
        threadId,
        commandType: "provider-runtime.reconcile",
        acceptedAt: now,
        events: [
          {
            id: EventId.make("restart-failed-run"),
            type: "run.updated",
            threadId,
            runId: original.id,
            occurredAt: now,
            payload: { ...original, status: "failed", completedAt: now },
          },
          {
            id: EventId.make("restart-failed-work"),
            type: "run.background-work-cancelled",
            threadId,
            runId: original.id,
            occurredAt: now,
            payload: {
              runId: original.id,
              restartCancelledBackgroundWork: [{ kind: "shell", label: "sleep 25" }],
            },
          },
        ],
        effects: [],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "agent",
        creationSource: "server",
        commandId: CommandId.make("restart-failed-continuation"),
        threadId,
        messageId: MessageId.make("restart-failed-continuation"),
        text: "Note: the T3 server restarted.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        restartContinuationOfRunId: original.id,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(projection.runs, 1);
      assert.equal(projection.runs[0]?.status, "failed");
    }),
  );

  it.effect("rejects settling a thread while a run is active", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-active-settle-thread");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-active-settle-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-active-settle-project"),
        title: "Active settle",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-active-settle",
      });
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("runtime-layer-active-settle-initial"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-active-settle-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-active-settle-message"),
        text: "Keep this run active.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });

      const nonEmptyClaim = yield* orchestrator
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("runtime-layer-active-settle-empty-claim"),
          threadId,
          worktreePath: "/tmp/reassigned-after-message",
          expectedEmpty: true,
        })
        .pipe(Effect.flip);
      assert.instanceOf(nonEmptyClaim, Orchestrator.OrchestratorDispatchError);

      const error = yield* orchestrator
        .dispatch({
          type: "thread.settle",
          commandId: CommandId.make("runtime-layer-active-settle"),
          threadId,
        })
        .pipe(Effect.flip);

      assert.equal(error._tag, "OrchestratorDispatchError");
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.runs[0]?.status, "starting");
      assert.isNull(projection.thread.settledOverride);
      assert.isNull(projection.thread.settledAt);
      assert.isNotNull(projection.thread.unsettledAt);
    }),
  );

  it.effect("rejects deferred settlement when newer work has already completed", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-deferred-settle-newer-work");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("deferred-settle-newer-create"),
        threadId,
        projectId: ProjectId.make("deferred-settle-newer-project"),
        title: "Newer work wins",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-deferred-settle-newer",
      });
      const runIds: RunId[] = [];
      for (const index of [1, 2]) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`deferred-settle-newer-message-${index}`),
          threadId,
          messageId: MessageId.make(`deferred-settle-newer-message-${index}`),
          text: `Work ${index}`,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
        if (run === undefined) return yield* Effect.die("Run missing");
        runIds.push(run.id);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          commandId: CommandId.make(`deferred-settle-newer-completed-${index}`),
          events: [
            {
              id: EventId.make(`deferred-settle-newer-completed-${index}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", startedAt: now, completedAt: now },
            },
          ],
        });
      }
      const error = yield* orchestrator
        .dispatch({
          type: "thread.settle",
          commandId: CommandId.make("deferred-settle-stale-turn"),
          threadId,
          expectedRunId: runIds[0],
        })
        .pipe(Effect.flip);
      assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
      assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.settledOverride);
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("deferred-settle-current-turn"),
        threadId,
        expectedRunId: runIds[1],
      });
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).thread.settledOverride,
        "settled",
      );
    }),
  );

  it.effect("settles a thread its own agent settled once the turn completes", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-settle-after-run-project");
      const threadId = ThreadId.make("runtime-layer-settle-after-run-thread");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-settle-after-run-create"),
        threadId,
        projectId,
        title: "Settle after run",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-settle-after-run",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-settle-after-run-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-settle-after-run-message"),
        text: "Fix it and then settle this thread.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0];
      if (run === undefined) return yield* Effect.die(new Error("Run missing."));

      const settled = yield* orchestrator
        .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "thread.settled" })
        .pipe(Stream.runHead, Effect.forkChild);
      // The deferred reaction inherits the MCP caller limit. By the time
      // it dispatches, the caller's own run must already have completed.
      const result = yield* threadManagement
        .settleThread({
          threadId,
          commandId: CommandId.make("runtime-layer-settle-after-run-settle"),
          byOwnAgent: true,
        })
        .pipe(
          provideDispatchModeLimit(
            { threadId, providerInstanceId: modelSelection.instanceId },
            { runtimeMode: "full-access", interactionMode: "default" },
          ),
        );
      assert.deepEqual(result, { settlesWhenTurnEnds: true });
      assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.settledOverride);
      const now = yield* DateTime.now;
      yield* eventSink.write({
        commandId: CommandId.make("runtime-layer-settle-after-run-completed"),
        events: [
          {
            id: EventId.make("runtime-layer-settle-after-run-completed"),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });
      yield* Fiber.join(settled);

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(projection.thread.settledOverride, "settled");
    }),
  );

  it.effect("settles past held automatic runs but not held user messages", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-settle-automatic-queued");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("settle-automatic-create"),
        threadId,
        projectId: ProjectId.make("settle-automatic-project"),
        title: "Settle automatic queued",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-settle-automatic",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("settle-automatic-active"),
        threadId,
        messageId: MessageId.make("settle-automatic-active"),
        text: "Active",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      const queueMessage = (id: string, automatic: boolean) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: automatic ? "agent" : "user",
          creationSource: automatic ? "provider" : "web",
          ...(automatic
            ? {
                notification: {
                  source: { kind: "background_task" as const },
                  outcome: "updated" as const,
                  summary: "Background activity updated",
                },
              }
            : {}),
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(id),
          text: id,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
      yield* queueMessage("settle-automatic-notification", true);

      // Simulate a restart: the active run ends and recovery holds the queue.
      const holdQueueAfterRestart = (commandId: string) =>
        Effect.gen(function* () {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const now = yield* DateTime.now;
          yield* eventSink.commitCommand({
            commandId: CommandId.make(commandId),
            threadId,
            commandType: "provider-runtime.reconcile",
            acceptedAt: now,
            events: projection.runs
              .filter((run) => run.status === "starting" || run.status === "queued")
              .map((run) => ({
                id: EventId.make(`${commandId}:${run.id}`),
                type: "run.updated" as const,
                threadId,
                runId: run.id,
                occurredAt: now,
                payload:
                  run.status === "queued"
                    ? { ...run, queueHeld: true }
                    : { ...run, status: "cancelled" as const, completedAt: now },
              })),
            effects: [],
          });
        });
      yield* holdQueueAfterRestart("settle-automatic-restart");

      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle-automatic-settle"),
        threadId,
      });
      const settled = yield* orchestrator.getThreadProjection(threadId);
      assert.isNotNull(settled.thread.settledAt);
      assert.isTrue(settled.runs.every((run) => run.status === "cancelled"));

      // A held message the user typed still blocks settling.
      yield* orchestrator.dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make("settle-automatic-unsettle"),
        threadId,
        reason: "user",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("settle-automatic-active-2"),
        threadId,
        messageId: MessageId.make("settle-automatic-active-2"),
        text: "Active again",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* queueMessage("settle-automatic-user-queued", false);
      yield* holdQueueAfterRestart("settle-automatic-restart-2");
      const error = yield* orchestrator
        .dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle-automatic-settle-2"),
          threadId,
        })
        .pipe(Effect.flip);
      assert.equal(error._tag, "OrchestratorDispatchError");
    }),
  );

  it.effect("cancels queued work when a thread is archived", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-archive-queued-thread");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-archive-queued-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-archive-queued-project"),
        title: "Archive queued work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-archive-queued",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-archive-queued-active-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-archive-queued-active-message"),
        text: "Keep the provider occupied.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-archive-queued-next-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-archive-queued-next-message"),
        text: "Do not run this after archive.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
      });

      const beforeArchive = yield* orchestrator.getThreadProjection(threadId);
      const activeRun = beforeArchive.runs.find((run) => run.status === "starting");
      const queuedRun = beforeArchive.runs.find((run) => run.status === "queued");
      assert.isDefined(activeRun);
      assert.isDefined(queuedRun);

      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("runtime-layer-archive-queued-archive"),
        threadId,
      });

      const archived = yield* orchestrator.getThreadProjection(threadId);
      assert.isNotNull(archived.thread.archivedAt);
      assert.equal(archived.runs.find((run) => run.id === queuedRun.id)?.status, "cancelled");
      assert.equal(
        archived.attempts.find((attempt) => attempt.runId === queuedRun.id)?.status,
        "cancelled",
      );
      assert.equal(archived.nodes.find((node) => node.runId === queuedRun.id)?.status, "cancelled");
      assert.equal(yield* orchestrator.resumeQueuedRuns, 0);

      const promoteError = yield* orchestrator
        .dispatch({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make("runtime-layer-archive-queued-promote"),
          threadId,
          queuedRunId: queuedRun.id,
          targetRunId: activeRun.id,
        })
        .pipe(Effect.flip);
      assert.equal(promoteError._tag, "OrchestratorDispatchError");

      const afterPromotion = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(afterPromotion.runs.find((run) => run.id === queuedRun.id)?.status, "cancelled");
    }),
  );

  it.effect.each([false, true])(
    "promotes only one queued run after each terminal run (notification: %s)",
    (automatic) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`runtime-layer-serialized-queue-thread-${automatic}`);

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-serialized-queue-create-${automatic}`),
          threadId,
          projectId: ProjectId.make(`runtime-layer-serialized-queue-project-${automatic}`),
          title: "Serialized queue",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-serialized-queue-active-${automatic}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-serialized-queue-active-${automatic}`),
          text: "Active",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: automatic ? "agent" : "user",
          creationSource: automatic ? "provider" : "web",
          ...(automatic
            ? {
                notification: {
                  source: { kind: "monitor" as const },
                  outcome: "updated" as const,
                  summary: "Monitor updated",
                  detail: "Build is green",
                },
              }
            : {}),
          commandId: CommandId.make(`runtime-layer-serialized-queue-first-${automatic}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-serialized-queue-first-${automatic}`),
          text: "First queued",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-serialized-queue-second-${automatic}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-serialized-queue-second-${automatic}`),
          text: "Second queued",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
        });

        const before = yield* orchestrator.getThreadProjection(threadId);
        const activeRun = before.runs.find((run) => run.status === "starting");
        const queuedRuns = before.runs
          .filter((run) => run.status === "queued")
          .toSorted((left, right) => left.ordinal - right.ordinal);
        const firstQueuedRun = queuedRuns[0];
        const secondQueuedRun = queuedRuns[1];
        assert.isDefined(activeRun);
        assert.isDefined(firstQueuedRun);
        assert.isDefined(secondQueuedRun);
        assert.isFalse(
          before.turnItems.some(
            (item) =>
              item.type === "user_message" &&
              (item.messageId === firstQueuedRun.userMessageId ||
                item.messageId === secondQueuedRun.userMessageId),
          ),
          "queued messages must not exist as turn items before dispatch",
        );

        const promotedRunIds = yield* Queue.unbounded<RunId>();
        const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
        yield* eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.runForEach((stored) =>
            stored.event.type === "run.updated" && stored.event.payload.status === "starting"
              ? Queue.offer(promotedRunIds, stored.event.payload.id)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;

        const activeCompletedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`runtime-layer-serialized-queue-active-completed-${automatic}`),
              type: "run.updated",
              threadId,
              runId: activeRun.id,
              ...(activeRun.rootNodeId === null ? {} : { nodeId: activeRun.rootNodeId }),
              providerInstanceId: activeRun.providerInstanceId,
              occurredAt: activeCompletedAt,
              payload: {
                ...activeRun,
                status: "completed",
                completedAt: activeCompletedAt,
              },
            },
          ],
        });

        assert.equal(yield* Queue.take(promotedRunIds), firstQueuedRun.id);
        const afterFirstPromotion = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          afterFirstPromotion.runs.find((run) => run.id === firstQueuedRun.id)?.status,
          "starting",
        );
        assert.equal(
          afterFirstPromotion.runs.find((run) => run.id === secondQueuedRun.id)?.status,
          "queued",
        );
        const promotedMessageItem = afterFirstPromotion.turnItems.find(
          (item) =>
            item.runId === firstQueuedRun.id &&
            (item.type === "user_message" || item.type === "notification"),
        );
        assert.isDefined(promotedMessageItem);
        if (automatic) {
          assert.equal(promotedMessageItem.type, "notification");
          assert.equal(
            afterFirstPromotion.messages.find(
              (message) => message.id === firstQueuedRun.userMessageId,
            )?.text,
            "First queued",
          );
          assert.equal(
            afterFirstPromotion.messages.find(
              (message) => message.id === firstQueuedRun.userMessageId,
            )?.notification?.summary,
            "Monitor updated",
          );
          assert.isFalse(
            afterFirstPromotion.turnItems.some(
              (item) =>
                item.type === "user_message" && item.messageId === firstQueuedRun.userMessageId,
            ),
          );
        } else {
          assert.equal(promotedMessageItem.type, "user_message");
        }
        assert.isTrue(
          promotedMessageItem.startedAt !== null &&
            DateTime.toEpochMillis(promotedMessageItem.startedAt) >=
              DateTime.toEpochMillis(activeCompletedAt),
        );

        const promotedFirst = afterFirstPromotion.runs.find((run) => run.id === firstQueuedRun.id);
        assert.isDefined(promotedFirst);
        const firstCompletedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`runtime-layer-serialized-queue-first-completed-${automatic}`),
              type: "run.updated",
              threadId,
              runId: promotedFirst.id,
              ...(promotedFirst.rootNodeId === null ? {} : { nodeId: promotedFirst.rootNodeId }),
              providerInstanceId: promotedFirst.providerInstanceId,
              occurredAt: firstCompletedAt,
              payload: {
                ...promotedFirst,
                status: "completed",
                completedAt: firstCompletedAt,
              },
            },
          ],
        });

        assert.equal(yield* Queue.take(promotedRunIds), secondQueuedRun.id);
        const afterSecondPromotion = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          afterSecondPromotion.runs.find((run) => run.id === firstQueuedRun.id)?.status,
          "completed",
        );
        assert.equal(
          afterSecondPromotion.runs.find((run) => run.id === secondQueuedRun.id)?.status,
          "starting",
        );
      }),
  );

  it.effect("starts a wake's work clock from the run that ran before it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-wake-work-start-thread");
      const messageId = (key: string) => MessageId.make(`runtime-layer-wake-work-start-${key}`);

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-wake-work-start-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-wake-work-start-project"),
        title: "Wake work start",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      const dispatch = (key: string, wake: boolean) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: wake ? "agent" : "user",
          creationSource: wake ? "provider" : "web",
          ...(wake
            ? {
                notification: {
                  source: { kind: "background_task" as const },
                  outcome: "updated" as const,
                  summary: "Background activity updated",
                },
              }
            : {}),
          commandId: CommandId.make(`runtime-layer-wake-work-start-${key}`),
          threadId,
          messageId: messageId(key),
          text: key,
          attachments: [],
          modelSelection,
          dispatchMode:
            key === "prompt" ? { type: "start_immediately" } : { type: "queue_after_active" },
        });
      const runFor = (key: string) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) => {
          const run = runs.find((candidate) => candidate.userMessageId === messageId(key));
          assert.isDefined(run);
          return run;
        });
      yield* dispatch("prompt", false);
      // Wake notifications interleave with manually queued work by request time.
      // Give each a distinct instant so an exact clock tie cannot reorder this case.
      yield* dispatch("early-wake", true);
      yield* TestClock.adjust("1 second");
      yield* dispatch("queued", false);
      yield* TestClock.adjust("1 second");
      yield* dispatch("late-wake", true);
      // A queued wake has no clock yet: what runs before it is still unknown.
      assert.isUndefined((yield* runFor("early-wake")).workStartedAt);

      const startedRunIds = yield* Queue.unbounded<RunId>();
      const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
      yield* eventSink.stream({ threadId, afterSequence }).pipe(
        Stream.runForEach((stored) =>
          stored.event.type === "run.updated" && stored.event.payload.status === "starting"
            ? Queue.offer(startedRunIds, stored.event.payload.id)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;

      const now = yield* DateTime.now;
      // Runs start and settle the way the provider would report them.
      const settle = (key: string, startedAt: DateTime.Utc) =>
        Effect.gen(function* () {
          const run = yield* runFor(key);
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`runtime-layer-wake-work-start-${key}-completed`),
                type: "run.updated",
                threadId,
                runId: run.id,
                ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
                providerInstanceId: run.providerInstanceId,
                occurredAt: startedAt,
                payload: { ...run, status: "completed", startedAt, completedAt: startedAt },
              },
            ],
          });
        });
      const millis = (value: DateTime.Utc | undefined) =>
        value === undefined ? undefined : DateTime.toEpochMillis(value);

      yield* settle("prompt", now);
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("early-wake")).id);
      assert.equal(millis((yield* runFor("early-wake")).workStartedAt), millis(now));

      yield* settle("early-wake", DateTime.add(now, { seconds: 1 }));
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("queued")).id);
      assert.isUndefined((yield* runFor("queued")).workStartedAt);

      // The queued prompt starts long after it was requested; the wake after it
      // counts from that start, not from the request.
      const queuedStartedAt = DateTime.add(now, { minutes: 10 });
      yield* settle("queued", queuedStartedAt);
      assert.equal(yield* Queue.take(startedRunIds), (yield* runFor("late-wake")).id);
      assert.equal(millis((yield* runFor("late-wake")).workStartedAt), millis(queuedStartedAt));
    }),
  );

  it.effect.each(["usage_limit", "provider_error"] as const)(
    "handles a queued message after a %s failure",
    (failureClass) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`runtime-layer-failed-queue-${failureClass}`);

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          title: "Failed queue",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        for (const index of [0, 1]) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}:message:${index}`),
            threadId,
            messageId: MessageId.make(`${threadId}:message:${index}`),
            text: index === 0 ? "Active" : "Queued",
            attachments: [],
            modelSelection,
            dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
          });
        }

        const before = yield* orchestrator.getThreadProjection(threadId);
        const activeRun = before.runs.find((run) => run.status === "starting");
        const queuedRun = before.runs.find((run) => run.status === "queued");
        assert.isDefined(activeRun);
        assert.isDefined(queuedRun);
        assert.isNotNull(activeRun.rootNodeId);

        const promotedRunIds = yield* Queue.unbounded<RunId>();
        const heldRunIds = yield* Queue.unbounded<RunId>();
        const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
        yield* eventSink.stream({ threadId, afterSequence }).pipe(
          Stream.runForEach((stored) =>
            stored.event.type !== "run.updated"
              ? Effect.void
              : stored.event.payload.status === "starting"
                ? Queue.offer(promotedRunIds, stored.event.payload.id)
                : stored.event.payload.queueHeld === true
                  ? Queue.offer(heldRunIds, stored.event.payload.id)
                  : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;

        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`${threadId}:error`),
              type: "turn-item.updated",
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId,
              providerInstanceId: activeRun.providerInstanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(`${threadId}:error`),
                type: "error",
                threadId,
                runId: activeRun.id,
                nodeId: activeRun.rootNodeId,
                providerThreadId: activeRun.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: "Provider failure",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: failureClass,
                  message: "Provider failed.",
                  code: "provider_failed",
                  retryable: null,
                  ...(failureClass === "usage_limit"
                    ? { resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })) }
                    : {}),
                },
              },
            },
            {
              id: EventId.make(`${threadId}:failed`),
              type: "run.updated",
              threadId,
              runId: activeRun.id,
              nodeId: activeRun.rootNodeId,
              providerInstanceId: activeRun.providerInstanceId,
              occurredAt: now,
              payload: { ...activeRun, status: "failed", completedAt: now },
            },
          ],
        });

        if (failureClass === "provider_error") {
          assert.equal(yield* Queue.take(heldRunIds), queuedRun.id);
          const held = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(held.runs.find((run) => run.id === queuedRun.id)?.status, "queued");
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make(`${threadId}:resume`),
            threadId,
          });
          assert.equal(yield* Queue.take(promotedRunIds), queuedRun.id);
          return;
        }
        yield* orchestrator.resumeQueuedRuns;
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(after.runs.find((run) => run.id === queuedRun.id)?.status, "queued");
        assert.isFalse(after.turnItems.some((item) => item.runId === queuedRun.id));
        const shell = (yield* orchestrator.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        );
        assert.equal(shell?.latestRunId, activeRun.id);
        assert.equal(shell?.status, "failed");
        assert.equal(shell?.lastErrorClass, "usage_limit");
      }),
  );

  it.effect("rejects a late Stop without interrupting a newer run or holding its queue", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("runtime-layer-late-stop");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Late Stop",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      for (const [index, text] of ["A", "B", "C"].entries()) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:message:${index}`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:${index}`),
          text,
          attachments: [],
          modelSelection,
          dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
        });
      }
      const initial = yield* orchestrator.getThreadProjection(threadId);
      const [runA, runB, runC] = initial.runs;
      assert.isDefined(runA);
      assert.isDefined(runB);
      assert.isDefined(runC);
      const promotedRunIds = yield* Queue.unbounded<RunId>();
      const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
      yield* eventSink.stream({ threadId, afterSequence }).pipe(
        Stream.runForEach((stored) =>
          stored.event.type === "run.updated" && stored.event.payload.status === "starting"
            ? Queue.offer(promotedRunIds, stored.event.payload.id)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Effect.yieldNow;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:complete-a`),
            type: "run.updated",
            threadId,
            runId: runA.id,
            providerInstanceId: runA.providerInstanceId,
            occurredAt: now,
            payload: { ...runA, status: "completed", completedAt: now },
          },
        ],
      });
      assert.equal(yield* Queue.take(promotedRunIds), runB.id);
      const beforeStop = yield* orchestrator.getThreadProjection(threadId);
      const sequenceBeforeStop = yield* orchestrator.getThreadEventSequence(threadId);
      const error = yield* orchestrator
        .dispatch({
          type: "run.interrupt",
          commandId: CommandId.make(`${threadId}:late-stop-a`),
          threadId,
          runId: runA.id,
          holdQueue: true,
        })
        .pipe(Effect.flip);
      assert.equal(error._tag, "OrchestratorDispatchError");
      assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequenceBeforeStop);
      const afterStop = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(afterStop, beforeStop);
      assert.equal(afterStop.runs.find((run) => run.id === runB.id)?.status, "starting");
      assert.equal(afterStop.runs.find((run) => run.id === runC.id)?.status, "queued");
      assert.notEqual(afterStop.runs.find((run) => run.id === runC.id)?.queueHeld, true);
      const activeB = afterStop.runs.find((run) => run.id === runB.id)!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:complete-b`),
            type: "run.updated",
            threadId,
            runId: activeB.id,
            providerInstanceId: activeB.providerInstanceId,
            occurredAt: now,
            payload: { ...activeB, status: "completed", completedAt: now },
          },
        ],
      });
      assert.equal(yield* Queue.take(promotedRunIds), runC.id);
    }),
  );

  it.effect("keeps the queue after a user interrupts the active run", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-interrupted-queue");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Interrupted queue",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      for (const [index, text] of ["Active", "Queued"].entries()) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:message:${index}`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:${index}`),
          text,
          attachments: [],
          modelSelection,
          dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
        });
      }
      const before = yield* orchestrator.getThreadProjection(threadId);
      const activeRun = before.runs[0]!;
      const queuedRun = before.runs[1]!;
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`${threadId}:interrupt`),
        threadId,
        runId: activeRun.id,
        holdQueue: true,
      });

      yield* orchestrator.resumeQueuedRuns;
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(after.runs.find((run) => run.id === activeRun.id)?.status, "interrupted");
      assert.equal(after.runs.find((run) => run.id === queuedRun.id)?.status, "queued");
      assert.isTrue(after.runs.find((run) => run.id === queuedRun.id)?.queueHeld);
      assert.isFalse(after.turnItems.some((item) => item.runId === queuedRun.id));
    }),
  );

  it.effect("a restart during worktree setup holds the next scheduled message until Retry", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
      const threadId = ThreadId.make("restart-worktree");
      const scheduledTaskId = ScheduledTaskId.make("recurring");
      const projectId = ProjectId.make("restart-worktree-project");
      yield* seedProject({
        projectId,
        title: "Task project",
        workspaceRoot: process.cwd(),
        defaultModelSelection: modelSelection,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("first-slot"),
        threadId,
        projectId,
        title: "Scheduled work",
        createdBy: "user",
        creationSource: "web",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        threadId,
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("first-message"),
        messageId: MessageId.make("first-slot"),
        scheduledTaskId,
        text: "Run the checks",
        attachments: [],
        dispatchMode: {
          type: "defer_start",
          workspaceStrategy: { type: "worktree", baseRef: "main" },
        },
      });
      yield* recovery.recover;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("next-slot"),
        threadId,
        messageId: MessageId.make("next-slot"),
        scheduledTaskId,
        text: "Run the checks",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
        deliveryIntent: "auto",
      });
      const { thread, runs, visibleTurnItems } = yield* orchestrator.getThreadProjection(threadId);
      assert.isNull(thread.worktreePath);
      assert.isTrue(
        visibleTurnItems.some(
          ({ item }) => item.type === "run_interrupt_result" && item.runId === runs[0]?.id,
        ),
        "clients show Retry on this row",
      );
      assert.equal(runs[1]?.status, "queued");
      assert.isTrue(runs[1]?.queueHeld);
      assert.equal(runs[0]?.status, "interrupted");
      assert.equal(yield* orchestrator.resumeQueuedRuns, 0);
      const refused = yield* orchestrator
        .dispatch({
          type: "queue.resume",
          threadId,
          commandId: CommandId.make("resume-while-unbound"),
        })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");
      yield* orchestrator.dispatch({
        type: "prepared-run.retry",
        commandId: CommandId.make("retry-setup"),
        threadId,
        runId: runs[0]!.id,
      });
      const retried = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(retried.runs[0]?.status, "preparing");
      assert.include(retried.runs[1], { status: "queued", queueHeld: false });
    }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  const queueTestThread = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
        continueThreadsAfterServerUpdate: true,
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Dispatcher",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
      });
      const send = (key: string, creationSource: "server" | "web" = "web") =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource,
          commandId: CommandId.make(`${threadId}:message:${key}`),
          threadId,
          messageId: MessageId.make(`${threadId}:message:${key}`),
          text: key,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
      const runFor = (key: string) =>
        Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) => {
          const run = runs.find(
            (candidate) => candidate.userMessageId === MessageId.make(`${threadId}:message:${key}`),
          );
          assert.isDefined(run);
          return run;
        });
      const end = (key: string, status: "completed") =>
        Effect.gen(function* () {
          const run = yield* runFor(key);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                type: "run.updated",
                id: EventId.make(`${threadId}:completed:${key}`),
                threadId,
                runId: run.id,
                occurredAt: now,
                payload: { ...run, status, startedAt: now, completedAt: now },
              },
            ],
          });
        });
      return { send, runFor, end };
    });

  it.effect("a planned restart sends the first message once, up to three attempts", () =>
    Effect.gen(function* () {
      const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("restart-first-send");
      const thread = yield* queueTestThread(threadId);
      yield* thread.send("first", "server");
      const first = yield* thread.runFor("first");
      const restart = Effect.gen(function* () {
        yield* recovery.prepareForShutdown;
        yield* recovery.reconcile("shutdown");
        yield* TestClock.adjust("1 second");
        yield* recovery.recover;
      });
      const claim = outbox.claimNext({ workerId: "restart-worker", leaseDurationMs: 30_000 });
      for (let attempt = 0; attempt < 3; attempt++) {
        yield* restart;
        assert.deepEqual(yield* thread.runFor("first"), first);
        const start = Option.getOrThrow(yield* claim);
        assert.deepEqual(start.request, { type: "provider-turn.start", runId: first.id });
        // Another shutdown cuts the worker before it reaches the provider.
      }
      yield* restart;
      assert.include(yield* thread.runFor("first"), { status: "queued", queueHeld: true });
      assert.isTrue(Option.isNone(yield* claim));
    }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect.each([
    "crash",
    "crash-after-restart",
    "stale-quit",
    "disabled",
    "stop",
    "started",
    "follow-up",
  ] as const)("keeps an unsent user message held on restart after %s", (scenario) =>
    Effect.gen(function* () {
      const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make(`restart-hold-${scenario}`);
      const thread = yield* queueTestThread(threadId);
      if (scenario === "follow-up") {
        yield* thread.send("earlier");
        yield* thread.end("earlier", "completed");
      }
      yield* thread.send("prompt");
      const run = yield* thread.runFor("prompt");
      const now = yield* DateTime.now;
      if (scenario === "started" || scenario === "stop") {
        const event = {
          id: EventId.make(`${threadId}:cut`),
          threadId,
          runId: run.id,
          occurredAt: now,
        };
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            scenario === "started"
              ? {
                  ...event,
                  type: "run.updated",
                  payload: { ...run, status: "running", startedAt: now },
                }
              : {
                  ...event,
                  type: "turn-item.updated",
                  payload: {
                    id: TurnItemId.make(`${threadId}:stop`),
                    type: "run_interrupt_request",
                    threadId,
                    runId: run.id,
                    nodeId: run.rootNodeId,
                    providerThreadId: run.providerThreadId,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 2,
                    status: "completed",
                    title: "Interrupt requested",
                    message: "Stop",
                    startedAt: now,
                    completedAt: now,
                    updatedAt: now,
                  },
                },
          ],
        });
      }
      if (scenario === "crash-after-restart") {
        yield* recovery.prepareForShutdown;
        yield* recovery.reconcile("shutdown");
        yield* TestClock.adjust("1 second");
        yield* recovery.recover;
        const claimed = Option.getOrThrow(
          yield* outbox.claimNext({ workerId: "worker", leaseDurationMs: 30_000 }),
        );
        assert.equal(claimed.threadId, threadId);
        yield* TestClock.adjust("1 second");
      } else if (scenario !== "crash") {
        yield* recovery.prepareForShutdown;
        yield* recovery.reconcile("shutdown");
        if (scenario === "stale-quit") yield* TestClock.adjust("6 minutes");
      }
      if (scenario === "disabled") {
        yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
          projectSettingsOverrides: {
            [`${threadId}:project`]: { continueThreadsAfterServerUpdate: false },
          },
        });
      }
      yield* recovery.recover;
      assert.include(yield* thread.runFor("prompt"), { status: "queued", queueHeld: true });
      const resends = yield* outbox.listByCommandId(
        CommandId.make(`command:restart-resend:${run.id}`),
      );
      assert.deepEqual(
        resends.filter((effect) => effect.status === "pending"),
        [],
      );
    }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect.each([
    { workspace: "root", trigger: "startup", createdBy: "user" },
    { workspace: "root", trigger: "shutdown", createdBy: "user" },
    { workspace: "existing_worktree", trigger: "startup", createdBy: "user" },
    { workspace: "existing_worktree", trigger: "shutdown", createdBy: "user" },
    { workspace: "unbound_worktree", trigger: "startup", createdBy: "user" },
    { workspace: "root", trigger: "startup", createdBy: "agent" },
  ] as const)(
    "a $trigger during $workspace preparation keeps the first $createdBy message sendable",
    ({ workspace, trigger, createdBy }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const threadId = ThreadId.make(`restart-preparing-${workspace}-${trigger}`);
        const projectId = ProjectId.make(`${threadId}:project`);
        yield* seedProject({
          projectId,
          title: "Project",
          workspaceRoot: process.cwd(),
          defaultModelSelection: modelSelection,
          createdAt: DateTime.formatIso(yield* DateTime.now),
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId,
          title: "First message",
          createdBy,
          creationSource: createdBy === "agent" ? "mcp" : "web",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: workspace === "existing_worktree" ? process.cwd() : null,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make(`${threadId}:first`),
          createdBy,
          creationSource: createdBy === "agent" ? "mcp" : "web",
          messageId: MessageId.make(`${threadId}:first`),
          text: "Reply with ONE",
          attachments: [],
          dispatchMode: {
            type: "defer_start",
            workspaceStrategy:
              workspace === "root"
                ? { type: "root" }
                : { type: "existing_worktree", worktreePath: process.cwd() },
          },
        });
        const before = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(before.runs[0]?.status, "preparing");
        yield* recovery.reconcile(trigger);
        const after = yield* orchestrator.getThreadProjection(threadId);
        const run = after.runs[0]!;
        assert.include(run, { status: "queued", queueHeld: true });
        assert.equal(after.thread.worktreePath, workspace === "root" ? null : process.cwd());
        assert.equal(after.nodes.find((node) => node.id === run.rootNodeId)?.status, "pending");
        assert.isFalse(
          after.turnItems.some(
            (item) => item.type === "command_execution" && item.status === "running",
          ),
        );
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make(`${threadId}:send-now`),
          threadId,
        });
        const sent = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(sent.runs.length, 1);
        assert.include(sent.runs[0], { id: run.id, status: "starting" });
        assert.equal(sent.checkpointScopes[0]?.cwd, process.cwd());
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect.each([
    { trigger: "startup", started: true },
    { trigger: "shutdown", started: true },
    { trigger: "startup", started: false },
    { trigger: "shutdown", started: false },
  ] as const)(
    "preserves and holds queued messages across $trigger with started=$started until explicitly resumed",
    ({ trigger, started }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const threadId = ThreadId.make(`queue-hold-${trigger}-${started}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make(`${threadId}:project`),
          title: "Recover queue",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        for (const [index, text] of ["Active", "First queued", "Second queued"].entries()) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`${threadId}:message:${index}`),
            threadId,
            messageId: MessageId.make(`${threadId}:message:${index}`),
            text,
            attachments: [],
            modelSelection,
            dispatchMode: { type: index === 0 ? "start_immediately" : "queue_after_active" },
          });
        }
        const before = yield* orchestrator.getThreadProjection(threadId);
        const source = before.runs[0]!;
        if (started) {
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make(`${threadId}:started`),
                type: "run.updated",
                threadId,
                occurredAt: yield* DateTime.now,
                payload: { ...source, status: "running", startedAt: yield* DateTime.now },
              },
              {
                id: EventId.make(`${threadId}:accepted`),
                type: "provider-turn.updated",
                threadId,
                runId: source.id,
                occurredAt: yield* DateTime.now,
                payload: {
                  id: ProviderTurnId.make(`${threadId}:turn`),
                  providerThreadId: source.providerThreadId!,
                  nodeId: source.rootNodeId!,
                  runAttemptId: source.activeAttemptId,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: "running",
                  startedAt: yield* DateTime.now,
                  completedAt: null,
                },
              },
            ],
          });
        }
        const queued = before.runs.filter((run) => run.status === "queued");
        assert.equal(queued.length, 2);
        yield* recovery.reconcile(trigger);
        yield* recovery.reconcile("startup");
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        assert.isTrue((yield* maintenance.rebuild).valid);
        assert.equal(yield* orchestrator.resumeQueuedRuns, 0);
        const held = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          held.runs.map((run) => run.status),
          [started ? "cancelled" : "queued", "queued", "queued"],
        );
        if (!started) {
          assert.deepInclude(
            held.runs.find((run) => run.id === source.id),
            {
              status: "queued",
              queueHeld: true,
              queuePosition: 1,
            },
          );
        }
        if (!started) {
          const prompt = held.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === source.userMessageId,
          );
          assert.deepInclude(prompt, {
            inputIntent: "queued_turn",
            status: "pending",
            startedAt: null,
            completedAt: null,
          });
        }
        for (const [index, run] of queued.entries()) {
          assert.deepEqual(
            held.runs.find((row) => row.id === run.id),
            { ...run, queueHeld: true, ...(started ? {} : { queuePosition: index + 2 }) },
          );
          assert.deepEqual(
            held.messages.find((row) => row.id === run.userMessageId),
            before.messages.find((row) => row.id === run.userMessageId),
          );
          assert.equal(
            held.attempts.find((row) => row.id === run.activeAttemptId)?.status,
            "pending",
          );
          assert.equal(held.nodes.find((row) => row.id === run.rootNodeId)?.status, "pending");
        }
        const first = queued[0]!;
        const second = started ? queued[1]! : source;
        if (started) {
          yield* orchestrator.dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make(`${threadId}:edit`),
            threadId,
            runId: second.id,
            text: "Edited second message",
          });
          yield* orchestrator.dispatch({
            type: "queued-run.reorder",
            commandId: CommandId.make(`${threadId}:reorder`),
            threadId,
            runId: second.id,
            beforeRunId: first.id,
          });
        }
        assert.equal(yield* orchestrator.resumeQueuedRuns, 0);
        const resume = {
          type: "queue.resume" as const,
          commandId: CommandId.make(`${threadId}:resume`),
          threadId,
        };
        yield* orchestrator.dispatch(resume);
        yield* orchestrator.dispatch(resume);
        const resumed = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(resumed.runs.find((run) => run.id === second.id)?.status, "starting");
        assert.equal(resumed.runs.find((run) => run.id === first.id)?.status, "queued");
        assert.isFalse(resumed.runs.some((run) => run.status === "queued" && run.queueHeld));
        assert.equal(
          resumed.messages.find((row) => row.id === second.userMessageId)?.text,
          started ? "Edited second message" : "Active",
        );
        if (!started) {
          assert.equal(
            resumed.attempts.find((row) => row.id === source.activeAttemptId)?.status,
            "pending",
          );
          assert.equal(
            resumed.nodes.find((row) => row.id === source.rootNodeId)?.status,
            "pending",
          );
          // Recovery command identities include the restart timestamp.
          yield* TestClock.adjust("1 millis");
          yield* recovery.reconcile("startup");
          yield* orchestrator.dispatch({
            ...resume,
            commandId: CommandId.make(`${threadId}:resume-again`),
          });
          const starts = yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(
            CommandId.make(`command:system:start-queued:${source.id}`),
          );
          const pendingStarts = starts.filter((effect) => effect.status === "pending");
          assert.lengthOf(pendingStarts, 1);
          assert.deepEqual(pendingStarts[0]?.request, {
            type: "provider-turn.start",
            runId: source.id,
          });
        }
        const afterRetries = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          afterRetries.runs.length,
          3,
          "resume retries must not duplicate messages or runs",
        );
        assert.lengthOf(afterRetries.messages, before.messages.length);
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect.each(["active", "continued", "cancelled", "disabled", "unowned", "completed"] as const)(
    "adopts a workflow turn before restart resend only when its step is still live (%s)",
    (state) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const sql = yield* SqlClient.SqlClient;
        yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
          continueThreadsAfterServerUpdate: true,
          workflowsEnabled: state !== "disabled",
        });
        const threadId = ThreadId.make(`workflow-restart-${state}`);
        const messageId = MessageId.make(`workflow-prompt-${state}`);
        const origin = {
          environmentId: EnvironmentId.make("local"),
          runId: "run",
          workflow: "check",
          step: "inspect",
        };
        const original = state === "continued" || state === "unowned";
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: original ? "user" : "system",
          creationSource: original ? "web" : "server",
          commandId: CommandId.make(`${threadId}:create`),
          threadId,
          projectId: ProjectId.make("project"),
          title: "Check workspace",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          ...(original ? {} : { workflowRun: origin }),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "system",
          creationSource: "server",
          commandId: CommandId.make(messageId),
          threadId,
          messageId,
          text: "Check the project",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const before = yield* orchestrator.getThreadProjection(threadId);
        const run = before.runs[0]!;
        const shell = yield* orchestrator.getThreadShell(threadId);
        assert.deepEqual(shell?.workflowRun, original ? undefined : origin);
        assert.equal(shell?.lineage.workflowStep, original ? undefined : true);
        const at = DateTime.formatIso(yield* DateTime.now);
        if (state !== "unowned") {
          yield* sql`INSERT INTO workflow_runs
          (run_id,workflow,version,engine_tag,idempotency_key,title,status,started_at,updated_at,ended_at)
          VALUES ('run','check',1,'check@1','same','Check',${state === "cancelled" ? "cancelled" : "running"},${at},${at},${state === "cancelled" ? at : null})`;
          yield* sql`INSERT INTO workflow_steps(run_id,name,kind,status,started_at,message_id)
          VALUES ('run','inspect','agent',${state === "completed" ? "completed" : "running"},${at},${messageId})`;
        }
        const shouldResend = state === "active" || state === "continued";
        yield* recovery.reconcile("startup");
        const [adopted] = yield* sql<{ thread_id: string | null; turn_id: string | null }>`
        SELECT thread_id, turn_id FROM workflow_steps WHERE message_id = ${messageId}
      `;
        assert.equal(adopted?.thread_id ?? null, shouldResend ? threadId : null);
        assert.equal(adopted?.turn_id ?? null, shouldResend ? run.id : null);
        const starts = yield* outbox.listByCommandId(
          CommandId.make(`command:restart-resend:${run.id}`),
        );
        assert.equal(starts.filter((e) => e.status === "pending").length, shouldResend ? 1 : 0);
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(after.messages, 1);
        assert.lengthOf(after.runs, 1);
      }).pipe(Effect.provide(Layer.fresh(Layer.merge(TestLayer, SqlitePersistenceMemory)))),
  );

  it.effect.each(["startup", "shutdown"] as const)(
    "sends a delegated task's prompt again after a %s cut it before the provider accepted it",
    (trigger) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
          continueThreadsAfterServerUpdate: true,
        });
        const parentThreadId = ThreadId.make(`delegate-resend-${trigger}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${parentThreadId}:create`),
          threadId: parentThreadId,
          projectId: ProjectId.make(`${parentThreadId}:project`),
          title: "Delegating parent",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${parentThreadId}:message`),
          threadId: parentThreadId,
          messageId: MessageId.make(`${parentThreadId}:message`),
          text: "Delegate a review",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
        });
        const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make(`${parentThreadId}:delegate`),
          parentThreadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId!,
          task: "Review the diff",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const threadId = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!
          .childThreadId!;
        const before = yield* orchestrator.getThreadProjection(threadId);
        const run = before.runs[0]!;
        const attempt = before.attempts.find((row) => row.id === run.activeAttemptId)!;
        const rootNode = before.nodes.find((row) => row.id === run.rootNodeId)!;
        // What a provider turn start commits before the provider accepts the prompt.
        const startedAt = yield* DateTime.now;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make(`${threadId}:running:run`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: startedAt,
              payload: { ...run, status: "running", startedAt },
            },
            {
              id: EventId.make(`${threadId}:running:attempt`),
              type: "run-attempt.updated",
              threadId,
              runId: run.id,
              nodeId: rootNode.id,
              occurredAt: startedAt,
              payload: { ...attempt, status: "running", startedAt },
            },
            {
              id: EventId.make(`${threadId}:running:node`),
              type: "node.updated",
              threadId,
              runId: run.id,
              nodeId: rootNode.id,
              occurredAt: startedAt,
              payload: { ...rootNode, status: "running", startedAt },
            },
          ],
        });
        const expectResent = Effect.gen(function* () {
          const child = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            child.runs.map((row) => [row.id, row.status, row.startedAt]),
            [[run.id, "starting", null]],
          );
          assert.deepEqual(child.messages, before.messages);
          const starts = yield* outbox.listByCommandId(
            CommandId.make(`command:restart-resend:${run.id}`),
          );
          assert.deepEqual(
            starts.filter((effect) => effect.status === "pending").map((effect) => effect.request),
            [
              {
                type: "provider-turn.start",
                runId: run.id,
                delegate: { parentThreadId, instanceId: run.providerInstanceId },
              },
            ],
          );
        });
        yield* recovery.reconcile(trigger);
        yield* expectResent;
        // The server stops again before the worker sent the prompt.
        yield* TestClock.adjust("1 second");
        yield* recovery.reconcile("startup");
        yield* orchestrator.recoverDelegatedTask(threadId, run.id);
        yield* expectResent;
        assert.deepInclude((yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0], {
          status: "running",
          result: null,
        });
      }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );

  it.effect("edits and removes queued runs", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-queued-edit-thread");

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-edit-create"),
        threadId,
        projectId: ProjectId.make("runtime-layer-queued-edit-project"),
        title: "Edit queued work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: "/tmp/runtime-layer-queued-edit",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-edit-active-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-queued-edit-active-message"),
        text: "Keep the provider occupied.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-queued-edit-queued-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-queued-edit-queued-message"),
        text: "Original queued text.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "queue_after_active" },
      });

      const before = yield* orchestrator.getThreadProjection(threadId);
      const queuedRun = before.runs.find((run) => run.status === "queued");
      assert.isDefined(queuedRun);

      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("runtime-layer-queued-edit-edit"),
        threadId,
        runId: queuedRun.id,
        text: "Updated queued text.",
      });

      const afterEdit = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        afterEdit.messages.find((message) => message.id === queuedRun.userMessageId)?.text,
        "Updated queued text.",
      );
      const editedItem = afterEdit.turnItems.find(
        (item) => item.type === "user_message" && item.messageId === queuedRun.userMessageId,
      );
      assert.isUndefined(editedItem, "editing queue state must not create a timeline turn item");

      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("runtime-layer-queued-edit-attachments"),
        threadId,
        runId: queuedRun.id,
        text: "Updated queued text with an attachment.",
        attachments: [
          {
            type: "image",
            id: "runtime-layer-queued-edit-attachment",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 128,
          },
        ],
      });
      const afterAttachmentEdit = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        afterAttachmentEdit.messages
          .find((message) => message.id === queuedRun.userMessageId)
          ?.attachments.map((attachment) => attachment.id),
        ["runtime-layer-queued-edit-attachment"],
      );

      yield* orchestrator.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make("runtime-layer-queued-edit-text-only"),
        threadId,
        runId: queuedRun.id,
        text: "Text-only edit keeps attachments.",
      });
      const afterTextOnlyEdit = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        afterTextOnlyEdit.messages
          .find((message) => message.id === queuedRun.userMessageId)
          ?.attachments.map((attachment) => attachment.id),
        ["runtime-layer-queued-edit-attachment"],
        "an edit without attachments must leave the stored attachments untouched",
      );

      const emptyEditError = yield* orchestrator
        .dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make("runtime-layer-queued-edit-empty"),
          threadId,
          runId: queuedRun.id,
          text: "   ",
        })
        .pipe(Effect.flip);
      assert.equal(emptyEditError._tag, "OrchestratorCommandRejectedError");

      yield* orchestrator.dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make("runtime-layer-queued-edit-cancel"),
        threadId,
        runId: queuedRun.id,
      });

      const afterCancel = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(afterCancel.runs.find((run) => run.id === queuedRun.id)?.status, "cancelled");
      assert.equal(
        afterCancel.attempts.find((attempt) => attempt.runId === queuedRun.id)?.status,
        "cancelled",
      );
      assert.equal(
        afterCancel.nodes.find((node) => node.runId === queuedRun.id)?.status,
        "cancelled",
      );
      assert.isFalse(
        afterCancel.visibleTurnItems.some(
          (row) => row.item.type === "user_message" && row.item.runId === queuedRun.id,
        ),
        "removed queued message must not surface as a transcript row",
      );
      assert.equal(yield* orchestrator.resumeQueuedRuns, 0);

      const cancelAgainError = yield* orchestrator
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make("runtime-layer-queued-edit-cancel-again"),
          threadId,
          runId: queuedRun.id,
        })
        .pipe(Effect.flip);
      assert.equal(cancelAgainError._tag, "OrchestratorDispatchError");
    }).pipe(Effect.provide(Layer.fresh(TestLayer))),
  );
});

it.layer(SharedApplicationDataPlaneTestLayer)("pending provider interruption", (it) => {
  it.effect("interrupts a pending provider start without launching provider work", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const projectId = ProjectId.make("runtime-layer-pending-interrupt-project");
      const threadId = ThreadId.make("runtime-layer-pending-interrupt-thread");

      yield* projects.create({
        commandId: CommandId.make("runtime-layer-pending-interrupt-project-create"),
        projectId,
        title: "Pending interrupt project",
        workspaceRoot: "/tmp/runtime-layer-pending-interrupt-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-pending-interrupt-create"),
        threadId,
        projectId,
        title: "Pending interrupt",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-pending-interrupt-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-pending-interrupt-message"),
        text: "Do not reach the provider.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });

      const starting = yield* orchestrator.getThreadProjection(threadId);
      const run = starting.runs[0];
      assert.isDefined(run);
      assert.equal(run.status, "starting");

      const interrupt = yield* threadManagement.interruptThread({
        projectId,
        commandId: CommandId.make("runtime-layer-pending-interrupt-command"),
        threadId,
        runId: run.id,
        reason: "Cancelled before provider start",
      });
      assert.equal(interrupt.type, "interrupt_requested");

      const interrupted = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(interrupted.runs[0]?.status, "interrupted");
      assert.equal(interrupted.attempts[0]?.status, "interrupted");
      assert.equal(
        interrupted.nodes.find((node) => node.kind === "root_turn")?.status,
        "interrupted",
      );
      assert.deepEqual(
        interrupted.turnItems.filter((item) => item.runId === run.id).map((item) => item.type),
        ["user_message", "run_interrupt_request", "run_interrupt_result"],
      );
      assert.deepEqual(interrupted.providerTurns, []);
      assert.isFalse(yield* effectWorker.runOnce);
    }),
  );
});

it.layer(SharedApplicationDataPlaneTestLayer)("snooze projection", (it) => {
  it.effect("carries snooze state through the V2 shell projection", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("runtime-layer-snoozed-project");
      const threadId = ThreadId.make("runtime-layer-snoozed-thread");
      const snoozedUntil = "2099-07-25T09:00:00.000Z";

      yield* projects.create({
        commandId: CommandId.make("runtime-layer-snoozed-project-create"),
        projectId,
        title: "Snoozed shell projection",
        workspaceRoot: "/tmp/runtime-layer-snoozed-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-snoozed-thread-create"),
        threadId,
        projectId,
        title: "Snoozed thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make("runtime-layer-snoozed-thread-snooze"),
        threadId,
        snoozedUntil,
      });

      const firstProjection = yield* orchestrator.getThreadProjection(threadId);
      const firstSnoozedAt = firstProjection.thread.snoozedAt;
      const firstUpdatedAt = firstProjection.thread.updatedAt;
      assert.isNotNull(firstSnoozedAt);

      yield* orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make("runtime-layer-snoozed-thread-snooze-again"),
        threadId,
        snoozedUntil,
      });

      const shell = yield* orchestrator.getShellSnapshot();
      const thread = shell.threads.find((candidate) => candidate.id === threadId);
      assert.isDefined(thread);
      assert.equal(DateTime.formatIso(thread.snoozedUntil!), snoozedUntil);
      assert.deepEqual(thread.snoozedAt, firstSnoozedAt);
      assert.deepEqual(thread.updatedAt, firstUpdatedAt);

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-snoozed-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-snoozed-message"),
        text: "Wake this thread.",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
      });

      const awakened = yield* orchestrator.getThreadProjection(threadId);
      assert.isNull(awakened.thread.snoozedUntil);
      assert.isNull(awakened.thread.snoozedAt);
    }),
  );
});

it.layer(SharedApplicationDataPlaneTestLayer)("visited projection", (it) => {
  it.effect("carries the visited watermark through the V2 shell projection", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("runtime-layer-visited-project");
      const threadId = ThreadId.make("runtime-layer-visited-thread");
      const visitedAt = "2026-07-24T01:00:00.000Z";

      yield* projects.create({
        commandId: CommandId.make("runtime-layer-visited-project-create"),
        projectId,
        title: "Visited shell projection",
        workspaceRoot: "/tmp/runtime-layer-visited-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-visited-thread-create"),
        threadId,
        projectId,
        title: "Visited thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const created = yield* orchestrator.getThreadProjection(threadId);
      assert.isNull(created.thread.lastVisitedAt);
      const createdUpdatedAt = created.thread.updatedAt;

      yield* TestClock.adjust("1 second");
      yield* orchestrator.dispatch({
        type: "thread.visit",
        commandId: CommandId.make("runtime-layer-visited-thread-visit"),
        threadId,
        visitedAt,
      });
      const visited = yield* orchestrator.getThreadProjection(threadId);
      assert.isNotNull(visited.thread.lastVisitedAt);
      assert.equal(DateTime.formatIso(visited.thread.lastVisitedAt!), visitedAt);
      // Visiting records read state, not activity: updatedAt must not move.
      assert.deepEqual(visited.thread.updatedAt, createdUpdatedAt);

      // Monotonic: an older watermark (a replay or a stale device) cannot
      // rewind the marker.
      yield* orchestrator.dispatch({
        type: "thread.visit",
        commandId: CommandId.make("runtime-layer-visited-thread-visit-stale"),
        threadId,
        visitedAt: "2026-07-24T00:30:00.000Z",
      });
      const afterStaleVisit = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(DateTime.formatIso(afterStaleVisit.thread.lastVisitedAt!), visitedAt);

      const shell = yield* orchestrator.getShellSnapshot();
      const thread = shell.threads.find((candidate) => candidate.id === threadId);
      assert.isDefined(thread);
      assert.equal(DateTime.formatIso(thread!.lastVisitedAt!), visitedAt);
      assert.deepEqual(thread!.updatedAt, createdUpdatedAt);

      // No completed run yet → nothing to mark unread against.
      const markUnread = yield* orchestrator
        .dispatch({
          type: "thread.mark-unread",
          commandId: CommandId.make("runtime-layer-visited-thread-mark-unread"),
          threadId,
        })
        .pipe(Effect.flip);
      assert.instanceOf(markUnread, Orchestrator.OrchestratorDispatchError);

      // A read receipt must not decode any transcript, including inherited or
      // unreadable historical rows. It only advances the thread's watermark.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (
        'item:visited:unreadable-history', ${threadId}, 1, 'dynamic_tool', 'completed',
        ${visitedAt}, '{broken'
      )`;
      const nextVisitedAt = "2026-07-24T02:00:00.000Z";
      yield* orchestrator.dispatch({
        type: "thread.visit",
        commandId: CommandId.make("runtime-layer-visited-without-history"),
        threadId,
        visitedAt: nextVisitedAt,
      });
      const [watermark] = yield* sql<{ readonly visited_at: string; readonly updated_at: string }>`
        SELECT json_extract(payload_json, '$.lastVisitedAt') AS visited_at, updated_at
        FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
      `;
      assert.equal(watermark!.visited_at, nextVisitedAt);
      assert.equal(watermark!.updated_at, DateTime.formatIso(createdUpdatedAt));
      const invalidVisit = yield* orchestrator
        .dispatch({
          type: "thread.visit",
          commandId: CommandId.make("runtime-layer-visited-invalid-timestamp"),
          threadId,
          visitedAt: "invalid-timestamp",
        })
        .pipe(Effect.flip);
      assert.instanceOf(invalidVisit, Orchestrator.OrchestratorDispatchError);
    }),
  );

  it.effect("marks unread before the user's last turn when an automatic compaction followed", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-layer-mark-unread-compacted");
      const turnCompletedAt = DateTime.makeUnsafe("2026-07-24T10:00:00.000Z");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`${threadId}:create`),
        threadId,
        projectId: ProjectId.make(`${threadId}:project`),
        title: "Compacted thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const runs = [
        { text: "Continue", at: turnCompletedAt },
        {
          text: "/compact",
          idleCompaction: "beforeCacheExpires" as const,
          at: DateTime.makeUnsafe("2026-07-24T11:00:00.000Z"),
        },
      ];
      yield* (yield* EventSink.EventSinkV2).write({
        commandId: CommandId.make(`${threadId}:seed`),
        events: runs.flatMap(({ at, ...message }, index) => {
          const runId = RunId.make(`${threadId}:run-${index}`);
          const messageId = MessageId.make(`${threadId}:message-${index}`);
          return [
            {
              id: EventId.make(`${messageId}:event`),
              type: "message.updated" as const,
              threadId,
              occurredAt: at,
              payload: {
                ...message,
                id: messageId,
                threadId,
                runId,
                nodeId: null,
                role: "user" as const,
                attachments: [],
                streaming: false,
                createdBy: "user" as const,
                creationSource: "web" as const,
                createdAt: at,
                updatedAt: at,
              },
            },
            {
              id: EventId.make(`${runId}:event`),
              type: "run.created" as const,
              threadId,
              runId,
              providerInstanceId: modelSelection.instanceId,
              occurredAt: at,
              payload: {
                id: runId,
                threadId,
                ordinal: index + 1,
                providerInstanceId: modelSelection.instanceId,
                modelSelection,
                providerThreadId: null,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: null,
                status: "completed" as const,
                queuePosition: null,
                requestedAt: at,
                startedAt: at,
                completedAt: at,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          ];
        }),
      });

      yield* orchestrator.dispatch({
        type: "thread.mark-unread",
        commandId: CommandId.make(`${threadId}:mark-unread`),
        threadId,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(
        projection.thread.lastVisitedAt,
        DateTime.subtract(turnCompletedAt, { milliseconds: 1 }),
      );
      const shell = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(shell!.latestRunCompletedAt, turnCompletedAt);
      assert.deepEqual(shell!.lastVisitedAt, projection.thread.lastVisitedAt);

      yield* orchestrator.dispatch({
        type: "thread.visit",
        commandId: CommandId.make(`${threadId}:visit`),
        threadId,
        visitedAt: DateTime.formatIso(turnCompletedAt),
      });
      const revisited = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(revisited!.lastVisitedAt, turnCompletedAt);
    }),
  );
});

it.layer(Layer.fresh(SharedApplicationDataPlaneTestLayer))("thread opens", (it) => {
  it.effect(
    "counts opens on the server clock, merges quick reopens, and keeps picked queries",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectId = ProjectId.make("runtime-layer-opened-project");
        const threadId = ThreadId.make("runtime-layer-opened-thread");
        yield* (yield* ProjectService.ProjectService).create({
          commandId: CommandId.make("runtime-layer-opened-project-create"),
          projectId,
          title: "Opened project",
          workspaceRoot: "/tmp/runtime-layer-opened-project",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("runtime-layer-opened-thread-create"),
          threadId,
          projectId,
          title: "Opened thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        let visits = 0;
        const visit = (input: { readonly opened?: boolean; readonly searchQuery?: string }) =>
          orchestrator.dispatch({
            type: "thread.visit",
            commandId: CommandId.make(`runtime-layer-opened-visit-${++visits}`),
            threadId,
            // A client clock far in the past must not move the open time.
            visitedAt: "2000-01-01T00:00:00.000Z",
            ...input,
          });
        const opens = Effect.map(
          orchestrator.getShellSnapshot(),
          (shell) => shell.threads.find((thread) => thread.id === threadId)?.opens ?? null,
        );
        assert.isNull(yield* opens);
        const start = DateTime.toEpochMillis(yield* DateTime.now);

        yield* visit({ opened: true, searchQuery: "  Upl " });
        assert.deepEqual(yield* opens, {
          openedAt: start,
          score: 1,
          picks: [{ query: "upl", at: start }],
        });

        yield* TestClock.adjust("1 minute");
        yield* visit({ opened: true, searchQuery: "Uploadthing docs" });
        assert.deepEqual(yield* opens, {
          openedAt: start,
          score: 1,
          picks: [
            { query: "uploadthing docs", at: start + 60_000 },
            { query: "upl", at: start },
          ],
        });

        yield* TestClock.adjust("14 days");
        yield* visit({});
        yield* visit({ opened: true });
        const later = yield* opens;
        assert.closeTo(later!.score, 1 + 2 ** (-(14 * 24 * 60 + 1) / (14 * 24 * 60)), 1e-9);
        assert.equal(later!.openedAt, DateTime.toEpochMillis(yield* DateTime.now));
        // Opening without a query keeps each pick and its time.
        assert.deepEqual(later!.picks, [
          { query: "uploadthing docs", at: start + 60_000 },
          { query: "upl", at: start },
        ]);
      }),
  );
});

it.layer(SharedApplicationDataPlaneTestLayer)("shared application data plane", (it) => {
  it.effect("orders retained project transactions and V2 thread transactions in one source", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("runtime-layer-shared-project");
      const threadId = ThreadId.make("runtime-layer-shared-thread");
      const projectInput = {
        commandId: CommandId.make("runtime-layer-shared-project-create"),
        projectId,
        title: "Shared application source",
        workspaceRoot: "/tmp/runtime-layer-shared-project",
      };

      const created = yield* projects.create(projectInput);
      const retried = yield* projects.create(projectInput);
      assert.deepEqual(retried, created);

      const delivered = yield* Queue.unbounded<ApplicationStoredEvent>();
      yield* applicationEvents.streamApplicationEvents().pipe(
        Stream.take(2),
        Stream.runForEach((event) => Queue.offer(delivered, event)),
        Effect.forkScoped,
      );

      const projectEvent = yield* Queue.take(delivered);
      assert.isTrue("aggregateKind" in projectEvent && projectEvent.aggregateId === projectId);

      const threadResult = yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-shared-thread-create"),
        threadId,
        projectId,
        title: "Shared thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const threadEvent = yield* Queue.take(delivered);

      assert.equal(threadEvent.sequence, threadResult.sequence);
      assert.isAbove(threadEvent.sequence, projectEvent.sequence);
      assert.isTrue("aggregateKind" in projectEvent);
      assert.isTrue("event" in threadEvent);
      assert.equal((yield* projects.getById(projectId))._tag, "Some");

      const retainedReceipts = yield* sql<{
        readonly aggregate_kind: string;
        readonly aggregate_id: string;
      }>`
        SELECT aggregate_kind, aggregate_id
        FROM orchestration_command_receipts
        ORDER BY result_sequence ASC
      `;
      assert.deepEqual(retainedReceipts, [
        { aggregate_kind: "project", aggregate_id: projectId },
        { aggregate_kind: "thread", aggregate_id: threadId },
      ]);

      const retiredWrites = yield* sql<{ readonly count: number }>`
        SELECT
          (SELECT COUNT(*) FROM orchestration_v2_events) +
          (SELECT COUNT(*) FROM orchestration_v2_command_receipts) AS count
      `;
      assert.equal(retiredWrites[0]?.count, 0);
    }),
  );
});

it.layer(TestLayer)("usage-limit recovery", (it) => {
  it.effect.each(["interrupted", "usage_limit"] as const)(
    "manually resumes an %s run ahead of its queued message only once",
    (reason) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const events = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`manual-resume:${reason}`);
        const projectId = ProjectId.make(`manual-resume:project:${reason}`);
        const now = yield* DateTime.now;
        const createdAt = DateTime.formatIso(now);
        yield* seedProject({
          projectId,
          title: "Resume project",
          workspaceRoot: process.cwd(),
          defaultModelSelection: modelSelection,
          createdAt,
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`manual-resume:create:${reason}`),
          threadId,
          projectId,
          title: "Interrupted thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`manual-resume:start:${reason}`),
          threadId,
          messageId: MessageId.make(`manual-resume:start:${reason}`),
          text: "Start work.",
          attachments: [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`manual-resume:queue:${reason}`),
          threadId,
          messageId: MessageId.make(`manual-resume:queue:${reason}`),
          text: "Follow up.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const [source, queued] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
          OrchestrationV2Run,
          OrchestrationV2Run,
        ];
        // A user stop holds the queue as the run ends (thread.turn.interrupt with
        // holdQueue). Without the hold, the terminal-run worker may start the
        // queued run before the resume below, depending on fiber scheduling.
        yield* events.write({
          events: [
            {
              id: EventId.make(`manual-resume:hold:${reason}`),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: { ...queued, queueHeld: true },
            },
            {
              id: EventId.make(`manual-resume:stop:${reason}`),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: {
                ...source,
                status: reason === "interrupted" ? "interrupted" : "failed",
                completedAt: now,
              },
            },
          ],
        });
        let scheduledResume: ReturnType<typeof limitRecoveryCommand> = null;
        if (reason === "usage_limit") {
          const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
          yield* events.write({
            events: [
              {
                id: EventId.make(`manual-resume:error:${reason}`),
                type: "turn-item.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make(`manual-resume:error:${reason}`),
                  type: "error",
                  threadId,
                  runId: source.id,
                  nodeId: source.rootNodeId,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 2,
                  status: "failed",
                  title: "Usage limit reached",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  failure: {
                    class: "usage_limit",
                    message: "Plan limit reached.",
                    code: "usageLimitExceeded",
                    retryable: null,
                    resetAt,
                  },
                },
              },
            ],
          });
          const shell = (yield* orchestrator.getShellSnapshot()).threads.find(
            (thread) => thread.id === threadId,
          )!;
          yield* orchestrator.dispatch(
            limitRecoveryCommand(shell, true, DateTime.toEpochMillis(now))!,
          );
          const armed = (yield* orchestrator.getShellSnapshot()).threads.find(
            (thread) => thread.id === threadId,
          )!;
          scheduledResume = limitRecoveryCommand(armed, true, Date.parse(resetAt));
          assert.isNotNull(scheduledResume);
        }
        const resume = (suffix: string) => ({
          type: "message.dispatch" as const,
          commandId: CommandId.make(`manual-resume:${suffix}:${reason}`),
          threadId,
          messageId: MessageId.make(`manual-resume:${suffix}:${reason}`),
          manualContinuationOfRunId: source.id,
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" as const },
          createdBy: "user" as const,
          creationSource: "web" as const,
        });
        yield* orchestrator.dispatch(resume("first"));
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(after.runs, 3);
        assert.equal(after.runs[1]?.status, "queued");
        assert.equal(after.runs[2]?.status, "starting");
        assert.equal(
          (yield* orchestrator.dispatch(resume("second")).pipe(Effect.exit))._tag,
          "Failure",
        );
        if (scheduledResume !== null) {
          yield* TestClock.adjust("1 minute");
          yield* orchestrator.dispatch(scheduledResume);
        }
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 3);
      }),
  );

  it.effect.each([
    "resume",
    "resume-started",
    "resume-untagged",
    "queued-resume",
    "cancel",
    "rearm",
    "snooze-race",
    "new-message",
    "archive",
    "settle",
    "replacement",
    "provider-change",
    "manual-snooze",
    "manual-snooze-after-recovery",
    "invalid-snooze",
    "snooze-only",
    "snooze-resume",
    "cancel-resume-keep-snooze",
    "wake-preserve-resume",
    "independent-patches",
    "expired-snooze",
    "wake",
  ] as const)("guards a scheduled usage-limit continuation against %s", (scenario) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const events = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make(`recovery:${scenario}`);
      const projectId = ProjectId.make(`recovery:project:${scenario}`);
      yield* seedProject({
        projectId,
        title: "Recovery project",
        workspaceRoot: process.cwd(),
        defaultModelSelection: modelSelection,
        createdAt: DateTime.formatIso(yield* DateTime.now),
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`recovery:create:${scenario}`),
        threadId,
        projectId,
        title: "Limited thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`recovery:message:${scenario}`),
        threadId,
        messageId: MessageId.make(`recovery:message:${scenario}`),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      if (scenario === "queued-resume") {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`recovery:queued:${scenario}`),
          threadId,
          messageId: MessageId.make(`recovery:queued:${scenario}`),
          text: "Run after recovery.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      }
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const run = projection.runs[0]!;
      const now = yield* DateTime.now;
      const resetAt =
        scenario === "invalid-snooze"
          ? "not-a-date"
          : DateTime.formatIso(DateTime.add(now, { minutes: 1 })).replace(
              "Z",
              scenario === "wake" ? "+00:00" : "Z",
            );
      yield* events.write({
        commandId: CommandId.make(`recovery:failure:${scenario}`),
        events: [
          {
            id: EventId.make(`recovery:run:${scenario}`),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "failed", completedAt: now },
          },
          {
            id: EventId.make(`recovery:error:${scenario}`),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(`recovery:error:${scenario}`),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit reached",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: "usageLimitExceeded",
                retryable: null,
                resetAt,
              },
            },
          },
        ],
      });
      if (scenario === "queued-resume") {
        const queuedRun = projection.runs[1]!;
        yield* events.write({
          events: [
            {
              id: EventId.make("recovery:held:queued-resume"),
              type: "run.updated",
              threadId,
              runId: queuedRun.id,
              occurredAt: now,
              payload: { ...queuedRun, queueHeld: true },
            },
          ],
        });
        const resumeHeldQueue = yield* orchestrator
          .dispatch({
            type: "queue.resume",
            commandId: CommandId.make("recovery:resume-held:queued-resume"),
            threadId,
          })
          .pipe(Effect.exit);
        assert.equal(resumeHeldQueue._tag, "Failure");
        assert.isTrue((yield* orchestrator.getThreadProjection(threadId)).runs[1]?.queueHeld);
      }
      const shell = (yield* orchestrator.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      )!;
      assert.isNull(limitRecoveryCommand(shell, false, DateTime.toEpochMillis(now)));
      if (scenario === "invalid-snooze") {
        const result = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("recovery:invalid-snooze"),
            threadId,
            limitRecovery: { runId: run.id, resetAt, snooze: true },
          })
          .pipe(Effect.exit);
        assert.equal(result._tag, "Failure");
        const current = yield* orchestrator.getThreadProjection(threadId);
        assert.isNull(current.thread.limitRecovery ?? null);
        assert.isNull(current.thread.snoozedUntil);
        return;
      }
      const snooze = [
        "snooze-only",
        "manual-snooze-after-recovery",
        "snooze-resume",
        "wake",
        "cancel-resume-keep-snooze",
        "wake-preserve-resume",
      ].includes(scenario);
      const autoResume = scenario !== "snooze-only" && scenario !== "wake";
      const arm = limitRecoveryCommand(shell, autoResume, DateTime.toEpochMillis(now), snooze);
      assert.isNotNull(arm);
      yield* orchestrator.dispatch(arm!);
      let armedShell = (yield* orchestrator.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      )!;
      assert.deepEqual(armedShell.limitRecovery, {
        runId: run.id,
        resetAt,
        autoResume,
        snooze,
        requestId: arm!.commandId,
      });
      if (snooze)
        assert.equal(DateTime.toEpochMillis(armedShell.snoozedUntil!), Date.parse(resetAt));
      if (scenario === "cancel-resume-keep-snooze" || scenario === "wake-preserve-resume") {
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:independent-choice:${scenario}`),
          threadId,
          limitRecovery: {
            runId: run.id,
            resetAt,
            autoResume: scenario === "wake-preserve-resume",
            snooze: scenario === "cancel-resume-keep-snooze",
          },
        });
        armedShell = (yield* orchestrator.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        if (scenario === "cancel-resume-keep-snooze") {
          assert.equal(DateTime.toEpochMillis(armedShell.snoozedUntil!), Date.parse(resetAt));
          // Failed runtime timestamps advance with metadata. Acknowledging the
          // same failed run must not turn cancellation into an early wake.
          assert.equal(
            DateTime.toEpochMillis(armedShell.snoozedAt!),
            DateTime.toEpochMillis(armedShell.updatedAt),
          );
          assert.isFalse(armedShell.limitRecovery!.autoResume);
        } else {
          assert.isNull(armedShell.snoozedUntil);
          assert.isNull(armedShell.snoozedAt);
          assert.isTrue(armedShell.limitRecovery!.autoResume);
        }
      }
      if (scenario === "independent-patches") {
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:patch-snooze"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, snooze: true },
        });
        let current = yield* orchestrator.getThreadProjection(threadId);
        assert.isTrue(current.thread.limitRecovery!.autoResume);
        assert.isTrue(current.thread.limitRecovery!.snooze);
        // This is also the payload an older auto-resume-only client sends.
        yield* TestClock.adjust("10 seconds");
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:patch-cancel-resume"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false },
        });
        current = yield* orchestrator.getThreadProjection(threadId);
        assert.isFalse(current.thread.limitRecovery!.autoResume);
        assert.isTrue(current.thread.limitRecovery!.snooze);
        assert.equal(DateTime.toEpochMillis(current.thread.snoozedUntil!), Date.parse(resetAt));
        assert.equal(
          DateTime.toEpochMillis(current.thread.snoozedAt!),
          DateTime.toEpochMillis(current.thread.updatedAt),
        );
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("recovery:patch-resume"),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        });
        armedShell = (yield* orchestrator.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        assert.isTrue(armedShell.limitRecovery!.autoResume);
        assert.isTrue(armedShell.limitRecovery!.snooze);
      }
      if (scenario === "manual-snooze" || scenario === "manual-snooze-after-recovery") {
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make(`recovery:manual-snooze:${scenario}`),
          threadId,
          snoozedUntil: resetAt,
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:manual-cancel:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false, snooze: false },
        });
        assert.equal(
          DateTime.toEpochMillis(
            (yield* orchestrator.getThreadProjection(threadId)).thread.snoozedUntil!,
          ),
          Date.parse(resetAt),
        );
        yield* orchestrator.dispatch({
          type: "thread.unsnooze",
          commandId: CommandId.make(`recovery:manual-wake:${scenario}`),
          threadId,
          reason: "user",
        });
        assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.snoozedUntil);
      }
      if (scenario === "wake") {
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:wake:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false, snooze: false },
        });
        assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.snoozedUntil);
      }
      assert.isNull(limitRecoveryCommand(armedShell, true, DateTime.toEpochMillis(now)));
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`recovery:early:${scenario}`),
        messageId: MessageId.make(`recovery:early:${scenario}`),
        threadId,
        usageLimitContinuationOfRunId: run.id,
        text: "Continue where you left off.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "server",
      });
      assert.lengthOf(
        (yield* orchestrator.getThreadProjection(threadId)).runs,
        scenario === "queued-resume" ? 2 : 1,
      );
      yield* TestClock.adjust("1 minute");
      const resume = limitRecoveryCommand(
        armedShell,
        true,
        DateTime.toEpochMillis(yield* DateTime.now),
      );
      if (autoResume && scenario !== "cancel-resume-keep-snooze") assert.isNotNull(resume);
      else assert.isNull(resume);
      if (scenario === "snooze-race") {
        const wakeAt = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 }));
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("recovery:raced-snooze"),
          threadId,
          snoozedUntil: wakeAt,
        });
        yield* orchestrator.dispatch(resume!);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 1);
        yield* TestClock.adjust("1 minute");
        const current = (yield* orchestrator.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        const freshResume = limitRecoveryCommand(
          current,
          true,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        assert.isNotNull(freshResume);
        assert.notEqual(freshResume!.commandId, resume!.commandId);
        yield* orchestrator.dispatch(freshResume!);
        yield* orchestrator.dispatch(freshResume!);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 2);
      }
      if (scenario === "expired-snooze") {
        const staleSnooze = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("recovery:expired-snooze"),
            threadId,
            limitRecovery: { runId: run.id, resetAt, snooze: true },
          })
          .pipe(Effect.exit);
        assert.equal(staleSnooze._tag, "Failure");
        const current = yield* orchestrator.getThreadProjection(threadId);
        assert.isNull(current.thread.snoozedUntil);
        assert.isFalse(current.thread.limitRecovery!.snooze);
        assert.isTrue(current.thread.limitRecovery!.autoResume);
      }

      if (scenario === "cancel" || scenario === "rearm")
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:cancel:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: false },
        });
      if (scenario === "archive")
        yield* orchestrator.dispatch({
          type: "thread.archive",
          commandId: CommandId.make(`recovery:archive:${scenario}`),
          threadId,
        });
      if (scenario === "new-message")
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`recovery:new-message:${scenario}`),
          threadId,
          messageId: MessageId.make(`recovery:new-message:${scenario}`),
          text: "I will continue manually.",
          attachments: [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
      if (scenario === "settle")
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make(`recovery:settle:${scenario}`),
          threadId,
        });
      if (scenario === "provider-change") {
        const current = yield* orchestrator.getThreadProjection(threadId);
        yield* events.write({
          events: [
            {
              id: EventId.make("recovery:provider-change"),
              type: "thread.metadata-updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: { ...current.thread, providerInstanceId: ProviderInstanceId.make("claude") },
            },
          ],
        });
      }
      if (scenario === "replacement") {
        const current = yield* orchestrator.getThreadProjection(threadId);
        const error = current.turnItems.find((item) => item.type === "error")!;
        if (error.type !== "error") throw new Error("Expected provider error");
        yield* events.write({
          commandId: CommandId.make(`recovery:replacement:${scenario}`),
          events: [
            {
              id: EventId.make(`recovery:replacement:${scenario}`),
              type: "turn-item.updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...error,
                failure: {
                  ...error.failure,
                  class: "provider_error",
                  message: "A replacement failure.",
                },
              },
            },
          ],
        });
      }
      if (scenario === "rearm") {
        yield* orchestrator.dispatch(resume!);
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`recovery:rearm:${scenario}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume: true },
        });
        yield* orchestrator.dispatch(resume!);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 1);
        const rearmedShell = (yield* orchestrator.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        const freshResume = limitRecoveryCommand(
          rearmedShell,
          true,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        assert.isNotNull(freshResume);
        assert.notEqual(freshResume!.commandId, resume!.commandId);
        yield* orchestrator.dispatch(freshResume!);
        yield* orchestrator.dispatch(freshResume!);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 2);
      }
      const before = yield* orchestrator.getThreadProjection(threadId);
      if (resume !== null) {
        yield* orchestrator.dispatch(resume);
        yield* orchestrator.dispatch(resume);
      }
      const after = yield* orchestrator.getThreadProjection(threadId);
      if (
        scenario === "resume" ||
        scenario === "resume-started" ||
        scenario === "resume-untagged"
      ) {
        assert.deepInclude(after.messages.at(-1), {
          text: "Continue where you left off.",
          createdBy: "user",
          creationSource: "server",
        });
        const continuation = after.runs.at(-1)!;
        assert.equal(continuation.status, "starting");
        if (scenario === "resume-started") {
          const startedAt = yield* DateTime.now;
          yield* events.write({
            events: [
              {
                id: EventId.make("recovery:continuation-started:resume-started"),
                type: "run.updated",
                threadId,
                runId: continuation.id,
                occurredAt: startedAt,
                payload: { ...continuation, status: "running", startedAt },
              },
            ],
          });
        }
        if (scenario === "resume-untagged") {
          // A server older than the run tag stored the resume run without it.
          const { usageLimitContinuationOfRunId: _, ...untagged } = continuation;
          yield* events.write({
            events: [
              {
                id: EventId.make("recovery:continuation-untagged"),
                type: "run.updated",
                threadId,
                runId: continuation.id,
                occurredAt: yield* DateTime.now,
                payload: untagged,
              },
            ],
          });
        }
        yield* (yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService).reconcile(
          "startup",
        );
        const restartedShell = (yield* orchestrator.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        )!;
        const retry = limitRecoveryCommand(
          restartedShell,
          true,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        if (scenario === "resume-started") assert.isNull(retry);
        else assert(retry?.type === "message.dispatch");
        if (scenario === "resume") {
          assert.notEqual(retry!.commandId, resume!.commandId);
        } else {
          assert.equal(
            restartedShell.limitRecovery?.requestId,
            after.thread.limitRecovery?.requestId,
          );
        }
        if (retry !== null) {
          yield* orchestrator.dispatch(retry);
          yield* orchestrator.dispatch(retry);
        }
        const resumed = yield* orchestrator.getThreadProjection(threadId);
        const visible = createOrchestrationV2TurnItemVisibility({
          runs: resumed.runs,
          attempts: resumed.attempts,
          items: resumed.turnItems,
        });
        assert.deepEqual(
          resumed.turnItems.flatMap((item) =>
            item.type === "user_message" && visible(item) ? [item.runId] : [],
          ),
          [run.id, resumed.runs.at(-1)!.id],
        );
        assert.deepEqual(
          resumed.runs.map((row) => row.status),
          scenario === "resume" ? ["failed", "cancelled", "starting"] : ["failed", "cancelled"],
        );
      }
      assert.lengthOf(
        after.runs,
        before.runs.length +
          (scenario === "resume" ||
          scenario === "resume-started" ||
          scenario === "resume-untagged" ||
          scenario === "queued-resume" ||
          scenario === "snooze-resume" ||
          scenario === "wake-preserve-resume" ||
          scenario === "independent-patches" ||
          scenario === "expired-snooze"
            ? 1
            : 0),
      );
      assert.lengthOf(
        after.messages,
        before.messages.length +
          (scenario === "resume" ||
          scenario === "resume-started" ||
          scenario === "resume-untagged" ||
          scenario === "queued-resume" ||
          scenario === "snooze-resume" ||
          scenario === "wake-preserve-resume" ||
          scenario === "independent-patches" ||
          scenario === "expired-snooze"
            ? 1
            : 0),
      );
      if (scenario === "queued-resume") {
        assert.equal(after.runs[1]?.status, "queued");
        assert.isTrue(after.runs[1]?.queueHeld);
        const continuation = after.runs[2]!;
        const completedAt = yield* DateTime.now;
        yield* events.write({
          events: [
            {
              id: EventId.make("recovery:continuation-completed:queued-resume"),
              type: "run.updated",
              threadId,
              runId: continuation.id,
              occurredAt: completedAt,
              payload: { ...continuation, status: "completed", completedAt },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "queue.resume",
          commandId: CommandId.make("recovery:resume-held-after-limit:queued-resume"),
          threadId,
        });
        const resumed = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(resumed.runs[1]?.status, "starting");
        assert.isFalse(resumed.runs[1]?.queueHeld);
      }
    }),
  );
});

it.effect.each(["missing-session", "terminal-provider-turn", "superseded-attempt"] as const)(
  "Stop repairs only its owning stalled run after %s",
  (scenario) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("audit:stalled-stop");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("audit:create"),
        threadId,
        projectId: ProjectId.make("audit:project"),
        title: "Audit",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("audit:message"),
        threadId,
        messageId: MessageId.make("audit:message"),
        text: "Work",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const before = yield* orchestrator.getThreadProjection(threadId);
      const run = before.runs[0]!;
      const attempt = before.attempts[0]!;
      const root = before.nodes.find((n) => n.id === run.rootNodeId)!;
      const pt = before.providerThreads[0]!;
      const now = yield* DateTime.now;
      const providerTurnId = ProviderTurnId.make("audit:turn");
      yield* sink.write({
        events: [
          {
            id: EventId.make("audit:run-running"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "running" },
          },
          {
            id: EventId.make("audit:attempt-running"),
            type: "run-attempt.updated",
            threadId,
            occurredAt: now,
            payload: { ...attempt, status: "running", providerTurnId },
          },
          {
            id: EventId.make("audit:root-running"),
            type: "node.updated",
            threadId,
            occurredAt: now,
            payload: { ...root, status: "running" },
          },
          {
            id: EventId.make("audit:thread-active"),
            type: "provider-thread.updated",
            threadId,
            occurredAt: now,
            payload: {
              ...pt,
              status: "active",
              providerSessionId: ProviderSessionId.make("audit:lost-session"),
            },
          },
          {
            id: EventId.make("audit:turn-running"),
            type: "provider-turn.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: providerTurnId,
              providerThreadId: pt.id,
              nodeId: root.id,
              runAttemptId: attempt.id,
              nativeTurnRef: null,
              ordinal: 1,
              status: scenario === "terminal-provider-turn" ? "completed" : "running",
              startedAt: now,
              completedAt: scenario === "terminal-provider-turn" ? now : null,
            },
          },
        ],
      });
      if (scenario === "superseded-attempt") {
        yield* sink.write({
          events: [
            {
              id: EventId.make("audit:replacement-attempt"),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: {
                ...run,
                status: "running",
                activeAttemptId: RunAttemptId.make("audit:new-attempt"),
              },
            },
          ],
        });
      } else {
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("audit:stop"),
          threadId,
          runId: run.id,
          holdQueue: true,
        });
      }
      yield* orchestrator.dispatch({
        type: "thread.background-work.settle",
        commandId: CommandId.make("audit:settle"),
        threadId,
        providerThreadId: pt.id,
        providerTurnId,
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        after.runs[0]?.status,
        scenario === "superseded-attempt" ? "running" : "interrupted",
      );
      assert.equal(
        after.attempts[0]?.status,
        scenario === "superseded-attempt" ? "running" : "interrupted",
      );
      assert.equal(
        after.providerTurns[0]?.status,
        scenario === "terminal-provider-turn"
          ? "completed"
          : scenario === "superseded-attempt"
            ? "running"
            : "interrupted",
      );
    }).pipe(Effect.provide(TestLayer)),
);

it.layer(Layer.fresh(SharedApplicationDataPlaneTestLayer))("compact PR events", (it) => {
  it.effect("persists only the changed PR link and replays it without losing other links", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("compact-pr-sync");
      yield* (yield* ProjectService.ProjectService).create({
        commandId: CommandId.make("compact-pr-project-create"),
        projectId: ProjectId.make("compact-pr-project"),
        title: "PR sync",
        workspaceRoot: "/tmp/compact-pr-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("compact-pr-create"),
        threadId,
        projectId: ProjectId.make("compact-pr-project"),
        title: "PR sync",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code" };
      for (const number of [1, 2, 3]) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`compact-pr-link-${number}`),
          threadId,
          ...key,
          number,
          url: `https://github.com/pingdotgg/t3code/pull/${number}`,
          source: "manual",
        });
      }
      const before = yield* orchestrator.getThreadShell(threadId);
      yield* orchestrator.dispatch({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make("compact-pr-sync"),
        threadId,
        ...key,
        number: 2,
        snapshot: {
          state: "open",
          title: "Updated PR",
          headBranch: "feature/pr",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-10-13T12:00:00.000Z",
        },
        stack: {
          kind: "native",
          id: "updated",
          number: 2,
          url: "https://github.com/pingdotgg/t3code/pull/2",
          base: "main",
          layers: [],
        },
      });
      const rows = yield* sql<{ event_type: string; payload_json: string }>`
        SELECT event_type, payload_json FROM orchestration_events
        WHERE command_id = ${"compact-pr-sync"}
      `;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.event_type, "thread.pull-request-link-updated");
      const decodeLink = Schema.decodeEffect(Schema.fromJsonString(ThreadPullRequestLink));
      const payload = yield* decodeLink(rows[0]!.payload_json);
      assert.equal(payload.number, 2);
      assert.notInclude(rows[0]!.payload_json, '"pullRequests"');
      const synced = yield* orchestrator.getThreadShell(threadId);
      assert.equal(synced?.pullRequests?.length, 3);
      assert.deepEqual(synced?.pullRequests?.[0], before?.pullRequests?.[0]);
      assert.deepEqual(synced?.pullRequests?.[2], before?.pullRequests?.[2]);
      assert.equal(synced?.pullRequests?.[1]?.stack?.id, "updated");
      assert.deepEqual(synced?.updatedAt, before?.updatedAt);
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("compact-pr-watch"),
        threadId,
        ...key,
        number: 2,
        watching: true,
      });
      const watching = yield* orchestrator.getThreadShell(threadId);
      const watch = watching!.pullRequests![1]!.watch!;
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("compact-pr-watch-sync"),
        threadId,
        ...key,
        number: 2,
        startedAt: watch.startedAt,
        watch: { ...watch, wakes: 1, passed: true },
      });
      const watchEvents = yield* sql<{ event_type: string; payload_json: string }>`
        SELECT event_type, payload_json FROM orchestration_events
        WHERE command_id = ${"compact-pr-watch-sync"}
      `;
      assert.equal(watchEvents.length, 1);
      assert.equal(watchEvents[0]?.event_type, "thread.pull-request-link-updated");
      const watchPayload = yield* decodeLink(watchEvents[0]!.payload_json);
      assert.equal(watchPayload.watch?.wakes, 1);
      assert.notInclude(watchEvents[0]!.payload_json, '"pullRequests"');
      const after = yield* orchestrator.getThreadShell(threadId);
      assert.deepEqual(after?.updatedAt, watching?.updatedAt);
      assert.deepEqual(after?.pullRequests?.[0], before?.pullRequests?.[0]);
      assert.deepEqual(after?.pullRequests?.[2], before?.pullRequests?.[2]);
      const staleError = yield* orchestrator
        .dispatch({
          type: "thread.pull-request-watch.sync",
          commandId: CommandId.make("compact-pr-stale-watch-sync"),
          threadId,
          ...key,
          number: 2,
          startedAt: "2026-10-14T00:00:00.000Z",
          watch: { ...watch, wakes: 2 },
        })
        .pipe(Effect.flip);
      assert.equal(staleError._tag, "OrchestratorDispatchError");
      const staleEvents = yield* sql<{ event_type: string }>`
        SELECT event_type FROM orchestration_events
        WHERE command_id = ${"compact-pr-stale-watch-sync"}
      `;
      assert.equal(staleEvents.length, 0);
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests,
        after?.pullRequests,
      );
      yield* maintenance.compactEventStore;
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests,
        after?.pullRequests,
      );
    }),
  );
});

it.layer(Layer.merge(TestLayer, SqlitePersistenceMemory))("Captains", (it) => {
  const setup = Effect.fnUntraced(function* (key: string) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({ captainsEnabled: true, threadGroupsEnabled: true });
    const projectId = ProjectId.make(key);
    yield* seedProject({
      projectId,
      title: key,
      workspaceRoot: "/tmp/" + key,
      defaultModelSelection: modelSelection,
      createdAt: "2026-11-02T01:00:00.000Z",
    });
    let n = 0;
    const id = () => CommandId.make(key + "-" + ++n);
    const create = (name: string, captain = false) => {
      const threadId = ThreadId.make(key + "-" + name);
      return orchestrator
        .dispatch({
          type: "thread.create",
          commandId: id(),
          threadId,
          projectId,
          title: name,
          modelSelection,
          runtimeMode: "auto",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          captain,
        })
        .pipe(Effect.as(threadId));
    };
    const set = (threadId: ThreadId, captain: boolean) =>
      orchestrator.dispatch({
        type: "thread.captain.set",
        commandId: id(),
        threadId,
        captain,
      });
    const move = (
      threadId: ThreadId,
      captainThreadId: ThreadId | null,
      expectedCaptainThreadId?: ThreadId,
    ) =>
      orchestrator.dispatch({
        type: "thread.captain.assign",
        commandId: id(),
        threadId,
        captainThreadId,
        ...(expectedCaptainThreadId === undefined ? {} : { expectedCaptainThreadId }),
      });
    const send = (threadId: ThreadId, queue = false) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: id(),
        threadId,
        messageId: MessageId.make(id()),
        text: "Organize the release",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: queue ? { type: "queue_after_active" } : { type: "start_immediately" },
      });
    const read = (threadId: ThreadId) => orchestrator.getThreadProjection(threadId);
    return { orchestrator, settings, id, create, set, move, send, read };
  });

  it.effect.each(["checks", "stop", "silent", "unlink"] as const)(
    "holds the worker result until its PR watch ends via %s and reports once",
    (end) =>
      Effect.gen(function* () {
        const { settings, orchestrator, id, create, send, read } = yield* setup(
          "captain-pr-result-" + end,
        );
        yield* settings.updateSettings({ sourceControlProviders: { github: true } });
        const captain = yield* create("lead", true);
        yield* send(captain);
        const parent = (yield* read(captain)).runs[0]!;
        const launch = yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: id(),
          parentThreadId: captain,
          parentRunId: parent.id,
          parentNodeId: parent.rootNodeId!,
          task: "Prepare release notes",
          modelSelection,
          runtimeMode: "auto",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const threadId = launch.storedEvents.find(({ event }) => event.type === "thread.created")!
          .event.threadId;
        const key = { host: "github.com", repository: "owner/test", number: 1 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: id(),
          threadId,
          ...key,
          url: "https://github.com/owner/test/pull/1",
          source: "manual",
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: id(),
          threadId,
          ...key,
          watching: true,
        });
        const watch = (yield* read(threadId)).thread.pullRequests![0]!.watch!;
        const sink = yield* EventSink.EventSinkV2;
        const finish = Effect.fnUntraced(function* (target: ThreadId) {
          const run = (yield* read(target)).runs.at(-1)!;
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                type: "run.updated",
                id: EventId.make(id()),
                threadId: target,
                occurredAt: now,
                payload: { ...run, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
        });
        yield* finish(captain);
        yield* finish(threadId);
        yield* orchestrator.recoverDelegatedTasks;
        assert.isTrue(yield* orchestrator.delegatedTaskResultPending(threadId));
        const waiting = yield* read(captain);
        assert.lengthOf(waiting.runs, 1);
        assert.lengthOf(waiting.subagents, 1);
        assert.notEqual(waiting.subagents[0]!.status, "completed");
        if (end === "unlink") {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.unlink",
            commandId: id(),
            threadId,
            ...key,
          });
        } else if (end === "stop") {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: id(),
            threadId,
            ...key,
            watching: false,
          });
        } else {
          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: id(),
            threadId,
            ...key,
            startedAt: watch.startedAt,
            watch: {
              ...watch,
              checksPending: false,
              passed: true,
              wakes: end === "checks" ? 1 : 0,
            },
            ...(end === "checks"
              ? {
                  wake: {
                    messageId: MessageId.make(id()),
                    text: "Checks passed",
                    notification: {
                      source: { kind: "monitor" as const },
                      outcome: "updated" as const,
                      summary: "#1",
                    },
                  },
                }
              : {}),
          });
          if (end === "checks") {
            assert.lengthOf((yield* read(captain)).runs, 1);
            assert.lengthOf((yield* read(threadId)).runs, 2);
            yield* finish(threadId);
            yield* orchestrator.recoverDelegatedTasks;
          }
        }
        const done = yield* read(captain);
        assert.lengthOf(done.subagents, 1);
        assert.equal(done.subagents[0]!.status, "completed");
        // The continuation worker consumes this single delivery to start the Captain turn.
        assert.equal(done.subagents[0]!.completionDelivery?.state, "claimed");
        assert.deepEqual(done.runs[0]!.delegatedCompletion?.delivery?.taskIds, [
          done.subagents[0]!.id,
        ]);
        assert.isFalse(yield* orchestrator.delegatedTaskResultPending(threadId));
      }),
  );

  it.effect.each(["armed", "automatic", "stopped-first"] as const)(
    "honors Stop around a rate-limited worker’s pending recovery (%s)",
    (resume) =>
      Effect.gen(function* () {
        const { settings, orchestrator, id, create, send, move } = yield* setup(
          "captain-recovery-" + resume,
        );
        const captain = yield* create("lead", true);
        const threadId = yield* create("worker");
        yield* move(threadId, captain);
        yield* settings.updateSettings({
          autoResumeLimitedThreads: resume !== "armed",
          snoozeLimitedThreads: false,
        });
        yield* send(threadId);
        const source = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        if (resume === "stopped-first")
          yield* orchestrator.dispatch({ type: "thread.stop", commandId: id(), threadId });
        const now = yield* DateTime.now;
        const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 5 }));
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            {
              type: "run.updated",
              id: EventId.make(id()),
              threadId,
              occurredAt: now,
              payload: { ...source, status: "failed", startedAt: now, completedAt: now },
            },
            {
              id: EventId.make(id()),
              type: "turn-item.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make(id()),
                type: "error",
                threadId,
                runId: source.id,
                nodeId: source.rootNodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "failed",
                title: "Usage limit reached",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                failure: {
                  class: "usage_limit",
                  message: "Plan limit reached.",
                  code: "usageLimitExceeded",
                  retryable: null,
                  resetAt,
                },
              },
            },
          ],
        });
        const shell = (yield* orchestrator.getThreadShell(threadId))!;
        if (resume === "stopped-first") {
          yield* orchestrator.dispatch(
            limitRecoveryCommand(shell, true, DateTime.toEpochMillis(now), true)!,
          );
          const stopped = (yield* orchestrator.getThreadShell(threadId))!;
          assert.isFalse(stopped.limitRecovery?.autoResume);
          assert.isFalse(stopped.limitRecovery?.snooze);
          assert.isNull(limitRecoveryCommand(stopped, true, Date.parse(resetAt)));
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: id(),
            threadId,
            limitRecovery: { runId: source.id, resetAt, autoResume: true },
          });
          const rearmed = (yield* orchestrator.getThreadShell(threadId))!;
          assert.equal(
            limitRecoveryCommand(rearmed, true, Date.parse(resetAt))?.type,
            "message.dispatch",
          );
          return;
        }
        if (resume === "armed")
          yield* orchestrator.dispatch(
            limitRecoveryCommand(shell, true, DateTime.toEpochMillis(now))!,
          );
        const error = yield* Effect.flip(
          orchestrator.dispatch({
            type: "thread.auto-settle",
            threadId,
            commandId: id(),
            snapshotAt: yield* DateTime.now,
          }),
        );
        assert.equal(error._tag, "OrchestratorDispatchError");
        assert.equal(error.cause, "The delegated thread is waiting for usage-limit recovery.");
        assert.isNull((yield* orchestrator.getThreadShell(threadId))!.settledOverride);

        // Stop overtakes either a pending sweep or an already armed recovery.
        yield* orchestrator.dispatch({ type: "thread.stop", commandId: id(), threadId });
        const stopped = (yield* orchestrator.getThreadShell(threadId))!;
        assert.isFalse(stopped.limitRecovery?.autoResume);
        const stale = limitRecoveryCommand(shell, true, DateTime.toEpochMillis(now))!;
        yield* orchestrator.dispatch(stale);
        const after = (yield* orchestrator.getThreadShell(threadId))!;
        assert.isFalse(after.limitRecovery?.autoResume);
        assert.isNull(limitRecoveryCommand(after, true, Date.parse(resetAt)));
      }),
  );

  it.effect.each(["thread.settle", "thread.archive"] as const)(
    "keeps PR ownership on the worker and ends its watches on %s",
    (type) =>
      Effect.gen(function* () {
        const { settings, orchestrator, id, create, move, read } = yield* setup(
          "captain-watch-" + type,
        );
        yield* settings.updateSettings({ sourceControlProviders: { github: true } });
        const captain = yield* create("lead", true);
        const threadId = yield* create("worker");
        yield* move(threadId, captain);
        const key = { host: "github.com", repository: "owner/test", number: 1 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.link",
          commandId: id(),
          threadId,
          ...key,
          url: "https://github.com/owner/test/pull/1",
          source: "manual",
        });
        const watch = () =>
          orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: id(),
            threadId,
            ...key,
            watching: true,
          });
        yield* watch();
        assert.isDefined((yield* read(threadId)).thread.pullRequests?.[0]?.watch);
        assert.isUndefined((yield* read(captain)).thread.pullRequests?.[0]);
        const setPreference = (settleThread: boolean | null) =>
          orchestrator.dispatch({
            type: "thread.pull-request.merge-settlement",
            commandId: id(),
            threadId,
            pullRequests: [key],
            settleThread,
          });
        yield* setPreference(false);
        yield* setPreference(null);
        assert.isFalse((yield* read(threadId)).thread.settleOnMerge?.["github.com/owner/test#1"]);
        yield* setPreference(true);
        assert.isTrue((yield* read(threadId)).thread.settleOnMerge?.["github.com/owner/test#1"]);
        yield* setPreference(null);
        assert.isUndefined(
          (yield* read(threadId)).thread.settleOnMerge?.["github.com/owner/test#1"],
        );
        yield* orchestrator.dispatch({ type, commandId: id(), threadId: captain });
        assert.isUndefined((yield* read(threadId)).thread.pullRequests?.[0]?.watch);
        yield* Effect.flip(watch());
      }),
  );

  it.effect(
    "gates promotion, preserves groups, and restores a nested family on demotion even with Labs off",
    () =>
      Effect.gen(function* () {
        const { settings, orchestrator, id, create, set, move, read, send } =
          yield* setup("captain-roles");
        const lead = yield* create("lead");
        const worker = yield* create("worker");
        const other = yield* create("other", true);
        const original = (yield* read(worker)).thread.lineage;
        const group = { id: "release", name: "Release" };
        yield* orchestrator.dispatch({
          type: "thread.group.set",
          commandId: id(),
          threadId: worker,
          expectedGroup: null,
          change: { kind: "create", group },
        });
        yield* settings.updateSettings({ captainsEnabled: false });
        yield* Effect.flip(set(lead, true));
        yield* Effect.flip(create("disabled", true));
        yield* Effect.flip(move(worker, other));
        yield* settings.updateSettings({ captainsEnabled: true });
        yield* set(lead, true);
        assert.isDefined((yield* orchestrator.getThreadShell(lead))?.captain);
        yield* Effect.flip(move(other, lead));
        yield* send(worker);
        const run = (yield* read(worker)).runs[0]!;
        const delegated = yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: id(),
          parentThreadId: worker,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "Check one change",
          modelSelection,
          runtimeMode: "auto",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const nested = delegated.storedEvents.find(({ event }) => event.type === "thread.created")!
          .event.threadId;
        yield* move(worker, lead);
        assert.equal((yield* read(nested)).thread.lineage.rootThreadId, lead);
        assert.equal((yield* read(worker)).thread.lineage.parentThreadId, lead);
        assert.deepEqual((yield* read(worker)).thread.group, group);
        assert.isDefined((yield* read(worker)).thread.takenOver);
        yield* Effect.flip(move(worker, other));
        yield* Effect.flip(move(worker, null, other));
        yield* Effect.flip(set(worker, true));
        yield* settings.updateSettings({ captainsEnabled: false });
        yield* set(lead, false);
        const restored = yield* read(worker);
        assert.deepEqual(restored.thread.lineage, original);
        assert.deepEqual(restored.thread.group, group);
        assert.equal((yield* read(nested)).thread.lineage.rootThreadId, worker);
        assert.isNull((yield* read(lead)).thread.captain);
        assert.equal((yield* read(lead)).subagents[0]?.status, "cancelled");
        assert.deepEqual(yield* orchestrator.listAppOwnedChildThreadIds(lead), []);
      }),
  );

  it.effect.each(["rename", "dissolve"] as const)(
    "can %s a group with an adopted worker, locking its captain first",
    (kind) =>
      Effect.gen(function* () {
        const { orchestrator, id, create, set, move, read } = yield* setup("captain-group-" + kind);
        // The worker sorts before its captain by ID. A message locks them in the opposite order.
        const lead = yield* create("z-lead");
        const worker = yield* create("a-worker");
        const group = { id: "release-" + kind, name: "Release" };
        yield* orchestrator.dispatch({
          type: "thread.group.set",
          commandId: id(),
          threadId: lead,
          additional: [{ threadId: worker, expectedGroup: null }],
          expectedGroup: null,
          change: { kind: "create", group },
        });
        yield* set(lead, true);
        yield* move(worker, lead);
        const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
        const { withLock } = executor;
        const acquired: ThreadId[] = [];
        const observe: typeof withLock = (key, effect) =>
          withLock(
            key,
            Effect.sync(() => {
              acquired.push(key);
            }).pipe(Effect.andThen(effect)),
          );
        const spy = vi.spyOn(executor, "withLock").mockImplementation(observe);
        const outcome = yield* orchestrator
          .dispatch({
            type: "thread.group.set",
            commandId: id(),
            threadId: lead,
            expectedGroup: group,
            change: kind === "rename" ? { kind, name: "Shipped" } : { kind },
          })
          .pipe(Effect.result, Effect.ensuring(Effect.sync(() => spy.mockRestore())));
        assert.deepEqual(acquired, [lead, worker]);
        assert.equal(outcome._tag, "Success");
        const expected = kind === "rename" ? { ...group, name: "Shipped" } : null;
        assert.deepEqual((yield* read(lead)).thread.group, expected);
        assert.deepEqual((yield* read(worker)).thread.group, expected);
        yield* Effect.flip(
          orchestrator.dispatch({
            type: "thread.group.set",
            commandId: id(),
            threadId: worker,
            expectedGroup: expected,
            change: { kind: "create", group: { id: "hidden", name: "Hidden" } },
          }),
        );
        yield* move(worker, null, lead);
        assert.deepEqual((yield* read(worker)).thread.group, expected);
      }),
  );

  it.effect(
    "binds running work to one captain and protects it from an old owner's Stop or queue cancellation",
    () =>
      Effect.gen(function* () {
        const { orchestrator, id, create, move, read, send } = yield* setup("captain-running");
        const first = yield* create("first", true);
        const next = yield* create("next", true);
        const worker = yield* create("worker");
        yield* send(worker);
        yield* send(worker, true);
        const before = yield* read(worker);
        yield* move(worker, first);
        const adopted = yield* read(worker);
        const task = (yield* read(first)).subagents[0]!;
        assert.equal(task.childThreadId, worker);
        assert.lengthOf(adopted.runs, 2);
        assert.isTrue(adopted.runs.every((run) => run.delegatedTaskId === task.id));
        // A provider write prepared before the handoff cannot erase the binding.
        const sink = yield* EventSink.EventSinkV2;
        const stale = before.runs[0]!;
        yield* sink.write({
          events: [
            {
              type: "run.updated",
              id: EventId.make(id()),
              threadId: worker,
              runId: stale.id,
              occurredAt: yield* DateTime.now,
              payload: { ...stale, status: "running" },
            },
          ],
        });
        assert.equal((yield* read(worker)).runs[0]?.delegatedTaskId, task.id);
        yield* move(worker, null, first);
        yield* move(worker, next);
        yield* Effect.flip(
          orchestrator.dispatch({
            type: "thread.stop",
            commandId: id(),
            threadId: worker,
            expectedParentThreadId: first,
          }),
        );
        yield* Effect.flip(
          orchestrator.dispatch({
            type: "queued-run.cancel",
            commandId: id(),
            threadId: worker,
            expectedParentThreadId: first,
            runId: before.runs[1]!.id,
          }),
        );
        const current = yield* read(worker);
        assert.equal(current.runs[0]?.status, "running");
        assert.equal(current.runs[1]?.status, "queued");
        const newTask = (yield* read(next)).subagents[0]!;
        assert.notEqual(task.id, newTask.id);
        assert.equal(current.runs[0]?.delegatedTaskId, newTask.id);
        assert.equal((yield* read(first)).subagents[0]?.completionDelivery?.state, "disposed");
      }),
  );

  it.effect("reindexes a worker’s messages when it returns to the lists", () =>
    Effect.gen(function* () {
      const { create, move, send } = yield* setup("captain-search");
      const lead = yield* create("lead", true);
      const worker = yield* create("worker");
      yield* move(worker, lead);
      yield* send(worker);
      const sql = yield* SqlClient.SqlClient;
      const index =
        yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'orchestration_v2_message_search'`;
      if (!index.length) return;
      const search = sql`SELECT 1 FROM orchestration_v2_message_search AS f
        JOIN orchestration_v2_projection_messages AS m ON m.rowid = f.rowid
        WHERE m.thread_id = ${worker} AND f.text MATCH 'release'`;
      assert.lengthOf(yield* search, 0);
      yield* move(worker, null, lead);
      assert.lengthOf(yield* search, 1);
      yield* move(worker, lead);
      yield* move(worker, null, lead);
      assert.lengthOf(yield* search, 1);
    }),
  );

  it.effect(
    "keeps a settled captain quiet through a report and reopens on its reply or a worker decision",
    () =>
      Effect.gen(function* () {
        const { orchestrator, create, id, read, move, send } = yield* setup("captain-settled");
        const lead = yield* create("lead", true);
        const worker = yield* create("worker");
        yield* move(worker, lead);
        const settle = () =>
          orchestrator.dispatch({ type: "thread.settle", commandId: id(), threadId: lead });
        const settled = () =>
          read(lead).pipe(Effect.map(({ thread }) => thread.settledOverride === "settled"));
        const reactor = yield* CaptainReply.CaptainReplyReactor.pipe(
          Effect.provide(CaptainReply.layer),
        );
        yield* settle();
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: id(),
          threadId: lead,
          messageId: MessageId.make(id()),
          text: "Worker report",
          attachments: [],
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: worker,
          dispatchMode: { type: "start_immediately" },
          deliveryIntent: "auto",
        });
        assert.isTrue(yield* settled());
        const run = (yield* read(lead)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "captain_status.record",
          commandId: id(),
          threadId: lead,
          runId: run.id,
          status: "Checking",
        });
        assert.isTrue(yield* settled());
        const now = yield* DateTime.now;
        const message = (threadId: ThreadId) =>
          reactor.handleNews({
            type: "turn-item.updated",
            id: EventId.make(id()),
            threadId,
            occurredAt: now,
            payload: {
              type: "dynamic_tool",
              id: TurnItemId.make(id()),
              threadId,
              runId: run.id,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              toolName: "mcp__test_rig__message_user",
              input: {},
              output: { sentMessage: "Ready" },
            },
          });
        yield* message(worker);
        assert.isTrue(yield* settled());
        yield* message(lead);
        assert.isFalse(yield* settled());
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make(id()),
              threadId: lead,
              occurredAt: now,
              type: "run.updated",
              runId: run.id,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
        yield* TestClock.adjust("1 second");
        yield* settle();
        yield* message(lead);
        assert.isTrue(yield* settled(), "an old item cannot undo a later settle");
        const askedAt = yield* DateTime.now;
        yield* reactor.handleNews({
          type: "turn-item.updated",
          id: EventId.make(id()),
          threadId: worker,
          occurredAt: askedAt,
          payload: {
            type: "user_input_request",
            id: TurnItemId.make(id()),
            threadId: worker,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "waiting",
            title: null,
            startedAt: askedAt,
            completedAt: null,
            updatedAt: askedAt,
            requestId: RuntimeRequestId.make(id()),
            questions: [{ id: "ship", header: "Ship", question: "Ship now?", options: [] }],
          },
        });
        assert.isFalse(yield* settled());
        yield* settle();
        yield* send(lead);
        assert.isFalse(yield* settled(), "a user message always reopens the captain");
      }),
  );

  it.effect("keeps a settled captain quiet when a worker reports after a usage limit", () =>
    Effect.gen(function* () {
      const { create, send, read, orchestrator, id } = yield* setup("captain-limit");
      const threadId = yield* create("lead", true);
      yield* send(threadId);
      const run = (yield* read(threadId)).runs[0]!;
      yield* orchestrator.dispatch({ type: "thread.settle", commandId: id(), threadId });
      const messageId = MessageId.make(id());
      const taskIds = [NodeId.make("report-after-limit")];
      const now = yield* DateTime.now;
      const events = yield* EventSink.EventSinkV2;
      yield* events.write({
        events: [
          {
            type: "run.updated",
            id: EventId.make(id()),
            occurredAt: now,
            threadId,
            runId: run.id,
            payload: {
              ...run,
              status: "failed",
              completedAt: now,
              delegatedCompletion: {
                disposition: "open",
                nextGeneration: 2,
                delivery: { generation: 1, messageId, taskIds },
              },
            },
          },
          {
            type: "turn-item.updated",
            id: EventId.make(id()),
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make(id()),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit reached",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: "usageLimitExceeded",
                retryable: null,
              },
            },
          },
        ],
      });
      yield* TestClock.adjust("6 hours");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: id(),
        threadId,
        messageId,
        text: "Release verified",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
        delegatedCompletion: { generation: 1, parentRunId: run.id, taskIds },
      });
      const result = yield* read(threadId);
      assert.equal(result.thread.settledOverride, "settled");
      assert.deepEqual(
        result.runs.map((item) => item.status),
        ["failed", "starting"],
      );
    }),
  );

  it.effect("Stop clears a captain’s status even without a provider response", () =>
    Effect.gen(function* () {
      const { create, send, read, id, orchestrator } = yield* setup("captain-stop");
      const lead = yield* create("lead", true);
      yield* send(lead);
      const run = (yield* read(lead)).runs[0]!;
      yield* orchestrator.dispatch({
        type: "captain_status.record",
        commandId: id(),
        threadId: lead,
        runId: run.id,
        status: "Checking the release",
      });
      yield* orchestrator.dispatch({ type: "thread.stop", commandId: id(), threadId: lead });
      const captain = (yield* read(lead)).thread.captain;
      assert.isDefined(captain?.promotedAt);
      assert.isUndefined(captain?.status);
    }),
  );

  it.effect("the timer for an undone move still wakes the captain about the earlier one", () =>
    Effect.gen(function* () {
      const { create, move, read } = yield* setup("captain-undo");
      const lead = yield* create("lead", true);
      const one = yield* create("one");
      const two = yield* create("two");
      yield* move(one, lead);
      const second = yield* move(two, lead);
      const notice = second.storedEvents.find(
        ({ event }) => event.type === "turn-item.updated",
      )!.event;
      yield* move(two, null, lead);
      const reactor = yield* CaptainReply.CaptainReplyReactor.pipe(
        Effect.provide(CaptainReply.layer),
      );
      const wake = yield* Effect.forkChild(reactor.handleMove(notice));
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(wake);
      const state = yield* read(lead);
      assert.lengthOf(state.runs, 1);
      const pending = yield* readUntoldMoves(yield* ProjectionStore.ProjectionStoreV2, lead);
      assert.deepEqual(
        pending.map(({ captainThread }) => captainThread.threadId),
        [one],
      );
    }),
  );

  it.effect("a returned thread is news only if it did more work while away", () =>
    Effect.gen(function* () {
      const { create, send, move, id, read } = yield* setup("captain-return");
      const lead = yield* create("lead", true);
      const worker = yield* create("worker");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      yield* move(worker, lead);
      yield* send(lead);
      yield* sink.write({
        events: yield* markMovesTold(
          store,
          (yield* read(lead)).messages[0]!,
          yield* readUntoldMoves(store, lead),
        ),
      });
      yield* move(worker, null, lead);
      yield* move(worker, lead);
      assert.lengthOf(yield* readUntoldMoves(store, lead), 0);
      yield* move(worker, null, lead);
      yield* send(worker);
      const run = (yield* read(worker)).runs[0]!;
      yield* TestClock.adjust("1 second");
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            type: "run.updated",
            threadId: worker,
            id: EventId.make(id()),
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", completedAt: now },
          },
        ],
      });
      yield* move(worker, lead);
      assert.deepEqual(
        (yield* readUntoldMoves(store, lead)).map(({ captainThread }) => [
          captainThread.threadId,
          captainThread.taken,
        ]),
        [[worker, true]],
      );
    }),
  );

  it.effect("a stopped unread steer does not consume news of a worker move", () =>
    Effect.gen(function* () {
      const { create, move, read, send, id } = yield* setup("captain-unread");
      const lead = yield* create("lead", true);
      const worker = yield* create("worker");
      yield* move(worker, lead);
      yield* send(lead);
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const message = (yield* read(lead)).messages[0]!;
      yield* sink.write({
        events: yield* markMovesTold(store, message, yield* readUntoldMoves(store, lead)),
      });
      assert.lengthOf(yield* readUntoldMoves(store, lead), 0);
      const item = (yield* read(lead)).turnItems.find((item) => item.type === "user_message")!;
      const now = yield* DateTime.now;
      yield* sink.write({
        events: [
          {
            type: "turn-item.updated",
            threadId: lead,
            id: EventId.make(id()),
            occurredAt: now,
            payload: {
              ...item,
              status: "cancelled",
              steerDelivery: "interrupted",
              completedAt: now,
            },
          },
        ],
      });
      assert.lengthOf(yield* readUntoldMoves(store, lead), 1);
      yield* move(worker, null, lead);
      const moves = yield* readUntoldMoves(store, lead);
      assert.isFalse(moves[0]?.captainThread.taken);
      assert.lengthOf(moves, 1);
    }),
  );

  it.effect(
    "a client send and automatic reports join a starting captain turn unless explicitly queued",
    () =>
      Effect.gen(function* () {
        const { orchestrator, create, send, read, id } = yield* setup("captain-start");
        const lead = yield* create("lead", true);
        const worker = yield* create("worker");
        yield* send(lead);
        for (const text of ["first", "second"])
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: id(),
            threadId: lead,
            messageId: MessageId.make(id()),
            text,
            attachments: [],
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: worker,
            dispatchMode: { type: "start_immediately" },
            deliveryIntent: "auto",
          });
        yield* send(lead, true);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: id(),
          threadId: lead,
          messageId: MessageId.make(id()),
          text: "Start the next milestone afterwards",
          attachments: [],
          createdBy: "user",
          creationSource: "mcp",
          dispatchMode: { type: "queue_after_active" },
          explicitQueue: true,
        });
        const { runs } = yield* read(lead);
        assert.lengthOf(runs, 5);
        assert.deepEqual(
          runs.map((run) => run.steerWhenReadyRunId),
          [undefined, runs[0]!.id, runs[0]!.id, runs[0]!.id, undefined],
        );
      }),
  );

  it.effect(
    "opens a nonblocking decision, shows status and closes the decision on a new user message",
    () =>
      Effect.gen(function* () {
        const { orchestrator, id, create, read, send, set } = yield* setup("captain-question");
        const lead = yield* create("lead", true);
        yield* send(lead);
        const run = (yield* read(lead)).runs[0]!;
        yield* Effect.flip(set(lead, false));
        yield* orchestrator.dispatch({
          type: "captain_status.record",
          commandId: id(),
          threadId: lead,
          runId: run.id,
          status: "Checking release notes",
        });
        yield* orchestrator.dispatch({
          type: "captain_question.record",
          commandId: id(),
          threadId: lead,
          runId: run.id,
          question: "Which format?",
          choices: ["List", "Table"],
        });
        const asked = yield* read(lead);
        assert.equal(asked.thread.captain?.status, "Checking release notes");
        assert.equal(asked.runs[0]?.status, run.status);
        assert.equal(asked.runtimeRequests[0]?.status, "pending");
        assert.equal(asked.runtimeRequests[0]?.responseCapability.type, "message");
        yield* send(lead, true);
        assert.isFalse(
          (yield* read(lead)).runtimeRequests.some((request) => request.status === "pending"),
        );
      }),
  );
});

it.layer(TestLayer)("manual thread groups", (it) => {
  it.effect(
    "gates writes, commits a selection together and preserves membership across compact and restore",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const settings = yield* ServerSettings.ServerSettingsService;
        const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
        const ids = [
          ThreadId.make("group-web"),
          ThreadId.make("group-api"),
          ThreadId.make("group-cli"),
        ] as const;
        const [first, second, third] = ids;
        const group = { id: "release", name: "Release" };
        const next = { id: "docs", name: "Documentation" };
        for (const threadId of ids) {
          const projectId = ProjectId.make("project-" + threadId);
          yield* seedProject({
            projectId,
            title: threadId,
            workspaceRoot: "/tmp/" + threadId,
            defaultModelSelection: modelSelection,
            createdAt: "2026-11-02T01:00:00.000Z",
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-" + threadId),
            threadId,
            projectId,
            title: threadId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
        }
        const read = (id: ThreadId) =>
          orchestrator.getThreadProjection(id).pipe(Effect.map((state) => state.thread));
        const initial = yield* read(second);
        const create = {
          type: "thread.group.set",
          commandId: CommandId.make("create-group"),
          threadId: first,
          expectedGroup: null,
          additional: [
            { threadId: second, expectedGroup: null },
            { threadId: third, expectedGroup: null },
          ],
          change: { kind: "create", group },
        } as const;
        assert.isFalse((yield* settings.getSettings).threadGroupsEnabled);
        assert.match(
          String(
            (yield* orchestrator
              .dispatch({ ...create, commandId: CommandId.make("off") })
              .pipe(Effect.flip)).cause,
          ),
          /Labs/,
        );
        yield* settings.updateSettings({ threadGroupsEnabled: true });
        const stale = {
          ...create,
          commandId: CommandId.make("stale"),
          additional: [
            { threadId: second, expectedGroup: null },
            { threadId: third, expectedGroup: next },
          ],
        };
        yield* orchestrator.dispatch(stale).pipe(Effect.flip);
        assert.isUndefined((yield* read(first)).group);
        assert.isUndefined((yield* read(second)).group);
        const result = yield* orchestrator.dispatch(create);
        assert.equal(result.storedEvents.length, 3);
        assert.equal((yield* orchestrator.dispatch(create)).sequence, result.sequence);
        assert.deepEqual((yield* orchestrator.getThreadShell(second))?.group, group);
        assert.deepEqual(yield* read(second), { ...initial, group });
        yield* orchestrator.dispatch({
          ...create,
          threadId: third,
          commandId: CommandId.make("move-new"),
          additional: [],
          expectedGroup: group,
          change: { kind: "create", group: next },
        });
        yield* orchestrator.dispatch({
          type: "thread.group.set",
          threadId: second,
          commandId: CommandId.make("move"),
          expectedGroup: group,
          change: { kind: "move", group: next },
        });
        yield* orchestrator.dispatch({
          type: "thread.group.set",
          threadId: first,
          commandId: CommandId.make("remove"),
          expectedGroup: group,
          change: { kind: "remove" },
        });
        assert.isNull((yield* read(first)).group);
        yield* orchestrator.dispatch({
          type: "thread.archive",
          threadId: third,
          commandId: CommandId.make("archive"),
        });
        const renamed = { ...next, name: "Launch notes" };
        yield* orchestrator.dispatch({
          type: "thread.group.set",
          threadId: second,
          commandId: CommandId.make("rename"),
          expectedGroup: next,
          change: { kind: "rename", name: renamed.name },
        });
        assert.deepEqual((yield* read(third)).group, renamed);
        assert.isNotNull((yield* read(third)).archivedAt);

        const draft = {
          type: "thread.create",
          initialGroupId: next.id,
          threadId: ThreadId.make("from-draft"),
          commandId: CommandId.make("from-draft"),
          projectId: initial.projectId,
          title: "Draft started before the rename",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        } as const;
        const launched = yield* orchestrator.dispatch(draft);
        assert.deepEqual((yield* read(draft.threadId)).group, renamed);
        assert.equal(launched.storedEvents.length, 1);
        yield* settings.updateSettings({ threadGroupsEnabled: false });
        assert.equal((yield* orchestrator.dispatch(draft)).sequence, launched.sequence);
        const staleDraft = {
          ...draft,
          threadId: ThreadId.make("stale-draft"),
          commandId: CommandId.make("stale-draft"),
        };
        yield* orchestrator.dispatch(staleDraft).pipe(Effect.flip);
        yield* maintenance.compactEventStore;
        assert.isTrue((yield* maintenance.rebuild).valid);
        assert.deepEqual((yield* read(second)).group, renamed);
        yield* settings.updateSettings({ threadGroupsEnabled: true });
        const dissolve = {
          type: "thread.group.set",
          threadId: second,
          commandId: CommandId.make("dissolve"),
          expectedGroup: renamed,
          change: { kind: "dissolve" },
        } as const;
        yield* orchestrator
          .dispatch({ ...dissolve, commandId: CommandId.make("old-name"), expectedGroup: next })
          .pipe(Effect.flip);
        yield* orchestrator.dispatch(dissolve);
        assert.isNull((yield* read(draft.threadId)).group);
        yield* orchestrator
          .dispatch({ ...staleDraft, commandId: CommandId.make("dissolved-draft") })
          .pipe(Effect.flip);
        assert.isNull((yield* orchestrator.getThreadShell(staleDraft.threadId)) ?? null);
        yield* orchestrator.dispatch({
          type: "thread.unarchive",
          threadId: third,
          commandId: CommandId.make("unarchive"),
        });
        for (const id of ids) {
          const thread = yield* read(id);
          assert.isNull(thread.group);
          assert.isNull(thread.deletedAt);
          assert.isNull(thread.archivedAt);
          assert.equal(thread.lineage.rootThreadId, id);
        }
      }),
  );
});

it.layer(TestLayer)("agent thread groups", (it) => {
  const projectId = ProjectId.make("agent-group-project");
  const create = (id: string) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make(id);
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-" + id),
        threadId,
        projectId,
        title: "   Investigate    release " + id,
        modelSelection,
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      return threadId;
    });
  const seed = Effect.gen(function* () {
    yield* seedProject({
      projectId,
      title: "Agent groups",
      workspaceRoot: "/tmp/agent-group-tests",
      defaultModelSelection: modelSelection,
      createdAt: "2026-11-02T01:00:00.000Z",
    });
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({ threadGroupsEnabled: true });
    return settings;
  });
  it.effect("concurrent first launches agree on one group while settings and later moves win", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* seed;
      const parentId = yield* create("controller");
      const one = yield* create("first");
      const two = yield* create("second");
      const scope = {
        threadId: parentId,
        environmentId: EnvironmentId.make("local"),
        providerInstanceId: modelSelection.instanceId,
        providerSessionId: "local",
        issuedAt: 1,
        capabilities: new Set(["orchestration"] as const),
        threadGroups: true,
      };
      const read = (id: ThreadId) =>
        orchestrator.getThreadShell(id).pipe(Effect.map((t) => t?.group ?? null));
      yield* groupSpawnedThread({ ...scope, threadGroups: false }, orchestrator, one);
      assert.isNull(yield* read(parentId));
      yield* Effect.all(
        [one, two].map((id) => groupSpawnedThread(scope, orchestrator, id)),
        { concurrency: "unbounded" },
      );
      const group = yield* read(parentId);
      assert.equal(group?.name, "Investigate release controller");
      assert.deepEqual(yield* read(one), group);
      assert.deepEqual(yield* read(two), group);
      const moved = {
        id: "moved",
        name: "Tools",
        icon: { kind: "lucide", name: "wrench", color: "blue" },
      } as const;
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        threadId: one,
        commandId: CommandId.make("move-later"),
        expectedGroup: group,
        change: { kind: "create", group: moved },
      });
      yield* groupSpawnedThread(scope, orchestrator, one);
      assert.deepEqual(yield* read(one), moved);
      const three = yield* create("third");
      yield* groupSpawnedThread(scope, orchestrator, three);
      assert.deepEqual(yield* read(three), group);
    }),
  );
  it.effect(
    "forking groups a visible source once and keeps side chats and Labs-off forks out",
    () =>
      Effect.gen(function* () {
        const settings = yield* seed;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sourceThreadId = yield* create("fork-parent");
        const threadId = sourceThreadId;
        const at = yield* DateTime.now;
        const runId = RunId.make("completed-fork-source");
        const messageId = MessageId.make("fork-input");
        yield* (yield* EventSink.EventSinkV2).write({
          commandId: CommandId.make("seed-fork"),
          events: [
            {
              id: EventId.make(`${messageId}:event`),
              type: "message.updated" as const,
              threadId,
              occurredAt: at,
              payload: {
                text: "Prepare the release",
                id: messageId,
                threadId,
                runId,
                nodeId: null,
                role: "user" as const,
                attachments: [],
                streaming: false,
                createdBy: "user" as const,
                creationSource: "web" as const,
                createdAt: at,
                updatedAt: at,
              },
            },
            {
              id: EventId.make(`${runId}:event`),
              type: "run.created" as const,
              threadId,
              runId,
              providerInstanceId: modelSelection.instanceId,
              occurredAt: at,
              payload: {
                id: runId,
                threadId,
                ordinal: 1,
                providerInstanceId: modelSelection.instanceId,
                modelSelection,
                providerThreadId: null,
                userMessageId: messageId,
                rootNodeId: null,
                activeAttemptId: null,
                status: "completed" as const,
                queuePosition: null,
                requestedAt: at,
                startedAt: at,
                completedAt: at,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          ],
        });
        const fork = (id: string, sideChat = false) =>
          Effect.gen(function* () {
            const targetThreadId = ThreadId.make(id);
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make("fork-" + id),
              sourceThreadId,
              targetThreadId,
              sourcePoint: { type: "run", runId },
              ...(sideChat ? { sideChat: true } : {}),
              createdBy: "user",
              creationSource: "web",
            });
            return (yield* orchestrator.getThreadProjection(targetThreadId)).thread.group ?? null;
          });
        const group = yield* fork("listed");
        assert.isNotNull(group);
        assert.deepEqual((yield* orchestrator.getThreadShell(sourceThreadId))?.group, group);
        assert.deepEqual(yield* fork("listed-again"), group);
        assert.isNull(yield* fork("side", true));
        yield* settings.updateSettings({ threadGroupsEnabled: false });
        assert.isNull(yield* fork("disabled"));
        assert.deepEqual((yield* orchestrator.getThreadShell(sourceThreadId))?.group, group);
      }),
  );
  it.effect(
    "joins an asleep group without changing a pinned thread or the user's own wake time",
    () =>
      Effect.gen(function* () {
        yield* seed;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const group = {
          id: "parked",
          name: "Parked",
          icon: { kind: "emoji", emoji: "🌗" },
        } as const;
        const add = (threadId: ThreadId) =>
          orchestrator.dispatch({
            type: "thread.group.set",
            threadId,
            commandId: CommandId.make("join-" + threadId),
            expectedGroup: null,
            change: { kind: "join", group },
          });
        const first = yield* create("parked");
        yield* add(first);
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          threadId: first,
          commandId: CommandId.make("asleep"),
          snoozedUntil: INDEFINITE_SNOOZE_UNTIL,
        });
        const second = yield* create("move-in");
        yield* add(second);
        const read = (threadId: ThreadId) =>
          orchestrator.getThreadProjection(threadId).pipe(Effect.map((s) => s.thread));
        const joined = yield* read(second);
        assert.deepEqual(joined.group, group);
        assert.deepEqual(joined.snoozedUntil, (yield* read(first)).snoozedUntil);
        const third = yield* create("timed");
        const wake = "2098-04-28T10:00:00.000Z";
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          threadId: third,
          commandId: CommandId.make("timed"),
          snoozedUntil: wake,
        });
        yield* add(third);
        assert.equal(DateTime.formatIso((yield* read(third)).snoozedUntil!), wake);
        const pinned = yield* create("pinned");
        yield* orchestrator.dispatch({
          type: "thread.pin",
          threadId: pinned,
          commandId: CommandId.make("pin-parked"),
        });
        yield* add(pinned);
        assert.isNull((yield* read(pinned)).snoozedUntil);
        const fourth = yield* create("active");
        yield* add(fourth);
        assert.isNull((yield* read(fourth)).snoozedUntil);
      }),
  );
});

it.layer(TestLayer)("snooze queued runs", (it) => {
  it.effect.each(["notification", "delegated-completion", "scheduled", "user"] as const)(
    "only user messages block snooze with a held %s run",
    (kind) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`snooze-queued:${kind}`);
        const snoozedUntil = INDEFINITE_SNOOZE_UNTIL;
        yield* seedProject({
          projectId: ProjectId.make("snooze-queued-project"),
          title: "Snooze queued work",
          workspaceRoot: "/tmp/snooze-queued",
          defaultModelSelection: modelSelection,
          createdAt: "2026-10-14T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create:${threadId}`),
          threadId,
          projectId: ProjectId.make("snooze-queued-project"),
          title: "Snooze with held queued work",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: "/tmp/snooze-queued",
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`active:${threadId}`),
          threadId,
          messageId: MessageId.make(`active:${threadId}`),
          text: "Active run",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const activeRun = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        yield* orchestrator.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("pin:" + threadId),
          threadId,
        });
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("park:" + threadId),
          threadId,
          snoozedUntil,
        });
        const now = yield* DateTime.now;
        if (kind === "delegated-completion") {
          yield* eventSink.write({
            events: [
              {
                id: EventId.make(`completion:${threadId}`),
                type: "run.updated",
                threadId,
                runId: activeRun.id,
                occurredAt: now,
                payload: {
                  ...activeRun,
                  delegatedCompletion: {
                    disposition: "open",
                    nextGeneration: 2,
                    delivery: {
                      messageId: MessageId.make(`queued:${threadId}`),
                      generation: 1,
                      taskIds: [NodeId.make("snooze-queued-task")],
                    },
                  },
                },
              },
            ],
          });
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`queued:${threadId}`),
          threadId,
          messageId: MessageId.make(`queued:${threadId}`),
          text: "Queued work",
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
          createdBy: kind === "user" ? "user" : "agent",
          creationSource: kind === "user" ? "web" : "server",
          ...(kind === "scheduled" ? { scheduledTaskId: ScheduledTaskId.make("daily-check") } : {}),
          ...(kind === "notification"
            ? {
                notification: {
                  source: { kind: "background_task" as const },
                  outcome: "updated" as const,
                  summary: "Background activity updated",
                },
              }
            : kind === "delegated-completion"
              ? {
                  delegatedCompletion: {
                    parentRunId: activeRun.id,
                    generation: 1,
                    taskIds: [NodeId.make("snooze-queued-task")],
                  },
                }
              : {}),
        });
        // Recovery holds the queue while the thread's active run ends.
        const beforeRecovery = yield* orchestrator.getThreadProjection(threadId);
        assert.isNotNull(beforeRecovery.thread.pinnedAt);
        if (kind === "user") {
          assert.isNull(beforeRecovery.thread.snoozedUntil);
        } else {
          assert.equal(DateTime.formatIso(beforeRecovery.thread.snoozedUntil!), snoozedUntil);
        }
        yield* eventSink.commitCommand({
          commandId: CommandId.make(`recovery:${threadId}`),
          threadId,
          commandType: "provider-runtime.reconcile",
          acceptedAt: now,
          events: beforeRecovery.runs.map((run) => ({
            id: EventId.make(`recovery:${run.id}`),
            type: "run.updated" as const,
            threadId,
            runId: run.id,
            occurredAt: now,
            payload:
              run.status === "queued"
                ? { ...run, queueHeld: true }
                : { ...run, status: "completed" as const, completedAt: now },
          })),
          effects: [],
        });
        const beforeSnooze = yield* orchestrator.getThreadProjection(threadId);
        assert.isTrue(beforeSnooze.runs.some((run) => run.status === "queued" && run.queueHeld));
        const snooze = orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make(`snooze:${threadId}`),
          threadId,
          snoozedUntil,
        });
        if (kind === "user") {
          const error = yield* snooze.pipe(Effect.flip);
          assert.equal(error._tag, "OrchestratorDispatchError");
          assert.equal(error.cause, `Thread ${threadId} has a queued run and cannot be snoozed.`);
          assert.isNull((yield* orchestrator.getThreadProjection(threadId)).thread.snoozedUntil);
        } else {
          yield* snooze;
          const snoozed = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(DateTime.formatIso(snoozed.thread.snoozedUntil!), snoozedUntil);
          assert.deepEqual(snoozed.runs, beforeSnooze.runs);
          if (kind === "scheduled") {
            const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
            yield* maintenance.compactEventStore;
            assert.isTrue((yield* maintenance.rebuild).valid);
            const rebuilt = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(DateTime.formatIso(rebuilt.thread.snoozedUntil!), snoozedUntil);
            assert.isNotNull(rebuilt.thread.pinnedAt);
          }
          yield* orchestrator.dispatch({
            type: "thread.unsnooze",
            commandId: CommandId.make(`unsnooze:${threadId}`),
            threadId,
            reason: "user",
          });
          const awake = yield* orchestrator.getThreadProjection(threadId);
          assert.isNull(awake.thread.snoozedUntil);
          assert.deepEqual(awake.runs, beforeSnooze.runs);
        }
      }),
  );
});

it.effect("Stop settles native background subagent cards and their runless child work", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("stop:native-background");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("stop:native:create"),
      threadId,
      projectId: ProjectId.make("stop:native:project"),
      title: "Background",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("stop:native:message"),
      threadId,
      messageId: MessageId.make("stop:native:message"),
      text: "Launch background agent",
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const before = yield* orchestrator.getThreadProjection(threadId);
    const run = before.runs[0]!;
    const attempt = before.attempts[0]!;
    const root = before.nodes.find((node) => node.id === run.rootNodeId)!;
    const providerThread = before.providerThreads[0]!;
    const now = yield* DateTime.now;
    const providerTurnId = ProviderTurnId.make("stop:native:turn");
    const subagentId = NodeId.make("stop:native:agent");
    const childThreadId = ThreadId.make("stop:native:child");
    const childRootId = NodeId.make("stop:native:child-root");
    const childToolId = NodeId.make("stop:native:child-tool");
    const completedToolId = NodeId.make("stop:native:completed-tool");
    const independentRunId = RunId.make("stop:native:independent-run");
    const independentRootId = NodeId.make("stop:native:independent-root");
    const subagent = {
      id: subagentId,
      threadId,
      runId: run.id,
      parentNodeId: root.id,
      origin: "provider_native" as const,
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: modelSelection.instanceId,
      providerThreadId: providerThread.id,
      childThreadId,
      nativeTaskRef: null,
      createdBy: "agent" as const,
      title: "Background child",
      prompt: "Wait for a FIFO",
      model: null,
      status: "running" as const,
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    const itemBase = {
      threadId,
      runId: run.id,
      nodeId: subagentId,
      providerThreadId: providerThread.id,
      providerTurnId,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "running" as const,
      title: "Background child",
      startedAt: now,
      completedAt: null,
      updatedAt: now,
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("stop:native:completed-run"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...run, status: "completed", startedAt: now, completedAt: now },
        },
        {
          id: EventId.make("stop:native:completed-attempt"),
          type: "run-attempt.updated",
          threadId,
          occurredAt: now,
          payload: { ...attempt, status: "completed", providerTurnId, completedAt: now },
        },
        {
          id: EventId.make("stop:native:completed-root"),
          type: "node.updated",
          threadId,
          occurredAt: now,
          payload: { ...root, status: "completed", completedAt: now },
        },
        {
          id: EventId.make("stop:native:provider-thread"),
          type: "provider-thread.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...providerThread,
            status: "idle",
            providerSessionId: ProviderSessionId.make("stop:native:gone"),
          },
        },
        {
          id: EventId.make("stop:native:provider-turn"),
          type: "provider-turn.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: providerTurnId,
            providerThreadId: providerThread.id,
            nodeId: root.id,
            runAttemptId: attempt.id,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        },
        {
          id: EventId.make("stop:native:child-thread"),
          type: "thread.created",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...before.thread,
            id: childThreadId,
            title: "Native child",
            activeProviderThreadId: null,
            lineage: {
              ...before.thread.lineage,
              parentThreadId: threadId,
              relationshipToParent: "subagent",
            },
            forkedFrom: { type: "node", nodeId: subagentId },
          },
        },
        {
          id: EventId.make("stop:native:subagent"),
          type: "subagent.updated",
          threadId,
          occurredAt: now,
          payload: subagent,
        },
        {
          id: EventId.make("stop:native:subagent-node"),
          type: "node.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...root,
            id: subagentId,
            parentNodeId: root.id,
            kind: "subagent",
            status: "running",
            countsForRun: false,
            completedAt: null,
          },
        },
        {
          id: EventId.make("stop:native:subagent-item"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            ...itemBase,
            id: TurnItemId.make("stop:native:agent-item"),
            type: "subagent",
            subagentId,
            origin: subagent.origin,
            driver: subagent.driver,
            providerInstanceId: subagent.providerInstanceId,
            childThreadId,
            prompt: subagent.prompt,
            result: null,
          },
        },
        ...([childRootId, childToolId, completedToolId] as const).map((id) => ({
          id: EventId.make(`event:${id}`),
          type: "node.updated" as const,
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...root,
            id,
            threadId: childThreadId,
            runId: null,
            parentNodeId: id === childRootId ? null : childRootId,
            rootNodeId: childRootId,
            kind: id === childRootId ? ("root_turn" as const) : ("tool_call" as const),
            status: id === completedToolId ? ("completed" as const) : ("running" as const),
            countsForRun: false,
            providerThreadId: null,
            completedAt: id === completedToolId ? now : null,
          },
        })),
        {
          id: EventId.make("stop:native:child-tool-item"),
          type: "turn-item.updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...itemBase,
            id: TurnItemId.make("stop:native:child-command"),
            threadId: childThreadId,
            runId: null,
            nodeId: childToolId,
            type: "command_execution",
            input: "cat fifo",
          },
        },
        {
          id: EventId.make("stop:native:independent-run"),
          type: "run.created",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...run,
            id: independentRunId,
            threadId: childThreadId,
            rootNodeId: independentRootId,
            activeAttemptId: null,
            status: "running",
            startedAt: now,
          },
        },
        {
          id: EventId.make("stop:native:independent-root"),
          type: "node.updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...root,
            id: independentRootId,
            threadId: childThreadId,
            runId: independentRunId,
            rootNodeId: independentRootId,
            status: "running",
            completedAt: null,
          },
        },
        {
          id: EventId.make("stop:native:independent-item"),
          type: "turn-item.updated",
          threadId: childThreadId,
          occurredAt: now,
          payload: {
            ...itemBase,
            id: TurnItemId.make("stop:native:independent-command"),
            threadId: childThreadId,
            runId: independentRunId,
            nodeId: independentRootId,
            type: "command_execution",
            input: "independent work",
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop:native:stop"),
      threadId,
    });
    const parent = yield* orchestrator.getThreadProjection(threadId);
    const child = yield* orchestrator.getThreadProjection(childThreadId);
    assert.equal(parent.runs[0]?.status, "completed");
    assert.equal(parent.nodes.find((node) => node.id === root.id)?.status, "completed");
    assert.equal(parent.subagents[0]?.status, "interrupted");
    assert.equal(parent.nodes.find((node) => node.id === subagentId)?.status, "interrupted");
    assert.equal(parent.turnItems.find((item) => item.type === "subagent")?.status, "interrupted");
    assert.equal(child.nodes.find((node) => node.id === childRootId)?.status, "interrupted");
    assert.equal(child.nodes.find((node) => node.id === childToolId)?.status, "interrupted");
    assert.equal(child.nodes.find((node) => node.id === completedToolId)?.status, "completed");
    assert.equal(
      child.turnItems.find((item) => item.id === "stop:native:child-command")?.status,
      "interrupted",
    );
    assert.equal(child.runs.find((run) => run.id === independentRunId)?.status, "running");
    assert.equal(child.nodes.find((node) => node.id === independentRootId)?.status, "running");
    assert.equal(
      child.turnItems.find((item) => item.id === "stop:native:independent-command")?.status,
      "running",
    );
  }).pipe(Effect.provide(TestLayer)),
);

const watchedPullRequestDetail = ({
  projectId,
  number,
  at,
}: {
  projectId: ProjectId;
  number: number;
  at: string;
}): PullRequestDetail => ({
  provider: "github",
  capabilities: {
    diff: true,
    comment: true,
    actions: [],
    mergeMethods: [],
    search: false,
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: false,
  },
  projectId,
  projectTitle: "Watch wake",
  workspaceRoot: "/workspace/watch",
  repository: "pingdotgg/t3code",
  number: number,
  title: "Watched pull request",
  body: "",
  url: `https://github.com/pingdotgg/t3code/pull/${number}`,
  author: { login: "agent-user", name: null, avatarUrl: null },
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  headSha: "abc1234def",
  baseBranch: "main",
  createdAt: at,
  updatedAt: at,
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "lint", status: "failure", description: null, url: null }],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewer: "agent-user",
});

it.layer(SharedApplicationDataPlaneTestLayer)("run output after a stop", (it) => {
  it.effect("takes a result a completed turn still owes from the turn after it", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-owed-output-project");
      const threadId = ThreadId.make("runtime-layer-owed-output-thread");
      yield* projects.create({
        commandId: CommandId.make("runtime-layer-owed-output-project-create"),
        projectId,
        title: "Owed output project",
        workspaceRoot: "/tmp/runtime-layer-owed-output-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-owed-output-create"),
        threadId,
        projectId,
        title: "Owed output",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const send = (key: string, outputSchema?: { readonly type: "object" }) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-owed-output-${key}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-owed-output-${key}`),
          text: key,
          attachments: [],
          modelSelection,
          ...(outputSchema === undefined ? {} : { outputSchema }),
          dispatchMode: { type: "start_immediately" },
        });
      yield* send("asked", { type: "object" });
      const asked = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      // The agent ended its turn to wait for something, without the result.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}-asked-completed`),
            type: "run.updated",
            threadId,
            runId: asked.id,
            occurredAt: asked.requestedAt,
            payload: { ...asked, status: "completed", completedAt: asked.requestedAt },
          },
        ],
      });
      yield* send("woken");
      const waiting = yield* threadManagement
        .waitForThread({ threadId, projectId, runId: asked.id, untilOutput: true, timeoutMs: 3000 })
        .pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      assert.isUndefined(waiting.pollUnsafe());

      const accepted = yield* threadManagement.submitRunOutput({
        threadId,
        commandId: CommandId.make("runtime-layer-owed-output-submit"),
        json: '{"head":"abc"}',
      });
      assert.equal(accepted.runId, asked.id);
      const replied = yield* Fiber.join(waiting);
      assert.isFalse(replied.timedOut);
      assert.deepEqual(replied.run?.output?.value, { head: "abc" });
      // A retry returns the first receipt, and a stale completion must keep the submitted data.
      const retry = yield* threadManagement.submitRunOutput({
        threadId,
        commandId: CommandId.make("runtime-layer-owed-output-submit"),
        json: '{"head":"abc"}',
      });
      assert.deepEqual(retry, accepted);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("runtime-layer-owed-output-late-update"),
            type: "run.updated",
            threadId,
            runId: asked.id,
            occurredAt: asked.requestedAt,
            payload: { ...asked, status: "completed", completedAt: asked.requestedAt },
          },
        ],
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(after.runs.find((run) => run.id === asked.id)?.output?.value, {
        head: "abc",
      });
    }),
  );

  it.effect("turns down a provider command asked for a result", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("runtime-layer-command-output-project");
      const threadId = ThreadId.make("runtime-layer-command-output-thread");
      yield* projects.create({
        commandId: CommandId.make("runtime-layer-command-output-project-create"),
        projectId,
        title: "Command output project",
        workspaceRoot: "/tmp/runtime-layer-command-output-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-command-output-create"),
        threadId,
        projectId,
        title: "Command output",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const rejected = yield* orchestrator
        .dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("runtime-layer-command-output-message"),
          threadId,
          messageId: MessageId.make("runtime-layer-command-output-message"),
          text: "/goal Review the changes",
          attachments: [],
          modelSelection,
          outputSchema: { type: "object" },
          dispatchMode: { type: "start_immediately" },
        })
        .pipe(Effect.flip);
      assert.include(String(rejected.cause), "cannot be asked for a result");
      assert.deepEqual((yield* orchestrator.getThreadProjection(threadId)).runs, []);

      // Nor can a queued request for a result be edited into one.
      for (const [key, text, dispatchMode] of [
        ["active", "Start", { type: "start_immediately" }],
        ["queued", "Return a verdict.", { type: "queue_after_active" }],
      ] as const) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`runtime-layer-command-output-${key}`),
          threadId,
          messageId: MessageId.make(`runtime-layer-command-output-${key}`),
          text,
          attachments: [],
          modelSelection,
          ...(key === "queued" ? { outputSchema: { type: "object" } } : {}),
          dispatchMode,
        });
      }
      const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.status === "queued",
      )!;
      const edit = (key: string, text: string) =>
        orchestrator.dispatch({
          type: "queued-run.edit",
          commandId: CommandId.make(`runtime-layer-command-output-edit-${key}`),
          threadId,
          runId: queued.id,
          text,
        });
      const refused = yield* edit("goal", "/goal Review the changes").pipe(Effect.flip);
      assert.include(String(refused.cause), "cannot be asked for a result");
      yield* edit("prompt", "Return a verdict, briefly.");
    }),
  );

  it.effect("turns down a result submitted after a stop was requested", () =>
    Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectId = ProjectId.make("runtime-layer-stopped-output-project");
      const threadId = ThreadId.make("runtime-layer-stopped-output-thread");
      yield* projects.create({
        commandId: CommandId.make("runtime-layer-stopped-output-project-create"),
        projectId,
        title: "Stopped output project",
        workspaceRoot: "/tmp/runtime-layer-stopped-output-project",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-stopped-output-create"),
        threadId,
        projectId,
        title: "Stopped output",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("runtime-layer-stopped-output-message"),
        threadId,
        messageId: MessageId.make("runtime-layer-stopped-output-message"),
        text: "Return a verdict.",
        attachments: [],
        modelSelection,
        outputSchema: { type: "object" },
        dispatchMode: { type: "start_immediately" },
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      // The stop is asked for while the provider has not settled it, so the run is still active.
      const at = run.requestedAt;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}-interrupt-request`),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            occurredAt: at,
            payload: {
              id: TurnItemId.make(`${threadId}-interrupt-request`),
              type: "run_interrupt_request",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 90,
              status: "completed",
              title: "Interrupt requested",
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              message: "Stopped by user",
            },
          },
        ],
      });

      const rejected = yield* threadManagement
        .submitRunOutput({
          threadId,
          commandId: CommandId.make("runtime-layer-stopped-output-submit"),
          json: "{}",
        })
        .pipe(Effect.flip);
      assert.include(String((rejected as { cause?: unknown }).cause), "was stopped");
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.isUndefined(after.runs[0]?.output);
    }),
  );
});
