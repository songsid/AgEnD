// Game scene runtime: pack openings.
const packOpenings = () => content.pack?.openings ?? null;
const openingEntry = (hidden) => Object.entries(packOpenings() ?? {}).find(([, opening]) => Boolean(opening.hidden) === hidden)?.[0] ?? null;
const publicOpening = () => openingEntry(false);
const hiddenOpening = () => openingEntry(true);
let startKeyOpen = false;
function currentOpening() {
  const openings = packOpenings();
  if (!openings) return null;
  const chosen = progress.data?.opening;
  return typeof chosen === "string" && Object.hasOwn(openings, chosen) ? chosen : publicOpening();
}
function openingLocked() {
  const opening = packOpenings()?.[currentOpening()];
  return Boolean(opening && (opening.locked || opening.switches || opening.hidden && !startKeyOpen));
}
const openingSwitchNames = ["agent", "pat", "outfit"];
const currentSwitches = () => packOpenings()?.[currentOpening()]?.switches ?? null;
function openingSwitchOn(name) {
  const chosen = progress.data?.openingSwitches?.[name];
  return typeof chosen === "boolean" ? chosen : Boolean(currentSwitches()?.[name]);
}
function openingAllows(feature, id = null) {
  const opening = packOpenings()?.[currentOpening()];
  if (!opening) return true;
  if (opening.locked || opening.hidden && !startKeyOpen) return false;
  if (id && opening.lockedCharacters?.includes(id)) return false;
  if (!opening.switches || feature === "affection") return true;
  return openingSwitchOn(feature);
}
const openingHides = (id) => Boolean(packOpenings()?.[currentOpening()]?.hideCharacters?.includes(id));
const openingQuestionAffection = () => packOpenings()?.[currentOpening()]?.questionAffection ?? 0;
const openingPlayerName = () => packOpenings()?.[currentOpening()]?.playerName ?? null;
function agentAllowed(id) {
  const openings = packOpenings();
  if (!openings) return true;
  if (!openingAllows("agent", id)) return false;
  const now = currentOpening();
  return Object.entries(openings).every(([name, opening]) => !opening.keyAgents?.includes(id) || name === now);
}
function openingQuestions(person) {
  const now = currentOpening();
  return (person?.questions ?? []).filter((entry) => (!entry.openings || entry.openings.includes(now)) && (entry.minLevel === void 0 || progress.level(person.id) >= entry.minLevel));
}
const roomOpening = (room) => {
  const openings = packOpenings();
  return openings && typeof room?.opening === "string" && Object.hasOwn(openings, room.opening) ? room.opening : publicOpening();
};
const needsStartKey = (room) => Boolean(packOpenings()?.[roomOpening(room)]?.hidden) && !startKeyOpen;
const sha256Constants = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
const sha256Start = [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];
const sha256Words = new Uint32Array(64);
function sha256Block(state, block, offset) {
  const w = sha256Words;
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    w[i] = block[j] << 24 | block[j + 1] << 16 | block[j + 2] << 8 | block[j + 3];
  }
  for (let i = 16; i < 64; i++) {
    const a2 = w[i - 15], b2 = w[i - 2];
    const s0 = (a2 >>> 7 | a2 << 25) ^ (a2 >>> 18 | a2 << 14) ^ a2 >>> 3;
    const s1 = (b2 >>> 17 | b2 << 15) ^ (b2 >>> 19 | b2 << 13) ^ b2 >>> 10;
    w[i] = w[i - 16] + s0 + w[i - 7] + s1 | 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let i = 0; i < 64; i++) {
    const s1 = (e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7);
    const t1 = h + s1 + (e & f ^ ~e & g) + sha256Constants[i] + w[i] | 0;
    const s0 = (a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10);
    const t2 = s0 + (a & b ^ a & c ^ b & c) | 0;
    h = g;
    g = f;
    f = e;
    e = d + t1 | 0;
    d = c;
    c = b;
    b = a;
    a = t1 + t2 | 0;
  }
  state[0] = state[0] + a | 0;
  state[1] = state[1] + b | 0;
  state[2] = state[2] + c | 0;
  state[3] = state[3] + d | 0;
  state[4] = state[4] + e | 0;
  state[5] = state[5] + f | 0;
  state[6] = state[6] + g | 0;
  state[7] = state[7] + h | 0;
}
function sha256(bytes) {
  const length = bytes.length;
  const padded = new Uint8Array(length + 9 + 63 >> 6 << 6);
  padded.set(bytes);
  padded[length] = 128;
  const bits = length * 8;
  new DataView(padded.buffer).setUint32(padded.length - 4, bits >>> 0);
  new DataView(padded.buffer).setUint32(padded.length - 8, Math.floor(bits / 4294967296));
  const state = sha256Start.slice();
  for (let offset = 0; offset < padded.length; offset += 64) sha256Block(state, padded, offset);
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  state.forEach((value, i) => view.setUint32(i * 4, value >>> 0));
  return out;
}
function hmacSha256Prepared(key) {
  const block = key.length > 64 ? sha256(key) : key;
  const pads = [54, 92].map((pad) => {
    const bytes = new Uint8Array(64).fill(pad);
    block.forEach((value, i) => {
      bytes[i] ^= value;
    });
    const state = sha256Start.slice();
    sha256Block(state, bytes, 0);
    return state;
  });
  const buffer = new Uint8Array(128);
  const finish = (start, message) => {
    const state = start.slice();
    buffer.fill(0, 0, 64);
    buffer.set(message, 0);
    buffer[32] = 128;
    new DataView(buffer.buffer).setUint32(60, (64 + 32) * 8);
    sha256Block(state, buffer, 0);
    const out = new Uint8Array(32);
    const view = new DataView(out.buffer);
    state.forEach((value, i) => view.setUint32(i * 4, value >>> 0));
    return out;
  };
  return {
    short: (message) => finish(pads[1], finish(pads[0], message)),
    long(message) {
      const inner = sha256(concatBytes(padBytes(block, 54), message));
      return sha256(concatBytes(padBytes(block, 92), inner));
    }
  };
}
const padBytes = (key, pad) => {
  const bytes = new Uint8Array(64).fill(pad);
  key.forEach((value, i) => {
    bytes[i] ^= value;
  });
  return bytes;
};
const concatBytes = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};
const hexBytes = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
const bytesHex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
async function pbkdf2Sha256(password, salt, iterations) {
  const hmac = hmacSha256Prepared(password);
  let u = hmac.long(concatBytes(salt, Uint8Array.of(0, 0, 0, 1)));
  const out = u.slice();
  for (let round = 1; round < iterations; round++) {
    u = hmac.short(u);
    for (let i = 0; i < 32; i++) out[i] ^= u[i];
    if (round % 2e4 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return out;
}
let hiddenUnsealed = false;
async function checkStartKey(account, password) {
  const contentKey = await openStartKey(account, password);
  if (!contentKey) return false;
  if (hiddenUnsealed || !content.pack.sealed) return true;
  const part = await openSealedJson(contentKey, content.pack.sealed);
  if (!part) return false;
  restoreHiddenPart(part, contentKey);
  hiddenUnsealed = true;
  return true;
}
function restoreHiddenPart(part, contentKey) {
  const characters = { ...content.characters, ...part.characters };
  content.characters = Object.fromEntries((part.order ?? Object.keys(characters)).filter((id) => characters[id]).map((id) => [id, characters[id]]));
  if (content.characterDatabase?.people) Object.assign(content.characterDatabase.people, part.people);
  if (content.idleStage?.sprites) Object.assign(content.idleStage.sprites, part.sprites);
  if (typeof hideUnmetNames === "function") hideUnmetNames();
  for (const [id, reactions] of Object.entries(part.openingReactions)) {
    const person = content.characters[id];
    if (person) person.openingReactions = { ...person.openingReactions, ...reactions };
  }
  for (const [id, entries] of Object.entries(part.questions)) {
    const person = content.characters[id];
    if (!person) continue;
    person.questions ??= [];
    for (const { index, entry } of entries) person.questions.splice(index, 0, entry);
  }
  for (const id of Object.keys(part.characters)) world.addCharacter(content.characters[id], part.order);
  assets.addSealed(part.pictures ?? {}, part.avatars ?? {}, contentKey);
  scheduleRender();
}
function createStartKeyDialog({ trigger, decoy, dialog, onOpen }) {
  const form = dialog.querySelector("form");
  const account = dialog.querySelector("#start-key-account");
  const password = dialog.querySelector("#start-key-password");
  const status = dialog.querySelector("#start-key-status");
  const submit = dialog.querySelector("#start-key-submit");
  const closed = "此功能尚未開放";
  let then = null;
  let real = false;
  let checking = false;
  trigger.hidden = decoy.hidden = !hiddenOpening();
  const configured = Boolean(content.pack?.startKey);
  function open(next, asReal = true) {
    if (!hiddenOpening()) return;
    then = next;
    real = asReal;
    status.textContent = "";
    account.value = "";
    password.value = "";
    dialog.showModal();
    account.focus();
  }
  const close = () => {
    then = null;
    dialog.close();
  };
  dialog.querySelector("#start-key-close").addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!checking) close();
  });
  form.addEventListener("submit", (event) => event.preventDefault());
  for (const input of [account, password]) input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (input === account) password.focus();
    else check();
  });
  submit.addEventListener("click", check);
  async function check() {
    if (checking) return;
    checking = true;
    submit.disabled = true;
    status.textContent = "確認中…";
    const ok = real && configured ? await checkStartKey(account.value, password.value).catch(() => false) : await new Promise((done) => setTimeout(() => done(false), 400));
    checking = false;
    submit.disabled = false;
    password.value = "";
    if (!ok) {
      status.textContent = closed;
      password.focus();
      return;
    }
    startKeyOpen = true;
    const next = then;
    close();
    onOpen(next);
  }
  trigger.addEventListener("click", () => open(null, true));
  decoy.addEventListener("click", () => open(null, false));
  return { open };
}
const artUrls = /* @__PURE__ */ new Map();
function artUrl(name) {
  if (artUrls.has(name)) return artUrls.get(name);
  const bitmap = assets.get(name);
  if (!bitmap) return null;
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  const url = `url("${canvas.toDataURL("image/png")}")`;
  artUrls.set(name, url);
  return url;
}
const messengerArt = () => content.pack?.messenger?.art ?? null;
const messengerArtNames = () => Object.values(messengerArt() ?? {});
function styleMessenger(host, toggle, unread) {
  const art = messengerArt();
  if (!art) return;
  const layers = {
    "--crystal-surface": art.surface,
    "--crystal-frame": art.frame,
    "--crystal-in": art.incoming,
    "--crystal-out": art.outgoing,
    "--crystal-avatar": art.avatarFrame,
    "--crystal-seal": art.seal,
    "--crystal-star": art.appointment,
    "--crystal-bond": art.bondCard,
    "--crystal-bond-mark": art.bondMark
  };
  host.classList.add("has-crystal");
  for (const [property, name2] of Object.entries(layers)) {
    const url = name2 && artUrl(name2);
    if (url && host.style.getPropertyValue(property) !== url) host.style.setProperty(property, url);
  }
  const name = unread ? art.unread : art.idle;
  const bitmap = assets.get(name);
  toggle.classList.toggle("has-crystal", Boolean(bitmap));
  const icon = toggle.querySelector(".crystal-icon");
  if (!bitmap) {
    icon?.remove();
    return;
  }
  if (icon?.dataset.art === name) return;
  const next = photoCanvas(bitmap, "crystal-icon");
  next.dataset.art = name;
  next.setAttribute("aria-hidden", "true");
  if (icon) icon.replaceWith(next);
  else toggle.prepend(next);
}
const keyCharacters = () => [...new Set(Object.values(packOpenings() ?? {}).flatMap((opening) => opening.keyAgents ?? []))];
const keyAgentRecord = () => isRecord(save.current.keyAgentRecord) ? save.current.keyAgentRecord : {};
const castRooms = () => [save.current.roomB, ...save.slots().manual.map((slot) => slot?.room)].filter(isRecord);
const validAgentId = (agent) => typeof agent === "string" && agent.length > 0 && agent.length <= 128;
function castKeyAgents(person) {
  return castRooms().map((room) => room.agentCasting?.assignments?.[person]).filter(validAgentId);
}
function rememberKeyAgents() {
  if (!packOpenings()) return;
  const record = keyAgentRecord();
  const next = {};
  let changed = false;
  for (const person of keyCharacters()) {
    const known = Array.isArray(record[person]) ? record[person].filter(validAgentId) : [];
    for (const agent of castKeyAgents(person)) if (!known.includes(agent)) {
      known.push(agent);
      changed = true;
    }
    next[person] = known.slice(-32);
  }
  if (changed) save.keep("keyAgentRecord", { ...record, ...next });
}
function reservedAgentMatch(member) {
  const configured = content.pack?.reservedAgents ?? {};
  const record = keyAgentRecord();
  return keyCharacters().some((person) => (configured[person] ?? []).some((agent) => agent === member.id || agent === member.name) || Array.isArray(record[person]) && record[person].includes(member.id) || castKeyAgents(person).includes(member.id));
}
const closedStart = (opening) => Boolean(opening && (opening.locked || opening.switches));
const blockingMembers = (publicStart = false) => packOpenings() && (publicStart ? closedStart(packOpenings()[publicOpening()]) : openingLocked()) ? world.roster().filter(reservedAgentMatch) : [];
