import { createJiraEnvironmentAtoms } from "@t3tools/client-runtime/state/jira";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope, canManageIssueLinks } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import type {
  EnvironmentId,
  JiraAccount,
  JiraBinding,
  JiraConfiguration,
  ProjectId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useMemo } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import { useProjects, useQuietThreadShell } from "./entities";
import { useEnvironmentQueries, useEnvironmentQuery } from "./query";

export const jiraEnvironment = createJiraEnvironmentAtoms(connectionAtomRuntime);

export interface JiraConnection {
  environmentId: EnvironmentId;
  binding: JiraBinding;
  account: JiraAccount;
}
export interface JiraProjectConnection extends JiraConnection {
  project: EnvironmentProject;
}
// An environment can be connected with read-only scopes. Only subscribe to Jira
// metadata on servers this session can actually operate.
const enabledEnvironments = Atom.make((get) =>
  [...get(environmentServerConfigsAtom)].flatMap(([id, config]) =>
    config.settings.jiraEnabled &&
    sessionHasScope(get(environmentSession.sessionStateAtom(id)), AuthOrchestrationOperateScope)
      ? [id]
      : [],
  ),
).pipe(Atom.withEquality(arrayElementsEqual<EnvironmentId>));
export function useJiraEnabled(environmentId?: EnvironmentId) {
  const ids = useAtomValue(enabledEnvironments);
  return environmentId ? ids.includes(environmentId) : ids.length > 0;
}

export function useJiraConfiguration(environmentId: EnvironmentId) {
  const enabled = useJiraEnabled(environmentId);
  return useEnvironmentQuery(
    enabled ? jiraEnvironment.configuration({ environmentId, input: {} }) : null,
  );
}

export function connectionFor(
  environmentId: EnvironmentId,
  config: JiraConfiguration | null,
  projectId: ProjectId | undefined,
): JiraConnection | null {
  const binding = config?.bindings.find((b) => b.projectId === projectId);
  const account = binding && config?.accounts.find((a) => a.id === binding.accountId);
  return binding && account ? { environmentId, binding, account } : null;
}

export function useThreadJira(ref: ScopedThreadRef) {
  const enabled = useJiraEnabled(ref.environmentId);
  const thread = useQuietThreadShell(enabled ? ref : null);
  const config = useJiraConfiguration(ref.environmentId);
  const parentId =
    thread?.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
  const parent = useQuietThreadShell(
    parentId === null ? null : { environmentId: ref.environmentId, threadId: parentId },
  );
  const connection =
    thread && !canManageIssueLinks(thread.source, parent)
      ? null
      : connectionFor(ref.environmentId, config.data, thread?.projectId);
  const links = enabled ? (thread?.issues ?? []).filter((i) => i.tracker === "jira") : [];
  return { connection, links, config, enabled };
}

export function useJiraProjects() {
  const projects = useProjects();
  const ids = useAtomValue(enabledEnvironments);
  const atoms = useMemo(
    () => ids.map((environmentId) => jiraEnvironment.configuration({ environmentId, input: {} })),
    [ids],
  );
  const queries = useEnvironmentQueries(atoms);
  const connections = useMemo(
    () =>
      projects.flatMap((project) => {
        const metadata = queries[ids.indexOf(project.environmentId)]?.data;
        const connection = connectionFor(project.environmentId, metadata ?? null, project.id);
        return connection ? [{ project, ...connection }] : [];
      }),
    [projects, queries, ids],
  );
  return { connections, queries, environmentIds: ids };
}
