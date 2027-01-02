import {
  captainMenuState,
  captainOfMenu,
  canRemoveFromCaptain,
} from "@t3tools/client-runtime/state/captain";
import { useSetThreadCaptain } from "./useSetThreadCaptain";
import { useMoveToCaptain, captainMenuItem, readCaptainsFor } from "./useMoveToCaptain";
import { useRouter } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  canSettle,
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useCallback } from "react";
import { requestCustomSnooze } from "../components/CustomSnoozeDialog";
import { openLinkThreadPullRequest } from "../components/LinkThreadPullRequestDialog";
import { hasUnseenCompletion } from "../components/Sidebar.logic";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeDescription,
} from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  hasEnabledThreadAction,
  type ThreadActionMenuId,
  type ThreadActionState,
} from "../components/threadActionMenu.logic";
import { readHeaderControls, readSidebarControls } from "../components/threadMenuControls";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { shortcutLabelForCommand } from "../keybindings";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentCaptainsEnabled, readProject, readThreadShell } from "../state/entities";
import { environmentServerConfigsAtom, primaryServerKeybindingsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";
import { resolveThreadRouteRef } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { writeTextToClipboard } from "./useCopyToClipboard";
import { useNewThreadHandler } from "./useHandleNewThread";
import { useClientSettings } from "./useSettings";
import { useThreadActions } from "./useThreadActions";

function failureToast(title: string, error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

async function reportFailure(title: string, promise: Promise<AtomCommandResult<unknown, unknown>>) {
  const result = await promise;
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    failureToast(title, squashAtomCommandFailure(result));
  }
}

async function copyValue(name: string, value: string | null) {
  if (!value) return;
  const copied = await settlePromise(() => writeTextToClipboard(value, name.toLowerCase()));
  if (copied._tag === "Failure") {
    failureToast(`Failed to copy ${name.toLowerCase()}`, squashAtomCommandFailure(copied));
  } else if (copied.value) {
    toastManager.add({ type: "success", title: `${name} copied`, description: value });
  }
}

export async function resolveSnoozeChoice(action: string, presets: ReadonlyArray<SnoozePreset>) {
  return action === "snooze:custom"
    ? requestCustomSnooze()
    : pickSnoozePreset(presets, action.slice("snooze:".length));
}

export function readThreadActionState(
  thread: EnvironmentThreadShell,
  now: string,
): ThreadActionState {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(thread.environmentId);
  const capabilities = config?.environment.capabilities;
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const lastVisitedAt = useUiStateStore.getState().threadLastVisitedAtById[key];
  return {
    canOperate: readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    isPinned: thread.pinnedAt != null,
    isSettled: thread.settledAt != null || thread.settledOverride === "settled",
    canSettleNow: canSettle(thread, { now }),
    isSnoozed: effectiveSnoozed(thread, { now }),
    canSnoozeNow: canSnooze(thread, { now }),
    isRegeneratingTitle: thread.titleRegeneration != null,
    canToggleRead: canMarkLatestRunUnread(thread),
    isUnread: hasUnseenCompletion({ ...thread, lastVisitedAt }),
    supports: {
      settlement: capabilities?.threadSettlement === true,
      autoSettleOptOut: capabilities?.threadAutoSettleOptOut === true,
      pinning: capabilities?.threadPinning === true,
      snooze: capabilities?.threadSnooze === true,
      titleRegeneration: capabilities?.threadTitleRegeneration === true,
      github: config?.settings.sourceControlProviders.github === true,
    },
  };
}

/** Keep the timer wake acknowledged when explicitly marking a completion read. */
function toggleThreadRead(thread: EnvironmentThreadShell) {
  if (!canMarkLatestRunUnread(thread)) return;
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const store = useUiStateStore.getState();
  const completedAt = thread.latestRun?.completedAt;
  if (!completedAt) return;
  if (hasUnseenCompletion({ ...thread, lastVisitedAt: store.threadLastVisitedAtById[key] })) {
    const wokeAt = threadWokeAt(thread, { now: new Date().toISOString() });
    store.markThreadVisited(
      key,
      wokeAt && Date.parse(wokeAt) > Date.parse(completedAt) ? wokeAt : completedAt,
    );
  } else {
    store.markThreadUnread(key, completedAt);
  }
}

interface ThreadMenuTarget {
  readonly threadRef: ScopedThreadRef;
  readonly surface: "sidebar" | "header" | "palette";
  /** Search results have no inline editor. */
  readonly renameRow?: (ref: ScopedThreadRef, title: string) => void;
  readonly isRowVisible?: () => boolean;
}

/**
 * Build from a scoped shell on demand. The menu, palette and sidebar may all
 * outlive the row that opened them. Recheck both the target and permission
 * before a mutation, including after a modal or a custom snooze choice.
 */
export function useThreadActionMenu() {
  const actions = useThreadActions();
  const setCaptain = useSetThreadCaptain();
  const moveToCaptain = useMoveToCaptain();
  const updateThreadMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const handleNewThread = useNewThreadHandler();
  const refreshStatus = useAtomCommand(vcsEnvironment.refreshStatus, { reportFailure: false });
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const router = useRouter();

  const createThreadMenu = useCallback(
    ({ threadRef, surface, renameRow, isRowVisible }: ThreadMenuTarget) => {
      const now = new Date();
      const snoozePresets = resolveSnoozePresets(now, timestampFormat);
      const key = scopedThreadKey(threadRef);
      const readTarget = () => {
        const current = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
        const isCurrent = current !== null && scopedThreadKey(current) === key;
        if (surface !== "sidebar" && !isCurrent) return null;
        if (isRowVisible && !isRowVisible()) return null;
        const thread = readThreadShell(threadRef);
        if (!thread || thread.archivedAt != null) return null;
        const projectRef = scopeProjectRef(threadRef.environmentId, thread.projectId);
        const project = readProject(projectRef);
        const path = thread.worktreePath ?? project?.workspaceRoot ?? null;
        const header = readHeaderControls(threadRef);
        const parentId = thread.lineage.parentThreadId;
        const canLeaveCaptain =
          parentId !== null &&
          canRemoveFromCaptain(thread.source, parentId) &&
          !!readThreadShell(scopeThreadRef(thread.environmentId, parentId))?.captain;
        const items = buildThreadActionMenuItems({
          ...readThreadActionState(thread, new Date().toISOString()),
          surface,
          membership: readSidebarControls()?.membership?.menu([thread]),
          captain: captainMenuState(thread, readEnvironmentCaptainsEnabled(thread.environmentId)),
          captainBusy: threadRuntimeIsActive(thread.runtime),
          captainMove: captainMenuItem(readCaptainsFor([thread])),
          canLeaveCaptain,
          branch: thread.branch,
          hasPath: Boolean(path),
          canRename: surface === "sidebar" ? !!renameRow : !!header,
          canOpenProjectSettings: !!project && !!readSidebarControls(),
          autoSettleEnabled: thread.autoSettleDisabledAt == null,
          canArchive: threadRuntimeCanArchive(thread.runtime),
          confirmsDelete: confirmThreadDelete,
          snoozePresets,
          ...(isCurrent
            ? {
                shortcutLabel: (command) =>
                  shortcutLabelForCommand(
                    appAtomRegistry.get(primaryServerKeybindingsAtom),
                    command,
                  ),
              }
            : {}),
        });
        return { thread, projectRef, path, items };
      };

      const shown = readTarget();
      if (!shown) return null;

      const run = async (action: ThreadActionMenuId) => {
        const api = readLocalApi();
        if (!api || !hasEnabledThreadAction(shown.items, action)) return;
        const available = () => {
          const target = readTarget();
          return target && hasEnabledThreadAction(target.items, action) ? target : null;
        };
        const target = available();
        if (!target) return;
        const { thread, projectRef, path } = target;
        // Header actions stay in place so the user can keep reading. Sidebar
        // and palette share the next-card plan and its guarded fallback.
        const sidebar = surface === "header" ? null : readSidebarControls();
        if (action === "make-captain" || action === "end-captain") {
          await setCaptain(threadRef, action === "make-captain");
          return;
        }
        if (action === "leave-captain") {
          const from = shown.thread.lineage.parentThreadId;
          if (from !== null && from === thread.lineage.parentThreadId)
            await moveToCaptain([threadRef], { from });
          return;
        }
        if (action.startsWith("captain:")) {
          const captain = captainOfMenu(action, readCaptainsFor([thread]));
          if (captain) await moveToCaptain([threadRef], { to: captain.id });
          return;
        }
        if (action.startsWith("group:")) {
          await readSidebarControls()?.membership?.run([shown.thread], action);
          return;
        }
        if (action.startsWith("snooze:")) {
          const preset = await resolveSnoozeChoice(action, snoozePresets);
          if (!preset || !available()) return;
          if (sidebar) return sidebar.snooze(threadRef, preset);
          const result = await actions.snoozeThread(threadRef, preset.snoozedUntil);
          if (result._tag === "Failure") {
            if (!isAtomCommandInterrupted(result))
              failureToast("Failed to snooze thread", squashAtomCommandFailure(result));
            return;
          }
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title: `Snoozed until ${snoozeWakeDescription(preset.snoozedUntil, new Date(), timestampFormat)}`,
              actionProps: {
                children: "Undo",
                onClick: () =>
                  void reportFailure("Failed to wake thread", actions.unsnoozeThread(threadRef)),
              },
            }),
          );
          return;
        }
        switch (action) {
          case "find":
            readHeaderControls(threadRef)?.find();
            return;
          case "project-settings":
            readSidebarControls()?.projectSettings(projectRef);
            return;
          case "link-pr":
            openLinkThreadPullRequest(threadRef);
            return;
          case "new-thread-on-branch": {
            if (!path || !thread.branch) return;
            // A draft follows the checkout's live ref. A historical branch
            // label is insufficient, even in a previously linked worktree.
            const href = router.state.location?.href;
            const checkout = await refreshStatus({
              environmentId: threadRef.environmentId,
              input: { cwd: path },
            });
            const latest = available();
            if (
              !latest ||
              href !== router.state.location?.href ||
              latest.path !== path ||
              latest.thread.projectId !== thread.projectId ||
              latest.thread.branch !== thread.branch ||
              latest.thread.worktreePath !== thread.worktreePath
            )
              return;
            if (checkout._tag === "Failure") {
              if (!isAtomCommandInterrupted(checkout)) {
                failureToast("Could not check branch", squashAtomCommandFailure(checkout));
              }
              return;
            }
            if (!checkout.value.isRepo || checkout.value.refName !== thread.branch) {
              const current = checkout.value.refName;
              toastManager.add(
                stackedThreadToast({
                  type: "warning",
                  title: current ? `Checkout is on ${current}` : "Branch unavailable",
                  description: `Switch to ${thread.branch} in this checkout before starting a thread on that branch.`,
                }),
              );
              return;
            }
            const result = await settlePromise(() =>
              handleNewThread(projectRef, {
                branch: thread.branch,
                worktreePath: thread.worktreePath,
                envMode: thread.worktreePath ? "worktree" : "local",
                startFromOrigin: false,
              }),
            );
            if (result._tag === "Failure") {
              failureToast("Could not create thread", squashAtomCommandFailure(result));
            }
            return;
          }
          case "settle":
            if (sidebar) return sidebar.settle(threadRef);
            return reportFailure("Failed to settle thread", actions.settleThread(threadRef));
          case "unsettle":
            return reportFailure("Failed to un-settle thread", actions.unsettleThread(threadRef));
          case "auto-settle:enabled":
          case "auto-settle:disabled":
            return reportFailure(
              "Failed to update auto-settle",
              actions.setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
            );
          case "unsnooze":
            return reportFailure("Failed to wake thread", actions.unsnoozeThread(threadRef));
          case "pin":
            return reportFailure("Failed to pin thread", actions.pinThread(threadRef));
          case "unpin":
            return reportFailure(
              "Failed to unpin thread",
              actions.confirmAndUnpinThread(threadRef),
            );
          case "rename":
            if (surface === "sidebar") renameRow?.(threadRef, thread.title);
            else readHeaderControls(threadRef)?.rename();
            return;
          case "regenerate-title":
            return reportFailure(
              "Failed to regenerate thread title",
              updateThreadMetadata({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId, regenerateTitle: true },
              }),
            );
          case "mark-read":
          case "mark-unread":
            toggleThreadRead(thread);
            return;
          case "copy-thread-id":
            return copyValue("Thread ID", threadRef.threadId);
          case "copy-path":
            return copyValue("Path", path);
          case "copy-branch":
            return copyValue("Branch", thread.branch);
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(`Archive thread "${thread.title}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value || !available()) return;
            }
            return reportFailure("Failed to archive thread", actions.archiveThread(threadRef));
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    `Delete thread "${thread.title}"?`,
                    "This permanently clears the thread’s history, side chats and subagents. Independent forks are kept.",
                  ].join("\n"),
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value || !available()) return;
            }
            const deleted = await actions.deleteThread(threadRef);
            // Cleanup of an orphaned worktree can fail after the delete itself
            // succeeded. deleteThread reports that failure separately.
            if (
              deleted._tag === "Failure" &&
              !isAtomCommandInterrupted(deleted) &&
              readThreadShell(threadRef) !== null
            ) {
              failureToast("Failed to delete thread", squashAtomCommandFailure(deleted));
            }
            return;
          }
        }
      };

      const show = async (position: { x: number; y: number }) => {
        const api = readLocalApi();
        if (!api) return;
        const clicked = await settlePromise(() => api.contextMenu.show(shown.items, position));
        if (clicked._tag === "Success" && clicked.value !== null) await run(clicked.value);
      };

      return { items: shown.items, run, show };
    },
    [
      actions,
      confirmThreadDelete,
      confirmThreadArchive,
      setCaptain,
      moveToCaptain,
      handleNewThread,
      refreshStatus,
      router,
      timestampFormat,
      updateThreadMetadata,
    ],
  );

  return { createThreadMenu, actions, updateThreadMetadata };
}
