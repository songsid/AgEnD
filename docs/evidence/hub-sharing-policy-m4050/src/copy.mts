// M-4050 design mock: the words used by the three injected blocks. Mock only; nothing here is product code.
export const COPY: any = {
  en: {
    label: "Sharing policy", colon: ": ", chosen: "Status only", setOn: "set 2 Dec by you", change: "Change",
    none: "not chosen yet. The first Hub question waits until you choose.", choose: "Choose now",
    title: "Notes got its first Hub question. Choose what it may share",
    lead: "From Alex Wang, in a one-to-one chat. You choose once; it then applies to everyone who may ask Notes. The question waits until you choose.",
    presets: [
      ["Public information only", "Its own job, and what is already public in the organization. Nothing of yours, nothing about other people."],
      ["Status only", "Also whether and when, never what: free or busy, done or not. No titles, contents or names.", "Recommended"],
      ["Take requests to me", "Also passes a request (a meeting, a file) to you. It acts only after you say yes, each time."],
      ["Named material", "Also reads what you list (folders, sites, reports), read-only. Anything else is passed to you."],
    ],
    enforcedH: "AgEnD enforces", enforced: "answers go only to the asker. During the answer it cannot contact your other agents or use AgEnD's schedules, tasks or posts elsewhere. A Hub question is never your go-ahead.",
    toldH: "Told to the agent, not enforced", told: "what it may say. AgEnD cannot stop it reading what its own tools reach: its folder (notes) and the connectors you gave it.",
    use: "Use this and answer", edit: "Edit the wording", skip: "Don't answer this question",
    wait: "Waiting: Notes' owner is choosing what it may share. This happens once.",
  },
  "zh-TW": {
    label: "分享原則", colon: "：", chosen: "只回答狀態", setOn: "12/2 由你設定", change: "變更",
    none: "尚未選擇。第一個 Hub 提問會等你選好才交給它。", choose: "現在選擇",
    title: "Notes 收到第一個 Hub 提問。請選擇它可以分享什麼",
    lead: "提問的人：Alex Wang（一對一）。只需要選一次，之後適用於所有可以問 Notes 的人。這個提問會等你選好。",
    presets: [
      ["只談公開資訊", "它自己的工作，以及組織內本來就公開的資料。不談你的事，也不談其他人的事。"],
      ["只回答狀態", "再加上「有沒有、什麼時候」，不說內容：有空或沒空、完成了沒。不給標題、內容、姓名。", "建議"],
      ["轉達給我決定", "再加上把對方的請求（開會、要檔案）轉給你。每一件都要你同意，它才會做。"],
      ["指定的資料", "再加上讀取你列出的資料（資料夾、網站、報表），唯讀。清單以外的一律轉給你。"],
    ],
    enforcedH: "AgEnD 會擋", enforced: "回答只送給提問的人。回答期間不能聯絡你的其他 Agent，也不能使用 AgEnD 的排程、任務或到別處發文。Hub 的提問永遠不算你的同意。",
    toldH: "只是告訴 Agent，沒有擋", told: "它可以說什麼。它自己的工具讀得到的東西，AgEnD 擋不住：它的資料夾（notes）和你給它的連接器。",
    use: "使用這個並回答", edit: "修改文字", skip: "不回答這個提問",
    wait: "等待中：Notes 的擁有者正在選擇它可以分享什麼，只需要一次。",
  },
};
// Runs in the page. Adds the policy line to each shared-agent row of Settings → Hub.
export function injectSettings({ c }: any) {
  const rows = [...document.querySelectorAll("li.hub-exposure")];
  rows.forEach((li, i) => {
    const hint = li.querySelector(".hub-exposure-why") || li.querySelector(".hub-contact-hint") || li.lastElementChild!;
    const box = document.createElement("div"); box.className = "hub-policy-mock";
    box.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:8px 0 2px;font-size:13px;grid-column:1/-1";
    const line = document.createElement("span"); line.style.cssText = "flex:1 1 220px;min-width:0";
    line.append(document.createTextNode(c.label + c.colon));
    if (i === 1) line.append(document.createTextNode(c.none));
    else { const st = document.createElement("strong"); st.textContent = c.chosen; const sm = document.createElement("span"); sm.style.cssText = "white-space:nowrap;opacity:.7"; sm.textContent = " · " + c.setOn; line.append(st, sm); }
    box.append(line);
    const b = document.createElement("button"); b.type = "button"; b.className = "btn btn-sm"; b.textContent = i === 1 ? c.choose : c.change; box.append(b);
    hint.after(box);
  });
}
// Runs in the page. Adds the chooser card at the top of Needs you.
export function injectNeeds({ c }: any) {
  const first = document.querySelector("article.n-item")!;
  const card = first.cloneNode(true) as HTMLElement; card.classList.remove("bad");
  const body = card.querySelector(".n-body")!; const icon = card.querySelector(".n-icon")!;
  body.innerHTML = "";
  const el = (tag: string, cls: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const title = el("div", "n-title"); title.append(el("strong", "", c.title)); const age = first.querySelector(".n-age"); if (age) title.append(age.cloneNode(true));
  body.append(title, el("p", "n-detail", c.lead));
  const list = el("div", ""); list.style.cssText = "display:grid;gap:8px;margin:10px 0";
  c.presets.forEach((p: string[], i: number) => {
    const row = el("label", ""); row.style.cssText = "display:grid;grid-template-columns:auto 1fr;gap:2px 10px;align-items:start;padding:8px 10px;border:1px solid var(--border, #8884);border-radius:8px;cursor:pointer" + (i === 1 ? ";border-color:var(--accent, currentColor);background:color-mix(in srgb, var(--accent, #4a90e2) 12%, transparent)" : "");
    const r = document.createElement("input"); r.type = "radio"; r.name = "m4050"; r.checked = i === 1; r.style.cssText = "margin-top:3px;grid-row:1/3";
    const name = el("span", ""); name.style.fontWeight = "600"; name.textContent = p[0];
    if (p[2]) { const tag = el("small", "note", " · " + p[2]); tag.style.fontWeight = "400"; name.append(tag); }
    const d = el("small", "note", p[1]); d.style.margin = "0";
    row.append(r, name, d); list.append(row);
  });
  body.append(list);
  const two = el("div", ""); two.style.cssText = "display:grid;gap:6px;margin:4px 0 10px;font-size:13px";
  for (const [h, t] of [[c.enforcedH, c.enforced], [c.toldH, c.told]]) { const p = el("p", "n-detail"); p.style.margin = "0"; const s = el("strong", "", h + c.colon); p.append(s, document.createTextNode(t)); two.append(p); }
  body.append(two);
  const acts = el("div", "n-actions");
  const b1 = el("button", "btn btn-sm btn-primary", c.use), b2 = el("button", "btn btn-sm", c.edit), b3 = el("button", "btn btn-sm btn-ghost", c.skip);
  acts.append(b1, b2, b3); body.append(acts);
  void icon; card.style.marginBottom = "16px"; first.before(card);
}
