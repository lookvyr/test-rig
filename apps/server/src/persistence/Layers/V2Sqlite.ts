import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import { ServerConfig } from "../../config.ts";
import { holdServerOwnershipLock } from "../../serverOwnership.ts";
import { V2_MIGRATION_HEAD, runV2Migrations } from "../V2Migrations.ts";
import { initializeV2Database } from "../initializeV2Database.ts";

const setup = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // CLI sessions issue and revoke credentials through their own connection. Even a
    // projection read uses BEGIN IMMEDIATE, so wait for those short writes on both sides.
    yield* sql`PRAGMA busy_timeout = 5000`;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* runV2Migrations();
  }),
);

/** Separate V2 snapshot; callers supply the state directory, never the V1 filename. */
export const makeV2SqlitePersistenceLive = Effect.fn("makeV2SqlitePersistenceLive")(function* (
  stateDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(stateDirectory, { recursive: true });
  const filename = path.join(stateDirectory, "statev2.sqlite");
  yield* initializeV2Database(filename);
  return setup.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename })));
}, Layer.unwrap);

// Check a pre-existing file without creating it or a migration ledger. Importing
// a V1 database must happen before the first read/write open of statev2.sqlite.
const schemaReady = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables =
    yield* sql`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'effect_sql_migrations'`;
  if (tables.length === 0) return false;
  const [latest] = yield* sql<{
    id: number | null;
  }>`SELECT MAX(migration_id) AS id FROM effect_sql_migrations`;
  return (latest?.id ?? 0) >= V2_MIGRATION_HEAD;
});

/** Live CLI credentials use ordinary transactions. Only offline setup may import or migrate. */
export const layerCliConfig = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir, dbPath, serverRuntimeStatePath } = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const ready =
      (yield* fs.exists(dbPath)) &&
      (yield* schemaReady.pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })),
      ));
    if (!ready) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* holdServerOwnershipLock(serverRuntimeStatePath);
          yield* Layer.build(makeV2SqlitePersistenceLive(stateDir));
        }),
      );
    }

    return Layer.effectDiscard(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA busy_timeout = 5000`;
        yield* sql`PRAGMA foreign_keys = ON`;
      }),
    ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: dbPath })));
  }),
);

export const V2SqlitePersistenceMemory = setup.pipe(
  Layer.provideMerge(NodeSqliteClient.layerMemory()),
);
