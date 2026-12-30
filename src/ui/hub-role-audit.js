import {html,useEffect,useRef,useState} from "/assets/app-html.js";
import {hr} from "./hub-roles-strings.js";
import {auditActor,auditAction,auditCsv,auditResult,auditSentence,valueLines,roleAuditActions} from "./hub-role-view.js";
import { dateTimeText } from "/assets/clock-text.js";
import {groupName,groupPath} from "./hub-role-forms.js";
import {register,t} from "/assets/app-i18n.js";
// M-5863: a record that is missing has its own words here: the roles' dictionary and hub-role-view.js stay the release's (M-4187).
register("hubRoleAuditGap",{en:{line:"An audit record is missing"},"zh-TW":{line:"缺少稽核紀錄"}});
const GAP="audit.gap";
const actionWords=action=>action===GAP?t("hubRoleAuditGap.line"):auditAction(action);
const sentence=row=>row.action===GAP?actionWords(GAP):auditSentence(row);
/** The CSV of hub-role-view.js, with those words for that record. */
export function auditExport(rows){
 const head=auditCsv([]);
 return head+rows.map(row=>{const line=auditCsv([row]).slice(head.length);return row.action===GAP?line.replace(auditSentence(row),()=>sentence(row)):line;}).join("");
}
/** M-4199: an AD group in the Audit log reads as on the other Roles pages: its name, and its path only where two groups share the
 *  name, either in today's policy or among the lines shown (a group may since have left the policy). Returns the row as shown. */
