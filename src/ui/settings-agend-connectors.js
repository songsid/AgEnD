// S-340 (docs/design/agend-connector.md §4.1, C11/C17/C24/C25): Settings → AgEnD connectors. Each connector is an MCP
// server the administrator sets up once; the agents chosen use it through AgEnD, which keeps its keys out of their AI
// tools' settings. Its words live here (an open tab's older Settings strings still work).
//
// Secrets are write-only: a typed key is handed to the Fleet once (POST …/stage) and the change that saves it names it
// by an id, so the held change (and its replay) never carries the value. A key is never shown again: "Saved · Replace".
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { Skeleton } from "/assets/ui-states.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { register, t } from "/assets/app-i18n.js";
import { api, confirmedWrite } from "./settings-confirm.js";

register("agendConnectors", {
  en: {
    title: "AgEnD connectors",
    hint: "Each connector is an MCP server. Set it up once here, and the agents you choose use it through AgEnD, which keeps its keys out of their AI tools' settings.",
    restart: "Changes apply when each agent restarts.",
    localOnly: "AgEnD connectors can be viewed and changed only on the AgEnD computer's own dashboard.",
    empty: "No connectors yet.", add: "Add a connector", import: "Bring in from an AI tool's settings",
    id: "Short name", idHint: "Lowercase letters, digits and _, starting with a letter. Its tools are listed as name_tool.",
    displayName: "Display name", kind: "Kind", kindStdio: "Runs a command", kindHttp: "Web address",
    command: "Command", args: "Arguments, one per line",
    pinHint: "Pin a version in the command, for example some-server@1.2.3. Without one the command may fetch a newer release, and a changed tool list pauses the connector until you review it.",
    env: "Environment variables that aren't secret, one NAME=value per line", url: "Web address", headers: "Headers that aren't secret, one Name: value per line",
    secrets: "Keys", secretsHint: "Once saved, a key is never shown again. A command gets it as an environment variable, a web address as a header.",
    secretName: "Variable or header name", secretValue: "Key", addSecret: "Add a key", removeSecret: "Remove",
    saved: "Saved", replace: "Replace", notSaved: "Not saved yet",
    loopback: "This address is on this computer, so its key travels unencrypted on this computer.",
    save: "Save", cancel: "Cancel", edit: "Change", remove: "Remove", removeConfirm: "Remove {0}? Its saved keys and recorded tools are deleted.",
    runs: "Runs: {0}", address: "Address: {0}",
    test: "Test and read its tools", testing: "Testing…", found: "Tools found: {0}.",
    notTested: "Not tested yet. Test it to read its tools. Agents can use it after that.",
    stepsTitle: "Setup steps", step1: "Add or bring in", step2: "Test and read its tools", step3: "Choose agents", step4: "Restart those agents",
    stepDone: "Done", stepNext: "Next step",
    nextTest: "Next: test it to read its tools.", nextReview: "Next: review its tool changes.", nextAgents: "Next: choose the agents that use it.",
    nextRestart: "Next: restart {0} to load it.", setUp: "Set up. Used by {0}. After a change, restart them to load it.",
    restartRemoved: "Also restart {0} to remove it.",
    echoed: "This server sent one of its keys back. AgEnD removed it from what was recorded.",
    changed: "Its tools changed", review: "Review", accept: "Accept the new tools",
    added: "Added: {0}", removedTools: "Removed: {0}", altered: "Changed: {0}",
    failing: "Not working", retry: "Try again", timeout: "It didn't answer within 20 seconds.",
    agents: "Agents that use it", all: "All agents", chosen: "Chosen agents",
    fleetDefault: "New agents get this connector", saveAgents: "Save choice",
    importEmpty: "No MCP servers were found in the settings of Claude Code, Codex, Kiro or Muse.",
    scopeUser: "user settings", scopeLocal: "project {0}", scopeWorkspace: "working folder {0}",
    bringIn: "Bring in", positionsHint: "Values that are clearly not secret, such as flags, package names, web addresses and short values, start as Plain. Any other value stays secret until you mark it Plain. Mark it Plain only when you know it isn't secret.",
    looksLikeKey: "Looks like a key, so it stays secret.",
    plain: "Plain", posArg: "argument {0}", posEnv: "environment variable {0}", posHeader: "header {0}", posQuery: "query value {0}",
    namesPath: "This server's command names a folder. A server that works in the agent's working folder (files, git) would run from the AgEnD folder here, so keep such a server in the AI tool's own settings.",
    afterImport: "The key is still in {0}'s own settings. Remove it there when nothing else needs it.",
    problems: "Some settings need fixing:",
    err_import_query_opaque: "This address carries a value in its query. Mark it Plain if it is not secret, or use a header for the key.",
    err_import_arg_opaque: "This server takes a value in its command line. Mark it Plain if it is not secret, or set the server up to read the key from an environment variable.",
    err_import_userinfo: "This address carries a user and password. Enter the address again without them, and put the credential in a header.",
    err_import_http_secret: "A key can only be sent to an https:// address, or to one on this computer.",
    err_import_value_not_secret: "A value is too short to keep as a key. Mark it Plain if it isn't secret.",
    err_staged_secret_expired: "A key you typed expired before the change was confirmed. Type it again.",
    err_import_expired: "This import expired. Start it again.",
    err_server_exists: "A connector with this name already exists.",
    err_test_running: "A test of this connector is already running. Wait for it to finish.",
    err_tools_not_listable: "Some of its tools can't be listed:",
    err_tools_changed_again: "Its tools changed again. Test it once more.",
    err_secret_value_invalid: "A key is one line of 8 characters or more, without spaces around it.",
    err_failed: "That didn't work. Reload and try again.",
  },
  "zh-TW": {
    title: "AgEnD 連接器",
    hint: "每個連接器都是一個 MCP 伺服器。在這裡設定一次，你選的 Agent 就會透過 AgEnD 使用它，AgEnD 不會把金鑰寫進各 AI 工具的設定。",
    restart: "變更會在各 Agent 重新啟動後生效。",
    localOnly: "AgEnD 連接器只能在 AgEnD 電腦上的儀表板查看和變更。",
    empty: "還沒有連接器。", add: "新增連接器", import: "從 AI 工具的設定匯入",
    id: "簡稱", idHint: "使用小寫英文字母、數字和 _，並以字母開頭。它的工具會列為 名稱_工具。",
    displayName: "顯示名稱", kind: "類型", kindStdio: "執行指令", kindHttp: "網址",
    command: "指令", args: "參數，每行一個",
    pinHint: "建議在指令中固定版本，例如 some-server@1.2.3。沒有固定版本時，指令可能取得較新的版本，工具清單一旦變動，連接器會暫停，直到你檢視變動。",
    env: "不是秘密的環境變數，每行一個 NAME=value", url: "網址", headers: "不是秘密的標頭，每行一個 Name: value",
    secrets: "金鑰", secretsHint: "金鑰儲存後不會再顯示。指令會以環境變數取得金鑰，網址則以標頭取得。",
    secretName: "變數或標頭名稱", secretValue: "金鑰", addSecret: "新增金鑰", removeSecret: "移除",
    saved: "已儲存", replace: "更換", notSaved: "尚未儲存",
    loopback: "這個網址在這台電腦上，它的金鑰會在本機以未加密的方式傳送。",
    save: "儲存", cancel: "取消", edit: "變更", remove: "移除", removeConfirm: "要移除 {0} 嗎？它已儲存的金鑰與記錄的工具會一併刪除。",
    runs: "執行：{0}", address: "網址：{0}",
    test: "測試並讀取工具", testing: "測試中…", found: "找到的工具：{0} 個。",
    notTested: "尚未測試。測試後會讀取它的工具，之後 Agent 才能使用。",
    stepsTitle: "設定步驟", step1: "新增或匯入", step2: "測試並讀取工具", step3: "選擇 Agent", step4: "重新啟動這些 Agent",
    stepDone: "已完成", stepNext: "下一步",
    nextTest: "下一步：測試它，讀取它的工具。", nextReview: "下一步：檢視它的工具變更。", nextAgents: "下一步：選擇要使用它的 Agent。",
    nextRestart: "下一步：重新啟動 {0} 來載入這個連接器。", setUp: "已設定完成。使用的 Agent：{0}。變更後要重新啟動它們才會生效。",
    restartRemoved: "也要重新啟動 {0}，才會移除這個連接器。",
    echoed: "這個伺服器回傳了它的一個金鑰。AgEnD 已從記錄中移除。",
    changed: "工具有變動", review: "檢視", accept: "接受新的工具",
    added: "新增：{0}", removedTools: "移除：{0}", altered: "變更：{0}",
    failing: "無法運作", retry: "再試一次", timeout: "它沒有在 20 秒內回應。",
    agents: "使用的 Agent", all: "全部 Agent", chosen: "指定的 Agent",
    fleetDefault: "新的 Agent 也會使用", saveAgents: "儲存選擇",
    importEmpty: "在 Claude Code、Codex、Kiro 或 Muse 的設定中沒有找到 MCP 伺服器。",
    scopeUser: "使用者設定", scopeLocal: "專案 {0}", scopeWorkspace: "工作資料夾 {0}",
    bringIn: "匯入", positionsHint: "明顯不是秘密的值（例如 -y 這類選項、套件名稱、網址和很短的值）一開始就是一般值。其他值會先當作秘密保存，確定不是秘密時再標為一般值。",
    looksLikeKey: "看起來像金鑰，會當作秘密保存。",
    plain: "一般值", posArg: "第 {0} 個參數", posEnv: "環境變數 {0}", posHeader: "標頭 {0}", posQuery: "查詢值 {0}",
    namesPath: "這個伺服器的指令指定了資料夾。在 Agent 工作資料夾中運作的伺服器（檔案、git）在這裡會從 AgEnD 的資料夾執行，這類伺服器請留在 AI 工具自己的設定中。",
    afterImport: "金鑰仍在 {0} 自己的設定中。沒有其他用途時，請到那裡移除。",
    problems: "有些設定需要修正：",
    err_import_query_opaque: "這個網址的查詢字串帶有值。如果它不是秘密，請標為一般值，否則請改用標頭傳送金鑰。",
    err_import_arg_opaque: "這個伺服器的指令列帶有值。如果它不是秘密，請標為一般值，否則請把伺服器設定成從環境變數讀取金鑰。",
    err_import_userinfo: "這個網址帶有使用者名稱和密碼。請重新輸入不含它們的網址，並把憑證放在標頭中。",
    err_import_http_secret: "金鑰只能傳送到 https:// 網址，或這台電腦上的網址。",
    err_import_value_not_secret: "有一個值太短，無法當作金鑰保存。如果它不是秘密，請標為一般值。",
    err_staged_secret_expired: "你輸入的金鑰在變更確認前已過期，請重新輸入。",
    err_import_expired: "這次匯入已過期，請重新開始。",
    err_server_exists: "已有同名的連接器。",
    err_test_running: "這個連接器正在測試中，請等它完成。",
    err_tools_not_listable: "它有些工具無法列出：",
    err_tools_changed_again: "工具又變動了，請再測試一次。",
    err_secret_value_invalid: "金鑰是一行、至少 8 個字元，且前後沒有空白。",
    err_failed: "操作失敗。請重新整理後再試。",
  },
});
const ct = (key, ...args) => t(`agendConnectors.${key}`, ...args);
const SOURCES = { claude: "Claude Code", codex: "Codex", kiro: "Kiro", muse: "Muse" };
const ERRORS = new Set(["import_query_opaque", "import_arg_opaque", "import_userinfo", "import_http_secret", "import_value_not_secret", "staged_secret_expired",
  "import_expired", "server_exists", "tools_not_listable", "tools_changed_again", "secret_value_invalid", "test_running"]);
