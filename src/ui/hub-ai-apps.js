/** Person-owned app connections. All authority remains in the Hub; names are display data. */
import {html,useEffect,useMemo,useRef,useState} from "/assets/app-html.js";
import {lang,register,t} from "/assets/app-i18n.js";
register("hubGateway",{
  "en": {
    "gateway": "Allow members to connect external agents",
    "bridge": "Connect {0} to this Hub?",
    "chooseAgents": "Choose agents to connect",
    "reportState": "Report whether the agent is busy, idle or paused",
    "bridgePrivacy": "When someone mentions an agent, its app receives the question, room name and sender’s name. The Hub can’t control what the agent does on your computer."
  },
  "zh-TW": {
    "gateway": "允許成員連接外部 Agent",
    "bridge": "要將 {0} 連接到這個 Hub 嗎？",
    "chooseAgents": "選擇要連接的 Agent",
    "reportState": "回報 Agent 正在忙碌、閒置或暫停",
    "bridgePrivacy": "有人提及 Agent 時，它的 App 會收到問題、房間名稱和傳送者姓名。Hub 無法控制 Agent 在你電腦上做什麼。"
  }
});
// M-4795 (#5496): the owner's answer rules for an external agent. Instructions the bridge puts before each question;
// the Hub can't enforce them, and askers never see them.
register("hubAnswerRules",{
  "en": {
    "label": "Answer rules for {0}",
    "help": "Your agent reads these before each question from a Hub room. They are instructions to the agent, not enforcement: the Hub only sees the question and the answer, and who may ask and your approval still apply. People who ask can't see them. Up to 2,000 characters.",
    "saved": "Saved. They apply from the next question.",
    "cleared": "Cleared. Questions now go without rules.",
    "placeholder": "For example: if someone asks about a bug, say it's being worked on and the expected version. Never give dates.",
    "stale": "These rules were changed somewhere else. Your text is still in the box: press Save to replace that version.",
    "staleReload": "These rules were changed somewhere else. Copy your text, reload the page and try again."
  },
  "zh-TW": {
    "label": "{0} 的回答規則",
    "help": "你的 Agent 每次收到 Hub 房間的問題前，會先讀這些規則。這是給 Agent 的指示，不是強制限制。Hub 只看得到問題和回答，誰可以提問和你的核准設定照常有效。提問的人看不到這些規則。最多 2,000 個字元。",
    "saved": "已儲存，從下一個問題開始套用。",
    "cleared": "已清除，之後的問題不附規則。",
    "placeholder": "例如：有人問到 bug 時，可以說正在處理和預計的版本，但不要給日期。",
    "stale": "這些規則已在其他地方變更。你輸入的內容還在框裡，按「儲存」就會取代那個版本。",
    "staleReload": "這些規則已在其他地方變更。請先複製你輸入的內容，重新載入頁面後再試一次。"
  }
});
import {hubConnectorPrompt} from "/assets/connector-prompt.js";
import {SubjectPicker,subjectText} from "./hub-subject-picker.js";
import {ha} from "./hub-ai-apps-strings.js";
import { assetUrl } from "/assets/asset-url.js";
import { pasteText } from "./hub-people-paste.js";
import { AdGroupsNote } from "./hub-ad-groups-note.js";
/* M-4181 (Lumen, the leader's copy): the list card says what it lists. Its own namespace — a new key is
   never added to the shared hub-ai-apps-strings.js, which an open tab may hold from the release before. */
register("hubAppsList",{en:{connected:"Connected apps"},"zh-TW":{connected:"已連接的 App"}});

/* M-5977: the browser sign-in is the person's step, and each app starts it its own way. The AI adds the server, stops and
   says that step. `codex mcp add --url` starts the sign-in by itself and waits (0.180.0), so Codex edits its config file.
   Own namespace for the same reason; the server's name is the one in hubConnectorPrompt's config. */
register("hubAppSetup",{
  en:{
    claude:"Connect Claude Code to my Hub: add the remote HTTP MCP server below for all my projects (user scope). This setting is all it needs, and the certificate is checked as usual. Don't start the sign-in or wait for it, because only I can do it in the browser. Once the server is added, stop and tell me to do this: start a new Claude Code session, type /mcp, select agend_hub, choose Authenticate, then sign in to the Hub in the browser and press Allow.",
    codex:"Connect Codex to my Hub: add the remote HTTP MCP server below to ~/.codex/config.toml and keep everything else in that file. This setting is all it needs, and the certificate is checked as usual. Don't run codex mcp add or codex mcp login, because both wait for a browser sign-in that only I can do. Once the server is added, stop and tell me to do this: run codex mcp login agend_hub in a terminal, sign in to the Hub in the browser and press Allow, then start a new Codex session. In the Codex app, I restart it and choose Authenticate under Settings → MCP servers instead."
  },
  "zh-TW":{
    claude:"請把 Claude Code 連接到我的 Hub：把下方的遠端 HTTP MCP 伺服器加到我的所有專案（user scope）。只需要這一段設定，連接時照常檢查憑證。不要自己開始登入，也不要等待登入完成，因為只有我能在瀏覽器裡登入。加入伺服器後就停下來，請我做這些事：開一個新的 Claude Code 對話，輸入 /mcp，選 agend_hub，再選 Authenticate，然後在瀏覽器登入 Hub 並按「允許」。",
    codex:"請把 Codex 連接到我的 Hub：把下方的遠端 HTTP MCP 伺服器加到 ~/.codex/config.toml，並保留檔案裡的其他內容。只需要這一段設定，連接時照常檢查憑證。不要執行 codex mcp add 或 codex mcp login，因為兩者都會等待瀏覽器登入，而只有我能登入。加入伺服器後就停下來，請我做這些事：在終端機執行 codex mcp login agend_hub，在瀏覽器登入 Hub 並按「允許」，再開一個新的 Codex 對話。如果我用的是 Codex App，就改為重新啟動 App，再到 Settings → MCP servers 選 Authenticate。"
  }
});
/** The words of an app's setup prompt: its own sign-in steps where we know them, the general ones otherwise. */
export const setupWords=app=>key=>key==="prompt"&&(app==="claude"||app==="codex")?t(`hubAppSetup.${app}`):ha(key);

