import { isMacPlatform } from "./lib/utils";

export type TerminalLinkKind = "url" | "path";

export interface TerminalLinkMatch {
  kind: TerminalLinkKind;
  text: string;
  start: number;
  end: number;
}

export interface TerminalLinkBufferPosition {
  x: number;
  y: number;
}

export interface TerminalLinkBufferRange {
  start: TerminalLinkBufferPosition;
  end: TerminalLinkBufferPosition;
}

export interface TerminalBufferLineLike {
  readonly isWrapped?: boolean;
  translateToString(trimRight?: boolean): string;
}

export interface WrappedTerminalLinkLineSegment {
  bufferLineNumber: number;
  text: string;
  startIndex: number;
  endIndex: number;
}

export interface WrappedTerminalLinkLine {
  text: string;
  segments: ReadonlyArray<WrappedTerminalLinkLineSegment>;
}

// Bounds are always UTF-16 offsets in the original, printed line. The editor
// target can be shorter (shell escapes, file URLs, or a quote before :line).
const TOKEN =
  /"[^"\r\n]+"(?::\d+){0,2}|'[^'\r\n]+'(?::\d+){0,2}|\x60[^\x60\r\n]+\x60(?::\d+){0,2}|(?:\\ |[^\s"'\x60<>“”‘’])+/gu;