/** A refused request in words, with the paths or tool names the server listed (never a value). */
function errorOf(r) {
  const code = r && r.body && r.body.error;
  const problems = (r && r.body && Array.isArray(r.body.problems) && r.body.problems) || [];
  if (code === "server_invalid") return { text: ct("problems"), problems };
  return { text: ERRORS.has(code) ? ct(`err_${code}`) : ct("err_failed"), problems };
}
const lines = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean);
function pairs(text, sep) {
  const out = {};
  for (const line of lines(text)) { const i = line.indexOf(sep); if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return out;
}
const unpairs = (map, sep) => Object.entries(map || {}).map(([k, v]) => `${k}${sep}${v}`).join("\n");
const scopeText = (scope) => scope === "user" ? ct("scopeUser") : scope.startsWith("local:") ? ct("scopeLocal", scope.slice(6)) : scope.startsWith("workspace:") ? ct("scopeWorkspace", scope.slice(10)) : scope;
const posText = (p) => ct({ arg: "posArg", env: "posEnv", header: "posHeader", query: "posQuery" }[p.where], p.name);

function Feedback({ note }) {
  if (!note) return null;
  return html`<div class=${`feedback${note.error ? " error" : ""}`} role="status">${note.text}
    ${note.problems && note.problems.length ? html`<ul>${note.problems.map((p) => html`<li key=${p}>${p}</li>`)}</ul>` : null}</div>`;
}

/** Hand typed keys to the Fleet once; the ids name them in the change. Throws the refusal. */
async function stageSecrets(entries) {
  const out = {};
  for (const { name, value } of entries) {
    const r = await api("/api/settings/connectors/stage", { method: "POST", body: JSON.stringify({ value }) });
    if (!r.ok || !r.body || !r.body.staged_id) throw r;
    out[name] = r.body.staged_id;
  }
  return out;
}

/** What a server connects to (all but its name), to tell a change that needs a new test. */
const connectionOf = (x) => JSON.stringify([x.type, x.command || "", x.args || [], x.env || {}, x.url || "", x.headers || {}, x.secret_env || [], x.secret_headers || []]);

function ServerForm({ server, onDone, onCancel }) {
  const editing = !!server;
  const [id, setId] = useState(server ? server.id : "");
  const [display, setDisplay] = useState((server && server.display_name) || "");
  const [type, setType] = useState(server ? server.type : "stdio");
  const [command, setCommand] = useState((server && server.command) || "");
  const [args, setArgs] = useState(((server && server.args) || []).join("\n"));
  const [env, setEnv] = useState(unpairs(server && server.env, "="));
  const [url, setUrl] = useState((server && server.url) || "");
  const [headers, setHeaders] = useState(unpairs(server && server.headers, ": "));
  // Saved keys show by name only; a new value replaces one. Values leave the form as soon as they are sent.
  const [keys, setKeys] = useState(() => ((server && server.secrets) || []).map((s) => ({ name: s.name, saved: s.saved, value: "" })));
  const [busy, setBusy] = useState(false), [note, setNote] = useState(null);
  const setKey = (i, patch) => setKeys((ks) => ks.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setNote(null);
    const names = keys.map((k) => k.name.trim()).filter(Boolean);
    const def = type === "stdio"
      ? { type, display_name: display, command, args: lines(args), env: pairs(env, "="), secret_env: names }
      : { type, display_name: display, url: url.trim(), headers: pairs(headers, ":"), secret_headers: names };
    const typed = keys.filter((k) => k.name.trim() && k.value).map((k) => ({ name: k.name.trim(), value: k.value }));
    setKeys((ks) => ks.map((k) => ({ ...k, value: "" })));
    try {
      const secrets = await stageSecrets(typed);
      const r = await confirmedWrite(`/api/settings/connectors/servers/${encodeURIComponent(id.trim())}`, { method: "PUT", label: ct(editing ? "edit" : "add"),
        body: { server: def, secrets } });
      // M-4243 (Prism on #4959): what it connects to (or a key) changed: its recorded tools are from before; test it again.
      if (r.ok) onDone({ connection: !server || connectionOf(def) !== connectionOf(server) || typed.length > 0 }); else setNote({ error: true, ...errorOf(r) });
    } catch (r) { setNote({ error: true, ...errorOf(r) }); } finally { setBusy(false); }
  };
  const loopback = type === "http" && keys.length > 0 && /^http:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?:[:/]|$)/i.test(url.trim());
  return html`<form class="form card agend-connector-form" onSubmit=${submit}>
    <div class="grid2">
      <label class="field">${ct("id")}<input type="text" value=${id} disabled=${editing || busy} pattern="[a-z][a-z0-9_]{0,63}" onInput=${(e) => setId(e.target.value)} />
        <span class="note">${ct("idHint")}</span></label>
      <label class="field">${ct("displayName")}<input type="text" maxlength="64" value=${display} disabled=${busy} onInput=${(e) => setDisplay(e.target.value)} /></label>
    </div>
    <fieldset class="field" disabled=${editing || busy}><legend>${ct("kind")}</legend>
      <label class="check"><input type="radio" name="agend-connector-kind" checked=${type === "stdio"} onChange=${() => setType("stdio")} /><span>${ct("kindStdio")}</span></label>
      <label class="check"><input type="radio" name="agend-connector-kind" checked=${type === "http"} onChange=${() => setType("http")} /><span>${ct("kindHttp")}</span></label></fieldset>
    ${type === "stdio" ? html`
      <label class="field">${ct("command")}<input type="text" value=${command} disabled=${busy} onInput=${(e) => setCommand(e.target.value)} /></label>
      <label class="field">${ct("args")}<textarea rows="3" value=${args} disabled=${busy} onInput=${(e) => setArgs(e.target.value)}></textarea></label>
      <p class="note agend-connector-pin">${ct("pinHint")}</p>
      <label class="field">${ct("env")}<textarea rows="2" value=${env} disabled=${busy} onInput=${(e) => setEnv(e.target.value)}></textarea></label>`
    : html`
      <label class="field">${ct("url")}<input type="url" value=${url} disabled=${busy} onInput=${(e) => setUrl(e.target.value)} /></label>
      <label class="field">${ct("headers")}<textarea rows="2" value=${headers} disabled=${busy} onInput=${(e) => setHeaders(e.target.value)}></textarea></label>`}
    <div class="field agend-connector-keys"><span class="label">${ct("secrets")}</span><p class="note">${ct("secretsHint")}</p>
      ${keys.map((k, i) => html`<div key=${i} class="agend-connector-key">
        <input type="text" aria-label=${ct("secretName")} placeholder=${ct("secretName")} value=${k.name} disabled=${busy || k.saved} onInput=${(e) => setKey(i, { name: e.target.value })} />
        <input type="password" autocomplete="new-password" aria-label=${ct("secretValue")} placeholder=${k.saved ? `${ct("saved")} · ${ct("replace")}` : ct("secretValue")}
          value=${k.value} disabled=${busy} onInput=${(e) => setKey(i, { value: e.target.value })} />
        ${k.saved ? null : html`<span class="note">${ct("notSaved")}</span>`}
        <button type="button" class="link-btn" disabled=${busy} onClick=${() => setKeys((ks) => ks.filter((_, j) => j !== i))}>${ct("removeSecret")}</button></div>`)}
      <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => setKeys((ks) => [...ks, { name: "", saved: false, value: "" }])}>${ct("addSecret")}</button>
      ${loopback ? html`<p class="note">${ct("loopback")}</p>` : null}</div>
    <${Feedback} note=${note} />
    <div class="row"><button class="btn btn-primary" type="submit" disabled=${busy || !id.trim()}>${ct("save")}</button>
      <button class="btn" type="button" disabled=${busy} onClick=${onCancel}>${ct("cancel")}</button></div>
  </form>`;
}

