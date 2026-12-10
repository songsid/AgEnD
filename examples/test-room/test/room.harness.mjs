// The built room in a real browser with a stand-in host (no AgEnD, no agents): casting, talking, pat and gift,
// errand and report, save and reopen. Every message the room sends is checked against the host's field lists, and
// every dock against the host's own dock check (AgEnD dist/ui/test-room-dialogue-protocol.js).
// Run: node test/room.harness.mjs   (builds first)
import assert from "node:assert/strict";
import { buildRoom } from "../build.mjs";
import { parseDialogueDock } from "../../../src/ui/test-room-dialogue-protocol.js";
import { chromium } from "playwright-core";

const { html, manifest, settings } = buildRoom();
const content = JSON.parse(html.match(/<script id="content" type="application\/json">([^]*?)<\/script>/)[1]);
const FIELDS = {
  state: ["data"], save: ["req", "data"], interact: ["agent", "id"], "talk.open": ["id", "req", "dock"],
  "talk.anchor": ["id", "dock"], "talk.close": ["id"], "activity.done": ["agent"], "scene.action.result": ["request", "ok"],
  "scene.actions.state": ["request", "data"], "asset.get": ["req", "name"], error: ["message"],
};
const members = [{ id: "agent-a", name: "Agent A", state: "idle" }, { id: "agent-b", name: "Agent B", state: "idle" }];
const declaredState = Object.keys(manifest.state).sort();

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--no-sandbox"] });
let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

