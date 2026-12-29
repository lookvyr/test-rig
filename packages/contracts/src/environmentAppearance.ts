import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const BUILT_IN_THEME_IDS = [
  "standard",
  "t3-chat",
  "grove",
  "ocean",
  "ember",
  "iris",
] as const;
export const MAX_PUBLISHED_THEMES = 16;
export const ThemeAppearanceMode = Schema.Literals(["system", "dark", "light"]);
export const EnvironmentThemeId = Schema.String.check(
  Schema.isPattern(/^(?!(?:system|light|dark)$)[a-z0-9][a-z0-9-]{0,47}$/u),
);
const hex = Schema.String.check(
  Schema.isPattern(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u),
);
const colors = Schema.Record(Schema.String, hex).check(
  Schema.makeFilter((entries) => {
    const keys = Object.keys(entries);
    return (
      (keys.length > 0 &&
        keys.length <= 64 &&
        keys.every((role) => /^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(role))) ||
      "Use 1 to 64 named theme color roles."
    );
  }),
);
/**
 * The Test Rig editor accepts color palettes. No URLs, scripts, external
 * resources, native paths or custom CSS can be installed through this channel.
 */
export const EnvironmentThemeFile = Schema.Struct({
  version: Schema.optionalKey(Schema.Literal(1)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(48), Schema.isPattern(/^[^\p{Cc}]+$/u)),
  appearance: Schema.Literals(["light", "dark"]),
  canvas: Schema.optionalKey(hex),
  accent: Schema.optionalKey(hex),
  colors: Schema.optionalKey(colors),
  variants: Schema.optionalKey(
    Schema.Struct({
      light: Schema.optionalKey(colors),
      dark: Schema.optionalKey(colors),
    }),
  ),
});
export type EnvironmentThemeFile = typeof EnvironmentThemeFile.Type;

export const SIDEBAR_ROW_ITEMS = [
  "title",
  "projectIcon",
  "projectName",
  "environment",
  "branch",
  "terminals",
  "pullRequest",
  "agents",
  "subagents",
  "time",
  "diff",
] as const;
export const DEFAULT_SIDEBAR_ROW_LAYOUT = {
  top: ["projectIcon", "projectName", "spacer", "time"],
  middle: ["title"],
  bottom: [
    "branch:wide",
    "spacer",
    "terminals",
    "pullRequest",
    "diff",
    "environment:compact",
    "agents",
  ],
  hidden: ["subagents"],
} as const;
export type SidebarRowLayout = Readonly<Record<string, readonly string[]>>;

/** Rows are rendered as named slots. Empty input restores the stock card. */
export function sidebarRowLayoutProblem(layout: SidebarRowLayout): string | null {
  if (Object.keys(layout).length === 0) return null;
  const seen = new Set<string>();
  let spacers = 0;
  for (const [line, values] of Object.entries(layout)) {
    if (line === "keep") {
      if (
        values.length !== 0 &&
        !(values.length === 2 && values.includes("middle") && values.includes("bottom"))
      )
        return 'Use [] or ["middle", "bottom"] for keep.';
      continue;
    }
    if (!["top", "middle", "bottom", "hidden"].includes(line))
      return "Use top, middle, bottom, hidden and optional keep.";
    for (const value of values) {
      if (value === "spacer") {
        if (++spacers > 6) return "Use at most six spacers.";
        continue;
      }
      const [id = "", form, extra] = value.split(":");
      const supported = SIDEBAR_ROW_ITEMS.some((item) => item === id);
      const validForm =
        form === undefined ||
        (id === "title"
          ? ["truncate", "wrap"].includes(form)
          : (id === "branch" || id === "environment") && ["wide", "compact"].includes(form));
      if (!supported || !validForm || extra !== undefined)
        return `Unknown sidebar item or form "${value}".`;
      if (id === "title" && line === "hidden") return "The thread title must stay visible.";
      if (seen.has(id)) return `Place "${id}" only once.`;
      seen.add(id);
    }
  }
  const missing = SIDEBAR_ROW_ITEMS.filter((id) => !seen.has(id));
  return missing.length
    ? `Place each remaining item on a line or in hidden: ${missing.join(", ")}.`
    : null;
}
export const SidebarRowLayout = Schema.Record(
  Schema.String,
  Schema.Array(Schema.String.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(20)),
).check(Schema.makeFilter((value) => sidebarRowLayoutProblem(value) ?? true));

export const ThemeChange = Schema.Struct({
  themeId: Schema.optionalKey(EnvironmentThemeId),
  theme: Schema.optionalKey(EnvironmentThemeFile),
  appearance: Schema.optionalKey(ThemeAppearanceMode),
  sidebarRowLayout: Schema.optionalKey(SidebarRowLayout),
});
export type ThemeChange = typeof ThemeChange.Type;

/** Separate revisions let users change their local selection after a request
 * without an unrelated layout or appearance change restoring the old choice. */
export const EnvironmentAppearance = Schema.Struct({
  selection: Schema.optionalKey(
    Schema.Struct({ id: EnvironmentThemeId, revision: TrimmedNonEmptyString }),
  ),
  mode: Schema.optionalKey(
    Schema.Struct({ appearance: ThemeAppearanceMode, revision: TrimmedNonEmptyString }),
  ),
  published: Schema.Array(
    Schema.Struct({ id: EnvironmentThemeId, theme: EnvironmentThemeFile }),
  ).check(Schema.isMaxLength(MAX_PUBLISHED_THEMES)),
});
export type EnvironmentAppearance = typeof EnvironmentAppearance.Type;
