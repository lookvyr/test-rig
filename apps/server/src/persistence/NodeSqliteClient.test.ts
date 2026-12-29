import { assert, it } from "@effect/vitest";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqliteClient from "./NodeSqliteClient.ts";

// Driver behavior (including lock contention and rollback) lives with the shared adapter.
it.effect("builds an isolated, writable in-memory database for each layer", () =>
  Effect.gen(function* () {
    const write = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE sample (n INTEGER)`;
      yield* sql`INSERT INTO sample VALUES (42)`;
      assert.deepEqual(yield* sql`SELECT n FROM sample`.values, [[42]]);
    });
    yield* write.pipe(Effect.provide(SqliteClient.layerMemory()));
    yield* write.pipe(Effect.provide(SqliteClient.layerMemory()));
    yield* write.pipe(
      Effect.provide(SqliteClient.layerConfig({ filename: Config.succeed(":memory:") })),
    );
  }),
);
