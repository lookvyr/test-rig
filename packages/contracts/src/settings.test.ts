import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClientSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  resolveIdleCompaction,
  ServerSettings,
  ServerSettingsPatch,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);

describe("Thread notifications", () => {
  it("keeps both options off for existing clients and excludes device choices from server patches", () => {
    expect(decodeClientSettings({})).toMatchObject({
      notificationMode: "off",
      inAppNotificationsEnabled: false,
    });
    const patch = { notificationMode: "notifications-and-sound", inAppNotificationsEnabled: true };
    expect(decodeClientSettings(decodeClientSettingsPatch(patch))).toMatchObject(patch);
    expect(decodeServerSettingsPatch(patch)).not.toHaveProperty("notificationMode");
    expect(decodeServerSettingsPatch(patch)).not.toHaveProperty("inAppNotificationsEnabled");
    expect(() => decodeClientSettingsPatch({ notificationMode: "push" })).toThrow();
  });
});

describe("ClientSettings Working shelf", () => {
  it("defaults on and accepts a reversible preference", () => {
    expect(decodeClientSettings({}).sidebarWorkingShelfEnabled).toBe(true);
    for (const enabled of [true, false]) {
      const patch = decodeClientSettingsPatch({ sidebarWorkingShelfEnabled: enabled });
      expect(decodeClientSettings(patch).sidebarWorkingShelfEnabled).toBe(enabled);
    }
  });
});

describe("Terminal close confirmation", () => {
  it("protects busy sessions on upgrade and persists an explicit opt-out", () => {
    expect(decodeClientSettings({}).confirmTerminalClose).toBe(true);
    const patch = decodeClientSettingsPatch({ confirmTerminalClose: false });
    expect(decodeClientSettings(patch).confirmTerminalClose).toBe(false);
  });
});

describe("MCP settings contracts", () => {
  it("defaults provider eligibility and treats variables as secrets", () => {
    const settings = decodeServerSettings({
      mcpServers: {
        docs: {
          transport: {
            type: "stdio",
            command: "node",
            env: [{ name: "TOKEN", value: "test-token" }],
          },
        },
      },
    });
    expect(settings.mcpServers.docs?.providers).toEqual(["codex", "claudeAgent"]);
    expect(settings.mcpServers.docs?.transport).toMatchObject({ env: [{ sensitive: true }] });
    expect(decodeServerSettingsPatch({ mcpServers: { docs: null } }).mcpServers?.docs).toBeNull();
  });

  it("assigns a server to every project by default and ignores retired per-project overrides", () => {
    const transport = { type: "http", url: "https://example.com/mcp" };
    const settings = decodeServerSettings({
      mcpServers: { docs: { transport } },
      toolsScopeMcpServers: { [`git:${"a".repeat(64)}`]: { docs: { enabled: false } } },
      projectSettingsOverrides: { "project-1": { mcpServers: { docs: { enabled: false } } } },
    });
    expect(settings.mcpServers.docs?.assignment).toEqual({
      allProjects: true,
      projectIds: [],
      disabledProjectIds: [],
    });
    expect(settings).not.toHaveProperty("toolsScopeMcpServers");
    expect(settings.projectSettingsOverrides["project-1" as never]).not.toHaveProperty(
      "mcpServers",
    );
  });

  it("drops the removed default MCP assignment without disabling retained providers", () => {
    const settings = decodeServerSettings({
      mcpServers: {
        docs: {
          providers: ["codex", "claudeAgent", "opencode"],
          transport: { type: "http", url: "https://example.test/mcp" },
        },
        removed_only: {
          providers: ["opencode"],
          transport: { type: "http", url: "https://example.test/mcp" },
        },
      },
    });
    expect(settings.mcpServers.docs?.providers).toEqual(["codex", "claudeAgent"]);
    expect(settings.mcpServers.removed_only?.providers).toEqual([]);
    expect(encodeServerSettings(settings).mcpServers?.docs?.providers).toEqual([
      "codex",
      "claudeAgent",
    ]);
  });

  it("rejects reserved server names and excluded providers", () => {
    const transport = { type: "http", url: "https://example.test/mcp" };
    for (const name of ["test_rig", "test-rig", "t3-code", "tru-other"]) {
      expect(() => decodeServerSettings({ mcpServers: { [name]: { transport } } })).toThrow();
    }
    expect(() =>
      decodeServerSettings({ mcpServers: { docs: { transport, providers: ["cursor"] } } }),
    ).toThrow();
  });

  it("rejects duplicate environment names and header names regardless of header case", () => {
    for (const transport of [
      { type: "stdio", command: "node", env: [{ name: "TOKEN" }, { name: "TOKEN" }] },
      {
        type: "http",
        url: "https://example.test/mcp",
        headers: [{ name: "Authorization" }, { name: "authorization" }],
      },
    ]) {
      expect(() => decodeServerSettings({ mcpServers: { docs: { transport } } })).toThrow();
    }
  });
});

