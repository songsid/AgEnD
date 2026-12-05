/** Hub UX U2: step 3's sentence and copy (only once steps 1 and 2 are done) and B2's join-code slot contract. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let js: any; const mounted: AppPage[] = [];
beforeAll(async () => { const p = page({ storage: { agend_lang: "en" } }); js = await import("/ui/js/hub-join-steps.js"); p.restore(); });
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); });
async function mount(c: any, props: any, lang = "en") {
  const p = page({ url: "https://hub.example.test/ui/hub/admin", storage: { agend_lang: lang } }); mounted.push(p);
  (await import("/assets/app-i18n.js")).setLang(lang, { store: false });
  await p.mount(h(c, props)); await settle(10); return p;
}

describe("step 3 and the join-code slot", () => {
  it("the host people see: no https://, no :443; anything else stays", () => {
    expect(js.displayHost("https://hub.example.com")).toBe("hub.example.com");
    expect(js.displayHost("https://hub.example.com:443")).toBe("hub.example.com");
    expect(js.displayHost("https://hub.example.com:18601")).toBe("hub.example.com:18601");
    expect(js.displayHost("http://hub.example.com")).toBe("");
  });
  it.each([[false, false], [true, false], [false, true]])("step 1 %s, step 2 %s: the copy button is off and says why", async (s1, s2) => {
    const p = await mount(js.JoinStep3, { webOrigin: "https://hub.example.com", step1: s1, step2: s2 });
    const b = p.root.querySelector("li[data-step='3'] button");
    expect(b.disabled).toBe(true); expect(b.getAttribute("aria-describedby")).toBe("hubJoinStep3Off");
    // S-305: it names what is missing — step 1 off pauses the rest (codes too); with step 1 on, only step 2.
    expect(p.root.textContent).not.toContain("Finish steps 1 and 2 first.");
    expect(p.root.querySelector("#hubJoinStep3Off").textContent).toBe(s1 ? "Finish step 2 first." : "Paused while step 1 is off: no one can connect a Fleet with an organization account, and join codes don't work.");
  });
  it.each([["en", "In AgEnD, open Settings → Hub, enter hub.example.com, then sign in with the organization account."], ["zh-TW", "在 AgEnD 的「設定 → Hub」輸入 hub.example.com，再用組織帳號登入。"]])("steps done (%s): the sentence and its copy", async (lang, sentence) => {
    const p = await mount(js.JoinStep3, { webOrigin: "https://hub.example.com:443", step1: true, step2: true }, lang);
    const writeText = vi.fn(async () => {}); vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(p.root.querySelector(".hub-join-sentence").textContent).toBe(sentence);
    fire(p.root.querySelector("li[data-step='3'] button"), "click"); await settle(6);
    expect(writeText).toHaveBeenCalledWith(sentence);
  });
  it("the slot mounts B2's component only when the session offers enrolment-code-v1 and the module says enrolmentCodeV1; its props", async () => {
    const seen: any[] = [], onChanged = vi.fn(), client = { enrolmentCodeV1: true };
    const Code = (props: any) => { seen.push(props); return h("p", { class: "b2" }, "codes"); };
    const load = vi.fn(async () => ({ enrolmentCodeV1: true, HubEnrolmentCode: Code }));
    const p = await mount(js.EnrolmentCodeSlot, { features: ["company-join-v1", "enrolment-code-v1"], client, enabled: true, host: "hub.example.com", onChanged, load });
    expect(p.root.querySelector("#hubEnrolmentCodeSlot .b2")).toBeTruthy();
    expect(seen.at(-1)).toMatchObject({ client, enabled: true, host: "hub.example.com", onChanged });
  });
  it.each([
    ["not offered by the session", ["company-join-v1"], async () => ({ enrolmentCodeV1: true, HubEnrolmentCode: () => h("p", { class: "b2" }) })],
    ["an older module without the flag", ["enrolment-code-v1"], async () => ({ HubEnrolmentCode: () => h("p", { class: "b2" }) })],
    ["the module is not there (this Hub does not serve it)", ["enrolment-code-v1"], async () => { throw Error("404"); }],
  ])("%s: the slot is there and empty", async (_why, features, load) => {
    const p = await mount(js.EnrolmentCodeSlot, { features, load });
    expect(p.root.querySelector("#hubEnrolmentCodeSlot")).toBeTruthy(); expect(p.root.querySelector(".b2")).toBeNull();
  });
  it("step 3 passes step 1 (not step 1+2) as `enabled`: the first code can be made before any group is allowed", async () => {
    const seen: any[] = [];
    const load = async () => ({ enrolmentCodeV1: true, HubEnrolmentCode: (props: any) => { seen.push(props); return null; } });
    const p = await mount(js.JoinStep3, { webOrigin: "https://hub.example.com", step1: true, step2: false, features: ["enrolment-code-v1"], load });
    expect(seen.at(-1)).toMatchObject({ enabled: true, host: "hub.example.com" });
    expect(p.root.querySelector("li[data-step='3'] button").disabled).toBe(true);           // the sentence still waits for step 2
  });
});

describe("step 2: who can join", () => {
  const owners = { objectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", cn: "Owners", dn: "CN=Owners,DC=example,DC=test" };
  const policy = (o: any = {}) => ({ realm: "example", generation: "g1", revision: 3, state: "never-enabled", groups: [], denies: [], ...o });
  function client(o: any = {}) {
    let saved = policy(o.policy);
    return {
      saved: () => saved,
      groupPolicy: vi.fn(async () => ({ ok: true, groupPolicyV1: true, supported: o.supported ?? true, binding: "ready", policy: saved, paused: [] })),
      searchGroups: vi.fn(async () => o.search ?? ({ ok: true, groups: [owners], truncated: false })),
      resolveGroup: vi.fn(async () => ({ ok: true, realm: "example", objectId: owners.objectId, dn: owners.dn })),
      previewGroupPolicy: vi.fn(async () => ({ ok: true, previewDigest: "d".repeat(64), expiresAt: Date.now() + 60000, policyRevision: 3, authorizationVersion: 1, impact: { losingActions: [], losingPublication: [], grandfathered: [], suspendedOnSave: [], adminLosesChat: false, held: [] } })),
      saveGroupPolicy: vi.fn(async (p: any) => { saved = { ...p, revision: p.revision + 1 }; return { ok: true, policyRevision: saved.revision, state: saved.state }; }),
      ...(o.codes ? { enrolmentCodes: vi.fn(async () => ({ ok: true, codes: o.codes })) } : {}),
    };
  }
  // S-299 (leader Q4): one editor. Step 2 shows the allowed list's saved entry count and opens the list; it edits nothing.
  const card = (c: any, lang?: string) => mount(js.HubJoinCard, { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: [], client: c, webOrigin: "https://hub.example.com" }, lang);
  // Leader: the count is the entries that let people connect (step2Done's groupLetsJoin), the total only as context. Entry 1 connects.
  const row = (n: number, join = n === 1) => ({ group: { realm: "example", objectId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}` }, dn: `CN=G${n},DC=example,DC=test`, allow: join ? ["ask_agents", "pair_fleet"] : ["ask_agents"], maxFleets: join ? 1 : 0 });
  it.each([
    ["en", 0, "No entries in the allowed list yet"], ["en", 1, "1 allowed-list entry lets people connect a Fleet."], ["en", 3, "1 of 3 allowed-list entries lets people connect a Fleet."],
    ["zh-TW", 0, "允許清單還沒有項目"], ["zh-TW", 1, "允許清單有 1 個項目可以連接 Fleet。"], ["zh-TW", 3, "允許清單有 3 個項目，其中 1 個可以連接 Fleet。"],
  ])("S-299: step 2 counts the saved entries that let people connect (%s, %i) and opens the one editor", async (lang, n, said) => {
    const c = client({ policy: { state: n ? "enabled" : "never-enabled", groups: Array.from({ length: n }, (_, i) => row(i + 1)) } });
    const p = await card(c, lang); await settle(10);
    const step = p.root.querySelector("li[data-step='2']");
    expect(step.querySelector("[data-step2-count]").textContent).toBe(said);
    expect(step.querySelector("[data-step2-count]").getAttribute("data-step2-count")).toBe(String(n));
    expect(step.querySelector(".hub-join-groups-link a").getAttribute("href")).toBe("/ui/hub/admin?view=allowed-list");
    expect(step.querySelector(".hub-join-groups-link a").textContent).toBe(lang === "en" ? "Edit the allowed list" : "編輯允許清單");
    // No second editor: no picker, no rows, no distinguished-name form, no Save; nothing is previewed or written here.
    expect(step.querySelector("#hubGroupSearch, .hub-join-groups, .hub-join-bydn, input[type=number], .btn-primary")).toBeNull();
    expect(c.previewGroupPolicy).not.toHaveBeenCalled(); expect(c.saveGroupPolicy).not.toHaveBeenCalled();
    expect(js.JoinStep2).toBeUndefined();
  });
  it.each([
    ["en", [true, true, true], "3 allowed-list entries let people connect a Fleet."], ["zh-TW", [true, true, true], "允許清單有 3 個項目可以連接 Fleet。"],
    ["en", [false, true, true], "2 of 3 allowed-list entries let people connect a Fleet."], ["zh-TW", [false, true, true], "允許清單有 3 個項目，其中 2 個可以連接 Fleet。"],
    ["en", [false], "0 of 1 allowed-list entries let people connect a Fleet."],
  ])("Leader: all connecting says the short form; otherwise n of total (%s, %j)", async (lang, joins, said) => {
    const c = client({ policy: { state: "enabled", groups: (joins as boolean[]).map((j, i) => row(i + 1, j)) } });
    const p = await card(c, lang as string); await settle(10);
    expect(p.root.querySelector("[data-step2-count]").textContent).toBe(said);
  });
  it.each([["en", "The allowed list is paused: its entries let no one connect a Fleet until it is turned back on."], ["zh-TW", "允許清單已暫停：重新開啟之前，清單裡的項目都不能讓人連接 Fleet。"]])("Prism: a paused list that keeps connecting entries says they connect no one, and step 2 isn't done by them (%s)", async (lang, said) => {
    const c = client({ policy: { state: "suspended", groups: [row(1), row(2, true)] } });
    const p = await card(c, lang); await settle(10);
    const step = p.root.querySelector("li[data-step='2']");
    expect(step.querySelector("[data-step2-count]").textContent).toBe(said);
    expect(step.querySelector(".tag.ok")).toBeNull();
    expect(js.step2Done({ state: "suspended", groups: [row(1)] }, null)).toBe(false);
    expect(js.step2Done({ state: "suspended", groups: [row(1)] }, [{ state: "live" }])).toBe(true);
  });
  it("S-299: teams and people count as entries too", async () => {
    const c = client({ policy: { state: "enabled", groups: [row(1, false)], teams: [{ teamId: "11111111-1111-4111-8111-111111111111", allow: ["ask_agents"], maxFleets: 0 }],
      people: [{ person: { realm: "example", objectId: "22222222-2222-4222-8222-222222222222" }, allow: ["pair_fleet"], maxFleets: 1 }] } });
    const p = await card(c); await settle(10);
    expect(p.root.querySelector("[data-step2-count]").textContent).toBe("1 of 3 allowed-list entries lets people connect a Fleet.");
  });
  it.each([["en", "This step counts the allowed-list entries that allow connecting a Fleet; roles can allow it too."], ["zh-TW", "這一步看允許清單裡可以連接 Fleet 的項目；角色也可以允許連接。"]])("S-299: step 2's hint names the allowed list, and roles (Lumen) (%s)", async (lang, hint) => {
    const p = await card(client(), lang); await settle(10);
    expect(p.root.querySelector("li[data-step='2'] small.note").textContent).toBe(hint);
  });
  it("A-L11: step 2 is done only from saved state — on with a connecting group, or a live join code; off (suspended) un-ticks it", () => {
    const joining = [{ group: { realm: "example", objectId: owners.objectId }, dn: owners.dn, allow: ["pair_fleet"], maxFleets: 1 }];
    expect(js.step2Done(policy({ state: "enabled", groups: joining }), null)).toBe(true);
    expect(js.step2Done(policy({ state: "suspended", groups: joining }), null)).toBe(false);
    expect(js.step2Done(policy({ state: "enabled", groups: [{ ...joining[0], maxFleets: 0 }] }), null)).toBe(false);
    expect(js.step2Done(policy({ state: "enabled", groups: [{ ...joining[0], allow: ["ask_agents"] }] }), null)).toBe(false);
    expect(js.step2Done(null, [{ state: "expired" }])).toBe(false);
    expect(js.step2Done(null, [{ state: "live" }])).toBe(true);
  });
  it.each([
    ["en", "Done because a join code is live: anyone it covers can connect.", "No entries in the allowed list yet"],
    ["zh-TW", "這一步已完成，因為有一組有效的加入碼：加入碼涵蓋的人都可以連接。", "允許清單還沒有項目"],
  ])("S-296 (Prism #4819 P3): an empty list with a live AD-group join code — the reason stands where the empty line was (%s)", async (lang, reason, empty) => {
    const c = client({ codes: [{ id: "c1", state: "live", scope: { kind: "group", dn: owners.dn }, perPersonFleets: 1 }] });
    const p = await mount(js.HubJoinCard, { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: ["enrolment-code-v1"], client: c, webOrigin: "https://hub.example.com" }, lang);
    await settle(10);
    expect(p.root.querySelector("li[data-step='2'] .tag.ok")).toBeTruthy();
    const said = [...p.root.querySelectorAll("[data-step2-by-code]")].map((n: any) => n.textContent);
    expect(said).toEqual([reason]);
    expect(p.root.querySelector("li[data-step='2']").textContent).not.toContain(empty);
  });
  // S-305 (S-304 points 1–2): step 1 off pauses steps 2–3; turning it off asks first; a finished write says what was saved.
  it.each(["en", "zh-TW"])("S-305: step 1 off asks first, then the steps say paused and the saved line says so (%s)", async (lang) => {
    const c = client({ codes: [{ id: "c1", state: "live" }] }), writes: boolean[] = [];
    const props: any = { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: ["enrolment-code-v1"], client: c, webOrigin: "https://hub.example.com", onToggle: (on: boolean) => writes.push(on) };
    const p = await mount(js.HubJoinCard, props, lang); await settle(10);
    // A live code with step 1 on: step 3 is ready, so no "finish steps" line at all.
    expect(p.root.querySelector("#hubJoinStep3Off")).toBeNull();
    const sw = () => p.root.querySelector("li[data-step='1'] input[role=switch]");
    sw().checked = false; fire(sw(), "change"); await settle(5);
    expect(writes).toEqual([]);
    const ask = p.root.querySelector(".hub-join-off-confirm");
    expect(ask.textContent).toContain(lang === "en" ? "Connection requests still in progress end, and join codes stop working" : "還在進行的連接要求會結束，加入碼也會失效");
    fire([...ask.querySelectorAll("button")].find((b: any) => b.textContent === (lang === "en" ? "Keep on" : "保持開啟")), "click"); await settle(5);
    expect(p.root.querySelector(".hub-join-off-confirm")).toBeNull(); expect(sw().checked).toBe(true); expect(writes).toEqual([]);
    sw().checked = false; fire(sw(), "change"); await settle(5);
    fire([...p.root.querySelectorAll(".hub-join-off-confirm button")].find((b: any) => b.textContent === (lang === "en" ? "Turn off" : "關閉")), "click"); await settle(5);
    expect(writes).toEqual([false]);
    await p.mount(h(js.HubJoinCard, { ...props, view: { enabled: false, revision: 5, companyLink: null } })); await settle(10);
    expect(p.root.querySelector("[data-step1-saved]").getAttribute("data-step1-saved")).toBe("off");
    // Prism #4826: the live code connects no one while step 1 is off, so step 2 neither claims it nor counts it as done.
    expect(p.root.querySelector("[data-step2-by-code]")).toBeNull(); expect(p.root.querySelector("li[data-step='2'] .tag.ok")).toBeNull();
    // Leader: while paused, step 2 shows only its hint and the paused line (no "a live join code also completes this step").
    expect(p.root.querySelector("li[data-step='2']").textContent).not.toContain(lang === "en" ? "A live join code also completes this step." : "有一組有效的加入碼，這一步就算完成。");
    const paused = lang === "en" ? "Paused while step 1 is off: no one can connect a Fleet with an organization account, and join codes don't work." : "步驟 1 關閉時暫停：沒有人能用組織帳號連接 Fleet，加入碼也不能用。";
    expect(p.root.querySelector("[data-step2-paused]").textContent).toBe(paused);
    expect(p.root.querySelector("#hubJoinStep3Off").textContent).toBe(paused);
    // Turning it back on writes at once (no question) and says so.
    sw().checked = true; fire(sw(), "change"); await settle(5); expect(writes).toEqual([false, true]);
    await p.mount(h(js.HubJoinCard, { ...props, view: { enabled: true, revision: 6, companyLink: null } })); await settle(10);
    expect(p.root.querySelector("[data-step1-saved]").textContent).toBe(lang === "en" ? "Saved: members can connect Fleets." : "已儲存：成員可以連接 Fleet。");
    expect(p.root.querySelector("[data-step2-paused]")).toBeNull();
    expect(p.root.querySelector("[data-step2-by-code]")).toBeTruthy();
  });
  it.each([["en", "A live join code you make below counts for this step.", "Paused while step 1 is off: no one can connect a Fleet with an organization account, and join codes don't work."],
    ["zh-TW", "你在下方建立的有效加入碼也算完成這一步。", "步驟 1 關閉時暫停：沒有人能用組織帳號連接 Fleet，加入碼也不能用。"]])("Prism #4826: a Manage joining holder's paused step 2 makes no code claim (%s)", async (lang, claim, paused) => {
    const c = client({ codes: [{ id: "c1", state: "live" }] });
    const props: any = { view: { enabled: false, revision: 4, companyLink: null }, groups: false, listElsewhere: true, features: ["enrolment-code-v1"], client: c, webOrigin: "https://hub.example.com" };
    const p = await mount(js.HubJoinCard, props, lang); await settle(10);
    const step = () => p.root.querySelector("li[data-step='2']");
    // Leader: step2Admin's first sentence stays; step2AdminCode only while step 1 is on (the step2Code rule).
    expect(step().querySelector("small.note").textContent).toBe(lang === "en" ? "Hub administrators set who can connect a Fleet." : "誰可以連接 Fleet 由 Hub 管理員設定。");
    expect(step().textContent).not.toContain(claim); expect(step().querySelector("[data-step2-paused]").textContent).toBe(paused);
    expect(step().querySelector("[data-step2-by-code]")).toBeNull(); expect(step().querySelector(".tag.ok")).toBeNull();
    await p.mount(h(js.HubJoinCard, { ...props, view: { enabled: true, revision: 5, companyLink: null } })); await settle(10);
    expect(step().querySelector("small.note").textContent).toBe(lang === "en" ? "Hub administrators set who can connect a Fleet. A live join code you make below counts for this step." : "誰可以連接 Fleet 由 Hub 管理員設定。你在下方建立的有效加入碼也算完成這一步。");
    expect(step().querySelector("[data-step2-paused]")).toBeNull();
  });
  // S-306 (Lumen, S-304 point 3): step 2 holds both ways (allowed list, then join codes); step 3 only the instructions.
  it.each([["en", "Use the allowed list or a join code; either is enough."], ["zh-TW", "用允許清單或加入碼，兩種都可以。"]])("S-306: join codes are step 2's second way; step 3 is the instructions only (%s)", async (lang, either) => {
    const c = client({ codes: [{ id: "c1", state: "live" }] });
    const props: any = { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: ["enrolment-code-v1"], client: c, webOrigin: "https://hub.example.com" };
    {
      const p = await mount(js.HubJoinCard, props, lang); await settle(20);
      const two = p.root.querySelector("li[data-step='2']"), three = p.root.querySelector("li[data-step='3']");
      // The slot keeps its id (links to it still land), now inside step 2, after the allowed-list block.
      const slot = p.root.querySelector("#hubEnrolmentCodeSlot");
      expect(slot && two.contains(slot)).toBe(true); expect(three.querySelector("#hubEnrolmentCodeSlot")).toBeNull();
      const all = [...two.querySelectorAll("*")]; expect(all.indexOf(slot)).toBeGreaterThan(all.indexOf(two.querySelector(".hub-join-groups-link")));
      expect(two.querySelector("small.note").textContent).toBe(either);
      // Done by the live code; step 3 is ready: the sentence and its copy button only.
      expect(two.querySelector(".tag.ok")).not.toBeNull(); expect(two.querySelector("[data-step2-by-code]")).not.toBeNull();
      expect(three.querySelector(".hub-join-sentence")).not.toBeNull(); expect(three.querySelectorAll("button")).toHaveLength(1);
      // Lumen #4827 + Prism: done by the code, so step 3 says members who use a code need its own instructions (conditional).
      expect(three.querySelector("[data-step3-code-only]").textContent).toBe(lang === "en" ? "Members who join with a join code need the code itself: send its own instructions from step 2 (its Copy button)." : "用加入碼連接的成員需要那組碼：請傳步驟 2 那組碼的說明（按那組碼的「複製」）。");   // S-307: 連接 (Lumen)
      // Step 1 off: the lead goes back to the hint (codes don't work then), and the slot stays in step 2.
      await p.mount(h(js.HubJoinCard, { ...props, view: { enabled: false, revision: 5, companyLink: null } })); await settle(20);
      expect(p.root.querySelector("li[data-step='2'] small.note").textContent).not.toBe(either);
      expect(p.root.querySelector("li[data-step='2'] #hubEnrolmentCodeSlot")).not.toBeNull();
      // Prism #4827: code-only (the session offers no group permissions, so no allowed-list editor link): the lead never
      // offers the allowed list as a way, and the codes still sit in step 2.
      await p.mount(h(js.HubJoinCard, { ...props, groups: false })); await settle(20);
      const only = p.root.querySelector("li[data-step='2']");
      expect(only.querySelector(".hub-join-groups-link")).toBeNull(); expect(only.querySelector("#hubEnrolmentCodeSlot")).not.toBeNull();
      expect(only.querySelector("small.note").textContent).not.toBe(either);
      // Leader ruling: its own lead, step2CodeOnly, while step 1 is on.
      expect(only.querySelector("small.note").textContent).toBe(lang === "en" ? "Create a join code below; a live code completes this step." : "在下方建立加入碼；有一組有效的加入碼，這一步就算完成。");
      // Step 1 off on that path: the hint and the paused line, not the code-only lead.
      await p.mount(h(js.HubJoinCard, { ...props, groups: false, view: { enabled: false, revision: 6, companyLink: null } })); await settle(20);
      const offTwo = p.root.querySelector("li[data-step='2']");
      expect(offTwo.querySelector("small.note").textContent).toBe(lang === "en" ? "This step counts the allowed-list entries that allow connecting a Fleet; roles can allow it too." : "這一步看允許清單裡可以連接 Fleet 的項目；角色也可以允許連接。");
      expect(offTwo.querySelector("[data-step2-paused]")).not.toBeNull();
    }
  });
  it("S-296: with no live code the empty list still says so, and no reason is shown", async () => {
    const c = client({ codes: [] });
    const p = await mount(js.HubJoinCard, { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: ["enrolment-code-v1"], client: c, webOrigin: "https://hub.example.com" });
    await settle(10);
    expect(p.root.querySelector("[data-step2-by-code]")).toBeNull();
    expect(p.root.querySelector("li[data-step='2'] [data-step2-count]").textContent).toBe("No entries in the allowed list yet");
  });
  it("the card: step 3 unlocks once step 1 is on and a saved group lets members join", async () => {
    const c = client({ policy: { state: "enabled", groups: [{ group: { realm: "example", objectId: owners.objectId }, dn: owners.dn, allow: ["pair_fleet"], maxFleets: 1 }] } });
    const p = await mount(js.HubJoinCard, { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: [], client: c, webOrigin: "https://hub.example.com" });
    await settle(10);
    expect([...p.root.querySelectorAll("li[data-step] .tag.ok")].length).toBe(2);
    expect(p.root.querySelector("li[data-step='3'] button").disabled).toBe(false);
    expect(p.root.querySelector(".hub-join-sentence").textContent).toBe("In AgEnD, open Settings → Hub, enter hub.example.com, then sign in with the organization account.");
    expect(p.root.querySelector("[data-step3-code-only]")).toBeNull();   // Lumen #4827: the allowed list lets people in
  });
  it("Lumen #4827: a live code beside an allowing entry keeps step 3 as it is", async () => {
    const c = client({ codes: [{ id: "c1", state: "live" }], policy: { state: "enabled", groups: [{ group: { realm: "example", objectId: owners.objectId }, dn: owners.dn, allow: ["pair_fleet"], maxFleets: 1 }] } });
    const p = await mount(js.HubJoinCard, { view: { enabled: true, revision: 4, companyLink: null }, groups: true, features: ["enrolment-code-v1"], client: c, webOrigin: "https://hub.example.com" });
    await settle(20);
    expect(p.root.querySelector(".hub-join-sentence")).not.toBeNull();
    expect(p.root.querySelector("[data-step2-by-code]")).toBeNull(); expect(p.root.querySelector("[data-step3-code-only]")).toBeNull();
  });
});

