import { useCallback } from "react";
import { groupThreadsForNewCaptain } from "@t3tools/client-runtime/state/captain";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { askAboutCaptainGroup } from "../components/CaptainGroupDialog";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { threadRefsOf, useMoveToCaptain } from "./useMoveToCaptain";

export function useSetThreadCaptain() {
  const setCaptain = useAtomCommand(threadEnvironment.setCaptain, { reportFailure: false });
  const moveToCaptain = useMoveToCaptain();
  return useCallback(
    async (ref: ScopedThreadRef, captain: boolean) => {
      const readGroup = () => {
        const thread = readThreadShell(ref);
        if (
          !captain ||
          !thread?.group ||
          !appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId)?.settings
            .threadGroupsEnabled
        )
          return null;
        return {
          group: thread.group,
          others: groupThreadsForNewCaptain(
            thread,
            appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom),
            new Date().toISOString(),
          ),
        };
      };
      const offer = readGroup();
      const answer = offer?.others.length
        ? await askAboutCaptainGroup(offer.group.name, offer.others.length)
        : "alone";
      if (answer === null) return false;
      const result = await setCaptain({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, captain },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: captain
                ? "Could not make this thread a captain"
                : "Could not end captain mode",
              description:
                error instanceof Error ? error.message : "Check that this thread is idle.",
            }),
          );
        }
        return false;
      }
      if (answer === "move" && offer) {
        const current = readGroup();
        if (current?.group.id === offer.group.id) {
          const offered = new Set(offer.others.map(({ id }) => id));
          await moveToCaptain(
            threadRefsOf(current.others.filter((other) => offered.has(other.id))),
            { to: ref.threadId },
          );
        }
      }
      return true;
    },
    [setCaptain, moveToCaptain],
  );
}
