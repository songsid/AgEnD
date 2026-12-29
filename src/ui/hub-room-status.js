// M-5893 (Lumen's audit M-5860): a group room says how its question stands in one row above the box. Before, a waiting
// question and an agent's longer silence had a row each, and took a third of a phone's screen.
// A file of its own: a tab kept open over an upgrade has the older room modules in memory, and new names in those would
// stop the page (M-4548).
import { html, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { dateTimeText } from "/assets/clock-text.js";
import { Icon } from "/assets/ui-icons.js";
import { silentLine } from "./hub-room-silent.js";

register("hubRoomStatus", {
  en: { silent: "{0} hasn't answered the last {1} questions", silentMany: "{0} agents haven't answered recent questions",
    count: "{0} questions unanswered", since: "since {0}", mine: "You can check it.", quoted: "“{0}”" },
  "zh-TW": { silent: "{0} 最近 {1} 個問題都沒有回答", silentMany: "{0} 個 Agent 最近的問題都沒有回答",
    count: "{0} 個問題還沒有回答", since: "從 {0} 起", mine: "你可以檢查一下。", quoted: "「{0}」" },
});

const COUNTED = 99, DAY = { month: "short", day: "numeric" };

/**
 * The agents that left the last questions unanswered, short enough for the row; `full` is the whole sentence, with whom to
 * ask. `named`: the agents the draft mentions. With several silent agents it is about the one that is named, else about all.
 */
export function silentInfo(members, named = []) {
  const all = (Array.isArray(members) ? members : []).filter((m) => m?.kind === "agent" && m.unanswered?.count > 1);
  if (!all.length) return null;
  const hit = all.filter((m) => named.includes(m.id)), one = all.length === 1 ? all[0] : hit.length === 1 ? hit[0] : null;
  const count = one ? (one.unanswered.count > COUNTED ? `${COUNTED}+` : String(one.unanswered.count)) : "";
  return { ids: one ? [one.id] : all.map((m) => m.id), named: hit.length > 0, full: silentLine(members, named) || "", name: one ? String(one.name || "") : "",
    text: one ? t("hubRoomStatus.silent", String(one.name || ""), count) : t("hubRoomStatus.silentMany", all.length),
    count: one ? t("hubRoomStatus.count", count) : "", since: one ? t("hubRoomStatus.since", dateTimeText(new Date(one.unanswered.since), DAY)) : "",
    mine: one?.owner?.mine === true };
}

/**
 * What the one row says, of everything there is to say. The first that applies: an agent the draft asks right now is known to
 * be silent (said before the question goes out); a question that waits too long, with Withdraw; an agent at work; why nobody
 * is; an agent's silence alone. A press shows it in full: `open` in place of the row's text, then the lines of `more`.
 * `late`: unansweredQuestion() with the page's words; `line`: { text }; `resting`: text; `silent`: silentInfo().
 */
export function statusRow({ late = null, line = null, resting = null, silent = null }) {
  const same = !!late && !!silent && silent.ids.length === 1 && late.ids?.length === 1 && late.ids[0] === silent.ids[0];
  const alone = () => ({ kind: "awaiting", text: silent.text, name: silent.name, since: silent.since, mine: silent.mine, open: silent.full, more: [], status: true });
  if (silent?.named && !same) return alone();
  if (late) {
    const words = late.full ? t("hubRoomStatus.quoted", late.full) : late.quote || "";
    return { kind: late.working ? "working" : "awaiting", text: late.working || late.text, at: late.working ? late.at : undefined, quote: words, full: late.full || "", question: late.question,
      ...(same ? { count: silent.count, since: silent.since, mine: silent.mine } : {}), more: [silent?.full, words].filter(Boolean) };
  }
  if (line?.text) return { kind: "working", text: line.text, more: silent ? [silent.full] : [] };
  if (resting) return { kind: "awaiting", text: resting, more: silent ? [silent.full] : [] };
  return silent ? alone() : null;
}

/** What stands before an agent's name in a line, the name, and what follows: where there is no room, the name is cut, never what is said of it. */
export function splitName(text, names) {
  let found = null;
  for (const name of names) for (let at = name ? text.indexOf(name) : -1; at >= 0; at = text.indexOf(name, at + 1)) {
    // As a word of its own: an agent called "an" isn't the start of "answered".
    if (/[\p{L}\p{N}]$/u.test(text.slice(0, at)) || /^[\p{L}\p{N}]/u.test(text.slice(at + name.length))) continue;
    if (!found || name.length > found.name.length) found = { at, name };
    break;
  }
  return found ? [text.slice(0, found.at), found.name, text.slice(found.at + found.name.length)] : ["", "", text];
}

/** About as wide as "Assistant" or four Chinese characters: shortened, such a name says nothing and gains nothing. */
const isShort = (name) => [...name].reduce((sum, c) => sum + (c > "\u2e7f" ? 2 : 1), 0) <= 9;
/** The question for the row: all of its words, which the row cuts between the two quotation marks (M-5892). */
function marked(row) {
  if (!row.full) return row.quote;
  const [open, close = ""] = t("hubRoomStatus.quoted", "\n").split("\n");
  return html`${open}<span class="cut">${row.full}</span>${close}`;
}

/**
 * The row: always one line. What finds no place in it goes as a whole, from the end: the question first, then since when,
 * then how many (hub-chat.css: these wrap to a second line, which isn't shown). A press shows everything; where that is more
 * than the row can ever say, a chevron tells so.
 */
export function RoomStatusRow({ row, names = [], elapsed = "", elapsedTitle = "", stop = null }) {
  const [open, setOpen] = useState(false);
  const more = row.more || [], can = row.kind !== "working" || more.length > 0, shown = open && can, tells = more.length > 0 || !!row.open, [before, name, rest] = splitName((shown && row.open) || row.text, names);
  const line = html`<span class="hub-status-line"><span class="lbl">${before ? html`<span class="hub-status-before">${before}</span>` : null}<span class="hub-status-said">${name ? html`<span class=${`hub-status-name ${isShort(name) ? "short" : "long"}`}>${name}</span>` : null}<span class="hub-status-rest">${rest}</span></span></span>
    ${elapsed ? html`<span class="elapsed" title=${elapsedTitle} aria-hidden="true">${elapsed}</span>` : null}
    ${!shown && row.mine ? html`<span class="hub-status-part hub-status-mine">${t("hubRoomStatus.mine")}</span>` : null}
    ${!shown && row.count ? html`<span class="hub-status-part">${row.count}</span>` : null}
    ${!shown && row.since ? html`<span class="hub-status-part hub-status-since">${row.since}</span>` : null}
    ${!shown && row.quote ? html`<span class="note" title=${row.full}>${marked(row)}</span>` : null}</span>`;
  return html`<div class=${`work-bar hub-status ${row.kind}${shown ? " open" : ""}`} role=${row.status ? "status" : undefined}><span class="pulse" aria-hidden="true"></span>
    ${can ? html`<button type="button" class="hub-status-toggle" aria-expanded=${shown ? "true" : "false"} onMouseDown=${(e) => e.preventDefault()} onClick=${() => setOpen(!shown)}><span class="hub-status-body">${line}
      ${shown && more.length ? html`<span class="hub-status-more">${more.map((words) => html`<span key=${words}>${words}</span>`)}</span>` : null}</span>
      ${tells ? html`<span class="hub-status-chev" aria-hidden="true"><${Icon} name="chevron" size=${14} /></span>` : null}</button>` : line}
    ${stop ? html`<button id="hubWithdrawBtn" type="button" class="btn btn-sm btn-stop" title=${stop.title} aria-label=${stop.label} disabled=${stop.disabled} onClick=${stop.onClick}><span class="stop-label">${stop.label}</span></button>` : null}</div>`;
}
