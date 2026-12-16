// The room: one official office picture, a few characters drawn as the official pixel figures, each played by an
// agent of the Test Room or by nobody (a non-player character). Talk face to face (the host's docked dialogue),
// message on the phone dock, pat and give gifts (a written line first, then the agent is told), send a character on
// an errand (an agent's scene action) and hear the report, cast and recast characters, all kept in the scene save.

const content = JSON.parse(document.getElementById("content").textContent);
const scene = window.AgendScene;
const W = content.room.size[0], H = content.room.size[1];
const FIGURE_SCALE = 1.35;
// Text in the room grows when the room is shown small (a phone), so name tags and lines stay readable.
let textScale = 1;
// The name tags drawn this frame, in the canvas's CSS pixels (for tests and tools: canvas data-tags).
const tags = [];
const updateTextScale = () => { textScale = Math.min(2.4, Math.max(1, 0.62 / view.s)); };

// The camera. The room's picture covers the whole frame, its edges cropped, but never so far that the part where the
// characters stand and walk (content.room.safe: x0, y0, x1, y1) leaves the view; that part is centred. A frame too
// narrow or too tall for that shows the picture again behind the room, blurred and dimmed, instead of empty bars.
const SAFE = content.room.safe;
const view = { s: 1, ox: 0, oy: 0, w: W, h: H, dpr: 1, covers: true };
function fitView() {
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, r.width), h = Math.max(1, r.height), dpr = Math.min(3, window.devicePixelRatio || 1);
  // The scene's own bar sits over the top left: characters are kept below it.
  const top = Math.min(h * 0.25, Math.max(0, ui.bar.getBoundingClientRect().bottom - r.top + 4));
  const [x0, y0, x1, y1] = SAFE;
  const cover = Math.max(w / W, h / H), s = Math.min(cover, w / (x1 - x0), (h - top) / (y1 - y0));
  // The offset on one axis, always keeping the safe part in [a, b] of the frame. A picture larger than the frame:
  // the safe part centred in [a, b], moved only as far as leaves no space beyond the picture. A smaller one: the
  // picture centred, so the blurred copy shows equally on both sides.
  const offset = (lo, hi, full, a, b, size) => {
    let min = a - lo * s, max = b - hi * s;
    const covers = full * s >= size - 0.5;
    if (covers) {
      const pmin = Math.max(min, size - full * s), pmax = Math.min(max, 0);
      if (pmin <= pmax) { min = pmin; max = pmax; }
    }
    const want = covers ? (a + b) / 2 - ((lo + hi) / 2) * s : (size - full * s) / 2;
    return Math.min(Math.max(want, min), max);
  };
  const ox = offset(x0, x1, W, 0, w, w), oy = offset(y0, y1, H, top, h, h);
  Object.assign(view, { s, w, h, dpr, ox, oy, covers: ox <= 0.5 && oy <= 0.5 && ox + W * s >= w - 0.5 && oy + H * s >= h - 0.5 });
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  // For tests and tools: room point (x, y) is at (ox + x·s, oy + y·s) in the canvas's CSS pixels.
  canvas.dataset.view = `${s.toFixed(4)} ${view.ox.toFixed(1)} ${view.oy.toFixed(1)}`;
}

const $ = (sel) => document.querySelector(sel);
const canvas = $("#room"), ctx = canvas.getContext("2d");
const ui = {
  stage: $("#stage"), toast: $("#toast"), menu: $("#menu"), cast: $("#cast"), castRows: $("#cast-rows"),
  castSave: $("#cast-save"), castClose: $("#cast-close"), castOpen: $("#cast-open"), gifts: $("#gifts"),
  status: $("#status"), plate: $("#plate"), bar: $("#bar"),
};

const room = {
  members: [], cast: {}, errands: {}, reports: {}, talking: null, lastGesture: "", visible: true, ready: false,
  saveEnabled: false,
};
const people = new Map();   // id -> { person, x, y, from, to, t0, dur, away, bubble, mood }
let background = null;
let saveSerial = 0, saving = false, saveAgain = false, saveTimer = null;
let reqSerial = 0;
const openRequests = new Map();   // talk.open req -> { who, mode }

