import {
  captainOfMenu,
  captainCounts,
  captainCountsText,
} from "@t3tools/client-runtime/state/captain";
import {
  useMoveToCaptain,
  captainMenuItem,
  readCaptainsFor,
  threadRefsOf,
} from "../hooks/useMoveToCaptain";
import { isListedThreadLineage } from "@t3tools/contracts";
import { useJiraEnabled } from "../state/jira";
import { SidebarIssueBadge } from "./jira/SidebarIssues";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { OlderSettledScope } from "@t3tools/client-runtime/state/threads";
import {
  resolveScopedNewThreadProjectRef,
  useSidebarProjectScope,
} from "../hooks/useSidebarProjectScope";
import {
  useOlderSettledShelf,
  useOlderSettledShelfGrowth,
  projectRemoval,
} from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { findForMessageMatch, requestThreadFindQuery } from "./chat/threadFindActionBus";
import {
  searchHighlightIndex,
  searchSidebarThreads,
  type SidebarSearchResult,
} from "./sidebar/threadSearch";
import { HighlightedSearchText, SearchMatchHintLine, ThreadContentMatch } from "./SearchResultText";
import { useLocation } from "@tanstack/react-router";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { isAppModalPage } from "./sidebar/mainAppLocation";
import { sidebarOrder, type OrderedSection } from "./Sidebar.order";
import { groupShelf, type ShelfItem } from "./Sidebar.groups";
import { SidebarCardRows, visibleCardLines } from "./SidebarCardRows";
import type { SidebarRowLayout } from "@t3tools/contracts";
import { SidebarThreadGroup, useSidebarGroups } from "./SidebarThreadGroups";
import { useSidebarReorder } from "../hooks/useSidebarReorder";
import { THREAD_CONTEXT_DRAG_TYPE } from "./chat/threadContextDrag";
import { useUnlinkPullRequest } from "../hooks/useUnlinkPullRequest";
import { requestCustomSnooze, type SnoozeChoice } from "./CustomSnoozeDialog";
import { useThreadPullRequest } from "../hooks/useThreadPullRequest";
import { autoAnimate } from "@formkit/auto-animate";
import { useAtomValue } from "@effect/atom-react";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import { type EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  scopeProjectRef,
  scopeThreadRef,
  parseScopedThreadKey,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, SidebarProjectGroupingMode } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  ListFilterIcon,
  EllipsisIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  ShieldQuestionIcon,
  SplitIcon,
  SquarePenIcon,
  TerminalIcon,
  Trash2Icon,
  ShipWheelIcon,
  BotIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  shouldShowThreadJumpHintsForModifiers,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { useShortcutModifierState } from "../shortcutModifierState";
import { JumpHintBadge } from "./JumpHintBadge";
import { isTerminalFocused } from "../lib/terminalFocus";
import { revealThreadTerminal } from "../lib/revealThreadTerminal";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { isMacPlatform } from "~/lib/utils";
import { useOpenPrLink } from "../lib/openPullRequestLink";
import { readLocalApi } from "../localApi";
import {
  deriveProjectGroupingOverrideKey,
  getProjectOrderKey,
  selectProjectGroupingSettings,
} from "../logicalProject";
import {
  PROJECT_GROUPING_MODE_LABELS,
  buildSidebarProjectSnapshots,
  type SidebarProjectGroupMember,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { legacyProjectCwdPreferenceKey, useUiStateStore } from "../uiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import {
  readThreadActionState,
  resolveSnoozeChoice,
  useThreadActionMenu,
} from "../hooks/useThreadActionMenu";
import { useStableCallback } from "../hooks/useStableCallback";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { openCommandPalette } from "../commandPaletteBus";
import { startNewThreadFromContext } from "../lib/chatThreadActions";
import {
  useClientSettings,
  useEnvironmentSettings,
  useUpdateClientSettings,
} from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useNowMinute } from "../hooks/useNowMinute";
import { useNowSecond } from "../hooks/useNowSecond";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { readThreadShell, useProjects } from "../state/entities";
import { environmentSession } from "../state/session";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "../state/server";
import { vcsEnvironment } from "../state/vcs";
import { environmentThreadShells } from "../state/threads";
import { useThreadIntentPrefetch } from "./sidebar/useThreadIntentPrefetch";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { buildThreadRouteParams, resolveActiveThreadRouteRef } from "../threadRoutes";
import { formatRelativeTimeLabel, parseTimestampDate } from "../timestampFormat";
import type { SidebarThreadSummary } from "../types";
import { formatWorktreePathForDisplay } from "../worktreeCleanup";
import { cn } from "~/lib/utils";
import {
  bulkThreadActionTargets,
  snoozeChildren,
  type ThreadActionState,
} from "./threadActionMenu.logic";
import { registerSidebarControls } from "./threadMenuControls";
import {
  buildBulkTitleRegenerationContextMenuItem,
  createInboxReturnTracker,
  formatWorkingDurationLabel,
  firstValidTimestampMs,
  hasUnseenCompletion,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  resolveAdjacentThreadId,
  resolveFirstSidebarShelf,
  resolveSettledTimestamp,
  resolveSidebarV2Status,
  resolveCaptainSidebarStatus,
  resolveWorkingStartedAt,
  shouldNavigateAfterProjectRemoval,
  sortLogicalProjectsForSidebar,
  sortSettledThreadsForSidebarV2,
  sortThreadsForSidebarV2,
} from "./Sidebar.logic";
import { resolveLocalCheckoutBranchMismatch } from "./BranchToolbar.logic";
import {
  prStatusIndicator,
  settledPrHoverColorClass,
  terminalStatusFromRunningIds,
  ThreadWorktreeIndicator,
  type TerminalStatusIndicator,
} from "./ThreadStatusIndicators";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeDescription,
  isIndefiniteSnooze,
  snoozeWakeLabel,
} from "./Sidebar.snooze";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadDraftIndicator } from "./ThreadDraftIndicator";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { getTriggerDisplayModelLabel } from "./chat/providerIconUtils";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../providerInstances";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "../state/server";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import {
  Menu,
  MenuPopup,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { SidebarContent, SidebarGroup, SidebarMenuButton, useSidebar } from "./ui/sidebar";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { SidebarSectionHeader } from "./sidebar/SidebarSectionHeader";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import { useComposerDraftStore } from "../composerDraftStore";
import { useLocalStorage } from "../hooks/useLocalStorage";
import * as Schema from "effect/Schema";

// Settled-tail paging: recent history is the common lookup; the deep tail
// stays behind an explicit Show more.
const SETTLED_TAIL_INITIAL_COUNT = 10;
const SETTLED_TAIL_PAGE_COUNT = 25;
// Section collapse state survives reloads; every section starts collapsed.
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";
const SIDEBAR_HEADER_ICON_BUTTON_CLASS =
  "relative size-7 shrink-0 focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar";

// Widens a header icon button's hit area on touch screens.
function SidebarHeaderTouchTarget() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute left-1/2 top-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
    />
  );
}

function compactSidebarTimeLabel(label: string): string {
  if (label === "just now") return "now";
  return label.endsWith(" ago") ? label.slice(0, -4) : label;
}

// Subscribe in the label so minute ticks do not re-render the whole row.
function RelativeTimeLabel(props: { timestamp: string | null }) {
  const nowMinute = useNowMinute();
  return props.timestamp === null
    ? null
    : compactSidebarTimeLabel(
        formatRelativeTimeLabel(props.timestamp, Date.parse(`${nowMinute}:00.000Z`)),
      );
}

function threadTimeTimestamp(thread: SidebarThreadSummary): string {
  return thread.latestUserMessageAt ?? thread.updatedAt;
}

function WorkingDuration(props: { startedAt: string | null }) {
  const startedMs = props.startedAt !== null ? Date.parse(props.startedAt) : Number.NaN;
  if (Number.isNaN(startedMs)) return null;
  return <WorkingDurationLabel startedMs={startedMs} />;
}

// Self-ticking so only this span re-renders each second, not the whole row;
// the shared tick lands every working row's update in the same frame.
function WorkingDurationLabel(props: { startedMs: number }) {
  const nowMs = useNowSecond();
  return (
    <span className="tabular-nums">{formatWorkingDurationLabel(nowMs - props.startedMs)}</span>
  );
}

const TOP_STATUS_ICONS = {
  working: CircleDashedIcon,
  waiting: CircleDotDashedIcon,
  input: MessageCircleQuestionIcon,
  approval: ShieldQuestionIcon,
  failed: CircleAlertIcon,
  done: CircleCheckIcon,
  woke: AlarmClockIcon,
} as const;

function TopStatusIcon(props: { icon: keyof typeof TOP_STATUS_ICONS }) {
  const Icon = TOP_STATUS_ICONS[props.icon];
  return <Icon aria-hidden className="size-4 shrink-0" />;
}

function terminalProcessLabel(count: number): string {
  return `${count} terminal ${count === 1 ? "process" : "processes"} running`;
}

function SidebarV2ThreadTooltip({
  thread,
  isScratch,
  projectTitle,
  projectCwd,
  environmentLabel,
  driverKind,
  modelInstanceId,
  modelLabel,
  branchMismatch,
  terminalStatus,
  terminalProcessCount,
}: {
  thread: SidebarThreadSummary;
  isScratch: boolean;
  projectTitle: string | null;
  projectCwd: string | null;
  environmentLabel: string | null;
  driverKind: ProviderInstanceEntry["driverKind"] | null;
  modelInstanceId: string;
  modelLabel: string;
  branchMismatch: {
    threadBranch: string;
    currentBranch: string;
  } | null;
  terminalStatus: TerminalStatusIndicator | null;
  terminalProcessCount: number;
}) {
  return (
    <TooltipPopup
      side="right"
      align="start"
      sideOffset={4}
      variant="glass"
      className="max-w-80 text-left whitespace-normal [&_[data-slot=tooltip-viewport]]:p-0"
    >
      <div className="flex min-w-0 max-w-80 flex-col gap-2 p-[var(--floating-content-inset)]">
        <div className="min-w-0 truncate text-xs leading-none font-medium text-foreground">
          {thread.title}
        </div>
        <div className="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">
          {projectTitle ? (
            <div className="flex min-w-0 items-center gap-2">
              <ProjectFavicon
                environmentId={thread.environmentId}
                cwd={projectCwd ?? ""}
                className="size-3 shrink-0 stroke-muted-foreground"
              />
              <div className="min-w-0 truncate text-foreground/75">{projectTitle}</div>
            </div>
          ) : null}
          {environmentLabel ? (
            <div className="flex min-w-0 items-center gap-2">
              <ServerIcon className="size-3 shrink-0 stroke-muted-foreground" />
              <div className="min-w-0 truncate text-foreground/75">{environmentLabel}</div>
            </div>
          ) : null}
          {thread.branch ? (
            <div className="flex min-w-0 items-center gap-2">
              <GitBranchIcon className="size-3 shrink-0 stroke-muted-foreground" />
              <div className="min-w-0 truncate text-foreground/75">{thread.branch}</div>
            </div>
          ) : null}
          {!isScratch && thread.worktreePath?.trim() ? (
            <div className="flex min-w-0 items-center gap-2">
              <SplitIcon
                aria-hidden
                className="size-3 shrink-0 rotate-90 stroke-muted-foreground"
              />
              <div className="min-w-0 truncate text-foreground/75">
                {formatWorktreePathForDisplay(thread.worktreePath)}
              </div>
            </div>
          ) : null}
          {branchMismatch ? (
            <div className="flex min-w-0 items-start gap-2 text-warning">
              <CircleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0 stroke-current" />
              <div className="min-w-0 flex-1 wrap-break-word leading-5">
                You're currently checked out on another branch.
              </div>
            </div>
          ) : null}
          {driverKind ? (
            <div className="flex min-w-0 items-center gap-2">
              <ProviderInstanceIcon
                driverKind={driverKind}
                displayName={thread.runtime?.providerName ?? modelInstanceId}
                iconClassName="size-3 shrink-0 grayscale opacity-60"
              />
              <div className="min-w-0 truncate text-foreground/75">{modelLabel}</div>
            </div>
          ) : null}
          {terminalStatus ? (
            <div className="flex min-w-0 items-center gap-2">
              <TerminalIcon
                aria-hidden
                className={cn("size-3 shrink-0", terminalStatus.colorClass)}
              />
              <div className="min-w-0 truncate text-foreground/75">
                {terminalProcessLabel(terminalProcessCount)}
              </div>
            </div>
          ) : null}
          {thread.runtime?.lastError ? (
            <div className="flex min-w-0 items-center gap-2 text-red-600 dark:text-red-400">
              <CircleAlertIcon className="size-3 shrink-0 stroke-current" />
              <div className="min-w-0 truncate">Error occurred</div>
            </div>
          ) : null}
        </div>
      </div>
    </TooltipPopup>
  );
}

/**
 * Hover entry point for snooze: a clock button opening the preset menu.
 * Controlled by the row (which also uses the open state to pin its hover
 * actions while the menu is up).
 */
function SnoozePopoverButton(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: SnoozeChoice) => void;
  timestampFormat: TimestampFormat;
}) {
  const { open, onOpenChange, onSnooze, timestampFormat } = props;
  // Presets resolve at open time so "In 1 hour" is relative to the click,
  // not to when the row mounted.
  const presets = useMemo(
    () => (open ? resolveSnoozePresets(new Date(), timestampFormat) : []),
    [open, timestampFormat],
  );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label="Snooze thread"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
          />
        }
      >
        <ClockIcon className="size-3" />
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" className="w-56" viewportClassName="p-1">
        {presets.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenChange(false);
              const picked = pickSnoozePreset(presets, preset.id);
              if (picked) onSnooze(picked);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground/90 hover:bg-accent hover:text-foreground"
          >
            <span className="flex-1">{preset.label}</span>
            <span className="font-mono text-[10px] text-muted-foreground/60 tabular-nums">
              {preset.whenLabel}
            </span>
          </button>
        ))}
        <div className="my-1 border-t border-border/65" />
        <button
          type="button"
          className="flex w-full cursor-pointer items-center rounded-md px-2 py-1.5 text-left text-xs text-foreground/90 hover:bg-accent hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            onOpenChange(false);
            void requestCustomSnooze().then((choice) => {
              if (choice) onSnooze(choice);
            });
          }}
        >
          Custom…
        </button>
      </PopoverPopup>
    </Popover>
  );
}

