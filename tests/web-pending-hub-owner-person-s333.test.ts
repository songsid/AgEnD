/**
 * M-4183 S-333: a held owner change names each person one way, name (login), bracketed the way the page's language does
 * (林雅婷（ada）in zh-TW), and a group's DN in the card breaks only between its RDNs. Built from the real summary producer.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { createHubMemberOwnerApi, HubMemberOwnerManage } from "../src/hub/member/owner-manage.js";

let shell: any, app: any, words: any; const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); shell = await import("/assets/app-shell.js"); app = await import("/assets/app-store.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } app.appStore.set({ pendingChanges: [] }); words.setLang("en", { store: false }); vi.restoreAllMocks(); });

const E = randomUUID(), P = { realm: "corp", objectId: randomUUID() };
const item = (kind: string, input: unknown, extra: Record<string, unknown> = {}) => ({ kind, operationId: randomUUID(), input, ...extra });
const dn = "CN=Ops\\, East,OU=Release managers,OU=Groups,DC=example,DC=com";

async function held() {
  const owner = new HubMemberOwnerManage({ current: () => true });
  vi.spyOn(owner, "state").mockReturnValue("ready");
  vi.spyOn(owner, "call").mockImplementation(async (op: string) => (op === "search" ? { ok: true, resolved: [{ entry: "ada", match: "exact", candidates: [{ person: P, login: "ada", displayName: "林雅婷" }] }] } : {}) as never);
  const a = createHubMemberOwnerApi({ owner, exposureName: id => id === E ? "Atlas" : undefined });
  const grant = item("grant", { exposureId: E, exposureRevision: 1, subject: { kind: "person", person: P }, login: "ada", days: 7 });
  const ext = item("extend", { grantId: randomUUID(), revision: 1, days: 30 }, { exposureId: E });
  const grp = item("grant", { exposureId: E, exposureRevision: 1, subject: { kind: "group", group: { realm: "corp", objectId: randomUUID() }, dn }, days: 7 });
  const batch = { items: [grant, ext, grp] };
  const labels = { ...await a.labels({ items: [grant] }), [ext.operationId]: { name: "林雅婷", login: "ada" }, [grp.operationId]: dn };
  return a.preview(batch, labels);
}

async function card(language: string) {
  const d = await held();
  const p = page({ storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  app.appStore.set({ pendingChanges: [{ id: "d".repeat(32), state: "pending", summary: d.summary, summary_i18n: d.summary_i18n, deadline: Date.now() + 60000, confirmation: { kind: "web", code: "same-operation" }, applyNow: () => {} }] });
  await p.mount(h(shell.PendingChanges, { inline: true })); await settle();
  return { d, items: [...p.root.querySelectorAll(".pending-summary li")] as HTMLElement[] };
}

it("zh-TW: name（login）with full-width brackets and no stray space, on the grant and the extend line", async () => {
  const { items } = await card("zh-TW");
  expect(items[0]!.textContent).toBe("允許 林雅婷（ada）向「Atlas」提問，為期 7 天");
  expect(items[1]!.textContent).toBe("延長 林雅婷（ada）向「Atlas」提問的權限，到 30 天後結束");
  for (const li of items.slice(0, 2)) expect(li.textContent).not.toMatch(/ \(|\) /);
  // The group's DN too: full-width brackets, no space before them (leader S-333).
  expect(items[2]!.textContent).toBe(`允許 corp 的群組 Ops, East（${dn}）（僅直接成員）向「Atlas」提問，為期 7\u00a0天`);
});

it("en: Name (login) on both lines; the chat text matches what the page shows", async () => {
  const { d, items } = await card("en");
  expect(items[0]!.textContent).toBe(`Allow 林雅婷 (ada) to ask "Atlas" for 7 days`);
  expect(items[1]!.textContent).toBe(`Extend access to "Atlas" for 林雅婷 (ada), so it ends 30 days from now`);
  expect(d.summary.slice(0, 2)).toEqual(items.slice(0, 2).map(li => li.textContent));
});

it("a group's DN breaks only before each RDN: never after the escaped comma, and the text (and chat's) stays plain", async () => {
  const { d, items } = await card("en");
  const line = items[2]!;
  expect(line.textContent).toBe(d.summary[2]);
  expect(d.summary[2]).toContain(dn);
  expect(d.summary.join("\n")).not.toContain("<wbr");
  const breaks = [...line.querySelectorAll("wbr")];
  expect(breaks).toHaveLength(4);                                      // before OU=, OU=, DC=, DC=
  for (const b of breaks) {
    expect(b.previousSibling?.textContent?.endsWith(",")).toBe(true);
    expect(b.nextSibling?.textContent).toMatch(/^(OU|DC)=/);
  }
  expect(line.innerHTML).toContain("CN=Ops\\, East,<wbr>");
  // Only the DN: the person lines and a plain number with a comma get none.
  for (const li of items.slice(0, 2)) expect(li.querySelector("wbr")).toBeNull();
});

it("breaks only inside a DN argument (Prism #4898 P3): never in a plain line, a name or an agent; escape pairs read whole", async () => {
  const p = page(); pages.push(p);
  const d = (text: string, key: string, args: unknown[]) => ({ text, i18n: { v: 1, fallback: text, parts: [{ key, args }] } });
  const pair = "CN=a\\\\,OU=G,DC=corp";        // a literal backslash (\\) then a real comma: that comma ends the RDN
  const odd = "CN=R\\,D=1,OU=G";               // an escaped comma that looks like an RDN: only the real boundary breaks
  const lines = [
    { text: "Raise the limit to 12,345 messages, OU=x,DC=y", i18n: null },                                              // plain: no breaks at all
    d(`Allow Smith,OU=Fake (s,DC=x) to ask "A,OU=b" for 7\u00a0days`, "hub.owner.summary.grantPerson", ["Smith,OU=Fake", "s,DC=x", "A,OU=b", 7]),
    d(`Allow the group a (${pair}) in corp (direct members only) to ask "A,OU=b" for 7\u00a0days`, "hub.owner.summary.grantGroupDirectDn", ["a", pair, "corp", "A,OU=b", 7]),
    d(`Allow the group R,D=1 (${odd}) in corp (direct members only) to ask "Atlas" for 7\u00a0days`, "hub.owner.summary.grantGroupDirectDn", ["R,D=1", odd, "corp", "Atlas", 7]),
  ];
  app.appStore.set({ pendingChanges: [{ id: "e".repeat(32), state: "pending", summary: lines.map(l => l.text), summary_i18n: lines.map(l => l.i18n), deadline: Date.now() + 60000, confirmation: { kind: "web", code: "same-operation" }, applyNow: () => {} }] });
  await p.mount(h(shell.PendingChanges, { inline: true })); await settle();
  const items = [...p.root.querySelectorAll(".pending-summary li")] as HTMLElement[];
  expect(items.map(li => li.querySelectorAll("wbr").length)).toEqual([0, 0, 2, 1]);
  expect([...items[2]!.querySelectorAll("wbr")].map(b => b.nextSibling?.textContent)).toEqual(["OU=G,", "DC=corp"]);
  expect(items[3]!.querySelector("wbr")!.nextSibling?.textContent).toBe("OU=G");
  // The agent's "A,OU=b" sits outside the DN: no break there. The DN stays raw (Prism #4898 r2): its `\\\\,` pair is shown
  // and copied as it is, never collapsed into what reads as an escaped comma.
  expect(items[2]!.textContent).toBe(lines[2]!.text);
  expect(items[2]!.textContent).toContain("CN=a\\\\,OU=G,DC=corp");
  expect(items[3]!.textContent).toBe(lines[3]!.text);
});
