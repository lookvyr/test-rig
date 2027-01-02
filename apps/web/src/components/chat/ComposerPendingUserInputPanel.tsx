import { BackgroundThreadContext } from "./backgroundThread";
import { type RuntimeRequestId } from "@t3tools/contracts";
import { memo, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { type PendingUserInput } from "../../session-logic";
import {
  derivePendingUserInputProgress,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { cn } from "~/lib/utils";

interface PendingUserInputPanelProps {
  pendingUserInputs: PendingUserInput[];
  respondingRequestIds: RuntimeRequestId[];
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  onToggleOption: (questionId: string, optionValue: string) => void;
  onAdvance: () => void;
  showHeader?: boolean;
  disabled?: boolean;
  autoAdvance?: boolean;
  globalShortcuts?: boolean;
}

export const ComposerPendingUserInputPanel = memo(function ComposerPendingUserInputPanel({
  pendingUserInputs,
  respondingRequestIds,
  answers,
  questionIndex,
  onToggleOption,
  onAdvance,
  showHeader = true,
  disabled = false,
  autoAdvance = true,
  globalShortcuts = true,
}: PendingUserInputPanelProps) {
  if (pendingUserInputs.length === 0) return null;
  const activePrompt = pendingUserInputs[0];
  if (!activePrompt) return null;

  return (
    <ComposerPendingUserInputCard
      key={activePrompt.requestId}
      prompt={activePrompt}
      isResponding={respondingRequestIds.includes(activePrompt.requestId)}
      answers={answers}
      questionIndex={questionIndex}
      onToggleOption={onToggleOption}
      onAdvance={onAdvance}
      autoAdvance={autoAdvance}
      showHeader={showHeader}
      disabled={disabled}
      globalShortcuts={globalShortcuts}
    />
  );
});

const ComposerPendingUserInputCard = memo(function ComposerPendingUserInputCard({
  prompt,
  isResponding,
  answers,
  questionIndex,
  onToggleOption,
  onAdvance,
  autoAdvance,
  showHeader,
  disabled,
  globalShortcuts,
}: {
  prompt: PendingUserInput;
  isResponding: boolean;
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  onToggleOption: (questionId: string, optionValue: string) => void;
  onAdvance: () => void;
  showHeader: boolean;
  disabled: boolean;
  autoAdvance: boolean;
  globalShortcuts: boolean;
}) {
  const background = useContext(BackgroundThreadContext);
  const panelRef = useRef<HTMLDivElement>(null);
  const canRespond = prompt.responseCapability !== "not_resumable";
  const responseDisabled = disabled || isResponding || !canRespond;
  const progress = derivePendingUserInputProgress(prompt.questions, answers, questionIndex);
  const activeQuestion = progress.activeQuestion;
  const [collapsedQuestionId, setCollapsedQuestionId] = useState<string | null>(null);
  const isCollapsed = collapsedQuestionId !== null && collapsedQuestionId === activeQuestion?.id;
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const onAdvanceRef = useRef(onAdvance);
  const [optimisticSingleSelect, setOptimisticSingleSelect] = useState<{
    questionId: string;
    optionValue: string;
  } | null>(null);

  useEffect(() => {
    onAdvanceRef.current = onAdvance;
  }, [onAdvance]);

  useEffect(() => {
    if (!activeQuestion || activeQuestion.multiSelect || !optimisticSingleSelect) {
      return;
    }
    if (optimisticSingleSelect.questionId !== activeQuestion.id) {
      setOptimisticSingleSelect(null);
      return;
    }
    if (
      progress.customAnswer.trim().length === 0 &&
      progress.selectedOptionValues.includes(optimisticSingleSelect.optionValue)
    ) {
      setOptimisticSingleSelect(null);
    }
  }, [
    activeQuestion,
    optimisticSingleSelect,
    progress.customAnswer,
    progress.selectedOptionValues,
  ]);

  useEffect(() => {
    if ((responseDisabled || isCollapsed) && autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, [responseDisabled, isCollapsed]);

  // A manual advance must not leave a timer that advances the next question.
  const activeQuestionId = activeQuestion?.id;
  useEffect(() => {
    if (activeQuestionId === undefined) return;
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
        autoAdvanceTimerRef.current = null;
      }
    };
  }, [activeQuestionId]);

  const handleOptionSelection = useEffectEvent((questionId: string, optionValue: string) => {
    if (responseDisabled || isCollapsed) return;
    if (activeQuestion?.multiSelect || !autoAdvance) {
      onToggleOption(questionId, optionValue);
      return;
    }
    setOptimisticSingleSelect({ questionId, optionValue });
    onToggleOption(questionId, optionValue);
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
    }
    autoAdvanceTimerRef.current = window.setTimeout(() => {
      autoAdvanceTimerRef.current = null;
      onAdvanceRef.current();
    }, 200);
  });

  // Keyboard shortcut: number keys 1-9 select corresponding options when focus is
  // outside editable fields. Multi-select prompts toggle options in place; single-
  // select prompts keep the existing auto-advance behavior.
  useEffect(() => {
    if (background || !activeQuestion || responseDisabled || isCollapsed || !globalShortcuts)
      return;
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const pane = target instanceof Element ? target.closest("[data-side-chat]") : null;
      if (
        event.defaultPrevented ||
        (panelRef.current?.closest("[data-side-chat]") ?? null) !== pane
      )
        return;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        return;
      }
      if (
        target instanceof HTMLElement &&
        target.closest('[contenteditable]:not([contenteditable="false"])')
      ) {
        return;
      }
      const digit = Number.parseInt(event.key, 10);
      if (Number.isNaN(digit) || digit < 1 || digit > 9) return;
      const optionIndex = digit - 1;
      if (optionIndex >= activeQuestion.options.length) return;
      const option = activeQuestion.options[optionIndex];
      if (!option) return;
      event.preventDefault();
      handleOptionSelection(activeQuestion.id, option.value ?? option.label);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [background, activeQuestion, responseDisabled, isCollapsed, globalShortcuts]);

  if (!activeQuestion) {
    return null;
  }

  const customAnswerActive = progress.customAnswer.trim().length > 0;

  return (
    <div ref={panelRef} className={showHeader ? "px-4 py-3 sm:px-5" : "px-4 pb-1"}>
      <Collapsible
        open={!isCollapsed}
        onOpenChange={(open) => setCollapsedQuestionId(open ? null : activeQuestion.id)}
      >
        {showHeader ? (
          <CollapsibleTrigger
            title={
              isCollapsed
                ? "Show the question and its options"
                : "Hide the question and its options"
            }
            data-pending-user-input-toggle={isCollapsed ? "collapsed" : "expanded"}
            className="flex w-full items-center gap-3 text-left"
          >
            <span className="text-secondary-label text-[11px] font-semibold tracking-widest uppercase">
              {activeQuestion.header}
            </span>
            {prompt.questions.length > 1 ? (
              <span className="flex h-5 items-center rounded-md bg-muted/60 px-1.5 text-secondary-label text-[10px] font-medium tabular-nums">
                {questionIndex + 1}/{prompt.questions.length}
              </span>
            ) : null}
            {isCollapsed ? (
              <span className="min-w-0 flex-1 truncate text-xs text-secondary-label">
                {activeQuestion.question}
              </span>
            ) : null}
            <ChevronDownIcon
              className={cn("ml-auto size-3.5 shrink-0", !isCollapsed && "rotate-180")}
            />
          </CollapsibleTrigger>
        ) : null}
        {showHeader && !canRespond ? (
          <p role="status" className="mt-2 text-xs text-secondary-label">
            Provider process is gone — interrupt or restart the run to respond.
          </p>
        ) : null}
        <CollapsiblePanel animate={false}>
          <div ref={panelRef} className={showHeader ? "mt-2 max-h-72 overflow-y-auto" : "pb-1"}>
            <p className="text-sm text-foreground/90">{activeQuestion.question}</p>
            {activeQuestion.multiSelect ? (
              <p className="mt-1 text-secondary-label text-xs">
                {(activeQuestion.minSelections ?? 1) > 1
                  ? `Select at least ${activeQuestion.minSelections} options.`
                  : "Select one or more options."}
              </p>
            ) : null}
            <div className="mt-3 space-y-1.5">
              {activeQuestion.options.map((option, index) => {
                const isOptimisticallySelected =
                  optimisticSingleSelect?.questionId === activeQuestion.id &&
                  optimisticSingleSelect.optionValue === (option.value ?? option.label);
                const isSelected =
                  isOptimisticallySelected ||
                  (!customAnswerActive &&
                    progress.selectedOptionValues.includes(option.value ?? option.label));
                const shortcutKey = globalShortcuts && index < 9 ? index + 1 : null;
                const className = cn(
                  "group flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left outline-none transition-all duration-150 focus-visible:border-primary/40 focus-visible:ring-1 focus-visible:ring-primary/25",
                  isSelected
                    ? "border-primary/30 bg-primary/8 text-foreground"
                    : "border-transparent bg-muted/22 text-foreground/85 hover:border-border/45 hover:bg-muted/34",
                  responseDisabled && "opacity-50 cursor-not-allowed",
                  !responseDisabled && "cursor-pointer",
                );
                const content = (
                  <>
                    <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <span className="text-sm font-medium">{option.label}</span>
                      {option.description && option.description !== option.label ? (
                        <span className="text-secondary-label text-xs">{option.description}</span>
                      ) : null}
                      {option.preview ? (
                        <span className="max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">
                          {option.preview}
                        </span>
                      ) : null}
                    </div>
                    {isSelected ? (
                      <CheckIcon className="size-3.5 shrink-0 text-primary" />
                    ) : shortcutKey !== null ? (
                      <kbd
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center rounded border border-border/50 text-[11px] font-medium tabular-nums transition-colors duration-150",
                          "bg-background/35 text-secondary-label group-hover:border-border/70 group-hover:text-foreground",
                        )}
                      >
                        {shortcutKey}
                      </kbd>
                    ) : null}
                  </>
                );
                return (
                  <button
                    key={`${activeQuestion.id}:${option.value ?? option.label}`}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={responseDisabled}
                    onClick={() => {
                      handleOptionSelection(activeQuestion.id, option.value ?? option.label);
                    }}
                    className={className}
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
});
