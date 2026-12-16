// The room in frames of many shapes (wide, tall, a phone either way, the Test Room's focus panel), with a stand-in
// host. In each: the canvas fills the frame and every corner is painted (the picture covers the frame, or a blurred,
// dimmed copy of it fills what the room cannot: no bare page); the safe part (content.room.safe: every spot and the
// door) is wholly in view and below the scene's bar; it is centred, or the picture is, as fitView promises; every name
// tag is in the frame; and the talk close-up stands wholly in the frame with its nameplate just above its head.
// Run: node test/frames.harness.mjs [screenshot-folder]   (builds first; CHROME=<path> picks the browser)
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { buildRoom } from "../build.mjs";

const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const { html, manifest } = buildRoom();
const content = JSON.parse(html.match(/<script id="content" type="application\/json">([^]*?)<\/script>/)[1]);
const members = [{ id: "agent-a", name: "Agent A", state: "idle" }];
const SIZES = { "16x9": [1280, 720], wide: [1600, 640], "phone-landscape": [844, 390], tall: [900, 760], "phone-portrait": [390, 844], "4x3": [1024, 768], focusPanel: [1221, 807], short: [844, 286] };
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--no-sandbox"] });
async function checkPanel(page, selector) {
  const panel = page.locator(selector);
  const bounds = await panel.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
      && el.scrollWidth <= el.clientWidth;
  });
  assert(bounds, selector + " fits the stage");
  const controls = await panel.locator("button:visible, select:visible").evaluateAll(elements =>
    elements.map(el => [el.offsetWidth, el.offsetHeight, getComputedStyle(el).borderRadius,
      el.matches("select") ? parseFloat(getComputedStyle(el).fontSize) : null]));
  assert(controls.length);
  for (const [w, h, radius, inputSize] of controls) {
    assert(w >= 44 && h >= 44 && radius === "8px", selector + " touch control " + [w, h, radius]);
    if (inputSize !== null) assert(inputSize >= 16);
  }
}

