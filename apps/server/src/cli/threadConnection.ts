import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";
import { GlobalFlag } from "effect/cli";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

export class ThreadCliError extends Data.TaggedError("ThreadCliError")<{
  readonly message: string;
  readonly exitCode?: 1 | 2;
}> {
  override readonly [Runtime.errorReported] = false;
  override get [Runtime.errorExitCode]() {
    return this.exitCode ?? 1;
  }
}

export const threadError = (message: string) => new ThreadCliError({ message });

/** Canonical local origins only. Pin localhost before connecting, without consulting DNS. */
export function localThreadSocket(origin: string, port: number): string | undefined {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return;
  const host = ["127.0.0.1", "[::1]", "localhost"].find(
    (name) => origin === `http://${name}:${port}`,
  );
  if (!host) return;
  const url = new URL(`ws://${host === "localhost" ? "127.0.0.1" : host}:${port}/ws`);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
  return url.toString();
}

const makeClient = RpcClient.make(WsRpcGroup);
export type ThreadClient = Effect.Success<typeof makeClient>;

const protocol = (url: string, token: string) =>
  Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      // Preserve the three missed 5-second ping windows allowed before the Effect upgrade.
      pingTimeout: "15 seconds",
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Socket.layerWebSocket(url, { openTimeout: "5 seconds" }).pipe(
        Layer.provide(
          Layer.succeed(
            Socket.WebSocketConstructor,
            (socketUrl, protocols) =>
              new NodeWS.WebSocket(
                socketUrl,
                typeof protocols === "string" || Array.isArray(protocols) ? protocols : undefined,
                {
                  headers: { authorization: `Bearer ${token}` },
                  followRedirects: false,
                  agent: false,
                },
              ) as unknown as globalThis.WebSocket,
          ),
        ),
      ),
    ),
    Layer.provide(RpcSerialization.layerJson),
  );

export const threadCliScopes = (
  writing: boolean,
): ReadonlyArray<typeof AuthOrchestrationReadScope | typeof AuthOrchestrationOperateScope> =>
  writing
    ? [AuthOrchestrationReadScope, AuthOrchestrationOperateScope]
    : [AuthOrchestrationReadScope];

/** Each invocation acts as the local user. No external MCP credential or address is accepted. */
export const withThreadClient = Effect.fn("cli.thread.withThreadClient")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  writing: boolean,
  use: (client: ThreadClient) => Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  const state = yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath);
  if (Option.isNone(state)) {
    return yield* threadError("Open Test Rig first, or check --base-dir for the running app.");
  }
  const url = localThreadSocket(state.value.origin, state.value.port);
  if (!url) return yield* threadError("Thread commands require a local loopback Test Rig server.");

  return yield* Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    return yield* Effect.acquireUseRelease(
      auth.issueSession({
        label: "Test Rig thread CLI",
        scopes: threadCliScopes(writing),
        ttl: Duration.minutes(5),
      }),
      ({ token }) =>
        makeClient.pipe(
          Effect.flatMap(use),
          Effect.provide(protocol(url, token)),
          Effect.scoped,
          Effect.mapError((error) =>
            error instanceof ThreadCliError
              ? error
              : threadError(
                  "Could not complete the thread command. Check the local app and thread before retrying.",
                ),
          ),
        ),
      ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.orDie),
    );
  }).pipe(
    Effect.provide(
      EnvironmentAuth.runtimeLayer.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
      ),
    ),
  );
});
