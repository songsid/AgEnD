import {html,useEffect,useMemo,useRef,useState} from "/assets/app-html.js";
import {Dialog} from "/assets/ui-dialog.js";
import {PeopleSearch,subjectText} from "./hub-subject-picker.js";
import {searchablePeopleQuery} from "./hub-people-query.js";
import {GroupSearch} from "./hub-group-search.js";
import {hr} from "./hub-roles-strings.js";
import {personKey,personName,roleName,roleDescription,permissionGroups,management,changeLines,reviewImpact,scopeName,valueLines} from "./hub-role-view.js";
import { dateTimeText } from "/assets/clock-text.js";
// S-305: the Administrator role is listed last, so the first and default Assign is never the most powerful one.
const adminLast=roles=>[...roles.filter(r=>r.kind!=="admin"),...roles.filter(r=>r.kind==="admin")];
import { pasteText, PeoplePaste } from "./hub-people-paste.js";
import { AdGroupsNote } from "./hub-ad-groups-note.js";
import { register, t, lang } from "/assets/app-i18n.js";
// S-305 (leader, frame 12): the assign form has no permission list above it, so its people-only line names the role.
register("hubRoleAssign", {
  en: { adminPeopleOnly: "The Administrator role can be given to people only, not to AD groups.", rolePeopleOnly: "This role manages the Hub, so it can be given to people only, not to AD groups.",
    // M-4187 R4: the add drawer (one search for people and AD groups) and the Review's fact lines.
    find: "Search people and AD groups", findHint: "Type a name, login or group name: 2 letters or more, or 1 Chinese character.",
    none: "No people or AD groups match.", more: "Showing the first {0}. Type more of the name to narrow the list.", results: "Search results",
    peopleFailed: "People could not be searched just now. Try again.", groupsFailed: "AD groups could not be searched just now. Try again.",
    selected: "{0} selected", needWho: "Choose who receives the role.", needScope: "Choose the AD group this role applies to.",
    badDates: "The end must be after the start.", badLimit: "The Fleet limit must be a whole number from 0 to 8.",
    scopeGroupHelp: "The role covers the people in one AD group.", wholeHubHelp: "The role covers everyone in this Hub.",
    wholeHubAdminOnly: "Only a Hub administrator can choose the whole Hub.",
    noTeamScope: "This role has no team permissions, so it applies to the whole Hub.", adminScope: "This role manages the Hub, so it applies to the whole Hub.",
    limitHint: "Leave it empty to use the role's default ({0}).", editNamed: "Change {0} in “{1}”",
    noLoss: "No one loses anything they can do now.", nobodyChecked: "Of the people who could be checked, no one loses anything they can do now.",
    changingRole: "You are changing {0} for {1}.",
    // M-4202 (Lumen, #4892): the first administrator's review names what the defaults give (writer.ts rootProposal: SELF_PERMISSIONS, 8 Fleets).
    rootGets: "You get: {0}", getAsk: "Chat with agents", getShare: "Share agents", getPair: "Connect Fleets (up to 8)" },
  "zh-TW": { adminPeopleOnly: "管理員角色只能指派給人員，不能指派給 AD 群組。", rolePeopleOnly: "這個角色可以管理 Hub，只能指派給人員，不能指派給 AD 群組。",
    find: "搜尋人員和 AD 群組", findHint: "輸入姓名、帳號或群組名稱：至少 2 個英文字母，或 1 個中文字。",
    none: "找不到符合的人員或 AD 群組。", more: "只顯示前 {0} 筆，請多輸入幾個字縮小範圍。", results: "搜尋結果",
    peopleFailed: "目前無法搜尋人員，請再試一次。", groupsFailed: "目前無法搜尋 AD 群組，請再試一次。",
    selected: "已選取 {0} 項", needWho: "請選擇指派對象。", needScope: "請選擇這個角色適用的 AD 群組。",
    badDates: "結束時間必須晚於開始時間。", badLimit: "Fleet 台數上限必須是 0 到 8 的整數。",
    scopeGroupHelp: "角色只涵蓋一個 AD 群組裡的人。", wholeHubHelp: "角色涵蓋這個 Hub 的所有人。",
    wholeHubAdminOnly: "只有 Hub 管理員可以選擇整個 Hub。",
    noTeamScope: "這個角色沒有團隊權限，所以適用整個 Hub。", adminScope: "這個角色可以管理 Hub，所以適用整個 Hub。",
    limitHint: "留空就使用角色預設（{0} 台）。", editNamed: "變更 {0} 在「{1}」的設定",
    noLoss: "沒有人會失去目前能做的事。", nobodyChecked: "可以確認的人都不會失去目前能做的事。",
    changingRole: "你要變更 {1} 的「{0}」角色。",
    rootGets: "你會取得：{0}", getAsk: "和 Agent 聊天", getShare: "分享 Agent", getPair: "連接 Fleet（最多 8 台）" },
});
const ra=(key,...args)=>t(`hubRoleAssign.${key}`,...args);
/** An AD group by its name (the first part of its path), never the whole path (M-4187 R2). */
export const groupName=dn=>{const m=/^cn=((?:\\.|[^,])+)/i.exec(dn||"");return m?m[1].replace(/\\(.)/g,"$1"):dn||"";};
/** The rest of an AD group's path after its name ("OU=Groups,DC=example,DC=test"), to tell same-named groups apart. */
export const groupPath=dn=>/^(?:\\.|[^,])+,(.*)$/.exec(dn||"")?.[1]??"";
/** A path with a line break allowed after each comma (Lumen #4877): a long path wraps between its parts, never inside "DC=test". */
export const pathText=path=>(String(path||"").match(/(?:\\.|[^,])+,?/g)||[]).flatMap((part,i,all)=>i<all.length-1?[part,html`<wbr/>`]:[part]);
/** Lower-cased group names that stand for more than one DN in the policy: those, and only those, carry their path. */
export const sameNamed=view=>{const seen=new Map();for(const a of view.policy.assignments)for(const dn of [a.subject.kind==="group"?a.subject.dn:null,a.scope?.kind==="group"?a.scope.dn??a.scope.name:null])if(dn){const k=groupName(dn).toLowerCase();if(!seen.has(k))seen.set(k,new Set());seen.get(k).add(dn.toLowerCase());}
 return new Set([...seen].filter(([,dns])=>dns.size>1).map(([k])=>k));};
