import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  JiraBinding,
  JiraConfiguration,
  JiraConfigureInput,
  ProjectId,
} from "@t3tools/contracts";
import {
  ArrowRightIcon,
  CheckIcon,
  ExternalLinkIcon,
  FolderGit2Icon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { useProjects, useServerConfigs } from "../../state/entities";
import { jiraEnvironment, useJiraConfiguration } from "../../state/jira";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { JiraIcon } from "../Icons";
import { useJiraAction } from "../jira/useJiraAction";
import { PullRequestSelect as Select } from "../pull-requests/PullRequestSelect";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsSection, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

type Configure = (input: JiraConfigureInput) => void;
type Mapping = Extract<JiraConfigureInput, { action: "bind" }>["projects"][number];
const labelStyle = "flex min-w-0 flex-col gap-1.5 text-xs font-medium";
const helpStyle = "text-xs leading-relaxed text-muted-foreground";

function ConnectAccount({
  busy,
  onSubmit,
  onCancel,
}: {
  busy: boolean;
  onSubmit: Configure;
  onCancel?: () => void;
}) {
  return (
    <form
      className="space-y-3 px-4 py-4"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        onSubmit({
          action: "connect",
          site: String(data.get("site")).trim(),
          email: String(data.get("email")).trim(),
          token: String(data.get("token")).trim(),
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelStyle}>
          Jira Cloud site
          <Input
            name="site"
            placeholder="yourteam.atlassian.net"
            required
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label className={labelStyle}>
          Atlassian email
          <Input
            name="email"
            type="email"
            required
            placeholder="you@example.com"
            autoComplete="off"
          />
        </label>
      </div>
      <label className={labelStyle}>
        API token
        <Input
          name="token"
          type="password"
          placeholder="Paste an unscoped API token"
          required
          autoComplete="new-password"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <p className={helpStyle + " mr-auto max-w-sm"}>
          Use an{" "}
          <a
            className="text-foreground underline underline-offset-2"
            href="https://id.atlassian.com/manage-profile/security/api-tokens"
            target="_blank"
            rel="noreferrer"
          >
            API token without scopes <ExternalLinkIcon className="inline size-3" />
          </a>
          . Test Rig saves it in this environment’s secret store.
        </p>
        {onCancel && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button size="sm" type="submit" disabled={busy}>
          {busy ? "Connecting…" : "Connect Jira"}
        </Button>
      </div>
    </form>
  );
}

function BindingEditor({
  environmentId,
  config,
  projects,
  binding,
  onSubmit,
  onCancel,
  busy,
}: {
  environmentId: EnvironmentId;
  config: JiraConfiguration;
  projects: readonly EnvironmentProject[];
  binding?: JiraBinding | undefined;
  onSubmit: Configure;
  onCancel: () => void;
  busy: boolean;
}) {
  const [accountId, setAccount] = useState(binding?.accountId ?? config.accounts[0]!.id);
  const [projectId, setProject] = useState(binding?.projectId ?? projects[0]?.id);
  const [selected, setSelected] = useState<readonly Mapping[]>(
    () =>
      binding?.projects.map((p) => ({
        key: p.key,
        acceptanceCriteriaId: p.acceptanceCriteria?.id ?? null,
      })) ?? [],
  );
  const [tools, setTools] = useState(binding?.agentTools ?? false);
  const [search, setSearch] = useState("");
  const catalog = useEnvironmentQuery(
    jiraEnvironment.catalog({ environmentId, input: { accountId } }),
  );
  const query = useDebouncedValue(search.trim(), 250);
  const filtered = useEnvironmentQuery(
    catalog.data?.truncated && query
      ? jiraEnvironment.catalog({ environmentId, input: { accountId, query } })
      : null,
  );
  const available =
    (filtered.data ?? catalog.data)?.projects.filter(
      (p) =>
        !selected.some((item) => item.key === p.key) &&
        (p.key + " " + p.name).toLowerCase().includes(search.trim().toLowerCase()),
    ) ?? [];
  const [extra, setExtra] = useState<Map<string, NonNullable<typeof filtered.data>>>(new Map());
  const addProject = (key: string) => {
    if (!key) return;
    if (filtered.data) setExtra(new Map(extra).set(key, filtered.data));
    setSelected([...selected, { key, acceptanceCriteriaId: null }]);
    setSearch("");
  };
  return (
    <form
      className="space-y-4 bg-muted/20 px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (projectId && selected.length)
          onSubmit({ action: "bind", accountId, projectId, projects: selected, agentTools: tools });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelStyle}>
          Test Rig project
          <Select
            value={projectId}
            disabled={!!binding}
            onChange={(event) => setProject(projects.find((p) => p.id === event.target.value)?.id)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </Select>
        </label>
        <label className={labelStyle}>
          Jira account
          <Select
            value={accountId}
            onChange={(event) => {
              setAccount(event.target.value);
              setSelected([]);
              setExtra(new Map());
              setTools(false);
              setSearch("");
            }}
          >
            {config.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.host}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-xs font-medium">
          Jira projects
          {selected.length > 0 && (
            <span className="font-normal text-muted-foreground">
              The first is the default for new issues.
            </span>
          )}
        </div>
        {selected.map((p, index) => {
          const data = extra.get(p.key) ?? catalog.data;
          const name =
            data?.projects.find((item) => item.key === p.key)?.name ??
            binding?.projects.find((item) => item.key === p.key)?.name;
          const fields =
            data?.fields.filter((field) => !field.projectKey || field.projectKey === p.key) ?? [];
          const selectedField = p.acceptanceCriteriaId;
          return (
            <div key={p.key} className="rounded-lg border bg-background p-3">
              <div className="flex items-center gap-2">
                <JiraIcon className="size-3.5 shrink-0 text-blue-500" />
                <span className="truncate text-sm font-medium">
                  {p.key} · {name}
                </span>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  {index > 0 && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => setSelected([p, ...selected.filter((entry) => entry !== p)])}
                    >
                      Make default
                    </Button>
                  )}
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={`Remove ${p.key}`}
                    onClick={() => setSelected(selected.filter((entry) => entry !== p))}
                  >
                    <XIcon />
                  </Button>
                </div>
              </div>
              <label className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                Acceptance criteria
                <Select
                  className="min-w-32 flex-1"
                  aria-label={`Acceptance criteria for ${p.key}`}
                  value={selectedField ?? ""}
                  onChange={(e) =>
                    setSelected(
                      selected.map((entry) =>
                        entry === p
                          ? { ...entry, acceptanceCriteriaId: e.target.value || null }
                          : entry,
                      ),
                    )
                  }
                >
                  <option value="">No custom field</option>
                  {selectedField && !fields.some((field) => field.id === selectedField) && (
                    <option value={selectedField}>
                      {binding?.projects.find((item) => item.key === p.key)?.acceptanceCriteria
                        ?.name ?? selectedField}
                    </option>
                  )}
                  {fields.map((field) => (
                    <option key={field.id} value={field.id}>
                      {field.name} · {field.format === "paragraph" ? "Paragraph" : "Short text"} ·{" "}
                      {field.id.replace("customfield_", "#")}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
          );
        })}
        {catalog.data && catalog.data.projects.length > 12 && (
          <Input
            value={search}
            placeholder="Find a Jira project"
            aria-label="Find a Jira project"
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        {(available.length > 0 || selected.length === 0 || search) && (
          <Select
            className="w-full"
            aria-label="Add Jira project"
            disabled={!available.length}
            value=""
            onChange={(e) => addProject(e.target.value)}
          >
            <option value="">
              {catalog.isPending
                ? "Loading projects…"
                : available.length
                  ? "Add Jira project…"
                  : "No matching projects"}
            </option>
            {available.map((p) => (
              <option key={p.key} value={p.key}>
                {p.key} · {p.name}
              </option>
            ))}
          </Select>
        )}
        {(catalog.error || filtered.error) && (
          <p role="alert" className="text-xs text-destructive">
            {catalog.error ?? filtered.error}{" "}
            <button
              type="button"
              className="underline"
              onClick={catalog.error ? catalog.refresh : filtered.refresh}
            >
              Retry
            </button>
          </p>
        )}
      </div>
      <div className="flex items-start gap-5">
        <div className="min-w-0 flex-1 space-y-1">
          <h4 className="text-sm font-medium">Native Jira agent tools</h4>
          <p className={helpStyle}>
            Agents can always list, link and unlink this thread’s issues. Turn this on to let them
            search, read, create, comment and change status through Test Rig. Leave it off if you
            use Atlassian MCP.
          </p>
        </div>
        <Switch aria-label="Native Jira agent tools" checked={tools} onCheckedChange={setTools} />
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={busy || !selected.length || !projectId}>
          {busy ? "Saving…" : "Save connection"}
        </Button>
      </div>
    </form>
  );
}

function Connections({ environmentId }: { environmentId: EnvironmentId }) {
  const { scope } = useSettingsScope();
  const config = useJiraConfiguration(environmentId);
  const server = useServerConfigs().get(environmentId);
  const projects = useProjects().filter(
    (p) =>
      p.environmentId === environmentId &&
      !isScratchProject(p, server?.scratchWorkspaceRoot) &&
      (scope.members.length === 0 ||
        scope.members.some((m) => m.id === p.id && m.environmentId === p.environmentId)),
  );
  const change = useJiraAction(environmentId, jiraEnvironment.configure);
  const [editor, setEditor] = useState<"account" | "new" | ProjectId | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  function edit(value: typeof editor) {
    setEditor(value);
    setConfirm(null);
    change.clearError();
  }
  const apply: Configure = (input) => {
    void change.submit(input, () => edit(null));
  };
  const data = config.data;
  if (!data)
    return (
      <div className="p-4 text-xs text-muted-foreground">
        {config.error ? (
          <>
            {config.error}{" "}
            <button type="button" className="underline" onClick={config.refresh}>
              Retry
            </button>
          </>
        ) : (
          "Loading Jira connections…"
        )}
      </div>
    );
  const unbound = projects.filter((p) => !data.bindings.some((b) => b.projectId === p.id));
  return (
    <>
      {data.accounts.map((account) => (
        <SettingsRow
          key={account.id}
          title={
            <span className="inline-flex items-center gap-2">
              <CheckIcon className="size-3.5 text-emerald-500" />
              {account.host}
            </span>
          }
          description={
            confirm === account.id
              ? "Disconnect this account and remove its project mappings? Saved thread links will remain."
              : account.name
          }
          control={
            confirm === account.id ? (
              <>
                <Button size="xs" variant="ghost" onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={change.busy}
                  onClick={() => apply({ action: "disconnect", accountId: account.id })}
                >
                  Disconnect account
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={change.busy}
                onClick={() => {
                  edit(null);
                  setConfirm(account.id);
                }}
              >
                Disconnect
              </Button>
            )
          }
        />
      ))}
      {data.accounts.length === 0 || editor === "account" ? (
        <ConnectAccount
          busy={change.busy}
          onSubmit={apply}
          {...(data.accounts.length ? { onCancel: () => edit(null) } : {})}
        />
      ) : null}
      {data.bindings.map((binding) => {
        const project = projects.find((p) => p.id === binding.projectId);
        const account = data.accounts.find((a) => a.id === binding.accountId);
        if (!project || !account) return null;
        if (editor === project.id)
          return (
            <BindingEditor
              key={binding.id}
              binding={binding}
              environmentId={environmentId}
              config={data}
              projects={[project]}
              onSubmit={apply}
              onCancel={() => edit(null)}
              busy={change.busy}
            />
          );
        return (
          <SettingsRow
            key={project.id}
            title={
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <FolderGit2Icon className="size-3.5 text-muted-foreground" />
                {project.title}
                <ArrowRightIcon className="size-3 text-muted-foreground" />
                {binding.projects.map((p) => p.key).join(", ")}
              </span>
            }
            description={
              confirm === binding.id
                ? "Remove this project connection? Saved thread links will remain."
                : [
                    account.host,
                    binding.agentTools ? "Native agent tools on" : "Thread links only",
                    ...binding.projects.flatMap((p) =>
                      p.acceptanceCriteria ? [p.acceptanceCriteria.name] : [],
                    ),
                  ].join(" · ")
            }
            control={
              confirm === binding.id ? (
                <>
                  <Button size="xs" variant="ghost" onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive"
                    disabled={change.busy}
                    onClick={() => apply({ action: "unbind", projectId: project.id })}
                  >
                    Remove connection
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={change.busy}
                    onClick={() => {
                      edit(null);
                      setConfirm(binding.id);
                    }}
                  >
                    Remove
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Edit ${project.title} connection`}
                    disabled={change.busy}
                    onClick={() => edit(project.id)}
                  >
                    Edit
                  </Button>
                </>
              )
            }
          />
        );
      })}
      {editor === "new" && unbound.length > 0 && (
        <BindingEditor
          environmentId={environmentId}
          projects={unbound}
          config={data}
          onSubmit={apply}
          onCancel={() => edit(null)}
          busy={change.busy}
        />
      )}
      {editor === null && data.accounts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Button variant="ghost-muted" size="sm" onClick={() => edit("account")}>
            <PlusIcon />
            Add or reconnect account
          </Button>
          {unbound.length > 0 ? (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => edit("new")}>
              <PlusIcon />
              Connect project
            </Button>
          ) : (
            !projects.length && (
              <span className={helpStyle}>Add a Test Rig project to connect it.</span>
            )
          )}
        </div>
      )}
      {change.error && (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {change.error}
        </p>
      )}
    </>
  );
}

export function JiraSettings({
  environmentId,
  enabled,
}: {
  environmentId: EnvironmentId;
  enabled: boolean;
}) {
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const change = useJiraAction(environmentId, serverEnvironment.updateSettings);
  return (
    <SettingsSection title="Issue tracking" id={searchableSetting("jira").id}>
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-2">
            <JiraIcon className="size-4 text-blue-500" />
            Jira Cloud
          </span>
        }
        description="Manage issues and link them to threads. Turning Jira off keeps your accounts and project connections."
        serverScoped
        settingKeys={["jiraEnabled"]}
        control={
          <Switch
            aria-label="Enable Jira Cloud"
            checked={enabled}
            disabled={!canOperate || change.busy}
            onCheckedChange={(jiraEnabled) => void change.submit({ patch: { jiraEnabled } })}
          />
        }
      />
      {change.error && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {change.error}
        </p>
      )}
      {enabled && canOperate && <Connections key={environmentId} environmentId={environmentId} />}
    </SettingsSection>
  );
}
