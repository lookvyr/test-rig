import { threadKey as requestThreadKey } from "@t3tools/client-runtime/state/entities";
import { threadContextRecord } from "../lib/composerContextRecords";
import { ShipWheelIcon } from "lucide-react";
import {
  captainMenuState,
  composerQuestions,
  pickCaptainRequest,
} from "@t3tools/client-runtime/state/captain";
import { useCaptainActivityStore } from "../captainActivityStore";
import { useSetThreadCaptain } from "../hooks/useSetThreadCaptain";
import { CaptainRequests, focusCaptainRequest } from "./chat/CaptainRequests";
import { CaptainThreadsPanel } from "./chat/CaptainThreadsPanel";
import { ThreadDetailsCard } from "./chat/ThreadDetailsCard";
import { CaptainWorkerBar } from "./chat/CaptainWorkerBar";
import { CaptainStatusLine } from "./chat/CaptainStatusLine";
import { ChildThreadApprovals } from "./chat/ChildThreadApprovals";
import {
  WorktreeRepositoriesControl,
  resolveWorktreeRepositoryPaths,
} from "./WorktreeRepositoriesControl";
import {
  DEFAULT_WORKTREE_REPOSITORY_CHOICE,
  useWorktreeRepositoryChoiceStore,
} from "../worktreeRepositoryChoiceStore";
import {
  answerShownApprovalsWithMessage,
  draftAttachmentLists,
  draftAttachmentListsChanged,
} from "./chat/composerApprovalRedirect";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import * as Option from "effect/Option";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { useContext } from "react";
import { AttachmentFilePreview } from "./files/AttachmentFilePreview";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useThreadDetailsStore } from "../threadDetailsStore";
import { useClosedViewStore } from "../closedViewStore";
import { planNextReopen, reopenClosedView } from "../reopenClosedView";
import { useBrowserProfiles } from "../browser/browserDefaults";
import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import { previewBridge } from "./preview/previewBridge";
import { pendingWorktreeSetup } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveVisibleWorktreeSetup, resolveWorktreeSetupProgress } from "./ChatView.logic";
import { worktreeSetupAgentStarted } from "@t3tools/client-runtime/worktree-setup";
import type { WorktreeSetupSnapshot, OrchestrationV2ConversationMessage } from "@t3tools/contracts";
import { loadDiffPanel } from "./diffPanelLoader";
import { DiffPanelPlaceholder } from "./DiffPanelShell";
import { ChatCanvas } from "./chat/ChatCanvas";
import { ThreadDetailsPanel } from "./chat/ThreadDetailsPanel";
import { usageLimitRecoveryBannerItem } from "./chat/UsageLimitRecoveryBanner";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { OrchestrationMessageContext } from "@t3tools/contracts";
import {
  canRunIdleThreadCommand,
  canSendThreadFollowUp,
  resolveLatestForkTarget,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  armFreshSession,
  disarmFreshSession,
  readFreshSession,
  useFreshSession,
} from "./chat/freshSession";
import { usePullRequestDraftWorkspace } from "../hooks/usePullRequestDraftWorkspace";
import { useScratchDraftWorkspace } from "../hooks/useScratchDraftWorkspace";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { useThreadPullRequest } from "../hooks/useThreadPullRequest";
import { usePreviewSession } from "./preview/usePreviewSession";
import {
  type RuntimeRequestId,
  DEFAULT_MODEL,
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type ProjectScript,
  type ProjectId,
  type ProviderApprovalDecision,
  type PreviewAnnotationPayload,
  ProviderInstanceId,
  type ServerProvider,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
  type ThreadId,
  type RunId,
  type KeybindingCommand,
  ProviderInteractionMode,
  RuntimeMode,
  TerminalOpenInput,
} from "@t3tools/contracts";
import {
  connectionStatusTitle,
  type EnvironmentConnectionPresentation,
} from "@t3tools/client-runtime/connection";
import {
  effectiveSnoozed,
  isIndefiniteSnooze,
  snoozeWakeLabel,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import { useNowMinute } from "../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "../timestampFormat";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  createModelSelection,
  formatModelSlugName,
  resolveSelectableModel,
} from "@t3tools/shared/model";
import { CHAT_LIST_ANCHOR_OFFSET } from "@t3tools/shared/chatList";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  resolveProjectScripts,
} from "@t3tools/shared/projectScripts";
import { truncate } from "@t3tools/shared/String";
import { nextTerminalId, resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabels";
import { useAtomValue } from "@effect/atom-react";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { isElectron } from "../env";
import { hasOpenContextMenu, readLocalApi } from "../localApi";
import { useDiffPanelStore } from "../diffPanelStore";
import { useJiraEnabled } from "../state/jira";
import { ThreadIssuesPanel } from "./jira/ThreadIssuesPanel";
import { openThreadIssues } from "./jira/threadIssues";
import { ThreadPullRequestsPanel } from "./pull-requests/ThreadPullRequestsPanel";
import {
  parseCaptainCommand,
  parseSideChatCommand,
  parseStandaloneComposerSlashCommand,
} from "../composer-logic";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  isBlockingUserInput,
  derivePhase,
  selectThreadMessages,
  deriveActiveWorkStartedAt,
  findLatestProposedPlan,
  hasActionableProposedPlan,
  isLatestRunSettled,
} from "../session-logic";
import { type LegendListRef } from "@legendapp/list/react";
import { getAnchoredTurnMetrics } from "./chat/timelineScrollAnchoring";
import { useTimelineScroll } from "./chat/useTimelineScroll";
import { usePendingUserInput, clearPendingUserInputDrafts } from "./chat/usePendingUserInput";
import { AsyncUserInputPanel } from "./chat/AsyncUserInputPanel";
import { useUiStateStore } from "../uiStateStore";
import {
  buildPlanImplementationThreadTitle,
  buildPlanImplementationPrompt,
  resolvePlanFollowUpSubmission,
} from "../proposedPlan";
import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_THREAD_TERMINAL_ID,
  MAX_TERMINALS_PER_GROUP,
  type ChatMessage,
  type TurnDiffSummary,
} from "../types";
import { useTheme } from "../hooks/useTheme";
import { useTurnDiffSummaries } from "../hooks/useTurnDiffSummaries";
import { isCommandPaletteOpen, onStepComposerEffort } from "../commandPaletteBus";
import { useMediaQuery } from "../hooks/useMediaQuery";
import {
  RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY,
  RIGHT_PANEL_SHEET_LAYER,
} from "../rightPanelLayout";
import {
  fileSurfaceId,
  hostRightPanel,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  type RightPanelSurface,
  useRightPanelStore,
} from "../rightPanelStore";
import { setActivePreviewTab, useThreadPreviewState } from "../previewStateStore";
import { addBrowserSurface } from "./preview/addBrowserSurface";
import { closePreviewSession } from "./preview/closePreviewSession";
import { ThreadPreviewMiniPlayer } from "./preview/ThreadPreviewMiniPlayer";
import { subscribePreviewAction } from "./preview/previewActionBus";
import { getConfiguredPreviewUrls } from "./preview/previewEmptyStateLogic";
import {
  selectThreadPreviewMiniPlayer,
  usePreviewMiniPlayerStore,
} from "../previewMiniPlayerStore";
import { RightPanelTabs } from "./RightPanelTabs";
import { requestSideChatSend, SideChatPanel } from "./chat/SideChatPanel";
import { ThreadRelationshipsPanel } from "./chat/ThreadRelationshipsControl";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";
import { deriveProviderInstanceEntries, shouldShowInstanceBadge } from "../providerInstances";
import { isProviderNativeSubagentThread, canManageIssueLinks } from "@t3tools/contracts";
import {
  derivePendingThreadRequests,
  questionAnswerModel,
} from "@t3tools/client-runtime/state/threadRequests";
import {
  deriveThreadActivityRun,
  deriveThreadRuntime,
  deriveRunlessWorkStartedAt,
  deriveProviderSubagentStatus,
  deriveReportedModelSelection,
  formatModelSelectionEffort,
  presentPendingBackgroundWork,
} from "@t3tools/client-runtime/state/threadExecution";

import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";
import { BranchToolbar, type BranchToolbarProps } from "./BranchToolbar";
import {
  isTerminalFindShortcut,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../keybindings";
import ThreadTerminalDrawer from "./ThreadTerminalDrawer";
import {
  AlarmClockIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  GitBranchIcon,
  WifiOffIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { recoverFailedSend } from "./chat/draftRecoveryNotice";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { decodeProjectScriptKeybindingRule } from "~/lib/projectScriptKeybindings";
import { type NewProjectScriptInput } from "./ProjectScriptsControl";
import {
  buildProjectScript,
  commandForProjectScript,
  nextProjectScriptId,
  projectScriptIdFromCommand,
  releaseClaimedRoles,
} from "~/projectScripts";
import { newDraftId, newMessageId, newThreadId } from "~/lib/utils";
import { resolveSelectableProvider } from "../providerModels";
import { NO_PROVIDER_MODEL_SELECTION } from "../providerInstances";
import { getClientSettings, useClientSettings, useEnvironmentSettings } from "../hooks/useSettings";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useThreadActionMenu } from "../hooks/useThreadActionMenu";
import { THREAD_ACTION_SHORTCUTS } from "./threadActionMenu.logic";
import { resolveAppModelSelectionForInstance } from "../modelSelection";
import { COMPACT_COMMAND_PATTERN } from "../lib/compactBeforeSend";
import { deriveThreadContextWindow } from "../lib/contextWindow";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { getTerminalFocusOwner, useTerminalFocusStore } from "../lib/terminalFocus";
import { useTerminalClose, type CloseTerminals } from "../hooks/useTerminalClose";
import type { TerminalCloseSource, TerminalCloseTargets } from "../lib/terminalClose";
import { preventRepeatedTerminalCloseShortcut } from "../lib/terminalCloseShortcut";
import { resolveNewDraftStartFromOrigin } from "../lib/chatThreadActions";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "../logicalProject";
import { buildDraftThreadRouteParams, buildThreadRouteParams } from "../threadRoutes";
import {
  type ComposerImageAttachment,
  createEmptyThreadDraft,
  type DraftThreadEnvMode,
  useComposerDraftStore,
  type DraftId,
  resolvePickedModelSelection,
} from "../composerDraftStore";
import {
  formatTerminalContextLabel,
  type TerminalContextDraft,
  type TerminalContextSelection,
} from "../lib/terminalContext";
import { type ElementContextDraft, formatElementContextLabel } from "../lib/elementContext";
import { type ReviewCommentContext } from "../reviewCommentContext";
import { environmentCatalog } from "../connection/catalog";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useKnownTerminalSessions, useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useEnvironmentQuery } from "../state/query";
import { projectEnvironment } from "../state/projects";
import {
  primaryServerAvailableEditorsAtom,
  primaryServerKeybindingsAtom,
  primaryServerSettingsAtom,
  serverEnvironment,
} from "../state/server";
import { terminalEnvironment } from "../state/terminal";
import {
  threadEnvironment,
  useEnvironmentThread,
  useThreadFamily,
  environmentThreadDetails,
  environmentThreadShells,
} from "../state/threads";
import { claimThreadOpen } from "@t3tools/client-runtime/state/thread-search";

import { vcsEnvironment } from "../state/vcs";
import { useEnvironments, usePrimaryEnvironment } from "../state/environments";
import {
  useProject,
  useProjects,
  useThread,
  useThreadRefs,
  useThreadShells,
  useThreadShell,
  readThreadShell,
  readProject,
} from "../state/entities";
import { environmentShell, useEnvironmentShellHasSnapshot } from "../state/shell";
import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";
import { useLocalDispatchState } from "./chat/useLocalDispatchState";
import { usePersistThreadSettings } from "./chat/usePersistThreadSettings";
import {
  formatOutgoingPrompt,
  serializeComposerPrompt,
  prepareComposerMessage,
} from "./chat/composerMessage";
import { DraftGroup } from "./chat/DraftGroup";
import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";
import { ComposerContextPermissions } from "./ComposerContextPermissions";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import { PullRequestThreadDialog } from "./PullRequestThreadDialog";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { ChatHeader } from "./chat/ChatHeader";
import { PanelLayoutControls, RightPanelMaximizeControl } from "./chat/PanelLayoutControls";
import { type ExpandedImagePreview } from "./chat/ExpandedImagePreview";
import { NoActiveThreadState } from "./NoActiveThreadState";
import {
  resolveEffectiveEnvMode,
  resolveLocalCheckoutBranchMismatch,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
} from "./BranchToolbar.logic";
import {
  getProviderStatusBannerKey,
  ProviderStatusBanner,
  shouldShowProviderStatusBanner,
} from "./chat/ProviderStatusBanner";
import { ThreadErrorBanner } from "./chat/ThreadErrorBanner";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { ThreadNow, ThreadStatusLine } from "./chat/ThreadNow";
import { backgroundWorkNowItem, goalNowItem } from "./chat/ThreadNowItems";
import { presentProviderGoal } from "@t3tools/client-runtime/state/thread-execution";
import {
  DRAFT_HERO_TRANSITION_ANIMATION_ID,
  DRAFT_HERO_TRANSITION_DURATION_MS,
  DRAFT_HERO_TRANSITION_EASING,
  MOBILE_COMPOSER_VIEW_TRANSITION_NAME,
  MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME,
  runMobileComposerTransition,
} from "./chat/draftHeroTransition";
import {
  MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
  branchMismatchKey,
  buildExpiredTerminalContextToastCopy,
  buildLocalDraftThread,
  buildLoadingThreadFromShell,
  buildRunningThreadTurnInterruptInput,
  buildThreadTurnInterruptInput,
  collectUserMessageBlobPreviewUrls,
  deriveComposerSendState,
  dismissBranchMismatchForSession,
  isBranchMismatchDismissedForSession,
  shouldShowBranchMismatchBanner,
  getStartedThreadModelChangeBlockReason,
  getThreadVisitTimestamp,
  LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
  LastInvokedScriptByProjectSchema,
  PullRequestDialogState,
  readFileAsDataUrl,
  reconcileMountedTerminalThreadIds,
  resolveComposerRuntimeMode,
  resumableThreadRunId,
  resolveSendEnvMode,
  revokeBlobPreviewUrl,
  revokeUserMessagePreviewUrls,
  shouldWriteThreadErrorToCurrentServerThread,
  startNewThreadForProject,
  waitForStartedServerThread,
} from "./ChatView.logic";
import { type ThreadSyncPhase, resolveThreadSyncPhase } from "../threadSync";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import {
  type ComposerHandleRef,
  ComposerHandleContext,
  useComposerHandleContext,
} from "../composerHandleContext";
import { sanitizeThreadErrorMessage } from "~/rpc/transportError";
import { RightPanelSheet } from "./RightPanelSheet";
import { previewEnvironment } from "../state/preview";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "./ui/button";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import {
  buildVersionMismatchDismissalKey,
  dismissVersionMismatch,
  isVersionMismatchDismissed,
  resolveServerConfigVersionMismatch,
  versionMismatchGuidance,
} from "../versionSkew";
import { useMessagesWithImages } from "./chat/useMessagesWithImages";
import { useThreadTimeline } from "./chat/useThreadTimeline";
import { getTriggerDisplayModelName } from "./chat/providerIconUtils";

const IMAGE_ONLY_BOOTSTRAP_PROMPT =
  "[User attached one or more images without additional text. Respond using the conversation context and the attached image(s).]";
