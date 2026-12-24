// M-5466: why a question in a group room has no answer yet, for everyone in it. Pure. A file of its own: a tab kept open over
// an upgrade has the older hub-room-current.js in memory, and new names in it would stop the page (M-4548).
import { register, t } from "/assets/app-i18n.js";
import { hroom } from "./hub-room-strings.js";
import { HANDOFF_GRACE_MS } from "./hub-room-working.js";

register("hubRoomWaiting", {
  en: { offline: "{0} is offline. It gets the question when it's back.", paused: "{0} is paused. It gets the question when it resumes.",
    restingMany: "{0} agents can't answer right now. They get the question when they're back.",
    offlineNow: "{0} is offline", pausedNow: "{0} is paused", restingNowMany: "{0} agents can't answer right now",
    unstarted: "Sent to {0}. No sign yet that it has started.", unstartedMany: "Sent to {0} agents. No sign yet that they have started.",
    busyMany: "Waiting: {0} agents are busy with other work",
    lateOffline: "{0}. It is offline.", latePaused: "{0}. It is paused.", ended: "{0} didn't answer. You can ask again.",
    cannot: "{0} can't take questions from the Hub. Its owner can check it.", cannotOwner: "{0} can't take questions from the Hub. Its owner, {1}, can check it.",
    cannotMine: "{0} can't take questions from the Hub. You can check it." },
  "zh-TW": { offline: "{0} 離線中，上線後會收到問題。", paused: "{0} 已暫停，恢復後會收到問題。",
    restingMany: "{0} 個 Agent 暫時無法回答，恢復後會收到問題。",
    offlineNow: "{0} 離線中", pausedNow: "{0} 已暫停", restingNowMany: "{0} 個 Agent 暫時無法回答",
    unstarted: "已送給 {0}，還沒有開始處理的跡象。", unstartedMany: "已送給 {0} 個 Agent，還沒有開始處理的跡象。",
    busyMany: "等待中：{0} 個 Agent 正在處理其他工作",
    lateOffline: "{0}，目前離線中。", latePaused: "{0}，目前暫停中。", ended: "{0} 沒有回答，可以再問一次。",
    cannot: "{0} 無法接收 Hub 的問題，可以請擁有者檢查。", cannotOwner: "{0} 無法接收 Hub 的問題，可以請擁有者 {1} 檢查。",
    cannotMine: "{0} 無法接收 Hub 的問題，你可以檢查一下。" },
});

/** "paused" | "offline" for an agent that can't answer now, else null. Why it is paused is its owner's to know, not the room's. */
const resting = (m) => (m?.presence === "paused" ? "paused" : m?.presence === "offline" || m?.presence === "later" ? "offline" : null);
const agentsById = (members) => new Map((Array.isArray(members) ? members : []).filter((m) => m && m.kind === "agent").map((m) => [m.id, m]));

/**
 * The line for the answers still to come (`pending`) when no agent is at work: who is offline or paused; else who is busy
 * with other work; else who was sent the question a while ago (HANDOFF_GRACE_MS) and shows no sign of starting. null: nothing to say.
 * An agent offline or paused before it got the question (still queued) gets it later; one that stopped after may have it.
 * "Sent" is said only of a question that was: one the Hub could not send is back in its queue.
 */
export function waitingLine(pending, members, now = Date.now()) {
  const byId = agentsById(members), found = { resting: new Map(), busy: new Map(), unstarted: new Map() };
  for (const m of Array.isArray(pending) ? pending : []) {
    // One with a reason code waits for its owner's decision: not the agent's doing.
    if (!m || m.reasonCode || m.author?.kind !== "agent" || !byId.has(m.author.id)) continue;
    const agent = byId.get(m.author.id), state = resting(agent), queued = m.stage === "queued", name = String(m.author.name || "");
    if (state) { const had = found.resting.get(agent.id); found.resting.set(agent.id, { name, state, queued: queued && had?.queued !== false }); }
    else if (queued && agent.presence === "working") found.busy.set(agent.id, name);
    else if (m.stage === "working" && agent.presence === "idle" && typeof m.at === "number" && now - m.at > HANDOFF_GRACE_MS) found.unstarted.set(agent.id, name);
  }
  const rest = [...found.resting.values()];
  if (rest.length > 1) return t(`hubRoomWaiting.${rest.every((r) => r.queued) ? "restingMany" : "restingNowMany"}`, rest.length);
  if (rest.length) return t(`hubRoomWaiting.${rest[0].state}${rest[0].queued ? "" : "Now"}`, rest[0].name);
  if (found.busy.size) return found.busy.size > 1 ? t("hubRoomWaiting.busyMany", found.busy.size) : hroom("waitBusy", [...found.busy.values()][0]);
  if (found.unstarted.size) return found.unstarted.size > 1 ? t("hubRoomWaiting.unstartedMany", found.unstarted.size) : t("hubRoomWaiting.unstarted", [...found.unstarted.values()][0]);
  return null;
}

/** "Notes hasn't answered for 2 h", with why when the one agent asked is offline or paused now. */
export function lateText(late, members) {
  const state = late.ids.length === 1 ? resting(agentsById(members).get(late.ids[0])) : null;
  return state ? t(state === "paused" ? "hubRoomWaiting.latePaused" : "hubRoomWaiting.lateOffline", late.text) : late.text;
}

/**
 * An agent's question that ended with no answer and no reason of its own: its time ran out, or its Fleet said none is coming.
 * One that ended because its agent can take no Hub question (S-678) says so, and who can look at it: `mine` when that is the reader.
 * null for any other end, and when the agent can't be asked again (`ask.blocked`: it left, or is no longer shared).
 */
export function endedText(answer, ask, mine = false) {
  const name = String(answer?.author?.name || ""), owner = String(answer?.author?.owner?.name || "");
  if (answer?.stage === "not-answered" && answer.reasonCode === "cannot-answer" && name) return mine ? t("hubRoomWaiting.cannotMine", name) : owner ? t("hubRoomWaiting.cannotOwner", name, owner) : t("hubRoomWaiting.cannot", name);
  return answer?.author?.kind === "agent" && answer.stage === "not-answered" && !answer.reasonCode && !ask?.blocked && answer.author.name
    ? t("hubRoomWaiting.ended", String(answer.author.name)) : null;
}
