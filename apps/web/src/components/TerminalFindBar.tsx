import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { type RefObject, useEffect } from "react";
import { isTerminalFindShortcut } from "../keybindings";
import type { TerminalFindStatus } from "../terminal/ghostty/find";

interface TerminalFindBarProps extends TerminalFindStatus {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onFind: (query: string, direction?: -1 | 1) => void;
  onClose: () => void;
}

export function TerminalFindBar({
  inputRef,
  query,
  active,
  count,
  onFind,
  onClose,
}: TerminalFindBarProps) {
  useEffect(() => {
    inputRef.current?.focus();
  }, [inputRef]);
  const move = (direction: -1 | 1) => {
    onFind(query, direction);
    inputRef.current?.focus();
  };
  return (
    <div
      role="search"
      aria-label="Find in terminal"
      className="absolute top-1 right-2 z-30 flex h-[34px] w-[310px] max-w-[calc(100%-1rem)] items-center gap-0.5 rounded-md border border-border bg-popover px-1 pl-2.5 text-popover-foreground shadow-md"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (event.key === "Enter" && event.target === inputRef.current) {
          event.preventDefault();
          event.stopPropagation();
          move(event.shiftKey ? -1 : 1);
        } else if (isTerminalFindShortcut(event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          inputRef.current?.select();
        }
      }}
    >
      <input
        ref={inputRef}
        aria-label="Find in terminal"
        placeholder="Find in terminal…"
        value={query}
        maxLength={200}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent py-1 text-xs outline-none placeholder:text-muted-foreground"
        onChange={(event) => onFind(event.target.value)}
      />
      <span
        role="status"
        aria-live="polite"
        className="shrink-0 px-1.5 text-[11px] text-muted-foreground tabular-nums"
      >
        {query ? (count ? `${active + 1} of ${count}` : "No results") : ""}
      </span>
      <div className="mr-0.5 h-4 w-px shrink-0 bg-border" />
      {(
        [
          ["Previous match", "Shift+Enter", ChevronUpIcon, -1],
          ["Next match", "Enter", ChevronDownIcon, 1],
          ["Close find", "Escape", XIcon, 0],
        ] as const
      ).map(([label, shortcut, Icon, direction]) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          title={`${label} (${shortcut})`}
          disabled={direction !== 0 && count === 0}
          onClick={() => (direction === 0 ? onClose() : move(direction))}
          className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-accent disabled:opacity-35"
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
