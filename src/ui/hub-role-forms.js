import {html,useMemo,useRef,useState} from "/assets/app-html.js";
import {Dialog} from "/assets/ui-dialog.js";
import {PeopleSearch} from "./hub-subject-picker.js";
import {GroupSearch} from "./hub-group-search.js";
import {hr} from "./hub-roles-strings.js";
import {personKey,personName,roleName,roleDescription,permissionGroups,management,changeLines,reviewImpact,scopeName,valueLines} from "./hub-role-view.js";
import { dateTimeText } from "/assets/clock-text.js";
// S-305: the Administrator role is listed last, so the first and default Assign is never the most powerful one.
const adminLast=roles=>[...roles.filter(r=>r.kind!=="admin"),...roles.filter(r=>r.kind==="admin")];
import { pasteText } from "./hub-people-paste.js";
import { AdGroupsNote } from "./hub-ad-groups-note.js";
import { register, t, lang } from "/assets/app-i18n.js";
// S-305 (leader, frame 12): the assign form has no permission list above it, so its people-only line names the role.
register("hubRoleAssign", {
  en: { adminPeopleOnly: "The Administrator role can be given to people only, not to AD groups.", rolePeopleOnly: "This role manages the Hub, so it can be given to people only, not to AD groups." },
  "zh-TW": { adminPeopleOnly: "管理員角色只能指派給人員，不能指派給 AD 群組。", rolePeopleOnly: "這個角色可以管理 Hub，只能指派給人員，不能指派給 AD 群組。" },
});
/** An AD group by its name (the first part of its path), never the whole path (M-4187 R2). */
export const groupName=dn=>{const m=/^cn=((?:\\.|[^,])+)/i.exec(dn||"");return m?m[1].replace(/\\(.)/g,"$1"):dn||"";};
/** The rest of an AD group's path after its name ("OU=Groups,DC=example,DC=test"), to tell same-named groups apart. */
export const groupPath=dn=>/^(?:\\.|[^,])+,(.*)$/.exec(dn||"")?.[1]??"";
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
  if(requested==="person")return {...out,people:out.candidates.map(row=>({person:row.key,displayName:row.name,login:row.login}))};
  // Retain recent rendered hits while the shared picker fetches its next query. No key is reconstructed.
  for(const row of out.candidates)candidates.current.set(row.key.objectId,row);while(candidates.current.size>256)candidates.current.delete(candidates.current.keys().next().value);
  return {...out,groups:out.candidates.map(row=>({objectId:row.key.objectId,cn:row.name,dn:row.dn}))};
 },[client]);
 const groups=useMemo(()=>({searchGroups:q=>search("group",q)}),[search]);
 // M-3975: a pasted list (people only) when several may be picked; resolved by POST /hub/v1/roles/resolve.
 const resolve=useMemo(()=>multiple&&typeof client.roleResolve==="function"?async entries=>{const out=await client.roleResolve(entries);
  return Array.isArray(out?.resolved)?{...out,resolved:out.resolved.map(row=>({...row,candidates:row.candidates.map(c=>({person:c.key,displayName:c.name,login:c.login}))}))}:out;}:undefined,[client,multiple]);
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
export function PermissionSections({permissions,onChange,disabled=false,readOnly=false,administrator=false,marks=null}){
 const groups=permissionGroups.map(group=>group.key==="runningHub"&&administrator?{...group,permissions:[...group.permissions,"hub.admin"]}:group);
 const pick=(permission,checked)=>onChange(checked?[...new Set([...permissions,permission])]:permissions.filter(p=>p!==permission));
 const count=group=>html`<span class="note">${hr("permissionCount",group.permissions.filter(p=>permissions.includes(p)).length,group.permissions.length)}</span>`;
 const list=group=>html`<div class="hub-role-permission-list">${!readOnly?html`<button type="button" class="btn btn-sm" disabled=${disabled} onClick=${()=>onChange([...new Set([...permissions,...group.permissions])])}>${hr("selectAll")}</button>`:null}
   ${group.permissions.map(p=>html`<label class=${`hub-role-permission ${readOnly?"is-readonly":"check"}`} key=${p}>
    ${readOnly?html`<span class=${`hub-role-permission-mark ${permissions.includes(p)?"is-on":"is-off"}`} role="img" aria-label=${marks?marks[permissions.includes(p)?"yes":"no"]:hr(p)}>${permissions.includes(p)?"✓":"–"}</span>`:html`<input type="checkbox" checked=${permissions.includes(p)} disabled=${disabled} onChange=${e=>pick(p,e.target.checked)}/>`}
    <span><strong>${hr(p)}</strong><small class="note">${hr("description_"+p)}</small>${p.startsWith("team.")?html`<span class="tag">${hr("teamFuture")}</span>`:null}</span></label>`)}
   ${group.key==="runningHub"&&permissions.some(p=>management.includes(p))?html`<p class="s-info">${hr("personOnly")}</p>`:null}
  </div>`;
 return html`<div class="hub-role-permissions">${groups.map(group=>readOnly?html`<section class="hub-role-permission-section is-readonly" key=${group.key}><h3 class="hub-role-permission-head"><span>${hr(group.key)}</span>${count(group)}</h3>${list(group)}</section>`
  :html`<details class="hub-role-permission-section" key=${group.key} open=${true}>
  <summary><span class="hub-role-disclosure" aria-hidden="true">›</span><strong>${hr(group.key)}</strong>${count(group)}</summary>${list(group)}</details>`)}
  <details class="hub-role-future"><summary>${hr("notAvailable")}</summary><p class="note">${hr("team.approve_join")} · ${hr("team.approve_ask")}</p></details></div>`;
}
// M-4187 R3 (Prism #4877): a removal names the group as the table does, with its path, and says which scope leaves, so two
// assignments of one subject to one role are told apart before Save. An older hub-role-view.js gives no gone: the plain line stays.
// The leader (#4877): a path only where two groups share a name (as the table and the box names), right under that name.
const shared=(view,dn)=>!!dn&&sameNamed(view).has(groupName(dn).toLowerCase());
const goneText=(view,a)=>{const dn=a.subject.kind==="group"?a.subject.dn:null;
 return html`${hr("removingRole",roleName(view.policy.roles.find(r=>r.id===a.roleId),view),dn?groupName(dn):personName(view,a.subject.person))}${shared(view,dn)?html` <small class="note hub-mb-path">${groupPath(dn)}</small>`:null}`;};
