// M-5908: Fleet → Skills, for administrators: every skill the fleet's agents have, where it comes from and which agents have it.
// Read-only. The list comes from GET /ui/skills, one skill's text from /ui/skills/text once its row is opened. Everything from a
// skill is drawn as plain text. Class names start with "skill-", never "sk-" (the loading placeholder's, loading.css).
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { labelOf } from "/assets/instance-nav.js";
import { Icon } from "/assets/ui-icons.js";
import { dateTimeText } from "/assets/clock-text.js";
import { Empty, ErrorState, Skeleton } from "/assets/ui-states.js";
import { assetUrl } from "/assets/asset-url.js";

/** This page's own stylesheet, linked once (a tab opened before an upgrade has an app.css without these rules). */
(function linkSkillsCss(doc) {
  if (!doc?.head || doc.querySelector('link[data-skills-css="1"]')) return;
  const link = doc.createElement("link");
  link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/fleet-skills.css")); link.setAttribute("data-skills-css", "1");
  doc.head.appendChild(link);
})(typeof document === "undefined" ? null : document);

register("skills", {
  en: {
    lead: "Skills are written instructions an agent opens when a task needs them. This page only lists them.",
    search: "Search name or description", source: "Source", agent: "Agent", allSources: "All sources", allAgents: "All agents",
    s_builtin: "Built-in", s_agent: "Agent's own", s_project: "Project", s_computer: "The AgEnD computer",
    d_builtin: "Comes with AgEnD and is updated with it.", d_agent: "Written in the agent's own folder.", d_project: "Part of the project in git.", d_computer: "In the AgEnD computer's personal skills folder. Every agent that uses the same AI tool can read it.", w_computer: "AgEnD does not review these skills. Any agent that can write to that folder can add or change one.",
    count: "{0} skills", countOne: "1 skill", some: "{0} of {1} skills", refresh: "Refresh",
    agents: "{0} agents", agentOne: "1 agent", versions: "{0} versions",
    scripts: "Has scripts", onload: "Runs commands when it loads", tools: "Allows tools without asking", hooks: "Adds hooks", plugin: "Loads as a plugin", server: "Names an MCP server", other: "Other header fields", changed: "Last changed", header: "Name inside the file", whose: "Agents:",
    signals: "What the tags mean", signalsAmber: "A tag with ⚠ means the skill can act without asking first.", signalsTip: "A grey tag is extra information. A skill without any tag can still ask an agent to do something you don't want, so read a skill before you trust it.",
    usedBy: "Agents that have it", folder: "Folder", files: "Files", text: "SKILL.md", version: "Version {0}", showAll: "Show all",
    hidden: "{0} uses another skill with the same name instead: the one on the AgEnD computer.",
    unread: "{0} isn't included. It runs on a Windows computer, and AgEnD can't read its skills from here yet.",
    unreadOther: "{0} isn't included. It runs on another computer, and AgEnD can't read its skills from here yet.",
    none: "No matching skills", noneHint: "Try other words, or another source or agent.", clear: "Clear filters",
    own: "{0} uses its own skill with this name instead.",
    linked: "Linked folder, not read", linkedTip: "This skill is a link to another folder. AgEnD doesn't follow links here, so its content isn't shown, and its tags are unknown.",
    linkedFile: "Linked SKILL.md, not read", linkedFileTip: "SKILL.md is a link to another file. AgEnD doesn't follow links here, so its text isn't shown, and some tags may be missing.",
    notRead: "SKILL.md not read", notReadTip: "AgEnD couldn't read SKILL.md, so its text isn't shown, and some tags may be missing.",
    linkedRoot: "Skills in {0} aren't listed. It is a link to another folder, and AgEnD doesn't follow links here.",
    secret: "The text isn't shown because line {0} looks like it contains a password or key.", tooLarge: "The text isn't shown because it is larger than 1 MB.",
    stale: "This skill has changed since the list was loaded. Refresh to see the new text.",
    cut: "This skill has more files than are listed here.", privateFiles: "{0} files aren't listed because of their names.", privateFile: "1 file isn't listed because of its name.",
    noFolder: "{0} isn't included. AgEnD couldn't open its folder.", tooMany: "{0} has more skills than are listed here.",
    empty: "No skills found", differs: "AgEnD has a built-in skill with this name, but this text is different.",
    notListed: "Skills that come with an AI tool itself or with its plugins aren't listed.",
  },
  "zh-TW": {
    lead: "Skill 是寫好的做法說明，Agent 遇到相關工作時會打開來看。這一頁只列出，不會更改。",
    search: "搜尋名稱或說明", source: "來源", agent: "Agent", allSources: "所有來源", allAgents: "所有 Agent",
    s_builtin: "內建", s_agent: "Agent 自有", s_project: "專案", s_computer: "AgEnD 電腦",
    d_builtin: "隨 AgEnD 提供，也會跟著更新。", d_agent: "寫在 Agent 自己的資料夾裡。", d_project: "放在專案的 git 裡。", d_computer: "放在 AgEnD 電腦的個人 Skill 資料夾。使用同一種 AI 工具的 Agent 都讀得到。", w_computer: "AgEnD 不會審查這些 Skill。能寫入這個資料夾的 Agent 都可以新增或修改。",
    count: "共 {0} 個 Skill", countOne: "共 1 個 Skill", some: "顯示 {0} / {1} 個 Skill", refresh: "重新整理",
    agents: "{0} 個 Agent", agentOne: "1 個 Agent", versions: "{0} 個版本",
    scripts: "含腳本", onload: "載入時會執行指令", tools: "可直接使用工具，不會先詢問", hooks: "會加入 hook", plugin: "會當成外掛載入", server: "指定 MCP 伺服器", other: "有其他標頭欄位", changed: "上次修改", header: "檔案裡寫的名稱", whose: "Agent：",
    signals: "這些標籤的意思", signalsAmber: "有 ⚠ 的標籤，表示這個 Skill 可能不先詢問就動作。", signalsTip: "灰色標籤是補充資訊。沒有標籤的 Skill 也可能要求 Agent 做你不想要的事，所以信任之前請先看過內容。",
    usedBy: "有這個 Skill 的 Agent", folder: "資料夾", files: "檔案", text: "SKILL.md", version: "版本 {0}", showAll: "顯示全部",
    hidden: "{0} 用的是 AgEnD 電腦上另一個同名的 Skill。",
    unread: "未列入 {0}。它在 Windows 電腦上執行，AgEnD 目前還讀不到它的 Skill。",
    unreadOther: "未列入 {0}。它在另一台電腦上執行，AgEnD 目前還讀不到它的 Skill。",
    none: "沒有符合的 Skill", noneHint: "換個關鍵字，或改選其他來源或 Agent。", clear: "清除篩選",
    own: "{0} 用的是它自己的同名 Skill。",
    linked: "連結的資料夾，未讀取", linkedTip: "這個 Skill 是連到其他資料夾的連結。AgEnD 在這裡不會跟著連結走，所以沒有顯示內容，也無法判斷它的標籤。",
    linkedFile: "SKILL.md 是連結，未讀取", linkedFileTip: "SKILL.md 是連到其他檔案的連結。AgEnD 在這裡不會跟著連結走，所以沒有顯示內容，標籤也可能不完整。",
    notRead: "SKILL.md 未讀取", notReadTip: "AgEnD 無法讀取 SKILL.md，所以沒有顯示內容，標籤也可能不完整。",
    linkedRoot: "未列出 {0} 裡的 Skill。它是連到其他資料夾的連結，AgEnD 在這裡不會跟著連結走。",
    secret: "未顯示內容，因為第 {0} 行看起來含有密碼或金鑰。", tooLarge: "未顯示內容，因為超過 1 MB。",
    stale: "這個 Skill 在清單載入後有變更。請重新整理，查看新的內容。",
    cut: "這個 Skill 還有其他檔案沒有列在這裡。", privateFiles: "有 {0} 個檔案因檔名而未列出。", privateFile: "有 1 個檔案因檔名而未列出。",
    noFolder: "未列入 {0}。AgEnD 無法開啟它的資料夾。", tooMany: "{0} 還有其他 Skill 沒有列在這裡。",
    empty: "找不到 Skill", differs: "AgEnD 有同名的內建 Skill，但這份內容不同。",
    notListed: "AI 工具本身或它的外掛附帶的 Skill 不會列在這裡。",
  },
});
const s = (key, ...v) => t(`skills.${key}`, ...v);
const SOURCES = ["builtin", "agent", "project", "computer"], SIGNALS = ["onload", "tools", "hooks", "plugin", "server", "scripts", "other"], PLAIN = ["server", "scripts", "other"], UNREAD = { windows: "unread", other: "unreadOther", no_folder: "noFolder", too_many: "tooMany" }, WITHHELD = { link: "linkedFileTip", unreadable: "notReadTip" };
/** A skill whose text AgEnD never saw says so on its row: its other tags cannot be known. */
const NOT_READ = [["linked", (v) => v.linked], ["linkedFile", (v) => v.withheld?.reason === "link"], ["notRead", (v) => v.withheld?.reason === "unreadable"]];
const when = (iso) => dateTimeText(new Date(iso), { dateStyle: "medium", timeStyle: "short" }, []);

