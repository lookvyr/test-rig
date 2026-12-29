import { useNavigate, useSearch } from "@tanstack/react-router";
import type { JiraIssue, JiraListResult } from "@t3tools/contracts";
import {
  ArrowDownWideNarrowIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FilterIcon,
  Link2Icon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, useMemo, useState } from "react";
import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useResizableWidth } from "../../hooks/useResizableWidth";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { jiraEnvironment, useJiraEnabled, useJiraProjects } from "../../state/jira";
import { useDebouncedValue } from "../../state/queries";
import {
  type EnvironmentQueryView,
  useEnvironmentQueries,
  useEnvironmentQuery,
} from "../../state/query";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { JiraIcon } from "../Icons";
import { RightPanelResizeHandle } from "../preview/RightPanelResizeHandle";
import { PullRequestSelect as Select } from "../pull-requests/PullRequestSelect";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { SidebarInset } from "../ui/sidebar";
import { CreateIssueDialog } from "./CreateIssueDialog";
import { Avatar, IssueTypeIcon, LabelChips, StatusBadge } from "./IssueControls";
import { IssueDetail } from "./IssueDetail";
import {
  defaults,
  filteredSources,
  IssueFilters,
  issueSourceId,
  issueSources,
  listInput,
  mergeLabels,
  SavedViews,
  type IssueSource,
} from "./issueList";

type Apply = (patch: Partial<IssueFilters>) => void;
type Selection = { id: string; key: string } | null;
const emptyViews: typeof SavedViews.Type = [];
function Views({ filters, apply }: { filters: IssueFilters; apply: Apply }) {
  const [views, setViews] = useLocalStorage("test-rig:jira:views", emptyViews, SavedViews);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const normalized = name.trim();
  const duplicate = views.some((v) => v.name.toLowerCase() === normalized.toLowerCase());
  const selected = views.find((v) =>
    Object.entries(v.filters).every(([k, value]) => filters[k as keyof IssueFilters] === value),
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button variant="ghost-muted" size="sm" aria-label="Saved views" className="max-w-48" />
        }
      >
        <BookmarkIcon className={selected ? "fill-current" : ""} />
        <span className="truncate">{selected?.name ?? "Views"}</span>
        <ChevronDownIcon />
      </PopoverTrigger>
      <PopoverPopup width="sm" padding="compact" align="end">
        <p className="mb-2 text-xs font-medium">Saved views</p>
        {views.length > 0 ? (
          <div className="mb-2 max-h-56 overflow-y-auto">
            {views.map((v) => (
              <div key={v.name} className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="min-w-0 flex-1 justify-start"
                  onClick={() => {
                    apply(v.filters);
                    setOpen(false);
                  }}
                >
                  <span className="truncate">{v.name}</span>
                  {v === selected && <CheckIcon className="ml-auto" />}
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={`Delete view ${v.name}`}
                  onClick={() => setViews(views.filter((item) => item !== v))}
                >
                  <Trash2Icon />
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="mb-3 text-xs text-muted-foreground">
            Save your search and filters on this device.
          </p>
        )}
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!normalized || duplicate) return;
            setViews([...views, { name: normalized, filters }]);
            setName("");
            setOpen(false);
          }}
        >
          <Input
            size="sm"
            maxLength={60}
            value={name}
            placeholder="View name"
            aria-label="View name"
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" size="xs" disabled={!normalized || duplicate}>
            Save
          </Button>
        </form>
        {duplicate && <p className="mt-1 text-xs text-destructive">Choose a unique name.</p>}
      </PopoverPopup>
    </Popover>
  );
}

