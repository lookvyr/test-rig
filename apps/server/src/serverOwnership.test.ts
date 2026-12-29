import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "./config.ts";
import { layerCliConfig, makeV2SqlitePersistenceLive } from "./persistence/Layers/V2Sqlite.ts";
import * as NodeSqliteClient from "./persistence/NodeSqliteClient.ts";
import { runV2Migrations, V2_MIGRATION_HEAD } from "./persistence/V2Migrations.ts";
import {
  acquireServerOwnership,
  holdServerOwnershipLock,
  legacyOwnerStartedBeforeRecord,
} from "./serverOwnership.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
  readPersistedServerRuntimeState,
} from "./serverRuntimeState.ts";

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const configLayer = () =>
  ServerConfig.layerTest(process.cwd(), { prefix: "test-rig-owner-" }).pipe(
    Layer.provideMerge(platform),
  );

it.effect(
  "holds the directory from before publication until cleanup, including failed startup",
  () =>
    Effect.gen(function* () {
      const { serverRuntimeStatePath: path, dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const state = yield* makePersistedServerRuntimeState({
        config: { host: undefined, devUrl: undefined },
        port: 3434,
      });
      const result = yield* Effect.scoped(
        Effect.gen(function* () {
          const owner = yield* acquireServerOwnership(path);
          const denied = yield* Effect.scoped(acquireServerOwnership(path)).pipe(Effect.flip);
          assert.equal(denied._tag, "ServerAlreadyRunningError");
          yield* owner.publish(state);
          const record = Option.getOrThrow(yield* readPersistedServerRuntimeState(path));
          assert.isString(record.ownerId);
          const offline = yield* Effect.scoped(holdServerOwnershipLock(path)).pipe(Effect.flip);
          assert.equal(offline._tag, "ServerAlreadyRunningError");
          assert.deepEqual(Option.getOrThrow(yield* readPersistedServerRuntimeState(path)), record);
          return yield* Effect.fail("startup failed");
        }),
      ).pipe(Effect.flip);
      assert.equal(result, "startup failed");
      assert.isTrue(Option.isNone(yield* readPersistedServerRuntimeState(path)));
      assert.isFalse(yield* fs.exists(dbPath));
      yield* Effect.scoped(acquireServerOwnership(path));
    }).pipe(Effect.provide(configLayer())),
);

it.effect("a previous owner's finalizer never erases a replacement runtime record", () =>
  Effect.gen(function* () {
    const { serverRuntimeStatePath: path } = yield* ServerConfig.ServerConfig;
    const state = yield* makePersistedServerRuntimeState({
      config: { host: undefined, devUrl: undefined },
      port: 3434,
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const owner = yield* acquireServerOwnership(path);
        yield* owner.publish(state);
        yield* persistServerRuntimeState({ path, state: { ...state, ownerId: "replacement" } });
      }),
    );
    assert.equal(
      Option.getOrThrow(yield* readPersistedServerRuntimeState(path)).ownerId,
      "replacement",
    );
  }).pipe(Effect.provide(configLayer())),
);

it.effect("a live pre-lock server prevents both startup and offline database creation", () =>
  Effect.gen(function* () {
    const { serverRuntimeStatePath: path, dbPath } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const state = yield* makePersistedServerRuntimeState({
      config: { host: undefined, devUrl: undefined },
      port: 3434,
    });
    // TestClock starts in 1970. Use a timestamp after this real process began.
    yield* persistServerRuntimeState({
      path,
      state: { ...state, startedAt: "2100-01-01T00:00:00Z" },
    });
    const denied = yield* Effect.scoped(acquireServerOwnership(path)).pipe(Effect.flip);
    assert.equal(denied._tag, "ServerAlreadyRunningError");
    const cli = yield* Effect.scoped(Layer.build(layerCliConfig)).pipe(Effect.flip);
    assert.equal(cli._tag, "ServerAlreadyRunningError");
    assert.isFalse(yield* fs.exists(dbPath));
    yield* persistServerRuntimeState({ path, state: { ...state, pid: 0 } });
    yield* Effect.scoped(acquireServerOwnership(path));
  }).pipe(Effect.provide(configLayer())),
);

it("recognizes reused PIDs and treats unavailable process start times conservatively", () => {
  const stamp = Date.parse("2026-03-05T12:00:01Z");
  assert.isTrue(legacyOwnerStartedBeforeRecord(undefined, stamp, "darwin"));
  assert.isTrue(legacyOwnerStartedBeforeRecord("unavailable", stamp, "win32"));
  assert.isTrue(legacyOwnerStartedBeforeRecord("Thu Mar  5 12:00:01 2026", stamp, "darwin"));
  assert.isFalse(legacyOwnerStartedBeforeRecord("Thu Mar  5 12:00:04 2026", stamp, "linux"));
  assert.isFalse(legacyOwnerStartedBeforeRecord("2026-03-05T12:00:04.000Z", stamp, "win32"));
});

const migrationHead = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    latest: number;
  }>`SELECT MAX(migration_id) AS latest FROM effect_sql_migrations`;
  return row?.latest;
});

it.effect(
  "only migrates offline, then permits normal authenticated CLI storage with a live owner",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const connection = NodeSqliteClient.layer({ filename: config.dbPath });
      yield* runV2Migrations({ toMigrationInclusive: V2_MIGRATION_HEAD - 1 }).pipe(
        Effect.provide(connection),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* acquireServerOwnership(config.serverRuntimeStatePath);
          const denied = yield* migrationHead.pipe(Effect.provide(layerCliConfig), Effect.flip);
          assert.equal(denied._tag, "ServerAlreadyRunningError");
          assert.equal(
            yield* migrationHead.pipe(Effect.provide(connection)),
            V2_MIGRATION_HEAD - 1,
          );
        }),
      );
      assert.equal(yield* migrationHead.pipe(Effect.provide(layerCliConfig)), V2_MIGRATION_HEAD);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* acquireServerOwnership(config.serverRuntimeStatePath);
          yield* Layer.build(makeV2SqlitePersistenceLive(config.stateDir));
          assert.equal(
            yield* migrationHead.pipe(Effect.provide(layerCliConfig)),
            V2_MIGRATION_HEAD,
          );
        }),
      );
    }).pipe(Effect.provide(configLayer())),
);

it.effect("a lock in another home cannot block this server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const first = yield* fs.makeTempDirectoryScoped();
    const second = yield* fs.makeTempDirectoryScoped();
    yield* acquireServerOwnership(path.join(first, "server-runtime.json"));
    yield* acquireServerOwnership(path.join(second, "server-runtime.json"));
  }).pipe(Effect.scoped, Effect.provide(platform)),
);
