import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import { executorLayer as effectExecutorLayer } from "./EffectExecutor.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Layer from "effect/Layer";
import * as OrchestrationCommandReceipts from "./Layers/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "./Layers/OrchestrationEventStore.ts";
import { layer as providerSessionRuntimeLayer } from "../persistence/ProviderSessionRuntime.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { layer as agentSessionImporterLayer } from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import { layer as projectServiceLayer } from "../project/ProjectService.ts";
import { layer as projectSetupScriptRunnerLayer } from "../project/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { layer as checkpointCaptureServiceLayer } from "./CheckpointCaptureService.ts";
import { layer as checkpointServiceLayer } from "./CheckpointService.ts";
import { layer as checkpointRollbackServiceLayer } from "./CheckpointRollbackService.ts";
import { layer as commandPolicyLayer } from "./CommandPolicy.ts";
import { layerFromApplicationReceipts as commandReceiptStoreLayer } from "./CommandReceiptStore.ts";
import { layer as contextHandoffServiceLayer } from "./ContextHandoffService.ts";
import { layer as effectOutboxLayer } from "./EffectOutbox.ts";
import { layer as effectWorkerLayer } from "./EffectWorker.ts";
import { layerFromStores as eventSinkLayer } from "./EventSink.ts";
import { layerFromOrchestrationEventStore as eventStoreLayer } from "./EventStore.ts";
import { layer as idAllocatorLayer } from "./IdAllocator.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import { layer as orchestratorLayer } from "./Orchestrator.ts";
import { layer as projectionStoreLayer } from "./ProjectionStore.ts";
import { layer as projectionMaintenanceLayer } from "./ProjectionMaintenance.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { layerFromProviderInstanceRegistry as providerAdapterRegistryLayerFromProviderInstances } from "./ProviderAdapterRegistry.ts";
import { layer as providerContinuationRequestsLayer } from "./ProviderContinuationRequests.ts";
import { workerLive as providerContinuationWorkerLive } from "./ProviderContinuationService.ts";
import { layer as threadTitleRegenerationServiceLayer } from "./ThreadTitleRegenerationService.ts";
import { layer as providerEventIngestorLayer } from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { layer as providerSessionManagerLayer } from "./ProviderSessionManager.ts";
import { layer as providerRuntimeRecoveryLayer } from "./ProviderRuntimeRecoveryService.ts";
import { layer as providerSwitchServiceLayer } from "./ProviderSwitchService.ts";
import { layer as providerTurnControlServiceLayer } from "./ProviderTurnControlService.ts";
import { layer as threadWorktreeRestoreLayer } from "../workspace/restoreMissingWorktree.ts";
import { layer as providerTurnStartServiceLayer } from "./ProviderTurnStartService.ts";
import { layer as runExecutionServiceLayer } from "./RunExecutionService.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import {
  layer as runFinalizationServiceLayer,
  observerLive as runFinalizationObserverLive,
} from "./RunFinalizationService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { layer as runtimeRequestServiceLayer } from "./RuntimeRequestService.ts";
import { layerWithLegacyImporter as threadManagementServiceLayer } from "./ThreadManagementService.ts";
import { layer as threadLaunchServiceLayer } from "./ThreadLaunchService.ts";
import { layer as threadLifecycleServiceLayer } from "./ThreadLifecycleService.ts";
import { layer as threadForkServiceLayer } from "./ThreadForkService.ts";
import { layer as turnItemPositionStoreLayer } from "./TurnItemPositionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as JiraService from "../jira/JiraService.ts";
import * as WorkflowForgeLive from "../workflows/WorkflowForgeLive.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import { layer as scheduledTaskServiceLayer } from "../scheduledTasks/ScheduledTaskService.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";

/** The shared application event log and its command receipts. */
export const OrchestrationEventInfrastructureLayerLive = Layer.mergeAll(
  OrchestrationEventStore.OrchestrationEventStoreLive,
  OrchestrationCommandReceipts.OrchestrationCommandReceiptRepositoryLive,
);

const workspaceFoldersProvided = WorkspaceFolders.layer.pipe(Layer.provide(ProjectStore.layer));
const runtimePolicyProvided = RuntimePolicy.layerFromProjectStore.pipe(
  Layer.provide(Layer.merge(ProjectStore.layer, workspaceFoldersProvided)),
);

const eventStoreProvided = eventStoreLayer.pipe(
  Layer.provide(OrchestrationEventInfrastructureLayerLive),
);
const commandReceiptStoreProvided = commandReceiptStoreLayer.pipe(
  Layer.provide(OrchestrationEventInfrastructureLayerLive),
);

const storesLayer = Layer.mergeAll(
  OrchestrationEventInfrastructureLayerLive,
  eventStoreProvided,
  projectionStoreLayer,
  ProjectStore.layer,
  commandReceiptStoreProvided,
  effectOutboxLayer,
  turnItemPositionStoreLayer,
);

