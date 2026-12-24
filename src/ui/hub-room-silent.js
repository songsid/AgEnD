// S-679: an agent that left the last questions in a group room without an answer. Pure. A file of its own: a tab kept open over
// an upgrade has the older room modules in memory, and new names in those would stop the page (M-4548).
import { register, t } from "/assets/app-i18n.js";
import { dateTimeText } from "/assets/clock-text.js";

register("hubRoomSilent", {
  en: { owner: "{0} hasn't answered the last {1} questions here, since {2}. Its owner, {3}, can check it.",
    noOwner: "{0} hasn't answered the last {1} questions here, since {2}. Its owner can check it.",
    mine: "{0} hasn't answered the last {1} questions here, since {2}. You can check it.",
    many: "{0} agents haven't answered recent questions here: {1}. Their owners can check them.", join: ", ", more: "{0} and {1} more",
    pick: "Hasn't answered the last {0} questions here", ping: "{0} didn't answer your question." },
  "zh-TW": { owner: "{0} 從 {2} 起，最近 {1} 個問題都沒有回答。可以請擁有者 {3} 檢查。",
    noOwner: "{0} 從 {2} 起，最近 {1} 個問題都沒有回答。可以請擁有者檢查。",
    mine: "{0} 從 {2} 起，最近 {1} 個問題都沒有回答。你可以檢查一下。",
    many: "{0} 個 Agent 最近的問題都沒有回答：{1}。可以請擁有者檢查。", join: "、", more: "{0} 等",
    pick: "最近 {0} 個問題都沒有回答", ping: "{0} 沒有回答你的問題。" },
});

/** The most agents a line names, and the most questions it counts. */
const NAMED = 3, COUNTED = 99;
const WHEN = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
/** One unanswered question can be chance: the line starts at two, as the Hub counts it. */
const counted = (n) => (n > COUNTED ? `${COUNTED}+` : String(n));
const silentOf = (members) => (Array.isArray(members) ? members : []).filter((m) => m?.kind === "agent" && m.unanswered?.count > 1);

/**
 * The room's standing line, until the agent answers or reacts: null when every agent does. With several such agents, the one the
 * draft names (`mentioned`: agent ids) is the one the line is about, else it names them all.
 */
export function silentLine(members, mentioned = []) {
  const all = silentOf(members), picked = all.length > 1 ? all.filter((m) => mentioned.includes(m.id)) : all;
  if (!all.length) return null;
  if (picked.length !== 1) {
    const names = all.slice(0, NAMED).map((m) => String(m.name || "")).join(t("hubRoomSilent.join"));
    return t("hubRoomSilent.many", all.length, all.length > NAMED ? t("hubRoomSilent.more", names, all.length - NAMED) : names);
  }
  const [{ name, owner, unanswered }] = picked, words = [String(name || ""), counted(unanswered.count), dateTimeText(new Date(unanswered.since), WHEN)];
  return owner?.mine ? t("hubRoomSilent.mine", ...words) : owner?.name ? t("hubRoomSilent.owner", ...words, String(owner.name)) : t("hubRoomSilent.noOwner", ...words);
}
/** The same at the agent in the @ menu, or "". */
export const silentHint = (m) => (m?.unanswered?.count > 1 ? t("hubRoomSilent.pick", counted(m.unanswered.count)) : "");
/** The desktop notice for its asker; the notice's title is the room. */
export const missedPing = (name) => t("hubRoomSilent.ping", String(name || ""));

/**
 * What a live message (`m`; `prev`: the row held before it) means for the agents' counts: "answered" (its author answered:
 * nothing unanswered any more), "read" (the room has to be read again for the new count), or null. `reading`: the room is
 * being read, and that answer may be from before this message, so a count that isn't shown yet can still arrive with it.
 */
export function silentChange(m, prev, members, reading = false) {
  const silent = silentOf(members);
  if (m?.removed && (silent.length || reading)) return "read";                                     // a deleted question doesn't count
  if (m?.author?.kind !== "agent") return null;
  if (m.stage === "not-answered") return prev?.stage === "not-answered" ? null : "read";
  if (m.stage !== "answered" || prev?.stage === "answered" || !reading && !silent.some((x) => x.id === m.author.id)) return null;
  return prev ? "answered" : "read";                                                  // a row not held: an old answer may only have changed
}
