/**
 * M-3975: paste a list of people, anywhere people are added in the Hub. The user's ask: building a team meant adding
 * people one by one. Lumen's UX pass shaped the review:
 * - one box takes names, accounts or emails, separated by commas, semicolons, 、, tabs or new lines (full-width too);
 *   a mail client's "Name <a@b>" gives its address; spaces never split; duplicates fold;
 * - each entry is resolved by the place's own route; only an exact account, email or whole name with one holder is
 *   ticked by itself; one partial match is shown unticked ("wang → Alex Wang"); several ask for a pick; none says so;
 * - nothing is added until the one "Add N people" button; a line above it counts ready / need a choice / not found;
 *   rows that weren't added stay, and entries not found go back into the box;
 * - at most 50 entries a time: the rest stay in the box, and the line says so.
 * The place supplies `resolve`, how a row reads (`view`), its own "already" word, and `onAdd`; adding still goes through
 * the place's existing route, which checks the directory again.
 */
import { html, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";

register("hubPeoplePaste", {
  en: {
    directory: "From the organization directory", unavailable: "Account unavailable",
    open: "Paste a list", label: "Names, accounts or emails", hint: "Type or paste names, accounts or emails, separated by commas, semicolons or new lines.",
    find: "Find these people", finding: "Looking them up…", cancel: "Cancel", back: "Edit the list",
    tookFirst: "Took the first 50. {0} more were left in the box.",
    ready: "{0} ready", choose: "{0} to choose", none: "{0} not found", already: "{0}: {1}", skipped: "Rows that aren't ticked or picked are skipped.",
    add: "Add {0} people", add1: "Add 1 person",
    possible: "1 possible match", many: "{0} people match. Pick one", notFound: "Not found", remove: "Remove this row ({0})", pick: "Pick {0}", inList: "Already in this list", refusedRow: "Couldn't be added.", notTried: "Not tried, because an earlier one was refused.", overLimit: "Over the limit of {0}.",
    join: "Add {0} people", join1: "Add 1 person", addedNot: "Added {0}. Not added: {1}. They are back in the box to check.", addedAll: "Added {0}.", sep: ", ", gap: " ", saveToFinish: "Press Save to finish.",
    off: "Pasting a list needs People search. An administrator can turn it on in Administration → People and Fleets → People search.",
    failed: "Couldn't look these up. Try again.", limited: "Too many lookups in a minute. Wait a moment, then try again.",
    added: "Added {0}.", notAdded: "{0} not added:", alreadyDefault: "Already there", nothing: "Nothing to add", notAddedFirst: "Not added: {0} (back in the box).",
    alreadyRoom: "Already in this room", alreadyTeam: "Already in this team", alreadyListed: "Already on the list",
  },
  "zh-TW": {
    directory: "來自組織目錄", unavailable: "帳號無法使用",
    open: "貼上名單", label: "姓名、帳號或 Email", hint: "輸入或貼上姓名、帳號或 Email，以逗號、分號、頓號或換行分隔。",
    find: "查詢這些人", finding: "查詢中…", cancel: "取消", back: "修改名單",
    tookFirst: "先處理前 50 筆，其餘 {0} 筆留在輸入框。",
    ready: "可新增 {0} 人", choose: "待選擇 {0} 筆", none: "找不到 {0} 筆", already: "{0}：{1} 人", skipped: "沒有勾選或選擇的不會新增。",
    add: "新增 {0} 人", add1: "新增 1 人",
    possible: "可能是這位", many: "有 {0} 人符合，請選一位", notFound: "找不到", remove: "移除這一列（{0}）", pick: "選擇 {0}", inList: "已在這份清單中", refusedRow: "無法加入。", notTried: "前一位被拒絕，所以沒有嘗試。", overLimit: "超過 {0} 人的上限。",
    join: "加入 {0} 人", join1: "加入 1 人", addedNot: "已加入 {0} 人。沒有加入：{1}。已放回輸入框，請確認。", addedAll: "已加入 {0} 人。", sep: "、", gap: "", saveToFinish: "按「儲存」後才會生效。",
    off: "貼上名單需要開啟「人員搜尋」。管理員可以在「管理」→「成員與 Fleet」→「人員搜尋」開啟。",
    failed: "無法查詢，請再試一次。", limited: "一分鐘內查詢太多次，請稍候再試。",
    added: "已新增 {0} 人。", notAdded: "{0} 筆沒有新增：", alreadyDefault: "已在其中", nothing: "沒有可加入的人", notAddedFirst: "沒有加入：{0}（已放回輸入框）。",
    alreadyRoom: "已在這個房間", alreadyTeam: "已在這個團隊", alreadyListed: "已在名單上",
  },
});
const tp = (key, ...a) => t(`hubPeoplePaste.${key}`, ...a);
/** The paste box's words, for a place's own "already" label (alreadyRoom, alreadyTeam, alreadyListed). */
export const pasteText = tp;
export const PASTE_MAX = 50;

/** A pasted text → at most 50 entries (in order, duplicates folded) and what is left for the box. */
export function parsePeopleList(text) {
  // A mail client's `"Lee, Dana" <dana@x>` is one entry, its address (Prism, #4652): address forms are taken first, so a
  // comma inside the quoted name never splits off an unrelated lookup. A quoted name alone keeps its words together.
  const source = String(text ?? "")
    .replace(/(?:"[^"\r\n]*"|“[^”\r\n]*”|「[^」\r\n]*」|[^,，;；、\t\r\n<>"“”「」]*)\s*<([^<>\s]+@[^<>\s]+)>/gu, (_, addr) => addr)
    .replace(/"([^"\r\n]*)"|“([^”\r\n]*)”|「([^」\r\n]*)」/gu, (_, a, b, c) => (a ?? b ?? c ?? "").replace(/[,，;；、\t]+/gu, " "));
  const parts = source.split(/[,，;；、\t\r\n]+/u).map(s => s.trim()).filter(Boolean)
    .map(s => s.replace(/^['‘’]+|['‘’]+$/gu, "").replace(/\s+/gu, " ").trim())
    .filter(s => s && s.length <= 256);
  const seen = new Set(), unique = [];
  for (const p of parts) { const k = p.normalize("NFKC").toLowerCase(); if (!seen.has(k)) { seen.add(k); unique.push(p); } }
  return { entries: unique.slice(0, PASTE_MAX), rest: unique.slice(PASTE_MAX) };
}

