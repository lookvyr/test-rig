import {
  findSearchTokenRanges,
  splitSearchText,
  type SearchMatchHint,
  type SearchRange,
} from "@t3tools/shared/paletteSearch";

export function HighlightedSearchText(props: { text: string; ranges: readonly SearchRange[] }) {
  return splitSearchText(props.text, props.ranges).map((part) =>
    part.highlighted ? (
      <mark className="bg-transparent font-semibold text-foreground" key={part.start}>
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** Explain a metadata hit whose title contains no highlighted text. */
export function SearchMatchHintLine({ hint }: { hint: SearchMatchHint }) {
  return (
    <span className="truncate text-xs text-muted-foreground/85">
      <span className="text-muted-foreground/70">{hint.label}:</span>{" "}
      <HighlightedSearchText text={hint.text} ranges={hint.ranges} />
    </span>
  );
}

export function ThreadContentMatch(props: {
  match: {
    readonly source: "user" | "assistant";
    readonly snippet: string;
    readonly query: string;
  };
  multiline?: boolean;
}) {
  const { source, snippet, query } = props.match;
  const isUser = source === "user";
  return (
    <span
      className={
        props.multiline
          ? "line-clamp-2 break-words text-xs text-muted-foreground/85"
          : "truncate text-xs text-muted-foreground/85"
      }
    >
      <span
        className={
          isUser ? "text-blue-600 dark:text-blue-400" : "text-emerald-700 dark:text-emerald-400"
        }
      >
        {isUser ? "You:" : "Agent:"}
      </span>{" "}
      <HighlightedSearchText text={snippet} ranges={findSearchTokenRanges(snippet, query)} />
    </span>
  );
}
