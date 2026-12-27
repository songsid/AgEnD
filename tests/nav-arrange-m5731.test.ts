/** M-5731 PR 2: where a dragged or keyboard-moved agent or section lands, and what Undo puts back (nav-arrange.js, pure). */
import { describe, expect, it } from "vitest";
// @ts-expect-error a page module without types
import * as N from "../src/ui/shared/nav-arrange.js";

const A = (o: Record<string, string[]>) => ({ sections: Object.keys(o), members: new Map(Object.entries(o)) });
const show = (a: any) => a && Object.fromEntries(a.sections.map((k: string) => [k, a.members.get(k) ?? []]));
const start = () => A({ ops: ["a", "b", "c"], web: ["d", "e"], empty: [] });

describe("dragging an agent", () => {
  it("lands before or after any agent, in its own section or another, and the start is left as it was", () => {
    const a = start();
    expect(show(N.placeAgent(a, "a", "ops", "c", false))).toEqual({ ops: ["b", "c", "a"], web: ["d", "e"], empty: [] });
    expect(show(N.placeAgent(a, "c", "ops", "a", true))).toEqual({ ops: ["c", "a", "b"], web: ["d", "e"], empty: [] });
    expect(show(N.placeAgent(a, "b", "web", "e", true))).toEqual({ ops: ["a", "c"], web: ["d", "b", "e"], empty: [] });
    expect(show(N.placeAgent(a, "b", "empty"))).toEqual({ ops: ["a", "c"], web: ["d", "e"], empty: ["b"] });
    expect(show(a)).toEqual(show(start()));
  });
  it("a drop that changes nothing is nothing: on itself, or where it already stands", () => {
    const a = start();
    for (const r of [N.placeAgent(a, "b", "ops", "b"), N.placeAgent(a, "b", "ops", "a", false), N.placeAgent(a, "b", "ops", "c", true), N.placeAgent(a, "c", "ops"),
      N.placeAgent(a, "gone", "ops", "a"), N.placeAgent(a, "a", "no such section")]) expect(r).toBeNull();
  });
  it("a neighbour that left meanwhile: the section's end, never lost and never twice", () => {
    const r = N.placeAgent(start(), "a", "web", "deleted", true);
    expect(show(r)).toEqual({ ops: ["b", "c"], web: ["d", "e", "a"], empty: [] });
  });
});

describe("sections", () => {
  it("move before or after another; a move that changes nothing is nothing", () => {
    const a = start();
    expect(N.placeSection(a, "empty", "ops", true).sections).toEqual(["empty", "ops", "web"]);
    expect(N.placeSection(a, "ops", "web").sections).toEqual(["web", "ops", "empty"]);
    expect([N.placeSection(a, "ops", "web", true), N.placeSection(a, "ops", "ops"), N.placeSection(a, "no", "ops")]).toEqual([null, null, null]);
    expect(N.stepSection(a, "web", -1).sections).toEqual(["web", "ops", "empty"]);
    expect([N.stepSection(a, "ops", -1), N.stepSection(a, "empty", 1), N.stepSection(a, "no", 1)]).toEqual([null, null, null]);
  });
});

describe("with the keyboard", () => {
  it("one step at a time, and over a section's edge into the next one's near end", () => {
    const a = start();
    expect(show(N.stepAgent(a, "b", -1)).ops).toEqual(["b", "a", "c"]);
    expect(show(N.stepAgent(a, "c", 1))).toEqual({ ops: ["a", "b"], web: ["c", "d", "e"], empty: [] });
    expect(show(N.stepAgent(a, "d", -1))).toEqual({ ops: ["a", "b", "c", "d"], web: ["e"], empty: [] });
    expect(show(N.stepAgent(a, "e", 1))).toEqual({ ops: ["a", "b", "c"], web: ["d"], empty: ["e"] });
    expect(N.stepAgent(a, "a", -1), "the top of the list").toBeNull();
  });
  it("walked down one by one, an agent passes every place once and stops at the end", () => {
    let a: any = start(); const seen = [];
    for (let next = a; next; next = N.stepAgent(a, "a", 1)) { a = next; const s = N.standing(a, "a"); seen.push(`${s.section} ${s.place}/${s.of}`); }
    expect(seen).toEqual(["ops 1/3", "ops 2/3", "ops 3/3", "web 1/3", "web 2/3", "web 3/3", "empty 1/1"]);
  });
  it("jumps to the next section; into a folded one at its end; an agent not drawn is no step of its own", () => {
    const a = start();
    expect(show(N.stepAgent(a, "a", 1, { jump: true })).web).toEqual(["a", "d", "e"]);
    expect(show(N.stepAgent(a, "a", 1, { jump: true, open: (k: string) => k !== "web" })).web).toEqual(["d", "e", "a"]);
    expect(show(N.stepAgent(a, "a", 1, { shown: (n: string) => n !== "b" })).ops).toEqual(["b", "c", "a"]);
  });
});