describe("ClientSettings word wrap", () => {
  it("defaults word wrap on", () => {
    expect(decodeClientSettings({}).wordWrap).toBe(true);
  });

  it("ignores obsolete wrapping preferences", () => {
    const decoded = decodeClientSettings({
      chatWordWrap: false,
      diffWordWrap: false,
    });

    expect(decoded.wordWrap).toBe(true);
    expect(decoded).not.toHaveProperty("chatWordWrap");
    expect(decoded).not.toHaveProperty("diffWordWrap");
  });
});

describe("ClientSettings appearance contrast", () => {
  it("defaults to the theme as designed", () => {
    expect(decodeClientSettings({}).appearanceContrast).toBe(100);
  });

  it.each([49, 201, 120.5])("rejects an invalid contrast: %s", (value) => {
    expect(() => decodeClientSettings({ appearanceContrast: value })).toThrow();
    expect(() => decodeClientSettingsPatch({ appearanceContrast: value })).toThrow();
  });

  it.each([50, 150, 200])("accepts a contrast within the supported range: %s", (value) => {
    expect(decodeClientSettings({ appearanceContrast: value }).appearanceContrast).toBe(value);
    expect(decodeClientSettingsPatch({ appearanceContrast: value }).appearanceContrast).toBe(value);
  });
});

describe("ClientSettings glass opacity", () => {
  it("defaults to a readable translucent surface", () => {
    expect(decodeClientSettings({}).glassOpacity).toBe(80);
  });

  it.each([39, 101, 72.5])("rejects an invalid glass opacity: %s", (value) => {
    expect(() => decodeClientSettings({ glassOpacity: value })).toThrow();
    expect(() => decodeClientSettingsPatch({ glassOpacity: value })).toThrow();
  });

  it.each([40, 75, 100])("accepts a glass opacity within the supported range: %s", (value) => {
    expect(decodeClientSettings({ glassOpacity: value }).glassOpacity).toBe(value);
    expect(decodeClientSettingsPatch({ glassOpacity: value }).glassOpacity).toBe(value);
  });
});

describe("ClientSettings environment identification", () => {
  it("defaults to artwork and accepts each presentation mode", () => {
    expect(decodeClientSettings({}).environmentIdentificationMode).toBe("artwork");

    for (const mode of ["artwork", "pill", "none"] as const) {
      expect(
        decodeClientSettingsPatch({ environmentIdentificationMode: mode })
          .environmentIdentificationMode,
      ).toBe(mode);
    }
  });

  it("rejects unsupported presentation modes", () => {
    expect(() => decodeClientSettings({ environmentIdentificationMode: "badge" })).toThrow();
    expect(() => decodeClientSettingsPatch({ environmentIdentificationMode: "badge" })).toThrow();
  });
});

