/**
 * M-4378 (the user, 12-11): Settings › Access & security › Personal assistant showed only http://localhost:19280/mcp/fleet,
 * which a Muse in the cloud cannot reach. With a saved fixed hostname (web.public_link.hostname) the card shows
 * https://<hostname>/mcp/fleet first, with Copy, and says the cloud app needs it; without one it says a cloud Muse needs
 * a fixed named link and where it is set. As rendered (the real Settings panel in the mini DOM, a fake fetch).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupGuide } from "../src/connect/assistant-setup.js";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { buildSettingsImpactSchema } from "../src/instance-config-impact.js";

const schema = buildSettingsImpactSchema();
let p: AppPage, fleet: any, i18n: any, museTokens: unknown[] = [], museReads = 0;
let refusal: string | null = null, refusalStatus = 403, make = "";
/** When set, the next muse-door read samples the tokens now and answers only once this resolves. */
let holdNextRead: Promise<void> | null = null;
const copied: string[] = [];
const realFetch = (globalThis as any).fetch;
const fakeFetch = async (path: string, init: { method?: string } = {}) => {
  const method = init.method ?? "GET";
  if (method === "GET" && path === "/api/settings/muse-door" && refusal) {
    return { ok: false, status: refusalStatus, json: async () => ({ error: refusal }) };
  }
  if (method === "GET" && path === "/api/settings/muse-door" && holdNextRead) {
    museReads++;
    const sampled = { tokens: museTokens }, hold = holdNextRead;
    holdNextRead = null;
    await hold;
    return { ok: true, status: 200, json: async () => sampled };
  }
  const body = (() => {
    if (method !== "GET") return { ok: true };
    if (path === "/api/settings/muse-door?guide=en") return { guide: setupGuide.en };
    if (path === "/api/settings/muse-door?guide=zh-TW") return { guide: setupGuide["zh-TW"] };
    if (path === "/api/settings/schema") return schema;
    if (path === "/api/settings/fleet/raw") return fleet;
    if (path === "/api/settings/classic") return { channels: {}, defaults: {} };
    if (path === "/api/settings/connections") return [];
    if (path === "/api/settings/muse-door") { museReads++; return { tokens: museTokens, ...(make ? { make } : {}) }; }
    if (path === "/api/fleet") return { version: "2.2.0", instances: [] };
    return [];
  })();
  return { ok: true, status: 200, json: async () => body };
};
beforeAll(async () => {
  p = page({ url: "http://localhost:19280/settings/access" });
  (globalThis as any).fetch = fakeFetch;
  (p.window as any).navigator = { ...(p.window as any).navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } };
  (globalThis as any).navigator = (p.window as any).navigator;
  i18n = await import("/assets/app-i18n.js");
});
afterAll(() => { i18n.setLang("en"); p.restore(); (globalThis as any).fetch = realFetch; });
beforeEach(() => { copied.length = 0; museTokens = []; museReads = 0; refusal = null; refusalStatus = 403; make = ""; holdNextRead = null; i18n.setLang("en"); });
afterEach(async () => { await p.unmount(); });

async function openMuse(hostname?: string, lang = "en", link: Record<string, unknown> = {}) {
  fleet = { defaults: { locale: lang }, instances: {}, channels: [], ...(hostname !== undefined ? { web: { public_link: { hostname, tunnel_token_env: "AGEND_CLOUDFLARE_TUNNEL_TOKEN", ...link } } } : {}) };
  i18n.setLang(lang);
  const { SettingsPanel } = await import("/ui/js/panel-settings.js");
  await p.unmount();
  await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "access" }, navKey: "settings:access" }));
  await settle(12);
  const label = lang === "zh-TW" ? "個人助理" : "Personal assistant";
  const tab = [...p.root.querySelectorAll("[role=tab]")].find(b => b.textContent === label);
  expect(tab).toBeDefined();
  fire(tab!, "click");
  await settle(6);
  const $ = (id: string) => p.root.querySelector(`#${id}`) as any;
  const text = () => ($("museDoor")?.textContent ?? "").replace(/\s+/g, " ");
  return { $, text };
}

