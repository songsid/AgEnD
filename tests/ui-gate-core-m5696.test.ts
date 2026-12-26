/**
 * M-5696: the UI gate on the ten Core pages (scripts/manual/smoke/smoke-core-ui-gate-m5696.mts runs in CI's ui-gate job, in
 * a real Chrome). Here, without a browser: the gate is found by the runner and opens every Core page; its list of known
 * gaps is well-formed and only shrinks; and the measures it sends to the browser parse there.
 */
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { discover } from "../scripts/ci/ui-gate-smokes.mjs";
import { CORE_PAGES, GATE_KINDS } from "../scripts/manual/smoke-fixture/gate-pages.mjs";
import { contrastMeasure, focusEnd, focusStart, focusStep, pageMeasure } from "../scripts/manual/smoke-fixture/ui-gate-page.mjs";
import { beyond, isComplete, lower, pickPages, sorted, stale, total, widen, type Known } from "../scripts/manual/smoke-fixture/ui-gate-ratchet.mjs";
import { CSP_CONTROL, cspControl, fixAnswers, watchCsp } from "../scripts/manual/smoke-fixture/page-gate-watch.mjs";

const SMOKE = "scripts/manual/smoke/smoke-core-ui-gate-m5696.mts";
const list = JSON.parse(readFileSync("scripts/manual/smoke/ui-gate-core-allowlist.json", "utf8")) as Known;

describe("the Core gate", () => {
  it("runs with the other UI gate smokes in CI, and opens all ten Core pages, and the phone's list of an agent's details", () => {
    expect(discover().map((s: { file: string }) => s.file)).toContain(SMOKE);
    expect(CORE_PAGES).toEqual(["signin", "chat", "needs", "notices", "search", "details", "details-list", "log", "view", "windows-agent", "setup-wizard"]);
    const spec = /const PAGES: Record<CorePage, GatePage> = \{([\s\S]*?)\n\};/.exec(readFileSync(SMOKE, "utf8"))![1]!;
    for (const page of CORE_PAGES) expect(spec, page).toMatch(new RegExp(`^  "?${page}"?: \\{ root: `, "m"));
  });
  it("lists known gaps by kind, each with a count, for pages that exist, sorted as the gate writes them", () => {
    expect(Object.keys(list)).toEqual([...GATE_KINDS]);
    expect(JSON.stringify(list)).toBe(JSON.stringify(sorted(list, GATE_KINDS)));
    for (const [kind, places] of Object.entries(list)) for (const [place, n] of Object.entries(places)) {
      expect(Number.isInteger(n) && n > 0, `${kind}: ${place}`).toBe(true);
      const words = place.split(" "), page = words[1];
      expect(CORE_PAGES, `${kind}: ${place}`).toContain(page);
      expect(kind === "contrast" ? ["light", "dark"] : ["desk", "phone"], place).toContain(words[0]);
    }
  });
  it("sends the browser code that parses there", () => {
    for (const code of [pageMeasure(), pageMeasure(".p-chat"), contrastMeasure(".p-chat"), focusStart(".p-chat"), focusStep(".p-chat"), focusEnd]) {
      expect(() => new Function(`return ${code}`)).not.toThrow();
      expect(code).not.toContain("__name");
    }
    expect(pageMeasure()).toContain("const root = document.body;");
    expect(pageMeasure(".p-chat")).toContain('const root = document.querySelector(".p-chat");');
  });
});

describe("the list only shrinks", () => {
  const allowed: Known = { tap: { "chat button.a": 2, "log a.b": 1 }, focus: {} };
  it("a new place and a higher count are beyond it; the same or fewer are not", () => {
    expect(beyond({ "chat button.a": 2, "log a.b": 0 }, allowed.tap)).toEqual([]);
    expect(beyond({ "chat button.a": 3, "view i.c": 1 }, allowed.tap)).toEqual(["chat button.a ×3 (allowed 2)", "view i.c ×1 (allowed 0)"]);
    expect(beyond({ x: 1 })).toEqual(["x ×1 (allowed 0)"]);
  });
  it("a gap that is gone, or has fewer places, is stale", () => {
    expect(stale({ tap: { "chat button.a": 1 } }, allowed)).toEqual(["tap: chat button.a (1 now, 2 listed)", "tap: log a.b (0 now, 1 listed)"]);
    expect(stale({ tap: { "chat button.a": 2, "log a.b": 1 } }, allowed)).toEqual([]);
  });
  it("lowering writes the smaller list, and refuses when anything would rise", () => {
    expect(lower({ tap: { "chat button.a": 1 } }, allowed, ["tap", "focus"])).toEqual({ list: { tap: { "chat button.a": 1 }, focus: {} } });
    expect(lower({ tap: { "chat button.a": 1 }, focus: { "desk chat a": 1 } }, allowed, ["tap", "focus"])).toEqual({ rises: ["focus: desk chat a ×1 (allowed 0)"] });
  });
  it("two cases of one page keep the larger count, never the sum", () => {
    expect(widen({ a: 2, b: 1 }, { a: 1, b: 3, c: 1 })).toEqual({ a: 2, b: 3, c: 1 });
    expect(total({ a: 2, b: 3 })).toBe(5);
    expect(total()).toBe(0);
  });
});

