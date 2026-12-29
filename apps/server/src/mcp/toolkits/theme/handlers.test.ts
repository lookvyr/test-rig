import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  ThemeChange,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import { ProviderContinuationRequests } from "../../../orchestration-v2/ProviderContinuationRequests.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ThemeHandlersLive } from "./handlers.ts";
import { ThemeToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("test-environment");
const providerInstanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("theme-parent");
const setup = Effect.fn(function* (
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  scopeEnvironment = environmentId,
  executor: Layer.Layer<ThreadCommandExecutor.ThreadCommandExecutor> = ThreadCommandExecutor.layer,
) {
  const caller = {
    id: threadId,
    providerInstanceId,
    activeRunId: RunId.make("active"),
    runtimeMode: "auto",
    interactionMode: "default",
    archivedAt: null,
    deletedAt: null,
  } as OrchestrationV2ThreadShell;
  const settings = yield* Settings.ServerSettingsService.pipe(
    Effect.provide(Settings.ServerSettingsService.layerTest()),
  );
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    executor,
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: scopeEnvironment,
      threadId,
      providerInstanceId,
      providerSessionId: "session",
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.sync(() => ({ ...caller, ...overrides })),
    }),
    Layer.mock(Environment.ServerEnvironment)({
      getDescriptor: Effect.succeed({
        environmentId,
        label: "Test",
        serverVersion: "test",
        platform: { os: "darwin", arch: "arm64" },
        capabilities: { repositoryIdentity: true },
      }),
    }),
    Layer.succeed(Settings.ServerSettingsService, settings),
  );
  const toolkit = yield* ThemeToolkit.pipe(
    Effect.provide(ThemeHandlersLive.layer.pipe(Layer.provide(dependencies))),
  );
  const set = (change: ThemeChange) =>
    toolkit.handle("t3_theme_set", change).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((items) => items.at(-1)),
      Effect.provide(dependencies),
    );
  const read = (themeId?: string) =>
    toolkit.handle("t3_theme_read", themeId ? { themeId } : {}).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((items) => items.at(-1)?.result),
      Effect.provide(dependencies),
    );
  return { set, read, settings };
});
const theme = {
  appearance: "dark" as const,
  name: "Night review",
  canvas: "#202534",
  accent: "#66AAFF",
  colors: { sidebar: "#1d3043" },
};

it.effect(
  "publishes, switches and resets local appearance without changing unrelated preferences",
  () =>
    Effect.gen(function* () {
      const { settings, read, set } = yield* setup();
      const before = yield* settings.getSettings;
      expect(yield* read()).toMatchObject({
        current: "standard",
        appearance: "system",
        sidebarRowLayout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      });
      const layout = { ...DEFAULT_SIDEBAR_ROW_LAYOUT, middle: ["title:wrap"] };
      expect(
        (yield* set({ themeId: "review", theme, appearance: "dark", sidebarRowLayout: layout }))
          ?.result,
      ).toEqual({ themeId: "review", appearance: "dark", published: true });
      expect(yield* read("review")).toMatchObject({
        current: "review",
        theme,
        appearance: "dark",
        sidebarRowLayout: layout,
      });
      const saved = yield* settings.getSettings;
      expect(saved).toEqual({
        ...before,
        environmentAppearance: saved.environmentAppearance,
        sidebarRowLayout: layout,
      });
      yield* set({ themeId: "ocean" });
      expect(yield* read()).toMatchObject({
        current: "ocean",
        appearance: "dark",
        sidebarRowLayout: layout,
      });
      yield* set({ themeId: "review", theme: { ...theme, name: "Updated" } });
      expect(yield* read()).toMatchObject({ published: [{ id: "review", name: "Updated" }] });
      yield* set({ themeId: "standard", appearance: "system", sidebarRowLayout: {} });
      expect(yield* read()).toMatchObject({
        current: "standard",
        appearance: "system",
        sidebarRowLayout: DEFAULT_SIDEBAR_ROW_LAYOUT,
      });
    }),
);