const goneDetail=(view,a)=>{const dn=a.scope?.kind==="group"?a.scope.dn??a.scope.name:null;
 return html`<p class="hub-role-gone-scope"><span class="hub-role-gone-label">${hr("appliesTo")}${colon()}</span><span class="hub-role-gone-name"><strong>${dn?groupName(dn):hr("wholeHub")}</strong>${shared(view,dn)?html` <small class="note hub-mb-path">${groupPath(dn)}</small>`:null}</span></p>`;};
export function Review({view,checked}){
 // Prism (#4877): the removed assignments come from the two policies here, not from changeLines(): a tab may hold the release's
 // hub-role-view.js (Permissions' summary loads it). changeLines() lists removals last, one per removed assignment, in the
 // current policy's order, on the release and now; those lines get their assignment so the Review can name its scope.
 const raw=changeLines(view,checked.policy,checked.rootSelf),impact=reviewImpact(checked,view);
 const gone=checked.rootSelf||!checked.policy?[]:view.policy.assignments.filter(a=>!checked.policy.assignments.some(b=>b.id===a.id)),from=raw.length-gone.length;
 const lines=raw.map((line,i)=>i>=from&&from>=0?{...line,gone:gone[i-from]}:line);
 const assignmentPermissions=(checked.policy?.assignments||[]).filter(a=>JSON.stringify(a)!==JSON.stringify(view.policy.assignments.find(old=>old.id===a.id))).flatMap(a=>checked.policy.roles.find(r=>r.id===a.roleId)?.permissions||[]);
 const warnings=[...new Set([...(checked.policy?.roles||[]).flatMap(role=>role.permissions.filter(p=>!view.policy.roles.find(r=>r.id===role.id)?.permissions.includes(p))),...assignmentPermissions].filter(p=>management.includes(p)))];
 return html`<div class="hub-role-review" data-role-review>${view.policy.state==="never-enabled"?html`<p class="s-info">${hr("selfLegacy")}</p>`:null}
  ${lines.map((line,i)=>html`<section key=${i} class="hub-role-change"><h3>${line.gone?goneText(view,line.gone):line.text}</h3>
   ${line.gone?goneDetail(view,line.gone):null}
   ${line.added?.length?html`<p><strong>${hr("added")}: </strong>${line.added.map(p=>hr(p)).join(" · ")}</p>`:null}
   ${line.removed?.length?html`<p><strong>${hr("removed")}: </strong>${line.removed.map(p=>hr(p)).join(" · ")}</p>`:null}
   ${line.added&&!line.added.length&&!line.removed.length?html`<p class="note">${hr("noPermissionChanges")}</p>`:null}
   ${line.before?.name!==line.after?.name&&line.before?.name&&line.after?.name?html`<p>${roleName(line.before,view)} → ${roleName(line.after,view)}</p>`:null}
   ${line.after?.description!==undefined?html`<p>${hr("rolePurpose")}: ${line.before?.description||"–"} → ${line.after.description||"–"}</p>`:null}
   ${line.after?.defaultMaxFleets!==undefined?html`<p>${hr("quota")}${colon()}${line.before?.defaultMaxFleets??"–"} → ${line.after.defaultMaxFleets}</p>`:null}
   ${line.after?.scope?html`<p>${hr("scope")}: ${line.before?.scope?scopeName(line.before.scope):"–"} → ${scopeName(line.after.scope)}</p>
    ${line.after.startsAt||line.before?.startsAt?html`<p>${hr("start")}: ${line.before?.startsAt?dateTimeText(line.before.startsAt):"–"} → ${line.after.startsAt?dateTimeText(line.after.startsAt):"–"}</p>`:null}
    <p>${hr("ends")}: ${line.before?.expiresAt?dateTimeText(line.before.expiresAt):hr("noEnd")} → ${line.after.expiresAt?dateTimeText(line.after.expiresAt):hr("noEnd")}</p>
    ${line.after.maxFleets!==null||line.before?.maxFleets!=null?html`<p>${hr("override")}: ${line.before?.maxFleets??"–"} → ${line.after.maxFleets??"–"}</p>`:null}`:null}
   ${line.deleted?html`<p class="note">${hr("deleteAssignments",line.removedAssignments)}</p>`:null}</section>`)}
  ${!lines.length?html`<p>${hr("nothingChanged")}</p>`:null}
  <section><h3>${hr("whatHappens")}</h3>${!impact.lost.length&&!impact.resources.length&&!impact.unknown.length?html`<p class="s-info">${hr("nobodyLoses")}</p>`:html`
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
 return html`<section class="hub-role-wizard"><div class="hub-card-head"><h2>${existing?roleName(role,view):hr("newRole")}</h2><button type="button" class="btn" disabled=${busy} onClick=${onCancel}>${hr("cancel")}</button></div>
  <ol class="hub-role-stepper" aria-label=${hr("stepCount",actual)}>${["info","permissions","review"].map((key,i)=>html`<li aria-current=${actual===i+1?"step":undefined} key=${key}><span>${i+1}</span>${hr(key)}</li>`)}</ol><p class="hub-role-step-mobile note">${hr("stepCount",actual)}</p>
  ${actual===1?html`<form class="card hub-role-info" onSubmit=${e=>{e.preventDefault();if(valid&&!busy)setStep(2);}}>
   <label class="field"><span>${hr("name")}</span><input required maxlength="120" value=${draft.name} disabled=${busy} onInput=${e=>setDraft({...draft,name:e.target.value})}/></label>
   <label class="field"><span>${hr("description")}</span><input maxlength="500" value=${draft.description} disabled=${busy} onInput=${e=>setDraft({...draft,description:e.target.value})}/></label>
   ${!existing?html`<label class="field"><span>${hr("startFrom")}</span><select value=${template} disabled=${busy} onChange=${e=>selectTemplate(e.target.value)}><option value="">${hr("blank")}</option>${view.policy.roles.filter(r=>["manager","member","custom"].includes(r.kind)&&!r.id.startsWith("root-self:")).map(r=>html`<option key=${r.id} value=${r.id}>${roleName(r,view)}</option>`)}</select></label>`:null}
   <label class="field"><span>${hr("quota")}</span><span class="hub-group-fleets"><input type="number" min="0" max="8" step="1" required value=${quota} disabled=${busy} onInput=${e=>setQuota(e.target.value)}/></span></label>
   <div class="hub-role-actions"><button type="submit" class="btn btn-primary" disabled=${busy||!valid}>${hr("continue")}</button></div></form>`:actual===2?html`<section class="card hub-role-editor"><${PermissionSections} permissions=${draft.permissions} onChange=${permissions=>setDraft({...draft,permissions})} disabled=${busy}/></section>`:html`<section class="card"><${Review} view=${view} checked=${checked}/></section>`}
  ${actual>1?html`<div class="hub-role-actions hub-role-wizard-actions"><button type="button" class="btn" disabled=${busy} onClick=${()=>{if(checked)onBack();else setStep(1);}}>${hr("back")}</button><button type="button" class="btn btn-primary" disabled=${busy||!valid} onClick=${actual===3?onApply:check}>${hr(busy?(actual===3?"saving":"checking"):actual===3?(existing?"apply":"create"):"review")}</button></div>`:null}</section>`;
}
export function AssignPanel({view,client,roleId:initialRole,assignment,checked,busy,failure,onReload,onCheck,onApply,onBack,onClose,onRemember}){
 const subjectId=assignment?.subject.kind==="person"?assignment.subject.person:assignment?.subject.group;
 const [roleId,setRoleId]=useState(assignment?.roleId||initialRole||(view.policy.roles.find(r=>r.kind==="member")||adminLast(view.policy.roles)[0])?.id),[kind,setKind]=useState(assignment?.subject.kind||"person"),[selected,setSelected]=useState(()=>assignment?[{kind:assignment.subject.kind,key:subjectId,name:assignment.subject.kind==="person"?personName(view,assignment.subject.person):groupName(assignment.subject.dn),dn:assignment.subject.dn}]:[]);
 const [whole,setWhole]=useState(assignment?.scope.kind==="hub"),[scope,setScope]=useState(assignment?.scope.kind==="group"?{key:assignment.scope.group,dn:assignment.scope.dn,name:groupName(assignment.scope.dn)}:null),[start,setStart]=useState(dateValue(assignment?.startsAt)),[end,setEnd]=useState(dateValue(assignment?.expiresAt)),[limit,setLimit]=useState(assignment?.maxFleets==null?"":String(assignment.maxFleets));
 const role=view.policy.roles.find(r=>r.id===roleId),adminRole=role.permissions.some(p=>management.includes(p)),teamRole=role.permissions.some(p=>p.startsWith("team.")),startsAt=start?new Date(start).getTime():0,expiresAt=end?new Date(end).getTime():null;
 const valid=selected.length>0&&selected.length<=50&&(!adminRole||selected.every(s=>s.kind==="person"))&&(!teamRole||adminRole||whole&&view.management.includes("hub.admin")||scope)&&Number.isFinite(startsAt)&&(expiresAt===null||Number.isFinite(expiresAt)&&expiresAt>startsAt)&&(limit===""||Number.isInteger(Number(limit))&&Number(limit)>=0&&Number(limit)<=8);
 const pick=row=>{if(assignment)setSelected([row]);else setSelected(old=>old.some(s=>s.kind===row.kind&&personKey(s.key)===personKey(row.key))?old:[...old,row]);if(row.kind==="person")onRemember(row);};
 const check=()=>{if(!valid||busy)return;const policy=copy(view.policy);
  for(const subject of selected){const replacement={id:assignment?.id||`assignment:${crypto.randomUUID()}`,roleId,subject:subject.kind==="person"?{kind:"person",person:subject.key}:{kind:"group",group:subject.key,dn:subject.dn},scope:!teamRole||adminRole||whole?{kind:"hub"}:{kind:"group",group:scope.key,dn:scope.dn},startsAt,expiresAt,maxFleets:limit===""?null:Number(limit),assignedBy:assignment?.assignedBy||view.actor,assignedAt:assignment?.assignedAt||0};
   if(assignment)policy.assignments=policy.assignments.map(row=>row.id===assignment.id?replacement:row);else policy.assignments.push(replacement);
  }onCheck(policy);
 };
 const actions=checked?html`<button type="button" class="btn" disabled=${busy} onClick=${onBack}>${hr("back")}</button><button type="button" class="btn btn-primary" disabled=${busy} onClick=${onApply}>${hr(busy?"saving":"apply")}</button>`:html`<button type="button" class="btn" disabled=${busy} onClick=${onClose}>${hr("cancel")}</button><button type="button" class="btn btn-primary" disabled=${busy||!valid} onClick=${check}>${hr("review")}</button>`;
 return html`<${Dialog} title=${checked?hr("review"):hr("assignNamed",roleName(role,view))} drawer=${true} wide=${true} cls="hub-role-panel" busy=${busy} onClose=${onClose} actions=${actions}>
  ${failure?html`<p class="err" role="alert">${failure}</p><button type="button" class="btn" disabled=${busy} onClick=${onReload}>${hr("reloadRoles")}</button>`:null}
  ${checked?html`<${Review} view=${view} checked=${checked}/>`:html`<div class="hub-role-assignment">
   <label class="field"><span>${hr("role")}</span><select value=${roleId} disabled=${busy} onChange=${e=>{setRoleId(e.target.value);setSelected([]);setKind("person");}}>${adminLast(view.policy.roles).map(r=>html`<option key=${r.id} value=${r.id}>${roleName(r,view)}</option>`)}</select></label>
   ${adminRole?html`<div class="field" data-subject-fixed="person"><span>${hr("subject")}</span><strong>${hr("people")}</strong></div>`:html`<label class="field"><span>${hr("subject")}</span><select value=${kind} disabled=${busy} onChange=${e=>setKind(e.target.value)}><option value="person">${hr("people")}</option><option value="group">${hr("groups")}</option></select></label>`}
   ${adminRole?html`<p class="s-info" data-assign-people-only>${t(role.kind==="admin"?"hubRoleAssign.adminPeopleOnly":"hubRoleAssign.rolePeopleOnly")}</p>`:kind==="group"?html`<p class="s-info">${hr("groupCost")}</p><${AdGroupsNote}/>`:null}
   ${selected.length?html`<div class="hub-role-selected-box"><div class="chips hub-role-selected">${selected.map(s=>html`<span class="tag" key=${s.kind+personKey(s.key)} title=${s.dn||null}>${s.name}<button type="button" class="icon-btn" disabled=${busy} aria-label=${hr("removeSelection",s.name)} onClick=${()=>setSelected(old=>old.filter(row=>row!==s))}>×</button></span>`)}</div>${assignment&&selected[0]?.kind==="group"&&groupPath(selected[0].dn)?html`<small class="note hub-mb-path">${groupPath(selected[0].dn)}</small>`:null}</div>`:null}
   <${RoleSearch} key=${kind} client=${client} kind=${kind} disabled=${busy||selected.length>=50} id="hubRoleSubject" onPick=${pick} multiple=${!assignment} room=${50-selected.length}
    already=${row=>selected.some(s=>s.kind==="person"&&personKey(s.key)===personKey(row.person))}/>
   ${teamRole&&!adminRole?html`<label class="field"><span>${hr("appliesTo")}</span><select value=${whole?"hub":"group"} disabled=${busy} onChange=${e=>setWhole(e.target.value==="hub")}><option value="group">${hr("scopeGroup")}</option><option value="hub" disabled=${!view.management.includes("hub.admin")}>${hr("wholeHub")}</option></select></label>${!whole?scope?html`<div class="s-row"><span><strong>${scope.name}</strong>${groupPath(scope.dn)?html` <small class="note hub-mb-path">${groupPath(scope.dn)}</small>`:null}</span><button type="button" class="btn btn-sm" disabled=${busy} onClick=${()=>setScope(null)}>${hr("changeSubject")}</button></div>`:html`<${RoleSearch} client=${client} kind="group" id="hubRoleScope" disabled=${busy} onPick=${setScope}/>`:null}`:null}
   <details open=${!!assignment} class="hub-role-more"><summary>${hr("moreOptions")}</summary><div class="grid2"><label class="field"><span>${hr("start")}</span><input type="datetime-local" value=${start} disabled=${busy} onInput=${e=>setStart(e.target.value)}/></label><label class="field"><span>${hr("ends")}</span><input type="datetime-local" value=${end} disabled=${busy} onInput=${e=>setEnd(e.target.value)}/></label></div>
   ${role.permissions.includes("pair_fleet")?html`<label class="field"><span>${hr("limitPeople")} · ${hr("quota")}${colon()}${role.defaultMaxFleets}</span><span class="hub-group-fleets"><input type="number" min="0" max="8" step="1" value=${limit} disabled=${busy} onInput=${e=>setLimit(e.target.value)}/></span></label>`:null}</details>
  </div>`}</${Dialog}>`;
}
