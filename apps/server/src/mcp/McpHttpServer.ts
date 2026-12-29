import {
  advertisedJsonSchema,
  compactToolkit,
  decodeAsAdvertised,
} from "./advertisedJsonSchema.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as ThreadMetadataMcpService from "./ThreadMetadataMcpService.ts";
import * as WorktreeMcpService from "./WorktreeMcpService.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { OrchestratorToolkitHandlersLive } from "./toolkits/orchestrator/handlers.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ThreadToolkitHandlersLive } from "./toolkits/thread/handlers.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";
import { WorktreeToolkitHandlersLive } from "./toolkits/worktree/handlers.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { PreviewControlsHandlersLive } from "./toolkits/previewControls/handlers.ts";
import { McpServersToolkit } from "./toolkits/mcpServers/tools.ts";
import { McpServersHandlersLive } from "./toolkits/mcpServers/handlers.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import { ThemeHandlersLive } from "./toolkits/theme/handlers.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { EnvironmentHandlersLive } from "./toolkits/environment/handlers.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ProjectHandlersLive } from "./toolkits/project/handlers.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import { HtmlPreviewTool, HtmlPreviewToolkit, HtmlRenderToolkit } from "./toolkits/html/tools.ts";
import { HtmlPreviewHandlersLive, HtmlRenderHandlersLive } from "./toolkits/html/handlers.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import { AttachmentHandlersLive } from "./toolkits/attachment/handlers.ts";
import { guideStoreLayer } from "./toolkits/github/guideStore.ts";
import { GitHubToolkit } from "./toolkits/github/tools.ts";
import { GitHubHandlersLive } from "./toolkits/github/handlers.ts";
import { JiraService } from "../jira/JiraService.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import { IssuesHandlersLive } from "./toolkits/issues/handlers.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import { PullRequestsToolkitHandlersLive } from "./toolkits/pullRequests/handlers.ts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as Types from "effect/Types";
import { AiError, McpProtocol, McpSchema, McpServer, Tool } from "effect/unstable/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import {
  OrchestratorMcpFailure,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
} from "@t3tools/contracts";

import packageJson from "../../package.json" with { type: "json" };
import type * as ServerConfig from "../config.ts";
import { saveScreenshot, savedScreenshotMetadata, snapshotMetadata } from "./PreviewSnapshot.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";
import {
  PreviewSnapshotToolkitHandlersLive,
  PreviewStandardToolkitHandlersLive,
} from "./toolkits/preview/handlers.ts";
import {
  PreviewSnapshotTool,
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
} from "./toolkits/preview/tools.ts";

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const unauthorized = HttpServerResponse.jsonUnsafe(
  {
    error: "invalid_mcp_credential",
    message: "A valid provider-scoped MCP bearer credential is required.",
  },
  {
    status: 401,
    headers: {
      "cache-control": "no-store",
      "www-authenticate": "Bearer",
    },
  },
);

type AuthenticatedHttpEffect = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext.McpInvocationContext
>;

type McpAuthMiddleware = (
  httpEffect: AuthenticatedHttpEffect,
) => Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  HttpServerRequest.HttpServerRequest
>;

export const normalizeMcpHttpResponse = (
  response: HttpServerResponse.HttpServerResponse,
): HttpServerResponse.HttpServerResponse => {
  const bodyIsEmpty =
    response.body._tag === "Empty" ||
    (response.body._tag === "Uint8Array" && response.body.contentLength === 0) ||
    (response.body._tag === "Raw" && response.body.contentLength === 0);
  return response.status === 200 && bodyIsEmpty
    ? HttpServerResponse.setStatus(response, 202)
    : response;
};

