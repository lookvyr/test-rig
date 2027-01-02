import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { canRemoveFromCaptain } from "@t3tools/client-runtime/state/captain";
import { textDirection } from "../../textDirection";
import { useComposerDraftStore } from "../../composerDraftStore";
import { threadContextRecord } from "../../lib/composerContextRecords";
import { useMoveToCaptain } from "../../hooks/useMoveToCaptain";
import { useEnvironmentScope } from "../../state/session";
import { runningCaptainAtom, environmentThreadShells } from "../../state/threads";
import { Button } from "../ui/button";

/** Composing here addresses the worker directly. The captain stays one click away. */
export function CaptainWorkerBar({
  threadRef,
  onOpenThread,
}: {
  threadRef: ScopedThreadRef;
  onOpenThread: (id: ThreadId) => void;
}) {
  const captain = useAtomValue(runningCaptainAtom(threadRef));
  const thread = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const move = useMoveToCaptain();
  if (!captain || !thread) return null;
  const askCaptain = () => {
    const captainRef = scopeThreadRef(captain.environmentId, captain.id);
    useComposerDraftStore
      .getState()
      .addThreadContext(captainRef, threadContextRecord(threadRef, thread.title));
    onOpenThread(captain.id);
  };
  return (
    <div className="flex items-center gap-3 border-b border-border/60 py-1.5 ps-4 pe-1.5 text-sm">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className="min-w-0 truncate font-medium text-foreground"
          dir={textDirection(captain.title)}
        >
          {captain.title}
        </span>
        <span className="shrink-0 text-muted-foreground @max-[560px]/composer-surface:hidden">
          Runs this thread
        </span>
      </div>
      <span className="flex shrink-0 items-center gap-1">
        {canOperate && canRemoveFromCaptain(thread.source, captain.id) && (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label="Remove from captain"
            onClick={() => void move([threadRef], { from: captain.id })}
          >
            Remove
          </Button>
        )}
        <Button size="xs" variant="ghost-muted" onClick={askCaptain}>
          Ask the captain
        </Button>
      </span>
    </div>
  );
}