const EMPTY_PROVIDERS: ServerProvider[] = [];
const NO_PROJECT_SCRIPTS: ReadonlyArray<ProjectScript> = [];
const EMPTY_PROVIDER_SKILLS: ServerProvider["skills"] = [];
function useDraftHeroLayoutTransition(isDraftHeroState: boolean) {
  const transitionGroupRef = useRef<HTMLDivElement | null>(null);
  const composerAnchorRef = useRef<HTMLDivElement | null>(null);
  const previousStateRef = useRef(isDraftHeroState);
  const previousComposerRectRef = useRef<DOMRect | null>(null);
  const animationRef = useRef<Animation | null>(null);
  const attachTransitionGroupRef = (element: HTMLDivElement | null) => {
    transitionGroupRef.current = element;
  };
  const attachComposerAnchorRef = (element: HTMLDivElement | null) => {
    composerAnchorRef.current = element;
  };
  const captureComposerRect = () => {
    previousComposerRectRef.current = composerAnchorRef.current?.getBoundingClientRect() ?? null;
  };

  useLayoutEffect(() => {
    const transitionGroup = transitionGroupRef.current;
    const nextComposerRect = composerAnchorRef.current?.getBoundingClientRect() ?? null;
    const stateChanged = previousStateRef.current !== isDraftHeroState;
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const mobileComposerTransitionActive =
      typeof document !== "undefined" &&
      document.documentElement.dataset.mobileComposerRouteTransition === "true";

    animationRef.current?.cancel();
    animationRef.current = null;

    const previousComposerRect = previousComposerRectRef.current;
    if (
      stateChanged &&
      !prefersReducedMotion &&
      !mobileComposerTransitionActive &&
      transitionGroup &&
      previousComposerRect &&
      nextComposerRect &&
      typeof transitionGroup.animate === "function"
    ) {
      const translateX = previousComposerRect.left - nextComposerRect.left;
      const translateY = previousComposerRect.top - nextComposerRect.top;
      if (Math.abs(translateX) >= 0.5 || Math.abs(translateY) >= 0.5) {
        const animation = transitionGroup.animate(
          [
            { transform: `translate3d(${translateX}px, ${translateY}px, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          {
            duration: DRAFT_HERO_TRANSITION_DURATION_MS,
            easing: DRAFT_HERO_TRANSITION_EASING,
          },
        );
        animation.id = DRAFT_HERO_TRANSITION_ANIMATION_ID;
        animationRef.current = animation;
        void animation.finished
          .catch(() => undefined)
          .then(() => {
            if (animationRef.current !== animation) {
              return;
            }
            animationRef.current = null;
          });
      }
    }

    previousStateRef.current = isDraftHeroState;
    previousComposerRectRef.current = nextComposerRect;
  }, [isDraftHeroState]);

  return [attachTransitionGroupRef, attachComposerAnchorRef, captureComposerRect] as const;
}
const PreviewPanel = lazy(() =>
  import("./preview/PreviewPanel").then((module) => ({ default: module.PreviewPanel })),
);
const DiffPanel = lazy(loadDiffPanel);
const FilePreviewPanel = lazy(() => import("./files/FilePreviewPanel"));
const EMPTY_PENDING_FILE_SURFACE_IDS: ReadonlySet<string> = new Set();
const TYPE_TO_FOCUS_EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
].join(",");
const TYPE_TO_FOCUS_INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
].join(",");
const TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR = [
  '[data-slot="dialog"]',
  '[data-slot="dialog-popup"]',
  '[role="alertdialog"]',
  "dialog[open]",
  '[data-slot="menu-popup"]',
  '[data-slot="select-popup"]',
  '[data-slot="popover-popup"]',
  '[data-slot="combobox-popup"]',
  '[data-slot="autocomplete-popup"]',
].join(",");

type EnvironmentUnavailableState = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: EnvironmentConnectionPresentation;
};

function eventPathContainsSelector(event: Event, selector: string): boolean {
  const path = event.composedPath();
  if (path.length === 0 && event.target) {
    path.push(event.target);
  }
  return path.some((target) => target instanceof Element && target.closest(selector));
}

function shouldTypeToFocusComposer(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (event.key.length !== 1) return false;

  // Keep private-card typing out of the persisted composer draft.
  if (eventPathContainsSelector(event, '[data-v2-item-type="secret_request"]')) return false;
  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_EDITABLE_SELECTOR)) return false;
  if (eventPathContainsSelector(event, TYPE_TO_FOCUS_INTERACTIVE_SELECTOR)) return false;
  if (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)) return false;

  return true;
}

// Read the selection at send time, including edits made while a question was pending.
function selectedComposerModel(ref: ComposerHandleRef) {
  return ref.current?.getSendContext().selectedModelSelection;
}

const SCRIPT_TERMINAL_COLS = 120;
const SCRIPT_TERMINAL_ROWS = 30;

type ChatViewProps =
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      threadSyncPhase?: ThreadSyncPhase | null;
      routeKind: "server";
      workerHost?: { threadRef: ScopedThreadRef; focus: () => void };
      draftId?: never;
    }
  | {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      onDiffPanelOpen?: () => void;
      reserveTitleBarControlInset?: boolean;
      forceExpandedMobileComposer?: boolean;
      threadSyncPhase?: never;
      routeKind: "draft";
      draftId: DraftId;
    };

interface TerminalLaunchContext {
  threadId: ThreadId;
  cwd: string;
  worktreePath: string | null;
}

type PersistentTerminalLaunchContext = Pick<TerminalLaunchContext, "cwd" | "worktreePath">;

/** Same terminal ids (order ignored) — avoids reconcile when only server session ordering differs. */
function terminalIdListsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  if (left.length === 0) {
    return true;
  }
  const sortedLeft = left.toSorted((a, b) => a.localeCompare(b));
  const sortedRight = right.toSorted((a, b) => a.localeCompare(b));
  for (let index = 0; index < sortedLeft.length; index += 1) {
    if (sortedLeft[index] !== sortedRight[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Server knows about fewer sessions than the client, but every server id still exists locally.
 * Typical right after `terminal.open`: known-session list lags; reconciling would drop the new id
 * and later re-add it as a separate group (no split layout).
 */
function serverTerminalIdsStrictSubsetOfClient(
  serverIds: readonly string[],
  clientIds: readonly string[],
): boolean {
  if (serverIds.length >= clientIds.length || clientIds.length === 0) {
    return false;
  }
  const clientSet = new Set(clientIds);
  for (const id of serverIds) {
    if (!clientSet.has(id)) {
      return false;
    }
  }
  return true;
}

interface PersistentThreadTerminalDrawerProps {
  closeTerminals: CloseTerminals;
  threadRef: { environmentId: EnvironmentId; threadId: ThreadId };
  threadId: ThreadId;
  visible: boolean;
  launchContext: PersistentTerminalLaunchContext | null;
  focusRequestId: number;
  suppressAutoFocus: boolean;
  splitShortcutLabel: string | undefined;
  splitVerticalShortcutLabel: string | undefined;
  newShortcutLabel: string | undefined;
  closeShortcutLabel: string | undefined;
  keybindings: ResolvedKeybindingsConfig;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
}

const PersistentThreadTerminalDrawer = memo(function PersistentThreadTerminalDrawer({
  closeTerminals,
  threadRef,
  threadId,
  visible,
  launchContext,
  focusRequestId,
  suppressAutoFocus,
  splitShortcutLabel,
  splitVerticalShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
  keybindings,
  onAddTerminalContext,
}: PersistentThreadTerminalDrawerProps) {
  const openTerminal = useAtomCommand(terminalEnvironment.open, "terminal open");
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  const serverThread = useThread(threadRef, { waitForShell: draftThread !== null });
  const projectRef = serverThread
    ? scopeProjectRef(serverThread.environmentId, serverThread.projectId)
    : draftThread
      ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
      : null;
  const project = useProject(projectRef);
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId,
  });
  const panelSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const panelTerminalIds = useMemo(
    () =>
      new Set(
        panelSurfaces.flatMap((surface) =>
          surface.kind === "terminal" ? surface.terminalIds : [],
        ),
      ),
    [panelSurfaces],
  );
  const drawerTerminalSessions = useMemo(
    () =>
      knownTerminalSessions.filter((session) => !panelTerminalIds.has(session.target.terminalId)),
    [knownTerminalSessions, panelTerminalIds],
  );
  const terminalLabelsById = useMemo(() => {
    const next = new Map<string, string>();
    for (const session of drawerTerminalSessions) {
      next.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary),
      );
    }
    return next;
  }, [drawerTerminalSessions]);
  const terminalLaunchLocationsById = useMemo(() => {
    const next = new Map<
      string,
      {
        readonly cwd: string;
        readonly worktreePath: string | null;
        readonly runtimeEnv: Record<string, string>;
      }
    >();
    if (!project) {
      return next;
    }

    for (const session of drawerTerminalSessions) {
      const summary = session.state.summary;
      if (!summary) {
        continue;
      }
      const worktreePathForLaunch =
        launchContext !== null ? launchContext.worktreePath : summary.worktreePath;
      next.set(session.target.terminalId, {
        cwd: launchContext?.cwd ?? summary.cwd,
        worktreePath: worktreePathForLaunch,
        runtimeEnv: projectScriptRuntimeEnv({
          project: { cwd: project.workspaceRoot },
          worktreePath: worktreePathForLaunch,
        }),
      });
    }

    return next;
  }, [drawerTerminalSessions, launchContext, project]);
  const serverOrderedTerminalIds = useMemo(
    () => drawerTerminalSessions.map((session) => session.target.terminalId),
    [drawerTerminalSessions],
  );
  // Every client-side id source participates in allocation: the server list
  // lags fresh opens, and panel terminals are filtered out of the drawer's
  // sessions — an id collision attaches two viewports to one PTY session.
  const allocatableTerminalIds = useMemo(
    () => [
      ...new Set([
        ...serverOrderedTerminalIds,
        ...terminalUiState.terminalIds,
        ...panelTerminalIds,
      ]),
    ],
    [panelTerminalIds, serverOrderedTerminalIds, terminalUiState.terminalIds],
  );
  const storeSetTerminalHeight = useTerminalUiStateStore((state) => state.setTerminalHeight);
  const storeSplitTerminal = useTerminalUiStateStore((state) => state.splitTerminal);
  const storeSplitTerminalVertical = useTerminalUiStateStore(
    (state) => state.splitTerminalVertical,
  );
  const storeNewTerminal = useTerminalUiStateStore((state) => state.newTerminal);
  const storeSetActiveTerminal = useTerminalUiStateStore((state) => state.setActiveTerminal);
  const reconcileTerminalIds = useTerminalUiStateStore((state) => state.reconcileTerminalIds);

  useEffect(() => {
    if (terminalIdListsEqual(serverOrderedTerminalIds, terminalUiState.terminalIds)) {
      return;
    }
    if (
      serverTerminalIdsStrictSubsetOfClient(serverOrderedTerminalIds, terminalUiState.terminalIds)
    ) {
      return;
    }
    reconcileTerminalIds(threadRef, serverOrderedTerminalIds);
  }, [reconcileTerminalIds, serverOrderedTerminalIds, terminalUiState.terminalIds, threadRef]);
  const [localFocusRequestId, setLocalFocusRequestId] = useState(0);
  const [navigationFocus, setNavigationFocus] = useState({ visible, localFocusRequestId });
  if (navigationFocus.visible !== visible) {
    setNavigationFocus({ visible, localFocusRequestId });
  }
  const worktreePath = serverThread?.worktreePath ?? draftThread?.worktreePath ?? null;
  const effectiveWorktreePath = useMemo(() => {
    if (launchContext !== null) {
      return launchContext.worktreePath;
    }
    return worktreePath;
  }, [launchContext, worktreePath]);
  const cwd = useMemo(
    () =>
      launchContext?.cwd ??
      (project
        ? projectScriptCwd({
            project: { cwd: project.workspaceRoot },
            worktreePath: effectiveWorktreePath,
          })
        : null),
    [effectiveWorktreePath, launchContext?.cwd, project],
  );
  const runtimeEnv = useMemo(
    () =>
      project
        ? projectScriptRuntimeEnv({
            project: { cwd: project.workspaceRoot },
            worktreePath: effectiveWorktreePath,
          })
        : {},
    [effectiveWorktreePath, project],
  );

  const bumpFocusRequestId = useCallback(() => {
    if (!visible) {
      return;
    }
    setLocalFocusRequestId((value) => value + 1);
  }, [visible]);

  const setTerminalHeight = useCallback(
    (height: number) => {
      storeSetTerminalHeight(threadRef, height);
    },
    [storeSetTerminalHeight, threadRef],
  );

  const splitTerminal = useCallback(() => {
    if (!cwd) {
      return;
    }
    const terminalId = nextTerminalId(allocatableTerminalIds);
    storeSplitTerminal(threadRef, terminalId);
    bumpFocusRequestId();
    void openTerminal({
      environmentId: threadRef.environmentId,
      input: {
        threadId,
        terminalId,
        cwd,
        ...(effectiveWorktreePath != null ? { worktreePath: effectiveWorktreePath } : {}),
        env: runtimeEnv,
      },
    });
  }, [
    allocatableTerminalIds,
    bumpFocusRequestId,
    cwd,
    effectiveWorktreePath,
    runtimeEnv,
    storeSplitTerminal,
    threadId,
    threadRef,
    openTerminal,
  ]);
  const splitTerminalVertical = useCallback(() => {
    if (!cwd) {
      return;
    }
    const terminalId = nextTerminalId(allocatableTerminalIds);
    storeSplitTerminalVertical(threadRef, terminalId);
    bumpFocusRequestId();
    void openTerminal({
      environmentId: threadRef.environmentId,
      input: {
        threadId,
        terminalId,
        cwd,
        ...(effectiveWorktreePath != null ? { worktreePath: effectiveWorktreePath } : {}),
        env: runtimeEnv,
      },
    });
  }, [
    allocatableTerminalIds,
    bumpFocusRequestId,
    cwd,
    effectiveWorktreePath,
    openTerminal,
    runtimeEnv,
    storeSplitTerminalVertical,
    threadId,
    threadRef,
  ]);

  const createNewTerminal = useCallback(() => {
    if (!cwd) {
      return;
    }
    const terminalId = nextTerminalId(allocatableTerminalIds);
    storeNewTerminal(threadRef, terminalId);
    bumpFocusRequestId();
    void openTerminal({
      environmentId: threadRef.environmentId,
      input: {
        threadId,
        terminalId,
        cwd,
        ...(effectiveWorktreePath != null ? { worktreePath: effectiveWorktreePath } : {}),
        env: runtimeEnv,
      },
    });
  }, [
    bumpFocusRequestId,
    cwd,
    effectiveWorktreePath,
    allocatableTerminalIds,
    runtimeEnv,
    storeNewTerminal,
    threadId,
    threadRef,
    openTerminal,
  ]);

  const activateTerminal = useCallback(
    (terminalId: string) => {
      storeSetActiveTerminal(threadRef, terminalId);
      bumpFocusRequestId();
    },
    [bumpFocusRequestId, storeSetActiveTerminal, threadRef],
  );

  const closeTerminal = useCallback(
    (targets: TerminalCloseTargets, source?: TerminalCloseSource) => {
      void closeTerminals(threadRef, targets, source).then((closed) => {
        if (closed) bumpFocusRequestId();
      });
    },
    [bumpFocusRequestId, closeTerminals, threadRef],
  );

  const handleAddTerminalContext = useCallback(
    (selection: TerminalContextSelection) => {
      if (!visible) {
        return;
      }
      onAddTerminalContext(selection);
    },
    [onAddTerminalContext, visible],
  );

  if (!project || !terminalUiState.terminalOpen || !cwd) {
    return null;
  }

  return (
    <div className={visible ? undefined : "hidden"}>
      <ThreadTerminalDrawer
        threadRef={threadRef}
        threadId={threadId}
        cwd={cwd}
        worktreePath={effectiveWorktreePath}
        runtimeEnv={runtimeEnv}
        visible={visible}
        height={terminalUiState.terminalHeight}
        // Known-session order is MRU and changes on focus; persisted store order keeps sidebar labels stable.
        terminalIds={terminalUiState.terminalIds}
        activeTerminalId={terminalUiState.activeTerminalId}
        terminalGroups={terminalUiState.terminalGroups}
        activeTerminalGroupId={terminalUiState.activeTerminalGroupId}
        focusRequestId={focusRequestId + localFocusRequestId}
        suppressAutoFocus={
          !visible ||
          (suppressAutoFocus && localFocusRequestId === navigationFocus.localFocusRequestId)
        }
        onSplitTerminal={splitTerminal}
        onSplitTerminalVertical={splitTerminalVertical}
        onNewTerminal={createNewTerminal}
        onHide={() => useTerminalUiStateStore.getState().setTerminalOpen(threadRef, false)}
        splitShortcutLabel={visible ? splitShortcutLabel : undefined}
        splitVerticalShortcutLabel={visible ? splitVerticalShortcutLabel : undefined}
        newShortcutLabel={visible ? newShortcutLabel : undefined}
        closeShortcutLabel={visible ? closeShortcutLabel : undefined}
        keybindings={keybindings}
        onActiveTerminalChange={activateTerminal}
        onCloseTerminal={closeTerminal}
        onHeightChange={setTerminalHeight}
        onAddTerminalContext={handleAddTerminalContext}
        terminalLabelsById={terminalLabelsById}
        terminalLaunchLocationsById={terminalLaunchLocationsById}
      />
    </div>
  );
});

interface PersistentThreadTerminalPanelProps {
  threadRef: ScopedThreadRef;
  surface: Extract<RightPanelSurface, { kind: "terminal" }>;
  launchContext: PersistentTerminalLaunchContext | null;
  focusRequestId: number;
  suppressAutoFocus: boolean;
  keybindings: ResolvedKeybindingsConfig;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  onSplitTerminal: () => void;
  onSplitTerminalVertical: () => void;
  onNewTerminal: () => void;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (targets: TerminalCloseTargets, source?: TerminalCloseSource) => void;
  onHide: () => void;
  splitShortcutLabel?: string | undefined;
  splitVerticalShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
}

const PersistentThreadTerminalPanel = memo(function PersistentThreadTerminalPanel({
  threadRef,
  surface,
  launchContext,
  focusRequestId,
  suppressAutoFocus,
  keybindings,
  onAddTerminalContext,
  onSplitTerminal,
  onSplitTerminalVertical,
  onNewTerminal,
  onActiveTerminalChange,
  onCloseTerminal,
  onHide,
  splitShortcutLabel,
  splitVerticalShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
}: PersistentThreadTerminalPanelProps) {
  const draftThread = useComposerDraftStore((store) => store.getDraftThreadByRef(threadRef));
  const serverThread = useThread(threadRef, { waitForShell: draftThread !== null });
  const projectRef = serverThread
    ? scopeProjectRef(serverThread.environmentId, serverThread.projectId)
    : draftThread
      ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
      : null;
  const project = useProject(projectRef);
  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
  });
  const threadWorktreePath = serverThread?.worktreePath ?? draftThread?.worktreePath ?? null;
  const activeSummary =
    knownTerminalSessions.find((session) => session.target.terminalId === surface.activeTerminalId)
      ?.state.summary ?? null;
  const worktreePath =
    launchContext?.worktreePath ?? activeSummary?.worktreePath ?? threadWorktreePath;
  const cwd = useMemo(
    () =>
      launchContext?.cwd ??
      activeSummary?.cwd ??
      (project
        ? projectScriptCwd({
            project: { cwd: project.workspaceRoot },
            worktreePath,
          })
        : null),
    [activeSummary?.cwd, launchContext?.cwd, project, worktreePath],
  );
  const runtimeEnv = useMemo(
    () =>
      project
        ? projectScriptRuntimeEnv({
            project: { cwd: project.workspaceRoot },
            worktreePath,
          })
        : {},
    [project, worktreePath],
  );
  const terminalLabelsById = useMemo(() => {
    const labels = new Map<string, string>();
    for (const terminalId of surface.terminalIds) {
      const summary =
        knownTerminalSessions.find((session) => session.target.terminalId === terminalId)?.state
          .summary ?? null;
      labels.set(terminalId, resolveTerminalSessionLabel(terminalId, summary));
    }
    return labels;
  }, [knownTerminalSessions, surface.terminalIds]);
  const terminalLaunchLocationsById = useMemo(() => {
    const locations = new Map<
      string,
      {
        readonly cwd: string;
        readonly worktreePath: string | null;
        readonly runtimeEnv: Record<string, string>;
      }
    >();
    for (const terminalId of surface.terminalIds) {
      const summary =
        knownTerminalSessions.find((session) => session.target.terminalId === terminalId)?.state
          .summary ?? null;
      const terminalWorktreePath =
        launchContext?.worktreePath ?? summary?.worktreePath ?? threadWorktreePath;
      const terminalCwd =
        launchContext?.cwd ??
        summary?.cwd ??
        (project
          ? projectScriptCwd({
              project: { cwd: project.workspaceRoot },
              worktreePath: terminalWorktreePath,
            })
          : null);
      if (!terminalCwd || !project) continue;
      locations.set(terminalId, {
        cwd: terminalCwd,
        worktreePath: terminalWorktreePath,
        runtimeEnv: projectScriptRuntimeEnv({
          project: { cwd: project.workspaceRoot },
          worktreePath: terminalWorktreePath,
        }),
      });
    }
    return locations;
  }, [
    knownTerminalSessions,
    launchContext?.cwd,
    launchContext?.worktreePath,
    project,
    surface.terminalIds,
    threadWorktreePath,
  ]);

  if (!project || !cwd) return null;

  return (
    <ThreadTerminalDrawer
      mode="panel"
      threadRef={threadRef}
      threadId={threadRef.threadId}
      cwd={cwd}
      worktreePath={worktreePath}
      runtimeEnv={runtimeEnv}
      height={0}
      terminalIds={surface.terminalIds}
      activeTerminalId={surface.activeTerminalId}
      terminalGroups={[
        {
          id: surface.id,
          terminalIds: surface.terminalIds,
          ...(surface.splitDirection === "vertical" ? { splitDirection: "vertical" as const } : {}),
        },
      ]}
      activeTerminalGroupId={surface.id}
      focusRequestId={focusRequestId}
      suppressAutoFocus={suppressAutoFocus}
      onSplitTerminal={onSplitTerminal}
      onSplitTerminalVertical={onSplitTerminalVertical}
      onNewTerminal={onNewTerminal}
      splitShortcutLabel={splitShortcutLabel}
      splitVerticalShortcutLabel={splitVerticalShortcutLabel}
      newShortcutLabel={newShortcutLabel}
      closeShortcutLabel={closeShortcutLabel}
      onActiveTerminalChange={onActiveTerminalChange}
      onCloseTerminal={onCloseTerminal}
      onHide={onHide}
      onHeightChange={() => undefined}
      onAddTerminalContext={onAddTerminalContext}
      terminalLabelsById={terminalLabelsById}
      terminalLaunchLocationsById={terminalLaunchLocationsById}
      keybindings={keybindings}
    />
  );
});

// Errors surface through two maps (draft-keyed and thread-keyed) whose entries
// can race around promotion, so each write carries its time to let the latest
// one win when they collide.
type LocalThreadErrorEntry = {
  readonly message: string | null;
  readonly at: number;
};

function chatActionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "An error occurred.";
}

function ChatViewContent(props: ChatViewProps) {
  const background = useContext(BackgroundThreadContext);
  const workerHost = props.routeKind === "server" ? props.workerHost : undefined;
  const {
    environmentId,
    threadId,
    routeKind,
    onDiffPanelOpen,
    reserveTitleBarControlInset = true,
    forceExpandedMobileComposer = false,
  } = props;
  const draftId = routeKind === "draft" ? props.draftId : null;
  const threadSyncPhase = routeKind === "server" ? (props.threadSyncPhase ?? null) : null;
  const threadDetailLoading = threadSyncPhase === "loading";
  const handleNewThread = useNewThreadHandler();
  const { createThreadMenu, updateThreadMetadata } = useThreadActionMenu();
  const routeThreadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const routeThreadKey = useMemo(() => scopedThreadKey(routeThreadRef), [routeThreadRef]);
  usePreviewSession(routeThreadRef);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const upsertKeybinding = useAtomCommand(serverEnvironment.upsertKeybinding, {
    reportFailure: false,
  });
  const openTerminal = useAtomCommand(terminalEnvironment.open, "terminal open");
  const writeTerminal = useAtomCommand(terminalEnvironment.write, "terminal write");
  const { closeTerminals, terminalCloseDialog } = useTerminalClose();
  const createThread = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, { reportFailure: false });
  const openSide = useAtomCommand(threadEnvironment.openSide, { reportFailure: false });
  const visitThread = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  const closeSide = useAtomCommand(threadEnvironment.closeSide, { reportFailure: false });
  const switchGitRef = useAtomCommand(vcsEnvironment.switchRef, { reportFailure: false });
  const startThreadTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptThreadTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const respondToThreadApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToThreadUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const closePreview = useAtomCommand(previewEnvironment.close, "preview close");
  const { environments, isReady: environmentCatalogReady } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  const retryEnvironment = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const environmentById = useMemo(
    () => new Map(environments.map((environment) => [environment.environmentId, environment])),
    [environments],
  );
  const composerDraftTarget: ScopedThreadRef | DraftId =
    routeKind === "server" ? routeThreadRef : props.draftId;
  const draftThread = useComposerDraftStore((store) =>
    routeKind === "server"
      ? store.getDraftSessionByRef(routeThreadRef)
      : draftId
        ? store.getDraftSession(draftId)
        : null,
  );
  const routeServerThreadShell = useThreadShell(routeKind === "server" ? routeThreadRef : null);
  const serverThread = useThread(routeThreadRef, { waitForShell: draftThread !== null });
  const loadingServerThread = useMemo(
    () =>
      threadDetailLoading && routeServerThreadShell
        ? buildLoadingThreadFromShell(routeServerThreadShell)
        : null,
    [routeServerThreadShell, threadDetailLoading],
  );
  const activeServerThread = serverThread ?? loadingServerThread;
  // Pagination window state for the routed server thread: drives the
  // "load earlier turns" header when the loaded window has older history.
  const routeThreadState = useEnvironmentThread(
    routeKind === "server" ? routeThreadRef.environmentId : null,
    routeKind === "server" ? routeThreadRef.threadId : null,
  );
  // A direct link may have no shell row; use detail state to discover its family.
  useThreadFamily(
    routeKind === "server" ? environmentId : null,
    routeServerThreadShell?.lineage.rootThreadId ??
      Option.getOrNull(routeThreadState.data)?.thread.lineage.rootThreadId ??
      null,
  );
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory);
  const loadEarlierTurns = useMemo(() => {
    if (
      routeKind !== "server" ||
      (!routeThreadState.history.hasMoreHistory && routeThreadState.history.error === null)
    ) {
      return null;
    }
    return {
      hasMoreHistory: routeThreadState.history.hasMoreHistory,
      error: routeThreadState.history.error,
      loading: routeThreadState.history.loading,
      onLoadEarlier: () => {
        void loadEarlierHistory({
          environmentId: routeThreadRef.environmentId,
          input: { threadId: routeThreadRef.threadId },
        });
      },
    };
  }, [routeKind, routeThreadRef, routeThreadState, loadEarlierHistory]);
  const markThreadVisited = useUiStateStore((store) => store.markThreadVisited);
  const settings = useEnvironmentSettings(environmentId);
  // New-thread defaults live in the primary environment's settings.json (the
  // settings UI never writes to remote environments), so read them from the
  // primary server rather than the thread's environment.
  const primaryServerSettings = useAtomValue(primaryServerSettingsAtom);
  const setStickyComposerModelSelection = useComposerDraftStore(
    (store) => store.setStickyModelSelection,
  );
  const timestampFormat = settings.timestampFormat;
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  // Granular store selectors — avoid subscribing to prompt changes.
  const composerRuntimeMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.runtimeMode ?? null,
  );
  const composerInteractionMode = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.interactionMode ?? null,
  );
  const composerActiveProvider = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.activeProvider ?? null,
  );
  const setComposerDraftModelSelection = useComposerDraftStore((store) => store.setModelSelection);
  const setComposerDraftRuntimeMode = useComposerDraftStore((store) => store.setRuntimeMode);
  const setComposerDraftInteractionMode = useComposerDraftStore(
    (store) => store.setInteractionMode,
  );
  const clearComposerDraftContent = useComposerDraftStore((store) => store.clearComposerContent);
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const getDraftSessionByLogicalProjectKey = useComposerDraftStore(
    (store) => store.getDraftSessionByLogicalProjectKey,
  );
  const getDraftSession = useComposerDraftStore((store) => store.getDraftSession);
  const setLogicalProjectDraftThreadId = useComposerDraftStore(
    (store) => store.setLogicalProjectDraftThreadId,
  );
  const promptRef = useRef("");
  const composerImagesRef = useRef<ComposerImageAttachment[]>([]);
  const composerTerminalContextsRef = useRef<TerminalContextDraft[]>([]);
  const composerElementContextsRef = useRef<ElementContextDraft[]>([]);
  const localComposerRef = useRef<ChatComposerHandle | null>(null);
  const composerRef = useComposerHandleContext() ?? localComposerRef;
  useEffect(
    () =>
      onStepComposerEffort((direction) => {
        composerRef.current?.stepReasoningEffort(direction);
      }),
    [composerRef],
  );
  const [expandedImage, setExpandedImage] = useState<ExpandedImagePreview | null>(null);
  const [optimisticUserMessages, setOptimisticUserMessages] = useState<ChatMessage[]>([]);
  const optimisticUserMessagesRef = useRef(optimisticUserMessages);
  optimisticUserMessagesRef.current = optimisticUserMessages;
  const [localDraftErrorsByDraftId, setLocalDraftErrorsByDraftId] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [localServerErrorsByThreadKey, setLocalServerErrorsByThreadKey] = useState<
    Record<string, LocalThreadErrorEntry>
  >({});
  const [isConnecting, _setIsConnecting] = useState(false);
  const [maximizedRightPanelThreadKey, setMaximizedRightPanelThreadKey] = useState<string | null>(
    null,
  );
  const [respondingRequestIds, setRespondingRequestIds] = useState<RuntimeRequestId[]>([]);
  const [respondingUserInputRequestIds, setRespondingUserInputRequestIds] = useState<
    RuntimeRequestId[]
  >([]);
  const shouldUseRightPanelSheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const [terminalFocusRequestId, setTerminalFocusRequestId] = useState(0);
  // Restoring a thread keeps typing in the composer until an explicit terminal action.
  const [navigationTerminalFocus, setNavigationTerminalFocus] = useState({
    threadKey: routeThreadKey,
    requestId: terminalFocusRequestId,
  });
  if (navigationTerminalFocus.threadKey !== routeThreadKey) {
    setNavigationTerminalFocus({ threadKey: routeThreadKey, requestId: terminalFocusRequestId });
  }
  const suppressTerminalAutoFocus = terminalFocusRequestId === navigationTerminalFocus.requestId;
  const [pullRequestDialogState, setPullRequestDialogState] =
    useState<PullRequestDialogState | null>(null);
  const [terminalUiLaunchContext, setTerminalUiLaunchContext] =
    useState<TerminalLaunchContext | null>(null);
  const [attachmentPreviewHandoffByMessageId, setAttachmentPreviewHandoffByMessageId] = useState<
    Record<string, string[]>
  >({});
  const [pendingServerThreadEnvMode, setPendingServerThreadEnvMode] =
    useState<DraftThreadEnvMode | null>(null);
  const [pendingServerThreadBranch, setPendingServerThreadBranch] = useState<string | null>();
  const [
    pendingServerThreadStartFromOriginByThreadId,
    setPendingServerThreadStartFromOriginByThreadId,
  ] = useState<Record<string, boolean>>({});
  const [lastInvokedScriptByProjectId, setLastInvokedScriptByProjectId] = useLocalStorage(
    LAST_INVOKED_SCRIPT_BY_PROJECT_KEY,
    {},
    LastInvokedScriptByProjectSchema,
  );
  const legendListRef = useRef<LegendListRef | null>(null);
  const [threadSearchHistory, setThreadSearchHistory] =
    useState<OrchestrationV2ThreadProjection | null>(null);
  const searchHistory =
    threadSearchHistory?.thread.id === routeThreadRef.threadId ? threadSearchHistory : null;
  const [threadFindRequest, setThreadFindRequest] = useState({ threadKey: "", request: 0 });
  useEffect(() => {
    setThreadSearchHistory(null);
    setThreadFindRequest({ threadKey: "", request: 0 });
  }, [routeThreadKey]);
  const closeThreadFind = useCallback(() => {
    composerRef.current?.focusAtEnd();
  }, [composerRef]);
  const conversationArea = workspaceAreaProps("conversation", 1, "Conversation");
  const composerArea = workspaceAreaProps("composer", 2, "Message input");
  const [threadFindOpen, setThreadFindOpen] = useState(false);
  const [threadDetailsToggleContainer, setThreadDetailsToggleContainer] =
    useState<HTMLDivElement | null>(null);
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerOverlayHeight, setComposerOverlayHeight] = useState(0);
  const attachmentPreviewHandoffByMessageIdRef = useRef<Record<string, string[]>>({});
  const attachmentPreviewPromotionInFlightByMessageIdRef = useRef<Record<string, true>>({});
  const sendInFlightRef = useRef(false);
  const terminalUiOpenByThreadRef = useRef<Record<string, boolean>>({});

  useLayoutEffect(() => {
    if (!composerOverlayElement) return;

    const updateHeight = () => {
      const nextHeight = Math.ceil(composerOverlayElement.getBoundingClientRect().height);
      if (nextHeight <= 0) return;
      setComposerOverlayHeight((currentHeight) =>
        currentHeight === nextHeight ? currentHeight : nextHeight,
      );
    };

    updateHeight();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(updateHeight);
    observer.observe(composerOverlayElement);
    return () => observer.disconnect();
  }, [composerOverlayElement]);

  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef),
  );
  const openTerminalThreadKeys = useTerminalUiStateStore(
    useShallow((state) =>
      Object.entries(state.terminalUiStateByThreadKey).flatMap(
        ([nextThreadKey, nextTerminalUiState]) =>
          nextTerminalUiState.terminalOpen ? [nextThreadKey] : [],
      ),
    ),
  );
  const storeSetTerminalOpen = useTerminalUiStateStore((s) => s.setTerminalOpen);
  const storeEnsureTerminal = useTerminalUiStateStore((state) => state.ensureTerminal);
  const storeSplitTerminal = useTerminalUiStateStore((s) => s.splitTerminal);
  const storeSplitTerminalVertical = useTerminalUiStateStore((s) => s.splitTerminalVertical);
  const storeNewTerminal = useTerminalUiStateStore((s) => s.newTerminal);
  const storeSetActiveTerminal = useTerminalUiStateStore((s) => s.setActiveTerminal);
  const serverThreadRefs = useThreadRefs();
  const serverThreadKeys = useMemo(() => serverThreadRefs.map(scopedThreadKey), [serverThreadRefs]);
  const draftThreadsByThreadKey = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const draftThreadKeys = useMemo(
    () =>
      Object.values(draftThreadsByThreadKey).map((draftThread) =>
        scopedThreadKey(scopeThreadRef(draftThread.environmentId, draftThread.threadId)),
      ),
    [draftThreadsByThreadKey],
  );
  const [mountedTerminalThreadKeys, setMountedTerminalThreadKeys] = useState<string[]>([]);
  const mountedTerminalThreadRefs = useMemo(
    () =>
      mountedTerminalThreadKeys.flatMap((mountedThreadKey) => {
        const mountedThreadRef = parseScopedThreadKey(mountedThreadKey);
        return mountedThreadRef ? [{ key: mountedThreadKey, threadRef: mountedThreadRef }] : [];
      }),
    [mountedTerminalThreadKeys],
  );

  const fallbackDraftProjectRef = draftThread
    ? scopeProjectRef(draftThread.environmentId, draftThread.projectId)
    : null;
  const fallbackDraftProject = useProject(fallbackDraftProjectRef);
  const localDraftError = activeServerThread
    ? null
    : ((draftId ? localDraftErrorsByDraftId[draftId]?.message : null) ?? null);
  const localServerError = localServerErrorsByThreadKey[routeThreadKey]?.message ?? null;
  // Draft errors are keyed by draftId while server errors are keyed by thread
  // key, so a pending draft entry must migrate when the server thread loads or
  // a failed send would silently disappear on promotion. When both keys hold
  // an entry, the most recent write wins.
  useEffect(() => {
    if (!activeServerThread || !draftId) {
      return;
    }
    const pendingDraftEntry = localDraftErrorsByDraftId[draftId];
    if (pendingDraftEntry === undefined) {
      return;
    }
    setLocalDraftErrorsByDraftId((existing) => {
      if (existing[draftId] === undefined) {
        return existing;
      }
      const next = { ...existing };
      delete next[draftId];
      return next;
    });
    setLocalServerErrorsByThreadKey((existing) => {
      const currentEntry = existing[routeThreadKey];
      if (
        currentEntry !== undefined &&
        (currentEntry.at > pendingDraftEntry.at ||
          currentEntry.message === pendingDraftEntry.message)
      ) {
        return existing;
      }
      return {
        ...existing,
        [routeThreadKey]: pendingDraftEntry,
      };
    });
  }, [activeServerThread, draftId, localDraftErrorsByDraftId, routeThreadKey]);
  const localDraftThread = useMemo(
    () =>
      draftThread
        ? buildLocalDraftThread(
            threadId,
            draftThread,
            fallbackDraftProject?.defaultModelSelection ?? NO_PROVIDER_MODEL_SELECTION,
          )
        : undefined,
    [draftThread, fallbackDraftProject?.defaultModelSelection, threadId],
  );
  // Promotion is data-driven: the draft route keeps rendering while the
  // server thread (same pre-allocated ref) starts, so live state must not
  // depend on which route is mounted.
  const isServerThread = activeServerThread !== null;
  const activeThread = activeServerThread ?? localDraftThread;
  const threadProjection = activeThread?.projection ?? null;
  const activeCaptain = threadProjection?.thread.captain ?? null;
  const showCaptainActivity = useCaptainActivityStore((state) => state.shown.has(routeThreadKey));
  const hideCaptainWork = activeCaptain !== null && !showCaptainActivity;
  const activeContextWindow = useMemo(
    () => deriveThreadContextWindow(threadProjection),
    [threadProjection],
  );
  const activeThreadMessages = selectThreadMessages(threadProjection);
  const threadShells = useThreadShells();
  const sideThreadShells = useMemo(
    () =>
      threadShells.filter(
        (thread) =>
          thread.environmentId === environmentId && thread.sideOfThreadId === activeThread?.id,
      ),
    [threadShells, environmentId, activeThread?.id],
  );
  const [openingSides, setOpeningSides] = useState<
    Array<{
      environmentId: EnvironmentId;
      parentId: ThreadId;
      threadId: ThreadId;
    }>
  >([]);
  const openingSideThreadIds = useMemo(
    () =>
      openingSides
        .filter(
          (side) => side.environmentId === environmentId && side.parentId === activeThread?.id,
        )
        .map((side) => side.threadId),
    [openingSides, environmentId, activeThread?.id],
  );
  const sideOpeningPromises = useRef(new Map<ThreadId, Promise<unknown>>());
  const sideDeleting = useRef(new Set<ThreadId>());
  const [sideChatFocusRequest, setSideChatFocusRequest] = useState(0);
  // A side chat forks a server thread, so it is available once the first message created one.
  const sideChatAvailable = Boolean(
    isServerThread &&
    activeThread &&
    !activeThread.sideOfThreadId &&
    activeThread.lineage.relationshipToParent !== "subagent",
  );

  const threadError = isServerThread
    ? (localServerError ?? activeServerThread?.runtime?.lastError ?? null)
    : localDraftError;
  // Plan mode is legacy (Settings → Labs). With the flag off the effective
  // mode is forced to "default" — even for threads with a stored plan mode —
  // so nobody is trapped in plan mode while its toggle is hidden. The next
  // send persists "default" back to the thread.
  const interactionMode = settings.planModeEnabled
    ? (composerInteractionMode ?? activeThread?.interactionMode ?? DEFAULT_INTERACTION_MODE)
    : DEFAULT_INTERACTION_MODE;
  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;
  const activeEnvironment =
    activeThread == null ? null : (environmentById.get(activeThread.environmentId) ?? null);
  const activeServerConfig = activeThread
    ? (activeEnvironment?.serverConfig ?? null)
    : (primaryEnvironment?.serverConfig ?? null);
  const reviewWorkspacePending = Boolean(isLocalDraftThread && draftThread?.pullRequestReference);
  const canCheckoutPullRequestIntoThread =
    isLocalDraftThread &&
    !reviewWorkspacePending &&
    Object.values(activeServerConfig?.settings.sourceControlProviders ?? {}).some(Boolean);
  const activeThreadId = activeThread?.id ?? null;
  const runningTerminalIds = useThreadRunningTerminalIds({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessionsRaw = useKnownTerminalSessions({
    environmentId: activeThread?.environmentId ?? null,
    threadId: activeThreadId,
  });
  const activeThreadKnownSessions = useMemo(() => {
    if (activeThreadId === null) {
      return [];
    }
    return activeThreadKnownSessionsRaw.filter(
      (session) => session.target.threadId === activeThreadId,
    );
  }, [activeThreadId, activeThreadKnownSessionsRaw]);
  const activeServerOrderedTerminalIds = useMemo(
    () => activeThreadKnownSessions.map((session) => session.target.terminalId),
    [activeThreadKnownSessions],
  );
  const activeKnownTerminalIds = useMemo(
    () => [...new Set([...activeServerOrderedTerminalIds, ...terminalUiState.terminalIds])],
    [activeServerOrderedTerminalIds, terminalUiState.terminalIds],
  );
  const activeTerminalLabelsById = useMemo(() => {
    const labels = new Map<string, string>();
    for (const session of activeThreadKnownSessions) {
      labels.set(
        session.target.terminalId,
        resolveTerminalSessionLabel(session.target.terminalId, session.state.summary),
      );
    }
    return labels;
  }, [activeThreadKnownSessions]);
  const activeThreadRef = useMemo(
    () => (activeThread ? scopeThreadRef(activeThread.environmentId, activeThread.id) : null),
    [activeThread],
  );
  const activeThreadKey = activeThreadRef ? scopedThreadKey(activeThreadRef) : null;
  const [timelineAnchor, setTimelineAnchor] = useState<{
    readonly threadKey: string | null;
    readonly messageId: MessageId | null;
  }>({ threadKey: activeThreadKey, messageId: null });
  if (timelineAnchor.threadKey !== activeThreadKey) {
    setTimelineAnchor({ threadKey: activeThreadKey, messageId: null });
  }
  const timelineAnchorMessageId = timelineAnchor.messageId;
  const activeRightPanelKind = useRightPanelStore((state) =>
    selectActiveRightPanel(state.byThreadKey, activeThreadRef),
  );
  const diffOpen = activeRightPanelKind === "diff";
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, activeThreadRef),
  );
  const providerThreadIdentity = threadProjection?.thread ?? routeServerThreadShell?.source;
  const isProviderSubagent =
    providerThreadIdentity !== undefined && isProviderNativeSubagentThread(providerThreadIdentity);
  const parentThreadId = providerThreadIdentity?.lineage.parentThreadId ?? null;
  const parentThreadShell = useThreadShell(
    parentThreadId === null ? null : scopeThreadRef(environmentId, parentThreadId),
  );
  const jiraEnabled = useJiraEnabled(activeThreadRef?.environmentId);
  const issuesEnabled =
    isServerThread &&
    jiraEnabled &&
    !!providerThreadIdentity &&
    canManageIssueLinks(providerThreadIdentity, parentThreadShell);
  useEffect(() => {
    if (
      activeThreadRef &&
      activeServerConfig?.settings.jiraEnabled === false &&
      rightPanelState.surfaces.some((s) => s.kind === "issues")
    ) {
      useRightPanelStore.getState().closeSurface(activeThreadRef, "issues");
    }
  }, [activeThreadRef, activeServerConfig?.settings.jiraEnabled, rightPanelState.surfaces]);
  const activeRightPanelSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, activeThreadRef),
  );
  const sideThreadId =
    activeRightPanelSurface?.kind === "side-chat" ? activeRightPanelSurface.threadId : null;
  const sideThreadRef = useMemo(
    () => (sideThreadId ? scopeThreadRef(environmentId, sideThreadId) : null),
    [environmentId, sideThreadId],
  );

  const activeFileSurface =
    activeRightPanelSurface?.kind === "file" ? activeRightPanelSurface : null;
  const sideDiffThreadRef =
    activeRightPanelSurface?.kind === "diff" && activeRightPanelSurface.sourceThreadId
      ? scopeThreadRef(environmentId, activeRightPanelSurface.sourceThreadId)
      : null;
  const fileSourceRef = activeFileSurface?.sourceThreadId
    ? scopeThreadRef(environmentId, activeFileSurface.sourceThreadId)
    : null;
  const fileSource = useThreadShell(fileSourceRef);
  const fileSourceProject = useProject(
    fileSource ? scopeProjectRef(environmentId, fileSource.projectId) : null,
  );
  const activePreviewState = useThreadPreviewState(activeThreadRef);
  const browserProfiles = useBrowserProfiles();
  const activePreviewMiniPlayer = usePreviewMiniPlayerStore((state) =>
    selectThreadPreviewMiniPlayer(state.byThreadKey, activeThreadRef),
  );
  const panelTerminalIds = useMemo(
    () =>
      new Set(
        rightPanelState.surfaces.flatMap((surface) =>
          surface.kind === "terminal" ? surface.terminalIds : [],
        ),
      ),
    [rightPanelState.surfaces],
  );
  const allocatableActiveTerminalIds = useMemo(
    () => [...new Set([...activeKnownTerminalIds, ...panelTerminalIds])],
    [activeKnownTerminalIds, panelTerminalIds],
  );
  const previewPanelOpen =
    activeRightPanelKind === "preview" && isPreviewAvailableFor(activeThreadRef?.environmentId);
  const rightPanelOpen = rightPanelState.isOpen && !workerHost;
  const canMaximizeRightPanel = rightPanelOpen && !shouldUseRightPanelSheet;
  const rightPanelMaximized =
    canMaximizeRightPanel && maximizedRightPanelThreadKey === routeThreadKey;
  const inlineRightPanelOwnsTitleBar = rightPanelOpen && !shouldUseRightPanelSheet;

  useEffect(() => {
    if (!activeThreadRef || !activePreviewState.listLoaded) return;
    const sessions = Object.values(activePreviewState.sessions);
    useRightPanelStore.getState().reconcileBrowserSurfaces(
      activeThreadRef,
      sessions.map((session) => session.tabId),
      // Agent tabs join the panel only once revealed, so a reveal can float them instead.
      new Set(
        sessions
          .filter((session) => session.runtime === "server" && session.reveal === false)
          .map((session) => session.tabId),
      ),
    );
  }, [activePreviewState.sessions, activePreviewState.listLoaded, activeThreadRef]);

  useEffect(() => {
    if (!activeThreadRef || !activePreviewMiniPlayer) return;
    const miniTabStillExists = Boolean(activePreviewState.sessions[activePreviewMiniPlayer.tabId]);
    const sameTabOpenInPanel =
      previewPanelOpen &&
      activeRightPanelSurface?.kind === "preview" &&
      activeRightPanelSurface.resourceId === activePreviewMiniPlayer.tabId;
    if (!miniTabStillExists || sameTabOpenInPanel) {
      usePreviewMiniPlayerStore.getState().close(activeThreadRef);
    }
  }, [
    activePreviewMiniPlayer,
    activePreviewState.sessions,
    activeRightPanelSurface,
    activeThreadRef,
    previewPanelOpen,
  ]);

  const existingOpenTerminalThreadKeys = useMemo(() => {
    const existingThreadKeys = new Set<string>([...serverThreadKeys, ...draftThreadKeys]);
    return openTerminalThreadKeys.filter((nextThreadKey) => existingThreadKeys.has(nextThreadKey));
  }, [draftThreadKeys, openTerminalThreadKeys, serverThreadKeys]);
  const activeLatestRun = threadProjection
    ? deriveThreadActivityRun(threadProjection)
    : (activeThread?.latestRun ?? null);
  // Establish a visit before the first completion; otherwise the sidebar
  // treats the missing marker as already read when that turn finishes away
  // from this view. Completed turns acknowledge only the displayed completion.
  const threadVisitTimestamp = getThreadVisitTimestamp(serverThread);
  useEffect(() => {
    if (!serverThread?.id || !threadVisitTimestamp) return;
    markThreadVisited(
      scopedThreadKey(scopeThreadRef(serverThread.environmentId, serverThread.id)),
      threadVisitTimestamp,
    );
  }, [markThreadVisited, serverThread?.environmentId, serverThread?.id, threadVisitTimestamp]);
  // Showing a thread is an open, which feeds palette ranking. The server hears
  // it once the shell arrives; a palette pick already sent it with its query.
  // Only the open matters here: this view keeps its own read watermark, so the
  // creation time stands in and never moves the server's forward.
  const openedThreadEnvironmentId = routeServerThreadShell?.environmentId ?? null;
  const openedThreadId = routeServerThreadShell?.id ?? null;
  const openedThreadCreatedAt = routeServerThreadShell?.createdAt ?? null;
  const openedThreadTracksVisits = routeServerThreadShell?.lastVisitedAt !== undefined;
  useEffect(() => {
    if (!openedThreadEnvironmentId || !openedThreadId || !openedThreadCreatedAt) return;
    if (!claimThreadOpen(openedThreadEnvironmentId, openedThreadId, Date.now())) return;
    if (!openedThreadTracksVisits) return;
    void visitThread({
      environmentId: openedThreadEnvironmentId,
      input: { threadId: openedThreadId, visitedAt: openedThreadCreatedAt, opened: true },
    });
  }, [
    openedThreadCreatedAt,
    openedThreadEnvironmentId,
    openedThreadId,
    openedThreadTracksVisits,
    visitThread,
  ]);
  useEffect(() => {
    setMountedTerminalThreadKeys((currentThreadIds) => {
      const nextThreadIds = reconcileMountedTerminalThreadIds({
        currentThreadIds,
        openThreadIds: existingOpenTerminalThreadKeys,
        activeThreadId: activeThreadKey,
        activeThreadTerminalOpen: Boolean(activeThreadKey && terminalUiState.terminalOpen),
        maxHiddenThreadCount: MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
      });
      return currentThreadIds.length === nextThreadIds.length &&
        currentThreadIds.every((nextThreadId, index) => nextThreadId === nextThreadIds[index])
        ? currentThreadIds
        : nextThreadIds;
    });
  }, [activeThreadKey, existingOpenTerminalThreadKeys, terminalUiState.terminalOpen]);
  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeThread?.runtime ?? null);
  const activeProjectRef = activeThread
    ? scopeProjectRef(activeThread.environmentId, activeThread.projectId)
    : null;
  const resolvedProject = useProject(activeProjectRef);
  const draftTerminalMetadata = useEnvironmentQuery(
    isLocalDraftThread && activeThread
      ? terminalEnvironment.metadata({ environmentId: activeThread.environmentId, input: null })
      : null,
  );
  const scratchWorkspace = useScratchDraftWorkspace(
    draftId,
    isLocalDraftThread ? draftThread : null,
    resolvedProject,
    activeServerConfig?.scratchWorkspaceRoot,
    activeServerConfig != null,
    draftTerminalMetadata.data != null,
    allocatableActiveTerminalIds.length > 0,
  );
  const reviewWorkspace = usePullRequestDraftWorkspace(
    draftId,
    isLocalDraftThread ? draftThread : null,
    resolvedProject,
    activeEnvironment?.connection.phase === "connected",
  );
  const activeProject = scratchWorkspace.pending || reviewWorkspacePending ? null : resolvedProject;
  const handleNewThreadInActiveProject = useCallback(() => {
    startNewThreadForProject(activeProjectRef, handleNewThread);
  }, [activeProjectRef, handleNewThread]);
  const activeEnvironmentBootstrapComplete = useEnvironmentShellHasSnapshot(
    activeThread?.environmentId ?? null,
  );
  const activeProjectKey = activeProject
    ? `${activeProject.environmentId}:${activeProject.workspaceRoot}`
    : null;
  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = activeProjectKey
    ? (pendingFileSurfaceIdsByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS)
    : EMPTY_PENDING_FILE_SURFACE_IDS;
  const handleFilePendingChange = useCallback(
    (relativePath: string, pending: boolean) => {
      if (!activeProjectKey) return;
      setPendingFileSurfaceIdsByProject((currentByProject) => {
        const current = currentByProject.get(activeProjectKey) ?? EMPTY_PENDING_FILE_SURFACE_IDS;
        const surfaceId = fileSurfaceId(relativePath, activeFileSurface?.sourceThreadId);
        if (current.has(surfaceId) === pending) return currentByProject;
        const next = new Set(current);
        if (pending) next.add(surfaceId);
        else next.delete(surfaceId);
        const nextByProject = new Map(currentByProject);
        if (next.size === 0) nextByProject.delete(activeProjectKey);
        else nextByProject.set(activeProjectKey, next);
        return nextByProject;
      });
    },
    [activeProjectKey, activeFileSurface?.sourceThreadId],
  );
  const panelWorkers = useAtomValue(
    environmentThreadShells.captainWorkersAtom(
      activeCaptain && rightPanelState.surfaces.some((surface) => surface.kind === "thread")
        ? activeThreadRef
        : null,
    ),
  );
  const pendingPanelSurfaceIds = useMemo(
    () =>
      new Set([
        ...pendingFileSurfaceIds,
        ...panelWorkers
          .filter((worker) => worker.hasPendingApprovals || worker.hasPendingUserInput)
          .map((worker) => `thread:${worker.id}`),
        ...sideThreadShells
          .filter((thread) => thread.hasPendingApprovals || thread.hasPendingUserInput)
          .map((thread) => `side-chat:${thread.id}`),
      ]),
    [pendingFileSurfaceIds, sideThreadShells, panelWorkers],
  );
  const sideChatTitles = useMemo(
    () =>
      new Map([...sideThreadShells, ...panelWorkers].map((thread) => [thread.id, thread.title])),
    [sideThreadShells, panelWorkers],
  );
  const workingSideChatIds = useMemo(
    () =>
      new Set([
        ...sideThreadShells
          .filter((thread) => thread.source.activityRunStatus != null)
          .map((thread) => `side-chat:${thread.id}`),
        ...panelWorkers
          .filter((worker) => worker.source.activityRunStatus != null)
          .map((worker) => `thread:${worker.id}`),
      ]),
    [sideThreadShells, panelWorkers],
  );
  // Actions live in settings: the environment's defaults or the project's own override.
  const activeProjectScripts = useMemo(
    () => (activeProject ? resolveProjectScripts(settings, activeProject) : NO_PROJECT_SCRIPTS),
    [activeProject, settings],
  );
  const configuredPreviewUrls = useMemo(
    () => getConfiguredPreviewUrls(activeProject ? activeProjectScripts : undefined),
    [activeProject, activeProjectScripts],
  );

  useEffect(() => {
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(activeThreadRef, activeProject !== null);
  }, [activeEnvironmentBootstrapComplete, activeProject, activeThreadRef]);

  useEffect(() => {
    const observed = new Set(sideThreadShells.map((thread) => thread.id));
    setOpeningSides((current) =>
      current.some((side) => observed.has(side.threadId))
        ? current.filter((side) => !observed.has(side.threadId))
        : current,
    );
    if (!activeThreadRef || !activeEnvironmentBootstrapComplete) return;
    useRightPanelStore
      .getState()
      .reconcileSideChatSurfaces(activeThreadRef, [...observed, ...openingSideThreadIds]);
  }, [activeThreadRef, activeEnvironmentBootstrapComplete, sideThreadShells, openingSideThreadIds]);

  // Compute the list of environments this logical project spans, used to
  // drive the environment picker in BranchToolbar.
  const allProjects = useProjects();
  const primaryEnvironmentId = primaryEnvironment?.environmentId ?? null;
  const activeEnvironmentConnectionPhase = activeEnvironment?.connection.phase ?? "available";
  const activeEnvironmentUnavailable =
    activeEnvironment !== null && activeEnvironmentConnectionPhase !== "connected";
  const activeEnvironmentUnavailableLabel = activeEnvironment?.label ?? null;
  const activeEnvironmentUnavailableState = useMemo<EnvironmentUnavailableState | null>(() => {
    if (!activeEnvironmentUnavailable || !activeEnvironmentUnavailableLabel || !activeEnvironment) {
      return null;
    }

    return {
      environmentId: activeEnvironment.environmentId,
      label: activeEnvironmentUnavailableLabel,
      connection: activeEnvironment.connection,
    };
  }, [activeEnvironment, activeEnvironmentUnavailable, activeEnvironmentUnavailableLabel]);
  const handleReconnectActiveEnvironment = useCallback(
    async (environmentId: EnvironmentId) => {
      const result = await retryEnvironment(environmentId);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not reconnect environment",
            description: error instanceof Error ? error.message : "Failed to reconnect.",
          }),
        );
      }
    },
    [retryEnvironment],
  );
  const projectGroupingSettings = selectProjectGroupingSettings(settings);
  const logicalProjectEnvironments = useMemo(() => {
    if (!activeProject) return [];
    const logicalKey = deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings);
    const memberProjects = allProjects.filter(
      (p) => deriveLogicalProjectKeyFromSettings(p, projectGroupingSettings) === logicalKey,
    );
    const seen = new Set<string>();
    const envs: Array<{
      environmentId: EnvironmentId;
      projectId: ProjectId;
      label: string;
      isPrimary: boolean;
    }> = [];
    for (const p of memberProjects) {
      if (seen.has(p.environmentId)) continue;
      seen.add(p.environmentId);
      const isPrimary = p.environmentId === primaryEnvironmentId;
      const label = environmentById.get(p.environmentId)?.label ?? p.environmentId;
      envs.push({
        environmentId: p.environmentId,
        projectId: p.id,
        label,
        isPrimary,
      });
    }
    // Sort: primary first, then alphabetical
    envs.sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    return envs;
  }, [activeProject, allProjects, projectGroupingSettings, primaryEnvironmentId, environmentById]);
  const hasMultipleEnvironments = logicalProjectEnvironments.length > 1;
  const activeEnvironmentOption =
    logicalProjectEnvironments.find(
      (environment) => environment.environmentId === activeThread?.environmentId,
    ) ?? null;
  const showComposerEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment: activeEnvironmentOption,
    canPickEnvironment: hasMultipleEnvironments,
  });

  const openPullRequestDialog = useCallback(
    (reference?: string) => {
      if (!canCheckoutPullRequestIntoThread) {
        return;
      }
      setPullRequestDialogState({
        initialReference: reference ?? null,
        key: Date.now(),
      });
    },
    [canCheckoutPullRequestIntoThread],
  );

  const closePullRequestDialog = useCallback(() => {
    setPullRequestDialogState(null);
  }, []);

  const openOrReuseProjectDraftThread = useCallback(
    async (input: { branch: string; worktreePath: string | null; envMode: DraftThreadEnvMode }) => {
      if (!activeProject) {
        throw new Error("No active project is available for this pull request.");
      }
      const activeProjectRef = scopeProjectRef(activeProject.environmentId, activeProject.id);
      const logicalProjectKey = deriveLogicalProjectKeyFromSettings(
        activeProject,
        projectGroupingSettings,
      );
      const storedDraftSession = getDraftSessionByLogicalProjectKey(logicalProjectKey);
      if (storedDraftSession) {
        setDraftThreadContext(storedDraftSession.draftId, input);
        setLogicalProjectDraftThreadId(
          logicalProjectKey,
          activeProjectRef,
          storedDraftSession.draftId,
          {
            threadId: storedDraftSession.threadId,
            ...input,
          },
        );
        if (routeKind !== "draft" || draftId !== storedDraftSession.draftId) {
          await navigate({
            to: "/draft/$draftId",
            params: buildDraftThreadRouteParams(storedDraftSession.draftId),
          });
        }
        return storedDraftSession.threadId;
      }

      const activeDraftSession = routeKind === "draft" && draftId ? getDraftSession(draftId) : null;
      if (
        !isServerThread &&
        activeDraftSession?.logicalProjectKey === logicalProjectKey &&
        draftId
      ) {
        setDraftThreadContext(draftId, input);
        setLogicalProjectDraftThreadId(logicalProjectKey, activeProjectRef, draftId, {
          threadId: activeDraftSession.threadId,
          createdAt: activeDraftSession.createdAt,
          runtimeMode: activeDraftSession.runtimeMode,
          interactionMode: activeDraftSession.interactionMode,
          ...input,
        });
        return activeDraftSession.threadId;
      }

      const nextDraftId = newDraftId();
      const nextThreadId = newThreadId();
      setLogicalProjectDraftThreadId(logicalProjectKey, activeProjectRef, nextDraftId, {
        threadId: nextThreadId,
        createdAt: new Date().toISOString(),
        runtimeMode: DEFAULT_RUNTIME_MODE,
        interactionMode: DEFAULT_INTERACTION_MODE,
        ...input,
      });
      useComposerDraftStore.getState().applyStickyState(nextDraftId);
      await navigate({
        to: "/draft/$draftId",
        params: buildDraftThreadRouteParams(nextDraftId),
      });
      return nextThreadId;
    },
    [
      activeProject,
      draftId,
      getDraftSession,
      getDraftSessionByLogicalProjectKey,
      isServerThread,
      navigate,
      projectGroupingSettings,
      routeKind,
      setDraftThreadContext,
      setLogicalProjectDraftThreadId,
    ],
  );

  const handlePreparedPullRequestThread = useCallback(
    async (input: { branch: string; worktreePath: string | null }) => {
      await openOrReuseProjectDraftThread({
        branch: input.branch,
        worktreePath: input.worktreePath,
        envMode: input.worktreePath ? "worktree" : "local",
      });
    },
    [openOrReuseProjectDraftThread],
  );

  const selectedProviderByThreadId = composerActiveProvider ?? null;
  const threadProvider =
    activeThread?.modelSelection.instanceId ??
    resolvedProject?.defaultModelSelection?.instanceId ??
    null;
  // Once a thread selects an environment, never substitute the primary
  // environment's config while the selected environment is still loading.
  const serverConfig = activeServerConfig;
  const draftGroupsEnabled =
    serverConfig?.settings.threadGroupsEnabled === true &&
    serverConfig.environment.capabilities.threadGroups === true &&
    draftThread?.environmentId === environmentId;
  const versionMismatch = resolveServerConfigVersionMismatch(serverConfig);
  const versionMismatchDismissKey =
    versionMismatch && activeThread
      ? buildVersionMismatchDismissalKey(activeThread.environmentId, versionMismatch)
      : null;
  const [dismissedVersionMismatchKey, setDismissedVersionMismatchKey] = useState<string | null>(
    null,
  );
  const versionMismatchDismissed =
    versionMismatchDismissKey === dismissedVersionMismatchKey ||
    isVersionMismatchDismissed(versionMismatchDismissKey);
  const showVersionMismatchBanner =
    versionMismatch !== null && versionMismatchDismissKey !== null && !versionMismatchDismissed;
  const hasMultipleRegisteredEnvironments = environments.length > 1;
  const versionMismatchServerLabel =
    hasMultipleRegisteredEnvironments && activeThread
      ? `${environmentById.get(activeThread.environmentId)?.label ?? serverConfig?.environment.label ?? activeThread.environmentId} server`
      : "server";
  const systemComposerBannerItems = useMemo<ComposerBannerStackItem[]>(() => {
    const items: ComposerBannerStackItem[] = [];
    const unavailableConnection = activeEnvironmentUnavailableState?.connection ?? null;
    const environmentReconnecting =
      unavailableConnection !== null &&
      (unavailableConnection.phase === "connecting" ||
        unavailableConnection.phase === "reconnecting");
    if (activeEnvironmentUnavailableState && unavailableConnection) {
      items.push({
        id: `environment-unavailable:${activeEnvironmentUnavailableState.environmentId}`,
        variant: unavailableConnection.phase === "error" ? "error" : "warning",
        icon: <WifiOffIcon />,
        title: `${activeEnvironmentUnavailableState.label}: ${connectionStatusTitle(unavailableConnection)}`,
        description:
          unavailableConnection.error ??
          "Reconnect this environment before sending messages or running actions.",
        actions: (
          <>
            <Button
              size="xs"
              disabled={environmentReconnecting}
              onClick={() =>
                void handleReconnectActiveEnvironment(
                  activeEnvironmentUnavailableState.environmentId,
                )
              }
            >
              {environmentReconnecting ? "Reconnecting..." : "Reconnect"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/connections" })}
            >
              Connections
            </Button>
          </>
        ),
      });
    }
    if (activeThread && showVersionMismatchBanner && versionMismatch && versionMismatchDismissKey) {
      items.push({
        id: `server-version:${activeThread.environmentId}`,
        variant: "default",
        icon: (
          <span
            className="size-1.5 rounded-full border border-muted-foreground/40"
            aria-hidden="true"
          />
        ),
        title: (
          <Tooltip>
            <TooltipTrigger
              render={
                <button type="button" className="cursor-help rounded-sm text-left">
                  Server version mismatch
                </button>
              }
            />
            <TooltipPopup side="top">
              {versionMismatchServerLabel} {versionMismatch.serverVersion}{" "}
              <span aria-hidden="true">→</span> {versionMismatch.clientVersion}
            </TooltipPopup>
          </Tooltip>
        ),
        description: versionMismatchGuidance(versionMismatchServerLabel),
        dismissLabel: "Dismiss version notice",
        onDismiss: () => {
          dismissVersionMismatch(versionMismatchDismissKey);
          setDismissedVersionMismatchKey(versionMismatchDismissKey);
        },
      });
    }
    return items;
  }, [
    activeEnvironmentUnavailableState,
    handleReconnectActiveEnvironment,
    navigate,
    setDismissedVersionMismatchKey,
    showVersionMismatchBanner,
    versionMismatch,
    versionMismatchDismissKey,
    activeThread,
    versionMismatchServerLabel,
  ]);
  const providerStatuses = serverConfig?.providers ?? EMPTY_PROVIDERS;
  const selectedProvider = resolveSelectableProvider(
    providerStatuses,
    selectedProviderByThreadId ?? threadProvider,
  );
  const projectDefaultRuntimeMode = resolveProjectSettings(
    serverConfig?.settings ?? settings,
    activeThread?.projectId ?? null,
    activeProject,
  ).settings.defaultRuntimeMode;
  const runtimeMode = resolveComposerRuntimeMode({
    isLocalDraftThread,
    provider: selectedProvider,
    composerRuntimeMode,
    threadRuntimeMode: activeThread?.runtimeMode,
    projectRuntimeMode: projectDefaultRuntimeMode,
  });
  const phase = derivePhase(
    threadProjection ? deriveThreadRuntime(threadProjection) : (activeThread?.runtime ?? null),
  );
  const activeRuntime = useMemo(
    () =>
      threadProjection ? deriveThreadRuntime(threadProjection) : (activeThread?.runtime ?? null),
    [threadProjection, activeThread?.runtime],
  );
  const runlessWorkStartedAt = useMemo(
    () => (threadProjection ? deriveRunlessWorkStartedAt(threadProjection) : null),
    [threadProjection],
  );
  const providerSubagentStatus = useMemo(
    () => (threadProjection ? deriveProviderSubagentStatus(threadProjection) : null),
    [threadProjection],
  );
  const onOpenRelatedThread = useCallback(
    (relatedThreadId: ThreadId) => {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, relatedThreadId)),
      });
    },
    [environmentId, navigate],
  );
  const openWorker = useCallback(
    (id: ThreadId, target: "panel" | "main" = "panel") => {
      useThreadDetailsStore.getState().setPopoverOpen(routeThreadRef, false);
      if (target === "main" || workerHost) onOpenRelatedThread(id);
      else useRightPanelStore.getState().openThread(routeThreadRef, id);
    },
    [onOpenRelatedThread, routeThreadRef, workerHost],
  );
  const resumableRunId = useMemo(
    () =>
      isServerThread && !threadDetailLoading
        ? resumableThreadRunId(threadProjection, activeRuntime?.lastErrorClass)
        : null,
    [isServerThread, threadProjection, threadDetailLoading, activeRuntime?.lastErrorClass],
  );
  const pendingRequests = useMemo(
    () =>
      threadProjection
        ? derivePendingThreadRequests(threadProjection)
        : { approvals: [], userInputs: [] },
    [threadProjection],
  );
  const pendingApprovals = useMemo(
    () =>
      pendingRequests.approvals.length === 0
        ? EMPTY_PENDING_APPROVALS
        : derivePendingApprovals(pendingRequests.approvals),
    [pendingRequests.approvals],
  );
  const allPendingUserInputs = useMemo(
    () =>
      pendingRequests.userInputs.length === 0
        ? EMPTY_PENDING_USER_INPUTS
        : derivePendingUserInputs(pendingRequests.userInputs),
    [pendingRequests.userInputs],
  );
  const pendingUserInputs =
    allPendingUserInputs.length === 0
      ? EMPTY_PENDING_USER_INPUTS
      : activeCaptain
        ? composerQuestions(allPendingUserInputs)
        : allPendingUserInputs.filter(isBlockingUserInput);
  const nonBlockingUserInputs =
    allPendingUserInputs.length === 0
      ? EMPTY_PENDING_USER_INPUTS
      : allPendingUserInputs.filter((request) => !isBlockingUserInput(request));
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const {
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress,
    activePendingResolvedAnswers,
    onSelectActivePendingUserInputOption,
    onChangeActivePendingUserInputCustomAnswer,
    onAdvanceActivePendingUserInput,
    onPreviousActivePendingUserInputQuestion,
  } = usePendingUserInput({
    threadRef: routeThreadRef,
    request: activePendingUserInput,
    composerRef,
    promptRef,
    onRespond: (requestId, answers) => onRespondToUserInput(requestId, answers),
  });
  const activePendingIsResponding = activePendingUserInput
    ? respondingUserInputRequestIds.includes(activePendingUserInput.requestId)
    : false;
  const activeProposedPlan = useMemo(() => {
    if (!latestRunSettled) {
      return null;
    }
    return findLatestProposedPlan(threadProjection, activeLatestRun?.runId ?? null);
  }, [activeLatestRun?.runId, threadProjection, latestRunSettled]);
  const composerHasAttachments = useComposerDraftStore(
    (store) => (store.getComposerDraft(composerDraftTarget)?.images.length ?? 0) > 0,
  );
  const freshSession = useFreshSession(routeThreadKey);
  const showPlanFollowUpPrompt =
    freshSession === undefined &&
    !composerHasAttachments &&
    pendingUserInputs.length === 0 &&
    interactionMode === "plan" &&
    latestRunSettled &&
    hasActionableProposedPlan(activeProposedPlan);
  const activePendingApproval = pendingApprovals[0] ?? null;
  // The composer holds approvals that arrive mid-typing; the timeline shows them once released.
  const [heldApprovalRequestIds, setHeldApprovalRequestIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const onHeldRequestIdsChange = useCallback((requestIds: ReadonlySet<string>) => {
    setHeldApprovalRequestIds((current) =>
      current.size === requestIds.size && [...requestIds].every((id) => current.has(id))
        ? current
        : requestIds,
    );
  }, []);
  const {
    beginLocalDispatch,
    resetLocalDispatch,
    localDispatchStartedAt,
    isPreparingWorktree: isLocallyPreparingWorktree,
    isSendBusy,
  } = useLocalDispatchState({
    activeThread,
    activeLatestRun,
    phase,
    activePendingApproval: activePendingApproval?.requestId ?? null,
    activePendingUserInput: activePendingUserInput?.requestId ?? null,
    threadError,
  });
  const [worktreeSetupOwner, setWorktreeSetupOwner] = useState<{
    ownerKey: string;
    environmentId: EnvironmentId;
    threadId: ThreadId;
  } | null>(null);
  const [heldWorktreeSetup, setHeldWorktreeSetup] = useState<WorktreeSetupSnapshot | null>(null);
  const worktreeSetupOwnerKey = draftId ?? routeThreadKey;
  const setupTarget =
    worktreeSetupOwner?.ownerKey === worktreeSetupOwnerKey ? worktreeSetupOwner : routeThreadRef;
  const worktreeSetupQuery = useEnvironmentQuery(
    worktreeSetupOwner?.ownerKey === worktreeSetupOwnerKey ||
      isLocallyPreparingWorktree ||
      activeLatestRun?.status === "preparing" ||
      activeThread?.worktreePath != null
      ? vcsEnvironment.worktreeSetup({
          environmentId: setupTarget.environmentId,
          input: { threadId: setupTarget.threadId },
        })
      : null,
  );
  useEffect(() => {
    const latest = worktreeSetupQuery.data;
    if (!latest) return;
    setHeldWorktreeSetup((current) =>
      current?.threadId === latest.threadId && current.sequence > latest.sequence
        ? current
        : latest,
    );
  }, [worktreeSetupQuery.data]);
  useEffect(() => {
    setHeldWorktreeSetup(null);
  }, [routeThreadKey]);
  const { snapshot: liveWorktreeSetup, isPreparingWorktree } = resolveWorktreeSetupProgress({
    threadId: setupTarget.threadId,
    localPreparing: isLocallyPreparingWorktree,
    runStatus: activeLatestRun?.status,
    latest: worktreeSetupQuery.data,
    latestKnown: worktreeSetupQuery.hasValue,
    held: heldWorktreeSetup,
  });
  const worktreeSetup = resolveVisibleWorktreeSetup({
    live: liveWorktreeSetup,
    recorded: null,
    turnStarted: activeLatestRun?.startedAt != null,
    followUpSent: activeThreadMessages.filter((message) => message.role === "user").length > 1,
  });
  const worktreeSetupBlocksSend =
    worktreeSetup !== null
      ? worktreeSetup.phase === "running" && !worktreeSetupAgentStarted(worktreeSetup)
      : isPreparingWorktree;
  const cancelWorktreeSetup = useAtomCommand(vcsEnvironment.cancelWorktreeSetup, {
    reportFailure: false,
  });
  const cancellingWorktreeKeysRef = useRef(new Set<string>());
  const [workLocallyResend, setWorkLocallyResend] = useState<{
    threadRef: ScopedThreadRef;
    message: OrchestrationV2ConversationMessage;
    runId: RunId;
    modelSelection: ModelSelection;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  } | null>(null);
  const onCancelWorktreeSetup = useCallback(() => {
    if (!worktreeSetup || worktreeSetup.phase !== "running") return;
    const target = {
      environmentId: setupTarget.environmentId,
      input: { threadId: worktreeSetup.threadId },
    };
    const key = scopedThreadKey(scopeThreadRef(target.environmentId, target.input.threadId));
    if (cancellingWorktreeKeysRef.current.has(key)) return;
    cancellingWorktreeKeysRef.current.add(key);
    void cancelWorktreeSetup(target).finally(() => cancellingWorktreeKeysRef.current.delete(key));
  }, [cancelWorktreeSetup, setupTarget.environmentId, worktreeSetup]);
  // Launch receipts arrive before preparation ends. Cancellation retains the
  // original failed run, so a local attempt reuses its persisted content in
  // this chat after the cleared workspace reaches the projection.
  const onWorktreeSetupWorkLocally = useCallback(() => {
    const message = threadProjection?.messages.findLast(
      (message) => message.role === "user" && message.runId === activeLatestRun?.runId,
    );
    if (
      !worktreeSetup ||
      worktreeSetup.phase !== "running" ||
      !activeThreadRef ||
      !activeThread ||
      !message ||
      !message.runId ||
      scopedThreadKey(activeThreadRef) !==
        scopedThreadKey(scopeThreadRef(setupTarget.environmentId, worktreeSetup.threadId))
    )
      return;
    const targetRef = scopeThreadRef(setupTarget.environmentId, worktreeSetup.threadId);
    const key = scopedThreadKey(targetRef);
    if (cancellingWorktreeKeysRef.current.has(key)) return;
    cancellingWorktreeKeysRef.current.add(key);
    const resend = {
      threadRef: targetRef,
      message,
      runId: message.runId,
      modelSelection: activeThread.modelSelection,
      runtimeMode: activeThread.runtimeMode,
      interactionMode: activeThread.interactionMode,
    };
    void (async () => {
      try {
        const result = await cancelWorktreeSetup({
          environmentId: targetRef.environmentId,
          input: { threadId: targetRef.threadId },
        });
        if (result._tag === "Success" && result.value.cancelled) setWorkLocallyResend(resend);
      } finally {
        cancellingWorktreeKeysRef.current.delete(key);
      }
    })();
  }, [
    activeLatestRun?.runId,
    activeThread,
    activeThreadRef,
    cancelWorktreeSetup,
    setupTarget.environmentId,
    threadProjection?.messages,
    worktreeSetup,
  ]);
  const onOpenWorktreeSetupTerminal = useMemo(() => {
    if (!worktreeSetup || !activeThreadRef || worktreeSetup.threadId !== activeThreadRef.threadId)
      return null;
    const setupThreadRef = activeThreadRef;
    return (terminalId: string) =>
      storeEnsureTerminal(setupThreadRef, terminalId, { open: true, active: true });
  }, [activeThreadRef, storeEnsureTerminal, worktreeSetup]);
  const isWorking =
    phase === "running" ||
    phase === "connecting" ||
    runlessWorkStartedAt !== null ||
    isSendBusy ||
    isConnecting;
  const activeWorkStartedAt = deriveActiveWorkStartedAt(
    activeLatestRun,
    activeRuntime,
    localDispatchStartedAt,
  );
  useEffect(() => {
    attachmentPreviewHandoffByMessageIdRef.current = attachmentPreviewHandoffByMessageId;
  }, [attachmentPreviewHandoffByMessageId]);
  const clearAttachmentPreviewHandoff = useCallback(
    (messageId: MessageId, previewUrls?: ReadonlyArray<string>) => {
      delete attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId];
      const currentPreviewUrls =
        previewUrls ?? attachmentPreviewHandoffByMessageIdRef.current[messageId] ?? [];
      setAttachmentPreviewHandoffByMessageId((existing) => {
        if (!(messageId in existing)) {
          return existing;
        }
        const next = { ...existing };
        delete next[messageId];
        attachmentPreviewHandoffByMessageIdRef.current = next;
        return next;
      });
      for (const previewUrl of currentPreviewUrls) {
        revokeBlobPreviewUrl(previewUrl);
      }
    },
    [],
  );
  const clearAttachmentPreviewHandoffs = useCallback(() => {
    attachmentPreviewPromotionInFlightByMessageIdRef.current = {};
    for (const previewUrls of Object.values(attachmentPreviewHandoffByMessageIdRef.current)) {
      for (const previewUrl of previewUrls) {
        revokeBlobPreviewUrl(previewUrl);
      }
    }
    attachmentPreviewHandoffByMessageIdRef.current = {};
    setAttachmentPreviewHandoffByMessageId({});
  }, []);
  useEffect(() => {
    return () => {
      clearAttachmentPreviewHandoffs();
      for (const message of optimisticUserMessagesRef.current) {
        revokeUserMessagePreviewUrls(message);
      }
    };
  }, [clearAttachmentPreviewHandoffs]);
  const handoffAttachmentPreviews = useCallback((messageId: MessageId, previewUrls: string[]) => {
    if (previewUrls.length === 0) return;

    const previousPreviewUrls = attachmentPreviewHandoffByMessageIdRef.current[messageId] ?? [];
    const nextPreviewUrlSet = new Set(previewUrls);
    for (const previewUrl of previousPreviewUrls) {
      if (!nextPreviewUrlSet.has(previewUrl)) {
        revokeBlobPreviewUrl(previewUrl);
      }
    }
    setAttachmentPreviewHandoffByMessageId((existing) => {
      const next = {
        ...existing,
        [messageId]: previewUrls,
      };
      attachmentPreviewHandoffByMessageIdRef.current = next;
      return next;
    });
  }, []);
  const displayServerMessages = useMessagesWithImages(environmentId, activeThreadMessages);
  useEffect(() => {
    if (typeof Image === "undefined" || displayServerMessages.length === 0) {
      return;
    }

    const cleanups: Array<() => void> = [];
    const userMessagesById = new Map<string, ChatMessage>(
      displayServerMessages
        .filter((message) => message.role === "user")
        .map((message) => [String(message.id), message] as const),
    );

    for (const [messageId, handoffPreviewUrls] of Object.entries(
      attachmentPreviewHandoffByMessageId,
    )) {
      if (attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId]) {
        continue;
      }

      const serverMessage = userMessagesById.get(messageId);
      if (!serverMessage?.attachments || serverMessage.attachments.length === 0) {
        continue;
      }

      const serverPreviewUrls = serverMessage.attachments.flatMap((attachment) =>
        attachment.type === "image" && attachment.previewUrl ? [attachment.previewUrl] : [],
      );
      if (
        serverPreviewUrls.length === 0 ||
        serverPreviewUrls.length !== handoffPreviewUrls.length ||
        serverPreviewUrls.some((previewUrl) => previewUrl.startsWith("blob:"))
      ) {
        continue;
      }

      attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId] = true;

      let cancelled = false;
      const imageInstances: HTMLImageElement[] = [];

      const preloadServerPreviews = Promise.all(
        serverPreviewUrls.map(
          (previewUrl) =>
            new Promise<void>((resolve, reject) => {
              const image = new Image();
              imageInstances.push(image);
              const handleLoad = () => resolve();
              const handleError = () =>
                reject(new Error(`Failed to load server preview for ${messageId}.`));
              image.addEventListener("load", handleLoad, { once: true });
              image.addEventListener("error", handleError, { once: true });
              image.src = previewUrl;
            }),
        ),
      );

      void preloadServerPreviews
        .then(() => {
          if (cancelled) {
            return;
          }
          clearAttachmentPreviewHandoff(messageId as MessageId, handoffPreviewUrls);
        })
        .catch(() => {
          if (!cancelled) {
            delete attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId];
          }
        });

      cleanups.push(() => {
        cancelled = true;
        delete attachmentPreviewPromotionInFlightByMessageIdRef.current[messageId];
        for (const image of imageInstances) {
          image.src = "";
        }
      });
    }

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [attachmentPreviewHandoffByMessageId, clearAttachmentPreviewHandoff, displayServerMessages]);
  const timelineMessages = useMemo(() => {
    const messages = displayServerMessages;
    const serverMessagesWithPreviewHandoff =
      Object.keys(attachmentPreviewHandoffByMessageId).length === 0
        ? messages
        : // Spread only fires for the few messages that actually changed;
          // unchanged ones early-return their original reference.
          // In-place mutation would break React's immutable state contract.
          messages.map((message) => {
            if (
              message.role !== "user" ||
              !message.attachments ||
              message.attachments.length === 0
            ) {
              return message;
            }
            const handoffPreviewUrls = attachmentPreviewHandoffByMessageId[message.id];
            if (!handoffPreviewUrls || handoffPreviewUrls.length === 0) {
              return message;
            }

            let changed = false;
            let imageIndex = 0;
            const attachments = message.attachments.map((attachment) => {
              if (attachment.type !== "image") {
                return attachment;
              }
              const handoffPreviewUrl = handoffPreviewUrls[imageIndex];
              imageIndex += 1;
              if (!handoffPreviewUrl || attachment.previewUrl === handoffPreviewUrl) {
                return attachment;
              }
              changed = true;
              return {
                ...attachment,
                previewUrl: handoffPreviewUrl,
              };
            });

            return changed ? { ...message, attachments } : message;
          });

    if (optimisticUserMessages.length === 0) {
      return serverMessagesWithPreviewHandoff;
    }
    const serverIds = new Set(serverMessagesWithPreviewHandoff.map((message) => message.id));
    const pendingMessages = optimisticUserMessages.filter((message) => !serverIds.has(message.id));
    if (pendingMessages.length === 0) {
      return serverMessagesWithPreviewHandoff;
    }
    return [...serverMessagesWithPreviewHandoff, ...pendingMessages];
  }, [attachmentPreviewHandoffByMessageId, displayServerMessages, optimisticUserMessages]);
  const searchHistoryMessages = useMessagesWithImages(
    environmentId,
    selectThreadMessages(searchHistory),
  );
  const timelineEntries = useThreadTimeline(
    searchHistory ?? threadProjection,
    searchHistory ? searchHistoryMessages : timelineMessages,
    hideCaptainWork,
  );

  const providerInstanceEntries = deriveProviderInstanceEntries(providerStatuses);
  const providerSubagentEntry = providerInstanceEntries.find(
    (entry) => entry.instanceId === activeThread?.providerInstanceId,
  );
  const providerSubagentModels = providerSubagentEntry?.models ?? [];
  const providerSubagentModelSlug = providerSubagentEntry
    ? resolveSelectableModel(
        providerSubagentEntry.driverKind,
        activeThread?.modelSelection.model,
        providerSubagentModels,
      )
    : null;
  const providerSubagentCatalogModel = providerSubagentModels.find(
    (model) => model.slug === providerSubagentModelSlug,
  );
  const providerSubagentModelLabel = providerSubagentCatalogModel
    ? getTriggerDisplayModelName(providerSubagentCatalogModel)
    : formatModelSlugName(activeThread?.modelSelection.model ?? "");
  const providerSubagentEffortLabel = activeThread
    ? formatModelSelectionEffort(
        activeThread.modelSelection,
        providerSubagentModels,
        threadProjection ? deriveReportedModelSelection(threadProjection) : null,
      )
    : null;

  const [dockedDraftHeroThreadKey, setDockedDraftHeroThreadKey] = useState<string | null>(null);
  const draftHeroDockRequested =
    activeThreadKey !== null && dockedDraftHeroThreadKey === activeThreadKey;
  const isDraftHeroState =
    isLocalDraftThread && timelineEntries.length === 0 && !isWorking && !draftHeroDockRequested;
  const [
    attachDraftHeroTransitionGroupRef,
    attachDraftHeroComposerAnchorRef,
    captureDraftHeroComposerRect,
  ] = useDraftHeroLayoutTransition(isDraftHeroState);
  const { turnDiffSummaries } = useTurnDiffSummaries(activeThread);

  const gitCwd = activeProject
    ? projectScriptCwd({
        project: { cwd: activeProject.workspaceRoot },
        worktreePath: activeThread?.worktreePath ?? null,
      })
    : null;
  const gitStatusCwd = activeThread?.worktreePath ?? gitCwd;
  const gitStatusQuery = useEnvironmentQuery(
    gitStatusCwd === null
      ? null
      : vcsEnvironment.status({
          environmentId,
          input: { cwd: gitStatusCwd },
        }),
  );
  const refreshCheckoutStatus = useAtomCommand(vcsEnvironment.refreshStatus);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const availableEditors = useAtomValue(primaryServerAvailableEditorsAtom);
  // Prefer an instance-id match so a custom Codex instance (e.g.
  // `codex_personal`) surfaces its own status/message in the banner rather
  // than the default Codex's. Falls back to first-match-by-kind when no
  // saved instance id is available or the instance no longer exists.
  const selectedProviderInstanceId =
    providerStatuses.find((status) => status.instanceId === selectedProviderByThreadId)
      ?.instanceId ?? null;
  const activeProviderInstanceId =
    selectedProviderInstanceId ??
    activeThread?.runtime?.providerInstanceId ??
    activeThread?.modelSelection.instanceId ??
    resolvedProject?.defaultModelSelection?.instanceId ??
    null;
  const activeProviderStatus = useMemo(() => {
    if (activeProviderInstanceId) {
      return (
        providerStatuses.find((status) => status.instanceId === activeProviderInstanceId) ?? null
      );
    }
    const defaultInstanceId = defaultInstanceIdForDriver(selectedProvider);
    return providerStatuses.find((status) => status.instanceId === defaultInstanceId) ?? null;
  }, [activeProviderInstanceId, providerStatuses, selectedProvider]);
  const activeThreadShell = useThreadShell(isServerThread ? activeThreadRef : null);
  const captainsEnabled = activeServerConfig?.settings.captainsEnabled === true;
  const startsAsCaptain = isLocalDraftThread && draftThread?.captain === true;
  const captainCommandAvailable =
    captainsEnabled &&
    !startsAsCaptain &&
    !isWorking &&
    (isLocalDraftThread ||
      (activeThreadShell && captainMenuState(activeThreadShell, true) === false));
  const setThreadCaptain = useSetThreadCaptain();
  const becomeCaptain = useCallback(async () => {
    if (isLocalDraftThread) {
      setDraftThreadContext(composerDraftTarget, { captain: true });
      return true;
    }
    return activeThreadRef !== null && (await setThreadCaptain(activeThreadRef, true));
  }, [
    activeThreadRef,
    composerDraftTarget,
    isLocalDraftThread,
    setDraftThreadContext,
    setThreadCaptain,
  ]);
  const activeWorkspaceCatalog = useEnvironmentQuery(
    gitCwd !== null && activeProviderStatus?.enabled
      ? serverEnvironment.providerWorkspaceCatalog({
          environmentId,
          input: {
            instanceId: activeProviderStatus.instanceId,
            cwd: gitCwd,
            ...(activeThreadShell?.source.toolOverrides?.skills
              ? { skillOverrides: activeThreadShell.source.toolOverrides.skills }
              : {}),
          },
        })
      : null,
  );
  const providerStatusBannerKey = getProviderStatusBannerKey(activeProviderStatus);
  const [dismissedProviderStatusBannerKey, setDismissedProviderStatusBannerKey] = useState<
    string | null
  >(null);
  useEffect(() => {
    if (providerStatusBannerKey === null && dismissedProviderStatusBannerKey !== null) {
      setDismissedProviderStatusBannerKey(null);
    }
  }, [dismissedProviderStatusBannerKey, providerStatusBannerKey]);
  const visibleProviderStatus = shouldShowProviderStatusBanner(
    activeProviderStatus,
    dismissedProviderStatusBannerKey,
  )
    ? activeProviderStatus
    : null;
  const hasTimelineTopBanner = Boolean(threadError) || visibleProviderStatus !== null;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeThreadWorktreePath = activeThread?.worktreePath ?? null;
  const activeWorkspaceRoot = activeThreadWorktreePath ?? activeProjectCwd ?? undefined;
  const fileProject = fileSourceRef ? fileSourceProject : activeProject;
  const fileRoot = fileSourceRef
    ? (fileSource?.worktreePath ?? fileSourceProject?.workspaceRoot)
    : activeWorkspaceRoot;
  const activeTerminalLaunchContext =
    terminalUiLaunchContext?.threadId === activeThreadId ? terminalUiLaunchContext : null;
  // Default true while loading to avoid toolbar flicker.
  const isScratch =
    activeProject != null && isScratchProject(activeProject, serverConfig?.scratchWorkspaceRoot);
  const isGitRepo = !isScratch && (gitStatusQuery.data?.isRepo ?? true);
  // The repositories the thread's folder covers: the project's, or a worktree thread's task
  // folder worktrees. The same query as the Review panel and thread details, so it is shared.
  const threadFolders = useEnvironmentQuery(
    activeProject && !isScratch && activeThread
      ? projectEnvironment.listFolders({
          environmentId,
          input: {
            projectId: activeProject.id,
            ...(activeThread.worktreePath ? { worktreePath: activeThread.worktreePath } : {}),
          },
        })
      : null,
  ).data;
  const threadReachesRepositories =
    threadFolders?.folders.some((folder) => folder.state === "git") ?? false;
  // A project covering other repositories can start worktree threads even when its own folder
  // is not a repository: each repository gets a worktree in the thread's folder.
  const worktreeRepositories = useMemo(
    () =>
      activeThreadWorktreePath === null
        ? (threadFolders?.folders.filter((folder) => folder.state === "git") ?? [])
        : [],
    [activeThreadWorktreePath, threadFolders],
  );
  const coversRepositories = worktreeRepositories.length > 0;
  const canUseWorktree = isGitRepo || coversRepositories;
  // A plain folder covering repositories, or a task folder of worktrees, has turn diffs and Git
  // views without being a repository itself; so does any thread whose turns changed one.
  const diffAvailable =
    isGitRepo ||
    threadReachesRepositories ||
    (threadProjection?.checkpointScopes.some((scope) => scope.kind === "repository") ?? false);
  const worktreeChoiceKey = activeProject ? `${environmentId}:${activeProject.id}` : "";
  const worktreeRepositoryChoice = useWorktreeRepositoryChoiceStore(
    (state) => state.byProjectKey[worktreeChoiceKey] ?? DEFAULT_WORKTREE_REPOSITORY_CHOICE,
  );
  const setWorktreeRepositoryChoice = useWorktreeRepositoryChoiceStore((state) => state.setChoice);
  const showComposerContextStrip = shouldShowComposerContextStrip({
    isNewThread: isDraftHeroState,
    persistInActiveThreads: settings.persistComposerContextStrip,
    hasActiveProject: activeProject !== null,
    isGitRepo,
    showEnvironmentIndicator: showComposerEnvironmentIndicator,
  });
  const initialDiffPanelGitScope =
    gitStatusQuery.data?.hasWorkingTreeChanges === true ? "working-tree" : "branch";
  const diffPanelGitStatusResolutionKey = gitStatusQuery.data ? "resolved" : "pending";
  const terminalShortcutLabelOptions = useMemo(
    () => ({
      context: {
        terminalFocus: true,
        terminalOpen: Boolean(terminalUiState.terminalOpen),
      },
    }),
    [terminalUiState.terminalOpen],
  );
  const splitTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.split", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const splitTerminalVerticalShortcutLabel = useMemo(
    () =>
      shortcutLabelForCommand(keybindings, "terminal.splitVertical", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const newTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.new", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const closeTerminalShortcutLabel = useMemo(
    () => shortcutLabelForCommand(keybindings, "terminal.close", terminalShortcutLabelOptions),
    [keybindings, terminalShortcutLabelOptions],
  );
  const onToggleDiff = useCallback(() => {
    if (!isServerThread) {
      return;
    }
    if (!diffOpen) {
      onDiffPanelOpen?.();
    }
    if (activeThreadRef) {
      const panels = useRightPanelStore.getState();
      if (workerHost) panels.open(activeThreadRef, "diff");
      else panels.toggle(activeThreadRef, "diff");
    }
  }, [activeThreadRef, diffOpen, isServerThread, onDiffPanelOpen, workerHost]);

  const envLocked = Boolean(
    reviewWorkspacePending ||
    (activeThread &&
      (activeThreadMessages.length > 0 || activeThread.activeProviderThreadId !== null)),
  );

  // Handle environment change for draft threads.  When the user picks a
  // different environment we update the draft context to point at the physical
  // project in that environment while keeping the same logical project.
  const onEnvironmentChange = useCallback(
    (nextEnvironmentId: EnvironmentId) => {
      if (envLocked || !draftId) return;
      const target = logicalProjectEnvironments.find(
        (env) => env.environmentId === nextEnvironmentId,
      );
      if (!target) return;
      setDraftThreadContext(draftId, {
        projectRef: scopeProjectRef(target.environmentId, target.projectId),
      });
    },
    [draftId, envLocked, logicalProjectEnvironments, setDraftThreadContext],
  );

  const activeTerminalGroup =
    terminalUiState.terminalGroups.find(
      (group) => group.id === terminalUiState.activeTerminalGroupId,
    ) ??
    terminalUiState.terminalGroups.find((group) =>
      group.terminalIds.includes(terminalUiState.activeTerminalId),
    ) ??
    null;
  const hasReachedSplitLimit =
    (activeTerminalGroup?.terminalIds.length ?? 0) >= MAX_TERMINALS_PER_GROUP;
  const setThreadError = useCallback(
    (targetThreadId: ThreadId | null, error: string | null) => {
      if (!targetThreadId) return;
      const nextError = sanitizeThreadErrorMessage(error);
      const nextEntry: LocalThreadErrorEntry = { message: nextError, at: Date.now() };
      if (
        shouldWriteThreadErrorToCurrentServerThread({
          activeServerThread,
          routeThreadRef,
          targetThreadId,
        })
      ) {
        setLocalServerErrorsByThreadKey((existing) => {
          if ((existing[routeThreadKey]?.message ?? null) === nextError) {
            return existing;
          }
          return {
            ...existing,
            [routeThreadKey]: nextEntry,
          };
        });
        return;
      }
      const localDraftErrorKey = draftId ?? targetThreadId;
      setLocalDraftErrorsByDraftId((existing) => {
        if ((existing[localDraftErrorKey]?.message ?? null) === nextError) {
          return existing;
        }
        return {
          ...existing,
          [localDraftErrorKey]: nextEntry,
        };
      });
    },
    [activeServerThread, draftId, routeThreadKey, routeThreadRef],
  );

  useEffect(() => {
    if (
      !workLocallyResend ||
      !activeThreadRef ||
      scopedThreadKey(activeThreadRef) !== scopedThreadKey(workLocallyResend.threadRef) ||
      activeThread?.worktreePath !== null ||
      activeLatestRun?.runId !== workLocallyResend.runId ||
      activeLatestRun?.status !== "failed" ||
      isSendBusy ||
      isConnecting ||
      threadDetailLoading ||
      activeEnvironmentUnavailable ||
      sendInFlightRef.current
    )
      return;
    setWorkLocallyResend(null);
    sendInFlightRef.current = true;
    void (async () => {
      try {
        const result = await startThreadTurn({
          environmentId: workLocallyResend.threadRef.environmentId,
          input: {
            threadId: workLocallyResend.threadRef.threadId,
            workLocallyAfterRunId: workLocallyResend.runId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: workLocallyResend.message.text,
              attachments: workLocallyResend.message.attachments,
              ...(workLocallyResend.message.context
                ? { context: workLocallyResend.message.context }
                : {}),
            },
            modelSelection: workLocallyResend.modelSelection,
            runtimeMode: workLocallyResend.runtimeMode,
            interactionMode: workLocallyResend.interactionMode,
            dispatchMode: "start",
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setThreadError(
            workLocallyResend.threadRef.threadId,
            error instanceof Error ? error.message : "Could not continue in the local checkout.",
          );
        }
      } finally {
        sendInFlightRef.current = false;
      }
    })();
  }, [
    workLocallyResend,
    activeThreadRef,
    activeThread?.worktreePath,
    activeLatestRun?.status,
    activeLatestRun?.runId,
    isSendBusy,
    isConnecting,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    startThreadTurn,
    setThreadError,
  ]);
  const interruptContextRef = useRef({ activeThread, setThreadError, worktreeSetupBlocksSend });
  interruptContextRef.current = { activeThread, setThreadError, worktreeSetupBlocksSend };
  const onInterrupt = useCallback(async () => {
    const { activeThread, setThreadError, worktreeSetupBlocksSend } = interruptContextRef.current;
    if (activeThread && worktreeSetupBlocksSend) {
      const cancelled = await cancelWorktreeSetup({
        environmentId: activeThread.environmentId,
        input: { threadId: activeThread.id },
      });
      if (cancelled._tag === "Success" && cancelled.value.cancelled) return;
    }
    const input = buildRunningThreadTurnInterruptInput(activeThread);
    if (!input || !activeThread) return;
    const result = await interruptThreadTurn({
      environmentId: activeThread.environmentId,
      input,
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setThreadError(
        activeThread.id,
        error instanceof Error ? error.message : "Failed to interrupt the current turn.",
      );
    }
  }, [cancelWorktreeSetup, interruptThreadTurn]);
  const canInterruptRunningThread = buildRunningThreadTurnInterruptInput(activeThread) !== null;

  const focusComposer = useCallback(() => {
    composerRef.current?.focusAtEnd();
  }, [composerRef]);
  const scheduleComposerFocus = useCallback(() => {
    window.requestAnimationFrame(() => {
      focusComposer();
    });
  }, [focusComposer]);
  const addTerminalContextToDraft = useCallback(
    (selection: TerminalContextSelection) => {
      composerRef.current?.addTerminalContext(selection);
    },
    [composerRef],
  );
  const setTerminalOpen = useCallback(
    (open: boolean) => {
      if (!activeThreadRef || (open && reviewWorkspacePending)) return;
      storeSetTerminalOpen(activeThreadRef, open);
    },
    [activeThreadRef, reviewWorkspacePending, storeSetTerminalOpen],
  );
  const toggleTerminalVisibility = useCallback(() => {
    if (!activeThreadRef || reviewWorkspacePending) return;
    const nextOpen = !terminalUiState.terminalOpen;
    if (nextOpen && terminalUiState.terminalIds.length === 0) {
      // Setup can create a terminal before this client's drawer has mounted.
      const existingTerminalId =
        runningTerminalIds.find((id) => !panelTerminalIds.has(id)) ??
        activeServerOrderedTerminalIds.find((id) => !panelTerminalIds.has(id));
      if (existingTerminalId !== undefined) {
        storeEnsureTerminal(activeThreadRef, existingTerminalId, { open: true, active: true });
        return;
      }
      if (!activeThreadId || !activeProject) {
        return;
      }
      const cwdForOpen = gitCwd ?? activeProject.workspaceRoot;
      if (!cwdForOpen) {
        return;
      }
      const terminalId = nextTerminalId(allocatableActiveTerminalIds);
      storeEnsureTerminal(activeThreadRef, terminalId, { open: true });
      void openTerminal({
        environmentId,
        input: {
          threadId: activeThreadId,
          terminalId,
          cwd: cwdForOpen,
          ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
          env: projectScriptRuntimeEnv({
            project: { cwd: activeProject.workspaceRoot },
            worktreePath: activeThreadWorktreePath,
          }),
        },
      });
      return;
    }
    setTerminalOpen(nextOpen);
  }, [
    activeServerOrderedTerminalIds,
    reviewWorkspacePending,
    activeProject,
    activeThreadId,
    activeThreadRef,
    activeThreadWorktreePath,
    allocatableActiveTerminalIds,
    environmentId,
    gitCwd,
    openTerminal,
    panelTerminalIds,
    runningTerminalIds,
    setTerminalOpen,
    storeEnsureTerminal,
    terminalUiState.terminalIds.length,
    terminalUiState.terminalOpen,
  ]);
  const splitTerminal = useCallback(
    (direction: "horizontal" | "vertical" = "horizontal") => {
      if (!activeThreadRef || hasReachedSplitLimit || !activeThreadId || !activeProject) {
        return;
      }
      const cwdForOpen = gitCwd ?? activeProject.workspaceRoot;
      if (!cwdForOpen) {
        return;
      }
      const terminalId = nextTerminalId(allocatableActiveTerminalIds);
      if (direction === "vertical") {
        storeSplitTerminalVertical(activeThreadRef, terminalId);
      } else {
        storeSplitTerminal(activeThreadRef, terminalId);
      }
      setTerminalFocusRequestId((value) => value + 1);
      void openTerminal({
        environmentId,
        input: {
          threadId: activeThreadId,
          terminalId,
          cwd: cwdForOpen,
          ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
          env: projectScriptRuntimeEnv({
            project: { cwd: activeProject.workspaceRoot },
            worktreePath: activeThreadWorktreePath,
          }),
        },
      });
    },
    [
      activeProject,
      activeThreadId,
      allocatableActiveTerminalIds,
      activeThreadRef,
      openTerminal,
      activeThreadWorktreePath,
      environmentId,
      gitCwd,
      hasReachedSplitLimit,
      storeSplitTerminal,
      storeSplitTerminalVertical,
    ],
  );
  const createNewTerminal = useCallback(() => {
    if (!activeThreadRef || !activeThreadId || !activeProject) {
      return;
    }
    const cwdForOpen = gitCwd ?? activeProject.workspaceRoot;
    if (!cwdForOpen) {
      return;
    }
    const terminalId = nextTerminalId(allocatableActiveTerminalIds);
    storeNewTerminal(activeThreadRef, terminalId);
    setTerminalFocusRequestId((value) => value + 1);
    void openTerminal({
      environmentId,
      input: {
        threadId: activeThreadId,
        terminalId,
        cwd: cwdForOpen,
        ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
        env: projectScriptRuntimeEnv({
          project: { cwd: activeProject.workspaceRoot },
          worktreePath: activeThreadWorktreePath,
        }),
      },
    });
  }, [
    activeProject,
    activeThreadId,
    allocatableActiveTerminalIds,
    activeThreadRef,
    openTerminal,
    activeThreadWorktreePath,
    environmentId,
    gitCwd,
    storeNewTerminal,
  ]);
  const closeTerminal = useCallback(
    (targets: TerminalCloseTargets, source?: TerminalCloseSource) => {
      if (!activeThreadRef) return;
      void closeTerminals(activeThreadRef, targets, source).then((closed) => {
        if (closed) setTerminalFocusRequestId((value) => value + 1);
      });
    },
    [activeThreadRef, closeTerminals],
  );
  const runProjectScript = useCallback(
    async (
      script: ProjectScript,
      options?: {
        cwd?: string;
        env?: Record<string, string>;
        worktreePath?: string | null;
        preferNewTerminal?: boolean;
        rememberAsLastInvoked?: boolean;
      },
    ) => {
      if (!activeThreadId || !activeProject || !activeThread) return;
      if (options?.rememberAsLastInvoked !== false) {
        setLastInvokedScriptByProjectId((current) => {
          if (current[activeProject.id] === script.id) return current;
          return { ...current, [activeProject.id]: script.id };
        });
      }
      const targetCwd = options?.cwd ?? gitCwd ?? activeProject.workspaceRoot;
      const baseTerminalId =
        terminalUiState.activeTerminalId || activeKnownTerminalIds[0] || DEFAULT_THREAD_TERMINAL_ID;
      const isBaseTerminalBusy = runningTerminalIds.includes(baseTerminalId);
      const wantsNewTerminal = Boolean(options?.preferNewTerminal) || isBaseTerminalBusy;
      const shouldCreateNewTerminal = wantsNewTerminal;
      const targetWorktreePath = options?.worktreePath ?? activeThread.worktreePath ?? null;

      setTerminalUiLaunchContext({
        threadId: activeThreadId,
        cwd: targetCwd,
        worktreePath: targetWorktreePath,
      });
      setTerminalOpen(true);
      if (!activeThreadRef) {
        return;
      }
      setTerminalFocusRequestId((value) => value + 1);

      const runtimeEnv = projectScriptRuntimeEnv({
        project: {
          cwd: activeProject.workspaceRoot,
        },
        worktreePath: targetWorktreePath,
        ...(options?.env ? { extraEnv: options.env } : {}),
      });
      const targetTerminalId = shouldCreateNewTerminal
        ? nextTerminalId(allocatableActiveTerminalIds)
        : baseTerminalId;
      const openTerminalInput: TerminalOpenInput = shouldCreateNewTerminal
        ? {
            threadId: activeThreadId,
            terminalId: targetTerminalId,
            cwd: targetCwd,
            ...(targetWorktreePath !== null ? { worktreePath: targetWorktreePath } : {}),
            env: runtimeEnv,
            cols: SCRIPT_TERMINAL_COLS,
            rows: SCRIPT_TERMINAL_ROWS,
            ...(script.stopOnSettle ? { stopOnSettle: true } : {}),
          }
        : {
            threadId: activeThreadId,
            terminalId: targetTerminalId,
            cwd: targetCwd,
            ...(targetWorktreePath !== null ? { worktreePath: targetWorktreePath } : {}),
            env: runtimeEnv,
            ...(script.stopOnSettle ? { stopOnSettle: true } : {}),
          };

      if (shouldCreateNewTerminal) {
        storeNewTerminal(activeThreadRef, targetTerminalId);
      } else {
        storeSetActiveTerminal(activeThreadRef, targetTerminalId);
      }

      const openResult = await openTerminal({ environmentId, input: openTerminalInput });
      if (openResult._tag === "Failure") {
        if (!isAtomCommandInterrupted(openResult)) {
          const error = squashAtomCommandFailure(openResult);
          setThreadError(
            activeThreadId,
            error instanceof Error ? error.message : `Failed to run script "${script.name}".`,
          );
        }
        return;
      }

      const writeResult = await writeTerminal({
        environmentId,
        input: {
          threadId: activeThreadId,
          terminalId: targetTerminalId,
          data: `${script.command}\r`,
        },
      });
      if (writeResult._tag === "Failure" && !isAtomCommandInterrupted(writeResult)) {
        const error = squashAtomCommandFailure(writeResult);
        setThreadError(
          activeThreadId,
          error instanceof Error ? error.message : `Failed to run script "${script.name}".`,
        );
      }
    },
    [
      activeProject,
      activeThread,
      activeThreadId,
      activeThreadRef,
      gitCwd,
      setTerminalOpen,
      setThreadError,
      storeNewTerminal,
      storeSetActiveTerminal,
      setLastInvokedScriptByProjectId,
      environmentId,
      openTerminal,
      activeKnownTerminalIds,
      allocatableActiveTerminalIds,
      runningTerminalIds,
      terminalUiState.activeTerminalId,
      writeTerminal,
    ],
  );

  const persistProjectScripts = useCallback(
    async (input: {
      projectId: ProjectId;
      projectCwd: string;
      previousScripts: ReadonlyArray<ProjectScript>;
      nextScripts: ReadonlyArray<ProjectScript>;
      keybinding?: string | null;
      keybindingCommand: KeybindingCommand;
    }): Promise<AtomCommandResult<void, unknown>> => {
      const updateResult = mapAtomCommandResult(
        await updateSettings({
          environmentId,
          input: {
            patch: {
              projectSettingsOverrides: {
                [input.projectId]: {
                  ...settings.projectSettingsOverrides[input.projectId],
                  defaultProjectScripts: input.nextScripts,
                },
              },
            },
          },
        }),
        () => undefined,
      );
      if (updateResult._tag === "Failure") {
        return updateResult;
      }

      const keybindingRule = decodeProjectScriptKeybindingRule({
        keybinding: input.keybinding,
        command: input.keybindingCommand,
      });

      if (isElectron && keybindingRule) {
        return mapAtomCommandResult(
          await upsertKeybinding({
            environmentId,
            input: keybindingRule,
          }),
          () => undefined,
        );
      }
      return updateResult;
    },
    [environmentId, settings.projectSettingsOverrides, updateSettings, upsertKeybinding],
  );
  const saveProjectScript = useCallback(
    async (input: NewProjectScriptInput): Promise<AtomCommandResult<void, unknown>> => {
      if (!activeProject) {
        return AsyncResult.success(undefined);
      }
      const nextId = nextProjectScriptId(
        input.name,
        activeProjectScripts.map((script) => script.id),
      );
      const nextScript = buildProjectScript(nextId, input);
      const nextScripts = [
        ...activeProjectScripts.map((script) => releaseClaimedRoles(script, input)),
        nextScript,
      ];

      return persistProjectScripts({
        projectId: activeProject.id,
        projectCwd: activeProject.workspaceRoot,
        previousScripts: activeProjectScripts,
        nextScripts,
        keybinding: input.keybinding,
        keybindingCommand: commandForProjectScript(nextId),
      });
    },
    [activeProject, activeProjectScripts, persistProjectScripts],
  );
  const updateProjectScript = useCallback(
    async (
      scriptId: string,
      input: NewProjectScriptInput,
    ): Promise<AtomCommandResult<void, unknown>> => {
      if (!activeProject) {
        return AsyncResult.success(undefined);
      }
      const existingScript = activeProjectScripts.find((script) => script.id === scriptId);
      if (!existingScript) {
        return AsyncResult.failure(Cause.fail(new Error("Script not found.")));
      }

      const updatedScript = buildProjectScript(existingScript.id, input, existingScript);
      const nextScripts = activeProjectScripts.map((script) =>
        script.id === scriptId ? updatedScript : releaseClaimedRoles(script, input),
      );

      return persistProjectScripts({
        projectId: activeProject.id,
        projectCwd: activeProject.workspaceRoot,
        previousScripts: activeProjectScripts,
        nextScripts,
        keybinding: input.keybinding,
        keybindingCommand: commandForProjectScript(scriptId),
      });
    },
    [activeProject, activeProjectScripts, persistProjectScripts],
  );
  const deleteProjectScript = useCallback(
    async (scriptId: string): Promise<AtomCommandResult<void, unknown>> => {
      if (!activeProject) {
        return AsyncResult.success(undefined);
      }
      const nextScripts = activeProjectScripts.filter((script) => script.id !== scriptId);

      const deletedName = activeProjectScripts.find((s) => s.id === scriptId)?.name;

      const result = await persistProjectScripts({
        projectId: activeProject.id,
        projectCwd: activeProject.workspaceRoot,
        previousScripts: activeProjectScripts,
        nextScripts,
        keybinding: null,
        keybindingCommand: commandForProjectScript(scriptId),
      });
      if (result._tag === "Success") {
        toastManager.add({
          type: "success",
          title: `Deleted action "${deletedName ?? "Unknown"}"`,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not delete action",
            description: error instanceof Error ? error.message : "An unexpected error occurred.",
          }),
        );
      }
      return result;
    },
    [activeProject, activeProjectScripts, persistProjectScripts],
  );

  const handleRuntimeModeChange = useCallback(
    (mode: RuntimeMode) => {
      if (mode === runtimeMode) return;
      setComposerDraftRuntimeMode(composerDraftTarget, mode);
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, { runtimeMode: mode });
      }
      scheduleComposerFocus();
    },
    [
      isLocalDraftThread,
      runtimeMode,
      scheduleComposerFocus,
      composerDraftTarget,
      setComposerDraftRuntimeMode,
      setDraftThreadContext,
    ],
  );

  const handleInteractionModeChange = useCallback(
    (mode: ProviderInteractionMode) => {
      if (mode === interactionMode) return;
      setComposerDraftInteractionMode(composerDraftTarget, mode);
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, { interactionMode: mode });
      }
      scheduleComposerFocus();
    },
    [
      interactionMode,
      isLocalDraftThread,
      scheduleComposerFocus,
      composerDraftTarget,
      setComposerDraftInteractionMode,
      setDraftThreadContext,
    ],
  );
  const toggleInteractionMode = useCallback(() => {
    handleInteractionModeChange(interactionMode === "plan" ? "default" : "plan");
  }, [handleInteractionModeChange, interactionMode]);
  const createBrowserSurface = useCallback(
    (profileId?: string) => {
      if (!activeThreadRef) return;
      if (!isPreviewAvailableFor(activeThreadRef?.environmentId)) {
        toastManager.add({
          type: "info",
          title: "Browser unavailable",
          description: "This environment does not support the integrated browser.",
        });
        return;
      }
      void addBrowserSurface({
        threadRef: activeThreadRef,
        openPreview,
        ...(profileId === undefined ? {} : { profileId }),
      }).then((result) => {
        if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
        toastManager.add({ type: "error", title: "Unable to open browser tab" });
      });
    },
    [activeThreadRef, openPreview],
  );
  const setBrowserMuted = useCallback(
    (tabId: string, muted: boolean) => {
      if (!activeThreadRef) return;
      const runtimeTabId = previewRuntimeTabId(
        activeThreadRef,
        activePreviewState.serverEpoch,
        tabId,
      );
      void previewBridge?.setAudioMuted?.(runtimeTabId, muted);
    },
    [activeThreadRef, activePreviewState.serverEpoch],
  );

  const reopenInFlight = useRef(false);
  const restoreLastClosedView = useCallback(async () => {
    if (reopenInFlight.current) return;
    const closed = useClosedViewStore.getState();
    const panels = useRightPanelStore.getState();
    const plan = planNextReopen(closed.entries, (entry) => {
      const shell = readThreadShell(entry.threadRef);
      return {
        environmentKnown: environmentById.has(entry.threadRef.environmentId),
        catalogReady: environmentCatalogReady,
        ownerExists: shell !== null,
        viewGone:
          entry.kind === "panel-tab" &&
          entry.surface.kind === "side-chat" &&
          readThreadShell(scopeThreadRef(entry.threadRef.environmentId, entry.surface.threadId)) ===
            null,
        shellLive:
          appAtomRegistry.get(environmentShell.stateValueAtom(entry.threadRef.environmentId))
            .status === "live",
        panel: selectThreadRightPanelState(panels.byThreadKey, entry.threadRef),
      };
    });
    for (const entry of plan.drop) closed.remove(entry.id);
    const entry = plan.restore;
    if (!entry) return;
    reopenInFlight.current = true;
    try {
      const shell = readThreadShell(entry.threadRef);
      const restored = await reopenClosedView(entry, {
        openPreview,
        workspaceAvailable:
          shell !== null &&
          readProject(scopeProjectRef(entry.threadRef.environmentId, shell.projectId)) !== null,
      });
      if (!restored) {
        closed.defer(entry.id);
        return;
      }
      closed.remove(entry.id);
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(entry.threadRef),
      });
    } finally {
      reopenInFlight.current = false;
    }
  }, [environmentById, environmentCatalogReady, navigate, openPreview]);

  const addDiffSurface = useCallback(() => {
    if (!activeThreadRef || !isServerThread || !diffAvailable) return;
    useRightPanelStore.getState().open(activeThreadRef, "diff");
    onDiffPanelOpen?.();
  }, [activeThreadRef, diffAvailable, isServerThread, onDiffPanelOpen]);
  const addFilesSurface = useCallback(() => {
    if (!activeThreadRef || !activeProject) return;
    useRightPanelStore.getState().open(activeThreadRef, "files");
  }, [activeProject, activeThreadRef]);
  /** Resolves to whether the side chat opened. */
  const addSideChatSurface = useCallback(
    async (prompt?: string): Promise<boolean> => {
      if (!activeThreadRef || !sideChatAvailable) return false;
      setSideChatFocusRequest((value) => value + 1);
      const sideThreadId = newThreadId();
      const sideRef = scopeThreadRef(environmentId, sideThreadId);
      // A side chat starts with the model, reasoning level and permissions the parent's composer
      // shows. Plan mode is the parent's task, so the side chat starts in default mode.
      const drafts = useComposerDraftStore.getState();
      const modelSelection = selectedComposerModel(composerRef);
      if (modelSelection) drafts.setModelSelection(sideRef, modelSelection);
      drafts.setRuntimeMode(sideRef, runtimeMode);
      drafts.setInteractionMode(sideRef, "default");
      const question = prompt?.trim() ?? "";
      if (question !== "") {
        drafts.setPrompt(sideRef, question);
        requestSideChatSend(sideRef);
      }
      setOpeningSides((current) => [
        ...current,
        { environmentId, parentId: activeThreadRef.threadId, threadId: sideThreadId },
      ]);
      useRightPanelStore.getState().openSideChat(activeThreadRef, sideThreadId);
      const opening = openSide({
        environmentId,
        input: { threadId: activeThreadRef.threadId, sideThreadId },
      });
      sideOpeningPromises.current.set(sideThreadId, opening);
      const result = await opening;
      sideOpeningPromises.current.delete(sideThreadId);
      if (result._tag === "Failure") {
        setOpeningSides((current) => current.filter((side) => side.threadId !== sideThreadId));
        useRightPanelStore.getState().closeSurface(activeThreadRef, `side-chat:${sideThreadId}`);
        useComposerDraftStore.getState().clearDraftThread(sideRef);
        if (!isAtomCommandInterrupted(result))
          toastManager.add({
            type: "error",
            title: "Could not open side chat",
            description: String(squashAtomCommandFailure(result)),
          });
        return false;
      }
      return true;
    },
    [activeThreadRef, sideChatAvailable, openSide, environmentId, runtimeMode],
  );
  /** Closing keeps a side chat that was used; one never sent a message is deleted. */
  const closeSideChat = useCallback(
    async (threadId: ThreadId) => {
      if (!activeThreadRef) return;
      await sideOpeningPromises.current.get(threadId);
      const ref = scopeThreadRef(environmentId, threadId);
      // The server deletes a side chat that never started a turn; its seeded draft goes with it.
      const unused = readThreadShell(ref)?.latestRun == null;
      const result = await closeSide({
        environmentId,
        input: { threadId, onlyIfUnused: true },
      });
      if (result._tag === "Success" && unused) {
        useComposerDraftStore.getState().clearDraftThread(ref);
      }
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: "Could not close side chat",
          description: String(squashAtomCommandFailure(result)),
        });
      }
    },
    [activeThreadRef, closeSide, environmentId],
  );
  const deleteSideChat = useCallback(
    async (threadId: ThreadId) => {
      if (!activeThreadRef || sideDeleting.current.has(threadId)) return;
      const ref = scopeThreadRef(environmentId, threadId);
      if (getClientSettings().confirmThreadDelete) {
        const api = readLocalApi();
        const title = readThreadShell(ref)?.title ?? "Side chat";
        const confirmed = await settlePromise(() =>
          api
            ? api.dialogs.confirm(
                [
                  `Delete side chat "${title}"?`,
                  "This permanently clears the side chat and its subagents.",
                ].join("\n"),
              )
            : Promise.resolve(false),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      sideDeleting.current.add(threadId);
      try {
        await sideOpeningPromises.current.get(threadId);
        const result = await deleteThread({ environmentId, input: { threadId } });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) throw squashAtomCommandFailure(result);
          return;
        }
        clearPendingUserInputDrafts(ref);
        useComposerDraftStore.getState().clearDraftThread(ref);
        setOpeningSides((current) => current.filter((side) => side.threadId !== threadId));
        useRightPanelStore.getState().closeSurface(activeThreadRef, `side-chat:${threadId}`);
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: "Could not delete side chat",
          description: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        sideDeleting.current.delete(threadId);
      }
    },
    [activeThreadRef, deleteThread, environmentId],
  );
  const addAgentsSurface = useCallback(() => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().open(activeThreadRef, "agents");
  }, [activeThreadRef]);
  const openFileSurface = useCallback(
    (relativePath: string) => {
      if (!activeThreadRef || !fileProject) return;
      useRightPanelStore
        .getState()
        .openFile(activeThreadRef, relativePath, undefined, activeFileSurface?.sourceThreadId);
    },
    [activeFileSurface?.sourceThreadId, fileProject, activeThreadRef],
  );
  const togglePreviewPanel = useCallback(() => {
    if (!activeThreadRef || !isPreviewAvailableFor(activeThreadRef?.environmentId)) return;
    if (previewPanelOpen) {
      useRightPanelStore.getState().close(activeThreadRef);
      return;
    }
    const activeTabId = activePreviewState.activeTabId;
    if (activeTabId) {
      useRightPanelStore.getState().openBrowser(activeThreadRef, activeTabId);
    } else {
      createBrowserSurface();
    }
  }, [activePreviewState.activeTabId, activeThreadRef, createBrowserSurface, previewPanelOpen]);
  const closePreviewPanel = useCallback(() => {
    if (activeThreadRef) {
      setMaximizedRightPanelThreadKey(null);
      useRightPanelStore.getState().close(activeThreadRef);
    }
  }, [activeThreadRef]);
  const addTerminalSurface = useCallback(() => {
    if (!activeThreadRef || !activeThreadId || !activeProject) return;
    const cwd = gitCwd ?? activeProject.workspaceRoot;
    const terminalId = nextTerminalId(allocatableActiveTerminalIds);
    useRightPanelStore.getState().openTerminal(activeThreadRef, terminalId);
    setTerminalFocusRequestId((value) => value + 1);
    void openTerminal({
      environmentId: activeThreadRef.environmentId,
      input: {
        threadId: activeThreadId,
        terminalId,
        cwd,
        ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
        env: projectScriptRuntimeEnv({
          project: { cwd: activeProject.workspaceRoot },
          worktreePath: activeThreadWorktreePath,
        }),
      },
    });
  }, [
    activeProject,
    activeThreadId,
    activeThreadRef,
    activeThreadWorktreePath,
    allocatableActiveTerminalIds,
    gitCwd,
    openTerminal,
  ]);
  const splitPanelTerminal = useCallback(
    (direction: "horizontal" | "vertical" = "horizontal") => {
      if (
        !activeThreadRef ||
        !activeThreadId ||
        !activeProject ||
        activeRightPanelSurface?.kind !== "terminal" ||
        activeRightPanelSurface.terminalIds.length >= MAX_TERMINALS_PER_GROUP
      ) {
        return;
      }
      const terminalId = nextTerminalId(allocatableActiveTerminalIds);
      const cwd = gitCwd ?? activeProject.workspaceRoot;
      useRightPanelStore
        .getState()
        .splitTerminal(activeThreadRef, activeRightPanelSurface.id, terminalId, direction);
      setTerminalFocusRequestId((value) => value + 1);
      void openTerminal({
        environmentId: activeThreadRef.environmentId,
        input: {
          threadId: activeThreadId,
          terminalId,
          cwd,
          ...(activeThreadWorktreePath != null ? { worktreePath: activeThreadWorktreePath } : {}),
          env: projectScriptRuntimeEnv({
            project: { cwd: activeProject.workspaceRoot },
            worktreePath: activeThreadWorktreePath,
          }),
        },
      });
    },
    [
      activeProject,
      activeRightPanelSurface,
      activeThreadId,
      activeThreadRef,
      activeThreadWorktreePath,
      allocatableActiveTerminalIds,
      gitCwd,
      openTerminal,
    ],
  );
  const splitPanelTerminalVertical = useCallback(() => {
    splitPanelTerminal("vertical");
  }, [splitPanelTerminal]);
  const activatePanelTerminal = useCallback(
    (terminalId: string) => {
      if (!activeThreadRef || activeRightPanelSurface?.kind !== "terminal") return;
      useRightPanelStore
        .getState()
        .activateTerminal(activeThreadRef, activeRightPanelSurface.id, terminalId);
      setTerminalFocusRequestId((value) => value + 1);
    },
    [activeRightPanelSurface, activeThreadRef],
  );
  const activateRightPanelSurface = useCallback(
    (surface: RightPanelSurface) => {
      if (!activeThreadRef) return;
      useRightPanelStore.getState().activateSurface(activeThreadRef, surface.id);
      if (surface.kind === "preview" && surface.resourceId) {
        setActivePreviewTab(activeThreadRef, surface.resourceId);
      }
      if (surface.kind === "terminal") {
        setTerminalFocusRequestId((value) => value + 1);
      }
      if (surface.kind === "diff" && !diffOpen) {
        onDiffPanelOpen?.();
      }
    },
    [activeThreadRef, diffOpen, onDiffPanelOpen],
  );
  const toggleRightPanel = useCallback(() => {
    if (!activeThreadRef) return;
    if (rightPanelOpen) {
      closePreviewPanel();
      return;
    }
    useRightPanelStore.getState().toggleVisibility(activeThreadRef);
  }, [activeThreadRef, closePreviewPanel, rightPanelOpen]);
  const toggleRightPanelMaximized = useCallback(() => {
    if (!canMaximizeRightPanel) return;
    setMaximizedRightPanelThreadKey((threadKey) =>
      threadKey === routeThreadKey ? null : routeThreadKey,
    );
  }, [canMaximizeRightPanel, routeThreadKey]);
  const syncActivePreviewSurface = useCallback(() => {
    if (!activeThreadRef) return;
    const nextActiveSurface = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      activeThreadRef,
    );
    if (nextActiveSurface?.kind === "preview" && nextActiveSurface.resourceId) {
      setActivePreviewTab(activeThreadRef, nextActiveSurface.resourceId);
    }
  }, [activeThreadRef]);
  const closeRightPanelSurfaces = useCallback(
    async (surfaces: readonly RightPanelSurface[]) => {
      if (!activeThreadRef) return;
      const terminalIds = surfaces.flatMap((surface) =>
        surface.kind === "terminal" ? surface.terminalIds : [],
      );
      // Cancel or failure must also leave the non-terminal tabs untouched.
      if (terminalIds.length && !(await closeTerminals(activeThreadRef, terminalIds))) return;
      for (const surface of surfaces) {
        // The close handler removed only the requested panes. Keep any new splits.
        if (surface.kind === "terminal") continue;
        if (surface.kind === "side-chat") void closeSideChat(surface.threadId);
        if (surface.kind === "preview" && surface.resourceId) {
          void closePreviewSession({
            closePreview,
            snapshot: activePreviewState.sessions[surface.resourceId] ?? null,
            tabId: surface.resourceId,
            threadRef: activeThreadRef,
          });
        }
        useRightPanelStore.getState().closeSurface(activeThreadRef, surface.id);
      }
      syncActivePreviewSurface();
    },
    [
      activeThreadRef,
      activePreviewState.sessions,
      closePreview,
      closeSideChat,
      closeTerminals,
      syncActivePreviewSurface,
    ],
  );
  const closeRightPanelSurface = useCallback(
    (surface: RightPanelSurface) => {
      void closeRightPanelSurfaces([surface]);
    },
    [closeRightPanelSurfaces],
  );
  const closeOtherRightPanelSurfaces = useCallback(
    (surface: RightPanelSurface) => {
      void closeRightPanelSurfaces(
        rightPanelState.surfaces.filter((entry) => entry.id !== surface.id),
      );
    },
    [closeRightPanelSurfaces, rightPanelState.surfaces],
  );
  const closeRightPanelSurfacesToRight = useCallback(
    (surface: RightPanelSurface) => {
      const index = rightPanelState.surfaces.findIndex((entry) => entry.id === surface.id);
      if (index >= 0) void closeRightPanelSurfaces(rightPanelState.surfaces.slice(index + 1));
    },
    [closeRightPanelSurfaces, rightPanelState.surfaces],
  );
  const closeAllRightPanelSurfaces = useCallback(() => {
    void closeRightPanelSurfaces(rightPanelState.surfaces);
  }, [closeRightPanelSurfaces, rightPanelState.surfaces]);
  const copyRightPanelFilePath = useCallback((relativePath: string) => {
    void writeTextToClipboard(relativePath, "path").then(
      () => {
        toastManager.add({
          type: "success",
          title: "Path copied",
          description: relativePath,
        });
      },
      (error) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to copy path",
            description: error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      },
    );
  }, []);
  useEffect(() => {
    if (background || workerHost) return;
    return subscribePreviewAction((action) => {
      if (action === "toggle-panel") togglePreviewPanel();
    });
  }, [background, workerHost, togglePreviewPanel]);
  const persistThreadSettingsForNextTurn = usePersistThreadSettings(environmentId, serverThread);

  const pendingTimelineAnchorRef = useRef<MessageId | null>(null);
  const positionedTimelineAnchorRef = useRef<MessageId | null>(null);
  const settledTimelineAnchorRef = useRef<MessageId | null>(null);
  const activeTimelineAnchorIndexRef = useRef<number | null>(null);
  // Keep anchored end space while navigating: removing it would clamp the viewport.
  const clearTimelineAnchorTracking = useCallback(() => {
    pendingTimelineAnchorRef.current = null;
    positionedTimelineAnchorRef.current = null;
    settledTimelineAnchorRef.current = null;
    activeTimelineAnchorIndexRef.current = null;
  }, []);
  const {
    modeRef: timelineScrollModeRef,
    liveFollowEnabled: timelineLiveFollowEnabled,
    showScrollToBottom,
    prepareForSend: prepareTimelineScrollForSend,
    scrollToEnd: scrollTimelineToEnd,
    cancelForUserNavigation: cancelTimelineLiveFollowForUserNavigation,
    onIsAtEndChange,
    onAnchoredEndSpaceChange,
    onScrollElementChange,
  } = useTimelineScroll({
    threadKey: activeThreadKey,
    listRef: legendListRef,
    composerInset: composerOverlayHeight,
    anchorOffset: CHAT_LIST_ANCHOR_OFFSET,
    onManualNavigation: clearTimelineAnchorTracking,
  });
  const getActiveTimelineTurnMetrics = useCallback(
    (list?: LegendListRef | null) => {
      const resolvedList = list ?? legendListRef.current;
      const anchorIndex = activeTimelineAnchorIndexRef.current;
      const state = resolvedList?.getState();
      if (!resolvedList || !state || anchorIndex === null) {
        return null;
      }

      return getAnchoredTurnMetrics({
        state,
        anchorIndex,
        composerOverlayHeight,
        anchorOffset: CHAT_LIST_ANCHOR_OFFSET,
      });
    },
    [composerOverlayHeight],
  );
  const scrollToEnd = useCallback(
    (animated = false) => {
      setThreadSearchHistory(null);
      clearTimelineAnchorTracking();
      setTimelineAnchor((current) =>
        current.messageId === null ? current : { ...current, messageId: null },
      );
      scrollTimelineToEnd(animated);
    },
    [clearTimelineAnchorTracking, scrollTimelineToEnd],
  );

  // The list ignores footer layout, so an approval shown there would land under the composer.
  // Follow it when the reader was following the end.
  const onTimelineFooterGrow = useCallback(() => {
    if (timelineScrollModeRef.current === "following-end") scrollTimelineToEnd();
  }, [scrollTimelineToEnd, timelineScrollModeRef]);

  const prepareTimelineForSend = useCallback(
    (messageId: MessageId | null) => {
      const shouldFollow = prepareTimelineScrollForSend({
        anchorNewTurn: messageId !== null,
        // Search history is a separate slice; sending returns to the live conversation.
        forceFollow: searchHistory !== null,
      });
      setThreadSearchHistory(null);
      if (!shouldFollow) return;
      clearTimelineAnchorTracking();
      pendingTimelineAnchorRef.current = messageId;
      setTimelineAnchor({ threadKey: activeThreadKey, messageId });
    },
    [activeThreadKey, clearTimelineAnchorTracking, prepareTimelineScrollForSend, searchHistory],
  );

  const onTimelineAnchorReady = useCallback((messageId: MessageId, anchorIndex: number) => {
    // Anchored-end space can be remeasured when the turn completes. Once the
    // user has scrolled away (or returned to ordinary end-following), that
    // remeasurement must not restart the send-time anchor positioning.
    if (timelineScrollModeRef.current !== "anchoring-new-turn") {
      return;
    }
    if (pendingTimelineAnchorRef.current === messageId) {
      pendingTimelineAnchorRef.current = null;
    }
    activeTimelineAnchorIndexRef.current = anchorIndex;
    if (positionedTimelineAnchorRef.current === messageId) {
      return;
    }
    positionedTimelineAnchorRef.current = messageId;
    settledTimelineAnchorRef.current = null;
    const positionAnchor = (remainingAttempts: number) => {
      requestAnimationFrame(() => {
        if (positionedTimelineAnchorRef.current !== messageId) {
          return;
        }
        const list = legendListRef.current;
        if (!list) {
          if (remainingAttempts > 0) {
            positionAnchor(remainingAttempts - 1);
          }
          return;
        }
        void list
          .scrollToIndex({
            index: anchorIndex,
            animated: true,
            viewPosition: 0,
            viewOffset: CHAT_LIST_ANCHOR_OFFSET,
          })
          .then(() => {
            if (positionedTimelineAnchorRef.current !== messageId) {
              return;
            }
            settledTimelineAnchorRef.current = messageId;
          });
      });
    };
    requestAnimationFrame(() => positionAnchor(12));
  }, []);

  // Anchored end space intentionally disables LegendList's normal end-follow so
  // the sent message can stay near the top. T3 only owns streaming adjustments
  // during that mode; LegendList owns ordinary end-follow everywhere else.
  useEffect(() => {
    if (!activeThread?.id) {
      return;
    }
    if (timelineScrollModeRef.current !== "anchoring-new-turn") {
      return;
    }

    let secondFrame: number | null = null;
    const frame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        if (timelineScrollModeRef.current !== "anchoring-new-turn") {
          return;
        }
        if (pendingTimelineAnchorRef.current !== null) {
          return;
        }
        if (
          positionedTimelineAnchorRef.current !== null &&
          settledTimelineAnchorRef.current !== positionedTimelineAnchorRef.current
        ) {
          return;
        }
        const list = legendListRef.current;
        if (!list) {
          return;
        }

        const metrics = getActiveTimelineTurnMetrics(list);
        if (!metrics || metrics.scrollDeltaToRevealEnd <= 1) {
          return;
        }

        const nextOffset = list.getState().scroll + metrics.scrollDeltaToRevealEnd;
        void list.scrollToOffset({ offset: nextOffset, animated: false });
      });
    });

    return () => {
      cancelAnimationFrame(frame);
      if (secondFrame !== null) {
        cancelAnimationFrame(secondFrame);
      }
    };
  }, [activeThread?.id, timelineEntries, getActiveTimelineTurnMetrics]);

  useEffect(() => {
    setPullRequestDialogState(null);
    clearTimelineAnchorTracking();
    // activeThreadRef resets transitively with the active thread.
  }, [activeThread?.id]);

  useEffect(() => {
    if (!activeThreadKey) return;
    const terminalFocusRequest = useTerminalFocusStore.getState().request;
    if (
      terminalFocusRequest !== null &&
      scopedThreadKey(terminalFocusRequest.threadRef) === activeThreadKey
    ) {
      return;
    }
    if (terminalFocusRequest !== null) {
      useTerminalFocusStore.getState().completeRequest(terminalFocusRequest);
    }
    const frame = window.requestAnimationFrame(() => {
      // Opening a search result keeps keyboard navigation in the sidebar or its Find bar.
      // The scoped target leaves unrelated navigation (including New) free to focus the composer.
      if (
        document.activeElement
          ?.closest("[data-thread-search-target]")
          ?.getAttribute("data-thread-search-target") === activeThreadKey
      )
        return;
      focusComposer();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [activeThreadKey, focusComposer]);

  useEffect(() => {
    if (!activeThread?.id) return;
    if (activeThreadMessages.length === 0) {
      return;
    }
    const serverIds = new Set(activeThreadMessages.map((message) => message.id));
    const removedMessages = optimisticUserMessages.filter((message) => serverIds.has(message.id));
    if (removedMessages.length === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      setOptimisticUserMessages((existing) =>
        existing.filter((message) => !serverIds.has(message.id)),
      );
    }, 0);
    for (const removedMessage of removedMessages) {
      const previewUrls = collectUserMessageBlobPreviewUrls(removedMessage);
      if (previewUrls.length > 0) {
        handoffAttachmentPreviews(removedMessage.id, previewUrls);
        continue;
      }
      revokeUserMessagePreviewUrls(removedMessage);
    }
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeThread?.id, activeThreadMessages, handoffAttachmentPreviews, optimisticUserMessages]);

  useEffect(() => {
    setOptimisticUserMessages((existing) => {
      for (const message of existing) {
        revokeUserMessagePreviewUrls(message);
      }
      return [];
    });
    resetLocalDispatch();
    setExpandedImage(null);
  }, [draftId, resetLocalDispatch, threadId]);

  const closeExpandedImage = useCallback(() => {
    setExpandedImage(null);
  }, []);

  const activeWorktreePath = activeThread?.worktreePath ?? null;
  const derivedEnvMode: DraftThreadEnvMode = resolveEffectiveEnvMode({
    activeWorktreePath,
    hasServerThread: isServerThread,
    draftThreadEnvMode: isLocalDraftThread ? draftThread?.envMode : undefined,
    preparingWorktree: isPreparingWorktree,
  });
  const canOverrideServerThreadEnvMode = Boolean(
    isServerThread &&
    activeThread &&
    activeThreadMessages.length === 0 &&
    activeThread.worktreePath === null &&
    !envLocked,
  );
  const envMode: DraftThreadEnvMode = canOverrideServerThreadEnvMode
    ? (pendingServerThreadEnvMode ?? draftThread?.envMode ?? derivedEnvMode)
    : derivedEnvMode;
  const activeThreadBranch =
    canOverrideServerThreadEnvMode && pendingServerThreadBranch !== undefined
      ? pendingServerThreadBranch
      : (activeThread?.branch ?? null);
  const startFromOrigin = isLocalDraftThread
    ? (draftThread?.startFromOrigin ?? false)
    : canOverrideServerThreadEnvMode
      ? (pendingServerThreadStartFromOriginByThreadId[activeThread?.id ?? ""] ??
        primaryServerSettings.newWorktreesStartFromOrigin)
      : false;
  const sendEnvMode = resolveSendEnvMode({
    requestedEnvMode: envMode,
    isGitRepo: canUseWorktree,
  });
  const localCheckoutBranchMismatch = useMemo(
    () =>
      isServerThread
        ? resolveLocalCheckoutBranchMismatch({
            effectiveEnvMode: envMode,
            activeWorktreePath,
            activeThreadBranch,
            currentGitBranch: gitStatusQuery.data?.refName ?? null,
          })
        : null,
    [activeThreadBranch, activeWorktreePath, envMode, gitStatusQuery.data?.refName, isServerThread],
  );
  // Settled state of the open thread, resolved exactly like the sidebar
  // partition (same shell, same capability gate, same PR auto-settle input)
  // so the banner and the sidebar row never disagree.
  const activeThreadPr = useThreadPullRequest({
    environmentId: environmentId,
    projectCwd: activeProject?.workspaceRoot ?? null,
    association: activeThread?.pullRequestAssociation,
    pullRequests: activeThread?.pullRequests,
    pullRequestAutoLink: activeThread?.pullRequestAutoLink,
    threadBranch: activeThread?.branch ?? null,
    gitStatus: gitStatusQuery.data ?? null,
    providerSettings: activeServerConfig?.settings.sourceControlProviders ?? {
      github: false,
    },
  });
  const supportsSettlement = serverConfig?.environment.capabilities.threadSettlement === true;
  const supportsSnooze = serverConfig?.environment.capabilities.threadSnooze === true;
  const snoozeNow = new Date().toISOString();
  const activeThreadSnoozed =
    activeThreadShell !== null &&
    supportsSnooze &&
    effectiveSnoozed(activeThreadShell, { now: snoozeNow });
  const [snoozeWakeTick, bumpSnoozeWakeTick] = useState(0);
  void snoozeWakeTick;
  const activeThreadWokeAt =
    activeThreadShell !== null && supportsSnooze
      ? threadWokeAt(activeThreadShell, { now: snoozeNow })
      : null;
  useEffect(() => {
    const until = activeThreadShell?.snoozedUntil;
    if (!activeThreadSnoozed || !until || isIndefiniteSnooze(until)) return;
    const wakeAtMs = Date.parse(until);
    if (!Number.isFinite(wakeAtMs)) return;
    const id = window.setTimeout(
      () => bumpSnoozeWakeTick((tick) => tick + 1),
      Math.min(Math.max(0, wakeAtMs - Date.now()) + 50, 2_147_483_647),
    );
    return () => window.clearTimeout(id);
  }, [activeThreadShell?.snoozedUntil, activeThreadSnoozed, snoozeWakeTick]);
  const acknowledgeActiveThreadWoke = useCallback(() => {
    if (activeThreadRef === null || activeThreadWokeAt === null) return;
    markThreadVisited(scopedThreadKey(activeThreadRef), activeThreadWokeAt);
  }, [activeThreadRef, activeThreadWokeAt, markThreadVisited]);
  // Mirror of the sidebar's Woke pill for the open thread: same visit
  // comparison, same merged/closed-PR suppression (finished work needs no
  // wake-up call). Drives the dismissible composer banner below.
  const activeThreadLastVisitedAt = useUiStateStore((store) =>
    activeThreadKey === null ? undefined : store.threadLastVisitedAtById[activeThreadKey],
  );
  const activeThreadWokeVisible = useMemo(() => {
    if (activeThreadWokeAt === null) return false;
    if (activeThreadPr?.state === "merged" || activeThreadPr?.state === "closed") return false;
    const wokeAtMs = Date.parse(activeThreadWokeAt);
    if (Number.isNaN(wokeAtMs)) return false;
    // Having the thread open counts as a visit at completedAt (the effect
    // above stamps it); folding that floor in here keeps a completion-
    // triggered wake from flashing a banner for one frame before the stamp
    // lands. An unparseable stored visit counts as never-visited: corrupt
    // local data must not eat the wake signal.
    const storedVisitMs = activeThreadLastVisitedAt ? Date.parse(activeThreadLastVisitedAt) : NaN;
    const completedAtMs = activeLatestRun?.completedAt
      ? Date.parse(activeLatestRun.completedAt)
      : NaN;
    const lastVisitedMs = Math.max(
      Number.isNaN(storedVisitMs) ? -Infinity : storedVisitMs,
      Number.isNaN(completedAtMs) ? -Infinity : completedAtMs,
    );
    return lastVisitedMs < wokeAtMs;
  }, [
    activeLatestRun?.completedAt,
    activeThreadLastVisitedAt,
    activeThreadPr?.state,
    activeThreadWokeAt,
  ]);
  const activeThreadSettled = useMemo(() => {
    if (activeThreadShell === null || !supportsSettlement) return false;
    return activeThreadShell.settledAt !== null;
  }, [activeThreadShell, supportsSettlement]);
  const unsettleThreadMutation = useAtomCommand(threadEnvironment.unsettle, {
    reportFailure: false,
  });
  // Keyed by thread, not a boolean: the pending state must follow the thread
  // it belongs to across navigation, and a request resolving for thread A
  // must never clear (or re-enable) thread B's button.
  const [unsettlingThreadKey, setUnsettlingThreadKey] = useState<string | null>(null);
  const isUnsettling = unsettlingThreadKey !== null && unsettlingThreadKey === activeThreadKey;
  const handleUnsettleActiveThread = useCallback(async () => {
    if (!activeThreadRef) return;
    const threadKey = scopedThreadKey(activeThreadRef);
    setUnsettlingThreadKey(threadKey);
    try {
      const result = await unsettleThreadMutation({
        environmentId: activeThreadRef.environmentId,
        input: { threadId: activeThreadRef.threadId, reason: "user" },
      });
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
    } finally {
      setUnsettlingThreadKey((current) => (current === threadKey ? null : current));
    }
  }, [activeThreadRef, unsettleThreadMutation]);
  const unsnoozeThreadMutation = useAtomCommand(threadEnvironment.unsnooze, {
    reportFailure: false,
  });
  const [unsnoozingThreadKey, setUnsnoozingThreadKey] = useState<string | null>(null);
  const isUnsnoozing = unsnoozingThreadKey !== null && unsnoozingThreadKey === activeThreadKey;
  const handleUnsnoozeActiveThread = useCallback(async () => {
    if (!activeThreadRef) return;
    const threadKey = scopedThreadKey(activeThreadRef);
    setUnsnoozingThreadKey(threadKey);
    try {
      const result = await unsnoozeThreadMutation({
        environmentId: activeThreadRef.environmentId,
        input: { threadId: activeThreadRef.threadId, reason: "user" },
      });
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
    } finally {
      setUnsnoozingThreadKey((current) => (current === threadKey ? null : current));
    }
  }, [activeThreadRef, unsnoozeThreadMutation]);
  const [isRestoringThreadBranch, setIsRestoringThreadBranch] = useState(false);
  const [branchRestoreConfirmOpen, setBranchRestoreConfirmOpen] = useState(false);
  // Once revealed for a given mismatch, the banner stays mounted until the
  // mismatch changes or resolves, so clearing the draft doesn't flicker it.
  const [revealedBranchMismatchKey, setRevealedBranchMismatchKey] = useState<string | null>(null);
  // Dismissal lives in a module-level set (survives remounts); this tick just
  // forces a re-render so the banner leaves immediately.
  const [, setBranchMismatchDismissTick] = useState(0);
  const composerHasDraftContent = useComposerDraftStore((store) => {
    const draft = store.getComposerDraft(composerDraftTarget);
    return Boolean(
      draft &&
      (draft.prompt.trim().length > 0 ||
        draft.images.length > 0 ||
        draft.terminalContexts.length > 0 ||
        draft.elementContexts.length > 0 ||
        draft.previewAnnotations.length > 0 ||
        draft.reviewComments.length > 0),
    );
  });
  const activeBranchMismatchKey = branchMismatchKey(
    activeThread?.id ?? null,
    localCheckoutBranchMismatch,
  );
  const showBranchMismatchBanner = shouldShowBranchMismatchBanner({
    hasMismatch: localCheckoutBranchMismatch !== null,
    isDismissed: isBranchMismatchDismissedForSession(activeBranchMismatchKey),
    composerHasContent: composerHasDraftContent,
    wasShownForCurrentMismatch:
      revealedBranchMismatchKey !== null && revealedBranchMismatchKey === activeBranchMismatchKey,
  });
  useEffect(() => {
    setRevealedBranchMismatchKey((revealed) => {
      if (showBranchMismatchBanner) {
        return activeBranchMismatchKey;
      }
      // Hysteresis is scoped to an uninterrupted mismatch: reset when the
      // mismatch resolves or changes so a recurrence re-gates on intent.
      return revealed !== null && revealed !== activeBranchMismatchKey ? null : revealed;
    });
  }, [activeBranchMismatchKey, showBranchMismatchBanner]);
  const handleSwitchCheckoutToThread = useCallback(async () => {
    if (
      !activeProjectCwd ||
      !activeThread ||
      !localCheckoutBranchMismatch ||
      isRestoringThreadBranch
    ) {
      return;
    }
    setIsRestoringThreadBranch(true);
    const checkoutResult = await switchGitRef({
      environmentId,
      input: {
        cwd: activeProjectCwd,
        refName: localCheckoutBranchMismatch.threadBranch,
      },
    });
    if (checkoutResult._tag === "Failure") {
      setIsRestoringThreadBranch(false);
      if (!isAtomCommandInterrupted(checkoutResult)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to switch checkout",
            description: chatActionErrorMessage(squashAtomCommandFailure(checkoutResult)),
          }),
        );
      }
      return;
    }

    const nextBranch = checkoutResult.value.refName ?? localCheckoutBranchMismatch.threadBranch;
    if (nextBranch !== activeThread.branch) {
      const updateResult = await updateThreadMetadata({
        environmentId,
        input: { threadId: activeThread.id, branch: nextBranch, worktreePath: null },
      });
      if (updateResult._tag === "Failure") {
        setIsRestoringThreadBranch(false);
        if (!isAtomCommandInterrupted(updateResult)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Checkout switched, but the thread could not be updated",
              description: chatActionErrorMessage(squashAtomCommandFailure(updateResult)),
            }),
          );
        }
        gitStatusQuery.refresh();
        return;
      }
    }
    gitStatusQuery.refresh();
    setIsRestoringThreadBranch(false);
    scheduleComposerFocus();
  }, [
    activeProjectCwd,
    activeThread,
    environmentId,
    gitStatusQuery,
    isRestoringThreadBranch,
    localCheckoutBranchMismatch,
    scheduleComposerFocus,
    switchGitRef,
    updateThreadMetadata,
  ]);
  // Background work (dev servers, subagents, watched PRs) can outlive the turn;
  // once it settles, the composer stop button is gone, so this banner is the
  // only visible stop affordance. Stop routes through the stop-everything
  // interrupt: it kills every live background task before interrupting, and
  // works by session, so no active turn is needed.
  const activeBackgroundWork = useMemo(
    () =>
      !isWorking && activeThread
        ? presentPendingBackgroundWork(activeThreadShell?.pendingBackgroundTasks ?? [])
        : null,
    [activeThread, activeThreadShell?.pendingBackgroundTasks, isWorking],
  );
  const [isStoppingBackgroundWork, setIsStoppingBackgroundWork] = useState(false);
  useEffect(() => {
    // "Stopping..." holds until the background work clears; the interrupt
    // command returning only means the request was accepted.
    if (activeBackgroundWork === null) {
      setIsStoppingBackgroundWork(false);
    }
  }, [activeBackgroundWork]);
  useEffect(() => {
    // Per-thread state: switching threads while A's stop is pending must not
    // disable B's Stop button (review finding).
    setIsStoppingBackgroundWork(false);
  }, [activeThreadId]);
  const handleStopBackgroundWork = useCallback(async () => {
    if (!activeThread) return;
    if (!activeCaptain) setIsStoppingBackgroundWork(true);
    const result = await interruptThreadTurn({
      environmentId,
      // A run interrupt leaves workers running. Stop all targets the thread tree.
      input: activeCaptain
        ? { threadId: activeThread.id }
        : buildThreadTurnInterruptInput(activeThread),
    });
    if (result._tag === "Failure") {
      // Every failure clears the pending state — an interrupted command
      // never reached the server, so liveness would hold "Stopping..."
      // forever. Only real failures toast.
      setIsStoppingBackgroundWork(false);
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          activeThread.id,
          error instanceof Error ? error.message : "Failed to stop background work.",
        );
      }
    }
  }, [activeCaptain, activeThread, environmentId, interruptThreadTurn, setThreadError]);
  const backgroundWorkNow = useMemo(
    () =>
      activeBackgroundWork === null || !activeThread
        ? null
        : backgroundWorkNowItem({
            environmentId,
            threadId: activeThread.id,
            tasks: activeThreadShell?.pendingBackgroundTasks ?? [],
            turnItems: threadProjection?.turnItems ?? [],
            stopDisabled: isStoppingBackgroundWork,
            stopping: isStoppingBackgroundWork,
            onStop: () => void handleStopBackgroundWork(),
            onOpenThread: onOpenRelatedThread,
          }),
    [
      activeBackgroundWork,
      activeThread,
      activeThreadShell?.pendingBackgroundTasks,
      environmentId,
      handleStopBackgroundWork,
      isStoppingBackgroundWork,
      onOpenRelatedThread,
      threadProjection?.turnItems,
    ],
  );
  // The thread's lifecycle state, at the end of the timeline with its way out.
  // The relative times read the minute clock, so they stay current.
  const nowMinute = useNowMinute();
  const threadStatusLine = activeThreadSnoozed ? (
    <ThreadStatusLine
      icon={<AlarmClockIcon />}
      announcement="This thread is snoozed"
      label={(() => {
        if (activeThreadShell?.snoozedUntil && isIndefiniteSnooze(activeThreadShell.snoozedUntil))
          return "Snoozed indefinitely";
        const wake = activeThreadShell?.snoozedUntil
          ? snoozeWakeLabel(activeThreadShell.snoozedUntil, { now: `${nowMinute}:00.000Z` })
          : null;
        return wake && wake !== "now" ? `Snoozed, ${wake} left` : "Snoozed";
      })()}
      actionLabel={isUnsnoozing ? "Waking..." : "Wake now"}
      actionDisabled={isUnsnoozing}
      onAction={() => void handleUnsnoozeActiveThread()}
    />
  ) : activeThreadSettled ? (
    <ThreadStatusLine
      icon={<CheckCircle2Icon />}
      announcement="This thread is settled"
      label={
        activeThreadShell?.settledAt
          ? `Settled ${formatRelativeTimeLabel(activeThreadShell.settledAt, Date.parse(`${nowMinute}:00.000Z`))}`
          : "Settled"
      }
      actionLabel={isUnsettling ? "Un-settling..." : "Un-settle"}
      actionDisabled={isUnsettling}
      onAction={() => void handleUnsettleActiveThread()}
    />
  ) : activeThreadWokeVisible ? (
    <ThreadStatusLine
      icon={<AlarmClockIcon />}
      announcement="This thread woke from snooze"
      label="Woke from snooze"
      actionLabel="Dismiss"
      onAction={acknowledgeActiveThreadWoke}
    />
  ) : null;
  const handleRestoreThreadBranch = useCallback(() => {
    if (gitStatusQuery.data?.hasWorkingTreeChanges) {
      setBranchRestoreConfirmOpen(true);
      return;
    }
    void handleSwitchCheckoutToThread();
  }, [gitStatusQuery.data?.hasWorkingTreeChanges, handleSwitchCheckoutToThread]);
  const retryWorkspacePreparation = useAtomCommand(threadEnvironment.retryWorkspacePreparation);
  const setupRuns = threadProjection?.runs;
  const setupThread = threadProjection?.thread;
  const setupRunning = worktreeSetup?.phase === "running";
  const retryWorktreeBanner = useMemo<ComposerBannerStackItem[]>(() => {
    if (
      !setupThread ||
      !setupRuns ||
      setupThread.lineage.relationshipToParent === "subagent" ||
      setupThread.archivedAt !== null ||
      setupRunning
    )
      return [];
    const run = pendingWorktreeSetup(setupRuns, setupThread.worktreePath);
    if (!run) return [];
    return [
      {
        id: `retry-worktree:${run.id}`,
        variant: "warning",
        icon: <GitBranchIcon />,
        title: "Worktree setup stopped. Messages will wait for the worktree.",
        actions: (
          <Button
            size="xs"
            variant="ghost"
            disabled={activeEnvironmentUnavailable || isConnecting}
            onClick={() =>
              void retryWorkspacePreparation({
                environmentId,
                input: { threadId: run.threadId, runId: run.id },
              })
            }
          >
            Retry setup
          </Button>
        ),
      },
    ];
  }, [
    activeEnvironmentUnavailable,
    environmentId,
    isConnecting,
    retryWorkspacePreparation,
    setupRuns,
    setupThread,
    setupRunning,
  ]);
  const worktreeCleanupBanner = useMemo<ComposerBannerStackItem[]>(() => {
    const status = activeThreadShell?.worktreeCleanup;
    return status
      ? [{ id: "worktree-cleanup", variant: "info", icon: <GitBranchIcon />, title: status.reason }]
      : [];
  }, [activeThreadShell?.worktreeCleanup]);
  const limitRecoveryBanner =
    activeRuntime?.status === "failed" &&
    activeRuntime.lastErrorClass === "usage_limit" &&
    activeThreadShell?.latestRun &&
    activeThreadShell.archivedAt === null &&
    !activeThreadSettled
      ? usageLimitRecoveryBannerItem({
          runId: activeThreadShell.latestRun.runId,
          resetAt: activeRuntime.usageLimitResetAt ?? null,
          stoppedAt: activeThreadShell.latestRun.completedAt ?? activeThreadShell.updatedAt,
          recovery: activeThreadShell.limitRecovery ?? null,
          snoozedUntil: activeThreadShell.snoozedUntil,
          onChange: async (limitRecovery) => {
            const result = await updateThreadMetadata({
              environmentId,
              input: { threadId: activeThreadShell.id, limitRecovery },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
        })
      : null;
  const composerBannerItems = useMemo<ComposerBannerStackItem[]>(() => {
    const captainDraftItems: ComposerBannerStackItem[] = startsAsCaptain
      ? [
          {
            id: "captain-draft",
            variant: "info",
            icon: <ShipWheelIcon />,
            title: "This thread starts as a captain",
            description: "It runs other threads for you and messages you when it matters.",
            dismissLabel: "Start an ordinary thread",
            onDismiss: () => setDraftThreadContext(composerDraftTarget, { captain: false }),
          },
        ]
      : [];
    const limitRecoveryItems = limitRecoveryBanner === null ? [] : [limitRecoveryBanner];
    const isUrgentSystemItem = (item: ComposerBannerStackItem) =>
      item.urgent === true || item.variant === "error" || item.variant === "warning";
    const urgentSystemItems = systemComposerBannerItems.filter(isUrgentSystemItem);
    const calmSystemItems = systemComposerBannerItems.filter((item) => !isUrgentSystemItem(item));
    if (!localCheckoutBranchMismatch || !showBranchMismatchBanner || !activeBranchMismatchKey) {
      return [
        ...retryWorktreeBanner,
        ...limitRecoveryItems,
        ...urgentSystemItems,
        ...captainDraftItems,
        ...calmSystemItems,
        ...worktreeCleanupBanner,
      ];
    }
    return [
      ...retryWorktreeBanner,
      ...limitRecoveryItems,
      ...urgentSystemItems,
      ...captainDraftItems,
      ...calmSystemItems,
      {
        id: `branch-mismatch:${activeBranchMismatchKey}`,
        variant: "info",
        icon: <GitBranchIcon />,
        title: (
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 font-normal text-muted-foreground">Branch changed — was</span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <code className="min-w-0 truncate font-medium text-foreground">
                    {localCheckoutBranchMismatch.threadBranch}
                  </code>
                }
              />
              <TooltipPopup side="top" className="max-w-80">
                This thread last ran on {localCheckoutBranchMismatch.threadBranch}. Sending will
                continue on {localCheckoutBranchMismatch.currentBranch}.
              </TooltipPopup>
            </Tooltip>
          </span>
        ),
        className: "dark:shadow-none",
        actions: (
          <Button
            size="xs"
            variant="ghost"
            disabled={isRestoringThreadBranch}
            onClick={handleRestoreThreadBranch}
          >
            {isRestoringThreadBranch ? "Restoring..." : "Restore branch"}
          </Button>
        ),
        dismissLabel: "Dismiss branch change notice",
        onDismiss: () => {
          dismissBranchMismatchForSession(activeBranchMismatchKey);
          setBranchMismatchDismissTick((tick) => tick + 1);
        },
      },
      ...worktreeCleanupBanner,
    ];
  }, [
    activeBranchMismatchKey,
    startsAsCaptain,
    composerDraftTarget,
    setDraftThreadContext,
    limitRecoveryBanner,
    retryWorktreeBanner,
    handleRestoreThreadBranch,
    isRestoringThreadBranch,
    localCheckoutBranchMismatch,
    showBranchMismatchBanner,
    systemComposerBannerItems,
    worktreeCleanupBanner,
  ]);

  useEffect(() => {
    setPendingServerThreadEnvMode(null);
    setPendingServerThreadBranch(undefined);
  }, [activeThread?.id]);

  useEffect(() => {
    if (canOverrideServerThreadEnvMode) {
      return;
    }
    setPendingServerThreadEnvMode(null);
    setPendingServerThreadBranch(undefined);
  }, [canOverrideServerThreadEnvMode]);

  useEffect(() => {
    if (!activeThreadId) {
      setTerminalUiLaunchContext(null);
      return;
    }
    setTerminalUiLaunchContext((current) => {
      if (!current) return current;
      if (current.threadId === activeThreadId) return current;
      return null;
    });
  }, [activeThreadId]);

  useEffect(() => {
    if (!activeThreadId || !activeProjectCwd) {
      return;
    }
    setTerminalUiLaunchContext((current) => {
      if (!current || current.threadId !== activeThreadId) {
        return current;
      }
      const settledCwd = projectScriptCwd({
        project: { cwd: activeProjectCwd },
        worktreePath: activeThreadWorktreePath,
      });
      if (
        settledCwd === current.cwd &&
        (activeThreadWorktreePath ?? null) === current.worktreePath
      ) {
        return null;
      }
      return current;
    });
  }, [activeProjectCwd, activeThreadId, activeThreadWorktreePath]);

  useEffect(() => {
    if (terminalUiState.terminalOpen) {
      return;
    }
    setTerminalUiLaunchContext((current) =>
      current?.threadId === activeThreadId ? null : current,
    );
  }, [activeThreadId, terminalUiState.terminalOpen]);

  useEffect(() => {
    if (!activeThreadKey) return;
    const current = Boolean(terminalUiState.terminalOpen);
    const previous = terminalUiOpenByThreadRef.current[activeThreadKey] ?? current;

    if (!previous && current) {
      terminalUiOpenByThreadRef.current[activeThreadKey] = current;
      setTerminalFocusRequestId((value) => value + 1);
      return;
    } else if (previous && !current) {
      terminalUiOpenByThreadRef.current[activeThreadKey] = current;
      const frame = window.requestAnimationFrame(() => {
        focusComposer();
      });
      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    terminalUiOpenByThreadRef.current[activeThreadKey] = current;
  }, [activeThreadKey, focusComposer, terminalUiState.terminalOpen]);

  const openThreadMenu = useCallback(
    (position: { x: number; y: number }) => {
      if (!isServerThread) return;
      void createThreadMenu({ threadRef: routeThreadRef, surface: "header" })?.show(position);
    },
    [routeThreadRef, createThreadMenu, isServerThread],
  );
  const findInThread = useCallback(() => {
    cancelTimelineLiveFollowForUserNavigation();
    setThreadFindRequest((current) => ({
      threadKey: routeThreadKey,
      request: current.request + 1,
    }));
  }, [cancelTimelineLiveFollowForUserNavigation, routeThreadKey]);

  useEffect(() => {
    if (background) return;
    const handler = (event: globalThis.KeyboardEvent) => {
      if (hasOpenContextMenu()) return;
      if (preventRepeatedTerminalCloseShortcut(event, keybindings)) {
        event.stopPropagation();
        return;
      }
      if (event.target instanceof Element && event.target.closest("[data-terminal-close-dialog]"))
        return;
      if (!activeThreadId || isCommandPaletteOpen()) {
        return;
      }
      const sideFocused =
        (event.target instanceof Element && event.target.closest("[data-side-chat]") !== null) ||
        document.querySelector("[data-side-chat] [data-composer-model-picker-open]") !== null;
      if (workerHost && !sideFocused) return;
      const sideChatFocused = !workerHost && sideFocused;
      const terminalFocusOwner = getTerminalFocusOwner();
      // Let the focused pane handle Find before the right-panel maximize binding.
      if (terminalFocusOwner !== null && isTerminalFindShortcut(event)) return;
      if (event.defaultPrevented && terminalFocusOwner === null) {
        return;
      }
      const shortcutContext = {
        terminalFocus: terminalFocusOwner !== null,
        terminalOpen: Boolean(terminalUiState.terminalOpen),
        previewFocus: isPreviewFocused(),
        previewOpen: previewPanelOpen,
        rightPanelOpen,
        modelPickerOpen: composerRef.current?.isModelPickerOpen() ?? false,
      };

      if (
        !sideChatFocused &&
        !shortcutContext.terminalFocus &&
        !shortcutContext.modelPickerOpen &&
        shouldTypeToFocusComposer(event)
      ) {
        if (composerRef.current?.insertTextAtEnd(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      const command = resolveShortcutCommand(event, keybindings, {
        context: shortcutContext,
      });
      if (!command) return;
      // The focused conversation handles editing and navigation. The Captain still owns the panel.
      if (
        workerHost &&
        !command.startsWith("thread.") &&
        !command.startsWith("composer.") &&
        command !== "modelPicker.toggle" &&
        command !== "diff.toggle"
      )
        return;

      if (command === "thread.find") {
        if (
          sideChatFocused ||
          shortcutContext.terminalFocus ||
          shortcutContext.previewFocus ||
          shortcutContext.modelPickerOpen ||
          event.isComposing
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) findInThread();
        return;
      }

      if (
        command === "thread.settle" ||
        command === "thread.pin" ||
        command === "thread.toggleRead" ||
        command === "thread.regenerateTitle"
      ) {
        if (
          event.isComposing ||
          sideChatFocused ||
          shortcutContext.modelPickerOpen ||
          !isServerThread ||
          !activeThreadRef ||
          document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) ||
          eventPathContainsSelector(
            event,
            '[data-keybinding-capture], [role="dialog"], [role="menu"]',
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const menu = createThreadMenu({ threadRef: activeThreadRef, surface: "header" });
        const action = menu?.items.find(
          (item) => !item.disabled && THREAD_ACTION_SHORTCUTS[item.id] === command,
        );
        if (action) void menu?.run(action.id);
        return;
      }

      if (command === "terminal.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleTerminalVisibility();
        return;
      }

      if (command === "preview.new") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) createBrowserSurface();
        return;
      }

      if (command === "rightPanel.previous" || command === "rightPanel.next") {
        if (!rightPanelOpen || rightPanelState.surfaces.length < 2) return;
        const surfaces = rightPanelState.surfaces;
        const index = surfaces.findIndex((surface) => surface.id === activeRightPanelSurface?.id);
        const direction = command === "rightPanel.next" ? 1 : -1;
        const nextSurface = surfaces[(index + direction + surfaces.length) % surfaces.length];
        if (!nextSurface) return;
        event.preventDefault();
        event.stopPropagation();
        activateRightPanelSurface(nextSurface);
        return;
      }

      if (command === "rightPanel.close") {
        if (!rightPanelOpen) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (activeRightPanelSurface) {
          closeRightPanelSurface(activeRightPanelSurface);
        } else {
          closePreviewPanel();
        }
        return;
      }

      if (command === "threadPanel.toggle") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && activeThreadRef)
          useThreadDetailsStore.getState().toggle(activeThreadRef);
        return;
      }
      if (command === "view.reopenClosed") {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void restoreLastClosedView();
        return;
      }
      if (command === "rightPanel.toggleMaximized") {
        if (!rightPanelOpen) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleRightPanelMaximized();
        return;
      }
      if (command === "rightPanel.toggle") {
        event.preventDefault();
        event.stopPropagation();
        toggleRightPanel();
        return;
      }

      if (command === "terminal.previousGroup" || command === "terminal.nextGroup") {
        if (terminalFocusOwner === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner !== "drawer" || !activeThreadRef) return;
        useTerminalUiStateStore
          .getState()
          .cycleTerminalGroup(activeThreadRef, command === "terminal.nextGroup" ? 1 : -1);
        setTerminalFocusRequestId((value) => value + 1);
        return;
      }

      if (command === "terminal.split") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel") {
          splitPanelTerminal();
          return;
        }
        if (!terminalUiState.terminalOpen) {
          setTerminalOpen(true);
        }
        splitTerminal();
        return;
      }

      if (command === "terminal.splitVertical") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel") {
          splitPanelTerminal("vertical");
          return;
        }
        if (!terminalUiState.terminalOpen) {
          setTerminalOpen(true);
        }
        splitTerminal("vertical");
        return;
      }

      if (command === "terminal.close") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const panelTerminalId =
          terminalFocusOwner === "right-panel" && activeRightPanelSurface?.kind === "terminal"
            ? activeRightPanelSurface.activeTerminalId
            : null;
        if (panelTerminalId === null && !terminalUiState.terminalOpen) return;
        const terminalId = panelTerminalId ?? terminalUiState.activeTerminalId;
        closeTerminal(terminalId);
        return;
      }

      if (command === "terminal.new") {
        event.preventDefault();
        event.stopPropagation();
        if (terminalFocusOwner === "right-panel") {
          addTerminalSurface();
          return;
        }
        if (!terminalUiState.terminalOpen) {
          setTerminalOpen(true);
        }
        createNewTerminal();
        return;
      }

      if (
        command === "diff.toggle" &&
        !(sideChatFocused && activeRightPanelSurface?.kind === "thread")
      ) {
        event.preventDefault();
        event.stopPropagation();
        onToggleDiff();
        return;
      }

      if (command === "modelPicker.toggle" && !sideChatFocused) {
        event.preventDefault();
        event.stopPropagation();
        composerRef.current?.toggleModelPicker();
        return;
      }

      if (
        (command === "composer.increaseEffort" || command === "composer.decreaseEffort") &&
        !sideChatFocused
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat)
          composerRef.current?.stepReasoningEffort(command === "composer.increaseEffort" ? 1 : -1);
        return;
      }

      if (command === "thread.stop") {
        if (!canInterruptRunningThread || activeCaptain || sideChatFocused) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) void onInterrupt();
        return;
      }

      const scriptId = projectScriptIdFromCommand(command);
      if (!scriptId || !activeProject) return;
      const script = activeProjectScripts.find((entry) => entry.id === scriptId);
      if (!script) return;
      event.preventDefault();
      event.stopPropagation();
      void runProjectScript(script);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [
    background,
    workerHost,
    activeTerminalLabelsById,
    restoreLastClosedView,
    findInThread,
    createThreadMenu,
    activeProject,
    activeRightPanelSurface,
    activateRightPanelSurface,
    rightPanelOpen,
    rightPanelState.surfaces,
    activeThreadRef,
    closePreviewPanel,
    closeRightPanelSurface,
    activeCaptain,
    canInterruptRunningThread,
    onInterrupt,
    previewPanelOpen,
    isServerThread,
    addTerminalSurface,
    terminalUiState.terminalOpen,
    terminalUiState.activeTerminalId,
    activeThreadId,
    closeTerminal,
    createNewTerminal,
    createBrowserSurface,
    setTerminalOpen,
    runProjectScript,
    splitTerminal,
    splitPanelTerminal,
    keybindings,
    onToggleDiff,
    toggleRightPanel,
    toggleRightPanelMaximized,
    toggleTerminalVisibility,
    composerRef,
  ]);

  const onForkFromRun = useCallback(
    async (input: { readonly sourceThreadId: ThreadId; readonly runId: RunId }) => {
      if (!activeThread || activeEnvironmentUnavailable) return;
      const targetThreadId = newThreadId();
      const targetThreadRef = scopeThreadRef(environmentId, targetThreadId);
      const result = await forkThreadFromRun({
        environmentId,
        input: {
          sourceThreadId: input.sourceThreadId,
          targetThreadId,
          runId: input.runId,
          title: `${activeThread.title} fork`,
        },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setThreadError(
            activeThread.id,
            error instanceof Error ? error.message : "Failed to fork this response.",
          );
        }
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(targetThreadRef),
      });
    },
    [
      activeEnvironmentUnavailable,
      activeThread,
      environmentId,
      forkThreadFromRun,
      navigate,
      setThreadError,
    ],
  );

  // A native /goal keeps the agent working across turns. Stop pauses a Codex
  // goal; once the thread is idle the row offers the native follow-ups.
  const activeGoal = activeThreadShell?.goal ?? null;
  const activeGoalPresentation =
    activeGoal === null ? null : presentProviderGoal(activeGoal, isWorking);

  // Controls that send a standalone command stay disabled while it cannot send.
  const standaloneCommandBlocked =
    !activeThread ||
    !isServerThread ||
    threadDetailLoading ||
    isWorking ||
    reviewWorkspacePending ||
    worktreeSetupBlocksSend ||
    activeEnvironmentUnavailable ||
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0;

  const threadCommandsAvailable =
    sideChatAvailable && !standaloneCommandBlocked && canRunIdleThreadCommand(threadProjection);
  const freshSessionAvailable =
    threadCommandsAvailable &&
    activeThreadMessages.length > 0 &&
    serverConfig?.environment.capabilities.freshContext === true;
  const latestForkTarget = useMemo(
    () => (threadCommandsAvailable ? resolveLatestForkTarget(threadProjection) : null),
    [threadCommandsAvailable, threadProjection],
  );
  const forkInFlight = useRef(false);
  const forkLatest = useCallback(() => {
    if (!latestForkTarget || forkInFlight.current || sendInFlightRef.current) return;
    forkInFlight.current = true;
    void onForkFromRun(latestForkTarget).finally(() => {
      forkInFlight.current = false;
    });
  }, [latestForkTarget, onForkFromRun]);
  const startFreshSession = useCallback(() => {
    armFreshSession(routeThreadKey);
  }, [routeThreadKey]);
  const cancelFreshSession = useCallback(() => {
    if (freshSession !== undefined && !sendInFlightRef.current) {
      disarmFreshSession(routeThreadKey, freshSession);
    }
  }, [freshSession, routeThreadKey]);

  const sendStandaloneCommand = async (text: string, continuationOfRunId?: RunId) => {
    if (!activeThread || standaloneCommandBlocked || sendInFlightRef.current) return;
    const context = composerRef.current?.getSendContext();
    if (!context?.providerAvailable) return;
    const commandThreadId = activeThread.id;
    const messageId = newMessageId();
    const createdAt = new Date().toISOString();
    sendInFlightRef.current = true;
    prepareTimelineForSend(null);
    beginLocalDispatch();
    setThreadError(commandThreadId, null);
    setOptimisticUserMessages((messages) => [
      ...messages,
      {
        id: messageId,
        role: "user",
        text,
        runId: null,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
      },
    ]);
    try {
      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId: commandThreadId,
        createdAt,
        runtimeMode,
        interactionMode,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
      });
      const result =
        settingsResult._tag === "Failure"
          ? settingsResult
          : await startThreadTurn({
              environmentId,
              input: {
                threadId: commandThreadId,
                message: { messageId, role: "user", text, attachments: [] },
                ...(continuationOfRunId === undefined
                  ? {}
                  : { manualContinuationOfRunId: continuationOfRunId }),
                modelSelection: context.selectedModelSelection,
                runtimeMode,
                interactionMode,
                dispatchMode: "start",
                createdAt,
              },
            });
      if (result._tag === "Failure") {
        setOptimisticUserMessages((messages) =>
          messages.filter((message) => message.id !== messageId),
        );
        resetLocalDispatch();
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setThreadError(
            commandThreadId,
            error instanceof Error ? error.message : "Failed to start the turn.",
          );
        }
      } else acknowledgeActiveThreadWoke();
    } finally {
      sendInFlightRef.current = false;
    }
  };
  // What the thread is doing now sits at the end of the timeline, not stacked
  // on the composer: background work, sync status, the goal, then lifecycle.
  const goalNow =
    activeThread && activeGoalPresentation !== null && !isDraftHeroState
      ? goalNowItem({
          threadId: activeThread.id,
          presentation: activeGoalPresentation,
          working: isWorking,
          disabled: standaloneCommandBlocked,
          onResume: () => void sendStandaloneCommand("/goal resume"),
          onClear: () => void sendStandaloneCommand("/goal clear"),
        })
      : null;
  const shownThreadSyncPhase = activeEnvironmentUnavailable ? null : threadSyncPhase;
  const visibleWork = hideCaptainWork ? null : backgroundWorkNow;
  const ordinaryFooter =
    visibleWork === null &&
    shownThreadSyncPhase === null &&
    goalNow === null &&
    threadStatusLine === null ? null : (
      <ThreadNow
        key={routeThreadKey}
        work={visibleWork}
        syncPhase={shownThreadSyncPhase}
        goal={goalNow}
        status={threadStatusLine}
      />
    );
  const timelineFooter =
    hideCaptainWork && activeThreadRef && threadProjection ? (
      <>
        <CaptainStatusLine
          run={activeLatestRun}
          threadRef={activeThreadRef}
          projection={threadProjection}
          sending={isSendBusy && isWorking}
          working={isWorking}
        />
        {ordinaryFooter}
      </>
    ) : (
      ordinaryFooter
    );
  const onResume = () => {
    if (resumableRunId !== null)
      void sendStandaloneCommand("Continue where you left off.", resumableRunId);
  };

  const onSend = async (
    e?: { preventDefault: () => void },
    directAnnotation?: {
      annotation: PreviewAnnotationPayload;
      image: ComposerImageAttachment | null;
    },
  ) => {
    e?.preventDefault();
    const notifyDirectAnnotationAttached = () => {
      if (!directAnnotation) return;
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "Annotation attached to draft",
          description: "Sending is unavailable right now. Finish the current action, then send.",
        }),
      );
    };
    // A side chat is its own thread, so the parent's run state, provider and pending question
    // do not gate it.
    const sideChatContext = composerRef.current?.getSendContext();
    const sideChatCommand =
      directAnnotation || !sideChatContext ? null : parseSideChatCommand(promptRef.current);
    // While a question is answered, the prompt holds a hidden draft, not something just sent.
    const answeringQuestion =
      Boolean(activePendingProgress) && sideChatContext?.answeringPendingUserInput !== false;
    if (
      sideChatCommand &&
      sideChatContext &&
      activeThread &&
      !answeringQuestion &&
      !sendInFlightRef.current
    ) {
      if (
        sideChatContext.images.length > 0 ||
        sideChatContext.terminalContexts.length > 0 ||
        sideChatContext.elementContexts.length > 0 ||
        sideChatContext.previewAnnotations.length > 0 ||
        sideChatContext.reviewComments.length > 0 ||
        sideChatContext.threadContexts.length > 0
      ) {
        toastManager.add({
          type: "info",
          title: "Side chats take text only",
          description: "Remove attachments and context, then send /side with your question.",
        });
        return;
      }
      if (!sideChatAvailable) {
        toastManager.add({ type: "info", title: "Side chats start after the first message." });
        return;
      }
      if (activeEnvironmentUnavailable) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Not connected: side chat not opened",
            description: "Reconnecting to the environment. Try again once it is connected.",
          }),
        );
        return;
      }
      const submitted = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      const opened = await addSideChatSurface(sideChatCommand.prompt);
      if (!opened) recoverFailedSend(composerDraftTarget, submitted);
      return;
    }
    if (
      !activeThread ||
      isSendBusy ||
      reviewWorkspacePending ||
      worktreeSetupBlocksSend ||
      isConnecting ||
      threadDetailLoading ||
      sendInFlightRef.current
    ) {
      notifyDirectAnnotationAttached();
      return;
    }
    if (activeEnvironmentUnavailable) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Not connected: message not sent",
          description: "Reconnecting to the environment. Try again once it is connected.",
        }),
      );
      return;
    }
    const sendCtx = composerRef.current?.getSendContext();
    if (activePendingProgress && sendCtx?.answeringPendingUserInput !== false) {
      if (directAnnotation) {
        notifyDirectAnnotationAttached();
        return;
      }
      if (activePendingUserInput?.responseCapability === "not_resumable") return;
      onAdvanceActivePendingUserInput();
      return;
    }
    if (startsAsCaptain && !captainsEnabled) {
      toastManager.add({
        type: "warning",
        title: "Enable Captains in Labs or cancel captain mode before sending.",
      });
      return;
    }
    if (isLocalDraftThread && draftThread?.initialGroup && !draftGroupsEnabled) {
      toastManager.add({
        type: "warning",
        title: "This draft has a group destination",
        description: "Remove the group or enable Thread groups in Labs before sending.",
      });
      return;
    }
    const freshArm = readFreshSession(routeThreadKey);
    if (freshArm !== undefined && !freshSessionAvailable) {
      toastManager.add({
        type: "info",
        title: "A fresh session needs an idle chat",
        description: "Wait for the chat to finish or cancel the fresh session before sending.",
      });
      return;
    }
    if (!canSendThreadFollowUp(threadProjection)) {
      notifyDirectAnnotationAttached();
      return;
    }
    if (!sendCtx?.providerAvailable) {
      notifyDirectAnnotationAttached();
      return;
    }
    const {
      images: sendContextImages,
      terminalContexts: composerTerminalContexts,
      elementContexts: composerElementContexts,
      previewAnnotations: sendContextPreviewAnnotations,
      reviewComments: composerReviewComments,
      threadContexts: composerThreadContexts,
      selectedProvider: ctxSelectedProvider,
      selectedModel: ctxSelectedModel,
      selectedProviderModels: ctxSelectedProviderModels,
      selectedPromptEffort: ctxSelectedPromptEffort,
      selectedModelSelection: ctxSelectedModelSelection,
    } = sendCtx;
    const composerImages =
      directAnnotation?.image &&
      !sendContextImages.some((image) => image.id === directAnnotation.image?.id)
        ? [...sendContextImages, directAnnotation.image]
        : sendContextImages;
    const composerPreviewAnnotations =
      directAnnotation &&
      !sendContextPreviewAnnotations.some(
        (annotation) => annotation.id === directAnnotation.annotation.id,
      )
        ? [
            ...sendContextPreviewAnnotations,
            {
              ...directAnnotation.annotation,
              screenshot: directAnnotation.annotation.screenshot
                ? { ...directAnnotation.annotation.screenshot, dataUrl: "" }
                : null,
            },
          ]
        : sendContextPreviewAnnotations;
    const rawPrompt = promptRef.current;
    const captainCommand =
      directAnnotation || !(captainsEnabled || activeCaptain)
        ? null
        : parseCaptainCommand(rawPrompt);
    const promptForSend = captainCommand?.prompt ?? rawPrompt;
    if (captainCommand && !startsAsCaptain && !activeCaptain && !captainCommandAvailable) {
      toastManager.add({
        type: "info",
        title: "Enable Captains in Labs and choose an idle thread.",
      });
      return;
    }
    const sendingToCaptain = !!activeCaptain || startsAsCaptain || captainCommand !== null;
    const {
      trimmedPrompt: trimmed,
      sendableTerminalContexts: sendableComposerTerminalContexts,
      expiredTerminalContextCount,
      hasSendableContent,
    } = deriveComposerSendState({
      prompt: promptForSend,
      imageCount: composerImages.length,
      terminalContexts: composerTerminalContexts,
      elementContextCount:
        composerElementContexts.length +
        composerPreviewAnnotations.length +
        composerReviewComments.length,
    });
    const composerThreadContextsSnapshot = [...composerThreadContexts];
    const preparedMessage = prepareComposerMessage(
      serializeComposerPrompt({
        prompt: promptForSend,
        terminalContexts: sendableComposerTerminalContexts,
        elementContexts: composerElementContexts,
        previewAnnotations: composerPreviewAnnotations,
        reviewComments: composerReviewComments,
      }),
      composerThreadContextsSnapshot,
      environmentId,
    );
    if (preparedMessage.error) {
      setThreadError(activeThread.id, preparedMessage.error);
      return;
    }
    const messageContext = preparedMessage.context;
    if (
      !directAnnotation &&
      showPlanFollowUpPrompt &&
      activeProposedPlan &&
      composerImages.length === 0
    ) {
      const followUp = resolvePlanFollowUpSubmission({
        draftText: preparedMessage.text.trim(),
        planMarkdown: activeProposedPlan.planMarkdown,
      });
      const submitted = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      const sent = await onSubmitPlanFollowUp({
        text: followUp.text,
        interactionMode: followUp.interactionMode,
        context: messageContext,
      });
      if (!sent) recoverFailedSend(composerDraftTarget, submitted);
      return;
    }
    // Legacy plan mode: /plan and /default only act when the beta flag is on;
    // otherwise they send as plain text like any other message.
    const standaloneSlashCommand =
      settings.planModeEnabled &&
      composerImages.length === 0 &&
      sendableComposerTerminalContexts.length === 0 &&
      composerElementContexts.length === 0 &&
      composerPreviewAnnotations.length === 0 &&
      composerReviewComments.length === 0
        ? parseStandaloneComposerSlashCommand(trimmed)
        : null;
    if (standaloneSlashCommand) {
      handleInteractionModeChange(standaloneSlashCommand);
      promptRef.current = "";
      clearComposerDraftContent(composerDraftTarget);
      composerRef.current?.resetCursorState();
      return;
    }
    if (!hasSendableContent) {
      if (expiredTerminalContextCount > 0) {
        const toastCopy = buildExpiredTerminalContextToastCopy(
          expiredTerminalContextCount,
          "empty",
        );
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: toastCopy.title,
            description: toastCopy.description,
          }),
        );
      }
      return;
    }
    if (!activeProject) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Choose a project first",
          description: "This draft no longer points to an available project.",
        }),
      );
      return;
    }
    const threadIdForSend = activeThread.id;
    const isFirstMessage = !isServerThread || activeThreadMessages.length === 0;
    const baseBranchForWorktree =
      isFirstMessage && sendEnvMode === "worktree" && !activeThread.worktreePath
        ? isGitRepo
          ? activeThreadBranch
          : worktreeRepositoryChoice.baseBranch.trim() || "HEAD"
        : null;
    const worktreeRepositoryPaths = coversRepositories
      ? resolveWorktreeRepositoryPaths(worktreeRepositories, worktreeRepositoryChoice)
      : null;

    // In worktree mode, require an explicit base branch so we don't silently
    // fall back to local execution when branch selection is missing.
    const shouldCreateWorktree =
      isFirstMessage && sendEnvMode === "worktree" && !activeThread.worktreePath;
    if (shouldCreateWorktree && !baseBranchForWorktree) {
      setThreadError(threadIdForSend, "Select a base branch before sending in New worktree mode.");
      return;
    }

    // A message sent while approvals are shown answers them, only now that every local check
    // above accepted the send: feedback for an approval that takes it, otherwise a decline that
    // lets the message redirect the agent.
    const shownApprovals = pendingApprovals.filter((approval) =>
      sendCtx.shownPendingApprovalIds.includes(approval.requestId),
    );
    if (shownApprovals.length > 0) {
      sendInFlightRef.current = true;
      const readAttachmentLists = () =>
        draftAttachmentLists(
          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget),
        );
      const attachmentListsForSend = readAttachmentLists();
      const draftChanged = () =>
        promptRef.current !== rawPrompt ||
        draftAttachmentListsChanged(attachmentListsForSend, readAttachmentLists());
      const outcome = await answerShownApprovalsWithMessage({
        shownApprovals,
        text: preparedMessage.text,
        hasAttachmentsOrContext:
          composerImages.length > 0 ||
          sendableComposerTerminalContexts.length > 0 ||
          composerElementContexts.length > 0 ||
          composerPreviewAnnotations.length > 0 ||
          composerReviewComments.length > 0 ||
          messageContext !== undefined,
        respondingRequestIds,
        respond: onRespondToApproval,
        draftChanged,
        readShownApprovalIds: () =>
          composerRef.current?.getSendContext().shownPendingApprovalIds ?? [],
      });
      sendInFlightRef.current = false;
      if (outcome.type === "feedback-sent") {
        if (!draftChanged()) {
          promptRef.current = "";
          clearComposerDraftContent(composerDraftTarget);
          composerRef.current?.resetCursorState();
        }
        return;
      }
      if (outcome.type === "stopped") {
        if (outcome.error) setThreadError(threadIdForSend, outcome.error);
        if (outcome.notice) {
          toastManager.add(
            stackedThreadToast({
              type: "info",
              title: outcome.notice,
              description: "Send again when it's ready.",
            }),
          );
        }
        return;
      }
    }

    if (captainCommand && !startsAsCaptain && !activeCaptain && !isLocalDraftThread) {
      // Recheck the draft after a possible group prompt. Never send an edit the user made while it was open.
      sendInFlightRef.current = true;
      try {
        if (!(await becomeCaptain()) || promptRef.current !== rawPrompt) return;
      } finally {
        sendInFlightRef.current = false;
      }
    }
    const draftAtSend = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
    const messageIdForSend = newMessageId();
    sendInFlightRef.current = true;
    prepareTimelineForSend(messageIdForSend);
    if (isDraftHeroState && activeThreadKey) {
      let resolveDockStarted: (() => void) | undefined;
      const dockStarted = new Promise<void>((resolve) => {
        resolveDockStarted = resolve;
      });
      const dockTransition = runMobileComposerTransition(() => {
        flushSync(() => {
          captureDraftHeroComposerRect();
          setDockedDraftHeroThreadKey(activeThreadKey);
        });
        resolveDockStarted?.();
      });
      void dockTransition.catch(() => resolveDockStarted?.());
      await dockStarted;
      const current = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
      if (
        current?.prompt !== draftAtSend?.prompt ||
        draftAttachmentListsChanged(
          draftAttachmentLists(draftAtSend),
          draftAttachmentLists(current),
        )
      ) {
        sendInFlightRef.current = false;
        setDockedDraftHeroThreadKey(null);
        toastManager.add({ type: "info", title: "Your draft changed. Send again when ready." });
        return;
      }
    }
    beginLocalDispatch({ preparingWorktree: Boolean(baseBranchForWorktree) });

    const composerImagesSnapshot = [...composerImages];
    const composerTerminalContextsSnapshot = [...sendableComposerTerminalContexts];
    const composerElementContextsSnapshot = [...composerElementContexts];
    const composerPreviewAnnotationsSnapshot = [...composerPreviewAnnotations];
    const composerReviewCommentsSnapshot: ReviewCommentContext[] = [...composerReviewComments];
    const messageTextForSend = preparedMessage.text;
    const messageCreatedAt = new Date().toISOString();
    // A cold Claude session compacts before this message so the turn does not re-read the
    // whole history uncached. The message queues behind the /compact run; `/compact` with
    // instructions is itself the compaction.
    const compactBeforeSend =
      freshArm === undefined &&
      sendCtx.compactBeforeSend &&
      isServerThread &&
      !COMPACT_COMMAND_PATTERN.test(messageTextForSend.trim());
    const outgoingMessageText = formatOutgoingPrompt({
      provider: ctxSelectedProvider,
      model: ctxSelectedModel,
      models: ctxSelectedProviderModels,
      effort: ctxSelectedPromptEffort,
      text: messageTextForSend || IMAGE_ONLY_BOOTSTRAP_PROMPT,
    });
    const turnAttachmentsPromise = Promise.all(
      composerImagesSnapshot.map(async (image) => ({
        type: "image" as const,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        dataUrl: await readFileAsDataUrl(image.file),
      })),
    );
    const optimisticAttachments = composerImagesSnapshot.map((image) => ({
      type: "image" as const,
      id: image.id,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      previewUrl: image.previewUrl,
    }));
    setOptimisticUserMessages((existing) => [
      ...existing,
      {
        id: messageIdForSend,
        role: "user",
        text: outgoingMessageText,
        ...(messageContext ? { context: messageContext } : {}),
        ...(optimisticAttachments.length > 0 ? { attachments: optimisticAttachments } : {}),
        runId: null,
        createdAt: messageCreatedAt,
        updatedAt: messageCreatedAt,
        streaming: false,
      },
    ]);
    setThreadError(threadIdForSend, null);
    if (expiredTerminalContextCount > 0) {
      const toastCopy = buildExpiredTerminalContextToastCopy(
        expiredTerminalContextCount,
        "omitted",
      );
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: toastCopy.title,
          description: toastCopy.description,
        }),
      );
    }
    promptRef.current = "";
    clearComposerDraftContent(composerDraftTarget);
    composerRef.current?.resetCursorState();

    let firstComposerImageName: string | null = null;
    if (composerImagesSnapshot.length > 0) {
      const firstComposerImage = composerImagesSnapshot[0];
      if (firstComposerImage) {
        firstComposerImageName = firstComposerImage.name;
      }
    }
    let titleSeed = replaceComposerContextReferences(trimmed, (reference) => reference.label);
    if (!titleSeed) {
      if (firstComposerImageName) {
        titleSeed = `Image: ${firstComposerImageName}`;
      } else if (composerTerminalContextsSnapshot.length > 0) {
        titleSeed = formatTerminalContextLabel(composerTerminalContextsSnapshot[0]!);
      } else if (composerElementContextsSnapshot.length > 0) {
        titleSeed = formatElementContextLabel(composerElementContextsSnapshot[0]!);
      } else {
        titleSeed = "New thread";
      }
    }
    const title = truncate(titleSeed);
    const threadCreateModelSelection = createModelSelection(
      ctxSelectedModelSelection.instanceId,
      ctxSelectedModel || activeProject.defaultModelSelection?.model || DEFAULT_MODEL,
      ctxSelectedModelSelection.options,
    );

    let failure: AtomCommandResult<unknown, unknown> | null = null;
    // Auto-title from first message
    if (isFirstMessage && isServerThread) {
      const titleResult = await updateThreadMetadata({
        environmentId,
        input: {
          threadId: threadIdForSend,
          title,
        },
      });
      if (titleResult._tag === "Failure") {
        failure = titleResult;
      }
    }

    if (failure === null && isServerThread) {
      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId: threadIdForSend,
        createdAt: messageCreatedAt,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
        runtimeMode,
        interactionMode,
      });
      if (settingsResult._tag === "Failure") {
        failure = settingsResult;
      }
    }

    const turnAttachmentsResult = await settlePromise(() => turnAttachmentsPromise);
    if (failure === null && turnAttachmentsResult._tag === "Failure") {
      failure = turnAttachmentsResult;
    }

    if (failure === null && turnAttachmentsResult._tag === "Success" && compactBeforeSend) {
      const compactResult = await startThreadTurn({
        environmentId,
        input: {
          threadId: threadIdForSend,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: "/compact",
            attachments: [],
            idleCompaction: "onReturn",
          },
          modelSelection: ctxSelectedModelSelection,
          runtimeMode,
          interactionMode,
          dispatchMode: "start",
          createdAt: messageCreatedAt,
        },
      });
      if (compactResult._tag === "Failure") {
        failure = compactResult;
      }
    }

    let turnStartSucceeded = false;
    if (failure === null && turnAttachmentsResult._tag === "Success") {
      const bootstrap =
        isLocalDraftThread || baseBranchForWorktree
          ? {
              ...(isLocalDraftThread
                ? {
                    createThread: {
                      ...(sendingToCaptain ? { captain: true } : {}),
                      ...(draftThread?.initialGroup
                        ? { initialGroupId: draftThread.initialGroup.id }
                        : {}),
                      projectId: activeProject.id,
                      title,
                      modelSelection: threadCreateModelSelection,
                      runtimeMode,
                      interactionMode,
                      branch: activeThreadBranch,
                      worktreePath: activeThread.worktreePath,
                      createdAt: activeThread.createdAt,
                    },
                  }
                : {}),
              ...(baseBranchForWorktree
                ? {
                    prepareWorktree: {
                      projectCwd: activeProject.workspaceRoot,
                      baseBranch: baseBranchForWorktree,
                      ...(startFromOrigin ? { startFromOrigin: true } : {}),
                      ...(worktreeRepositoryPaths === null
                        ? {}
                        : { repositories: worktreeRepositoryPaths.map((path) => ({ path })) }),
                    },
                    runSetupScript: true,
                  }
                : {}),
            }
          : undefined;
      if (shouldCreateWorktree)
        setWorktreeSetupOwner({
          ownerKey: worktreeSetupOwnerKey,
          environmentId,
          threadId: threadIdForSend,
        });
      beginLocalDispatch({ preparingWorktree: shouldCreateWorktree });
      const startResult = await startThreadTurn({
        environmentId,
        input: {
          threadId: threadIdForSend,
          message: {
            messageId: messageIdForSend,
            role: "user",
            text: outgoingMessageText,
            ...(messageContext ? { context: messageContext } : {}),
            attachments: turnAttachmentsResult.value,
          },
          modelSelection: ctxSelectedModelSelection,
          titleSeed: title,
          runtimeMode,
          interactionMode,
          ...(freshArm === undefined ? {} : { freshContext: true }),
          ...(compactBeforeSend
            ? { dispatchMode: "queue" as const }
            : sendingToCaptain
              ? { dispatchMode: "auto" as const }
              : {}),
          ...(bootstrap ? { bootstrap } : {}),
          createdAt: messageCreatedAt,
        },
      });
      if (startResult._tag === "Failure") {
        failure = startResult;
      } else {
        turnStartSucceeded = true;
        if (freshArm !== undefined) disarmFreshSession(routeThreadKey, freshArm);
        composerRef.current?.clearKeepFullHistory();
        if (isFirstMessage) setStickyComposerModelSelection(ctxSelectedModelSelection);
        acknowledgeActiveThreadWoke();
      }
    }

    if (failure !== null) {
      setOptimisticUserMessages((existing) => {
        const removed = existing.filter((message) => message.id === messageIdForSend);
        for (const message of removed) revokeUserMessagePreviewUrls(message);
        return removed.length
          ? existing.filter((message) => message.id !== messageIdForSend)
          : existing;
      });
      recoverFailedSend(
        composerDraftTarget,
        {
          ...(draftAtSend ?? createEmptyThreadDraft()),
          prompt: rawPrompt,
          images: composerImagesSnapshot,
          terminalContexts: composerTerminalContextsSnapshot,
          elementContexts: composerElementContextsSnapshot,
          previewAnnotations: composerPreviewAnnotationsSnapshot,
          reviewComments: composerReviewCommentsSnapshot,
          threadContexts: composerThreadContextsSnapshot,
        },
        { clonePreviews: true },
      );
      if (!isAtomCommandInterrupted(failure)) {
        const error = squashAtomCommandFailure(failure);
        setThreadError(
          threadIdForSend,
          error instanceof Error ? error.message : "Failed to send message.",
        );
      }
    }
    sendInFlightRef.current = false;
    if (!turnStartSucceeded) {
      setDockedDraftHeroThreadKey((currentThreadKey) =>
        currentThreadKey === activeThreadKey ? null : currentThreadKey,
      );
      resetLocalDispatch();
    }
  };

  const onRespondToApproval = useCallback(
    async (requestId: RuntimeRequestId, decision: ProviderApprovalDecision, feedback?: string) => {
      if (!activeThreadId) return;

      setRespondingRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      const result = await respondToThreadApproval({
        environmentId,
        input: {
          threadId: activeThreadId,
          requestId,
          decision,
          ...(feedback === undefined ? {} : { feedback }),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          activeThreadId,
          error instanceof Error ? error.message : "Failed to submit approval decision.",
        );
      }
      setRespondingRequestIds((existing) => existing.filter((id) => id !== requestId));
      return result;
    },
    [activeThreadId, environmentId, respondToThreadApproval, setThreadError],
  );

  const onRespondToUserInput = useCallback(
    async (requestId: RuntimeRequestId, answers: Record<string, unknown>) => {
      if (!activeThreadId) return;
      const request = allPendingUserInputs.find((input) => input.requestId === requestId);
      if (!request || request.responseCapability === "not_resumable") return;

      setRespondingUserInputRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      const result = await respondToThreadUserInput({
        environmentId,
        input: {
          threadId: activeThreadId,
          requestId,
          answers,
          ...questionAnswerModel(
            request,
            threadProjection?.thread.modelSelection,
            selectedComposerModel(composerRef),
          ),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          activeThreadId,
          error instanceof Error ? error.message : "Failed to submit user input.",
        );
      }
      if (result._tag === "Success") clearPendingUserInputDrafts(routeThreadRef, requestId);
      setRespondingUserInputRequestIds((existing) => existing.filter((id) => id !== requestId));
      return result;
    },
    [
      activeThreadId,
      environmentId,
      respondToThreadUserInput,
      setThreadError,
      routeThreadRef,
      allPendingUserInputs,
      composerRef,
      threadProjection?.thread.modelSelection,
    ],
  );

  const onSubmitPlanFollowUp = useCallback(
    async ({
      text,
      interactionMode: nextInteractionMode,
      context,
    }: {
      text: string;
      context?: OrchestrationMessageContext | undefined;
      interactionMode: "default" | "plan";
    }) => {
      if (
        !activeThread ||
        !isServerThread ||
        isSendBusy ||
        isConnecting ||
        sendInFlightRef.current
      ) {
        return false;
      }

      const trimmed = text.trim();
      if (!trimmed) {
        return false;
      }

      const sendCtx = composerRef.current?.getSendContext();
      if (!sendCtx?.providerAvailable) {
        return false;
      }
      const {
        selectedProvider: ctxSelectedProvider,
        selectedModel: ctxSelectedModel,
        selectedProviderModels: ctxSelectedProviderModels,
        selectedPromptEffort: ctxSelectedPromptEffort,
        selectedModelSelection: ctxSelectedModelSelection,
      } = sendCtx;

      const threadIdForSend = activeThread.id;
      const messageIdForSend = newMessageId();
      const messageCreatedAt = new Date().toISOString();
      const outgoingMessageText = formatOutgoingPrompt({
        provider: ctxSelectedProvider,
        model: ctxSelectedModel,
        models: ctxSelectedProviderModels,
        effort: ctxSelectedPromptEffort,
        text: trimmed,
      });

      sendInFlightRef.current = true;
      prepareTimelineForSend(messageIdForSend);
      beginLocalDispatch({ preparingWorktree: false });
      setThreadError(threadIdForSend, null);

      setOptimisticUserMessages((existing) => [
        ...existing,
        {
          id: messageIdForSend,
          role: "user",
          text: outgoingMessageText,
          ...(context ? { context } : {}),
          runId: null,
          createdAt: messageCreatedAt,
          updatedAt: messageCreatedAt,
          streaming: false,
        },
      ]);

      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId: threadIdForSend,
        createdAt: messageCreatedAt,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
        runtimeMode,
        interactionMode: nextInteractionMode,
      });
      let failure: AtomCommandResult<unknown, unknown> | null =
        settingsResult._tag === "Failure" ? settingsResult : null;

      if (failure === null) {
        // Keep the mode toggle and plan-follow-up banner in sync immediately
        // while the same-thread implementation turn is starting.
        setComposerDraftInteractionMode(
          scopeThreadRef(activeThread.environmentId, threadIdForSend),
          nextInteractionMode,
        );

        const startResult = await startThreadTurn({
          environmentId,
          input: {
            threadId: threadIdForSend,
            message: {
              messageId: messageIdForSend,
              role: "user",
              text: outgoingMessageText,
              ...(context ? { context } : {}),
              attachments: [],
            },
            modelSelection: ctxSelectedModelSelection,
            titleSeed: activeThread.title,
            runtimeMode,
            interactionMode: nextInteractionMode,
            ...(nextInteractionMode === "default" && activeProposedPlan
              ? {
                  sourceProposedPlan: {
                    threadId: activeProposedPlan.sourceThreadId,
                    planId: activeProposedPlan.id,
                  },
                }
              : {}),
            createdAt: messageCreatedAt,
          },
        });
        failure = startResult._tag === "Failure" ? startResult : null;
      }

      if (failure === null) {
        acknowledgeActiveThreadWoke();
        sendInFlightRef.current = false;
        return true;
      }

      setOptimisticUserMessages((existing) =>
        existing.filter((message) => message.id !== messageIdForSend),
      );
      if (!isAtomCommandInterrupted(failure)) {
        const error = squashAtomCommandFailure(failure);
        setThreadError(
          threadIdForSend,
          error instanceof Error ? error.message : "Failed to send plan follow-up.",
        );
      }
      sendInFlightRef.current = false;
      resetLocalDispatch();
      return false;
    },
    [
      activeThread,
      activeProposedPlan,
      acknowledgeActiveThreadWoke,
      beginLocalDispatch,
      isConnecting,
      isSendBusy,
      isServerThread,
      localCheckoutBranchMismatch,
      persistThreadSettingsForNextTurn,
      prepareTimelineForSend,
      resetLocalDispatch,
      runtimeMode,
      setComposerDraftInteractionMode,
      setThreadError,
      startThreadTurn,
      environmentId,
      composerRef,
    ],
  );

  const onImplementPlanInNewThread = useCallback(async () => {
    if (
      !activeThread ||
      !activeProject ||
      !activeProposedPlan ||
      !isServerThread ||
      isSendBusy ||
      isConnecting ||
      activeEnvironmentUnavailable ||
      sendInFlightRef.current
    ) {
      return;
    }

    const sendCtx = composerRef.current?.getSendContext();
    if (!sendCtx?.providerAvailable) {
      return;
    }
    const {
      selectedProvider: ctxSelectedProvider,
      selectedModel: ctxSelectedModel,
      selectedProviderModels: ctxSelectedProviderModels,
      selectedPromptEffort: ctxSelectedPromptEffort,
      selectedModelSelection: ctxSelectedModelSelection,
    } = sendCtx;

    const createdAt = new Date().toISOString();
    const nextThreadId = newThreadId();
    const planMarkdown = activeProposedPlan.planMarkdown;
    const implementationPrompt = buildPlanImplementationPrompt(planMarkdown);
    const outgoingImplementationPrompt = formatOutgoingPrompt({
      provider: ctxSelectedProvider,
      model: ctxSelectedModel,
      models: ctxSelectedProviderModels,
      effort: ctxSelectedPromptEffort,
      text: implementationPrompt,
    });
    const nextThreadTitle = truncate(buildPlanImplementationThreadTitle(planMarkdown));
    const nextThreadModelSelection: ModelSelection = ctxSelectedModelSelection;

    sendInFlightRef.current = true;
    setThreadSearchHistory(null);
    beginLocalDispatch({ preparingWorktree: false });
    const finish = () => {
      sendInFlightRef.current = false;
      resetLocalDispatch();
    };

    const createResult = await createThread({
      environmentId,
      input: {
        threadId: nextThreadId,
        projectId: activeProject.id,
        title: nextThreadTitle,
        modelSelection: nextThreadModelSelection,
        runtimeMode,
        interactionMode: "default",
        branch: activeThreadBranch,
        worktreePath: activeThread.worktreePath,
        createdAt,
      },
    });
    let failure: AtomCommandResult<unknown, unknown> | null =
      createResult._tag === "Failure" ? createResult : null;

    if (failure === null) {
      const startResult = await startThreadTurn({
        environmentId,
        input: {
          threadId: nextThreadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: outgoingImplementationPrompt,
            attachments: [],
          },
          modelSelection: ctxSelectedModelSelection,
          titleSeed: nextThreadTitle,
          runtimeMode,
          interactionMode: "default",
          sourceProposedPlan: {
            threadId: activeProposedPlan.sourceThreadId,
            planId: activeProposedPlan.id,
          },
          createdAt,
        },
      });
      failure = startResult._tag === "Failure" ? startResult : null;
    }

    if (failure === null) {
      const startedResult = await settlePromise(() =>
        waitForStartedServerThread(scopeThreadRef(activeThread.environmentId, nextThreadId)),
      );
      failure = startedResult._tag === "Failure" ? startedResult : null;
    }

    if (failure === null) {
      const navigateResult = await settlePromise(() =>
        navigate({
          to: "/$environmentId/$threadId",
          params: {
            environmentId: activeThread.environmentId,
            threadId: nextThreadId,
          },
        }),
      );
      failure = navigateResult._tag === "Failure" ? navigateResult : null;
    }

    if (failure !== null) {
      const cleanupResult = await deleteThread({
        environmentId,
        input: {
          threadId: nextThreadId,
        },
      });
      if (cleanupResult._tag === "Failure" && !isAtomCommandInterrupted(cleanupResult)) {
        console.warn(
          "Failed to clean up implementation thread after start failure.",
          squashAtomCommandFailure(cleanupResult),
        );
      }
      if (!isAtomCommandInterrupted(failure)) {
        const error = squashAtomCommandFailure(failure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not start implementation thread",
            description:
              error instanceof Error
                ? error.message
                : "An error occurred while creating the new thread.",
          }),
        );
      }
    }
    finish();
  }, [
    activeProject,
    activeProposedPlan,
    activeThreadBranch,
    activeThread,
    beginLocalDispatch,
    activeEnvironmentUnavailable,
    createThread,
    deleteThread,
    isConnecting,
    isSendBusy,
    isServerThread,
    navigate,
    resetLocalDispatch,
    runtimeMode,
    startThreadTurn,
    environmentId,
    composerRef,
  ]);

  const getModelDisabledReason = useCallback(
    (instanceId: ProviderInstanceId, model: string): string | null => {
      if (!activeThread) {
        return null;
      }
      const reason = getStartedThreadModelChangeBlockReason({
        providers: providerStatuses,
        hasStartedSession: activeThread.runtime !== null,
        currentModelSelection: activeThread.modelSelection,
        currentProviderInstanceId: activeThread.runtime?.providerInstanceId ?? null,
        nextModelSelection: { instanceId, model },
      });
      return reason ? `${reason.description} Start a new thread to use this model.` : null;
    },
    [activeThread, providerStatuses],
  );

  const onProviderModelSelect = useCallback(
    (
      instanceId: ProviderInstanceId,
      model: string,
      scopedProviders: ReadonlyArray<ServerProvider> = providerStatuses,
    ) => {
      if (!activeThread) return;
      const resolvedModel = resolveAppModelSelectionForInstance(
        instanceId,
        settings,
        scopedProviders,
        model,
      );
      if (!resolvedModel) {
        scheduleComposerFocus();
        return;
      }
      // A model picked before comes back with the effort it was last used at.
      const nextModelSelection = resolvePickedModelSelection(
        scopeThreadRef(activeThread.environmentId, activeThread.id),
        instanceId,
        resolvedModel,
      );
      const modelChangeBlockReason = getStartedThreadModelChangeBlockReason({
        providers: providerStatuses,
        hasStartedSession: activeThread.runtime !== null,
        currentModelSelection: activeThread.modelSelection,
        currentProviderInstanceId: activeThread.runtime?.providerInstanceId ?? null,
        nextModelSelection,
      });
      if (modelChangeBlockReason) {
        toastManager.add({
          type: "warning",
          title: modelChangeBlockReason.title,
          description: modelChangeBlockReason.description,
        });
        scheduleComposerFocus();
        return;
      }
      setComposerDraftModelSelection(
        scopeThreadRef(activeThread.environmentId, activeThread.id),
        nextModelSelection,
        { explicit: true },
      );
      scheduleComposerFocus();
    },
    [
      activeThread,
      scheduleComposerFocus,
      setComposerDraftModelSelection,
      providerStatuses,
      settings,
    ],
  );
  const onEnvModeChange = useCallback(
    (mode: DraftThreadEnvMode) => {
      if (canOverrideServerThreadEnvMode) {
        setPendingServerThreadEnvMode(mode);
        scheduleComposerFocus();
        return;
      }
      if (isLocalDraftThread) {
        setDraftThreadContext(composerDraftTarget, {
          envMode: mode,
          startFromOrigin: resolveNewDraftStartFromOrigin({
            envMode: mode,
            newWorktreesStartFromOrigin: primaryServerSettings.newWorktreesStartFromOrigin,
          }),
          ...(mode === "worktree" && draftThread?.worktreePath ? { worktreePath: null } : {}),
        });
      }
      scheduleComposerFocus();
    },
    [
      canOverrideServerThreadEnvMode,
      composerDraftTarget,
      draftThread?.worktreePath,
      isLocalDraftThread,
      primaryServerSettings.newWorktreesStartFromOrigin,
      setPendingServerThreadEnvMode,
      scheduleComposerFocus,
      setDraftThreadContext,
    ],
  );

  const onStartFromOriginChange = (nextStartFromOrigin: boolean) => {
    if (canOverrideServerThreadEnvMode && activeThread) {
      setPendingServerThreadStartFromOriginByThreadId((current) =>
        current[activeThread.id] === nextStartFromOrigin
          ? current
          : { ...current, [activeThread.id]: nextStartFromOrigin },
      );
      return;
    }
    if (isLocalDraftThread) {
      setDraftThreadContext(composerDraftTarget, {
        startFromOrigin: nextStartFromOrigin,
      });
    }
  };

  const onExpandTimelineImage = useCallback((preview: ExpandedImagePreview) => {
    setExpandedImage(preview);
  }, []);
  const onOpenTurnDiff = useCallback(
    (runId: RunId, filePath?: string) => {
      if (!isServerThread || !activeThreadRef) return;
      useDiffPanelStore.getState().selectTurn(activeThreadRef, runId, filePath);
      useRightPanelStore.getState().open(activeThreadRef, "diff");
      onDiffPanelOpen?.();
    },
    [activeThreadRef, isServerThread, onDiffPanelOpen],
  );
  // The thread details toggle leads the panel controls. While the inline right panel owns
  // the titlebar controls, it stays at the chat header's right edge beside the card.
  // A right panel sheet covers the chat, so the toggle stays out of the sheet's controls.
  const threadDetailsToggleSlot = useMemo(
    () => (
      <div
        ref={setThreadDetailsToggleContainer}
        className="flex shrink-0 items-center [-webkit-app-region:no-drag]"
        data-thread-details-toggle
      />
    ),
    [],
  );
  // Empty state: no active thread
  if (!activeThread) {
    return <NoActiveThreadState />;
  }

  const branchToolbarProps: BranchToolbarProps = {
    environmentId: activeThread.environmentId,
    threadId: activeThread.id,
    showGitControls: isGitRepo,
    showEnvModeSelector: canUseWorktree,
    ...(coversRepositories && envMode === "worktree" && activeThread.worktreePath === null
      ? {
          repositoriesControl: (
            <WorktreeRepositoriesControl
              repositories={worktreeRepositories}
              choice={worktreeRepositoryChoice}
              asksBaseBranch={!isGitRepo}
              onChange={(choice) => setWorktreeRepositoryChoice(worktreeChoiceKey, choice)}
            />
          ),
        }
      : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    onEnvModeChange,
    startFromOrigin,
    onStartFromOriginChange,
    ...(canOverrideServerThreadEnvMode
      ? {
          effectiveEnvModeOverride: envMode,
          activeThreadBranchOverride: activeThreadBranch,
          onActiveThreadBranchOverrideChange: setPendingServerThreadBranch,
        }
      : {}),
    envLocked,
    onComposerFocusRequest: scheduleComposerFocus,
    ...(canCheckoutPullRequestIntoThread
      ? { onCheckoutPullRequestRequest: openPullRequestDialog }
      : {}),
    ...(hasMultipleEnvironments ? { onEnvironmentChange } : {}),
    availableEnvironments: logicalProjectEnvironments,
  };

  const panelToggleControls = (
    <PanelLayoutControls
      leading={rightPanelOpen ? null : threadDetailsToggleSlot}
      terminalAvailable={activeProject !== null}
      terminalOpen={terminalUiState.terminalOpen}
      terminalShortcutLabel={shortcutLabelForCommand(keybindings, "terminal.toggle")}
      rightPanelAvailable={activeProject !== null}
      rightPanelOpen={rightPanelOpen}
      rightPanelShortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggle")}
      onToggleTerminal={toggleTerminalVisibility}
      onToggleRightPanel={toggleRightPanel}
    />
  );
  const panelLayoutControls = (
    <div
      className={cn(
        // One inset in both states: the controls move between containers when
        // the right panel opens, and a different right offset made them jump
        // sideways on every toggle.
        "workspace-titlebar-controls z-50 mr-px gap-1 [-webkit-app-region:no-drag]",
      )}
    >
      {rightPanelOpen && !shouldUseRightPanelSheet ? (
        <RightPanelMaximizeControl
          maximized={rightPanelMaximized}
          shortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggleMaximized")}
          onToggle={toggleRightPanelMaximized}
        />
      ) : null}
      {panelToggleControls}
    </div>
  );
  const rightPanelContent = activeThreadRef ? (
    activeRightPanelSurface?.kind === "thread" ? (
      <CaptainWorkerPane
        key={activeRightPanelSurface.id}
        workerRef={scopeThreadRef(environmentId, activeRightPanelSurface.threadId)}
        onOpenMain={() => onOpenRelatedThread(activeRightPanelSurface.threadId)}
        workerHost={{
          threadRef: activeThreadRef,
          focus: () => {
            if (shouldUseRightPanelSheet || rightPanelMaximized)
              useRightPanelStore.getState().close(activeThreadRef);
            queueMicrotask(() => composerRef.current?.focusAtEnd({ expandMobile: true }));
          },
        }}
      />
    ) : activeRightPanelSurface?.kind === "side-chat" ? (
      sideThreadRef ? (
        <SideChatPanel
          key={scopedThreadKey(sideThreadRef)}
          threadRef={sideThreadRef}
          parentThread={activeThread}
          focusRequest={sideChatFocusRequest}
          onDelete={() => void deleteSideChat(sideThreadRef.threadId)}
          onClose={() =>
            closeRightPanelSurface({
              id: `side-chat:${sideThreadRef.threadId}`,
              kind: "side-chat",
              threadId: sideThreadRef.threadId,
            })
          }
          onOpenThread={onOpenRelatedThread}
          onForkFromRun={onForkFromRun}
          onExpandImage={onExpandTimelineImage}
          onOpenTurnDiff={(runId, filePath) => {
            useDiffPanelStore.getState().selectTurn(sideThreadRef, runId, filePath);
            useRightPanelStore.getState().openDiff(activeThreadRef, sideThreadRef.threadId);
          }}
        />
      ) : null
    ) : activeRightPanelSurface?.kind === "issues" ? (
      <ThreadIssuesPanel key={scopedThreadKey(activeThreadRef)} threadRef={activeThreadRef} />
    ) : activeRightPanelSurface?.kind === "pull-request" ? (
      <ThreadPullRequestsPanel
        key={activeRightPanelSurface.sourceThreadId ?? scopedThreadKey(activeThreadRef)}
        threadRef={
          activeRightPanelSurface.sourceThreadId
            ? scopeThreadRef(environmentId, activeRightPanelSurface.sourceThreadId)
            : activeThreadRef
        }
        inspectSelected={!!activeRightPanelSurface.sourceThreadId}
        onClose={() =>
          useRightPanelStore.getState().closeSurface(activeThreadRef, activeRightPanelSurface.id)
        }
      />
    ) : activeRightPanelSurface?.kind === "preview" ? (
      <Suspense fallback={null}>
        <PreviewPanel
          mode="embedded"
          browserZIndex={shouldUseRightPanelSheet ? RIGHT_PANEL_SHEET_LAYER + 1 : 30}
          threadRef={activeThreadRef}
          tabId={activeRightPanelSurface.resourceId}
          configuredUrls={configuredPreviewUrls}
          visible
          onSendAnnotation={(annotation, image) => {
            void onSend(undefined, { annotation, image });
          }}
        />
      </Suspense>
    ) : activeRightPanelSurface?.kind === "terminal" ? (
      <PersistentThreadTerminalPanel
        threadRef={activeThreadRef}
        surface={activeRightPanelSurface}
        launchContext={activeTerminalLaunchContext ?? null}
        focusRequestId={terminalFocusRequestId}
        suppressAutoFocus={suppressTerminalAutoFocus}
        keybindings={keybindings}
        onAddTerminalContext={addTerminalContextToDraft}
        onSplitTerminal={splitPanelTerminal}
        onSplitTerminalVertical={splitPanelTerminalVertical}
        onNewTerminal={addTerminalSurface}
        onActiveTerminalChange={activatePanelTerminal}
        onCloseTerminal={closeTerminal}
        onHide={closePreviewPanel}
        splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
        splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
        newShortcutLabel={newTerminalShortcutLabel ?? undefined}
        closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
      />
    ) : activeRightPanelSurface?.kind === "diff" ? (
      <Suspense fallback={<DiffPanelPlaceholder />}>
        <DiffPanel
          key={`${sideDiffThreadRef ? scopedThreadKey(sideDiffThreadRef) : activeThreadKey}:${diffPanelGitStatusResolutionKey}`}
          threadRef={sideDiffThreadRef ?? undefined}
          mode="embedded"
          composerDraftTarget={sideDiffThreadRef ?? composerDraftTarget}
          initialGitScope={initialDiffPanelGitScope}
        />
      </Suspense>
    ) : activeRightPanelSurface?.kind === "agents" ? (
      activeThreadRef ? (
        <ThreadRelationshipsPanel
          environmentId={activeThreadRef.environmentId}
          threadId={activeThreadRef.threadId}
          isDraft={isLocalDraftThread}
        />
      ) : null
    ) : activeRightPanelSurface?.kind === "file" && activeRightPanelSurface.attachment ? (
      <AttachmentFilePreview
        key={activeRightPanelSurface.attachment.id}
        {...activeRightPanelSurface.attachment}
        asset={{
          environmentId: activeThreadRef.environmentId,
          attachmentId: activeRightPanelSurface.attachment.id,
        }}
        origin="Attachment"
      />
    ) : (activeRightPanelSurface?.kind === "files" || activeRightPanelSurface?.kind === "file") &&
      fileProject &&
      fileRoot ? (
      <Suspense fallback={null}>
        <FilePreviewPanel
          key={`${fileProject.environmentId}:${fileRoot}`}
          environmentId={fileProject.environmentId}
          cwd={fileRoot}
          projectName={fileProject.title}
          threadRef={fileSourceRef ?? activeThreadRef}
          composerDraftTarget={fileSourceRef ?? composerDraftTarget}
          keybindings={keybindings}
          availableEditors={availableEditors}
          relativePath={
            activeRightPanelSurface.kind === "file" ? activeRightPanelSurface.relativePath : null
          }
          revealLine={activeFileSurface?.revealLine ?? null}
          revealRequestId={activeFileSurface?.revealRequestId ?? 0}
          onOpenFile={openFileSurface}
          onPendingChange={handleFilePendingChange}
          selectedFilePending={
            activeRightPanelSurface.kind === "file" &&
            pendingFileSurfaceIds.has(activeRightPanelSurface.id)
          }
        />
      </Suspense>
    ) : null
  ) : null;

  if (scratchWorkspace.pending) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        {terminalCloseDialog}
        {scratchWorkspace.blockedByTerminals ? (
          <>
            <p>
              Existing terminals are still in the previous workspace. Close them before preparing
              this draft.
            </p>
            <p>Running commands will continue until you close their terminal.</p>
            {allocatableActiveTerminalIds.map((terminalId) => (
              <button key={terminalId} type="button" onClick={() => closeTerminal(terminalId)}>
                Close {terminalId} (
                {activeThreadKnownSessions.find((s) => s.target.terminalId === terminalId)?.state
                  .summary?.cwd ?? "previous workspace"}
                )
              </button>
            ))}
          </>
        ) : scratchWorkspace.error ? (
          <>
            <p role="alert">Could not prepare the workspace: {scratchWorkspace.error}</p>
            <button type="button" onClick={scratchWorkspace.retry}>
              Retry
            </button>
          </>
        ) : (
          <p>Preparing workspace…</p>
        )}
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      {terminalCloseDialog}
      {rightPanelOpen && !shouldUseRightPanelSheet ? panelLayoutControls : null}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col overflow-x-hidden",
          rightPanelMaximized ? "w-0 flex-none" : "flex-1",
        )}
        data-chat-column-maximized-away={rightPanelMaximized ? "true" : "false"}
      >
        {/* Top bar */}
        {workerHost ? null : (
          <header
            data-chat-header
            className={cn(
              "relative bg-background transition-[padding-left] duration-200 ease-linear motion-reduce:transition-none",
              isElectron
                ? cn(
                    "workspace-topbar drag-region relative px-3 sm:px-5",
                    reserveTitleBarControlInset &&
                      !inlineRightPanelOwnsTitleBar &&
                      "wco:pr-[var(--workspace-native-controls-inset)]",
                  )
                : "workspace-topbar pl-[calc(env(safe-area-inset-left)+0.75rem)] pr-[calc(env(safe-area-inset-right)+0.75rem)] sm:pl-[calc(env(safe-area-inset-left)+1.25rem)] sm:pr-[calc(env(safe-area-inset-right)+1.25rem)]",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {!rightPanelOpen ? panelLayoutControls : null}
            {inlineRightPanelOwnsTitleBar ? (
              <div className="absolute top-0 right-3 z-40 flex h-full items-center sm:right-5">
                {threadDetailsToggleSlot}
              </div>
            ) : null}
            <ChatHeader
              workflowRun={threadProjection?.thread.workflowRun}
              activeThreadEnvironmentId={activeThread.environmentId}
              activeThreadId={activeThread.id}
              activeThreadTitle={activeThread.title}
              isServerThread={isServerThread}
              onFind={findInThread}
              openMenu={openThreadMenu}
              activeProjectName={resolvedProject?.title}
              activeProjectCwd={activeProject?.workspaceRoot ?? null}
              onNewThreadInProject={handleNewThreadInActiveProject}
              parentThreadId={
                providerThreadIdentity?.lineage.relationshipToParent === "subagent"
                  ? parentThreadId
                  : null
              }
              parentThreadTitle={parentThreadShell?.title}
              onOpenThread={onOpenRelatedThread}
            />
          </header>
        )}

        <ThreadErrorBanner
          error={threadError}
          onDismiss={() => setThreadError(activeThread.id, null)}
        />
        {/* Main content area with optional plan sidebar */}
        <div className="flex min-h-0 min-w-0 flex-1">
          {/* Chat column */}
          <ChatCanvas composerOverlayElement={composerOverlayElement}>
            {/* Provider status overlays the timeline without changing its content height. */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-20">
              <ProviderStatusBanner
                status={visibleProviderStatus}
                onDismiss={() => setDismissedProviderStatusBannerKey(providerStatusBannerKey)}
              />
            </div>
            {/* Messages Wrapper */}
            <div
              {...conversationArea}
              className="relative flex min-h-0 flex-1 flex-col outline-none"
            >
              {/* Messages — LegendList handles virtualization and scrolling internally */}
              <MessagesTimeline
                captain={!!activeCaptain}
                skipCaptainWork={hideCaptainWork}
                onFileOpen={(attachment) => {
                  if (activeThreadRef)
                    useRightPanelStore.getState().openAttachment(activeThreadRef, attachment);
                }}
                findRequest={
                  threadFindRequest.threadKey === routeThreadKey ? threadFindRequest.request : 0
                }
                onFindClose={closeThreadFind}
                onSearchHistory={setThreadSearchHistory}
                onFindOpenChange={setThreadFindOpen}
                showingSearchHistory={searchHistory !== null}
                key={activeThread.environmentId}
                worktreeSetup={searchHistory ? null : worktreeSetup}
                onCancelWorktreeSetup={onCancelWorktreeSetup}
                onWorktreeSetupWorkLocally={onWorktreeSetupWorkLocally}
                {...(onOpenWorktreeSetupTerminal ? { onOpenWorktreeSetupTerminal } : {})}
                isPreparingWorktree={isPreparingWorktree && searchHistory === null}
                isWorking={isWorking && !hideCaptainWork && searchHistory === null}
                runlessWorkActive={runlessWorkStartedAt !== null}
                activeTurnInProgress={isWorking || !latestRunSettled}
                activeTurnStartedAt={activeWorkStartedAt}
                listRef={legendListRef}
                timelineEntries={timelineEntries}
                latestRun={activeLatestRun}
                runningRunId={
                  activeThread.runtime?.status === "running"
                    ? activeThread.runtime.activeRunId
                    : null
                }
                turnDiffSummaries={turnDiffSummaries}
                providerStatuses={providerStatuses}
                runs={threadProjection?.runs ?? []}
                onOpenThread={onOpenRelatedThread}
                parentThreadLink={
                  parentThreadId === null
                    ? null
                    : {
                        relationship:
                          threadProjection?.thread.lineage.relationshipToParent === "fork"
                            ? "fork"
                            : "subagent",
                        threadId: parentThreadId,
                        title: parentThreadShell?.title ?? "Parent thread",
                      }
                }
                onForkFromRun={onForkFromRun}
                activeThreadEnvironmentId={activeThread.environmentId}
                routeThreadKey={routeThreadKey}
                onOpenTurnDiff={onOpenTurnDiff}
                onImageExpand={onExpandTimelineImage}
                markdownCwd={gitCwd ?? undefined}
                resolvedTheme={resolvedTheme}
                timestampFormat={timestampFormat}
                workspaceRoot={activeWorkspaceRoot}
                skills={
                  activeWorkspaceCatalog.data?.skills ??
                  activeProviderStatus?.skills ??
                  EMPTY_PROVIDER_SKILLS
                }
                anchorMessageId={searchHistory ? null : timelineAnchorMessageId}
                onAnchorReady={onTimelineAnchorReady}
                onAnchorSizeChanged={(messageId) => {
                  if (
                    messageId === timelineAnchorMessageId &&
                    timelineScrollModeRef.current === "following-end"
                  )
                    scrollToEnd(false);
                }}
                contentInsetEndAdjustment={composerOverlayHeight}
                liveFollowEnabled={timelineLiveFollowEnabled && searchHistory === null}
                onIsAtEndChange={onIsAtEndChange}
                onAnchoredEndSpaceChange={onAnchoredEndSpaceChange}
                onScrollElementChange={onScrollElementChange}
                onManualNavigation={cancelTimelineLiveFollowForUserNavigation}
                hideEmptyPlaceholder={isDraftHeroState || threadDetailLoading}
                isLoading={threadDetailLoading}
                topFadeEnabled={!hasTimelineTopBanner}
                {...(!searchHistory && loadEarlierTurns
                  ? { historyControls: loadEarlierTurns }
                  : {})}
                loadEarlier={searchHistory ? null : loadEarlierTurns}
                {...(searchHistory
                  ? {}
                  : {
                      pendingApprovals,
                      heldApprovalRequestIds,
                      respondingRequestIds,
                      onRespondToApproval,
                      onFooterGrow: onTimelineFooterGrow,
                      footer: timelineFooter,
                    })}
              />

              {/* scroll to end pill — shown when user has scrolled away from the live edge */}
              {(showScrollToBottom || searchHistory !== null) && (
                <div
                  className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-center py-1.5"
                  style={{ bottom: composerOverlayHeight + 4 }}
                >
                  <button
                    type="button"
                    aria-label="Scroll to end"
                    title="Scroll to end"
                    onClick={() => scrollToEnd(true)}
                    className="chat-composer-glass pointer-events-auto flex items-center gap-1.5 rounded-full border border-border/60 px-3 py-1 text-muted-foreground text-xs shadow-sm transition-colors hover:border-border hover:text-foreground hover:cursor-pointer"
                  >
                    <ChevronDownIcon className="size-3.5" />
                    Scroll to end
                  </button>
                </div>
              )}
            </div>

            {/* Input bar — centered hero while a draft has no messages, docked at the bottom otherwise */}
            <div
              ref={setComposerOverlayElement}
              {...composerArea}
              data-chat-composer-overlay="true"
              className={
                isDraftHeroState
                  ? "pointer-events-none absolute inset-0 z-20 flex items-center"
                  : "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2"
              }
            >
              <div
                ref={attachDraftHeroTransitionGroupRef}
                className="chat-composer-horizontal-inset chat-composer-lane w-full"
              >
                <div className="pointer-events-auto relative z-10">
                  {isProviderSubagent ? (
                    // The bar takes the composer's place, so it sits in the same card and spacing.
                    <div className="relative">
                      <div className="chat-composer-glass-shell @container/composer-surface relative mx-auto w-full max-w-3xl">
                        <div className="chat-composer-glass-host relative z-10 w-full rounded-[22px] redesign:rounded-2xl">
                          <ProviderSubagentBar
                            provider={providerSubagentEntry ?? null}
                            showInstanceBadge={
                              providerSubagentEntry !== undefined &&
                              shouldShowInstanceBadge(
                                providerSubagentEntry,
                                providerInstanceEntries,
                              )
                            }
                            modelLabel={providerSubagentModelLabel}
                            effortLabel={providerSubagentEffortLabel}
                            status={providerSubagentStatus}
                            onOpenParent={
                              parentThreadId === null
                                ? null
                                : () => onOpenRelatedThread(parentThreadId)
                            }
                          />
                        </div>
                      </div>
                      <div
                        aria-hidden
                        className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                      />
                    </div>
                  ) : (
                    <>
                      {isDraftHeroState ? (
                        <div className="absolute inset-x-0 bottom-full z-0">
                          <div
                            className="pb-8"
                            style={
                              forceExpandedMobileComposer
                                ? {
                                    viewTransitionName: MOBILE_DRAFT_HEADLINE_VIEW_TRANSITION_NAME,
                                  }
                                : undefined
                            }
                          >
                            <DraftHeroHeadline
                              draftId={draftId}
                              activeProjectRef={activeProjectRef}
                              activeProjectTitle={resolvedProject?.title ?? null}
                              workspaceLockReason={
                                reviewWorkspacePending
                                  ? "review-worktree"
                                  : allocatableActiveTerminalIds.length > 0
                                    ? "terminals"
                                    : draftTerminalMetadata.data == null
                                      ? "loading"
                                      : null
                              }
                            />
                          </div>
                          <ComposerBannerStack
                            className="relative z-0"
                            items={composerBannerItems}
                          />
                        </div>
                      ) : (
                        <ComposerBannerStack className="relative z-0" items={composerBannerItems} />
                      )}
                      {isLocalDraftThread && draftThread?.initialGroup && (
                        <DraftGroup
                          environmentId={draftThread.environmentId}
                          group={draftThread.initialGroup}
                          enabled={draftGroupsEnabled}
                          onRemove={() =>
                            setDraftThreadContext(composerDraftTarget, { initialGroup: null })
                          }
                        />
                      )}
                      {!activeCaptain && nonBlockingUserInputs.length > 0 && (
                        <AsyncUserInputPanel
                          key={activeThreadKey}
                          threadRef={routeThreadRef}
                          requests={nonBlockingUserInputs}
                          respondingRequestIds={respondingUserInputRequestIds}
                          onRespond={onRespondToUserInput}
                        />
                      )}
                      {reviewWorkspacePending && reviewWorkspace.error && (
                        <div
                          className="mx-auto mb-3 flex max-w-3xl items-center gap-2 px-2 text-xs text-muted-foreground"
                          role="alert"
                        >
                          <span>
                            Could not prepare the review worktree: {reviewWorkspace.error} Your
                            prompt is saved.
                          </span>
                          <button
                            type="button"
                            className="shrink-0 underline"
                            onClick={reviewWorkspace.retry}
                          >
                            Retry
                          </button>
                        </div>
                      )}
                      {activeCaptain && activeThreadRef ? (
                        <CaptainRequests
                          key={"captain-requests:" + routeThreadKey}
                          threadRef={activeThreadRef}
                          quietKeys={activePendingUserInput !== null}
                          onOpenThread={(ref) => openWorker(ref.threadId)}
                          onAskCaptain={(ref, title) => {
                            if (ref.threadId !== activeThreadRef.threadId)
                              useComposerDraftStore
                                .getState()
                                .addThreadContext(activeThreadRef, threadContextRecord(ref, title));
                            focusComposer();
                          }}
                        />
                      ) : (
                        <ChildThreadApprovals
                          threadRef={activeThreadRef}
                          onOpenThread={onOpenRelatedThread}
                        />
                      )}
                      <div
                        className="relative"
                        style={
                          forceExpandedMobileComposer
                            ? { viewTransitionName: MOBILE_COMPOSER_VIEW_TRANSITION_NAME }
                            : undefined
                        }
                      >
                        <div
                          className={cn(
                            "chat-composer-glass-shell relative mx-auto w-full max-w-3xl",
                            showComposerContextStrip && "chat-composer-glass-shell-with-context",
                          )}
                        >
                          <div className="chat-composer-glass-host relative z-10 w-full rounded-[22px] redesign:rounded-2xl">
                            <div
                              ref={attachDraftHeroComposerAnchorRef}
                              className="relative z-10 @container/composer-surface"
                            >
                              {activeThreadRef &&
                                activeThread.lineage.relationshipToParent === "subagent" && (
                                  <CaptainWorkerBar
                                    threadRef={activeThreadRef}
                                    onOpenThread={(id) => {
                                      if (workerHost?.threadRef.threadId === id) workerHost.focus();
                                      else onOpenRelatedThread(id);
                                    }}
                                  />
                                )}
                              <ChatComposer
                                composerRef={composerRef}
                                composerDraftTarget={composerDraftTarget}
                                environmentId={environmentId}
                                routeKind={routeKind}
                                routeThreadRef={routeThreadRef}
                                draftId={draftId}
                                activeThreadId={activeThreadId}
                                promptHistoryMessages={activeThreadMessages}
                                activeThreadEnvironmentId={activeThread?.environmentId}
                                activeThread={activeThread}
                                threadSkillOverrides={
                                  activeThreadShell?.source.toolOverrides?.skills
                                }
                                isServerThread={isServerThread}
                                isLocalDraftThread={isLocalDraftThread}
                                forceExpandedOnMobile={
                                  forceExpandedMobileComposer && isDraftHeroState
                                }
                                projectSelectionRequired={
                                  isLocalDraftThread && resolvedProject === null
                                }
                                phase={activeCaptain && phase === "running" ? "ready" : phase}
                                isConnecting={isConnecting}
                                isSendBusy={isSendBusy}
                                sendDisabledReason={
                                  reviewWorkspacePending
                                    ? reviewWorkspace.error
                                      ? "Review worktree unavailable"
                                      : "Preparing review worktree"
                                    : threadDetailLoading
                                      ? "Messages loading"
                                      : worktreeSetupBlocksSend
                                        ? "Preparing workspace"
                                        : null
                                }
                                isPreparingWorktree={isPreparingWorktree}
                                environmentUnavailable={activeEnvironmentUnavailableState}
                                activePendingApproval={activePendingApproval}
                                pendingApprovals={pendingApprovals}
                                pendingUserInputs={pendingUserInputs}
                                activePendingProgress={activePendingProgress}
                                activePendingResolvedAnswers={activePendingResolvedAnswers}
                                activePendingIsResponding={activePendingIsResponding}
                                activePendingDraftAnswers={activePendingDraftAnswers}
                                activePendingQuestionIndex={activePendingQuestionIndex}
                                respondingRequestIds={respondingRequestIds}
                                showPlanFollowUpPrompt={showPlanFollowUpPrompt}
                                activeProposedPlan={activeProposedPlan}
                                runtimeMode={runtimeMode}
                                interactionMode={interactionMode}
                                lockedProvider={null}
                                providerStatuses={providerStatuses as ServerProvider[]}
                                activeProjectDefaultModelSelection={
                                  resolvedProject?.defaultModelSelection
                                }
                                activeThreadModelSelection={activeThread?.modelSelection}
                                activeThreadProjection={threadProjection}
                                canInterrupt={canInterruptRunningThread && activeCaptain === null}
                                canResume={resumableRunId !== null && !isWorking}
                                resolvedTheme={resolvedTheme}
                                settings={settings}
                                defaultRuntimeMode={projectDefaultRuntimeMode}
                                permissionsShownInStrip={
                                  showComposerContextStrip && !isServerThread
                                }
                                keybindings={keybindings}
                                terminalOpen={Boolean(terminalUiState.terminalOpen)}
                                gitCwd={gitCwd}
                                promptRef={promptRef}
                                composerImagesRef={composerImagesRef}
                                composerTerminalContextsRef={composerTerminalContextsRef}
                                composerElementContextsRef={composerElementContextsRef}
                                onSend={onSend}
                                onResume={onResume}
                                sideChatAvailable={sideChatAvailable}
                                onBecomeCaptain={
                                  captainCommandAvailable ? becomeCaptain : undefined
                                }
                                onForkLatest={latestForkTarget ? forkLatest : undefined}
                                onFreshSession={
                                  freshSessionAvailable && freshSession === undefined
                                    ? startFreshSession
                                    : undefined
                                }
                                onCancelFreshSession={
                                  freshSession === undefined ? undefined : cancelFreshSession
                                }
                                onInterrupt={onInterrupt}
                                onImplementPlanInNewThread={onImplementPlanInNewThread}
                                onHeldRequestIdsChange={onHeldRequestIdsChange}
                                onSelectActivePendingUserInputOption={
                                  onSelectActivePendingUserInputOption
                                }
                                onAdvanceActivePendingUserInput={onAdvanceActivePendingUserInput}
                                onPreviousActivePendingUserInputQuestion={
                                  onPreviousActivePendingUserInputQuestion
                                }
                                onChangeActivePendingUserInputCustomAnswer={
                                  onChangeActivePendingUserInputCustomAnswer
                                }
                                onProviderModelSelect={onProviderModelSelect}
                                getModelDisabledReason={getModelDisabledReason}
                                toggleInteractionMode={toggleInteractionMode}
                                handleRuntimeModeChange={handleRuntimeModeChange}
                                handleInteractionModeChange={handleInteractionModeChange}
                                focusComposer={focusComposer}
                                scheduleComposerFocus={scheduleComposerFocus}
                                setThreadError={setThreadError}
                                onExpandImage={onExpandTimelineImage}
                              />
                            </div>
                          </div>
                          <div className="min-h-0">
                            <div
                              data-terminal-open={terminalUiState.terminalOpen ? "true" : undefined}
                              className="relative z-0"
                            >
                              {showComposerContextStrip && (
                                <div className="pointer-events-auto">
                                  <BranchToolbar
                                    {...branchToolbarProps}
                                    {...(isServerThread
                                      ? {}
                                      : {
                                          trailing: (
                                            <ComposerContextPermissions
                                              runtimeMode={runtimeMode}
                                              onRuntimeModeChange={handleRuntimeModeChange}
                                            />
                                          ),
                                        })}
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                        <div
                          aria-hidden
                          className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>

            {workerHost ? null : activeCaptain && activeThreadRef ? (
              <ThreadDetailsCard
                key={activeThreadKey}
                threadRef={activeThreadRef}
                toggleContainer={threadDetailsToggleContainer}
                shortcutLabel={
                  shortcutLabelForCommand(keybindings, "threadPanel.toggle") ?? undefined
                }
                contentKey="captain"
                findBarOpen={threadFindOpen}
              >
                {() => (
                  <CaptainThreadsPanel
                    threadRef={activeThreadRef}
                    working={isWorking}
                    onStop={handleStopBackgroundWork}
                    onOpenThread={openWorker}
                    onShowRequest={(id) => {
                      useThreadDetailsStore.getState().setPopoverOpen(activeThreadRef, false);
                      pickCaptainRequest(
                        appAtomRegistry,
                        activeThreadRef,
                        requestThreadKey(scopeThreadRef(environmentId, id)),
                      );
                      focusCaptainRequest(document);
                    }}
                  />
                )}
              </ThreadDetailsCard>
            ) : activeThreadRef && activeProject ? (
              <ThreadDetailsPanel
                key={activeThreadKey}
                threadRef={activeThreadRef}
                toggleContainer={threadDetailsToggleContainer}
                projectName={activeProject.title}
                projectId={isScratch ? null : activeProject.id}
                worktreePath={activeThread?.worktreePath ?? null}
                scripts={activeProjectScripts}
                preferredScriptId={lastInvokedScriptByProjectId[activeProject.id] ?? null}
                openInCwd={gitCwd}
                gitCwd={isScratch ? null : gitCwd}
                keybindings={keybindings}
                availableEditors={availableEditors}
                isDraft={Boolean(branchToolbarProps.draftId)}
                contextWindow={activeContextWindow}
                findBarOpen={threadFindOpen}
                branchToolbar={branchToolbarProps}
                onOpenChanges={() => {
                  useThreadDetailsStore.getState().setPopoverOpen(activeThreadRef, false);
                  if (initialDiffPanelGitScope === "branch") {
                    useDiffPanelStore.getState().selectBranchBaseRef(activeThreadRef, null);
                  } else {
                    useDiffPanelStore.getState().selectGitScope(activeThreadRef, "working-tree");
                  }
                  useRightPanelStore.getState().open(activeThreadRef, "diff");
                  onDiffPanelOpen?.();
                }}
                onShowPullRequest={
                  isServerThread
                    ? () => {
                        useThreadDetailsStore.getState().setPopoverOpen(activeThreadRef, false);
                        useRightPanelStore.getState().open(activeThreadRef, "pull-request");
                      }
                    : undefined
                }
                onRunScript={runProjectScript}
                onAddScript={saveProjectScript}
                onUpdateScript={updateProjectScript}
                onDeleteScript={deleteProjectScript}
              />
            ) : null}

            {activeThreadRef && activePreviewMiniPlayer ? (
              <ThreadPreviewMiniPlayer
                key={`${activeThreadKey}:${activePreviewMiniPlayer.tabId}`}
                threadRef={activeThreadRef}
                tabId={activePreviewMiniPlayer.tabId}
              />
            ) : null}

            <AlertDialog open={branchRestoreConfirmOpen} onOpenChange={setBranchRestoreConfirmOpen}>
              <AlertDialogPopup>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Switch to{" "}
                    <code className="font-medium">
                      {localCheckoutBranchMismatch?.threadBranch ?? ""}
                    </code>
                    ?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    You have uncommitted changes. They'll carry over to the other branch, or block
                    the switch if they conflict.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
                  <Button
                    variant="default"
                    onClick={() => {
                      setBranchRestoreConfirmOpen(false);
                      void handleSwitchCheckoutToThread();
                    }}
                  >
                    Switch branch
                  </Button>
                </AlertDialogFooter>
              </AlertDialogPopup>
            </AlertDialog>

            {pullRequestDialogState ? (
              <PullRequestThreadDialog
                key={pullRequestDialogState.key}
                open
                environmentId={activeThread.environmentId}
                threadId={activeThread.id}
                cwd={activeProject?.workspaceRoot ?? null}
                initialReference={pullRequestDialogState.initialReference}
                onOpenChange={(open) => {
                  if (!open) {
                    closePullRequestDialog();
                  }
                }}
                onPrepared={handlePreparedPullRequestThread}
              />
            ) : null}
          </ChatCanvas>
          {/* end chat column */}
        </div>
        {/* end horizontal flex container */}

        {mountedTerminalThreadRefs.map(({ key: mountedThreadKey, threadRef: mountedThreadRef }) => (
          <PersistentThreadTerminalDrawer
            closeTerminals={closeTerminals}
            key={mountedThreadKey}
            threadRef={mountedThreadRef}
            threadId={mountedThreadRef.threadId}
            visible={mountedThreadKey === activeThreadKey && terminalUiState.terminalOpen}
            launchContext={
              mountedThreadKey === activeThreadKey ? (activeTerminalLaunchContext ?? null) : null
            }
            focusRequestId={terminalFocusRequestId}
            suppressAutoFocus={suppressTerminalAutoFocus}
            splitShortcutLabel={splitTerminalShortcutLabel ?? undefined}
            splitVerticalShortcutLabel={splitTerminalVerticalShortcutLabel ?? undefined}
            newShortcutLabel={newTerminalShortcutLabel ?? undefined}
            closeShortcutLabel={closeTerminalShortcutLabel ?? undefined}
            keybindings={keybindings}
            onAddTerminalContext={addTerminalContextToDraft}
          />
        ))}
      </div>

      {!shouldUseRightPanelSheet && rightPanelOpen && activeThreadRef ? (
        <RightPanelTabs
          mode="inline"
          maximized={rightPanelMaximized}
          surfaces={rightPanelState.surfaces}
          sideChatTitles={sideChatTitles}
          workingSurfaceIds={workingSideChatIds}
          activeSurfaceId={activeRightPanelSurface?.id ?? null}
          pendingSurfaceIds={pendingPanelSurfaceIds}
          previewSessions={activePreviewState.sessions}
          terminalLabelsById={activeTerminalLabelsById}
          onActivate={activateRightPanelSurface}
          onCloseSurface={closeRightPanelSurface}
          onCloseOtherSurfaces={closeOtherRightPanelSurfaces}
          onCloseSurfacesToRight={closeRightPanelSurfacesToRight}
          onCloseAllSurfaces={closeAllRightPanelSurfaces}
          onCopyFilePath={copyRightPanelFilePath}
          onAddBrowser={createBrowserSurface}
          browserProfiles={browserProfiles}
          desktopOverlays={activePreviewState.desktopByTabId}
          onSetBrowserMuted={setBrowserMuted}
          onAddTerminal={addTerminalSurface}
          onAddDiff={addDiffSurface}
          onAddFiles={addFilesSurface}
          onAddAgents={addAgentsSurface}
          onAddIssues={issuesEnabled ? () => openThreadIssues(activeThreadRef) : undefined}
          onAddPullRequest={
            isServerThread
              ? () => useRightPanelStore.getState().open(activeThreadRef, "pull-request")
              : undefined
          }
          onAddSideChat={sideChatAvailable ? () => void addSideChatSurface() : undefined}
          sideChatAvailable={sideChatAvailable}
          browserAvailable={isPreviewAvailableFor(activeThreadRef?.environmentId)}
          diffAvailable={isServerThread && diffAvailable}
          filesAvailable={activeProject !== null}
        >
          {rightPanelContent}
        </RightPanelTabs>
      ) : null}
      {shouldUseRightPanelSheet && rightPanelOpen && activeThreadRef ? (
        <RightPanelSheet
          wide={activeRightPanelKind === "pull-request"}
          open={!background}
          onClose={() => {
            if (!background) closePreviewPanel();
          }}
          modal={
            !background &&
            !(
              activeRightPanelKind === "preview" &&
              isPreviewAvailableFor(activeThreadRef?.environmentId)
            )
          }
        >
          <RightPanelTabs
            mode="sheet"
            layoutControls={panelToggleControls}
            surfaces={rightPanelState.surfaces}
            sideChatTitles={sideChatTitles}
            workingSurfaceIds={workingSideChatIds}
            activeSurfaceId={activeRightPanelSurface?.id ?? null}
            pendingSurfaceIds={pendingPanelSurfaceIds}
            previewSessions={activePreviewState.sessions}
            terminalLabelsById={activeTerminalLabelsById}
            onActivate={activateRightPanelSurface}
            onCloseSurface={closeRightPanelSurface}
            onCloseOtherSurfaces={closeOtherRightPanelSurfaces}
            onCloseSurfacesToRight={closeRightPanelSurfacesToRight}
            onCloseAllSurfaces={closeAllRightPanelSurfaces}
            onCopyFilePath={copyRightPanelFilePath}
            onAddBrowser={createBrowserSurface}
            browserProfiles={browserProfiles}
            desktopOverlays={activePreviewState.desktopByTabId}
            onSetBrowserMuted={setBrowserMuted}
            onAddTerminal={addTerminalSurface}
            onAddDiff={addDiffSurface}
            onAddFiles={addFilesSurface}
            onAddAgents={addAgentsSurface}
            onAddIssues={issuesEnabled ? () => openThreadIssues(activeThreadRef) : undefined}
            onAddPullRequest={
              isServerThread
                ? () => useRightPanelStore.getState().open(activeThreadRef, "pull-request")
                : undefined
            }
            onAddSideChat={sideChatAvailable ? () => void addSideChatSurface() : undefined}
            sideChatAvailable={sideChatAvailable}
            browserAvailable={isPreviewAvailableFor(activeThreadRef?.environmentId)}
            diffAvailable={isServerThread && diffAvailable}
            filesAvailable={activeProject !== null}
          >
            {rightPanelContent}
          </RightPanelTabs>
        </RightPanelSheet>
      ) : null}

      {expandedImage && (
        <ExpandedImageDialog
          key={`${expandedImage.images[expandedImage.index]?.src ?? "image"}:${expandedImage.index}`}
          preview={expandedImage}
          onClose={closeExpandedImage}
        />
      )}
    </div>
  );
}

const EMPTY_PENDING_APPROVALS: ReturnType<typeof derivePendingApprovals> = [];
const EMPTY_PENDING_USER_INPUTS: ReturnType<typeof derivePendingUserInputs> = [];

function CaptainWorkerPane({
  workerRef,
  workerHost,
  onOpenMain,
}: {
  workerRef: ScopedThreadRef;
  workerHost: { threadRef: ScopedThreadRef; focus: () => void };
  onOpenMain: () => void;
}) {
  const background = useContext(BackgroundThreadContext);
  useLayoutEffect(() => {
    if (!background) return hostRightPanel(workerRef, workerHost.threadRef);
  }, [background, workerHost.threadRef, workerRef]);
  const shell = useThreadShell(workerRef);
  const phase = useAtomValue(environmentThreadDetails.stateAtom(workerRef), ({ data, status }) =>
    resolveThreadSyncPhase({
      shellExists: shell !== null,
      detailExists: Option.isSome(data),
      status,
    }),
  );
  return (
    <div data-side-chat-pane data-side-chat="true" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5">
        <span className="truncate text-sm font-medium">{shell?.title}</span>
        <Button size="xs" variant="ghost-muted" onClick={onOpenMain}>
          Open in main view
        </Button>
      </div>
      {shell === null ? (
        <p className="p-3 text-xs text-muted-foreground" role="status">
          {phase === "loading" ? "Loading the thread…" : "This thread is no longer available."}
        </p>
      ) : (
        <ComposerHandleContext value={null}>
          <ChatViewContent
            environmentId={workerRef.environmentId}
            threadId={workerRef.threadId}
            routeKind="server"
            threadSyncPhase={phase}
            workerHost={workerHost}
          />
        </ComposerHandleContext>
      )}
    </div>
  );
}

export default function ChatView(props: ChatViewProps) {
  return (
    <DiffWorkerPoolProvider>
      <ChatViewContent {...props} />
    </DiffWorkerPoolProvider>
  );
}