const result = {};
try {
  for (const [name, [width, height]] of Object.entries(SIZES)) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const handlers = new Map(); window.sent = [];
      window.AgendScene = Object.freeze({ on(t, fn) { if (!handlers.has(t)) handlers.set(t, []); handlers.get(t).push(fn); }, send(t, f) { window.sent.push({ type: t, ...structuredClone(f) }); } });
      window.host = (t, f) => { for (const fn of handlers.get(t) || []) fn({ v: 1, type: t, ...f }); };
    });
    await page.route("http://room.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://room.test/");
    const cast = Object.fromEntries(content.characters.map((c) => [c.id, "agent-a"]));
    await page.evaluate(({ manifest, members, cast }) => window.host("init", { scene: { id: "x", name: "room" }, members, manifest, saved: null, mode: "live", visible: true, pack: null,
      caps: ["members", "state", "env", "talk.open", "talk.anchor", "talk.phone", "scene.actions", "save"], save: null }), { manifest, members, cast });
    await page.locator("#cast:not([hidden])").waitFor();
    await checkPanel(page, "#cast");
    if (out && name === "phone-portrait") await page.screenshot({ path: join(out, "phone-cast.png") });
    for (const c of content.characters) await page.locator(`select[data-character="${c.id}"]`).selectOption("agent-a");
    await page.locator("#cast-save").click();
    await page.locator("#cast").waitFor({ state: "hidden" });
    await page.waitForTimeout(900);
    const r = await page.evaluate(({ content }) => {
      const canvas = document.querySelector("#room"), c = canvas.getBoundingClientRect();
      const [s, ox, oy] = canvas.dataset.view.split(" ").map(Number);
      const at = (x, y) => [c.left + ox + x * s, c.top + oy + y * s];
      const [x0, y0, x1, y1] = content.room.safe;
      const safe = [...at(x0, y0), ...at(x1, y1)];
      const picture = [...at(0, 0), ...at(1280, 720)];
      // The four corners of the frame: painted (not the page's own background).
      const g = canvas.getContext("2d"), d = (x, y) => [...g.getImageData(x, y, 1, 1).data];
      const corners = [d(1, 1), d(canvas.width - 2, 1), d(1, canvas.height - 2), d(canvas.width - 2, canvas.height - 2)];
      return { frame: [c.left, c.top, c.width, c.height], view: [innerWidth, innerHeight], s, safe, picture, corners };
    }, { content });
    r.covers = r.picture[0] <= 0.5 && r.picture[1] <= 0.5 && r.picture[2] >= width - 0.5 && r.picture[3] >= height - 0.5;
    assert.deepEqual(r.frame.map(Math.round), [0, 0, width, height], `${name}: the canvas fills the frame`);
    for (const px of r.corners) assert.equal(px[3], 255, `${name}: a corner is not painted`);
    assert(r.safe[0] >= -0.5 && r.safe[1] >= -0.5 && r.safe[2] <= width + 0.5 && r.safe[3] <= height + 0.5, `${name}: safe part cut ${r.safe}`);
    // Below the scene's own bar; centred (in the frame under the bar) unless the picture's edge is at the frame's edge.
    r.barBottom = await page.locator("#bar").evaluate((b) => b.getBoundingClientRect().bottom);
    const top = Math.min(height * 0.25, r.barBottom + 4);
    assert(r.safe[1] >= top - 0.5, `${name}: characters under the bar`);
    const midX = (r.safe[0] + r.safe[2]) / 2, midY = (r.safe[1] + r.safe[3]) / 2;
    r.offCentre = [Math.round(midX - width / 2), Math.round(midY - (top + height) / 2)];
    // An axis the picture covers: the safe part centred unless the picture's edge stops it. An axis it does not
    // cover: the picture centred (blur equal on both sides) unless the safe part would leave the frame.
    const covX = r.picture[0] <= 0.5 && r.picture[2] >= width - 0.5, covY = r.picture[1] <= 0.5 && r.picture[3] >= height - 0.5;
    const edgeX = Math.abs(r.picture[0]) < 1 || Math.abs(r.picture[2] - width) < 1, edgeY = Math.abs(r.picture[1]) < 1 || Math.abs(r.picture[3] - height) < 1;
    const stopX = r.safe[0] < 1 || r.safe[2] > width - 1, stopY = r.safe[1] < top + 1 || r.safe[3] > height - 1;
    r.pictureOffCentre = [Math.round(r.picture[0] - (width - r.picture[2])), Math.round(r.picture[1] - (height - r.picture[3]))];
    if (covX ? !edgeX : !stopX) assert(Math.abs(covX ? r.offCentre[0] : r.pictureOffCentre[0] / 2) <= 1, `${name}: not centred across`);
    if (covY ? !edgeY : !stopY) assert(Math.abs(covY ? r.offCentre[1] : r.pictureOffCentre[1] / 2) <= 1, `${name}: not centred down`);
    r.tags = (await page.locator("#room").getAttribute("data-tags")).split(";").map((t) => t.split(" ").map(Number));
    assert.equal(r.tags.length, content.characters.length, `${name}: tags drawn`);
    for (const t of r.tags) assert(t[0] >= 0 && t[1] >= 0 && t[2] <= width && t[3] <= height, `${name}: a name tag cut ${t}`);
    if (out) await page.screenshot({ path: join(out, `${name}-room.png`) });
    // The talk close-up: face talk with the first character.
    const first = content.characters[0], spot = content.room.spots[first.home];
    const [s, ox, oy] = (await page.locator("#room").getAttribute("data-view")).split(" ").map(Number);
    await page.mouse.click(ox + spot.x * s, oy + (spot.y - 30) * s);
    await page.locator("#menu:not([hidden])").waitFor();
    await checkPanel(page, "#menu");
    if (out && name === "phone-portrait") await page.screenshot({ path: join(out, "phone-menu.png") });
    await page.locator('#menu [data-control="talk"]').click();
    const open = await page.evaluate(() => window.sent.findLast((m) => m.type === "talk.open"));
    await page.evaluate((req) => window.host("talk.result", { req, id: "agent-a", ok: true, reason: "opened" }), open.req);
    await page.waitForFunction(() => !document.querySelector("#plate").hidden);
    await page.waitForTimeout(300);
    r.closeUp = (await page.locator("#room").getAttribute("data-close-up")).split(" ").map(Number);
    r.plate = await page.locator("#plate").evaluate((p) => { const b = p.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); });
    assert(r.closeUp[0] >= 0 && r.closeUp[1] >= 0 && r.closeUp[2] <= width && r.closeUp[3] <= height, `${name}: close-up cut ${r.closeUp}`);
    assert(r.closeUp[2] <= width * 0.3 + 1, `${name}: close-up under the dialogue box`);
    assert(r.plate[0] >= 0 && r.plate[1] >= 0 && r.plate[2] <= width && r.plate[3] <= height, `${name}: nameplate cut`);
    // Just above the large figure's head (within 20 px, not over it), and across from it.
    assert(r.plate[3] <= r.closeUp[1] + 1 && r.plate[3] >= r.closeUp[1] - 20, `${name}: nameplate not just above the head ${r.plate} ${r.closeUp}`);
    assert(r.plate[0] < r.closeUp[2] && r.plate[2] > r.closeUp[0], `${name}: nameplate not across from the figure`);
    if (out) await page.screenshot({ path: join(out, `${name}-closeup.png`) });
    assert.deepEqual(errors, []);
    result[name] = r;
    await page.close();
  }
  console.log(`${Object.keys(SIZES).length} frame shapes passed`);
} finally {
  await browser.close();
  if (out) writeFileSync(join(out, "frames.json"), JSON.stringify(result, null, 2));
}