/** An assignment's end to the minute ("3/31/2027, 6:00 PM"; zh 「2027/3/31 18:00」), without seconds. */
export const endText=at=>dateTimeText(at,{year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"2-digit"});
const copy=value=>structuredClone(value);
const dateValue=at=>at?new Date(at-new Date(at).getTimezoneOffset()*60000).toISOString().slice(0,16):"";
export function RoleSearch({client,kind,onPick,disabled,id,multiple=false,already,room=50}){
 const candidates=useRef(new Map()),[revision,setRevision]=useState(0);
 const search=useMemo(()=>async(requested,q)=>{const out=await client.roleSearch(requested,q);if(!out.ok)return out;
  if(requested==="person")return {...out,people:out.candidates.map(row=>({person:row.key,displayName:row.name,login:row.login,fromDirectory:row.fromDirectory}))};
  // Retain recent rendered hits while the shared picker fetches its next query. No key is reconstructed.
  for(const row of out.candidates)candidates.current.set(row.key.objectId,row);while(candidates.current.size>256)candidates.current.delete(candidates.current.keys().next().value);
  return {...out,groups:out.candidates.map(row=>({objectId:row.key.objectId,cn:row.name,dn:row.dn}))};
 },[client]);
 const groups=useMemo(()=>({searchGroups:q=>search("group",q)}),[search]);
 // M-3975: a pasted list (people only) when several may be picked; resolved by POST /hub/v1/roles/resolve.
 const resolve=useMemo(()=>multiple&&typeof client.roleResolve==="function"?async entries=>{const out=await client.roleResolve(entries);
  return Array.isArray(out?.resolved)?{...out,resolved:out.resolved.map(row=>({...row,candidates:row.candidates.map(c=>({person:c.key,displayName:c.name,login:c.login,fromDirectory:c.fromDirectory}))}))}:out;}:undefined,[client,multiple]);
 return kind==="person"?html`<${PeopleSearch} key=${revision} search=${search} disabled=${disabled} id=${id} resolve=${resolve} already=${already}
  onPickMany=${rows=>{// Only as many as the selection has room for (at most 50 in all); the rest come back as not added (Prism, #4652).
   const fit=rows.slice(0,Math.max(0,room));for(const row of fit)onPick({kind:"person",key:row.person,name:row.displayName,login:row.login});
   return {notAdded:rows.slice(fit.length).map(row=>({id:`${row.person.realm}/${row.person.objectId}`,reason:pasteText("overLimit",50)}))};}}
  onPick=${row=>{onPick({kind:"person",key:row.person,name:row.displayName,login:row.login});setRevision(n=>n+1);}}/>`:html`<${GroupSearch} key=${revision} client=${groups} disabled=${disabled} id=${id} onPick=${row=>{const original=candidates.current.get(row.objectId);if(original){onPick(original);setRevision(n=>n+1);}}}/>`;
}
/** The leader (#4863): Chinese takes the full-width colon (「上限：8」), English ": ". */
const colon=()=>lang()==="zh-TW"?"：":": ";
/** The permissions in their three groups: tick boxes in the editor; read only, every group open with a fixed-width ✓ or – (M-4187 R2;
 *  marks says each answer in words to a screen reader). */
/** M-5866: taking the audit record out as a file. A permission of its own: never part of "Select all" or of Hub administration, and
 *  listed only where the Hub offers it. */