function AgentsChooser({ server, agents, onDone }) {
  const [mode, setMode] = useState(server.agents.length && server.agents.length === agents.length ? "all" : "chosen");
  const [chosen, setChosen] = useState(() => new Set(server.agents));
  const [fleetDefault, setFleetDefault] = useState(!!server.fleet_default);
  const [busy, setBusy] = useState(false), [note, setNote] = useState(null);
  const save = async () => {
    setBusy(true); setNote(null);
    const picked = mode === "all" ? agents.map((a) => a.name) : [...chosen];
    try {
      const r = await confirmedWrite(`/api/settings/connectors/servers/${encodeURIComponent(server.id)}/agents`, { method: "PUT", label: ct("saveAgents"), resendable: true,
        body: { agents: picked, fleet_default: fleetDefault } });
      // Prism on #4959: busy until the Fleet is read again, so a second save never overlaps the first one's read.
      if (r.ok) await onDone(picked); else setNote({ error: true, ...errorOf(r) });
    } catch { setNote({ error: true, text: ct("err_failed") }); } finally { setBusy(false); }
  };
  return html`<div class="field agend-connector-agents"><span class="label">${ct("agents")}</span>
    <label class="check"><input type="radio" name=${`agents-${server.id}`} checked=${mode === "all"} onChange=${() => setMode("all")} /><span>${ct("all")}</span></label>
    <label class="check"><input type="radio" name=${`agents-${server.id}`} checked=${mode === "chosen"} onChange=${() => setMode("chosen")} /><span>${ct("chosen")}</span></label>
    ${mode === "chosen" ? html`<div class="agend-connector-agent-list">${agents.map((a) => html`<label key=${a.name} class="check"><input type="checkbox" checked=${chosen.has(a.name)}
      onChange=${(e) => setChosen((c) => { const n = new Set(c); if (e.target.checked) n.add(a.name); else n.delete(a.name); return n; })} /><span>${a.display_name || a.name}</span></label>`)}</div>` : null}
    <label class="check"><input type="checkbox" checked=${fleetDefault} onChange=${(e) => setFleetDefault(e.target.checked)} /><span>${ct("fleetDefault")}</span></label>
    <${Feedback} note=${note} />
    <button type="button" class="btn btn-sm" disabled=${busy} onClick=${save}>${ct("saveAgents")}</button></div>`;
}

