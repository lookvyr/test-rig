import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type CaptainRequest,
  captainRequestText,
  isCaptainsOwn,
  pickCaptainRequest,
} from "@t3tools/client-runtime/state/captain";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { questionAnswerModel } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { use, useState, type ReactNode } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentScope } from "../../state/session";
import {
  captainRequestsAtom,
  shownCaptainRequestAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import ChatMarkdown from "../ChatMarkdown";
import { CircleHelpFilledIcon } from "../Icons";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { BackgroundThreadContext } from "./backgroundThread";
import { ChildApprovalBody } from "./ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { SecretRequestCard } from "./SecretRequestCard";
import {
  usePendingUserInput,
  clearPendingUserInputDrafts,
  usePendingQuestionIndex,
} from "./usePendingUserInput";

type QuestionRequest = Extract<CaptainRequest, { readonly kind: "question" }>;

/** Moves the keyboard to the card once the request just picked is drawn. */
export const focusCaptainRequest = (view: Document) =>
  void requestAnimationFrame(() =>
    view
      .querySelector<HTMLElement>(
        "[data-captain-requests] :is([aria-pressed], input, textarea, footer button)",
      )
      ?.focus(),
  );

/** A thread's question, answered from the captain's chat. Its draft is the one the thread itself has. */
function QuestionBody({
  request,
  staleNote,
}: {
  readonly request: QuestionRequest;
  readonly staleNote: ReactNode;
}) {
  const { thread, question: pending } = request;
  const { environmentId, id: threadId } = thread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const stale = pending.responseCapability === "not_resumable";
  const canRespond = canOperate && !stale;
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const threadRef = scopeThreadRef(environmentId, threadId);
  const draft = usePendingUserInput({
    threadRef,
    request: pending,
    onRespond: async (requestId, answers) => {
      if (responding || !canRespond) return;
      setResponding(true);
      setError(null);
      const selection = useComposerDraftStore.getState().getComposerDraft(threadRef);
      const pick =
        selection?.modelSelectionExplicit && selection.activeProvider
          ? selection.modelSelectionByProvider[selection.activeProvider]
          : undefined;
      const result = await respond({
        environmentId,
        input: {
          threadId,
          requestId,
          answers,
          ...questionAnswerModel(pending, thread.modelSelection, pick),
        },
      });
      setResponding(false);
      if (result._tag === "Success") clearPendingUserInputDrafts(threadRef, requestId);
      else if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        setError(cause instanceof Error ? cause.message : "Failed to submit user input.");
      }
    },
  });
  const progress = draft.activePendingProgress;
  const active = progress?.activeQuestion;
  return (
    <>
      <ComposerPendingUserInputPanel
        pendingUserInputs={[pending]}
        respondingRequestIds={responding ? [pending.requestId] : []}
        disabled={!canRespond}
        answers={draft.activePendingDraftAnswers}
        questionIndex={draft.activePendingQuestionIndex}
        onToggleOption={draft.onSelectActivePendingUserInputOption}
        onAdvance={draft.onAdvanceActivePendingUserInput}
        showHeader={false}
      />
      {active && progress && !stale ? (
        <form
          className="flex items-center gap-2 px-4 pt-1 pb-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (progress.canAdvance && canRespond && !responding)
              draft.onAdvanceActivePendingUserInput();
          }}
        >
          {active.allowCustomAnswer === false ? (
            <span className="flex-1" />
          ) : (
            <div className="flex-1">
              <Input
                size="sm"
                type={active.isSecret ? "password" : "text"}
                autoComplete={active.isSecret ? "off" : undefined}
                value={progress.customAnswer}
                disabled={responding || !canRespond}
                placeholder={
                  active.options.length > 0 ? "Or type another answer" : "Type your answer"
                }
                aria-label="Your own answer"
                onChange={(event) =>
                  draft.onChangeActivePendingUserInputCustomAnswer(active.id, event.target.value)
                }
              />
            </div>
          )}
          {active.multiSelect ||
          progress.customAnswer.trim() !== "" ||
          active.options.length === 0 ? (
            <Button
              type="submit"
              size="sm"
              disabled={!progress.canAdvance || responding || !canRespond}
            >
              {progress.isLastQuestion ? "Send answer" : "Next question"}
            </Button>
          ) : null}
        </form>
      ) : null}
      {stale ? <p className="px-4 pb-3 text-xs text-muted-foreground">{staleNote}</p> : null}
      {error === null ? null : (
        <p role="alert" className="px-4 pb-3 text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

/** Which question of the request this is, and the way out without an answer. */
function QuestionActions({ request }: { readonly request: QuestionRequest }) {
  const { thread, question: pending } = request;
  const { environmentId, id: threadId } = thread;
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, "question dismissal");
  const [dismissing, setDismissing] = useState(false);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const index = usePendingQuestionIndex(threadRef, pending.requestId);
  return (
    <>
      {pending.questions.length > 1 ? (
        <span className="px-1 text-muted-foreground tabular-nums">
          {index + 1}/{pending.questions.length}
        </span>
      ) : null}
      {pending.dismissible ? (
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={"Dismiss question without answering"}
          title={"Dismiss question without answering"}
          disabled={dismissing || !canRespond}
          onClick={async () => {
            setDismissing(true);
            const result = await dismiss({
              environmentId,
              input: { threadId, requestId: pending.requestId },
            });
            if (result._tag === "Success")
              clearPendingUserInputDrafts(threadRef, pending.requestId);
            setDismissing(false);
          }}
        >
          <XIcon />
        </Button>
      ) : null}
    </>
  );
}

function RequestBody(props: {
  readonly request: CaptainRequest;
  readonly onAskCaptain: (thread: ScopedThreadRef, title: string) => void;
}) {
  const { request } = props;
  const { thread } = request;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const staleNote = (
    <>
      Its session ended before you answered.{" "}
      <InlineButton onClick={() => props.onAskCaptain(threadRef, thread.title)}>
        Ask the captain to pick it up again
      </InlineButton>
    </>
  );
  switch (request.kind) {
    case "question":
      return <QuestionBody request={request} staleNote={staleNote} />;
    case "approval":
      return (
        <div className="px-4 pt-1 pb-3 text-xs">
          <ChildApprovalBody
            entry={{ thread: threadRef, approval: request.approval }}
            staleNote={staleNote}
          />
        </div>
      );
    case "secret":
      return (
        <div className="px-4 pb-3">
          <SecretRequestCard
            environmentId={thread.environmentId}
            item={request.item}
            visibility="local"
          />
        </div>
      );
    case "action":
      return (
        <ChatMarkdown
          text={captainRequestText(request)}
          cwd={thread.worktreePath ?? undefined}
          threadRef={threadRef}
          className="px-4 pt-1 pb-3 text-foreground/85"
        />
      );
  }
}

/**
 * Everything a captain's threads need from the user, one at a time above its composer, so nobody
 * has to open a thread to unblock it.
 */
export function CaptainRequests(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly onAskCaptain: (thread: ScopedThreadRef, title: string) => void;
  /** The captain's own question has the number keys. */
  readonly quietKeys: boolean;
}) {
  const requests = useAtomValue(captainRequestsAtom(props.threadRef));
  const { index, request, folded } = useAtomValue(shownCaptainRequestAtom(props.threadRef));
  if (request === undefined) return null;
  const pick = (next: number, fold = false) =>
    pickCaptainRequest(appAtomRegistry, props.threadRef, requests[next]!.key, fold);
  const own = isCaptainsOwn(request, props.threadRef);
  const title = own ? "Captain" : request.thread.title;
  return (
    <section
      data-captain-requests
      aria-label={`${title} needs you`}
      className="mx-auto mb-2 has-[+*_[data-prompt-stash-badge]]:mb-10 flex max-h-[min(24rem,44dvh)] w-full max-w-3xl flex-col overflow-y-auto rounded-xl border border-warning/40 bg-card"
    >
      <header className="flex min-h-9 items-center gap-1 ps-3.5 pe-2 py-1 text-xs">
        <CircleHelpFilledIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
        <span className="flex min-w-0 flex-1 px-0.5">
          {own ? (
            <span className="truncate font-medium text-foreground">{title}</span>
          ) : (
            <InlineButton
              onClick={() =>
                props.onOpenThread(scopeThreadRef(request.thread.environmentId, request.thread.id))
              }
            >
              <span className="truncate" dir={textDirection(title)}>
                {title}
              </span>
            </InlineButton>
          )}
        </span>
        {requests.length > 1 ? (
          <span className="flex shrink-0 items-center text-muted-foreground tabular-nums">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={"Previous request"}
              disabled={index === 0}
              onClick={() => pick(index - 1)}
            >
              <ChevronLeftIcon className="rtl:rotate-180" />
            </Button>
            {index + 1} of {requests.length}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={"Next request"}
              disabled={index === requests.length - 1}
              onClick={() => pick(index + 1)}
            >
              <ChevronRightIcon className="rtl:rotate-180" />
            </Button>
          </span>
        ) : null}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={folded ? "Show the request" : "Hide the request"}
          aria-expanded={!folded}
          onClick={() => pick(index, !folded)}
        >
          <ChevronDownIcon className={folded ? "rotate-180" : undefined} />
        </Button>
        {request.kind === "question" ? (
          <QuestionActions key={request.key} request={request} />
        ) : null}
      </header>
      {folded ? null : (
        <BackgroundThreadContext value={use(BackgroundThreadContext) || props.quietKeys}>
          <RequestBody key={request.key} request={request} onAskCaptain={props.onAskCaptain} />
        </BackgroundThreadContext>
      )}
    </section>
  );
}