export const OrchestrationV2EventSinkLayerLive = eventSinkLayer.pipe(Layer.provide(storesLayer));
const eventSinkProvided = OrchestrationV2EventSinkLayerLive;
const projectionMaintenanceProvided = projectionMaintenanceLayer.pipe(Layer.provide(storesLayer));
const legacyV1ThreadImporterProvided = LegacyV1ThreadImporter.layer.pipe(
  Layer.provide(eventSinkProvided),
);

export const ProjectServiceLayerLive = projectServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      projectionStoreLayer,
      eventSinkProvided,
      idAllocatorLayer,
      legacyV1ThreadImporterProvided,
    ),
  ),
);

const providerEventIngestorProvided = providerEventIngestorLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      eventSinkProvided,
      idAllocatorLayer,
      projectionStoreLayer,
      ThreadCommandExecutor.layer,
    ),
  ),
);

const checkpointServiceProvided = checkpointServiceLayer.pipe(
  Layer.provide(Layer.merge(idAllocatorLayer, workspaceFoldersProvided)),
);
const contextHandoffServiceProvided = contextHandoffServiceLayer.pipe(
  Layer.provide(idAllocatorLayer),
);

const providerAdapterRegistryProvided = providerAdapterRegistryLayerFromProviderInstances;
const providerSwitchServiceProvided = providerSwitchServiceLayer.pipe(
  Layer.provide(providerAdapterRegistryProvided),
);

const commandOutputHubProvided = CommandOutputHub.layer.pipe(
  Layer.provide(Layer.mergeAll(eventSinkProvided, projectionStoreLayer)),
);

const providerSessionManagerProvided = providerSessionManagerLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      AgentPullRequestEnds.layer,
      providerAdapterRegistryProvided,
      commandOutputHubProvided,
      eventSinkProvided,
      idAllocatorLayer,
      providerEventIngestorProvided,
      projectionStoreLayer,
    ),
  ),
);

const runFinalizationObserverProvided = runFinalizationObserverLive.pipe(
  Layer.provide(Layer.mergeAll(projectionStoreLayer, ProjectStore.layer, eventSinkProvided)),
);

export const RunExecutionServiceLayerLive = runExecutionServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      // Memoized: the same instance the server browser reads agent turns from.
      PreviewAgentActivity.layer,
      checkpointServiceProvided,
      eventSinkProvided,
      idAllocatorLayer,
      providerEventIngestorProvided,
      runFinalizationObserverProvided,
    ),
  ),
);

const taskFoldersProvided = TaskFolders.layer.pipe(
  Layer.provide(Layer.merge(ProjectStore.layer, projectionStoreLayer)),
);
export const ProjectSetupScriptRunnerLayerLive = projectSetupScriptRunnerLayer.pipe(
  Layer.provide(WorktreeSetupTracker.layer),
  Layer.provide(ProjectServiceLayerLive),
);
const worktreeRestoreProvided = threadWorktreeRestoreLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      taskFoldersProvided,
      projectionStoreLayer,
      ProjectServiceLayerLive,
      ProjectSetupScriptRunnerLayerLive,
    ),
  ),
);
const providerTurnStartServiceProvided = providerTurnStartServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      contextHandoffServiceProvided,
      eventSinkProvided,
      idAllocatorLayer,
      projectionStoreLayer,
      providerSessionManagerProvided,
      RunExecutionServiceLayerLive,
      runtimePolicyProvided,
    ),
  ),
);

const providerTurnControlServiceProvided = providerTurnControlServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(projectionStoreLayer, providerSessionManagerProvided, eventSinkProvided),
  ),
);
const runtimeRequestServiceProvided = runtimeRequestServiceLayer.pipe(
  Layer.provide(Layer.merge(projectionStoreLayer, providerSessionManagerProvided)),
);
const checkpointCaptureServiceProvided = checkpointCaptureServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      checkpointServiceProvided,
      eventSinkProvided,
      idAllocatorLayer,
      projectionStoreLayer,
    ),
  ),
);
export const RunFinalizationServiceLayerLive = runFinalizationServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      checkpointCaptureServiceProvided,
      projectionStoreLayer,
      runFinalizationObserverProvided,
    ),
  ),
);

const orchestratorProvided = orchestratorLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      checkpointServiceProvided,
      commandPolicyLayer,
      storesLayer,
      eventSinkProvided,
      commandReceiptStoreProvided,
      contextHandoffServiceProvided,
      idAllocatorLayer,
      ProjectStore.layer,
      providerAdapterRegistryProvided,
      // Same layer reference as the continuation worker and the adapter
      // infrastructure so layer memoization yields one shared request queue.
      providerContinuationRequestsLayer,
      providerEventIngestorProvided,
      runtimePolicyProvided,
      providerSessionManagerProvided,
      providerSwitchServiceProvided,
      RunExecutionServiceLayerLive,
      threadForkServiceLayer,
    ),
  ),
);