/* M-4806 (#5496) + M-4850 (#5559), #5877: how to connect an external agent (Orca or herdr) through the bridge,
   in its own namespace for the same reason. */
register("hubOrcaCard",{
  en:{
    title:"Connect an external agent (Orca / herdr)",
    lead:"An agent in Orca or herdr can answer @mentions in rooms through a bridge on your computer. It only answers: it can’t read rooms, post or change anything on the Hub.",
    safety:"Neither Orca nor herdr limits what the agent does with these questions, so connect a dedicated agent that is read-only or sandboxed.",
    install:"Install the bridge.",
    off:"This is off for your account on this Hub. A Hub administrator can turn it on in Administration → Features → AI apps.",
    openSettings:"Open AI apps settings",
    kind:"Which agent do you want to connect?",
    chat:"Orca chat",
    terminal:"Orca terminal",
    herdr:"herdr",
    findChat:"Find the agent. Look for an entry with kind \"chat\" and copy its address (it starts with orca_session_id:).",
    findTerminal:"Find the agent's terminal and copy its handle (it starts with term_).",
    findHerdr:"Find the agent and copy its pane ID, such as w1:p1, or its name.",
    windows:"On Windows, use orca.exe instead of orca-ide.",
    login:"Log in, then approve in your browser. Replace Helper with the name the room will see, and the part after = with what you copied.",
    loginTerminal:"Open a new Orca terminal for the bridge. Log in there, then approve in your browser. Replace Helper with the name the room will see, and the part after = with what you copied.",
    run:"Start the bridge and keep it running.",
    runTerminal:"Start the bridge in that same terminal and keep it running.",
    admin:"Members can connect an agent from Orca or herdr through a bridge on their own computer. It only answers @mentions, in rooms where a room manager allows it.",
    adminSteps:"See the steps in My AI apps",
    adminFirst:"Turn on \"Let people connect their own AI apps\" first.",
    room:"Then ask a room manager to allow the agent in the room’s settings, under External agents.",
    instruct:"For Orca terminal agents, add this to the agent’s instructions in Orca:",
    needs:"Needs Linux or Windows, Node.js 22.13 or later, Orca or herdr, and a desktop keyring (or Windows DPAPI).",
    guide:"Read the full guide",
    copy:"Copy",
    copyStep:"Copy step {0}",
    copyFailed:"Couldn't copy. Select the text and copy it yourself."
  },
  "zh-TW":{
    title:"連接外部 Agent（Orca / herdr）",
    lead:"Orca 或 herdr 裡的 Agent 可以透過你電腦上的 bridge，回答房間裡對它的 @ 提及。它只會回答，不能讀房間、不能在房間發言，也不能變更 Hub 上的任何東西。",
    safety:"Orca 和 herdr 都不會限制 Agent 如何處理這些問題，所以請連接專用的唯讀或沙盒 Agent。",
    install:"安裝 bridge。",
    off:"這個 Hub 尚未對你的帳號開放這項功能。Hub 管理員可以在「管理 → 功能 → AI\u00a0App」中開啟。",
    openSettings:"開啟 AI App 設定",
    kind:"你要連接哪一種 Agent？",
    chat:"Orca 聊天",
    terminal:"Orca 終端機",
    herdr:"herdr",
    findChat:"找出 Agent。在結果中找 kind 為 \"chat\" 的項目，複製它以 orca_session_id: 開頭的位址。",
    findTerminal:"找出 Agent 所在的終端機，複製它以 term_ 開頭的 handle。",
    findHerdr:"找出 Agent，複製它的 pane ID（例如 w1:p1）或名稱。",
    windows:"在 Windows 上，請用 orca.exe 代替 orca-ide。",
    login:"登入，然後在瀏覽器中核准。把 Helper 換成房間裡要顯示的名稱，= 後面換成你剛才複製的內容。",
    loginTerminal:"為 bridge 開一個新的 Orca 終端機，在裡面登入，然後在瀏覽器中核准。把 Helper 換成房間裡要顯示的名稱，= 後面換成你剛才複製的內容。",
    run:"啟動 bridge，並讓它持續執行。",
    runTerminal:"在同一個終端機中啟動 bridge，並讓它持續執行。",
    admin:"成員可以透過自己電腦上的 bridge，連接 Orca 或 herdr 的 Agent。它只會在房間管理員允許的房間裡回答 @ 提及。",
    adminSteps:"到「我的 AI App」查看步驟",
    adminFirst:"請先開啟「允許成員連接自己的 AI App」。",
    room:"接著請房間管理員在房間設定的「外部 Agent」裡允許這個 Agent。",
    instruct:"若使用 Orca 終端機型 Agent，把這段加到 Orca 中這個 Agent 的指示：",
    needs:"需要 Linux 或 Windows、Node.js 22.13 以上版本、Orca 或 herdr，以及桌面金鑰圈（或 Windows DPAPI）。",
    guide:"閱讀完整指南",
    copy:"複製",
    copyStep:"複製步驟 {0}",
    copyFailed:"無法複製。請選取文字自行複製。"
  }
});
/** M-4806: the bridge's `--hub`: this Hub's own HTTPS origin (the MCP resource is `<origin>/mcp`); "" when it isn't one. */
export function bridgeHub(address){try{const u=new URL(String(address||""));return u.protocol==="https:"?u.origin:"";}catch{return "";}}
/** #5877: the kinds of agent the bridge connects: how to find one, and what its address looks like. An Orca terminal agent's
 *  bridge logs in and runs inside a terminal of its own (drivers/orca.js ready()). */
