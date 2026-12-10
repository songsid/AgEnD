// Pure rules of the room: casting (which agent plays which character), the scene declaration (manifest), checking an
// agent's scene action, and the scene state an agent reads. No DOM here, so node tests can import this file.

export const SAVE_VERSION = 1;
export const ERRAND_SECONDS = Object.freeze({ min: 5, max: 300 });
export const TASK_LIMIT = 100;
/** How every character talks, face to face and on the phone alike: short, like a person chatting. */
export const TALK_RULE = "Talk like a person chatting, face to face or by phone: one or two short sentences at a time. To say more, send several messages or wait for a reply.";
/** Where an agent finds who was patted, what was given and where an errand went: said once, beside TALK_RULE. */
export const STATE_HINT = "Who was patted or given what, and where an errand went, are in the current state. If you cannot read it, react in character; never mention the system.";

const hasOwn = (o, k) => o !== null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** A save read back from the host, made safe: unknown characters and malformed entries are dropped. */
export function readSave(content, raw) {
  const ids = new Set(content.characters.map((c) => c.id));
  const out = { version: SAVE_VERSION, cast: {}, errands: {}, reports: {} };
  if (!isPlain(raw) || raw.version !== SAVE_VERSION) return out;
  if (isPlain(raw.cast)) {
    for (const [id, agent] of Object.entries(raw.cast)) {
      if (ids.has(id) && (agent === null || (typeof agent === "string" && agent.length > 0 && agent.length <= 64))) out.cast[id] = agent;
    }
  }
  for (const key of ["errands", "reports"]) {
    if (!isPlain(raw[key])) continue;
    for (const [id, entry] of Object.entries(raw[key])) {
      if (!ids.has(id) || !isPlain(entry) || !hasOwn(content.places, entry.place) || typeof entry.task !== "string") continue;
      const clean = { place: entry.place, task: entry.task.slice(0, TASK_LIMIT), agent: typeof entry.agent === "string" ? entry.agent : null };
      if (key === "errands") {
        if (!Number.isFinite(entry.until)) continue;
        clean.until = entry.until;
      }
      out[key][id] = clean;
    }
  }
  return out;
}

/**
 * The opening casting: the saved pairs stay; the panel is needed only when a character has no saved entry or its
 * saved agent is not in the room. A proposal for those fills the room's agents in turn.
 */
export function planCasting(content, members, saved) {
  const present = members.map((m) => m.id);
  const cast = {};
  const missing = [];
  let turn = 0;
  for (const person of content.characters) {
    if (hasOwn(saved, person.id)) {
      const agent = saved[person.id];
      if (agent === null || present.includes(agent)) { cast[person.id] = agent; continue; }
    }
    missing.push(person.id);
    cast[person.id] = present.length ? present[turn++ % present.length] : null;
  }
  return { cast, needsPrompt: missing.length > 0, missing };
}

/** The characters an agent plays, in the content's order. */
export function playedBy(content, cast, agent) {
  return content.characters.filter((c) => cast[c.id] === agent).map((c) => c.id);
}

const label = (person) => `${person.name} (${person.id})`;

/** The declaration uploaded with the scene. Labels: plain text up to 40 characters. */
export function buildManifest(content) {
  const who = { enum: content.characters.map((c) => c.id) };
  return {
    actions: [
      {
        id: "errand", label: "Send your character on a timed errand",
        parameters: { who, place: { enum: Object.keys(content.places) }, task: { text: TASK_LIMIT }, seconds: { int: [ERRAND_SECONDS.min, ERRAND_SECONDS.max] } },
        long: { parameter: "seconds" },
      },
      { id: "cancel_errand", label: "Call your character back from an errand", cancels: true },
      { id: "emote", label: "Show a mood above your character", parameters: { who, mood: { enum: Object.keys(content.moods) } } },
      { id: "move", label: "Walk your character to a spot", parameters: { who, spot: { enum: Object.keys(content.room.spots) } } },
    ],
    state: {
      talking_to: { text: 60 },
      talking_mode: { enum: ["none", "face", "phone"] },
      last_gesture: { text: 160 },
      cast: { array: { items: { text: 80 }, maxLength: 16 } },
      roles: { array: { items: { text: 160 }, maxLength: 16 } },
      errands: { array: { items: { text: 160 }, maxLength: 16 } },
    },
    interactions: [
      // The person reads these too (the host narrates "you did <label>"): the player's words only. Where the details
      // are is told to the agent once, in the roles (STATE_HINT).
      { id: "pat", label: "Pat on the head" },
      { id: "gift", label: "Give a gift" },
      { id: "report", label: "Ask for the errand report" },
    ],
    events: [],
  };
}