/** A browser context's two calls, and documents that run its init scripts the way a browser does: before their own. */
function context() {
  const scripts: string[] = [], bindings: Record<string, (line: string) => void> = {};
  const ctx = {
    async exposeBinding(name: string, fn: (source: unknown, line: string) => void) { bindings[name] = (line) => fn({}, line); },
    async addInitScript(s: { content: string }) { scripts.push(s.content); },
  };
  const open = (pathname: string) => {
    const on: Array<(e: unknown) => void> = [];
    for (const s of scripts) new Function("window", "document", "location", s)(bindings, { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === "securitypolicyviolation") on.push(fn); } }, { pathname });
    return { violate: (violatedDirective: string, blockedURI = "inline") => on.forEach((fn) => fn({ violatedDirective, blockedURI })) };
  };
  return { ctx, open };
}

describe("CSP reports", () => {
  it("one on the sign-in page, while it loads, is still there after the page is left", async () => {
    const { ctx, open } = context(), reports = await watchCsp(ctx);
    open("/signin").violate("style-src-attr");
    const app = open("/ui");
    expect(reports).toEqual(["/signin: style-src-attr inline"]);
    app.violate("img-src", "https://example.test/x.png");
    expect(reports).toEqual(["/signin: style-src-attr inline", "/ui: img-src https://example.test/x.png"]);
  });
  it("both contexts are watched before their first page opens, and what they collect is judged", () => {
    const src = readFileSync("scripts/manual/smoke-fixture/page-gate.mts", "utf8");
    const signedOut = src.slice(src.indexOf("const out = await fx.browser.newContext("), src.indexOf("await out.newPage()"));
    expect(signedOut).toContain("const outCsp = await watchCsp(out)");
    expect(src).toMatch(/beforeNavigate: async \(ctx: any\) => \{ await quiet\(ctx\); inCsp = await watchCsp\(ctx\);/);
    expect(src).toContain("const errors = [...outErrors, ...signedIn.errors, ...outCsp, ...inCsp];");
  });
  it("the control proves the watch, and leaves only other reports behind", async () => {
    const visit = (reports: string[], line: string | null) => ({ newPage: async () => ({ goto: async (url: string) => { if (line && url.endsWith(CSP_CONTROL.path)) reports.push(line); }, close: async () => {} }) });
    const reports = ["/signin: style-src-attr inline"];
    expect(await cspControl(visit(reports, `${CSP_CONTROL.path}: script-src-elem inline`), "http://127.0.0.1:1", reports)).toBe(true);
    expect(reports).toEqual(["/signin: style-src-attr inline"]);
    expect(await cspControl(visit(reports, null), "http://127.0.0.1:1", reports)).toBe(false);
  });
});

describe("fixed answers", () => {
  it("one that the second case doesn't ask for is missing there, whatever the first case asked for", () => {
    const server = new EventEmitter(), product: string[] = [];
    server.on("request", (req: { url: string }) => product.push(req.url));
    const answers = fixAnswers(server, [
      { name: "log", is: (p) => p === "/ui/steps", type: "application/json", body: "{}" },
      { name: "terminal", is: (p) => p.startsWith("/api/pane/"), type: "text/plain; charset=utf-8", body: "$" }]);
    const sent: string[] = [], res = { writeHead: () => {}, end: (body: string) => sent.push(body) };
    const get = (url: string, method = "GET") => server.emit("request", { url, method }, res);
    answers.reset(); get("/ui/steps?instance=a"); get("/api/pane/a");
    expect(answers.missing()).toEqual([]);
    answers.reset(); get("/api/pane/a");
    expect(answers.missing()).toEqual(["log"]);
    get("/ui/steps", "POST"); get("/ui/history");
    expect(answers.missing()).toEqual(["log"]);
    expect(product).toEqual(["/ui/steps", "/ui/history"]);
    expect(sent).toEqual(["{}", "$", "$"]);
  });
  it("the gate starts every case from none and judges it by its own", () => {
    const src = readFileSync("scripts/manual/smoke-fixture/page-gate.mts", "utf8"), loop = src.slice(src.indexOf("for (const c of GATE"));
    expect(loop.indexOf("answers.reset();")).toBeGreaterThan(0);
    expect(loop.indexOf("answers.reset();")).toBeLessThan(loop.indexOf("freshPage("));
    expect(loop).toContain("if (!filtered) check(`${cn}:answers`, answers.missing().length === 0, answers.missing());");
  });
});

describe("a run of some pages", () => {
  const all = ["chat", "log", "view"] as const;
  it("a page named twice, or an unknown one, is refused", () => {
    expect(() => pickPages(all, "chat,chat,log")).toThrow("named twice");
    expect(() => pickPages(all, "chat,nope")).toThrow("nope is not one of chat, log, view");
    expect(pickPages(all, "log")).toEqual({ pages: ["log"], filtered: true });
    expect(pickPages(all, undefined)).toEqual({ pages: ["chat", "log", "view"], filtered: false });
  });
  it("never writes the list or calls a gap gone, even when it names every page", () => {
    const run = { full: true, filtered: false, error: false, failed: [] as string[] };
    expect(isComplete(run)).toBe(true);
    expect(isComplete({ ...run, filtered: pickPages(all, "chat,log,view").filtered })).toBe(false);
    expect(isComplete({ ...run, full: false })).toBe(false);
    expect(isComplete({ ...run, error: true })).toBe(false);
    for (const f of ["desk-light-en:log:ready", "x:log:measured", "gate:self-test", "x:answers", "x:csp-watch", "x:log:expected404"]) expect(isComplete({ ...run, failed: [f] }), f).toBe(false);
    expect(isComplete({ ...run, failed: ["x:log:tap"] })).toBe(true);          // a gap: that is what the list is for
  });
});
