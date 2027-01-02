import { selectCaptainConversation } from "@t3tools/client-runtime/state/captain";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { subscribeThreadFindQuery, takeThreadFindQuery } from "./threadFindActionBus";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import type {
  MessageId,
  ScopedThreadRef,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadSearchMessage,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { useEnvironmentThread } from "../../state/threads";
import { useThreadShell } from "../../state/entities";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  findMessageRanges,
  mergeThreadFindMessages,
  findTextOffsets,
  normalizeFindText,
  threadMessageFindText,
  type ThreadFindMatch,
} from "./ThreadFind.logic";
import { searchableTimelineMessageId, type MessagesTimelineRow } from "./MessagesTimeline.logic";

interface ThreadFindProps {
  skipCaptainWork?: boolean;
  request: number;
  markdownCwd: string | undefined;
  threadRef: ScopedThreadRef;
  viewport: HTMLDivElement | null;
  listRef: React.RefObject<LegendListRef | null>;
  rows: readonly MessagesTimelineRow[];
  onSelectMessage: (id: MessageId | null) => void;
  onManualNavigation: () => void;
  onClose: () => void;
  onSearchHistory: (thread: OrchestrationV2ThreadProjection | null) => void;
  /** Reports while the find bar is open, so the timeline can show what it searches. */
  onOpenChange?: (open: boolean) => void;
}