// ── The host bridge: every message has exactly its type's fields (an extra key makes the host drop it) ──

const send = (type, fields) => { if (scene) scene.send(type, fields); };
const memberOf = (agent) => room.members.find((m) => m.id === agent) || null;
const agentFor = (id) => { const agent = room.cast[id]; return agent && memberOf(agent) ? agent : null; };
const personOf = (id) => content.characters.find((c) => c.id === id);

function toast(text) {
  ui.toast.textContent = text;
  ui.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { ui.toast.hidden = true; }, 3200);
}

function reportState() {
  if (!room.ready) return;
  send("state", { data: sceneState(content, room.members, room, Date.now()) });
}

function queueSave() {
  if (!room.saveEnabled) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 1200);
}
function flushSave() {
  if (saving) { saveAgain = true; return; }
  saving = true;
  ui.status.textContent = "Saving…";
  send("save", { req: `s${++saveSerial}`, data: { version: SAVE_VERSION, cast: room.cast, errands: room.errands, reports: room.reports } });
}

// ── Characters on the floor ──

function spotOf(id) { return content.room.spots[id]; }
function placeAt(id, spot) {
  const s = spotOf(spot);
  const p = people.get(id);
  p.x = s.x; p.y = s.y; p.to = null; p.spot = spot;
}
function walkTo(id, x, y, then) {
  const p = people.get(id);
  const dist = Math.hypot(x - p.x, y - p.y);
  p.from = { x: p.x, y: p.y }; p.to = { x, y }; p.t0 = performance.now(); p.dur = Math.max(400, dist * 3.2); p.then = then || null;
}
function step(now) {
  for (const p of people.values()) {
    if (!p.to) continue;
    const t = Math.min(1, (now - p.t0) / p.dur);
    p.x = p.from.x + (p.to.x - p.from.x) * t;
    p.y = p.from.y + (p.to.y - p.from.y) * t;
    if (t >= 1) { const then = p.then; p.to = null; p.then = null; if (then) then(); }
  }
}

function poseOf(id) {
  const p = people.get(id);
  if (p.to) return "walk";
  const agent = agentFor(id);
  const state = agent ? memberOf(agent).state : "idle";
  if (state === "working") return "working";
  if (state === "paused" || state === "stopped") return "paused";
  if (state === "needs" || state === "crashed" || state === "stuck") return "needs";
  return "idle";
}

// ── Drawing ──

function drawTag(x, y, text, sub) {
  ctx.save();
  const k = textScale;
  ctx.font = `600 ${15 * k}px system-ui, sans-serif`;
  const main = ctx.measureText(text).width;
  ctx.font = `${12 * k}px system-ui, sans-serif`;
  const w = Math.max(main, sub ? ctx.measureText(sub).width : 0) + 16 * k;
  const h = (sub ? 36 : 22) * k;
  // Kept inside the part of the room in view: grown for a small screen, a tag can be wider than the room's margin.
  const vx0 = -view.ox / view.s, vx1 = (view.w - view.ox) / view.s;
  x = Math.min(Math.max(x, vx0 + 4 + w / 2), vx1 - 4 - w / 2);
  tags.push([x - w / 2, y + 6, x + w / 2, y + 6 + h].map((v, i) => (i % 2 ? view.oy : view.ox) + v * view.s));
  ctx.fillStyle = "rgba(20, 24, 32, 0.78)";
  ctx.beginPath(); ctx.roundRect(x - w / 2, y + 6, w, h, 6 * k); ctx.fill();
  ctx.fillStyle = "#ffffff"; ctx.textAlign = "center"; ctx.textBaseline = "top";
  ctx.font = `600 ${15 * k}px system-ui, sans-serif`;
  ctx.fillText(text, x, y + 6 + 4 * k);
  if (sub) { ctx.font = `${12 * k}px system-ui, sans-serif`; ctx.fillStyle = "#cfd6e4"; ctx.fillText(sub, x, y + 6 + 20 * k); }
  ctx.restore();
}

