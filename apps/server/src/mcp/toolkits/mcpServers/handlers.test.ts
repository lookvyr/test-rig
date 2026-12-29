import {
  ALL_PROJECTS_TOOLS_ASSIGNMENT,
  DEFAULT_MCP_SERVER_PROVIDERS,
  type McpServerConfig,
  ProjectId,
  SecretRef,
  ToolsScopeId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Executor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import { ToolsProjectScopesService } from "../../../skills/ToolsProjectScopes.ts";
import { caller, dependencies, type Options } from "../github/testkit.ts";
import { inventory, prepareChange } from "./config.ts";
import { McpServersHandlersLive } from "./handlers.ts";
import { McpServersToolkit, type ServerInput } from "./tools.ts";

const responseJson = Schema.fromJsonString(Schema.Unknown);
const encodeResponse = Schema.encodeEffect(responseJson);
const encodeSnapshot = Schema.encodeSync(responseJson);
const projectId = ProjectId.make("local");
const project = { scopeId: ToolsScopeId.make("project:local"), projectIds: [projectId] };
const other = {
  scopeId: ToolsScopeId.make("project:other"),
  projectIds: [ProjectId.make("other")],
};
const existing: McpServerConfig = {
  providers: DEFAULT_MCP_SERVER_PROVIDERS,
  enabled: true,
  assignment: ALL_PROJECTS_TOOLS_ASSIGNMENT,
  transport: {
    type: "stdio",
    command: "/home/example/bin/docs",
    args: ["--token", "sensitive-argument"],
    env: [
      { name: "TOKEN", value: "hidden-env", sensitive: true },
      { name: "UNMARKED", value: "also-hidden", sensitive: false },
    ],
  },
};

it("omits environment values, arguments, full paths and URL credentials from server lists", () => {
  const result = inventory({
    docs: existing,
    api: {
      ...existing,
      transport: {
        type: "http",
        url: "https://alice:private@api.example.org/user-token?key=v#fragment",
        headers: [{ name: "Authorization", value: "sensitive-header", sensitive: false }],
      },
    },
  });
  expect(result.servers.docs).toMatchObject({
    command: "docs",
    argumentCount: 2,
    env: { TOKEN: { stored: true } },
  });
  expect(result.servers.api).toMatchObject({
    origin: "https://api.example.org",
    headers: { Authorization: { stored: false } },
  });
  expect(encodeSnapshot(result)).not.toMatch(
    /sensitive-|\/home|hidden|alice|private|user-token|key=|fragment/u,
  );
});

it.effect(
  "assigns only the chosen project, without rewriting another project's command or global enable flag",
  () =>
    Effect.gen(function* () {
      const change = yield* prepareChange({ command: "docs", args: ["serve"] }, undefined, project);
      const value = yield* change.build(projectId);
      expect(value?.assignment).toMatchObject({ allProjects: false, scopeIds: [project.scopeId] });
      expect(inventory({ docs: value! }, other).servers).toEqual({});
      expect(inventory({ docs: value! }, project).servers).toHaveProperty("docs");
      yield* Effect.flip(prepareChange({ command: "replacement" }, existing, project));
      const disable = yield* prepareChange({ enabled: false }, existing, project);
      const disabled = yield* disable.build(projectId);
      expect(disabled?.enabled).toBe(true);
      expect(inventory({ docs: disabled! }, project).servers).toEqual({});
      expect(inventory({ docs: disabled! }, other).servers).toHaveProperty("docs");
      expect(yield* (yield* prepareChange(null, value!, project)).build(projectId)).toBeNull();
    }).pipe(Effect.provide(Layer.mock(SecretRequests)({}))),
);

it.effect(
  "validates the destination before using any secret, including exact argument and header boundaries",
  () =>
    Effect.gen(function* () {
      for (const change of [
        { command: "a", url: "https://example.org" },
        { command: "a", headers: {} },
        { command: "a", env: { TOKEN: { stored: true as const } } },
        { command: "docs", env: { TOKEN: "private" } },
        { url: "https://example.org", headers: { authorization: { stored: true as const } } },
        { url: "https://example.org", headers: { "X-Test": "one", "x-test": "two" } },
        { url: "http://user:password@example.org" },
        { url: "https://example.org/?api_key=hidden" },
        { url: "file:///foo" },
        {
          command: "a",
          env: {
            A: { secretRef: SecretRef.make("same") },
            B: { secretRef: SecretRef.make("same") },
          },
        },
      ] satisfies ServerInput[]) {
        const problem = yield* Effect.flip(prepareChange(change, existing, undefined));
        expect(problem.code).toBe("invalid_request");
        expect(problem.message).not.toMatch(/private|hidden/u);
      }
    }),
);

const exercise = (options: Options) =>
  Effect.gen(function* () {
    const fixture = dependencies(options);
    const consumed: ProjectId[] = [];
    const layer = Layer.mergeAll(
      fixture.layer,
      Executor.layer,
      Layer.mock(ToolsProjectScopesService)({ resolve: () => Effect.succeed(project) }),
      Layer.mock(SecretRequests)({
        consume: (input) =>
          Effect.sync(() => {
            consumed.push(input.projectId);
            return "never-return-this";
          }),
      }),
    );
    const toolkit = yield* McpServersToolkit.pipe(
      Effect.provide(McpServersHandlersLive.layer.pipe(Layer.provide(layer))),
    );
    const response = yield* toolkit
      .handle("t3_mcp_server_update", {
        projectId,
        name: "docs",
        server: {
          url: "https://docs.example.org/mcp",
          headers: {
            Authorization: { secretRef: SecretRef.make("one-time-ref"), prefix: "Bearer " },
          },
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(layer));
    return { response: response.at(-1)?.result, consumed, approvals: fixture.approvals };
  });

it.effect(
  "waits for an explicit decision by the person, consuming a one-use secret only after approval",
  () =>
    Effect.gen(function* () {
      for (const mode of ["auto", "full-access"] as const) {
        const result = yield* exercise({ caller: { ...caller, runtimeMode: mode } });
        expect(result.response).toMatchObject({
          servers: {
            docs: {
              type: "http",
              allProjects: false,
              headers: { Authorization: { stored: true } },
            },
          },
        });
        expect(result.consumed).toEqual([caller.projectId]);
        expect(result.approvals).toHaveLength(1);
        expect(result.approvals[0]).toContain("https://docs.example.org/mcp");
        expect(yield* encodeResponse(result)).not.toMatch(/never-return-this|one-time-ref/u);
      }
      const refused = yield* exercise({ decision: "decline" });
      expect(refused.response).toMatchObject({ code: "capability_denied" });
      expect(refused.consumed).toEqual([]);
      for (const target of [
        { ...caller, interactionMode: "plan" as const },
        { ...caller, runtimeMode: "approval-required" as const },
        { ...caller, activeRunId: null },
      ]) {
        const result = yield* exercise({ caller: target });
        expect(result.consumed).toEqual([]);
        expect(result.approvals).toEqual([]);
      }
    }),
);
