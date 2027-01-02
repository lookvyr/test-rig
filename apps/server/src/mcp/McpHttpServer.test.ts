import * as Option from "effect/Option";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { v2ThreadShell } from "../orchestration-v2/testkit/fixtures.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  RunId,
  OrchestratorMcpFailure,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { McpProtocol, McpSchema, McpServer, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter, HttpServerResponse } from "effect/http";

import * as McpHttpServer from "./McpHttpServer.ts";
import * as Access from "./McpToolAccess.ts";
import { compactToolkit } from "./advertisedJsonSchema.ts";
import { OrchestratorMcpService } from "./OrchestratorMcpService.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import * as ServerConfig from "../config.ts";

const environmentId = EnvironmentId.make("environment-mcp-test");
const threadId = ThreadId.make("thread-mcp-test");
const tabId = PreviewTabId.make("tab-mcp-test");
const alternateTabId = PreviewTabId.make("tab-mcp-alternate");
const evaluationValues: Readonly<Record<string, unknown>> = {
  "buttons()": ["Connect", "Continue"],
  text: "ready",
  number: 42,
  boolean: false,
  object: { ok: true },
  null: null,
  undefined: undefined,
};
const decodeJsonText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const invocation = {
  environmentId,
  threadId,
  providerSessionId: "provider-session-mcp-test",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});
/**
 * `McpServer` for in-process calls, which provide `McpInvocationContext`
 * around `callTool` as the auth middleware does for each /mcp request.
 */
const layerInProcessMcpServer = McpServer.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(
  (effect) =>
    Effect.flatMap(
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      Option.match({
        onNone: () => Effect.die("Provide McpInvocationContext around the in-process MCP call."),
        onSome: (scope) =>
          Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope),
      }),
    ),
  { global: true },
).pipe(Layer.provideMerge(McpServer.McpServer.layer));

const TestLayer = McpHttpServer.PreviewToolkitRegistrationLive.pipe(
  Layer.provide(Layer.mock(SecretRequests)({})),
  Layer.provide(
    Layer.mock(ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({
          ...v2ThreadShell,
          id,
          activeRunId: RunId.make("preview-run"),
          providerInstanceId: invocation.providerInstanceId,
        }),
    }),
  ),
  Layer.provideMerge(layerInProcessMcpServer),
  Layer.provideMerge(
    PreviewAutomationBroker.layer.pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "test-rig-mcp-snapshots-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const recordingTools = (calls: Array<unknown>) => {
  const toolkit = Toolkit.make(
    OrchestratorToolkit.tools.delegate_task,
    OrchestratorToolkit.tools.create_threads,
    OrchestratorToolkit.tools.t3_thread_read,
    ThreadToolkit.tools.t3_thread_organize,
  );
  const record = Access.reads((input: unknown) =>
    Effect.sync(() => calls.push(input)).pipe(
      Effect.andThen(
        Effect.fail(
          new OrchestratorMcpFailure({
            code: "thread_not_found",
            message: "Recorded.",
          }),
        ),
      ),
    ),
  );
  return Layer.merge(
    McpHttpServer.captainToolRestrictions,
    compactToolkit(
      Access.toLayer(toolkit, {
        delegate_task: record,
        create_threads: record,
        t3_thread_read: record,
        t3_thread_organize: record,
      }),
    ),
  ).pipe(
    Layer.provide(Layer.mock(OrchestratorMcpService)({})),
    Layer.provide(Layer.mock(ThreadManagementService)({})),
    Layer.provideMerge(layerInProcessMcpServer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const callTool = (name: string, args: Record<string, unknown>) =>
  McpServer.McpServer.use((server) =>
    server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      ),
  );

it.effect(
  "rejects misdirected calls before a handler can act on the caller or default model",
  () => {
    const calls: Array<unknown> = [];
    return Effect.gen(function* () {
      const reject = (name: string, args: Record<string, unknown>) =>
        callTool(name, args).pipe(
          Effect.flip,
          Effect.map((error) => {
            expect(error).toBeInstanceOf(McpSchema.InvalidParams);
            return error.message;
          }),
        );
      const organize = yield* reject("t3_thread_organize", {
        action: "archive",
        targetThreadId: "sensitive-value",
      });
      expect(organize).toContain('Unknown argument "targetThreadId"');
      expect(organize).toContain("threadId");
      expect(organize).not.toContain("sensitive-value");
      for (const target of [
        { modelId: "wrong" },
        { environmentId: "peer" },
        { projectID: "other" },
      ]) {
        for (const value of [target, encodeJsonText(target)]) {
          const error = yield* reject("delegate_task", { task: "Inspect", target: value });
          expect(error).toContain(`Unknown argument "target.${Object.keys(target)[0]}"`);
          expect(error).toContain("target.model");
        }
        const error = yield* reject("create_threads", { threads: [{}, { target }] });
        expect(error).toContain(`threads[1].target.${Object.keys(target)[0]}`);
      }
      for (const target of ["{model:", '{"model":42}', { options: { effort: [] } }]) {
        yield* reject("delegate_task", { task: "Inspect", target });
      }
      expect(calls).toEqual([]);
    }).pipe(Effect.provide(recordingTools(calls)));
  },
);

it.effect("a captain cannot call a tool remembered from before promotion", () => {
  const calls: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const invoke = (name: string, args: Record<string, unknown>) =>
      server.callTool({ name, arguments: args }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...invocation,
          capabilities: new Set(["captain", "orchestration"] as const),
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const refusal = yield* Effect.flip(invoke("t3_thread_organize", { action: "archive" }));
    expect(refusal.message).toContain("delegate the work");
    expect(calls).toHaveLength(0);
    yield* invoke("delegate_task", { task: "Inspect the source" });
    expect(calls).toHaveLength(1);
  }).pipe(Effect.provide(recordingTools(calls)));
});

it.effect("accepts advertised nulls, provider options and JSON-encoded targets", () => {
  const calls: Array<unknown> = [];
  return Effect.gen(function* () {
    const task = "Inspect";
    const target = {
      projectId: "other",
      providerInstanceId: "codex",
      model: "test-model",
      options: { effort: "high" },
    };
    yield* callTool("delegate_task", { task, target });
    yield* callTool("delegate_task", { task, target: encodeJsonText(target), title: null });
    yield* callTool("t3_thread_organize", { action: "archive", threadId });
    yield* callTool("t3_thread_read", { threadId });
    yield* callTool("t3_thread_read", { threadId, view: null, afterPosition: null });
    yield* callTool("delegate_task", { task, target: { ...target, driverKind: null } });
    yield* callTool("delegate_task", {
      task,
      target: encodeJsonText({ ...target, driverKind: null }),
    });
    expect(calls).toHaveLength(7);
    expect(calls[0]).toEqual({
      task,
      target: { ...target, options: [{ id: "effort", value: "high" }] },
    });
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2]).toEqual({ action: "archive", threadId });
    expect(calls[4]).toEqual(calls[3]);
    expect(calls[5]).toEqual(calls[0]);
    expect(calls[6]).toEqual(calls[0]);
  }).pipe(Effect.provide(recordingTools(calls)));
});

