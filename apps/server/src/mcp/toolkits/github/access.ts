import {
  OrchestratorMcpFailure,
  type OrchestrationProjectShell,
  type ThreadPullRequestKey,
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

export function projectGitHub(
  project: Pick<OrchestrationProjectShell, "repositoryIdentity"> | undefined,
) {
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

export function isGitHubTarget(
  target: ThreadPullRequestKey & { readonly url: string },
  project: Pick<OrchestrationProjectShell, "repositoryIdentity"> | undefined,
) {
  if (target.host !== "github.com" && target.host !== projectGitHub(project)?.host) return false;
  if (!isGitHubRepository(target.repository) || !URL.canParse(target.url)) return false;
  const url = new URL(target.url);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    url.host === target.host &&
    url.pathname.toLowerCase().split("/").slice(1, 5).join("/") ===
      `${target.repository}/pull/${target.number}`
  );
}
