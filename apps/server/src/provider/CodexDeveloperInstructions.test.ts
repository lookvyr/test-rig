import * as NodeAssert from "node:assert/strict";

import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  codexContextEntries,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";
import {
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_SECTIONS,
} from "./T3OrchestrationInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "gpt-5.3-codex", reasoningEffort: "high" },
    { model: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([
      [true, false],
      [false, false],
      [{ browser: true, device: false }, true],
      [{ browser: false, device: false }, true],
    ] as const)(
      "keeps every entry within Codex's per-entry cap (tools %j, side chat %j)",
      (availability, sideChat) => {
        const context = buildCodexAdditionalContext(
          { ...runtime, tools: { githubEnabled: true, jiraEnabled: true, subagent: sideChat } },
          availability,
          sideChat,
        );

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });

  it("delivers all orchestration sections in authored order when keys are sorted", () => {
    const context = buildCodexAdditionalContext({
      model: "gpt-5.3-codex",
      reasoningEffort: "high",
    });
    const sections = Object.keys(context)
      .filter((key) => key.startsWith("test_rig_orchestration_"))
      .sort()
      .map((key) => context[key]!);

    NodeAssert.deepEqual(
      sections,
      T3_CODE_ORCHESTRATION_SECTIONS.map((value) => ({ kind: "application", value })),
    );
    NodeAssert.equal(
      sections.map((entry) => entry.value).join("\n\n"),
      T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),
    );
  });
});

describe("codexContextEntries", () => {
  it("splits a large catalogue at line boundaries into entries under the cap, in order", () => {
    const lines = Array.from(
      { length: 40 },
      (_, index) => `- "$test-rig:skill-${index}": ${"description ".repeat(20)}`,
    );
    const text = ["## Test Rig skill library", ...lines].join("\n");
    const entries = codexContextEntries("test_rig_skill_library", text);
    const keys = Object.keys(entries);

    NodeAssert.ok(keys.length > 1);
    NodeAssert.deepEqual(keys, keys.toSorted());
    for (const entry of Object.values(entries)) {
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
    }
    NodeAssert.equal(
      Object.values(entries)
        .map((entry) => entry.value)
        .join("\n"),
      text,
    );
  });

  it("cuts a single over-long line on a code point boundary without losing text", () => {
    const line = "🦊".repeat(1_500);
    const entries = Object.values(codexContextEntries("skills", `head\n${line}`));

    for (const entry of entries) {
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
      NodeAssert.ok(!entry.value.includes("�"));
    }
    NodeAssert.equal(
      entries
        .map((entry) => entry.value)
        .join("")
        .replace("head", "head\n"),
      `head\n${line}`,
    );
  });

  it("keeps a small catalogue as one entry", () => {
    NodeAssert.deepEqual(codexContextEntries("skills", "one\ntwo"), {
      skills_01: { kind: "application", value: "one\ntwo" },
    });
  });
});
