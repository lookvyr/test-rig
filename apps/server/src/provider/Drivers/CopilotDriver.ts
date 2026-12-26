import {
  CopilotSettings,
  TextGenerationError,
  type ServerProvider,
  type ServerProviderWorkspaceCatalog,
} from "@t3tools/contracts";
import { DateTime, Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import type * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { PortDiscovery } from "../../preview/PortScanner.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import * as IdAllocator from "../../orchestration-v2/IdAllocator.ts";
import { makeCopilotAdapter } from "../../orchestration-v2/Adapters/copilot/adapter.ts";
import { copilotImages } from "../../orchestration-v2/Adapters/copilot/images.ts";
import {
  copilotModel,
  copilotAutoTier,
  copilotInference,
  copilotProviderModels,
  withCopilotAgents,
  COPILOT_FALLBACK_CAPABILITIES,
} from "../../orchestration-v2/Adapters/copilot/models.ts";
import {
  CopilotSdk,
  copilotInstanceEnvironment,
  copilotCall,
  COPILOT_PROVIDER,
  COPILOT_ISOLATED_SESSION,
  COPILOT_PROMPT_COMMANDS,
  type CopilotModel,
} from "../../orchestration-v2/Adapters/copilot/sdk.ts";
import {
  textGenerationOperations,
  type JsonRunner,
} from "../../textGeneration/TextGenerationOperations.ts";
import { ProviderDriverError } from "../Errors.ts";
import { makeManagedServerProvider } from "../makeManagedServerProvider.ts";
import { defaultProviderContinuationIdentity, type ProviderDriver } from "../ProviderDriver.ts";
import {
  buildServerProvider,
  providerModelsFromSettings,
  type ProviderProbeResult,
} from "../providerSnapshot.ts";
import {
  makeProviderSnapshotSettingsSource,
  haveProviderSnapshotSettingsChanged,
} from "../providerUpdateSettings.ts";

export type CopilotDriverEnv =
  | BackgroundPolicy.BackgroundPolicy
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig
  | ServerSettingsService
  | PortDiscovery;
const slashCommands = [
  {
    name: "compact",
    description: "Compact conversation history",
    input: { hint: "Optional instructions" },
  },
  ...COPILOT_PROMPT_COMMANDS,
];

const decodeSettings = Schema.decodeSync(CopilotSettings);
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
export const CopilotDriver: ProviderDriver<CopilotSettings, CopilotDriverEnv> = {
  driverKind: COPILOT_PROVIDER,
  metadata: { displayName: "GitHub Copilot", supportsMultipleInstances: true },
  configSchema: CopilotSettings,
  defaultConfig: () => decodeSettings({}),
  create: ({ instanceId, displayName, accentColor, environment: overrides, enabled, config }) =>
    Effect.gen(function* () {
      const { cwd, attachmentsDir } = yield* ServerConfig;
      const ports = yield* PortDiscovery;
      const sdk = yield* CopilotSdk;
      const environment = yield* copilotInstanceEnvironment(overrides);
      const { binaryPath } = config;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const open = (directory: string) =>
        sdk
          .open({ binaryPath, environment, cwd: directory })
          .pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
      const continuationIdentity = defaultProviderContinuationIdentity({
        driverKind: COPILOT_PROVIDER,
        instanceId,
      });
      let catalog: ReadonlyArray<CopilotModel> = [];
      const orchestrationAdapter = yield* makeCopilotAdapter({
        instanceId,
        enabled,
        binaryPath,
        environment,
        attachmentsDir,
        ports,
        getModels: () => catalog,
      }).pipe(Effect.provide(IdAllocator.layer));
      const status = Effect.fnUntraced(function* (
        probe: ProviderProbeResult,
        models: ServerProvider["models"] = [],
      ) {
        return {
          ...buildServerProvider({
            presentation: {
              displayName: displayName ?? "GitHub Copilot",
              showInteractionModeToggle: true,
              supportedRuntimeModes: [
                "approval-required",
                "auto-accept-edits",
                "auto",
                "full-access",
              ],
            },
            enabled,
            checkedAt: DateTime.formatIso(yield* DateTime.now),
            models,
            slashCommands: enabled ? slashCommands : [],
            probe,
          }),
          driver: COPILOT_PROVIDER,
          instanceId,
          continuation: { groupKey: continuationIdentity.continuationKey },
          ...(accentColor ? { accentColor } : {}),
        } satisfies ServerProvider;
      });
      const pending = status({
        installed: false,
        version: null,
        auth: { status: "unknown" },
        status: "warning",
        message: enabled ? "Checking GitHub Copilot CLI…" : "GitHub Copilot is disabled.",
      });
      const checkProvider = Effect.gen(function* () {
        if (!enabled) return yield* pending;
        let version: string | null = null;
        let auth: ServerProvider["auth"] = { status: "unknown" };
        const failure = (message: string, installed = true) =>
          status({ installed, version, auth, status: "error", message });
        return yield* Effect.gen(function* () {
          const client = yield* open(cwd);
          version = yield* copilotCall("status", client.version);
          const login = yield* copilotCall("auth.status", client.auth);
          if (!login.isAuthenticated) {
            auth = { status: "unauthenticated" };
            return yield* failure(
              "Sign in with the GitHub Copilot CLI on this environment, then refresh.",
            );
          }
          auth = {
            status: "authenticated",
            ...(login.login?.trim() ? { email: login.login.trim() } : {}),
          };
          const [account, listed, tiers] = yield* Effect.all(
            [
              copilotCall("account", client.account).pipe(Effect.orElseSucceed(() => undefined)),
              copilotCall("models.list", client.models).pipe(Effect.result),
              copilotCall("models.autoTiers", client.autoTiers).pipe(
                Effect.orElseSucceed(() => []),
              ),
            ],
            { concurrency: "unbounded" },
          );
          if (
            account?.chatEnabled === false &&
            (listed._tag === "Failure" || !listed.success.length)
          )
            return yield* failure(
              "Signed in, but this account does not have Copilot CLI access. Check your plan or organization policy, then refresh.",
            );
          if (listed._tag === "Failure") return yield* listed.failure;
          const models = copilotProviderModels(listed.success, tiers);
          if (!models.length)
            return yield* failure("No Copilot models are available for this account.");
          catalog = listed.success;
          const blocked = new Set(
            catalog.filter((m) => m.policy?.state === "disabled").map((m) => m.id),
          );
          return yield* status(
            { installed: true, version, auth, status: "ready" },
            providerModelsFromSettings(
              models,
              config.customModels.filter((m) => !blocked.has(m.trim())),
              COPILOT_FALLBACK_CAPABILITIES,
            ),
          );
        }).pipe(
          Effect.scoped,
          Effect.timeout("25 seconds"),
          Effect.catch((error) =>
            failure(
              error._tag === "TimeoutError"
                ? "GitHub Copilot CLI took too long to answer. Refresh to retry."
                : error.message,
              error._tag === "TimeoutError" || error.reason !== "not_installed",
            ),
          ),
        );
      });
      const snapshot = yield* makeManagedServerProvider({
        ...makeProviderSnapshotSettingsSource(config),
        maintenanceCapabilities: { provider: COPILOT_PROVIDER, update: null },
        haveSettingsChanged: haveProviderSnapshotSettingsChanged,
        initialSnapshot: () => pending,
        checkProvider,
        refreshOnInterval: enabled,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: COPILOT_PROVIDER,
              instanceId,
              detail: cause.message,
              cause,
            }),
        ),
      );
      const getWorkspaceCatalog = Effect.fn("Copilot.workspace")(function* (
        directory: string,
      ): Effect.fn.Return<ServerProviderWorkspaceCatalog> {
        const current = yield* snapshot.getSnapshot;
        if (!enabled || current.status !== "ready")
          return { skills: [], slashCommands: current.slashCommands };
        return yield* Effect.gen(function* () {
          const client = yield* open(directory);
          const [skills, agents] = yield* Effect.all(
            [
              copilotCall("skills.discover", () => client.skills(directory)).pipe(
                Effect.timeout("10 seconds"),
                Effect.orElseSucceed(() => undefined),
              ),
              copilotCall("agents.discover", () => client.agents(directory)).pipe(
                Effect.timeout("10 seconds"),
                Effect.orElseSucceed(() => undefined),
              ),
            ],
            { concurrency: "unbounded" },
          );
          return {
            ...(agents === undefined ? {} : { models: withCopilotAgents(current.models, agents) }),
            ...(skills === undefined || agents === undefined
              ? { errorMessage: "Copilot could not load all workspace skills and agents." }
              : {}),
            slashCommands,
            skills: (skills ?? []).flatMap((skill) =>
              skill.path
                ? [
                    {
                      name: skill.commandName ?? skill.name,
                      path: skill.path,
                      enabled: skill.enabled,
                      scope: skill.source,
                      userInvocable: skill.userInvocable,
                      ...(skill.description.trim()
                        ? { description: skill.description.trim() }
                        : {}),
                    },
                  ]
                : [],
            ),
          };
        }).pipe(
          Effect.scoped,
          Effect.timeout("15 seconds"),
          Effect.catch(() =>
            Effect.succeed({
              skills: [],
              slashCommands,
              errorMessage: "Copilot could not load workspace skills and agents.",
            }),
          ),
        );
      });
      const run: JsonRunner = Effect.fn("Copilot.generate")(function* (request) {
        const { operation, modelSelection } = request;
        const fail = (detail: string) => new TextGenerationError({ operation, detail });
        if (!enabled) return yield* fail("GitHub Copilot is disabled.");
        const images = yield* copilotImages({
          attachments: request.attachments ?? [],
          resolveAttachmentPath: (attachment) =>
            resolveAttachmentPath({ attachmentsDir, attachment }),
          fileSystem,
          unreadable: () => fail("Could not read the image attachment."),
        });
        const tier = copilotAutoTier(modelSelection);
        const text = yield* Effect.gen(function* () {
          const client = yield* open(request.cwd);
          return yield* copilotCall("complete", () =>
            client.complete(
              {
                ...COPILOT_ISOLATED_SESSION,
                workingDirectory: request.cwd,
                model: copilotModel(modelSelection),
                inference: copilotInference(modelSelection, catalog),
                ...(tier ? { github: { capi: { autoTier: tier } } } : {}),
              },
              { prompt: request.prompt, attachments: images },
            ),
          );
        }).pipe(
          Effect.scoped,
          Effect.timeout("3 minutes"),
          Effect.mapError((error) => fail(error.message)),
        );
        return yield* decodeJson(text.trim().replace(/^\x60{3}(?:json)?\s*|\x60{3}$/giu, "")).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(request.outputSchemaJson)),
          Effect.mapError(() => fail("GitHub Copilot returned invalid JSON.")),
        );
      });
      return {
        instanceId,
        driverKind: COPILOT_PROVIDER,
        continuationIdentity,
        displayName,
        accentColor,
        enabled,
        snapshot,
        getWorkspaceCatalog,
        orchestrationAdapter,
        textGeneration: textGenerationOperations(run),
      };
    }),
};
