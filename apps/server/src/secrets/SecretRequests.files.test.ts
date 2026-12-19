import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  type OrchestrationV2ServerCommand,
  type SecretRequestFields,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "./SecretRequests.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const threadId = ThreadId.make("thread-files");
const turnItemId = TurnItemId.make("turn-item:secret-request:file");
const projectId = ProjectId.make("project-1");

/** Runs `body` with a real secrets directory and a thread holding one request. */
const withFiles = <A, E>(
  delivery: "file" | undefined,
  body: (input: {
    readonly service: SecretRequests.SecretRequests["Service"];
    readonly stored: Map<string, Uint8Array>;
    readonly fs: FileSystem.FileSystem;
    readonly commands: Array<OrchestrationV2ServerCommand>;
    readonly restart: () => void;
    readonly filesDir: string;
  }) => Effect.Effect<A, E>,
  fields?: SecretRequestFields,
  failSecondRename = false,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const secretsDir = yield* fs.makeTempDirectoryScoped({ prefix: "secret-files-" });
    const stored = new Map<string, Uint8Array>();
    let secretStatus = "pending";
    let rootNodeId = "node-root";
    const commands: Array<OrchestrationV2ServerCommand> = [];
    let renames = 0;
    const dependencies = Layer.mergeAll(
      NodeCrypto.layer,
      NodeServices.layer,
      Layer.succeed(
        FileSystem.FileSystem,
        FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            fs.rename(failSecondRename && ++renames === 2 ? from + ".missing" : from, to),
        }),
      ),
      Layer.succeed(ServerConfig.ServerConfig, {
        secretsDir,
      } as ServerConfig.ServerConfig["Service"]),
      Layer.succeed(
        ServerSecretStore.ServerSecretStore,
        ServerSecretStore.ServerSecretStore.of({
          get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
          set: (name, value) => Effect.sync(() => void stored.set(name, value)),
          create: (name, value) => Effect.sync(() => void stored.set(name, value)),
          getOrCreateRandom: (name, bytes) =>
            Effect.sync(() => {
              const value = stored.get(name) ?? new Uint8Array(bytes).fill(7);
              stored.set(name, value);
              return value;
            }),
          remove: (name) => Effect.sync(() => void stored.delete(name)),
        }),
      ),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadRecords: () =>
          Effect.sync(
            () =>
              ({
                thread: { projectId },
                runs: [{ id: "run-1", rootNodeId, status: "running" }],
                turnItems: [
                  {
                    id: turnItemId,
                    threadId,
                    runId: "run-1",
                    nodeId: "node-root",
                    type: "secret_request",
                    label: "Pairing code",
                    reason: "Pairs the device.",
                    ...(delivery === undefined ? {} : { delivery }),
                    ...(fields === undefined ? {} : { fields }),
                    secretStatus,
                  },
                ],
              }) as never,
          ),
        dispatch: (command: OrchestrationV2ServerCommand) =>
          Effect.sync(() => {
            commands.push(command);
            if (command.type === "secret_request.record" && secretStatus === "pending") {
              secretStatus = command.secretStatus;
            }
            return {} as never;
          }),
      }),
    );
    return yield* Effect.gen(function* () {
      const service = yield* SecretRequests.SecretRequests;
      return yield* body({
        filesDir: `${secretsDir}/files`,
        service,
        stored,
        fs,
        commands,
        restart: () => {
          rootNodeId = "node:new-attempt";
        },
      });
    }).pipe(Effect.provide(SecretRequests.layer.pipe(Layer.provide(dependencies))));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const valuesOf = (stored: Map<string, Uint8Array>) =>
  [...stored.entries()]
    .filter(([name]) => name !== "secret-request-salt")
    .map(([, bytes]) => new TextDecoder().decode(bytes));

it.live("a file request moves its value to an owner-only file, once", () =>
  withFiles("file", ({ service, stored, fs }) =>
    Effect.gen(function* () {
      yield* service.answer({ threadId, turnItemId, answer: { type: "save", secret: "123456" } });
      const file = yield* service.saveToFile({ threadId, turnItemId });
      assert.equal(yield* fs.readFileString(file), "123456");
      const info = yield* fs.stat(file);
      assert.equal(info.mode & 0o777, 0o600);
      // The stored copy is gone, so no ref can hand the value out again.
      assert.isFalse(valuesOf(stored).some((value) => value.includes("123456")));
      // A retry gets the same file.
      assert.equal(yield* service.saveToFile({ threadId, turnItemId }), file);
    }),
  ),
);

it.live("a secretRef request cannot be written to a file", () =>
  withFiles(undefined, ({ service }) =>
    Effect.gen(function* () {
      yield* service.answer({ threadId, turnItemId, answer: { type: "save", secret: "ghp_x" } });
      const error = yield* service.saveToFile({ threadId, turnItemId }).pipe(Effect.flip);
      assert.equal(error.reason, "not_a_file_request");
    }),
  ),
);

it.live("a pasted value gets one file per retry key and never changes", () =>
  withFiles(undefined, ({ service, fs }) =>
    Effect.gen(function* () {
      const input = { threadId, requestNamespace: "session-1", requestKey: "key-1" };
      const file = yield* service.savePasted({ ...input, value: "first" });
      assert.equal(yield* fs.readFileString(file), "first");
      assert.equal(yield* service.savePasted({ ...input, value: "second" }), file);
      assert.equal(yield* fs.readFileString(file), "first");
      const other = yield* service.savePasted({
        ...input,
        requestNamespace: "session-2",
        value: "x",
      });
      assert.notEqual(other, file);
    }),
  ),
);

