/**
 * S-362: a member port this computer cannot reach is named (address and port, and that the Hub's web page may still open),
 * the Fleet's own snake_case refusals have words, and the Hub address box's whole input pasted into the pairing field points
 * up to that box.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let fleet: any, refusal: any, words: any, pairing: any, i18n: any;
const mounted: AppPage[] = [], id = "0f1e2d3c-4b5a-4968-8776-655443322110";
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: "en" } });
  fleet = await import("/ui/js/settings-hub-company-join.js"); refusal = await import("/ui/js/settings-hub-join-refusal.js");
  words = await import("/ui/js/hub-company-join-strings.js"); pairing = await import("/ui/js/hub-pairing-form-strings.js"); i18n = await import("/assets/app-i18n.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } i18n.setLang("en"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const held = { operationId: id, handoffId: id, state: "held", reason: "member-unreachable", issued: false, outcomeKnown: true,
  hubOrigin: "https://hub.example.test", memberOrigin: "https://hub.example.test:9443", expiresAt: Date.now() + 600_000 };
async function heldCard(lang: string, operation: unknown = held) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, operation }) })));
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: lang } }); mounted.push(p); i18n.setLang(lang);
  await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12); return p;
}
const buttons = (p: AppPage) => [...p.root.querySelectorAll("button")].map((b: any) => b.textContent);
describe("S-362: a member port this computer cannot reach", () => {
  it.each([
    ["en", "This Fleet can't reach hub.example.test:9443, the address the Hub uses to connect Fleets. The Hub web page may still open while this port is blocked.", "Recover this connection", "Cancel connection"],
    ["zh-TW", "這個 Fleet 連不上 hub.example.test:9443，這是 Hub 用來連接 Fleet 的位址。這個連接埠被擋住時，Hub 網頁仍可能正常開啟。", "恢復這次連接", "取消連接"],
  ])("the held card names the member address and port (%s); Recover is not offered, Cancel is", async (lang, text, recover, cancel) => {
    const p = await heldCard(lang);
    expect(p.root.textContent).toContain(text);
    expect(p.root.textContent).not.toContain(lang === "en" ? "could not be confirmed" : "無法確認");
    expect(buttons(p)).not.toContain(recover); expect(buttons(p)).toContain(cancel);
  });
  it.each([
    ["en", "This Fleet can't reach hub.example.test:9443, the address the Hub uses to connect Fleets. The Hub may already have this request.", "Recover this connection"],
    ["zh-TW", "這個 Fleet 連不上 hub.example.test:9443，這是 Hub 用來連接 Fleet 的位址。Hub 可能已經收到這次請求。", "恢復這次連接"],
  ])("#4977 r2: after the push went out, the held card names the address AND keeps Recover (%s)", async (lang, text, recover) => {
    const p = await heldCard(lang, { ...held, reason: "member-unreachable-recover" });
    expect(p.root.textContent).toContain(text); expect(buttons(p)).toContain(recover);
    expect(p.root.textContent).not.toContain(lang === "en" ? "start again" : "重新開始");
  });
  // #4977 (leader): opening a port can outlast the attempt's 10 minutes. Recover pressed late ends on the existing timed-out
  // words (nothing created: Press again), or — when a lost reply leaves that unknown — the expired words naming what to check.
  it.each([
    [true, "This attempt timed out and nothing was created. Press again."],
    [false, "This connection request expired. If a Fleet was already created, inspect or revoke that exact Fleet on the Hub before starting again."],
  ])("Recover pressed after the deadline (outcome known: %s) ends on the expired words, not a refusal or unknown", async (known, words) => {
    let ended = false; const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
      if (init.method === "POST") { posts.push(path); if (path.endsWith("/resume")) { ended = true; return { ok: false, status: 409, json: async () => ({ ok: false, error: "expired" }) }; } }
      const operation = !ended ? { ...held, reason: "member-unreachable-recover", outcomeKnown: known }
        : known ? { ...held, reason: "expired", state: "ended" } : { ...held, reason: "expired", outcomeKnown: false };
      return { ok: true, status: 200, json: async () => path.startsWith("/api/settings/pending") ? [] : { ok: true, operation } };
    }));
    const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: "en" } }); mounted.push(p); i18n.setLang("en");
    await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12);
    fire([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Recover this connection") as any, "click"); await settle(16);
    expect(posts.some(x => x.endsWith("/resume"))).toBe(true);
    expect(p.root.textContent).toContain(words);
    expect(p.root.textContent).not.toContain("does not have permission"); expect(p.root.textContent).not.toContain("could not be confirmed");
    expect(buttons(p)).not.toContain("Recover this connection");
  });
  // #4977 r3: another session's held attempt, Recover pressed late. Its explicit status needs that session (403), so the page
  // refreshes through discovery only and keeps the expiry words; Recover is not left behind.
  it("another session's attempt, Recover pressed late: the expiry stays and Recover goes, with no explicit status read", async () => {
    let ended = false; const gets: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
      if (init.method === "POST") return path.endsWith("/resume") ? (ended = true, { ok: false, status: 409, json: async () => ({ ok: false, error: "expired" }) }) : { ok: true, status: 200, json: async () => ({}) };
      if (path.startsWith("/api/settings/pending")) return { ok: true, status: 200, json: async () => [] };
      gets.push(path);
      if (path.includes("operationId=")) return { ok: false, status: 403, json: async () => ({ ok: false, error: "denied" }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, operation: ended ? null : { ...held, handoffId: null, foreign: true, reason: "member-unreachable-recover" } }) };
    }));
    const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: "en" } }); mounted.push(p); i18n.setLang("en");
    await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12);
    fire([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Recover this connection") as any, "click"); await settle(16);
    expect(p.root.textContent).toContain("This connection request expired. If a Fleet was already created, inspect or revoke that exact Fleet on the Hub before starting again.");
    expect(p.root.textContent).not.toContain("does not have permission");
    expect(buttons(p)).not.toContain("Recover this connection");
    expect(gets.filter(x => x.includes("operationId="))).toEqual([]);
  });
  // #4977 r4: the joinWait tab polls. (1) Later discoveries that no longer list the attempt keep its expiry; (2) a poll already
  // in flight when the refusal arrives, answering the old held row, does not bring Recover back.
  it.each(["empty discoveries after", "a poll in flight answering held"])("the waiting tab keeps the expiry and no Recover: %s", async order => {
    let ended = false, release: ((v: unknown) => void) | null = null; const EXPIRED = "This connection request expired.";
    const row = { ...held, handoffId: null, foreign: true, reason: "member-unreachable-recover" };
    const answer = (operation: unknown) => ({ ok: true, status: 200, json: async () => ({ ok: true, operation }) });
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
      if (init.method === "POST") return path.endsWith("/resume") ? (ended = true, { ok: false, status: 409, json: async () => ({ ok: false, error: "expired" }) }) : answer(null);
      if (path.startsWith("/api/settings/pending")) return { ok: true, status: 200, json: async () => [] };
      if (order === "a poll in flight answering held" && !ended && release === null && hold) return new Promise(resolve => { release = resolve; });
      return answer(ended ? null : row);
    }));
    let hold = false;
    const p = page({ url: `http://127.0.0.1:19290/settings/hub?joinWait=${"1".repeat(8)}-2222-4333-8444-555555555555&joinConsent=1#target=https%3A%2F%2Fhub.example.test`, storage: { agend_lang: "en" } });
    mounted.push(p); i18n.setLang("en");
    await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12);
    expect(buttons(p)).toContain("Recover this connection");
    if (order === "a poll in flight answering held") { hold = true; await new Promise(r => setTimeout(r, 1700)); await settle(4); expect(release).not.toBeNull(); }
    fire([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Recover this connection") as any, "click"); await settle(16);
    if (release) { (release as (v: unknown) => void)(answer(row)); await settle(16); }
    expect(p.root.textContent).toContain(EXPIRED); expect(buttons(p)).not.toContain("Recover this connection");
    await new Promise(r => setTimeout(r, 3300)); await settle(16);   // two more polls, each discovering nothing
    expect(p.root.textContent).toContain(EXPIRED); expect(buttons(p)).not.toContain("Recover this connection");
    expect(p.root.textContent).not.toContain("does not have permission");
  }, 15_000);
  // #4977 r5: expired Recover on an attempt whose outcome is open (held, Cancel offered), then a successful Cancel, then polls:
  // the cancellation stands — the old expiry is not put back, the held row is not brought back.
  it.each(["discovery lists nothing", "discovery lists it cancelled", "cancelled in another tab"])("expired Recover, successful Cancel, more polls (%s): the cancellation stands", async after => {
    let stage: "held" | "expired" | "cancelled" = "held"; const EXPIRED = "This connection request expired.";
    const row = { ...held, handoffId: null, foreign: true, outcomeKnown: false, reason: "member-unreachable-recover" };
    const answer = (operation: unknown) => ({ ok: true, status: 200, json: async () => ({ ok: true, operation }) });
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
      if (init.method === "POST" && path.endsWith("/resume")) { stage = "expired"; return { ok: false, status: 409, json: async () => ({ ok: false, error: "expired" }) }; }
      if (init.method === "POST" && path.endsWith("/cancel")) { stage = "cancelled"; return answer({ ...row, foreign: false, handoffId: id, state: "cancelled", reason: "cancelled" }); }
      if (path.startsWith("/api/settings/pending")) return { ok: true, status: 200, json: async () => [] };
      return answer(stage === "held" ? row : stage === "expired" ? { ...row, reason: "expired" } : after === "discovery lists nothing" ? null : { ...row, state: "cancelled", reason: "cancelled" });

    }));
    const p = page({ url: `http://127.0.0.1:19290/settings/hub?joinWait=${"1".repeat(8)}-2222-4333-8444-555555555555&joinConsent=1#target=https%3A%2F%2Fhub.example.test`, storage: { agend_lang: "en" } });
    mounted.push(p); i18n.setLang("en");
    await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12);
    fire([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Recover this connection") as any, "click"); await settle(16);
    expect(p.root.textContent).toContain(EXPIRED); expect(buttons(p)).not.toContain("Recover this connection");
    if (after === "cancelled in another tab") stage = "cancelled";   // discovery now answers it cancelled; this tab pressed nothing
    else { fire([...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Cancel connection") as any, "click"); await settle(16); }
    await new Promise(r => setTimeout(r, 3300)); await settle(16);   // two more polls
    expect(p.root.textContent).not.toContain(EXPIRED); expect(buttons(p)).not.toContain("Recover this connection");
    expect(buttons(p)).not.toContain("Cancel connection");
    if (after !== "discovery lists nothing") expect(p.root.textContent).toContain("Connection cancelled");
  }, 15_000);
  it("any other held reason keeps its words and Recover (unchanged)", async () => {
    const p = await heldCard("en", { ...held, reason: "unavailable" });
    expect(p.root.textContent).not.toContain("hub.example.test:9443"); expect(buttons(p)).toContain("Recover this connection");
  });
});
describe("S-362: the Fleet's own refusals", () => {
  it("a held replay's snake_case code is read (the shared reader dropped it), and the answer's own error otherwise", () => {
    expect(refusal.refusalCode({ body: { error: "Could not apply" }, confirmed: { outcome: { detail: "apply_rejected: private_session_required" } } })).toBe("private_session_required");
    expect(refusal.refusalCode({ body: { error: "x" }, confirmed: { outcome: { detail: "apply_rejected: identity-changed" } } })).toBe("identity-changed");
    expect(refusal.refusalCode({ body: { error: "admin_confirmation_required" } })).toBe("admin_confirmation_required");
    expect(refusal.refusalCode({ body: { error: "x" }, confirmed: { outcome: { detail: "apply_rejected: Not Code" } } })).toBe("x");
  });
  it.each([
    ["private_session_required", "Connecting to a Hub needs an administrator signed in on the AgEnD computer's own dashboard, or a verified administrator over the fixed public link."],
    ["admin_confirmation_required", "The administrator confirmation didn't finish or has expired."],
    ["verified_admin_required", "Connecting to a Hub needs a verified administrator. Authorize this browser, then try again."],   // #6243
  ])("%s has its own words, not 'could not be confirmed'", (code, text) => {
    expect(refusal.refusalMessage(code)).toContain(text);
    expect(words.joinError(code)).not.toContain(text);   // the shared mapping alone still has no word for it
  });
  it("codes this module does not know are left to the shared words", () => {
    for (const code of ["denied", "incompatible", "unavailable", undefined]) expect(refusal.refusalMessage(code)).toBeNull();
  });
});
describe("#4977 r1 P3: the status read and the address probe say this Fleet's own refusal", () => {
  const PRIVATE = "Connecting to a Hub needs an administrator signed in on the AgEnD computer's own dashboard, or a verified administrator over the fixed public link.";
  async function mount(answer: (path: string) => { status: number; body: unknown }, url = "http://127.0.0.1:19290/settings/hub") {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => { const a = answer(path); return { ok: a.status < 400, status: a.status, json: async () => a.body }; }));
    const p = page({ url, storage: { agend_lang: "en" } }); mounted.push(p); i18n.setLang("en");
    await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12); return p;
  }
  it.each([["the Settings tab", "http://127.0.0.1:19290/settings/hub"], ["the waiting tab", `http://127.0.0.1:19290/settings/hub?joinWait=${id}&joinConsent=1#target=https%3A%2F%2Fhub.example.test`]])(
    "a refused status read on %s names it", async (_n, url) => {
      const p = await mount(path => path.startsWith("/api/hub/member/company-join") ? { status: 403, body: { error: "private_session_required" } } : { status: 200, body: [] }, url);
      expect(p.root.textContent).toContain(PRIVATE);
      expect(p.root.textContent).not.toContain("could not be confirmed");
    });
  it("a refused address look names it and does not offer Start", async () => {
    const p = await mount(path => path.endsWith("/probe") ? { status: 403, body: { error: "private_session_required" } } : { status: 200, body: { ok: true, operation: null } });
    const input = p.root.querySelector("#hubCompanyAddress") as any;
    input.value = "https://hub.example.test"; fire(input, "input"); await settle(4); fire(input, "blur"); await settle(12);
    expect(p.root.querySelector("#hubCompanyLine")?.textContent).toContain(PRIVATE);
    const go = [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === "Sign in with organization account") as any;
    expect(go?.disabled).toBe(true);
  });
});
describe("S-362: the pairing field", () => {
  it.each([
    ["C43Z-G5XW", "join"], ["https://hub.example.test C43Z-G5XW", "join"], ["hub.example.test c43zg5xw", "join"],
    ["1a2b3c4d5e6f", "ok"], ["https://hub.example.test 1a2b", "shape"], ["a b C43Z-G5XW", "shape"],
  ])("%s → %s", (text, state) => {
    expect(pairing.pairingCodeState(text)).toBe(state);
  });
});