const makeMcpAuthMiddleware = Effect.all({
  registry: McpSessionRegistry.McpSessionRegistry,
  settings: ServerSettingsService,
  jira: JiraService,
  threads: ThreadManagementService.ThreadManagementService,
}).pipe(
  Effect.map(({ registry, settings, jira, threads }): McpAuthMiddleware =>
    Effect.fn("McpHttpServer.authenticateRequest")(function* (httpEffect) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const authorization = request.headers.authorization;
      const token =
        authorization?.startsWith("Bearer ") === true
          ? authorization.slice("Bearer ".length).trim()
          : "";
      const invocation = yield* registry.resolve(token);
      if (!invocation) {
        // Without this the only symptom of a dead credential is the agent
        // quietly losing the product-native toolkit for the rest of its
        // session, with nothing on the server to explain why.
        yield* Effect.logWarning("rejected MCP request with an unusable credential", {
          reason: token.length === 0 ? "missing_bearer_token" : "unknown_or_expired_token",
        });
        return unauthorized;
      }
      const discovery = yield* settings.getSettings.pipe(
        Effect.map((value) => ({
          threadGroups: value.threadGroupsEnabled,
          githubEnabled: value.sourceControlProviders.github,
          jiraEnabled: value.jiraEnabled,
        })),
        Effect.orElseSucceed(() => ({
          threadGroups: false,
          githubEnabled: false,
          jiraEnabled: false,
        })),
      );
      const binding =
        discovery.jiraEnabled && !discovery.githubEnabled
          ? yield* threads.getThreadShell(invocation.threadId).pipe(
              Effect.flatMap((thread) =>
                thread && !thread.deletedAt
                  ? jira.forProject(thread.projectId)
                  : Effect.succeed(undefined),
              ),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      return yield* httpEffect.pipe(
        Effect.provideService(
          McpInvocationContext.credentialIsCurrent,
          registry.resolve(token).pipe(Effect.map((current) => current === invocation)),
        ),
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...invocation,
          ...discovery,
          jiraAccess: binding ? (binding.agentTools ? "full" : "links") : undefined,
        }),
        Effect.map(normalizeMcpHttpResponse),
      );
    }),
  ),
  Effect.withSpan("McpHttpServer.makeAuthMiddleware"),
);

const McpAuthMiddlewareLive = HttpRouter.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(makeMcpAuthMiddleware).layer;

const parameterValidationMessage = (error: unknown) =>
  AiError.isAiError(error) && error.reason._tag === "ToolParameterValidationError"
    ? error.reason.message
    : undefined;

const previewSnapshotFailure = <E>(cause: Cause.Cause<E>) => {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
    return Effect.failCause(cause).pipe(Effect.orDie);
  }
  const failures = cause.reasons.filter(Cause.isFailReason);
  const firstFailure = failures[0]?.error;
  const errorTag =
    typeof firstFailure === "object" &&
    firstFailure !== null &&
    "_tag" in firstFailure &&
    typeof firstFailure._tag === "string"
      ? firstFailure._tag
      : "PreviewSnapshotError";
  const result = new McpSchema.CallToolResult({
    isError: true,
    structuredContent: {
      error: {
        _tag: errorTag,
        operation: "snapshot",
        failureCount: failures.length,
      },
    },
    content: [
      {
        type: "text",
        text: parameterValidationMessage(firstFailure) ?? `Preview snapshot failed: ${errorTag}.`,
      },
    ],
  });
  return Effect.logWarning("preview snapshot failed", {
    operation: "snapshot",
    errorTag,
    failureCount: failures.length,
  }).pipe(Effect.as(result));
};

