/**
 * SecretRequests - secrets an agent asks the user for.
 *
 * The user's answer goes straight to the server's secret store under a
 * one-use SecretRef; orchestration only records the request and its status.
 * A tool that needs the value takes the ref and consumes it, so the value
 * is not included in orchestration records or the tool response.
 * A `file` request instead moves its value to an owner-only file for the
 * agent's own shell, and a secret the user pasted in chat goes straight to
 * such a file, with no card. Files are deleted after 24 hours.
 *
 * @module SecretRequests
 */
import {
  CommandId,
  SecretRef,
  SecretRequestError,
  secretRequestValues,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type SecretRequestAnswerInput,
  type ThreadId,
} from "@t3tools/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Session and secret references require synchronous HMAC.
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

const SECRET_REF_PREFIX = "secret-ref:";
/** Store name for a ref's value; refs are fixed-length hex, so names stay short and safe. */
const storeName = (ref: SecretRef) => `secret-request-${ref.slice(SECRET_REF_PREFIX.length)}`;
const REF_PATTERN = /^secret-ref:[0-9a-f]{32}$/;
/** A value nobody used within this long is dropped; the agent can ask again. */
const SECRET_REF_TTL_MS = 24 * 60 * 60 * 1000;
const STORE_NAME_PATTERN = /^(secret-request-[0-9a-f]{32})\.bin$/;
const FILE_NAME_PATTERN = /^[0-9a-f]{32}(\.partial)?$/;

/**
 * Each request has exactly one ref, derived from where it was asked. Its
 * length never depends on the thread id, so the store's file names stay
 * within filesystem limits, and the requesting tool finds it without a
 * second record. Unguessable without the server's own salt.
 */
const refFor = (salt: string, threadId: ThreadId, turnItemId: string) =>
  SecretRef.make(
    `${SECRET_REF_PREFIX}${NodeCrypto.createHmac("sha256", salt)
      .update(`${threadId}\u0000${turnItemId}`)
      .digest("hex")
      .slice(0, 32)}`,
  );

/** A ref's value, the project it was entered for, and when it was saved. */
const StoredSecret = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ projectId: Schema.String, value: Schema.String, savedAt: Schema.Number }),
    // Store the whole group in one atomic operation. A concurrent answer or
    // interrupted save must never combine fields from two submissions.
    Schema.Struct({
      projectId: Schema.String,
      values: Schema.Record(Schema.String, Schema.String),
      savedAt: Schema.Number,
    }),
  ]),
);

type SecretCard = Extract<OrchestrationV2TurnItem, { readonly type: "secret_request" }>;

function answerPayload(
  item: SecretCard,
  answer: Extract<SecretRequestAnswerInput["answer"], { readonly type: "save" }>,
) {
  if (item.fields === undefined)
    return "secret" in answer && answer.secret.length > 0 ? { value: answer.secret } : undefined;
  if (item.delivery !== "file" || !("values" in answer)) return undefined;
  const values = secretRequestValues(item.fields, answer.values);
  return values === undefined ? undefined : { values };
}
const encodeStored = Schema.encodeEffect(StoredSecret);
const decodeStored = Schema.decodeUnknownOption(StoredSecret);

export class SecretRequests extends Context.Service<
  SecretRequests,
  {
    /**
     * Answers a pending request in a thread. Saving stores the value under a
     * new ref that the requesting tool reads from the request's status.
     */
    readonly answer: (input: SecretRequestAnswerInput) => Effect.Effect<void, SecretRequestError>;
    /** The ref minted when this request was saved, for the tool that asked. */
    readonly savedRef: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<Option.Option<SecretRef>>;
    /**
     * Reads and deletes a ref's value. Fails for unknown or used refs, and
     * for refs entered in another project.
     */
    readonly consume: (input: {
      readonly ref: SecretRef;
      readonly projectId: ProjectId;
    }) => Effect.Effect<string, SecretRequestError>;
    /** Moves a saved `file` request's value to an owner-only file and returns its path. */
    readonly saveToFile: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<string, SecretRequestError>;
    /** Returns only per-field file paths, never a ref to the submitted group. */
    readonly saveToFiles: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<Readonly<Record<string, string>>, SecretRequestError>;
    /** Writes a secret the user pasted in chat to an owner-only file and returns its path. */
    readonly savePasted: (input: {
      readonly threadId: ThreadId;
      /** The provider session, so two sessions' retry keys never share a file. */
      readonly requestNamespace: string;
      readonly requestKey: string;
      readonly value: string;
    }) => Effect.Effect<string, SecretRequestError>;
  }
