// M-5370: what a Hub room says must still be true. Pure. A file of its own: a tab kept open over an upgrade has the older
// hub-room-working.js and hub-room-agent-strings.js in memory, and new names in those would stop the page (M-4548).
import { register, t } from "/assets/app-i18n.js";
import { unitText } from "/assets/clock-text.js";
import { HANDOFF_GRACE_MS } from "./hub-room-working.js";

register("hubRoomCurrent", {
  en: { sinceAsked: "Time since the question was asked", noAnswerOne: "{0} hasn't answered for {1}", noAnswerMany: "{0} agents haven't answered for {1}",
    rateOver: "{0} was posting too often, so this mention was not delivered.", quoted: "“{0}”" },
  "zh-TW": { sinceAsked: "提問後經過的時間", noAnswerOne: "{0} 已經 {1} 沒有回答", noAnswerMany: "{0} 個 Agent 已經 {1} 沒有回答",
    rateOver: "{0} 當時發言太頻繁，這個 @ 沒有送出。", quoted: "「{0}」" },
});

/** M-5370: when a "posting too often" line is over — the minute it names; null for any other line. */
export function rateStopEnds(system) {
  return system?.kind === "agent-mention-stopped" && system.reason === "rate" && Number.isSafeInteger(system.retryAt) && system.retryAt >= 0
    ? Math.ceil(system.retryAt / 60_000) * 60_000 : null;
}
/**
 * M-5370: such a line once its minute has passed: only what stays true, that the @ was never delivered. It stays, or the
 * message would read as a question still waiting for its answer. null: not one, or not over yet.
 */
export function rateStopOver(system, now = Date.now()) {
  const ends = rateStopEnds(system);
  return ends !== null && ends <= now ? t("hubRoomCurrent.rateOver", String(system.name || "")) : null;
}

/**
 * M-5370: of the agents with an answer still to come in a group room, those really at it, by the state their Fleet reports
 * (as a 1:1 room's line does): a paused or offline one is not, nor one idle for longer than HANDOFF_GRACE_MS after its
 * question came. The assistant, and an agent the room's members do not show, stay.
 */
export function activeWorkers(workers, members, now = Date.now()) {
  const byId = new Map((Array.isArray(members) ? members : []).filter((m) => m && m.kind === "agent").map((m) => [m.id, m.presence]));
  return (Array.isArray(workers) ? workers : []).filter((w) => {
    const presence = w && w.kind === "agent" ? byId.get(w.id) : undefined;
    if (presence === "paused" || presence === "offline" || presence === "later") return false;
    return !(presence === "idle" && typeof w.at === "number" && now - w.at > HANDOFF_GRACE_MS);
  });
}

/** The question waits for the agent's owner, not for the agent: the room says so at the question itself. */
const HELD = ["sharing-owner-decision", "sharing-policy-wait"];
/** How long a question waits before the room offers to withdraw it by its bar (its menu always does). */
export const NO_ANSWER_MS = 30 * 60_000;
/**
 * The oldest question of a group room that has waited NO_ANSWER_MS, of the questions `among` (their ids). `pending`: the answers still to come; `questionOf(id)`:
 * the message that asked; `active`: the agents really at work (activeWorkers). → { question, at, ids, text, quote, full } | null;
 * `quote` is how the question begins, for the bar to say which one it means (`full`: more of it, for its title).
 * Not an agent whose owner still decides (HELD), nor a question that only waits for an agent to come back (waitingLine says
 * that, hub-room-waiting.js), and nothing while an agent works on a newer question: the bar then says who.
 */
export function unansweredQuestion(pending, among, questionOf, active = [], now = Date.now()) {
  if (active.some((w) => typeof w.at === "number" && now - w.at < NO_ANSWER_MS)) return null;
  const names = new Map();
  for (const m of Array.isArray(pending) ? pending : []) {
    if (!m || m.stage !== "working" || HELD.includes(m.reasonCode) || m.author?.kind !== "agent" || !among.includes(m.answerTo)) continue;
    names.set(m.answerTo, [...(names.get(m.answerTo) || []), { id: m.author.id, name: String(m.author.name || "") }]);
  }
  let oldest = null;
  for (const [question, who] of names) {
    const at = questionOf(question)?.at;
    if (typeof at === "number" && now - at >= NO_ANSWER_MS && (!oldest || at < oldest.at)) oldest = { question, who, at };
  }
  if (!oldest) return null;
  const minutes = Math.floor((now - oldest.at) / 60_000), waited = minutes < 60 ? unitText(minutes, "min") : unitText(Math.floor(minutes / 60), "h");
  let words = String(questionOf(oldest.question)?.text || "").replace(/\s+/g, " ").trim();
  for (const { name } of oldest.who) if (name && words.startsWith(`@${name} `)) words = words.slice(name.length + 2);
  const chars = [...words], cut = (n) => (chars.length > n ? `${chars.slice(0, n).join("").trimEnd()}…` : words);
  return { question: oldest.question, at: oldest.at, ids: oldest.who.map((x) => x.id), quote: words ? t("hubRoomCurrent.quoted", cut(24)) : "", full: cut(300), text: oldest.who.length === 1 ? t("hubRoomCurrent.noAnswerOne", oldest.who[0].name, waited) : t("hubRoomCurrent.noAnswerMany", oldest.who.length, waited) };
}

/** The agents whose Fleet says, now, that they are working: `ids` of the question's agents → workers for workingLine(). */
export function reportedWorking(ids, members) {
  return (Array.isArray(members) ? members : []).filter((m) => m && m.kind === "agent" && m.presence === "working" && ids.includes(m.id)).map((m) => ({ kind: "agent", name: String(m.name || ""), presence: "working" }));
}