const SidebarV2Row = memo(function SidebarV2Row(props: {
  rowLayout?: SidebarRowLayout | undefined;
  thread: SidebarThreadSummary;
  isScratch: boolean;
  variant: "card" | "slim";
  // Slim rows are either settled (action: un-settle) or merely quiet
  // (seen Ready threads — action: settle).
  variantAction: "settle" | "unsettle" | "unsnooze";
  // False on environments whose server predates thread.settle/unsettle:
  // the lifecycle affordances hide entirely rather than fail on click.
  settlementSupported: boolean;
  // Same contract for thread.snooze/unsnooze.
  snoozeSupported: boolean;
  // Renders the pin glyph. Pinned cards keep the full settle/snooze quick
  // actions: settling clears the pin server-side, and snoozing hides the
  // card until wake with the pin intact underneath. The glyph is also the
  // in-row pin state cue (the pinned block has no header), so it always
  // shows while pinned; it only becomes a clickable unpin quick-action once
  // the pinning capability is confirmed, and stays a passive marker while
  // the descriptor is not loaded. Pinning itself lives in the context menu.
  orderSection: OrderedSection | null;
  groupId?: string | undefined;
  pinningSupported: boolean;
  isPinned: boolean;
  // Compact wake countdown ("2h") for rows in the snoozed shelf.
  snoozeWakeLabelText: string | null;
  // When a snooze ended (timer or early wake); drives the Woke pill until
  // the user visits the thread.
  wokeAt: string | null;
  isActive: boolean;
  jumpLabel: string | null;
  currentEnvironmentId: string | null;
  environmentLabel: string | null;
  projectCwd: string | null;
  projectTitle: string | null;
  providerEntryByInstanceId: ReadonlyMap<string, ProviderInstanceEntry>;
  timestampFormat: TimestampFormat;
  onThreadClick: (event: ReactMouseEvent, threadRef: ScopedThreadRef) => void;
  onThreadActivate: (threadRef: ScopedThreadRef) => void;
  onStartRename: (threadRef: ScopedThreadRef, title: string) => void;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: (threadRef: ScopedThreadRef, title: string, originalTitle: string) => void;
  onCancelRename: () => void;
  isRenaming: boolean;
  renamingTitle: string;
  onContextMenu: (threadRef: ScopedThreadRef, position: { x: number; y: number }) => void;
  onSettle: (threadRef: ScopedThreadRef) => void;
  onUnsettle: (threadRef: ScopedThreadRef) => void;
  onSnooze: (threadRef: ScopedThreadRef, preset: SnoozeChoice) => void;
  onUnsnooze: (threadRef: ScopedThreadRef) => void;
  onUnpin: (threadRef: ScopedThreadRef) => void;
  onAcknowledgeWoke: (threadRef: ScopedThreadRef, visitedAt: string) => void;
}) {
  const {
    isRenaming,
    onCancelRename,
    onCommitRename,
    onContextMenu,
    onAcknowledgeWoke,
    onRenameTitleChange,
    onSettle,
    onSnooze,
    onStartRename,
    onThreadActivate,
    onThreadClick,
    onUnsettle,
    onUnsnooze,
    onUnpin,
    renamingTitle,
    thread,
    variant,
    variantAction,
  } = props;
  const threadRef = useMemo(
    () => scopeThreadRef(thread.environmentId, thread.id),
    [thread.environmentId, thread.id],
  );
  const threadKey = scopedThreadKey(threadRef);
  const isRegeneratingTitle = thread.titleRegeneration != null;
  const lastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const isSelected = useThreadSelectionStore((state) => state.selectedThreadKeys.has(threadKey));
  const openPrLink = useOpenPrLink();
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);
  const terminalProcessCount = runningTerminalIds.length;

  const gitCwd = thread.worktreePath ?? props.projectCwd;
  const gitStatus = useEnvironmentQuery(
    (thread.branch != null || thread.worktreePath !== null) && gitCwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd: gitCwd, includeRemote: false },
        })
      : null,
  );
  const providerSettings = useEnvironmentSettings(
    thread.environmentId,
    (settings) => settings.sourceControlProviders,
  );
  const pr = useThreadPullRequest({
    environmentId: thread.environmentId,
    projectCwd: props.projectCwd,
    association: thread.pullRequestAssociation,
    pullRequests: thread.pullRequests,
    pullRequestAutoLink: thread.pullRequestAutoLink,
    threadBranch: thread.branch,
    gitStatus: gitStatus.data,
    providerSettings,
  });
  const prState = pr?.state ?? null;

  // Same semantics as v1 (never-visited counts as read): flipping the beta
  // flag must not light up every historical thread as unread.
  const visitedThread = { ...thread, lastVisitedAt };
  const isUnread = hasUnseenCompletion(visitedThread);
  const resolvedStatus = resolveSidebarV2Status(visitedThread);
  const captainRef = thread.captain ? threadRef : null;
  const needsYou = useAtomValue(environmentThreadShells.childThreadInputsAtom(captainRef));
  const captainWorkers = useAtomValue(environmentThreadShells.captainWorkersAtom(captainRef));
  const { status, workingSince } = thread.captain
    ? resolveCaptainSidebarStatus(resolvedStatus, thread, captainWorkers, needsYou)
    : { status: resolvedStatus, workingSince: null };
  const counts = thread.captain ? captainCounts(thread, needsYou) : null;
  const countsLabel = counts && captainCountsText(counts);
  const captainLine = thread.captain?.status ?? countsLabel;
  const captainBadge =
    countsLabel && counts?.working && thread.captain?.status ? (
      <span
        role="img"
        aria-label={countsLabel}
        title={countsLabel}
        className="inline-flex shrink-0 items-center gap-1 text-secondary-label text-xs tabular-nums"
      >
        <BotIcon aria-hidden className="size-3.5 text-icon-muted" />
        {counts.working}
      </span>
    ) : null;
  const needsAttention = status === "approval" || status === "input" || status === "action";
  // A woken thread reappears at its original position (the sort is
  // deliberately static), so the pill has to carry the weight. Snoozing is
  // an explicit act, so the pill clears only when the user re-engages:
  // reading a completion-triggered wake, clicking the pill, sending a
  // message, settling, archiving — or finishing the work outright (merged
  // or closed PR). Timer wakes survive a mere visit. An unparseable visit
  // timestamp counts as never-visited — corrupt local data must not eat
  // the wake signal.
  const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
  const wokeAtDate = props.wokeAt === null ? null : parseTimestampDate(props.wokeAt);
  const isWoke =
    wokeAtDate !== null &&
    (lastVisitedDate === null || lastVisitedDate < wokeAtDate) &&
    prState !== "merged" &&
    prState !== "closed";
  // Background work recedes; approvals and questions keep their prominence.
  const isBackgroundWorking = status === "working" || status === "waiting";
  const shouldRecede =
    (!thread.captain || variant === "slim") &&
    (status === "ready" || isBackgroundWorking) &&
    !isUnread &&
    !isWoke &&
    !props.isActive &&
    !isSelected;
  // Every state carries an icon and a theme status color, so a thread reads
  // the same way at a glance whether or not its label fits.
  const topStatus =
    status === "working"
      ? {
          // A native /goal keeps the agent going across turns until it is met.
          label: thread.goal?.status === "active" ? "Goal" : "Working",
          icon: "working" as const,
          // No shimmer: a label that animates forever is noise in a sidebar
          // full of them (and repaints every vsync on high-refresh displays).
          className: "text-info-foreground",
        }
      : status === "waiting"
        ? {
            // Waiting on work the agent will resume from is calm background
            // presence, not active progress.
            label: "Waiting",
            icon: "waiting" as const,
            className: "text-muted-foreground",
          }
        : status === "approval"
          ? {
              label: "Approval",
              icon: "approval" as const,
              className: "text-warning-foreground",
            }
          : status === "input" || status === "action"
            ? {
                label: status === "input" ? "Input" : "Needs you",
                icon: "input" as const,
                className: "text-indigo-600 dark:text-indigo-300",
              }
            : status === "failed"
              ? {
                  label: "Failed",
                  icon: "failed" as const,
                  className: "text-error-foreground",
                }
              : isWoke
                ? {
                    label: "Woke",
                    icon: "woke" as const,
                    className: "text-warning-foreground",
                  }
                : isUnread
                  ? {
                      label: "Done",
                      icon: "done" as const,
                      className: "text-success-foreground",
                    }
                  : null;
  const isWokeStatus = topStatus?.icon === "woke";

  const branchMismatch = resolveLocalCheckoutBranchMismatch({
    effectiveEnvMode: thread.worktreePath === null ? "local" : "worktree",
    activeWorktreePath: thread.worktreePath,
    activeThreadBranch: thread.branch,
    currentGitBranch: gitStatus.data?.refName ?? null,
  });
  const prStatus = prStatusIndicator(pr, gitStatus.data?.sourceControlProvider);
  const settledPrHoverClass = pr ? settledPrHoverColorClass(pr.state) : undefined;
  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const driverKind = providerEntry?.driverKind ?? null;
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelLabel(selectedModel)
    : thread.modelSelection.model;

  const isRemote =
    props.currentEnvironmentId !== null && thread.environmentId !== props.currentEnvironmentId;

  const detailsTooltip = (
    <SidebarV2ThreadTooltip
      thread={thread}
      isScratch={props.isScratch}
      projectTitle={props.projectTitle}
      projectCwd={props.projectCwd}
      environmentLabel={props.environmentLabel}
      driverKind={driverKind}
      modelInstanceId={modelInstanceId}
      modelLabel={modelLabel}
      branchMismatch={branchMismatch}
      terminalStatus={terminalStatus}
      terminalProcessCount={terminalProcessCount}
    />
  );

  const intentPrefetch = useThreadIntentPrefetch(threadRef);
  const handleClick = useCallback(
    (event: ReactMouseEvent) => {
      onThreadClick(event, threadRef);
    },
    [onThreadClick, threadRef],
  );
  const handleAcknowledgeWokeClick = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (props.wokeAt === null) return;
      onAcknowledgeWoke(threadRef, props.wokeAt);
    },
    [onAcknowledgeWoke, props.wokeAt, threadRef],
  );
  const handleThreadDragStart = (event: React.DragEvent<HTMLDivElement>) => {
    if (
      isRenaming ||
      (event.target instanceof Element && event.target.closest("button, input, a"))
    ) {
      event.preventDefault();
      return;
    }
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(threadKey) ? [...selected] : [threadKey];
    const refs = keys.flatMap((key) => {
      const ref = parseScopedThreadKey(key);
      return ref ? [ref] : [];
    });
    event.dataTransfer.setData(THREAD_CONTEXT_DRAG_TYPE, JSON.stringify(refs));
    event.dataTransfer.effectAllowed =
      props.orderSection && refs.length === 1 ? "copyMove" : "copy";
  };

  const handleContextMenu = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      onContextMenu(threadRef, { x: event.clientX, y: event.clientY });
    },
    [onContextMenu, threadRef],
  );
  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onThreadActivate(threadRef);
    },
    [onThreadActivate, threadRef],
  );
  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent) => {
      if (isRenaming || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      if ((event.target as HTMLElement).closest("button, a, input")) return;
      event.preventDefault();
      onStartRename(threadRef, thread.title);
    },
    [isRenaming, onStartRename, thread.title, threadRef],
  );
  const renameCommittedRef = useRef(false);
  useEffect(() => {
    if (isRenaming) renameCommittedRef.current = false;
  }, [isRenaming]);
  const handleRenameKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        renameCommittedRef.current = true;
        onCommitRename(threadRef, renamingTitle, thread.title);
      } else if (event.key === "Escape") {
        event.preventDefault();
        renameCommittedRef.current = true;
        onCancelRename();
      }
    },
    [onCancelRename, onCommitRename, renamingTitle, thread.title, threadRef],
  );
  const handleRenameBlur = useCallback(() => {
    if (!renameCommittedRef.current) {
      onCommitRename(threadRef, renamingTitle, thread.title);
    }
  }, [onCommitRename, renamingTitle, thread.title, threadRef]);
  const handleSettleClick = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      onSettle(threadRef);
    },
    [onSettle, threadRef],
  );
  const handleUnsettleClick = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      onUnsettle(threadRef);
    },
    [onUnsettle, threadRef],
  );
  const handleUnsnoozeClick = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      onUnsnooze(threadRef);
    },
    [onUnsnooze, threadRef],
  );
  const handleUnpinClick = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      onUnpin(threadRef);
    },
    [onUnpin, threadRef],
  );
  const handleSnoozePreset = useCallback(
    (preset: SnoozeChoice) => {
      onSnooze(threadRef, preset);
    },
    [onSnooze, threadRef],
  );
  // While the snooze popover is open the pointer leaves the row, which
  // would fade the hover actions out from under the open menu; pin them.
  const [snoozeMenuOpenRaw, setSnoozeMenuOpen] = useState(false);
  // Snooze is offered only where it can succeed: capability-gated and never
  // on blocked-on-you work or queued turns (the server rejects both).
  const showSnoozeButton =
    props.snoozeSupported && canSnooze(thread, { now: new Date().toISOString() });
  // If the thread becomes blocked while the popover is open, the button
  // unmounts without firing onOpenChange(false). Deriving the flag keeps a
  // stale true from permanently hiding the status label / pinning the
  // hover actions, and the effect clears the raw state so the popover
  // doesn't resurrect if the button later remounts.
  const snoozeMenuOpen = snoozeMenuOpenRaw && showSnoozeButton;
  useEffect(() => {
    if (!showSnoozeButton) setSnoozeMenuOpen(false);
  }, [showSnoozeButton]);
  const unlinkPr = useUnlinkPullRequest(threadRef);
  const handlePrClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (pr?.url) openPrLink(event, pr.url);
    },
    [openPrLink, pr],
  );

  const isCaptainCard = !!thread.captain && variant === "card";
  const rowSurfaceClassName = cn(
    "group/v2-row relative w-full cursor-pointer overflow-hidden rounded-md text-left outline-none select-none",
    props.isActive
      ? "bg-sidebar-row-active text-sidebar-foreground"
      : isSelected
        ? "bg-sidebar-row-selected text-sidebar-foreground"
        : shouldRecede
          ? "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          : "bg-transparent text-sidebar-foreground hover:bg-sidebar-row-hover",
    isCaptainCard &&
      "rounded-lg bg-sidebar bg-linear-to-b ring-1 ring-inset ring-sidebar-foreground/10 hover:bg-sidebar",
    // Opaque, or the cards under it show through: row colors are translucent, so they tint this one.
    isCaptainCard &&
      (props.isActive || isSelected
        ? "from-sidebar-row-active to-sidebar-row-active"
        : "from-sidebar-row-hover/70 to-sidebar-row-hover/70 hover:from-sidebar-row-hover hover:to-sidebar-row-hover"),
    status === "working" &&
      shouldRecede &&
      "opacity-70 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none",
  );

  const jiraEnabled = useJiraEnabled(thread.environmentId);
  const issueLinks = jiraEnabled ? thread.issues?.filter((i) => i.tracker === "jira") : undefined;
  const issueBadge = issueLinks?.length ? (
    <SidebarIssueBadge
      links={issueLinks}
      threadRef={threadRef}
      activate={() => onThreadActivate(threadRef)}
    />
  ) : null;
  // Share tight rows with the issue key instead of giving the title zero width.
  const titleSize = variant === "slim" && issueBadge ? "flex-[1_1_4rem]" : "flex-1";
  const title = isRenaming ? (
    <input
      autoFocus
      value={renamingTitle}
      aria-label="Thread title"
      onChange={(event) => onRenameTitleChange(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleRenameKeyDown}
      onBlur={handleRenameBlur}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className={cn(
        "min-w-0 rounded-sm border border-input bg-card px-1 text-sm font-medium text-card-foreground outline-none focus:border-foreground",
        titleSize,
      )}
    />
  ) : (
    <span
      className={cn(
        "min-w-0 text-sm transition-opacity motion-reduce:transition-none",
        titleSize,
        shouldRecede ? "font-normal" : "font-medium",
        variant === "card"
          ? cn(
              props.rowLayout &&
                visibleCardLines.some((line) => props.rowLayout?.[line]?.includes("title:wrap"))
                ? "line-clamp-2 break-words"
                : "truncate",
              isUnread || isWoke || needsAttention
                ? "text-foreground"
                : shouldRecede
                  ? "text-secondary-label redesign:text-foreground/75 redesign:group-hover/v2-row:text-foreground redesign:group-focus-visible/v2-row:text-foreground"
                  : status === "failed"
                    ? "text-foreground/95"
                    : "text-foreground/90",
            )
          : cn(
              "truncate group-hover/v2-row:text-foreground",
              props.isActive || isWoke || needsAttention
                ? "text-foreground"
                : isUnread
                  ? "text-muted-foreground"
                  : "text-secondary-label/70 redesign:text-foreground/75 redesign:group-hover/v2-row:text-foreground redesign:group-focus-visible/v2-row:text-foreground",
            ),
        isRegeneratingTitle && "opacity-[0.55]",
      )}
    >
      {thread.captain ? (
        <ShipWheelIcon
          aria-label="Captain"
          className="mr-1 inline-block size-3.5 -translate-y-px text-primary"
        />
      ) : null}
      {thread.title}
    </span>
  );

  const prBadge =
    prStatus && pr ? (
      <button
        type="button"
        onClick={handlePrClick}
        onContextMenu={unlinkPr}
        className={cn(
          // Sidebar chrome follows the interface font; tabular digits keep the
          // number from reflowing as PR states stream in.
          "shrink-0 text-xs tabular-nums hover:underline redesign:text-secondary-label",
          variant === "slim" && variantAction === "unsettle"
            ? props.isActive
              ? "text-secondary-label"
              : cn("text-secondary-label transition-colors", settledPrHoverClass)
            : prStatus.colorClass,
        )}
        aria-label={prStatus.tooltip}
      >
        #{pr.number}
      </button>
    ) : null;
  const terminalStatusIcon = terminalStatus ? (
    <button
      type="button"
      aria-label={`${terminalProcessLabel(terminalProcessCount)}. Open terminal`}
      data-testid={`sidebar-v2-terminal-status-${thread.id}`}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        terminalStatus.colorClass,
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        revealThreadTerminal(threadRef, runningTerminalIds[0]!);
        onThreadActivate(threadRef);
      }}
    >
      <TerminalIcon className={cn("size-3.5", terminalStatus.pulse && "animate-status-pulse")} />
    </button>
  ) : null;

  if (variant === "slim") {
    return (
      <li
        data-thread-item
        className={cn(
          "list-none [content-visibility:auto] [contain-intrinsic-size:auto_34px]",
          props.groupId && "ml-3 border-l border-sidebar-border pl-1",
        )}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                role="button"
                tabIndex={0}
                draggable={!isRenaming}
                onDragStart={handleThreadDragStart}
                data-testid="sidebar-v2-row-slim"
                aria-busy={isRegeneratingTitle || undefined}
                className={cn(
                  rowSurfaceClassName,
                  "flex h-9 items-center px-2.5",
                  issueBadge ? "gap-1.5" : "gap-2.5",
                  issueBadge && prBadge && "@container/linked-row",
                )}
                onClick={handleClick}
                onPointerEnter={intentPrefetch.onPointerEnter}
                onPointerLeave={intentPrefetch.onPointerLeave}
                onPointerDown={intentPrefetch.onPointerDown}
                onDoubleClick={handleDoubleClick}
                onKeyDown={handleKeyDown}
                onContextMenu={handleContextMenu}
              />
            }
          >
            {/* Settled history recedes: dimmed favicon at rest, restored on
              hover so the tail stays scannable when you're hunting. */}
            <span
              className={cn(
                "shrink-0 transition-opacity",
                !props.isActive &&
                  "opacity-40 grayscale group-hover/v2-row:opacity-100 group-hover/v2-row:grayscale-0 redesign:opacity-100 redesign:grayscale-0",
              )}
            >
              <ProjectFavicon
                environmentId={thread.environmentId}
                cwd={props.projectCwd ?? ""}
                className="size-4"
                fallbackIcon={MessageSquareIcon}
              />
            </span>
            {title}
            <ThreadDraftIndicator threadRef={threadRef} isActive={props.isActive} />
            {/* Settled rows stay quiet about worktrees unless cleanup had to
              keep one: that's the only state that needs the user. */}
            {thread.worktreeCleanup?.state === "retained" ? (
              <ThreadWorktreeIndicator thread={thread} isScratch={props.isScratch} />
            ) : null}
            {terminalStatusIcon}
            {isRegeneratingTitle ? (
              <span role="status" className="sr-only">
                Regenerating title
              </span>
            ) : null}
            {/* The PR badge stays outside the hover-fading slot: it must
              remain visible AND clickable while the row is hovered. Only
              the time/jump label yields to the settle affordance. */}
            {issueBadge}
            {prBadge}
            <span
              className={cn(
                "relative ml-auto flex h-6 shrink-0 items-center justify-end",
                issueBadge ? "min-w-6" : "min-w-8",
              )}
            >
              <span
                className={cn(
                  "inline-flex justify-end tabular-nums text-secondary-label transition-opacity",
                  !isWoke && "group-hover/v2-row:opacity-0",
                )}
              >
                {variantAction === "unsnooze" && props.snoozeWakeLabelText !== null ? (
                  // Snoozed rows show when they come BACK, not when they were
                  // last touched — the return ticket is the row's whole story.
                  <span className="inline-flex items-center gap-1 text-xs text-blue-600 tabular-nums dark:text-blue-400">
                    <AlarmClockIcon aria-hidden className="hidden size-3 redesign:block" />
                    {props.snoozeWakeLabelText}
                  </span>
                ) : isWoke ? (
                  // A wake can land straight in the settled tail (e.g. PR
                  // merged while snoozed); the signal must survive the trip.
                  <button
                    type="button"
                    aria-label="Dismiss Woke notification"
                    title="Dismiss Woke notification"
                    onClick={handleAcknowledgeWokeClick}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-xs font-medium text-amber-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-300"
                  >
                    <AlarmClockIcon aria-hidden className="size-3" />
                    <span role="status">Woke</span>
                  </button>
                ) : (
                  <span className="text-xs">
                    <RelativeTimeLabel
                      timestamp={
                        variantAction === "unsettle"
                          ? resolveSettledTimestamp(thread)
                          : threadTimeTimestamp(thread)
                      }
                    />
                  </span>
                )}
              </span>
              {variantAction === "unsnooze" ? (
                !props.snoozeSupported ? null : (
                  <button
                    type="button"
                    aria-label="Wake thread now"
                    onClick={handleUnsnoozeClick}
                    className={cn(
                      "pointer-events-none absolute inset-y-0 right-0 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-2 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/v2-row:pointer-events-auto group-hover/v2-row:opacity-100",
                      isWoke && "group-hover/v2-row:static",
                    )}
                  >
                    <AlarmClockOffIcon className="size-3" />
                  </button>
                )
              ) : !props.settlementSupported ? null : variantAction === "unsettle" ? (
                <button
                  type="button"
                  aria-label="Un-settle thread"
                  onClick={handleUnsettleClick}
                  className={cn(
                    "pointer-events-none absolute inset-y-0 right-0 -mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/v2-row:pointer-events-auto group-hover/v2-row:opacity-100",
                    isWoke && "group-hover/v2-row:static",
                  )}
                >
                  <Undo2Icon className="mb-px size-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="Settle thread"
                  onClick={handleSettleClick}
                  className={cn(
                    "pointer-events-none absolute inset-y-0 right-0 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-2 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/v2-row:pointer-events-auto group-hover/v2-row:opacity-100",
                    isWoke && "group-hover/v2-row:static",
                  )}
                >
                  <CheckIcon className="size-3" />
                </button>
              )}
            </span>
            {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}
          </TooltipTrigger>
          {detailsTooltip}
        </Tooltip>
      </li>
    );
  }

  const diff = latestRunDiff(thread);
  const draftIndicator = <ThreadDraftIndicator threadRef={threadRef} isActive={props.isActive} />;
  const projectIcon = (
    <ProjectFavicon
      environmentId={thread.environmentId}
      cwd={props.projectCwd ?? ""}
      className="size-4 shrink-0"
    />
  );
  const projectName = props.projectTitle ? (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-secondary-label text-xs redesign:text-muted-foreground/60",
        shouldRecede ? "font-normal" : "font-medium redesign:font-normal",
      )}
    >
      {props.projectTitle}
    </span>
  ) : (
    <span className="flex-1" />
  );
  const pinButton = props.isPinned ? (
    props.pinningSupported ? (
      <button
        type="button"
        aria-label="Unpin thread"
        title="Unpin thread"
        onClick={handleUnpinClick}
        className="inline-flex cursor-pointer items-center rounded-sm text-muted-foreground/65 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <PinIcon aria-hidden className="size-3 shrink-0" />
      </button>
    ) : (
      <PinIcon
        aria-label="Pinned"
        role="img"
        className="size-3 shrink-0 text-muted-foreground/65"
      />
    )
  ) : null;
  // Keep action targets and live statuses on top even if a custom layout
  // hides the time. The visible status owns the slot until hover or focus.
  const cardStatus = (
    <span className="group/v2-status-slot relative ml-auto flex h-5 min-w-8 shrink-0 items-stretch justify-end text-xs">
      {/* Read-only status labels yield to the hover actions. Woke is
                    itself an action, so it stays pointer-enabled and visible
                    while the other controls appear beside it. */}
      <span
        className={cn(
          isWokeStatus
            ? "pointer-events-auto"
            : "pointer-events-none group-has-[:focus-visible]/v2-status-slot:absolute group-has-[:focus-visible]/v2-status-slot:right-0 group-has-[:focus-visible]/v2-status-slot:opacity-0 group-hover/v2-row:absolute group-hover/v2-row:right-0 group-hover/v2-row:opacity-0",
          "self-center justify-self-end tabular-nums text-secondary-label transition-opacity",
          snoozeMenuOpen && "pointer-events-none absolute right-0 opacity-0",
        )}
      >
        {topStatus ? (
          isWokeStatus ? (
            <button
              type="button"
              aria-label="Dismiss Woke notification"
              title="Dismiss Woke notification"
              onClick={handleAcknowledgeWokeClick}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
                topStatus.className,
              )}
            >
              <AlarmClockIcon aria-hidden className="size-4 shrink-0" />
              <span role="status">{topStatus.label}</span>
            </button>
          ) : (
            <span className={cn("inline-flex items-center gap-1 font-medium", topStatus.className)}>
              <TopStatusIcon icon={topStatus.icon} />
              {/* The label alone is the live region: a role="status"
                            wrapper around the ticking duration would make
                            screen readers announce every second. */}
              <span role="status">{topStatus.label}</span>
              {status === "working" ? (
                <span aria-hidden>
                  <WorkingDuration startedAt={workingSince ?? resolveWorkingStartedAt(thread)} />
                </span>
              ) : status === "waiting" ? (
                <span aria-hidden>
                  <WorkingDuration startedAt={thread.latestRun?.completedAt ?? null} />
                </span>
              ) : null}
            </span>
          )
        ) : props.rowLayout ? null : (
          <RelativeTimeLabel timestamp={threadTimeTimestamp(thread)} />
        )}
      </span>
      {props.settlementSupported || showSnoozeButton ? (
        <span
          className={cn(
            // focus-visible, not focus-within: a mouse click leaves
            // the Settle button focused, and a plain focus-within
            // would keep the controls pinned over the status label
            // once the pointer moves away (e.g. after a failed
            // settle) instead of cross-fading back.
            "pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-hover/v2-row:pointer-events-auto group-hover/v2-row:static group-hover/v2-row:opacity-100",
            snoozeMenuOpen && "pointer-events-auto static opacity-100",
          )}
        >
          {showSnoozeButton ? (
            <SnoozePopoverButton
              open={snoozeMenuOpen}
              onOpenChange={setSnoozeMenuOpen}
              onSnooze={handleSnoozePreset}
              timestampFormat={props.timestampFormat}
            />
          ) : null}
          {props.settlementSupported ? (
            <button
              type="button"
              aria-label="Settle thread"
              onClick={handleSettleClick}
              className="-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <CheckIcon className="size-3.5" />
              Settle
            </button>
          ) : null}
        </span>
      ) : null}
    </span>
  );
  const branchLabel = captainLine ? (
    <span className="min-w-0 flex-1 truncate whitespace-nowrap" title={captainLine}>
      {captainLine}
    </span>
  ) : status === "working" && thread.planProgress ? (
    <span className="min-w-0 flex-1 truncate whitespace-nowrap">
      {thread.planProgress.step}
      {/* Completed count, matching the transcript chip's n/m. */}
      <span className="text-icon-muted tabular-nums">
        {" "}
        {thread.planProgress.completedSteps}/{thread.planProgress.totalSteps}
      </span>
    </span>
  ) : thread.branch ? (
    <span className="min-w-0 flex-1 truncate whitespace-nowrap">{thread.branch}</span>
  ) : (
    <span className="flex-1" />
  );
  const diffBadge = diff ? (
    <span className="shrink-0 font-mono">
      <span className="text-diff-addition-foreground">+{diff.insertions}</span>{" "}
      <span className="text-diff-deletion-foreground">−{diff.deletions}</span>
    </span>
  ) : null;
  const environmentIcon = isRemote ? (
    <span className="inline-flex shrink-0 items-center text-sidebar-muted-foreground/70">
      <ServerIcon aria-hidden className="size-3.5" />
    </span>
  ) : null;
  const providerIcon = driverKind ? (
    <span className="inline-flex shrink-0 items-center opacity-60">
      <ProviderInstanceIcon
        driverKind={driverKind}
        displayName={thread.runtime?.providerName ?? modelInstanceId}
        iconClassName="size-3.5"
      />
    </span>
  ) : null;
  // A Captain’s team status is part of the card even when a custom layout hides the branch.
  const layout = thread.captain ? undefined : props.rowLayout;
  const hasForm = (value: string) =>
    layout && visibleCardLines.some((line) => layout[line]?.includes(value));
  const subagents = thread.runningSubagentCount ?? 0;

  const metaLineEmpty =
    !thread.branch &&
    !thread.worktreePath &&
    !captainLine &&
    !thread.planProgress &&
    !prBadge &&
    !issueBadge &&
    !diff &&
    !isRemote &&
    !terminalStatusIcon;

  return (
    <li
      data-thread-item
      data-captain-key={thread.captain ? threadKey : undefined}
      data-order-group={props.groupId}
      data-order-key={props.orderSection ? threadKey : undefined}
      data-order-section={props.orderSection ?? undefined}
      className={cn(
        "data-[placement=captain]:rounded-xl data-[placement=captain]:ring-2 data-[placement=captain]:ring-primary",
        "data-[placement=before]:shadow-[inset_0_2px_var(--primary)] data-[placement=after]:shadow-[inset_0_-2px_var(--primary)]",
        props.groupId && "ml-3 border-l border-sidebar-border pl-1",
        "list-none py-0.5 [content-visibility:auto] [contain-intrinsic-size:auto_96px]",
        metaLineEmpty && "redesign:[contain-intrinsic-size:auto_58px]",
        isCaptainCard && "relative isolate pb-3 [contain-intrinsic-size:auto_106px]",
      )}
    >
      {isCaptainCard ? (
        // The threads it runs, tucked under its card: more is in here, and it opens from here.
        <>
          <span
            aria-hidden
            className="absolute inset-x-3.5 bottom-1 -z-1 h-4 rounded-b-lg border border-sidebar-foreground/10 bg-sidebar opacity-70"
          />
          <span
            aria-hidden
            className="absolute inset-x-1.5 bottom-2 -z-1 h-4 rounded-b-lg border border-sidebar-foreground/10 bg-sidebar"
          />
        </>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <div
              role="button"
              tabIndex={0}
              draggable={!isRenaming}
              onDragStart={handleThreadDragStart}
              aria-keyshortcuts={props.orderSection ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
              data-testid="sidebar-v2-row-card"
              aria-busy={isRegeneratingTitle || undefined}
              className={rowSurfaceClassName}
              onClick={handleClick}
              onPointerEnter={intentPrefetch.onPointerEnter}
              onPointerLeave={intentPrefetch.onPointerLeave}
              onPointerDown={intentPrefetch.onPointerDown}
              onDoubleClick={handleDoubleClick}
              onKeyDown={handleKeyDown}
              onContextMenu={handleContextMenu}
            />
          }
        >
          <div
            className={cn(
              "relative z-10 h-[4.875rem] px-[var(--sidebar-row-content-inset)] py-[var(--sidebar-content-inset)]",
              metaLineEmpty && "redesign:h-auto",
              layout && "h-auto",
            )}
          >
            {layout ? (
              <SidebarCardRows
                layout={layout}
                draft={draftIndicator}
                controls={
                  <>
                    {pinButton}
                    {cardStatus}
                  </>
                }
                items={{
                  title: (
                    <>
                      {title}
                      {isRegeneratingTitle ? (
                        <span role="status" className="sr-only">
                          Regenerating title
                        </span>
                      ) : null}
                    </>
                  ),
                  projectIcon,
                  projectName: props.projectTitle ? projectName : null,
                  time: topStatus ? null : (
                    <span className="shrink-0 text-secondary-label tabular-nums">
                      <RelativeTimeLabel timestamp={threadTimeTimestamp(thread)} />
                    </span>
                  ),
                  branch:
                    thread.branch || thread.worktreePath || thread.planProgress || captainLine ? (
                      !captainLine && hasForm("branch:compact") ? (
                        <GitBranchIcon
                          aria-label={thread.branch ?? "Worktree"}
                          className="size-3.5 shrink-0"
                        />
                      ) : (
                        <>
                          <ThreadWorktreeIndicator thread={thread} isScratch={props.isScratch} />
                          {branchLabel}
                        </>
                      )
                    ) : null,
                  environment: isRemote ? (
                    <>
                      {environmentIcon}
                      {hasForm("environment:compact") ? null : (
                        <span className="min-w-0 truncate">{props.environmentLabel}</span>
                      )}
                    </>
                  ) : null,
                  agents: providerIcon,
                  subagents: thread.captain ? (
                    captainBadge
                  ) : subagents ? (
                    <span className="shrink-0 tabular-nums">
                      {subagents} {subagents === 1 ? "agent" : "agents"}
                    </span>
                  ) : null,
                  terminals: terminalStatusIcon,
                  pullRequest: issueBadge ? (
                    <>
                      {issueBadge}
                      {prBadge}
                    </>
                  ) : (
                    prBadge
                  ),
                  diff: diffBadge,
                }}
              />
            ) : (
              <>
                {" "}
                <div className="flex h-5 min-w-0 items-center gap-1.5">
                  {draftIndicator}
                  {projectIcon}
                  {projectName}
                  {pinButton}
                  {cardStatus}
                </div>
                <div className="mt-1 flex min-w-0 items-center gap-1.5">
                  {title}
                  {metaLineEmpty && driverKind ? (
                    <span aria-hidden className="hidden shrink-0 opacity-60 redesign:inline-flex">
                      <ProviderInstanceIcon
                        driverKind={driverKind}
                        displayName={thread.runtime?.providerName ?? modelInstanceId}
                        iconClassName="size-3.5"
                      />
                    </span>
                  ) : null}
                  {isRegeneratingTitle ? (
                    <span role="status" className="sr-only">
                      Regenerating title
                    </span>
                  ) : null}
                </div>
                <div
                  className={cn(
                    "mt-0.5 flex min-w-0 items-center gap-1.5 text-secondary-label text-xs redesign:text-muted-foreground/60",
                    metaLineEmpty && "redesign:hidden",
                  )}
                >
                  <ThreadWorktreeIndicator thread={thread} isScratch={props.isScratch} />
                  {/* While working, the current plan step outranks the branch:
                  it's the one line that says what the thread is doing. */}
                  {branchLabel}
                  {captainBadge}
                  {terminalStatusIcon}
                  {issueBadge}
                  {prBadge}
                  {diffBadge}
                  <span
                    aria-hidden
                    className="pointer-events-none ml-auto inline-flex shrink-0 items-center gap-1"
                  >
                    {environmentIcon}
                    {providerIcon}
                  </span>
                </div>
              </>
            )}
          </div>
          {props.jumpLabel ? <JumpHintBadge label={props.jumpLabel} /> : null}
        </TooltipTrigger>
        {detailsTooltip}
      </Tooltip>
    </li>
  );
});

