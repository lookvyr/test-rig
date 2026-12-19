import { describe, expect, it } from "vite-plus/test";

import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
  isTerminalLinkActivation,
  resolvePathLinkTarget,
  resolveTerminalPathTarget,
  resolveWrappedTerminalLinkRange,
  wrappedTerminalLinkRangeIntersectsBufferLine,
  type TerminalBufferLineLike,
} from "./terminal-links";

function createBufferLine(text: string, isWrapped = false): TerminalBufferLineLike {
  return {
    isWrapped,
    translateToString: (trimRight = false) => (trimRight ? text.replace(/\s+$/u, "") : text),
  };
}

describe("extractTerminalLinks", () => {
  it.each([
    ["    at main (", "/tmp/Hello World/index.ts:2:9", ")"],
    ["    at main (", "./my app/日本/main.ts:12:4", ")"],
    ["    at tools (", "..\\my app\\tool.ts:2:5", ")"],
    ["    at async ", "src/render files/index.js:10:6", ""],
    ["    at async ", "/tmp/what's-new/index.ts:2:9", ""],
    ["    at load (", "/tmp/queue:old/source dir/index.js:14:6", ")"],
    ["    at main (", "C:\\Users\\Jane Doe\\index.ts:2:9", ")"],
    ['see "', "C:\\Users\\Jane Doe\\index.ts:2:9", '".'],
    ["see '", "src/日本 語/main.ts:2:9", "'"],
    ["see '", "my app/src/hello world.ts:2:9", "'"],
    ["PATH=", "/home/project/bin", ""],
    ["see ", "żółć/main.ts:12", ": failed"],
    ["see ", "src\\cafe\u0301.ts:12", ": failed"],
    ["see [(", "src/docs/(guide).ts:12:7", ")]."],
  ])("preserves the entire path in %s%s%s", (prefix, text, suffix) => {
    expect(extractTerminalLinks(prefix + text + suffix)).toEqual([
      { kind: "path", text, start: prefix.length, end: prefix.length + text.length },
    ]);
  });

  it.each([
    ["src/one\\ two\\ three.ts:2:3", "src/one two three.ts:2:3"],
    ["/tmp/hello\\ world.ts", "/tmp/hello world.ts"],
    ["my\\ app/src/main.ts:4:1", "my app/src/main.ts:4:1"],
    ["file:///tmp/my%20app/index.ts:2:9", "/tmp/my app/index.ts:2:9"],
    ["file://localhost/c%3A/my%20app/index.ts:2:9", "c:/my app/index.ts:2:9"],
  ])("keeps the printed range while decoding %s", (printed, text) => {
    expect(extractTerminalLinks("see " + printed + ",")).toEqual([
      { kind: "path", text, start: 4, end: 4 + printed.length },
    ]);
  });

  it("includes a position after the closing quote in the clickable range", () => {
    const printed = '"src/my file.ts":12:4';
    expect(extractTerminalLinks(printed)).toEqual([
      { kind: "path", text: "src/my file.ts:12:4", start: 1, end: printed.length },
    ]);
  });

  it("respects URL boundaries and balanced trailing delimiters", () => {
    const text = "https://example.org/a/(b)?next=/src/name.ts:12:1";
    expect(extractTerminalLinks("url=" + text)).toEqual([
      { kind: "url", text, start: 4, end: 4 + text.length },
    ]);
    expect(extractTerminalLinks("[" + text + "].")).toEqual([
      { kind: "url", text, start: 1, end: 1 + text.length },
    ]);
    expect(extractTerminalLinks("src/a.ts" + ")".repeat(4096))).toEqual([
      { kind: "path", text: "src/a.ts", start: 0, end: 8 },
    ]);
  });

  it("accepts explicit local OSC 8 file links with an editor position", () => {
    expect(resolveTerminalPathTarget("file:///tmp/my%20app/app.ts#L12C4", "/repo")).toBe(
      "/tmp/my app/app.ts:12:4",
    );
  });

  it("keeps separate diagnostic locations separate", () => {
    expect(
      extractTerminalLinks("    at /tmp/a.js: see /tmp/b.js:3:4").map((link) => link.text),
    ).toEqual(["/tmp/a.js", "/tmp/b.js:3:4"]);
  });

  it.each([
    "\\\\server\\share\\index.ts",
    "//server/share/index.ts",
    "file://server/share/index.ts",
    "file:////server/share/index.ts",
    "file:///%5cserver/share/index.ts",
    "file:///tmp/%00a.ts",
    "ssh://other/share/index.ts",
    "javascript:alert(1)//example.com",
  ])("rejects unsafe inferred and explicit targets %s", (target) => {
    expect(extractTerminalLinks(target)).toEqual([]);
    expect(resolveTerminalPathTarget(target, "/project")).toBeNull();
  });

  it("skips non-links even when long and punctuation-heavy", () => {
    expect(extractTerminalLinks("Test output: " + "a".repeat(4096) + ".")).toEqual([]);
    expect(extractTerminalLinks("No path: main.ts:12:4 ... <done>")).toEqual([]);
  });

  it("finds http urls and path tokens", () => {
    const line =
      "failed at https://example.com/docs and src/components/ThreadTerminalDrawer.tsx:42";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 10,
        end: 34,
      },
      {
        kind: "path",
        text: "src/components/ThreadTerminalDrawer.tsx:42",
        start: 39,
        end: 81,
      },
    ]);
  });

  it("trims trailing punctuation from links", () => {
    const line = "(https://example.com/docs), ./src/main.ts:12.";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 1,
        end: 25,
      },
      {
        kind: "path",
        text: "./src/main.ts:12",
        start: 28,
        end: 44,
      },
    ]);
  });

  it("finds Windows absolute paths with forward slashes", () => {
    const line = "see C:/Users/someone/project/src/file.ts:42 for details";
    const path = "C:/Users/someone/project/src/file.ts:42";
    const start = line.indexOf(path);
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text: path,
        start,
        end: start + path.length,
      },
    ]);
  });

  it("trims trailing punctuation from Windows forward-slash paths", () => {
    const line = "(C:/tmp/x.ts).";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text: "C:/tmp/x.ts",
        start: 1,
        end: 12,
      },
    ]);
  });
});

