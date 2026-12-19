import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { ChatThreadRouteView } from "./_chat.$environmentId.$threadId";
import { DraftChatThreadRouteView } from "./_chat.draft.$draftId";
import { SidebarInset } from "../components/ui/sidebar";
import { LinkThreadPullRequestDialog } from "../components/LinkThreadPullRequestDialog";
import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useMemo } from "react";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useClientSettings } from "../hooks/useSettings";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { openCommandPalette } from "../commandPaletteBus";
import { useProjects } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { selectProjectGroupingSettings } from "../logicalProject";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { dispatchPreviewAction } from "../components/preview/previewActionBus";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import {
  resolveScopedNewThreadProjectRef,
  useSidebarProjectScope,
} from "../hooks/useSidebarProjectScope";
import { useScratchProject } from "../hooks/useScratchProject";
import { startNewThreadFromContext } from "../lib/chatThreadActions";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { resolveShortcutCommand } from "../keybindings";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { primaryServerKeybindingsAtom, primaryServerConfigAtom } from "~/state/server";
import { useTheme } from "../hooks/useTheme";
import { applyEnvironmentAppearance } from "../environmentAppearance";

function ChatRouteGlobalShortcuts() {
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const selectedThreadKeysSize = useThreadSelectionStore((state) => state.selectedThreadKeys.size);
  const { activeDraftThread, activeThread, defaultProjectRef, handleNewThread, routeThreadRef } =
    useHandleNewThread();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const projectGroups = useMemo(
    () =>
      buildSidebarProjectSnapshots({
        projects,
        settings: projectGroupingSettings,
        primaryEnvironmentId,
        resolveEnvironmentLabel: () => null,
      }),
    [primaryEnvironmentId, projectGroupingSettings, projects],
  );
  const { scopedProjectGroup } = useSidebarProjectScope(projectGroups);
  const terminalOpen = useTerminalUiStateStore((state) =>
    routeThreadRef
      ? selectThreadTerminalUiState(state.terminalUiStateByThreadKey, routeThreadRef).terminalOpen
      : false,
  );
  // The `previewOpen` shortcut-context flag here uses the store-only value;
  // the URL-aware arbitration lives inside ChatView's `onTogglePreview`,
  // which we invoke via the action bus to avoid duplicating the rule.
  const previewOpen = useRightPanelStore((state) =>
    routeThreadRef
      ? selectActiveRightPanel(state.byThreadKey, routeThreadRef) === "preview"
      : false,
  );
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen,
          previewFocus: isPreviewFocused(),
          previewOpen,
        },
      });

      if (isCommandPaletteOpen()) {
        return;
      }

      if (event.key === "Escape" && selectedThreadKeysSize > 0) {
        event.preventDefault();
        clearSelection();
        return;
      }

      if (command === "chat.newLocal") {
        event.preventDefault();
        event.stopPropagation();
        void startNewThreadFromContext({
          activeDraftThread,
          activeThread: activeThread ?? undefined,
          defaultProjectRef,
          handleNewThread,
        });
        return;
      }

      if (command === "chat.newWithoutProject") {
        const environmentId = scratchEnvironmentId(
          activeThread?.environmentId ?? activeDraftThread?.environmentId ?? primaryEnvironmentId,
        );
        if (environmentId === null) return;
        event.preventDefault();
        event.stopPropagation();
        void startScratchThread(environmentId);
        return;
      }

      if (command === "chat.new") {
        event.preventDefault();
        event.stopPropagation();
        if (projectGroups.length > 1 && scopedProjectGroup === null) {
          openCommandPalette({ open: "new-thread-in" });
          return;
        }
        void startNewThreadFromContext({
          scopedProjectRef: resolveScopedNewThreadProjectRef(
            scopedProjectGroup,
            activeThread ?? activeDraftThread,
          ),
          activeDraftThread,
          activeThread: activeThread ?? undefined,
          defaultProjectRef,
          handleNewThread,
        });
        return;
      }

      if (command === "preview.toggle") {
        event.preventDefault();
        event.stopPropagation();
        if (!routeThreadRef) return;
        if (!isPreviewAvailableFor(routeThreadRef?.environmentId)) {
          toastManager.add(
            stackedThreadToast({
              type: "info",
              title: "Browser preview unavailable",
              description: "Connect to an environment that supports browser previews.",
            }),
          );
          return;
        }
        dispatchPreviewAction("toggle-panel");
        return;
      }

      // The remaining preview commands only fire when the panel is the
      // currently-focused tenant. The `when: previewFocus` rule already
      // gates this, but defend against the keybinding being misconfigured.
      if (
        command === "preview.refresh" ||
        command === "preview.focusUrl" ||
        command === "preview.zoomIn" ||
        command === "preview.zoomOut" ||
        command === "preview.resetZoom"
      ) {
        event.preventDefault();
        event.stopPropagation();
        const action =
          command === "preview.refresh"
            ? "refresh"
            : command === "preview.focusUrl"
              ? "focus-url"
              : command === "preview.zoomIn"
                ? "zoom-in"
                : command === "preview.zoomOut"
                  ? "zoom-out"
                  : "reset-zoom";
        dispatchPreviewAction(action);
      }
    };

    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
    };
  }, [
    activeDraftThread,
    activeThread,
    clearSelection,
    handleNewThread,
    keybindings,
    defaultProjectRef,
    previewOpen,
    projectGroups.length,
    scopedProjectGroup,
    routeThreadRef,
    selectedThreadKeysSize,
    primaryEnvironmentId,
    scratchEnvironmentId,
    startScratchThread,
    terminalOpen,
  ]);

  return null;
}

/** Only the primary server may restyle this client. A connected peer cannot. */
function EnvironmentAppearanceSync() {
  const config = useAtomValue(primaryServerConfigAtom);
  const environmentId = config?.environment.environmentId;
  const state = config?.settings.environmentAppearance;
  const { setTheme, setAppearanceMode } = useTheme();
  useEffect(() => {
    if (!environmentId || !state) return;
    try {
      applyEnvironmentAppearance({
        environmentId,
        state,
        storage: window.localStorage,
        setTheme,
        setAppearanceMode,
      });
    } catch {
      toastManager.add({
        type: "error",
        title: "Could not apply the environment appearance",
        description: "Choose a theme in Settings → Appearance.",
      });
    }
  }, [environmentId, state, setTheme, setAppearanceMode]);
  return null;
}

function ChatRouteLayout() {
  // The shown target only changes identity when its ids do, so unrelated router
  // updates (preloads, location state) don't re-render the open thread.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const view =
    shownTarget?.kind === "draft" ? (
      <DraftChatThreadRouteView rawDraftId={shownTarget.draftId} background={modalOpen} />
    ) : shownTarget?.kind === "server" ? (
      <ChatThreadRouteView params={shownTarget.threadRef} background={modalOpen} />
    ) : modalOpen ? (
      <SidebarInset className="h-dvh" inert />
    ) : (
      <Outlet />
    );
  return (
    <>
      <EnvironmentAppearanceSync />
      {modalOpen ? null : <ChatRouteGlobalShortcuts />}
      {modalOpen ? null : <LinkThreadPullRequestDialog />}
      {view}
      {modalOpen ? <Outlet /> : null}
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context }) => {
    if (context.authGateState.status !== "authenticated") {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: ChatRouteLayout,
});
