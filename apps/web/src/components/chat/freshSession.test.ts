import { expect, it } from "vite-plus/test";

import { armFreshSession, disarmFreshSession, readFreshSession } from "./freshSession";

it("isolates chats and ignores late acknowledgments after a cancel and re-arm", () => {
  const a = armFreshSession("local/chat");
  expect(readFreshSession("remote/chat")).toBeUndefined();
  const b = armFreshSession("remote/chat");
  disarmFreshSession("local/chat", a);
  expect(readFreshSession("local/chat")).toBeUndefined();
  expect(readFreshSession("remote/chat")).toBe(b);
  const next = armFreshSession("local/chat");
  disarmFreshSession("local/chat", a);
  expect(readFreshSession("local/chat")).toBe(next);
  disarmFreshSession("local/chat", next);
  disarmFreshSession("remote/chat", b);
});
