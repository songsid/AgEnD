/**
 * M-4277: every 30 min a CLI blinks a footer notice ("Checking for updates…") for about a second, the pane reads as
 * work, and the Fleet office walked every agent to its desk and back. steadyWorking shows a person working only once
 * working has held WORK_HOLD_MS; until then they keep the state they had. Only the Fleet office (and its share page)
 * passes holdBlips: the Hub room office and every other surface read the live state as before.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { page, type AppPage } from "./helpers/app-harness.js";

let p: AppPage;
let O: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" });
  O = await import("/ui/js/fleet-office.js");
});
afterAll(async () => { await p.unmount(); p.restore(); });

const view = (states: Record<string, string>) => ({
  top: [{ name: "general", state: states.general ?? "idle" }],
  teams: [{ key: "dev", nodes: [{ name: "atlas", state: states.atlas ?? "idle" }, { name: "quill", state: states.quill ?? "idle" }] }],
  rest: { nodes: [{ name: "sage", state: states.sage ?? "idle" }] },
});
const stateIn = (v: any, name: string) => [...v.top, ...v.teams.flatMap((t: any) => t.nodes), ...v.rest.nodes].find((n: any) => n.name === name).state;

/** Feed `steps` ([t, states]) through steadyWorking, keeping `seen` as the Office does; the shown views and wakeAts. */
function run(steps: Array<[number, Record<string, string>]>) {
  let seen = new Map();
  return steps.map(([t, states]) => {
    const given = view(states);
    const r = O.steadyWorking(given, seen, t);
    seen = r.next;
    return { given, ...r };
  });
}

describe("steadyWorking (M-4277)", () => {
  it("a working blip under the hold never shows: the person stays idle", () => {
    const H = O.WORK_HOLD_MS;
    expect(H).toBe(3_000);
    const [a, b, c] = run([[0, {}], [1_000, { atlas: "working" }], [2_000, {}]]);
    expect(a.view).toBe(a.given);
    expect(stateIn(b.view, "atlas")).toBe("idle");
    expect(b.wakeAt).toBe(1_000 + H);
    expect(stateIn(c.view, "atlas")).toBe("idle");
    expect(c.view).toBe(c.given);
    expect(c.wakeAt).toBeNull();
  });

  it("sustained work shows once it has held the hold, and stays working after", () => {
    const H = O.WORK_HOLD_MS;
    const r = run([[0, {}], [1_000, { atlas: "working" }], [1_000 + H - 1, { atlas: "working" }], [1_000 + H, { atlas: "working" }], [60_000, { atlas: "working" }]]);
    expect(stateIn(r[1].view, "atlas")).toBe("idle");
    expect(stateIn(r[2].view, "atlas")).toBe("idle");
    expect(r[2].wakeAt).toBe(1_000 + H);
    expect(stateIn(r[3].view, "atlas")).toBe("working");
    expect(r[3].view).toBe(r[3].given);
    expect(stateIn(r[4].view, "atlas")).toBe("working");
  });

  it("the whole fleet blinking one after another walks nobody; each held from its own start", () => {
    const r = run([[0, {}], [500, { general: "working" }], [1_200, { atlas: "working" }], [1_500, { atlas: "working", sage: "working" }], [2_400, { sage: "working" }]]);
    for (const step of r.slice(1)) for (const name of ["general", "atlas", "quill", "sage"]) expect(stateIn(step.view, name)).toBe("idle");
    expect(r[3].wakeAt).toBe(1_200 + O.WORK_HOLD_MS);
  });

  it("first sight is shown as it is, and other states pass through at once", () => {
    const [a, b] = run([[0, { atlas: "working", quill: "paused" }], [10, { atlas: "needs", quill: "idle" }]]);
    expect(stateIn(a.view, "atlas")).toBe("working");
    expect(a.view).toBe(a.given);
    expect(stateIn(b.view, "atlas")).toBe("needs");
    expect(stateIn(b.view, "quill")).toBe("idle");
  });

  it("a held person keeps the state they had (paused stays paused while the hold runs)", () => {
    const [, b] = run([[0, { quill: "paused" }], [100, { quill: "working" }]]);
    expect(stateIn(b.view, "quill")).toBe("paused");
  });

  // #5008 review: polling pages confirm with a frame read after the hold (confirmedAt), never with the timer alone.
  it("polling: a working sample is shown only when a frame read after the hold still says working", () => {
    const H = O.WORK_HOLD_MS;
    let seen = new Map();
    const step = (t: number, states: Record<string, string>, confirmedAt: number) => {
      const r = O.steadyWorking(view(states), seen, t, H, confirmedAt); seen = r.next; return stateIn(r.view, "atlas");
    };
    expect(step(0, {}, 0)).toBe("idle");
    expect(step(5_000, { atlas: "working" }, 5_000)).toBe("idle");        // one poll caught a blip
    expect(step(8_100, { atlas: "working" }, 5_000)).toBe("idle");        // the timer: the sample is 3.1 s stale
    expect(step(10_000, {}, 10_000)).toBe("idle");                        // the next poll says idle: never shown
    expect(step(15_000, { atlas: "working" }, 15_000)).toBe("idle");
    expect(step(18_100, { atlas: "working" }, 15_000)).toBe("idle");
    expect(step(20_000, { atlas: "working" }, 20_000)).toBe("working");   // a frame after the hold confirms it
  });

  it("only the Fleet office and its share page pass holdBlips; the Hub room office does not", () => {
    const src = (f: string) => readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf8");
    expect(src("fleet-canvas.js")).toMatch(/<\$\{Office\}[^`]*holdBlips=\$\{true\}/);
    expect(src("office-share-page.js")).toMatch(/<\$\{Office\}[^`]*holdBlips=\$\{true\}/);
    expect(src("hub-room-office.js")).not.toContain("holdBlips");
    expect(src("fleet-office.js")).toMatch(/holdBlips = false/);
  });
});
