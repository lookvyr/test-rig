// @effect-diagnostics nodeBuiltinImport:off - loopback-only HTTP challenge for the real Chromium session.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttp from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { HostProcessEnvironment } from "@t3tools/shared/hostProcess";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as DesktopChannel from "./DesktopBrowserChannel.ts";
import * as Manager from "./Manager.ts";
import * as PreviewAgentActivity from "./PreviewAgentActivity.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";

const scope = {
  environmentId: EnvironmentId.make("handoff-test"),
  threadId: ThreadId.make("handoff-test-thread"),
  providerSessionId: "agent-a",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};

const layer = (executable: string) =>
  ServerBrowser.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Broker.layer,
        Manager.layer,
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(scope.environmentId),
          getDescriptor: Effect.die("unused descriptor"),
        }),
        Layer.succeed(PreviewBrowser.PreviewBrowser, {
          executable: Effect.succeed(executable),
          installed: Effect.succeed(Option.some(executable)),
        }),
        DesktopChannel.layer,
        PreviewAgentActivity.layer,
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "test-rig-handoff-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

it.live(
  "hands a real HTTP challenge to the viewer and resumes the agent on release",
  (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcessEnvironment).TEST_RIG_TEST_BROWSER;
      if (!executable) return ctx.skip("Set TEST_RIG_TEST_BROWSER to run this test.");
      const server = yield* Effect.acquireRelease(
        Effect.callback<NodeHttp.Server>((resume) => {
          const local = NodeHttp.createServer((req, res) => {
            if (
              req.headers.authorization !==
              "Basic " + Buffer.from("viewer:synthetic").toString("base64")
            ) {
              res.writeHead(401, { "WWW-Authenticate": 'Basic realm="handoff"' });
              res.end("Sign-in required");
            } else {
              res.writeHead(200, { "Content-Type": "text/html" });
              res.end("<title>Authorized</title><h1>Signed in</h1>");
            }
          });
          local.listen(0, "127.0.0.1", () => resume(Effect.succeed(local)));
        }),
        (local) =>
          Effect.callback<void>((resume) => {
            local.close(() => resume(Effect.void));
          }),
      );
      const address = server.address();
      const url =
        "http://127.0.0.1:" + (address && typeof address === "object" ? address.port : 0) + "/";
      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        yield* Effect.yieldNow;
        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url, reuseExistingTab: false, show: false },
        });
        const tabId = PreviewTabId.make(opened.tabId!);
        expect(opened.dialog?.type).toBe("auth");
        yield* broker.invoke({
          scope,
          tabId,
          operation: "dialog",
          input: { accept: false, authChallengeId: opened.dialog?.authChallengeId },
        });
        yield* broker.invoke({
          scope,
          tabId,
          operation: "waitFor",
          input: { text: "Sign-in required", timeoutMs: 6000 },
        });
        yield* broker.invoke({ scope, tabId, operation: "navigate", input: { url } });
        const status = () =>
          broker.invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} });
        const pending = yield* status();
        const authChallengeId = pending.dialog?.authChallengeId;
        expect(authChallengeId).toBeTypeOf("string");
        expect(authChallengeId).not.toBe(opened.dialog?.authChallengeId);
        expect(pending.dialog?.type).toBe("auth");
        const forbidden = yield* broker
          .invoke<void>({
            scope,
            tabId,
            operation: "dialog",
            input: { accept: true, authChallengeId },
          })
          .pipe(Effect.flip);
        expect(forbidden).toMatchObject({ reason: "dialogPending" });
        const viewer = yield* browser.attachViewer({
          threadId: scope.threadId,
          tabId,
          canOperate: true,
          maxWidth: 800,
          maxHeight: 600,
          quality: 70,
        });
        yield* viewer.input({ type: "takeControl" });
        expect((yield* status()).control?.owner).toBe("human");
        yield* viewer.input({
          type: "dialog",
          accept: true,
          authChallengeId,
          username: "viewer",
          password: "synthetic",
        });
        yield* broker.invoke({
          scope,
          tabId,
          operation: "waitFor",
          input: { text: "Signed in", timeoutMs: 6000 },
        });
        const pageTitle = () =>
          broker.invoke<string>({
            scope,
            tabId,
            operation: "evaluate",
            input: { expression: "document.title" },
          });
        expect(yield* pageTitle().pipe(Effect.flip)).toMatchObject({ reason: "humanControl" });
        yield* viewer.input({ type: "releaseControl" });
        const released = yield* status();
        expect(released.control?.owner).toBe("agent");
        const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
        expect(yield* encodeJson(released)).not.toContain("synthetic");
        expect(yield* pageTitle()).toBe("Authorized");
      }).pipe(Effect.scoped, Effect.provide(layer(executable)));
    }).pipe(Effect.scoped),
  30000,
);
