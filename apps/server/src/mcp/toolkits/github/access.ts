import {
  OrchestratorMcpFailure,
  type OrchestrationProjectShell,
  pullRequestHostOf,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerSettingsService } from "../../../serverSettings.ts";
import { unavailable } from "../../threadAccess.ts";

export const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** Check at invocation time and again after any approval wait. */
export const requireGitHubEnabled = Effect.gen(function* () {
  const settings = yield* ServerSettingsService;
  if (
    !(yield* settings.getSettings.pipe(Effect.mapError(unavailable))).sourceControlProviders.github
  ) {
    return yield* denied("GitHub is disabled in Test Rig settings.");
  }
});

export function projectGitHub(project: OrchestrationProjectShell | undefined) {
  const identity = project?.repositoryIdentity;
  if (identity?.provider !== "github") return null;
  const host = pullRequestHostOf(identity, "github");
  const repository = identity.canonicalKey
    .slice(identity.canonicalKey.indexOf("/") + 1)
    .toLowerCase();
  if (
    !host ||
    !isGitHubRepository(repository) ||
    !identity.canonicalKey.toLowerCase().startsWith(`${host}/`)
  )
    return null;
  return { host, repository };
}

export function isGitHubRepository(repository: string) {
  return (
    /^[a-z\d][a-z\d-]*\/[a-z\d._-]+$/iu.test(repository) &&
    !repository.endsWith("/.") &&
    !repository.endsWith("/..")
  );
}
