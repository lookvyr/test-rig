import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import { ProjectToolkit } from "./toolkits/project/tools.ts";
import * as Access from "./McpToolAccess.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { compactJsonSchema, compactToolkit, decodeAsAdvertised } from "./advertisedJsonSchema.ts";

it("compacts schema noise without changing semantic nulls, union requirements, or literal data", () => {
  expect(
    compactJsonSchema({
      type: "object",
      additionalProperties: true,
      properties: {
        maximum: {
          type: "integer",
          minimum: Number.MIN_SAFE_INTEGER,
          maximum: Number.MAX_SAFE_INTEGER,
        },
        clearable: { anyOf: [{ type: "string" }, { type: "null" }] },
        mode: { anyOf: [{ anyOf: [{ const: "one" }, { const: "two" }] }, { const: "one" }] },
        literal: { const: { additionalProperties: true, maximum: Number.MAX_SAFE_INTEGER } },
        count: { type: "integer", minimum: 1, maximum: 25 },
      },
      anyOf: [
        { properties: { action: { const: "rename" } }, required: ["action", "title"] },
        { properties: { action: { const: "clear" } }, required: ["action"] },
      ],
    }),
  ).toEqual({
    type: "object",
    properties: {
      maximum: { type: "integer" },
      clearable: { anyOf: [{ type: "string" }, { type: "null" }] },
      mode: { anyOf: [{ const: "one" }, { const: "two" }] },
      literal: { const: { additionalProperties: true, maximum: Number.MAX_SAFE_INTEGER } },
      count: { type: "integer", minimum: 1, maximum: 25 },
    },
    anyOf: [
      { properties: { action: { const: "rename" } }, required: ["action", "title"] },
      { properties: { action: { const: "clear" } }, required: ["action"] },
    ],
  });
});

it.effect(
  "registration advertises compact inputs while keeping validation and nullable updates",
  () => {
    const probe = Toolkit.make(
      Tool.make("compact_probe", {
        parameters: Schema.Struct({
          count: Schema.Int,
          label: Schema.optional(Schema.NullOr(Schema.String)),
        }),
        success: Schema.Unknown,
      }),
    );
    const calls: Array<unknown> = [];
    const layer = compactToolkit(
      Access.toLayer(probe, {
        compact_probe: Access.reads((input) =>
          Effect.sync(() => {
            calls.push(input);
            return input;
          }),
        ),
      }),
    ).pipe(Layer.provideMerge(McpServer.McpServer.layer));
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      clientCapabilities: {},
      clientInfo: { name: "compact-test", version: "1" },
      protocolVersion: "2025-06-18",
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "compact-test", version: "1" },
      },
      getClient: Effect.die("unused"),
    });
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const input = server.tools.find(({ tool }) => tool.name === "compact_probe")!.tool
        .inputSchema;
      expect(input.additionalProperties).toBeUndefined();
      const call = (args: unknown) =>
        server.callTool({ name: "compact_probe", arguments: args as Record<string, unknown> });
      expect((yield* call({ count: 1, label: null })).isError).toBe(false);
      expect(calls).toEqual([{ count: 1, label: null }]);
      expect(yield* call({ count: 1.5 }).pipe(Effect.flip)).toBeInstanceOf(McpSchema.InvalidParams);
      expect(yield* call({ count: Number.MAX_SAFE_INTEGER + 1 }).pipe(Effect.flip)).toBeInstanceOf(
        McpSchema.InvalidParams,
      );
      const unknown = yield* call({
        count: 1,
        ["__proto__"]: "secret",
        ["long".repeat(90)]: true,
        a: 1,
        b: 1,
        c: 1,
        d: 1,
      }).pipe(Effect.flip);
      expect(unknown).toBeInstanceOf(McpSchema.InvalidParams);
      expect(unknown.message).toContain('"__proto__"');
      expect(unknown.message).toContain("and 1 more");
      expect(unknown.message).not.toContain("secret");
      expect(unknown.message).not.toContain("long".repeat(17));
      expect(calls).toHaveLength(1);
    }).pipe(Effect.provideService(McpSchema.McpServerClient, client), Effect.provide(layer));
  },
);

const projects = decodeAsAdvertised(ProjectToolkit).tools;
const launch = Schema.decodeUnknownSync(projects.t3_thread_launch.parametersSchema);

it.each([
  { workspaceStrategy: { type: "worktree", baseReff: "parent" } },
  {
    workspaceStrategy: { type: "existing_worktree", worktreePath: "/checkout", baseRef: "ignored" },
  },
  { workspaceStrategy: { type: "root", repositories: [{ path: "/repo" }] } },
  {
    workspaceStrategy: {
      type: "worktree",
      repositories: [{ path: "/repo", environmentId: "other" }],
    },
  },
  { modelSelection: { instanceId: "claude", model: "sonnet", environmentId: "remote" } },
  { modelSelection: { provider: "claude", model: "sonnet", modelId: "typo" } },
  { modelSelection: { provider: "codex", instanceId: "claude", model: "sonnet" } },
])("rejects a misdirected launch before it chooses defaults (%j)", (input) => {
  expect(() => launch({ title: "Review", ...input })).toThrow();
});

it("keeps valid checkout strategies, provider aliases, and open model option maps", () => {
  const workspaceStrategy = {
    type: "worktree",
    baseRef: "parent",
    branch: "review",
    startFromOrigin: false,
    repositories: [{ path: "/repo" }],
  };
  const modelSelection = {
    provider: "claude",
    instanceId: null,
    model: "sonnet",
    options: { effort: "high", custom: true },
  };
  expect(launch({ title: "Review", workspaceStrategy, modelSelection })).toEqual({
    title: "Review",
    workspaceStrategy,
    modelSelection: {
      instanceId: "claude",
      model: "sonnet",
      options: [
        { id: "effort", value: "high" },
        { id: "custom", value: true },
      ],
    },
  });
  for (const strategy of [
    { type: "root", branch: "main" },
    { type: "existing_worktree", worktreePath: "/checkout" },
    { type: "worktree" },
  ]) {
    expect(launch({ title: "Review", workspaceStrategy: strategy })).toEqual({
      title: "Review",
      workspaceStrategy: strategy,
    });
  }
});

it("also protects model selection when changing project defaults or an existing thread", () => {
  const modelSelection = { instanceId: "claude", model: "sonnet", environmentId: "remote" };
  const update = Schema.decodeUnknownSync(projects.t3_project_update.parametersSchema);
  const configure = Schema.decodeUnknownSync(
    decodeAsAdvertised(ThreadToolkit).tools.t3_thread_configure.parametersSchema,
  );
  expect(() => update({ projectId: "p1", defaultModelSelection: modelSelection })).toThrow();
  expect(() => configure({ modelSelection })).toThrow();
  expect(configure({ modelSelection: { instanceId: "claude", model: "sonnet" } })).toBeDefined();
  expect(update({ projectId: "p1", defaultModelSelection: null })).toBeDefined();
});
