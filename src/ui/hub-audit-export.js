/** M-5866: the audit record as a file: ask for it, wait, fetch it, delete it. The Hub makes one at a time and deletes it after 15 minutes. */
import {html,useEffect,useRef,useState} from "/assets/app-html.js";
import {lang,register,t} from "/assets/app-i18n.js";
import {timeText} from "/assets/clock-text.js";
register("hubAuditExport",{
 en:{
  start:"Export",hint:"The file has the events of this search. People appear as codes, not names.",hintAddresses:"The file has the events of this search, with full IP addresses. People appear as codes, not names.",
  running:"Preparing the file: %s events so far.",ready:"The file is ready: %s events, %s.",until:"It will be deleted at %s.",download:"Download",stop:"Stop",remove:"Delete the file",
  manual:"",revoked:"The export stopped because your access changed.",expired:"The file is no longer there. Export again if you need it.","too-large":"This is more than the 100 MB one file can hold. Choose a shorter period or fewer kinds.",
  "addresses-changed":"Storing full IP addresses was turned on or off, so the export stopped. Try again.","record-behind":"The audit log is behind right now, so the file would be incomplete. Try again later.",unavailable:"The Hub can't make a file right now. Try again later.",server:"The export stopped. Try again.",
  busy:"Another export is running or waiting to be downloaded. Try again in 15 minutes.",many:"Too many exports. Try again in an hour.",denied:"You no longer have permission to export the audit log.",
 },
 "zh-TW":{
  start:"匯出",hint:"檔案包含這次搜尋的事件，以代號表示人員，不顯示姓名。",hintAddresses:"檔案包含這次搜尋的事件和完整 IP 位址，以代號表示人員，不顯示姓名。",
  running:"正在準備檔案，目前 %s 筆事件。",ready:"檔案已準備好：%s 筆事件，%s。",until:"檔案會在 %s 刪除。",download:"下載",stop:"停止",remove:"刪除檔案",
  manual:"",revoked:"你的權限有變更，匯出已停止。",expired:"檔案已經刪除。如有需要，請重新匯出。","too-large":"超過單一檔案的 100 MB 上限。請縮短期間或減少類別。",
  "addresses-changed":"「保存完整 IP 位址」的設定有變更，匯出已停止。請再試一次。","record-behind":"稽核紀錄目前進度落後，匯出的檔案會不完整。請稍後再試。",unavailable:"Hub 目前無法建立檔案。請稍後再試。",server:"匯出已停止。請再試一次。",
  busy:"另一個匯出正在進行，或檔案正在等待下載。請在 15 分鐘後再試。",many:"匯出次數太多。請在一小時後再試。",denied:"你已沒有匯出稽核紀錄的權限。",
 },
});
const w=(key,...args)=>args.reduce((text,arg)=>text.replace("%s",()=>String(arg)),t(`hubAuditExport.${key}`));
const count=n=>n.toLocaleString("en-US"),LOOK_MS=2_000,SLOW_MS=30_000,LOST=3,REFUSED={conflict:"busy",backpressure:"many",denied:"denied"};
// Between two sentences: Chinese takes no space.
const gap=()=>lang()==="zh-TW"?"":" ";
export const sizeText=bytes=>bytes<100_000?`${count(Math.ceil(bytes/1000))} KB`:`${(bytes/1_000_000).toFixed(1)} MB`;
/** `addresses`: the file will hold full IP addresses, said before it is asked for. */
export function AuditExport({client,question,addresses=false,disabled=false}){
 const [job,setJob]=useState(null),[error,setError]=useState(null),[busy,setBusy]=useState(false),[missed,setMissed]=useState(0),live=useRef(true),mine=useRef(0),doing=useRef(false);
 // How it stands. What somebody presses comes first: no look starts meanwhile, and one under way no longer counts.
 const look=async()=>{
  if(doing.current)return;
  const turn=mine.current;let out;try{out=await client.auditExport();}catch{out={ok:false};}
  if(!live.current||turn!==mine.current)return;
  if(out.ok){setMissed(0);if(out.state!==(job?.state||"none"))setError(null);setJob(out);}
  else if(out.status===401||out.code==="denied"){setMissed(0);setJob({state:"none"});setError(out.code==="denied"?"denied":"unavailable");}
  else setMissed(n=>n+1);
 };
 const press=work=>async()=>{
  if(doing.current)return;
  doing.current=true;const turn=++mine.current;setBusy(true);setError(null);setMissed(0);
  let out;try{out=await work();}catch{out={ok:false};}
  if(!live.current||turn!==mine.current)return;
  doing.current=false;setBusy(false);if(out.ok)setJob(out);else{setError(REFUSED[out.code]||"unavailable");if(!REFUSED[out.code])setMissed(1);}   // it may have arrived all the same: look
 };
 useEffect(()=>{live.current=true;doing.current=false;setBusy(false);void look();return()=>{live.current=false;mine.current++;};},[client]);
 // While it is made, and once when its time is over. After an answer that didn't come: again, each time a little later.
 useEffect(()=>{if(busy||!missed&&job?.state!=="running"&&job?.state!=="ready")return;
  const wait=missed?Math.min(SLOW_MS,LOOK_MS*2**missed):job.state==="running"?LOOK_MS:Math.max(LOOK_MS,job.until-Date.now()+500),timer=setTimeout(()=>void look(),wait);return()=>clearTimeout(timer);},[job,missed,busy]);
 const said=error||(missed>=LOST?"unavailable":null)||(job?.state==="failed"&&job.reason!=="manual"?job.reason:null);
 return html`<div class="hub-audit-export">
  ${job?.state==="running"?html`<p role="status">${w("running",count(job.rows))}</p><button type="button" class="btn btn-sm" disabled=${busy} onClick=${press(()=>client.auditExportCancel(job.id))}>${w("stop")}</button>`
   :job?.state==="ready"?html`<p role="status">${w("ready",count(job.rows),sizeText(job.bytes))}${gap()}${w("until",timeText(job.until,{hour:"numeric",minute:"2-digit"}))}</p><a class="btn btn-sm btn-primary" href=${client.auditExportUrl(job.id)} download>${w("download")}</a><button type="button" class="btn btn-sm" disabled=${busy} onClick=${press(()=>client.auditExportCancel(job.id))}>${w("remove")}</button>`
   :html`<button type="button" class="btn btn-sm" disabled=${busy||disabled||!question} onClick=${press(()=>client.auditExportStart(question))}>${w("start")}</button><p class="note">${w(addresses?"hintAddresses":"hint")}</p>`}
  ${said?html`<p class="err" role="alert">${w(said)}</p>`:null}
 </div>`;
}
