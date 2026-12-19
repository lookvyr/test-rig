import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { expect, it } from "vite-plus/test";
import { v2ThreadShell } from "../../test/threadFixtures";
import { searchHighlightIndex, searchSidebarThreads } from "./threadSearch";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const shell = (id: string, title: string, environmentId = local) =>
  presentThreadShell(environmentId, { ...v2ThreadShell, id: ThreadId.make(id), title });
const title = shell("same", "Shipping tools");
const branch = { ...shell("branch", "Build system"), branch: "feature/shipping" };
const other = shell("same", "Deploy", remote);
const hit = {
  environmentId: remote,
  threadId: other.id,
  projectId: other.projectId,
  source: "user" as const,
  snippet: "Check shipping today",
  messageId: MessageId.make("exact-message"),
  messageCreatedAt: null,
};
const input = {
  now: Date.parse(title.createdAt),
  query: "shipping",
  threads: [other, branch, title],
  messages: [hit],
  environmentLabels: new Map([
    [local, "Desktop"],
    [remote, "Laptop"],
  ]),
  projectNames: new Map([
    ["local:project-v2", "Wren"],
    ["remote:project-v2", "Salmon"],
  ]),
};

it("ranks metadata, explains non-title matches and keeps environment-scoped message targets", () => {
  const rows = searchSidebarThreads({
    ...input,
    messages: [hit, { ...hit, environmentId: local }],
  });
  expect(rows.map((row) => row.thread)).toEqual([title, branch, other]);
  expect(rows[0]?.titleRanges).toEqual([{ start: 0, end: 8 }]);
  expect(rows[0]?.message).toBeNull();
  expect(rows[1]?.hint).toMatchObject({ label: "Branch", text: branch.branch });
  expect(rows[2]?.message).toBe(hit);
  expect(rows[2]?.key).toBe("remote:same");
});

it("matches scoped project, environment, PR, title substrings and fallback typos", () => {
  const thread = {
    ...title,
    linkedPullRequest: {
      number: 4102,
      repository: "acme/wren",
      projectId: title.projectId,
      url: "https://github.com/acme/wren/pull/4102",
    },
  };
  const find = (query: string) =>
    searchSidebarThreads({ ...input, threads: [thread, other], messages: [], query });
  expect(find("salmon").map((row) => row.thread)).toEqual([other]);
  expect(find("laptop")[0]?.hint?.label).toBe("Environment");
  expect(find("PR 4102")[0]?.hint?.label).toBe("PR");
  expect(find("ipp")[0]?.thread).toBe(thread);
  expect(find("shipipng")[0]?.thread).toBe(thread);
  expect(find("  ")).toEqual([]);
});

it("rejects stale and out-of-scope hits before ranking messages by quality and usage", () => {
  const rows = searchSidebarThreads({
    ...input,
    query: "check",
    messages: [
      { ...hit, environmentId: local, projectId: ProjectId.make("wrong-project") },
      { ...hit, threadId: ThreadId.make("unlisted") },
      { ...hit, quality: 0.3, hits: 40 },
      { ...hit, environmentId: local, threadId: branch.id, quality: 1, hits: 1 },
    ],
  });
  expect(rows.map((row) => row.thread)).toEqual([branch, other]);
});

it("keeps message hits reachable after the metadata limit", () => {
  const threads = Array.from({ length: 51 }, (_, index) => shell(String(index), "Shipping"));
  const overflow = threads[50]!;
  const rows = searchSidebarThreads({
    ...input,
    threads,
    messages: [{ ...hit, environmentId: local, threadId: overflow.id }],
  });
  expect(rows).toHaveLength(51);
  expect(rows.at(-1)?.message?.messageId).toBe(hit.messageId);
});

it("tracks the keyboard selection by scoped thread when a late message arrives first", () => {
  const rows = searchSidebarThreads(input);
  const selected = rows[2]!.key;
  const updated = searchSidebarThreads({
    ...input,
    threads: [shell("new", "Shipping"), ...input.threads],
  });
  expect(updated[searchHighlightIndex(updated, selected)]?.thread).toBe(other);
  expect(searchHighlightIndex(updated, "missing")).toBe(0);
  expect(searchHighlightIndex(updated, null)).toBe(0);
});
