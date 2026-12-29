import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as TestClock from "effect/testing/TestClock";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as ServerSettingsModule from "./serverSettings.ts";
import { McpServerConfig } from "../../../packages/contracts/src/mcpServers.ts";

const encodeLegacySettings = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeSettingsPatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const decodeSavedServerSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));
const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);
const decodeMcpServerConfig = Schema.decodeEffect(McpServerConfig);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("MCP secret persistence", (it) => {
  it.effect(
    "cannot replace an MCP entry edited while its previous configuration was under review",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const url = "https://docs.example.org/mcp";
        const first = yield* decodeMcpServerConfig({
          transport: {
            type: "http",
            url,
            headers: [{ name: "Authorization", value: "first-secret", sensitive: true }],
          },
        });
        const second = yield* decodeMcpServerConfig({
          transport: {
            type: "http",
            url,
            headers: [{ name: "Authorization", value: "second-secret", sensitive: true }],
          },
        });
        const snapshot = yield* settings.updateSettings(
          { mcpServers: { docs: first } },
          { name: "docs", expected: undefined },
        );
        yield* settings.updateSettings({ mcpServers: { docs: second } });
        yield* settings
          .updateSettings(
            { mcpServers: { docs: null } },
            { name: "docs", expected: snapshot.mcpServers.docs },
          )
          .pipe(Effect.flip);
        const current = yield* settings.getSettings;
        assert.equal(
          current.mcpServers.docs?.transport.type === "http" &&
            current.mcpServers.docs.transport.headers[0]?.value,
          "second-secret",
        );
        yield* settings.updateSettings(
          { mcpServers: { docs: null } },
          { name: "docs", expected: current.mcpServers.docs },
        );
        assert.isUndefined((yield* settings.getSettings).mcpServers.docs);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect("returns committed settings when obsolete MCP secret cleanup fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let failSecretRemoval = false;
      let secretDirectory = "";
      const failingFileSystem = {
        ...fs,
        remove: (...args: Parameters<typeof fs.remove>) =>
          failSecretRemoval && args[0].startsWith(`${secretDirectory}/mcp-`)
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "remove",
                  pathOrDescriptor: args[0],
                  description: "Injected secret cleanup failure.",
                }),
              )
            : fs.remove(...args),
      };
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        secretDirectory = config.secretsDir;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.updateSettings({
          mcpServers: {
            docs: yield* decodeMcpServerConfig({
              transport: {
                type: "http",
                url: "https://example.test",
                headers: [{ name: "X-Credential", value: "working-secret" }],
              },
            }),
          },
        });
        failSecretRemoval = true;
        const removed = yield* service.updateSettings({ mcpServers: { docs: null } });
        assert.isUndefined(removed.mcpServers.docs);
        assert.isUndefined((yield* service.getSettings).mcpServers.docs);
        const persisted = yield* decodeSavedServerSettings(
          yield* fs.readFileString(config.settingsPath),
        );
        assert.isUndefined(persisted.mcpServers.docs);
        assert.lengthOf(
          (yield* fs.readDirectory(config.secretsDir)).filter((name) => name.startsWith("mcp-")),
          1,
        );
        failSecretRemoval = false;
      }).pipe(
        Effect.provide(
          makeServerSettingsLayer().pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, failingFileSystem)),
          ),
        ),
      );
    }),
  );
  it.effect("keeps a working server credential when settings rename or deletion fails", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let failSettingsWrite = false;
      let settingsPath = "";
      const failingFileSystem = {
        ...fs,
        rename: (source: string, destination: string) =>
          failSettingsWrite && destination === settingsPath
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                  pathOrDescriptor: destination,
                  description: "Injected settings write failure.",
                }),
              )
            : fs.rename(source, destination),
      };
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        settingsPath = config.settingsPath;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.updateSettings({
          mcpServers: {
            old: yield* decodeMcpServerConfig({
              transport: {
                type: "http",
                url: "https://example.test",
                headers: [{ name: "X-Credential", value: "working-secret" }],
              },
            }),
          },
        });
        const originalDisk = yield* fs.readFileString(settingsPath);
        const originalSecretFiles = (yield* fs.readDirectory(config.secretsDir)).filter((name) =>
          name.startsWith("mcp-"),
        );
        const renamePatch = {
          mcpServers: {
            old: null,
            renamed: yield* decodeMcpServerConfig({
              transport: {
                type: "http",
                url: "https://example.test",
                headers: [
                  {
                    name: "X-New-Credential",
                    value: "",
                    valueRedacted: true,
                    storedAs: { server: "old", variable: "X-Credential" },
                  },
                ],
              },
            }),
          },
        };
        failSettingsWrite = true;
        const failure = yield* service.updateSettings(renamePatch).pipe(Effect.flip);
        assert.equal(failure.operation, "write-file");
        assert.equal(yield* fs.readFileString(settingsPath), originalDisk);
        assert.isTrue(
          encodeLegacySettings((yield* service.getSettings).mcpServers.old).includes(
            "working-secret",
          ),
        );
        assert.deepEqual(
          (yield* fs.readDirectory(config.secretsDir)).filter((name) => name.startsWith("mcp-")),
          originalSecretFiles,
        );
        yield* service.updateSettings({ mcpServers: { old: null } }).pipe(Effect.flip);
        assert.equal(yield* fs.readFileString(settingsPath), originalDisk);
        assert.isTrue(
          encodeLegacySettings((yield* service.getSettings).mcpServers.old).includes(
            "working-secret",
          ),
        );
        failSettingsWrite = false;
        const saved = yield* service.updateSettings(renamePatch);
        assert.isUndefined(saved.mcpServers.old);
        assert.isTrue(encodeLegacySettings(saved.mcpServers.renamed).includes("working-secret"));
        assert.lengthOf(
          (yield* fs.readDirectory(config.secretsDir)).filter((name) => name.startsWith("mcp-")),
          1,
        );
      }).pipe(
        Effect.provide(
          makeServerSettingsLayer().pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, failingFileSystem)),
          ),
        ),
      );
    }),
  );
  it.effect("preserves both stored secrets when variable names are swapped", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* service.updateSettings({
        mcpServers: {
          docs: yield* decodeMcpServerConfig({
            transport: {
              type: "stdio",
              command: "node",
              env: [
                { name: "LEFT", value: "left-secret" },
                { name: "RIGHT", value: "right-secret" },
              ],
            },
          }),
        },
      });
      const swapped = yield* service.updateSettings({
        mcpServers: {
          docs: yield* decodeMcpServerConfig({
            transport: {
              type: "stdio",
              command: "node",
              env: [
                {
                  name: "LEFT",
                  value: "",
                  valueRedacted: true,
                  storedAs: { server: "docs", variable: "RIGHT" },
                },
                {
                  name: "RIGHT",
                  value: "",
                  valueRedacted: true,
                  storedAs: { server: "docs", variable: "LEFT" },
                },
              ],
            },
          }),
        },
      });
      const transport = swapped.mcpServers.docs?.transport;
      assert.deepEqual(
        transport?.type === "stdio" ? transport.env.map((variable) => variable.value) : [],
        ["right-secret", "left-secret"],
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect("keeps server secrets out of settings and client values, including a reload", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const server = yield* decodeMcpServerConfig({
        transport: {
          type: "stdio",
          command: "node",
          env: [
            { name: "TOKEN", value: "global-secret" },
            { name: "PLAIN", value: "public-value", sensitive: false },
          ],
        },
      });
      const remote = yield* decodeMcpServerConfig({
        transport: {
          type: "http",
          url: "https://example.test/mcp",
          headers: [{ name: "Authorization", value: "project-secret" }],
        },
      });
      const settings = yield* service.updateSettings({
        mcpServers: { docs: server, remote },
      });
      const disk = yield* fs.readFileString(config.settingsPath);
      assert.isFalse(disk.includes("global-secret"));
      assert.isFalse(disk.includes("project-secret"));
      assert.isTrue(disk.includes("public-value"));
      const client = ServerSettingsModule.redactServerSettingsForClient(settings);
      assert.isFalse(encodeLegacySettings(client).includes("global-secret"));
      assert.isFalse(encodeLegacySettings(client).includes("project-secret"));
      yield* service.updateSettings({ mcpServers: client.mcpServers });
      const loaded = yield* service.getSettings;
      assert.isTrue(encodeLegacySettings(loaded).includes("global-secret"));
      assert.isTrue(encodeLegacySettings(loaded).includes("project-secret"));
      const restarted = yield* Effect.gen(function* () {
        const fresh = yield* ServerSettingsModule.ServerSettingsService;
        return yield* fresh.getSettings;
      }).pipe(
        Effect.provide(ServerSettingsModule.layer.pipe(Layer.provide(ServerSecretStore.layer))),
      );
      assert.isTrue(encodeLegacySettings(restarted).includes("global-secret"));
      assert.isTrue(encodeLegacySettings(restarted).includes("project-secret"));
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("removes secrets left by retired per-project server overrides on start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const kept = "mcp-env-ZG9jcw-header-WC1Ub2tlbg.bin";
      for (const file of [
        kept,
        "mcp-project-cHJvamVjdA-ZG9jcw-header-WC1Ub2tlbg.bin",
        "mcp-tools-scope-Z2l0OmFiYw-ZG9jcw-env-VE9LRU4.bin",
      ])
        yield* fs.writeFileString(`${config.secretsDir}/${file}`, "secret");
      yield* (yield* ServerSettingsModule.ServerSettingsService).start;
      assert.deepEqual(
        (yield* fs.readDirectory(config.secretsDir)).filter((name) => name.startsWith("mcp-")),
        [kept],
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect("preserves a secret during rename and removes it when the server is deleted", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* service.updateSettings({
        mcpServers: {
          docs: yield* decodeMcpServerConfig({
            transport: {
              type: "http",
              url: "https://example.test/mcp",
              headers: [{ name: "Authorization", value: "rename-secret" }],
            },
          }),
        },
      });
      const renamed = yield* service.updateSettings({
        mcpServers: {
          docs: null,
          renamed: yield* decodeMcpServerConfig({
            transport: {
              type: "http",
              url: "https://example.test/mcp",
              headers: [
                {
                  name: "X-Token",
                  value: "",
                  valueRedacted: true,
                  storedAs: { server: "docs", variable: "Authorization" },
                },
              ],
            },
          }),
        },
      });
      assert.isTrue(encodeLegacySettings(renamed.mcpServers.renamed).includes("rename-secret"));
      assert.equal(
        (yield* fs.readDirectory(config.secretsDir)).filter((name) => name.startsWith("mcp-"))
          .length,
        1,
      );
      yield* service.updateSettings({ mcpServers: { renamed: null } });
      assert.equal(
        (yield* fs.readDirectory(config.secretsDir)).filter((name) => name.startsWith("mcp-"))
          .length,
        0,
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});

const makeServerSettingsLayer = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );

const makeFailingSecretStoreLayer = (cause: ServerSecretStore.SecretStoreError) =>
  Layer.succeed(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.fail(cause),
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
      remove: () => Effect.void,
    }),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("server settings", (it) => {
  it.effect("stores per-project Codex grants atomically and lets clients revoke only", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const grant = {
        projectId: ProjectId.make("project:first"),
        instanceId: ProviderInstanceId.make("codex"),
        server: "test_rig",
        tool: "t3_thread_send",
      } as const;
      const other = { ...grant, projectId: ProjectId.make("project:other") };
      const otherInstance = { ...grant, instanceId: ProviderInstanceId.make("codex-work") };
      const otherTool = { ...grant, tool: "delegate_task" };
      assert.deepEqual(
        yield* decodeSettingsPatch({
          codexMcpToolApprovals: [grant],
          rememberCodexMcpToolApproval: grant,
        }),
        {},
      );
      yield* Effect.forEach(
        [grant, other, otherInstance, otherTool, grant],
        (entry) => service.updateSettings({ rememberCodexMcpToolApproval: entry }),
        { concurrency: "unbounded", discard: true },
      );
      assert.sameDeepMembers(
        [...(yield* service.getSettings).codexMcpToolApprovals],
        [grant, other, otherInstance, otherTool],
      );
      const revoke = yield* decodeSettingsPatch({
        revokeCodexMcpToolApprovals: [grant, otherTool],
      });
      const revoked = yield* service.updateSettings(revoke);
      assert.sameDeepMembers([...revoked.codexMcpToolApprovals], [other, otherInstance]);
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const persisted = yield* decodeSavedServerSettings(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.sameDeepMembers([...persisted.codexMcpToolApprovals], [other, otherInstance]);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("pauses settlement and cleanup without overwriting malformed settings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const broken = '{"sidebarAutoSettleAfterDays": null, "storageCleanup": {';
      yield* fs.writeFileString(config.settingsPath, broken);
      const settings = yield* service.getSettings;
      assert.isNull(settings.sidebarAutoSettleAfterDays);
      assert.isFalse(settings.sidebarAutoSettleOnMerge);
      assert.isNull(settings.storageCleanup.worktreeSettledAfterDays);
      const error = yield* Effect.flip(service.updateSettings({ fastWorktreeCheckout: true }));
      assert.equal(error.operation, "read-file");
      assert.equal(yield* fs.readFileString(config.settingsPath), broken);

      yield* fs.writeFileString(config.settingsPath, '{"sidebarAutoSettleAfterDays": 7}');
      const repaired = yield* service.updateSettings({ fastWorktreeCheckout: true });
      assert.equal(repaired.sidebarAutoSettleAfterDays, 7);
      assert.isTrue(repaired.fastWorktreeCheckout);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("retains first-run defaults when settings.json is absent", () =>
    Effect.gen(function* () {
      const settings = yield* (yield* ServerSettingsModule.ServerSettingsService).getSettings;
      assert.equal(
        settings.sidebarAutoSettleAfterDays,
        DEFAULT_SERVER_SETTINGS.sidebarAutoSettleAfterDays,
      );
      assert.isTrue(settings.sidebarAutoSettleOnMerge);
      assert.equal(settings.storageCleanup.worktreeSettledAfterDays, 0);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("ignores the obsolete prefix instead of migrating it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(config.settingsPath, '{"newWorktreeBranchPrefix":"old-team"}');
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.equal(settings.branchNamePrefix, "test-rig");
      assert.equal(settings.branchNamingMode, "static");
      assert.equal("newWorktreeBranchPrefix" in settings, false);
      yield* service.updateSettings({ newWorktreesStartFromOrigin: false });
      const saved = yield* fs.readFileString(config.settingsPath);
      assert.equal(saved.includes("newWorktreeBranchPrefix"), false);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("turns settled worktree cleanup off for a saved legacy opt-out", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(config.settingsPath, '{"autoRemoveSettledWorktrees":false}');
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.isNull(settings.storageCleanup.worktreeSettledAfterDays);
      yield* service.updateSettings({ newWorktreesStartFromOrigin: false });
      const saved = yield* decodeSavedServerSettings(yield* fs.readFileString(config.settingsPath));
      assert.isNull(saved.storageCleanup.worktreeSettledAfterDays);
      assert.isTrue(saved.autoRemoveSettledWorktrees);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves a shared settings symlink while saving its destination", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "test-rig-linked-settings-" });
      const destination = `${directory}/settings.json`;
      yield* fs.writeFileString(destination, '{"newWorktreesStartFromOrigin":false}');
      yield* fs.remove(config.settingsPath, { force: true });
      yield* fs.symlink(destination, config.settingsPath);
      const settings = yield* ServerSettingsModule.ServerSettingsService;
      yield* settings.updateSettings({ newWorktreesStartFromOrigin: true });
      assert.equal(yield* fs.readLink(config.settingsPath), destination);
      assert.equal(
        (yield* decodeSavedServerSettings(yield* fs.readFileString(destination)))
          .newWorktreesStartFromOrigin,
        true,
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("reloads a symlink target on its own directory event", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const events = yield* PubSub.unbounded<FileSystem.WatchEvent>();
      const targetSubscribed = yield* Deferred.make<void>();
      let targetDirectory = "";
      const watchedFileSystem = {
        ...fs,
        watch: (directory: string) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(events);
              if (directory === targetDirectory)
                yield* Deferred.succeed(targetSubscribed, undefined);
              return Stream.fromSubscription(subscription);
            }),
          ),
      };
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        targetDirectory = yield* fs.makeTempDirectoryScoped({
          prefix: "test-rig-shared-settings-",
        });
        const destination = path.join(targetDirectory, "settings.json");
        yield* fs.writeFileString(destination, '{"newWorktreesStartFromOrigin":false}');
        yield* fs.remove(config.settingsPath, { force: true });
        yield* fs.symlink(destination, config.settingsPath);
        yield* settings.start;
        yield* Deferred.await(targetSubscribed);
        const changes = yield* settings.subscribeChanges;
        const changed = yield* changes.pipe(Stream.runHead, Effect.forkChild);
        yield* fs.writeFileString(destination, '{"newWorktreesStartFromOrigin":true}');
        yield* PubSub.publish(events, { _tag: "Update", path: destination } as const);
        yield* TestClock.adjust(Duration.millis(100));
        const next = yield* Fiber.join(changed);
        assert.equal(Option.getOrUndefined(next)?.newWorktreesStartFromOrigin, true);
      }).pipe(
        Effect.provide(
          makeServerSettingsLayer().pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, watchedFileSystem)),
          ),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("preserves context when reading a provider environment secret fails", () => {
    const platformCause = PlatformError.systemError({
      _tag: "PermissionDenied",
      module: "FileSystem",
      method: "readFile",
      pathOrDescriptor: "provider environment secret",
      description: "Secret backend unavailable.",
    });
    const cause = new ServerSecretStore.SecretStoreReadError({
      resource: "provider environment secret",
      cause: platformCause,
    });
    const configLayer = Layer.fresh(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "t3code-server-settings-secret-failure-test-",
      }),
    );
    const settingsLayer = ServerSettingsModule.layer.pipe(
      Layer.provide(makeFailingSecretStoreLayer(cause)),
      Layer.provideMerge(configLayer),
    );

    return Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"OPENROUTER_API_KEY","value":"","sensitive":true,"valueRedacted":true}],"config":{}}}}',
      );

      const error = yield* Effect.flip(serverSettings.getSettings);

      assert.deepInclude(error, {
        _tag: "ServerSettingsError",
        operation: "read-secret",
        providerInstanceId: "codex_personal",
        environmentVariable: "OPENROUTER_API_KEY",
      });
      assert.strictEqual(error.cause, cause);
      assert.notInclude(error.message, cause.message);
    }).pipe(Effect.provide(settingsLayer));
  });

  it.effect("preserves disabled inactivity settlement across concurrent settings edits", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      yield* Effect.all(
        [
          service.updateSettings({ sidebarAutoSettleAfterDays: null }),
          service.updateSettings({ sidebarAutoSettleOnMerge: false }),
        ],
        { concurrency: "unbounded" },
      );
      const saved = yield* decodeSavedServerSettings(yield* fs.readFileString(config.settingsPath));
      const current = yield* service.getSettings;
      for (const settings of [saved, current]) {
        assert.isNull(settings.sidebarAutoSettleAfterDays);
        assert.isFalse(settings.sidebarAutoSettleOnMerge);
      }
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves configured preferences when an unrelated decoded patch is saved", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const preferences = {
        enableAgentBrowserAccess: false,
        defaultAutoPull: true,
        continueThreadsAfterServerUpdate: true,
        sidebarAutoSettleAfterDays: 14,
        sidebarAutoSettleOnMerge: false,
        snoozeLimitedThreads: true,
        autoResumeLimitedThreads: true,
      };
      yield* service.updateSettings(yield* decodeSettingsPatch(preferences));
      const before = yield* service.getSettings;
      const patch = yield* decodeSettingsPatch({ addProjectBaseDirectory: "/projects" });
      yield* service.updateSettings(patch);
      const after = yield* service.getSettings;
      assert.deepEqual(after, { ...before, addProjectBaseDirectory: "/projects" });
      for (const [key, value] of Object.entries(preferences)) {
        assert.equal(after[key as keyof typeof preferences], value);
      }
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("decodes nested settings patches", () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* decodeSettingsPatch({ providers: { codex: { binaryPath: "/tmp/codex" } } }),
        {
          providers: { codex: { binaryPath: "/tmp/codex" } },
        },
      );

      assert.deepEqual(
        yield* decodeSettingsPatch({
          textGenerationModelSelection: {
            options: [{ id: "fastMode", value: false }],
          },
        }),
        {
          textGenerationModelSelection: {
            options: [{ id: "fastMode", value: false }],
          },
        },
      );
    }),
  );

  it.effect(
    "decodes legacy object-shaped textGenerationModelSelection.options from settings.json",
    () =>
      Effect.gen(function* () {
        const decoded = yield* decodeServerSettings({
          textGenerationModelSelection: {
            provider: ProviderDriverKind.make("codex"),
            model: "gpt-5.4-mini",
            options: { reasoningEffort: "low" },
          },
        });

        assert.deepEqual(decoded.textGenerationModelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          options: [{ id: "reasoningEffort", value: "low" }],
        });
      }),
  );

  it.effect("deep merges nested settings updates without dropping siblings", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/usr/local/bin/codex",
            homePath: "/Users/julius/.codex",
          },
          claudeAgent: {
            binaryPath: "/usr/local/bin/claude",
            customModels: ["claude-custom"],
          },
        },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
        },
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      });

      assert.deepEqual(next.providers.codex, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/codex",
        homePath: "/Users/julius/.codex",
        shadowHomePath: "",
        launchArgs: "",
        customModels: [],
      });
      assert.deepEqual(next.providers.claudeAgent, {
        enabled: true,
        binaryPath: "/usr/local/bin/claude",
        homePath: "",
        customModels: ["claude-custom"],
        autoCompactWindow: "",
        launchArgs: "",
        idleCompaction: "default",
      });
      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(
          ProviderInstanceId.make("codex"),
          DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          [
            { id: "reasoningEffort", value: "high" },
            { id: "fastMode", value: false },
          ],
        ),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves excluded legacy settings across unrelated updates", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        encodeLegacySettings({
          providers: {
            cursor: {
              enabled: true,
              binaryPath: "/legacy/cursor-agent",
              apiEndpoint: "https://legacy.invalid/cursor",
              customModels: ["cursor-legacy-model"],
            },
            grok: {
              enabled: true,
              binaryPath: "/legacy/grok",
              customModels: ["grok-legacy-model"],
            },
          },
          textGenerationModelSelection: {
            instanceId: "grok",
            model: "grok-legacy-model",
          },
        }),
      );

      const next = yield* serverSettings.updateSettings({
        newWorktreesStartFromOrigin: false,
      });

      assert.deepEqual(next.providers.cursor, {
        enabled: true,
        binaryPath: "/legacy/cursor-agent",
        apiEndpoint: "https://legacy.invalid/cursor",
        customModels: ["cursor-legacy-model"],
      });
      assert.deepEqual(next.providers.grok, {
        enabled: true,
        binaryPath: "/legacy/grok",
        customModels: ["grok-legacy-model"],
      });
      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("grok"),
        model: "grok-legacy-model",
      });

      const persisted = yield* fileSystem.readFileString(serverConfig.settingsPath);
      // @effect-diagnostics-next-line globalJsonInEffect:off
      const roundTripped = yield* decodeServerSettings(JSON.parse(persisted));
      assert.deepEqual(roundTripped.providers.cursor, next.providers.cursor);
      assert.deepEqual(roundTripped.providers.grok, next.providers.grok);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "uses the enabled Copilot instance for titles when the other providers are disabled",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const settings = yield* service.getSettings;
        assert.deepEqual(settings.textGenerationModelSelection, {
          instanceId: ProviderInstanceId.make("githubCopilot"),
          model: "auto",
        });
      }).pipe(
        Effect.provide(
          ServerSettingsModule.layerTest({
            providers: { claudeAgent: { enabled: false } },
            providerInstances: {
              [ProviderInstanceId.make("codex")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: false,
              },
              [ProviderInstanceId.make("githubCopilot")]: {
                driver: ProviderDriverKind.make("githubCopilot"),
                enabled: true,
                config: { enabled: false },
              },
            },
          }),
        ),
      ),
  );
  it.effect("falls back only to an enabled approved provider", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-haiku-5-5",
      });
    }).pipe(
      Effect.provide(
        ServerSettingsModule.layerTest({
          providers: {
            codex: { enabled: false },
            claudeAgent: { enabled: true },
            cursor: { enabled: true },
            grok: { enabled: true },
          },
          textGenerationModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "disabled-codex-model",
          },
        }),
      ),
    ),
  );

  it.effect("buffers changes after a subscription is acquired but before it is consumed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const changes = yield* serverSettings.subscribeChanges;

        yield* serverSettings.updateSettings({
          providers: {
            codex: {
              binaryPath: "/usr/local/bin/codex-next",
            },
          },
        });

        const firstChange = yield* changes.pipe(Stream.runHead, Effect.timeout("1 second"));
        assert.equal(
          Option.getOrUndefined(firstChange)?.providers.codex.binaryPath,
          "/usr/local/bin/codex-next",
        );
      }),
    ).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves model when switching providers via textGenerationModelSelection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      // Start with Claude text generation selection
      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
          options: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            "claude-sonnet-4-6",
            [{ id: "effort", value: "high" }],
          ).options!,
        },
      });

      // Switch to Codex — the stale Claude "effort" in options must not
      // cause the update to lose the selected model.
      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          options: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
            { id: "reasoningEffort", value: "high" },
          ]).options!,
        },
      });

      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
          { id: "reasoningEffort", value: "high" },
        ]),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves custom provider instance text generation selections", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("claude_openrouter")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: { customModels: ["openai/gpt-5.5"] },
          },
        },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claude_openrouter"),
          model: "openai/gpt-5.5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("claude_openrouter"),
        model: "openai/gpt-5.5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "uses explicit provider instance enabled state over legacy provider enabled state",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("claude_openrouter");

        const next = yield* serverSettings.updateSettings({
          providers: {
            claudeAgent: {
              enabled: false,
            },
          },
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: { customModels: ["openai/gpt-5.5"] },
            },
          },
          textGenerationModelSelection: {
            instanceId,
            model: "openai/gpt-5.5",
          },
        });

        assert.deepEqual(next.textGenerationModelSelection, {
          instanceId,
          model: "openai/gpt-5.5",
        });
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves enabled text generation selections for non-built-in drivers", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const instanceId = ProviderInstanceId.make("openrouter_text");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("openrouter"),
            enabled: true,
            config: { customModels: ["openai/gpt-5.5"] },
          },
        },
        textGenerationModelSelection: {
          instanceId,
          model: "openai/gpt-5.5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId,
        model: "openai/gpt-5.5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "preserves the source control writer selection when its provider instance is disabled",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const instanceId = ProviderInstanceId.make("codex_writer");
        const sourceControlWriterModelSelection = {
          instanceId,
          model: "gpt-5.4-mini",
        };

        yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
          },
          sourceControlWriterModelSelection,
        });

        const next = yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: false,
              config: {},
            },
          },
        });

        assert.deepEqual(next.sourceControlWriterModelSelection, sourceControlWriterModelSelection);
        assert.deepEqual(
          ServerSettingsModule.resolveSourceControlWriterModelSelection(next),
          next.textGenerationModelSelection,
        );
        assert.deepEqual(
          (yield* serverSettings.getSettings).sourceControlWriterModelSelection,
          sourceControlWriterModelSelection,
        );

        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.deepEqual(
          // @effect-diagnostics-next-line globalJsonInEffect:off
          JSON.parse(raw).sourceControlWriterModelSelection,
          sourceControlWriterModelSelection,
        );

        const restored = yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
          },
        });
        assert.deepEqual(
          ServerSettingsModule.resolveSourceControlWriterModelSelection(restored),
          sourceControlWriterModelSelection,
        );
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("drops stale text generation options when resetting model selection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.instanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.instanceId,
        model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("replaces provider instance maps when clearing optional fields", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const codexId = ProviderInstanceId.make("codex");

      yield* serverSettings.updateSettings({
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            accentColor: "#7c3aed",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      });

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      });

      assert.deepEqual(next.providerInstances[codexId], {
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex Work",
        enabled: true,
        config: { homePath: "~/.codex" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("trims provider path settings when updates are applied", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "  /opt/homebrew/bin/codex  ",
            homePath: "   ",
          },
          claudeAgent: {
            binaryPath: "  /opt/homebrew/bin/claude  ",
          },
        },
      });

      assert.deepEqual(next.providers.codex, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/codex",
        homePath: "",
        shadowHomePath: "",
        launchArgs: "",
        customModels: [],
      });
      assert.deepEqual(next.providers.claudeAgent, {
        enabled: true,
        binaryPath: "/opt/homebrew/bin/claude",
        homePath: "",
        customModels: [],
        autoCompactWindow: "",
        launchArgs: "",
        idleCompaction: "default",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("trims observability settings when updates are applied", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        addProjectBaseDirectory: "  ~/Development  ",
        observability: {
          otlpTracesUrl: "  http://localhost:4318/v1/traces  ",
          otlpMetricsUrl: "  http://localhost:4318/v1/metrics  ",
        },
      });

      assert.equal(next.addProjectBaseDirectory, "~/Development");
      assert.deepEqual(next.observability, {
        otlpTracesUrl: "http://localhost:4318/v1/traces",
        otlpMetricsUrl: "http://localhost:4318/v1/metrics",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("defaults blank binary paths to provider executables", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providers: {
          codex: {
            binaryPath: "   ",
          },
          claudeAgent: {
            binaryPath: "",
          },
        },
      });

      assert.equal(next.providers.codex.binaryPath, "codex");
      assert.equal(next.providers.claudeAgent.binaryPath, "claude");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("writes only non-default server settings to disk", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const next = yield* serverSettings.updateSettings({
        addProjectBaseDirectory: "~/Development",
        observability: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        },
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
        },
        automaticGitFetchInterval: Duration.seconds(10),
      });

      assert.equal(next.providers.codex.binaryPath, "/opt/homebrew/bin/codex");

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      // @effect-diagnostics-next-line globalJsonInEffect:off
      assert.deepEqual(JSON.parse(raw), {
        addProjectBaseDirectory: "~/Development",
        observability: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        },
        providers: {
          codex: {
            binaryPath: "/opt/homebrew/bin/codex",
          },
        },
        backgroundActivity: {
          schemaVersion: 1,
          profile: "custom",
          baseProfile: "balanced",
          overrides: {
            automaticGitFetchInterval: 10_000,
          },
        },
        automaticGitFetchInterval: 10_000,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("stores sensitive provider instance environment values outside settings.json", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const instanceId = ProviderInstanceId.make("codex_personal");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              { name: "OPENROUTER_API_KEY", value: "sk-or-secret", sensitive: true },
              { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
            ],
            config: {},
          },
        },
      });

      assert.deepEqual(next.providerInstances[instanceId]?.environment, [
        {
          name: "OPENROUTER_API_KEY",
          value: "sk-or-secret",
          sensitive: true,
          valueRedacted: true,
        },
        { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
      ]);

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "sk-or-secret");
      // @effect-diagnostics-next-line globalJsonInEffect:off
      assert.deepEqual(JSON.parse(raw).providerInstances.codex_personal.environment, [
        {
          name: "OPENROUTER_API_KEY",
          value: "",
          sensitive: true,
          valueRedacted: true,
        },
        { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
      ]);

      const roundTripped = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Personal",
            environment: [
              { name: "OPENROUTER_API_KEY", value: "", sensitive: true, valueRedacted: true },
              { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
            ],
            config: {},
          },
        },
      });

      assert.equal(
        roundTripped.providerInstances[instanceId]?.environment?.[0]?.value,
        "sk-or-secret",
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
});
