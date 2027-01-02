import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CAPTAIN_TOOLS } from "../../captainTools.ts";
import { T3_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import budget from "../../../provider/agentContextBudget.json" with { type: "json" };
import { READ_ONLY_T3_MCP_TOOLS } from "../../AppMcpConfig.ts";
import { ManagedProjectFolders } from "../../../project/ManagedProjectFolders.ts";
import { PreviewManager } from "../../../preview/Manager.ts";
import { ServerSecretStore } from "../../../auth/ServerSecretStore.ts";
import { SourceControlRepositoryService } from "../../../sourceControl/SourceControlRepositoryService.ts";
import { ThreadSearch } from "../../../orchestration-v2/ThreadSearch.ts";
import { ToolsProjectScopesService } from "../../../skills/ToolsProjectScopes.ts";
import { layerTest as WorkspaceFoldersTestLayer } from "../../../workspace/WorkspaceFolders.ts";
import { layer as ThreadCommandExecutorLayer } from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import { ProviderInstanceRegistry } from "../../../provider/Services/ProviderInstanceRegistry.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ServerConfig from "../../../config.ts";
import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../../project/ProjectSetupScriptRunner.ts";
import * as ProviderRegistry from "../../../provider/Services/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import { GitHubApi } from "../../../sourceControl/GitHubApi.ts";
import { PullRequestService } from "../../../pullRequest/PullRequestService.ts";
import * as PullRequestWatchService from "../../../pullRequest/PullRequestWatchService.ts";
import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as VcsStatusBroadcaster from "../../../vcs/VcsStatusBroadcaster.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import { caller } from "../github/testkit.ts";
import { JiraService } from "../../../jira/JiraService.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";

import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";

const StubServicesLive = Layer.mergeAll(
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
  Layer.mock(PreviewManager)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(ToolsProjectScopesService)({}),
  WorkspaceFoldersTestLayer,
  ThreadCommandExecutorLayer,
  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  TaskFolders.layerTest,
  Layer.mock(ProviderInstanceRegistry)({ getInstance: () => Effect.succeed(undefined) }),
  Layer.mock(SecretRequests.SecretRequests)({}),
  Layer.mock(EventSink.EventSinkV2)({}),
  Layer.mock(Orchestrator.OrchestratorV2)({}),
  Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
  Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(PullRequestSyncReactor)({}),
  Layer.mock(GitHubApi)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(GitWorkflowService.GitWorkflowService)({}),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
  Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({}),
);

const encodeContext = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ToolsListPayload = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Struct({
      tools: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          description: Schema.optional(Schema.String),
          inputSchema: Schema.Record(Schema.String, Schema.Unknown),
          _meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
          annotations: Schema.optional(
            Schema.Struct({
              readOnlyHint: Schema.optional(Schema.Boolean),
              destructiveHint: Schema.optional(Schema.Boolean),
              openWorldHint: Schema.optional(Schema.Boolean),
            }),
          ),
        }),
      ),
    }),
  }),
);
const decodeToolsListPayload = Schema.decodeUnknownEffect(ToolsListPayload);

