import {
  BUILT_IN_THEME_IDS,
  type EnvironmentAppearance,
  type EnvironmentId,
  type EnvironmentThemeFile,
} from "@t3tools/contracts";
import {
  createManagedThemeColors,
  getThemeDefinition,
  installCustomTheme,
  parseThemeFile,
  THEME_FILE_VERSION,
  updateCustomTheme,
  type ThemePreferenceMode,
} from "./themePalette";

function installPalette(storage: Storage, key: string, id: string, theme: EnvironmentThemeFile) {
  // Never replace an independently installed palette with a matching name.
  // Keep local edits too: a changed palette gets its own copy on republish.
  const existingId = storage.getItem(key);
  const existing = existingId?.startsWith("test-rig-") ? getThemeDefinition(existingId) : null;
  const replace =
    existing !== null && storage.getItem(`${key}:installed`) === JSON.stringify(existing);
  const base = `test-rig-${id.slice(0, 30)}`;
  let localId = base;
  if (replace) localId = existing.id;
  else {
    let sequence = 1;
    while (getThemeDefinition(localId)) localId = `${base}-${sequence++}`;
  }
  const generated =
    theme.canvas && theme.accent
      ? createManagedThemeColors(theme.appearance, theme.canvas, theme.accent)
      : {};
  const palette = parseThemeFile({
    id: localId,
    name: theme.name,
    appearance: theme.appearance,
    version: THEME_FILE_VERSION,
    colors: { ...generated, ...theme.colors },
    ...(theme.variants ? { variants: theme.variants } : {}),
  });
  if (replace) updateCustomTheme(palette);
  else installCustomTheme(palette);
  storage.setItem(key, localId);
  storage.setItem(`${key}:installed`, JSON.stringify(palette));
  return localId;
}

/** A server change is a one-time choice, never a policy that overrides later
 * changes made through Settings on this client. */
export function applyEnvironmentAppearance(input: {
  environmentId: EnvironmentId;
  state: EnvironmentAppearance;
  storage: Storage;
  setTheme: (id: string) => boolean;
  setAppearanceMode: (mode: ThemePreferenceMode) => boolean;
}) {
  const { environmentId, state, storage, setTheme, setAppearanceMode } = input;
  const base = `test-rig:appearance:${environmentId}`;
  const { selection, mode } = state;
  if (selection && storage.getItem(`${base}:theme`) !== selection.revision) {
    const file = state.published.find((entry) => entry.id === selection.id)?.theme;
    const builtIn = BUILT_IN_THEME_IDS.some((id) => id === selection.id);
    if (!builtIn && !file) throw new Error("The selected environment palette is missing.");
    const id =
      file && !builtIn
        ? installPalette(storage, `${base}:palette:${selection.id}`, selection.id, file)
        : selection.id === "standard"
          ? "system"
          : selection.id;
    if (!setTheme(id)) throw new Error("Unable to apply the environment theme.");
    storage.setItem(`${base}:theme`, selection.revision);
  }
  if (mode && storage.getItem(`${base}:mode`) !== mode.revision) {
    if (!setAppearanceMode(mode.appearance))
      throw new Error("Unable to update the appearance mode.");
    storage.setItem(`${base}:mode`, mode.revision);
  }
}