function drawBubble(x, y, text) {
  ctx.save();
  const k = textScale;
  ctx.font = `${16 * k}px system-ui, sans-serif`;
  const max = 300 * k, words = [...text], lines = [];
  let line = "";
  for (const ch of words) { if (ctx.measureText(line + ch).width > max) { lines.push(line); line = ch; } else line += ch; }
  if (line) lines.push(line);
  const w = Math.min(max, Math.max(...lines.map((l) => ctx.measureText(l).width))) + 20 * k, h = lines.length * 21 * k + 14 * k;
  // Kept inside the part of the room in view.
  const vx0 = -view.ox / view.s, vx1 = (view.w - view.ox) / view.s, vy0 = -view.oy / view.s;
  const left = Math.min(Math.max(vx0 + 8, x - w / 2), vx1 - w - 8), top = Math.max(vy0 + 8, y - h - 12);
  ctx.fillStyle = "#fffdf6"; ctx.strokeStyle = "#3a3f4b"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(left, top, w, h, 10); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#23283a"; ctx.textBaseline = "top";
  lines.forEach((l, i) => ctx.fillText(l, left + 10 * k, top + 8 * k + i * 21 * k));
  ctx.restore();
}

function drawPerson(id, now) {
  const p = people.get(id);
  if (p.away) return;
  const agent = agentFor(id);
  ctx.save();
  ctx.translate(p.x, p.y); ctx.scale(FIGURE_SCALE, FIGURE_SCALE); ctx.translate(-p.x, -p.y);
  drawFigure(ctx, { x: p.x - 44, y: p.y - 53 }, { seed: p.person.id, coat: p.person.coat, pose: poseOf(id), dim: false }, room.visible ? now : 0);
  ctx.restore();
  const sub = agent ? `played by ${memberOf(agent).name}` : "NPC";
  // During a face-to-face talk the room is dimmed behind the speaker's close-up, whose nameplate names them: the
  // small tags would only show through under the close-up.
  if (room.talking?.mode !== "face") drawTag(p.x, p.y + 2, p.person.name, sub);
  const top = p.y - 53 * FIGURE_SCALE;
  if (room.reports[id]) {
    ctx.save(); ctx.fillStyle = "#e3b341"; ctx.beginPath(); ctx.arc(p.x + 26, top + 4, 13, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#23283a"; ctx.font = "700 18px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("!", p.x + 26, top + 5); ctx.restore();
  }
  if (p.mood && p.mood.until > Date.now()) {
    ctx.save(); ctx.font = "700 26px system-ui"; ctx.textAlign = "center"; ctx.fillStyle = "#23283a";
    ctx.fillText(content.moods[p.mood.id], p.x - 22, top); ctx.restore();
  }
  if (p.bubble && p.bubble.until > Date.now()) drawBubble(p.x, top, p.bubble.text);
}

function drawFaceCloseUp(now) {
  // While a face-to-face dialogue is open, the character it is with stands large at the lower left, so the host's
  // dialogue box (drawn over the frame) reads as that character speaking; the nameplate names them. Drawn in the
  // frame's own space, so the figure is whole whatever part of the room is in view.
  const talking = room.talking;
  if (!talking || talking.mode !== "face") { ui.plate.hidden = true; delete canvas.dataset.closeUp; return; }
  const person = personOf(talking.who);
  ctx.save();
  ctx.fillStyle = "rgba(10, 12, 20, 0.35)"; ctx.fillRect(0, 0, view.w, view.h);
  // A figure is 30 × 39 units, feet at the point it is drawn from: as large as fits left of the dialogue box and in
  // 60% of the frame's height, its feet just above the frame's bottom.
  const scale = Math.min((view.h * 0.6) / 39, (view.w * FACE_DOCK.left * 0.86) / 30);
  const fx = (view.w * FACE_DOCK.left) / 2, fy = view.h - Math.max(6, view.h * 0.02);
  canvas.dataset.closeUp = `${(fx - 15 * scale).toFixed(1)} ${(fy - 39 * scale).toFixed(1)} ${(fx + 15 * scale).toFixed(1)} ${fy.toFixed(1)}`;
  ctx.translate(fx, fy); ctx.scale(scale, scale); ctx.translate(-fx, -fy);
  drawFigure(ctx, { x: fx - 44, y: fy - 53 }, { seed: person.id, coat: person.coat, pose: "idle", dim: false }, room.visible ? now : 0);
  ctx.restore();
  ui.plate.textContent = person.name;
  ui.plate.hidden = false;
  // The nameplate just above the large figure's head, centred on it.
  const pw = ui.plate.offsetWidth, ph = ui.plate.offsetHeight;
  ui.plate.style.left = `${Math.min(Math.max(8, fx - pw / 2), view.w - pw - 8)}px`;
  ui.plate.style.top = `${Math.max(8, fy - 39 * scale - ph - 8)}px`;
}

function draw(now) {
  step(now);
  fitView();
  tags.length = 0;
  updateTextScale();
  const { s, ox, oy, w, h, dpr } = view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (background && !view.covers) {
    // Around a room that cannot cover the frame: the same picture, covering, blurred and dimmed.
    // Drawn a little past the frame's edges, on a solid base, so the blur leaves no see-through rim.
    const k = Math.max((w + 60) / W, (h + 60) / H);
    ctx.fillStyle = "#1b1e26"; ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.filter = "blur(14px)";
    ctx.drawImage(background, (w - W * k) / 2, (h - H * k) / 2, W * k, H * k);
    ctx.restore();
    ctx.fillStyle = "rgba(16, 20, 28, 0.5)"; ctx.fillRect(0, 0, w, h);
  }
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
  if (background) ctx.drawImage(background, 0, 0, W, H);
  else { ctx.fillStyle = "#2b313b"; ctx.fillRect(0, 0, W, H); }
  const order = [...people.keys()].sort((a, b) => people.get(a).y - people.get(b).y);
  for (const id of order) drawPerson(id, now);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  canvas.dataset.tags = tags.map((t) => t.map((v) => v.toFixed(1)).join(" ")).join(";");
  drawFaceCloseUp(now);
  checkErrands();
  requestAnimationFrame(draw);
}

// ── Picking a character and the menu ──

function toRoom(event) {
  const r = canvas.getBoundingClientRect();
  return { x: (event.clientX - r.left - view.ox) / view.s, y: (event.clientY - r.top - view.oy) / view.s };
}
function personAt(x, y) {
  let best = null, bestD = Infinity;
  for (const [id, p] of people) {
    if (p.away) continue;
    const cx = p.x, cy = p.y - 26 * FIGURE_SCALE;
    if (Math.abs(x - cx) > 30 * FIGURE_SCALE || y < p.y - 56 * FIGURE_SCALE || y > p.y + 40) continue;
    const d = Math.hypot(x - cx, y - cy);
    if (d < bestD) { bestD = d; best = id; }
  }
  return best;
}

function closeMenu() { ui.menu.hidden = true; ui.gifts.hidden = true; ui.menu.dataset.who = ""; }

function openMenu(id, at) {
  closeMenu();
  const person = personOf(id), agent = agentFor(id);
  ui.menu.replaceChildren();
  const head = document.createElement("strong");
  head.textContent = agent ? `${person.name} (${memberOf(agent).name})` : `${person.name} (NPC)`;
  ui.menu.append(head);
  const add = (text, control, run, disabled = false, tellsAgent = false) => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.control = control; b.dataset.label = text;
    b.dataset.off = disabled ? "1" : "";
    if (tellsAgent) b.dataset.gesture = "1";
    b.addEventListener("click", (e) => { e.stopPropagation(); if (!b.disabled) run(); });
    ui.menu.append(b);
    showGestureButton(b);
  };
  add("Talk", "talk", () => openTalk(id, "face"), !agent);
  add("Message", "phone", () => openTalk(id, "phone"), !agent);
  add("Pat", "pat", () => gesture(id, "pat"), false, Boolean(agent));
  add("Gift", "gift", () => openGifts(id), false, Boolean(agent));
  if (room.reports[id]) add("Hear the errand report", "report", () => hearReport(id), !agent, Boolean(agent));
  add("Close", "close-menu", closeMenu);
  ui.menu.dataset.who = id;
  const r = canvas.getBoundingClientRect(), sr = ui.stage.getBoundingClientRect();
  const left = view.ox + at.x * view.s + (r.left - sr.left), top = view.oy + at.y * view.s + (r.top - sr.top);
  showPopover(ui.menu, left + 12, top - 60);
}

