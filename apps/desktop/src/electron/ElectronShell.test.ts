import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { beforeEach, vi } from "vite-plus/test";

const { openExternalMock, writeTextMock, writeImageMock, createFromBufferMock } = vi.hoisted(
  () => ({
    openExternalMock: vi.fn(),
    writeTextMock: vi.fn(),
    writeImageMock: vi.fn(),
    createFromBufferMock: vi.fn(),
  }),
);

vi.mock("electron", () => ({
  shell: {
    openExternal: openExternalMock,
  },
  clipboard: {
    writeText: writeTextMock,
    writeImage: writeImageMock,
  },
  nativeImage: {
    createFromBuffer: createFromBufferMock,
  },
}));

import * as ElectronShell from "./ElectronShell.ts";

describe("ElectronShell", () => {
  beforeEach(() => {
    openExternalMock.mockReset();
    writeTextMock.mockReset();
    writeImageMock.mockReset();
    createFromBufferMock.mockReset();
  });

  it.effect("opens safe external URLs", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("https://example.com/path");

      assert.equal(result, true);
      assert.deepEqual(openExternalMock.mock.calls, [["https://example.com/path"]]);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("does not open unsafe external URLs", () =>
    Effect.gen(function* () {
      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("file:///etc/passwd");

      assert.equal(result, false);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("returns false when Electron rejects openExternal", () =>
    Effect.gen(function* () {
      openExternalMock.mockRejectedValue(new Error("open failed"));

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("https://example.com/path");

      assert.equal(result, false);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("writes decodable image bytes to the system clipboard", () =>
    Effect.gen(function* () {
      const image = { isEmpty: () => false };
      createFromBufferMock.mockReturnValue(image);

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.copyImage(new Uint8Array([1, 2, 3]));

      assert.equal(result, true);
      assert.deepEqual([...createFromBufferMock.mock.calls[0]![0]], [1, 2, 3]);
      assert.deepEqual(writeImageMock.mock.calls, [[image]]);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );

  it.effect("leaves the clipboard alone when the bytes are not an image", () =>
    Effect.gen(function* () {
      createFromBufferMock.mockReturnValue({ isEmpty: () => true });

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.copyImage(new Uint8Array([0]));

      assert.equal(result, false);
      assert.equal(writeImageMock.mock.calls.length, 0);
    }).pipe(Effect.provide(ElectronShell.layer)),
  );
});
