import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, type EnvironmentAppearance } from "@t3tools/contracts";
import { applyEnvironmentAppearance } from "./environmentAppearance";
import {
  getCustomThemes,
  getThemeDefinition,
  installCustomTheme,
  invalidateCustomThemes,
  parseThemeFile,
  updateCustomTheme,
} from "./themePalette";

const values = new Map<string, string>();
const storage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
} as unknown as Storage;
const theme = {
  appearance: "dark" as const,
  name: "Review",
  canvas: "#202534",
  accent: "#66AAFF",
  colors: { sidebar: "#1d3043" },
};
const setTheme = vi.fn<(id: string) => boolean>(() => true);
const setAppearanceMode = vi.fn<(id: string) => boolean>(() => true);
const apply = (state: EnvironmentAppearance, id = "primary") =>
  applyEnvironmentAppearance({
    environmentId: EnvironmentId.make(id),
    storage,
    state,
    setTheme,
    setAppearanceMode,
  });
beforeEach(() => {
  vi.stubGlobal("window", { localStorage: storage });
  values.clear();
  vi.clearAllMocks();
  invalidateCustomThemes();
});
afterEach(() => {
  vi.unstubAllGlobals();
  invalidateCustomThemes();
});

it("applies independent selections once per server and preserves subsequent local choices", () => {
  const selected = { id: "ocean", revision: "one" };
  apply({ published: [], selection: selected, mode: { appearance: "dark", revision: "two" } });
  apply({ published: [], selection: selected, mode: { appearance: "dark", revision: "two" } });
  apply({ published: [], selection: selected, mode: { appearance: "system", revision: "three" } });
  expect(setTheme).toHaveBeenCalledExactlyOnceWith("ocean");
  expect(setAppearanceMode.mock.calls).toEqual([["dark"], ["system"]]);
  apply({ published: [], selection: selected }, "second");
  expect(setTheme).toHaveBeenCalledTimes(2);
  apply({ published: [], selection: { id: "standard", revision: "four" } });
  expect(setTheme).toHaveBeenLastCalledWith("system");
});

it("installs generated palettes, replaces only owned copies and preserves local edits", () => {
  const original = installCustomTheme(
    parseThemeFile({ version: 1, id: "test-rig-review", ...theme }),
  );
  const update = (revision: string, name: string) =>
    apply({
      selection: { id: "review", revision },
      published: [{ id: "review", theme: { ...theme, name } }],
    });
  update("one", "Night");
  const id = setTheme.mock.calls[0]![0];
  expect(id).not.toBe(original.id);
  expect(getThemeDefinition(id)?.colors.sidebar).toBe("#1d3043");
  update("two", "New palette");
  expect(getCustomThemes()).toHaveLength(2);
  expect(getThemeDefinition(id)?.label).toEqual("New palette");
  updateCustomTheme({ ...getThemeDefinition(id)!, label: "My edit" });
  update("three", "Another palette");
  expect(getCustomThemes()).toHaveLength(3);
  expect(getThemeDefinition(id)?.label).toEqual("My edit");
  expect(getThemeDefinition(original.id)).toEqual(original);
});

it("retries a failed preference write and refuses unrecognized palettes", () => {
  setTheme.mockReturnValueOnce(false);
  const selected = { published: [], selection: { id: "ocean", revision: "one" } };
  expect(() => apply(selected)).toThrow();
  apply(selected);
  expect(setTheme).toHaveBeenCalledTimes(2);
  expect(() => apply({ published: [], selection: { id: "missing", revision: "two" } })).toThrow();
  expect(setTheme).toHaveBeenCalledTimes(2);
});