/**
 * M-4243: where a connector stands in its four setup steps (1 add or bring in, 2 test and read its tools, 3 choose agents,
 * 4 restart those agents) and the step to do next (1-based; 0 when nothing is due). The Fleet doesn't know when an agent
 * last loaded a change, so restarting is due only for the agents a change made on this card in this visit touched
 * (`affected`), and is never marked done: with nothing due, the line says to restart after a change. Prism on #4959: a
 * change to what it connects to needs a new test (`needsTest`); an agent taken off it is named too (`removed`): its
 * restart is what stops it using the connector.
 */
export function connectorSteps(server, { affected = [], reviewing = false, needsTest = false } = {}) {
  // A test that found other tools is reviewed next, also right after a change to what it connects to; the saved
  // tools_changed may describe the earlier connection, so after such a change only a fresh test's counts (Prism on #4959).
  const using = server.agents || [], review = !!server.tools && ((server.tools_changed === true && !needsTest) || reviewing), tested = !!server.tools && !needsTest, chosen = using.length > 0;
  const load = affected.filter((n) => using.includes(n)), removed = affected.filter((n) => !using.includes(n));
  const next = review || !tested ? 2 : !chosen ? 3 : load.length ? 4 : 0;
  const line = review ? "nextReview" : !tested ? "nextTest" : !chosen ? "nextAgents" : load.length ? "nextRestart" : "setUp";
  return { done: [true, tested && !review, tested && !review && chosen, false], next, line, load, removed };
}