const registerPreviewSnapshot = Effect.fn("McpHttpServer.registerPreviewSnapshot")(function* () {
  const server = yield* McpServer.McpServer;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const saveServices = yield* Effect.context<
    ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | Crypto.Crypto
  >();
  const built = yield* decodeAsAdvertised(PreviewSnapshotToolkit);
  const tool = PreviewSnapshotTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        ...Context.getOption(tool.annotations, Tool.Title).pipe(
          Option.map((title) => ({ title })),
          Option.getOrUndefined,
        ),
        readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
        destructiveHint: Context.get(tool.annotations, Tool.Destructive),
        idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
        openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return built.handle("preview_snapshot", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.flatMap(({ encodedResult }) =>
            Effect.gen(function* () {
              const snapshot = encodedResult as
                | PreviewAutomationSnapshot
                | PreviewAutomationSnapshotMetadata;
              const includeImage = payload?.includeImage === true;
              const png = "data" in snapshot.screenshot ? snapshot.screenshot : undefined;
              if (
                (payload?.save === true || includeImage) &&
                (!png?.data || png.mimeType !== "image/png")
              ) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Preview snapshot did not contain requested PNG pixels.",
                });
              }
              const decode = (data: string) => new Uint8Array(Buffer.from(data, "base64"));
              const screenshotPath =
                payload?.save === true && png
                  ? yield* saveScreenshot(
                      snapshot.url,
                      decode((snapshot.fullScreenshot ?? png).data),
                    )
                  : undefined;
              // Images cost ~1.5K tokens and providers replay them on later requests; send them only when asked.
              if (screenshotPath !== undefined && !includeImage) {
                const saved = savedScreenshotMetadata(snapshot.url, screenshotPath);
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: saved,
                  content: [{ type: "text", text: encodeJsonText(saved) }],
                });
              }
              const metadata = snapshotMetadata(snapshot, screenshotPath);
              const text = { type: "text" as const, text: encodeJsonText(metadata) };
              if (!includeImage || !png) {
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent: metadata,
                  content: [text],
                });
              }
              // Codex reads only structuredContent when it is present and drops the image beside it.
              return new McpSchema.CallToolResult({
                isError: false,
                content: [
                  text,
                  {
                    type: "image" as const,
                    data: decode(png.data),
                    mimeType: png.mimeType,
                  },
                ],
              });
            }),
          ),
          Effect.provide(saveServices),
          Effect.matchCauseEffect({
            onFailure: previewSnapshotFailure,
            onSuccess: Effect.succeed,
          }),
        );
      }),
  });
});

const PreviewStandardToolkitRegistrationLive = compactToolkit(PreviewStandardToolkit).pipe(
  Layer.provide(PreviewStandardToolkitHandlersLive),
);

const PreviewSnapshotRegistrationLive = Layer.effectDiscard(registerPreviewSnapshot()).pipe(
  Layer.provide(PreviewSnapshotToolkitHandlersLive),
);

export const PreviewToolkitRegistrationLive = Layer.mergeAll(
  PreviewStandardToolkitRegistrationLive,
  PreviewSnapshotRegistrationLive,
);

export const OrchestratorToolkitRegistrationLive = compactToolkit(OrchestratorToolkit).pipe(
  Layer.provide(OrchestratorToolkitHandlersLive),
  Layer.provide(OrchestratorMcpService.layer),
  Layer.provide(ThreadMetadataMcpService.layer),
);

export const ThreadToolkitRegistrationLive = compactToolkit(ThreadToolkit).pipe(
  Layer.provide(ThreadToolkitHandlersLive),
);

const WorktreeToolkitRegistrationLive = compactToolkit(WorktreeToolkit).pipe(
  Layer.provide(WorktreeToolkitHandlersLive),
  Layer.provide(WorktreeMcpService.layer),
);

const PreviewControlsRegistrationLive = compactToolkit(PreviewControlsToolkit).pipe(
  Layer.provide(PreviewControlsHandlersLive),
);

const ThemeRegistrationLive = compactToolkit(ThemeToolkit).pipe(Layer.provide(ThemeHandlersLive));

const EnvironmentRegistrationLive = compactToolkit(EnvironmentToolkit).pipe(
  Layer.provide(EnvironmentHandlersLive),
);

const ProjectRegistrationLive = compactToolkit(ProjectToolkit).pipe(
  Layer.provide(ProjectHandlersLive),
);