describe("what the list doesn't draw (a group whose agents are all in Favorites)", () => {
  const a = () => A({ ops: ["a"], stars: ["s"], web: ["t", "d"] }), drawn = (k: string) => k !== "stars", shown = (n: string) => n !== "s" && n !== "t";
  it("a row steps past it, to the first agent seen in the next group", () => {
    expect(show(N.stepAgent(a(), "a", 1, { drawn, shown }))).toEqual({ ops: [], stars: ["s"], web: ["t", "a", "d"] });
    expect(show(N.stepAgent(a(), "d", -1, { drawn, shown }))).toEqual({ ops: ["a", "d"], stars: ["s"], web: ["t"] });
    expect(N.stepAgent(A({ ops: ["a"], stars: ["s"] }), "a", 1, { drawn, shown }), "nothing drawn beyond").toBeNull();
  });
  it("a group steps past it too, so a step always shows", () => {
    expect(N.stepSection(a(), "ops", 1, drawn).sections).toEqual(["stars", "web", "ops"]);
    expect(N.stepSection(a(), "web", -1, drawn).sections).toEqual(["web", "ops", "stars"]);
    expect(N.stepSection(A({ ops: ["a"], stars: ["s"] }), "ops", 1, drawn)).toBeNull();
  });
  it("the rows seen take the order seen; the others keep their places", () => {
    expect(N.asSeen(["a", "b", "x", "c"], (n: string) => n !== "x", ["c", "a", "b"])).toEqual(["c", "a", "x", "b"]);
    expect(N.asSeen(["x"], () => false, [])).toEqual(["x"]);
  });
});

describe("Undo", () => {
  it("puts the agent back where it was", () => {
    const a = start();
    for (const [name, section, at] of [["a", "web", "e"], ["b", "empty", null], ["c", "ops", "a"], ["e", "ops", "b"]] as const) {
      const moved = N.placeAgent(a, name, section, at, true);
      expect(show(N.takeBack(moved, a, name)), name).toEqual(show(a));
    }
  });
  it("keeps what changed since: other moves, a new agent, a deleted neighbour", () => {
    const a = start(), moved = N.placeAgent(a, "b", "web", "d", true);
    const later = { sections: ["web", "ops", "empty"], members: new Map([["web", ["b", "e", "d", "new"]], ["ops", ["c"]], ["empty", []]]) };
    expect(show(N.takeBack(later, a, "b"))).toEqual({ web: ["e", "d", "new"], ops: ["b", "c"], empty: [] });
    expect([N.takeBack(a, a, "b"), N.takeBack({ sections: ["web"], members: new Map([["web", ["b"]]]) }, a, "b"), N.takeBack({ ...moved, members: new Map([["ops", ["a"]]]) }, a, "b")]).toEqual([null, null, null]);
  });
});

describe("agents that report to another one, once the list is arranged by hand", () => {
  const boss: Record<string, string> = { dev: "lead", qa: "lead", intern: "dev", loop1: "loop2", loop2: "loop1", self: "self" };
  const depths = (...names: string[]) => N.handDepths(names, (n: string) => boss[n]);
  it("indented only while they stand under their manager", () => {
    expect(depths("lead", "dev", "intern", "qa", "other")).toEqual([0, 1, 2, 1, 0]);
    expect(depths("lead", "other", "dev", "qa"), "another row between: no longer under it").toEqual([0, 0, 0, 0]);
    expect(depths("dev", "intern", "lead", "qa"), "dragged above its manager").toEqual([0, 1, 0, 1]);
    expect(depths("lead", "intern"), "its own manager isn't there").toEqual([0, 0]);
  });
  it("a manager moves alone: its reports stay where they are, as plain rows", () => {
    const a = A({ ops: ["lead", "dev", "qa", "other"], web: ["x"] });
    const moved = N.placeAgent(a, "lead", "web", "x", true);
    expect(show(moved)).toEqual({ ops: ["dev", "qa", "other"], web: ["lead", "x"] });
    expect(depths(...moved.members.get("ops"))).toEqual([0, 0, 0]);
  });
  it("a circle or an agent that reports to itself still gives every row a depth", () => {
    expect(depths("loop1", "loop2", "self")).toEqual([0, 1, 0]);
    expect(depths()).toEqual([]);
  });
});