function ConnectorSteps({ server, agents, affected, reviewing, needsTest }) {
  const { done, next, line, load, removed } = connectorSteps(server, { affected, reviewing, needsTest });
  const names = (list) => list.map((n) => agents.find((a) => a.name === n)?.display_name || n).join(", ");
  return html`<div class="agend-connector-steps"><span class="label">${ct("stepsTitle")}</span>
    <ol>${[1, 2, 3, 4].map((n) => html`<li key=${n} class=${done[n - 1] ? "done" : n === next ? "next" : ""} aria-current=${n === next ? "step" : null}>
      ${done[n - 1] ? html`<span class="sr-only">${ct("stepDone")} </span>` : n === next ? html`<span class="sr-only">${ct("stepNext")} </span>` : null}${ct(`step${n}`)}</li>`)}</ol>
    <p class="note agend-connector-next">${ct(line, names(line === "nextRestart" ? load : server.agents || []))}</p>
    ${removed.length ? html`<p class="note agend-connector-removed">${ct("restartRemoved", names(removed))}</p>` : null}</div>`;
}

function ServerCard({ server, agents, reload }) {
  const [editing, setEditing] = useState(false);
  const [test, setTest] = useState(null), [busy, setBusy] = useState(false), [note, setNote] = useState(null);
  // M-4243: the agents a change made on this card in this visit touched (its agents, settings or keys, its tools recorded
  // or accepted: those using it then, and any taken off it), and whether what it connects to changed since its last test.
  const [affected, setAffected] = useState([]), [needsTest, setNeedsTest] = useState(false);
  // Prism on #4959: the agents just saved, until the Fleet's answer is read again (the card never names them from before).
  const [savedAgents, setSavedAgents] = useState(null);
  const touched = (names) => setAffected((a) => [...new Set([...a, ...names])]);
  const runTest = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await api(`/api/settings/connectors/servers/${encodeURIComponent(server.id)}/test`, { method: "POST", body: "{}" });
      setTest(r.ok ? r.body : { failed: true, timeout: r.body && r.body.error === "test_timeout", ...(r.body && r.body.error === "tools_not_listable" ? { note: errorOf(r) } : {}) });
      if (r.ok && !r.body.changed) setNeedsTest(false);
      if (r.ok && r.body.recorded) { touched(server.agents); reload(); }
    } catch { setTest({ failed: true }); } finally { setBusy(false); }
  };
  const accept = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await confirmedWrite(`/api/settings/connectors/servers/${encodeURIComponent(server.id)}/review`, { method: "POST", label: ct("accept"), resendable: true,
        body: { hash: test.changed.hash } });
      if (r.ok) { setTest(null); setNeedsTest(false); touched(server.agents); reload(); } else setNote({ error: true, ...errorOf(r) });
    } catch { setNote({ error: true, text: ct("err_failed") }); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirmDialog({ message: ct("removeConfirm", server.display_name || server.id), confirmLabel: ct("remove"), danger: true }))) return;
    setBusy(true);
    try {
      const r = await confirmedWrite(`/api/settings/connectors/servers/${encodeURIComponent(server.id)}`, { method: "DELETE", label: ct("remove"), resendable: true });
      if (r.ok) reload(); else setNote({ error: true, ...errorOf(r) });
    } catch { setNote({ error: true, text: ct("err_failed") }); } finally { setBusy(false); }
  };
  if (editing) return html`<${ServerForm} server=${server} onDone=${({ connection }) => { setEditing(false); if (connection) { setNeedsTest(true); setTest(null); } touched(server.agents); reload(); }} onCancel=${() => setEditing(false)} />`;
  const changed = test && test.changed;
  return html`<section class="card agend-connector" data-connector=${server.id}>
    <header class="agend-connector-head"><h3>${server.display_name || server.id}</h3><code>${server.id}</code></header>
    <${ConnectorSteps} server=${savedAgents ? { ...server, agents: savedAgents } : server} agents=${agents} affected=${affected} needsTest=${needsTest} reviewing=${!!(test && test.changed)} />
    <p class="agend-connector-what">${server.type === "stdio" ? ct("runs", [server.command, ...(server.args || [])].join(" ")) : ct("address", server.url)}</p>
    ${server.type === "stdio" ? html`<p class="note agend-connector-pin">${ct("pinHint")}</p>` : null}
    ${server.secrets.length ? html`<ul class="agend-connector-secrets">${server.secrets.map((s) => html`<li key=${s.name}><code>${s.name}</code> ${s.saved ? ct("saved") : ct("notSaved")}</li>`)}</ul>` : null}
    ${server.loopback_http ? html`<p class="note">${ct("loopback")}</p>` : null}
    ${server.tools_changed && !changed ? html`<p class="feedback error">${ct("changed")} · <button type="button" class="link-btn" disabled=${busy} onClick=${runTest}>${ct("review")}</button></p>` : null}
    ${!server.tools ? html`<p class="note">${ct("notTested")}</p>` : html`<p class="note">${ct("found", server.tools.names.length)}</p>`}
    ${server.tools && server.tools.echoed_secret ? html`<p class="note">${ct("echoed")}</p>` : null}
    ${test && test.failed ? html`<p class="feedback error">${ct("failing")}${test.timeout ? ` · ${ct("timeout")}` : ""} · <button type="button" class="link-btn" disabled=${busy} onClick=${runTest}>${ct("retry")}</button></p>` : null}
    ${test && test.note ? html`<${Feedback} note=${{ error: true, ...test.note }} />` : null}
    ${test && test.ok && !changed ? html`<p role="status">${ct("found", test.tools.length)}</p>` : null}
    ${changed ? html`<div class="agend-connector-review"><p class="feedback error">${ct("changed")}</p>
      ${changed.added.length ? html`<p>${ct("added", changed.added.join(", "))}</p>` : null}
      ${changed.removed.length ? html`<p>${ct("removedTools", changed.removed.join(", "))}</p>` : null}
      ${changed.altered.length ? html`<p>${ct("altered", changed.altered.join(", "))}</p>` : null}
      <button type="button" class="btn btn-sm" disabled=${busy} onClick=${accept}>${ct("accept")}</button></div>` : null}
    <${AgentsChooser} key=${`${server.agents.join(",")}:${server.fleet_default}`} server=${server} agents=${agents} onDone=${(picked) => { setSavedAgents(picked); touched([...server.agents, ...picked]); return Promise.resolve(reload()).finally(() => setSavedAgents(null)); }} />
    <${Feedback} note=${note} />
    <div class="row"><button type="button" class="btn btn-sm" disabled=${busy} onClick=${runTest}>${busy ? ct("testing") : ct("test")}</button>
      <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => setEditing(true)}>${ct("edit")}</button>
      <button type="button" class="btn btn-sm btn-danger" disabled=${busy} onClick=${remove}>${ct("remove")}</button></div>
  </section>`;
}

