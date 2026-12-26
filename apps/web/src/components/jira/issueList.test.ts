import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, type JiraIssue, type ThreadIssueLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { v2Project, v2ThreadShell } from "../../test/threadFixtures";
import type { JiraProjectConnection } from "../../state/jira";
import {
  commentDrafts,
  createDrafts,
  fieldDrafts,
  issueDraftKey,
  moveCreateDraft,
  type FieldDraft,
} from "./issueDrafts";
import { backToPreviousIssue, selectThreadIssue, useIssueSelection } from "./threadIssues";
import {
  defaults,
  filteredSources,
  issueSources,
  linkedStatuses,
  listInput,
  mergeLabels,
  statusBatches,
} from "./issueList";

const local = EnvironmentId.make("local");
const second = ProjectId.make("other-project");
const connection = (
  id = v2Project.id,
  environmentId = local,
  host = "team.atlassian.net",
): JiraProjectConnection => ({
  environmentId,
  project: { ...v2Project, id, environmentId },
  account: { id: host, host, name: "Me" },
  binding: {
    id: "binding-" + id,
    projectId: id,
    accountId: host,
    agentTools: false,
    projects: [
      { key: "APP", name: "App", acceptanceCriteria: null },
      { key: "WEB", name: "Web", acceptanceCriteria: null },
    ],
  },
});
const link = (key: string): ThreadIssueLink => ({
  key,
  displayKey: key,
  tracker: "jira",
  host: "team.atlassian.net",
  scope: "APP",
  projectId: v2Project.id,
  url: "https://team.atlassian.net/browse/" + key,
  title: "Title",
  source: "user",
});
const thread = presentThreadShell(local, { ...v2ThreadShell, issues: [link("APP-1")] });