describe("M-4724: Personal assistant token management", () => {
  // #6243: the fixed link's server says why this browser can't create one.
  const overLink = async (lang: string, state: string, mark: "admin" | "verified" | "" = "admin") => {
    Object.assign(document.body.dataset, { publicLink: "1" }, mark ? { fixedLink: mark } : {}); (await import("/assets/web-authorize.js" as string)).resetWebAuthorization(); make = state;
    return openMuse("demo.example.org", lang);
  };
  afterEach(() => { for (const k of ["publicLink", "fixedLink"]) delete document.body.dataset[k]; });
  it.each([
    ["en", "only a verified administrator can create a token.", "Create token", "Revoke"],
    ["zh-TW", "只有已驗證的管理員能建立權杖。", "建立權杖", "撤銷"],
  ])("over the fixed link, unverified (%s): lists and revokes, and says who creates one", async (lang, note, create, revoke) => {
    museTokens = [{ id: "t", label: "my Muse", person: "Pat", created_at: "2026-12-11T01:00:00.000Z", revoked_at: null, last_used_at: null }];
    const { $, text } = await overLink(lang, "verified"); const buttons = [...$("museDoor").querySelectorAll("button")].map((b: any) => b.textContent);
    expect(text()).toContain(note); expect(text()).toContain("my Muse"); expect([...$("museDoor").querySelectorAll(".s-muse-tokens small")]).toHaveLength(2); expect(text()).not.toContain(". ·"); expect(buttons).toContain(revoke); expect(buttons).not.toContain(create); expect($("museDoor").querySelector("[data-link-gate]")).not.toBeNull();
    expect($("museLocalAddress")).toBeNull();                     // the link's own address isn't the AgEnD computer's
  });
  it("on a Fleet with no chat account: where to create one", async () => {
    const { $, text } = await overLink("en", "chat_account", "verified"); expect(text()).toContain("so create the token on the AgEnD computer."); expect($("museDoor").querySelector("[data-link-gate]")).toBeNull(); expect(text()).not.toContain("Create token");
  });
  it("a verified browser creates one, and reads what ends it", async () => {
    const { $ } = await overLink("en", "", "verified"); fire([...$("museDoor").querySelectorAll("button")].find((b: any) => b.textContent === "Create token") as any, "click"); await settle(4);
    expect($("museTokenName").closest(".field")).not.toBeNull(); expect(p.root.textContent).toContain("Pressing Not me for this browser, or sending /web revoke, also revokes it.");
  });
  it("over the temporary link it says what to open instead, not that saving failed", async () => {
    refusal = "public web request refused"; refusalStatus = 404; const { text } = await overLink("en", "", ""); expect(text()).toContain("This can't be done over a temporary public link."); expect(text()).not.toContain("Couldn't save");
  });

  it("keeps creation available locally even with a fixed link configured", async () => {
    const { text } = await openMuse("demo.example.org");
    expect(text()).toContain("Create token");
    expect(text()).not.toContain("only a verified administrator");
  });

  it("does not mislabel other refusals as local-only", async () => {
    refusal = "other";
    const { text } = await openMuse("demo.example.org");
    expect(text()).toContain("Couldn't save");
    expect(text()).not.toContain("only a verified administrator");
  });
});

describe("M-5542: setup prompt", () => {
  it.each(["en", "zh-TW"] as const)("copies the selected header and the canonical guide in %s", async language => {
    museTokens = [{ id: "private-id", label: "private-label", person: "private-person", secret: "private-secret" }];
    const { $ } = await openMuse("https://Fleet.Example.org/", language);
    const picker = $("museAssistant");
    expect([...picker.querySelectorAll("option")].map(o => o.textContent)).toEqual([
      "Muse", "Grok Bot", "Dot", "Claude Duet", language === "en" ? "Other" : "其他",
    ]);
    for (const name of ["Muse", "Grok Bot", "Dot", "Claude Duet", "other"]) {
      if (name !== "Muse") {
        picker.value = name;
        fire(picker, "change");
        await settle();
      }
      const prompt = $("musePrompt").value;
      const [header, ...body] = prompt.split("\n\n");
      expect(header).toContain("https://fleet.example.org/mcp/fleet");
      if (name === "other") expect(header).not.toMatch(/Muse|Grok Bot|Dot|Claude Duet|other/i);
      else expect(header).toContain(name);
      expect(body.join("\n\n")).toBe(setupGuide[language].replaceAll("https://YOUR_HOST", "https://fleet.example.org"));
      expect(prompt).not.toMatch(/private-|localhost|YOUR_HOST/);
      fire($("museCopyPrompt"), "click");
      await settle();
      expect(copied.pop()).toBe(prompt);
    }
  });
  it("withholds the prompt and opens Public & sharing without a fixed host", async () => {
    const { $ } = await openMuse();
    expect($("musePrompt")).toBeNull();
    expect($("museCopyPrompt")).toBeNull();
    fire($("museOpenSharing"), "click");
    await settle();
    expect($("access-tab-sharing").getAttribute("aria-selected")).toBe("true");
  });
  it("never inserts local addresses, credentials or command syntax into setup instructions", async () => {
    const { cloudDoorUrl } = await import("/ui/js/settings-muse-door.js");
    for (const bad of ["localhost", "127.0.0.1", "a.local", "a.localhost", "id@a.com", "a.com;id", "a.com/$(id)", "a.com?key=abc"]) {
      expect(cloudDoorUrl(bad)).toBe("");
    }
  });
});