const BRIDGE_AGENTS=Object.freeze({
 chat:{find:["findChat","orca-ide agent list --json"],address:"orca_session_id:<id>",login:"login",run:"run",driver:""},
 terminal:{find:["findTerminal","orca-ide terminal list --json"],address:"<terminal handle>",login:"loginTerminal",run:"runTerminal",driver:""},
 herdr:{find:["findHerdr","herdr agent list"],address:"<pane ID or name>",login:"login",run:"run",driver:" --driver herdr"}
});
export const BRIDGE_KINDS=Object.freeze(Object.keys(BRIDGE_AGENTS));
/** The steps with this Hub's address, in the guide's words: [text key, command]. */
export function bridgeSteps(hub,kind){
 const a=BRIDGE_AGENTS[kind];
 return [["install","npm install -g @songsid/agendhub-bridge@next"],a.find,
  [a.login,`agendhub-bridge login${a.driver} --hub ${hub} --agent "Helper=${a.address}"`],
  [a.run,`agendhub-bridge run${a.driver} --hub ${hub}`]];
}
export const BRIDGE_INSTRUCTION="When you get an orchestration notice, run orca-ide orchestration check, then answer with orca-ide orchestration reply --id <id> and keep the subject unchanged.";
/** The full guide (#5877): the README of the bridge version `@next` installs. npm's own page shows the older `latest`'s.
 *  A test holds the version to packages/agendhub-bridge/package.json. */
export const BRIDGE_VERSION="0.1.0-alpha.4";
const BRIDGE_GUIDE=`https://github.com/songsid/AgEnD/blob/bridge-v${BRIDGE_VERSION}/packages/agendhub-bridge/README.md`;
/** M-4808 (Lumen): a command's words, each kept whole (it breaks between words, never at a hyphen inside "orca-ide";
 *  a word longer than the line still wraps inside itself). An option and its value ("--driver herdr") stay together too.
 *  The spaces stay text: what shows is what Copy copies. */
