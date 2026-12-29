import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { environmentPresentations } from "../../state/presentation";
import { environmentStarting } from "./workflowsStartup.logic";

export const workflowEnvironmentIdsAtom = Atom.make((get) =>
  Array.from(get(environmentPresentations.presentationsAtom))
    .filter(
      ([, env]) =>
        env.connection.phase === "connected" && env.serverConfig?.settings.workflowsEnabled,
    )
    .map(([id]) => id),
);

const environmentStartingAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const presentation = get(environmentPresentations.presentationAtom(environmentId));
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    return environmentStarting({
      phase: presentation?.connection.phase ?? null,
      unreachable: state?.phase === "offline",
      hasServerConfig: presentation?.serverConfig != null,
      connectedBefore: (state?.generation ?? 0) > 0,
    });
  }),
);

const workflowsStartingAtom = Atom.family((asked: EnvironmentId | null) =>
  Atom.make((get) => {
    if (asked !== null) return get(environmentStartingAtom(asked));
    if (get(workflowEnvironmentIdsAtom).length > 0) return false;
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return true;
    return Array.from(enabledEnvironmentIds(catalog)).some((id) =>
      get(environmentStartingAtom(id)),
    );
  }),
);

/** The connected environments whose server has workflows turned on in Labs. */
export function useWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return useAtomValue(workflowEnvironmentIdsAtom);
}

/**
 * Whether the app is still starting up for `asked`, or with none asked for any environment that
 * could have workflows: until then the page cannot say one is away or has workflows off.
 */
export function useWorkflowsStarting(asked: EnvironmentId | null): boolean {
  return useAtomValue(workflowsStartingAtom(asked));
}

export function readWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  return appAtomRegistry.get(workflowEnvironmentIdsAtom);
}

/** The sidebar needs just the count, even on a server with thousands of saved runs. */
export const workflowAttentionCountAtom = Atom.make((get) =>
  get(workflowEnvironmentIdsAtom).reduce((sum, environmentId) => {
    const result = get(serverEnvironment.workflowCounts({ environmentId, input: {} }));
    return sum + (AsyncResult.getOrElse(result, () => null)?.needsYou ?? 0);
  }, 0),
);