function showPopover(panel, left, top) {
  panel.hidden = false;
  panel.style.left = "4px";
  panel.style.top = "4px";
  const { width, height } = ui.stage.getBoundingClientRect();
  panel.style.left = `${Math.max(4, Math.min(left, width - panel.offsetWidth - 4))}px`;
  panel.style.top = `${Math.max(4, Math.min(top, height - panel.offsetHeight - 4))}px`;
}

function openGifts(id) {
  ui.gifts.replaceChildren();
  const head = document.createElement("strong");
  head.textContent = `Give to ${personOf(id).name}`;
  ui.gifts.append(head);
  for (const [item, gift] of Object.entries(content.gifts)) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.control = `gift-${item}`; b.dataset.label = gift.name; b.dataset.off = "";
    if (agentFor(id)) b.dataset.gesture = "1";
    b.addEventListener("click", (e) => { e.stopPropagation(); if (!b.disabled) gesture(id, "gift", item); });
    ui.gifts.append(b);
    showGestureButton(b);
  }
  const { offsetLeft, offsetTop } = ui.menu;
  ui.menu.hidden = true;
  showPopover(ui.gifts, offsetLeft, offsetTop);
}

// ── Talking: the host's docked dialogue (face) or phone; the scene marks who is talked to ──

const FACE_DOCK = { mode: "face", left: 0.3, top: 0.62, width: 0.66, height: 0.34 };
const phoneDock = (person) => ({ mode: "phone", left: 0.6, top: 0.04, width: 0.37, height: 0.9, speaker: person.name, canWrite: true });

