import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { SecretRequestAnswerInput } from "./secretRequest.ts";

const decode = Schema.decodeUnknownSync(SecretRequestAnswerInput);
const sentinel = "private-value-must-not-appear";
describe("private payload validation", () => {
  it("preserves exact values but removes them from malformed RPC diagnostics", () => {
    const input = {
      threadId: "thread-1",
      turnItemId: "item-1",
      answer: { type: "save", secret: ` ${sentinel} ` },
    };
    expect(decode(input).answer).toEqual(input.answer);
    try {
      decode({ ...input, threadId: null });
      throw new Error("expected a validation failure");
    } catch (error) {
      expect(String(error)).toContain("Invalid private input");
      expect(String(error)).not.toContain(sentinel);
      expect(JSON.stringify(error)).not.toContain(sentinel);
    }
  });
});

it("redacts grouped secret values in validation diagnostics", () => {
  const input = {
    threadId: "thread-1",
    turnItemId: "item-1",
    answer: { type: "save", values: { passcode: ` ${sentinel} `, user: "user" } },
  };
  expect(decode(input).answer).toEqual(input.answer);
  try {
    decode({
      ...input,
      answer: { ...input.answer, values: { ...input.answer.values, invalid: 23 } },
    });
    throw new Error("expected a validation failure");
  } catch (error) {
    expect(String(error)).toContain("Invalid private input");
    expect(String(error)).not.toContain(sentinel);
    expect(JSON.stringify(error)).not.toContain(sentinel);
  }
});