async function openRoom(init) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const handlers = new Map();
    window.sent = [];
    window.AgendScene = Object.freeze({
      on(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); },
      send(type, fields) { window.sent.push({ type, ...structuredClone(fields) }); },
    });
    window.host = (type, fields) => { for (const fn of handlers.get(type) || []) fn({ v: 1, type, ...fields }); };
  });
  await page.route("http://room.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://room.test/");
  await page.evaluate((init) => window.host("init", init), init);
  return { page, errors };
}
const sent = (page, type) => page.evaluate((type) => window.sent.filter((m) => !type || m.type === type), type);
async function clickPerson(page, id) {
  const person = content.characters.find((c) => c.id === id);
  const at = await page.evaluate(() => { const r = document.querySelector("#room").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const spot = content.room.spots[person.home];
  await page.mouse.click(at.x + (spot.x / 1280) * at.w, at.y + ((spot.y - 30) / 720) * at.h);
  await page.locator("#menu:not([hidden])").waitFor();
}
const menu = (page, control) => page.locator(`#menu [data-control="${control}"]`);
const init = (save = null) => ({ scene: { id: "x", name: "Office" }, members, manifest, saved: null, mode: "live", visible: true, pack: null,
  caps: ["members", "state", "env", "talk.open", "talk.anchor", "talk.phone", "scene.actions", "save"], save });

try {
  let saveData = null;
  await check("first opening asks for casting, and saving it stores the pairs", async () => {
    const { page, errors } = await openRoom(init());
    await page.locator("#cast:not([hidden])").waitFor();
    assert.equal(await page.locator("#cast-close").isHidden(), true);
    await page.locator('select[data-character="sage"]').selectOption("agent-a");
    await page.locator('select[data-character="maple"]').selectOption("agent-a");
    await page.locator('select[data-character="pine"]').selectOption("agent-b");
    await page.locator('select[data-character="birch"]').selectOption("");
    await page.locator("#cast-save").click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === "save"));
    saveData = (await sent(page, "save")).at(-1).data;
    assert.deepEqual(saveData.cast, { sage: "agent-a", maple: "agent-a", pine: "agent-b", birch: null });
    await page.evaluate(() => window.host("saved", { req: window.sent.findLast((m) => m.type === "save").req, ok: true }));
    assert.equal(await page.locator("#status").textContent(), "Saved");
    assert.deepEqual(errors, []);
    await page.close();
  });

  await check("reopening with the saved pairs does not ask; one agent playing two characters", async () => {
    const { page, errors } = await openRoom(init(saveData));
    await page.waitForTimeout(200);
    assert.equal(await page.locator("#cast").isHidden(), true);

    // Face to face with Sage (agent-a)
    await clickPerson(page, "sage");
    await menu(page, "talk").click();
    let open = (await sent(page, "talk.open")).at(-1);
    assert.equal(open.id, "agent-a");
    assert.ok(parseDialogueDock(open.dock, { talkDock: true, talkPhone: true }), "face dock accepted by the host check");
    await page.evaluate((req) => window.host("talk.result", { req, id: "agent-a", ok: true, reason: "opened" }), open.req);
    let state = (await sent(page, "state")).at(-1).data;
    assert.equal(state.talking_to, "Sage (sage)");
    assert.equal(state.talking_mode, "face");
    await page.waitForFunction(() => document.querySelector("#plate").textContent === "Sage" && !document.querySelector("#plate").hidden);
    await page.evaluate(() => window.host("dialogue", { id: "agent-a", phase: "closed" }));
    assert.equal((await sent(page, "state")).at(-1).data.talking_to, "");

    // Phone with Maple, the same agent: the dock names Maple and the state says so
    await clickPerson(page, "maple");
    await menu(page, "phone").click();
    open = (await sent(page, "talk.open")).at(-1);
    assert.equal(open.id, "agent-a");
    assert.equal(open.dock.speaker, "Maple");
    assert.ok(parseDialogueDock(open.dock, { talkDock: true, talkPhone: true }), "phone dock accepted by the host check");
    state = (await sent(page, "state")).at(-1).data;
    assert.equal(state.talking_to, "Maple (maple)");
    assert.equal(state.talking_mode, "phone");
    await page.evaluate((req) => window.host("talk.result", { req, id: "agent-a", ok: false, reason: "busy" }), open.req);
    assert.equal(await page.locator("#toast").textContent(), "A conversation is already open. Close it first");
    assert.equal((await sent(page, "state")).at(-1).data.talking_to, "");

    // The NPC: no talk, pat gives the written line and tells nobody
    await clickPerson(page, "birch");
    assert.equal(await menu(page, "talk").isDisabled(), true);
    const before = (await sent(page, "interact")).length;
    await menu(page, "pat").click();
    assert.equal((await sent(page, "interact")).length, before);
    assert.match((await sent(page, "state")).at(-1).data.last_gesture, /^Pat: Birch \(birch\), who said the written line ".+"$/);

    // A gift to Pine (agent-b): the written line first, then the agent is told and the face box opens
    await clickPerson(page, "pine");
    await menu(page, "gift").click();
    await page.locator('#gifts [data-control="gift-coffee"]').click();
    const told = (await sent(page, "interact")).at(-1);
    assert.deepEqual(told, { type: "interact", agent: "agent-b", id: "gift" });
    const all = await sent(page);
    const iInteract = all.findLastIndex((m) => m.type === "interact"), iOpen = all.findLastIndex((m) => m.type === "talk.open");
    const iState = all.findLastIndex((m, i) => m.type === "state" && i < iInteract);
    assert.ok(iState < iInteract && iInteract < iOpen, "state, then interact, then the face box");
    assert.equal(all[iOpen].id, "agent-b");
    assert.equal(all[iState].data.last_gesture, "Gift (Coffee): Pine (pine), who said the written line \"Black coffee? Just right.\"");
    assert.deepEqual(errors, []);
    await page.close();
  });

  await check("errand: only the playing agent may send, the character leaves, comes back, and the report is heard", async () => {
    const { page, errors } = await openRoom(init(saveData));
    await page.evaluate(() => window.host("scene.action", { id: "agent-b", action: "errand", arg: { who: "sage", place: "post", task: "send a letter", seconds: 5 }, request: "r-wrong" }));
    await page.evaluate(() => window.host("scene.action", { id: "agent-a", action: "errand", arg: { who: "sage", place: "post", task: "send a letter", seconds: 5 }, request: "r-ok" }));
    const results = await sent(page, "scene.action.result");
    assert.deepEqual(results, [{ type: "scene.action.result", request: "r-wrong", ok: false }, { type: "scene.action.result", request: "r-ok", ok: true }]);
    await page.evaluate(() => window.host("scene.actions.query", { id: "agent-a", request: "q1" }));
    const live = (await sent(page, "scene.actions.state")).at(-1);
    assert.equal(live.request, "q1");
    assert.deepEqual(Object.keys(live.data).sort(), declaredState);
    assert.match(live.data.errands[0], /^Sage \(sage\) is at the post office: send a letter, \d s left$/);
    await page.waitForFunction(() => window.sent.some((m) => m.type === "activity.done"), null, { timeout: 9000 });
    assert.deepEqual((await sent(page, "activity.done")).at(-1), { type: "activity.done", agent: "agent-a" });
    assert.match((await sent(page, "state")).at(-1).data.errands[0], /is back from the post office: send a letter; waiting for your report/);
    await page.waitForTimeout(3000);   // walking home
    await clickPerson(page, "sage");
    await menu(page, "report").click();
    assert.deepEqual((await sent(page, "interact")).at(-1), { type: "interact", agent: "agent-a", id: "report" });
    assert.equal((await sent(page, "talk.open")).at(-1).id, "agent-a");
    await page.waitForFunction(() => window.sent.findLast((m) => m.type === "save")?.data.reports.sage === undefined, null, { timeout: 4000 });
    // An emote and a move from the right agent; a cancel with nothing out is refused
    await page.evaluate(() => window.host("scene.action", { id: "agent-b", action: "emote", arg: { who: "pine", mood: "happy" }, request: "r-e" }));
    await page.evaluate(() => window.host("scene.action", { id: "agent-b", action: "move", arg: { who: "pine", spot: "sofa" }, request: "r-m" }));
    await page.evaluate(() => window.host("scene.action", { id: "agent-b", action: "cancel_errand", request: "r-c" }));
    assert.deepEqual((await sent(page, "scene.action.result")).slice(-3).map((m) => m.ok), [true, true, false]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  await check("recast: an agent leaves the room, the panel asks again; unbinding makes an NPC", async () => {
    const { page, errors } = await openRoom({ ...init(saveData), members: [members[0]] });
    await page.locator("#cast:not([hidden])").waitFor();
    // Pine's saved agent left: the panel proposes an agent who is here; the person makes it an NPC instead
    assert.equal(await page.locator('select[data-character="pine"]').inputValue(), "agent-a");
    await page.locator('select[data-character="pine"]').selectOption("");
    await page.locator('select[data-character="sage"]').selectOption("");
    await page.locator("#cast-save").click();
    await page.waitForFunction(() => window.sent.some((m) => m.type === "save"));
    assert.deepEqual((await sent(page, "save")).at(-1).data.cast, { sage: null, maple: "agent-a", pine: null, birch: null });
    await clickPerson(page, "sage");
    assert.equal(await menu(page, "talk").isDisabled(), true);
    assert.deepEqual(errors, []);
    await page.close();
  });

  await check("after a pat or gift that tells an agent, those buttons wait about 5 s, say so, and send nothing", async () => {
    const { page, errors } = await openRoom(init(saveData));
    await clickPerson(page, "maple");
    await menu(page, "pat").click();
    assert.equal((await sent(page, "interact")).length, 1);
    await clickPerson(page, "maple");
    assert.equal(await menu(page, "pat").textContent(), "Pat (answering…)");
    assert.equal(await menu(page, "pat").isDisabled(), true);
    assert.equal(await menu(page, "gift").textContent(), "Gift (answering…)");
    assert.equal(await menu(page, "talk").isDisabled(), false, "talking is not held back");
    await menu(page, "pat").click({ force: true });
    await page.evaluate(() => document.querySelector('#menu [data-control="pat"]').click());
    assert.equal((await sent(page, "interact")).length, 1, "no second interaction while waiting");
    // The NPC's pat tells nobody, so it never waits
    await clickPerson(page, "birch");
    assert.equal(await menu(page, "pat").textContent(), "Pat");
    await page.keyboard.press("Escape");
    // The wait ends by itself and the open menu comes back
    await clickPerson(page, "maple");
    await page.waitForFunction(() => document.querySelector('#menu [data-control="pat"]').textContent === "Pat", null, { timeout: 8000 });
    assert.equal(await menu(page, "pat").isDisabled(), false);
    await menu(page, "gift").click();
    await page.locator('#gifts [data-control="gift-cookie"]').click();
    assert.deepEqual((await sent(page, "interact")).at(-1), { type: "interact", agent: "agent-a", id: "gift" });
    assert.deepEqual(errors, []);
    await page.close();
  });

  await check("no state field name in anything the agent reads (labels, every state the room sent)", async () => {
    const fields = Object.keys(manifest.state);
    const { page } = await openRoom(init(saveData));
    await page.evaluate(() => window.host("scene.action", { id: "agent-a", action: "errand", arg: { who: "sage", place: "post", task: "send a letter", seconds: 5 }, request: "r1" }));
    await clickPerson(page, "pine");
    await menu(page, "gift").click();
    await page.locator('#gifts [data-control="gift-flower"]').click();
    await page.waitForTimeout(600);
    const texts = [...manifest.actions.map((a) => a.label), ...manifest.interactions.map((i) => i.label),
      ...(await sent(page, "state")).flatMap((m) => Object.values(m.data).flat())];
    assert.ok(texts.some((t) => t.includes("Gift (A flower)")) && texts.some((t) => t.includes("is at the post office")));
    for (const text of texts) for (const field of fields) assert.ok(!text.includes(field), `"${text}" names ${field}`);
    await page.close();
  });

  await check("every message the room sent has exactly its type's fields", async () => {
    const { page } = await openRoom(init(saveData));
    await clickPerson(page, "maple");
    await menu(page, "pat").click();
    for (const m of await sent(page)) {
      const allowed = FIELDS[m.type];
      assert.ok(allowed, `unknown type ${m.type}`);
      for (const key of Object.keys(m)) if (key !== "type") assert.ok(allowed.includes(key), `${m.type}.${key}`);
      if (m.type === "state") assert.ok(Object.keys(m.data).every((k) => declaredState.includes(k)));
    }
    await page.close();
  });

  assert.equal(settings.saveBytes > 0, true);
  console.log(`\n${passed} checks passed`);
} catch (error) {
  console.error("FAIL:", error.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