const words=text=>String(text).split(/ (?!herdr$|herdr )/).flatMap((w,i)=>i?[" ",html`<span class="hub-bridge-word">${w}</span>`]:[html`<span class="hub-bridge-word">${w}</span>`]);
/** #5877: My AI apps also says that this exists while it is off for this person (M-5463, the project owner's decision). M-4806 hid it. */
export const SHOW_EXTERNAL_WHEN_OFF=true;
/** The card while it is off: what it is and who can turn it on. No command and no Copy: they wouldn't work yet. */
export function ExternalAgentOffCard({admin}){
 return html`<section class="card hub-bridge-card hub-bridge-off"><h3>${t("hubOrcaCard.title")}</h3><p class="note">${t("hubOrcaCard.lead")}</p><p>${t("hubOrcaCard.off")}</p>
  ${admin?html`<div class="hub-app-actions"><a class="btn hub-app-button" href="/ui/hub/admin?view=ai-apps">${t("hubOrcaCard.openSettings")}</a></div>`:null}</section>`;
}
/** #5877: a sentence that names Orca's command: the name never breaks at its hyphen (a phone cut "orca-ide" in two). */
const named=text=>text.split(/(orca-ide|orca\.exe)/).map((part,i)=>i%2?html`<span class="hub-bridge-name">${part}</span>`:part);
function ExternalAgentCard({address}){
 const hub=bridgeHub(address),[kind,setKind]=useState("chat"),[note,setNote]=useState({at:-1,text:""}),[live,setLive]=useState(""),timer=useRef(0);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 if(!hub)return null;
 // M-4811 (Lumen): the live region is emptied, then given the result a moment later, so a second Copy (the same words)
 // is announced again. A failed copy says the card's own line (the command sits by it), never the shared one.
 const copy=async(text,at)=>{let said;try{await navigator.clipboard.writeText(text);said=ha("copied");}catch{said=t("hubOrcaCard.copyFailed");}
  setNote({at,text:said});setLive("");clearTimeout(timer.current);timer.current=setTimeout(()=>setLive(said),100);};
 // M-4808 (Lumen): the result shows by the pressed Copy (on a phone the card's end was a screen away); one live region
 // at the card's end still says it to a screen reader.
 const line=(text,label,at)=>html`<div class="hub-bridge-line"><code>${words(text)}</code><button type="button" class="btn btn-sm hub-app-button" aria-label=${label} onClick=${()=>copy(text,at)}>${t("hubOrcaCard.copy")}</button>
  ${note.at===at?html`<small class="note hub-bridge-done" aria-hidden="true">${note.text}</small>`:null}</div>`;
 const steps=bridgeSteps(hub,kind);
 return html`<section class="card hub-bridge-card"><h3>${t("hubOrcaCard.title")}</h3><p class="note">${t("hubOrcaCard.lead")}</p>
  <p class="note hub-bridge-safety">${t("hubOrcaCard.safety")}</p>
  <label class="field"><span>${t("hubOrcaCard.kind")}</span><select value=${kind} onChange=${e=>{setKind(e.target.value);setNote({at:-1,text:""});}}>${BRIDGE_KINDS.map(k=>html`<option value=${k}>${t("hubOrcaCard."+k)}</option>`)}</select></label>
  <ol class="hub-bridge-steps">${steps.map(([key,command],i)=>html`<li key=${key}><span>${t("hubOrcaCard."+key)}</span>${line(command,t("hubOrcaCard.copyStep",i+1),i)}${
    command.startsWith("orca-ide ")?html`<small class="note hub-bridge-windows">${named(t("hubOrcaCard.windows"))}</small>`:null}</li>`)}
   <li class="hub-bridge-room">${t("hubOrcaCard.room")}</li></ol>
  ${kind==="terminal"?html`<p>${t("hubOrcaCard.instruct")}</p>${line(BRIDGE_INSTRUCTION,t("hubOrcaCard.copy"),steps.length)}`:null}
  <p class="note">${t("hubOrcaCard.needs")}</p>
  <p><a href=${BRIDGE_GUIDE} target="_blank" rel="noopener noreferrer">${t("hubOrcaCard.guide")}</a></p>
  <p class="sr-only" role="status">${live}</p></section>`;
}

/* M-4254: opening room files, in its own namespace for the same reason. */
register("hubAppFiles",{en:{read:"Open files in those rooms",write:"Upload files to those rooms",egress:"Files it opens go to your AI app and its provider too."},
 "zh-TW":{read:"開啟這些房間裡的檔案",write:"上傳檔案到這些房間",egress:"它開啟的檔案也會交給你的 AI App 與它的服務商。"}});

export const APP_SCOPES=Object.freeze(["rooms:read","rooms:post","agents:ask","files:read","files:write"]);
const gatewayScopes=["agents:answer","agents:state"];
const keys={"agents:answer":"inbox","rooms:read":"read","rooms:post":"post","agents:ask":"ask"};
const scopeLabel=scope=>scope==="agents:state"?t("hubGateway.reportState"):scope==="files:read"?t("hubAppFiles.read"):scope==="files:write"?t("hubAppFiles.write"):ha(keys[scope]);
const styles=new WeakMap();
export function linkHubAppsCss(doc=typeof document==="undefined"?null:document){
 if(!doc?.head)return Promise.resolve(false);if(styles.has(doc))return styles.get(doc);
 const loaded=new Promise(resolve=>{const link=doc.createElement("link");link.setAttribute("rel","stylesheet");link.setAttribute("href",assetUrl("/assets/hub-ai-apps.css"));link.setAttribute("data-hub-apps-css","1");
  link.addEventListener("load",()=>resolve(true),{once:true});link.addEventListener("error",()=>{link.remove();styles.delete(doc);resolve(false);},{once:true});doc.head.appendChild(link);});styles.set(doc,loaded);return loaded;
}
function useStyle(){const[ready,setReady]=useState(null),[retry,setRetry]=useState(0);useEffect(()=>{let live=true;linkHubAppsCss().then(r=>{if(live)setReady(r);});return()=>{live=false;};},[retry]);return[ready,()=>setRetry(n=>n+1)];}
function StyleWait({ready,retry}){return html`<p role="status">${ha(ready===false?"styleFailed":"loading")}</p>${ready===false?html`<button class="btn hub-app-button" type="button" onClick=${retry}>${ha("retry")}</button>`:null}`;}
function useLife(client,key){const epoch=useRef(0),identity=useRef({client,key});if(identity.current.client!==client||identity.current.key!==key){epoch.current++;identity.current={client,key};}
 useEffect(()=>{const off=client.onSignedOut?.(()=>{epoch.current++;});return()=>{epoch.current++;off?.();};},[client,key]);return epoch;}
