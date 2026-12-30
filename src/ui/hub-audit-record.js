/** M-5866: the audit record, for a Hub whose recorder is on. Without one, the list of role changes is all there is. */
import {html,useEffect,useRef,useState} from "/assets/app-html.js";
import {lang,register,t} from "/assets/app-i18n.js";
import {Empty,ErrorState,Skeleton} from "/assets/ui-states.js";
import {dateTimeText} from "/assets/clock-text.js";
import {RoleAudit} from "./hub-role-audit.js";
import {auditWords} from "./hub-audit-words.js";
import {AuditExport} from "./hub-audit-export.js";
register("hubAudit",{
 en:{
  title:"Audit log",lead:"Who did what in this Hub: permissions, settings, sign-ins, and what members do with agents and rooms. It never holds what anyone wrote.",
  roleList:"Role changes in detail",back:"Back to the whole audit log",
  period:"Period",day:"24 hours",week:"7 days",month:"31 days",own:"Own dates",from:"From",to:"To",kind:"Kind",result:"Result",person:"Person",all:"All",apply:"Search",
  about:"Times are in your browser's time zone, %s. Person lists the people in the events found so far.",
  admin:"Permissions and settings",access:"Sign-ins and browsers",activity:"Agents and rooms",refused:"Refused connections and sign-ins",
  completed:"Done",allowed:"Allowed",denied:"Refused",held:"Waiting",
  when:"When",what:"What",who:"Who",
  aboutWho:"About: %s",host:"The Hub host",member:"A Fleet",system:"The Hub",stranger:"Not signed in",forgotten:"No longer known",nameless:"Name not known",
  times:"%s times, last at %s",bulk:"%s at once",same:"Show everything from this action",sameOn:"Showing everything from one action.",clear:"Show all events",
  covers:"The record goes back to %s and is complete until %s.",coversNow:"The record goes back to %s and is up to date.",coversBut:"The record goes back to %s and has been written up to %s, except for the parts below.",coversNowBut:"The record goes back to %s and is up to date, except for the parts below.",coversOpen:"The record goes back to %s. Up to when it is complete isn't known.",none:"The record has no events yet.",
  stopped:"The audit log isn't being updated right now. New events wait in the Hub and show up here later.",waiting:"%s events are still on their way into the record.",
  gap:"%s: %s",gapKind:"%s (%s)",gaps:"Part of this period is missing",purged:"Deleted by the Hub before it was recorded",restored:"A backup was put back",unstorable:"Could not be stored",shed:"Not recorded because there was no space",flood:"The space for refused attempts was used up. Only how many there were is known",restarted:"Refused attempts may be missing because the Hub restarted",
  address:"IP address stored",told:"%s, forwarding for %s",oftenFrom:"%s (%s times)",furtherFrom:"and %s times from other addresses",without:"%s times without an address, too many at once",unreadable:"The stored IP addresses can't be read right now.",claimed:"The address after “forwarding for” is what the sender reported. It isn't verified.",
  between:"%s to %s",before:"some time before %s",events:"%s events",moreGaps:"There are more. Choose a shorter period to see them.",
  empty:"Nothing matches",emptyHint:"Nothing is missing from this period.",emptyGap:"Nothing found, but not all of this period is in the record.",looking:"Nothing found yet. There are older events to look through.",
  older:"Show older",further:"Keep looking",failed:"The audit log could not be read. Try again.",dates:"Choose a start and an end, at most 31 days apart.",expired:"This list is too old to go on. Search again.",many:"Too many searches. Wait a minute.",
  gotIt:"Got it",longer:"The audit log keeps events for %s days, not the %s days set for this Hub. It never keeps them for less than 90 days.",shorter:"New events stay in the audit log for %s days instead of %s. Events already there keep their time.",
 },
 "zh-TW":{
  title:"稽核紀錄",lead:"誰在這個 Hub 做了什麼：權限、設定、登入，以及成員使用 Agent 和房間的情形。不包含任何人寫的內容。",
  roleList:"角色變更明細",back:"回到完整稽核紀錄",
  period:"期間",day:"最近 24 小時",week:"最近 7 天",month:"最近 31 天",own:"自訂日期",from:"開始",to:"結束",kind:"類別",result:"結果",person:"人員",all:"全部",apply:"搜尋",
  about:"時間以瀏覽器的時區顯示：%s。「人員」只列出目前找到的事件裡的人。",
  admin:"權限與設定",access:"登入與瀏覽器",activity:"Agent 與房間",refused:"遭拒的連接與登入",
  completed:"完成",allowed:"允許",denied:"拒絕",held:"等待中",
  when:"時間",what:"事件",who:"誰",
  aboutWho:"對象：%s",host:"Hub 主機",member:"Fleet",system:"Hub",stranger:"未登入",forgotten:"已無法得知",nameless:"沒有姓名資料",
  times:"%s 次，最後一次在 %s",bulk:"一次 %s 個",same:"顯示同一次操作的所有事件",sameOn:"目前顯示同一次操作的所有事件。",clear:"顯示全部事件",
  covers:"紀錄從 %s 開始，%s 以前的事件都已收齊。",coversNow:"紀錄從 %s 開始，目前是最新的。",coversBut:"紀錄從 %s 開始，已寫到 %s，但缺少下列部分。",coversNowBut:"紀錄從 %s 開始，目前是最新的，但缺少下列部分。",coversOpen:"紀錄從 %s 開始。目前無法得知完整到什麼時候。",none:"還沒有任何紀錄。",
  stopped:"稽核紀錄目前沒有更新。新的事件會先留在 Hub，之後才顯示在這裡。",waiting:"還有 %s 筆事件正在寫入。",
  gap:"%s：%s",gapKind:"%s（%s）",gaps:"這段期間有部分紀錄缺少",purged:"寫入前已被 Hub 刪除",restored:"還原過備份",unstorable:"無法寫入",shed:"空間不足，沒有寫入",flood:"遭拒嘗試的空間已用完，只知道次數",restarted:"Hub 重新啟動，可能缺少遭拒的嘗試",
  address:"已保存 IP 位址",told:"%s，為 %s 轉送",oftenFrom:"%s（%s 次）",furtherFrom:"另有 %s 次來自其他位址",without:"有 %s 次太密集，沒有保存位址",unreadable:"目前無法讀取已保存的 IP 位址。",claimed:"「為 … 轉送」中的位址由對方回報，未經驗證。",
  between:"%s 到 %s",before:"%s 之前",events:"%s 筆",moreGaps:"還有更多。請選擇較短的期間查看。",
  empty:"沒有符合的事件",emptyHint:"這段期間的紀錄沒有缺少。",emptyGap:"沒有找到事件，但這段期間的紀錄並不完整。",looking:"目前還沒有找到。還有較早的事件可以繼續找。",
  older:"顯示較早的事件",further:"繼續找",failed:"無法讀取稽核紀錄。請再試一次。",dates:"請選擇開始與結束日期，最多相隔 31 天。",expired:"這份清單已過期，無法繼續。請重新搜尋。",many:"搜尋次數太多。請等一分鐘。",
  gotIt:"知道了",longer:"稽核紀錄會保留事件 %s 天，不是這個 Hub 設定的 %s 天，因為最短必須保留 90 天。",shorter:"新的事件在稽核紀錄中保留 %s 天，原本是 %s 天。已有的事件維持原本的期限。",
 },
});
const w=(key,...args)=>args.reduce((text,arg)=>text.replace("%s",()=>String(arg)),t(`hubAudit.${key}`));
const count=n=>n.toLocaleString("en-US");
// Between two sentences: Chinese takes no space.
const gap=()=>lang()==="zh-TW"?"":" ";
const zone=()=>{try{return Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";}catch{return "UTC";}};
const HIDDEN="hidden",BAD_DATES="dates",DAY=86_400_000,PERIODS=[["day",1],["week",7],["month",31]],KINDS=["admin","access","activity","refused"],RESULTS=["completed","allowed","denied","held"],CHOICE={period:"day",from:"",to:"",kind:"",result:"",person:""};
/** What the choices ask for; null when the dates don't make a period the Hub takes. */
export function auditQuestion(choice,now){
 let from,to;
 if(choice.period==="own"){
  from=choice.from?new Date(choice.from+"T00:00:00").getTime():NaN;to=choice.to?new Date(choice.to+"T23:59:59.999").getTime():NaN;
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||to-from>31*DAY)return null;
 }else{to=now;from=now-PERIODS.find(([key])=>key===choice.period)[1]*DAY;}
 return{from,to,...(choice.kind?{class:choice.kind}:{}),...(choice.result?{result:choice.result}:{}),...(choice.person?{person:choice.person}:{})};
}
const somebody=who=>who.name||w(who.person?"nameless":"forgotten");
export const auditWho=row=>row.by?somebody(row.by):row.actorKind==="local-host"?w("host"):row.actorKind==="member"?w("member"):row.actorKind==="system"?w("system"):row.class==="refused"?w("stranger"):w("forgotten");
/** From where, as far as whoever looks may see it. */
export function auditFromLines(from){
 if(!from)return[];
 if(from===HIDDEN)return[w("address")];
 return[...from.list.map(a=>{const at=a.told?w("told",a.seen,a.told):a.seen;return a.count>1?w("oftenFrom",at,count(a.count)):at;}),...(from.more?[w("furtherFrom",count(from.more))]:[]),...(from.dropped?[w("without",count(from.dropped))]:[])];
}
const gapWhy=gap=>gap.reason==="shed"&&gap.class==="refused"?w("flood"):gap.class?w("gapKind",w(gap.reason),w(gap.class)):w(gap.reason);
const gapWhen=gap=>gap.from===null?w("before",dateTimeText(gap.until)):w("between",dateTimeText(gap.from),dateTimeText(gap.until));
/** Whether the record has all of the period asked about. Only then does "nothing found" mean that nothing happened.
 *  While events wait, `completeUntil` is the time of the first one that is missing, and a search includes its last moment. */
export const auditCovered=(asked,{running,since,completeUntil,waiting,gaps})=>since!==null&&completeUntil!==null&&!gaps.length&&asked.from>=since&&(waiting?asked.to<completeUntil:running||asked.to<=completeUntil);
function Coverage({coverage}){
 // With parts missing it must not call itself complete: people take that word at its word here.
 const {running,since,completeUntil,waiting,gaps,moreGaps}=coverage;
 return html`<div class="hub-audit-coverage">
  <p class="note">${since===null?w("none"):completeUntil===null?w("coversOpen",dateTimeText(since)):running&&!waiting?w(gaps.length?"coversNowBut":"coversNow",dateTimeText(since)):w(gaps.length?"coversBut":"covers",dateTimeText(since),dateTimeText(completeUntil))}${running&&waiting?gap()+w("waiting",count(waiting)):""}</p>
  ${running?null:html`<p class="hub-audit-warn lbar" role="status">${w("stopped")}</p>`}
  ${gaps.length?html`<div class="hub-audit-warn lbar"><strong>${w("gaps")}</strong><ul>${gaps.map((gap,i)=>html`<li key=${i}>${w("gap",gapWhy(gap),gapWhen(gap))}${gap.missing?` · ${w("events",count(gap.missing))}`:""}</li>`)}</ul>${moreGaps?html`<p>${w("moreGaps")}</p>`:null}</div>`:null}
 </div>`;
}
function Notices({client}){
 const [rows,setRows]=useState([]),live=useRef(true);
 useEffect(()=>{live.current=true;Promise.resolve().then(()=>client.auditRecordNotices()).then(out=>{if(live.current&&out.ok)setRows(out.notices||[]);},()=>{});return()=>{live.current=false;};},[client]);
 const seen=async id=>{let out;try{out=await client.auditRecordNoticeSeen(id);}catch{out={ok:false};}if(live.current&&out.ok)setRows(now=>now.filter(row=>row.id!==id));};
 return rows.map(row=>html`<div class="hub-audit-notice" role="status" key=${row.id}><p>${w(row.kind,row.days,row.before)}</p><button type="button" class="btn btn-sm" onClick=${()=>seen(row.id)}>${w("gotIt")}</button></div>`);
}
export function AuditRecord({client,onRoles,exports=false}){
 const [choice,setChoice]=useState(CHOICE),[asked,setAsked]=useState(null),[page,setPage]=useState(null),[error,setError]=useState(null),[busy,setBusy]=useState(false),[people,setPeople]=useState([]);
 // The choices don't count while one action is shown; "Show all events" leads back to them.
 const epoch=useRef(0),still=busy||!!asked?.operation;
 const read=async(body,more)=>{
  const mine=++epoch.current;setBusy(true);setError(null);let out;
  try{out=await client.auditRecordSearch(body);}catch{out={ok:false};}
  if(mine!==epoch.current)return;setBusy(false);
  if(!out.ok){if(!more)setPage(null);setError(out.code==="expired"?"expired":out.code==="backpressure"?"many":"failed");return;}
  setPage(before=>({...out,rows:more?[...(before?.rows||[]),...out.rows]:out.rows}));
  setPeople(before=>[...new Map([...before,...out.rows.flatMap(row=>[row.by,row.about]).filter(who=>who?.person&&who.name).map(who=>[who.person,who.name])])]);
 };
 const search=question=>{setAsked(question);setPage(null);void read(question,false);};
 useEffect(()=>{search(auditQuestion(CHOICE,Date.now()));return()=>{epoch.current++;};},[client]);
 const submit=e=>{e.preventDefault();if(still)return;const question=auditQuestion(choice,Date.now());if(!question){setError(BAD_DATES);return;}search(question);};
 const set=key=>e=>setChoice({...choice,[key]:e.target.value});
 const pick=(key,options)=>html`<label class=${`field hub-audit-${key}`}><span>${w(key)}</span><select value=${choice[key]} disabled=${still} onChange=${set(key)}>${options.map(([value,label])=>html`<option key=${value} value=${value}>${label}</option>`)}</select></label>`;
 const listed=words=>[["",w("all")],...words.map(word=>[word,w(word)])],missing=page&&!auditCovered(asked,page.coverage);
 return html`<section class="hub-role-audit-page"><div class="hub-card-head"><h2>${w("title")}</h2><button type="button" class="btn" onClick=${onRoles}>${w("roleList")}</button></div>
  <p class="note">${w("lead")}</p><${Notices} client=${client}/>
  <form class=${`hub-role-audit-filters hub-audit-filters${asked?.operation?" hub-audit-filters-off":""}`} onSubmit=${submit}>
   ${pick("period",[...PERIODS.map(([key])=>[key,w(key)]),["own",w("own")]])}
   ${choice.period==="own"?["from","to"].map(key=>html`<label class="field" key=${key}><span>${w(key)}</span><input type="date" value=${choice[key]} disabled=${still} onInput=${set(key)}/></label>`):null}
   ${pick("kind",listed(KINDS))}${pick("result",listed(RESULTS))}${pick("person",[["",w("all")],...people])}
   <button type="submit" class="btn" disabled=${still}>${w("apply")}</button>
  </form>
  <p class="note">${w("about",zone())}</p>
  ${error==="failed"&&!page?html`<${ErrorState} message=${w("failed")} onRetry=${()=>search(asked)}/>`:error?html`<p class="err" role="alert">${w(error)}</p>`:null}
  ${!page&&!error?html`<${Skeleton} variant="rows" lines=${4}/>`:null}
  ${page?html`<${Coverage} coverage=${page.coverage}/>`:null}
  ${page?.addresses==="unreadable"?html`<p class="hub-audit-warn lbar" role="status">${w("unreadable")}</p>`:null}
  ${exports?html`<${AuditExport} client=${client} question=${page?asked:null} addresses=${page?.addresses==="shown"} disabled=${busy}/>`:null}
  ${asked?.operation?html`<p class="hub-audit-one"><span>${w("sameOn")}</span> <button type="button" class="btn btn-sm" disabled=${busy} onClick=${()=>search(auditQuestion(choice,Date.now())??auditQuestion(CHOICE,Date.now()))}>${w("clear")}</button></p>`:null}
  ${page?.rows.some(row=>row.from?.list?.some(a=>a.told))?html`<p class="note">${w("claimed")}</p>`:null}
  ${page?.rows.length?html`<div class="hub-team-table-wrap"><table class="hub-team-table hub-role-audit"><thead><tr><th>${w("when")}</th><th>${w("who")}</th><th>${w("what")}</th><th>${w("result")}</th></tr></thead><tbody>
   ${page.rows.map(row=>html`<tr key=${row.id}><td class="hub-role-audit-when"><time datetime=${new Date(row.at).toISOString()}>${dateTimeText(row.at)}</time></td><td class="hub-role-audit-who">${auditWho(row)}${auditFromLines(row.from).map(line=>html`<small class="hub-audit-about hub-audit-from" key=${line}>${line}</small>`)}</td>
    <td class="hub-role-audit-action">${auditWords(row.action)}${row.about?html`<small class="hub-audit-about">${w("aboutWho",somebody(row.about))}</small>`:null}${row.affected>1?html`<small class="hub-audit-about">${row.last===null?w("bulk",count(row.affected)):w("times",count(row.affected),dateTimeText(row.last))}</small>`:null}
     ${row.operation&&!asked?.operation?html`<button type="button" class="btn btn-ghost btn-sm hub-audit-same" disabled=${busy} onClick=${()=>search({from:Math.max(0,row.at-DAY),to:row.at+DAY,operation:row.operation})}>${w("same")}</button>`:null}</td>
    <td class="hub-role-audit-result"><span class=${`tag ${row.result==="denied"?"warn":row.result==="held"?"":"ok"}`}>${w(row.result)}</span></td></tr>`)}</tbody></table></div>`:null}
  ${page&&!page.rows.length&&!page.cursor?html`<${Empty} title=${w(missing?"emptyGap":"empty")} hint=${missing?null:w("emptyHint")}/>`:null}
  ${page?.cursor?html`${page.rows.length?null:html`<p role="status">${w("looking")}</p>`}<div class="hub-role-actions"><button type="button" class="btn" disabled=${busy} onClick=${()=>read({cursor:page.cursor},true)}>${w(page.rows.length?"older":"further")}</button></div>`:null}
 </section>`;
}
export function AuditTab({client,view}){
 const [on,setOn]=useState(typeof client.auditRecord==="function"?null:false),[roles,setRoles]=useState(false),[exports,setExports]=useState(false);
 useEffect(()=>{if(typeof client.auditRecord!=="function")return;let live=true;Promise.resolve().then(()=>client.auditRecord()).then(out=>{if(live){setExports(out.export===true);setOn(out.ok===true&&out.on===true);}},()=>{if(live)setOn(false);});return()=>{live=false;};},[client]);
 if(on===null)return html`<${Skeleton} variant="rows" lines=${4}/>`;
 if(!on)return html`<${RoleAudit} client=${client} view=${view}/>`;
 return roles?html`<div><button type="button" class="btn btn-ghost" onClick=${()=>setRoles(false)}>${w("back")}</button><${RoleAudit} client=${client} view=${view}/></div>`:html`<${AuditRecord} client=${client} exports=${exports} onRoles=${()=>setRoles(true)}/>`;
}