it.effect("refuses unsupported palettes and unknown names without a partial write", () =>
  Effect.gen(function* () {
    const { settings, read, set } = yield* setup({ runtimeMode: "full-access" });
    const before = yield* settings.getSettings;
    for (const patch of [
      {},
      { theme },
      { themeId: "unknown" },
      { themeId: "ocean", theme },
      { themeId: "review", theme: { ...theme, colors: { unknown: "#123456" } } },
      { themeId: "review", theme: { name: "Palette", appearance: "dark", accent: "#fff" } },
      { themeId: "review", theme: { ...theme, variants: { dark: { canvas: "#fff" } } } },
    ] satisfies ThemeChange[]) {
      const result = yield* set(patch);
      expect(result?.isFailure).toBe(true);
      expect(result?.result).toMatchObject({ code: "invalid_request" });
    }
    expect(yield* read("unknown")).toMatchObject({ code: "invalid_request" });
    expect(yield* settings.getSettings).toEqual(before);
    expect((yield* set({ appearance: "light" }))?.isFailure).toBe(false);
  }),
);

it.effect(
  "refuses changes from manual, stopped, plan, archived and cross-environment callers",
  () =>
    Effect.gen(function* () {
      for (const change of [
        { runtimeMode: "approval-required" },
        { runtimeMode: "auto-accept-edits" },
        { interactionMode: "plan" },
        { activeRunId: null },
        { archivedAt: yield* DateTime.now },
        { providerInstanceId: ProviderInstanceId.make("other") },
      ] satisfies Partial<OrchestrationV2ThreadShell>[]) {
        const { set, settings } = yield* setup(change);
        const denied = yield* set({ appearance: "light" });
        expect(denied?.isFailure).toBe(true);
        expect((yield* settings.getSettings).environmentAppearance).toBeUndefined();
      }
      const { set } = yield* setup({}, EnvironmentId.make("wrong"));
      expect((yield* set({ themeId: "ember" }))?.result).toMatchObject({
        code: "capability_denied",
      });
    }),
);

it.effect("waits for a pending wake before locking and refuses a lost run inside the lock", () =>
  Effect.gen(function* () {
    const order: string[] = [];
    const caller: { activeRunId: RunId | null } = { activeRunId: null };
    const executor = Layer.mock(ThreadCommandExecutor.ThreadCommandExecutor)({
      withLock: (_, effect) =>
        Effect.suspend(() => {
          order.push("lock");
          caller.activeRunId = null;
          return effect;
        }),
    });
    const { set, settings } = yield* setup(caller, environmentId, executor);
    const result = yield* set({ appearance: "light" }).pipe(
      Effect.provideService(ProviderContinuationRequests, {
        offer: () => Effect.void,
        take: Effect.never,
        settled: () =>
          caller.activeRunId === null
            ? Effect.sync(() => {
                order.push("wake");
                caller.activeRunId = RunId.make("new-run");
              })
            : undefined,
      }),
    );
    expect(order).toEqual(["wake", "lock"]);
    expect(result?.result).toMatchObject({ code: "parent_not_active" });
    expect((yield* settings.getSettings).environmentAppearance).toBeUndefined();
  }),
);

const decode = Schema.decodeUnknownSync(ThemeChange, { onExcessProperty: "error" });
const decodeWire = Schema.decodeUnknownSync(ThemeToolkit.tools.t3_theme_set.parametersSchema);
it("the MCP wire schema strips unrelated preference and custom style fields", () => {
  expect(
    decodeWire({
      themeId: "review",
      theme: { ...theme, css: "body{}", background: "hidden" },
      automaticUpdates: true,
      mcpServers: {},
    }),
  ).toEqual({ themeId: "review", theme });
});
it("rejects CSS, URLs, paths, unrelated preferences and unsupported sidebar shapes", () => {
  for (const patch of [
    { themeId: "../file" },
    { themeId: "review", theme: { ...theme, css: "div { display: none }" } },
    { themeId: "review", theme: { ...theme, background: "remote" } },
    { themeId: "review", theme: { ...theme, colors: { canvas: "url(https://example.test)" } } },
    { themeId: "grove", automaticUpdates: true },
    { themeId: "grove", mcpServers: {} },
    { appearance: "light", environmentAppearance: {} },
    { sidebarRowLayout: { ...DEFAULT_SIDEBAR_ROW_LAYOUT, top: ["title"] } },
    {
      sidebarRowLayout: {
        ...DEFAULT_SIDEBAR_ROW_LAYOUT,
        middle: [],
        hidden: ["title", "subagents"],
      },
    },
    { sidebarRowLayout: { ...DEFAULT_SIDEBAR_ROW_LAYOUT, middle: ["title:unknown"] } },
    { sidebarRowLayout: { ...DEFAULT_SIDEBAR_ROW_LAYOUT, keep: ["middle"] } },
    { sidebarRowLayout: { ...DEFAULT_SIDEBAR_ROW_LAYOUT, extra: [] } },
  ])
    expect(() => decode(patch)).toThrow();
});
