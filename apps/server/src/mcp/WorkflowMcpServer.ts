import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import packageJson from "../../package.json" with { type: "json" };
import { EnvironmentAuth } from "../auth/EnvironmentAuth.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { compactToolkit } from "./advertisedJsonSchema.ts";
import { WorkflowClientContext } from "./McpInvocationContext.ts";
import * as WorkflowHandlers from "./toolkits/workflow/handlers.ts";

const unauthorized = HttpServerResponse.empty({
  status: 401,
  headers: {
    "cache-control": "no-store",
    "www-authenticate": "Bearer",
  },
});

// Authenticate every request, including calls made with a previously discovered tool.
const middleware = HttpRouter.middleware<{ provides: WorkflowClientContext }>()(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth;
    const settings = yield* ServerSettingsService;
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const client = yield* auth
          .authenticateWorkflowClient(request)
          .pipe(Effect.orElseSucceed(() => null));
        if (!client) return unauthorized;
        const enabled = yield* settings.getSettings.pipe(
          Effect.map((value) => value.workflowsEnabled),
          Effect.orElseSucceed(() => false),
        );
        if (!enabled) return HttpServerResponse.empty({ status: 404 });
        return yield* Effect.provideService(httpEffect, WorkflowClientContext, client);
      });
  }),
);

// MCP tool registration is memoized. This endpoint gets its own catalog, separate from the
// provider endpoint where every tool requires the identity of an actual running thread.
export const layer = McpServer.layerHttp({
  name: "Test Rig Workflows",
  version: packageJson.version,
  path: "/mcp/workflows",
  protocols: [McpProtocol.v2025_06_18],
  allowSessionTermination: true,
  registrations: compactToolkit(WorkflowHandlers.layer),
}).pipe(Layer.provide(middleware.layer), Layer.fresh);