describe("ClientSettings sidebar v2", () => {
  it("keeps the raw legacy value unconfigured", () => {
    const settings = decodeClientSettings({});
    expect(settings.sidebarV2Enabled).toBe(false);
    expect(settings.sidebarV2ConfiguredByUser).toBe(false);
  });

  it("treats settings written before the beta had a per-channel default as unconfigured", () => {
    // The stored blob always carries `sidebarV2Enabled`, so only the companion
    // flag can distinguish "user opted out" from "never touched it".
    expect(decodeClientSettings({ sidebarV2Enabled: false }).sidebarV2ConfiguredByUser).toBe(false);
    expect(decodeClientSettings({ sidebarV2Enabled: true }).sidebarV2ConfiguredByUser).toBe(false);
  });

  it("preserves an explicit beta choice", () => {
    const settings = decodeClientSettings({
      sidebarV2Enabled: false,
      sidebarV2ConfiguredByUser: true,
    });
    expect(settings.sidebarV2Enabled).toBe(false);
    expect(settings.sidebarV2ConfiguredByUser).toBe(true);
  });

  it("carries an explicit beta opt-out through the patch the beta toggle writes", () => {
    const patch = decodeClientSettingsPatch({
      sidebarV2Enabled: false,
      sidebarV2ConfiguredByUser: true,
    });
    expect(patch.sidebarV2Enabled).toBe(false);
    expect(patch.sidebarV2ConfiguredByUser).toBe(true);
  });

  it("drops obsolete client auto-settle values", () => {
    expect(decodeClientSettings({ sidebarAutoSettleAfterDays: 30 })).not.toHaveProperty(
      "sidebarAutoSettleAfterDays",
    );
    expect(decodeServerSettings({}).sidebarAutoSettleAfterDays).toBe(3);
  });

  it("allows auto-settle by inactivity to be disabled", () => {
    expect(
      decodeServerSettings({ sidebarAutoSettleAfterDays: null }).sidebarAutoSettleAfterDays,
    ).toBeNull();
  });

  it.each([-1, 0, 91])("rejects an auto-settle threshold outside 1..90: %s", (value) => {
    expect(() => decodeServerSettings({ sidebarAutoSettleAfterDays: value })).toThrow();
    expect(() => decodeServerSettingsPatch({ sidebarAutoSettleAfterDays: value })).toThrow();
  });
});

