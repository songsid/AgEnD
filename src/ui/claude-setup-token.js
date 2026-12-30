// Safe Connect-account views only. The token never reaches this module.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";
register("claudeTokenFetch",{
 en:{
  checking:"Checking this account…",
  adminOnly:"Only administrators can get a token.",
  fixedOnly:"Open the fixed link or the local dashboard to get a token.",
  localOnly:"Open the dashboard on the computer running AgEnD to get a token.",
  verify:"Authorize this browser, then try again to get a token.",
  unreadable:"AgEnD couldn’t read this account. Try again.",
  unsupported:"This Claude sign-in step is not supported by the helper. Run claude setup-token on your own computer and paste the token below.",get:"Get a token for me",paste:"Or paste a setup-token below",hint:"AgEnD opens a private sign-in session. Sign in on Claude’s website; the token goes straight into encrypted storage and is never displayed.",open:"Open sign-in page",code:"Authorization code",codeHint:"After you sign in, Claude’s page shows a code to paste into Claude Code. Paste it here. It is not a setup-token, so it does not go in the box below.",submit:"Submit authorization code",cancel:"Cancel connecting",waiting:"Waiting for Claude’s sign-in page…",working:"Waiting for you to finish signing in…",failed:"The token could not be confirmed saved. Read the account status before retrying here or pasting a token below.",expired:"Sign-in timed out after 10 minutes. Retry here or paste a token below.",revoked:"Your verified session changed. Open the AgEnD computer’s local dashboard, verify again, and retry.",cleanup:"The private session could not be confirmed closed. Ask the host operator to check it before reconnecting.",savedInUse:"You signed in, but the token was not saved: {0} uses this account and is busy. The account's connection is unchanged. Wait for it to finish or stop it, then try again.",savedInUseAny:"You signed in, but the token was not saved: an agent that uses this account is busy. The account's connection is unchanged. Wait for it to finish or stop it, then try again.",saveConflict:"You signed in, but the token was not saved: this account's settings changed while you were signing in. The account's connection is unchanged. Try again.",saveFailed:"You signed in, but the token was not saved. The account's connection is unchanged. Try again, or paste a token below.",confirm:"Get a token and replace the saved credential?",restart:"After sign-in, agents using this account restart only when idle:",go:"Continue"},
 "zh-TW":{
  checking:"正在檢查這個帳號…",
  adminOnly:"只有管理員可以取得權杖。",
  fixedOnly:"請開啟固定連結或本機儀表板，才能取得權杖。",
  localOnly:"請在執行 AgEnD 的電腦上開啟儀表板，才能取得權杖。",
  verify:"請先授權這個瀏覽器，再取得權杖。",
  unreadable:"AgEnD 無法讀取這個帳號。請再試一次。",
  unsupported:"這個 Claude 登入步驟尚不支援。請在自己的電腦執行 claude setup-token，再把權杖貼到下方。",get:"幫我取得權杖",paste:"或在下方貼上 setup-token",hint:"AgEnD 會開啟私密登入工作階段。請在 Claude 網站登入；權杖會直接加密保存，不會顯示出來。",open:"開啟登入頁面",code:"授權碼",codeHint:"登入後，Claude 網頁會顯示一組要貼到 Claude Code 的驗證碼。請貼在這裡的「授權碼」；它不是 setup-token，不要貼到下方的欄位。",submit:"送出授權碼",cancel:"取消連接",waiting:"正在等候 Claude 登入頁面…",working:"正在等你完成登入…",failed:"無法確認權杖是否已儲存。請先讀取帳號狀態，再在這裡重試或在下方貼上權杖。",expired:"登入已超過 10 分鐘。請重試，或在下方貼上權杖。",revoked:"已驗證的工作階段已變更。請在 AgEnD 電腦開啟本機儀表板，重新驗證後再試。",cleanup:"無法確認私密工作階段已關閉。請先請主機操作者檢查，再重新連接。",savedInUse:"你已登入，但權杖沒有儲存：使用這個帳號的 {0} 正在工作。帳號原本的連接保持不變。請等它完成或先停止它，再試一次。",savedInUseAny:"你已登入，但權杖沒有儲存：有使用這個帳號的 Agent 正在工作。帳號原本的連接保持不變。請等它完成或先停止它，再試一次。",saveConflict:"你已登入，但權杖沒有儲存：你登入期間這個帳號的設定有了變更。帳號原本的連接保持不變。請再試一次。",saveFailed:"你已登入，但權杖沒有儲存。帳號原本的連接保持不變。請再試一次，或在下方貼上權杖。",confirm:"要取得權杖並取代保存的憑證嗎？",restart:"登入後，使用這個帳號的 Agent 只會在空閒時重啟：",go:"繼續"}
});
const text=(k,...args)=>t("claudeTokenFetch."+k,...args);
/** M-4314: the sign-in gave a token but saving it was refused: say that nothing was saved, and why, not "could not be confirmed". */
export function saveRefusalText(refused){
 if(!refused)return null;
 if(refused.code==="in-use")return typeof refused.agent==="string"&&refused.agent?text("savedInUse",refused.agent):text("savedInUseAny");
 return text(refused.code==="conflict"?"saveConflict":"saveFailed");
}
async function request(body,signal){try{const r=await fetch("/ui/claude-credentials/setup-token",{method:"POST",signal,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const value=await r.json();return r.ok?value:{error:value.error||"credential_unavailable"};}catch{return {error:"credential_unavailable"};}}
export function ClaudeTokenFetch({profile,read,onBusy,onSaved,hidePaste}){
 const [run,setRun]=useState(null),[error,setError]=useState(""),[starting,setStarting]=useState(false);
 const current=useRef(null),alive=useRef(true),input=useRef(null),owned=useRef(null);
 const ongoing=run&&!["done","failed"].includes(run.login.phase);
 const receive=value=>{if(!alive.current)return;if(value.error){setError(value.error.includes("session")||value.error.includes("verified")?"revoked":"failed");onBusy?.(false);setRun(previous=>previous?{...previous,login:{...previous.login,phase:"failed"}}:null);return;}current.current=value;setRun(value);if(value.login.phase==="done"){owned.current=null;onSaved?.(value);}if(value.login.phase==="done"||value.login.phase==="failed")onBusy?.(false);};
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;if(input.current)input.current.value="";const id=owned.current;if(id)void request({operation:"cancel",id});onBusy?.(false);};},[]);
 useEffect(()=>{
  if(!ongoing)return;
  // Only reads are replayable. Bound the whole read, including the response body.
  let active=null,deadline,missed=false;
  const timer=setInterval(()=>{
   if(active)return;
   const controller=active=new AbortController();
   deadline=setTimeout(()=>{
    active=null;
    controller.abort();
    if(missed){clearInterval(timer);receive({error:"credential_unavailable"});}
    missed=true;
   },10000);
   void request({operation:"read",id:run.login.id},controller.signal).then(value=>{
    if(active!==controller)return; // expired or disposed, even if fetch ignored abort
    clearTimeout(deadline);
    active=null;
    missed=false;
    receive(value);
   });
  },500);
  return()=>{clearInterval(timer);clearTimeout(deadline);active?.abort();active=null;};
 },[ongoing,run?.login.id]);
 const canStart=read?.ok && (read.local || read.setupTokenOnly);
 const start=async()=>{setError("");if(!canStart)return;setStarting(true);try{
  const consumers=read.consumers;
  if(consumers?.users?.length&&!await confirmDialog({title:text("confirm"),message:[text("restart"),...consumers.users].join("\n\n"),confirmLabel:text("go")}))return;
  if(!alive.current)return;onBusy?.(true);
  const result=await request({operation:"start",profile:profile||null,revision:read.credential?.revision||0,...(consumers?.users?.length?{restart:true,consumersRevision:consumers.revision}:{})});
  if(result.started)owned.current=result.started;
  if(!alive.current){if(result.started)void request({operation:"cancel",id:result.started});return;}
  if(result.error)onBusy?.(false);receive(result);
 }finally{if(alive.current)setStarting(false);}};
 const cancel=async()=>{const id=owned.current||current.current?.login?.id;if(!id)return;owned.current=null;receive(await request({operation:"cancel",id}));};
 const submit=async()=>{const value=input.current?.value||"";if(!value||!current.current)return;const login=current.current.login;const result=await request({operation:"input",id:login.id,revision:login.revision,action:{kind:"code",value}});if(input.current)input.current.value="";receive(result);};
 const login=run?.login,reason=login?.reason,fail=reason==="unsupported_prompt"?"unsupported":reason==="expired"?"expired":reason==="revoked"?"revoked":reason==="cleanup_failed"?"cleanup":"failed";
 const blocked = !read ? "checking" : starting ? "waiting" : canStart ? null
  : read.guest ? "adminOnly" : read.linkRefused ? "fixedOnly"
  : read.verificationRequired ? "verify"
  : read.ok || read.error==="credential_local_verified_required" ? "localOnly" : "unreadable";
 return html`<section class="field credential-token-fetch"><button type="button" class="btn" aria-describedby="claudeTokenFetchHint" disabled=${starting||ongoing||!canStart} onClick=${start}>${text("get")}</button><p class="note" id="claudeTokenFetchHint" role="status">${text(blocked||"hint")}</p>
 ${ongoing?html`<p role="status">${text(login.url?"working":"waiting")}</p>${login.url?html`<a class="btn btn-primary" data-trust="navigation" href=${login.url} target="_blank" rel="noopener noreferrer">${text("open")}</a>`:null}
 ${login.phase==="code"&&login.canAct?html`<div class="field"><label for="claudeSetupTokenCode">${text("code")}</label><p class="note" id="claudeSetupTokenCodeHint">${text("codeHint")}</p><input ref=${input} id="claudeSetupTokenCode" type="password" autocomplete="off" spellcheck=${false} aria-describedby="claudeSetupTokenCodeHint" /><button type="button" class="btn" onClick=${submit}>${text("submit")}</button></div>`:null}
 <button type="button" class="btn danger" onClick=${cancel}>${text("cancel")}</button>`:null}
 ${error||login?.phase==="failed"?html`<p role="alert" class="err">${!error&&saveRefusalText(run?.saveRefused)||text(error||fail)}</p>`:null}
 ${hidePaste||read?.setupTokenOnly?null:html`<p class="note">${text("paste")}</p>`}</section>`;
}
