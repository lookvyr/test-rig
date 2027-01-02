import { useAtomValue } from "@effect/atom-react";
import {
  captainCounts,
  captainStatus,
  captainStatusText,
  type CaptainStatus,
  selectCaptainConversation,
} from "@t3tools/client-runtime/state/captain";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import {
  announcedRun,
  nextThreadAnnouncement,
  type ThreadActivitySnapshot,
  type ThreadAnnouncementMemory,
} from "@t3tools/client-runtime/state/thread-activity-announcement";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { EyeIcon, EyeOffIcon, SquareIcon, CircleDashedIcon, CircleHelpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { useCaptainActivityStore } from "../../captainActivityStore";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { Button, InlineButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface CaptainControlsProps {
  threadRef: ScopedThreadRef;
  working: boolean;
  onStop: () => Promise<void>;
}

/** Team controls share the header of the captain’s thread list. */
export function CaptainControls({ threadRef, working, onStop }: CaptainControlsProps) {
  const [stopping, setStopping] = useState(false);
  const captain = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const workers = useAtomValue(environmentThreadShells.captainWorkersAtom(threadRef));
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const key = scopedThreadKey(threadRef);
  const shown = useCaptainActivityStore((state) => state.shown.has(key));
  const activity = shown ? "Hide captain activity" : "Show captain activity";
  const stop =
    working ||
    !!captain?.runningSubagentCount ||
    workers.some(
      (worker) =>
        worker.source.activityRunStatus != null || worker.pendingBackgroundTasks.length > 0,
    );
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              onClick={() => useCaptainActivityStore.getState().setShown(key, !shown)}
              aria-label={activity}
              aria-pressed={shown}
            >
              {shown ? <EyeOffIcon /> : <EyeIcon />}
            </Button>
          }
        />
        <TooltipPopup>{activity}</TooltipPopup>
      </Tooltip>
      {canOperate && stop && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Stop all threads"
                disabled={stopping}
                onClick={async () => {
                  setStopping(true);
                  try {
                    await onStop();
                  } finally {
                    setStopping(false);
                  }
                }}
              >
                {stopping ? <Spinner /> : <SquareIcon className="fill-current" />}
              </Button>
            }
          />
          <TooltipPopup>Stop the captain and all its threads</TooltipPopup>
        </Tooltip>
      )}
    </>
  );
}

/** The timeline hides the captain’s work, so this region follows the actual turn. */
function CaptainTurnAnnouncer({
  status,
  requestId,
  runId,
  runStatus,
  step,
}: ThreadActivitySnapshot & { step: string | null }) {
  const level = useClientSettings((settings) => settings.screenReaderAnnouncements);
  const region = useRef<HTMLSpanElement>(null);
  const memory = useRef<ThreadAnnouncementMemory | null>(null);
  const previous = useRef({ level, step });
  const clearTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(clearTimer.current), []);

  useEffect(() => {
    const node = region.current;
    if (!node) return;
    const next = nextThreadAnnouncement(memory.current, { status, requestId, runId, runStatus });
    memory.current = next.memory;
    const newStep =
      status === "working" &&
      level === "everything" &&
      previous.current.level === level &&
      previous.current.step !== step;
    previous.current = { level, step };
    const text = next.announcement ?? (newStep ? step : null);
    if (!text) return;
    // Repeated requests need a text change. Clear old speech before focus can read it again.
    node.textContent = node.textContent === text ? text + "\u00a0" : text;
    clearTimeout(clearTimer.current);
    clearTimer.current = setTimeout(() => {
      node.textContent = "";
    }, 7_000);
  }, [status, requestId, runId, runStatus, level, step]);

  return <span className="sr-only" ref={region} aria-live="polite" aria-atomic="true" />;
}

export function CaptainStatusLine({
  run,
  projection,
  sending,
  threadRef,
  working,
}: Pick<CaptainControlsProps, "threadRef" | "working"> & {
  run: Pick<ThreadRunSummary, "runId" | "status" | "startedAt"> | null;
  projection: OrchestrationV2ThreadProjection;
  sending: boolean;
}) {
  const captain = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const requests = useAtomValue(environmentThreadShells.childThreadInputsAtom(threadRef));
  const key = scopedThreadKey(threadRef);
  const rows = projection.visibleTurnItems;
  const status = captainStatus({
    rows,
    shown: selectCaptainConversation(rows, projection.thread.captain),
    sending,
    working,
    counts: captainCounts(
      captain ?? { id: threadRef.threadId, hasPendingUserInput: false },
      requests,
    ),
  });
  const active = announcedRun(run, projection.runs);
  const request = working ? captain?.source.pendingRuntimeRequest : null;
  const turnStatus =
    request?.kind === "user_input"
      ? "input"
      : request && captain?.hasPendingApprovals
        ? "approval"
        : working
          ? "working"
          : "idle";
  return (
    <>
      <CaptainTurnAnnouncer
        key={key}
        status={turnStatus}
        requestId={request?.id ?? null}
        runId={active?.runId ?? null}
        runStatus={active?.status ?? null}
        step={status?.kind === "working" ? status.step : null}
      />
      {status && (
        <Status
          status={status}
          onShowActivity={() => useCaptainActivityStore.getState().setShown(key, true)}
        />
      )}
    </>
  );
}

/** The last line of a captain's chat while anything is still going on, or went wrong. */
function Status(props: { readonly status: CaptainStatus; readonly onShowActivity: () => void }) {
  const { status } = props;
  return (
    <div
      data-captain-status={status.kind}
      className="mx-auto flex h-10 w-full max-w-3xl items-start px-1 pt-1 text-xs text-muted-foreground"
    >
      {status.kind === "working" ? (
        <span className="relative flex h-4 items-center gap-2">
          <span ref={observeVisibleAnimation} aria-hidden className="flex gap-1.5">
            {[0, 1, 2].map((dot) => (
              <span
                key={dot}
                // A captain can work for hours: few repaints, and none while nobody looks.
                className="size-1.5 rounded-full bg-muted-foreground/60 [animation-play-state:var(--visible-animation-state,paused)]! [animation-timing-function:steps(6)]! motion-safe:animate-pulse"
                style={{ animationDelay: `${dot * 160}ms` }}
              />
            ))}
          </span>
          {status.label ?? <span className="sr-only">{captainStatusText(status)}</span>}
        </span>
      ) : status.kind === "unanswered" ? (
        <span className="flex items-center gap-1.5">
          {captainStatusText(status)}
          <InlineButton onClick={props.onShowActivity}>Show its activity</InlineButton>
        </span>
      ) : null}
      {/* ThreadActivityAnnouncer speaks the turn. This region stays mounted so that its text is a
          change to it, which screen readers announce more reliably than a new region. */}
      <span
        role="status"
        className={
          status.kind === "threads" ? "flex h-4 items-center gap-1.5 tabular-nums" : undefined
        }
      >
        {status.kind === "threads" ? (
          <>
            {status.needsYou ? (
              <CircleHelpIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
            ) : (
              <CircleDashedIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />
            )}
            {status.label}
          </>
        ) : null}
      </span>
    </div>
  );
}
