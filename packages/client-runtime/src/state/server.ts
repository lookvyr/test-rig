import {
  type EnvironmentId,
  type ServerConfig,
  type ServerConfigStreamEvent,
  type ServerLifecycleWelcomePayload,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  applyWorkflowRunsUpdate,
  type WorkflowRunsAboutInput,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts/workflow";
import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  type WorkflowRunNode,
  workflowRunRefreshKey,
} from "../workflows.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentSubscriptionAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import { subscribe, type EnvironmentRpcInput } from "../rpc/client.ts";
import { followStreamInEnvironment } from "./runtime.ts";

export interface ServerConfigProjection {
  readonly config: ServerConfig;
  readonly latestEvent: ServerConfigStreamEvent;
  readonly source: "cache" | "live";
}

export function applyServerConfigProjection(
  current: Option.Option<ServerConfigProjection>,
  event: ServerConfigStreamEvent,
): Option.Option<ServerConfigProjection> {
  switch (event.type) {
    case "snapshot":
      return Option.some({
        config: event.config,
        latestEvent: event,
        source: "live",
      });
    case "keybindingsUpdated":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          keybindings: event.payload.keybindings,
          issues: event.payload.issues,
        },
        latestEvent: event,
        source: "live",
      }));
    case "providerStatuses":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          providers: event.payload.providers,
        },
        latestEvent: event,
        source: "live",
      }));
    case "settingsUpdated":
      return Option.map(current, (projection) => ({
        config: {
          ...projection.config,
          settings: event.payload.settings,
        },
        latestEvent: event,
        source: "live",
      }));
  }
}

export function projectServerConfig(
  current: Option.Option<ServerConfigProjection>,
  event: ServerConfigStreamEvent,
): readonly [Option.Option<ServerConfigProjection>, ReadonlyArray<ServerConfigProjection>] {
  const next = applyServerConfigProjection(current, event);
  return [next, Option.toArray(next)];
}

const cachedConfigSnapshotEvent = (config: ServerConfig): ServerConfigStreamEvent => ({
  version: 1,
  type: "snapshot",
  config,
});

/**
 * Keeps a complete server configuration available during reconnects. Server
 * config carries the provider/model catalogue used by task creation, so it is
 * useful—and safe—to retain after a transport session ends.
 */
export const makeEnvironmentServerConfigState = Effect.fn("EnvironmentServerConfigState.make")(
  function* () {
    const supervisor = yield* EnvironmentSupervisor;
    const cache = yield* EnvironmentCacheStore;
    const environmentId = supervisor.target.environmentId;
    const cachedConfig = yield* cache.loadServerConfig(environmentId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not load cached server configuration.").pipe(
          Effect.annotateLogs({
            environmentId,
            ...safeErrorLogAttributes(error),
          }),
          Effect.as(Option.none<ServerConfig>()),
        ),
      ),
    );
    const state = yield* SubscriptionRef.make<Option.Option<ServerConfigProjection>>(
      Option.map(cachedConfig, (config) => ({
        config,
        latestEvent: cachedConfigSnapshotEvent(config),
        source: "cache" as const,
      })),
    );
    const persistence = yield* Queue.sliding<ServerConfig>(1);
    const pendingPersistence = yield* Ref.make<Option.Option<ServerConfig>>(Option.none());

    const persist = Effect.fn("EnvironmentServerConfigState.persist")(function* (
      config: ServerConfig,
    ) {
      return yield* cache.saveServerConfig(environmentId, config).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Could not persist cached server configuration.").pipe(
            Effect.annotateLogs({
              environmentId,
              ...safeErrorLogAttributes(error),
            }),
            Effect.as(false),
          ),
        ),
      );
    });

    const persistPending = Effect.fn("EnvironmentServerConfigState.persistPending")(function* (
      config: ServerConfig,
    ) {
      if (!(yield* persist(config))) {
        return;
      }
      yield* Ref.update(pendingPersistence, (pending) =>
        Option.isSome(pending) && pending.value === config ? Option.none() : pending,
      );
    });

    yield* Stream.fromQueue(persistence).pipe(
      Stream.debounce("500 millis"),
      Stream.runForEach(persistPending),
      Effect.forkScoped,
    );

    yield* subscribe(WS_METHODS.subscribeServerConfig, {}).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const next = applyServerConfigProjection(yield* SubscriptionRef.get(state), event);
          if (Option.isNone(next)) {
            return;
          }
          yield* Ref.set(pendingPersistence, Option.some(next.value.config));
          yield* SubscriptionRef.set(state, next);
          yield* Queue.offer(persistence, next.value.config);
        }),
      ),
      Effect.forkScoped,
    );

    yield* Effect.addFinalizer(() =>
      Ref.get(pendingPersistence).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (config) => persist(config).pipe(Effect.asVoid),
          }),
        ),
      ),
    );

    return state;
  },
);

