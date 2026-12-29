import * as Sqlite from "@t3tools/shared/nodeSqliteClient";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export const layer = Sqlite.layer;

export const layerConfig = (config: Config.Wrap<Sqlite.SqliteClientConfig>) =>
  Layer.unwrap(Config.unwrap(config).pipe(Effect.map(layer)));

export const layerMemory = (
  config: Omit<Sqlite.SqliteClientConfig, "filename" | "readonly"> = {},
) => layer({ ...config, filename: ":memory:", readonly: false });
