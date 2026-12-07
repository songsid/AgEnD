// S-356 (S-344 F3): a status frame redraws only the components whose slice of the store changed.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

let p: AppPage, app: any;
const frame = (betaState = "idle", extra: Record<string, unknown> = {}) => ({ uptime: Math.random(), ...extra,
  instances: [{ name: "alpha", status: "running", state: "idle", execution_state: "idle" },
    { name: "beta", status: "running", state: betaState, execution_state: betaState === "awaiting_input" ? "idle" : betaState, interaction_summary: "Pick one" }] });
beforeAll(async () => { p = page({ url: "http://127.0.0.1:19280/ui" }); app = await import("/assets/app-store.js"); });
beforeEach(() => app.applyStatus(frame()));
afterAll(() => { p.restore(); });

describe("S-356 store: a frame that changes nothing notifies nobody", () => {
  it("a repeated frame (only the server's uptime moved) leaves the state and every subscriber alone", () => {
    const before = app.appStore.get(); let calls = 0;
    const off = app.appStore.subscribe(() => calls++);
    app.applyStatus(frame()); app.applyStatus(frame());
    off();
    expect(calls).toBe(0);
    expect(app.appStore.get()).toBe(before);
    expect("uptime" in app.appStore.get()).toBe(false);
  });
  it("an agent that didn't move keeps its object; the one that moved gets the new one", () => {
    const [alpha, beta] = app.appStore.get().instances, exec = app.appStore.get().exec;
    app.applyStatus(frame("working"));
    const s = app.appStore.get();
    expect(s.instances[0]).toBe(alpha);
    expect(s.instances[1]).not.toBe(beta);
    expect(s.instances[1].state).toBe("working");
    expect(s.exec).not.toBe(exec);
    expect(s.exec).toEqual({ alpha: "idle", beta: "working" });
  });
  it("an activity edge that repeats the held state notifies nobody", () => {
    let calls = 0; const off = app.appStore.subscribe(() => calls++);
    app.applyActivity({ instance: "alpha", state: "idle" });
    expect(calls).toBe(0);
    app.applyActivity({ instance: "alpha", state: "working" });
    expect(calls).toBe(1);
    expect(app.appStore.get().exec.alpha).toBe("working");
    off();
  });
  it("shallowEqual compares one level", () => {
    const o = { x: 1 };
    expect(app.shallowEqual({ a: o, b: 2 }, { a: o, b: 2 })).toBe(true);
    expect(app.shallowEqual({ a: o }, { a: { x: 1 } })).toBe(false);
    expect(app.shallowEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(app.shallowEqual([o], [o])).toBe(true);
    expect(app.shallowEqual([], {})).toBe(false);
    expect(app.shallowEqual(NaN, NaN)).toBe(true);
  });
});

describe("S-356 useStore(store, select)", () => {
  it("a component that selects one agent is drawn again only when that agent moves", async () => {
    const draws = { alpha: 0, beta: 0, all: 0 };
    function One({ name }: { name: "alpha" | "beta" }) {
      const v = app.useStore(app.appStore, (s: any) => ({ inst: s.instances.find((i: any) => i.name === name) ?? null, exec: s.exec[name] }));
      draws[name]++;
      return h("p", { "data-name": name }, `${name}:${v.exec}`);
    }
    function All() { const s = app.useStore(app.appStore); draws.all++; return h("p", null, String(s.instances.length)); }
    await p.mount(h("div", null, h(One, { name: "alpha" }), h(One, { name: "beta" }), h(All, {}))); await settle(3);
    const base = { ...draws };
    app.applyStatus(frame()); await settle(3);
    expect(draws).toEqual(base);
    app.applyStatus(frame("working")); await settle(3);
    expect(draws.alpha).toBe(base.alpha);
    expect(draws.beta).toBe(base.beta + 1);
    expect(draws.all).toBe(base.all + 1);
    expect(p.root.querySelector('[data-name="beta"]').textContent).toBe("beta:working");
    app.applyActivity({ instance: "alpha", state: "working" }); await settle(3);
    expect(draws.alpha).toBe(base.alpha + 1);
    expect(p.root.querySelector('[data-name="alpha"]').textContent).toBe("alpha:working");
    await p.unmount();
  });
  it("without select, every new state is drawn — also one that sets an object changed in place", async () => {
    const st = app.createStore({ box: { n: 0 } }); let draws = 0;
    function Box() { const s = app.useStore(st); draws++; return h("p", { id: "box" }, String(s.box.n)); }
    await p.mount(h(Box, {})); await settle(3);
    const was = draws, box = st.get().box; box.n = 1; st.set({ box });
    await settle(3);
    expect(draws).toBe(was + 1);
    expect(p.root.querySelector("#box").textContent).toBe("1");
    await p.unmount();
  });
  it("the slice follows a prop that changes (no stale select)", async () => {
    function Show({ name }: { name: string }) {
      const v = app.useStore(app.appStore, (s: any) => ({ a: s.awaiting[name] ?? null }));
      return h("p", { id: "aw" }, `${name}:${v.a}`);
    }
    app.applyStatus(frame("awaiting_input"));
    await p.mount(h(Show, { name: "alpha" })); await settle(3);
    expect(p.root.querySelector("#aw").textContent).toBe("alpha:null");
    // The store doesn't move: the new name alone must show beta's question.
    await p.mount(h(Show, { name: "beta" })); await settle(3);
    expect(p.root.querySelector("#aw").textContent).toBe("beta:Pick one");
    await p.unmount();
  });
});