describe("Jira views", () => {
  it("shares drafts across thread and Issues views without crossing sites, environments or field mappings", () => {
    const issue = { id: "10002", project: "APP" };
    const first = connection();
    const other = connection(second);
    const remapped = {
      ...other,
      binding: {
        ...other.binding,
        projects: [
          {
            key: "APP",
            name: "App",
            acceptanceCriteria: { id: "customfield_123", name: "AC", format: "paragraph" as const },
          },
        ],
      },
    };
    for (const kind of [undefined, "title", "description", "acceptanceCriteria"] as const) {
      const key = issueDraftKey(first, issue, kind);
      expect(issueDraftKey(other, issue, kind)).toBe(key);
      expect(issueDraftKey(first, { ...issue, id: "10003" }, kind)).not.toBe(key);
      expect(issueDraftKey(connection(second, EnvironmentId.make("remote")), issue, kind)).not.toBe(
        key,
      );
      expect(issueDraftKey(connection(second, local, "other.atlassian.net"), issue, kind)).not.toBe(
        key,
      );
      expect(issueDraftKey(remapped, issue, kind) === key).toBe(kind !== "acceptanceCriteria");
    }
    // The shared Issues view should use the mapped field even if another
    // project was connected first, and still only display APP once.
    for (const connections of [
      [first, remapped],
      [remapped, first],
    ]) {
      const app = issueSources(connections).filter((s) => s.scope.key === "APP");
      expect(app).toHaveLength(1);
      expect(app[0]?.connection).toBe(remapped);
    }
  });

  it("clears only the submitted draft when a save finishes after navigation", () => {
    const key = issueDraftKey(connection(), { id: "10002", project: "APP" });
    const field: FieldDraft = {
      field: "description",
      original: "Before",
      value: "After",
      issueId: "10002",
    };
    const comment = { body: "Try this", internal: true };
    const newer = { ...comment, body: "Try this too" };
    fieldDrafts.put(key, field);
    commentDrafts.put(key, comment);
    commentDrafts.put(key, newer);
    commentDrafts.put(key, null, comment);
    expect(commentDrafts.useDrafts.getState().get(key)).toEqual(newer);
    expect(fieldDrafts.useDrafts.getState().get(key)).toEqual(field);
    fieldDrafts.put(key, null, field);
    commentDrafts.put(key, null);
    expect(fieldDrafts.useDrafts.getState().has(key)).toBe(false);
    expect(commentDrafts.useDrafts.getState().has(key)).toBe(false);
  });

  it("moves unsent text when correcting the project but protects other accounts and existing drafts", () => {
    const other = connection(second);
    const account = { ...other.account, id: "second-user", name: "Pat" };
    const sources = issueSources([
      connection(),
      { ...other, account, binding: { ...other.binding, accountId: account.id } },
    ]);
    const [mine, theirs] = sources.filter((s) => s.scope.key === "APP");
    expect(mine!.origin).not.toBe(theirs!.origin);
    const draft = {
      title: "One project only",
      description: "Keep this draft here",
      type: "1",
      labels: ["mobile"],
      labelText: "offline",
      person: { id: "me", name: "Me" },
    };
    createDrafts.put(mine!.id, draft);
    moveCreateDraft(mine!, theirs!);
    expect(createDrafts.useDrafts.getState().get(theirs!.id)).toBeUndefined();
    expect(createDrafts.useDrafts.getState().get(issueSources([connection()])[0]!.id)).toBe(draft);
    const web = sources.find((s) => s.scope.key === "WEB")!;
    moveCreateDraft(mine!, web);
    expect(createDrafts.useDrafts.getState().get(web.id)).toEqual({
      ...draft,
      type: "",
      person: null,
    });
    expect(createDrafts.useDrafts.getState().has(mine!.id)).toBe(false);
    createDrafts.put(mine!.id, { ...draft, title: "Another issue" });
    moveCreateDraft(web, mine!);
    expect(createDrafts.useDrafts.getState().get(mine!.id)?.title).toBe("Another issue");
    expect(createDrafts.useDrafts.getState().get(web.id)?.title).toBe(draft.title);
    createDrafts.put(web.id, null);
    createDrafts.put(mine!.id, null);
  });

  it("reopens the selected story after a visit to its parent without changing other threads", () => {
    const ref = { environmentId: local, threadId: thread.id };
    const remote = { ...ref, environmentId: EnvironmentId.make("remote") };
    const story = link("APP-2").url;
    const parent = link("APP-1").url;
    const history = () => useIssueSelection.getState()[scopedThreadKey(ref)];
    selectThreadIssue(ref, story);
    selectThreadIssue(remote, parent);
    selectThreadIssue(ref, parent, history());
    expect(history()).toEqual([story, parent]);
    backToPreviousIssue(ref);
    expect(history()).toEqual([story]);
    selectThreadIssue(ref, parent, history());
    selectThreadIssue(ref, story);
    expect(history()).toEqual([story]);
    selectThreadIssue(ref, null);
    expect(history()).toEqual([]);
    expect(useIssueSelection.getState()[scopedThreadKey(remote)]).toEqual([parent]);
    useIssueSelection.setState({}, true);
  });

  it("deduplicates shared project mappings within one environment and account only", () => {
    const sources = issueSources([
      connection(),
      connection(second),
      connection(second, local, "other.atlassian.net"),
      connection(second, EnvironmentId.make("remote")),
    ]);
    expect(sources.map((s) => s.scope.key)).toEqual(["APP", "WEB", "APP", "WEB", "APP", "WEB"]);
    expect(filteredSources(sources, { ...defaults, query: "app-42" })).toHaveLength(3);
    const url = "https://other.atlassian.net/browse/APP-42?focusedCommentId=7";
    const matched = filteredSources(sources, { ...defaults, query: url });
    expect(matched).toEqual([sources[2]]);
    expect(filteredSources(sources, { ...defaults, source: sources[0]!.id, query: url })).toEqual(
      [],
    );
    expect(listInput(matched[0]!, { ...defaults, query: url }, "next")).toMatchObject({
      state: "all",
      project: "APP",
      cursor: "next",
    });
  });

  it("searches unconnected key prefixes as text while honoring explicit URLs and state filters", () => {
    const sources = issueSources([connection()]);
    for (const query of ["UTF-8", "SHA-256", "GPT-4"]) {
      const search = { ...defaults, query };
      expect(filteredSources(sources, search)).toEqual(sources);
      expect(listInput(sources[0]!, search)).toMatchObject({ state: "open", query });
      expect(
        filteredSources(sources, {
          ...search,
          query: "https://team.atlassian.net/browse/" + query,
        }),
      ).toEqual([]);
    }
  });

  it("applies all labels and includes uncommitted input when saving", () => {
    expect(mergeLabels(["map"], "map, offline  routes ")).toEqual(["map", "offline", "routes"]);
    expect(
      listInput(issueSources([connection()])[0]!, {
        ...defaults,
        label: ", maps, offline, maps, ",
        involvement: "assigned",
        sort: "created",
      }),
    ).toMatchObject({
      involvement: "assigned",
      sort: "created",
      labels: ["maps", "offline"],
    });
    expect(
      listInput(issueSources([connection()])[0]!, { ...defaults, label: ",  ," }).labels,
    ).toBeUndefined();
  });

  it("keeps a known badge only while the same connection loads the next batch", () => {
    const source = connection();
    const issue: JiraIssue = {
      id: "1",
      key: "APP-1",
      title: "Title",
      type: "Story",
      project: "APP",
      url: link("APP-1").url,
      labels: [],
      assignee: null,
      reporter: null,
      createdAt: "",
      updatedAt: "",
      closedAt: null,
      status: { category: "todo", name: "To Do" },
    };
    const results = (issues: JiraIssue[]) => [{ data: { issues, nextCursor: null }, error: null }];
    const pending = [{ data: null, error: null }];
    const initial = linkedStatuses(
      new Map(),
      [{ connection: source, keys: ["APP-1"] }],
      results([issue]),
    );
    expect([...initial.values()]).toEqual([issue]);
    const batch = [{ connection: source, keys: ["APP-1", "APP-2"] }];
    expect(linkedStatuses(initial, batch, pending)).toBe(initial);
    expect(linkedStatuses(initial, batch, results([])).size).toBe(0);
    expect(linkedStatuses(initial, batch, [{ data: null, error: "Disconnected" }]).size).toBe(0);
    expect(linkedStatuses(initial, [{ connection: source, keys: ["APP-2"] }], pending).size).toBe(
      0,
    );
    const rebound = { ...source, binding: { ...source.binding, id: "new" } };
    expect(linkedStatuses(initial, [{ connection: rebound, keys: ["APP-1"] }], pending).size).toBe(
      0,
    );
  });

  it("batches active tickets by account without following old sites or disconnected projects", () => {
    const first = connection();
    const next = connection(second);
    const results = statusBatches(
      [
        thread,
        thread,
        { ...thread, projectId: second },
        { ...thread, issues: [link("APP-2")], settledOverride: "settled" },
        { ...thread, issues: [link("APP-3")], archivedAt: "yesterday" },
        { ...thread, issues: [{ ...link("APP-4"), host: "other.atlassian.net" }] },
        { ...thread, issues: [{ ...link("OLD-5"), scope: "OLD" }] },
        { ...thread, projectId: second, issues: [{ ...link("APP-6"), projectId: second }] },
      ],
      [first, next],
    );
    expect(results).toEqual([
      { connection: first, keys: ["APP-1"] },
      { connection: next, keys: ["APP-6"] },
    ]);
    expect(statusBatches([thread], [])).toEqual([]);
    expect(
      statusBatches(
        [{ ...thread, issues: Array.from({ length: 110 }, (_, n) => link("APP-" + (n + 1))) }],
        [first],
      )[0]?.keys,
    ).toHaveLength(100);
  });
});
