import { describe, expect, it } from "@effect/vitest";

import { adfToMarkdown, hasUnwritableContent, markdownToAdf, type AdfNode } from "./adf.ts";

const MARKDOWN = [
  "# Crash on launch",
  "Opens **then** *dies* with `EPIPE`, see [the log](https://logs.test/1).",
  "- first\n- second\n  1. nested",
  "```ts\nconst a = 1;\n```",
  "> quoted",
  "- [x] shipped\n- [ ] review",
  "## Release \\#",
  "Line one\\\nline two, [go](https://a.test/a\\)b) and [docs](<https://a.test/a\\\\) b>)",
  "- first\n\n  second\n\n  2. third",
  "| a | b |\n| --- | --- |\n| 1 | 2 |",
  "---",
  // Jira text that only looks like markdown stays literal.
  String.raw`Typed \*stars\*, \_under\_ but snake_case, \~\~gone\~\~, \[box\] \<b> \& a \\ \`tick\``,
  "\\# heading\n\\> quote\n\\- list\n\\+ list\n1\\. list\n2\\) list\n\\=== setext",
  // Code holding backticks gets a longer fence.
  "Run ``a ` b`` or `` `edge` `` or `  padded  `.",
  "````md\n```\nnested\n```\n````",
].join("\n\n");