/** The owner settings the room needs (PUT /ui/scenes/<id>/settings). */
export const SCENE_SETTINGS = Object.freeze({
  actions: true,
  signals: true,
  saveBytes: 65536,
  stateBytes: 8192,
  // talkClose stays off: then the host's phone box keeps its own close button. talkAnchor is not used.
  features: {
    ...Object.fromEntries([
      "startupContext", "startupSave", "memberUpdates", "visibilityUpdates", "talkOpenId", "talkDock", "talkPhone",
      "dialoguePhases", "talkResult", "actionReceipt", "liveActionState", "actionCancel", "arrayParams", "durationParam",
    ].map((key) => [key, true])),
    talkAnchor: false,
    talkClose: false,
  },
});

/**
 * An agent's scene action, checked: the arguments have exactly the declared shape and the named character is one
 * this agent plays. Returns { ok, reason?, effect? } — the effect is what the room then does.
 */
export function checkAction(content, cast, agent, action, arg, room) {
  const person = (id) => content.characters.find((c) => c.id === id);
  const own = (id) => person(id) && cast[id] === agent;
  const keys = (names) => isPlain(arg) && Object.keys(arg).length === names.length && names.every((n) => hasOwn(arg, n));
  if (action === "errand") {
    if (!keys(["who", "place", "task", "seconds"])) return { ok: false, reason: "args" };
    const { who, place, task, seconds } = arg;
    if (!own(who)) return { ok: false, reason: "not_yours" };
    if (!hasOwn(content.places, place) || typeof task !== "string" || !task.trim() || task.length > TASK_LIMIT ||
        /[\u0000-\u001f\u007f]/u.test(task) || !Number.isInteger(seconds) || seconds < ERRAND_SECONDS.min || seconds > ERRAND_SECONDS.max) {
      return { ok: false, reason: "args" };
    }
    if (room.errands[who]) return { ok: false, reason: "busy" };
    return { ok: true, effect: { kind: "errand", who, place, task: task.trim(), seconds } };
  }
  if (action === "cancel_errand") {
    if (arg !== undefined) return { ok: false, reason: "args" };
    const who = Object.keys(room.errands).find((id) => room.errands[id].agent === agent);
    return who ? { ok: true, effect: { kind: "return", who } } : { ok: false, reason: "no_errand" };
  }
  if (action === "emote") {
    if (!keys(["who", "mood"])) return { ok: false, reason: "args" };
    if (!own(arg.who)) return { ok: false, reason: "not_yours" };
    if (!hasOwn(content.moods, arg.mood)) return { ok: false, reason: "args" };
    if (room.errands[arg.who]) return { ok: false, reason: "away" };
    return { ok: true, effect: { kind: "emote", who: arg.who, mood: arg.mood } };
  }
  if (action === "move") {
    if (!keys(["who", "spot"])) return { ok: false, reason: "args" };
    if (!own(arg.who)) return { ok: false, reason: "not_yours" };
    if (!hasOwn(content.room.spots, arg.spot)) return { ok: false, reason: "args" };
    if (room.errands[arg.who]) return { ok: false, reason: "away" };
    return { ok: true, effect: { kind: "move", who: arg.who, spot: arg.spot } };
  }
  return { ok: false, reason: "unknown_action" };
}

/** The scene state every agent in the room reads (scene_actions): who is talked to, who plays whom, errands. */
export function sceneState(content, members, room, now) {
  const nameOf = (agent) => members.find((m) => m.id === agent)?.name ?? agent;
  const byId = Object.fromEntries(content.characters.map((c) => [c.id, c]));
  const talking = room.talking && byId[room.talking.who];
  return {
    talking_to: talking ? label(talking) : "",
    talking_mode: talking ? room.talking.mode : "none",
    last_gesture: room.lastGesture ? room.lastGesture.slice(0, 160) : "",
    cast: content.characters.map((c) => `${label(c)} → ${room.cast[c.id] ? nameOf(room.cast[c.id]) : "NPC (no agent)"}`.slice(0, 80)),
    // The rules for every character sit once, ahead of the characters, not in each of them.
    roles: [TALK_RULE, STATE_HINT, ...content.characters.map((c) => `${label(c)}: ${c.role}`.slice(0, 160))].slice(0, 16),
    errands: [
      ...Object.entries(room.errands).map(([id, e]) =>
        `${label(byId[id])} is at ${content.places[e.place]}: ${e.task}, ${Math.max(0, Math.ceil((e.until - now) / 1000))} s left`.slice(0, 160)),
      ...Object.entries(room.reports).map(([id, e]) =>
        `${label(byId[id])} is back from ${content.places[e.place]}: ${e.task}; waiting for your report`.slice(0, 160)),
    ].slice(0, 16),
  };
}

/** The written line for a pat or a gift (shown at once, before any agent answers). */
export function writtenLine(person, kind, item, pick = 0) {
  if (kind === "pat") return person.pat[pick % person.pat.length];
  return person.gift[item] ?? "Thank you for the gift.";
}
