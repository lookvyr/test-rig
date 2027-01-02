import * as JiraService from "./jira/JiraService.ts";
import * as CaptainReplyReactor from "./orchestration-v2/CaptainReplyReactor.ts";
import * as DelegatedTaskQuestionReactor from "./orchestration-v2/DelegatedTaskQuestionReactor.ts";
import * as NativeAppIconResolver from "./assets/NativeAppIconResolver.ts";
import {
  ProjectServiceLayerLive,
  ProjectSetupScriptRunnerLayerLive,
} from "./orchestration-v2/runtimeLayer.ts";
import * as ProjectionStoreV2 from "./orchestration-v2/ProjectionStore.ts";
import { projectHttpApiLayer } from "./project/http.ts";
import * as ProviderContinuationRequests from "./orchestration-v2/ProviderContinuationRequests.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import { EnvironmentHttpApi } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "./background/HostPowerMonitor.ts";
import * as KeepAwake from "./background/KeepAwake.ts";
import * as ServerConfig from "./config.ts";
import {
  otlpTracesProxyRouteLayer,
  assetRouteLayer,
  attachmentUploadRouteLayer,
  serverEnvironmentHttpApiLayer,
  staticAndDevRouteLayer,
  browserApiCorsLayer,
  httpCompressionLayer,
} from "./http.ts";
import { fixPath } from "./os-jank.ts";
import { websocketRpcRouteLayer } from "./ws.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import { layerConfig as SqlitePersistenceLayerLive } from "./persistence/Layers/Sqlite.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import * as ProviderEventLoggers from "./provider/Layers/ProviderEventLoggers.ts";
import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "./checkpointing/CheckpointStore.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import * as TextGeneration from "./textGeneration/TextGeneration.ts";
import { ProviderInstanceRegistryHydrationLive } from "./provider/Layers/ProviderInstanceRegistryHydration.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import * as WorkflowWebhook from "./workflows/webhookRoute.ts";
import * as WorkflowMcpServer from "./mcp/WorkflowMcpServer.ts";
import * as McpHttpServer from "./mcp/McpHttpServer.ts";
import * as AppMcpOAuth from "./mcp/AppMcpOAuth.ts";
import * as AppMcpProxy from "./mcp/AppMcpProxy.ts";
import * as AppMcpAuth from "./mcp/AppMcpAuth.ts";
import * as McpSessionRegistry from "./mcp/McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./mcp/PreviewAutomationBroker.ts";
import * as PreviewManager from "./preview/Manager.ts";
import * as ServerBrowser from "./preview/ServerBrowser.ts";
import * as PreviewAgentActivity from "./preview/PreviewAgentActivity.ts";
import * as DesktopBrowserChannel from "./preview/DesktopBrowserChannel.ts";
import * as ServerBrowserStream from "./preview/ServerBrowserStream.ts";
import * as PreviewBrowser from "./preview/PreviewBrowser.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as GitManager from "./git/GitManager.ts";
import * as Keybindings from "./keybindings.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import { ProviderRegistryLive } from "./provider/Layers/ProviderRegistry.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as SkillLibrary from "./skills/SkillLibrary.ts";
import * as ToolsProjectScopes from "./skills/ToolsProjectScopes.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "./project/T3ProjectFileLoader.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as GitHubPullRequestWorkspace from "./sourceControl/GitHubPullRequestWorkspace.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as ProjectStoreV2 from "./orchestration-v2/ProjectStore.ts";
import * as WorkspaceFolders from "./workspace/WorkspaceFolders.ts";
import { ObservabilityLive } from "./observability/Layers/Observability.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import { authHttpApiLayer, environmentAuthenticatedAuthLayer } from "./auth/http.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as DesktopTelemetryReceiver from "./resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as NativeTelemetryClient from "./resourceTelemetry/NativeTelemetryClient.ts";
import * as ResourceAttribution from "./resourceTelemetry/ResourceAttribution.ts";
import * as ResourceMonitorBinary from "./resourceTelemetry/ResourceMonitorBinary.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import { OrchestrationV2ProductionLayerLive } from "./orchestration-v2/runtimeLayer.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "./pullRequest/PullRequestWatchService.ts";
import * as PullRequestProviderRegistry from "./pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "./pullRequest/PullRequestReadCache.ts";
import * as PullRequestFilesViewed from "./persistence/PullRequestFilesViewed.ts";
import * as SourceControlRateLimit from "./sourceControl/SourceControlRateLimit.ts";
import * as PullRequestSyncReactor from "./orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestWatchReactor from "./orchestration-v2/PullRequestWatchReactor.ts";
import * as ThreadPullRequestService from "./orchestration-v2/ThreadPullRequestService.ts";
import * as ThreadSettlementService from "./orchestration-v2/ThreadSettlementService.ts";
import * as PendingSettleScripts from "./orchestration-v2/PendingSettleScripts.ts";
import * as IdleCompactionService from "./orchestration-v2/IdleCompactionService.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ThreadSearch from "./orchestration-v2/ThreadSearch.ts";
import { acquireServerOwnership } from "./serverOwnership.ts";
import { makePersistedServerRuntimeState } from "./serverRuntimeState.ts";
import { pullRequestHttpApiLayer } from "./pullRequest/http.ts";
import { orchestrationHttpApiLayer } from "./orchestration-v2/http.ts";
import * as NetService from "@t3tools/shared/Net";
import { ServerActivation } from "./serverActivation.ts";