export function serverConfigStateChanges(environmentId: EnvironmentId) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentServerConfigState().pipe(
        Effect.map((state) =>
          SubscriptionRef.changes(state).pipe(
            Stream.filterMap((projection) =>
              Option.match(projection, {
                onNone: () => Result.failVoid,
                onSome: (value) => Result.succeed(value),
              }),
            ),
          ),
        ),
      ),
    ),
  );
}

export function projectServerWelcome(
  current: Option.Option<ServerLifecycleWelcomePayload>,
  event: {
    readonly type: "welcome" | "ready";
    readonly payload: unknown;
  },
): readonly [
  Option.Option<ServerLifecycleWelcomePayload>,
  ReadonlyArray<ServerLifecycleWelcomePayload>,
] {
  if (event.type !== "welcome") {
    return [current, []];
  }
  const welcome = event.payload as ServerLifecycleWelcomePayload;
  return [Option.some(welcome), [welcome]];
}

export function resolveServerConfigValue(
  projection: ServerConfigProjection | null,
  initialConfig: ServerConfig | null,
): ServerConfig | null {
  if (
    projection?.source === "live" &&
    (initialConfig === null ||
      projection.config.environment.serverVersion === initialConfig.environment.serverVersion)
  ) {
    return projection.config;
  }
  return initialConfig ?? projection?.config ?? null;
}