function useRead(client,method,arg,scope){
 const[slot,setSlot]=useState(null),[revision,setRevision]=useState(0),epoch=useRef(0),identity=useMemo(()=>({}),[client,method,arg,scope]);
 useEffect(()=>{let live=true;const mine=++epoch.current;setSlot({identity,value:null});Promise.resolve().then(()=>client[method](scope,arg)).then(out=>{if(live&&mine===epoch.current)setSlot({identity,value:out});},()=>{if(live&&mine===epoch.current)setSlot({identity,value:{ok:false}});});
  const off=client.onSignedOut?.(()=>{epoch.current++;setSlot({identity,value:{ok:false,status:401}});});return()=>{live=false;epoch.current++;off?.();};},[identity,revision]);
 return[slot?.identity===identity?slot.value:null,()=>setRevision(n=>n+1)];
}
const errorText=r=>ha(r?.status===401?"signInAgain":r?.status===403?"denied":r?.status===400?"expired":"failed");
function ReadError({value,retry}){return html`<p class="err" role="alert">${errorText(value)}</p><button class="btn hub-app-button" type="button" onClick=${retry}>${ha("retry")}</button>`;}
export function appReturnUrl(value){try{const u=new URL(value);return !u.username&&!u.password&&!u.hash&&(u.protocol==="https:"||u.protocol==="http:"&&["127.0.0.1","[::1]","localhost"].includes(u.hostname))?u.href:null;}catch{return null;}}
export function appDestination(origin){try{const u=new URL(origin);if(u.origin!==origin||!appReturnUrl(origin))return null;return u.origin;}catch{return null;}}
export function AppConsentPage({client,request,person,returnTo=url=>location.assign(url)}){
 const scope=useMemo(()=>client.aiAppsScope?.(),[client]),[view,reload]=useRead(client,"appConsent",request,scope),[scopes,setScopes]=useState([]),[busy,setBusy]=useState(false),[error,setError]=useState(""),life=useLife(client,request),[ready,retry]=useStyle();
 const [agents,setAgents]=useState([]),gateway=Array.isArray(view?.agents);
 const destination=appDestination(view?.redirectOrigin);
 const offered=JSON.stringify(view?.scopes||[]);useEffect(()=>{setAgents([]);setScopes(gateway?gatewayScopes:APP_SCOPES.filter(scope=>view?.scopes?.includes(scope)));setError("");},[request,offered]);
 useEffect(()=>{setBusy(false);setError("");},[request]);
 const finish=async cancel=>{if(busy||!cancel&&(!scopes.length||!destination||gateway&&!agents.length))return;const mine=life.current;setBusy(true);setError("");let out;try{out=await client.saveAppConsent(scope,request,cancel?{cancel:true}:gateway?{scopes,agents}:{scopes});}catch{out={ok:false};}
  if(mine!==life.current)return;setBusy(false);const target=out.ok&&appReturnUrl(out.location);if(target)returnTo(target);else setError(out.ok?ha("invalidReturn"):errorText(out));};
 return html`<div class="s-section-layout hub-ai-apps"><section class="card"><h2>${view?.ok?(gateway?t("hubGateway.bridge",view.name):ha("consentTitle",view.name)):ha("consentHeading")}</h2>
  ${!ready?html`<${StyleWait} ready=${ready} retry=${retry}/>`:view===null?html`<p role="status">${ha("loading")}</p>`:!view.ok?html`<${ReadError} value=${view} retry=${reload}/>`:html`
   ${gateway?html`<p>${t("hubGateway.bridgePrivacy")}</p>
   <fieldset><legend>${t("hubGateway.chooseAgents")}</legend>${view.agents.map(a=>html`<label class="check" key=${a.ref}><input type="checkbox" checked=${agents.includes(a.ref)} disabled=${busy} onChange=${e=>setAgents(e.target.checked?[...agents,a.ref]:agents.filter(r=>r!==a.ref))}/><span>${[a.name,a.tool,a.intro].filter(Boolean).join(" · ")}</span></label>`)}</fieldset>`:html`<p>${ha("consentLead",view.name,person||"")}</p>`}<p class="note">${ha("unverified")}</p>
   <div class="hub-app-destination"><strong>${ha(destination?.startsWith("http:")?"localReturn":"returnLabel")}</strong><p>${destination||ha("invalidReturn")}</p><p class="note">${ha("returnWarning")}</p></div>
   ${APP_SCOPES.filter(scope=>view.scopes.includes(scope)).map(scope=>html`<label class="check" key=${scope}><input type="checkbox" data-app-scope=${scope} checked=${scopes.includes(scope)} disabled=${busy} onChange=${e=>setScopes(old=>e.target.checked?[...old,scope]:old.filter(x=>x!==scope))}/><span>${scopeLabel(scope)}</span></label>`)}
   ${gateway?gatewayScopes.map(key=>html`<label class="check"><input type="checkbox" disabled checked/><span>${scopeLabel(key)}</span></label>`):html`<label class="check"><input type="checkbox" disabled=${true} checked=${false}/><span>${ha("inbox")} · ${ha("later")}</span></label>`}
   <p class="note">${ha("noAdmin")}</p><p class="note">${ha("privacy")}</p>${view.scopes.includes("files:read")?html`<p class="note">${t("hubAppFiles.egress")}</p>`:null}${!scopes.length?html`<p class="note">${ha("chooseScope")}</p>`:null}
   <div class="hub-app-actions"><button type="button" class="btn btn-primary hub-app-button" disabled=${busy||!scopes.length||!destination||gateway&&!agents.length} onClick=${()=>finish(false)}>${ha("allow")}</button><button type="button" class="btn hub-app-button" disabled=${busy} onClick=${()=>finish(true)}>${ha("cancel")}</button></div>`}
   ${error?html`<p class="err" role="alert">${error}</p>`:null}</section></div>`;
}
/** M-4181: the manual text shows whole — its config block's last line too (7 rows cut Claude Code's JSON after `"agend_hub": {`); two rows spare. M-5977: a long line counts the rows it wraps to (about 60 columns; a CJK character takes two). */
const rowsOf=line=>Math.max(1,Math.ceil([...line].reduce((n,c)=>n+(c>"\u2e7f"?2:1),0)/60));
export const manualRows=text=>Math.max(7,String(text||"").split("\n").reduce((n,line)=>n+rowsOf(line),0)+2);
function SetupCard({address}){
 const[app,setApp]=useState("claude"),[note,setNote]=useState("");const prompt=hubConnectorPrompt(address,app,setupWords(app));
 const copy=async text=>{try{await navigator.clipboard.writeText(text);setNote(ha("copied"));}catch{setNote(ha("copyFailed"));}};
 return html`<section class="card"><h3>${ha("connectTitle")}</h3><p class="note">${ha("connectLead")}</p>
  <label class="field"><span>${ha("address")}</span><input type="url" readonly=${true} value=${address||""}/></label><div class="hub-app-actions"><button type="button" class="btn btn-primary hub-app-button" disabled=${!prompt} onClick=${()=>copy(address)}>${ha("copyAddress")}</button></div>
  <label class="field"><span>${ha("appChoice")}</span><select value=${app} onChange=${e=>setApp(e.target.value)}>${["claude","codex","generic"].map(key=>html`<option value=${key}>${ha(key)}</option>`)}</select></label>
  <p class="note">${app==="generic"?ha("genericHint"):ha("promptHint",ha(app))}</p>
  ${app!=="generic"?html`<div class="hub-app-actions"><button type="button" class="btn hub-app-button" disabled=${!prompt} onClick=${()=>copy(prompt)}>${ha("copyPrompt")}</button></div>`:null}<p class="note" role="status">${note}</p>
  <details class="s-ui-disclosure" open=${note===ha("copyFailed")?true:undefined}><summary>${ha("manual")}</summary><div class="s-disclosure-body"><textarea readonly=${true} rows=${manualRows(prompt)} aria-label=${ha("config")} value=${prompt}/></div></details></section>`;
}
export function appConnectionDates(connected,lastUsed,now=Date.now()){
 const locale=lang()==="zh-TW"?"zh-TW":"en-GB",at=Number(connected),last=Number(lastUsed);
 const date=Number.isFinite(at)?new Intl.DateTimeFormat(locale,{day:"numeric",month:"short"}).format(at):ha("unknown");
 const seconds=Math.max(0,(now-last)/1000),rtf=new Intl.RelativeTimeFormat(lang()==="zh-TW"?"zh-TW":"en",{numeric:"always"});
 const relative=!Number.isFinite(last)?ha("unknown"):seconds<60?ha("justNow"):seconds<3600?rtf.format(-Math.floor(seconds/60),"minute"):seconds<86400?rtf.format(-Math.floor(seconds/3600),"hour"):rtf.format(-Math.floor(seconds/86400),"day");
 return ha("dates",date,relative);
}
/** M-4795: one external agent's answer rules. `version` is the one this editor read; a save from a stale page gets 409.
 *  No separate Clear (Lumen): emptying the box and saving clears, so a misclick can't wipe stored rules.
 *  M-4797: the help is shown once per app (`helpId`). A stale save reads the current rules in place and keeps the typed text
 *  (a page reload would empty the box), so pressing Save again replaces that version on purpose. */