function latestRunDiff(
  thread: SidebarThreadSummary,
): { insertions: number; deletions: number } | null {
  // Shells don't carry checkpoint summaries; diff stats render only when the
  // shell projection grows them. Kept as a seam so the row layout is ready.
  void thread;
  return null;
}

const SidebarV2SearchResultRow = memo(function SidebarV2SearchResultRow(props: {
  result: SidebarSearchResult;
  query: string;
  isScratch: boolean;
  projectCwd: string | null;
  projectTitle: string | null;
  environmentLabel: string | null;
  providerEntryByInstanceId: ReadonlyMap<string, ProviderInstanceEntry>;
  isHighlighted: boolean;
  isRouteActive: boolean;
  resultId: string;
  onHighlight: (key: string) => void;
  onSelect: (result: SidebarSearchResult) => void;
  onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    options: { fromSearch: true },
  ) => void;
}) {
  const { thread, message, hint, titleRanges, key } = props.result;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const [showDetails, setShowDetails] = useState(false);
  // Same details tooltip as the regular rows: a search hit is still a thread,
  // and the hover card is how you disambiguate identically-titled results.
  const gitCwd = thread.worktreePath ?? props.projectCwd;
  const gitStatus = useEnvironmentQuery(
    showDetails && (thread.branch != null || thread.worktreePath !== null) && gitCwd !== null
      ? vcsEnvironment.status({
          environmentId: thread.environmentId,
          input: { cwd: gitCwd, includeRemote: false },
        })
      : null,
  );
  const branchMismatch = resolveLocalCheckoutBranchMismatch({
    effectiveEnvMode: thread.worktreePath === null ? "local" : "worktree",
    activeWorktreePath: thread.worktreePath,
    activeThreadBranch: thread.branch,
    currentGitBranch: gitStatus.data?.refName ?? null,
  });
  const modelInstanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const providerEntry = props.providerEntryByInstanceId.get(modelInstanceId) ?? null;
  const driverKind = providerEntry?.driverKind ?? null;
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelLabel(selectedModel)
    : thread.modelSelection.model;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const terminalStatus = terminalStatusFromRunningIds(runningTerminalIds);
  const intentPrefetch = useThreadIntentPrefetch(threadRef);
  return (
    <li role="presentation" className="list-none">
      <Tooltip onOpenChange={setShowDetails}>
        <TooltipTrigger
          render={
            <button
              id={props.resultId}
              type="button"
              role="option"
              // aria-activedescendant options: focus stays on the search input,
              // which owns all keyboard interaction for the listbox.
              tabIndex={-1}
              aria-selected={props.isHighlighted}
              aria-current={props.isRouteActive ? "page" : undefined}
              aria-label={[
                thread.title,
                props.projectTitle,
                props.environmentLabel,
                hint ? `${hint.label} ${hint.text}` : null,
                message
                  ? `${message.source === "user" ? "You" : "Agent"}: ${message.snippet}`
                  : null,
              ]
                .filter(Boolean)
                .join(", ")}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(THREAD_CONTEXT_DRAG_TYPE, JSON.stringify([threadRef]));
                event.dataTransfer.effectAllowed = "copy";
              }}
              onMouseDown={(event) => {
                // Keep the combobox focused when opening or dismissing a hit's menu.
                if (event.button === 2 || event.ctrlKey) event.preventDefault();
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                props.onHighlight(key);
                props.onContextMenu(
                  threadRef,
                  { x: event.clientX, y: event.clientY },
                  { fromSearch: true },
                );
              }}
              onMouseMove={() => props.onHighlight(key)}
              onClick={() => props.onSelect(props.result)}
              onPointerEnter={intentPrefetch.onPointerEnter}
              onPointerLeave={intentPrefetch.onPointerLeave}
              onPointerDown={intentPrefetch.onPointerDown}
              className={cn(
                "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm outline-none",
                props.isHighlighted
                  ? "bg-sidebar-row-active text-sidebar-foreground"
                  : props.isRouteActive
                    ? "bg-sidebar-row-hover text-sidebar-foreground"
                    : "text-sidebar-muted-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
              )}
            />
          }
        >
          <ProjectFavicon
            environmentId={thread.environmentId}
            cwd={props.projectCwd ?? ""}
            className="size-4 shrink-0"
            fallbackIcon={MessageSquareIcon}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="line-clamp-2 wrap-anywhere">
              <HighlightedSearchText text={thread.title} ranges={titleRanges} />
            </span>
            {message ? (
              <ThreadContentMatch
                multiline
                match={{ source: message.source, snippet: message.snippet, query: props.query }}
              />
            ) : hint ? (
              <SearchMatchHintLine hint={hint} />
            ) : null}
          </span>
          <ThreadDraftIndicator threadRef={threadRef} isActive={props.isRouteActive} />
          <ThreadWorktreeIndicator thread={thread} isScratch={props.isScratch} />
          <span className="shrink-0 text-xs text-muted-foreground/55 tabular-nums">
            <RelativeTimeLabel
              timestamp={message?.messageCreatedAt ?? threadTimeTimestamp(thread)}
            />
          </span>
        </TooltipTrigger>
        <SidebarV2ThreadTooltip
          thread={thread}
          isScratch={props.isScratch}
          projectTitle={props.projectTitle}
          projectCwd={props.projectCwd}
          environmentLabel={props.environmentLabel}
          driverKind={driverKind}
          modelInstanceId={modelInstanceId}
          modelLabel={modelLabel}
          branchMismatch={branchMismatch}
          terminalStatus={terminalStatus}
          terminalProcessCount={runningTerminalIds.length}
        />
      </Tooltip>
    </li>
  );
});

