import { guestPage } from "/assets/app-store.js";
import { ClaudeTokenFetch } from "./claude-setup-token.js";
import { identityText } from "./account-identity.js";
// Verified credential management, on the AgEnD computer or over the fixed link (#6243); no credential is read back or persisted by this page.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t, lang } from "/assets/app-i18n.js";
import { showDialog, closeDialog } from "/assets/app-shell.js";
import { Dialog } from "/assets/ui-dialog.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { Icon } from "/assets/ui-icons.js";
import { Skeleton, ErrorState } from "/assets/ui-states.js";
import { toast } from "/assets/ui-toast.js";
import { clockFormat } from "/assets/clock-text.js";
import { LinkRefusal, linkKind } from "./settings-link-gate.js";
register("claudeCredentials", {
 en: {
  title: "Connect Claude Code", profile: "Account", default: "Default connection",
  named: "“{0}”", defaultLong: "Default connection (the AgEnD computer’s shared Claude login)",
  signedIn: "This account is already connected. Connect it again only to replace its sign-in.", signedInAs: "This account is already connected as {0}. Connect it again only to replace its sign-in.",
  help: "What’s this?", method: "Connection method", subscription: "Subscription login", oauth: "Token from setup-token", api: "Anthropic API key",
  envTokenHint: "This sign-in lets AgEnD read your usage. Your agents keep using the setup-token.",
  subscriptionHint: "Continue to Claude’s official sign-in page.",
  oauthHint: "Paste a subscription token you already obtained with setup-token. This uses your Claude subscription; subscription limits still apply.",
  apiHint: "Create a key in Anthropic Console. API usage is billed separately from a Claude subscription.",
  tokenLabel: "Setup token", apiLabel: "API key", paste: "Paste the credential here", local: "Only on this AgEnD computer, with a verified administrator session.",
  overLink: "AgEnD tells your chat account when a credential is replaced or removed over the public link.",
  linkVerified: "Over the fixed public link, only a verified administrator can paste, replace or remove a saved credential.",
  saved: "Stored encrypted. This does not confirm that Anthropic accepts it. No model request is made on Save.",
  runtime: "Same-user access", runtimeHint: "An agent running as the same OS user can still obtain the credential at runtime. Encryption is not isolation.",
  cancel: "Cancel", finish: "Done", continue: "Continue to sign in", save: "Save credential", done: "Saved · not verified. Send a message to an agent using this account. Its first successful model request verifies the credential.",
  savedAt: "Saved on {0}. {1}", lifetime: "A setup-token usually lasts one year from creation.",
  usage: "No subscription meters for pasted credentials. Local usage, when available, is an estimate.",
  replace: "Replace credential", replacement: "Replacement keeps this account’s name and assignments. A confirmation lists the agents that must restart. If format or storage checks fail, the earlier credential stays unchanged.",
  remove: "Remove saved credential", removeTitle: "Remove this credential?", removeHint: "The account and conversation stay. Move or stop its agents first. This removes only AgEnD’s copy; revoke the credential at Anthropic to invalidate it elsewhere.",
  verified: "Verified", verifiedAt: "Verified at {0}", needsReplacement: "Needs replacement", requestUnknown: "Unknown · request not confirmed", authHint: "The last request was refused (401/403). Replace the saved credential, then continue normal work.", requestUnknownHint: "The last request could not be confirmed. A connection error does not mean the credential is invalid.",
  tokenTag: "Subscription token", apiTag: "API key · pay as you go", notChecked: "Saved · not verified"
 },
 "zh-TW": {
  title: "連接 Claude Code", profile: "帳號", default: "預設連接",
  named: "「{0}」", defaultLong: "預設連接（AgEnD 電腦共用的 Claude 登入）",
  signedIn: "這個帳號已經連接。只有要更換它的登入時，才需要重新連接。", signedInAs: "這個帳號已經以 {0} 連接。只有要更換它的登入時，才需要重新連接。",
  help: "這是什麼？", method: "連接方式", subscription: "訂閱帳號登入", oauth: "貼上 setup-token", api: "貼上 Anthropic API key",
  envTokenHint: "登入後，AgEnD 就能讀取你的用量。Agent 會繼續使用 setup-token。",
  subscriptionHint: "前往 Claude 官方網站完成登入。",
  oauthHint: "貼上你已透過 setup-token 取得的訂閱權杖。這會使用 Claude 訂閱，仍受訂閱額度限制。",
  apiHint: "在 Anthropic Console 建立 API key。API 用量另行計費，不包含在 Claude 訂閱中。",
  tokenLabel: "setup-token", apiLabel: "API key", paste: "在這裡貼上憑證", local: "僅限在這台 AgEnD 電腦，以已驗證的管理員身分操作。",
  overLink: "透過公開連結替換或移除憑證時，AgEnD 會通知你的聊天帳號。",
  linkVerified: "透過固定連結時，只有已驗證的管理員能貼上、替換或移除憑證。",
  saved: "加密儲存不代表 Anthropic 已接受這組憑證。按儲存不會送出模型請求。",
  runtime: "同一使用者的存取範圍", runtimeHint: "以同一個作業系統使用者執行的 Agent，仍可能在執行時取得憑證。加密不代表隔離。",
  cancel: "取消", finish: "完成", continue: "繼續登入", save: "儲存憑證", done: "已儲存・尚未驗證。請傳訊息給使用這個帳號的 Agent。第一次成功的模型請求會完成驗證。",
  savedAt: "儲存時間：{0}。{1}", lifetime: "setup-token 通常自建立之日起有效一年。",
  usage: "貼上的憑證不顯示訂閱額度表；若有本機用量紀錄，會標明是估計值。",
  replace: "替換憑證", replacement: "替換後保留帳號名稱與 Agent 指派。確認畫面會列出需要重新啟動的 Agent；新憑證若未通過儲存檢查，原憑證保持不變。",
  remove: "移除儲存的憑證", removeTitle: "移除這組憑證？", removeHint: "保留帳號與對話。請先移走或停止使用它的 Agent。這只會移除 AgEnD 的副本；如要讓其他地方也無法使用，請到 Anthropic 撤銷憑證。",
  verified: "已驗證", verifiedAt: "驗證時間：{0}", needsReplacement: "需要替換憑證", requestUnknown: "未知・尚未確認請求", authHint: "上次請求被拒絕，錯誤碼：401/403。請替換儲存的憑證，再繼續原本的工作。", requestUnknownHint: "無法確認上次請求。連線錯誤不代表憑證失效。",
  tokenTag: "訂閱權杖", apiTag: "API key · 按量付費", notChecked: "已儲存 · 尚未驗證"
 }
});