/** Not by colour alone: the app's warning icon goes with it. */
const Warn = ({ text }) => html`<span class="tag warn skill-acts"><${Icon} name="alert" size=${12} />${text}</span>`;

/** One version's SKILL.md, asked for once its row is open: the first lines, and all of it on a press (a cut is always said). */
const FIRST = 20;
function SkillText({ skill, version, lease }) {
  const [state, setState] = useState(null), [all, setAll] = useState(false), [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      let next;
      try {
        const r = await lease.fetch(`/ui/skills/text?${new URLSearchParams({ skill: skill.id, version: version.hash })}`);
        next = r.ok ? { text: (await r.json()).text } : r.status === 409 || r.status === 404 ? { stale: true } : { error: true };
      } catch { next = { error: true }; }
      if (live && lease.current()) setState(next);
    })();
    return () => { live = false; };
  }, [skill.id, version.hash, again]);
  if (!state) return html`<${Skeleton} lines=${4} />`;
  if (state.stale) return html`<p class="note" role="status">${s("stale")}</p>`;
  if (state.error) return html`<${ErrorState} onRetry=${() => { setState(null); setAgain((n) => n + 1); }} />`;
  const lines = state.text.split("\n"), cut = !all && lines.length > FIRST + 4;
  return html`<pre class="skill-text">${cut ? lines.slice(0, FIRST).join("\n") : state.text}</pre>${cut ? html`<button type="button" class="btn btn-sm skill-all" onClick=${() => setAll(true)}>${s("showAll")}</button>` : null}`;
}