function openTalk(id, mode) {
  closeMenu();
  const agent = agentFor(id);
  if (!agent) { toast("No agent plays this character now: only Pat and Gift work"); return false; }
  const person = personOf(id);
  const req = `t${++reqSerial}`;
  openRequests.set(req, { who: id, mode });
  // The talked-to character is set before the host opens the box, so an agent reading the scene state at once sees it.
  room.talking = { who: id, mode, agent, pending: true };
  reportState();
  send("talk.open", { id: agent, req, dock: mode === "face" ? FACE_DOCK : phoneDock(person) });
  return true;
}

const TALK_REFUSED = {
  busy: "A conversation is already open. Close it first", gesture: "Click once more", rate: "Too fast. Wait a moment",
  unknown: "That agent is not in the room", dock: "The dialogue box position was refused", unavailable: "The conversation cannot open now",
};

function onTalkResult(m) {
  const asked = openRequests.get(m.req);
  openRequests.delete(m.req);
  if (!asked) return;
  if (m.ok) {
    if (room.talking && room.talking.who === asked.who) room.talking.pending = false;
    return;
  }
  if (m.reason === "open") return;   // already open with this agent in this mode
  if (room.talking && room.talking.who === asked.who && room.talking.pending) room.talking = null;
  reportState();
  toast(TALK_REFUSED[m.reason] || "The conversation did not open");
}

function onDialogue(m) {
  if (m.phase !== "closed") return;
  if (room.talking && room.talking.agent === m.id) { room.talking = null; reportState(); }
}

// ── Pat and gift: the written line first (works for anyone), then the agent playing the character is told ──

// The host lets one interaction through per user activation, and the browser keeps an activation alive for about
// 5 s after the last click or key. A second pat or gift inside that window would reach the agent's room as nothing at
// all, so the buttons that tell an agent wait it out and say so. A click in the room during the wait extends it, as
// it extends the activation.
const GESTURE_COOLDOWN_MS = 5500;
const GESTURE_WAIT = " (answering…)";
let gestureUntil = 0, gestureTimer = null;
const coolingDown = () => Date.now() < gestureUntil;

