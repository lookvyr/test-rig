import * as Access from "../../McpToolAccess.ts";
import type { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ThreadCommandExecutor } from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { ToolsProjectScopesService } from "../../../skills/ToolsProjectScopes.ts";
import { requestToolApproval } from "../../requestToolApproval.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { invalid, inventory, prepareChange } from "./config.ts";
import { McpServersToolkit } from "./tools.ts";

const resolveScope = Effect.fn("mcpServers.scope")(function* (projectId: ProjectId | undefined) {
  if (projectId === undefined) return;
  const scopes = yield* ToolsProjectScopesService;
  return yield* scopes
    .resolve(projectId)
    .pipe(Effect.mapError(() => invalid("Check the project ID and its workspace.")));
});

export const McpServersHandlersLive = Access.toLayer(McpServersToolkit, {
  t3_mcp_servers_read: Access.reads(({ projectId }) =>
    Effect.gen(function* () {
      yield* readCaller();
      const scope = yield* resolveScope(projectId);
      const { mcpServers } = yield* (yield* ServerSettingsService).getSettings.pipe(
        Effect.mapError(unavailable),
      );
      return inventory(mcpServers, scope);
    }),
  ),
  t3_mcp_server_update: Access.writesEnvironment(
    "MCP server changes",
    ({ projectId, name, server }, { caller }, recheck) =>
      Effect.gen(function* () {
        const scope = yield* resolveScope(projectId);
        const settings = yield* ServerSettingsService;
        const { mcpServers } = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
        const previous = Object.hasOwn(mcpServers, name) ? mcpServers[name] : undefined;
        const change = yield* prepareChange(server, previous, scope);

        // Never hold a thread lock while waiting for its user to respond.
        const accepted = yield* requestToolApproval(
          "MCP server",
          caller,
          "Change a shared MCP server? Enabled servers can run commands or connect to a service during provider sessions.",
          {
            name,
            project: projectId ?? "Shared settings",
            ...(scope ? { affectedProjectIds: scope.projectIds } : {}),
            ...change.review,
          },
        );
        const executor = yield* ThreadCommandExecutor;
        return yield* executor.withLock(
          caller.id,
          Effect.gen(function* () {
            const { caller: current } = yield* recheck;
            const { run } = yield* (yield* ProjectionStoreV2)
              .getRunningTurnContext(caller.id)
              .pipe(Effect.mapError(unavailable));
            if (
              !run ||
              run.id !== accepted.runId ||
              run.activeAttemptId !== accepted.activeAttemptId ||
              current.projectId !== caller.projectId ||
              current.activeRunId !== run.id
            )
              return yield* invalid("The requesting turn changed. No settings were saved.");
            if (!Equal.equals(scope, yield* resolveScope(projectId)))
              return yield* invalid("The project scope changed. Review the new assignment first.");
            const updated = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
            if (
              !Equal.equals(
                previous,
                Object.hasOwn(updated.mcpServers, name) ? updated.mcpServers[name] : undefined,
              )
            )
              return yield* invalid(
                "This server changed during approval. Read its current settings first.",
              );
            const next = yield* change.build(caller.projectId);
            const saved = yield* settings
              .updateSettings({ mcpServers: { [name]: next } }, { name, expected: previous })
              .pipe(
                Effect.mapError(() =>
                  invalid(
                    "Settings changed or could not be saved. Check Test Rig before trying again.",
                  ),
                ),
              );
            return inventory(saved.mcpServers, scope);
          }),
        );
      }),
  ),
});
