import { useCallback } from "react";
import { captainMoveMenu, captainsFor } from "@t3tools/client-runtime/state/captain";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentCaptainsEnabled, readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";

type Move = { readonly to: ThreadId } | { readonly from: ThreadId };

export const readCaptains = () =>
  appAtomRegistry
    .get(environmentThreadShells.navigationThreadShellsAtom)
    .filter(
      (thread) =>
        thread.captain &&
        thread.settledOverride !== "settled" &&
        readEnvironmentCaptainsEnabled(thread.environmentId) &&
        readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));

export const readCaptainsFor = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  captainsFor(threads, readCaptains());

export const captainMenuItem = (captains: ReturnType<typeof captainsFor>) => {
  const menu = captainMoveMenu(captains);
  if (!menu) return null;
  return {
    id: menu.id,
    label: menu.title,
    icon: "ship-wheel",
    ...(menu.choices.length
      ? { children: menu.choices.map(({ id, title }) => ({ id, label: title })) }
      : {}),
  } as const;
};

export const threadRefsOf = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  threads.map((thread) => scopeThreadRef(thread.environmentId, thread.id));

// An older toast must not undo a subsequent move of the same worker.
const latestMove = new Map<string, symbol>();
export function useMoveToCaptain() {
  const assign = useAtomCommand(threadEnvironment.assignCaptain, { reportFailure: false });
  return useCallback(
    async (threads: ReadonlyArray<ScopedThreadRef>, move: Move) => {
      const batch = Symbol();
      const apply = async (ref: ScopedThreadRef, direction: Move) => {
        const result = await assign({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, move: direction },
        });
        if (result._tag !== "Failure") return true;
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title:
                "to" in direction
                  ? "Could not move thread to captain"
                  : "Could not remove thread from captain",
              description:
                error instanceof Error
                  ? error.message
                  : "Check that both threads are still available.",
            }),
          );
        }
        return false;
      };
      const successful: ScopedThreadRef[] = [];
      for (const ref of threads) {
        if ("to" in move && readThreadShell(ref)?.captain) continue;
        if (await apply(ref, move)) {
          latestMove.set(scopedThreadKey(ref), batch);
          successful.push(ref);
        }
      }
      if (!successful.length) return;
      const reverse = "to" in move ? { from: move.to } : { to: move.from };
      const current = () =>
        successful.filter((ref) => latestMove.get(scopedThreadKey(ref)) === batch);
      const count = successful.length;
      const noun = count === 1 ? "thread" : count + " threads";
      const id = toastManager.add({
        ...stackedThreadToast({
          type: "success",
          title:
            "to" in move ? "Moved " + noun + " to captain" : "Removed " + noun + " from captain",
          actionProps: {
            children: "Undo",
            onClick: () => {
              const undo = current();
              toastManager.close(id);
              for (const ref of undo) void apply(ref, reverse);
            },
          },
        }),
        onClose: () => {
          for (const ref of current()) latestMove.delete(scopedThreadKey(ref));
        },
      });
    },
    [assign],
  );
}