const agentSessionImporterProvided = agentSessionImporterLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      AgentSessionScanner.layer,
      ProjectServiceLayerLive,
      orchestratorProvided,
      eventSinkProvided,
      idAllocatorLayer,
      providerSessionRuntimeLayer,
    ),
  ),
);

const threadManagementProvided = threadManagementServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      orchestratorProvided,
      legacyV1ThreadImporterProvided,
      providerSessionManagerProvided,
    ),
  ),
);
const managedProjectFoldersProvided = ManagedProjectFolders.layer.pipe(
  Layer.provide(ProjectServiceLayerLive),
);
const threadLaunchProvided = threadLaunchServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      taskFoldersProvided,
      ProjectServiceLayerLive,
      ProjectSetupScriptRunnerLayerLive,
      managedProjectFoldersProvided,
      threadManagementProvided,
      commandReceiptStoreProvided,
      idAllocatorLayer,
    ),
  ),
);
const threadLifecycleProvided = threadLifecycleServiceLayer.pipe(
  Layer.provide(threadManagementProvided),
);
const secretRequestsProvided = SecretRequests.layer.pipe(Layer.provide(threadManagementProvided));
const workflowsProvided = WorkflowRuntime.layer.pipe(
  Layer.provide(WorkflowForgeLive.layer),
  Layer.provide(JiraService.layer),
  Layer.provide(
    Layer.mergeAll(
      threadLaunchProvided,
      threadManagementProvided,
      orchestratorProvided,
      ProjectServiceLayerLive,
    ),
  ),
);
const scheduledTaskProvided = scheduledTaskServiceLayer.pipe(
  Layer.provide(
    Layer.mergeAll(threadLaunchProvided, threadManagementProvided, ProcessRunner.layer),
  ),
);
const providerContinuationWorkerProvided = providerContinuationWorkerLive.pipe(
  Layer.provide(
    Layer.mergeAll(providerContinuationRequestsLayer, threadManagementProvided, idAllocatorLayer),
  ),
);
const threadTitleRegenerationProvided = threadTitleRegenerationServiceLayer.pipe(
  Layer.provide(
    Layer.merge(threadManagementProvided, TextGeneration.layer).pipe(
      Layer.provideMerge(ProjectStore.layer),
    ),
  ),
);
const effectExecutorProvided = effectExecutorLayer.pipe(
  Layer.provide(runtimePolicyProvided),
  Layer.provide(
    Layer.mergeAll(
      RunFinalizationServiceLayerLive,
      checkpointRollbackServiceLayer,
      providerSessionManagerProvided,
      providerTurnControlServiceProvided,
      providerTurnStartServiceProvided,
      runtimeRequestServiceProvided,
      threadTitleRegenerationProvided,
      threadManagementProvided,
    ),
  ),
);
const effectWorkerProvided = effectWorkerLayer.pipe(
  Layer.provide(Layer.merge(storesLayer, effectExecutorProvided)),
);
const providerRuntimeRecoveryProvided = providerRuntimeRecoveryLayer.pipe(
  Layer.provide(
    Layer.mergeAll(effectWorkerProvided, eventSinkProvided, idAllocatorLayer).pipe(
      Layer.provideMerge(storesLayer),
    ),
  ),
);

export const OrchestrationV2LayerLive = Layer.mergeAll(
  // Expose the same memoized executor used by the orchestrator and provider
  // events. MCP settings writes revalidate the caller under that thread lock.
  ThreadCommandExecutor.layer,
  commandOutputHubProvided,
  orchestratorProvided,
  threadManagementProvided,
  effectWorkerProvided,
  providerSessionManagerProvided,
  providerRuntimeRecoveryProvided,
  projectionMaintenanceProvided,
  legacyV1ThreadImporterProvided,
);

export const OrchestrationV2ProductionLayerLive = Layer.mergeAll(
  eventSinkProvided,
  OrchestrationV2LayerLive.pipe(
    Layer.provide(Layer.merge(ProjectServiceLayerLive, scheduledTaskProvided)),
  ),
  ProjectServiceLayerLive,
  managedProjectFoldersProvided,
  taskFoldersProvided,
  threadLaunchProvided,
  threadLifecycleProvided,
  scheduledTaskProvided,
  workflowsProvided,
  secretRequestsProvided,
  UsageLimitRecoveryWorker.workerLive.pipe(
    Layer.provide(Layer.mergeAll(projectionStoreLayer, threadManagementProvided)),
  ),
  providerContinuationWorkerProvided,
  agentSessionImporterProvided,
).pipe(
  Layer.provide(worktreeRestoreProvided),
  Layer.provideMerge(providerAdapterRegistryProvided),
  Layer.provideMerge(providerContinuationRequestsLayer),
  Layer.provideMerge(storesLayer),
  Layer.provideMerge(WorktreeSetupTracker.layer),
  Layer.provideMerge(ProjectCloneTracker.layer),
  Layer.provide(Scheduler.layer),
  Layer.provideMerge(OrchestrationEventInfrastructureLayerLive),
);