>()("t3/secrets/SecretRequests") {}

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  // Beside the store's own files so the same owner-only directory applies.
  const filesDir = path.join(config.secretsDir, "files");
  const storageLock = yield* Semaphore.make(1);
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;

  const salt = Buffer.from(
    yield* store.getOrCreateRandom("secret-request-salt", 32).pipe(Effect.orDie),
  ).toString("hex");

  const liveCard = Effect.fn("SecretRequests.liveCard")(function* (
    threadId: ThreadId,
    turnItemId: string,
  ) {
    const records = yield* threadManagement
      .getThreadRecords(threadId, ["runs", "turnItems"], {
        turnItemTypes: ["secret_request", "run_interrupt_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError(() => new SecretRequestError({ reason: "load_failed" })));
    const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
    if (
      item?.type !== "secret_request" ||
      item.threadId !== threadId ||
      item.runId === null ||
      item.nodeId === null
    )
      return yield* new SecretRequestError({ reason: "not_found" });
    const run = records.runs.find((candidate) => candidate.id === item.runId);
    if (
      run === undefined ||
      !ThreadManagementService.isActiveRun(run) ||
      run.rootNodeId !== item.nodeId ||
      records.thread.archivedAt != null ||
      records.thread.deletedAt != null ||
      records.turnItems.some(
        (row) => row.type === "run_interrupt_request" && row.runId === item.runId,
      )
    )
      return yield* new SecretRequestError({ reason: "agent_stopped" });
    return { item, projectId: records.thread.projectId, runId: run.id, nodeId: item.nodeId };
  });

  const answer: SecretRequests["Service"]["answer"] = (input) =>
    Effect.gen(function* () {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.thread_id": input.threadId,
        "secret_request.answer": input.answer.type,
      });
      const { item, projectId, runId, nodeId } = yield* liveCard(input.threadId, input.turnItemId);
      if (item.secretStatus !== "pending")
        return yield* new SecretRequestError({ reason: "already_answered" });
      // Serialize answers and use the store's atomic replacement, so failed saves can retry.
      if (input.answer.type === "save") {
        const payload = answerPayload(item, input.answer);
        if (payload === undefined)
          return yield* new SecretRequestError({ reason: "invalid_fields" });
        const encoded = yield* encodeStored({
          projectId,
          ...payload,
          savedAt: yield* Clock.currentTimeMillis,
        }).pipe(Effect.mapError(() => new SecretRequestError({ reason: "store_failed" })));
        yield* store
          .set(storeName(refFor(salt, input.threadId, item.id)), new TextEncoder().encode(encoded))
          .pipe(Effect.mapError(() => new SecretRequestError({ reason: "store_failed" })));
      }
      const secretStatus = input.answer.type === "save" ? "saved" : "declined";
      yield* threadManagement
        .dispatch({
          type: "secret_request.record",
          commandId: CommandId.make(`secret-request:${item.id}:${secretStatus}`),
          threadId: input.threadId,
          runId,
          nodeId,
          turnItemId: item.id,
          label: item.label,
          reason: item.reason,
          ...(item.url === undefined ? {} : { url: item.url }),
          ...(item.placeholder === undefined ? {} : { placeholder: item.placeholder }),
          ...(item.delivery === undefined ? {} : { delivery: item.delivery }),
          ...(item.fields === undefined ? {} : { fields: item.fields }),
          secretStatus,
        })
        .pipe(
          Effect.mapError(() => new SecretRequestError({ reason: "record_failed" })),
          // A failed record leaves the card pending; remove the unused value.
          Effect.tapError(() =>
            input.answer.type === "save"
              ? removeLogged(storeName(refFor(salt, input.threadId, item.id)))
              : Effect.void,
          ),
        );
      if (input.answer.type !== "save") return;
      // A request is answered once: if the agent's wait closed the card between
      // the checks above and this record, the record changed nothing. Nobody
      // will receive the ref, so the value is deleted rather than left to expire.
      const { item: card } = yield* liveCard(input.threadId, input.turnItemId).pipe(
        Effect.tapError(() => removeLogged(storeName(refFor(salt, input.threadId, item.id)))),
      );
      if (card?.type !== "secret_request" || card.secretStatus !== "saved") {
        yield* removeLogged(storeName(refFor(salt, input.threadId, item.id)));
        return yield* new SecretRequestError({ reason: "agent_stopped" });
      }
    }).pipe(
      Effect.uninterruptible,
      storageLock.withPermits(1),
      Effect.withSpan("SecretRequests.answer"),
    );

  const savedRef: SecretRequests["Service"]["savedRef"] = (input) =>
    Effect.gen(function* () {
      const ref = refFor(salt, input.threadId, input.turnItemId);
      const stored = yield* store.get(storeName(ref)).pipe(Effect.orElseSucceed(Option.none));
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      return Option.isSome(decoded) && "value" in decoded.value ? Option.some(ref) : Option.none();
    });

  /** Removes a stored value; a failure is logged, since the value is still on disk. */
  const removeLogged = (name: string) =>
    store.remove(name).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not delete a secret request value", {
          errorTag: error._tag,
        }).pipe(Effect.as(false)),
      ),
    );

  // get and remove are separate store calls; one consumer at a time keeps two
  // concurrent calls from both reading a ref before either deletes it.
  const consume: SecretRequests["Service"]["consume"] = (input) =>
    consumeRef(input).pipe(storageLock.withPermits(1), Effect.withSpan("SecretRequests.consume"));

  const consumeRef = (input: { readonly ref: SecretRef; readonly projectId: ProjectId }) =>
    Effect.gen(function* () {
      if (!REF_PATTERN.test(input.ref))
        return yield* new SecretRequestError({ reason: "invalid_ref" });
      const stored = yield* store
        .get(storeName(input.ref))
        .pipe(Effect.mapError(() => new SecretRequestError({ reason: "read_failed" })));
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      if (
        Option.isNone(decoded) ||
        !("value" in decoded.value) ||
        decoded.value.projectId !== input.projectId
      ) {
        return yield* new SecretRequestError({ reason: "ref_unavailable" });
      }
      if ((yield* Clock.currentTimeMillis) - decoded.value.savedAt > SECRET_REF_TTL_MS) {
        // The hourly sweep retries a removal that fails here.
        yield* removeLogged(storeName(input.ref));
        return yield* new SecretRequestError({ reason: "ref_expired" });
      }
      // One use: the value moves into whatever consumed it. If it cannot be
      // deleted, it is not handed out, so a ref is never used twice.
      if (!(yield* removeLogged(storeName(input.ref)))) {
        return yield* new SecretRequestError({ reason: "consume_failed" });
      }
      return decoded.value.value;
    });

  /** A live ref's value, left in the store. */
  const readRef = (input: { readonly ref: SecretRef; readonly projectId: ProjectId }) =>
    Effect.gen(function* () {
      const stored = yield* store
        .get(storeName(input.ref))
        .pipe(Effect.mapError(() => new SecretRequestError({ reason: "read_failed" })));
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      if (
        Option.isNone(decoded) ||
        !("value" in decoded.value) ||
        decoded.value.projectId !== input.projectId
      ) {
        return yield* new SecretRequestError({ reason: "ref_unavailable" });
      }
      if ((yield* Clock.currentTimeMillis) - decoded.value.savedAt > SECRET_REF_TTL_MS) {
        yield* removeLogged(storeName(input.ref));
        return yield* new SecretRequestError({ reason: "ref_expired" });
      }
      return decoded.value.value;
    });

  const writeSecretFile = (file: string, value: string) => {
    const partial = `${file}.partial`;
    return fileSystem.makeDirectory(filesDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(fileSystem.chmod(filesDir, 0o700)),
      Effect.andThen(fileSystem.remove(partial, { force: true })),
      // `wx` never follows or replaces an existing path.
      Effect.andThen(
        fileSystem.writeFile(partial, new TextEncoder().encode(value), { flag: "wx", mode: 0o600 }),
      ),
      Effect.andThen(fileSystem.rename(partial, file)),
      Effect.onError(() => fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
      Effect.mapError(() => new SecretRequestError({ reason: "store_failed" })),
    );
  };

  const fileExists = (file: string) =>
    fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));

  const saveToFile: SecretRequests["Service"]["saveToFile"] = (input) =>
    Effect.gen(function* () {
      const records = yield* threadManagement
        .getThreadRecords(input.threadId, ["turnItems"], {
          turnItemTypes: ["secret_request"],
          messageRoles: [],
        })
        .pipe(Effect.mapError(() => new SecretRequestError({ reason: "load_failed" })));
      const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
      // Only a card that told the user the agent's commands can read the value may write it out.
      if (
        item?.type !== "secret_request" ||
        item.secretStatus !== "saved" ||
        item.fields !== undefined ||
        item.delivery !== "file"
      ) {
        return yield* new SecretRequestError({ reason: "not_a_file_request" });
      }
      const ref = refFor(salt, input.threadId, item.id);
      const file = path.join(filesDir, ref.slice(SECRET_REF_PREFIX.length));
      // One use: the file counts as delivered only once the stored copy is gone. A retry with the
      // same clientRequestId gets the file the first call wrote and finishes that removal.
      const removeStored = removeLogged(storeName(ref)).pipe(
        Effect.flatMap((removed) =>
          removed ? Effect.succeed(file) : new SecretRequestError({ reason: "consume_failed" }),
        ),
      );
      if (yield* fileExists(file)) return yield* removeStored;
      // The stored value goes only after the file is complete, so a failed write can retry.
      const value = yield* readRef({ ref, projectId: records.thread.projectId });
      yield* writeSecretFile(file, value);
      return yield* removeStored;
    }).pipe(storageLock.withPermits(1), Effect.withSpan("SecretRequests.saveToFile"));

  const saveToFiles: SecretRequests["Service"]["saveToFiles"] = Effect.fn(
    "SecretRequests.saveToFiles",
  )(
    function* (input) {
      const { threadId, turnItemId } = input;
      const ref = refFor(salt, threadId, turnItemId);
      const name = storeName(ref);
      const { item, projectId } = yield* liveCard(threadId, turnItemId).pipe(
        Effect.tapError((error) =>
          error.reason === "agent_stopped" ? removeLogged(name) : Effect.void,
        ),
      );
      if (item.secretStatus !== "saved" || item.delivery !== "file" || item.fields === undefined)
        return yield* new SecretRequestError({ reason: "not_a_file_request" });
      const stored = yield* store
        .get(name)
        .pipe(Effect.mapError(() => new SecretRequestError({ reason: "read_failed" })));
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      const now = yield* Clock.currentTimeMillis;
      let values: Readonly<Record<string, string>> | undefined;
      if (Option.isSome(stored)) {
        if (
          Option.isNone(decoded) ||
          !("values" in decoded.value) ||
          decoded.value.projectId !== projectId
        )
          return yield* new SecretRequestError({ reason: "ref_unavailable" });
        if (now - decoded.value.savedAt > SECRET_REF_TTL_MS) {
          yield* removeLogged(name);
          return yield* new SecretRequestError({ reason: "ref_expired" });
        }
        values = secretRequestValues(item.fields, decoded.value.values);
        if (values === undefined)
          return yield* new SecretRequestError({ reason: "invalid_fields" });
      }
      const files: Array<readonly [string, string]> = [];
      const created: string[] = [];
      const fields = item.fields;
      return yield* Effect.gen(function* () {
        for (const field of fields) {
          if (values !== undefined && !Object.hasOwn(values, field.name)) continue;
          // HMAC names ensure a model-provided label is never used as a path.
          const fileRef = refFor(salt, threadId, `field\u0000${turnItemId}\u0000${field.name}`);
          const file = path.join(filesDir, fileRef.slice(SECRET_REF_PREFIX.length));
          if (values !== undefined) {
            const value = values[field.name];
            if (value === undefined)
              return yield* new SecretRequestError({ reason: "invalid_fields" });
            yield* writeSecretFile(file, value);
            created.push(file);
          } else {
            // A retry can only recover the original files while they are live.
            if (!(yield* fileExists(file))) {
              if (field.optional === true) continue;
              return yield* new SecretRequestError({ reason: "ref_unavailable" });
            }
            const stat = yield* fileSystem
              .stat(file)
              .pipe(Effect.mapError(() => new SecretRequestError({ reason: "read_failed" })));
            if (
              stat.type !== "File" ||
              !Option.exists(stat.mtime, (time) => now - time.getTime() <= SECRET_REF_TTL_MS)
            )
              return yield* new SecretRequestError({ reason: "ref_expired" });
          }
          files.push([field.name, file]);
        }
        if (files.length === 0) return yield* new SecretRequestError({ reason: "ref_unavailable" });
        yield* liveCard(threadId, turnItemId).pipe(
          Effect.tapError((error) =>
            error.reason === "agent_stopped" ? removeLogged(name) : Effect.void,
          ),
        );
        if (values !== undefined && !(yield* removeLogged(name)))
          return yield* new SecretRequestError({ reason: "consume_failed" });
        return Object.fromEntries(files);
      }).pipe(
        Effect.onError(() =>
          Effect.forEach(
            created,
            (file) =>
              fileSystem
                .remove(file, { force: true })
                .pipe(
                  Effect.catch(() =>
                    Effect.logWarning("Could not remove an undelivered secret file"),
                  ),
                ),
            { discard: true },
          ),
        ),
      );
    },
    (effect) => effect.pipe(Effect.uninterruptible, storageLock.withPermits(1)),
  );

  const savePasted: SecretRequests["Service"]["savePasted"] = (input) =>
    Effect.gen(function* () {
      const ref = refFor(
        salt,
        input.threadId,
        `pasted\u0000${input.requestNamespace}\u0000${input.requestKey}`,
      );
      const file = path.join(filesDir, ref.slice(SECRET_REF_PREFIX.length));
      // A retry with the same clientRequestId gets the file the first call wrote, unchanged, so a
      // command already holding that path never reads another value.
      if (yield* fileExists(file)) return file;
      yield* writeSecretFile(file, input.value);
      return file;
    }).pipe(storageLock.withPermits(1), Effect.withSpan("SecretRequests.savePasted"));

  /**
   * Drops values nobody used before they expired, so an agent that never
   * consumed its ref does not leave the user's secret on disk.
   */
  const sweepExpired = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const names = (yield* fileSystem.readDirectory(config.secretsDir)).flatMap((file) => {
      const match = STORE_NAME_PATTERN.exec(file);
      return match?.[1] === undefined ? [] : [match[1]];
    });
    let removed = 0;
    for (const name of names) {
      const read = yield* store.get(name).pipe(Effect.result);
      if (read._tag === "Failure") {
        yield* Effect.logWarning("Could not read a secret request during expiry cleanup");
        continue;
      }
      const stored = read.success;
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      if (Option.isSome(decoded) && now - decoded.value.savedAt <= SECRET_REF_TTL_MS) continue;
      if (yield* removeLogged(name)) removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "secret_request.expired_removed": removed });
  }).pipe(
    storageLock.withPermits(1),
    Effect.catchCause(() => Effect.logWarning("Could not sweep expired secret refs")),
    Effect.withSpan("SecretRequests.sweepExpired"),
  );
  const sweepExpiredFiles = Effect.gen(function* () {
    if (!(yield* fileExists(filesDir))) return;
    const now = yield* Clock.currentTimeMillis;
    let removed = 0;
    for (const name of yield* fileSystem.readDirectory(filesDir)) {
      if (!FILE_NAME_PATTERN.test(name)) continue;
      const file = path.join(filesDir, name);
      const { mtime } = yield* fileSystem.stat(file);
      if (Option.exists(mtime, (time) => now - time.getTime() <= SECRET_REF_TTL_MS)) continue;
      yield* fileSystem.remove(file);
      removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "secret_request.expired_files_removed": removed });
  }).pipe(
    storageLock.withPermits(1),
    Effect.catchCause(() => Effect.logWarning("Could not sweep expired secret files")),
    Effect.withSpan("SecretRequests.sweepExpiredFiles"),
  );
  const sweep = Effect.andThen(sweepExpired, sweepExpiredFiles);
  // Once at startup, then hourly; a value lingers at most an hour past expiry.
  yield* sweep;
  yield* sweep.pipe(Effect.delay("1 hour"), Effect.repeat(Schedule.forever), Effect.forkScoped);

  return SecretRequests.of({ answer, savedRef, consume, saveToFile, saveToFiles, savePasted });
});

export const layer = Layer.effect(SecretRequests, make);