// MCP images belong in image content, never base64 inside the text metadata.
const registerHtmlPreview = Effect.fn("McpHttpServer.registerHtmlPreview")(function* () {
  const server = yield* McpServer.McpServer;
  const services = yield* Effect.context<
    | HtmlRender.HtmlRender
    | ThreadManagementService.ThreadManagementService
    | ProjectService.ProjectService
  >();
  const built = yield* decodeAsAdvertised(HtmlPreviewToolkit);
  const tool = HtmlPreviewTool;
  yield* server.addTool({
    tool: new McpSchema.Tool({
      name: tool.name,
      description: Tool.getDescription(tool),
      inputSchema: advertisedJsonSchema(tool),
      annotations: {
        title: "Preview HTML",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    }),
    annotations: tool.annotations,
    handle: (payload) =>
      Effect.withFiber((fiber) => {
        const invocation = Context.getUnsafe(
          fiber.context,
          McpInvocationContext.McpInvocationContext,
        );
        return built.handle("html_preview", payload).pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provide(services),
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.map(({ encodedResult }) => {
            const { screenshot, ...metadata } = encodedResult as Tool.Success<
              typeof HtmlPreviewTool
            >;
            return new McpSchema.CallToolResult({
              isError: false,
              structuredContent: metadata,
              content: [
                { type: "text", text: encodeJsonText(metadata) },
                {
                  type: "image",
                  data: new Uint8Array(Buffer.from(screenshot.data, "base64")),
                  mimeType: screenshot.mimeType,
                },
              ],
            });
          }),
          Effect.catch((error) =>
            Effect.succeed(
              new McpSchema.CallToolResult({
                isError: true,
                content: [
                  {
                    type: "text",
                    text:
                      error._tag === "OrchestratorMcpFailure"
                        ? error.message
                        : (parameterValidationMessage(error) ??
                          "HTML preview failed: invalid input or tool response."),
                  },
                ],
              }),
            ),
          ),
        );
      }),
  });
});

export const HtmlPreviewRegistrationLive = Layer.effectDiscard(registerHtmlPreview()).pipe(
  Layer.provide(HtmlPreviewHandlersLive),
);

const HtmlRenderRegistrationLive = Layer.mergeAll(
  compactToolkit(HtmlRenderToolkit).pipe(Layer.provide(HtmlRenderHandlersLive)),
  HtmlPreviewRegistrationLive,
).pipe(Layer.provide(HtmlRender.layer), Layer.provide(PreviewBrowser.layer));

const AttachmentRegistrationLive = compactToolkit(AttachmentToolkit).pipe(
  Layer.provide(AttachmentHandlersLive),
);

export const PullRequestsToolkitRegistrationLive = compactToolkit(PullRequestsToolkit).pipe(
  Layer.provide(PullRequestsToolkitHandlersLive),
);

const McpTransportLive = McpServer.layerHttp({
  name: "Test Rig",
  version: packageJson.version,
  path: "/mcp",
  protocols: [McpProtocol.v2025_06_18],
}).pipe(Layer.provide(McpAuthMiddlewareLive));

export const layer = Layer.mergeAll(
  PreviewToolkitRegistrationLive,
  OrchestratorToolkitRegistrationLive,
  ThreadToolkitRegistrationLive,
  WorktreeToolkitRegistrationLive,
  PreviewControlsRegistrationLive,
  EnvironmentRegistrationLive,
  compactToolkit(McpServersToolkit).pipe(Layer.provide(McpServersHandlersLive)),
  ThemeRegistrationLive,
  ProjectRegistrationLive,
  AttachmentRegistrationLive,
  HtmlRenderRegistrationLive,
  PullRequestsToolkitRegistrationLive,
  compactToolkit(GitHubToolkit).pipe(
    Layer.provide(GitHubHandlersLive),
    Layer.provide(guideStoreLayer),
  ),
  compactToolkit(IssuesToolkit).pipe(Layer.provide(IssuesHandlersLive)),
).pipe(Layer.provideMerge(McpTransportLive));
