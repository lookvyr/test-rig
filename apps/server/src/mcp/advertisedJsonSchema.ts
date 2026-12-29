import * as Context from "effect/Context";
import {
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestratorMcpCreateThreadRequest,
  OrchestratorMcpModelSelection,
  OrchestratorMcpTarget,
} from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";

import type { McpInvocationContext, WorkflowClientContext } from "./McpInvocationContext.ts";
import type { HandlersLayer } from "./McpToolAccess.ts";

/** Compact advertised input schemas without changing the tool's decoder. */
export function compactJsonSchema(schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema {
  const compact = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(compact);
    if (!Predicate.isObject(value)) return value;
    const result: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      // JSON-string fallbacks already advertise the same schema as a native object.
      if (key === "contentSchema" && value.contentMediaType === "application/json") continue;
      if (key === "additionalProperties" && field === true) continue;
      if (key === "minimum" && field === Number.MIN_SAFE_INTEGER) continue;
      if (key === "maximum" && field === Number.MAX_SAFE_INTEGER) continue;
      if (
        ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"].includes(
          key,
        ) &&
        Predicate.isObject(field)
      ) {
        result[key] = Object.fromEntries(
          Object.entries(field).map(([name, child]) => [name, compact(child)]),
        );
      } else if (
        [
          "anyOf",
          "oneOf",
          "allOf",
          "prefixItems",
          "items",
          "additionalProperties",
          "contains",
          "not",
          "if",
          "then",
          "else",
          "propertyNames",
          "unevaluatedItems",
          "unevaluatedProperties",
        ].includes(key)
      ) {
        result[key] = compact(field);
      } else {
        result[key] = field;
      }
    }
    if (Array.isArray(result.anyOf)) {
      const branches = result.anyOf.flatMap((branch: unknown) =>
        Predicate.isObject(branch) &&
        Object.keys(branch).length === 1 &&
        Array.isArray(branch.anyOf)
          ? branch.anyOf
          : [branch],
      );
      // Keep semantic nulls (for clearing settings), branch requirements, and
      // JSON-string compatibility inputs. Only remove duplicate alternatives.
      result.anyOf = [
        ...new Map(branches.map((branch) => [JSON.stringify(branch), branch])).values(),
      ];
    }
    return result;
  };
  return compact(schema) as JsonSchema.JsonSchema;
}

export const advertisedJsonSchema = (tool: Tool.Any) => compactJsonSchema(Tool.getJsonSchema(tool));

const targetFields = new Set(Object.keys(OrchestratorMcpTarget.fields));
const threadFields = new Set(Object.keys(OrchestratorMcpCreateThreadRequest.fields));
const modelFields = new Set(Object.keys(OrchestratorMcpModelSelection.members[0].fields));
const modelFieldsWithAlias = new Set([...modelFields, "provider"]);
const workspaceFields = new Map<string, ReadonlySet<string>>(
  OrchestrationV2ThreadLaunchWorkspaceStrategy.members.map(
    (member) => [member.fields.type.literal, new Set(Object.keys(member.fields))] as const,
  ),
);
const repositoryFields = new Set(["path"]);
const rawArguments = Schema.Record(Schema.String, Schema.Unknown);
// Decode JSON text once, keeping every key for validation before the typed decoder.
const rawDelegation = Schema.StructWithRest(
  Schema.Struct({
    target: Schema.optional(
      Schema.NullOr(Schema.Union([rawArguments, Schema.fromJsonString(rawArguments)])),
    ),
  }),
  [rawArguments],
);
const quoteArgument = Schema.encodeSync(Schema.fromJsonString(Schema.String));

const unknownArguments = (input: unknown, accepted: ReadonlySet<string>, prefix = "") => {
  if (!Predicate.isObject(input)) return undefined;
  const unknown = Object.keys(input).filter((key) => !accepted.has(key));
  if (unknown.length === 0) return undefined;
  const named = unknown.slice(0, 5).map((key) => quoteArgument((prefix + key).slice(0, 64)));
  const more = unknown.length > named.length ? ` and ${unknown.length - named.length} more` : "";
  const allowed = [...accepted].map((key) => prefix + key).join(", ") || "none";
  return `Unknown argument${unknown.length === 1 ? "" : "s"} ${named.join(", ")}${more}. Accepted arguments: ${allowed}.`;
};