function ImportFlow({ onDone, onCancel }) {
  const [found, setFound] = useState(null), [preview, setPreview] = useState(null);
  const [id, setId] = useState(""), [plain, setPlain] = useState({}), [busy, setBusy] = useState(false), [note, setNote] = useState(null);
  useEffect(() => {
    let live = true;
    api("/api/settings/connectors/import").then((r) => { if (live) setFound(r.ok ? r.body.servers : []); }, () => { if (live) setFound([]); });
    return () => { live = false; };
  }, []);
  const pick = async (key) => {
    setBusy(true); setNote(null);
    try {
      const r = await api("/api/settings/connectors/import/preview", { method: "POST", body: JSON.stringify({ key }) });
      // M-4243: a value the Fleet shows in the preview is plainly not a key: it starts Plain, with its value.
      if (r.ok) { setPreview(r.body); setId(r.body.suggested_id); setPlain(Object.fromEntries((r.body.positions || []).filter((p) => typeof p.value === "string").map((p) => [p.key, p.value]))); }
      else setNote({ error: true, ...errorOf(r) });
    } catch { setNote({ error: true, text: ct("err_failed") }); } finally { setBusy(false); }
  };
  // Marking a value Plain is the one place any other value is shown.
  const mark = async (position, on) => {
    if (!on) { setPlain((p) => { const n = { ...p }; delete n[position]; return n; }); return; }
    const r = await api("/api/settings/connectors/import/reveal", { method: "POST", body: JSON.stringify({ import_id: preview.import_id, position }) }).catch(() => null);
    if (r && r.ok) setPlain((p) => ({ ...p, [position]: r.body.value })); else setNote({ error: true, ...errorOf(r) });
  };
  const bringIn = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await confirmedWrite(`/api/settings/connectors/servers/${encodeURIComponent(id.trim())}`, { method: "PUT", label: ct("bringIn"),
        body: { import_id: preview.import_id, plain: Object.keys(plain) } });
      if (r.ok) onDone(preview.positions.some((p) => !(p.key in plain)) ? ct("afterImport", SOURCES[preview.source] || preview.source) : "");
      else setNote({ error: true, ...errorOf(r) });
    } catch { setNote({ error: true, text: ct("err_failed") }); } finally { setBusy(false); }
  };
  return html`<section class="card agend-connector-import"><h3>${ct("import")}</h3>
    ${found === null ? html`<${Skeleton} lines=${3} />` : !preview ? (found.length ? html`<ul class="agend-connector-found">${found.map((s) => html`<li key=${s.key}>
        <strong>${s.name}</strong> <span class="note">${SOURCES[s.source] || s.source} · ${scopeText(s.scope)} · ${ct(s.kind === "stdio" ? "kindStdio" : "kindHttp")}</span>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => pick(s.key)}>${ct("bringIn")}</button></li>`)}</ul>` : html`<p class="note">${ct("importEmpty")}</p>`)
    : html`<div class="agend-connector-preview">
        <label class="field">${ct("id")}<input type="text" value=${id} disabled=${busy} onInput=${(e) => setId(e.target.value)} /><span class="note">${ct("idHint")}</span></label>
        <p>${preview.kind === "stdio" ? ct("runs", preview.command) : ct("address", preview.address || "")}</p>
        ${preview.names_path ? html`<p class="note">${ct("namesPath")}</p>` : null}
        ${preview.positions.length ? html`<p class="note">${ct("positionsHint")}</p><ul class="agend-connector-positions">${preview.positions.map((p) => html`<li key=${p.key}>
          <label class="check"><input type="checkbox" checked=${p.key in plain} disabled=${busy} onChange=${(e) => mark(p.key, e.target.checked)} /><span>${ct("plain")}</span></label>
          <span>${posText(p)}</span>${p.key in plain ? html` <code>${plain[p.key]}</code>` : p.key_like ? html` <span class="note">${ct("looksLikeKey")}</span>` : null}</li>`)}</ul>` : null}
        <button type="button" class="btn btn-primary" disabled=${busy || !id.trim()} onClick=${bringIn}>${ct("bringIn")}</button></div>`}
    <${Feedback} note=${note} />
    <button type="button" class="btn" disabled=${busy} onClick=${onCancel}>${ct("cancel")}</button></section>`;
}

