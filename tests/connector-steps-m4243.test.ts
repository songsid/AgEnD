/**
 * M-4243 part A (user 12-08: "I can't see what the setup steps are"): each connector card shows its four setup steps
 * (add or bring in, test and read its tools, choose agents, restart those agents) and the next one to do. The Fleet
 * doesn't know when an agent last loaded a change, so restarting is due only after a change made on that card in this
 * visit, and is never marked done: with nothing due, the line says to restart after a change.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
const until = async (test: () => unknown) => { for (let i = 0; i < 120 && !test(); i++) await settle(3); };
const server = (extra: Record<string, unknown> = {}) => ({ id: "wiki", type: "stdio", display_name: "Wiki", command: "npx", args: ["wiki-mcp@1.2.3"], secret_env: [],
  secrets: [], tools: { names: ["search"], recorded_at: "2026-12-08T00:00:00Z", echoed_secret: false }, tools_changed: false, fleet_default: false,
  agents: ["alpha", "beta"], loopback_http: false, ...extra });
const AGENTS = [{ name: "alpha", display_name: "Alpha Writer", servers: ["wiki"], in_hub_answers: false }, { name: "beta", servers: ["wiki"], in_hub_answers: false }];

async function fixture(language: string, srv: Record<string, unknown>, respond: (path: string, options?: any) => { status?: number; body: unknown } | undefined | Promise<{ status?: number; body: unknown } | undefined> = () => undefined) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/connectors", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const calls: string[] = [];
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    calls.push(path);
    const r = (await respond(path, options)) ?? { body: path === "/api/settings/connectors" ? { servers: [srv], agents: AGENTS } : { ok: true } };
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, headers: { get: () => "application/json" }, json: async () => r.body };
  };
  await import("/ui/js/settings-strings.js");
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  const module = await import("/ui/js/settings-agend-connectors.js");
  await pg.mount(h(module.AgendConnectorsSection, {})); await until(() => pg.root.querySelector(".agend-connector-steps"));
  return { pg, calls, module };
}
const steps = (pg: AppPage) => Array.from(pg.root.querySelectorAll(".agend-connector-steps li")).map((li: any) => li.className || "-");
const nextLine = (pg: AppPage) => (pg.root.querySelector(".agend-connector-next") as any).textContent as string;
const removedLine = (pg: AppPage) => (pg.root.querySelector(".agend-connector-removed") as any)?.textContent as string | undefined;
const button = (pg: AppPage, text: string) => Array.from(pg.root.querySelectorAll("button")).find((b: any) => b.textContent.trim() === text) as any;

describe("M-4243: connectorSteps", () => {
  it("each state's done steps, next step and line", async () => {
    const { module } = await fixture("en", server());
    const at = (srv: Record<string, unknown>, opts = {}) => module.connectorSteps(server(srv), opts);
    const none = { load: [], removed: [] };
    expect(at({ tools: null })).toEqual({ done: [true, false, false, false], next: 2, line: "nextTest", ...none });
    expect(at({}, { needsTest: true }), "what it connects to changed: test again").toEqual({ done: [true, false, false, false], next: 2, line: "nextTest", ...none });
    expect(at({ tools_changed: true })).toEqual({ done: [true, false, false, false], next: 2, line: "nextReview", ...none });
    expect(at({ tools_changed: true }, { needsTest: true }), "the saved review may be the earlier connection's: test first")
      .toEqual({ done: [true, false, false, false], next: 2, line: "nextTest", ...none });
    expect(at({ tools_changed: true }, { needsTest: true, reviewing: true }), "a fresh test's changes are reviewed")
      .toEqual({ done: [true, false, false, false], next: 2, line: "nextReview", ...none });
    expect(at({}, { reviewing: true })).toEqual({ done: [true, false, false, false], next: 2, line: "nextReview", ...none });
    expect(at({ agents: [] })).toEqual({ done: [true, true, false, false], next: 3, line: "nextAgents", ...none });
    expect(at({ agents: [] }, { affected: ["beta"] }), "choosing agents comes first; the one taken off is still named")
      .toEqual({ done: [true, true, false, false], next: 3, line: "nextAgents", load: [], removed: ["beta"] });
    expect(at({}, { affected: ["alpha", "beta"] })).toEqual({ done: [true, true, true, false], next: 4, line: "nextRestart", load: ["alpha", "beta"], removed: [] });
    expect(at({ agents: ["alpha"] }, { affected: ["alpha", "beta"] })).toEqual({ done: [true, true, true, false], next: 4, line: "nextRestart", load: ["alpha"], removed: ["beta"] });
    expect(at({}), "never claims a restart happened").toEqual({ done: [true, true, true, false], next: 0, line: "setUp", ...none });
  });
});

describe("M-4243: the steps on a connector card", () => {
  it("set up: steps 1-3 ticked, restart never ticked, the line says to restart after a change (agents by name)", async () => {
    const { pg } = await fixture("en", server());
    expect(pg.root.querySelector(".agend-connector-steps .label").textContent).toBe("Setup steps");
    expect(steps(pg)).toEqual(["done", "done", "done", "-"]);
    expect(pg.root.querySelector(".agend-connector-steps [aria-current]")).toBeNull();
    expect(nextLine(pg)).toBe("Set up. Used by Alpha Writer, beta. After a change, restart them to load it.");
    expect(pg.root.querySelector(".agend-connector-steps li").textContent).toBe("Done Add or bring in");
  });

  it("a tool change to review, then accepted here: review is next, then restarting those agents", async () => {
    const changed = { ok: true, tools: [], recorded: false, changed: { hash: "a".repeat(64), added: ["delete_page"], removed: [], altered: [] } };
    const { pg, calls } = await fixture("en", server(), (path) => path.endsWith("/test") ? { body: changed } : undefined);
    fire(button(pg, "Test and read its tools"), "click"); await until(() => pg.root.textContent.includes("Added: delete_page"));
    expect(steps(pg)).toEqual(["done", "next", "-", "-"]);
    expect(nextLine(pg)).toBe("Next: review its tool changes.");
    fire(button(pg, "Accept the new tools"), "click"); await until(() => calls.some((c) => c.endsWith("/review")));
    await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(steps(pg)).toEqual(["done", "done", "done", "next"]);
    expect(nextLine(pg)).toBe("Next: restart Alpha Writer, beta to load it.");
    const current = pg.root.querySelector(".agend-connector-steps [aria-current=step]") as any;
    expect(current.textContent).toBe("Next step Restart those agents");
  });

  it("agents chosen here: restarting them is next", async () => {
    let view = server({ agents: [] });
    const { pg } = await fixture("en", view, (path) => {
      if (path === "/api/settings/connectors") return { body: { servers: [view], agents: AGENTS } };
      if (path.endsWith("/agents")) { view = server({ agents: ["alpha"] }); return { body: { ok: true } }; }
      return undefined;
    });
    expect(nextLine(pg)).toBe("Next: choose the agents that use it.");
    const alpha = Array.from(pg.root.querySelectorAll(".agend-connector-agent-list input[type=checkbox]"))[0] as any;
    alpha.checked = true; fire(alpha, "change"); await settle(5);
    fire(button(pg, "Save choice"), "click"); await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(nextLine(pg)).toBe("Next: restart Alpha Writer to load it.");
    expect(steps(pg)).toEqual(["done", "done", "done", "next"]);
  });

  it("its first test here records its tools: the agents already chosen restart to load them", async () => {
    let view = server({ tools: null, agents: ["beta"] });
    const { pg } = await fixture("en", view, (path) => {
      if (path === "/api/settings/connectors") return { body: { servers: [view], agents: AGENTS } };
      if (path.endsWith("/test")) { view = server({ agents: ["beta"] }); return { body: { ok: true, tools: [{ name: "search" }], recorded: true } }; }
      return undefined;
    });
    expect(nextLine(pg)).toBe("Next: test it to read its tools.");
    fire(button(pg, "Test and read its tools"), "click"); await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(nextLine(pg)).toBe("Next: restart beta to load it.");
  });

  it("Prism on #4959: an agent taken off is named for a restart; the last one taken off too, beside choosing agents", async () => {
    let view = server();
    const { pg } = await fixture("en", view, (path, options) => {
      if (path === "/api/settings/connectors") return { body: { servers: [view], agents: AGENTS } };
      if (path.endsWith("/agents")) { view = server({ agents: JSON.parse(options.body).agents }); return { body: { ok: true } }; }
      return undefined;
    });
    const radio = Array.from(pg.root.querySelectorAll(".agend-connector-agents input[type=radio]"))[1] as any;   // Chosen agents
    radio.checked = true; fire(radio, "change"); await settle(5);
    const box = (i: number) => Array.from(pg.root.querySelectorAll(".agend-connector-agent-list input[type=checkbox]"))[i] as any;
    box(1).checked = false; fire(box(1), "change"); await settle(5);                  // beta off
    fire(button(pg, "Save choice"), "click"); await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(nextLine(pg)).toBe("Next: restart Alpha Writer to load it.");
    expect(removedLine(pg)).toBe("Also restart beta to remove it.");
    const radio2 = Array.from(pg.root.querySelectorAll(".agend-connector-agents input[type=radio]"))[1] as any;
    radio2.checked = true; fire(radio2, "change"); await settle(5);
    box(0).checked = false; fire(box(0), "change"); await settle(5);                  // alpha off: none left
    fire(button(pg, "Save choice"), "click"); await until(() => nextLine(pg).startsWith("Next: choose"));
    expect(steps(pg)).toEqual(["done", "done", "next", "-"]);
    expect(removedLine(pg)).toBe("Also restart Alpha Writer, beta to remove it.");
  });

  it("Prism on #4959: its command changed in the edit form: testing is next again until a test succeeds", async () => {
    let view = server();
    const { pg, calls } = await fixture("en", view, (path, options) => {
      if (path === "/api/settings/connectors") return { body: { servers: [view], agents: AGENTS } };
      if (path === "/api/settings/connectors/servers/wiki" && options?.method === "PUT") { view = server({ command: "uvx" }); return { body: { ok: true } }; }
      if (path.endsWith("/test")) return { body: { ok: true, tools: [{ name: "search" }], recorded: false } };
      return undefined;
    });
    expect(nextLine(pg)).toContain("Set up.");
    fire(button(pg, "Change"), "click"); await until(() => pg.root.querySelector(".agend-connector-form, form"));
    const command = Array.from(pg.root.querySelectorAll("input[type=text]")).find((i: any) => i.value === "npx") as any;
    command.value = "uvx"; fire(command, "input"); await settle(5);
    fire(pg.root.querySelector("form.agend-connector-form")!, "submit"); await until(() => calls.some((c) => c === "/api/settings/connectors/servers/wiki"));
    await until(() => pg.root.querySelector(".agend-connector-steps") && nextLine(pg) === "Next: test it to read its tools.");
    expect(steps(pg)).toEqual(["done", "next", "-", "-"]);
    fire(button(pg, "Test and read its tools"), "click"); await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(nextLine(pg)).toBe("Next: restart Alpha Writer, beta to load it.");
  });

  it("its address changed, and the new test finds other tools: accepting them finishes step 2", async () => {
    let view = server();
    const changed = { ok: true, tools: [], recorded: false, changed: { hash: "b".repeat(64), added: ["write"], removed: [], altered: [] } };
    const { pg, calls } = await fixture("en", view, (path, options) => {
      if (path === "/api/settings/connectors") return { body: { servers: [view], agents: AGENTS } };
      if (path === "/api/settings/connectors/servers/wiki" && options?.method === "PUT") { view = server({ command: "uvx" }); return { body: { ok: true } }; }
      if (path.endsWith("/test")) return { body: changed };
      return undefined;
    });
    // A test of the earlier connection found other tools; then what it connects to is changed before they are reviewed.
    fire(button(pg, "Test and read its tools"), "click"); await until(() => pg.root.textContent.includes("Added: write"));
    expect(nextLine(pg)).toBe("Next: review its tool changes.");
    fire(button(pg, "Change"), "click"); await until(() => Array.from(pg.root.querySelectorAll("input[type=text]")).some((i: any) => i.value === "npx"));
    const command = Array.from(pg.root.querySelectorAll("input[type=text]")).find((i: any) => i.value === "npx") as any;
    command.value = "uvx"; fire(command, "input"); await settle(5);
    fire(pg.root.querySelector("form.agend-connector-form")!, "submit");
    await until(() => pg.root.querySelector(".agend-connector-steps") && nextLine(pg) === "Next: test it to read its tools.");
    expect(pg.root.textContent, "the earlier connection's test result is gone").not.toContain("Added: write");
    fire(button(pg, "Test and read its tools"), "click"); await until(() => pg.root.textContent.includes("Added: write"));
    expect(nextLine(pg), "the fresh test's changes are reviewed next").toBe("Next: review its tool changes.");
    expect(steps(pg)).toEqual(["done", "next", "-", "-"]);
    fire(button(pg, "Accept the new tools"), "click"); await until(() => calls.some((c) => c.endsWith("/review")));
    await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(nextLine(pg)).toBe("Next: restart Alpha Writer, beta to load it.");
  });

  it("Prism on #4959: while the Fleet is read again after a save, the card already goes by the saved agents", async () => {
    let view = server({ agents: [] }), hold: (() => void) | null = null;
    const { pg } = await fixture("en", view, (path) => {
      if (path === "/api/settings/connectors") {
        const body = { servers: [view], agents: AGENTS };
        return hold === null ? { body } : new Promise((done) => { const go = hold!; hold = () => { go(); done({ body }); }; });
      }
      if (path.endsWith("/agents")) { hold = () => {}; view = server({ agents: ["alpha"] }); return { body: { ok: true } }; }
      return undefined;
    });
    const alpha = Array.from(pg.root.querySelectorAll(".agend-connector-agent-list input[type=checkbox]"))[0] as any;
    alpha.checked = true; fire(alpha, "change"); await settle(5);
    fire(button(pg, "Save choice"), "click"); await until(() => nextLine(pg).startsWith("Next: restart"));
    expect(nextLine(pg), "before the read answers").toBe("Next: restart Alpha Writer to load it.");
    expect(removedLine(pg)).toBeUndefined();
    expect(button(pg, "Save choice").disabled, "no second save while the first one's read is out").toBe(true);
    const release = hold as unknown as () => void; hold = null; release(); await settle(10);
    expect(nextLine(pg)).toBe("Next: restart Alpha Writer to load it.");
    expect(removedLine(pg)).toBeUndefined();
    expect(button(pg, "Save choice").disabled).toBe(false);
  });

  it("once the Fleet is read again, the card goes by its answer, not by the choice it held", async () => {
    // Another tab took the agent off again before this read: the Fleet's answer is what the card shows.
    const { pg } = await fixture("en", server({ agents: [] }), (path) => path.endsWith("/agents") ? { body: { ok: true } } : undefined);
    const alpha = Array.from(pg.root.querySelectorAll(".agend-connector-agent-list input[type=checkbox]"))[0] as any;
    alpha.checked = true; fire(alpha, "change"); await settle(5);
    fire(button(pg, "Save choice"), "click"); await until(() => removedLine(pg)); await settle(10);
    expect(nextLine(pg)).toBe("Next: choose the agents that use it.");
    expect(removedLine(pg)).toBe("Also restart Alpha Writer to remove it.");
  });

  it.each([["newer", [1, 0]], ["older", [0, 1]]] as const)("Prism on #4959: saves on two cards, the %s read answers first: each card keeps its own choice", async (_first, order) => {
    let wiki = server({ agents: [] }), docs = server({ id: "docs", display_name: "Docs", agents: [] }), holding = false;
    const held: (() => void)[] = [];
    const { pg } = await fixture("en", wiki, (path) => {
      if (path === "/api/settings/connectors") {
        const body = { servers: [wiki, docs], agents: AGENTS };
        return holding ? new Promise((done) => { held.push(() => done({ body })); }) : { body };
      }
      if (path.endsWith("/wiki/agents")) { holding = true; wiki = server({ agents: ["alpha"] }); return { body: { ok: true } }; }
      if (path.endsWith("/docs/agents")) { docs = server({ id: "docs", display_name: "Docs", agents: ["beta"] }); return { body: { ok: true } }; }
      return undefined;
    });
    await until(() => pg.root.querySelectorAll(".agend-connector-steps").length === 2);
    const card = (i: number) => ({
      box: (Array.from(pg.root.querySelectorAll(".agend-connector-agent-list"))[i] as any).querySelectorAll("input[type=checkbox]"),
      save: Array.from(pg.root.querySelectorAll("button")).filter((b: any) => b.textContent.trim() === "Save choice")[i] as any,
    });
    const lines = () => Array.from(pg.root.querySelectorAll(".agend-connector-next")).map((x: any) => x.textContent);
    const removed = () => Array.from(pg.root.querySelectorAll(".agend-connector-removed")).map((x: any) => x.textContent);
    const want = ["Next: restart Alpha Writer to load it.", "Next: restart beta to load it."];
    let c = card(0); c.box[0].checked = true; fire(c.box[0], "change"); await settle(5);
    fire(c.save, "click"); await until(() => held.length === 1);
    c = card(1); c.box[1].checked = true; fire(c.box[1], "change"); await settle(5);
    fire(c.save, "click"); await until(() => held.length === 2);
    expect(lines(), "while both reads are out").toEqual(want);
    held[order[0]](); await settle(15);
    expect(lines(), "after the first answer").toEqual(want); expect(removed()).toEqual([]);
    held[order[1]](); await settle(15);
    expect(lines(), "after both answers").toEqual(want); expect(removed()).toEqual([]);
  });

  it("only its name changed in the edit form: no new test is asked for", async () => {
    let view = server();
    const { pg, calls } = await fixture("en", view, (path, options) => {
      if (path === "/api/settings/connectors") return { body: { servers: [view], agents: AGENTS } };
      if (path === "/api/settings/connectors/servers/wiki" && options?.method === "PUT") { view = server({ display_name: "Wiki 2" }); return { body: { ok: true } }; }
      return undefined;
    });
    fire(button(pg, "Change"), "click"); await until(() => Array.from(pg.root.querySelectorAll("input[type=text]")).some((i: any) => i.value === "Wiki"));
    const name = Array.from(pg.root.querySelectorAll("input[type=text]")).find((i: any) => i.value === "Wiki") as any;
    name.value = "Wiki 2"; fire(name, "input"); await settle(5);
    fire(pg.root.querySelector("form.agend-connector-form")!, "submit"); await until(() => calls.some((c) => c === "/api/settings/connectors/servers/wiki"));
    await until(() => pg.root.querySelector(".agend-connector-steps") && nextLine(pg).startsWith("Next: restart"));
    expect(steps(pg)).toEqual(["done", "done", "done", "next"]);
  });

  it("not tested yet, in zh-TW: testing is next", async () => {
    const { pg } = await fixture("zh-TW", server({ tools: null }));
    expect(pg.root.querySelector(".agend-connector-steps .label").textContent).toBe("設定步驟");
    expect(steps(pg)).toEqual(["done", "next", "-", "-"]);
    expect(nextLine(pg)).toBe("下一步：測試它，讀取它的工具。");
    expect(Array.from(pg.root.querySelectorAll(".agend-connector-steps li")).map((li: any) => li.textContent))
      .toEqual(["已完成 新增或匯入", "下一步 測試並讀取工具", "選擇 Agent", "重新啟動這些 Agent"]);
  });

  it("no agents chosen: choosing them is next; the zh-TW lines for each state", async () => {
    const { pg } = await fixture("zh-TW", server({ agents: [] }));
    expect(steps(pg)).toEqual(["done", "done", "next", "-"]);
    expect(nextLine(pg)).toBe("下一步：選擇要使用它的 Agent。");
    const i18n = await import("/assets/app-i18n.js");
    expect(i18n.t("agendConnectors.nextReview")).toBe("下一步：檢視它的工具變更。");
    expect(i18n.t("agendConnectors.nextRestart", "A")).toBe("下一步：重新啟動 A 來載入這個連接器。");
    expect(i18n.t("agendConnectors.setUp", "A")).toBe("已設定完成。使用的 Agent：A。變更後要重新啟動它們才會生效。");
    expect(i18n.t("agendConnectors.restartRemoved", "A")).toBe("也要重新啟動 A，才會移除這個連接器。");
  });

  it("styled: a numbered row, ticks for done, the next one filled", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
    expect(css).toContain(".agend-connector-steps li.done::before { content: \"✓\"");
    expect(css).toContain(".agend-connector-steps li.next::before { background: var(--text)");
  });
});