function Detail({ skill, name, lease }) {
  const many = skill.versions.length > 1;
  return html`<div class="skill-detail">
    <p class="note">${s(`d_${skill.source}`)}</p>
    ${skill.source === "computer" ? html`<p class="skill-warn lbar">${s("w_computer")}</p>` : null}
    ${skill.differs ? html`<p class="note skill-differs">${s("differs")}</p>` : null}
    ${(skill.hiddenFor || []).map((a) => html`<p key=${a} class="skill-warn skill-hidden lbar">${s("hidden", name(a))}</p>`)}
    ${(skill.ownFor || []).map((a) => html`<p key=${a} class="note skill-hidden">${s("own", name(a))}</p>`)}
    ${skill.versions.map((v, i) => html`<section key=${i} class="skill-version">
      ${many ? html`<div class="skill-version-head"><h3>${s("version", i + 1)}</h3><span class="skill-agents"><span class="skill-from">${s("whose")}</span>${v.agents.map((a) => html`<span key=${a} class="tag">${name(a)}</span>`)}</span></div>` : null}
      <dl class="skill-facts">
        ${many ? null : html`<dt>${s("usedBy")}</dt><dd class="skill-agents">${v.agents.map((a) => html`<span key=${a} class="tag">${name(a)}</span>`)}</dd>`}
        <dt>${s("folder")}</dt><dd>${v.folders.map((f) => html`<code key=${f}>${f}</code>`)}</dd>
        ${v.files.length ? html`<dt>${s("files")}</dt><dd>${v.files.map((f) => html`<code key=${f}>${f}</code>`)}</dd>` : null}
        ${v.header ? html`<dt>${s("header")}</dt><dd><code>${v.header}</code></dd>` : null}
        ${v.changed ? html`<dt>${s("changed")}</dt><dd>${when(v.changed)}</dd>` : null}
      </dl>
      ${v.hiddenFiles ? html`<p class="note">${v.hiddenFiles === 1 ? s("privateFile") : s("privateFiles", v.hiddenFiles)}</p>` : null}${v.cut ? html`<p class="note">${s("cut")}</p>` : null}
      ${v.linked ? html`<p class="note">${s("linkedTip")}</p>` : html`<h4>${s("text")}</h4>${v.withheld ? html`<p class="note skill-withheld">${v.withheld.reason === "secret" ? s("secret", v.withheld.line) : s(WITHHELD[v.withheld.reason] || "tooLarge")}</p>` : html`<${SkillText} key=${v.hash} skill=${skill} version=${v} lease=${lease} />`}`}
    </section>`)}
  </div>`;
}

