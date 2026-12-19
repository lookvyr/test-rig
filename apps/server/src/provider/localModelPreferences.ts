import { ClientSettingsSchema, type ServerProvider } from "@t3tools/contracts";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

// Keep the desktop's existing settings authoritative. No settings are copied to
// another device or into server settings, and no other client fields are decoded.
const LocalModelPreferences = Schema.Struct({
  favorites: ClientSettingsSchema.fields.favorites,
  providerModelPreferences: ClientSettingsSchema.fields.providerModelPreferences,
});
export type LocalModelPreferences = typeof LocalModelPreferences.Type;
const decodePreferences = Schema.decodeEffect(
  fromLenientJson(
    Schema.Union([
      Schema.Struct({ settings: LocalModelPreferences }), // legacy desktop wrapper
      LocalModelPreferences,
    ]),
  ),
);
export const emptyModelPreferences: LocalModelPreferences = {
  favorites: [],
  providerModelPreferences: {},
};

export function readLocalModelPreferences(fileSystem: FileSystem.FileSystem, settingsPath: string) {
  return fileSystem.readFileString(settingsPath).pipe(
    Effect.flatMap(decodePreferences),
    Effect.map((document) => ("settings" in document ? document.settings : document)),
    // The desktop may not be installed or configured yet. Do not log private
    // settings payloads, including on decode failures.
    Effect.orElseSucceed(() => emptyModelPreferences),
  );
}

/** Match the model picker, including custom models and legacy favorite aliases. */
export function localModels(provider: ServerProvider, preferences: LocalModelPreferences) {
  const selection = preferences.providerModelPreferences[provider.instanceId];
  const order = selection?.modelOrder ?? [];
  const rank = new Map(order.map((slug, index) => [slug, index]));
  const visible = provider.models
    .filter((model) => model.isCustom || !selection?.hiddenModels.includes(model.slug))
    .toSorted((a, b) => (rank.get(a.slug) ?? order.length) - (rank.get(b.slug) ?? order.length));
  const favorites = new Set<string>();
  for (const favorite of preferences.favorites) {
    if (favorite.provider !== provider.instanceId) continue;
    const exact = provider.models.find((model) => model.slug === favorite.model);
    const matched =
      exact ?? provider.models.find((model) => model.aliases?.includes(favorite.model));
    if (matched) favorites.add(matched.slug);
  }
  const preferred = visible.find((model) => favorites.has(model.slug)) ?? visible[0];
  return { visible, favorites, preferred };
}
