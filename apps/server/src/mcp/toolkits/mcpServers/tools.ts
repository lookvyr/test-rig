import {
  McpServerName,
  McpServerProvider,
  NonNegativeInt,
  OrchestratorMcpFailure,
  ProjectId,
  SecretRef,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import { EventSinkV2 } from "../../../orchestration-v2/EventSink.ts";
import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { ThreadCommandExecutor } from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import { ToolsProjectScopesService } from "../../../skills/ToolsProjectScopes.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";

const Value = Schema.Union([
  Schema.String,
  Schema.Struct({ stored: Schema.Literal(true) }),
  Schema.Struct({ secretRef: SecretRef, prefix: Schema.optionalKey(Schema.String) }),
]);
export type McpValue = typeof Value.Type;

const ServerInput = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  command: Schema.optionalKey(TrimmedNonEmptyString),
  args: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(128))),
  env: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, Value)),
  url: Schema.optionalKey(TrimmedNonEmptyString),
  headers: Schema.optionalKey(Schema.Record(TrimmedNonEmptyString, Value)),
});
export type ServerInput = typeof ServerInput.Type;

const Values = Schema.Record(Schema.String, Schema.Struct({ stored: Schema.Boolean }));
const Inventory = Schema.Struct({
  servers: Schema.Record(
    McpServerName,
    Schema.Struct({
      enabled: Schema.Boolean,
      providers: Schema.Array(McpServerProvider),
      allProjects: Schema.Boolean,
      type: Schema.Literals(["stdio", "http"]),
      command: Schema.optionalKey(Schema.String),
      argumentCount: Schema.optionalKey(NonNegativeInt),
      env: Schema.optionalKey(Values),
      origin: Schema.optionalKey(Schema.String),
      headers: Schema.optionalKey(Values),
    }),
  ),
});
export type Inventory = typeof Inventory.Type;
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  success: Inventory,
};
const reads = [
  McpInvocationContext,
  ThreadManagementService,
  ServerSettingsService,
  ToolsProjectScopesService,
];

export const McpServersToolkit = Toolkit.make(
  Tool.make("t3_mcp_servers_read", {
    ...shared,
    description:
      "List shared MCP servers configured in Test Rig, optionally limited to a project. Returns names, providers and stored-value flags. Omits credentials, arguments and URL paths.",
    parameters: Schema.Struct({ projectId: Schema.optionalKey(ProjectId) }),
    dependencies: reads,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_mcp_server_update", {
    ...shared,
    description:
      "With user approval, add or replace a shared MCP server (command, args, env or url, headers), switch it with enabled, or remove with server:null. Supply projectId to limit it to that project's Tools scope. Use request_secret and {secretRef,prefix?} for sensitive values, or {stored:true} at the same destination. Use Settings for sign-in.",
    parameters: Schema.Struct({
      projectId: Schema.optionalKey(ProjectId),
      name: McpServerName,
      server: Schema.NullOr(ServerInput),
    }),
    dependencies: [
      ...reads,
      ThreadCommandExecutor,
      SecureRandom.SecureRandom,
      OrchestratorV2,
      ProjectionStoreV2,
      EventSinkV2,
      SecretRequests,
    ],
  }).annotate(Tool.Destructive, true),
);
