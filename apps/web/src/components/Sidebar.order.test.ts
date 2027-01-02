import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { sidebarOrder } from "./Sidebar.order";

const clock = Date.parse("2026-11-12T12:00:00Z");
const at = (ms: number) => new Date(clock + ms).toISOString();
const row = (name: string, ms = 0, env = "local") => ({
  id: ThreadId.make(name),
  environmentId: EnvironmentId.make(env),
  createdAt: at(ms),
  activeOrderKey: null as string | null,
  pinOrderKey: null as string | null,
  activeOrderAt: null as string | null,
});
const input = [row("one", 300), row("two", 200), row("three", 100)];
const key = (thread: (typeof input)[number]) => thread.environmentId + ":" + thread.id;
const ids = (rows: readonly (typeof input)[number][]) => rows.map((thread) => thread.id);

describe("sidebar arrangement", () => {
  it("keeps active captains first through worker reports and preserves manual pin order", () => {
    const captain = { ...row("lead", 10), captain: { promotedAt: at(25) } };
    const second = { ...row("lead2", 20), captain: { promotedAt: at(30) } };
    const all = [...input, captain, second];
    const active = sidebarOrder("active", all, (thread) =>
      thread.id === captain.id ? clock + 800 : undefined,
    );
    expect(ids(active.rows)).toEqual(["lead2", "lead", "one", "two", "three"]);
    expect(active.move(key(captain), "down", clock + 900)).toBeNull();
    expect(active.move("local:one", "up", clock + 900)).toBeNull();
    expect(active.move(key(captain), "up", clock + 900)?.thread.id).toBe("lead");
    expect(ids(sidebarOrder("pinned", all).rows)).toEqual(["one", "two", "three", "lead2", "lead"]);
  });

  it.each(["pinned", "active"] as const)(
    "persists only one %s slot across refreshes",
    (section) => {
      const order = sidebarOrder(section, input);
      expect(ids(order.rows)).toEqual(["one", "two", "three"]);
      const result = order.move(
        "local:three",
        { target: "local:one", placement: "before" },
        clock + 400,
      )!;
      const shifted = {
        ...result.thread,
        [section === "active" ? "activeOrderKey" : "pinOrderKey"]: result.orderKey,
      };
      const saved = [...input.slice(0, 2), shifted];
      expect(ids(sidebarOrder(section, saved).rows)).toEqual(["three", "one", "two"]);
      expect(ids(sidebarOrder(section, [...saved, row("new", 500)]).rows)).toEqual([
        "new",
        "three",
        "one",
        "two",
      ]);
      expect(ids(sidebarOrder(section === "active" ? "pinned" : "active", saved).rows)).toEqual([
        "one",
        "two",
        "three",
      ]);
    },
  );

  it("takes the newer of a Working return and a manual move", () => {
    const order = sidebarOrder("active", input, () => undefined);
    const plan = order.move(
      "local:one",
      { target: "local:three", placement: "after" },
      clock + 400,
    )!;
    const shifted = { ...plan.thread, activeOrderKey: plan.orderKey, activeOrderAt: at(400) };
    const saved = [...input.slice(1), shifted];
    const returned = (ms: number) =>
      sidebarOrder("active", saved, (thread) => (thread === shifted ? clock + ms : undefined));
    expect(ids(returned(350).rows)).toEqual(["two", "three", "one"]);
    expect(ids(returned(500).rows)).toEqual(["one", "two", "three"]);
    expect(ids(sidebarOrder("active", saved).rows)).toEqual(["two", "three", "one"]);
    expect(
      ids(
        sidebarOrder("active", [...input, { ...row("old", -500), unsettledAt: at(900) }]).rows,
      )[0],
    ).toEqual("old");
  });

  it("does nothing on no-op drops, the wrong shelf or a vanished target", () => {
    const { move } = sidebarOrder("active", input);
    expect(move("local:one", "up", clock)).toBeNull();
    expect(move("local:three", "down", clock)).toBeNull();
    expect(move("local:two", { target: "local:one", placement: "after" }, clock)).toBeNull();
    expect(move("local:one", { target: "local:one", placement: "after" }, clock)).toBeNull();
    expect(move("local:missing", "up", clock)).toBeNull();
    expect(move("local:three", { target: "local:missing", placement: "before" }, clock)).toBeNull();
  });

  it("keeps a dense sequence of moves stable with tied timestamps, duplicate and invalid keys", () => {
    const entries = [
      row("one"),
      row("two"),
      row("three"),
      row("three", 0, "other"),
      row("four"),
      row("five"),
      row("six"),
    ];
    entries[0]!.activeOrderKey = "g";
    entries[1]!.activeOrderKey = "g";
    entries[4]!.activeOrderKey = "corrupt!";
    let saved = sidebarOrder("active", entries).rows;
    for (let i = 0; i < 500; i++) {
      const expected = [...saved];
      const sourceIndex = i % 2 ? 0 : 6;
      const source = expected.splice(sourceIndex, 1)[0]!;
      const next = (i % 5) + 1;
      const target = expected[next]!;
      expected.splice(next, 0, source);
      const move = sidebarOrder("active", saved).move(
        key(source),
        { target: key(target), placement: "before" },
        clock + 1000,
      )!;
      expect(move.thread).toBe(source);
      saved = sidebarOrder(
        "active",
        saved.map((thread) =>
          thread === source ? { ...thread, activeOrderKey: move.orderKey } : thread,
        ),
      ).rows;
      expect(saved.map(key)).toEqual(expected.map(key));
    }
  });
});