it.effect("validates custom snapshot arguments before requesting a browser image", () =>
  Effect.gen(function* () {
    const response = yield* callTool("preview_snapshot", { wrongTabId: tabId });
    expect(response.isError).toBe(true);
    expect(response.content).toContainEqual({
      type: "text",
      text: expect.stringContaining('Unknown argument "wrongTabId"'),
    });
  }).pipe(Effect.provide(TestLayer)),
);

it("normalizes empty successful notification responses to accepted", () => {
  const notificationResponse = McpHttpServer.normalizeMcpHttpResponse(
    HttpServerResponse.text("", { status: 200, contentType: "application/json" }),
  );
  expect(notificationResponse.status).toBe(202);

  const resultResponse = McpHttpServer.normalizeMcpHttpResponse(
    HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id: 1, result: {} }),
  );
  expect(resultResponse.status).toBe(200);
});

it.effect("returns bounded structural preview snapshot failures", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const events = yield* broker.connect({
        clientId: "mcp-failure-client",
        environmentId,
      });
      yield* Stream.runForEach(events, (event) =>
        event.type === "connected"
          ? Effect.void
          : broker.respond({
              clientId: "mcp-failure-client",
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: false,
              error: {
                _tag: "PreviewAutomationExecutionError",
                message: "sensitive renderer failure",
                detail: { consoleOutput: "sensitive browser output" },
              },
            }),
      ).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      const snapshot = yield* server
        .callTool({ name: "preview_snapshot", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

      expect(snapshot.isError).toBe(true);
      expect(snapshot.content).toEqual([
        { type: "text", text: "Preview snapshot failed: PreviewAutomationExecutionError." },
      ]);
      expect(snapshot.structuredContent).toEqual({
        error: {
          _tag: "PreviewAutomationExecutionError",
          operation: "snapshot",
          failureCount: 1,
        },
      });
    }),
  ).pipe(Effect.provide(TestLayer)),
);

