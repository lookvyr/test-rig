import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { findCheckoutOwners, pathsAtCheckout } from "./worktreeOwners.ts";

it.layer(NodeServices.layer)("worktree ownership", (it) => {
  it.effect("keeps linked project folders and aliases, including a missing descendant", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped({ prefix: "ownership-" });
      const checkout = path.join(base, "task");
      const alias = path.join(base, "shortcut");
      yield* fs.makeDirectory(checkout);
      yield* fs.symlink(checkout, alias);
      const owners = yield* findCheckoutOwners(
        { fs, path },
        checkout,
        [
          { id: ThreadId.make("linked"), worktreePath: path.join(alias, "packages", "new") },
          { id: ThreadId.make("unrelated"), worktreePath: path.join(base, "task-2") },
          { id: ThreadId.make("dots"), worktreePath: path.join(checkout, "..hidden") },
          { id: ThreadId.make("local"), worktreePath: null },
        ],
        [
          {
            workspaceRoot: path.join(base, "main"),
            addedFolders: [{ name: "dependency", path: path.join(alias, "api") }],
          },
        ],
      );
      assert.deepEqual(
        owners.threads.map(({ id }) => id),
        ["linked", "dots"],
      );
      assert.isTrue(owners.projectUsesPath);
    }),
  );
  it.effect("propagates an uninspectable alias instead of declaring a checkout free", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped({ prefix: "ownership-" });
      const alias = path.join(base, "private");
      const denied = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "realPath",
        pathOrDescriptor: alias,
      });
      const check = pathsAtCheckout(
        {
          fs: {
            ...fs,
            realPath: (target) => (target === alias ? Effect.fail(denied) : fs.realPath(target)),
          },
          path,
        },
        base,
        [alias],
      );
      // Even the lexical match has to work when no realpath call is possible.
      assert.isTrue((yield* check).has(alias));
      const sibling = path.join(base, "other");
      yield* fs.makeDirectory(sibling);
      const error = yield* pathsAtCheckout(
        {
          fs: {
            ...fs,
            realPath: (target) => (target === alias ? Effect.fail(denied) : fs.realPath(target)),
          },
          path,
        },
        sibling,
        [alias],
      ).pipe(Effect.flip);
      assert.equal(error, denied);
    }),
  );
  it.effect("bounds path probes by distinct locations across two thousand thread bindings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "ownership-" });
      let probes = 0;
      const observed = {
        ...fs,
        realPath: (target: string) =>
          Effect.sync(() => {
            probes++;
            return target;
          }),
      };
      const threads = Array.from({ length: 2_000 }, (_, i) => ({
        id: ThreadId.make(`thread-${i}`),
        worktreePath: path.join(root, `checkout-${i % 20}`),
      }));
      const owners = yield* findCheckoutOwners(
        { fs: observed, path },
        path.join(root, "checkout-0"),
        threads,
        [],
      );
      assert.lengthOf(owners.threads, 100);
      assert.equal(probes, 20);
    }),
  );
});