// Effect's default preemptive shutdown waits 20s before finalizing request scopes.
// T3's primary transport is long-lived WebSocket RPC, whose Effect scope finalizer
// already closes the websocket gracefully. Do not add an artificial drain before
// those finalizers get a chance to run.
const HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS = 0;
const ResourceAttributionLayerLive = ResourceAttribution.layer;
const ApplicationObservabilityLive = ObservabilityLive.pipe(
  Layer.provideMerge(ResourceAttributionLayerLive),
);

const PtyAdapterLive = Layer.unwrap(
  Effect.gen(function* () {
    if (typeof Bun !== "undefined") {
      const BunPtyAdapter = yield* Effect.promise(() => import("./terminal/BunPtyAdapter.ts"));
      return BunPtyAdapter.layer;
    } else {
      const NodePtyAdapter = yield* Effect.promise(() => import("./terminal/NodePtyAdapter.ts"));
      return NodePtyAdapter.layer;
    }
  }),
);

const ServerSettingsLayerLive = ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer));

const NativeTelemetryLayerLive = NativeTelemetryClient.layer.pipe(
  Layer.provide(ResourceMonitorBinary.layer),
);
const DesktopTelemetryReceiverLayerLive = DesktopTelemetryReceiver.layer.pipe(
  Layer.provideMerge(ServerSettingsLayerLive),
);

const ResourceTelemetryLayerLive = ResourceTelemetry.layer.pipe(
  Layer.provideMerge(NativeTelemetryLayerLive),
  Layer.provideMerge(DesktopTelemetryReceiverLayerLive),
);

const HostPowerMonitorLayerLive = HostPowerMonitor.layer.pipe(
  Layer.provide(DesktopTelemetryReceiverLayerLive),
);

const BackgroundLayerLive = BackgroundPolicy.layer.pipe(
  Layer.provide(HostPowerMonitorLayerLive),
  Layer.provideMerge(ServerSettingsLayerLive),
);

const ResourceDiagnosticsLayerLive = Layer.mergeAll(
  ResourceTelemetryLayerLive,
  ProcessDiagnostics.layer.pipe(Layer.provide(ResourceTelemetryLayerLive)),
  ProcessResourceMonitor.layer.pipe(Layer.provide(ResourceTelemetryLayerLive)),
);

const HttpServerLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    if (typeof Bun !== "undefined") {
      const BunHttpServer = yield* Effect.promise(
        () => import("@effect/platform-bun/BunHttpServer"),
      );
      return BunHttpServer.layer({
        port: config.port,
        hostname: config.host ?? "127.0.0.1",
        gracefulShutdownTimeout: HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS,
        websocket: {
          // Negotiate permessage-deflate with clients that offer it; clients
          // that don't still get uncompressed frames on their connection. A
          // dedicated compressor keeps a per-connection sliding window
          // (context takeover) so the compression dictionary is shared across
          // server-to-client frames. Decompression uses the shared
          // decompressor: uWebSockets' dedicated decompressor path can abort
          // connections (close 1006) on valid DEFLATE input — see
          // https://github.com/uNetworking/uWebSockets.js/issues/633.
          perMessageDeflate: {
            compress: "dedicated",
            decompress: "shared",
          },
        },
      });
    } else {
      const [NodeHttpServer, NodeHttp] = yield* Effect.all([
        Effect.promise(() => import("@effect/platform-node/NodeHttpServer")),
        Effect.promise(() => import("node:http")),
      ]);
      return NodeHttpServer.layer(NodeHttp.createServer, {
        host: config.host ?? "127.0.0.1",
        port: config.port,
        gracefulShutdownTimeout: HTTP_PREEMPTIVE_SHUTDOWN_GRACE_MS,
        // Negotiate permessage-deflate with clients that offer it; clients
        // that don't still get uncompressed frames on their connection.
        // Context takeover stays enabled (ws default) so the compression
        // window is shared across frames — that also makes small frames cheap
        // to compress, so no size threshold is set (ws only honors
        // `threshold` when context takeover is disabled).
        websocket: { perMessageDeflate: true },
      });
    }
  }),
);

const PlatformServicesLive = Layer.unwrap(
  Effect.gen(function* () {
    if (typeof Bun !== "undefined") {
      const { layer } = yield* Effect.promise(() => import("@effect/platform-bun/BunServices"));
      return layer;
    } else {
      const { layer } = yield* Effect.promise(() => import("@effect/platform-node/NodeServices"));
      return layer;
    }
  }),
).pipe(Layer.merge(NodeCrypto.layer));

const PersistenceLayerLive = Layer.empty.pipe(Layer.provideMerge(SqlitePersistenceLayerLive));

const VcsDriverRegistryLayerLive = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProjectConfig.layer),
);

const SourceControlProviderRegistryLayerLive = SourceControlProviderRegistry.layer.pipe(
  Layer.provideMerge(GitHubCli.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsDriverRegistryLayerLive),
);

const GitManagerLayerLive = GitManager.layer.pipe(
  Layer.provideMerge(ProjectSetupScriptRunnerLayerLive),
  Layer.provideMerge(ProjectServiceLayerLive),
  Layer.provideMerge(ProjectionStoreV2.layer),
  Layer.provideMerge(ProjectStoreV2.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(SourceControlProviderRegistryLayerLive),
  Layer.provideMerge(TextGeneration.layer),
);

const GitLayerLive = Layer.empty.pipe(
  Layer.provideMerge(GitManagerLayerLive),
  Layer.provideMerge(GitVcsDriver.layer),
);

const GitWorkflowLayerLive = GitWorkflowService.layer.pipe(
  Layer.provideMerge(VcsDriverRegistryLayerLive),
  Layer.provideMerge(GitLayerLive),
);

const SourceControlRepositoryServiceLayerLive = SourceControlRepositoryService.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(SourceControlProviderRegistryLayerLive),
);

const ReviewLayerLive = ReviewService.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsDriverRegistryLayerLive),
);

const VcsLayerLive = Layer.empty.pipe(
  Layer.provideMerge(VcsProjectConfig.layer),
  Layer.provideMerge(VcsDriverRegistryLayerLive),
  Layer.provideMerge(VcsProvisioningService.layer.pipe(Layer.provide(VcsDriverRegistryLayerLive))),
  Layer.provideMerge(GitWorkflowLayerLive),
  Layer.provideMerge(ReviewLayerLive),
  Layer.provideMerge(SourceControlRepositoryServiceLayerLive),
  Layer.provideMerge(
    GitHubPullRequestWorkspace.layer.pipe(
      Layer.provide(GitHubCli.layer),
      Layer.provide(SourceControlProviderRegistryLayerLive),
    ),
  ),
  Layer.provideMerge(
    VcsStatusBroadcaster.layer.pipe(
      Layer.provide(GitWorkflowLayerLive),
      Layer.provide(
        VcsStatusBroadcaster.layerAutoPullPolicy.pipe(
          Layer.provide(ProjectStoreV2.layer),
          Layer.provide(ServerSettingsLayerLive),
        ),
      ),
    ),
  ),
);