const group = [
  { name: "account", label: "Account", secret: false },
  { name: "passcode", label: "Passcode" },
  { name: "otp", label: "Verification code", optional: true },
];
const submitted = { account: "fixture@example.test", passcode: " test_only_3467 ", otp: "" };
it.live(
  "delivers grouped values in distinct private files and preserves only metadata in the thread",
  () =>
    withFiles(
      "file",
      ({ service, stored, fs, commands }) =>
        Effect.gen(function* () {
          yield* service.answer({
            threadId,
            turnItemId,
            answer: { type: "save", values: submitted },
          });
          assert.lengthOf(commands, 1);
          assert.deepInclude(commands[0], {
            fields: group,
            delivery: "file",
            secretStatus: "saved",
          });
          assert.notInclude(encodeJson(commands), submitted.account);
          assert.notInclude(encodeJson(commands), submitted.passcode);
          assert.isTrue(Option.isNone(yield* service.savedRef({ threadId, turnItemId })));
          assert.equal(
            (yield* service.saveToFile({ threadId, turnItemId }).pipe(Effect.flip)).reason,
            "not_a_file_request",
          );
          const files = yield* service.saveToFiles({ threadId, turnItemId });
          assert.deepEqual(Object.keys(files), ["account", "passcode"]);
          assert.notEqual(files.account, files.passcode);
          for (const key of ["account", "passcode"] as const) {
            const file = files[key]!;
            assert.equal(yield* fs.readFileString(file), submitted[key]);
            assert.equal((yield* fs.stat(file)).mode & 0o777, 0o600);
          }
          assert.deepEqual(valuesOf(stored), []);
          assert.deepEqual(yield* service.saveToFiles({ threadId, turnItemId }), files);
          yield* fs.remove(files.passcode!);
          assert.equal(
            (yield* service.saveToFiles({ threadId, turnItemId }).pipe(Effect.flip)).reason,
            "ref_unavailable",
          );
        }),
      group,
    ),
);
it.live(
  "rejects incomplete and unexpected answers before touching the store, including after a restart",
  () =>
    withFiles(
      "file",
      ({ service, stored, commands, restart }) =>
        Effect.gen(function* () {
          for (const answer of [
            { type: "save" as const, secret: "not-grouped" },
            { type: "save" as const, values: { account: "only one" } },
            { type: "save" as const, values: { ...submitted, unexpected: "extra" } },
            { type: "save" as const, values: { ...submitted, passcode: "" } },
          ]) {
            assert.equal(
              (yield* service.answer({ threadId, turnItemId, answer }).pipe(Effect.flip)).reason,
              "invalid_fields",
            );
          }
          restart();
          assert.equal(
            (yield* service
              .answer({ threadId, turnItemId, answer: { type: "save", values: submitted } })
              .pipe(Effect.flip)).reason,
            "agent_stopped",
          );
          assert.deepEqual(valuesOf(stored), []);
          assert.deepEqual(commands, []);
        }),
      group,
    ),
);
it.live("drops an undelivered group when its asking attempt is replaced", () =>
  withFiles(
    "file",
    ({ service, stored, restart }) =>
      Effect.gen(function* () {
        yield* service.answer({
          threadId,
          turnItemId,
          answer: { type: "save", values: submitted },
        });
        assert.lengthOf(valuesOf(stored), 1);
        restart();
        assert.equal(
          (yield* service.saveToFiles({ threadId, turnItemId }).pipe(Effect.flip)).reason,
          "agent_stopped",
        );
        assert.deepEqual(valuesOf(stored), []);
      }),
    group,
  ),
);

it.live("rolls back partially delivered files and retries from a single intact group", () =>
  withFiles(
    "file",
    ({ service, stored, fs, filesDir }) =>
      Effect.gen(function* () {
        yield* service.answer({
          threadId,
          turnItemId,
          answer: { type: "save", values: submitted },
        });
        const failure = yield* service.saveToFiles({ threadId, turnItemId }).pipe(Effect.flip);
        assert.equal(failure.reason, "store_failed");
        assert.notInclude(encodeJson(failure), submitted.passcode);
        assert.deepEqual(yield* fs.readDirectory(filesDir), []);
        assert.lengthOf(valuesOf(stored), 1);
        const retry = yield* service.saveToFiles({ threadId, turnItemId });
        assert.deepEqual(Object.keys(retry), ["account", "passcode"]);
        assert.deepEqual(valuesOf(stored), []);
        assert.equal((yield* fs.stat(filesDir)).mode & 0o777, 0o700);
        const expired = DateTime.toDateUtc(DateTime.subtract(yield* DateTime.now, { hours: 25 }));
        yield* fs.utimes(retry.account!, expired, expired);
        assert.equal(
          (yield* service.saveToFiles({ threadId, turnItemId }).pipe(Effect.flip)).reason,
          "ref_expired",
        );
      }),
    group,
    true,
  ),
);
it.live("keeps all submitted fields out of trace attributes and orchestration records", () =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    yield* withFiles(
      "file",
      ({ service, commands }) =>
        Effect.gen(function* () {
          yield* service.answer({
            threadId,
            turnItemId,
            answer: { type: "save", values: submitted },
          });
          yield* service.saveToFiles({ threadId, turnItemId });
          assert.notInclude(encodeJson(commands), submitted.account);
          assert.notInclude(encodeJson(commands), submitted.passcode);
        }),
      group,
    ).pipe(Effect.withTracer(tracer));
    const recorded = spans.flatMap((span) => [
      span.name,
      ...Array.from(span.attributes.values(), String),
    ]);
    assert.include(recorded, "SecretRequests.saveToFiles");
    assert.isFalse(
      recorded.some(
        (value) => value.includes(submitted.account) || value.includes(submitted.passcode),
      ),
    );
  }),
);