const QUOTE = /^["'\x60]/u;
const WEB_URL = /https?:\/\/[^\s"'\x60<>“”‘’]+/iu;
const POSITION_AFTER_QUOTE = /["'\x60]((?::\d+){0,2})$/u;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/iu;
// Plain compiler output needs no decoding, delimiter checks or URI handling.
// This grammar excludes network roots, quotes and terminal punctuation.
const PLAIN_PATH = /^(?:[a-zA-Z]:[\\/]|~?\/|[\w.-]+[\\/])(?:[\w.-]+[\\/])*[\w.-]+(?::\d+){0,2}$/u;
const PATH_PREFIX = /^(?:~?\/|[a-z]:[\\/]|[\p{L}\p{M}\p{N}._$+@ -]+[\\/])/iu;
// Only a complete frame makes spaces and apostrophes in an unquoted path
// unambiguous. Avoid joining diagnostics separated by ": " or two locations.
const NODE_LOCATION = String.raw`(?:(?:\/(?!\/)|[A-Za-z]:[\\/]|[\p{L}\p{M}\p{N}._$+@~-]+[\\/])(?:[^:]|:(?!\s|\/\/|\d+:\d+ ))+|file:\/\/\/(?:[A-Za-z]:)?[^:]+):\d+:\d+`;
const NODE_FRAME = new RegExp(
  String.raw`^\s*at (?:[^(]+ \((${NODE_LOCATION})\)|(?:async )?(${NODE_LOCATION}))\s*$`,
  "du",
);

const CLOSERS = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);
const OPENERS = new Set(CLOSERS.values());

function trimClosingDelimiters(raw: string): string {
  let end = raw.length;
  let balance: Map<string, number> | undefined;
  while (end > 0) {
    const tail = raw[end - 1]!;
    if (".,;:!?…。！？、".includes(tail)) {
      end--;
      continue;
    }
    const opener = CLOSERS.get(tail);
    if (!opener) break;
    // Count once, even for a long sequence of unmatched closing delimiters.
    if (!balance) {
      balance = new Map<string, number>();
      for (const character of raw) {
        const key = CLOSERS.get(character) ?? character;
        if (OPENERS.has(key)) {
          balance.set(key, (balance.get(key) ?? 0) + (character === key ? 1 : -1));
        }
      }
    }
    const count = balance.get(opener) ?? 0;
    if (count >= 0) break;
    balance.set(opener, count + 1);
    end--;
  }
  return raw.slice(0, end);
}

/** Used for both inferred links and explicit OSC 8 hyperlinks. Never send an
 * untrusted URI scheme or network share to the local editor. */
function localTerminalPath(raw: string): string | null {
  let path = raw;
  if (/^file:\/\//iu.test(raw)) {
    if (!/^file:\/\/(?:localhost)?\/(?![\\/])/iu.test(raw) || /%2f|%5c/iu.test(raw)) return null;
    try {
      const url = new URL(raw);
      if (url.hostname) return null;
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/iu, "$1");
      const position = /^#L(\d+)(?:C(\d+))?$/iu.exec(url.hash);
      if (position) path += ":" + position[1] + (position[2] ? ":" + position[2] : "");
    } catch {
      return null;
    }
  }
  if (/^[\\/]{2}|[\p{Cc}]/u.test(path) || (URL_SCHEME.test(path) && !/^[a-z]:[\\/]/iu.test(path))) {
    return null;
  }
  return path;
}

export function resolveTerminalPathTarget(raw: string, cwd: string): string | null {
  const path = localTerminalPath(raw);
  return path ? resolvePathLinkTarget(path, cwd) : null;
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || isWindowsAbsolutePath(value);
}

function isWindowsPathStyle(value: string): boolean {
  return isWindowsAbsolutePath(value) || /[A-Za-z]:\\/.test(value);
}

function joinPath(base: string, next: string, separator: "/" | "\\"): string {
  const cleanBase = base.replace(/[\\/]+$/, "");
  if (separator === "\\") {
    return `${cleanBase}\\${next.replaceAll("/", "\\")}`;
  }
  return `${cleanBase}/${next.replace(/^\/+/, "")}`;
}

function inferHomeFromCwd(cwd: string): string | undefined {
  const posixUser = cwd.match(/^\/Users\/([^/]+)/);
  if (posixUser?.[1]) {
    return `/Users/${posixUser[1]}`;
  }

  const posixHome = cwd.match(/^\/home\/([^/]+)/);
  if (posixHome?.[1]) {
    return `/home/${posixHome[1]}`;
  }

  const windowsUser = cwd.match(/^([A-Za-z]:\\Users\\[^\\]+)/);
  if (windowsUser?.[1]) {
    return windowsUser[1];
  }

  return undefined;
}

export function splitPathAndPosition(value: string): {
  path: string;
  line: string | undefined;
  column: string | undefined;
} {
  let path = value;
  let column: string | undefined;
  let line: string | undefined;

  const columnMatch = path.match(/:(\d+)$/);
  if (!columnMatch?.[1]) {
    return { path, line: undefined, column: undefined };
  }

  column = columnMatch[1];
  path = path.slice(0, -columnMatch[0].length);

  const lineMatch = path.match(/:(\d+)$/);
  if (lineMatch?.[1]) {
    line = lineMatch[1];
    path = path.slice(0, -lineMatch[0].length);
  } else {
    line = column;
    column = undefined;
  }

  return { path, line, column };
}

export function extractTerminalLinks(line: string): TerminalLinkMatch[] {
  // Every supported path and URL requires a slash. Skip scanning e.g. build
  // output, progress bars, and multi-kilobyte base64url tokens on hover.
  if (!line.includes("/") && !line.includes("\\")) return [];
  const frame = NODE_FRAME.exec(line)?.indices;
  const location = frame?.[1] ?? frame?.[2];
  if (location) {
    const [start, end] = location;
    const text = localTerminalPath(line.slice(start, end));
    return text ? [{ kind: "path", text, start, end }] : [];
  }

  const links: TerminalLinkMatch[] = [];
  for (const token of line.matchAll(TOKEN)) {
    const raw = token[0];
    if (!raw.includes("/") && !raw.includes("\\")) continue;
    if (PLAIN_PATH.test(raw) && !raw.endsWith(".")) {
      links.push({ kind: "path", text: raw, start: token.index, end: token.index + raw.length });
      continue;
    }
    // A URL can be embedded in a diagnostic or assignment. Its path and
    // query string belong to the URL, never to a second inferred file link.
    const url = raw.includes("://") ? WEB_URL.exec(raw) : null;
    if (url) {
      const text = trimClosingDelimiters(url[0]);
      const start = token.index + url.index;
      links.push({ kind: "url", text, start, end: start + text.length });
      continue;
    }
    const quoted = QUOTE.test(raw);
    const position = quoted ? (POSITION_AFTER_QUOTE.exec(raw)?.[1] ?? "") : "";
    const prefix = quoted ? 1 : (/^(?:[a-z_][\w.-]*=)?[([{]*/iu.exec(raw)?.[0].length ?? 0);
    const start = token.index + prefix;
    const printed = quoted
      ? raw.slice(1, -1 - position.length)
      : trimClosingDelimiters(raw.slice(prefix));
    const end = position ? token.index + raw.length : start + printed.length;
    const value = quoted
      ? printed + position
      : printed.includes("\\ ")
        ? printed.replaceAll("\\ ", " ")
        : printed;
    if (!PATH_PREFIX.test(value) && !/^file:\/\//iu.test(value)) continue;
    const text = localTerminalPath(value);
    if (!text || text === "/" || text.endsWith(":")) continue;
    links.push({ kind: "path", text, start, end });
  }
  return links;
}

export function collectWrappedTerminalLinkLine(
  bufferLineNumber: number,
  getLine: (bufferLineIndex: number) => TerminalBufferLineLike | null | undefined,
): WrappedTerminalLinkLine | null {
  const anchorLine = getLine(bufferLineNumber - 1);
  if (!anchorLine) return null;

  let startBufferLineNumber = bufferLineNumber;
  let startLine = anchorLine;

  while (startBufferLineNumber > 1 && startLine.isWrapped) {
    const previousLine = getLine(startBufferLineNumber - 2);
    if (!previousLine) return null;
    startBufferLineNumber -= 1;
    startLine = previousLine;
  }

  const segments: WrappedTerminalLinkLineSegment[] = [];
  let nextStartIndex = 0;
  let currentBufferLineNumber = startBufferLineNumber;

  while (true) {
    const currentLine = getLine(currentBufferLineNumber - 1);
    if (!currentLine) break;

    const nextLine = getLine(currentBufferLineNumber);
    const hasWrappedContinuation = nextLine?.isWrapped === true;
    const text = currentLine.translateToString(!hasWrappedContinuation);

    segments.push({
      bufferLineNumber: currentBufferLineNumber,
      text,
      startIndex: nextStartIndex,
      endIndex: nextStartIndex + text.length,
    });
    nextStartIndex += text.length;

    if (!hasWrappedContinuation) break;
    currentBufferLineNumber += 1;
  }

  return {
    text: segments.map((segment) => segment.text).join(""),
    segments,
  };
}

function resolveCharacterPosition(
  segments: ReadonlyArray<WrappedTerminalLinkLineSegment>,
  characterIndex: number,
): TerminalLinkBufferPosition {
  for (const segment of segments) {
    if (characterIndex < segment.endIndex) {
      return {
        x: characterIndex - segment.startIndex + 1,
        y: segment.bufferLineNumber,
      };
    }
  }

  const lastSegment = segments[segments.length - 1];
  return {
    x: Math.max(lastSegment?.text.length ?? 0, 1),
    y: lastSegment?.bufferLineNumber ?? 1,
  };
}

export function resolveWrappedTerminalLinkRange(
  wrappedLine: WrappedTerminalLinkLine,
  match: Pick<TerminalLinkMatch, "start" | "end">,
): TerminalLinkBufferRange {
  return {
    start: resolveCharacterPosition(wrappedLine.segments, match.start),
    end: resolveCharacterPosition(wrappedLine.segments, match.end - 1),
  };
}

export function wrappedTerminalLinkRangeIntersectsBufferLine(
  range: TerminalLinkBufferRange,
  bufferLineNumber: number,
): boolean {
  return range.start.y <= bufferLineNumber && bufferLineNumber <= range.end.y;
}

export function isTerminalLinkActivation(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform = typeof navigator === "undefined" ? "" : navigator.platform,
): boolean {
  if (platform.length === 0) return false;
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function resolvePathLinkTarget(rawPath: string, cwd: string): string {
  const { path, line, column } = splitPathAndPosition(rawPath);

  let resolvedPath = path;
  if (path.startsWith("~/")) {
    const home = inferHomeFromCwd(cwd);
    if (home) {
      const separator: "/" | "\\" = isWindowsPathStyle(home) ? "\\" : "/";
      resolvedPath = joinPath(home, path.slice(2), separator);
    }
  } else if (!isAbsolutePath(path)) {
    const separator: "/" | "\\" = isWindowsPathStyle(cwd) ? "\\" : "/";
    resolvedPath = joinPath(cwd, path, separator);
  }

  if (!line) return resolvedPath;
  return `${resolvedPath}:${line}${column ? `:${column}` : ""}`;
}