export const EXPORT="audit.export",offersExport=view=>!!view?.permissions?.includes(EXPORT);
const managing=p=>p===EXPORT||management.includes(p);
export function PermissionSections({permissions,onChange,disabled=false,readOnly=false,administrator=false,exporting=false,marks=null}){
 const groups=permissionGroups.map(group=>group.key==="runningHub"?{...group,permissions:[...group.permissions,...(exporting?[EXPORT]:[]),...(administrator?["hub.admin"]:[])]}:group);
 const pick=(permission,checked)=>onChange(checked?[...new Set([...permissions,permission])]:permissions.filter(p=>p!==permission));
 const count=group=>html`<span class="note">${hr("permissionCount",group.permissions.filter(p=>permissions.includes(p)).length,group.permissions.length)}</span>`;
 const list=group=>html`<div class="hub-role-permission-list">${!readOnly?html`<button type="button" class="btn btn-sm" disabled=${disabled} onClick=${()=>onChange([...new Set([...permissions,...group.permissions.filter(p=>p!==EXPORT)])])}>${hr("selectAll")}</button>`:null}
   ${group.permissions.map(p=>html`<label class=${`hub-role-permission ${readOnly?"is-readonly":"check"}`} key=${p}>
    ${readOnly?html`<span class=${`hub-role-permission-mark ${permissions.includes(p)?"is-on":"is-off"}`} role="img" aria-label=${marks?marks[permissions.includes(p)?"yes":"no"]:hr(p)}>${permissions.includes(p)?"✓":"–"}</span>`:html`<input type="checkbox" checked=${permissions.includes(p)} disabled=${disabled} onChange=${e=>pick(p,e.target.checked)}/>`}
    <span><strong>${hr(p)}</strong><small class="note">${hr("description_"+p)}</small>${p.startsWith("team.")?html`<span class="tag">${hr("teamFuture")}</span>`:null}</span></label>`)}
   ${group.key==="runningHub"&&permissions.some(managing)?html`<p class="s-info">${hr("personOnly")}</p>`:null}
  </div>`;
 return html`<div class="hub-role-permissions">${groups.map(group=>readOnly?html`<section class="hub-role-permission-section is-readonly" key=${group.key}><h3 class="hub-role-permission-head"><span>${hr(group.key)}</span>${count(group)}</h3>${list(group)}</section>`
  :html`<details class="hub-role-permission-section" key=${group.key} open=${true}>
  <summary><span class="hub-role-disclosure" aria-hidden="true">›</span><strong>${hr(group.key)}</strong>${count(group)}</summary>${list(group)}</details>`)}
  <details class="hub-role-future"><summary>${hr("notAvailable")}</summary><p class="note">${hr("team.approve_join")} · ${hr("team.approve_ask")}</p></details></div>`;
}
// M-4187 R3 (Prism #4877): a removal names the group as the table does, with its path, and says which scope leaves, so two
// assignments of one subject to one role are told apart before Save. An older hub-role-view.js gives no gone: the plain line stays.
// The leader (#4877): a path only where two groups share a name (as the table and the box names), right under that name.
// M-4187 R4: a name the proposal shares with another group (a new scope beside an old one) carries its path too.
const shared=(view,dn)=>!!dn&&sameNamed(view).has(groupName(dn).toLowerCase());
const pathNote=(view,dn)=>shared(view,dn)?html` <small class="note hub-mb-path">${pathText(groupPath(dn))}</small>`:null;
const memberText=(view,s)=>s.kind==="group"?groupName(s.dn):personName(view,s.person);
const goneText=(view,a)=>{const dn=a.subject.kind==="group"?a.subject.dn:null;
 return html`${hr("removingRole",roleName(view.policy.roles.find(r=>r.id===a.roleId),view),memberText(view,a.subject))}${pathNote(view,dn)}`;};
const scopeDn=scope=>scope?.kind==="group"?scope.dn??scope.name:null;
const scopeText=(view,scope)=>{const dn=scopeDn(scope);return html`<strong>${dn?groupName(dn):hr("wholeHub")}</strong>${pathNote(view,dn)}`;};
/** One fact of a change: "Applies to: Sales North", with the label in its own box so a long value wraps beside it. */
const fact=(label,value)=>html`<p class="hub-role-gone-scope"><span class="hub-role-gone-label">${label}${colon()}</span><span class="hub-role-gone-name">${value}</span></p>`;
const goneDetail=(view,a)=>fact(hr("appliesTo"),scopeText(view,a.scope));
// The leader (#4881): "giving" is for a new assignment only; a changed one says it changes.
const giveText=(view,next,a,changed)=>html`${changed?ra("changingRole",roleName(next.roles.find(r=>r.id===a.roleId),view),memberText(view,a.subject)):hr("givingRole",roleName(next.roles.find(r=>r.id===a.roleId),view),memberText(view,a.subject))}${a.subject.kind==="group"?pathNote(view,a.subject.dn):null}`;
/** M-4187 R4 (the M-3883 design §4): the Review lists only what changes, and names a group by its name. A new assignment shows
 *  its scope and whatever else was set; a changed one shows each field that differs, before → after. */