function showGestureButton(b) {
  const wait = b.dataset.gesture === "1" && coolingDown();
  b.textContent = wait ? b.dataset.label + GESTURE_WAIT : b.dataset.label;
  b.disabled = b.dataset.off === "1" || wait;
}
function showGestureButtons() {
  for (const b of document.querySelectorAll("#menu button, #gifts button")) showGestureButton(b);
}
function startCooldown() {
  gestureUntil = Date.now() + GESTURE_COOLDOWN_MS;
  clearTimeout(gestureTimer);
  gestureTimer = setTimeout(showGestureButtons, GESTURE_COOLDOWN_MS + 20);
  showGestureButtons();
}
const extendCooldown = () => { if (coolingDown()) startCooldown(); };
document.addEventListener("pointerdown", extendCooldown, true);
document.addEventListener("keydown", extendCooldown, true);

function gesture(id, kind, item) {
  closeMenu();
  const person = personOf(id), p = people.get(id);
  const line = writtenLine(person, kind, item, Math.floor(Math.random() * 8));
  p.bubble = { text: line, until: Date.now() + 5000 };
  const what = kind === "pat" ? "Pat" : `Gift (${content.gifts[item].name})`;
  room.lastGesture = `${what}: ${person.name} (${person.id}), who said the written line "${line}"`;
  reportState();
  const agent = agentFor(id);
  if (!agent) return;
  startCooldown();
  send("interact", { agent, id: kind });
  // The same click opens the face box with this character, so the agent's follow-up line shows there.
  if (!room.talking) openTalk(id, "face");
}

function hearReport(id) {
  closeMenu();
  const agent = agentFor(id);
  if (!agent) return;
  const person = personOf(id), report = room.reports[id];
  room.lastGesture = `Report: ${person.name} (${person.id}) is back from ${content.places[report.place]} (${report.task})`;
  reportState();
  startCooldown();
  send("interact", { agent, id: "report" });
  if (!room.talking) openTalk(id, "face");
  delete room.reports[id];
  queueSave();
}

// ── Scene actions from agents ──

function doEffect(effect, agent) {
  const p = people.get(effect.who);
  if (effect.kind === "errand") {
    room.errands[effect.who] = { agent, place: effect.place, task: effect.task, until: Date.now() + effect.seconds * 1000 };
    delete room.reports[effect.who];
    p.bubble = { text: `Off to ${content.places[effect.place]}!`, until: Date.now() + 3000 };
    walkTo(effect.who, content.room.door.x, content.room.door.y, () => { p.away = true; });
  } else if (effect.kind === "return") {
    returnFromErrand(effect.who, false);
  } else if (effect.kind === "emote") {
    p.mood = { id: effect.mood, until: Date.now() + 6000 };
  } else if (effect.kind === "move") {
    p.spot = effect.spot;
    walkTo(effect.who, spotOf(effect.spot).x, spotOf(effect.spot).y);
  }
  queueSave();
  reportState();
}

function returnFromErrand(id, finished) {
  const errand = room.errands[id];
  if (!errand) return;
  delete room.errands[id];
  if (finished) room.reports[id] = { agent: errand.agent, place: errand.place, task: errand.task };
  const p = people.get(id);
  p.away = false; p.x = content.room.door.x; p.y = content.room.door.y;
  const home = spotOf(p.spot || p.person.home);
  walkTo(id, home.x, home.y);
  if (finished) p.bubble = { text: "I'm back! I have something to report.", until: Date.now() + 4000 };
  queueSave();
  reportState();
}

function checkErrands() {
  const now = Date.now();
  for (const [id, e] of Object.entries(room.errands)) {
    if (e.until > now) continue;
    returnFromErrand(id, true);
    if (memberOf(e.agent)) send("activity.done", { agent: e.agent });
  }
}

