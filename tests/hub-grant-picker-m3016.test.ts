/**
 * Mounted production Hub entry and existing dialog controls; inert API, no account or browser.
 * M-4225: restored with the Hub owner page (deleted by #4873); the page is offered with "owner-who-may-ask-v1".
 */
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { isServedAsset } from "../src/auth-api.js";
import { readFileSync } from "node:fs";
let clients: any, panels: any, words: any;
const mounted: AppPage[] = [], id = "aaaaaaaa-1111-4222-8333-444444444444";
const person = { realm: "corp", objectId: "bbbbbbbb-1111-4222-8333-444444444444" }, group = "cccccccc-1111-4222-8333-444444444444", dn = "CN=Engineering,DC=example,DC=test";
beforeAll(async () => {
  const p = page(); clients = await import("/ui/js/hub-client.js"); panels = await import("/ui/js/panel-hub.js"); words = await import("/assets/app-i18n.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } clients.setHubClient(null); panels.resetHubSession(); words.setLang("en", { store: false }); });
const reads = (calls: any[]) => calls.filter(c => c.path === "/hub/v1/exposures" && (c.method ?? "GET") === "GET").length;
const until = async (f: () => unknown) => { for (let i = 0; i < 100 && !f(); i++) await settle(5); };
async function mount(mark = true, clientMark = true, overrides: Record<string, (body: any) => unknown> = {}, teamMark = false, admin = false) {
  const calls: any[] = [], c = clients.createHubWebClient({ fetchImpl: async (path: string, options: any) => {
    const body = options.body ? JSON.parse(options.body) : undefined; calls.push({ path, method: options.method, body });
    const data = overrides[path] ? await overrides[path](body) : path === "/hub/v1/session" ? { signedIn: true, admin, csrf: "owned-fixture", displayName: "Owner", login: "owner", hub: { name: "Team Hub" }, features: ["owner-who-may-ask-v1", ...(mark ? ["grant-subjects-v1"] : []), ...(teamMark ? ["teams-v1"] : [])] }
      : path === "/hub/v1/teams" ? { teams: [{ id: group, name: "Project team" }] }
      : path === "/hub/v1/exposures" ? { mine: [{ id, owner: { realm: "corp", objectId: id }, revision: 3, displayName: "Research", state: "published", grants: [] }], askable: [] }
      : path.endsWith("/grant-subjects/search") ? body.kind === "group" ? { ok: true, groups: [{ objectId: group, cn: "Engineering", dn }], truncated: false } : { ok: true, people: [{ person, login: "alex", displayName: "Alex Chen" }], truncated: false }
      : path.endsWith("/activity") ? { activity: [] } : { pairings: [] };
    const status = (data as any)?.__status ?? 200; return { ok: status < 400, status, headers: new Headers(), json: async () => data };
  } });
  c.grantSubjectsV1 = clientMark; clients.setHubClient(c); panels.resetHubSession();
  const p = page({ url: `http://127.0.0.1/ui/hub/exposures?agent=${id}&grant=1`, storage: { agend_lang: "en", agend_tour_done: "1" } }); mounted.push(p);
  await p.mount(h(panels.HubPanel, { route: { panel: "hub", tab: "exposures" }, navKey: `grant-picker|${mark}|${clientMark}` }));
  await until(() => p.root.querySelector(".hub-grant"));
  return { p, c, calls };
}
it("offers person and AD group selection inside the current owner grant dialog (a Hub admin, M-4147)", async () => {
  const { p } = await mount(true, true, {}, false, true); await until(() => p.root.querySelector("[data-grant-picker]"));
  expect(p.root.querySelector("[data-grant-picker]")).not.toBeNull();
  expect(p.root.textContent).toContain("Find a person");
  const select = p.root.querySelector("[data-grant-kind]") as any; select.value = "group"; fire(select, "change"); await settle(10);
  expect(p.root.textContent).toContain("Find an AD group"); expect(p.root.textContent).toContain("Direct members");
  expect(p.root.textContent).toContain("90 days");
});
it("M-5075: pressing anywhere on a person's row chooses them, once, as the row's button does; until then the page says a choice is due", async () => {
  for (const what of [".hub-hit strong", ".hub-hit .btn"]) {
    const { p, calls } = await mount(true, true, {}, false, false); await until(() => p.root.querySelector("[data-grant-picker]"));
    const allow = () => [...p.root.querySelectorAll("button")].find((b: any) => b.textContent.trim() === "Allow") as any, field = p.root.querySelector("#hubGrantPerson") as any;
    field.value = "Ale"; fire(field, "input"); await until(() => p.root.querySelector(what));
    expect([p.root.querySelector("#hubGrantPersonNote")!.textContent, allow().disabled]).toEqual(["Choose a person from the list.", true]);
    fire(p.root.querySelector(what) as any, "click"); await settle(10);
    expect([allow().disabled, p.root.querySelector(".hub-hit"), p.root.querySelector("[data-grant-picker]")!.textContent!.split("Alex Chen").length - 1]).toEqual([false, null, 1]);
    expect([...(p.root.querySelector("[data-grant-days]") as any).querySelectorAll("option")].map((o: any) => o.textContent)).toEqual(["1 day", "7 days", "30 days", "90 days"]);
    expect(calls.filter((c) => (c.method ?? "GET") !== "GET" && !c.path.endsWith("/search"))).toEqual([]);   // nothing is allowed by choosing
  }
});
it("M-4147: an owner who is not a Hub admin is offered people (and teams) only — no AD group option, no group search, no AD hint", async () => {
  const { p, calls } = await mount(true, true, {}, true, false); await until(() => p.root.querySelector("[data-grant-picker]"));
  const kinds = [...(p.root.querySelector("[data-grant-kind]") as any).querySelectorAll("option")].map((o: any) => o.value);
  expect(kinds).toEqual(["team", "person"]);
});
it("M-4147: with people the only choice (not a Hub admin, no Teams) there is no selector — the person search directly", async () => {
  const { p, calls } = await mount(true, true, {}, false, false); await until(() => p.root.querySelector("[data-grant-picker]"));
  expect(p.root.querySelector("[data-grant-kind]")).toBeNull();
  expect(p.root.textContent).toContain("Find a person");
  expect(p.root.querySelector("[data-grant-picker]")!.textContent).not.toMatch(/AD |security group|Find a group/);
  expect(calls.some(c => c.path.endsWith("/grant-subjects/search") && c.body?.kind === "group")).toBe(false);
  expect(p.root.querySelector("[data-grant-picker]")!.textContent).not.toMatch(/AD |security group|Find a group|Direct members/);
  expect(calls.some(c => c.path.endsWith("/grant-subjects/search") && c.body?.kind === "group")).toBe(false);
});
it("keeps Allow disabled until the selected group has a complete preview and posts its digest", async () => {
  let available = false;
  const { p, calls } = await mount(true, true, { "/hub/v1/grants/preview": () => available
    ? { digest: "f".repeat(64), gained: [{ name: "Alex", id: "alex" }], lost: [] } : { __status: 503 } }, false, true);   // M-4147: a Hub admin
  const kind = p.root.querySelector("[data-grant-kind]") as any;
  kind.value = "group"; fire(kind, "change"); await settle(5);
  const q = p.root.querySelector("input[type=search]") as any;
  q.value = "En"; fire(q, "input"); await until(() => p.root.querySelector(".hub-group-hits button"));
  (p.root.querySelector(".hub-group-hits button") as any).click(); await settle(5);
  const checkbox = p.root.querySelector("[data-grant-nested]") as any;
  expect(!!checkbox.checked).toBe(false); checkbox.checked = true; fire(checkbox, "change");
  await until(() => p.root.textContent.includes("Check again")); fire(p.root.querySelector(".hub-grant")!, "submit");
  expect(calls.some(c => c.path === "/hub/v1/grants")).toBe(false);
  available = true; (p.root.querySelector(".hub-grant [role=status] button") as any).click();
  await until(() => p.root.textContent.includes("Gain access (1)"));
  expect(p.root.textContent).toContain("Alex"); fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.some(c => c.path === "/hub/v1/grants"));
  expect(calls.find(c => c.path === "/hub/v1/grants").body).toMatchObject({ subject: { includeNested: true }, previewDigest: "f".repeat(64) });
});
it("loads the picker's own served stylesheet once, without depending on the shell's cached app.css", async () => {
  const { p } = await mount(true, true, {}, false, true);   // an admin: the group search is offered await until(() => p.root.querySelector("[data-grant-picker]"));
  const selector = 'link[data-hub-grant-picker-css="1"]';
  expect(p.document.querySelector(selector)?.getAttribute("href")).toBe("/assets/hub-grant-picker.css");
  expect(isServedAsset("hub-grant-picker.css")).toBe(true);
  // M-4147 (leader, #4796 captures): the kind select keeps the usual 16px gap above the search under it.
  expect(readFileSync(new URL("../src/ui/shared/hub-grant-picker.css", import.meta.url), "utf8")).toMatch(/\.hub-grant\[data-grant-picker\] \.hub-subject-picker > \.field \+ \* \{ margin-top: var\(--s-4\); \}/);
  const kind = p.root.querySelector("[data-grant-kind]") as any;
  kind.value = "group"; fire(kind, "change"); await settle(5);
  const picker = await import("/ui/js/hub-grant-picker.js"); picker.linkHubGrantPickerCss(p.document);
  expect(p.document.querySelectorAll(selector)).toHaveLength(1);
});
it("marks the owner by directory identity and allows selecting that exact person", async () => {
  const owner = { realm: "corp", objectId: id };
  const { p, calls } = await mount(true, true, {
    [`/hub/v1/exposures/${id}/grant-subjects/search`]: () => ({ ok: true, people: [
      { person, login: "alex-other", displayName: "Alex" },
      { person: owner, login: "alex-owner", displayName: "Alex" },
    ] }),
  });
  const q = p.root.querySelector("input[type=search]") as any;
  q.value = "Al"; fire(q, "input");
  await until(() => p.root.querySelector(".hub-group-hits button"));
  const choices: import("./helpers/mini-dom.js").MiniElement[] = p.root.querySelectorAll(".hub-group-hits button");
  expect(choices.map(button => button.getAttribute("aria-label"))).toEqual(["Choose Alex", "Choose Alex (you)"]);
  (choices[1] as any).click(); await settle(5);
  fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.some(call => call.path === "/hub/v1/grants"));
  expect(calls.find(call => call.path === "/hub/v1/grants").body).toMatchObject({ subject: { kind: "person", person: owner }, login: "alex-owner" });
});
it.each(["person", "group"])("posts the selected immutable %s and exact revision once, with the chosen expiry", async kind => {
  const { p, calls } = await mount(true, true, {}, false, kind === "group"); await until(() => p.root.querySelector("[data-grant-picker]"));   // M-4147: an AD group is a Hub admin's
  if (kind === "group") { const s = p.root.querySelector("[data-grant-kind]") as any; s.value = "group"; fire(s, "change"); await settle(5); }
  const q = p.root.querySelector(".hub-grant input[type=search]") as any; q.value = kind === "group" ? "En" : "Al"; fire(q, "input");
  await until(() => p.root.querySelector(".hub-group-hits button"));
  if (kind === "group") expect(p.root.querySelector(".hub-group-hits strong")?.textContent).toBe("Engineering AD group");   // M-4147: tagged in the results
  (p.root.querySelector(".hub-group-hits button") as any).click(); await settle(5);
  if (kind === "group") expect(p.root.querySelector(".hub-subject-picker .s-row strong")?.textContent).toBe("Engineering AD group");   // and once chosen
  const days = p.root.querySelector("[data-grant-days]") as any; days.value = "90"; fire(days, "change"); await settle(5);
  fire(p.root.querySelector(".hub-grant")!, "submit"); fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.some(c => c.path === "/hub/v1/grants"));
  const writes = calls.filter(c => c.path === "/hub/v1/grants"); expect(writes).toHaveLength(1);
  expect(writes[0].body).toEqual({ exposureId: id, exposureRevision: 3, days: 90,
    subject: kind === "group" ? { kind: "group", group: { realm: "corp", objectId: group }, dn } : { kind: "person", person }, ...(kind === "person" ? { login: "alex" } : {}) });
});
it.each([[false, true], [true, false]])("retains exact-login controls with older server/client marks (%s,%s)", async (server, client) => {
  const { p } = await mount(server, client);
  expect(p.root.querySelector(".hub-grant input")).not.toBeNull();
  expect(p.root.querySelector("[data-grant-picker]")).toBeNull();
});
it("an aborted suggestion body stays unknown instead of becoming an empty successful search", async () => {
  let release!: (v: unknown) => void, entered!: () => void;
  const waiting = new Promise<void>(r => { entered = r; }), abort = new AbortController();
  const c = clients.createHubWebClient({ fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), json: () => { entered(); return new Promise(r => { release = r; }); } }) });
  const pending = c.searchGrantSubjects(id, 3, "person", "Al", abort.signal); await waiting; abort.abort(); release({ people: [], truncated: false });
  expect(await pending).toMatchObject({ ok: false, code: "unreachable" });
});