const when=at=>at?endText(at):null;
function assignmentFacts(view,before,after){
 const rows=[];
 // Prism (#4881): compare the stored values themselves, never their text (two times in one minute read alike).
 const add=(label,old,now,show)=>{if(!before){if(now!==null)rows.push(fact(label,show(now)));}else if(old!==now)rows.push(fact(label,html`${old===null?"–":show(old)} → ${now===null?"–":show(now)}`));};
 if(!before)rows.push(fact(hr("appliesTo"),scopeText(view,after.scope)));else if(JSON.stringify(before.scope)!==JSON.stringify(after.scope))rows.push(fact(hr("appliesTo"),html`${scopeText(view,before.scope)} → ${scopeText(view,after.scope)}`));
 add(hr("start"),before?.startsAt||null,after.startsAt||null,when);
 if(!before){if(after.expiresAt)rows.push(fact(hr("ends"),when(after.expiresAt)));}else if((before.expiresAt||null)!==(after.expiresAt||null))rows.push(fact(hr("ends"),`${before.expiresAt?when(before.expiresAt):hr("noEnd")} → ${after.expiresAt?when(after.expiresAt):hr("noEnd")}`));
 add(hr("limitPeople"),before?.maxFleets??null,after.maxFleets??null,v=>String(v));
 return rows;
}
export function Review({view,checked}){
 // Names shared across the current policy and the proposal carry their paths: a new scope beside an old one, and an edited
 // assignment moved between two same-named groups (Prism #4881), so both versions of an edited row are counted.
 // Only the names: the change lines, removals and impact read the current policy as before.
 const named=checked.policy?{...view,policy:{...view.policy,assignments:[...view.policy.assignments,...checked.policy.assignments]}}:view;
 // Prism (#4877): the removed assignments come from the two policies here, not from changeLines(): a tab may hold the release's
 // hub-role-view.js (Permissions' summary loads it). changeLines() lists removals last, one per removed assignment, in the
 // current policy's order, on the release and now; those lines get their assignment so the Review can name its scope.
 const raw=changeLines(view,checked.policy,checked.rootSelf),impact=reviewImpact(checked,view);
 const gone=checked.rootSelf||!checked.policy?[]:view.policy.assignments.filter(a=>!checked.policy.assignments.some(b=>b.id===a.id)),from=raw.length-gone.length;
 const lines=raw.map((line,i)=>i>=from&&from>=0?{...line,gone:gone[i-from]}:line);
 const assignmentPermissions=(checked.policy?.assignments||[]).filter(a=>JSON.stringify(a)!==JSON.stringify(view.policy.assignments.find(old=>old.id===a.id))).flatMap(a=>checked.policy.roles.find(r=>r.id===a.roleId)?.permissions||[]);
 const warnings=[...new Set([...(checked.policy?.roles||[]).flatMap(role=>role.permissions.filter(p=>!view.policy.roles.find(r=>r.id===role.id)?.permissions.includes(p))),...assignmentPermissions].filter(managing))];
 // The never-enabled banner speaks of what a change gives (the leader, #4881); Prism (#4886): only a line that grants or widens
 // something counts. A new assignment; a changed one that reaches more people (another scope, the whole Hub, another role or
 // subject), starts earlier, ends later or never, or raises its Fleet limit; a role that gains a permission or a higher default
 // limit; a new role; turning roles on; the first administrator's defaults. Removals, deletions, renames and narrowing do not.
 const scopeKey=scope=>scope?.kind==="group"?JSON.stringify(scope.group??scope.dn):"hub";
 const limitOf=a=>a.maxFleets??(checked.policy?.roles||view.policy.roles).find(r=>r.id===a.roleId)?.defaultMaxFleets??0;
 const widens=(b,a)=>a.roleId!==b.roleId||JSON.stringify(a.subject)!==JSON.stringify(b.subject)
  ||scopeKey(a.scope)!==scopeKey(b.scope)&&!(a.scope?.kind==="group"&&b.scope?.kind!=="group")
  ||(a.startsAt||0)<(b.startsAt||0)||b.expiresAt!=null&&(a.expiresAt==null||a.expiresAt>b.expiresAt)||limitOf(a)>limitOf(b);
 const grants=line=>line.gone||line.deleted?false:line.after?.subject?!line.before||widens(line.before,line.after)
  :line.added?line.added.length>0||!line.before||(line.after?.defaultMaxFleets??0)>(line.before?.defaultMaxFleets??0)
  :!!(checked.rootSelf||checked.policy?.rolesActive&&!view.policy.rolesActive);
 // Lumen (#4881): new assignments that share every fact (one role, one scope, the same dates and limit) are one card: each
 // name's line, then the facts once, not the same scope and path under every line.
 const fresh=lines.filter(line=>line.after?.subject&&!line.before&&!line.gone);
 const sig=a=>JSON.stringify([a.roleId,a.scope?.kind==="group"?a.scope.group:"hub",a.startsAt||0,a.expiresAt??null,a.maxFleets??null]);
 const together=fresh.length>1&&fresh.every(line=>sig(line.after)===sig(fresh[0].after));
 const blocks=lines.flatMap(line=>!together||!fresh.includes(line)?[{line}]:line===fresh[0]?[{group:fresh}]:[]);
 // M-4202, Prism (#4931): the first administrator's defaults add an assignment but lift no explicit deny of theirs
 // (evaluate.ts "person-denied" comes first), so the line names only what they really get.
 const rootDenied=checked.rootSelf&&view.root?(view.policy.denies||[]).find(d=>personKey(d.person)===personKey(view.root))?.deny||[]:[];
 const rootGets=[["ask_agents","getAsk"],["publish_agents","getShare"],["pair_fleet","getPair"]].filter(([cap])=>!rootDenied.includes(cap)).map(([,key])=>ra(key));
 const change=(line,i)=>html`<section key=${i} class="hub-role-change"><h3>${line.gone?goneText(named,line.gone):line.after?.subject?giveText(named,checked.policy,line.after,!!line.before):line.text}</h3>
   ${checked.rootSelf&&rootGets.length?html`<p data-root-gets>${ra("rootGets",rootGets.join(" · "))}</p>`:null}
   ${line.gone?goneDetail(named,line.gone):null}
   ${line.added?.length?html`<p><strong>${hr("added")}: </strong>${line.added.map(p=>hr(p)).join(" · ")}</p>`:null}
   ${line.removed?.length?html`<p><strong>${hr("removed")}: </strong>${line.removed.map(p=>hr(p)).join(" · ")}</p>`:null}
   ${line.added&&!line.added.length&&!line.removed.length?html`<p class="note">${hr("noPermissionChanges")}</p>`:null}
   ${line.before?.name!==line.after?.name&&line.before?.name&&line.after?.name?html`<p>${roleName(line.before,view)} → ${roleName(line.after,view)}</p>`:null}
   ${line.after?.description!==undefined?html`<p>${hr("rolePurpose")}: ${line.before?.description||"–"} → ${line.after.description||"–"}</p>`:null}
   ${line.after?.defaultMaxFleets!==undefined?html`<p>${hr("quota")}${colon()}${line.before?.defaultMaxFleets??"–"} → ${line.after.defaultMaxFleets}</p>`:null}
   ${line.after?.subject?assignmentFacts(named,line.before,line.after):null}
   ${line.deleted?html`<p class="note">${hr("deleteAssignments",line.removedAssignments)}</p>`:null}</section>`;
 return html`<div class="hub-role-review" data-role-review>${view.policy.state==="never-enabled"&&lines.some(grants)?html`<p class="s-info" data-self-legacy>${hr("selfLegacy")}</p>`:view.policy.state==="suspended"&&lines.some(grants)?html`<p class="s-info" data-self-paused>${hr("selfPaused")}</p>`:null}
  ${blocks.map((block,i)=>block.group?html`<section key=${i} class="hub-role-change" data-shared-facts>${block.group.map((line,j)=>html`<h3 key=${j}>${giveText(named,checked.policy,line.after,false)}</h3>`)}${assignmentFacts(named,null,block.group[0].after)}</section>`:change(block.line,i))}
  ${!lines.length?html`<p>${hr("nothingChanged")}</p>`:null}
  <section><h3>${hr("whatHappens")}</h3>${!impact.lost.length&&!impact.resources.length&&!impact.unknown.length?html`<p class="s-info" data-no-loss>${ra("noLoss")}</p>`:html`
   ${!impact.lost.length&&!impact.resources.length?html`<p class="s-info" data-nobody-checked>${ra("nobodyChecked")}</p>`:null}
   ${impact.lost.length?html`<details open><summary>${hr(impact.lost.length===1?"losingPeopleOne":"losingPeople",impact.lost.length)} · ${hr("showWho")}</summary><ul>${impact.lost.map((row,i)=>html`<li key=${i}><strong>${row.name}</strong><small class="note">${row.permissions.map(p=>hr(p)).join(" · ")}</small></li>`)}</ul></details>`:null}
   ${impact.resources.length?html`<details><summary>${hr(impact.resources.length===1?"pausingResourcesOne":"pausingResources",impact.resources.length)} · ${hr("showWhich")}</summary><ul>${impact.resources.map((row,i)=>html`<li key=${i}>${row.label||row.name||hr("unknownRole")}</li>`)}</ul></details>`:null}
   ${impact.unknown.length?html`<details><summary>${hr(impact.unknown.length===1?"unverifiedPeopleOne":"unverifiedPeople",impact.unknown.length)} · ${hr("showWho")}</summary><ul>${impact.unknown.map((row,i)=>html`<li key=${i}>${row.name}</li>`)}</ul></details>`:null}`}</section>
  ${warnings.map(p=>html`<p class="s-info" key=${p}>${hr(p)}: ${hr("description_"+p)}</p>`)}<p class="note">${hr("noPreview")}</p></div>`;
}
export function RoleWizard({view,role,checked,busy,onCheck,onApply,onBack,onCancel}){
 const existing=view.policy.roles.some(r=>r.id===role.id),[draft,setDraft]=useState(()=>({...copy(role),description:role.description||""})),[quota,setQuota]=useState(String(role.defaultMaxFleets)),[step,setStep]=useState(1),[template,setTemplate]=useState("");
 const actual=checked?3:step,valid=draft.name.trim().length>0&&quota!==""&&Number.isInteger(Number(quota))&&Number(quota)>=0&&Number(quota)<=8;
 const selectTemplate=id=>{setTemplate(id);const source=view.policy.roles.find(r=>r.id===id);setDraft(old=>({...old,description:source?roleDescription(source,view):"",permissions:source?source.permissions.filter(p=>p!=="hub.admin"&&!p.startsWith("team.approve_")):[]}));setQuota(String(source?.defaultMaxFleets??0));};
 const check=()=>{if(!valid||busy)return;const policy=copy(view.policy),saved={...draft,description:draft.description.trim(),defaultMaxFleets:Number(quota)},index=policy.roles.findIndex(r=>r.id===saved.id);if(index<0)policy.roles.push(saved);else policy.roles[index]=saved;onCheck(policy);};
 return html`<section class="hub-role-wizard" data-unsaved="true"><div class="hub-card-head"><h2>${existing?roleName(role,view):hr("newRole")}</h2><button type="button" class="btn" disabled=${busy} onClick=${onCancel}>${hr("cancel")}</button></div>
  <ol class="hub-role-stepper" aria-label=${hr("stepCount",actual)}>${["info","permissions","review"].map((key,i)=>html`<li aria-current=${actual===i+1?"step":undefined} key=${key}><span>${i+1}</span>${hr(key)}</li>`)}</ol><p class="hub-role-step-mobile note">${hr("stepCount",actual)}</p>
  ${actual===1?html`<form class="card hub-role-info" onSubmit=${e=>{e.preventDefault();if(valid&&!busy)setStep(2);}}>
   <label class="field"><span>${hr("name")}</span><input required maxlength="120" value=${draft.name} disabled=${busy} onInput=${e=>setDraft({...draft,name:e.target.value})}/></label>
   <label class="field"><span>${hr("description")}</span><input maxlength="500" value=${draft.description} disabled=${busy} onInput=${e=>setDraft({...draft,description:e.target.value})}/></label>
   ${!existing?html`<label class="field"><span>${hr("startFrom")}</span><select value=${template} disabled=${busy} onChange=${e=>selectTemplate(e.target.value)}><option value="">${hr("blank")}</option>${view.policy.roles.filter(r=>["manager","member","custom"].includes(r.kind)&&!r.id.startsWith("root-self:")).map(r=>html`<option key=${r.id} value=${r.id}>${roleName(r,view)}</option>`)}</select></label>`:null}
   <label class="field"><span>${hr("quota")}</span><span class="hub-group-fleets"><input type="number" min="0" max="8" step="1" required value=${quota} disabled=${busy} onInput=${e=>setQuota(e.target.value)}/></span></label>
   <div class="hub-role-actions"><button type="submit" class="btn btn-primary" disabled=${busy||!valid}>${hr("continue")}</button></div></form>`:actual===2?html`<section class="card hub-role-editor"><${PermissionSections} permissions=${draft.permissions} onChange=${permissions=>setDraft({...draft,permissions})} disabled=${busy} exporting=${offersExport(view)}/></section>`:html`<section class="card"><${Review} view=${view} checked=${checked}/></section>`}
  ${actual>1?html`<div class="hub-role-actions hub-role-wizard-actions"><button type="button" class="btn" disabled=${busy} onClick=${()=>{if(checked)onBack();else setStep(1);}}>${hr("back")}</button><button type="button" class="btn btn-primary" disabled=${busy||!valid} onClick=${actual===3?onApply:check}>${hr(busy?(actual===3?"saving":"checking"):actual===3?(existing?"apply":"create"):"review")}</button></div>`:null}</section>`;
}
/** M-4187 R4 (the M-3883 design §4): one search for people and AD groups together. Each hit has a checkbox, and several can be ticked
 *  across several searches. Both answers come from the existing role search (GET /hub/v1/roles/search, once per kind); a role that
 *  runs the Hub searches people only. A failed half says so and keeps the other half's hits. */