function onSceneAction(m) {
  const result = checkAction(content, room.cast, m.id, m.action, m.arg, room);
  if (result.ok) doEffect(result.effect, m.id);
  if (typeof m.request === "string") send("scene.action.result", { request: m.request, ok: result.ok });
}

function onActivityEnd(m) {
  if (m.action !== "errand") return;
  const id = Object.keys(room.errands).find((who) => room.errands[who].agent === m.agent);
  if (!id) return;
  returnFromErrand(id, m.reason === "done" || m.reason === "timeout");
}

// ── Casting panel: which agent plays which character; "NPC" unbinds ──

function openCasting(first) {
  closeMenu();
  ui.castRows.replaceChildren();
  for (const person of content.characters) {
    const row = document.createElement("label");
    row.className = "cast-row";
    const name = document.createElement("span");
    name.textContent = person.name;
    const select = document.createElement("select");
    select.dataset.character = person.id;
    const npc = new Option("NPC (no agent)", "");
    select.append(npc, ...room.members.map((m) => new Option(m.name, m.id)));
    select.value = room.cast[person.id] && memberOf(room.cast[person.id]) ? room.cast[person.id] : "";
    row.append(name, select);
    ui.castRows.append(row);
  }
  ui.castClose.hidden = first;
  ui.cast.hidden = false;
}

function saveCasting() {
  for (const select of ui.castRows.querySelectorAll("select")) room.cast[select.dataset.character] = select.value || null;
  if (room.talking && room.cast[room.talking.who] !== room.talking.agent) room.talking = null;
  ui.cast.hidden = true;
  flushSave();
  reportState();
}

// ── Start ──

function start(init) {
  room.members = Array.isArray(init.members) ? init.members : [];
  room.saveEnabled = Array.isArray(init.caps) && init.caps.includes("save");
  const saved = readSave(content, init.save);
  room.errands = saved.errands; room.reports = saved.reports;
  const plan = planCasting(content, room.members, saved.cast);
  room.cast = plan.cast;
  for (const person of content.characters) {
    people.set(person.id, { person, x: 0, y: 0, to: null, away: Boolean(room.errands[person.id]), spot: person.home });
    placeAt(person.id, person.home);
  }
  room.ready = true;
  ui.status.textContent = room.saveEnabled ? "" : "(saving is off for this scene)";
  reportState();
  if (plan.needsPrompt) openCasting(true);
}

function loadBackground() {
  const img = new Image();
  img.onload = () => { background = img; };
  img.src = document.getElementById("background").textContent.trim();
}

fitView();
canvas.addEventListener("click", (event) => {
  if (!room.ready) return;
  const at = toRoom(event);
  const id = personAt(at.x, at.y);
  if (id) openMenu(id, at); else closeMenu();
});
ui.castOpen.addEventListener("click", () => openCasting(false));
ui.castSave.addEventListener("click", saveCasting);
ui.castClose.addEventListener("click", () => { ui.cast.hidden = true; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

if (scene) {
  scene.on("init", start);
  scene.on("members", (m) => { if (Array.isArray(m.members)) { room.members = m.members; reportState(); } });
  scene.on("state", (m) => { const member = memberOf(m.id); if (member && typeof m.state === "string") member.state = m.state; });
  scene.on("env", (m) => { room.visible = m.visible !== false; });
  scene.on("talk.result", onTalkResult);
  scene.on("dialogue", onDialogue);
  scene.on("scene.action", onSceneAction);
  scene.on("scene.actions.query", (m) => send("scene.actions.state", { request: m.request, data: sceneState(content, room.members, room, Date.now()) }));
  scene.on("scene.action.cancel", (m) => onActivityEnd({ agent: m.id, action: "errand", reason: "cancel" }));
  scene.on("activity.end", onActivityEnd);
  scene.on("saved", (m) => {
    saving = false;
    ui.status.textContent = m.ok ? "Saved" : "Save failed";
    if (saveAgain) { saveAgain = false; flushSave(); }
  });
}
loadBackground();
requestAnimationFrame(draw);