describe("adf", () => {
  it("writes markdown as a Jira document and reads it back unchanged", () => {
    const document = markdownToAdf(MARKDOWN);
    expect(adfToMarkdown(document)).toBe(MARKDOWN);
    // https://github.com/pingdotgg/t3code/pull/38003#issuecomment-7101618257
    expect(document.content?.find((node) => node.type === "taskList")?.content).toMatchObject([
      { type: "taskItem", attrs: { state: "DONE" }, content: [{ text: "shipped" }] },
      { type: "taskItem", attrs: { state: "TODO" }, content: [{ text: "review" }] },
    ]);
  });

  it("allows ordinary rich text but protects unknown nodes in an editable field", () => {
    expect(hasUnwritableContent(markdownToAdf(MARKDOWN))).toBe(false);
    const node = { type: "new-jira-node", content: [{ type: "text", text: "keep" }] };
    expect(hasUnwritableContent({ type: "doc", content: [node] })).toBe(true);
    expect(hasUnwritableContent({ type: "doc", content: [{}] })).toBe(true);
  });

  it("keeps literal URLs and final line breaks intact across repeated, unrelated edits", () => {
    const url = "https://api.test/~user/items*?page=1&limit=20";
    const original = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "See " + url }, { type: "hardBreak" }],
        },
      ],
    };
    expect(adfToMarkdown(original)).toBe("See " + url);
    expect(hasUnwritableContent(original)).toBe(false);
    let current: AdfNode = original;
    for (const extra of ["First note", "Second note"]) {
      current = markdownToAdf(adfToMarkdown(current) + "\n\n" + extra);
      expect(current.content?.[0]?.content?.[1]).toMatchObject({
        text: url,
        marks: [{ type: "link", attrs: { href: url } }],
      });
      expect(hasUnwritableContent(current)).toBe(false);
    }
  });

  it("allows trailing prose whitespace without treating indentation or code as disposable", () => {
    const text = (text: string) => ({ type: "text", text });
    const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });
    for (const node of [
      paragraph("hello "),
      paragraph(" "),
      { type: "heading", attrs: { level: 2 }, content: [text("Goal ")] },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph("one ")] }] },
      {
        type: "taskList",
        attrs: { localId: "tasks" },
        content: [
          { type: "taskItem", attrs: { localId: "one", state: "TODO" }, content: [text("one\t")] },
        ],
      },
    ]) {
      expect(hasUnwritableContent({ type: "doc", content: [node] }), node.type).toBe(false);
    }
    const code = { type: "doc", content: [{ type: "codeBlock", content: [text("test ")] }] };
    expect(hasUnwritableContent(code, "```\ntest\n```")).toBe(true);
    expect(hasUnwritableContent({ type: "doc", content: [paragraph("    test")] })).toBe(true);
  });

  it("detects lossy formatting even when every node type is supported", () => {
    const text = (value: string) => ({ type: "text", text: value });
    const bold = (value: string) => ({ ...text(value), marks: [{ type: "strong" }] });
    const paragraph = (...content: AdfNode[]) => ({ type: "paragraph", content });
    const doc = (node: AdfNode) => ({ type: "doc", content: [node] });
    const coloredTable = {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableHeader",
              attrs: { background: "#ff0000" },
              content: [paragraph(text("A"))],
            },
          ],
        },
      ],
    };
    for (const node of [
      paragraph(bold("Note:"), text("text")),
      paragraph(text("a"), bold("(b)"), text("c")),
      paragraph(text("    preserve indentation")),
      {
        type: "heading",
        attrs: { level: 2 },
        content: [text("a"), { type: "hardBreak" }, text("b")],
      },
      coloredTable,
    ])
      expect(hasUnwritableContent(doc(node))).toBe(true);
    const ordinary = {
      ...paragraph(bold("Given "), text("an "), text("existing route")),
      attrs: { localId: "jira-1" },
    };
    expect(hasUnwritableContent(doc(ordinary))).toBe(false);
  });

  it("reads what markdown cannot say as text and reports it as unwritable", () => {
    const text = (value: string) => ({ type: "text", text: value });
    const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });
    const table = (...rows: string[][]) => ({
      type: "table",
      content: rows.map((cells) => ({
        type: "tableRow",
        content: cells.map((type) => ({ type, content: [paragraph("value")] })),
      })),
    });
    const mention = { type: "mention", attrs: { id: "1", text: "@Theo" } };
    const card = { type: "inlineCard", attrs: { url: "https://acme.atlassian.net/browse/ENG-1" } };
    const status = { type: "status", attrs: { text: "In Progress", color: "blue" } };
    const emoji = { type: "emoji", attrs: { shortName: ":tada:", text: "🎉" } };
    const underlined = { ...text(" today"), marks: [{ type: "underline" }] };
    const mergedHeader = {
      type: "tableHeader",
      attrs: { colspan: 2 },
      content: [paragraph("Both")],
    };
    const document = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            mention,
            text(" see "),
            card,
            text(" is "),
            status,
            text(" "),
            emoji,
            underlined,
          ],
        },
        {
          type: "table",
          content: [
            { type: "tableRow", content: [mergedHeader] },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [paragraph("1")] },
                { type: "tableCell", content: [paragraph("2")] },
              ],
            },
          ],
        },
        { type: "mediaSingle", content: [{ type: "media", attrs: { id: "m" } }] },
      ],
    };
    expect(adfToMarkdown(document)).toBe(
      [
        "@Theo see https://acme.atlassian.net/browse/ENG-1 is In Progress 🎉 today",
        "| Both |  |\n| --- | --- |\n| 1 | 2 |",
        "_(attachment, open in Jira to view)_",
      ].join("\n\n"),
    );
    // Each of these alone is something a rewrite from markdown would drop or flatten.
    const lossy = [
      mention,
      card,
      status,
      emoji,
      underlined,
      { ...text("red"), marks: [{ type: "textColor", attrs: { color: "#ff0000" } }] },
      { ...text("2"), marks: [{ type: "subsup", attrs: { type: "sup" } }] },
      { ...paragraph("centred"), marks: [{ type: "alignment", attrs: { align: "center" } }] },
      mergedHeader,
      table(["tableCell", "tableCell"]),
      table(["tableHeader", "tableHeader"], ["tableHeader", "tableCell"]),
      { type: "tableCell", attrs: { rowspan: 2 }, content: [paragraph("tall")] },
    ];
    expect(lossy.filter((node) => !hasUnwritableContent({ type: "doc", content: [node] }))).toEqual(
      [],
    );
    expect(hasUnwritableContent(document)).toBe(true);
    expect(hasUnwritableContent(markdownToAdf(MARKDOWN))).toBe(false);
    expect(adfToMarkdown(null)).toBe("");
  });
});
