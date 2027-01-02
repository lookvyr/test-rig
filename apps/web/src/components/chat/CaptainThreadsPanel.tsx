import { useAtomValue } from "@effect/atom-react";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  scopedThreadKey,
  scopeThreadRef,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { readLocalApi } from "../../localApi";
import { canRemoveFromCaptain, captainRequestText } from "@t3tools/client-runtime/state/captain";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  type ProviderDriverKind,
  type ScopedThreadRef,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import {
  resolveThreadCurrentPullRequestLink,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import {
  ChevronRightIcon,
  CircleDashedIcon,
  CircleIcon,
  CircleSlashIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";
import { useMoveToCaptain } from "../../hooks/useMoveToCaptain";
import { useRightPanelStore } from "../../rightPanelStore";
import { usePullRequestReviewStore } from "../pull-requests/reviewStore";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import { readProject, useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells, captainRequestsAtom, threadFamilies } from "../../state/threads";
import { textDirection } from "../../textDirection";
import { CircleAlertFilledIcon, CircleCheckFilledIcon, CircleHelpFilledIcon } from "../Icons";
import { RelativeTime } from "../RelativeTime";
import { resolveSidebarV2Status } from "../Sidebar.logic";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { AgentElapsed } from "./AgentElapsed";
import { CaptainControls, type CaptainControlsProps } from "./CaptainStatusLine";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { THREAD_DETAILS_PANEL_ROW_CLASS } from "./threadDetailsPanelStyles";

const GROUP_PREVIEW = 8;
const SEARCH_FROM = 8;
const sections = ["Needs you", "Working", "Waiting", "Failed", "Done", "Stopped"] as const;
type Section = (typeof sections)[number];

const icons = {
  "Needs you": { icon: CircleHelpFilledIcon, className: "text-warning" },
  Failed: { icon: CircleAlertFilledIcon, className: "text-destructive" },
  Working: { icon: CircleDashedIcon, className: "text-info-foreground" },
  Waiting: { icon: CircleIcon, className: "text-muted-foreground" },
  Done: { icon: CircleCheckFilledIcon, className: "text-success-foreground" },
  Stopped: { icon: CircleSlashIcon, className: "text-muted-foreground" },
};

function captainWorkerSection(thread: EnvironmentThreadShell, hasCard: boolean): Section {
  if (hasCard) return "Needs you";
  const status = resolveSidebarV2Status(thread);
  // The sidebar also flags ancestors and questions the captain can still answer.
  if (status === "approval" || status === "input" || status === "action") return "Waiting";
  if (status === "failed") return "Failed";
  if (status === "working") return "Working";
  if (status === "waiting" || thread.source.status === "queued" || thread.runningSubagentCount)
    return "Waiting";
  if (thread.latestRun?.status === "interrupted" || thread.latestRun?.status === "cancelled")
    return "Stopped";
  return "Done";
}

function rowState(section: Section, worker: EnvironmentThreadShell) {
  switch (section) {
    case "Needs you":
      return null;
    case "Working": {
      const run = worker.latestRun;
      const startedAt = worker.runtime?.activityStartedAt ?? run?.startedAt ?? run?.requestedAt;
      if (!startedAt) return null;
      return (
        <AgentElapsed
          compact
          agent={{
            status: "running",
            startedAt,
            completedAt: null,
          }}
        />
      );
    }
    case "Waiting":
      return "Queued";
    case "Failed":
    case "Done":
    case "Stopped":
      return <RelativeTime timestamp={worker.latestRun?.completedAt ?? worker.updatedAt} />;
  }
}

interface Model {
  label: string;
  driver: ProviderDriverKind | undefined;
}

function ModelName({ model }: { model: Model }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
      {model.driver && (
        <ProviderInstanceIcon
          driverKind={model.driver}
          displayName={model.driver}
          showBadge={false}
          iconClassName="size-3 opacity-60"
        />
      )}
      <span className="truncate">{model.label}</span>
    </span>
  );
}

function RowPullRequest({
  link,
  captainRef,
  workerId,
}: {
  link: ThreadPullRequestLink;
  captainRef: ScopedThreadRef;
  workerId: ThreadId;
}) {
  const openLink = useOpenPrLink();
  const state = resolvePullRequestState({
    state: link.snapshot?.state ?? "open",
    isDraft: link.snapshot?.isDraft ?? false,
  });
  return (
    <span className="absolute end-2.5 top-7 flex h-4 items-center gap-1 text-xs tabular-nums">
      <state.Icon aria-hidden className={cn("size-3.5 shrink-0", state.toneClassName)} />
      <InlineButton
        title={link.snapshot?.title ?? link.repository}
        aria-label={`Open ${link.repository} PR #${link.number} (${state.label})`}
        onClick={(event) =>
          openLink(event, link.url, {
            panel: {
              environmentId: captainRef.environmentId,
              open: () => {
                const workerRef = scopeThreadRef(captainRef.environmentId, workerId);
                usePullRequestReviewStore.getState().select(scopedThreadKey(workerRef), link.url);
                useRightPanelStore.getState().openPullRequest(captainRef, workerId);
              },
            },
          })
        }
      >
        #{link.number}
      </InlineButton>
    </span>
  );
}

/** Most workers need only their summary. Subscribe to detail for outstanding requests. */
export function CaptainThreadsPanel({
  onOpenThread,
  onShowRequest,
  ...controls
}: CaptainControlsProps & {
  onOpenThread: (id: ThreadId, target?: "main" | "panel") => void;
  onShowRequest: (id: ThreadId) => void;
}) {
  const { threadRef } = controls;
  const { environmentId, threadId } = threadRef;
  const family = threadFamilyRead(useAtomValue(threadFamilies.familyAtom(environmentId, threadId)));
  const workers = useAtomValue(environmentThreadShells.captainWorkersAtom(threadRef));
  const requests = useAtomValue(environmentThreadShells.childThreadInputsAtom(threadRef));
  const cards = useAtomValue(captainRequestsAtom(threadRef));
  const cardOrder = new Map(requests.map(({ id }, index) => [id, index]));
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const [query, setQuery] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Partial<Record<Section, boolean>>>({});
  const [full, setFull] = useState<ReadonlySet<Section>>(() => new Set());
  const move = useMoveToCaptain();
  const providers = useServerConfigs().get(threadRef.environmentId)?.providers;
  const folded = foldSearchQuery(query ?? "");
  const listed = workers.map((worker) => {
    const project = readProject(scopeProjectRef(worker.environmentId, worker.projectId))?.title;
    const provider = providers?.find(
      (entry) =>
        entry.instanceId ===
        (worker.runtime?.providerInstanceId ?? worker.modelSelection.instanceId),
    );
    const selected = provider?.models.find((model) => model.slug === worker.modelSelection.model);
    const model = {
      label: selected
        ? getTriggerDisplayModelName(selected)
        : formatModelSlugName(worker.modelSelection.model),
      driver: provider?.driver,
    };
    const hint = [project, model.label, worker.branch].filter(Boolean).join(" · ");
    return { worker, model, hint, section: captainWorkerSection(worker, cardOrder.has(worker.id)) };
  });
  const first = listed[0]?.model;
  const sharedModel =
    first &&
    listed.every(({ model }) => model.label === first.label && model.driver === first.driver)
      ? first
      : null;
  const busy = listed.some(
    ({ section }) => section === "Working" || section === "Waiting" || section === "Needs you",
  );
  const matches =
    folded === ""
      ? listed
      : listed.filter(({ worker, hint }) =>
          foldSearchQuery(
            [
              worker.title,
              hint,
              ...visibleThreadPullRequests(worker.pullRequests).map(
                (pr) => pr.repository + "#" + pr.number,
              ),
            ].join(" "),
          ).includes(folded),
        );
  return (
    <section aria-label="Captain threads" data-testid="captain-threads" className="pb-1.5">
      <div className="flex min-h-10 items-center gap-0.5 ps-4.5 pe-2 pt-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h3 className="shrink-0 text-sm font-semibold text-foreground tabular-nums">
            {workers.length === 1 ? "1 thread" : workers.length + " threads"}
          </h3>
          {sharedModel && <ModelName model={sharedModel} />}
        </div>
        {(workers.length >= SEARCH_FROM || query !== null) && (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Find a thread"
            title="Find a thread"
            aria-pressed={query !== null}
            onClick={() => setQuery(query === null ? "" : null)}
          >
            <SearchIcon />
          </Button>
        )}
        <CaptainControls {...controls} />
      </div>
      {query !== null && (
        <div className="px-3 pb-2">
          <Input
            autoFocus
            size="sm"
            type="search"
            value={query}
            aria-label="Find a thread"
            placeholder="Find a thread"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      {family === "failed" ? (
        <div className="px-4.5 pt-0.5 pb-3">
          <Button
            size="xs"
            variant="outline"
            onClick={() => threadFamilies.refresh(appAtomRegistry, environmentId, threadId)}
          >
            Could not load threads. Retry
          </Button>
        </div>
      ) : null}
      {workers.length === 0 && family !== "failed" ? (
        <p className="px-4.5 pt-0.5 pb-3 text-xs text-muted-foreground">
          Threads the captain starts show up here. To hand it one of yours, drag the thread onto the
          captain in the sidebar.
        </p>
      ) : workers.length > 0 && matches.length === 0 ? (
        <p className="px-4.5 pb-2 text-xs text-muted-foreground">No matching threads</p>
      ) : null}

      {sections.map((section) => {
        const rows = matches.filter((row) => row.section === section);
        if (!rows.length) return null;
        if (section === "Needs you") {
          rows.sort((a, b) => cardOrder.get(a.worker.id)! - cardOrder.get(b.worker.id)!);
        } else {
          rows.sort(({ worker: a }, { worker: b }) =>
            a.updatedAt === b.updatedAt
              ? a.id.localeCompare(b.id)
              : a.updatedAt > b.updatedAt
                ? -1
                : 1,
          );
        }
        const over = section === "Done" || section === "Stopped";
        const staysFolded = collapsed[section] ?? (busy && (over || section === "Failed"));
        const open = folded !== "" || !staysFolded;
        const shown = full.has(section) || folded !== "" ? rows : rows.slice(0, GROUP_PREVIEW);
        const { icon: Icon, className } = icons[section];
        return (
          <section key={section} className="px-2 pb-1">
            <button
              type="button"
              aria-expanded={open}
              className="group/captain-group flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-left text-2xs font-medium text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => setCollapsed((current) => ({ ...current, [section]: !staysFolded }))}
            >
              {section}
              <span className="tabular-nums">{rows.length}</span>
              <ChevronRightIcon
                aria-hidden
                className={cn(
                  "ms-auto size-3.5 transition-transform motion-reduce:transition-none",
                  open
                    ? "rotate-90 opacity-0 group-hover/captain-group:opacity-100 group-focus-visible/captain-group:opacity-100"
                    : "rtl:rotate-180",
                )}
              />
            </button>
            {open && (
              <ul>
                {shown.map(({ worker, hint, model }) => {
                  const state = rowState(section, worker);
                  const link = resolveThreadCurrentPullRequestLink(worker.pullRequests);
                  const request = cards.find((card) => card.thread.id === worker.id);
                  const detail = request
                    ? captainRequestText(request)
                    : section === "Failed"
                      ? worker.runtime?.lastError
                      : null;
                  const removable =
                    canOperate && canRemoveFromCaptain(worker.source, threadRef.threadId);
                  return (
                    <li key={worker.id} className="group/worker relative">
                      <button
                        type="button"
                        data-captain-thread={worker.id}
                        title={[worker.title, hint].join("\n")}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey) onOpenThread(worker.id, "main");
                          else if (cardOrder.has(worker.id)) onShowRequest(worker.id);
                          else onOpenThread(worker.id, "panel");
                        }}
                        onMouseDown={(event) => {
                          if (event.button === 1) event.preventDefault();
                        }}
                        onAuxClick={(event) => {
                          if (event.button !== 1) return;
                          event.preventDefault();
                          onOpenThread(worker.id, "main");
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            onOpenThread(worker.id, "main");
                          }
                        }}
                        onContextMenu={(event) => {
                          const api = readLocalApi();
                          if (!api) return;
                          event.preventDefault();
                          event.stopPropagation();
                          void api.contextMenu
                            .show(
                              [
                                { id: "panel", label: "Open in side panel" },
                                { id: "main", label: "Open in main view" },
                                ...(removable
                                  ? [
                                      {
                                        id: "remove",
                                        label: "Remove from captain",
                                        separatorBefore: true,
                                      },
                                    ]
                                  : []),
                              ],
                              { x: event.clientX, y: event.clientY },
                            )
                            .then(
                              (choice) => {
                                if (choice === "remove" && removable)
                                  void move([scopeThreadRef(worker.environmentId, worker.id)], {
                                    from: threadRef.threadId,
                                  });
                                else if (choice === "main" || choice === "panel")
                                  onOpenThread(worker.id, choice);
                              },
                              () => undefined,
                            );
                        }}
                        className={cn(
                          "flex cursor-pointer items-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          THREAD_DETAILS_PANEL_ROW_CLASS,
                          "h-auto items-start py-1.5",
                        )}
                      >
                        <Icon aria-hidden className={cn("size-4 shrink-0", className)} />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span
                            dir={textDirection(worker.title)}
                            className={cn(
                              "truncate",
                              over ? "text-muted-foreground" : "font-medium text-foreground/90",
                            )}
                          >
                            {worker.title}
                          </span>
                          {(!sharedModel || state !== null || link !== null) && (
                            <span
                              className={cn(
                                "flex h-4 min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums",
                                link !== null && "pe-16",
                              )}
                            >
                              {!sharedModel && <ModelName model={model} />}
                              {!sharedModel && state !== null && <span aria-hidden>·</span>}
                              {state !== null && <span className="shrink-0">{state}</span>}
                            </span>
                          )}
                          {detail && (
                            <span
                              dir={textDirection(detail)}
                              className="line-clamp-2 text-xs font-normal whitespace-normal text-muted-foreground"
                            >
                              {detail}
                            </span>
                          )}
                        </span>
                      </button>
                      {link && (
                        <RowPullRequest link={link} captainRef={threadRef} workerId={worker.id} />
                      )}
                    </li>
                  );
                })}
                {shown.length < rows.length && (
                  <li className="px-1">
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => setFull((current) => new Set(current).add(section))}
                    >
                      Show {rows.length - shown.length} more
                    </Button>
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}