export function ThreadFind({
  skipCaptainWork = false,
  request,
  markdownCwd,
  threadRef,
  viewport,
  listRef,
  rows,
  onSelectMessage,
  onManualNavigation,
  onClose,
  onSearchHistory,
  onOpenChange,
}: ThreadFindProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);
  const [query, setQuery] = useState("");
  const [settledQuery, setSettledQuery] = useState("");
  const [matches, setMatches] = useState<readonly ThreadFindMatch[]>([]);
  const [index, setIndex] = useState(0);
  const [indexing, setIndexing] = useState(false);
  const [navigationRequest, setNavigationRequest] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const navigationRef = useRef(false);
  const [requestedMessageId, setRequestedMessageId] = useState<string | undefined>();
  const textCache = useRef(
    new Map<string, { source: string; cwd: string | undefined; text: string }>(),
  );
  // The optimistic first message mounts this even before thread creation.
  // A premature detail request would cache its 404 as a deleted conversation.
  const shell = useThreadShell(threadRef);
  const state = useEnvironmentThread(
    shell === null ? null : threadRef.environmentId,
    shell === null ? null : threadRef.threadId,
  );
  const normalizedQuery = normalizeFindText(query);
  const runSearch = useAtomQueryRunner(orchestrationEnvironment.threadSearchMessages, {
    reportFailure: false,
  });
  const [search, setSearch] = useState<{
    messages: readonly OrchestrationV2ThreadSearchMessage[];
    pending: boolean;
    error: boolean;
  }>({ messages: [], pending: false, error: false });
  useEffect(() => {
    let cancelled = false;
    if (!open || !settledQuery) {
      setSearch({ messages: [], pending: false, error: false });
      return;
    }
    setSearch({ messages: [], pending: true, error: false });
    async function load() {
      const messages: OrchestrationV2ThreadSearchMessage[] = [];
      let cursor: number | undefined;
      do {
        const result = await runSearch({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            query: settledQuery,
            ...(skipCaptainWork ? { skipCaptainWork } : {}),
            ...(cursor === undefined ? {} : { cursor }),
          },
        });
        if (cancelled) return;
        if (result._tag !== "Success") {
          setSearch({ messages: [], pending: false, error: true });
          return;
        }
        messages.push(...result.value.messages);
        cursor = result.value.nextCursor ?? undefined;
      } while (cursor !== undefined);
      if (!cancelled) setSearch({ messages, pending: false, error: false });
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, settledQuery, runSearch, threadRef, skipCaptainWork]);

  useEffect(() => {
    const takeQuery = () => {
      const find = takeThreadFindQuery(scopedThreadKey(threadRef));
      if (!find) return;
      if (
        typeof document !== "undefined" &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.hasAttribute("data-thread-search-target")
      ) {
        returnFocusRef.current = document.activeElement;
      }
      // A new request can arrive while this thread's Find bar is already open.
      inputRef.current?.focus();
      setRequestedMessageId(find.messageId);
      setIndex(0);
      navigationRef.current = true;
      setQuery(find.query);
      setSettledQuery(normalizeFindText(find.query));
      setOpen(true);
      setNavigationRequest((current) => current + 1);
    };
    takeQuery();
    return subscribeThreadFindQuery(takeQuery);
  }, [threadRef]);

  useEffect(() => {
    if (request === 0) return;
    if (
      document.activeElement instanceof HTMLElement &&
      !document.activeElement.closest('[role="search"][aria-label="Find in thread"]')
    ) {
      returnFocusRef.current = document.activeElement;
    }
    setOpen(true);
  }, [request]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open, request]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSettledQuery(normalizedQuery), 120);
    return () => window.clearTimeout(timer);
  }, [normalizedQuery]);

  const messages = useMemo(() => {
    if (!open) return [];
    const projection = Option.getOrNull(state.data);
    return mergeThreadFindMessages(
      search.messages,
      selectCaptainConversation(
        projection?.visibleTurnItems ?? [],
        skipCaptainWork ? projection?.thread.captain : null,
      ),
    );
  }, [open, search.messages, state.data, skipCaptainWork]);

  useEffect(() => {
    let cancelled = false;
    if (!open || !settledQuery || search.pending) {
      setMatches([]);
      setIndexing(false);
      return;
    }
    setIndexing(true);
    async function buildMatches() {
      const found: ThreadFindMatch[] = [];
      let yieldedAt = performance.now();
      for (const message of messages) {
        let cached = textCache.current.get(message.id);
        if (cached?.source !== message.text || cached?.cwd !== markdownCwd) {
          cached = {
            source: message.text,
            cwd: markdownCwd,
            text: threadMessageFindText(message, markdownCwd),
          };
          textCache.current.set(message.id, cached);
        }
        findTextOffsets(cached.text, settledQuery).forEach((_, occurrence) =>
          found.push({ messageId: message.id, occurrence }),
        );
        if (performance.now() - yieldedAt > 8) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          yieldedAt = performance.now();
        }
        if (cancelled) return;
      }
      setMatches(found);
      setIndex((current) => Math.min(current, Math.max(0, found.length - 1)));
      setIndexing(false);
    }
    void buildMatches();
    return () => {
      cancelled = true;
    };
  }, [messages, open, search.pending, settledQuery, markdownCwd]);

  const pending = normalizedQuery !== settledQuery || search.pending || indexing;
  // A second search can address another message with the same query while Find is open.
  // Follow that id through late history pages. Never jump to an unrelated first match.
  const activeIndex = requestedMessageId
    ? matches.findIndex((match) => match.messageId === requestedMessageId)
    : index;
  const active = open && !pending ? matches[activeIndex] : undefined;
  const activeMessageId = active?.messageId ?? null;
  const activeMessage = messages.find((message) => message.id === activeMessageId);
  useEffect(() => {
    onSelectMessage(activeMessageId);
  }, [activeMessageId, onSelectMessage]);

  const activeIsLive = activeMessage
    ? (Option.getOrNull(state.data)?.visibleTurnItems.some(
        (row) =>
          row.sourceThreadId === activeMessage.sourceThreadId &&
          row.sourceItemId === activeMessage.sourceItemId,
      ) ?? false)
    : false;
  const context = useEnvironmentQuery(
    activeMessage && !activeIsLive
      ? orchestrationEnvironment.threadSearchContext({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            sourceThreadId: activeMessage.sourceThreadId,
            sourceItemId: activeMessage.sourceItemId,
          },
        })
      : null,
  );
  useEffect(() => {
    if (!active || !navigationRef.current) return;
    if (activeIsLive) onSearchHistory(null);
    else if (context.data?.projection) onSearchHistory(context.data.projection);
  }, [active, activeIsLive, context.data, onSearchHistory, navigationRequest]);
  const navigationError = Boolean(
    context.error || (active && !activeIsLive && context.data && !context.data.projection),
  );

  const rowIndex = active
    ? rows.findIndex((row) => searchableTimelineMessageId(row) === active.messageId)
    : -1;
  useEffect(() => {
    if (!active || rowIndex < 0 || !navigationRef.current) return;
    onManualNavigation();
    void listRef.current?.scrollToIndex({ index: rowIndex, animated: false, viewPosition: 0.4 });
  }, [active, rowIndex, listRef, onManualNavigation, navigationRequest]);

  useEffect(() => {
    if (!viewport || !open || !settledQuery || pending || typeof Highlight === "undefined") return;
    let frame = 0;
    const update = () => {
      const allRanges: Range[] = [];
      let activeRange: Range | undefined;
      for (const element of viewport.querySelectorAll("[data-message-id]")) {
        if (
          element.getAttribute("data-message-id") === active?.messageId &&
          navigationRef.current
        ) {
          element
            .querySelectorAll<HTMLButtonElement>(
              '[data-markdown-details-open="false"] > [data-markdown-details-summary]',
            )
            .forEach((button) => button.click());
        }
        const bodies = [...element.querySelectorAll(".chat-markdown")];
        const ranges = bodies.flatMap((body) => findMessageRanges(body, settledQuery));
        allRanges.push(...ranges);
        if (element.getAttribute("data-message-id") === active?.messageId)
          activeRange = ranges[active.occurrence];
      }
      CSS.highlights.set("thread-find", new Highlight(...allRanges));
      CSS.highlights.set(
        "thread-find-current",
        new Highlight(...(activeRange ? [activeRange] : [])),
      );
      if (activeRange && navigationRef.current) {
        const scroll = listRef.current?.getScrollableNode();
        if (scroll instanceof HTMLElement) {
          const bounds = scroll.getBoundingClientRect();
          const hit = activeRange.getBoundingClientRect();
          if (hit.height > 0) {
            scroll.scrollTop += hit.top - bounds.top - Math.max(64, bounds.height * 0.4);
            navigationRef.current = false;
          }
        }
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(viewport, { childList: true, subtree: true, characterData: true });
    schedule();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      CSS.highlights.delete("thread-find");
      CSS.highlights.delete("thread-find-current");
    };
  }, [viewport, open, settledQuery, pending, active, listRef, navigationRequest]);

  const close = useCallback(() => {
    setRequestedMessageId(undefined);
    setOpen(false);
    onSelectMessage(null);
    navigationRef.current = false;
    if (returnFocusRef.current?.isConnected && returnFocusRef.current !== document.body)
      returnFocusRef.current.focus({ preventScroll: true });
    else onClose();
  }, [onClose, onSelectMessage]);

  function move(delta: number) {
    if (!matches.length || pending) return;
    setRequestedMessageId(undefined);
    navigationRef.current = true;
    setNavigationRequest((request) => request + 1);
    const from = activeIndex < 0 && delta < 0 ? 0 : activeIndex;
    setIndex((from + delta + matches.length) % matches.length);
  }

  if (!open) return null;
  const loadingMatch = Boolean(active && rowIndex < 0 && !navigationError);
  const label = search.error
    ? "Search failed"
    : pending
      ? "Searching…"
      : navigationError || activeIndex === -1
        ? "Match unavailable"
        : loadingMatch
          ? "Loading…"
          : normalizedQuery
            ? matches.length
              ? `${activeIndex + 1} of ${matches.length}`
              : "No results"
            : "";
  return (
    <div
      role="search"
      aria-label="Find in thread"
      data-thread-find-bar
      data-thread-search-target={scopedThreadKey(threadRef)}
      className="absolute top-2 right-3 z-50 flex h-[34px] w-[310px] max-w-[calc(100%-1.5rem)] items-center gap-0.5 rounded-md border border-border bg-popover px-1 pl-2.5 text-popover-foreground shadow-md"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        if (
          event.key === "Enter" &&
          event.target === inputRef.current &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          move(event.shiftKey ? -1 : 1);
        }
      }}
    >
      <input
        ref={inputRef}
        aria-label="Find in thread"
        placeholder="Find in thread…"
        value={query}
        maxLength={200}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent py-1 text-xs outline-none placeholder:text-muted-foreground"
        onChange={(event) => {
          setRequestedMessageId(undefined);
          setQuery(event.target.value);
          setIndex(0);
          navigationRef.current = true;
          setNavigationRequest((request) => request + 1);
        }}
      />
      <span
        role="status"
        aria-live="polite"
        className="shrink-0 px-1.5 text-[11px] text-muted-foreground tabular-nums"
      >
        {label}
      </span>
      <div className="mr-0.5 h-4 w-px shrink-0 bg-border" />
      {(
        [
          {
            label: "Previous match",
            tip: "Previous match (Shift+Enter)",
            Icon: ChevronUpIcon,
            run: () => move(-1),
            disabled: pending || !matches.length,
          },
          {
            label: "Next match",
            tip: "Next match (Enter)",
            Icon: ChevronDownIcon,
            run: () => move(1),
            disabled: pending || !matches.length,
          },
          { label: "Close find", tip: "Close (Escape)", Icon: XIcon, run: close, disabled: false },
        ] as const
      ).map(({ label: action, tip, Icon, run, disabled }) => (
        <Tooltip key={action}>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={action}
                disabled={disabled}
                onClick={run}
                className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-accent disabled:opacity-35"
              />
            }
          >
            <Icon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup>{tip}</TooltipPopup>
        </Tooltip>
      ))}
    </div>
  );
}