function WhoSearch({client,peopleOnly,disabled,full,has,onToggle,id="hubRoleSubject"}){
 const [q,setQ]=useState(""),[answer,setAnswer]=useState(null),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0),seq=useRef(0);
 // Lumen (#4881): the hits close once the admin leaves the search (a press or focus outside it), so a ticked hit is not shown
 // twice, above and in the selected list; they come back on the field. Not on a tick: several hits of one search may be ticked.
 // A press, not blur: a tapped checkbox takes no focus on iOS, so a blur would close the list before the tap lands. Focus leaving
 // for an element around the search is a press inside it too: a press on a hit's label moves focus to the drawer's box
 // (.dlg-box, tabindex -1) before the click lands (the R5 rig), so only focus that goes to an element beside the search (Tab) counts.
 // Lumen (#4881 note 4): closing the hits also clears the search box, so the field is ready for the next search and the closed
 // hits don't come back on it; ticked ones stay in the selected list. A search with no hits keeps its text to be corrected.
 const [shown,setShown]=useState(true),box=useRef(null),open=useRef(false),outside=node=>!!node&&!!box.current&&!box.current.contains(node);
 const close=()=>{if(open.current)setQ("");setShown(false);};
 useEffect(()=>{const doc=globalThis.document;if(!doc?.addEventListener)return undefined;const press=e=>{if(outside(e.target))close();};
  doc.addEventListener("pointerdown",press,true);return()=>doc.removeEventListener("pointerdown",press,true);},[]);
 useEffect(()=>{const mine=++seq.current,text=q.trim();setAnswer(null);
  if(!searchablePeopleQuery(text)){setBusy(false);return undefined;}
  setBusy(true);const timer=setTimeout(async()=>{
   const ask=async kind=>{try{return await client.roleSearch(kind,text);}catch{return {ok:false};}};
   const people=await ask("person"),groups=peopleOnly?{ok:true,candidates:[]}:await ask("group");
   if(mine!==seq.current)return;setBusy(false);setAnswer({people,groups});
  },300);return()=>{clearTimeout(timer);seq.current++;};
 },[q,client,peopleOnly,retry]);
 const part=out=>out?.ok&&Array.isArray(out.candidates)?out.candidates:[],hits=answer?[...part(answer.people),...part(answer.groups)]:[];
 const failed=answer?[answer.people,answer.groups].filter(out=>!out?.ok):[],limited=failed.some(out=>out?.status===429);
 const note=busy?subjectText("searching"):!answer?(peopleOnly?subjectText("peopleHint"):ra("findHint")):limited?subjectText("limited")
  :failed.length===2||failed.length&&peopleOnly?subjectText("failed"):!answer.people?.ok?ra("peopleFailed"):!answer.groups?.ok?ra("groupsFailed")
  :answer.people.accountUnavailable?pasteText("unavailable"):!hits.length?(peopleOnly?subjectText("none"):ra("none")):part(answer.people).length>=20||part(answer.groups).length>=20?ra("more",hits.length):"";
 open.current=hits.length>0&&shown;
 return html`<div class="hub-as-find" ref=${box} onFocusIn=${()=>setShown(true)} onFocusOut=${e=>{const to=e.relatedTarget;if(outside(to)&&!to.contains?.(box.current))close();}}>
  <label class="field" for=${id}><span>${peopleOnly?subjectText("findPerson"):ra("find")}</span><input id=${id} type="search" class="hub-as-search" autocomplete="off" spellcheck=${false}
   disabled=${disabled} value=${q} placeholder=${subjectText("query")} aria-describedby=${`${id}Note`} onInput=${e=>{setShown(true);setQ(e.target.value);}}/></label>
  <p id=${`${id}Note`} class="note" role="status">${note}</p>
  ${failed.length&&!busy?html`<button type="button" class="btn btn-sm" disabled=${disabled} onClick=${()=>setRetry(n=>n+1)}>${subjectText("retry")}</button>`:null}
  ${hits.length&&shown?html`<ul class="hub-as-hits" aria-label=${ra("results")}>${hits.map(row=>{const on=has(row);return html`<li key=${row.kind+personKey(row.key)}><label class="hub-as-hit">
    <input type="checkbox" checked=${on} disabled=${disabled||!on&&full} onChange=${()=>onToggle(row)}/>${who(row)}${row.fromDirectory?html`<small class="note">${pasteText("directory")}</small>`:null}</label></li>`;})}</ul>`:null}
 </div>`;
}
/** A person or AD group as the drawer lists it: the name, then the sign-in name or "AD group" with the group's path. */
const who=row=>html`<span class="hub-as-name"><strong>${row.name}</strong>${row.kind==="group"?html`<small class="note">${subjectText("group")}</small>${groupPath(row.dn)?html`<small class="note hub-mb-path">${pathText(groupPath(row.dn))}</small>`:null}`:row.login?html`<small class="note">${row.login}</small>`:null}</span>`;
export function AssignPanel({view,client,roleId:initialRole,assignment,checked,busy,failure,onReload,onCheck,onApply,onBack,onClose,onRemember}){
 const subjectKey=assignment?.subject.kind==="person"?assignment.subject.person:assignment?.subject.group;
 // Opened from a role, the role is known and named in the title; only the People tab's Assign asks for it.
 const [roleId,setRoleId]=useState(assignment?.roleId||initialRole||(view.policy.roles.find(r=>r.kind==="member")||adminLast(view.policy.roles)[0])?.id);
 const [selected,setSelected]=useState(()=>assignment?[{kind:assignment.subject.kind,key:subjectKey,name:assignment.subject.kind==="person"?personName(view,assignment.subject.person):groupName(assignment.subject.dn),dn:assignment.subject.dn}]:[]);
 const [whole,setWhole]=useState(assignment?.scope.kind==="hub"),[scope,setScope]=useState(assignment?.scope.kind==="group"?{key:assignment.scope.group,dn:assignment.scope.dn,name:groupName(assignment.scope.dn)}:null),[start,setStart]=useState(dateValue(assignment?.startsAt)),[end,setEnd]=useState(dateValue(assignment?.expiresAt)),[limit,setLimit]=useState(assignment?.maxFleets==null?"":String(assignment.maxFleets));
 // Prism (#4881): the fields show the stored times to the minute; a field left as it opened keeps the stored value, so changing
 // only the Fleet limit never moves the start or the end.
 const role=view.policy.roles.find(r=>r.id===roleId),adminRole=role.permissions.some(managing),teamRole=role.permissions.some(p=>p.startsWith("team.")),startsAt=start===dateValue(assignment?.startsAt)?assignment?.startsAt??0:start?new Date(start).getTime():0,expiresAt=end===dateValue(assignment?.expiresAt)?assignment?.expiresAt??null:end?new Date(end).getTime():null;
 const canWhole=view.management.includes("hub.admin"),scoped=teamRole&&!adminRole;
 const datesOk=Number.isFinite(startsAt)&&(expiresAt===null||Number.isFinite(expiresAt)&&expiresAt>startsAt),limitOk=limit===""||Number.isInteger(Number(limit))&&Number(limit)>=0&&Number(limit)<=8;
 // The foot says what is still missing, first thing first; with nothing missing it counts the selection.
 const missing=!selected.length?ra("needWho"):scoped&&!(whole&&canWhole)&&!scope?ra("needScope"):!datesOk?ra("badDates"):!limitOk?ra("badLimit"):"";
 const valid=!missing&&selected.length<=50&&(!adminRole||selected.every(s=>s.kind==="person"));
 const same=(a,b)=>a.kind===b.kind&&personKey(a.key)===personKey(b.key),has=row=>selected.some(s=>same(s,row));
 const add=row=>{setSelected(old=>old.some(s=>same(s,row))||old.length>=50?old:[...old,row]);if(row.kind==="person")onRemember(row);};
 const toggle=row=>{if(has(row))setSelected(old=>old.filter(s=>!same(s,row)));else add(row);};
 const resolve=useMemo(()=>typeof client.roleResolve==="function"?async entries=>{const out=await client.roleResolve(entries);
  return Array.isArray(out?.resolved)?{...out,resolved:out.resolved.map(row=>({...row,candidates:row.candidates.map(c=>({person:c.key,displayName:c.name,login:c.login,fromDirectory:c.fromDirectory}))}))}:out;}:undefined,[client]);
 const check=()=>{if(!valid||busy)return;const policy=copy(view.policy);
  for(const subject of selected){const replacement={id:assignment?.id||`assignment:${crypto.randomUUID()}`,roleId,subject:subject.kind==="person"?{kind:"person",person:subject.key}:{kind:"group",group:subject.key,dn:subject.dn},scope:!scoped||whole?{kind:"hub"}:{kind:"group",group:scope.key,dn:scope.dn},startsAt,expiresAt,maxFleets:limit===""?null:Number(limit),assignedBy:assignment?.assignedBy||view.actor,assignedAt:assignment?.assignedAt||0};
   if(assignment)policy.assignments=policy.assignments.map(row=>row.id===assignment.id?replacement:row);else policy.assignments.push(replacement);
  }onCheck(policy);
 };
 const actions=checked?html`<button type="button" class="btn" disabled=${busy} onClick=${onBack}>${hr("back")}</button><button type="button" class="btn btn-primary" disabled=${busy} onClick=${onApply}>${hr(busy?"saving":"apply")}</button>`
  :html`<span class=${`hub-as-summary${missing?" is-missing":""}`} role="status">${missing||(assignment?"":ra("selected",selected.length))}</span><button type="button" class="btn" disabled=${busy} onClick=${onClose}>${hr("cancel")}</button><button type="button" class="btn btn-primary" disabled=${busy||!valid} onClick=${check}>${hr("review")}</button>`;
 const title=checked?hr("review"):assignment?ra("editNamed",selected[0]?.name||"",roleName(role,view)):hr("assignNamed",roleName(role,view));
 const radio=(on,disabled,onChange,label,help)=>html`<label class="hub-as-radio"><input type="radio" name="hubRoleScopeKind" checked=${on} disabled=${disabled} onChange=${onChange}/><span><strong>${label}</strong><small class="note">${help}</small></span></label>`;
 return html`<${Dialog} title=${title} drawer=${true} wide=${true} cls="hub-role-panel hub-as" busy=${busy} onClose=${onClose} actions=${actions}>
  ${failure?html`<p class="err" role="alert">${failure}</p><button type="button" class="btn" disabled=${busy} onClick=${onReload}>${hr("reloadRoles")}</button>`:null}
  ${checked?html`<${Review} view=${view} checked=${checked}/>`:html`<div class="hub-role-assignment hub-as-body">
   ${!initialRole&&!assignment?html`<label class="field"><span>${hr("role")}</span><select value=${roleId} disabled=${busy} onChange=${e=>{setRoleId(e.target.value);setSelected([]);}}>${adminLast(view.policy.roles).map(r=>html`<option key=${r.id} value=${r.id}>${roleName(r,view)}</option>`)}</select></label>`:null}
   <section class="hub-as-step"><h3>${hr("subject")}</h3>
    ${assignment?html`<div class="hub-as-fixed">${who({...selected[0],login:null})}</div>`:html`
    ${adminRole?html`<p class="s-info" data-assign-people-only>${t(role.kind==="admin"?"hubRoleAssign.adminPeopleOnly":"hubRoleAssign.rolePeopleOnly")}</p>`:null}
    <${WhoSearch} key=${adminRole?"people":"both"} client=${client} peopleOnly=${adminRole} disabled=${busy} full=${selected.length>=50} has=${has} onToggle=${toggle}/>
    ${resolve?html`<${PeoplePaste} resolve=${resolve} view=${p=>({id:personKey(p.person),name:p.displayName||p.login||"",detail:p.login&&p.login!==p.displayName?p.login:""})} disabled=${busy} already=${row=>has({kind:"person",key:row.person})?pasteText("alreadyListed"):null}
     onAdd=${rows=>{const fit=rows.slice(0,Math.max(0,50-selected.length));for(const row of fit)add({kind:"person",key:row.person,name:row.displayName,login:row.login});return {notAdded:rows.slice(fit.length).map(row=>({id:personKey(row.person),reason:pasteText("overLimit",50)}))};}}/>`:null}
    ${selected.length?html`<div class="hub-as-picked"><h4 class="hub-as-count">${ra("selected",selected.length)}</h4><ul>${selected.map(s=>html`<li key=${s.kind+personKey(s.key)}>${who(s)}
      <button type="button" class="hub-role-row-open hub-as-remove" disabled=${busy} aria-label=${hr("removeSelection",s.name)} onClick=${()=>setSelected(old=>old.filter(row=>!same(row,s)))}>${hr("remove")}</button></li>`)}</ul>
     ${selected.some(s=>s.kind==="group")?html`<p class="note">${hr("groupCost")}</p><${AdGroupsNote}/>`:null}</div>`:null}`}
   </section>
   <section class="hub-as-step"><h3>${hr("appliesTo")}</h3>
    ${scoped?html`<div class="hub-as-radios" role="radiogroup" aria-label=${hr("appliesTo")}>
     ${radio(!whole,busy,()=>setWhole(false),hr("scopeGroup"),ra("scopeGroupHelp"))}
     ${!whole?html`<div class="hub-as-scope">${scope?html`<span class="hub-as-name"><strong>${scope.name}</strong>${groupPath(scope.dn)?html`<small class="note hub-mb-path">${pathText(groupPath(scope.dn))}</small>`:null}</span><button type="button" class="btn btn-sm" disabled=${busy} onClick=${()=>setScope(null)}>${hr("changeSubject")}</button>`
      :html`<${RoleSearch} client=${client} kind="group" id="hubRoleScope" disabled=${busy} onPick=${row=>setScope({key:row.key,dn:row.dn,name:row.name})}/>`}</div>`:null}
     ${radio(whole,busy||!canWhole,()=>setWhole(true),hr("wholeHub"),ra(canWhole?"wholeHubHelp":"wholeHubAdminOnly"))}</div>`
    :html`<p class="hub-as-static"><strong>${hr("wholeHub")}</strong><small class="note">${ra(adminRole?"adminScope":"noTeamScope")}</small></p>`}
   </section>
   <details open=${!!assignment} class="hub-role-more hub-as-more"><summary>${hr("moreOptions")}</summary><div class="grid2"><label class="field"><span>${hr("start")}</span><input type="datetime-local" value=${start} disabled=${busy} onInput=${e=>setStart(e.target.value)}/></label><label class="field"><span>${hr("ends")}</span><input type="datetime-local" value=${end} disabled=${busy} onInput=${e=>setEnd(e.target.value)}/></label></div>
    ${role.permissions.includes("pair_fleet")?html`<label class="field hub-as-limit"><span>${hr("limitPeople")}</span><input type="number" class="hub-as-num" min="0" max="8" step="1" inputmode="numeric" value=${limit} placeholder=${String(role.defaultMaxFleets)} disabled=${busy} aria-describedby="hubRoleLimitNote" onInput=${e=>setLimit(e.target.value)}/></label><small class="note" id="hubRoleLimitNote">${ra("limitHint",role.defaultMaxFleets)}</small>`:null}</details>
  </div>`}</${Dialog}>`;
}