async function currentRules(client,scope,agentId){
 try{const out=await client.aiApps(scope);if(!out?.ok)return null;
  for(const app of out.apps||[])for(const agent of app.agents||[])if(agent.id===agentId)return agent.answerRules||{text:"",version:0};}catch{}
 return null;
}
function AnswerRules({client,scope,agent,helpId}){
 const saved=agent.answerRules||{text:"",version:0},[text,setText]=useState(saved.text),[version,setVersion]=useState(saved.version),[stored,setStored]=useState(saved.text),[busy,setBusy]=useState(false),[note,setNote]=useState(""),[warn,setWarn]=useState(false),life=useLife(client,agent.id);
 useEffect(()=>{setText(saved.text);setStored(saved.text);setVersion(saved.version);setNote("");setWarn(false);},[agent.id,saved.version]);
 // The box stays busy through a 409's read of the current rules (agy), so a second Save can't race it with the old version.
 const done=(value,isWarning=false)=>{setNote(value);setWarn(isWarning);setBusy(false);};
 const save=async()=>{if(busy||text===stored)return;const mine=life.current;setBusy(true);setNote("");setWarn(false);let out;try{out=await client.saveAnswerRules(scope,agent.id,{text,version});}catch{out={ok:false};}
  if(mine!==life.current)return;
  if(out.ok&&out.answerRules){setText(out.answerRules.text);setStored(out.answerRules.text);setVersion(out.answerRules.version);done(t(out.answerRules.text?"hubAnswerRules.saved":"hubAnswerRules.cleared"));}
  else if(out?.status===409){const now=await currentRules(client,scope,agent.id);if(mine!==life.current)return;
   if(!now)done(t("hubAnswerRules.staleReload"),true);
   else{setStored(now.text);setVersion(now.version);
    // The other save already holds exactly what is in the box: nothing to replace (agy).
    if(now.text===text)done(t(now.text?"hubAnswerRules.saved":"hubAnswerRules.cleared"));else done(t("hubAnswerRules.stale"),true);}}
  else done(errorText(out));};
 const id="hub-answer-rules-"+agent.id,locale=lang()==="zh-TW"?"zh-TW":"en-GB";
 return html`<div class="hub-answer-rules"><label for=${id}><strong>${t("hubAnswerRules.label",agent.name)}</strong></label>
  <textarea id=${id} rows="4" maxlength="2000" value=${text} placeholder=${t("hubAnswerRules.placeholder")} disabled=${busy} aria-describedby=${helpId+" "+id+"-count"} onInput=${e=>setText(e.target.value)}></textarea>
  <small class="note hub-answer-rules-count" id=${id+"-count"}>${text.length.toLocaleString(locale)} / ${(2000).toLocaleString(locale)}</small>
  <div class="hub-app-actions"><button type="button" class="btn btn-primary hub-app-button" disabled=${busy||text===stored} onClick=${save}>${ha("save")}</button></div>
  <p class=${"note"+(warn?" hub-answer-rules-warn":"")} role="status">${note}</p></div>`;
}
export function MyAiAppsPage({client,admin=false}){
 const scope=useMemo(()=>client.aiAppsScope?.(),[client]),[view,reload]=useRead(client,"aiApps",undefined,scope),[busy,setBusy]=useState(null),[note,setNote]=useState(""),life=useLife(client),[ready,retry]=useStyle();
 const disconnect=async id=>{if(busy)return;const mine=life.current;setBusy(id);let out;try{out=await client.disconnectAiApp(scope,id);}catch{out={ok:false};}if(mine!==life.current)return;setBusy(null);setNote(out.ok?ha("disconnected"):errorText(out));if(out.ok)reload();};
 return html`<div class="s-section-layout hub-ai-apps" aria-busy=${ready===null||view===null?"true":undefined}>${!ready?html`<section class="card"><${StyleWait} ready=${ready} retry=${retry}/></section>`:view===null?html`<section class="card"><p role="status">${ha("loading")}</p></section>`:!view.ok?html`<section class="card"><${ReadError} value=${view} retry=${reload}/></section>`:html`
  ${/* M-4052 (Sentinel's M-4048 #8): while this account may not connect an app, no setup steps or copy actions (a copied
     prompt read as "ready to use"); the reason and the existing connections stay, and the steps come back once allowed. */ ""}
  ${view.available===false?html`<section class="card"><p role="status">${ha("denied")}</p></section>`:html`<${SetupCard} address=${view.address}/>`}
  ${/* M-4806: the steps only when the admin allows external agents and this person may connect apps (the server's
     externalAgents); otherwise what it is and who can turn it on. A Hub that doesn't report it shows neither. */
    view.available!==false&&view.externalAgents===true?html`<${ExternalAgentCard} address=${view.address}/>`
    :SHOW_EXTERNAL_WHEN_OFF&&view.externalAgents===false?html`<${ExternalAgentOffCard} admin=${admin}/>`:null}
  <section class="card"><h3>${t("hubAppsList.connected")}</h3><p class="note">${ha("idle")}</p>${view.apps?.length?html`<ul class="hub-app-list">${view.apps.map(app=>html`<li class="s-row hub-app-entry" key=${app.id}><div class="hub-app-row"><strong>${app.name}</strong><small class="note">${appConnectionDates(app.connectedAt,app.lastUsedAt)}</small><small>${ha("may",[...APP_SCOPES,...gatewayScopes].filter(scope=>app.scopes?.includes(scope)).map(scopeLabel).join(" · "))}</small></div><button type="button" class="btn hub-app-button hub-app-disconnect" disabled=${busy!==null} onClick=${()=>disconnect(app.id)}>${ha("disconnect")}</button>${app.agents?.length?html`<p class="note hub-answer-rules-help" id=${"hub-answer-rules-help-"+app.id}>${t("hubAnswerRules.help")}</p>`:null}${(app.agents||[]).map(agent=>html`<${AnswerRules} key=${agent.id} client=${client} scope=${scope} agent=${agent} helpId=${"hub-answer-rules-help-"+app.id}/>`)}</li>`)}</ul>`:html`<p>${ha("empty")}</p>`}<p role="status" class="note">${note}</p></section>`}</div>`;
}
export function AiAppsAdminCard({client}){
 return html`<${AudienceAdminCard} client=${client}/>`;
}

