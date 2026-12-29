// @effect-diagnostics-next-line nodeBuiltinImport:off - Synchronous identifiers are also derived outside the Effect runtime.
import * as NodeCrypto from "node:crypto";

export function sha256(value: string, encoding: "hex" | "base64url" = "hex"): string {
  return NodeCrypto.hash("sha256", value, encoding);
}