register("claudeCredentialErrors", {
 en:{local:"Use the AgEnD computer's own dashboard as a verified administrator, or the fixed public link signed in with your own Discord or Telegram account.",notice:"AgEnD couldn't tell your chat account, so nothing was changed. Send the bot a direct message, then try again.",inUse:"This account is in use. Wait for its agents to finish, or stop paused sessions, then try again. No credential was changed.",conflict:"This account changed in another session. Reload its connection details and try again.",invalid:"Enter a single-line credential between 16 and 16,384 bytes.",failed:"The credential could not be saved. The previous credential is unchanged; retry from the local dashboard.",read:"Could not read this account’s connection details.",retry:"Retry",restart:"Agents using this account; running agents restart only when idle:",stop:"Agents using this account; running agents stop only when idle:",pending:"Saved, but these agents still need a restart from their page:",confirm:"Save and restart idle agents",removed:"Saved credential removed. The account and conversation remain.",managedPolicy:"Organization-managed Claude settings are not supported."},
 "zh-TW":{local:"請在 AgEnD 電腦的儀表板以已驗證的管理員身分操作，或用你自己的 Discord 或 Telegram 帳號登入固定連結。",notice:"AgEnD 無法通知你的聊天帳號，所以沒有變更任何內容。請先私訊機器人，再試一次。",inUse:"這個帳號正在使用中。請等 Agent 完成工作，或先停止暫停的工作階段後再試；憑證尚未變更。",conflict:"其他工作階段已變更這個帳號。請重新讀取連接資訊後再試。",invalid:"請輸入單行憑證，長度須為 16 至 16,384 位元組。",failed:"無法儲存憑證。原憑證保持不變，請從本機儀表板重試。",read:"無法讀取這個帳號的連接資訊。",retry:"重試",restart:"使用這個帳號的 Agent；執行中的 Agent 只會在空閒時重啟：",stop:"使用這個帳號的 Agent；執行中的 Agent 只會在空閒時停止：",pending:"已儲存，以下 Agent 仍需從各自的頁面重新啟動：",confirm:"儲存並重啟空閒的 Agent",removed:"已移除保存的憑證，帳號與對話仍保留。",managedPolicy:"不支援由組織管理的 Claude 設定。"}
});
export const credentialText=(key,...args)=>t("claudeCredentials."+key,...args);
export function credentialRequestState(metadata){
 if(!metadata?.kind)return "not-connected";
 if(metadata.state==="verified")return typeof metadata.verifiedAt==="string"&&Number.isFinite(Date.parse(metadata.verifiedAt))?"verified":"unknown";
 return ["needs-replacement","unknown"].includes(metadata.state)?metadata.state:"saved-unverified";
}
export function credentialStatusText(metadata){const state=credentialRequestState(metadata);return credentialText(state==="verified"?"verified":state==="needs-replacement"?"needsReplacement":state==="unknown"?"requestUnknown":"notChecked");}
export function credentialVerificationTime(metadata){return credentialRequestState(metadata)==="verified"?credentialText("verifiedAt",clockFormat({year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"}, lang()==="zh-TW"?"zh-TW":"en").format(new Date(metadata.verifiedAt))):null;}
export function credentialRequestHint(metadata){const state=credentialRequestState(metadata);return state==="needs-replacement"?credentialText("authHint"):state==="unknown"?credentialText("requestUnknownHint"):null;}

const e=key=>t("claudeCredentialErrors."+key);
export const credentialError=code=>{const key=String(code||"").replace(/-/g,"_");return e(["credential_local_verified_required","credential_session_changed","unauthorized","forbidden"].includes(key)?"local":key==="credential_in_use"?"inUse":key==="credential_notice_failed"?"notice":key==="credential_conflict"?"conflict":key==="credential_invalid"||key==="credential_body_bound"?"invalid":"failed");};
export function credentialHelpUrl(method){return "https://songsid.github.io/AgEnD/"+(lang()==="zh-TW"?"zh-tw/":"")+"docs/claude-credentials/#"+method;}
/** M-4465: the public link's gateway refuses this computer-only route itself (public-web-gateway.ts, reject: 404 with this
 * body) before the handler can answer credential_local_verified_required. It is the same refusal, so it reads the same:
 * the local-only note, and Subscription sign-in goes on through the public sign-in flow. */
export const LINK_REFUSED="public web request refused";
// Bound the GET and response body together. The account list is best-effort, but
// losing the credential read must never turn into permission to start.
async function timedRead(ms, read) {
 const controller = new AbortController();
 const timer = setTimeout(() => controller.abort(), ms);
 try { return await read(controller.signal); }
 finally { clearTimeout(timer); }
}
async function api(profile,method="GET",body,helper=false,signal){
 const path=(helper?"/ui/claude-credentials/setup-token":"/ui/claude-credentials")+(method==="GET"&&profile?"?profile="+encodeURIComponent(profile):"");
 try{const r=await fetch(path,{method,signal,credentials:"same-origin",cache:"no-store",...(body?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});const result=await r.json();
  if(r.status===404&&result?.error===LINK_REFUSED)return {ok:false,error:"credential_local_verified_required",linkRefused:true};
  return {ok:r.ok,...result};}
 catch{return {ok:false,error:"credential_unavailable"};}
}
/** M-4314: this host account's row on Accounts — whether it is already connected, and as whom (masked). Best-effort. */
async function accountRow(profile,signal){
 try{const response=await fetch("/ui/accounts",{signal,credentials:"same-origin",cache:"no-store"});if(!response.ok)return null;
  const view=await response.json();return view.clis?.find(cli=>cli.backend==="claude-code")?.rows?.find(row=>row.scope?.kind==="host"&&(row.profile||null)===(profile||null))||null;
 }catch{return null;}
}
/** M-4314: an account that is already connected, said before any way to connect it again is offered. */
export function connectedAccount(row){
 if(!row||row.state!=="usable"||row.reconnect)return null;
 // Which account, through the one UI reader of an identity (it validates the address; nothing unusable is shown). An API
 // key has no account to name ("connected as No account email" reads wrong): the plain "already connected" line.
 return {identity:row.identity?.apiKey===true?null:identityText(row.identity)||null};
}
async function loadConnection(profile){
 const read = helper => timedRead(15_000, signal => api(profile, "GET", undefined, helper, signal));
 const [result,row] = await Promise.all([read(false), timedRead(5_000, signal => accountRow(profile, signal))]);
 const envSetupToken=result.envSetupToken===true||row?.envSetupToken===true;
 const connected=envSetupToken?null:connectedAccount(row);
 if(result.ok)return {...result,local:!result.setupTokenOnly,connected,envSetupToken};
 if(result.error!=="credential_local_verified_required")return result;
 const helper=guestPage()?{ok:false,guest:true}:result.linkRefused?await read(true):null;
 const tokenRead=helper?{tokenRead:helper}:{};
 if(!row||row.credentialUnavailable)return {...result,...tokenRead};
 return {ok:true,local:false,verificationRequired:result.verificationRequired,credential:row.credential||null,connected,envSetupToken,...tokenRead};
}
/** M-4314: the account this dialog changes, unmistakably: a named one in quotes, the default one said to be the shared login. */
export function credentialAccountLabel(profile){return profile?credentialText("named",profile):credentialText("defaultLong");}
const changed=()=>window.dispatchEvent(new Event("agend-credentials-changed"));
export function openClaudeCredentials(options){return showDialog(ClaudeCredentialsDialog,options);}
export async function removeClaudeCredential(profile){
 const result=await api(profile);if(!result.ok){toast(credentialError(result.error));return;}
 if(result.setupTokenOnly){toast(e("local"));return;}
 if(!await confirmDialog({title:credentialText("removeTitle"),message:[profile||credentialText("default"),credentialText("removeHint"),...(result.consumers?.users?.length?[e("stop"),...result.consumers.users]:[])].join("\n\n"),confirmLabel:credentialText("remove"),danger:true}))return;
 const saved=await api(profile,"DELETE",{profile:profile||null,revision:result.credential?.revision||0,confirm:true,...(result.consumers?.users?.length?{restart:true,consumersRevision:result.consumers.revision}:{})});
 if(!saved.ok){toast(credentialError(saved.error));return;}changed();toast(e("removed"),true);
}
export function ClaudeCredentialsDialog(props){
 const accountKey=props.profile ? "profile:"+props.profile : "default";
 return html`<${ClaudeCredentialForm} key=${accountKey} ...${props} />`;
}
function ClaudeCredentialForm({profile,initial="subscription",continueSubscription,onClose}){
 const [method,setMethod]=useState(initial),[read,setRead]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false),[pending,setPending]=useState([]),[hasInput,setHasInput]=useState(false),input=useRef(null),active=useRef(true);
 const inputRef=useRef(node=>{if(input.current&&input.current!==node)input.current.value="";input.current=node;});
 const close=()=>{if(input.current)input.current.value="";active.current=false;(onClose||closeDialog)();};
 const load=()=>{setRead(null);void loadConnection(profile).then(result=>{if(active.current)setRead(result);});};
 useEffect(()=>{active.current=true;load();return()=>{active.current=false;if(input.current)input.current.value="";};},[profile]);
 const tokenRead=read?.tokenRead||read;
 // #6243: over the fixed link the server says who may change a saved credential; this browser isn't verified yet, or has no chat account of its own.
 const linkRefused=!!read&&!read.local&&(read.ok||read.error==="credential_local_verified_required")&&!guestPage()&&linkKind()==="fixed";
 const helperOnly=linkRefused&&method!=="subscription"||method==="oauth"&&(read?.tokenRead||tokenRead?.setupTokenOnly);
 const usageSubscription=method==="subscription"&&read?.envSetupToken;
 const save=async()=>{
  if(usageSubscription){close();continueSubscription?.();return;}
  setError("");if(!read?.ok){setError(credentialError(read?.error));return;}
  // Public/native sign-in retains its existing flow, over a link always: there is no saved credential to change.
  if(method==="subscription"&&(!read.local||linkKind())&&read.credential?.source!=="managed"){close();continueSubscription?.();return;}
  if(!read.local){setError(e("local"));return;}
  const value=input.current?.value||"";
  if(method!=="subscription"&&(!value||/\s/.test(value)||new TextEncoder().encode(value).length<16||new TextEncoder().encode(value).length>16384)){setError(e("invalid"));return;}
  setBusy(true);
  try{
   const consumers=read.consumers;
   if(consumers?.users?.length&&!await confirmDialog({title:d(method==="subscription"?"continue":"replace"),message:[d("replacement"),e("restart"),...consumers.users].join("\n\n"),confirmLabel:e("confirm")}))return;
   if(!active.current)return;
   const result=await api(profile,method==="subscription"?"POST":"PUT",{profile:profile||null,revision:read.credential?.revision||0,...(consumers?.users?.length?{restart:true,consumersRevision:consumers.revision}:{}),...(method==="subscription"?{source:"subscription",confirm:true}:{kind:method==="oauth"?"setup-token":"api-key",value})});
   if(!active.current)return;
   if(!result.ok){setError(credentialError(result.error));return;}
   if(input.current)input.current.value="";setHasInput(false);changed();setPending(result.pending||[]);setRead({...read,ok:true,credential:result.credential});
   if(method==="subscription"){close();continueSubscription?.();}else setDone(true);
  }finally{if(active.current)setBusy(false);}
 };
 const d=credentialText;
 if(done){
  const savedAt=read?.credential?.updatedAt;
  const showTime=method==="oauth" && Number.isFinite(Date.parse(savedAt));
  return html`<${Dialog} title=${d("title")} cls="credential-dialog" onClose=${close}
    actions=${html`<button type="button" class="btn btn-primary" onClick=${close}>${d("finish")}</button>`}>
    <p><strong>${d("profile")}: ${credentialAccountLabel(profile)}</strong></p>
    <p role="status">${d("done")}</p>
    ${method==="oauth"?html`<p class="note">${showTime?d("savedAt",clockFormat({dateStyle:"medium",timeStyle:"short"},lang()).format(new Date(savedAt)),d("lifetime")):d("lifetime")}</p>`:null}
    ${pending.length?html`<p class="note">${e("pending")} ${pending.join(", ")}</p>`:null}
  </${Dialog}>`;
 }
 return html`<${Dialog} title=${d(initial==="subscription"?"title":"replace")} cls="credential-dialog" busy=${busy} onClose=${close} actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${close}>${d("cancel")}</button>${helperOnly?null:html`<button type="button" class="btn btn-primary" disabled=${busy||!read?.ok||(method!=="subscription"&&(!hasInput||!read.local))} onClick=${save}>${d(method==="subscription"?"continue":"save")}</button>`}`}>
 <p><strong>${d("profile")}: ${credentialAccountLabel(profile)}</strong></p>
 ${read?.ok&&read.connected?html`<p role="status" class="note credential-connected">${read.connected.identity?d("signedInAs",read.connected.identity):d("signedIn")}</p>`:null}
 <fieldset class="field" disabled=${busy}><legend>${d("method")}</legend><div class="checks">${["subscription","oauth","api"].map(kind=>html`<div class="credential-method-row"><label class="check"><input type="radio" name="claude-credential-method" value=${kind} checked=${method===kind} onChange=${()=>{if(input.current)input.current.value="";setMethod(kind);setHasInput(false);setError("");}} /><span>${d(kind)}</span></label><a class="btn btn-ghost credential-help" data-trust="navigation" href=${credentialHelpUrl(kind)} target="_blank" rel="noopener noreferrer">${d("help")}<${Icon} name="external" size=${14} /></a></div>`)}</div></fieldset>
 ${helperOnly?null:html`<p>${d(usageSubscription?"envTokenHint":method+"Hint")}</p>`}
 ${helperOnly?null:!read?html`<${Skeleton} variant="rows" lines=${2} />`:!read.ok?html`<${ErrorState} title=${e("read")} message=${["credential_unavailable"].includes(read.error)?e("read"):credentialError(read.error)} onRetry=${load} />`:null}
 ${method==="oauth"?html`<${ClaudeTokenFetch} profile=${profile} read=${tokenRead} hidePaste=${!!helperOnly} onBusy=${setBusy} onSaved=${result=>{if(input.current)input.current.value="";setHasInput(false);changed();setRead({...read,credential:result.credential});setPending(result.pending||[]);setDone(true);}} />`:null}
 ${method!=="subscription"&&!helperOnly?html`<div class="field"><label for="claudeCredentialSecret">${d(method==="oauth"?"tokenLabel":"apiLabel")}</label><input ref=${inputRef.current} id="claudeCredentialSecret" type="password" onInput=${event=>setHasInput(!!event.target.value)} disabled=${busy||!read?.ok||!read.local} autocomplete="off" spellcheck=${false} placeholder=${d("paste")} /><p class="note">${d("saved")}</p></div><p class="note">${read?.local?d(linkKind()?"overLink":"local"):e("local")}</p>${initial!=="subscription"?html`<p class="note">${d("replacement")}</p>`:null}<details class="credential-disclosure"><summary><span>${d("runtime")}</span><${Icon} name="chevron" size=${16} /></summary><p class="note">${d("runtimeHint")}</p></details>`:null}
 ${linkRefused&&method!=="subscription"?read.verificationRequired?html`<${LinkRefusal} note=${d("linkVerified")} onVerified=${load} />`:html`<p class="note">${e("local")}</p>`:null}
 <p class="note credential-managed-policy">${e("managedPolicy")}</p>
 ${error?html`<p role="alert" class="err">${error}</p>`:null}
 </${Dialog}>`;
}