describe("M-4378: the Personal assistant card's address", () => {
  it.each([
    ["en", "Personal assistant", "Connect your personal assistant (for example Muse, Grok Bot, Dot, Claude Duet) to this Fleet's agents."],
    ["zh-TW", "個人助理", "連接你的個人助理（例如 Muse、Grok Bot、Dot、Claude Duet），讓它呼叫這個 Fleet 的 Agent。"],
  ])("names the tab and card in %s and introduces all four examples", async (lang, label, lead) => {
    const w = await openMuse(undefined, lang);
    expect(w.$("museDoor").querySelector("h3").textContent).toBe(label);
    expect(w.text()).toContain(lead);
    expect(w.text()).toContain(lang === "en" ? "Use one token for both connections." : "兩種連線方式共用同一個權杖。");
    expect(w.text()).toContain("MCP");
    expect(w.text()).toContain("WSS");
  });
  it("with a fixed hostname: https://<hostname>/mcp/fleet first, with Copy, and the cloud note; localhost after it", async () => {
    const w = await openMuse("https://Agend.Example.net/");
    expect(w.$("museCloudAddress").textContent).toBe("https://agend.example.net/mcp/fleet");
    expect(w.text()).toContain("Cloud address");
    expect(w.text()).toContain("Keep your fixed link open so your assistant can connect.");
    expect(w.text().indexOf("https://agend.example.net/mcp/fleet")).toBeLessThan(w.text().indexOf("http://localhost:19280/mcp/fleet"));
    expect(w.$("museLocalAddress").textContent).toBe("http://localhost:19280/mcp/fleet");
    expect(w.text()).toContain("Address on the AgEnD computer only");
    expect(w.$("museNeedsFixed")).toBeNull();
    fire(w.$("museCopyCloud"), "click"); await settle(4);
    expect(copied).toEqual(["https://agend.example.net/mcp/fleet"]);
  });
  it("public links off: the saved address and Copy stay, and the note says the fixed named link must be open (#5111 review)", async () => {
    const w = await openMuse("agend.example.net", "en", { allow_public: false });
    expect(w.$("museCloudAddress").textContent).toBe("https://agend.example.net/mcp/fleet");
    expect(w.$("museCopyCloud")).not.toBeNull();
    expect(w.text()).toContain("Keep your fixed link open so your assistant can connect.");
  });
  it("without one: the localhost address and the line saying a cloud Muse needs a fixed named link, and where", async () => {
    for (const hostname of [undefined, "", "  "]) {
      const w = await openMuse(hostname);
      expect(w.$("museCloudAddress"), String(hostname)).toBeNull();
      expect(w.$("museCopyCloud")).toBeNull();
      expect(w.$("museLocalAddress").textContent).toBe("http://localhost:19280/mcp/fleet");
      expect(w.$("museNeedsFixed").textContent).toBe("Cloud assistants can’t reach localhost. Set a fixed public hostname first.");
    }
  });
  it("worded in zh-TW too", async () => {
    let w = await openMuse("agend.example.net", "zh-TW");
    expect(w.text()).toContain("雲端連線網址");
    expect(w.text()).toContain("請保持固定網址開啟，讓助理可以連線。");
    expect(w.text()).toContain("只在 AgEnD 電腦上可用的網址");
    w = await openMuse(undefined, "zh-TW");
    expect(w.$("museNeedsFixed").textContent).toBe("雲端助理無法連到 localhost。請先設定固定公開網域。");
  });
});

