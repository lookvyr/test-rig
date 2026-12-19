import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";
import {
  requestTerminalClose,
  type TerminalClosePrompt,
  type TerminalCloseSource,
  type TerminalCloseTargets,
} from "../lib/terminalClose";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { getClientSettings } from "./useSettings";

export type CloseTerminals = (
  threadRef: ScopedThreadRef,
  targets: TerminalCloseTargets,
  source?: TerminalCloseSource,
) => Promise<boolean>;

/** A single close path for drawer tabs, individual panes, right-panel bulk
 * actions and shortcuts. Keep the UI attached until the server acknowledges. */
export function useTerminalClose() {
  const closeSelected = useAtomCommand(terminalEnvironment.closeSelected, { reportFailure: false });
  const closing = useRef(false);
  const [prompt, setPrompt] = useState<{
    reason: TerminalClosePrompt["reason"];
    count: number;
  } | null>(null);
  const reply = useRef<((confirmed: boolean) => void) | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reply.current?.(false);
    };
  }, []);

  const closeTerminals: CloseTerminals = useCallback(
    async (threadRef, targets, source = "user") => {
      if (source === "user" && closing.current) return false;
      const terminalIds = typeof targets === "string" ? [targets] : [...new Set(targets)];
      if (!terminalIds.length) return false;
      if (source === "user") closing.current = true;
      try {
        const closed = await requestTerminalClose({
          threadId: threadRef.threadId,
          terminalIds,
          source,
          confirmBusy: getClientSettings().confirmTerminalClose,
          close: async (input) => {
            const result = await closeSelected({ environmentId: threadRef.environmentId, input });
            if (result._tag === "Success") return result.value;
            if (isAtomCommandInterrupted(result)) return null;
            throw squashAtomCommandFailure(result);
          },
          confirm: ({ reason }) =>
            new Promise<boolean>((resolve) => {
              if (!mounted.current) return resolve(false);
              reply.current = resolve;
              setPrompt({ reason, count: terminalIds.length });
            }),
        });
        if (!closed) return false;
        const panel = useRightPanelStore.getState();
        const { surfaces } = selectThreadRightPanelState(panel.byThreadKey, threadRef);
        for (const id of terminalIds) {
          useTerminalUiStateStore.getState().closeTerminal(threadRef, id);
          for (const surface of surfaces) {
            if (surface.kind === "terminal" && surface.terminalIds.includes(id)) {
              panel.closeTerminal(threadRef, surface.id, id);
            }
          }
        }
        return true;
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Could not close terminal",
          description: error instanceof Error ? error.message : String(error),
        });
        return false;
      } finally {
        if (source === "user") closing.current = false;
      }
    },
    [closeSelected],
  );

  const respond = (confirmed: boolean) => {
    reply.current?.(confirmed);
    reply.current = null;
    setPrompt(null);
  };
  const count = prompt?.count ?? 1;
  const label = count === 1 ? "Close terminal" : `Close ${count} panes`;
  const terminalCloseDialog = prompt && (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) respond(false);
      }}
    >
      <AlertDialogPopup data-terminal-close-dialog>
        <AlertDialogHeader>
          <AlertDialogTitle>{label}?</AlertDialogTitle>
          <AlertDialogDescription>
            {prompt.reason === "busy"
              ? "A command is still running."
              : "Test Rig couldn’t check whether a command is running."}{" "}
            Closing stops running processes and clears{" "}
            {count === 1 ? "this terminal’s history" : "the history of all selected panes"}. Hide
            the panel to keep working in the background.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button variant="destructive" onClick={() => respond(true)}>
            {label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
  return { closeTerminals, terminalCloseDialog };
}
