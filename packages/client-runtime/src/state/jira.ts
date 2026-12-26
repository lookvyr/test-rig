import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/unstable/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createJiraEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const revision = Atom.family((_id: EnvironmentId) => Atom.make(0).pipe(Atom.keepAlive));
  const onSuccess = (
    { environmentId }: { environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.update(revision(environmentId), (n) => n + 1));
  return {
    configuration: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "jira:configuration",
      tag: WS_METHODS.jiraConfiguration,
      idleTtlMs: 0,
    }),
    configure: createEnvironmentRpcCommand(runtime, {
      label: "jira:configure",
      tag: WS_METHODS.jiraConfigure,
    }),
    catalog: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "jira:catalog",
      tag: WS_METHODS.jiraCatalog,
      staleTimeMs: 30_000,
    }),
    list: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "jira:list",
      tag: WS_METHODS.jiraList,
      refreshSignal: revision,
      staleTimeMs: 15_000,
      idleTtlMs: 30_000,
    }),
    read: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "jira:read",
      tag: WS_METHODS.jiraRead,
      refreshSignal: revision,
      staleTimeMs: 5_000,
      idleTtlMs: 15_000,
    }),
    options: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "jira:options",
      tag: WS_METHODS.jiraOptions,
      staleTimeMs: 30_000,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "jira:create",
      tag: WS_METHODS.jiraCreate,
      onSuccess,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "jira:update",
      tag: WS_METHODS.jiraUpdate,
      onSuccess,
    }),
    link: createEnvironmentRpcCommand(runtime, { label: "jira:link", tag: WS_METHODS.jiraLink }),
  };
}