function MoreFilters({
  source,
  filters,
  apply,
}: {
  source: IssueSource | undefined;
  filters: IssueFilters;
  apply: Apply;
}) {
  const [open, setOpen] = useState(false);
  const options = useEnvironmentQuery(
    source && open
      ? jiraEnvironment.options({
          environmentId: source.connection.environmentId,
          input: { bindingId: source.connection.binding.id, project: source.scope.key },
        })
      : null,
  );
  const selected = mergeLabels([], filters.label);
  const count = Number(!!filters.assignee) + Number(selected.length > 0);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant={count ? "secondary" : "outline"}
            aria-label="Filter labels and assignee"
          />
        }
      >
        <FilterIcon />
        Filters{count ? ` · ${count}` : ""}
      </PopoverTrigger>
      <PopoverPopup width="sm" padding="compact" align="start">
        <div className="space-y-3 py-1 text-xs font-medium">
          <label className="flex flex-col gap-1.5">
            Labels
            <Input
              size="sm"
              placeholder="Separate labels with spaces"
              aria-label="Filter labels"
              value={filters.label}
              onChange={(e) => apply({ label: e.target.value })}
            />
          </label>
          {!!options.data?.labels.length && (
            <div className="flex flex-wrap gap-1">
              {options.data.labels.slice(0, 8).map((l) => {
                return (
                  <Button
                    key={l}
                    size="xs"
                    variant={selected.includes(l) ? "secondary" : "outline"}
                    aria-pressed={selected.includes(l)}
                    onClick={() =>
                      apply({
                        label: (selected.includes(l)
                          ? selected.filter((v) => v !== l)
                          : [...selected, l]
                        ).join(" "),
                      })
                    }
                  >
                    {l}
                  </Button>
                );
              })}
            </div>
          )}
          <label className="flex flex-col gap-1.5">
            Assignee
            <Select
              disabled={!source}
              value={filters.assignee}
              onChange={(e) => apply({ assignee: e.target.value })}
            >
              <option value="">{source ? "Anyone" : "Select a project first"}</option>
              {options.data?.assignees.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </Select>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="xs" onClick={() => apply({ label: "", assignee: "" })}>
              Reset
            </Button>
            <Button size="xs" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function IssueRows({
  source,
  query,
  selection,
  select,
  linked,
  previous,
  next,
  sort,
  moreThanOne,
}: {
  source: IssueSource;
  query: EnvironmentQueryView<JiraListResult>;
  selection: Selection;
  select: (s: Selection) => void;
  linked: Set<string>;
  previous?: (() => void) | undefined;
  next: (cursor: string) => void;
  sort: IssueFilters["sort"];
  moreThanOne: boolean;
}) {
  const { scope, connection } = source;
  const data = query.data;
  return (
    <section className="@container" aria-label={`${scope.key} issues`}>
      <div className="flex items-center gap-2 border-b bg-muted/35 px-5 py-2.5 text-xs">
        <JiraIcon className="size-3.5 shrink-0 text-blue-500" />
        <span className="min-w-0 truncate font-medium">{scope.name}</span>
        <span className="text-muted-foreground">{scope.key}</span>
        {moreThanOne && (
          <span className="min-w-0 truncate text-muted-foreground" title={source.origin}>
            · {source.origin}
          </span>
        )}
        <span className="ml-auto shrink-0 text-muted-foreground">
          {data ? `${data.issues.length}${data.nextCursor ? "+" : ""}` : ""}
        </span>
      </div>
      {query.error && (
        <div
          className="flex items-center justify-between gap-2 px-5 py-4 text-xs text-destructive"
          role="alert"
        >
          {query.error}
          <Button size="xs" variant="outline" onClick={query.refresh}>
            Retry
          </Button>
        </div>
      )}
      {query.isPending && !data ? (
        <div className="space-y-5 px-5 py-5 text-sm text-muted-foreground" role="status">
          Loading issues…
        </div>
      ) : (
        data?.issues.length === 0 && (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">
            No issues match this view.
          </p>
        )
      )}
      {data?.issues.map((issue: JiraIssue) => {
        const active = selection?.id === source.id && selection.key === issue.key;
        const time = sort === "updated" ? issue.updatedAt : issue.createdAt;
        return (
          <button
            key={issue.id}
            type="button"
            aria-pressed={active}
            aria-label={`${issue.key} ${issue.title}`}
            className={cn(
              "flex w-full items-center gap-3 border-b border-border/60 px-5 py-3 text-left outline-none outline-offset-[-2px] hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring",
              active &&
                "bg-blue-500/7 shadow-[inset_2px_0_0_0] shadow-blue-500 hover:bg-blue-500/10",
            )}
            onClick={() => select({ id: source.id, key: issue.key })}
          >
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <IssueTypeIcon type={issue.type} />
                <span className="shrink-0 tabular-nums">{issue.key}</span>
                {linked.has(connection.environmentId + "|" + issue.url) && (
                  <Link2Icon className="size-3.5 shrink-0" aria-label="Linked to a thread" />
                )}
                <div className="hidden min-w-0 items-center gap-1 overflow-hidden @sm:flex">
                  <LabelChips labels={issue.labels.slice(0, 3)} />
                </div>
              </div>
              <div className="line-clamp-2 text-sm font-medium wrap-anywhere">{issue.title}</div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5 @lg:flex-row @lg:items-center @lg:gap-4">
              <StatusBadge status={issue.status} />
              <div className="flex items-center gap-2">
                <span className="hidden @lg:block" title={issue.assignee?.name ?? "Unassigned"}>
                  <Avatar person={issue.assignee} />
                </span>
                <time
                  dateTime={time}
                  title={new Date(time).toLocaleString()}
                  className="min-w-11 text-right text-2xs whitespace-nowrap text-muted-foreground"
                >
                  {new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                </time>
              </div>
            </div>
          </button>
        );
      })}
      {(previous || data?.nextCursor) && (
        <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
          <Button
            size="xs"
            variant="ghost"
            disabled={!previous || query.isPending}
            onClick={previous}
          >
            <ChevronLeftIcon />
            Previous
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!data?.nextCursor || query.isPending}
            onClick={() => {
              if (data?.nextCursor) next(data.nextCursor);
            }}
          >
            Next
            <ChevronRightIcon />
          </Button>
        </div>
      )}
    </section>
  );
}

export function IssuesPage() {
  const navigate = useNavigate();
  const enabled = useJiraEnabled();
  const { connections, queries: config, environmentIds } = useJiraProjects();
  const { environments } = useEnvironments();
  const sources = useMemo(
    () =>
      issueSources(
        connections,
        environments.length > 1
          ? new Map(environments.map((e) => [e.environmentId, e.label]))
          : undefined,
      ),
    [connections, environments],
  );
  const [filters, setFilters] = useState<IssueFilters>(defaults);
  const target = useSearch({ from: "/_chat/issues" });
  const [history, setHistory] = useState<readonly NonNullable<Selection>[]>(() =>
    target.source && target.issue ? [{ id: target.source, key: target.issue }] : [],
  );
  const selection = history.at(-1) ?? null;
  const select = (item: Selection) => setHistory(item ? [item] : []);
  const [creating, setCreating] = useState(false);
  const [cursors, setCursors] = useState<Record<string, readonly string[]>>({});
  const apply = (patch: Partial<IssueFilters>) => {
    setFilters({ ...filters, ...patch });
    setCursors({});
  };
  const search = useDebouncedValue(filters.query, 240);
  const label = useDebouncedValue(filters.label, 240);
  const request = useMemo(() => ({ ...filters, query: search, label }), [filters, search, label]);
  const visible = useMemo(() => filteredSources(sources, request), [sources, request]);
  const atoms = useMemo(
    () =>
      visible.map((source) =>
        jiraEnvironment.list({
          environmentId: source.connection.environmentId,
          input: listInput(source, request, cursors[source.id]?.at(-1)),
        }),
      ),
    [visible, request, cursors],
  );
  const queries = useEnvironmentQueries(atoms);
  const selected = sources.find((s) => s.id === selection?.id);
  const activeSource = sources.find((s) => s.id === filters.source) ?? sources[0];
  const threads = useQuietThreadShells(enabled);
  const linked = useMemo(
    () =>
      new Set(
        threads.flatMap(
          (t) =>
            t.issues
              ?.filter((i) => i.tracker === "jira")
              .map((i) => t.environmentId + "|" + i.url) ?? [],
        ),
      ),
    [threads],
  );
  const { width, handlers } = useResizableWidth({
    storageKey: "test-rig:jira:panel-width",
    defaultWidth: 555,
    minWidth: 340,
    maxWidth: 1200,
    edge: "left",
  });
  const hasPanel = !!(selected && selection);
  const loading = config.some((q) => q.isPending && !q.data);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background">
      <header
        className={cn(
          "workspace-topbar flex shrink-0 items-center gap-2 border-b px-3 sm:px-5",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          isElectron && "drag-region",
        )}
      >
        <JiraIcon className="size-4 text-blue-500" />
        <span className="text-sm font-medium">Jira</span>
        {enabled && (
          <Button
            className="ml-auto [-webkit-app-region:no-drag]"
            size="xs"
            variant="ghost-muted"
            onClick={() => void navigate({ to: "/settings/source-control" })}
          >
            Jira settings
          </Button>
        )}
      </header>
      <div className="relative flex min-h-0 flex-1 overflow-hidden @container/workspace">
        <main
          {...workspaceAreaProps("issues", 1, "Issues")}
          className={cn(
            "flex min-w-0 flex-1 flex-col",
            hasPanel && "hidden @min-[720px]/workspace:flex",
          )}
        >
          <div className="space-y-3 border-b px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="mr-auto text-xl font-semibold tracking-tight">Issues</h1>
              {activeSource && (
                <>
                  <Views filters={filters} apply={apply} />
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label="Refresh issues"
                    title="Refresh issues"
                    disabled={queries.some((q) => q.isPending)}
                    onClick={() => queries.forEach((q) => q.refresh())}
                  >
                    <RefreshCwIcon />
                  </Button>
                  <Button size="sm" onClick={() => setCreating(true)}>
                    <PlusIcon />
                    New issue
                  </Button>
                </>
              )}
            </div>
            {activeSource && (
              <>
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    aria-label="Search issues"
                    maxLength={255}
                    placeholder="Search by text, issue key or URL"
                    className="[&_input]:px-9"
                    value={filters.query}
                    onChange={(event) => apply({ query: event.target.value })}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.nativeEvent.isComposing &&
                        visible.length === 1 &&
                        search === filters.query &&
                        queries[0]?.data?.issues.length === 1
                      ) {
                        select({ id: visible[0]!.id, key: queries[0].data.issues[0]!.key });
                      }
                    }}
                  />
                  {filters.query && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="absolute top-1/2 right-1 -translate-y-1/2"
                      aria-label="Clear search"
                      onClick={() => apply({ query: "" })}
                    >
                      <XIcon />
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sources.length > 1 && (
                    <Select
                      aria-label="Filter project"
                      className="max-w-44"
                      value={filters.source}
                      onChange={(e) => apply({ source: e.target.value, assignee: "" })}
                    >
                      <option value="">All projects</option>
                      {sources.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.scope.key} · {s.scope.name} · {s.origin}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Select
                    aria-label="Issue status"
                    value={filters.state}
                    onChange={(e) => apply({ state: e.target.value as IssueFilters["state"] })}
                  >
                    <option value="open">Open</option>
                    <option value="closed">Done</option>
                    <option value="all">All states</option>
                  </Select>
                  <Select
                    aria-label="Involvement"
                    value={filters.involvement}
                    onChange={(e) =>
                      apply({ involvement: e.target.value as IssueFilters["involvement"] })
                    }
                  >
                    <option value="all">Everyone</option>
                    <option value="assigned">Assigned to me</option>
                    <option value="authored">Reported by me</option>
                    <option value="watching">Watching</option>
                  </Select>
                  <MoreFilters
                    source={sources.length === 1 || filters.source ? activeSource : undefined}
                    filters={filters}
                    apply={apply}
                  />
                  <button
                    type="button"
                    aria-label="Sort issues"
                    title="Change sort order"
                    className="ml-auto inline-flex items-center gap-1.5 px-1 py-1 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      apply({ sort: filters.sort === "updated" ? "created" : "updated" })
                    }
                  >
                    <ArrowDownWideNarrowIcon className="size-3.5" />
                    {filters.sort === "updated" ? "Updated" : "Created"}
                  </button>
                </div>
              </>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {config.map((q, index) =>
              q.error ? (
                <div
                  key={environmentIds[index]}
                  className="flex items-center gap-2 p-4 text-sm text-destructive"
                >
                  {q.error}
                  <Button size="xs" onClick={q.refresh}>
                    Retry
                  </Button>
                </div>
              ) : null,
            )}
            {visible.map((source, index) => {
              const stack = cursors[source.id] ?? [];
              const move = (next: readonly string[]) =>
                setCursors({ ...cursors, [source.id]: next });
              return (
                <IssueRows
                  key={source.id}
                  source={source}
                  selection={selection}
                  select={select}
                  linked={linked}
                  query={queries[index]!}
                  previous={stack.length ? () => move(stack.slice(0, -1)) : undefined}
                  next={(token) => move([...stack, token])}
                  sort={filters.sort}
                  moreThanOne={sources.length > 1}
                />
              );
            })}
            {!visible.length && (
              <div className="mx-auto flex max-w-sm flex-col items-center gap-3 px-4 py-16 text-center text-sm text-muted-foreground">
                <JiraIcon className="size-7 text-muted-foreground/60" />
                {loading ? (
                  "Loading Jira connections…"
                ) : !activeSource ? (
                  <>
                    <p>
                      {enabled
                        ? "Connect a Test Rig project to Jira to browse its issues here."
                        : "Enable Jira in Source control settings to manage issues."}
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void navigate({ to: "/settings/source-control" })}
                    >
                      Open settings
                    </Button>
                  </>
                ) : (
                  <>
                    <p>No connected Jira project matches this search.</p>
                    <Button size="sm" variant="outline" onClick={() => apply(defaults)}>
                      Clear filters
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        </main>
        {selected && selection && (
          <aside
            style={{ "--issue-panel-width": `${width}px` } as CSSProperties}
            className="relative min-h-0 w-full min-w-0 shrink-0 border-l @min-[720px]/workspace:w-[min(var(--issue-panel-width),calc(100%-340px))]"
          >
            <RightPanelResizeHandle
              handlers={handlers}
              ariaLabel="Resize issue details"
              className="hidden touch-none @min-[720px]/workspace:block"
            />
            <IssueDetail
              key={selected.connection.binding.id + selection.key}
              connection={selected.connection}
              issueKey={selection.key}
              open={(connection, key) => {
                const id = issueSourceId(connection, key.split("-")[0]!);
                setHistory([...history.slice(-24), { id, key }]);
              }}
              onBack={history.length > 1 ? () => setHistory(history.slice(0, -1)) : undefined}
              onClose={() => select(null)}
            />
          </aside>
        )}
      </div>
      {creating && activeSource && (
        <CreateIssueDialog
          sources={sources}
          initial={filters.source ? activeSource : undefined}
          onClose={() => setCreating(false)}
          onCreated={(s, key) => {
            select({ id: s.id, key });
            setCreating(false);
          }}
        />
      )}
    </SidebarInset>
  );
}