describe("M-4378: each token row shows its last use", () => {
  const row = (over: Record<string, unknown>) => ({ id: "a", label: "my Muse", person: "Han", created_at: "2026-12-10T08:00:00.000Z", revoked_at: null, last_used_at: null, ...over });
  it("Last used <time> once Muse has connected; Not used yet before", async () => {
    museTokens = [row({ id: "a", label: "used", last_used_at: "2026-12-11T01:00:00.000Z" }), row({ id: "b", label: "fresh" })];
    const w = await openMuse("agend.example.net");
    const lines = [...(p.root.querySelectorAll(".s-muse-last-used") as any)].map((el: any) => el.textContent);
    // Local date and time for people (the leader, 12-11), never the stored ISO text; Created too.
    const local = (iso: string, locale: string) => new Date(iso).toLocaleString(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    expect(lines).toEqual([`Last used ${local("2026-12-11T01:00:00.000Z", "en-GB")}`, "Not used yet"]);
    expect(lines[0]).toMatch(/2026/);
    expect(w.text()).toContain(`Created ${local("2026-12-10T08:00:00.000Z", "en-GB")}`);
    expect(w.text()).not.toMatch(/\d{4}-\d\d-\d\dT/);
  });
  it("in zh-TW", async () => {
    museTokens = [row({ id: "a", last_used_at: "2026-12-11T01:00:00.000Z" }), row({ id: "b" })];
    await openMuse(undefined, "zh-TW");
    const local = new Date("2026-12-11T01:00:00.000Z").toLocaleString("zh-TW", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
    expect([...(p.root.querySelectorAll(".s-muse-last-used") as any)].map((el: any) => el.textContent)).toEqual([`上次使用 ${local}`, "還沒使用過"]);
  });
});

// #5111 review (Prism): a person connects Muse with the card open; "Not used yet" must not stay. Inactive tabs stay
// mounted, so the card reads the list again each time its tab is shown, and every MUSE_REFRESH_MS while it is.
describe("M-4378: the card follows a connection while it is open", () => {
  const row = (over: Record<string, unknown>) => ({ id: "a", label: "my Muse", person: "Han", created_at: "2026-12-10T08:00:00.000Z", revoked_at: null, last_used_at: null, ...over });
  const lastUsed = () => [...(p.root.querySelectorAll(".s-muse-last-used") as any)].map((el: any) => el.textContent);
  const tabNamed = (re: RegExp) => [...(p.root.querySelectorAll("[role=tab]") as any)].find((b: any) => re.test(b.textContent));
  it("switching away and back to the tab reads the list again", async () => {
    museTokens = [row({})];
    await openMuse();
    expect(lastUsed()).toEqual(["Not used yet"]);
    museTokens = [row({ last_used_at: "2026-12-11T01:00:00.000Z" })];
    fire(tabNamed(/Public/), "click"); await settle(6);
    const reads = museReads;
    fire(tabNamed(/^Personal assistant$/), "click"); await settle(6);
    expect(museReads).toBe(reads + 1);
    expect(lastUsed()[0]).toMatch(/^Last used /);
  });
  it("while the tab is shown, a timer reads it again; another tab shown stops it", async () => {
    const { MUSE_REFRESH_MS } = await import("/ui/js/settings-muse-door.js");
    const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
    const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
    (globalThis as any).setInterval = (fn: () => void, ms: number) => { const t = { fn, ms, live: true }; if (ms === MUSE_REFRESH_MS) { timers.push(t); return t; } return realSet(fn, ms); };
    (globalThis as any).clearInterval = (t: any) => { if (t && timers.includes(t)) t.live = false; else realClear(t); };
    try {
      museTokens = [row({})];
      await openMuse();
      expect(lastUsed()).toEqual(["Not used yet"]);
      const live = () => timers.filter(t => t.live);
      expect(live()).toHaveLength(1);
      museTokens = [row({ last_used_at: "2026-12-11T01:00:00.000Z" })];
      live()[0]!.fn(); await settle(6);
      expect(lastUsed()[0]).toMatch(/^Last used /);
      fire(tabNamed(/Public/), "click"); await settle(6);
      expect(live(), "no timer while another tab is shown").toHaveLength(0);
    } finally { (globalThis as any).setInterval = realSet; (globalThis as any).clearInterval = realClear; }
  });
});

// #5111 review (Prism): a poll that sampled before a revoke must not land after the newer read and show the token live.
describe("M-4378: only the latest read of the list is shown", () => {
  const row = (over: Record<string, unknown>) => ({ id: "a", label: "my Muse", person: "Han", created_at: "2026-12-10T08:00:00.000Z", revoked_at: null, last_used_at: null, ...over });
  it("an older reply held until a newer one has rendered is dropped", async () => {
    const { MUSE_REFRESH_MS } = await import("/ui/js/settings-muse-door.js");
    const timers: Array<{ fn: () => void; live: boolean }> = [];
    const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
    (globalThis as any).setInterval = (fn: () => void, ms: number) => { if (ms === MUSE_REFRESH_MS) { const t = { fn, live: true }; timers.push(t); return t; } return realSet(fn, ms); };
    (globalThis as any).clearInterval = (t: any) => { if (t && timers.includes(t)) t.live = false; else realClear(t); };
    try {
      museTokens = [row({})];
      const w = await openMuse();
      const revokeButtons = () => w.$("museDoor").querySelectorAll("button.btn-danger").length;
      expect(revokeButtons()).toBe(1);
      const poll = timers.filter(t => t.live)[0]!;
      let release!: () => void;
      holdNextRead = new Promise<void>(r => { release = r; });
      poll.fn();                                                              // the older read: samples the token live, held
      await settle(2);
      museTokens = [row({ revoked_at: "2026-12-11T02:00:00.000Z" })];
      poll.fn(); await settle(6);                                             // the newer read: revoked, rendered
      expect(revokeButtons()).toBe(0);
      expect(w.text()).toContain("Token revoked.");
      release(); await settle(6);                                             // the older reply lands last
      expect(revokeButtons(), "the revoked token is not shown live again").toBe(0);
    } finally { (globalThis as any).setInterval = realSet; (globalThis as any).clearInterval = realClear; }
  });
});
