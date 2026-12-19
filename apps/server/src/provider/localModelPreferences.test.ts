import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  emptyModelPreferences,
  localModels,
  readLocalModelPreferences,
} from "./localModelPreferences.ts";

it.effect(
  "reads only local model preferences on demand, even with legacy or malformed settings",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "model-prefs-" });
      const file = path.join(directory, "client-settings.json");
      const read = readLocalModelPreferences(fs, file);
      assert.deepEqual(yield* read, emptyModelPreferences);
      for (const bad of ["{", "null", '{"favorites":[{"model":1}]}']) {
        yield* fs.writeFileString(file, bad);
        assert.deepEqual(yield* read, emptyModelPreferences);
      }
      const prefs =
        '{"favorites":[{"provider":"codex","model":"best"}],"providerModelPreferences":{"codex":{"hiddenModels":["old"],"modelOrder":["new"]}},"fontSizeCode":"private-unrelated"}';
      for (const settings of [prefs, `{"settings": ${prefs}}`]) {
        yield* fs.writeFileString(file, settings);
        assert.deepEqual(yield* read, {
          favorites: [{ provider: ProviderInstanceId.make("codex"), model: "best" }],
          providerModelPreferences: {
            [ProviderInstanceId.make("codex")]: { hiddenModels: ["old"], modelOrder: ["new"] },
          },
        });
      }
      yield* fs.writeFileString(file, "{}");
      assert.deepEqual(yield* read, emptyModelPreferences);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it("prioritizes visible favorites, custom models and exact slugs for the selected instance", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-01T00:00:00.000Z",
    slashCommands: [],
    skills: [],
    models: ["first", "old", "custom", "new"].map((slug) => ({
      slug,
      name: slug,
      isCustom: slug === "custom",
      capabilities: null,
      aliases: slug === "first" ? ["new"] : slug === "new" ? ["alias"] : [],
    })),
  };
  const preferences = {
    favorites: [
      { provider: instanceId, model: "old" },
      { provider: instanceId, model: "new" },
      { provider: ProviderInstanceId.make("codex-work"), model: "first" },
    ],
    providerModelPreferences: {
      [instanceId]: { hiddenModels: ["custom", "old"], modelOrder: ["custom"] },
    },
  };
  const result = localModels(provider, preferences);
  assert.deepEqual(
    result.visible.map((model) => model.slug),
    ["custom", "first", "new"],
  );
  assert.equal(result.preferred?.slug, "new");
  assert.equal(localModels(provider, { ...preferences, favorites: [] }).preferred?.slug, "custom");
  assert.equal(
    localModels(provider, { ...preferences, favorites: [{ provider: instanceId, model: "alias" }] })
      .preferred?.slug,
    "new",
  );
});