function validateWorkspace(strategy: unknown) {
  if (!Predicate.isObject(strategy) || typeof strategy.type !== "string") return;
  const fields = workspaceFields.get(strategy.type);
  if (!fields) return; // The union decoder reports invalid discriminators.
  const error = unknownArguments(strategy, fields, "workspaceStrategy.");
  if (error) return error;
  if (Array.isArray(strategy.repositories)) {
    for (const [index, repository] of strategy.repositories.entries()) {
      const invalid = unknownArguments(
        repository,
        repositoryFields,
        `workspaceStrategy.repositories[${index}].`,
      );
      if (invalid) return invalid;
    }
  }
}

function validateModelSelection(input: unknown, field: string, allowAlias: boolean) {
  if (!Predicate.isObject(input)) return;
  if (
    allowAlias &&
    input.instanceId != null &&
    input.provider != null &&
    input.provider !== input.instanceId
  )
    return `Conflicting ${field}.provider and ${field}.instanceId. Supply one provider instance.`;
  // The options map is provider-defined. Only the selection itself has fixed field names.
  return unknownArguments(input, allowAlias ? modelFieldsWithAlias : modelFields, field + ".");
}

// Check raw keys before the struct decoder discards them. Losing a target key
// could run work on another model or turn a remote request into local work.
const advertisedArgumentsOnly = (tool: Tool.Any) => {
  const { properties } = advertisedJsonSchema(tool);
  const accepted = new Set(Predicate.isObject(properties) ? Object.keys(properties) : []);
  const parameters = tool.name === "delegate_task" ? rawDelegation : rawArguments;
  return parameters.check(
    Schema.makeFilter((input: typeof rawArguments.Type) => {
      const error = unknownArguments(input, accepted);
      if (error) return error;
      if (tool.name === "t3_thread_launch" || tool.name === "t3_thread_configure") {
        return (
          validateWorkspace(input.workspaceStrategy) ??
          validateModelSelection(
            input.modelSelection,
            "modelSelection",
            tool.name === "t3_thread_launch",
          )
        );
      }
      if (tool.name === "t3_project_create" || tool.name === "t3_project_update") {
        return validateModelSelection(input.defaultModelSelection, "defaultModelSelection", true);
      }
      if (tool.name === "delegate_task") {
        return unknownArguments(input.target, targetFields, "target.");
      }
      if (tool.name === "create_threads" && Array.isArray(input.threads)) {
        for (const [index, thread] of input.threads.entries()) {
          if (!Predicate.isObject(thread)) continue;
          const prefix = `threads[${index}].`;
          const invalid =
            unknownArguments(thread, threadFields, prefix) ??
            unknownArguments(thread.target, targetFields, prefix + "target.");
          if (invalid) return invalid;
        }
      }
      return undefined;
    }),
  );
};

/** Optional fields advertised as nullable must also accept null on the wire. */
export const decodeAsAdvertised = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> =>
  Toolkit.make(
    ...Object.values(toolkit.tools).map((tool) =>
      tool.setParameters(
        advertisedArgumentsOnly(tool).pipe(
          Schema.decodeTo(Schema.toCodecJson(tool.parametersSchema)),
        ),
      ),
    ),
  ) as unknown as Toolkit.Toolkit<Tools>;

/** Hands each call the services its registration was built with; the request's own still win. */
const provideRegistrationServices = <Services>() =>
  McpServer.middleware<{ provides: Services }>()(
    Effect.map(
      Effect.context<Services>(),
      (services) => (effect) =>
        Effect.updateContext(effect, (request: Context.Context<never>) =>
          Context.merge(services, request),
        ),
    ),
  );

export const compactToolkit = <Tools extends Record<string, Tool.Any>, EX, RX>(
  handlers: HandlersLayer<Tools, EX, RX>,
) => {
  const { toolkit } = handlers;
  return Layer.effectDiscard(
    McpServer.registerToolkit(decodeAsAdvertised(toolkit)).pipe(
      Effect.updateService(McpServer.McpServer, (server) => ({
        ...server,
        addTool: (registration) =>
          server.addTool({
            ...registration,
            tool: new McpSchema.Tool({
              ...registration.tool,
              inputSchema: advertisedJsonSchema(toolkit.tools[registration.tool.name]!),
            }),
          }),
      })),
    ),
  ).pipe(
    Layer.provide(
      provideRegistrationServices<
        Exclude<Tool.Requirements<Tools[keyof Tools]>, McpInvocationContext | WorkflowClientContext>
      >().layer,
    ),
    Layer.provide(McpServer.McpServer.layer),
    Layer.provide(handlers.layer),
  );
};