/** Opened over the public link (the fixed or the temporary one). */
const overPublicLink = () => typeof document !== "undefined" && document.body?.dataset.publicLink === "1";
/**
 * M-4291: over the public link the server decides — the fixed link answers a verified admin as locally; the temporary link
 * (404) and anyone else (403 connectors_local_only) are refused, and the tab says so in the #4950 line, with no dead buttons.
 */
const refusedOverLink = (r) => overPublicLink() && (r.status === 404 || (r.status === 403 && r.body?.error === "connectors_local_only"));
const LocalOnly = () => html`<div class="agend-connectors">
    <section class="card agend-connectors-intro"><p>${ct("hint")}</p><p class="note agend-connectors-local-only" role="status">${ct("localOnly")}</p></section>
  </div>`;

export function AgendConnectorsSection() {
  return html`<${LocalConnectorsSection} />`;
}

function LocalConnectorsSection() {
  const [data, setData] = useState(null), [failed, setFailed] = useState(false), [localOnly, setLocalOnly] = useState(false);
  const [mode, setMode] = useState(""), [notice, setNotice] = useState("");
  const live = useRef(true), asked = useRef(0), newest = useRef(null);
  // Prism on #4959: only the newest read is shown (an older answer arriving later never undoes a newer one), and an
  // older read settles with the newest, so a card waiting on its read sees the Fleet's state from after its change.
  const reload = () => {
    const n = ++asked.current;
    const read = api("/api/settings/connectors").then((r) => {
      if (n !== asked.current) return newest.current;
      if (!live.current) return;
      if (r.ok && r.body) { setData(r.body); setFailed(false); setLocalOnly(false); }
      else if (refusedOverLink(r)) { setData(null); setFailed(false); setLocalOnly(true); }
      else setFailed(true);
    }, () => { if (n !== asked.current) return newest.current; if (live.current) setFailed(true); });
    newest.current = read;
    return read;
  };
  useEffect(() => { live.current = true; reload(); return () => { live.current = false; }; }, []);
  if (localOnly) return html`<${LocalOnly} />`;
  return html`<div class="agend-connectors">
    <section class="card agend-connectors-intro"><p>${ct("hint")}</p><p class="note">${ct("restart")}</p>
      <div class="row"><button type="button" class="btn btn-primary" disabled=${!data} onClick=${() => { setMode("add"); setNotice(""); }}>${ct("add")}</button>
        <button type="button" class="btn" disabled=${!data} onClick=${() => { setMode("import"); setNotice(""); }}>${ct("import")}</button></div>
      ${notice ? html`<p role="status" class="note">${notice}</p>` : null}</section>
    ${mode === "add" ? html`<${ServerForm} onDone=${() => { setMode(""); reload(); }} onCancel=${() => setMode("")} />` : null}
    ${mode === "import" ? html`<${ImportFlow} onDone=${(text) => { setMode(""); setNotice(text); reload(); }} onCancel=${() => setMode("")} />` : null}
    ${failed ? html`<p class="feedback error" role="alert">${ct("err_failed")}</p>`
      : !data ? html`<${Skeleton} variant="form" lines=${4} />`
      : data.servers.length ? data.servers.map((s) => html`<${ServerCard} key=${s.id} server=${s} agents=${data.agents} reload=${reload} />`)
      : html`<p class="note">${ct("empty")}</p>`}
  </div>`;
}