describe("collectWrappedTerminalLinkLine", () => {
  it("reconstructs a wrapped line from any physical row", () => {
    const firstSegment = "see https://example.com/a";
    const secondSegment = "/bc?x=1";
    const lines = [
      createBufferLine("prompt> "),
      createBufferLine(firstSegment),
      createBufferLine(secondSegment, true),
      createBufferLine("done"),
    ];

    const fromFirstRow = collectWrappedTerminalLinkLine(2, (index) => lines[index]);
    const fromWrappedRow = collectWrappedTerminalLinkLine(3, (index) => lines[index]);

    expect(fromFirstRow).toEqual({
      text: `${firstSegment}${secondSegment}`,
      segments: [
        {
          bufferLineNumber: 2,
          text: firstSegment,
          startIndex: 0,
          endIndex: firstSegment.length,
        },
        {
          bufferLineNumber: 3,
          text: secondSegment,
          startIndex: firstSegment.length,
          endIndex: firstSegment.length + secondSegment.length,
        },
      ],
    });
    expect(fromWrappedRow).toEqual(fromFirstRow);
  });

  it("preserves trailing spaces on continued segments for downstream offsets", () => {
    const firstSegment = "prefix   ";
    const secondSegment = "https://example.com/path";
    const lines = [createBufferLine(firstSegment), createBufferLine(secondSegment, true)];

    const wrappedLine = collectWrappedTerminalLinkLine(2, (index) => lines[index]);

    expect(wrappedLine?.text).toBe(`${firstSegment}${secondSegment}`);
    expect(extractTerminalLinks(wrappedLine?.text ?? "")).toEqual([
      {
        kind: "url",
        text: secondSegment,
        start: firstSegment.length,
        end: firstSegment.length + secondSegment.length,
      },
    ]);
  });
});

describe("resolveWrappedTerminalLinkRange", () => {
  it("maps wrapped URL matches back to the correct buffer rows", () => {
    const prefix = "see ";
    const firstSegment = `${prefix}https://example.com/a`;
    const secondSegment = "/bc?x=1";
    const lines = [
      createBufferLine("prompt> "),
      createBufferLine(firstSegment),
      createBufferLine(secondSegment, true),
    ];
    const wrappedLine = collectWrappedTerminalLinkLine(2, (index) => lines[index]);

    expect(wrappedLine).not.toBeNull();
    if (!wrappedLine) {
      throw new Error("Expected wrapped terminal line to be present.");
    }

    const [match] = extractTerminalLinks(wrappedLine.text);
    expect(match).toEqual({
      kind: "url",
      text: "https://example.com/a/bc?x=1",
      start: prefix.length,
      end: firstSegment.length + secondSegment.length,
    });
    if (!match) {
      throw new Error("Expected wrapped URL match to be present.");
    }

    const range = resolveWrappedTerminalLinkRange(wrappedLine, match);

    expect(range).toEqual({
      start: { x: prefix.length + 1, y: 2 },
      end: { x: secondSegment.length, y: 3 },
    });
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 2)).toBe(true);
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 3)).toBe(true);
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 4)).toBe(false);
  });
});

describe("resolvePathLinkTarget", () => {
  it("resolves relative paths against cwd", () => {
    expect(
      resolvePathLinkTarget(
        "src/components/ThreadTerminalDrawer.tsx:42:7",
        "/Users/julius/project",
      ),
    ).toBe("/Users/julius/project/src/components/ThreadTerminalDrawer.tsx:42:7");
  });

  it("keeps absolute paths unchanged", () => {
    expect(
      resolvePathLinkTarget("/Users/julius/project/src/main.ts:12", "/Users/julius/project"),
    ).toBe("/Users/julius/project/src/main.ts:12");
  });

  it("keeps Windows absolute paths with forward slashes unchanged", () => {
    expect(
      resolvePathLinkTarget("C:/Users/julius/project/src/main.ts:12", "C:\\Users\\julius\\project"),
    ).toBe("C:/Users/julius/project/src/main.ts:12");
  });
});

describe("isTerminalLinkActivation", () => {
  it("requires cmd on macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "MacIntel",
      ),
    ).toBe(false);
  });

  it("requires ctrl on non-macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "Win32",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "Linux",
      ),
    ).toBe(false);
  });
});
