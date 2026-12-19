import {
  BUILT_IN_THEME_IDS,
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  MAX_PUBLISHED_THEMES,
  OrchestratorMcpFailure,
  SIDEBAR_ROW_ITEMS,
  type ServerSettings,
  ThemeChange,
  sidebarRowLayoutProblem,
} from "@t3tools/contracts";
import { THEME_COLOR_ROLES } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  assertUnattendedCaller,
  newCommandId,
  readCaller,
  readMutationCaller,
  unavailable,
} from "../../threadAccess.ts";
import { ThemeToolkit } from "./tools.ts";

const decodeChange = Schema.decodeUnknownEffect(ThemeChange, { onExcessProperty: "error" });

const guide = [
  "Selections apply once per update in the server's web app and local desktop. A later local choice in Settings wins. Use standard for the default palette.",
  "To publish, give themeId plus theme with name, appearance (light or dark), and either both canvas and accent or named colors. Reusing the same published ID replaces its palette. Optional variants supplies the opposite mode's colors.",
  "Only hex colors are accepted. Custom CSS, URLs and background images are unavailable.",
  `Color roles: ${THEME_COLOR_ROLES.join(", ")}.`,
  `sidebarRowLayout replaces the layout of active, working and pinned cards. Place all items exactly once across top, middle, bottom and hidden: ${SIDEBAR_ROW_ITEMS.join(", ")}.`,
  "The title stays visible. Use title:wrap or title:truncate, environment:wide or environment:compact and branch:wide or branch:compact. agents shows the provider. diff shows changed lines. A spacer absorbs free space and may repeat up to six times.",
  'Add keep: ["middle", "bottom"] to reserve empty lines. Use {} for the standard layout. Status and actions stay available at the top. Settled and snoozed rows keep their compact form.',
].join("\n");

const access = Effect.fn("theme.access")(function* (write: boolean) {
  const { scope, caller } = yield* write ? readMutationCaller() : readCaller();
  const environment = yield* Environment.ServerEnvironment;
  if ((yield* environment.getDescriptor).environmentId !== scope.environmentId) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  }
  if (write) yield* assertUnattendedCaller(caller, "Theme changes");
  const settings = yield* Settings.ServerSettingsService;
  const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
  return { settings, current };
});

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

function problem(
  { themeId, theme, appearance, sidebarRowLayout }: ThemeChange,
  current: ServerSettings,
): string | null {
  if (themeId === undefined && theme !== undefined) return "Give a themeId to publish a palette.";
  if (themeId === undefined && appearance === undefined && sidebarRowLayout === undefined)
    return "Give a themeId, appearance, or sidebarRowLayout.";
  const published = current.environmentAppearance?.published ?? [];
  const exists = published.some(({ id }) => id === themeId);
  const builtIn = BUILT_IN_THEME_IDS.some((id) => id === themeId);
  if (themeId !== undefined && !theme && !exists && !builtIn)
    return "Choose a built-in or published theme ID from t3_theme_read.";
  if (theme) {
    if (builtIn) return "Give the palette a new ID. Built-in themes cannot be replaced.";
    if (!exists && published.length >= MAX_PUBLISHED_THEMES)
      return "The environment palette library is full. Update an existing palette.";
    if ((theme.canvas === undefined) !== (theme.accent === undefined))
      return "Provide both canvas and accent.";
    if (theme.canvas === undefined && !theme.colors)
      return "Give the palette colors or both canvas and accent.";
    if (theme.variants?.[theme.appearance])
      return "The base appearance uses colors. Only include the opposite appearance in variants.";
    for (const colors of [theme.colors, theme.variants?.light, theme.variants?.dark]) {
      if (Object.keys(colors ?? {}).some((key) => !THEME_COLOR_ROLES.some((role) => role === key)))
        return "Use only the named color roles from t3_theme_read.";
    }
  }
  return sidebarRowLayout === undefined ? null : sidebarRowLayoutProblem(sidebarRowLayout);
}

export const ThemeHandlersLive = ThemeToolkit.toLayer({
  t3_theme_read: ({ themeId }) =>
    Effect.gen(function* () {
      const { current } = yield* access(false);
      const state = current.environmentAppearance;
      const published = state?.published ?? [];
      const theme = published.find((item) => item.id === themeId)?.theme;
      if (themeId !== undefined && theme === undefined)
        return yield* invalid("No palette is published with this ID.");
      return {
        current: state?.selection?.id ?? "standard",
        appearance: state?.mode?.appearance ?? "system",
        sidebarRowLayout:
          current.sidebarRowLayout && Object.keys(current.sidebarRowLayout).length > 0
            ? current.sidebarRowLayout
            : DEFAULT_SIDEBAR_ROW_LAYOUT,
        builtIn: BUILT_IN_THEME_IDS,
        published: published.map(({ id, theme: entry }) => ({
          id,
          name: entry.name,
          hasCss: false,
          hasBackground: false,
        })),
        ...(theme === undefined ? {} : { theme }),
        guide,
      };
    }),
  t3_theme_set: (raw) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      return yield* executor.withLock(
        scope.threadId,
        Effect.gen(function* () {
          const { settings, current } = yield* access(true);
          const input = yield* decodeChange(raw).pipe(
            Effect.mapError(() =>
              invalid("Use only the theme and layout fields listed by t3_theme_read."),
            ),
          );
          const reason = problem(input, current);
          if (reason !== null) return yield* invalid(reason);
          const { themeId, theme, appearance, sidebarRowLayout } = input;
          const selection = {
            ...(themeId === undefined ? {} : { themeId }),
            ...(appearance === undefined ? {} : { appearance }),
          };
          // Build a fresh, narrowly typed patch. Never pass agent input directly
          // to the general settings writer, even for in-process toolkit calls.
          yield* settings
            .updateSettings({
              ...(themeId === undefined && appearance === undefined
                ? {}
                : {
                    applyTheme: {
                      ...selection,
                      ...(theme === undefined ? {} : { theme }),
                      revision: yield* newCommandId(),
                    },
                  }),
              ...(sidebarRowLayout === undefined ? {} : { sidebarRowLayout }),
            })
            .pipe(Effect.mapError(unavailable));
          return { ...selection, published: theme !== undefined };
        }),
      );
    }),
});
