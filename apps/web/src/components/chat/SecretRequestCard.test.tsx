import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { SecretRequestItem } from "@t3tools/client-runtime/secret-request";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { SecretRequestCard } from "./SecretRequestCard";

const answer = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success" })));
vi.mock("../../state/server", () => ({ serverEnvironment: { answerSecretRequest: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => answer }));
vi.mock("./WorkLog", () => ({ WorkLogRow: () => null }));

const environmentId = EnvironmentId.make("environment:secret-card");
const item: SecretRequestItem = {
  id: TurnItemId.make("card:grouped"),
  threadId: ThreadId.make("thread:secret-card"),
  type: "secret_request",
  secretStatus: "pending",
  label: "Sign in",
  reason: "Authenticate the command.",
  delivery: "file",
  fields: [
    { name: "account", label: "Account", secret: false },
    { name: "token", label: "Token" },
    { name: "code", label: "Code", optional: true },
  ],
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe(0),
};
let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  if (renderer) await act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
  answer.mockClear();
});
it("shows the visible and masked fields, submits only entered values and clears them", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => {
    renderer = create(
      <SecretRequestCard environmentId={environmentId} item={item} visibility="local" />,
    );
  });
  const root = renderer!.root;
  const inputs = () => root.findAllByType("input");
  const save = () => root.findAllByType("button").find((button) => button.props.type === "submit")!;
  expect(inputs().map((input) => input.props.type)).toEqual(["text", "password", "password"]);
  expect(inputs().map((input) => input.props.required)).toEqual([true, true, false]);
  expect(save().props.disabled).toBe(true);
  await act(() => inputs()[0]!.props.onChange({ currentTarget: { value: "example" } }));
  expect(save().props.disabled).toBe(true);
  await act(() => inputs()[1]!.props.onChange({ currentTarget: { value: " synthetic " } }));
  expect(save().props.disabled).toBe(false);
  await act(() => root.findByType("form").props.onSubmit({ preventDefault: () => undefined }));
  expect(answer).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "save", values: { account: "example", token: " synthetic " } },
    },
  });
  expect(inputs().map((input) => input.props.value)).toEqual(["", "", ""]);
});

it("discards unsent input when an identical card id appears in another environment", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => {
    renderer = create(
      <SecretRequestCard environmentId={environmentId} item={item} visibility="local" />,
    );
  });
  const inputs = () => renderer!.root.findAllByType("input");
  await act(() => inputs()[1]!.props.onChange({ currentTarget: { value: "synthetic" } }));
  expect(inputs()[1]!.props.value).toBe("synthetic");
  await act(() => {
    renderer!.update(
      <SecretRequestCard
        environmentId={EnvironmentId.make("environment:another")}
        item={item}
        visibility="local"
      />,
    );
  });
  expect(inputs().map((input) => input.props.value)).toEqual(["", "", ""]);
  expect(answer).not.toHaveBeenCalled();
});