const inboxReturns = createInboxReturnTracker();

export default function SidebarV2() {
  const modalPage = useLocation({ select: (location) => isAppModalPage(location.pathname) });
  const projects = useProjects();
  const archivedProjects = useMemo(
    () => projects.filter((project) => project.archivedAt != null),
    [projects],
  );
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const [{ text: threadSearchQuery, now: searchNow }, setThreadSearch] = useState({
    text: "",
    now: 0,
  });
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const threads = useAtomValue(
    isSearchingThreads
      ? environmentThreadShells.threadShellsAtom
      : environmentThreadShells.quietThreadShellsAtom,
  );
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const workingShelfEnabled = useClientSettings((s) => s.sidebarWorkingShelfEnabled);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadUnpin = useClientSettings((s) => s.confirmThreadUnpin);
  const sidebarProjectSortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const { createThreadMenu, actions, updateThreadMetadata } = useThreadActionMenu();
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    confirmAndUnpinThread: unpinThread,
    unpinThread: unpinWithoutConfirmation,
    deleteThread,
  } = actions;
  const deleteProject = useAtomCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  const updateProject = useAtomCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const updateSettings = useUpdateClientSettings();
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onCopy: ({ path }) => {
      toastManager.add({
        type: "success",
        title: "Path copied",
        description: path,
      });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to copy path",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    },
  });
  const [projectActionsTarget, setProjectActionsTarget] = useState<SidebarProjectSnapshot | null>(
    null,
  );
  const [projectScopeMenuOpen, setProjectScopeMenuOpen] = useState(false);
  const newThreadContext = useHandleNewThread();
  const openAddProjectCommandPalette = useCallback(
    () => openCommandPalette({ open: "add-project" }),
    [],
  );
  const openNewProjectCommandPalette = useCallback(
    () => openCommandPalette({ open: "new-project" }),
    [],
  );
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const setSelectionAnchor = useThreadSelectionStore((s) => s.setAnchor);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const markThreadUnread = useUiStateStore((s) => s.markThreadUnread);
  const markThreadVisited = useUiStateStore((s) => s.markThreadVisited);
  const acknowledgeWoke = useCallback(
    (threadRef: ScopedThreadRef, visitedAt: string) => {
      markThreadVisited(scopedThreadKey(threadRef), visitedAt);
    },
    [markThreadVisited],
  );
  const routeTarget = useThreadRouteTarget();
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeThreadRef = useMemo(
    () => resolveActiveThreadRouteRef(routeTarget, routeDraftThread),
    [routeDraftThread, routeTarget],
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;
  const routeTargetRef = useRef(routeTarget);
  routeTargetRef.current = routeTarget;
  // Post-settle navigation validates against the CURRENT route, not the one
  // captured when the settle started: if the user navigated elsewhere while
  // the command was in flight, completing it must not yank them away.
  const routeThreadKeyRef = useRef(routeThreadKey);
  routeThreadKeyRef.current = routeThreadKey;

  const environmentLabelById = useMemo(
    () =>
      new Map(
        environments.map((environment) => [environment.environmentId, environment.label] as const),
      ),
    [environments],
  );
  const orderedProjects = useMemo(
    () =>
      orderItemsByPreferredIds({
        items: projects,
        preferredIds: projectOrder,
        getId: getProjectOrderKey,
        getPreferenceIds: (project) => [
          getProjectOrderKey(project),
          legacyProjectCwdPreferenceKey(project.workspaceRoot),
        ],
      }),
    [projectOrder, projects],
  );
  const unsortedProjectGroups = useMemo(
    () =>
      buildSidebarProjectSnapshots({
        projects: sidebarProjectSortOrder === "manual" ? orderedProjects : projects,
        settings: projectGroupingSettings,
        primaryEnvironmentId,
        resolveEnvironmentLabel: (environmentId) => environmentLabelById.get(environmentId) ?? null,
      }),
    [
      environmentLabelById,
      orderedProjects,
      primaryEnvironmentId,
      projectGroupingSettings,
      projects,
      sidebarProjectSortOrder,
    ],
  );
  const projectGroups = useMemo(
    () => sortLogicalProjectsForSidebar(unsortedProjectGroups, threads, sidebarProjectSortOrder),
    [sidebarProjectSortOrder, threads, unsortedProjectGroups],
  );
  const serverProviders = useAtomValue(primaryServerProvidersAtom);
  const layout = useAtomValue(primaryServerSettingsAtom).sidebarRowLayout;
  const rowLayout = layout && Object.keys(layout).length > 0 ? layout : undefined;
  const providerEntryByInstanceId = useMemo(
    () =>
      new Map(
        deriveProviderInstanceEntries(serverProviders).map(
          (entry) => [entry.instanceId as string, entry] as const,
        ),
      ),
    [serverProviders],
  );
  const projectCwdByKey = useMemo(
    () =>
      new Map(
        projects.map((project) => [
          `${project.environmentId}:${project.id}`,
          project.workspaceRoot,
        ]),
      ),
    [projects],
  );
  const projectDisplayNameByKey = useMemo(
    () =>
      new Map(
        projectGroups.flatMap((group) =>
          group.memberProjects.map(
            (project) => [`${project.environmentId}:${project.id}`, group.displayName] as const,
          ),
        ),
      ),
    [projectGroups],
  );

  // Snooze wake times are second-precise, so classifying with the quantized
  // minute would hold a woken thread on the shelf for up to a minute. The
  // tick is a plain counter bumped exactly at the next wake boundary (armed
  // below, after the partition knows the boundary); the partition reads a
  // fresh clock whenever it recomputes.
  const [snoozeWakeTick, bumpSnoozeWakeTick] = useState(0);

  const {
    projectScopeKeys,
    projectScopeKey,
    setProjectScopeKeys,
    scopedProjectKeys,
    visibleProjectKeys,
    scopedProjectGroup,
    scopedProjectGroups,
    projectIdsByEnvironment,
  } = useSidebarProjectScope(projectGroups, archivedProjects.length > 0);
  const scopeLabel = scopedProjectGroups.map((project) => project.displayName).join(", ");
  // Scope flips drop the selection: rows selected under the old scope may be
  // hidden now, and bulk actions must never count or touch invisible rows.
  useEffect(() => {
    clearSelection();
  }, [clearSelection, projectScopeKey]);

  const handleRemoveProjectMembers = useCallback(
    async (projectGroup: SidebarProjectSnapshot, members: readonly SidebarProjectGroupMember[]) => {
      const api = readLocalApi();
      if (!api) return;

      const memberKeys = new Set(members.map((member) => `${member.environmentId}:${member.id}`));
      const projectThreads = threads.filter((thread) =>
        memberKeys.has(`${thread.environmentId}:${thread.projectId}`),
      );
      const isWholeGroup = members.length === projectGroup.memberProjects.length;
      const singleMember = members.length === 1 ? members[0]! : null;
      const targetLabel = singleMember?.title ?? projectGroup.displayName;
      const removal = projectRemoval(members, projectThreads, targetLabel);
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          [
            removal.prompt,
            ...(singleMember
              ? [
                  `Path: ${singleMember.workspaceRoot}`,
                  ...(singleMember.environmentLabel
                    ? [`Environment: ${singleMember.environmentLabel}`]
                    : []),
                ]
              : [`This removes ${members.length} grouped project entries.`]),
            ...(removal.withHistory.size > 0
              ? [
                  "This permanently clears conversation history for those threads and cannot be undone.",
                ]
              : []),
            isWholeGroup
              ? "This removes only the project entries, not the files on disk."
              : "Other entries in this grouped project are unaffected.",
          ].join("\n"),
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;

      const draftStore = useComposerDraftStore.getState();
      let shouldNavigate = false;
      for (const project of members) {
        const memberThreads = projectThreads.filter(
          (thread) =>
            thread.environmentId === project.environmentId && thread.projectId === project.id,
        );
        const projectRef = scopeProjectRef(project.environmentId, project.id);
        const projectDraftThread = draftStore.getDraftThreadByProjectRef(projectRef);
        const memberRemovalNeedsNavigation = shouldNavigateAfterProjectRemoval({
          routeTarget: routeTargetRef.current,
          projectThreads: memberThreads,
          projectDraftId: projectDraftThread?.draftId ?? null,
        });

        const result = await deleteProject({
          environmentId: project.environmentId,
          input: {
            projectId: project.id,
            ...(removal.withHistory.has(project) ? { force: true } : {}),
          },
        });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: `Failed to remove "${project.title}"`,
                description: error instanceof Error ? error.message : "An error occurred.",
              }),
            );
          }
          if (shouldNavigate) {
            void router.navigate({ to: "/" });
          }
          return;
        }

        shouldNavigate ||= memberRemovalNeedsNavigation;
        if (projectDraftThread) {
          draftStore.clearDraftThread(projectDraftThread.draftId);
        }
        draftStore.clearProjectDraftThreadId(projectRef);
      }

      if (shouldNavigate) {
        void router.navigate({ to: "/" });
      }
    },
    [deleteProject, router, threads],
  );

  const renameProjectMember = useCallback(
    async (member: SidebarProjectGroupMember, nextTitle: string) => {
      const title = nextTitle.trim();
      if (!title) {
        toastManager.add({ type: "warning", title: "Project title cannot be empty" });
        return;
      }
      if (title === member.title) return;
      const result = await updateProject({
        environmentId: member.environmentId,
        input: { projectId: member.id, title },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to rename project",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      }
    },
    [updateProject],
  );

  const organizeProject = useCallback(
    async (
      member: (typeof projects)[number],
      patch: { pinned: boolean } | { archived: boolean },
    ) => {
      const result = await updateProject({
        environmentId: member.environmentId,
        input: { projectId: member.id, ...patch },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: `Failed to update "${member.title}"`,
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
        return;
      }
      setProjectActionsTarget((target) =>
        target?.memberProjects.some(
          (project) => project.id === member.id && project.environmentId === member.environmentId,
        )
          ? null
          : target,
      );
    },
    [updateProject],
  );

  const updateProjectGroupingPreference = useCallback(
    (member: SidebarProjectGroupMember, selection: SidebarProjectGroupingMode | "inherit") => {
      const overrideKey = deriveProjectGroupingOverrideKey(member);
      const nextOverrides = { ...projectGroupingSettings.sidebarProjectGroupingOverrides };
      if (selection === "inherit") {
        delete nextOverrides[overrideKey];
      } else {
        nextOverrides[overrideKey] = selection;
      }
      updateSettings({ sidebarProjectGroupingOverrides: nextOverrides });
    },
    [projectGroupingSettings.sidebarProjectGroupingOverrides, updateSettings],
  );

  const handleProjectActions = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>, projectGroup: SidebarProjectSnapshot) => {
      event.preventDefault();
      event.stopPropagation();
      setProjectScopeMenuOpen(false);
      window.requestAnimationFrame(() => setProjectActionsTarget(projectGroup));
    },
    [],
  );

  // Settled threads stay in the live shell stream (settled ≠ archived), so
  // the partition works directly off live shells: no archived-snapshot
  // merging, no optimistic holds. Archived threads remain hidden here —
  // archive keeps its original "remove from sidebar" meaning.
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  // A background row may be the only visible thread on its environment. Keep
  // the session available for permission checks without subscribing each row.
  useEffect(() => {
    const release = [...serverConfigs.keys()].map((environmentId) =>
      appAtomRegistry.mount(environmentSession.sessionStateAtom(environmentId)),
    );
    return () => {
      for (const unmount of release) unmount();
    };
  }, [serverConfigs]);
  const scratchProjectKeys = useMemo(
    () =>
      new Set(
        projects
          .filter((project) =>
            isScratchProject(
              project,
              serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot,
            ),
          )
          .map((project) => `${project.environmentId}:${project.id}`),
      ),
    [projects, serverConfigs],
  );
  const { pinnedOrder, activeOrder, workingThreads, snoozedThreads, settledThreads, snoozeNow } =
    useMemo(() => {
      const workingKeys = inboxReturns.observe(workingShelfEnabled ? threads : null);
      // Snooze classification uses a REAL clock, not the quantized minute:
      // wake times are second-precise and a woken thread must not linger on
      // the shelf for the rest of the minute. snoozeWakeTick re-runs this
      // memo exactly at the next wake boundary.
      void snoozeWakeTick;
      const preciseNow = new Date().toISOString();
      const visible = threads.filter(
        (thread) =>
          thread.archivedAt === null &&
          isListedThreadLineage(thread.lineage) &&
          !thread.sideOfThreadId &&
          (visibleProjectKeys === null ||
            visibleProjectKeys.has(`${thread.environmentId}:${thread.projectId}`)),
      );
      const pinned: EnvironmentThreadShell[] = [];
      const active: EnvironmentThreadShell[] = [];
      const working: EnvironmentThreadShell[] = [];
      const snoozed: EnvironmentThreadShell[] = [];
      const settled: EnvironmentThreadShell[] = [];
      for (const thread of visible) {
        // Threads on servers without the settlement capability (old server,
        // or descriptor not loaded yet) never classify as settled: the user
        // could neither un-settle nor pin them, so auto-settling them would
        // strand rows in a tail with no working affordances.
        const supportsSettlement =
          serverConfigs.get(thread.environmentId)?.environment.capabilities.threadSettlement ===
          true;
        const supportsSnooze =
          serverConfigs.get(thread.environmentId)?.environment.capabilities.threadSnooze === true;
        const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        // Snooze outranks everything, including a pin: "hide until Tuesday"
        // temporarily suspends "keep on top". The pin and its slot survive,
        // so on wake the thread reappears
        // at its original spot in the pinned block. (For unpinned threads
        // this is also the snooze-beats-auto-settle rule: the wake time is a
        // stronger statement about when the thread matters again.)
        if (supportsSnooze && effectiveSnoozed(thread, { now: preciseNow })) {
          snoozed.push(thread);
          // A pin otherwise overrides the lifecycle: pinned threads never
          // auto-settle out of sight. (The decider clears settled state on
          // pin and the pin on settle, so pin-vs-settled conflicts only
          // arise from stale or raced writes.)
        } else if (thread.pinnedAt != null) {
          pinned.push(thread);
        } else if (supportsSettlement && thread.settledAt !== null) {
          settled.push(thread);
        } else if (workingKeys.has(threadKey)) {
          working.push(thread);
        } else {
          active.push(thread);
        }
      }
      return {
        pinnedOrder: sidebarOrder("pinned", pinned),
        activeOrder: sidebarOrder(
          "active",
          active,
          workingShelfEnabled ? inboxReturns.returnedAt : undefined,
        ),
        workingThreads: sortThreadsForSidebarV2(working),
        // Soonest wake first: "what comes back next" is the shelf's question.
        snoozedThreads: snoozed.toSorted(
          (left, right) =>
            firstValidTimestampMs(left.snoozedUntil ?? null) -
            firstValidTimestampMs(right.snoozedUntil ?? null),
        ),
        settledThreads: sortSettledThreadsForSidebarV2(settled),
        snoozeNow: preciseNow,
      };
    }, [visibleProjectKeys, serverConfigs, snoozeWakeTick, threads, workingShelfEnabled]);

  const pinnedThreads = pinnedOrder.rows;
  const activeThreads = activeOrder.rows;
  const groupServer = primaryEnvironmentId && serverConfigs.get(primaryEnvironmentId);
  const groupEnvironmentId =
    groupServer &&
    groupServer.environment.capabilities.threadGroups === true &&
    groupServer.settings.threadGroupsEnabled
      ? primaryEnvironmentId
      : null;
  const groups = useSidebarGroups({
    environmentId: groupEnvironmentId,
    handleNewThread: newThreadContext.handleNewThread,
    scopedProjectKeys: visibleProjectKeys,
    threads,
    actions,
    timestampFormat,
  });
  const { membership, collapsed } = groups;
  const moveToCaptain = useMoveToCaptain();
  const reorderHandlers = useSidebarReorder(
    { pinned: pinnedOrder, active: activeOrder },
    groupEnvironmentId,
  );

  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [highlight, setHighlight] = useState<{ key: string | null; keyboard: boolean }>({
    key: null,
    keyboard: true,
  });
  const changeSearchQuery = useCallback(
    (text: string) => {
      clearSelection();
      setThreadSearch({ text, now: Date.now() });
      setHighlight({ key: null, keyboard: true });
    },
    [clearSelection],
  );
  const threadSearch = useThreadSearch([...serverConfigs.keys()], threadSearchQuery, {
    ...(projectIdsByEnvironment === undefined ? {} : { projectIdsByEnvironment }),
    ...(environmentLabelById.size > 1
      ? { environmentLabels: Object.fromEntries(environmentLabelById) }
      : {}),
  });
  const searchableThreads = useMemo(
    () => [
      ...pinnedThreads,
      ...activeThreads,
      ...workingThreads,
      ...snoozedThreads,
      ...settledThreads,
    ],
    [activeThreads, pinnedThreads, workingThreads, settledThreads, snoozedThreads],
  );
  const threadSearchResults = useMemo(
    () =>
      searchSidebarThreads({
        threads: searchableThreads,
        query: threadSearchQuery,
        now: searchNow,
        projectNames: projectDisplayNameByKey,
        environmentLabels: environmentLabelById,
        messages: threadSearch.matches,
      }),
    [
      searchableThreads,
      threadSearchQuery,
      searchNow,
      projectDisplayNameByKey,
      environmentLabelById,
      threadSearch.matches,
    ],
  );
  const activeSearchResultIndex = searchHighlightIndex(threadSearchResults, highlight.key);
  const activeResultKey = threadSearchResults[activeSearchResultIndex]?.key ?? null;
  // Anchor even the first result before a delayed reply can insert a row above it.
  if (highlight.key !== activeResultKey) {
    setHighlight({ key: activeResultKey, keyboard: true });
  }
  const highlightPointerResult = useCallback((key: string) => {
    setHighlight((current) =>
      current.key === key && !current.keyboard ? current : { key, keyboard: false },
    );
  }, []);
  useEffect(() => {
    if (!highlight.keyboard || !activeResultKey) return;
    document
      .getElementById(`sidebar-thread-search-result-${activeSearchResultIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeResultKey, activeSearchResultIndex, highlight.keyboard]);

  // Arm a timeout for the earliest upcoming wake so the shelf empties the
  // moment a snooze expires instead of on the next minute tick. Sorted
  // soonest-first, so entry 0 is the boundary.
  const nextWake = snoozedThreads[0]?.snoozedUntil;
  useEffect(() => {
    if (nextWake == null || isIndefiniteSnooze(nextWake)) return;
    const nextWakeAtMs = Date.parse(nextWake);
    if (Number.isNaN(nextWakeAtMs)) return;
    // setTimeout delays are signed 32-bit: anything larger overflows and
    // fires immediately, turning a far-future wake (event-condition snoozes
    // synced from elsewhere) into a tight re-arm loop. Clamped, the timer
    // just re-arms every ~24.8 days until the wake is in range.
    let id: number;
    const arm = () => {
      const remaining = nextWakeAtMs - Date.now();
      id = window.setTimeout(
        () => {
          if (Date.now() < nextWakeAtMs) arm();
          else bumpSnoozeWakeTick((tick) => tick + 1);
        },
        Math.min(Math.max(0, remaining) + 50, 2_147_483_647),
      );
    };
    arm();
    return () => window.clearTimeout(id);
  }, [nextWake]);

  // The settled tail renders in pages: history shouldn't dominate the
  // sidebar, and the common lookups are recent. Expansion resets when the
  // filter context changes so a scope/search flip never inherits a deep
  // page state.
  const [settledVisibleCount, setSettledVisibleCount] = useState(SETTLED_TAIL_INITIAL_COUNT);
  const settledResetKey = projectScopeKey;
  const lastSettledResetKeyRef = useRef(settledResetKey);
  if (lastSettledResetKeyRef.current !== settledResetKey) {
    lastSettledResetKeyRef.current = settledResetKey;
    setSettledVisibleCount(SETTLED_TAIL_INITIAL_COUNT);
  }
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const toggleSettledShelf = useCallback(
    () => setSettledShelfExpanded((value) => !value),
    [setSettledShelfExpanded],
  );
  const olderSettledShelf = useOlderSettledShelf({
    scopes: [...serverConfigs.keys()].flatMap<OlderSettledScope>((environmentId) => {
      if (!projectIdsByEnvironment) return [{ environmentId, projectIds: null }];
      const projectIds = projectIdsByEnvironment[environmentId];
      return projectIds?.length ? [{ environmentId, projectIds }] : [];
    }),
    expanded: settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const listedSettledThreads = settledThreads.filter(olderSettledShelf.isListed);
  useOlderSettledShelfGrowth(olderSettledShelf, listedSettledThreads);
  const settledCount = settledThreads.length + olderSettledShelf.unloadedCount(searchableThreads);
  const visibleSettledThreads = listedSettledThreads.slice(0, settledVisibleCount);
  if (
    routeThreadKey !== null &&
    !visibleSettledThreads.some(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
    )
  ) {
    const routeThread = settledThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
    );
    if (routeThread !== undefined) visibleSettledThreads.push(routeThread);
  }
  const hiddenSettledCount = Math.max(0, settledCount - visibleSettledThreads.length);
  const showMoreSettled = useCallback(
    () => setSettledVisibleCount((count) => count + SETTLED_TAIL_PAGE_COUNT),
    [],
  );
  const renderedSettledThreads = useMemo(() => {
    if (settledShelfExpanded) return visibleSettledThreads;
    if (routeThreadKey === null) return [];
    const routeThread = visibleSettledThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
    );
    return routeThread === undefined ? [] : [routeThread];
  }, [routeThreadKey, settledShelfExpanded, visibleSettledThreads]);

  // The snoozed shelf is collapsed by default: out of the way, never gone.
  // Collapsed threads don't render (and so don't participate in jump
  // shortcuts or multi-select), matching the settled tail's paging model.
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const toggleSnoozedShelf = useCallback(
    () => setSnoozedShelfExpanded((value) => !value),
    [setSnoozedShelfExpanded],
  );
  const visibleSnoozedThreads = useMemo(() => {
    if (snoozedShelfExpanded) return snoozedThreads;
    // The open thread must never vanish behind the collapsed shelf: a
    // snoozed thread reached by route (deep link, open before snoozing
    // elsewhere) keeps its row — with highlight and wake affordance — same
    // exception the settled tail's "Show more" makes.
    if (routeThreadKey === null) return [];
    const routeThread = snoozedThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
    );
    return routeThread === undefined ? [] : [routeThread];
  }, [routeThreadKey, snoozedShelfExpanded, snoozedThreads]);

  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const toggleWorkingShelf = useCallback(
    () => setWorkingShelfExpanded((value) => !value),
    [setWorkingShelfExpanded],
  );
  const visibleWorkingThreads = useMemo(() => {
    if (workingShelfExpanded) return workingThreads;
    const routeThread = workingThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
    );
    return routeThread === undefined ? [] : [routeThread];
  }, [routeThreadKey, workingShelfExpanded, workingThreads]);

  const shelves = useMemo(
    () => ({
      pinned: groupShelf(pinnedThreads, groupEnvironmentId, collapsed),
      active: groupShelf(activeThreads, groupEnvironmentId, collapsed),
      working: groupShelf(visibleWorkingThreads, groupEnvironmentId, collapsed),
      snoozed: groupShelf(visibleSnoozedThreads, groupEnvironmentId, collapsed),
      settled: groupShelf(renderedSettledThreads, groupEnvironmentId, collapsed),
    }),
    [
      activeThreads,
      collapsed,
      groupEnvironmentId,
      pinnedThreads,
      renderedSettledThreads,
      visibleSnoozedThreads,
      visibleWorkingThreads,
    ],
  );
  const orderedThreads = useMemo(() => {
    if (isSearchingThreads) return threadSearchResults.map((result) => result.thread);
    const rows = [
      ...shelves.pinned,
      ...shelves.active,
      ...shelves.working,
      ...shelves.snoozed,
      ...shelves.settled,
    ];
    return rows.filter((item): item is EnvironmentThreadShell => !("heading" in item));
  }, [isSearchingThreads, threadSearchResults, shelves]);
  const orderedThreadKeys = useMemo(
    () =>
      orderedThreads.map((thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      ),
    [orderedThreads],
  );
  // Rows call back into the click handler without carrying the ordered list as
  // a prop — a fresh array identity per shell update would defeat every row's
  // memoization. The ref keeps shift-range-select working against the list as
  // rendered at click time.
  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  orderedThreadKeysRef.current = orderedThreadKeys;
  const threadByKey = useMemo(
    () =>
      new Map(
        orderedThreads.map(
          (thread) =>
            [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread] as const,
        ),
      ),
    [orderedThreads],
  );
  // Handlers read these through refs: depending on per-update Map/Set
  // identities would give every row a fresh callback prop on each shell
  // event and defeat row memoization during streaming.
  const threadByKeyRef = useRef(threadByKey);
  threadByKeyRef.current = threadByKey;
  // handleNewThread is inherently unstable (depends on the projects list);
  // a ref keeps it out of attemptSettle's dependency array.
  const handleNewThreadRef = useRef(newThreadContext.handleNewThread);
  handleNewThreadRef.current = newThreadContext.handleNewThread;
  const settledThreadKeys = useMemo(
    () =>
      new Set(
        settledThreads.map((thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ),
      ),
    [settledThreads],
  );
  const settledThreadKeysRef = useRef(settledThreadKeys);
  settledThreadKeysRef.current = settledThreadKeys;
  const snoozedThreadKeys = useMemo(
    () =>
      new Set(
        snoozedThreads.map((thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ),
      ),
    [snoozedThreads],
  );
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);
  snoozedThreadKeysRef.current = snoozedThreadKeys;

  const workingThreadKeys = useMemo(
    () =>
      new Set(
        workingThreads.map((thread) =>
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ),
      ),
    [workingThreads],
  );
  const workingThreadKeysRef = useRef(workingThreadKeys);
  workingThreadKeysRef.current = workingThreadKeys;

  const jumpLabelByKey = useMemo(() => {
    const mapping = new Map<string, string>();
    for (const [index, threadKey] of orderedThreadKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(threadKey, label);
    }
    return mapping;
  }, [keybindings, orderedThreadKeys]);

  // Settled threads are live shells, so opening one is plain navigation:
  // history stays readable without un-settling, and sending a message or
  // starting a session un-settles server-side.
  const navigateToThread = useCallback(
    (threadRef: ScopedThreadRef) => {
      if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
        clearSelection();
      }
      setSelectionAnchor(scopedThreadKey(threadRef));
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    },
    [clearSelection, isMobile, router, setOpenMobile, setSelectionAnchor],
  );

  const selectThreadSearchResult = useCallback(
    (result: SidebarSearchResult) => {
      setHighlight({ key: result.key, keyboard: true });
      if (!isMobile) threadSearchInputRef.current?.focus({ preventScroll: true });
      if (result.message) {
        requestThreadFindQuery(result.key, findForMessageMatch(result.message, threadSearch.query));
      }
      navigateToThread(scopeThreadRef(result.thread.environmentId, result.thread.id));
    },
    [isMobile, navigateToThread, threadSearch.query],
  );
  const [renamingThreadKey, setRenamingThreadKey] = useState<string | null>(null);
  const [renamingTitle, setRenamingTitle] = useState("");
  const startThreadRename = useCallback((threadRef: ScopedThreadRef, title: string) => {
    setRenamingThreadKey(scopedThreadKey(threadRef));
    setRenamingTitle(title);
  }, []);
  const cancelThreadRename = useCallback(() => setRenamingThreadKey(null), []);
  const commitThreadRename = useCallback(
    (threadRef: ScopedThreadRef, title: string, originalTitle: string) => {
      void (async () => {
        const trimmed = title.trim();
        setRenamingThreadKey(null);
        if (trimmed.length === 0) {
          toastManager.add({ type: "warning", title: "Thread title cannot be empty" });
          return;
        }
        if (trimmed === originalTitle) return;
        const result = await updateThreadMetadata({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, title: trimmed },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to rename thread",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
      })();
    },
    [updateThreadMetadata],
  );

  const handleThreadClick = useCallback(
    (event: ReactMouseEvent, threadRef: ScopedThreadRef) => {
      const isMac = isMacPlatform(navigator.platform);
      const isModClick = isMac ? event.metaKey : event.ctrlKey;
      const threadKey = scopedThreadKey(threadRef);
      if (isModClick) {
        event.preventDefault();
        toggleThreadSelection(threadKey);
        return;
      }
      if (event.shiftKey) {
        event.preventDefault();
        rangeSelectTo(threadKey, orderedThreadKeysRef.current);
        return;
      }
      if (isTrailingDoubleClick(event.detail)) {
        return;
      }
      navigateToThread(threadRef);
    },
    [navigateToThread, rangeSelectTo, toggleThreadSelection],
  );

  // A settle per thread at a time: double clicks and repeated menu picks
  // must not dispatch a second settle that fails and toasts a false error.
  const settlingThreadKeysRef = useRef(new Set<string>());
  // Parking the thread you're looking at (settle or snooze) moves you
  // forward: the next remaining card (never a settled or snoozed row, never
  // one leaving in the same batch), or a fresh draft in this project when it
  // was the last active one. Callers snapshot the plan BEFORE the command
  // mutates the partition; background parks never navigate (null plan).
  const planForwardNavigation = useCallback(
    (threadKey: string, coParkingKeys?: ReadonlySet<string>): (() => void) | null => {
      if (routeThreadKeyRef.current !== threadKey) return null;
      const target = parseScopedThreadKey(threadKey);
      const shell = threadByKeyRef.current.get(threadKey) ?? (target && readThreadShell(target));
      const orderedKeys = orderedThreadKeysRef.current;
      const settledKeys = settledThreadKeysRef.current;
      const snoozedKeys = snoozedThreadKeysRef.current;
      const currentIndex = orderedKeys.indexOf(threadKey);
      const nextCardKey =
        currentIndex === -1
          ? null
          : ([...orderedKeys.slice(currentIndex + 1), ...orderedKeys.slice(0, currentIndex)].find(
              (key) =>
                !settledKeys.has(key) &&
                !snoozedKeys.has(key) &&
                !workingThreadKeysRef.current.has(key) &&
                !coParkingKeys?.has(key),
            ) ?? null);
      const nextThread = nextCardKey ? threadByKeyRef.current.get(nextCardKey) : null;
      return nextThread
        ? () => navigateToThread(scopeThreadRef(nextThread.environmentId, nextThread.id))
        : shell
          ? () =>
              void handleNewThreadRef.current(scopeProjectRef(shell.environmentId, shell.projectId))
          : () => void router.navigate({ to: "/" });
    },
    [navigateToThread, router],
  );

  const attemptSettle = useCallback(
    (threadRef: ScopedThreadRef, opts: { coSettlingKeys?: ReadonlySet<string> } = {}) => {
      void (async () => {
        const threadKey = scopedThreadKey(threadRef);
        if (settlingThreadKeysRef.current.has(threadKey)) return;
        settlingThreadKeysRef.current.add(threadKey);
        try {
          const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
          const result = await settleThread(threadRef);
          if (result._tag === "Failure") {
            // Never navigate away from a thread that did not settle.
            if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Failed to settle thread",
                  description: error instanceof Error ? error.message : "An error occurred.",
                }),
              );
            }
            return;
          }
          // Only move forward if the user is still on the settled thread —
          // a navigation made during the await wins over ours.
          if (routeThreadKeyRef.current === threadKey) {
            navigateAfterSettle?.();
          }
        } finally {
          settlingThreadKeysRef.current.delete(threadKey);
        }
      })();
    },
    [planForwardNavigation, settleThread],
  );
  const attemptUnsettle = useCallback(
    (threadRef: ScopedThreadRef) => {
      void (async () => {
        const result = await unsettleThread(threadRef);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to un-settle thread",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
      })();
    },
    [unsettleThread],
  );
  const attemptUnsnooze = useCallback(
    (threadRef: ScopedThreadRef) => {
      void (async () => {
        const result = await unsnoozeThread(threadRef);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to wake thread",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
      })();
    },
    [unsnoozeThread],
  );
  const attemptUnpin = useCallback(
    (threadRef: ScopedThreadRef) => {
      void (async () => {
        const result = await unpinThread(threadRef);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to unpin thread",
              description: error instanceof Error ? error.message : "An error occurred.",
            }),
          );
        }
      })();
    },
    [unpinThread],
  );
  // One snooze per thread at a time — same double-dispatch guard as settle.
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const performSnooze = useCallback(
    async (
      threadRef: ScopedThreadRef,
      preset: SnoozeChoice,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      const threadKey = scopedThreadKey(threadRef);
      if (snoozingThreadKeysRef.current.has(threadKey)) {
        return { status: "skipped" } as const;
      }
      snoozingThreadKeysRef.current.add(threadKey);
      try {
        // Snoozing the open thread moves you forward, same as settle —
        // both park the thread you're done with for now.
        const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure") {
          // Never navigate away from a thread that did not snooze.
          return isAtomCommandInterrupted(result)
            ? ({ status: "interrupted" } as const)
            : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
        }
        // Only move forward if the user is still on the snoozed thread —
        // a navigation made during the await wins over ours.
        if (routeThreadKeyRef.current === threadKey) {
          navigateAfterSnooze?.();
        }
        return { status: "success" } as const;
      } finally {
        snoozingThreadKeysRef.current.delete(threadKey);
      }
    },
    [planForwardNavigation, snoozeThread],
  );
  const attemptSnooze = useCallback(
    (
      threadRef: ScopedThreadRef,
      preset: SnoozeChoice,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to snooze thread",
              description:
                outcome.error instanceof Error ? outcome.error.message : "An error occurred.",
            }),
          );
          return;
        }
        if (outcome.status !== "success") return;
        // Snooze hides the row, so the toast is the only confirmation —
        // and the Undo is the escape hatch for a mis-click.
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: `Snoozed until ${snoozeWakeDescription(preset.snoozedUntil, new Date(), timestampFormat)}`,
            actionProps: {
              children: "Undo",
              onClick: () => attemptUnsnooze(threadRef),
            },
          }),
        );
      })();
    },
    [attemptUnsnooze, performSnooze, timestampFormat],
  );

  useEffect(
    () =>
      registerSidebarControls({
        membership,
        settle: attemptSettle,
        snooze: attemptSnooze,
        projectSettings: (ref) => {
          const group = projectGroups.find((candidate) =>
            candidate.memberProjects.some(
              (project) =>
                project.environmentId === ref.environmentId && project.id === ref.projectId,
            ),
          );
          if (group) setProjectActionsTarget(group);
        },
      }),
    [attemptSettle, attemptSnooze, membership, projectGroups],
  );

  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const handleMultiSelectContextMenu = useCallback(
    async (position: { x: number; y: number }) => {
      const api = readLocalApi();
      if (!api) return;

      // A row can leave the rendered slice or change capability while a menu
      // or confirmation is open. Only narrow the set the user was shown.
      const readRows = (keys: Iterable<string>) => {
        const rows = new Map<string, ThreadActionState>();
        const now = new Date().toISOString();
        for (const key of keys) {
          const thread = threadByKeyRef.current.get(key);
          if (thread) rows.set(key, readThreadActionState(thread, now));
        }
        return rows;
      };
      const rows = readRows(useThreadSelectionStore.getState().selectedThreadKeys);
      if (rows.size === 0) return;
      const threadKeys = [...rows.keys()];
      const groupMembers = threadKeys.map((key) => threadByKeyRef.current.get(key)!);
      const groupMenu = membership?.menu(groupMembers);
      const captainMenu = captainMenuItem(readCaptainsFor(groupMembers));
      const targets = bulkThreadActionTargets(rows);
      if (!targets.remove.length && !targets.markUnread.length && !groupMenu && !captainMenu)
        return;
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem({
        supportedCount: targets.titleSupportedCount,
        actionableCount: targets.regenerate.length,
      });
      const snoozePresets = resolveSnoozePresets(new Date(), timestampFormat);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          [
            ...(targets.settle.length
              ? [{ id: "settle", label: `Settle (${targets.settle.length})` }]
              : []),
            ...(targets.unpin.length
              ? [{ id: "unpin", label: `Unpin (${targets.unpin.length})` }]
              : []),
            ...(targets.canSnoozeAll
              ? [
                  {
                    id: "snooze",
                    label: `Snooze (${threadKeys.length})`,
                    children: snoozeChildren(snoozePresets),
                  },
                ]
              : []),
            ...(groupMenu ? [groupMenu] : []),
            ...(captainMenu ? [captainMenu] : []),
            ...(titleRegenerationMenuItem ? [titleRegenerationMenuItem] : []),
            ...(targets.markUnread.length
              ? [{ id: "mark-unread", label: `Mark unread (${targets.markUnread.length})` }]
              : []),
            ...(targets.remove.length
              ? [{ id: "delete", label: `Delete (${targets.remove.length})`, destructive: true }]
              : []),
          ],
          position,
        ),
      );
      if (clicked._tag === "Failure") return;
      if (captainMenu && clicked.value?.startsWith("captain:")) {
        const current = threadKeys.flatMap((key) => threadByKeyRef.current.get(key) ?? []);
        const target = captainOfMenu(clicked.value, readCaptainsFor(current));
        if (
          !target ||
          current.length !== threadKeys.length ||
          threadKeys.some((key) => !useThreadSelectionStore.getState().selectedThreadKeys.has(key))
        )
          return;
        await moveToCaptain(threadRefsOf(current), { to: target.id });
        removeFromSelection(threadKeys);
        return;
      }
      if (groupMenu && clicked.value?.startsWith("group:")) {
        if (
          threadKeys.some(
            (key) =>
              !threadByKeyRef.current.has(key) ||
              !useThreadSelectionStore.getState().selectedThreadKeys.has(key),
          )
        ) {
          toastManager.add({
            type: "warning",
            title: "Selection changed",
            description: "Review the selected threads before grouping.",
          });
          return;
        }
        await membership?.run(groupMembers, clicked.value);
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset = await resolveSnoozeChoice(clicked.value, snoozePresets);
        if (preset && targets.canSnoozeAll) {
          const current = readRows(threadKeys);
          if (
            current.size !== threadKeys.length ||
            !bulkThreadActionTargets(current).canSnoozeAll
          ) {
            toastManager.add({
              type: "warning",
              title: "Selection changed",
              description: "Check the selected threads before snoozing.",
            });
            return;
          }
          const selectedThreads = threadKeys.map((key) => threadByKeyRef.current.get(key)!);
          // Post-snooze navigation must skip threads snoozing in this same
          // batch — they are all leaving the card block together.
          const coSnoozingKeys = new Set(threadKeys);
          removeFromSelection(threadKeys);
          const outcomes = await Promise.all(
            selectedThreads.map(async (thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
              return { outcome, threadRef };
            }),
          );
          const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
            outcome.status === "success" ? [threadRef] : [],
          );
          const failures = outcomes.flatMap(({ outcome }) =>
            outcome.status === "failure" ? [outcome.error] : [],
          );

          if (snoozedThreadRefs.length > 0) {
            const snoozedCount = snoozedThreadRefs.length;
            const failedCount = failures.length;
            toastManager.add(
              stackedThreadToast({
                type: failedCount > 0 ? "warning" : "success",
                title:
                  failedCount > 0
                    ? `Snoozed ${snoozedCount} of ${selectedThreads.length} threads`
                    : `Snoozed ${snoozedCount} thread${snoozedCount === 1 ? "" : "s"}`,
                description:
                  failedCount > 0
                    ? `${failedCount} thread${failedCount === 1 ? "" : "s"} couldn't be snoozed.`
                    : undefined,
                actionProps: {
                  children: "Undo",
                  onClick: () => {
                    for (const threadRef of snoozedThreadRefs) attemptUnsnooze(threadRef);
                  },
                },
              }),
            );
          } else if (failures.length > 0) {
            const firstError = failures[0];
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Failed to snooze threads",
                description:
                  firstError instanceof Error ? firstError.message : "An error occurred.",
              }),
            );
          }
        }
        return;
      }
      if (clicked.value === "unpin") {
        const toUnpin = bulkThreadActionTargets(readRows(targets.unpin)).unpin;
        const count = toUnpin.length;
        if (!count) return;
        if (confirmThreadUnpin) {
          const confirmed = await settlePromise(() =>
            api.dialogs.confirm(
              `Unpin ${count} thread${count === 1 ? "" : "s"}?\nThis will move ${count === 1 ? "it" : "them"} out of your pinned section.`,
            ),
          );
          if (confirmed._tag === "Failure" || !confirmed.value) return;
        }
        for (const key of toUnpin) {
          if (!bulkThreadActionTargets(readRows([key])).unpin.length) continue;
          const thread = threadByKeyRef.current.get(key);
          if (!thread) continue;
          const result = await unpinWithoutConfirmation(
            scopeThreadRef(thread.environmentId, thread.id),
          );
          if (result._tag === "Failure") {
            if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: "Failed to unpin threads",
                  description: error instanceof Error ? error.message : "An error occurred.",
                }),
              );
            }
            return;
          }
        }
        removeFromSelection(threadKeys);
        return;
      }
      if (clicked.value === "regenerate-title") {
        for (const key of targets.regenerate) {
          if (!bulkThreadActionTargets(readRows([key])).regenerate.length) continue;
          const thread = threadByKeyRef.current.get(key);
          if (!thread) continue;
          const result = await updateThreadMetadata({
            environmentId: thread.environmentId,
            input: { threadId: thread.id, regenerateTitle: true },
          });
          if (result._tag === "Success") continue;
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Failed to regenerate thread titles",
                description: error instanceof Error ? error.message : "An error occurred.",
              }),
            );
          }
          return;
        }
        removeFromSelection(threadKeys);
        return;
      }
      if (clicked.value === "settle") {
        const coSettlingKeys = new Set(bulkThreadActionTargets(readRows(targets.settle)).settle);
        for (const threadKey of coSettlingKeys) {
          const thread = threadByKeyRef.current.get(threadKey);
          if (thread)
            attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
        }
        removeFromSelection(threadKeys);
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const threadKey of bulkThreadActionTargets(readRows(targets.markUnread)).markUnread) {
          const thread = threadByKeyRef.current.get(threadKey);
          if (thread) markThreadUnread(threadKey, thread.latestRun?.completedAt);
        }
        removeFromSelection(threadKeys);
        return;
      }
      if (clicked.value !== "delete") return;
      const toDelete = bulkThreadActionTargets(readRows(targets.remove)).remove;
      const count = toDelete.length;
      if (!count) return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              `Delete ${count} thread${count === 1 ? "" : "s"}?`,
              "This permanently clears their history, side chats and subagents. Independent forks are kept.",
            ].join("\n"),
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      // Grown as deletions actually land, never seeded with the whole batch:
      // orphaned-worktree detection must only discount threads that are
      // really gone, or the first delete would treat still-alive batch mates
      // as deleted and remove a worktree they still point at.
      const deletedThreadKeys = new Set<string>();
      for (const threadKey of toDelete) {
        if (!bulkThreadActionTargets(readRows([threadKey])).remove.length) continue;
        const thread = threadByKeyRef.current.get(threadKey);
        if (!thread) continue;
        const result = await deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
          deletedThreadKeys,
        });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Failed to delete threads",
                description: error instanceof Error ? error.message : "An error occurred.",
              }),
            );
          }
          return;
        }
        deletedThreadKeys.add(threadKey);
      }
      removeFromSelection(threadKeys);
    },
    [
      attemptSettle,
      confirmThreadDelete,
      confirmThreadUnpin,
      deleteThread,
      markThreadUnread,
      moveToCaptain,
      membership,
      performSnooze,
      removeFromSelection,
      attemptUnsnooze,
      unpinWithoutConfirmation,
      updateThreadMetadata,
      timestampFormat,
    ],
  );

  // Menu commands follow the current route and group roster. A new handler on
  // every navigation would invalidate every memoized row in a large sidebar.
  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      options?: { fromSearch?: boolean },
    ) => {
      const key = scopedThreadKey(threadRef);
      const selection = useThreadSelectionStore.getState();
      if (
        !options?.fromSearch &&
        selection.hasSelection() &&
        selection.selectedThreadKeys.has(key)
      ) {
        void handleMultiSelectContextMenu(position);
        return;
      }
      const menu = createThreadMenu({
        threadRef,
        surface: "sidebar",
        isRowVisible: () => threadByKeyRef.current.has(key),
        ...(!options?.fromSearch ? { renameRow: startThreadRename } : {}),
      });
      void menu?.show(position);
    },
  );

  const handleThreadSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      // IME composition (Japanese/Chinese input) uses the same keys; committing
      // a candidate must not move the highlight or navigate away mid-compose.
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && isSearchingThreads) {
        event.preventDefault();
        event.stopPropagation();
        changeSearchQuery("");
        return;
      }
      if (threadSearchResults.length === 0) return;
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        const result = threadSearchResults[activeSearchResultIndex];
        const bounds = document
          .getElementById(`sidebar-thread-search-result-${activeSearchResultIndex}`)
          ?.getBoundingClientRect();
        if (!result || !bounds) return;
        event.preventDefault();
        event.stopPropagation();
        handleThreadContextMenu(
          scopeThreadRef(result.thread.environmentId, result.thread.id),
          { x: bounds.left + bounds.width / 2, y: bounds.bottom },
          { fromSearch: true },
        );
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const length = threadSearchResults.length;
        const next = (activeSearchResultIndex + delta + length) % length;
        setHighlight({ key: threadSearchResults[next]!.key, keyboard: true });
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const result = threadSearchResults[activeSearchResultIndex];
        if (result) selectThreadSearchResult(result);
      }
    },
    [
      activeSearchResultIndex,
      changeSearchQuery,
      handleThreadContextMenu,
      isSearchingThreads,
      selectThreadSearchResult,
      threadSearchResults,
    ],
  );

  // Thread jump (cmd+1..9) and prev/next traversal reuse the same commands as
  // v1 — the keybinding layer is shared, only the ordered list differs.
  const routeTerminalOpen = useTerminalUiStateStore((state) =>
    routeThreadRef
      ? selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef).terminalOpen
      : false,
  );
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (modalPage || event.defaultPrevented || event.repeat) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen: routeTerminalOpen,
          modelPickerOpen: isModelPickerOpen(),
        },
      });
      const navigateToThreadKey = (targetThreadKey: string | null) => {
        if (!targetThreadKey) return false;
        const targetThread = threadByKey.get(targetThreadKey);
        if (!targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        const result = threadSearchResults.find((entry) => entry.key === targetThreadKey);
        if (result) selectThreadSearchResult(result);
        else navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      const traversalDirection = threadTraversalDirectionFromCommand(command);
      if (traversalDirection !== null) {
        navigateToThreadKey(
          resolveAdjacentThreadId({
            threadIds: orderedThreadKeys,
            currentThreadId: routeThreadKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      const jumpIndex = threadJumpIndexFromCommand(command ?? "");
      if (jumpIndex === null) return;
      navigateToThreadKey(orderedThreadKeys[jumpIndex] ?? null);
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [
    modalPage,
    keybindings,
    navigateToThread,
    orderedThreadKeys,
    routeTerminalOpen,
    routeThreadKey,
    threadByKey,
    threadSearchResults,
    selectThreadSearchResult,
  ]);

  // Same predicate as v1: hints show only while the held modifiers exactly
  // match a thread-jump binding. Adding Shift (screenshots) or Alt no
  // longer matches ⌘1..9, so the overlay hides for chords like ⌘⇧4.
  const shortcutModifiers = useShortcutModifierState();
  const showJumpHints = shouldShowThreadJumpHintsForModifiers(shortcutModifiers, keybindings, {
    platform: navigator.platform,
  });

  const attachListAutoAnimateRef = useCallback((node: HTMLUListElement | null) => {
    if (!node) return;
    autoAnimate(node, { duration: 150, easing: "ease-out" });
  }, []);

  const handleNewThreadClick = useCallback(() => {
    if (isMobile) setOpenMobile(false);
    if (scopedProjectGroup || projectGroups.length <= 1) {
      void startNewThreadFromContext({
        scopedProjectRef: resolveScopedNewThreadProjectRef(
          scopedProjectGroup,
          newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
        ),
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread: newThreadContext.handleNewThread,
      });
      return;
    }
    openCommandPalette({ open: "new-thread-in" });
  }, [isMobile, newThreadContext, projectGroups.length, scopedProjectGroup, setOpenMobile]);

  // The button mirrors chat.new, skipping the picker for a single project.
  // chat.newLocal always creates directly, so
  // it is only a correct label when chat.new is unbound.
  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    shortcutLabelForCommand(keybindings, "chat.newLocal");
  const sidebarListItemCount =
    pinnedThreads.length +
    activeThreads.length +
    workingThreads.length +
    snoozedThreads.length +
    settledCount;
  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        className="min-h-full gap-0"
        fixedHeader={
          // Lifted above the stage backdrop, whose fade bleeds below the
          // header and would otherwise paint across the search row's outline.
          <SidebarGroup className="relative z-[1] p-[var(--sidebar-content-inset)]">
            <div className="flex items-center gap-1">
              <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
                {!isSearchingThreads && (
                  <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground/80" />
                )}
                <Input
                  ref={threadSearchInputRef}
                  nativeInput
                  unstyled
                  type="text"
                  spellCheck={false}
                  autoComplete="off"
                  enterKeyHint="search"
                  value={threadSearchQuery}
                  maxLength={200}
                  onChange={(event) => changeSearchQuery(event.currentTarget.value)}
                  onKeyDown={handleThreadSearchKeyDown}
                  placeholder="Search"
                  aria-label="Search threads"
                  data-thread-search-target={activeResultKey ?? undefined}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={isSearchingThreads && threadSearchResults.length > 0}
                  aria-controls={
                    isSearchingThreads && threadSearchResults.length > 0
                      ? "sidebar-thread-search-results"
                      : undefined
                  }
                  aria-activedescendant={
                    isSearchingThreads && threadSearchResults[activeSearchResultIndex]
                      ? `sidebar-thread-search-result-${activeSearchResultIndex}`
                      : undefined
                  }
                  className="min-w-0 flex-1 [&_[data-slot=input]]:h-auto [&_[data-slot=input]]:p-0 [&_[data-slot=input]]:leading-normal [&_[data-slot=input]]:text-sm [&_[data-slot=input]]:font-medium [&_[data-slot=input]]:text-sidebar-foreground [&_[data-slot=input]]:placeholder:text-sidebar-muted-foreground"
                />
                {isSearchingThreads ? (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="size-5 shrink-0 rounded-sm text-sidebar-muted-foreground hover:bg-sidebar-control-surface hover:text-sidebar-foreground"
                    aria-label="Clear thread search"
                    onClick={() => {
                      changeSearchQuery("");
                      threadSearchInputRef.current?.focus();
                    }}
                  >
                    <XIcon className="size-3" />
                  </Button>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center">
                {projectGroups.length > 0 || archivedProjects.length > 0 ? (
                  <>
                    <Menu open={projectScopeMenuOpen} onOpenChange={setProjectScopeMenuOpen}>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <MenuTrigger
                              render={
                                <SidebarMenuButton
                                  size="icon"
                                  type="button"
                                  isActive={scopedProjectKeys !== null}
                                  aria-label={
                                    scopedProjectKeys
                                      ? `Filter threads by project: ${scopeLabel}`
                                      : "Filter threads by project"
                                  }
                                  className={SIDEBAR_HEADER_ICON_BUTTON_CLASS}
                                />
                              }
                            />
                          }
                        >
                          {scopedProjectGroup ? (
                            <ProjectFavicon
                              environmentId={scopedProjectGroup.environmentId}
                              cwd={scopedProjectGroup.workspaceRoot}
                              className="size-4 shrink-0"
                            />
                          ) : scopedProjectKeys ? (
                            <span className="text-xs font-semibold tabular-nums">
                              {projectScopeKeys.length}
                            </span>
                          ) : (
                            <ListFilterIcon />
                          )}
                          <SidebarHeaderTouchTarget />
                        </TooltipTrigger>
                        <TooltipPopup side="top">
                          {scopedProjectKeys ? `Filtered to ${scopeLabel}` : "Filter by project"}
                        </TooltipPopup>
                      </Tooltip>
                      <MenuPopup align="start" className="w-[min(18rem,var(--available-width))]">
                        <MenuCheckboxItem
                          checked={scopedProjectKeys === null}
                          onCheckedChange={() => setProjectScopeKeys([])}
                          closeOnClick
                          className="h-8 min-h-8 px-1 py-0 text-sm font-medium [&>span:last-child]:flex [&>span:last-child]:min-w-0 [&>span:last-child]:items-center [&>span:last-child]:gap-2"
                        >
                          <FolderIcon className="size-4 shrink-0" />
                          <span className="min-w-0 truncate text-sm">All projects</span>
                        </MenuCheckboxItem>
                        {projectGroups.map((project) => {
                          const scopeKey = project.projectKey;
                          return (
                            <MenuCheckboxItem
                              key={scopeKey}
                              checked={projectScopeKeys.includes(scopeKey)}
                              onCheckedChange={(checked) =>
                                setProjectScopeKeys(
                                  checked
                                    ? [...projectScopeKeys, scopeKey]
                                    : projectScopeKeys.filter((key) => key !== scopeKey),
                                )
                              }
                              closeOnClick={false}
                              className="h-8 min-h-8 px-1 py-0 text-sm font-medium [&>span:last-child]:flex [&>span:last-child]:min-w-0 [&>span:last-child]:items-center [&>span:last-child]:gap-2"
                            >
                              <ProjectFavicon
                                environmentId={project.environmentId}
                                cwd={project.workspaceRoot}
                                className="size-4 shrink-0"
                              />
                              <span className="min-w-0 truncate text-sm">
                                {project.displayName}
                              </span>
                              {project.pinnedAt ? (
                                <PinIcon
                                  aria-label="Pinned project"
                                  className="size-3 shrink-0 text-muted-foreground"
                                />
                              ) : null}
                              <button
                                type="button"
                                aria-label={`Project actions for ${project.displayName}`}
                                title={`Project actions for ${project.displayName}`}
                                className="ml-auto inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-icon-muted outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                  void handleProjectActions(event, project);
                                }}
                              >
                                <EllipsisIcon className="size-3.5" />
                              </button>
                            </MenuCheckboxItem>
                          );
                        })}
                        {archivedProjects.length > 0 ? (
                          <>
                            <MenuSeparator />
                            <MenuGroup>
                              <MenuGroupLabel>Archived projects</MenuGroupLabel>
                              {archivedProjects.map((project) => (
                                <MenuItem
                                  key={getProjectOrderKey(project)}
                                  title={project.workspaceRoot}
                                  onClick={() => void organizeProject(project, { archived: false })}
                                >
                                  <ArchiveRestoreIcon className="size-4 shrink-0" />
                                  <span className="min-w-0 truncate">
                                    Restore {project.title}
                                    {environmentLabelById.size > 1
                                      ? ` · ${environmentLabelById.get(project.environmentId) ?? project.workspaceRoot}`
                                      : ""}
                                  </span>
                                </MenuItem>
                              ))}
                            </MenuGroup>
                          </>
                        ) : null}
                      </MenuPopup>
                    </Menu>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <SidebarMenuButton
                            size="icon"
                            type="button"
                            className={cn(
                              SIDEBAR_HEADER_ICON_BUTTON_CLASS,
                              isSearchingThreads && "hidden",
                            )}
                            onClick={openNewProjectCommandPalette}
                            aria-label="New project"
                          />
                        }
                      >
                        <FolderPlusIcon />
                        <SidebarHeaderTouchTarget />
                      </TooltipTrigger>
                      <TooltipPopup side="top">New project</TooltipPopup>
                    </Tooltip>
                  </>
                ) : null}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <SidebarMenuButton
                        size="icon"
                        type="button"
                        className={SIDEBAR_HEADER_ICON_BUTTON_CLASS}
                        onClick={handleNewThreadClick}
                        disabled={projects.length === 0}
                        aria-label="New thread"
                      />
                    }
                  >
                    <SquarePenIcon />
                    <SidebarHeaderTouchTarget />
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    {newThreadShortcutLabel
                      ? `New thread (${newThreadShortcutLabel})`
                      : "New thread"}
                  </TooltipPopup>
                </Tooltip>
              </div>
            </div>
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1 ps-[calc(var(--sidebar-content-inset)+1px)] pe-[var(--sidebar-content-inset)] pb-1 pt-0">
          {isSearchingThreads && threadSearchResults.length > 0 ? (
            <TooltipProvider
              key="sidebar-thread-search-tooltips-150"
              delay={150}
              closeDelay={0}
              timeout={400}
            >
              <ul
                aria-busy={threadSearch.isPending}
                id="sidebar-thread-search-results"
                role="listbox"
                aria-label="Thread search results"
                className="flex flex-col gap-px"
              >
                {threadSearchResults.map((result, index) => {
                  const { key: threadKey, thread } = result;
                  return (
                    <SidebarV2SearchResultRow
                      key={threadKey}
                      result={result}
                      query={threadSearch.query}
                      isScratch={scratchProjectKeys.has(
                        `${thread.environmentId}:${thread.projectId}`,
                      )}
                      projectCwd={
                        projectCwdByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                      }
                      projectTitle={
                        projectDisplayNameByKey.get(
                          `${thread.environmentId}:${thread.projectId}`,
                        ) ?? null
                      }
                      environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                      providerEntryByInstanceId={providerEntryByInstanceId}
                      isHighlighted={activeSearchResultIndex === index}
                      isRouteActive={routeThreadKey === threadKey}
                      resultId={`sidebar-thread-search-result-${index}`}
                      onHighlight={highlightPointerResult}
                      onSelect={selectThreadSearchResult}
                      onContextMenu={handleThreadContextMenu}
                    />
                  );
                })}
              </ul>
            </TooltipProvider>
          ) : null}
          {isSearchingThreads &&
          (threadSearch.isPending || threadSearch.isPartial || threadSearchResults.length === 0) ? (
            <div
              role="status"
              className="flex flex-col items-center gap-2 px-2 py-4 text-center text-xs text-sidebar-muted-foreground"
            >
              {threadSearch.isPending
                ? "Searching messages…"
                : threadSearch.isPartial
                  ? "Some message results are unavailable"
                  : "No threads found"}
              {threadSearchResults.length === 0 && scopedProjectKeys && !threadSearch.isPending ? (
                <button
                  type="button"
                  className="text-sidebar-foreground hover:underline"
                  onClick={() => setProjectScopeKeys([])}
                >
                  Show all projects
                </button>
              ) : null}
            </div>
          ) : null}
          {!isSearchingThreads ? (
            <TooltipProvider
              key="sidebar-thread-tooltips-150"
              delay={150}
              closeDelay={0}
              timeout={400}
            >
              <ul
                ref={attachListAutoAnimateRef}
                {...reorderHandlers}
                role="list"
                className={cn("flex flex-col gap-px", sidebarListItemCount > 0 && "flex-1")}
              >
                {(() => {
                  const renderThreadRow = (
                    thread: EnvironmentThreadShell,
                    section: "pinned" | "active" | "working" | "snoozed" | "settled",
                  ) => {
                    const threadKey = scopedThreadKey(
                      scopeThreadRef(thread.environmentId, thread.id),
                    );
                    // Working rows retain their live card when the shelf is open.
                    const isCard =
                      section === "active" || section === "pinned" || section === "working";
                    const rowVariant = isCard ? "card" : "slim";
                    return (
                      <SidebarV2Row
                        // Keyed per variant on purpose: when a thread settles,
                        // the card fades out in place and the slim row fades
                        // in at its settled position instead of one element
                        // FLIP-sliding through every row in between (rows here
                        // are translucent, so a crossing row reads as text
                        // painted over text).
                        key={`${threadKey}:${rowVariant}`}
                        thread={thread}
                        isScratch={scratchProjectKeys.has(
                          `${thread.environmentId}:${thread.projectId}`,
                        )}
                        variant={rowVariant}
                        rowLayout={isCard ? rowLayout : undefined}
                        // Snoozed rows wake; settled rows un-settle (explicit
                        // settles clear the override, auto-settled rows get
                        // pinned active); cards settle.
                        variantAction={
                          section === "snoozed"
                            ? "unsnooze"
                            : section === "settled"
                              ? "unsettle"
                              : "settle"
                        }
                        settlementSupported={
                          serverConfigs.get(thread.environmentId)?.environment.capabilities
                            .threadSettlement === true
                        }
                        snoozeSupported={
                          serverConfigs.get(thread.environmentId)?.environment.capabilities
                            .threadSnooze === true
                        }
                        pinningSupported={
                          serverConfigs.get(thread.environmentId)?.environment.capabilities
                            .threadPinning === true
                        }
                        groupId={
                          groupEnvironmentId === thread.environmentId ? thread.group?.id : undefined
                        }
                        orderSection={
                          (section === "active" || section === "pinned") &&
                          serverConfigs.get(thread.environmentId)?.environment.capabilities
                            .threadOrdering === true
                            ? section
                            : null
                        }
                        isPinned={section === "pinned"}
                        snoozeWakeLabelText={
                          section === "snoozed" && thread.snoozedUntil != null
                            ? snoozeWakeLabel(thread.snoozedUntil, {
                                now: new Date().toISOString(),
                              })
                            : null
                        }
                        // All sections: a woken thread can classify straight
                        // into the settled tail (PR merged while snoozed), and
                        // the wake signal must survive the trip. Still-snoozed
                        // rows resolve to null on their own.
                        wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                        isActive={routeThreadKey === threadKey}
                        jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
                        currentEnvironmentId={primaryEnvironmentId}
                        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                        projectCwd={
                          projectCwdByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                        }
                        projectTitle={
                          projectDisplayNameByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          ) ?? null
                        }
                        providerEntryByInstanceId={providerEntryByInstanceId}
                        timestampFormat={timestampFormat}
                        onThreadClick={handleThreadClick}
                        onThreadActivate={navigateToThread}
                        onStartRename={startThreadRename}
                        onRenameTitleChange={setRenamingTitle}
                        onCommitRename={commitThreadRename}
                        onCancelRename={cancelThreadRename}
                        isRenaming={renamingThreadKey === threadKey}
                        renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                        onContextMenu={handleThreadContextMenu}
                        onSettle={attemptSettle}
                        onUnsettle={attemptUnsettle}
                        onSnooze={attemptSnooze}
                        onUnsnooze={attemptUnsnooze}
                        onUnpin={attemptUnpin}
                        onAcknowledgeWoke={acknowledgeWoke}
                      />
                    );
                  };
                  // Pinned block: full cards above the inbox, closed by a
                  // thin divider (the pin glyphs carry the meaning, so no
                  // header text). Vanishes entirely at count 0.
                  const renderShelfItem = (item: ShelfItem, section: keyof typeof shelves) =>
                    "heading" in item ? (
                      <SidebarThreadGroup
                        key={section + ":group:" + item.heading.id}
                        item={item}
                        onToggle={groups.toggle}
                        onMenu={groups.openMenu}
                      />
                    ) : (
                      renderThreadRow(item, section)
                    );
                  const items: ReactNode[] = shelves.pinned.map((item) =>
                    renderShelfItem(item, "pinned"),
                  );
                  if (pinnedThreads.length > 0) {
                    items.push(
                      <li
                        key="pinned-divider"
                        aria-hidden
                        data-testid="sidebar-v2-pinned-divider"
                        className="mx-2.5 my-1.5 h-px list-none bg-sidebar-border/60"
                      />,
                    );
                  }
                  for (const item of shelves.active) items.push(renderShelfItem(item, "active"));
                  // The first section header takes the free space above it,
                  // so on a short list the sections sit at the bottom.
                  const firstShelf = resolveFirstSidebarShelf({
                    working: workingThreads.length,
                    snoozed: snoozedThreads.length,
                    settled: settledCount,
                  });
                  if (workingThreads.length > 0) {
                    items.push(
                      <SidebarSectionHeader
                        key="working-shelf-header"
                        section="working"
                        label="Working"
                        count={workingThreads.length}
                        expanded={workingShelfExpanded}
                        onToggle={toggleWorkingShelf}
                        className={cn(firstShelf === "working" && "mt-auto")}
                      />,
                    );
                    for (const item of shelves.working)
                      items.push(renderShelfItem(item, "working"));
                  }
                  // Snoozed shelf: between the inbox and Settled — out of the
                  // way, never gone. The header always renders while anything
                  // is snoozed (the count is the whole footprint when
                  // collapsed); rows only when expanded. Vanishes entirely at
                  // count 0.
                  if (snoozedThreads.length > 0) {
                    items.push(
                      <SidebarSectionHeader
                        key="snoozed-shelf-header"
                        section="snoozed"
                        label="Snoozed"
                        count={snoozedThreads.length}
                        expanded={snoozedShelfExpanded}
                        onToggle={toggleSnoozedShelf}
                        className={cn(firstShelf === "snoozed" && "mt-auto")}
                      />,
                    );
                    for (const item of shelves.snoozed)
                      items.push(renderShelfItem(item, "snoozed"));
                  }
                  if (settledCount > 0) {
                    items.push(
                      <SidebarSectionHeader
                        key="settled-shelf-header"
                        section="settled"
                        label="Settled"
                        count={settledCount}
                        expanded={settledShelfExpanded}
                        onToggle={toggleSettledShelf}
                        className={cn(firstShelf === "settled" && "mt-auto")}
                      />,
                    );
                  }
                  for (const item of shelves.settled) items.push(renderShelfItem(item, "settled"));
                  return items;
                })()}
                {settledShelfExpanded && hiddenSettledCount > 0 ? (
                  <li className="list-none">
                    <button
                      type="button"
                      disabled={olderSettledShelf.loading}
                      onClick={() => {
                        olderSettledShelf.retry();
                        showMoreSettled();
                      }}
                      className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground/55 hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <PlusIcon aria-hidden className="size-4 shrink-0" />
                      {olderSettledShelf.loading
                        ? "Loading"
                        : olderSettledShelf.failed
                          ? "Could not load older threads. Retry"
                          : `Show ${Math.min(hiddenSettledCount, SETTLED_TAIL_PAGE_COUNT)} more`}
                    </button>
                  </li>
                ) : null}
              </ul>
            </TooltipProvider>
          ) : null}
          {!isSearchingThreads && sidebarListItemCount === 0 ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>No projects yet</span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-[11px] font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    Add project
                  </button>
                </>
              ) : scopedProjectKeys ? (
                <>
                  <span>
                    {scopedProjectGroup
                      ? `No threads in ${scopeLabel} yet`
                      : "No threads in these projects yet"}
                  </span>
                  <button
                    type="button"
                    className="text-sidebar-foreground hover:underline"
                    onClick={() => setProjectScopeKeys([])}
                  >
                    Show all projects
                  </button>
                </>
              ) : (
                "No threads yet"
              )}
            </div>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      {groups.dialog}
      <Dialog
        open={projectActionsTarget !== null}
        onOpenChange={(open) => {
          if (!open) setProjectActionsTarget(null);
        }}
      >
        <DialogPopup className="max-w-xl">
          <DialogHeader className="gap-3 pb-1!">
            <DialogTitle className="text-balance">Project settings</DialogTitle>
            <DialogDescription className="sr-only">
              Manage project names, grouping rules, and environments.
            </DialogDescription>
            <div className="grid gap-1.5 text-base text-muted-foreground">
              {projectActionsTarget?.memberProjects.map((member) => (
                <div key={member.physicalProjectKey} className="flex min-w-0 items-center gap-3">
                  <span className="flex min-w-0 items-center gap-1">
                    <FolderIcon className="size-3.5 shrink-0 opacity-60" />
                    <span className="min-w-0 truncate font-mono">{member.workspaceRoot}</span>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      className="size-4 shrink-0 rounded-sm"
                      aria-label="Copy project path"
                      title="Copy project path"
                      onClick={() =>
                        copyPathToClipboard(member.workspaceRoot, { path: member.workspaceRoot })
                      }
                    >
                      <CopyIcon className="size-3.5" />
                    </Button>
                  </span>
                  <span className="flex min-w-0 shrink-0 items-center gap-1">
                    <ServerIcon className="size-3.5 shrink-0 opacity-60" />
                    <span className="min-w-0 truncate">
                      {member.environmentLabel ?? "Current environment"}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </DialogHeader>
          <DialogPanel className="p-0">
            <div className="divide-y divide-border/60">
              {projectActionsTarget?.memberProjects.map((member) => (
                <section
                  key={member.physicalProjectKey}
                  className="grid min-w-0 gap-5 px-6 pb-5 pt-2 sm:gap-4 sm:pb-4 sm:pt-2"
                >
                  <div className="grid gap-4 sm:grid-cols-2 sm:gap-3">
                    <label className="grid min-w-0 gap-1.5">
                      <span className="font-medium text-foreground">Project name</span>
                      <Input
                        key={`${member.physicalProjectKey}:${member.title}`}
                        aria-label={`Project name in ${member.environmentLabel ?? "current environment"}`}
                        defaultValue={member.title}
                        onBlur={(event) => {
                          void renameProjectMember(member, event.currentTarget.value);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                      />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                      <span className="font-medium text-foreground">Grouping rule</span>
                      <Select
                        value={
                          projectGroupingSettings.sidebarProjectGroupingOverrides?.[
                            deriveProjectGroupingOverrideKey(member)
                          ] ?? "inherit"
                        }
                        onValueChange={(value) => {
                          if (
                            value === "inherit" ||
                            value === "repository" ||
                            value === "repository_path" ||
                            value === "separate"
                          ) {
                            updateProjectGroupingPreference(member, value);
                          }
                        }}
                      >
                        <SelectTrigger
                          className="w-full sm:min-h-7.5"
                          aria-label={`Grouping rule for ${member.environmentLabel ?? "current environment"}`}
                        >
                          <SelectValue>
                            {(() => {
                              const selection =
                                projectGroupingSettings.sidebarProjectGroupingOverrides?.[
                                  deriveProjectGroupingOverrideKey(member)
                                ] ?? "inherit";
                              return selection === "inherit"
                                ? `Default (${PROJECT_GROUPING_MODE_LABELS[projectGroupingSettings.sidebarProjectGroupingMode]})`
                                : PROJECT_GROUPING_MODE_LABELS[selection];
                            })()}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          <SelectItem hideIndicator value="inherit">
                            Use global default
                          </SelectItem>
                          <SelectItem hideIndicator value="repository">
                            {PROJECT_GROUPING_MODE_LABELS.repository}
                          </SelectItem>
                          <SelectItem hideIndicator value="repository_path">
                            {PROJECT_GROUPING_MODE_LABELS.repository_path}
                          </SelectItem>
                          <SelectItem hideIndicator value="separate">
                            {PROJECT_GROUPING_MODE_LABELS.separate}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </label>
                  </div>
                  <div className="grid gap-1.5">
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void organizeProject(member, { pinned: !member.pinnedAt })}
                      >
                        <PinIcon />
                        {member.pinnedAt ? "Unpin project" : "Pin project"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void organizeProject(member, { archived: true })}
                      >
                        <ArchiveIcon />
                        Archive project
                      </Button>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Archiving hides this project's threads. Running work continues. Restore the
                      project from the sidebar project filter.
                    </p>
                  </div>
                  {projectActionsTarget.memberProjects.length > 1 ? (
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive-foreground hover:bg-destructive/8 hover:text-destructive-foreground"
                        onClick={() => {
                          const projectGroup = projectActionsTarget;
                          setProjectActionsTarget(null);
                          void handleRemoveProjectMembers(projectGroup, [member]);
                        }}
                      >
                        <Trash2Icon />
                        Remove project
                      </Button>
                    </div>
                  ) : null}
                </section>
              ))}
            </div>
            {projectActionsTarget && projectActionsTarget.memberProjects.length > 1 ? (
              <div className="flex flex-col gap-3 border-t border-border/60 bg-muted/32 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-base font-medium text-foreground sm:text-sm">
                    Remove this project everywhere
                  </p>
                  <p className="text-base text-pretty text-muted-foreground sm:text-sm">
                    Deletes all grouped entries and their conversation history.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="destructive-outline"
                  className="shrink-0"
                  onClick={() => {
                    const projectGroup = projectActionsTarget;
                    setProjectActionsTarget(null);
                    void handleRemoveProjectMembers(projectGroup, projectGroup.memberProjects);
                  }}
                >
                  <Trash2Icon />
                  Remove all entries
                </Button>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter
            variant="bare"
            className={cn(
              projectActionsTarget?.memberProjects.length === 1 && "sm:justify-between",
            )}
          >
            {projectActionsTarget?.memberProjects.length === 1 ? (
              <Button
                variant="destructive-outline"
                onClick={() => {
                  const projectGroup = projectActionsTarget;
                  setProjectActionsTarget(null);
                  void handleRemoveProjectMembers(projectGroup, projectGroup.memberProjects);
                }}
              >
                <Trash2Icon />
                Remove project
              </Button>
            ) : null}
            <Button onClick={() => setProjectActionsTarget(null)}>Close</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <SidebarChromeFooter />
    </>
  );
}