it.effect(
  "production MCP discovery follows live GitHub and Labs settings on the same credential",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        let agentTools = false;
        let live = true;
        const settings = yield* ServerSettings.ServerSettingsService;
        const routes = McpHttpServer.layer.pipe(Layer.provide(McpSessionRegistry.layer));
        yield* HttpRouter.serve(routes, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(
          Layer.provide(
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed("environment-scratch" as never),
            }),
          ),
          Layer.provide(PreviewAutomationBroker.layer),
          Layer.provide(
            Layer.mock(JiraService)({
              forProject: (projectId) =>
                Effect.succeed({
                  id: "binding",
                  accountId: "account",
                  projects: [],
                  projectId,
                  agentTools,
                }),
            }),
          ),
          Layer.provide(PullRequestWatchService.layer),
          Layer.provide(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (id) =>
                Effect.succeed({
                  ...caller,
                  id,
                  activeRunId: live ? caller.activeRunId : null,
                  providerInstanceId:
                    id === caller.id
                      ? ProviderInstanceId.make("claudeAgent")
                      : caller.providerInstanceId,
                }),
            }),
          ),
          Layer.provide(StubServicesLive),
          Layer.provide(Layer.succeed(ServerSettings.ServerSettingsService, settings)),
          Layer.build,
        );

        const registry = McpSessionRegistry.issueActiveMcpCredential({
          threadId: caller.id,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          capabilities: new Set(["preview", "background-wait"]),
        });
        const credential = yield* registry;
        expect(credential).toBeDefined();

        const httpClient = yield* HttpClient.HttpClient;
        const auth = credential!.config.authorizationHeader;
        const initResponse = yield* httpClient.post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            authorization: auth,
          },
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"scratch","version":"1.0.0"}}}`,
            "application/json",
          ),
        });
        expect(initResponse.status).toBe(200);
        const sessionId = initResponse.headers["mcp-session-id"];

        const request = (authorization: string, method: string, params: unknown) =>
          httpClient
            .post("/mcp", {
              headers: {
                accept: "application/json, text/event-stream",
                authorization,
                "mcp-protocol-version": "2025-06-18",
                ...(sessionId ? { "mcp-session-id": sessionId } : {}),
              },
              body: HttpBody.text(
                encodeContext({ jsonrpc: "2.0", id: 2, method, params }),
                "application/json",
              ),
            })
            .pipe(Effect.flatMap((response) => response.text));
        const listFor = (authorization: string) =>
          Effect.gen(function* () {
            const bodyText = yield* request(authorization, "tools/list", {});
            const payload = yield* decodeToolsListPayload(bodyText.match(/\{.*\}/s)![0]);
            return payload.result.tools;
          });
        const list = listFor(auth);
        const tools = yield* list;
        expect(tools.some((tool) => tool.name === "t3_thread_group")).toBe(false);
        yield* settings.updateSettings({ threadGroupsEnabled: true });
        const fullList = yield* list;
        // Measure the descriptions and input schemas on the wire, including custom registrations.
        expect(fullList.map(({ name }) => name).sort()).toEqual(budget.mcpToolNames);
        expect(fullList.filter(({ name }) => !T3_MCP_TOOL_NAMES.has(name))).toEqual([]);
        const context = fullList.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        }));
        expect(Buffer.byteLength(encodeContext(context), "utf8")).toBe(budget.mcpToolListJsonBytes);
        expect(
          fullList
            .filter((t) => t._meta?.["anthropic/alwaysLoad"] === true)
            .map((t) => t.name)
            .sort(),
        ).toEqual(["request_secret", "send_to_user", "t3_background_wait"]);
        const captain = yield* McpSessionRegistry.issueActiveMcpCredential({
          threadId: ThreadId.make("thread-captain"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["captain", "orchestration", "pull-requests"]),
        });
        const captainAuth = captain!.config.authorizationHeader;
        const captainList = yield* listFor(captainAuth);
        expect(captainList.map((tool) => tool.name).toSorted()).toEqual([...CAPTAIN_TOOLS].sort());
        expect(
          yield* request(captainAuth, "tools/call", { name: "pull_request_create", arguments: {} }),
        ).toContain("Captains cannot use this tool");
        // Claude's preapprovals cover both roles. Only the active role is advertised.
        const readOnly = new Set(
          [...fullList, ...captainList]
            .filter((t) => t.annotations?.readOnlyHint === true && !t.name.startsWith("preview_"))
            .map((t) => t.name),
        );
        expect([...readOnly].sort()).toEqual([...READ_ONLY_T3_MCP_TOOLS].sort());
        const send = request(auth, "tools/call", {
          name: "send_to_user",
          arguments: { message: "live message" },
        });
        expect(yield* send).toContain("live message");
        live = false;
        expect(yield* send).toContain("parent_not_active");
        live = true;
        const noBrowser = yield* McpSessionRegistry.issueActiveMcpCredential({
          threadId: ThreadId.make("no-browser"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          browserToolsAvailable: false,
        });
        const withoutBrowser = noBrowser!.config.authorizationHeader;
        const browserTools = budget.mcpToolNames.filter(
          (name) => name.startsWith("preview_") || name.startsWith("t3_preview_"),
        );
        expect((yield* listFor(withoutBrowser)).map((tool) => tool.name).sort()).toEqual(
          budget.mcpToolNames.filter(
            (name) => !browserTools.includes(name) && name !== "t3_background_wait",
          ),
        );
        for (const name of browserTools) {
          expect(yield* request(withoutBrowser, "tools/call", { name, arguments: {} })).toContain(
            `Tool '${name}' not found`,
          );
        }
        yield* settings.updateSettings({ threadGroupsEnabled: false });
        expect((yield* list).some((tool) => tool.name === "t3_thread_group")).toBe(false);
        const toolNames = tools.map((tool) => tool.name);
        expect(toolNames).toContain("t3_background_wait");
        const worker = yield* McpSessionRegistry.issueActiveMcpCredential({
          threadId: ThreadId.make("thread-worker"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          subagent: true,
        });
        const workerAuth = worker!.config.authorizationHeader;
        const workerNames = (yield* listFor(workerAuth)).map((tool) => tool.name);
        expect(workerNames.toSorted()).toEqual(
          budget.mcpToolNames.filter(
            (name) =>
              ![
                "watch_pull_request",
                "unwatch_pull_request",
                "t3_thread_group",
                "t3_background_wait",
              ].includes(name),
          ),
        );
        // A cached tool name, even on an existing HTTP session, must not bypass discovery.
        for (const name of ["watch_pull_request", "unwatch_pull_request", "t3_background_wait"]) {
          expect(workerNames).not.toContain(name);
          const response = yield* request(workerAuth, "tools/call", { name, arguments: {} });
          expect(response).toContain(`Tool '${name}' not found`);
        }
        // A tool list may be refreshed without reissuing the provider credential.
        const hostingTools = [
          "pull_request_list",
          "pull_request_read",
          "ci_logs",
          "ci_rerun",
          "pull_request_create",
          "pull_request_update",
          "pull_request_respond",
          "pull_request_review",
          "pull_request_merge",
          "read_pull_request_guide",
          "write_pull_request_guides",
          "list_issues",
          "read_issue",
          "create_issue",
          "comment_on_issue",
          "set_issue_state",
          "link_issue",
          "link_pull_request",
          "link_pull_requests",
          "watch_pull_request",
        ];
        for (const name of hostingTools) expect(toolNames).toContain(name);
        yield* settings.updateSettings({ sourceControlProviders: { github: false } });
        const localOnly = (yield* list).map((tool) => tool.name);
        for (const name of hostingTools) expect(localOnly).not.toContain(name);
        for (const name of [
          "pull_request_merge",
          "watch_pull_request",
          "create_issue",
          "t3_thread_group",
        ]) {
          expect(yield* request(auth, "tools/call", { name, arguments: {} })).toContain(
            `Tool '${name}' not found`,
          );
        }
        for (const name of [
          "t3_worktree_status",
          "t3_thread_list",
          "list_thread_issues",
          "unlink_issue",
          "list_thread_pull_requests",
          "unwatch_pull_request",
          "unlink_pull_request",
          "unlink_pull_requests",
        ]) {
          expect(localOnly).toContain(name);
        }
        yield* settings.updateSettings({ jiraEnabled: true });
        const basic = (yield* list).map((t) => t.name);
        expect(basic).toContain("link_issue");
        const extra = [
          "list_issues",
          "read_issue",
          "create_issue",
          "comment_on_issue",
          "set_issue_state",
        ];
        for (const name of extra) expect(basic).not.toContain(name);
        agentTools = true;
        const full = (yield* list).map((t) => t.name);
        for (const name of extra) expect(full).toContain(name);
        expect(full).not.toContain("pull_request_list");
        yield* settings.updateSettings({ jiraEnabled: false });
        expect((yield* list).map((t) => t.name)).not.toContain("link_issue");
        yield* settings.updateSettings({ sourceControlProviders: { github: true } });
        const restored = (yield* list).map((tool) => tool.name);
        for (const name of hostingTools) expect(restored).toContain(name);
        expect(toolNames).toContain("t3_worktree_handoff");
        expect(toolNames).toContain("t3_worktree_status");
        // The worktree registration merges alongside the other toolkits rather
        // than replacing them.
        expect(toolNames).toContain("preview_status");
        expect(toolNames).toContain("delegate_task");
        for (const name of [
          "read_pull_request_guide",
          "pull_request_list",
          "pull_request_read",
          "ci_logs",
          "list_issues",
          "read_issue",
        ]) {
          expect(tools.find((tool) => tool.name === name)?.annotations).toMatchObject({
            readOnlyHint: true,
            openWorldHint: true,
          });
        }
        for (const name of [
          "write_pull_request_guides",
          "pull_request_create",
          "pull_request_update",
          "pull_request_respond",
          "pull_request_review",
          "pull_request_merge",
          "create_issue",
          "comment_on_issue",
          "set_issue_state",
          "link_issue",
        ]) {
          expect(tools.find((tool) => tool.name === name)?.annotations).toMatchObject({
            readOnlyHint: false,
            openWorldHint: true,
          });
        }
        for (const name of ["list_thread_issues", "unlink_issue"]) {
          expect(tools.find((tool) => tool.name === name)?.annotations).toMatchObject({
            readOnlyHint: name === "list_thread_issues",
            openWorldHint: false,
          });
        }
        expect(tools.find((tool) => tool.name === "ci_rerun")?.annotations).toMatchObject({
          readOnlyHint: false,
          destructiveHint: true,
          openWorldHint: true,
        });

        // The handoff tool mutates thread state, reaches the network (origin
        // fetch), and runs project setup scripts, so its MCP hints must not
        // promise a read-only, closed-world, non-destructive tool.
        const handoff = tools.find((tool) => tool.name === "t3_worktree_handoff");
        expect(handoff?.annotations?.readOnlyHint).toBe(false);
        expect(handoff?.annotations?.destructiveHint).toBe(true);
        expect(handoff?.annotations?.openWorldHint).toBe(true);
        const status = tools.find((tool) => tool.name === "t3_worktree_status");
        expect(status?.annotations?.readOnlyHint).toBe(true);
        expect(status?.annotations?.destructiveHint).toBe(false);

        // MCP requires every tool input schema to be a top-level object schema.
        // A non-object schema (e.g. the anyOf produced by an empty
        // Schema.Struct({})) makes clients reject the entire server.
        for (const tool of tools) {
          expect(tool.inputSchema.type, `inputSchema.type of ${tool.name}`).toBe("object");
        }
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({}),
          NodeHttpServer.layerTest,
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-worktree-mcp-" }).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        ),
      ),
    ),
);