export function SkillsTab({ lease }) {
  const [state, setState] = useState(null), [version, setVersion] = useState(0);
  const [q, setQ] = useState(""), [source, setSource] = useState(""), [agent, setAgent] = useState(""), [open, setOpen] = useState("");
  const { instances } = useStore(appStore);
  const name = (n) => { const it = (instances || []).find((i) => i.name === n); return it ? labelOf(it) : n; };
  // A refresh keeps the list on screen until the new one is here.
  useEffect(() => {
    let live = true;
    void (async () => {
      let next;
      try { const r = await lease.fetch("/ui/skills"); next = r.ok ? { data: await r.json() } : { error: true }; } catch { next = { error: true }; }
      if (live && lease.current()) setState(next);
    })();
    return () => { live = false; };
  }, [lease, version]);
  if (!state) return html`<${Skeleton} variant="rows" lines=${6} />`;
  if (state.error) return html`<${ErrorState} onRetry=${() => { setState(null); setVersion((v) => v + 1); }} />`;
  const all = state.data.skills, agentsOf = (k) => [...new Set(k.versions.flatMap((v) => v.agents))];
  const words = q.trim().toLowerCase(), names = [...new Set(all.flatMap(agentsOf))];
  const list = all.filter((k) => (!source || k.source === source) && (!agent || agentsOf(k).includes(agent)) && (!words || `${k.name} ${k.description}`.toLowerCase().includes(words)));
  const filtered = !!(words || source || agent), clear = () => { setQ(""); setSource(""); setAgent(""); };
  const tagged = all.some((k) => k.versions.some((v) => v.signals.length));
  return html`<div class="skill-page">
    <p class="note skill-lead">${s("lead")}</p>
    <div class="skill-filters">
      <label class="field skill-find"><span class="sr-only">${s("search")}</span><input type="search" value=${q} placeholder=${s("search")} onInput=${(e) => setQ(e.target.value)} /></label>
      <label class="field"><span>${s("source")}</span><select value=${source} onChange=${(e) => setSource(e.target.value)}><option value="">${s("allSources")}</option>${SOURCES.map((x) => html`<option key=${x} value=${x}>${s(`s_${x}`)}</option>`)}</select></label>
      <label class="field"><span>${s("agent")}</span><select value=${agent} onChange=${(e) => setAgent(e.target.value)}><option value="">${s("allAgents")}</option>${names.map((x) => html`<option key=${x} value=${x}>${name(x)}</option>`)}</select></label>
    </div>
    ${tagged ? html`<details class="skill-legend"><summary><${Icon} name="chevron" size=${16} cls="skill-chev" />${s("signals")}</summary><p class="note">${s("signalsAmber")}</p><p class="note">${s("signalsTip")}</p></details>` : null}
    <div class="list-head"><span role="status">${filtered ? s("some", list.length, all.length) : all.length === 1 ? s("countOne") : s("count", all.length)}</span>
      <span class="skill-head-actions">${filtered && list.length ? html`<button type="button" class="btn btn-ghost btn-sm" onClick=${clear}>${s("clear")}</button>` : null}<button type="button" class="btn btn-ghost btn-sm" onClick=${() => setVersion((v) => v + 1)}><${Icon} name="refresh" size=${16} />${s("refresh")}</button></span></div>
    ${list.length ? html`<ul class="rows">${list.map((k) => {
      const id = k.id, on = open === id, n = agentsOf(k).length, signals = SIGNALS.filter((x) => k.versions.some((v) => v.signals.includes(x)));
      return html`<li key=${id} class="skill-item" data-skill=${k.name} data-source=${k.source}><button type="button" class="row-item skill-row" aria-expanded=${on ? "true" : "false"} onClick=${() => setOpen(on ? "" : id)}>
        <span class="skill-what"><span class="skill-top"><span class="skill-name">${k.name}</span><span class="skill-count">${n === 1 ? s("agentOne") : s("agents", n)}</span></span><span class="skill-desc">${k.description}</span>
          <span class="skill-tags"><span class="skill-from">${s(`s_${k.source}`)}</span>${signals.map((x) => PLAIN.includes(x) ? html`<span key=${x} class="tag">${s(x)}</span>` : html`<${Warn} key=${x} text=${s(x)} />`)}${NOT_READ.filter(([, is]) => k.versions.some(is)).map(([x]) => html`<span key=${x} class="tag">${s(x)}</span>`)}${k.versions.length > 1 ? html`<span class="tag">${s("versions", k.versions.length)}</span>` : null}</span></span>
        <${Icon} name="chevron" size=${16} cls="skill-chev" /></button>
        ${on ? html`<${Detail} skill=${k} name=${name} lease=${lease} />` : null}</li>`;
    })}</ul>` : !all.length ? html`<${Empty} icon="wand" title=${s("empty")} />` : html`<${Empty} icon="search" title=${s("none")} hint=${s("noneHint")} action=${html`<button type="button" class="btn" onClick=${clear}>${s("clear")}</button>`} />`}
    ${(state.data.unread || []).map((u) => html`<p key=${u.agent} class="note skill-unread">${s(UNREAD[u.reason] || "noFolder", name(u.agent))}</p>`)}
    ${(state.data.linkedFolders || []).map((f) => html`<p key=${f} class="note skill-unread">${s("linkedRoot", f)}</p>`)}
    <p class="note skill-unread">${s("notListed")}</p>
  </div>`;
}