const CheckpointingLayerLive = Layer.empty.pipe(
  Layer.provideMerge(CheckpointStore.layer.pipe(Layer.provide(VcsDriverRegistryLayerLive))),
);

const PortScannerLayerLive = PortScanner.layer.pipe(Layer.provide(ProcessRunner.layer));

const TerminalLayerLive = TerminalManager.layer.pipe(
  Layer.provide(PtyAdapterLive),
  Layer.provide(PortScannerLayerLive),
);

const PreviewLayerLive = Layer.empty.pipe(
  Layer.provideMerge(PreviewManager.layer),
  Layer.provideMerge(PortScannerLayerLive),
);

const WorkspaceEntriesLayerLive = WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer));

const WorkspaceFileSystemLayerLive = WorkspaceFileSystem.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntriesLayerLive),
);

const WorkspaceLayerLive = Layer.mergeAll(
  WorkspacePaths.layer,
  WorkspaceEntriesLayerLive,
  WorkspaceFileSystemLayerLive,
  WorkspaceFolders.layer.pipe(Layer.provide(ProjectStoreV2.layer)),
);

const ProjectFaviconResolverLayerLive = ProjectFaviconResolver.layer.pipe(
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(T3ProjectFileLoader.layer),
);

const AuthLayerLive = EnvironmentAuth.layer.pipe(
  Layer.provideMerge(PersistenceLayerLive),
  Layer.provide(ServerSecretStore.layer),
);

const PullRequestServiceLive = PullRequestService.layer.pipe(
  Layer.provide(PullRequestProviderRegistry.layer),
  Layer.provide(PullRequestFilesViewed.layer),
  Layer.provide(PullRequestReadCache.layer),
  Layer.provide(SourceControlProviderRegistryLayerLive),
  Layer.provide(SourceControlRateLimit.layer),
  Layer.provide(ProjectServiceLayerLive),
  Layer.provide(ServerSettingsLayerLive),
);

const OrchestrationWorkersLive = Layer.mergeAll(
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* (yield* CaptainReplyReactor.CaptainReplyReactor).start();
    }),
  ).pipe(Layer.provide(CaptainReplyReactor.layer)),
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* (yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor).start();
    }),
  ).pipe(Layer.provide(DelegatedTaskQuestionReactor.layer)),
  Layer.effectDiscard(
    ThreadSettlementService.make.pipe(Effect.flatMap((service) => service.start())),
  ),
  Layer.effectDiscard(
    IdleCompactionService.make.pipe(Effect.flatMap((service) => service.start())),
  ),
  Layer.effectDiscard(
    ThreadPullRequestService.make.pipe(Effect.flatMap((service) => service.start())),
  ),
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* (yield* PullRequestSyncReactor.PullRequestSyncReactor).start();
    }),
  ).pipe(Layer.provideMerge(PullRequestSyncReactor.layer)),
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* (yield* PullRequestWatchReactor.PullRequestWatchReactor).start();
    }),
  ).pipe(Layer.provide(PullRequestWatchReactor.layer)),
).pipe(
  Layer.provide(PullRequestServiceLive),
  Layer.provide(ProjectionStoreV2.layer),
  Layer.provide(ProjectStoreV2.layer),
);

