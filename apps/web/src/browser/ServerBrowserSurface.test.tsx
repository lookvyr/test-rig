import { EnvironmentId } from "@t3tools/contracts";
import type {
  PreviewStreamControl,
  PreviewStreamEvents,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { act, type ComponentProps } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ServerBrowserSurface } from "./ServerBrowserSurface";

const stream = vi.hoisted(() => ({
  access: {},
  open: vi.fn<(target: unknown, events: PreviewStreamEvents) => void>(),
  send: vi.fn(),
  stop: vi.fn(),
  setFrameCap: vi.fn(() => true),
  width: 480,
  resize: () => {},
}));
vi.mock("@t3tools/client-runtime/preview/server-browser-stream", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/preview/server-browser-stream")>()),
  createPreviewStreamClient: (target: unknown, events: PreviewStreamEvents) => {
    stream.open(target, events);
    return stream;
  },
  createPreviewFramePainter: () => ({ stop: () => {}, paint: () => {} }),
}));
vi.mock("~/state/previewStream", () => ({ usePreviewStreamAccess: () => stream.access }));
vi.mock("~/lib/observeResize", () => ({
  observeResize: (_element: unknown, resize: () => void) => {
    stream.resize = resize;
    resize();
    return () => {};
  },
}));
vi.mock("~/components/ui/button", () => ({
  Button: (props: ComponentProps<"button">) => <button {...props} />,
}));
vi.mock("~/components/ui/input", () => ({
  Input: (props: ComponentProps<"input">) => <input {...props} />,
}));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("~/components/preview/AgentBrowserCursor", () => ({ AgentCursorMark: () => null }));

let renderer: ReactTestRenderer;
const emit = (
  controller: PreviewStreamControl["controller"],
  dialog: PreviewStreamControl["dialog"] = null,
  canOperate = true,
) =>
  act(() =>
    stream.open.mock.calls
      .at(-1)![1]
      .onControl?.({ controller, canOperate, generation: 1, dialog }),
  );
const buttons = () => renderer.root.findAllByType("button");
const button = (label: string) => buttons().find((node) => node.props.children === label)!;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.useFakeTimers();
  vi.clearAllMocks();
  stream.width = 480;
  await act(() => {
    renderer = create(
      <ServerBrowserSurface
        environmentId={EnvironmentId.make("environment")}
        threadId="thread"
        tabId="tab"
        visible
      />,
      {
        createNodeMock: ({ type }) =>
          type === "canvas"
            ? Object.assign(new EventTarget(), {
                parentElement: {
                  getBoundingClientRect: () => ({ width: stream.width, height: 300 }),
                },
              })
            : null,
      },
    );
  });
  await act(() => vi.runAllTimersAsync().then(() => undefined));
  expect(stream.open).toHaveBeenCalledOnce();
});
afterEach(async () => {
  await act(() => renderer?.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("watches an agent, requests and releases control, and preserves the handoff on resize", async () => {
  await emit("agent");
  expect(renderer.root.findByType("textarea").props.disabled).toBe(true);
  await act(() => button("Take control").props.onClick());
  expect(stream.send).toHaveBeenCalledWith({ type: "takeControl" });
  await emit("you");
  expect(renderer.root.findByType("textarea").props.disabled).toBe(false);
  stream.width = 800;
  stream.resize();
  await act(() => vi.runAllTimersAsync().then(() => undefined));
  expect(stream.setFrameCap).toHaveBeenCalledWith(800, 300);
  expect(stream.open).toHaveBeenCalledOnce();
  expect(stream.stop).not.toHaveBeenCalled();
  await act(() => button("Release control").props.onClick());
  expect(stream.send).toHaveBeenCalledWith({ type: "releaseControl" });
  await emit("another-viewer");
  expect(button("Take control").props.disabled).toBe(true);
  await emit("unclaimed", null, false);
  expect(button("Take control")).toBeUndefined();
});

it("limits credential fields to the controller and discards drafts when a challenge changes", async () => {
  const challenge = {
    type: "auth",
    dialogId: "dialog",
    authChallengeId: "auth",
    message: "Sign in",
    defaultValue: "",
  };
  const passwords = () =>
    renderer.root.findAllByType("input").filter((node) => node.props.type === "password");
  await emit("agent", challenge);
  expect(passwords()).toHaveLength(0);
  await emit("you", challenge);
  expect(passwords()).toHaveLength(1);
  const first = passwords()[0];
  await emit("you", { ...challenge, dialogId: "second", authChallengeId: "auth-2" });
  expect(passwords()[0]).not.toBe(first);
  const reset = vi.fn();
  vi.stubGlobal(
    "FormData",
    class {
      get(name: string) {
        return name === "username" ? "tester" : "temporary";
      }
    },
  );
  await act(() =>
    renderer.root
      .findByType("form")
      .props.onSubmit({ preventDefault: vi.fn(), currentTarget: { reset } }),
  );
  expect(stream.send).toHaveBeenLastCalledWith({
    type: "dialog",
    accept: true,
    authChallengeId: "auth-2",
    username: "tester",
    password: "temporary",
  });
  expect(reset).toHaveBeenCalledOnce();
  await emit("agent", challenge);
  expect(passwords()).toHaveLength(0);
});
