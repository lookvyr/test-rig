import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";
import { makeV2SqlitePersistenceLive } from "./V2Sqlite.ts";

it.effect(
  "the live server waits for concurrent CLI credential writes even on projection transactions",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "workflow-cli-concurrency-" });
      const rows = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(sql<{ timeout: number }>`PRAGMA busy_timeout`);
      }).pipe(Effect.provide(makeV2SqlitePersistenceLive(directory)));
      expect(rows[0]?.timeout).toBe(5000);
    }).pipe(Effect.provide(NodeServices.layer)),
);
