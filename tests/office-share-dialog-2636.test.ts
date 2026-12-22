/**
 * #2636 part 3: the Office's Share… dialog and the open links (Settings → Access & security) — what is sent, the URL
 * shown to copy, refusals in words (Cloudflare's 429 says to try again later), Revoke and Revoke all; and the Share…
 * button only for an admin on the dashboard reached directly.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let p: AppPage, D: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" });
  D = await import("/ui/js/office-share-dialog.js");
});
afterAll(() => p.restore());

const SHARE = { id: "a1b2c3d4", office: "hq", text: false, owner: "person:discord:1", createdAt: 0, expiresAt: Date.now() + 3_600_000 };
function host(over: { post?: (body: any) => [number, unknown] } = {}) {
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  let shares: any[] = [];
  const get = async (path: string, o: { method?: string; body?: string } = {}) => {
    const method = o.method ?? "GET";
    calls.push({ method, path, ...(o.body ? { body: JSON.parse(o.body) } : {}) });
    const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    if (method === "GET") return reply(200, { enabled: true, shares });
    if (method === "POST") {
      const [status, body] = over.post ? over.post(JSON.parse(o.body!)) : [200, { share: SHARE, url: `https://s.trycloudflare.com/o/${"T".repeat(43)}` }];
      if (status === 200) shares = [SHARE];
      return reply(status, body);
    }
    if (method === "DELETE") { const n = shares.length; shares = []; return reply(n ? 200 : 404, n ? { revoked: n } : { error: "not_found" }); }
    return reply(404, {});
  };
  return { get, calls, setShares: (v: any[]) => { shares = v; } };
}
const OFFICES = [{ id: "hq", name: "HQ" }, { id: "lab", name: "Lab" }];

describe("Share… (#2636)", () => {
  it("sends the office shown, the time and whether lines show; then the URL to copy and until when", async () => {
    const hst = host();
    await p.mount(h(D.ShareDialog, { offices: OFFICES, current: "lab", get: hst.get, onClose: () => {} }));
    await settle(3);
    const [office, time] = p.root.querySelectorAll(".os-form select");
    expect(office.value).toBe("lab");
    expect(office.querySelectorAll("option").map((o: any) => o.value)).toEqual(["auto", "all", "hq", "lab"]);   // #2716: the whole fleet too
    time.value = "120"; fire(time, "change");
    const box = p.root.querySelector(".os-form input[type=checkbox]");
    box.checked = true; fire(box, "change");
    await settle(1);
    p.root.querySelectorAll(".dlg-actions button").at(-1).click();
    await settle(4);
    expect(hst.calls.find(c => c.method === "POST")?.body).toEqual({ office: "lab", minutes: 120, text: true, theme: "light" });   // #2715: what this (light) page shows
    expect(p.root.querySelector(".os-url").value).toBe(`https://s.trycloudflare.com/o/${"T".repeat(43)}`);
    expect(p.root.querySelector(".os-made .note").textContent).toContain("Anyone with this link can watch until");
    expect(p.root.querySelectorAll(".os-row")).toHaveLength(1);                 // the list read again
    await p.unmount();
  });

  it("a refusal says why: Cloudflare's 429 to try again later; nothing to copy", async () => {
    const hst = host({ post: () => [503, { error: "tunnel", reason: "rate-limited" }] });
    await p.mount(h(D.ShareDialog, { offices: OFFICES, current: null, get: hst.get, onClose: () => {} }));
    await settle(3);
    expect(p.root.querySelector(".os-form select").value).toBe("auto");                  // #2716: the whole fleet shown
    p.root.querySelectorAll(".dlg-actions button").at(-1).click();
    await settle(4);
    expect(p.root.querySelector("[role=alert]").textContent).toBe("Cloudflare is limiting new quick tunnels right now. Try again in a few minutes.");
    expect(p.root.querySelector(".os-url")).toBeNull();
    expect(D.refusalText({ error: "too_many" })).toContain("At most 10");
    expect(D.refusalText({ error: "tunnel", reason: "unreachable" })).toBe("The share link's tunnel did not start. Try again later.");   // M-5223: never the code
    await p.unmount();
  });

  it("the open links: Revoke, and Revoke all with more than one; the Settings card says when it is off", async () => {
    const hst = host();
    hst.setShares([{ ...SHARE, office_name: "HQ" }, { ...SHARE, id: "e5f6a7b8", office: "all", text: true }]);
    await p.mount(h(D.OfficeSharesCard, { get: hst.get }));
    await settle(3);
    const rows = p.root.querySelectorAll(".os-row");
    expect(rows.map((r: any) => r.querySelector(".os-what strong").textContent)).toEqual(["HQ", "All offices"]);
    expect(rows[1].textContent).toContain("with status lines");
    p.root.querySelector(".os-all").click();
    await settle(4);
    expect(hst.calls.filter(c => c.method === "DELETE").map(c => c.path)).toEqual(["/ui/office-share/all"]);
    expect(p.root.querySelector(".os-none").textContent).toBe("No share links are open.");
    await p.unmount();
    const off = { get: async () => ({ ok: true, status: 200, json: async () => ({ enabled: false, shares: [] }) }) };
    await p.mount(h(D.OfficeSharesCard, off));
    await settle(3);
    expect(p.root.querySelector(".os-card .note").textContent).toContain("web.office_share.enabled: false");
    await p.unmount();
    const none = { get: async () => ({ ok: false, status: 403, json: async () => ({}) }) };
    await p.mount(h(D.OfficeSharesCard, none));
    await settle(3);
    expect(p.root.querySelector(".os-card")).toBeNull();                       // not this session's: nothing shown
    await p.unmount();
  });
});

describe("M-5208: a Revoke or a list read that failed is said, and nothing reads as ended unless the host says so", () => {
  const TWO = () => [{ ...SHARE, office_name: "HQ" }, { ...SHARE, id: "e5f6a7b8", office: "all" }];
  type Answer = { status: number; body?: unknown } | "offline";
  /** A host whose DELETE and GET answers are set per step; `shares` is what it really keeps open. */
  function flaky(shares: any[]) {
    const st = { shares, del: null as Answer | null, list: null as Answer | null, dels: [] as string[], onDelete: () => {} };
    const give = (a: Answer) => { if (a === "offline") throw new TypeError("Failed to fetch"); return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => { if (a.body === undefined) throw new SyntaxError("not JSON"); return a.body; } }; };
    const get = async (path: string, o: { method?: string } = {}) => {
      if (o.method === "DELETE") {
        st.dels.push(path); st.onDelete();
        if (st.del) return give(st.del);
        const id = path.split("/").at(-1), n = st.shares.length;
        st.shares = id === "all" ? [] : st.shares.filter((s) => s.id !== id);
        return give(n > st.shares.length ? { status: 200, body: { revoked: n - st.shares.length } } : { status: 404, body: { error: "not_found" } });
      }
      return give(st.list ?? { status: 200, body: { enabled: true, shares: st.shares } });
    };
    return { st, get };
  }
  const card = async (get: unknown) => { await p.mount(h(D.OfficeSharesCard, { get })); await settle(3); };
  const rows = () => p.root.querySelectorAll(".os-rows .os-row").length;
  const alerts = () => p.root.querySelectorAll("[role=alert]").map((e: any) => (e.querySelector("span") ?? e).textContent);
  const revokeFirst = async () => { p.root.querySelector(".os-rows .os-row button").click(); await settle(5); };

  it.each([["the network is down", "offline"], ["a server error", { status: 500, body: { error: "x" } }], ["not an admin any more", { status: 403, body: { error: "office_share_needs_an_admin_session" } }],
    ["a 200 that is not the host's answer (a sign-in page)", { status: 200 }], ["an older route's 404", { status: 404, body: { error: "not found" } }]] as Array<[string, Answer]>)("Revoke fails — %s: said, the link stays listed, and Revoke works again", async (_n, del) => {
    const { st, get } = flaky(TWO()); st.del = del;
    await card(get);
    await revokeFirst();
    expect([rows(), alerts()]).toEqual([2, ["The link couldn't be revoked. Try again."]]);
    st.del = null;
    await revokeFirst();
    expect([rows(), alerts()]).toEqual([1, []]);
    await p.unmount();
  });

  it("Revoke all fails: said for all of them, both stay", async () => {
    const { st, get } = flaky(TWO()); st.del = "offline";
    await card(get);
    p.root.querySelector(".os-all").click(); await settle(5);
    expect([rows(), alerts()]).toEqual([2, ["The links couldn't be revoked. Try again."]]);
    await p.unmount();
  });

  it("the answer was lost but the link ended: the next list says so, no failure is left", async () => {
    const { st, get } = flaky(TWO()); st.del = "offline"; st.onDelete = () => { st.shares = st.shares.slice(1); };
    await card(get);
    await revokeFirst();
    expect([rows(), alerts()]).toEqual([1, []]);
    await p.unmount();
  });

  it("the list could not be read (first): an error with Try again, never \"No share links are open.\"", async () => {
    const { st, get } = flaky(TWO()); st.list = { status: 500, body: {} };
    await card(get);
    expect([alerts(), p.root.querySelector(".os-none")]).toEqual([["The share links couldn't be loaded."], null]);
    expect(p.root.querySelector(".os-unread button").textContent).toBe("Try again");
    st.list = null;
    p.root.querySelector(".os-unread button").click(); await settle(4);
    expect([rows(), alerts()]).toEqual([2, []]);
    await p.unmount();
  });

  it("the list could not be read again: the last known links stay, with the error; one the host said ended is gone", async () => {
    const { st, get } = flaky(TWO()); st.onDelete = () => { st.list = "offline"; };
    await card(get);
    await revokeFirst();
    expect([rows(), alerts(), p.root.querySelector(".os-none")]).toEqual([1, ["The share links couldn't be loaded."], null]);
    await revokeFirst();                                                        // the last one ended too: still no claim that none is open
    expect([rows(), alerts(), p.root.querySelector(".os-none")]).toEqual([0, ["The share links couldn't be loaded."], null]);
    await p.unmount();
  });

  it("the Share… dialog says it too, and says nothing about open links before the list is read", async () => {
    let answer: (v: unknown) => void = () => {};
    const get = () => new Promise((r) => { answer = r; });
    await p.mount(h(D.ShareDialog, { offices: OFFICES, current: null, get, onClose: () => {} })); await settle(2);
    expect([p.root.querySelector(".os-none"), alerts()]).toEqual([null, []]);
    answer({ ok: false, status: 403, json: async () => ({}) }); await settle(3);
    expect([p.root.querySelector(".os-none"), alerts()]).toEqual([null, ["The share links couldn't be loaded."]]);
    await p.unmount();
  });
});
