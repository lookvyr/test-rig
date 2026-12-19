import { describe, expect, it } from "vite-plus/test";

import {
  searchableSetting,
  searchSettings,
  SETTINGS_SEARCH_ITEMS,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/connections",
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("finds the new design toggle", () => {
    expect(searchSettings("new design")[0]).toMatchObject({
      id: "new-design",
      to: "/settings/labs",
    });
  });
  it("finds both Tools library sections", () => {
    expect(searchSettings("MCP servers")[0]).toMatchObject({
      id: "mcp-servers",
      to: "/settings/tools",
    });
    expect(searchSettings("skills")[0]).toMatchObject({
      id: "skill-library",
      to: "/settings/tools",
    });
  });
  it("matches only setting titles", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("connections", ITEMS)).toEqual([]);
    expect(searchSettings("claude", ITEMS)).toEqual([]);
  });

  it("matches normalized title substrings", () => {
    expect(searchSettings("  WORD   WRAP  ", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("worktree").map((item) => item.id)).toEqual([
      "storage-worktrees-location",
      "storage-worktrees",
      "storage-worktree-keep-when",
      "worktree-branch-naming",
      "worktree-fast-checkout",
    ]);
    expect(searchSettings("worktree branch naming").map((item) => item.id)).toEqual([
      "worktree-branch-naming",
    ]);
  });

  it("keeps catalog order for multiple title matches", () => {
    expect(searchSettings("update", ITEMS).map((item) => item.id)).toEqual([
      "provider-updates",
      "automatic-updates",
    ]);
  });

  it("returns no results for an empty query", () => {
    expect(searchSettings("   ", ITEMS)).toEqual([]);
  });

  it("keeps catalog result ids unique", () => {
    const ids = SETTINGS_SEARCH_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("serves anchor props to panels from the catalog", () => {
    expect(searchableSetting("word-wrap")).toEqual({ id: "word-wrap", title: "Word wrap" });
    expect(searchableSetting("archive")).toEqual({ id: "archive", title: "Archived threads" });
  });

  it("finds device notification controls on General", () => {
    expect(searchSettings("thread notifications")[0]).toMatchObject({
      id: "thread-notifications",
      to: "/settings/general",
    });
    expect(searchSettings("in-app notifications")[0]).toMatchObject({
      id: "in-app-notifications",
      to: "/settings/general",
    });
  });

  it("routes rows that left General to their new pages", () => {
    expect(searchSettings("tool calls")[0]).toMatchObject({ to: "/settings/chat" });
    expect(searchSettings("snooze options")[0]).toMatchObject({ to: "/settings/threads" });
    expect(searchSettings("start from remote")[0]).toMatchObject({ to: "/settings/worktrees" });
    expect(searchSettings("background activity")[0]).toMatchObject({
      to: "/settings/maintenance",
    });
  });

  it("routes appearance settings to their current section", () => {
    expect(searchSettings("theme")[0]).toMatchObject({
      id: "theme",
      to: "/settings/appearance",
    });
    expect(searchSettings("word wrap")[0]).toMatchObject({
      id: "word-wrap",
      to: "/settings/appearance",
    });
    expect(searchSettings("environment identification")[0]).toMatchObject({
      id: "environment-identification",
      to: "/settings/appearance",
      targetId: "appearance-interface",
    });
  });
});
