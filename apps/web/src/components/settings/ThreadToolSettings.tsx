import { useState } from "react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isProviderNativeSubagentThread,
  isToolsAssignmentAvailable,
  type EnvironmentId,
  type McpServerConfig,
  type ServerProvider,
  type SkillLibraryProvider,
  type SkillLibrarySummary,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import { threadToolOverridesEqual } from "@t3tools/shared/projectSettings";
import { useThreadShells } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SettingsSection } from "./settingsLayout";
import { ToolsSelect, type ToolsProject } from "./ToolsAvailability";

type Entry = {
  readonly kind: keyof ThreadToolOverrides;
  readonly key: string;
  readonly label: string;
  readonly enabled: boolean;
};

interface Props {
  environmentId: EnvironmentId;
  projects: readonly ToolsProject[];
  providers: readonly Pick<ServerProvider, "instanceId" | "driver">[];
  filterProject: ToolsProject | undefined;
  filterProvider: SkillLibraryProvider | null;
  servers: readonly [string, McpServerConfig][];
  skills: readonly SkillLibrarySummary[];
  disabled: boolean;
}

export function ThreadToolSettings({
  environmentId,
  projects,
  providers,
  filterProject,
  filterProvider,
  servers,
  skills,
  disabled,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [id, select] = useState("");
  const shells = useThreadShells(expanded);
  const setOverrides = useAtomCommand(threadEnvironment.setToolOverrides, { reportFailure: false });
  const byProject = new Map(
    projects.flatMap((project) =>
      project.memberProjectIds.map((member) => [member, project] as const),
    ),
  );
  const drivers = new Map(providers.map((provider) => [provider.instanceId, provider.driver]));
  const term = query.trim().toLowerCase();
  const threads = shells
    .flatMap((thread) => {
      if (
        thread.environmentId !== environmentId ||
        thread.archivedAt ||
        thread.deletedAt ||
        isProviderNativeSubagentThread(thread.source)
      )
        return [];
      const project = byProject.get(thread.projectId);
      const driver = drivers.get(thread.providerInstanceId);
      if (
        !driver ||
        !project ||
        (filterProject && project.id !== filterProject.id) ||
        (filterProvider && filterProvider !== driver)
      )
        return [];
      const label = `${thread.title} · ${project.name} · ${thread.id.slice(-7)}`;
      if (!`${label} ${thread.id} ${thread.branch ?? ""}`.toLowerCase().includes(term)) return [];
      return [{ thread, project, driver, label }];
    })
    .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt));
  const selected = threads.find(({ thread }) => thread.id === id);
  const choices = threads.slice(0, 30);
  if (selected && !choices.includes(selected)) choices.unshift(selected);

  const entries: Entry[] = [];
  if (selected) {
    const assigned = (tool: McpServerConfig | SkillLibrarySummary) =>
      tool.providers.some((provider) => provider === selected.driver) &&
      isToolsAssignmentAvailable(
        tool.assignment,
        selected.project.id,
        selected.project.memberProjectIds,
      );
    for (const [key, server] of servers)
      if (assigned(server))
        entries.push({
          kind: "mcpServers",
          key,
          label: key,
          enabled: server.enabled,
        });
    for (const skill of skills)
      if (assigned(skill))
        entries.push({
          kind: "skills",
          key: skill.id,
          label: skill.name,
          enabled: skill.enabled,
        });
  }

  return (
    <SettingsSection
      id="thread-tools"
      title="Thread tools"
      headerAction={
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Close" : "Choose thread"}
        </Button>
      }
    >
      <div className="space-y-3 px-3 py-3 sm:px-4">
        <p className="text-sm text-muted-foreground">
          Override assigned servers and library skills for one thread. New threads and tasks it
          starts inherit its choices. Existing workers keep theirs.
        </p>
        {expanded && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Find a thread"
              placeholder="Find a thread"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              className="h-8 min-w-0 grow rounded-lg border bg-background px-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
            />
            <ToolsSelect
              label="Thread"
              compact
              value={selected?.thread.id ?? ""}
              onChange={select}
              options={[
                {
                  value: "",
                  label: threads.length === 0 ? "No matching threads" : "Select a thread",
                },
                ...choices.map(({ thread, label }) => ({ value: thread.id, label })),
              ]}
            />
            {threads.length > choices.length && (
              <p className="w-full text-xs text-muted-foreground">
                Showing recent matches. Search by title, project, branch or ID.
              </p>
            )}
          </div>
        )}
      </div>
      {expanded && selected ? (
        <ThreadToolEditor
          key={JSON.stringify([selected.thread.id, selected.thread.source.toolOverrides])}
          entries={entries}
          thread={selected.thread.source}
          disabled={disabled}
          save={async (toolOverrides) => {
            const result = await setOverrides({
              environmentId,
              input: {
                threadId: selected.thread.id,
                toolOverrides,
                expectedToolOverrides: selected.thread.source.toolOverrides ?? {},
              },
            });
            if (result._tag !== "Success") throw squashAtomCommandFailure(result);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}

export function ThreadToolEditor({
  entries,
  thread,
  disabled,
  save,
}: {
  entries: readonly Entry[];
  thread: Pick<
    EnvironmentThreadShell["source"],
    "toolOverrides" | "activeRunId" | "pendingBackgroundTasks" | "pendingRuntimeRequest"
  >;
  disabled: boolean;
  save: (toolOverrides: ThreadToolOverrides) => Promise<void>;
}) {
  const [draft, update] = useState<ThreadToolOverrides>(thread.toolOverrides ?? {});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy =
    thread.activeRunId != null ||
    Boolean(thread.pendingRuntimeRequest) ||
    Boolean(thread.pendingBackgroundTasks?.length);
  const locked = disabled || busy || saving;
  const changed = !threadToolOverridesEqual(draft, thread.toolOverrides);
  const change = ({ kind, key }: Entry, value: string) => {
    const entries = { ...draft[kind] };
    if (value === "inherit") delete entries[key];
    else entries[key] = value === "on";
    update({ ...draft, [kind]: entries });
    setError("");
  };
  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      await save(draft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update thread tools.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      {entries.map((entry) => {
        const switches = draft[entry.kind];
        const override =
          switches && Object.hasOwn(switches, entry.key) ? switches[entry.key] : undefined;
        const type =
          entry.kind === "mcpServers" ? "MCP server" : `Skill · ${entry.key.slice(0, 8)}`;
        return (
          <div
            key={`${entry.kind}:${entry.key}`}
            className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-4"
          >
            <div className="min-w-0">
              <p className="break-words text-sm">{entry.label}</p>
              <p className="text-xs text-muted-foreground">{type}</p>
            </div>
            <ToolsSelect
              compact
              label={`${entry.label} · ${type}`}
              value={override === undefined ? "inherit" : override ? "on" : "off"}
              disabled={locked}
              onChange={(value) => change(entry, value)}
              options={[
                { value: "inherit", label: `Inherit (${entry.enabled ? "on" : "off"})` },
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
              ]}
            />
          </div>
        );
      })}
      <div className="space-y-2 px-3 py-3 sm:px-4">
        <p className="text-sm text-muted-foreground">
          {busy
            ? "Finish the current work before changing tools."
            : entries.length === 0
              ? "No assigned tools match this thread’s provider, project and current filters."
              : "Saving restarts the provider session on the next turn. Native provider tools are unchanged."}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={locked || threadToolOverridesEqual(draft, {})}
            onClick={() => {
              update({});
              setError("");
            }}
          >
            Reset all to inherited
          </Button>
          <Button size="sm" disabled={locked || !changed} onClick={() => void submit()}>
            {saving ? "Saving…" : "Save thread tools"}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