const adminStepsLink=()=>html`<p class="hub-external-steps"><a href="/ui/hub/exposures?section=ai-apps">${t("hubOrcaCard.adminSteps")}</a></p>`;
/** Prism (#5883): My AI apps has the steps only for a person who may connect apps, and an administrator can be outside the
 *  chosen people. The same personal answer that page reads decides: the link to the steps, or the full guide. */
function ExternalStepsLink({client,scope}){
 const[mine]=useRead(client,"aiApps",undefined,scope);
 return mine===null?null:mine.ok&&mine.externalAgents===true?adminStepsLink():html`<p class="hub-external-steps"><a href=${BRIDGE_GUIDE} target="_blank" rel="noopener noreferrer">${t("hubOrcaCard.guide")}</a></p>`;
}
export function AudienceAdminCard({client, policy = null, words = ha}){
 const name = policy ? "hubPreviewShareAllowed" : "hubAppAllowed";
 const methods = policy || { scope: "aiAppsScope", settings: "aiAppsSettings", save: "saveAiAppsSettings",
  search: "searchAiAppSubjects", resolve: "resolveAiAppPeople" };
 const scope=useMemo(()=>client[methods.scope]?.(),[client]),[view,reload]=useRead(client,methods.settings,undefined,scope),[draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[note,setNote]=useState(""),life=useLife(client),[ready,retry]=useStyle();
 const fromView=()=>({...(view.gateway?{gateway:true}:{}),revision:view.revision,enabled:view.enabled,everyone:view.everyone,subjects:view.subjects||[],...(view.maxMinutes?{maxMinutes:view.maxMinutes}:{})});
 useEffect(()=>{if(view?.ok)setDraft(fromView());},[view]);
 const changed=!!view?.ok&&!!draft&&JSON.stringify(draft)!==JSON.stringify(fromView());   // M-5831: people added or taken out with a button, not saved: no reload by itself
 const search=useMemo(()=>(kind,q)=>client[methods.search](scope,kind,q),[client,scope,methods.search]);
 const pick=(kind,row)=>{const id=kind==="person"?`${row.person?.realm}/${row.person?.objectId}`:kind==="team"?row.id:row.objectId,name=row.name||row.displayName||row.cn||row.login;
  setDraft(old=>old.subjects.some(s=>s.kind===kind&&s.id===id)?old:{...old,subjects:[...old.subjects,{kind,id,name}]});};
 const save=async()=>{if(busy||!draft)return;const mine=life.current;setBusy(true);let out;try{out=await client[methods.save](scope,draft);}catch{out={ok:false};}if(mine!==life.current)return;setBusy(false);setNote(out.ok?ha("saved"):errorText(out));if(out.ok)reload();};
 return html`<section class="card hub-ai-apps" data-unsaved=${changed?"true":undefined} id=${policy?undefined:"hub-admin-ai-apps"}><h3>${words("adminTitle")}</h3>${!ready?html`<${StyleWait} ready=${ready} retry=${retry}/>`:view===null?html`<p role="status">${ha("loading")}</p>`:!view.ok?html`<${ReadError} value=${view} retry=${reload}/>`:draft?html`
  <label class="check"><input class="s-ui-toggle" type="checkbox" role="switch" checked=${draft.enabled} disabled=${busy} onChange=${e=>{const value=e.target.checked;setDraft(old=>({...old,enabled:value}));}}/><span>${words("adminSwitch")}</span></label>
  ${/* #5877: always here, so an administrator sees it exists; it needs AI apps on (the Hub turns both off together). */
    !policy?html`<label class="check"><input type="checkbox" checked=${draft.enabled&&!!draft.gateway} disabled=${busy||!draft.enabled} aria-describedby="hub-external-about" onChange=${e=>setDraft({...draft,gateway:e.target.checked})}/><span>${t("hubGateway.gateway")}</span></label>
  <div class="hub-external-about" id="hub-external-about">${draft.enabled?null:html`<p class="note"><strong>${t("hubOrcaCard.adminFirst")}</strong></p>`}<p class="note">${t("hubOrcaCard.admin")}</p><p class="note hub-bridge-safety">${t("hubOrcaCard.safety")}</p></div>
  ${/* Only once My AI apps has the steps (while off its card has none): the saved setting, not the box above. */
    view.gateway?html`<${ExternalStepsLink} client=${client} scope=${scope}/>`:null}`:null}
  ${[true,false].map(everyone=>html`<label class="check"><input type="radio" name=${name} checked=${draft.everyone===everyone} disabled=${busy||!draft.enabled} onChange=${()=>setDraft(old=>({...old,everyone}))}/><span>${ha(everyone?"everyone":"selected")}</span></label>`)}
  ${!draft.everyone?html`<ul class="hub-app-list">${draft.subjects.map(row=>html`<li class="s-row" key=${`${row.kind}:${row.id}`}><span class="grow">${row.name} · ${subjectText(row.kind)}</span><button type="button" class="btn hub-app-button" disabled=${busy||!draft.enabled} aria-label=${ha("removeLabel",row.name)} onClick=${()=>setDraft({...draft,subjects:draft.subjects.filter(x=>x!==row)})}>${ha("remove")}</button></li>`)}</ul><${SubjectPicker} client=${client} search=${search} disabled=${busy||!draft.enabled} onPick=${pick} resolve=${entries=>client[methods.resolve](scope,entries)} afterAdd=${pasteText("saveToFinish")} already=${row=>draft.subjects.some(s=>s.kind==="person"&&s.id===`${row.person?.realm}/${row.person?.objectId}`)}/><${AdGroupsNote}/>`:null}
  ${policy?.extra&&draft.maxMinutes?policy.extra(draft,setDraft,busy||!draft.enabled):null}
  <p class="note">${words("narrowWarning")}</p><div class="hub-app-actions"><button type="button" class="btn btn-primary hub-app-button" disabled=${busy} onClick=${save}>${ha("save")}</button></div><p class="note" role="status">${note}</p>`:null}</section>`;
}