const RuntimeCoreDependenciesLive = Layer.mergeAll(
  OrchestrationWorkersLive.pipe(Layer.provideMerge(OrchestrationV2ProductionLayerLive)),
  ThreadSearch.layer,
)
  .pipe(
    // Core Services
    Layer.provideMerge(PullRequestServiceLive),
    Layer.provideMerge(McpSessionRegistry.layer),
    Layer.provideMerge(NativeAppIconResolver.layer),
    Layer.provideMerge(ServerSettingsLayerLive),
    Layer.provideMerge(CheckpointingLayerLive),
    Layer.provideMerge(SourceControlProviderRegistryLayerLive),
    Layer.provideMerge(GitLayerLive),
    Layer.provideMerge(VcsLayerLive),
    Layer.provideMerge(SourceControlRepositoryServiceLayerLive),
    Layer.provideMerge(ProjectEnrichmentService.layer),
    Layer.provideMerge(Layer.mergeAll(TerminalLayerLive, PreviewLayerLive)),
    Layer.provideMerge(
      ToolsProjectScopes.layer.pipe(
        Layer.provide(ProjectStoreV2.layer),
        Layer.provide(ProcessRunner.layer),
      ),
    ),
    Layer.provideMerge(PendingSettleScripts.layer),
    Layer.provideMerge(PersistenceLayerLive),
    Layer.provideMerge(Keybindings.layer),
  )
  .pipe(
    Layer.provideMerge(ProviderRegistryLive),
    // The instance registry is the new routing keystone — text generation,
    // adapter lookup, and runtime ingestion all resolve `ProviderInstanceId`
    // through this layer. Built-in drivers come from `BUILT_IN_DRIVERS`;
    // `providerInstances` hydration merges `settings.providers.<kind>`
    // with explicit `providerInstances` entries on boot.
    Layer.provideMerge(
      // Memoized: the same scanner terminals and the preview panel read.
      ProviderInstanceRegistryHydrationLive.pipe(Layer.provide(PortScannerLayerLive)),
    ),
    // Shared native/canonical NDJSON writers used by both the per-instance
    // drivers (native stream, written from inside each `<X>Adapter`) and
    // `ProviderService` (canonical stream, written after event normalization).
    // Provided once at the runtime level so every consumer sees the same
    // logger instances.
    Layer.provideMerge(ProviderEventLoggers.layer),
    Layer.provideMerge(ProviderContinuationRequests.layer),
    Layer.provideMerge(WorkspaceLayerLive),
    Layer.provideMerge(SkillLibrary.layer),
  )
  .pipe(
    Layer.provideMerge(ProjectFaviconResolverLayerLive),
    Layer.provideMerge(RepositoryIdentityResolver.layer),
    Layer.provideMerge(ServerEnvironment.layer),
    Layer.provideMerge(AuthLayerLive),
    Layer.provideMerge(ServerSecretStore.layer),
  );

const RuntimeDependenciesLive = Layer.mergeAll(
  PullRequestWatchService.layer,
  CheckpointDiffQuery.layer,
  StorageCleanup.layer,
  KeepAwake.layer,
).pipe(
  Layer.provideMerge(RuntimeCoreDependenciesLive),
  // Misc.
  Layer.provideMerge(ProviderContinuationRequests.layer),
  Layer.provideMerge(BackgroundLayerLive),
  Layer.provideMerge(ResourceDiagnosticsLayerLive),
  Layer.provideMerge(TraceDiagnostics.layer),
  Layer.provideMerge(AnalyticsService.layer),
  Layer.provideMerge(ExternalLauncher.layer),
  Layer.provideMerge(ServerLifecycleEvents.layer),
  Layer.provide(NetService.layer),
);

const commandReadinessLayer = HttpRouter.middleware(
  (httpEffect) =>
    Effect.flatMap(ServerRuntimeStartup.ServerRuntimeStartup, (startup) =>
      startup.awaitCommandReady.pipe(Effect.orDie, Effect.andThen(httpEffect)),
    ),
  { global: true },
);

// Escaped delegate and MCP handoff IDs can exceed the router's 100-character segment limit.
export const HTTP_ROUTER_CONFIG = { maxParamLength: 512 } as const;

