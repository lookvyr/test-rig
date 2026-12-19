import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  threadSearchMatchKey,
  threadSearchSubject,
  type EnvironmentThreadSearchMatch,
} from "@t3tools/client-runtime/state/thread-search";
import {
  foldSearchQuery,
  rankMessageMatches,
  rankSearchItems,
  scoreSidebarThreadSearch,
  type SearchMatchHint,
  type SearchRange,
} from "@t3tools/shared/paletteSearch";

export interface SidebarSearchResult {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly titleRanges: readonly SearchRange[];
  readonly hint: SearchMatchHint | undefined;
  readonly message: EnvironmentThreadSearchMatch | null;
}

// The sidebar is not virtualized. A common project name can match every thread on the machine.
const METADATA_LIMIT = 50;
const MESSAGE_LIMIT = 50;

/** Filter against the scoped live shells too: an older server can ignore the project filter. */
export function searchSidebarThreads(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly query: string;
  readonly now: number;
  readonly projectNames: ReadonlyMap<string, string>;
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly messages: readonly EnvironmentThreadSearchMatch[];
}): SidebarSearchResult[] {
  const query = foldSearchQuery(input.query);
  if (!query) return [];
  const candidates = input.threads.map((thread) => ({
    thread,
    key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    subject: threadSearchSubject(
      thread,
      input.projectNames.get(`${thread.environmentId}:${thread.projectId}`),
      input.environmentLabels.size > 1 ? input.environmentLabels.get(thread.environmentId) : null,
    ),
  }));
  const ranked = rankSearchItems(candidates, ({ subject }, options) =>
    scoreSidebarThreadSearch(query, subject, input.now, options),
  );
  const results: SidebarSearchResult[] = ranked.slice(0, METADATA_LIMIT).map(({ item, match }) => ({
    thread: item.thread,
    key: item.key,
    titleRanges: match.ranges,
    hint: match.explain?.(),
    message: null,
  }));
  if (input.messages.length === 0) return results;

  // Deduplicate only after capping metadata. A matching message beyond that cap still opens Find.
  const listed = new Set(results.map(({ thread }) => thread));
  const byMatchKey = new Map(
    candidates.map((item) => [
      threadSearchMatchKey({ environmentId: item.thread.environmentId, threadId: item.thread.id }),
      item,
    ]),
  );
  const messages = rankMessageMatches(
    input.messages,
    (message) => {
      const item = byMatchKey.get(threadSearchMatchKey(message));
      return item && item.thread.projectId === message.projectId && !listed.has(item.thread)
        ? item.subject
        : undefined;
    },
    query,
    input.now,
    { picks: false },
  );
  for (const message of messages.slice(0, MESSAGE_LIMIT)) {
    const item = byMatchKey.get(threadSearchMatchKey(message))!;
    results.push({ thread: item.thread, key: item.key, titleRanges: [], hint: undefined, message });
  }
  return results;
}

/** Follow the highlighted thread as another environment replies or a row is re-ranked. */
export function searchHighlightIndex(
  results: readonly Pick<SidebarSearchResult, "key">[],
  key: string | null,
) {
  return Math.max(
    0,
    results.findIndex((result) => result.key === key),
  );
}
