import {
  threadPullRequestsOf,
  threadPullRequestAutoLinkEnabled,
} from "@t3tools/shared/threadPullRequests";
import { siblingPullRequestUrl, parseChangeRequestUrl } from "@t3tools/shared/changeRequestUrl";
import {
  CommandId,
  isOrchestrationV2WorkActive,
  type OrchestrationV2TurnItem,
  type PullRequestSummary,
  type ThreadId,
  type ThreadPullRequestKey,
  type ThreadPullRequestLink,
  type ThreadPullRequestSnapshot,
  type ThreadPullRequestStack,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  threadPullRequestKeyOf,
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { isChangeRequestCloseCommand } from "../sourceControl/sourceControlDefinitions.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { isTerminalRunStatus } from "./ThreadManagementService.ts";
import { pullRequestRateLimitFailure } from "./pullRequestRateLimit.ts";
import { pullRequestWatchChecksRunning } from "./pullRequestWatch.ts";

const SLOW_SYNC_INTERVAL_MS = 15 * 60 * 1_000;
// Where a shell starts a command, past `NAME=value` and wrappers like `timeout 60` or `env -u NAME`.
// A create command anywhere else, as in `echo "gh pr create"`, is text, not a command that runs.
const COMMAND_START =
  "(?:^|[;&|({`\\n]|\\b(?:do|then|else)\\s)\\s*(?:(?:\\w+=\\S*|env(?:[ \\t]+(?:-u[ \\t]*|--unset(?:=|[ \\t]+))[^\\s\\\\=;&|(){}`'\"<>]+)*|time|nohup|timeout\\s+\\S+)\\s+)*";
const CREATE_COMMANDS = [{ kind: "github", command: /\bgh\s+pr\s+(?:create|new)\b/u }].map(
  ({ kind, command }) => ({
    kind,
    command,
    run: new RegExp(`${COMMAND_START}${command.source}(?=$|[\\s;&|)])`, "gu"),
  }),
);
const createCommandCount = (code: string) =>
  CREATE_COMMANDS.reduce((count, { run }) => count + [...code.matchAll(run)].length, 0);

// A push, directly or through a stack tool, that can start checks on a linked pull request.
const PUSH_COMMAND = new RegExp(
  `${COMMAND_START}(?:git(?:\\s+-[cC]\\s+\\S+)*\\s+push|gh\\s+stack\\s+(?:push|submit)|jj\\s+git\\s+push)(?=$|[\\s;&|)])`,
  "u",
);

// Codex runs each command as `/bin/zsh -lc <script>`, quoting the script in pieces such as
// `"a "'`b`'" c"`.
const SHELL_WRAPPER = /^\s*(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+(?=["'])([\s\S]*)$/u;
const SHELL_WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|(\S)/gu;
const HEREDOC_OPENER = /<<-?[ \t]*(['"]?)(\w+)\1/uy;
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/u;
const COMMAND_SEPARATORS = new RegExp(COMMAND_SEPARATOR, "gu");
// Commands that print other change requests' URLs, so output beside them proves nothing.
const LISTS_CHANGE_REQUESTS =
  /\b(?:gh\s+(?:pr\s+(?:list|status)|search\s+prs|api)|glab\s+(?:mr\s+list|api))\b/u;
const URL_LINE = /^[ \t]*(https?:\/\/\S+)[ \t]*$/gmu;

/** The script a shell input runs, unwrapped from Codex's `sh -lc`. */
function shellScript(input: string): string {
  const [, wrapped] = SHELL_WRAPPER.exec(input) ?? [];
  return wrapped === undefined
    ? input
    : Array.from(
        wrapped.matchAll(SHELL_WORD_PIECE),
        ([, double, single, escaped, bare]) =>
          double?.replace(/\\(["\\$`])/gu, "$1") ?? single ?? escaped ?? bare,
      ).join("");
}

function heredocOpener(script: string, at: number) {
  HEREDOC_OPENER.lastIndex = at;
  const [, , tag] = HEREDOC_OPENER.exec(script) ?? [];
  return tag === undefined ? undefined : { end: HEREDOC_OPENER.lastIndex, tag };
}

/** Where a heredoc body starting after the newline at `lineStart` ends, or at EOF. */
function heredocBodyEnd(script: string, lineStart: number, tag: string): number {
  while (lineStart !== -1) {
    const lineEnd = script.indexOf("\n", lineStart + 1);
    const end = lineEnd === -1 ? script.length : lineEnd;
    if (script.slice(lineStart + 1, end).trim() === tag) return end;
    lineStart = lineEnd;
  }
  return script.length;
}

/** Where a heredoc opened at `at` ends: after its terminator line, or at the end of the script. */
function heredocEnd(script: string, at: number): number | undefined {
  const heredoc = heredocOpener(script, at);
  if (heredoc === undefined) return undefined;
  const lineStart = script.indexOf("\n", heredoc.end);
  return lineStart === -1 ? undefined : heredocBodyEnd(script, lineStart, heredoc.tag);
}

/** Where a double-quoted string opened at `at` ends. A heredoc that `$(` opens inside it is read first. */
function doubleQuoteEnd(script: string, at: number): number {
  let index = at + 1;
  while (index < script.length) {
    const char = script[index];
    if (char === '"') return index + 1;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (script.startsWith("$(", index)) {
      let opener = index + 2;
      while (opener < script.length && !'"()'.includes(script[opener] ?? "")) {
        if (script.startsWith("<<", opener)) break;
        opener++;
      }
      const end = heredocEnd(script, opener);
      index = end ?? index + 2;
      continue;
    }
    index++;
  }
  return script.length;
}

type CarriedText = {
  readonly start: number;
  readonly end: number;
  readonly kind: "escape" | "text" | "heredoc";
  readonly opener?: number;
};

/**
 * The text a script carries rather than runs: escapes, quoted strings, comments and heredoc
 * bodies, read in one left-to-right scan as the shell does. A `#` opens a comment only where an
 * unquoted, unescaped separator comes before it. An unclosed quote carries the rest of the script.
 */
function carriedText(script: string): ReadonlyArray<CarriedText> {
  const pieces: Array<CarriedText> = [];
  const pending: Array<{ readonly opener: number; readonly tag: string }> = [];
  let wordStart = true;
  let index = 0;
  const carry = (end: number, kind: CarriedText["kind"]) => {
    pieces.push({ start: index, end: Math.min(end, script.length), kind });
    index = end;
    wordStart = false;
  };
  while (index < script.length) {
    const char = script[index] ?? "";
    if (char === "\n" && pending.length > 0) {
      for (const { opener, tag } of pending) {
        if (index >= script.length) break;
        const end = heredocBodyEnd(script, index, tag);
        pieces.push({ start: index, end, kind: "heredoc", opener });
        index = end;
      }
      pending.length = 0;
    } else if (char === "\\") carry(index + 2, "escape");
    else if (script.startsWith("$'", index)) {
      let end = index + 2;
      while (end < script.length && script[end] !== "'") end += script[end] === "\\" ? 2 : 1;
      carry(end + 1, "text");
    } else if (char === "'") {
      const close = script.indexOf("'", index + 1);
      carry(close === -1 ? script.length : close + 1, "text");
    } else if (char === '"') carry(doubleQuoteEnd(script, index), "text");
    else if (char === "#" && wordStart) {
      const lineEnd = script.indexOf("\n", index);
      carry(lineEnd === -1 ? script.length : lineEnd, "text");
    } else if (script.startsWith("<<<", index)) {
      // A here-string, not a heredoc whose tag starts after its second `<`.
      index += 3;
      wordStart = false;
    } else {
      const heredoc = char === "<" ? heredocOpener(script, index) : undefined;
      if (heredoc !== undefined) {
        pending.push({ opener: index, tag: heredoc.tag });
        index = heredoc.end;
        wordStart = false;
      } else {
        wordStart = /[\s;&|(]/u.test(char);
        index++;
      }
    }
  }
  return pieces;
}

/** The script with each piece of text it carries replaced. */
function replaceCarriedText(
  script: string,
  replace: (piece: CarriedText) => string,
  pieces = carriedText(script),
): string {
  let result = "";
  let index = 0;
  for (const piece of pieces) {
    result += script.slice(index, piece.start) + replace(piece);
    index = piece.end;
  }
  return result + script.slice(index);
}

/** The commands a script runs, without the text it carries. */
const shellCode = (script: string) =>
  replaceCarriedText(script, ({ start, end, kind }) =>
    kind === "escape" ? script.slice(start, end) : kind === "heredoc" ? "" : "''",
  );

/**
 * A script split at the command separators in its code, leaving carried text intact and keeping
 * each heredoc body with the segment that opened it.
 */
function shellSegments(script: string): ReadonlyArray<string> {
  const pieces = carriedText(script);
  const masked = replaceCarriedText(script, ({ start, end }) => "_".repeat(end - start), pieces);
  const heredocs = pieces.filter((piece) => piece.kind === "heredoc");
  let body = 0;
  let owner = 0;
  const slice = (from: number, to: number) => {
    let text = "";
    let pos = from;
    for (let h = heredocs[body]; h !== undefined && h.start < to; h = heredocs[++body]) {
      text += script.slice(pos, h.start);
      pos = h.end;
    }
    text += script.slice(pos, to);
    for (let h = heredocs[owner]; h?.opener !== undefined && h.opener < to; h = heredocs[++owner]) {
      text += script.slice(h.start, h.end);
    }
    return text;
  };
  const segments: Array<string> = [];
  let start = 0;
  for (const separator of masked.matchAll(COMMAND_SEPARATORS)) {
    segments.push(slice(start, separator.index));
    start = separator.index + separator[0].length;
  }
  segments.push(slice(start, script.length));
  return segments;
}

type CommandExecution = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

/**
 * The change requests a shell command opened: URLs on lines of their own in the output of a
 * command that runs a host's create command. One the command also names, as `gh pr view 12`
 * does, existed before it ran. More URLs than create commands means something else printed
 * some, such as `gh pr list`, so none are taken.
 */
function changeRequestsCreatedBy(
  input: string,
  output: string,
  enabled: { readonly github: boolean },
) {
  if (!CREATE_COMMANDS.some(({ command }) => command.test(input))) return [];
  const script = shellScript(input);
  const code = shellCode(script);
  const creates = createCommandCount(code);
  if (creates === 0) return [];
  const otherCommands = code
    .split(COMMAND_SEPARATOR)
    .filter((part) => createCommandCount(part) === 0)
    .join("\n");
  if (LISTS_CHANGE_REQUESTS.test(otherCommands)) return [];
  const otherScript = shellSegments(script)
    .filter((segment) => createCommandCount(shellCode(segment)) === 0)
    .join("\n");
  const creators = new Set(
    CREATE_COMMANDS.filter(({ run }) => code.match(run) !== null).map(({ kind }) => kind),
  );
  const created = new Map<string, ThreadPullRequestKey & { readonly url: string }>();
  for (const [, url = ""] of output.matchAll(URL_LINE)) {
    const link = parseChangeRequestUrl(url);
    const kind = /\/pull\//u.test(url) ? "github" : null;
    // Only the host whose create command ran can have printed a new change request.
    if (link === null || kind === null || !creators.has(kind) || !enabled[kind]) continue;
    const named = new RegExp(`(?:^|(?<=[\\s#/=("']))${link.number}(?=$|[\\s);&|/"'])`, "u");
    // Quoted text in the other commands counts, as in `printf '.../pull/12'`.
    if (named.test(otherScript)) continue;
    const key = normalizeThreadPullRequestKey(link);
    created.set(threadPullRequestKeyOf(key), { ...key, url });
  }
  return created.size > creates ? [] : [...created.values()];
}

type SnapshotFields = Omit<ThreadPullRequestSnapshot, "syncedAt">;

interface LinkEntry {
  readonly thread: ProjectionStore.ProjectionThreadPullRequests;
  readonly link: ThreadPullRequestLink;
}

function snapshotFieldsOf(summary: PullRequestSummary): SnapshotFields {
  return {
    state: summary.state,
    title: summary.title,
    headBranch: summary.headBranch,
    baseBranch: summary.baseBranch,
    isDraft: summary.isDraft ?? false,
    updatedAt: summary.updatedAt,
    closedAt: summary.closedAt ?? null,
    mergedAt: summary.mergedAt ?? null,
    ...(summary.author === undefined ? {} : { author: summary.author }),
    ...(summary.additions === undefined ? {} : { additions: summary.additions }),
    ...(summary.deletions === undefined ? {} : { deletions: summary.deletions }),
    ...(summary.changedFiles === undefined ? {} : { changedFiles: summary.changedFiles }),
    ...(summary.reviewDecision === undefined ? {} : { reviewDecision: summary.reviewDecision }),
    ...(summary.checksState === undefined ? {} : { checksState: summary.checksState }),
    ...(summary.mergeability === undefined ? {} : { mergeability: summary.mergeability }),
  };
}

function snapshotFieldsEqual(left: SnapshotFields, right: SnapshotFields): boolean {
  return (
    left.state === right.state &&
    left.title === right.title &&
    left.headBranch === right.headBranch &&
    left.baseBranch === right.baseBranch &&
    left.isDraft === right.isDraft &&
    left.updatedAt === right.updatedAt &&
    (left.closedAt ?? null) === (right.closedAt ?? null) &&
    (left.mergedAt ?? null) === (right.mergedAt ?? null) &&
    (left.author?.login ?? null) === (right.author?.login ?? null) &&
    (left.author?.avatarUrl ?? null) === (right.author?.avatarUrl ?? null) &&
    left.additions === right.additions &&
    left.deletions === right.deletions &&
    left.changedFiles === right.changedFiles &&
    (left.reviewDecision ?? null) === (right.reviewDecision ?? null) &&
    (left.checksState ?? null) === (right.checksState ?? null) &&
    left.mergeability === right.mergeability
  );
}

function stacksEqual(
  left: ThreadPullRequestStack | null,
  right: ThreadPullRequestStack | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.kind === right.kind &&
    left.id === right.id &&
    left.number === right.number &&
    left.url === right.url &&
    left.base === right.base &&
    left.layers.length === right.layers.length &&
    left.layers.every((layer, index) => {
      const other = right.layers[index]!;
      return (
        layer.number === other.number &&
        layer.headBranch === other.headBranch &&
        layer.state === other.state
      );
    })
  );
}

function isUnsettled(thread: ProjectionStore.ProjectionThreadPullRequests): boolean {
  return thread.settledOverride !== "settled" && thread.settledAt === null;
}

/**
 * Keeps every thread ↔ pull request link's host snapshot current. One sweep a minute reads
 * only the active threads that have links, groups visible links by pull request so the host
 * is asked once per PR no matter how many threads share it, and writes back only what
 * changed. Native stacks the host reports are auto-linked to the thread as `source: "stack"`.
 */
export class PullRequestSyncReactor extends Context.Service<
  PullRequestSyncReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
    /** Force the next sweep to re-read this pull request, even when its snapshot is terminal. */
    readonly requestSync: (key: ThreadPullRequestKey) => Effect.Effect<void>;
    readonly reopenChecks: (
      threadId: ThreadId,
      operationId: string,
      key?: ThreadPullRequestKey,
    ) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/PullRequestSyncReactor") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const crypto = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettingsService;

  const lastSyncedAt = new Map<string, number>();
  const requested = new Map<string, number>();
  let requestGeneration = 0;
  // Requested keys wait in `requested` for one queued sweep, so a burst of links (an agent
  // linking dozens of pull requests) is read together and shares the summary batches.
  let requestedSweepQueued = false;
  const retryStacks = new Set<string>();
  // Keep forced refreshes pending while their credential's host waits for a reset.
  const pausedUntil = new Map<string, number>();

  const isDue = (key: string, entries: ReadonlyArray<LinkEntry>, nowMs: number): boolean => {
    if (requested.has(key) || retryStacks.has(key)) return true;
    if (entries.some((entry) => entry.link.snapshot === null)) return true;
    if (entries.every((entry) => entry.link.snapshot?.state === "merged")) return false;
    if (entries.some((entry) => entry.link.snapshot?.state === "open" && isUnsettled(entry.thread)))
      return true;
    // Closed requests can reopen on the host, including after the thread settles.
    const last = lastSyncedAt.get(key);
    return last === undefined || nowMs - last >= SLOW_SYNC_INTERVAL_MS;
  };

  const logSkipped =
    (message: string, fields: Record<string, unknown>) =>
    <E>(cause: Cause.Cause<E>): Effect.Effect<void, E> =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logWarning(message, fields);

  /** `requested` reads only keys asked for through `requestSync`; `all` is the periodic pass. */
  const sweep = Effect.fn("PullRequestSyncReactor.sweep")(function* (scope: "all" | "requested") {
    const threads = yield* projections.getThreadsWithPullRequests();
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nowIso = DateTime.formatIso(now);

    const groups = new Map<string, Array<LinkEntry>>();
    for (const thread of threads) {
      for (const link of visibleThreadPullRequests(threadPullRequestsOf(thread))) {
        const key = threadPullRequestKeyOf(link);
        const entries = groups.get(key) ?? [];
        entries.push({ thread, link });
        groups.set(key, entries);
      }
    }

    for (const key of lastSyncedAt.keys()) if (!groups.has(key)) lastSyncedAt.delete(key);
    for (const key of retryStacks) if (!groups.has(key)) retryStacks.delete(key);
    for (const key of requested.keys()) if (!groups.has(key)) requested.delete(key);

    // Layers auto-linked this sweep, so two links of one thread that share a
    // stack do not both try to add the same sibling.
    const linkedThisSweep = new Set<string>();
    const persistence = yield* Semaphore.make(1);

    const syncEntry = Effect.fn("PullRequestSyncReactor.syncEntry")(function* (
      entry: LinkEntry,
      fields: SnapshotFields,
      fetchedStack: { readonly stack: ThreadPullRequestStack | null } | null,
    ) {
      const { thread, link } = entry;
      const nextStack = fetchedStack === null ? link.stack : fetchedStack.stack;
      const changed =
        link.snapshot === null ||
        !snapshotFieldsEqual(link.snapshot, fields) ||
        !stacksEqual(link.stack, nextStack);
      // Persist discovered siblings before a terminal snapshot can trigger settlement.
      for (const layer of threadPullRequestAutoLinkEnabled(thread)
        ? (nextStack?.layers ?? [])
        : []) {
        const layerKey = {
          host: normalizeThreadPullRequestKey(link).host,
          repository: link.repository,
          number: layer.number,
        };
        const dedupeKey = `${thread.id}:${threadPullRequestKeyOf(layerKey)}`;
        if (linkedThisSweep.has(dedupeKey)) continue;
        // Tombstones count as present: a dismissed layer is never re-added.
        if (
          (thread.pullRequests ?? []).some((existing) =>
            threadPullRequestKeysEqual(existing, layerKey),
          )
        ) {
          continue;
        }
        const url = siblingPullRequestUrl(link.url, layer.number);
        if (url === null) continue;
        const uuid = yield* crypto.uuidV4();
        yield* engine.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`server:pr-stack-link:${thread.id}:${uuid}`),
          threadId: thread.id,
          ...layerKey,
          url,
          source: "stack",
        });
        linkedThisSweep.add(dedupeKey);
      }
      if (changed) {
        const uuid = yield* crypto.uuidV4();
        yield* engine.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`server:pr-sync:${thread.id}:${uuid}`),
          threadId: thread.id,
          host: normalizeThreadPullRequestKey(link).host,
          repository: link.repository,
          number: link.number,
          snapshot: { ...fields, syncedAt: nowIso },
          stack: nextStack,
        });
      }
    });

    const syncGroup = Effect.fn("PullRequestSyncReactor.syncGroup")(function* (
      key: string,
      entries: ReadonlyArray<LinkEntry>,
    ) {
      const first = entries[0]!;
      const ref = {
        projectId: first.thread.projectId,
        host: normalizeThreadPullRequestKey(first.link).host,
        repository: first.link.repository,
        number: first.link.number,
      };
      const generation = requested.get(key);
      if (generation !== undefined) yield* pullRequests.invalidate({ reference: ref });
      const summary = yield* pullRequests.summary(ref, { recoverTransientFailure: false });
      const fields = snapshotFieldsOf(summary);
      const needsStack =
        generation !== undefined ||
        retryStacks.has(key) ||
        entries.some(
          (entry) =>
            entry.link.snapshot === null ||
            !snapshotFieldsEqual(entry.link.snapshot, fields) ||
            (summary.stack !== undefined &&
              (entry.link.stack?.number ?? null) !== (summary.stack?.number ?? null)),
        );
      // A summary that says the pull request is in no stack, for links that hold none, already
      // answers what the stack read would.
      const knownUnstacked =
        summary.stack === null && entries.every((entry) => entry.link.stack === null);
      const fetchedStack = !needsStack
        ? null
        : knownUnstacked
          ? { stack: null }
          : yield* pullRequests.stack(ref, { includeDetails: false }).pipe(
              Effect.map((stack) => ({
                stack: stack === null ? null : ({ kind: "native", ...stack } as const),
              })),
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) =>
                  pullRequestRateLimitFailure(cause) !== null
                    ? Effect.sync(() => retryStacks.add(key)).pipe(
                        Effect.andThen(Effect.failCause(cause)),
                      )
                    : Effect.logWarning("pull request stack lookup failed", {
                        key,
                      }).pipe(Effect.as(null)),
              ),
            );
      if (needsStack) {
        if (fetchedStack === null) {
          retryStacks.add(key);
          return;
        }
        retryStacks.delete(key);
      }
      // The host answered, so the cadence clock ticks even if a dispatch below is rejected.
      lastSyncedAt.set(key, nowMs);
      // A refresh requested while the host read was in flight belongs to the next sweep.
      if (requested.get(key) === generation) requested.delete(key);
      yield* Effect.forEach(
        entries,
        (entry) =>
          syncEntry(entry, fields, fetchedStack).pipe(
            persistence.withPermits(1),
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) retryStacks.add(key);
              return logSkipped("pull request sync skipped", { threadId: entry.thread.id, key })(
                cause,
              );
            }),
          ),
        { discard: true },
      );
    });

    yield* Effect.forEach(
      groups,
      ([key, entries]) => {
        if (!((scope === "all" || requested.has(key)) && isDue(key, entries, nowMs)))
          return Effect.void;
        const first = entries[0]!;
        const pauseKey = `${first.thread.projectId}\0${normalizeThreadPullRequestKey(first.link).host}`;
        return Clock.currentTimeMillis.pipe(
          Effect.flatMap((startedAt) =>
            (pausedUntil.get(pauseKey) ?? 0) > startedAt
              ? Effect.void
              : syncGroup(key, entries).pipe(
                  Effect.catchCause((cause) => {
                    const pause = pullRequestRateLimitFailure(cause);
                    if (pause?.retryAt !== undefined)
                      pausedUntil.set(
                        pauseKey,
                        Math.max(pause.retryAt, pausedUntil.get(pauseKey) ?? 0),
                      );
                    return logSkipped("pull request sync skipped", { key })(cause);
                  }),
                ),
          ),
        );
      },
      // As wide as one batched summary read, so the sweep's reads on a host arrive together and
      // GitHub answers them in one request rather than one `gh pr view` apiece.
      { concurrency: 25, discard: true },
    );
  });

  const worker = yield* makeDrainableWorker((scope: "all" | "requested") =>
    Effect.suspend(() => {
      // Requests from here on queue another sweep; the ones already recorded are read by this.
      if (scope === "requested") requestedSweepQueued = false;
      return sweep(scope);
    }).pipe(Effect.catchCause(logSkipped("pull request sync sweep failed", {}))),
  );

  // Threads whose current run ran a merge or close command, until that run ends.
  const closeCommandThreads = new Set<ThreadId>();
  const refreshOpenLinks = (threadId: ThreadId) =>
    projections.getThreadsWithPullRequests(threadId).pipe(
      Effect.flatMap((threads) =>
        Effect.forEach(
          threads.flatMap((thread) =>
            visibleThreadPullRequests(threadPullRequestsOf(thread)).filter(
              (link) => link.snapshot?.state === "open",
            ),
          ),
          requestSync,
          { discard: true },
        ),
      ),
      Effect.catchCause(logSkipped("pull request refresh after run skipped", { threadId })),
    );

  // An agent that opens a pull request from a shell gets it linked as link_pull_request would.
  const linkCreatedChangeRequests = Effect.fn("PullRequestSyncReactor.linkCreatedChangeRequests")(
    function* (threadId: ThreadId, item: CommandExecution) {
      if (isOrchestrationV2WorkActive(item.status)) return;
      if (!CREATE_COMMANDS.some(({ command }) => command.test(item.input))) return;
      const enabled = (yield* settings.getSettings).sourceControlProviders;
      yield* Effect.forEach(
        changeRequestsCreatedBy(item.input, item.output ?? "", enabled),
        (created) =>
          engine
            .dispatch({
              type: "thread.pull-request.link",
              // Stable per command, so a repeated settlement cannot relink one the user unlinked.
              commandId: CommandId.make(
                `server:pr-created-link:${threadId}:${item.id}:${threadPullRequestKeyOf(created)}`,
              ),
              threadId,
              ...created,
              source: "created",
            })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("linking a shell-created pull request failed", {
                  threadId,
                  error,
                }),
              ),
            ),
        { discard: true },
      );
    },
    Effect.catch((error) =>
      Effect.logWarning("detecting a shell-created pull request failed", { error }),
    ),
  );

  // A push can affect several stack layers. A CI rerun invalidates only the selected PR.
  // Compare the previous watch under the lock so a concurrent Stop always wins.
  const reopenChecks: PullRequestSyncReactor["Service"]["reopenChecks"] = Effect.fn(
    "PullRequestSyncReactor.reopenChecks",
  )(
    function* (threadId, operationId, key) {
      const threads = yield* projections.getThreadsWithPullRequests(threadId);
      const now = DateTime.formatIso(yield* DateTime.now);
      for (const thread of threads) {
        for (const link of visibleThreadPullRequests(threadPullRequestsOf(thread))) {
          if (!link.watch || (key && !threadPullRequestKeysEqual(link, key))) continue;
          const { checksPending: _oldAnswer, ...watch } = link.watch;
          const resetId = `server:pr-checks:${threadId}:${operationId}:${threadPullRequestKeyOf(link)}`;
          yield* engine
            .dispatch({
              type: "thread.pull-request-watch.sync",
              threadId,
              commandId: CommandId.make(resetId),
              ...normalizeThreadPullRequestKey(link),
              startedAt: watch.startedAt,
              expectedWatch: link.watch,
              expectedProjectId: thread.projectId,
              watch: {
                ...watch,
                checksResetId: resetId,
                ...(key
                  ? {
                      passed: false,
                      passedChecks: [],
                      failedChecks: [],
                      failedAttemptIds: [],
                      owedChecks: [],
                    }
                  : {
                      pushedAt: now,
                      ...(pullRequestWatchChecksRunning(link.watch) && { checksExpected: true }),
                    }),
              },
            })
            .pipe(Effect.catchCause(logSkipped("reopening watch checks skipped", { threadId })));
        }
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch(() => Effect.logWarning("reading watched pull requests failed", { threadId })),
      ),
  );

  const start: PullRequestSyncReactor["Service"]["start"] = Effect.fn(
    "PullRequestSyncReactor.start",
  )(function* () {
    const events = engine.streamDomainEvents;
    yield* forkParked(
      Stream.runForEach(events, (event) => {
        switch (event.type) {
          case "thread.pull-request-link-updated":
            return event.payload.snapshot === null ? requestSync(event.payload) : Effect.void;
          case "thread.metadata-updated": {
            if (!threadPullRequestAutoLinkEnabled(event.payload)) return Effect.void;
            const links = threadPullRequestsOf(event.payload);
            // Re-enabling discovery must also expand a saved stack whose linked layer has merged.
            return Effect.forEach(
              visibleThreadPullRequests(links).filter((link) =>
                link.stack?.layers.some(
                  (layer) =>
                    !links.some((existing) =>
                      threadPullRequestKeysEqual(existing, { ...link, number: layer.number }),
                    ),
                ),
              ),
              requestSync,
              { discard: true },
            );
          }
          case "thread.pull-request-synced":
            return Effect.forEach(
              visibleThreadPullRequests(threadPullRequestsOf(event.payload)).filter(
                (link) => link.snapshot === null,
              ),
              requestSync,
              { discard: true },
            );
          // An agent can merge or close its pull request from a shell (`gh pr merge`), which
          // sends no merge notification. When a run that ran such a command ends, read the
          // thread's open links fresh, so settlement does not wait for the next sweep and the
          // cached summary. Other runs add no host reads.
          case "turn-item.updated":
            if (
              event.payload.type === "command_execution" &&
              isChangeRequestCloseCommand(event.payload.input)
            ) {
              closeCommandThreads.add(event.threadId);
            }
            if (event.payload.type !== "command_execution") return Effect.void;
            const item = event.payload;
            return linkCreatedChangeRequests(event.threadId, item).pipe(
              Effect.andThen(
                item.status === "completed" && PUSH_COMMAND.test(shellCode(shellScript(item.input)))
                  ? reopenChecks(event.threadId, item.id)
                  : Effect.void,
              ),
            );
          case "run.updated":
            return isTerminalRunStatus(event.payload.status) &&
              closeCommandThreads.delete(event.threadId)
              ? refreshOpenLinks(event.threadId)
              : Effect.void;
          default:
            return Effect.void;
        }
      }).pipe(Effect.catchCause(logSkipped("pull request sync event stream failed", {}))),
    );
    yield* forkParked(
      Effect.gen(function* () {
        yield* worker.enqueue("all");
        yield* worker.drain;
      }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid),
    );
  });

  const requestSync: PullRequestSyncReactor["Service"]["requestSync"] = (key) =>
    Effect.suspend(() => {
      requested.set(threadPullRequestKeyOf(key), ++requestGeneration);
      if (requestedSweepQueued) return Effect.void;
      requestedSweepQueued = true;
      return worker.enqueue("requested");
    });

  return {
    start,
    drain: worker.drain,
    requestSync,
    reopenChecks,
  } satisfies PullRequestSyncReactor["Service"];
});

export const layer = Layer.effect(PullRequestSyncReactor, make);
