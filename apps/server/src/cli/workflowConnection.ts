import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { Flag, GlobalFlag } from "effect/cli";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { mcpToolSession, type McpToolSession } from "../mcp/McpToolSession.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { resolveCliAuthConfig } from "./config.ts";
import { localThreadSocket } from "./threadConnection.ts";

export const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON instead of text."),
  Flag.withDefault(false),
);
export class WorkflowCliError extends Schema.TaggedError<WorkflowCliError>()("WorkflowCliError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override readonly [Runtime.errorReported] = false;
  override get message(): string {
    return this.detail;
  }
}

const isWorkflowCliError = Schema.is(WorkflowCliError);

export const reportWorkflowErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      isWorkflowCliError(error) ? Console.error(error.message) : Effect.void,
    ),
  );

const decodeFailureText = Schema.decodeUnknownOption(Schema.fromJsonString(OrchestratorMcpFailure));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
export const printJson = (value: unknown) => Console.log(encodeJson(value));

const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  structuredContent: Schema.optional(Schema.Unknown),
  content: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
  ),
});

const decodeToolResult = Schema.decodeUnknownEffect(ToolResult);

const toolFailureDetail = (result: typeof ToolResult.Type) => {
  const text = result.content?.find((part) => part.text !== undefined)?.text ?? "";
  return Option.match(decodeFailureText(text), {
    onNone: () => text || "The tool call failed.",
    onSome: (failure) => failure.message,
  });
};

const makeWorkflowTools = (session: McpToolSession) => ({
  call: Effect.fn("cli.workflow.call")(function* <S extends Schema.Decoder<unknown>>(
    tool: string,
    args: Readonly<Record<string, unknown>>,
    schema: S,
  ): Effect.fn.Return<S["Type"], WorkflowCliError> {
    const invalid = () =>
      new WorkflowCliError({
        detail: "The local server returned an unexpected workflow response.",
      });
    const raw = yield* session
      .call(tool, args)
      .pipe(
        Effect.mapError(
          (cause) =>
            new WorkflowCliError({ detail: cause.rpcError?.message ?? cause.message, cause }),
        ),
      );
    const result = yield* decodeToolResult(raw).pipe(Effect.mapError(invalid));
    if (result.isError) return yield* new WorkflowCliError({ detail: toolFailureDetail(result) });
    return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent).pipe(
      Effect.mapError(invalid),
    );
  }),
});
export type WorkflowTools = ReturnType<typeof makeWorkflowTools>;
export const WorkflowSessionConnector = Context.Reference<typeof mcpToolSession>(
  "t3/cli/workflowConnection/WorkflowSessionConnector",
  { defaultValue: () => mcpToolSession },
);

export const withWorkflowTools = Effect.fn("cli.workflow.withWorkflowTools")(function* <A, E, R>(
  flags: {
    readonly baseDir: Option.Option<string>;
    readonly json: boolean;
    readonly clientLabel?: string;
  },
  run: (tools: WorkflowTools) => Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  const state = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(state))
    return yield* new WorkflowCliError({
      detail: "Open Test Rig first, or check --base-dir for the running app.",
    });
  const socket = localThreadSocket(state.value.origin, state.value.port);
  if (!socket)
    return yield* new WorkflowCliError({
      detail: "Workflow commands require a local loopback Test Rig server.",
    });
  return yield* Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* Effect.acquireRelease(
      auth.issueWorkflowSession({
        label: flags.clientLabel ?? "Test Rig workflow CLI",
        access: "operate",
        ttl: Duration.minutes(5),
      }),
      ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.orDie),
    );
    const connect = yield* WorkflowSessionConnector;
    const tools = yield* connect({
      endpoint: "http://" + new URL(socket).host + "/mcp/workflows",
      authorization: "Bearer " + session.token,
      clientName: "test-rig-workflow-cli",
    }).pipe(
      Effect.mapError(
        (cause) =>
          new WorkflowCliError({
            detail:
              cause.status === 404
                ? "Enable Workflows under Settings → Labs on the running Test Rig server."
                : cause.message,
            cause,
          }),
      ),
    );
    return yield* run(makeWorkflowTools(tools));
  }).pipe(
    Effect.scoped,
    Effect.provide(
      EnvironmentAuth.runtimeLayer.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(
          Layer.succeed(References.MinimumLogLevel, flags.json ? "Error" : config.logLevel),
        ),
      ),
    ),
  );
});
