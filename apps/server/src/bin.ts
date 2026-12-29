import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Command } from "effect/cli";

import * as NetService from "@t3tools/shared/Net";
import { configureSystemCertificateAuthorities } from "@t3tools/shared/systemCertificateAuthorities";
import packageJson from "../package.json" with { type: "json" };
import { doctorCommand } from "./cli/doctor.ts";
import { browserCommand } from "./cli/browser.ts";
import { authCommand } from "./cli/auth.ts";
import { pairCommand } from "./cli/pair.ts";
import { sharedServerCommandFlags } from "./cli/config.ts";
import { workflowCommand } from "./cli/workflow.ts";
import { threadCommand } from "./cli/thread.ts";
import { projectCommand } from "./cli/project.ts";
import { runServerCommand, serveCommand, startCommand } from "./cli/server.ts";

const CliRuntimeLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer);

export const makeCli = () =>
  Command.make("test-rig", { ...sharedServerCommandFlags }).pipe(
    Command.withDescription("Run the Test Rig server."),
    Command.withHandler((flags) => runServerCommand(flags)),
    Command.withSubcommands([
      startCommand,
      serveCommand,
      pairCommand,
      authCommand,
      projectCommand,
      threadCommand,
      workflowCommand,
      browserCommand,
      doctorCommand,
    ]),
  );

export const cli = makeCli();

if (import.meta.main) {
  configureSystemCertificateAuthorities();
  Command.run(cli, { version: packageJson.version }).pipe(
    Effect.scoped,
    Effect.provide(CliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