export function createServerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | EnvironmentCacheStore | R, E>,
  options: {
    readonly initialConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
  },
) {
  const workflowsLive = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:server:workflows:live",
    // Asks for what changed after the first list; a server older than that sends whole lists.
    subscribe: (input: EnvironmentRpcInput<typeof WS_METHODS.workflowsSubscribe>) =>
      subscribe(WS_METHODS.workflowsSubscribe, { ...input, changes: true }).pipe(
        Stream.mapAccum(
          (): WorkflowRunsSnapshot | undefined => undefined,
          (snapshot, update) => {
            const next = applyWorkflowRunsUpdate(snapshot, update);
            return [next, [next]] as const;
          },
        ),
      ),
  });
  const liveWorkflowSnapshot = (environmentId: EnvironmentId) => {
    const live = workflowsLive({ environmentId, input: {} });
    return (get: Atom.AtomContext) => Option.getOrUndefined(AsyncResult.value(get(live)));
  };
  // Keyed by a JSON array of environment ids, like the compaction notice, to read them as one.
  const workflowsLiveAcross = Atom.family((environmentIdsKey: string) => {
    const sources = (JSON.parse(environmentIdsKey) as EnvironmentId[]).map((environmentId) => ({
      environmentId,
      atom: workflowsLive({ environmentId, input: {} }),
    }));
    return Atom.make((get) =>
      sources.map(({ environmentId, atom }) => ({ environmentId, result: get(atom) })),
    ).pipe(Atom.withLabel(`environment-data:server:workflows:live-across:${environmentIdsKey}`));
  });
  // One change of a run or file at a time per target, so a double click does not act twice.
  const workflowRunConcurrency = {
    mode: "singleFlight" as const,
    key: ({ environmentId, input }: { environmentId: EnvironmentId; input: { runId: string } }) =>
      JSON.stringify([environmentId, input.runId]),
  };
  const workflowDefinitionScheduler = createAtomCommandScheduler();
  const workflowDefinitionConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: EnvironmentId; input: { name: string } }) =>
      JSON.stringify([environmentId, input.name]),
  };
  const workflowRunsAbout = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:workflows:about",
    tag: WS_METHODS.workflowsAbout,
  });
  // Runs are keyed by the item, not a project, so any machine's automations may have touched it.
  const workflowRunsAboutEverywhere = Atom.family(
    ({
      environmentIds,
      input,
    }: {
      readonly environmentIds: ReadonlyArray<EnvironmentId>;
      readonly input: WorkflowRunsAboutInput;
    }) =>
      Atom.make((get): ReadonlyArray<WorkflowRunAboutRow> =>
        environmentIds.flatMap((environmentId) => {
          const about = AsyncResult.getOrElse(
            get(workflowRunsAbout({ environmentId, input })),
            () => null,
          );
          if (about === null) return [];
          return allWorkflowRunNodes(groupWorkflowRuns([], about.runs, about.questions)).map(
            (node) => ({ environmentId, node }),
          );
        }),
      ).pipe(Atom.withLabel("environment-data:server:workflows:about-everywhere")),
  );

  const configScheduler = createAtomCommandScheduler();
  const configConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const configProjectionFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom(serverConfigStateChanges(environmentId))
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:config-projection:${environmentId}`),
      ),
  );
  const configProjection = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerConfig>;
  }) => configProjectionFamily(target.environmentId);
  const emptyConfigAtom = Atom.make<ServerConfig | null>(null).pipe(
    Atom.withLabel("environment-data:server:config:empty"),
  );
  const configValueAtom = Atom.family((environmentId: EnvironmentId | null) => {
    if (environmentId === null) {
      return emptyConfigAtom;
    }
    return Atom.make((get): ServerConfig | null => {
      const projection = Option.getOrNull(
        AsyncResult.value(get(configProjection({ environmentId, input: {} }))),
      );
      return resolveServerConfigValue(
        projection,
        get(options.initialConfigValueAtom(environmentId)),
      );
    }).pipe(Atom.withLabel(`environment-data:server:config:${environmentId}`));
  });
  const settingsValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.settings ?? null).pipe(
      Atom.withLabel(`environment-data:server:settings:${environmentId}`),
    ),
  );
  const providersValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(configValueAtom(environmentId))?.providers ?? null).pipe(
      Atom.withLabel(`environment-data:server:providers:${environmentId}`),
    ),
  );

  const listSkillLibrary = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:skill-library:list",
    tag: WS_METHODS.skillLibraryList,
  });
  const readSkillLibrary = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:skill-library:read",
    tag: WS_METHODS.skillLibraryRead,
  });
  const skillLibraryRevision = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.keepAlive),
  );

  return {
    listToolsProjectScopes: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:tools-project-scopes:list",
      tag: WS_METHODS.toolsProjectScopesList,
    }),
    listSkillLibrary,
    readSkillLibrary,
    readSkillLibrarySource: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:skill-library:source",
      tag: WS_METHODS.skillLibraryReadSource,
    }),
    upsertSkillLibrary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:skill-library:upsert",
      tag: WS_METHODS.skillLibraryUpsert,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: ({ environmentId, input }, registry) =>
        Effect.sync(() => {
          registry.refresh(listSkillLibrary({ environmentId, input: {} }));
          registry.update(skillLibraryRevision(environmentId), (revision) => revision + 1);
          if (input.id)
            registry.refresh(readSkillLibrary({ environmentId, input: { id: input.id } }));
        }),
    }),
    deleteSkillLibrary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:skill-library:delete",
      tag: WS_METHODS.skillLibraryDelete,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => {
          registry.refresh(listSkillLibrary({ environmentId, input: {} }));
          registry.update(skillLibraryRevision(environmentId), (revision) => revision + 1);
        }),
    }),
    importSkillLibrary: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:skill-library:import",
      tag: WS_METHODS.skillLibraryImport,
      scheduler: configScheduler,
      concurrency: configConcurrency,
      onSuccess: ({ environmentId }, registry) =>
        Effect.sync(() => {
          registry.refresh(listSkillLibrary({ environmentId, input: {} }));
          registry.update(skillLibraryRevision(environmentId), (revision) => revision + 1);
        }),
    }),
    listMcpRuntimeStatuses: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:mcp-runtime:list",
      tag: WS_METHODS.mcpRuntimeList,
      staleTimeMs: 0,
    }),
    reconnectMcpServer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-runtime:reconnect",
      tag: WS_METHODS.mcpRuntimeReconnect,
    }),
    authenticateMcpServer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-runtime:authenticate",
      tag: WS_METHODS.mcpRuntimeAuthenticate,
    }),
    listMcpOAuthStatuses: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:mcp-oauth:list",
      tag: WS_METHODS.mcpOAuthList,
      staleTimeMs: 0,
    }),
    beginMcpOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-oauth:begin",
      tag: WS_METHODS.mcpOAuthBegin,
    }),
    completeMcpOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-oauth:complete",
      tag: WS_METHODS.mcpOAuthComplete,
    }),
    signOutMcpOAuth: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:mcp-oauth:sign-out",
      tag: WS_METHODS.mcpOAuthSignOut,
    }),
    workflowCounts: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:workflows:counts",
      tag: WS_METHODS.workflowsCounts,
    }),
    workflowsLive,
    workflowsLiveAcross,
    workflowRun: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:run",
      tag: WS_METHODS.workflowsGet,
      refreshTrigger: ({ environmentId, input }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => workflowRunRefreshKey(snapshot(get), input.runId));
      },
      isFinal: (detail) => detail.run.endedAt !== null,
    }),
    workflowRunsAbout,
    workflowRunsAboutEverywhere,
    // Read again whenever the server loads the files or finds them wrong, which `revision` says.
    workflowDefinition: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:definition",
      tag: WS_METHODS.workflowsGetDefinition,
      refreshTrigger: ({ environmentId }) => {
        const snapshot = liveWorkflowSnapshot(environmentId);
        return Atom.make((get) => snapshot(get)?.definition?.revision);
      },
    }),
    answerWorkflowQuestion: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:answer",
      tag: WS_METHODS.workflowsAnswer,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.runId, input.name]),
      },
    }),
    resumeWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:resume",
      tag: WS_METHODS.workflowsResume,
      concurrency: workflowRunConcurrency,
    }),
    cancelWorkflowRun: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:cancel",
      tag: WS_METHODS.workflowsCancel,
      concurrency: workflowRunConcurrency,
    }),
    // Saves and deletes of one file go one after another: each carries its own text.
    saveWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:save-definition",
      tag: WS_METHODS.workflowsSaveDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: workflowDefinitionConcurrency,
    }),
    deleteWorkflowDefinition: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:delete-definition",
      tag: WS_METHODS.workflowsDeleteDefinition,
      scheduler: workflowDefinitionScheduler,
      concurrency: workflowDefinitionConcurrency,
    }),
    scheduledTasksLive: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:scheduled-tasks:live",
      tag: WS_METHODS.scheduledTasksSubscribe,
    }),
    configValueAtom,
    settingsValueAtom,
    providersValueAtom,
    databaseStorage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:database-storage",
      tag: WS_METHODS.serverGetDatabaseStorage,
      staleTimeMs: 0,
    }),
    storageCleanupReport: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:storage-cleanup-report",
      tag: WS_METHODS.serverGetStorageCleanupReport,
    }),
    runStorageCleanup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:run-storage-cleanup",
      tag: WS_METHODS.serverRunStorageCleanup,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    traceDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:trace-diagnostics",
      tag: WS_METHODS.serverGetTraceDiagnostics,
    }),
    processDiagnostics: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-diagnostics",
      tag: WS_METHODS.serverGetProcessDiagnostics,
    }),
    processResourceHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:process-resource-history",
      tag: WS_METHODS.serverGetProcessResourceHistory,
    }),
    resourceTelemetry: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry",
      tag: WS_METHODS.subscribeResourceTelemetry,
      idleTtlMs: 0,
    }),
    resourceTelemetryHistory: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:resource-telemetry-history",
      tag: WS_METHODS.serverGetResourceTelemetryHistory,
      staleTimeMs: 5_000,
    }),
    configProjection,
    welcome: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:server:welcome",
      tag: WS_METHODS.subscribeServerLifecycle,
      transform: (stream) =>
        stream.pipe(
          Stream.mapAccum(Option.none<ServerLifecycleWelcomePayload>, projectServerWelcome),
        ),
    }),
    providerWorkspaceCatalog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:provider-workspace-catalog",
      tag: WS_METHODS.serverGetProviderWorkspaceCatalog,
      refreshSignal: skillLibraryRevision,
      staleTimeMs: 30_000,
      idleTtlMs: 30_000,
    }),
    refreshProviders: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:refresh-providers",
      tag: WS_METHODS.serverRefreshProviders,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
    updateProvider: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:update-provider",
      tag: WS_METHODS.serverUpdateProvider,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    upsertKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:upsert-keybinding",
      tag: WS_METHODS.serverUpsertKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    removeKeybinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:remove-keybinding",
      tag: WS_METHODS.serverRemoveKeybinding,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Off the config lane: answering a card must not queue behind settings
    // edits. One answer per card at a time.
    answerSecretRequest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:secrets:answer-request",
      tag: WS_METHODS.secretsAnswerRequest,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.turnItemId]),
      },
    }),
    updateSettings: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:update-settings",
      tag: WS_METHODS.serverUpdateSettings,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    upsertScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:upsert",
      tag: WS_METHODS.scheduledTasksUpsert,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    setScheduledTaskEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:set-enabled",
      tag: WS_METHODS.scheduledTasksSetEnabled,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    deleteScheduledTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:delete",
      tag: WS_METHODS.scheduledTasksDelete,
      scheduler: configScheduler,
      concurrency: configConcurrency,
    }),
    // Deliberately not on the config lane: run-now blocks until the run is
    // dispatched, and a slow run must not stall settings/keybinding/provider
    // mutations (or other scheduled-task edits) queued behind it.
    runScheduledTaskNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:scheduled-task:run-now",
      tag: WS_METHODS.scheduledTasksRunNow,
    }),
    signalProcess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:signal-process",
      tag: WS_METHODS.serverSignalProcess,
    }),
    retryResourceTelemetry: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:retry-resource-telemetry",
      tag: WS_METHODS.serverRetryResourceTelemetry,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
    }),
  };
}

/** A run about an item, with the environment that ran it. */
export interface WorkflowRunAboutRow {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
}