it("a superseded person search cannot replace the newer suggestions", async () => {
  let release!: (v: unknown)=>void,entered=false;
  const path=`/hub/v1/exposures/${id}/grant-subjects/search`;
  const {p,calls}=await mount(true,true,{[path]:body=>body.q==="Al"?new Promise(r=>{entered=true;release=r;}):{ok:true,people:[{person,login:"bob",displayName:"Bob Current"}],truncated:false}});
  await until(()=>p.root.querySelector("[data-grant-picker]"));const q=p.root.querySelector("input[type=search]") as any;q.value="Al";fire(q,"input");await until(()=>entered);
  q.value="Bo";fire(q,"input");await until(()=>p.root.textContent.includes("Bob Current"));release({ok:true,people:[{person,login:"alex",displayName:"Alex Stale"}],truncated:false});await settle(20);
  expect(p.root.textContent).toContain("Bob Current");expect(p.root.textContent).not.toContain("Alex Stale");expect(calls.filter(c=>c.path==="/hub/v1/grants")).toHaveLength(0);
});
it("a401 session end closes a picker with a held read; its late response cannot reopen or grant", async () => {
  let release!: (v: unknown)=>void,entered=false,ended=false;const path=`/hub/v1/exposures/${id}/grant-subjects/search`;
  const {p,c,calls}=await mount(true,true,{[path]:()=>new Promise(r=>{entered=true;release=r;}),[`/hub/v1/exposures/${id}/activity`]:()=>ended?{__status:401,code:"unauthenticated"}:{activity:[]}});
  await until(()=>p.root.querySelector("[data-grant-picker]"));const q=p.root.querySelector("input[type=search]") as any;q.value="Al";fire(q,"input");await until(()=>entered);
  ended=true;await c.activity(id);await settle(10);expect(p.root.querySelector("[data-grant-picker]")).toBeNull();release({ok:true,people:[{person,login:"alex",displayName:"Alex Stale"}],truncated:false});await settle(20);
  expect(p.root.querySelector("[data-grant-picker]")).toBeNull();expect(calls.filter(c=>c.path==="/hub/v1/grants")).toHaveLength(0);
});