export const makeRoutesLayer = Layer.mergeAll(
  Layer.mergeAll(
    HttpApiBuilder.layer(EnvironmentHttpApi).pipe(
      Layer.provide(authHttpApiLayer),
      Layer.provide(WorkflowWebhook.layer),
      Layer.provide(orchestrationHttpApiLayer),
      Layer.provide(pullRequestHttpApiLayer),
      Layer.provide(projectHttpApiLayer),
      Layer.provide(serverEnvironmentHttpApiLayer),
      Layer.provide(environmentAuthenticatedAuthLayer),
    ),
    otlpTracesProxyRouteLayer,
    assetRouteLayer.pipe(Layer.provide(ProjectionStoreV2.layer)),
    attachmentUploadRouteLayer,
    staticAndDevRouteLayer,
    websocketRpcRouteLayer,
    ServerBrowserStream.routeLayer,
  ),
  WorkflowMcpServer.layer,
  McpHttpServer.layer.pipe(Layer.provide(McpSessionRegistry.layer)),
  AppMcpProxy.layer.pipe(Layer.provide(McpSessionRegistry.layer)),
  AppMcpAuth.callbackLayer,
).pipe(
  Layer.provide(
    ServerBrowser.layer.pipe(
      Layer.provide(PreviewBrowser.layer),
      // PreviewAgentActivity is memoized with the instance run execution reports to.
      Layer.provide(Layer.merge(DesktopBrowserChannel.layer, PreviewAgentActivity.layer)),
    ),
  ),
  Layer.provide(JiraService.layer),
  Layer.provide(PreviewAutomationBroker.layer),
  Layer.provide(AppMcpOAuth.layer.pipe(Layer.provide(ServerSecretStore.layer))),
  Layer.provide(commandReadinessLayer),
  Layer.provide(browserApiCorsLayer),
  Layer.provide(httpCompressionLayer),
);

export const makeServerLayer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    // The enclosing layer outlives all database connections, reactors and finalizers.
    const owner = yield* acquireServerOwnership(config.serverRuntimeStatePath);
    const activation = yield* Deferred.make<void>();
    const awaitActivation = Deferred.await(activation);
    const activationLayer = Layer.succeed(ServerActivation, awaitActivation);
    const runtimeStateParked = yield* Deferred.make<void>();
    const routesReady = yield* Deferred.make<void>();

    yield* fixPath();

    const httpListeningLayer = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* HttpServer.HttpServer;
        const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
        yield* startup.markHttpListening;
      }),
    );
    const runtimeStateLayer = Layer.effectDiscard(
      Effect.gen(function* () {
        yield* Deferred.succeed(runtimeStateParked, undefined);
        yield* awaitActivation;
        const { address } = yield* HttpServer.HttpServer;
        if (typeof address === "string" || !("port" in address)) return;
        const state = yield* makePersistedServerRuntimeState({ config, port: address.port });
        yield* owner
          .publish(state)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to persist server runtime state", { cause }),
            ),
          );
      }),
    );
    const runtimeServicesLive = ServerRuntimeStartup.layerWithOptions({
      activate: Deferred.succeed(activation, undefined).pipe(Effect.asVoid),
      abort: (error) => Deferred.die(activation, error).pipe(Effect.asVoid),
      awaitAuxiliaryParked: Effect.all(
        [Deferred.await(runtimeStateParked), Deferred.await(routesReady)],
        { concurrency: "unbounded" },
      ).pipe(Effect.asVoid),
    }).pipe(Layer.provideMerge(RuntimeDependenciesLive));

    const routesLayer = HttpRouter.serve(makeRoutesLayer, {
      routerConfig: HTTP_ROUTER_CONFIG,
      disableLogger: !config.logWebSocketEvents,
    }).pipe(Layer.tap(() => Deferred.succeed(routesReady, undefined).pipe(Effect.orDie)));
    const serverApplicationLayer = Layer.mergeAll(
      routesLayer,
      httpListeningLayer,
      runtimeStateLayer,
    );

    return serverApplicationLayer.pipe(
      Layer.provideMerge(runtimeServicesLive),
      Layer.provide(activationLayer),
      Layer.provideMerge(HttpServerLive),
      Layer.provide(ApplicationObservabilityLive),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(VcsProcess.layer),
      Layer.provideMerge(PlatformServicesLive),
    );
  }),
);

// The CLI supplies configuration.
export const runServer = Layer.launch(makeServerLayer);