let sequence = 0;
/**
 * Props: resolve(entries) → { resolved: [{ entry, match, candidates }] } | { resolved: null } (People search off) |
 * { ok: false, status?, reason? }; view(raw) → { id, name, detail? }; already(raw) → a label or null; onAdd(raws) →
 * { notAdded?: [{ id, reason }] } | void; disabled.
 */
export function PeoplePaste({ resolve, view, already = () => null, onAdd, disabled = false, closable = true, addWord = "add", afterAdd = "" }) {
  const [open, setOpen] = useState(false), [text, setText] = useState(""), [busy, setBusy] = useState(false), [off, setOff] = useState(false);
  const [rows, setRows] = useState(null), [msg, setMsg] = useState(null), [note, setNote] = useState(""), [source, setSource] = useState("");
  const id = useRef(`hubPaste${++sequence}`).current, asked = useRef(0);
  // People search turned out to be off: the entry says so and doesn't open a box that can't work (Lumen, #4652).
  if (off) return html`<div class="hub-paste"><button type="button" class="btn btn-link hub-paste-open" disabled=${true}>${tp("open")}</button><p class="note hub-paste-off" role="status">${tp("off")}</p></div>`;
  if (!open) return html`<button type="button" class="btn btn-link hub-paste-open" disabled=${disabled} onClick=${() => setOpen(true)}>${tp("open")}</button>`;
  const find = async () => {
    const { entries, rest } = parsePeopleList(text);
    if (!entries.length || busy) return;
    const mine = ++asked.current; setBusy(true); setMsg(null); setNote(rest.length ? tp("tookFirst", rest.length) : "");
    let out; try { out = await resolve(entries); } catch { out = { ok: false }; }
    if (mine !== asked.current) return;
    setBusy(false);
    if (out && out.resolved === null) { setOff(true); setOpen(false); return; }
    if (!out || !Array.isArray(out.resolved)) { setMsg({ err: true, text: out?.status === 429 || out?.reason === "limited" || out?.code === "backpressure" ? tp("limited") : tp("failed") }); return; }
    setSource(text); setText(rest.join("\n"));
    const seen = new Set();
    setRows(out.resolved.map((r, i) => {
      const candidates = (r.candidates || []).map(raw => ({ raw, ...view(raw) })).filter(c => c.id);
      const first = candidates[0];
      // Two entries that are the same person fold into the first; a person already in the place is greyed.
      const dup = r.match === "exact" && first && seen.has(first.id);
      if (r.match === "exact" && first) seen.add(first.id);
      const flag = first && (r.match === "exact" || r.match === "possible") ? already(first.raw) : null, was = flag === true ? tp("alreadyDefault") : flag || null;
      return { key: `${i}:${r.entry}`, entry: r.entry, accountUnavailable: r.accountUnavailable, match: dup ? "dup" : r.match, candidates, ticked: r.match === "exact" && !was ? first.id : null, already: was };
    }).filter(r => r.match !== "dup"));
  };
  const set = (key, ticked) => setRows(list => list.map(r => r.key === key ? { ...r, ticked } : r));
  const drop = (key) => setRows(list => { const next = list.filter(r => r.key !== key); return next.length ? next : null; });
  const chosen = (rows || []).filter(r => !r.already && r.ticked);
  const unique = [...new Map(chosen.map(r => [r.ticked, r.candidates.find(c => c.id === r.ticked)])).values()].filter(Boolean);
  const count = (m) => (rows || []).filter(m).length;
  const parts = rows ? [
    [count(r => !r.already && r.ticked), "ready"], [count(r => !r.already && !r.ticked && r.match !== "none"), "choose"],
    [count(r => r.match === "none"), "none"],
  ].filter(([n]) => n > 0).map(([n, k]) => tp(k, n)) : [];
  // People already in the place are counted with the place's own word ("Already in this team: 1"), never "added" (Lumen, #4652).
  if (rows) for (const [word, n] of (rows || []).filter(r => r.already).reduce((m, r) => m.set(r.already, (m.get(r.already) || 0) + 1), new Map())) parts.push(tp("already", word, n));
  const add = async () => {
    if (!unique.length || busy) return;
    setBusy(true); setMsg(null);
    let out; try { out = await onAdd(unique.map(c => c.raw)); } catch { out = { notAdded: unique.map(c => ({ id: c.id, reason: tp("failed") })) }; }
    setBusy(false);
    const failed = new Map((out?.notAdded || []).map(f => [f.id, f.reason]));
    const added = unique.length - failed.size;
    // Everything not added (left unticked, not picked, not found, or refused by the place) goes back into the box, and
    // one line says what happened (Lumen, #4652): the box is the way back to them.
    const left = rows.filter(r => r.already ? false : r.ticked ? failed.has(r.ticked) : true).map(r => r.entry);
    setRows(null); setText(prev => [...left, ...(prev ? [prev] : [])].join("\n"));
    const refused = [...failed.values()][0];
    // What needs action comes first (Lumen, #4652): who wasn't added (and why), then how many were, then what is left to do.
    setMsg({ err: false, text: [left.length ? tp("notAddedFirst", left.join(tp("sep"))) : "", refused, tp("addedAll", added), afterAdd].filter(Boolean).join(tp("gap")) });
  };
  // The name, then its account and department on their own line: a wrapped line never starts with "·".
  const line = (c) => html`<span class="hub-paste-name">${c.name}</span>${c.raw.fromDirectory ? html`<small class="note">${tp("directory")}</small>` : null}${c.detail ? html`<small class="note hub-paste-detail">${c.detail}</small>` : null}`;
  const label = (c) => `${c.name}${c.detail ? ` · ${c.detail}` : ""}`;
  // A person already ticked in another row is not offered again in a pick-one group (Lumen, #4652).
  const tickedBy = new Map((rows || []).filter(r => !r.already && r.ticked).map(r => [r.ticked, r.key]));
  const remove = (r) => html`<button type="button" class="chip-btn" aria-label=${tp("remove", r.entry)} disabled=${busy} onClick=${() => drop(r.key)}>×</button>`;
  return html`<div class="hub-paste" role="group" aria-labelledby=${`${id}Label`}>
    ${!rows ? html`<label class="field" for=${id}><span id=${`${id}Label`}>${tp("label")}</span>
        <textarea id=${id} class="hub-paste-text" rows="6" disabled=${disabled || busy} value=${text} onInput=${e => setText(e.target.value)} aria-describedby=${`${id}Hint`}></textarea></label>
      <p id=${`${id}Hint`} class="note">${tp("hint")}</p>
      ${note ? html`<p class="note" role="status">${note}</p>` : null}
      <div class="row hub-paste-actions"><button type="button" class="btn btn-primary hub-paste-find" disabled=${disabled || busy || !parsePeopleList(text).entries.length} onClick=${find}>${busy ? tp("finding") : tp("find")}</button>
        ${closable ? html`<button type="button" class="btn" disabled=${busy} onClick=${() => { asked.current++; setOpen(false); setText(""); setMsg(null); setNote(""); }}>${tp("cancel")}</button>` : null}</div>`
    : html`<span id=${`${id}Label`} class="sr-only">${tp("label")}</span>
      <ul class="hub-paste-rows" role="list">${rows.map(r => html`<li key=${r.key} class=${`hub-paste-row hub-paste-${r.already ? "already" : r.match}`}><div class="hub-paste-main">
        ${r.already ? html`<span class="hub-paste-person"><span>${line(r.candidates[0])}</span><small class="note">${r.already}</small></span>`
        : r.match === "exact" || r.match === "possible" ? html`<label class="check hub-paste-person"><input type="checkbox" checked=${r.ticked === r.candidates[0].id} disabled=${disabled || busy}
            onChange=${e => set(r.key, e.target.checked ? r.candidates[0].id : null)} />
            <span>${r.match === "possible" || r.entry.normalize("NFKC").toLowerCase() !== r.candidates[0].name.normalize("NFKC").toLowerCase() ? html`<span class="hub-paste-entry">${r.entry} → </span>` : null}${line(r.candidates[0])}
            ${r.match === "possible" ? html`<small class="hub-paste-status hub-paste-detail">${tp("possible")}</small>` : null}</span></label>`
        : r.match === "choose" ? html`<div class="hub-paste-pick" role="radiogroup" aria-labelledby=${`${id}-${r.key}-h`}><div class="hub-paste-pick-head"><span id=${`${id}-${r.key}-h`}><span class="hub-paste-entry">${r.entry}</span> · ${tp("many", r.candidates.length)}</span>${remove(r)}</div>
            ${r.candidates.map(c => { const elsewhere = tickedBy.has(c.id) && tickedBy.get(c.id) !== r.key;
              return html`<label class="check" key=${c.id}><input type="radio" name=${`${id}-${r.key}`} checked=${r.ticked === c.id} disabled=${disabled || busy || elsewhere}
              aria-label=${tp("pick", label(c))} onChange=${() => set(r.key, c.id)} /><span>${line(c)}${elsewhere ? html`<small class="hub-paste-status hub-paste-detail">${tp("inList")}</small>` : null}</span></label>`; })}</div>`
        : html`<span class="hub-paste-person"><span class="hub-paste-entry">${r.entry}</span> · <span class="hub-paste-status hub-paste-missing">${tp(r.accountUnavailable ? "unavailable" : "notFound")}</span></span>`}
        ${r.failure ? html`<small class="err">${r.failure}</small>` : null}</div>
        ${!r.already && r.match !== "choose" ? remove(r) : null}
      </li>`)}</ul>
      ${note ? html`<p class="note" role="status">${note}</p>` : null}
      <p class="note hub-paste-count" role="status">${parts.join(" · ")}</p>
      ${rows.some(r => !r.already && !r.ticked && r.match !== "none") ? html`<p class="note">${tp("skipped")}</p>` : null}
      <div class="row hub-paste-actions"><button type="button" class="btn btn-primary hub-paste-add" disabled=${disabled || busy || !unique.length} onClick=${add}>${!unique.length ? tp("nothing") : addWord === "join" ? unique.length === 1 ? tp("join1") : tp("join", unique.length) : unique.length === 1 ? tp("add1") : tp("add", unique.length)}</button>
        <button type="button" class="btn" disabled=${busy} onClick=${() => { setRows(null); setMsg(null); setNote(""); setText(source); }}>${tp("back")}</button>
        ${closable ? html`<button type="button" class="btn" disabled=${busy} onClick=${() => { asked.current++; setRows(null); setOpen(false); setText(""); setMsg(null); setNote(""); }}>${tp("cancel")}</button>` : null}</div>`}
    ${msg ? html`<p class=${msg.err ? "err" : "s-info hub-paste-done"} role=${msg.err ? "alert" : "status"}>${msg.text}</p>` : null}
  </div>`;
}