it("offers a live Team subject with the same explicit expiry, only when Teams is offered", async () => {
  const { p, calls } = await mount(true, true, {}, true); await until(() => p.root.querySelector("[data-grant-picker]"));
  const kind = p.root.querySelector("[data-grant-kind]") as any; kind.value = "team"; fire(kind, "change"); await until(() => p.root.querySelector("[data-grant-team]"));
  expect(p.root.textContent).toContain("current members");
  const select = p.root.querySelector("[data-grant-team]") as any; select.value = group; fire(select, "change"); await settle(5);
  const days = p.root.querySelector("[data-grant-days]") as any; days.value = "90"; fire(days, "change"); await settle(5); fire(p.root.querySelector("form")!, "submit");
  await until(() => calls.some(c => c.path === "/hub/v1/grants"));
  expect(calls.find(c => c.path === "/hub/v1/grants").body).toEqual({ exposureId: id, exposureRevision: 3, days: 90, subject: { kind: "team", teamId: group } });
});
it("M-3975: a pasted list of people is allowed together, each through the existing grant route, by the one Allow button", async () => {
  const second = { realm: "corp", objectId: "dddddddd-1111-4222-8333-444444444444" };
  const { p, calls } = await mount(true, true, { [`/hub/v1/exposures/${id}/grant-subjects/search`]: (body: any) => body.entries
    ? { ok: true, resolved: [{ entry: "alex", match: "exact", candidates: [{ person, login: "alex", displayName: "Alex Chen" }] },
      { entry: "dana", match: "exact", candidates: [{ person: second, login: "dana", displayName: "Dana Lee" }] }] }
    : { ok: true, people: [], truncated: false }, "/hub/v1/grants": () => ({ ok: true, grant: {} }) });
  await until(() => p.root.querySelector("[data-grant-picker] .hub-paste-open"));
  (p.root.querySelector(".hub-paste-open") as any).click(); await settle(5);
  const box = p.root.querySelector("textarea.hub-paste-text") as any; box.value = "alex\ndana"; fire(box, "input"); await settle(5);
  (p.root.querySelector(".hub-paste-find") as any).click(); await until(() => p.root.querySelector(".hub-paste-add"));
  expect(calls.find(c => c.path.endsWith("/grant-subjects/search"))?.body).toEqual({ exposureRevision: 3, kind: "person", entries: ["alex", "dana"] });
  (p.root.querySelector(".hub-paste-add") as any).click(); await settle(10);
  expect(calls.filter(c => c.path === "/hub/v1/grants")).toHaveLength(0);                       // nothing before Allow
  expect([...p.root.querySelectorAll(".hub-grant-many .tag")].map((t: any) => t.textContent.replace("×", "").trim())).toEqual(["Alex Chen", "Dana Lee"]);
  const before = reads(calls);
  fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.filter(c => c.path === "/hub/v1/grants").length === 2);
  await until(() => reads(calls) > before);
  expect(reads(calls)).toBeGreaterThan(before);                   // M-4225 (Prism #4922): the page reads its list again
  expect(calls.filter(c => c.path === "/hub/v1/grants").map(c => c.body)).toEqual([
    { exposureId: id, exposureRevision: 3, days: 7, subject: { kind: "person", person }, login: "alex" },
    { exposureId: id, exposureRevision: 3, days: 7, subject: { kind: "person", person: second }, login: "dana" }]);
});
it("M-3975: a pasted person whose grant fails stays in the list with the error; the dialog stays open", async () => {
  const second = { realm: "corp", objectId: "dddddddd-1111-4222-8333-444444444444" };
  const { p, calls } = await mount(true, true, { [`/hub/v1/exposures/${id}/grant-subjects/search`]: (body: any) => body.entries
    ? { ok: true, resolved: [{ entry: "alex", match: "exact", candidates: [{ person, login: "alex", displayName: "Alex Chen" }] },
      { entry: "dana", match: "exact", candidates: [{ person: second, login: "dana", displayName: "Dana Lee" }] }] }
    : { ok: true, people: [], truncated: false }, "/hub/v1/grants": (body: any) => body.login === "dana" ? { __status: 409, code: "conflict" } : { ok: true, grant: {} } });
  await until(() => p.root.querySelector("[data-grant-picker] .hub-paste-open"));
  (p.root.querySelector(".hub-paste-open") as any).click(); await settle(5);
  const box = p.root.querySelector("textarea.hub-paste-text") as any; box.value = "alex\ndana"; fire(box, "input"); await settle(5);
  (p.root.querySelector(".hub-paste-find") as any).click(); await until(() => p.root.querySelector(".hub-paste-add"));
  (p.root.querySelector(".hub-paste-add") as any).click(); await settle(10);
  const before = reads(calls);
  fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.filter(c => c.path === "/hub/v1/grants").length === 2 && p.root.querySelector(".hub-grant .err"));
  await until(() => reads(calls) > before);
  expect(reads(calls)).toBeGreaterThan(before);                   // a partly applied batch shows what is in place now
  expect([...p.root.querySelectorAll(".hub-grant-many .tag")].map((t: any) => t.textContent.replace("×", "").trim())).toEqual(["Dana Lee"]);
  expect(p.root.querySelector(".hub-grant .err")?.textContent).toContain("Not allowed: Dana Lee.");
});
it("M-3975 (Prism): pasted chips and a later ordinary search pick are allowed together; none is dropped", async () => {
  const second = { realm: "corp", objectId: "dddddddd-1111-4222-8333-444444444444" };
  const { p, calls } = await mount(true, true, { [`/hub/v1/exposures/${id}/grant-subjects/search`]: (body: any) => body.entries
    ? { ok: true, resolved: [{ entry: "dana", match: "exact", candidates: [{ person: second, login: "dana", displayName: "Dana Lee" }] }] }
    : { ok: true, people: [{ person, login: "alex", displayName: "Alex Chen" }], truncated: false }, "/hub/v1/grants": () => ({ ok: true, grant: {} }) });
  await until(() => p.root.querySelector("[data-grant-picker] .hub-paste-open"));
  (p.root.querySelector(".hub-paste-open") as any).click(); await settle(5);
  const box = p.root.querySelector("textarea.hub-paste-text") as any; box.value = "dana"; fire(box, "input"); await settle(5);
  (p.root.querySelector(".hub-paste-find") as any).click(); await until(() => p.root.querySelector(".hub-paste-add"));
  (p.root.querySelector(".hub-paste-add") as any).click(); await settle(10);
  const q = p.root.querySelector(".hub-grant input[type=search]") as any; q.value = "Al"; fire(q, "input");
  await until(() => p.root.querySelector(".hub-group-hits button")); (p.root.querySelector(".hub-group-hits button") as any).click(); await settle(5);
  expect([...p.root.querySelectorAll(".hub-grant-many .tag")].map((t: any) => t.textContent.replace("×", "").trim())).toEqual(["Dana Lee", "Alex Chen"]);
  fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.filter(c => c.path === "/hub/v1/grants").length === 2);
  expect(calls.filter(c => c.path === "/hub/v1/grants").map(c => c.body.login)).toEqual(["dana", "alex"]);
});
it("M-3975 (Prism round 2): pasted people and an AD group selected afterwards are all allowed; none is dropped", async () => {
  const second = { realm: "corp", objectId: "dddddddd-1111-4222-8333-444444444444" };
  const { p, calls } = await mount(true, true, { [`/hub/v1/exposures/${id}/grant-subjects/search`]: (body: any) => body.entries
    ? { ok: true, resolved: [{ entry: "dana", match: "exact", candidates: [{ person: second, login: "dana", displayName: "Dana Lee" }] }] }
    : body.kind === "group" ? { ok: true, groups: [{ objectId: group, cn: "Engineering", dn }], truncated: false } : { ok: true, people: [], truncated: false },
    "/hub/v1/grants": () => ({ ok: true, grant: {} }) }, false, true);   // M-4147: an AD group is a Hub admin's
  await until(() => p.root.querySelector("[data-grant-picker] .hub-paste-open"));
  (p.root.querySelector(".hub-paste-open") as any).click(); await settle(5);
  const box = p.root.querySelector("textarea.hub-paste-text") as any; box.value = "dana"; fire(box, "input"); await settle(5);
  (p.root.querySelector(".hub-paste-find") as any).click(); await until(() => p.root.querySelector(".hub-paste-add"));
  (p.root.querySelector(".hub-paste-add") as any).click(); await settle(10);
  const s = p.root.querySelector("[data-grant-kind]") as any; s.value = "group"; fire(s, "change"); await settle(5);
  const q = p.root.querySelector(".hub-grant input[type=search]") as any; q.value = "En"; fire(q, "input");
  await until(() => p.root.querySelector(".hub-group-hits button")); (p.root.querySelector(".hub-group-hits button") as any).click(); await settle(5);
  fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.filter(c => c.path === "/hub/v1/grants").length === 2);
  expect(calls.filter(c => c.path === "/hub/v1/grants").map(c => c.body.subject.kind)).toEqual(["person", "group"]);
  expect(calls.filter(c => c.path === "/hub/v1/grants")[1].body.subject).toEqual({ kind: "group", group: { realm: "corp", objectId: group }, dn });
});
it("M-3975 (Prism round 2): pasted people and a team selected afterwards are all allowed", async () => {
  const second = { realm: "corp", objectId: "dddddddd-1111-4222-8333-444444444444" };
  const { p, calls } = await mount(true, true, { [`/hub/v1/exposures/${id}/grant-subjects/search`]: (body: any) => body.entries
    ? { ok: true, resolved: [{ entry: "dana", match: "exact", candidates: [{ person: second, login: "dana", displayName: "Dana Lee" }] }] } : { ok: true, people: [], truncated: false },
    "/hub/v1/grants": () => ({ ok: true, grant: {} }) }, true);
  await until(() => p.root.querySelector("[data-grant-picker] .hub-paste-open"));
  (p.root.querySelector(".hub-paste-open") as any).click(); await settle(5);
  const box = p.root.querySelector("textarea.hub-paste-text") as any; box.value = "dana"; fire(box, "input"); await settle(5);
  (p.root.querySelector(".hub-paste-find") as any).click(); await until(() => p.root.querySelector(".hub-paste-add"));
  (p.root.querySelector(".hub-paste-add") as any).click(); await settle(10);
  const kind = p.root.querySelector("[data-grant-kind]") as any; kind.value = "team"; fire(kind, "change"); await until(() => p.root.querySelector("[data-grant-team]"));
  const select = p.root.querySelector("[data-grant-team]") as any; select.value = group; fire(select, "change"); await settle(5);
  fire(p.root.querySelector(".hub-grant")!, "submit");
  await until(() => calls.filter(c => c.path === "/hub/v1/grants").length === 2);
  expect(calls.filter(c => c.path === "/hub/v1/grants").map(c => c.body.subject)).toEqual([{ kind: "person", person: second }, { kind: "team", teamId: group }]);
});