it.effect("terminates HTTP MCP sessions with DELETE", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const serverLayer = McpServer.layerHttp({
        name: "MCP termination test",
        allowSessionTermination: true,
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2025_06_18],
      });
      yield* HttpRouter.serve(serverLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(Layer.build);
      const httpClient = yield* HttpClient.HttpClient;

      const initializeResponse = yield* httpClient.post("/mcp", {
        headers: { accept: "application/json, text/event-stream" },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mcp-test","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      const sessionId = initializeResponse.headers["mcp-session-id"];
      expect(initializeResponse.status).toBe(200);
      expect(sessionId).not.toBeNull();

      const missingSessionResponse = yield* httpClient.del("/mcp");
      expect(missingSessionResponse.status).toBe(400);

      const unknownSessionResponse = yield* httpClient.del("/mcp", {
        headers: { "mcp-session-id": "unknown-session" },
      });
      expect(unknownSessionResponse.status).toBe(404);

      const terminateResponse = yield* httpClient.del("/mcp", {
        headers: { "mcp-session-id": sessionId! },
      });
      expect(terminateResponse.status).toBe(204);

      const reusedSessionResponse = yield* httpClient.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-session-id": sessionId!,
        },
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":2,"method":"ping","params":{}}`,
          "application/json",
        ),
      });
      expect(reusedSessionResponse.status).toBe(404);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("registers annotated tools and preserves authenticated request context", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const routedRequests: Array<{
        readonly operation: string;
        readonly tabId?: string | undefined;
        readonly input: unknown;
      }> = [];
      let snapshotHost: "current" | "legacy" | "missingPixels" = "current";
      const events = yield* broker.connect({
        clientId: "mcp-test-client",
        environmentId,
      });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Effect.void;
        routedRequests.push(event.request);
        return broker.respond({
          clientId: "mcp-test-client",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result:
            event.request.operation === "snapshot"
              ? {
                  url: "http://example.test/",
                  title: "Example",
                  loading: false,
                  visibleText: "Example",
                  interactiveElements: [],
                  accessibilityTree: '- button "Go" [ref=t3-test-e1]',
                  consoleEntries: [],
                  networkEntries: [],
                  actionTimeline: [],
                  screenshot:
                    snapshotHost === "missingPixels" ||
                    (snapshotHost === "current" &&
                      (event.request.input as { pixelsRequired?: boolean }).pixelsRequired ===
                        false)
                      ? { width: 10, height: 5 }
                      : {
                          mimeType: "image/png",
                          data: Buffer.from("png").toString("base64"),
                          width: 10,
                          height: 5,
                        },
                }
              : event.request.operation === "evaluate"
                ? evaluationValues[(event.request.input as { expression: string }).expression]
                : event.request.operation === "press"
                  ? undefined
                  : {
                      available: true,
                      visible: true,
                      tabId,
                      url: "http://example.test/",
                      title: "Example",
                      loading: false,
                    },
        });
      }).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;

      const statusTool = server.tools.find(({ tool }) => tool.name === "preview_status");
      expect(statusTool?.tool.annotations?.readOnlyHint).toBe(true);
      expect(statusTool?.tool.annotations?.idempotentHint).toBe(true);
      expect(statusTool?.tool.annotations?.destructiveHint).toBe(false);

      const snapshotTool = server.tools.find(({ tool }) => tool.name === "preview_snapshot");
      expect(snapshotTool?.tool.annotations?.readOnlyHint).toBe(true);
      expect(snapshotTool?.tool.annotations?.idempotentHint).toBe(true);
      expect(snapshotTool?.tool.annotations?.openWorldHint).toBe(true);

      const clickTool = server.tools.find(({ tool }) => tool.name === "preview_act");
      expect(clickTool?.tool.annotations?.readOnlyHint).toBe(false);
      expect(clickTool?.tool.annotations?.destructiveHint).toBe(true);
      expect(clickTool?.tool.annotations?.openWorldHint).toBe(true);

      const navigateTool = server.tools.find(({ tool }) => tool.name === "preview_navigate");
      expect(navigateTool?.tool.annotations?.destructiveHint).toBe(false);
      expect(navigateTool?.tool.annotations?.openWorldHint).toBe(true);

      const status = yield* server
        .callTool({ name: "preview_status", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(status.isError).toBe(false);
      expect(status.structuredContent).toMatchObject({
        available: true,
        tabId,
      });

      const malformed = yield* server
        .callTool({ name: "preview_act", arguments: { action: "click", selector: "" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.flip,
        );
      expect(malformed).toBeInstanceOf(McpSchema.InvalidParams);

      const snapshot = yield* server
        .callTool({ name: "preview_snapshot", arguments: { tabId: alternateTabId } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(snapshot.isError).toBe(false);
      // Images are opt-in, and empty lists are left out.
      expect(snapshot.content).toHaveLength(1);
      expect(snapshot.structuredContent).toEqual({
        url: "http://example.test/",
        title: "Example",
        loading: false,
        screenshot: { mimeType: "image/png", width: 10, height: 5 },
        visibleText: "Example",
        accessibilityTree: '- button "Go" [ref=t3-test-e1]',
      });
      const snapshotText = snapshot.content[0];
      expect(snapshotText?.type === "text" ? decodeJsonText(snapshotText.text) : undefined).toEqual(
        snapshot.structuredContent,
      );
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      expect(yield* fileSystem.exists(config.browserArtifactsDir)).toBe(false);

      const withImage = yield* server
        .callTool({ name: "preview_snapshot", arguments: { includeImage: true } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(withImage.isError).toBe(false);
      expect(withImage.content.map(({ type }) => type)).toEqual(["text", "image"]);
      // Codex drops an image that sits beside structuredContent.
      expect(withImage.structuredContent).toBeUndefined();
      expect(yield* fileSystem.exists(config.browserArtifactsDir)).toBe(false);
      const saved = yield* server
        .callTool({
          name: "preview_snapshot",
          arguments: { tabId: alternateTabId, includeImage: false, save: true },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(saved.isError).toBe(false);
      expect(saved.content.every((content) => content.type === "text")).toBe(true);
      const metadata = saved.structuredContent as {
        screenshotPath: string;
        screenshotMarkdown: string;
      };
      expect(Object.keys(metadata).toSorted()).toEqual([
        "screenshotMarkdown",
        "screenshotPath",
        "url",
      ]);
      const path = yield* Path.Path;
      expect(metadata.screenshotMarkdown).toBe(
        `![Browser screenshot](/browser-artifacts/${path.basename(metadata.screenshotPath)})`,
      );
      expect(metadata.screenshotPath).toContain(
        `${config.browserArtifactsDir}/browser-screenshot-example-test-`,
      );
      expect(yield* fileSystem.readFileString(metadata.screenshotPath)).toBe("png");
      const firstText = saved.content[0];
      expect(firstText?.type === "text" ? decodeJsonText(firstText.text) : undefined).toEqual(
        saved.structuredContent,
      );
      // Only a save asks the browser for the full-size capture.
      expect(
        routedRequests
          .filter(({ operation }) => operation === "snapshot")
          .map(({ input }) => input),
      ).toEqual([{ pixelsRequired: false }, {}, { fullScreenshot: true, screenshotOnly: true }]);
      snapshotHost = "legacy";
      const legacy = yield* server
        .callTool({ name: "preview_snapshot", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(legacy.structuredContent).toEqual(snapshot.structuredContent);
      snapshotHost = "missingPixels";
      const missing = yield* server
        .callTool({ name: "preview_snapshot", arguments: { includeImage: true } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(missing.isError).toBe(true);
      snapshotHost = "current";

      const evaluateTool = server.tools.find(({ tool }) => tool.name === "preview_evaluate");
      expect(evaluateTool?.tool.outputSchema).toMatchObject({ type: "object" });
      for (const [expression, value] of Object.entries(evaluationValues)) {
        const evaluated = yield* server
          .callTool({ name: "preview_evaluate", arguments: { expression } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
        expect(evaluated.isError).toBe(false);
        expect(evaluated.structuredContent).toEqual({ value: value ?? null });
        const text = evaluated.content[0];
        expect(text?.type === "text" ? decodeJsonText(text.text) : undefined).toEqual({
          value: value ?? null,
        });
      }

      yield* fileSystem.remove(config.browserArtifactsDir, { recursive: true });
      yield* fileSystem.writeFileString(config.browserArtifactsDir, "prevent directory creation");
      const failedSave = yield* server
        .callTool({ name: "preview_snapshot", arguments: { save: true } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(failedSave.isError).toBe(true);
      expect(failedSave.content).toEqual([
        { type: "text", text: "Preview snapshot failed: PreviewScreenshotSaveError." },
      ]);
      expect(failedSave.structuredContent).toEqual({
        error: { _tag: "PreviewScreenshotSaveError", operation: "snapshot", failureCount: 1 },
      });
      expect(routedRequests.find(({ operation }) => operation === "snapshot")?.tabId).toBe(
        alternateTabId,
      );

      const press = yield* server
        .callTool({ name: "preview_act", arguments: { action: "press", key: "Enter" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(press.isError).toBe(false);
      expect(press.structuredContent).toBeNull();
      expect(press.content).toEqual([{ type: "text", text: "null" }]);
    }),
  ).pipe(Effect.provide(TestLayer)),
);
