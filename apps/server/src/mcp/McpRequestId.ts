import { CommandId, OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";

const encodeParts = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

/** Keep the caller, operation and key distinct even when values contain separators. */
export const requestDigest = Effect.fn("mcp.requestDigest")(function* (
  parts: ReadonlyArray<string>,
) {
  const crypto = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(yield* encodeParts(parts).pipe(Effect.orDie));
  return yield* crypto.digest(Digest.sha256, bytes).pipe(
    Effect.map(Hex.encode),
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The request identifier could not be created.",
        }),
    ),
  );
});

export const requestCommandId = Effect.fn("mcp.requestCommandId")(function* (
  callerId: ThreadId,
  operation: "launch" | "attachments",
  key: string,
) {
  return CommandId.make(`mcp:${operation}:${yield* requestDigest([callerId, key])}`);
});