describe("ServerSettings.providerInstances (slice-2 invariant)", () => {
  it("defaults text generation to Luna at low reasoning effort", () => {
    expect(DEFAULT_SERVER_SETTINGS.textGenerationModelSelection).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.6-luna",
      options: [{ id: "reasoningEffort", value: "low" }],
    });
  });

  it("defaults to an empty record so legacy configs without the key still decode", () => {
    expect(DEFAULT_SERVER_SETTINGS.providerInstances).toEqual({});
  });

  it("decodes a fully empty config (legacy on-disk shape) without complaint", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.providerInstances).toEqual({});
    // Legacy `providers` struct is still hydrated with its per-driver defaults
    // so existing call sites keep working through the migration.
    expect(decoded.providers.codex.enabled).toBe(true);
  });

  it("round-trips excluded legacy provider settings losslessly", () => {
    const decoded = decodeServerSettings({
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
    });
    const encoded = encodeServerSettings(decoded);

    expect(encoded.providers?.cursor).toEqual({
      enabled: true,
      binaryPath: "/legacy/cursor-agent",
      apiEndpoint: "https://legacy.invalid/cursor",
      customModels: ["cursor-legacy-model"],
    });
    expect(encoded.providers?.grok).toEqual({
      enabled: true,
      binaryPath: "/legacy/grok",
      customModels: ["grok-legacy-model"],
    });
  });

  it("strips excluded provider patch keys while retaining approved provider patches", () => {
    const patch = decodeServerSettingsPatch({
      providers: {
        codex: { enabled: false },
        claudeAgent: { binaryPath: "/approved/claude" },
        cursor: { enabled: true, binaryPath: "/excluded/cursor-agent" },
        grok: { enabled: true, binaryPath: "/excluded/grok" },
        opencode: { enabled: true, binaryPath: "/excluded/opencode" },
      },
    });

    expect(patch.providers).toEqual({
      codex: { enabled: false },
      claudeAgent: { binaryPath: "/approved/claude" },
    });
    expect(patch.providers).not.toHaveProperty("cursor");
    expect(patch.providers).not.toHaveProperty("grok");
    expect(patch.providers).not.toHaveProperty("opencode");
  });

  it("decodes a multi-instance map mixing first-party and fork drivers", () => {
    const decoded = decodeServerSettings({
      providerInstances: {
        codex_personal: {
          driver: "codex",
          displayName: "Codex (personal)",
          config: { homePath: "~/.codex_personal" },
        },
        codex_work: {
          driver: "codex",
          config: { homePath: "~/.codex_work" },
        },
        ollama_local: {
          driver: "ollama",
          displayName: "Ollama (local)",
          config: { endpoint: "http://localhost:11434" },
        },
      },
    });
    const personalId = ProviderInstanceId.make("codex_personal");
    const workId = ProviderInstanceId.make("codex_work");
    const ollamaId = ProviderInstanceId.make("ollama_local");

    expect(decoded.providerInstances[personalId]?.driver).toBe("codex");
    expect(decoded.providerInstances[workId]?.config).toEqual({ homePath: "~/.codex_work" });
    // Critical: a config naming a driver this build does not know about
    // (`ollama` is not in `ProviderDriverKind`) must round-trip without loss.
    // The runtime handles "driver not installed" — the schema must not.
    expect(decoded.providerInstances[ollamaId]?.driver).toBe("ollama");
    expect(decoded.providerInstances[ollamaId]?.config).toEqual({
      endpoint: "http://localhost:11434",
    });
  });

  it("rejects instance keys that violate the slug pattern", () => {
    expect(() =>
      decodeServerSettings({
        providerInstances: { "1bad": { driver: "codex" } },
      }),
    ).toThrow();
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the default", () => {
    const settings = decodeServerSettings({
      compactIdleThreads: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("reads the built-in instance's older per-provider settings", () => {
    const settings = decodeServerSettings({
      providers: { claudeAgent: { idleCompaction: "beforeCacheExpires" } },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe(
      "beforeCacheExpires",
    );
  });

  it("keeps what the old on/off switch did", () => {
    expect(decodeServerSettings({ compactIdleThreads: true }).compactIdleThreads).toBe(
      "beforeCacheExpires",
    );
    expect(decodeServerSettings({ compactIdleThreads: false }).compactIdleThreads).toBe("onReturn");
    expect(decodeServerSettings({}).compactIdleThreads).toBe("onReturn");
    expect(
      encodeServerSettings(decodeServerSettings({ compactIdleThreads: "off" })).compactIdleThreads,
    ).toBe("off");
  });
});

describe("ServerSettingsPatch", () => {
  it("keeps an empty patch empty instead of injecting full-settings defaults", () => {
    expect(decodeServerSettingsPatch({})).toEqual({});
  });
});

describe("ServerSettings worktree defaults", () => {
  it("defaults to Test Rig static naming", () => {
    const settings = decodeServerSettings({});
    expect(settings.newWorktreesStartFromOrigin).toBe(true);
    expect(settings.branchNamingMode).toBe("static");
    expect(settings.branchNamePrefix).toBe("test-rig");
    expect(settings.branchNameInstructions).toBe("");
  });

  it("does not reset naming when a settings patch omits it", () => {
    const unrelated = decodeServerSettingsPatch({ addProjectBaseDirectory: "/projects" });
    expect(unrelated.branchNamingMode).toBeUndefined();
    expect(unrelated.branchNamePrefix).toBeUndefined();
    expect(unrelated.branchNameInstructions).toBeUndefined();
  });

  it("accepts the upstream naming modes, empty prefixes, and trimmed instructions", () => {
    expect(
      decodeServerSettingsPatch({
        branchNamingMode: "custom",
        branchNamePrefix: "",
        branchNameInstructions: "  Use issue IDs.  ",
      }),
    ).toMatchObject({
      branchNamingMode: "custom",
      branchNamePrefix: "",
      branchNameInstructions: "Use issue IDs.",
    });
    expect(() => decodeServerSettingsPatch({ branchNamingMode: "unknown" })).toThrow();
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it("defaults all style settings for legacy configs", () => {
    const settings = decodeServerSettings({});

    expect(settings.sourceControlWritingStyle).toEqual({
      mode: "repo_conventions",
      commitInstructions: "",
      changeRequestTitleInstructions: "",
      changeRequestDescriptionInstructions: "",
      followChangeRequestTemplates: true,
    });
    expect(settings.sourceControlWriterModelSelection).toBeNull();
  });

  it("trims partial style updates", () => {
    const patch = decodeServerSettingsPatch({
      sourceControlWritingStyle: {
        mode: "custom",
        commitInstructions: "  Prefer concise commits.  ",
        changeRequestTitleInstructions: "  Prefer concise titles.  ",
        changeRequestDescriptionInstructions: "  Prefer concise descriptions.  ",
      },
    });

    expect(patch.sourceControlWritingStyle).toEqual({
      mode: "custom",
      commitInstructions: "Prefer concise commits.",
      changeRequestTitleInstructions: "Prefer concise titles.",
      changeRequestDescriptionInstructions: "Prefer concise descriptions.",
    });
  });

  it("drops the obsolete shared instruction without migrating it", () => {
    const settings = decodeServerSettings({
      sourceControlWritingStyle: {
        mode: "custom",
        customInstructions: "Legacy shared instruction.",
      },
    });

    expect(settings.sourceControlWritingStyle).toEqual({
      mode: "custom",
      commitInstructions: "",
      changeRequestTitleInstructions: "",
      changeRequestDescriptionInstructions: "",
      followChangeRequestTemplates: true,
    });
  });
});

describe("ServerSettings.sourceControlProviders", () => {
  it("enables only GitHub for legacy settings", () => {
    expect(decodeServerSettings({}).sourceControlProviders).toEqual({
      github: true,
    });
  });

  it("fills provider defaults around a partial stored setting", () => {
    expect(
      decodeServerSettings({
        sourceControlProviders: { github: false },
      }).sourceControlProviders,
    ).toEqual({
      github: false,
    });
  });

  it("accepts GitHub patches and discards removed integration settings", () => {
    expect(
      decodeServerSettingsPatch({ sourceControlProviders: { github: false } })
        .sourceControlProviders,
    ).toEqual({ github: false });
    const legacy = { github: false, gitlab: true, "azure-devops": true, bitbucket: true };
    expect(decodeServerSettings({ sourceControlProviders: legacy }).sourceControlProviders).toEqual(
      { github: false },
    );
    expect(
      decodeServerSettingsPatch({ sourceControlProviders: legacy }).sourceControlProviders,
    ).toEqual({ github: false });
  });
});

describe("ServerSettingsPatch.providerInstances", () => {
  it("treats providerInstances as an optional whole-map replacement", () => {
    const patch = decodeServerSettingsPatch({});
    expect(patch.providerInstances).toBeUndefined();

    const replacement = decodeServerSettingsPatch({
      providerInstances: {
        codex_personal: { driver: "codex", config: { homePath: "~/.codex" } },
      },
    });
    expect(replacement.providerInstances).toBeDefined();
    expect(replacement.providerInstances?.[ProviderInstanceId.make("codex_personal")]?.driver).toBe(
      "codex",
    );
  });

  it("preserves a fork-defined driver entry through patch decoding", () => {
    const patch = decodeServerSettingsPatch({
      providerInstances: {
        ollama_local: {
          driver: "ollama",
          config: { endpoint: "http://localhost:11434" },
        },
      },
    });
    const ollamaId = ProviderInstanceId.make("ollama_local");
    expect(patch.providerInstances?.[ollamaId]?.driver).toBe("ollama");
  });
});

describe("ServerSettingsPatch string normalization", () => {
  it("trims string settings while decoding patches", () => {
    const patch = decodeServerSettingsPatch({
      addProjectBaseDirectory: "  ~/Development  ",
      textGenerationModelSelection: { model: "  gpt-5.4-mini  " },
      observability: {
        otlpTracesUrl: "  http://localhost:4318/v1/traces  ",
      },
      providers: {
        codex: {
          binaryPath: "  /opt/homebrew/bin/codex  ",
          homePath: "  ~/.codex  ",
          launchArgs: "  --strict-config --enable foo  ",
        },
      },
      providerInstances: {
        codex_personal: {
          driver: "  codex  ",
          displayName: "  Codex Personal  ",
          config: { homePath: "  ~/.codex-personal  " },
        },
      },
    });

    expect(patch.addProjectBaseDirectory).toBe("~/Development");
    expect(patch.textGenerationModelSelection?.model).toBe("gpt-5.4-mini");
    expect(patch.observability?.otlpTracesUrl).toBe("http://localhost:4318/v1/traces");
    expect(patch.providers?.codex?.binaryPath).toBe("/opt/homebrew/bin/codex");
    expect(patch.providers?.codex?.homePath).toBe("~/.codex");
    expect(patch.providers?.codex?.launchArgs).toBe("--strict-config --enable foo");
    expect(patch.providerInstances?.[ProviderInstanceId.make("codex_personal")]?.driver).toBe(
      "codex",
    );
    expect(patch.providerInstances?.[ProviderInstanceId.make("codex_personal")]?.displayName).toBe(
      "Codex Personal",
    );
    expect(patch.providerInstances?.[ProviderInstanceId.make("codex_personal")]?.config).toEqual({
      homePath: "  ~/.codex-personal  ",
    });
  });

  it("trims encoded server settings values before validation", () => {
    const defaultSettings = decodeServerSettings({});
    const encoded = encodeServerSettings({
      ...defaultSettings,
      addProjectBaseDirectory: "  ~/Development  ",
      providers: {
        ...defaultSettings.providers,
        codex: {
          ...defaultSettings.providers.codex,
          binaryPath: "  /opt/homebrew/bin/codex  ",
          launchArgs: "  --strict-config  ",
        },
      },
    });

    expect(encoded.addProjectBaseDirectory).toBe("~/Development");
    expect(encoded.providers?.codex?.binaryPath).toBe("/opt/homebrew/bin/codex");
    expect(encoded.providers?.codex?.launchArgs).toBe("--strict-config");
  });
});

describe("usage-limit recovery opt-in", () => {
  it("defaults both choices off for fresh and existing settings", () => {
    for (const settings of [DEFAULT_SERVER_SETTINGS, decodeServerSettings({})]) {
      expect(settings.autoResumeLimitedThreads).toBe(false);
      expect(settings.snoozeLimitedThreads).toBe(false);
    }
  });

  it("keeps the choices independent in settings patches", () => {
    expect(decodeServerSettingsPatch({ autoResumeLimitedThreads: true })).toEqual({
      autoResumeLimitedThreads: true,
    });
    expect(decodeServerSettingsPatch({ snoozeLimitedThreads: true })).toEqual({
      snoozeLimitedThreads: true,
    });
  });
});

describe("default runtime mode", () => {
  it("starts new threads in Auto", () => {
    expect(decodeServerSettings({}).defaultRuntimeMode).toBe("auto");
  });

  it("reads a saved manual default as Auto and keeps Full access", () => {
    expect(
      decodeServerSettings({ defaultRuntimeMode: "approval-required" }).defaultRuntimeMode,
    ).toBe("auto");
    expect(
      decodeServerSettings({ defaultRuntimeMode: "auto-accept-edits" }).defaultRuntimeMode,
    ).toBe("auto");
    expect(decodeServerSettings({ defaultRuntimeMode: "full-access" }).defaultRuntimeMode).toBe(
      "full-access",
    );
    expect(
      decodeServerSettings({
        projectSettingsOverrides: { p: { defaultRuntimeMode: "approval-required" } },
      }).projectSettingsOverrides["p" as never]?.defaultRuntimeMode,
    ).toBe("auto");
    expect(decodeServerSettingsPatch({ defaultRuntimeMode: "approval-required" })).toMatchObject({
      defaultRuntimeMode: "auto",
    });
  });
});