export function auditGroups(view,rows){
 const seen=new Map(),add=dn=>{if(!dn)return;const k=groupName(dn).toLowerCase();if(!seen.has(k))seen.set(k,new Set());seen.get(k).add(dn.toLowerCase());};
 for(const a of view?.policy?.assignments||[]){if(a.subject?.kind==="group")add(a.subject.dn);if(a.scope?.kind==="group")add(a.scope.dn??a.scope.name);}
 for(const row of rows||[])for(const v of [row.details?.before,row.details?.after]){if(v?.subject?.kind==="group")add(v.subject.name);if(v?.scope?.kind==="group")add(v.scope.dn??v.scope.name);}
 const named=dn=>{const name=groupName(dn),path=groupPath(dn);return path&&(seen.get(name.toLowerCase())?.size??0)>1?`${name} (${path})`:name;};
 // hub-role-view.js may be the release's module in a tab opened before an update (Permissions' summary loads it), so the row is
 // renamed here and read by its unchanged auditSentence and valueLines. The CSV reads the raw rows, so an export keeps the DN.
 const value=v=>!v?v:{...v,...(v.subject?.kind==="group"&&v.subject.name?{subject:{...v.subject,name:named(v.subject.name)}}:{}),
  ...(v.scope?.kind==="group"&&(v.scope.dn??v.scope.name)?{scope:{kind:"group",name:named(v.scope.dn??v.scope.name)}}:{})};
 return row=>row.details?{...row,details:{...row.details,before:value(row.details.before),after:value(row.details.after)}}:row;
}
export function RoleAudit({client,view}){
 const enhanced=client.roleAuditFiltersV1===true;
 const [page,setPage]=useState(null),[error,setError]=useState(null),[busy,setBusy]=useState(false),[exporting,setExporting]=useState(false),[filters,setFilters]=useState({}),[draft,setDraft]=useState({from:"",to:"",person:"",action:""}),[people,setPeople]=useState([]),[actions,setActions]=useState(()=>[...roleAuditActions]);
 const epoch=useRef(0),pending=useRef(false);
 const load=async(cursor=null,query=filters,mine=epoch.current)=>{
  if(pending.current)return;pending.current=true;setBusy(true);setError(null);let out;try{out=await client.roleAudit(cursor,query);}catch{out={ok:false};}
  if(mine!==epoch.current)return;pending.current=false;setBusy(false);
  if(!out.ok){setError(hr("auditFailed"));return;}
  setPage(previous=>({...out,rows:cursor?[...(previous?.rows||[]),...out.rows]:out.rows}));
  setPeople(previous=>[...new Map([...previous,...out.rows.map(row=>({id:row.actor.id,name:auditActor(row)}))].map(row=>[row.id,row])).values()]);setActions(previous=>[...new Set([...previous,...out.rows.map(row=>row.action)])]);
 };
 useEffect(()=>{const mine=++epoch.current;pending.current=false;void load(null,{},mine);return()=>{epoch.current++;pending.current=false;};},[client]);
 const filter=e=>{e.preventDefault();if(busy||exporting)return;const query={};if(draft.from)query.from=new Date(draft.from+"T00:00:00").getTime();if(draft.to)query.to=new Date(draft.to+"T23:59:59.999").getTime();if(draft.person)query.person=draft.person;if(draft.action)query.action=draft.action;setFilters(query);setPage(null);void load(null,query);};
 const download=async()=>{
  if(exporting||busy)return;setExporting(true);setError(null);const mine=epoch.current;let cursor=null,rows=[];const seen=new Set();
  try{do{const out=await client.roleAudit(cursor,filters);if(mine!==epoch.current)return;if(!out.ok)throw Error("exportFailed");rows.push(...out.rows);cursor=out.nextCursor;
    if(rows.length>5000||cursor&&rows.length>=5000)throw Error("exportTooLarge");if(cursor&&seen.has(cursor))throw Error("exportFailed");if(cursor)seen.add(cursor);
   }while(cursor);
   const blob=new Blob([auditExport(rows)],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="hub-audit.csv";link.click();URL.revokeObjectURL(url);
  }catch(e){if(mine===epoch.current)setError(hr(e.message==="exportTooLarge"?"exportTooLarge":"exportFailed"));}
  finally{if(mine===epoch.current)setExporting(false);}
 };
 const shown=auditGroups(view,page?.rows);
 return html`<section class="hub-role-audit-page"><div class="hub-card-head"><h2>${hr("audit")}</h2><button type="button" class="btn" disabled=${!enhanced||busy||exporting||!page} onClick=${download}>${hr("exportCsv")}</button></div>
  ${!enhanced?html`<p class="note" role="status">${hr("refreshAudit")}</p>`:html`<p class="note">${hr("exportLimit")}</p>`}
  ${enhanced?html`<form class="hub-role-audit-filters" onSubmit=${filter}>
   <label class="field"><span>${hr("dateFrom")}</span><input type="date" value=${draft.from} disabled=${busy||exporting} onInput=${e=>setDraft({...draft,from:e.target.value})}/></label>
   <label class="field"><span>${hr("dateTo")}</span><input type="date" value=${draft.to} disabled=${busy||exporting} onInput=${e=>setDraft({...draft,to:e.target.value})}/></label>
   <label class="field"><span>${hr("filterPerson")}</span><select value=${draft.person} disabled=${busy||exporting} onChange=${e=>setDraft({...draft,person:e.target.value})}><option value="">${hr("all")}</option>${people.map(person=>html`<option key=${person.id} value=${person.id}>${person.name}</option>`)}</select></label>
   <label class="field"><span>${hr("filterAction")}</span><select value=${draft.action} disabled=${busy||exporting} onChange=${e=>setDraft({...draft,action:e.target.value})}><option value="">${hr("all")}</option>${actions.map(action=>html`<option key=${action} value=${action}>${actionWords(action)}</option>`)}</select></label><button type="submit" class="btn" disabled=${busy||exporting}>${hr("filter")}</button></form>`:null}
  ${error?html`<p class="err" role="alert">${error}</p><button type="button" class="btn" disabled=${busy||exporting} onClick=${()=>load(null,filters)}>${hr("retry")}</button>`:null}${!page&&!error?html`<p role="status">${hr("loading")}</p>`:null}
  <div class="hub-team-table-wrap"><table class="hub-team-table hub-role-audit"><thead><tr><th>${hr("when")}</th><th>${hr("who")}</th><th>${hr("action")}</th><th>${hr("result")}</th></tr></thead><tbody>
   ${page?.rows?.map(row=>html`<tr key=${row.id}><td class="hub-role-audit-when"><time datetime=${new Date(row.at).toISOString()}>${dateTimeText(row.at)}</time></td><td class="hub-role-audit-who">${auditActor(row)}</td><td class="hub-role-audit-action">
    ${row.details?html`<details><summary>${sentence(shown(row))}</summary><div class="grid2 hub-role-audit-values">${["before","after"].map(side=>html`<div key=${side}><strong>${hr(side)}</strong><ul>${valueLines(shown(row).details[side]).map((line,i)=>html`<li key=${i}>${line}</li>`)}</ul></div>`)}</div></details>`:sentence(row)}</td>
    <td class="hub-role-audit-result"><span class=${`tag ${row.result==="denied"?"warn":["completed","allowed"].includes(row.result)?"ok":"danger"}`}>${auditResult(row.result)}</span></td></tr>`)}</tbody></table></div>
  ${page&&!page.rows.length?html`<p class="note">${hr("empty")}</p>`:null}${page?.nextCursor?html`<div class="hub-role-actions"><button type="button" class="btn" disabled=${busy||exporting} onClick=${()=>load(page.nextCursor)}>${hr("more")}</button></div>`:null}</section>`;
}
