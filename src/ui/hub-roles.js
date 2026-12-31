/** Role navigation/presentation. Every mutation still uses the server's single checked policy proposal. */
import {html,useEffect,useRef,useState} from "/assets/app-html.js";
import {register,t} from "/assets/app-i18n.js";
import {Dialog} from "/assets/ui-dialog.js";
import {hr,linkRoleCss} from "./hub-roles-strings.js";
import {RoleWizard,AssignPanel,PermissionSections,Review,groupName,groupPath,pathText,endText,sameNamed} from "./hub-role-forms.js";
import {AuditTab} from "./hub-audit-record.js";
import {personKey,personName,roleName,roleDescription,assignedSubjects,assignmentCount,subjectId,scopeName,roleError,permissionGroups} from "./hub-role-view.js";
import { dateTimeText } from "/assets/clock-text.js";
const copy=value=>structuredClone(value);
// S-305: the Administrator role is listed last (the last column, the last phone row), so the first role is never the most powerful one.
const adminLast=roles=>[...roles.filter(r=>r.kind!=="admin"),...roles.filter(r=>r.kind==="admin")];
function Tabs({items,value,onChange,disabled=false,label}){
 return html`<div class="hub-role-tabs" role="tablist" aria-label=${label}>${items.map(item=>html`<button key=${item.key} type="button" role="tab" tabindex=${item.key===value?0:-1} onKeyDown=${e=>{const at=items.findIndex(row=>row.key===value),keys={ArrowRight:(at+1)%items.length,ArrowLeft:(at+items.length-1)%items.length,Home:0,End:items.length-1};if(Object.hasOwn(keys,e.key)){e.preventDefault();const next=keys[e.key];onChange(items[next].key);(e.currentTarget||e.target).parentNode.querySelectorAll('[role="tab"]')[next]?.focus();}}} aria-selected=${item.key===value} class=${item.key===value?"is-active":""} disabled=${disabled} onClick=${()=>onChange(item.key)}>${item.label}</button>`)}</div>`;
}
/* M-4187 R1 (the M-3883 design): the roles page is one table that compares them. New words and helpers live in this module:
   hub-roles-strings.js and hub-role-view.js are shared with Permissions' summary, which an open tab may hold from the release
   before (Prism #4863), so this page imports only what those modules already exported there. */
register("hubRoleMatrix",{
 en:{corner:"What each role can do",yes:"Allowed",no:"Not allowed",held:"{0} of {1} permissions",fleetLimit:"Default Fleet limit {0}",adminFixed:"Built-in Hub administration permissions, including creating rooms.",
  members:"Members",memberName:"Name",memberType:"Type",typePerson:"Person",typeGroup:"AD group",
  selected:"{0} selected",removeFromRole:"Remove from this role",clearSelection:"Clear selection",selectRow:"Select {0}, {1}",
  nestedHelp:"This group includes nested groups. Remove it in the allowed list.",
  nestedAsk:"This group includes nested groups. Ask a Hub administrator to remove it in the allowed list.",
  filterName:"Filter by name",show:"Show",youMark:" (You)",listSep:", ",
  rootTitle:"Give yourself chat, sharing and Fleets",
  rootText:"Running this Hub as its first administrator doesn't give you chat, agent sharing or Fleets of your own. The button adds all three, up to 8 Fleets, and shows what changes before anything is saved.",
  rootTextOff:"Running this Hub as its first administrator doesn't give you chat, agent sharing or Fleets of your own.",
  rootOff:"Group permissions are switched off. Switch them back on to apply these."},
 "zh-TW":{corner:"各角色可以做什麼",yes:"可以",no:"不可以",held:"{0}／{1} 項權限",fleetLimit:"預設 Fleet 台數上限 {0}",adminFixed:"內建的 Hub 管理權限，包含開房間。",
  members:"指派對象",memberName:"名稱",memberType:"類型",typePerson:"人員",typeGroup:"AD 群組",
  selected:"已選取 {0} 項",removeFromRole:"從這個角色移除",clearSelection:"取消選取",selectRow:"選取 {0}，{1}",
  nestedHelp:"這個群組包含子群組，請到允許清單移除。",
  nestedAsk:"這個群組包含子群組，請 Hub 管理員到允許清單移除。",
  filterName:"以名稱篩選",show:"顯示",youMark:"（你）",listSep:"、",
  rootTitle:"為自己開啟聊天、分享和 Fleet",
  rootText:"以第一位管理員身分管理這個 Hub，不包含自己聊天、分享 Agent 和連接 Fleet。按下按鈕即可一次取得（最多 8 台 Fleet），儲存前會先顯示有什麼改變。",
  rootTextOff:"以第一位管理員身分管理這個 Hub，不包含自己聊天、分享 Agent 和連接 Fleet。",
  rootOff:"群組權限目前已關閉。重新開啟後才能套用。"}});
const hm=(key,...args)=>t(`hubRoleMatrix.${key}`,...args);
/** What a role lets its holders do, as the server decides it: Hub administration (hub.admin) always includes creating rooms
 *  (roles/authority.ts adminCanCreate; Features → Rooms governs everyone else), though the stored role never lists it.
 *  Display only: every policy proposal keeps the stored permissions. */
export const grantedPermissions=role=>role.permissions.includes("hub.admin")&&!role.permissions.includes("rooms.create")?[...role.permissions,"rooms.create"]:role.permissions;
/** Listed only where the Hub offers it. Here and in hub-role-forms.js: a tab from before the update has no such export there. */
const EXPORT="audit.export",offersExport=view=>!!view?.permissions?.includes(EXPORT);
/** Every permission the pages show, in their three groups (the Administrator's own "Edit roles and Hub settings" under Running the Hub). */
export const shownGroups=view=>permissionGroups.map(g=>g.key==="runningHub"?{...g,permissions:[...g.permissions,...(offersExport(view)?[EXPORT]:[]),"hub.admin"]}:g);
/** One permission count everywhere: of the permissions the pages show (reserved ones are never shown, so never counted). */
export const permissionTally=(role,view)=>{const shown=shownGroups(view).flatMap(g=>g.permissions);return {held:grantedPermissions(role).filter(p=>shown.includes(p)).length,total:shown.length};};
const kindText=role=>hr(role.kind==="custom"?"custom":role.kind==="carried-over"?"carried":"builtin");
/** Holders in a column head: each part on its own line, no separator ("1 person" / "1 AD group"), so a role with both never
 *  widens its column past a 1024 tablet or leaves a "·" at a line end (the leader, R2 captures). */
const holders=(view,role)=>assignmentCount(view,role).split(" · ").map(part=>html`<span class="hub-rm-part">${part}</span>`);
function RoleMatrix({view,busy,canEdit,onOpen,onCreate,focusRole=null,onFocused}){
 const roles=adminLast(view.policy.roles),groups=shownGroups(view),box=useRef(null);
 // Prism (#4870): back from a role's page, focus returns to that role's button in the layout on screen.
 useEffect(()=>{if(!focusRole)return;const phone=globalThis.window?.matchMedia?.("(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)")?.matches;
  [...(box.current?.querySelectorAll(phone?".hub-rm-row":".hub-rm-role")||[])].find(b=>b.getAttribute("data-role")===focusRole)?.focus?.();onFocused?.();},[]);
 return html`<section class="card hub-rm" ref=${box}><div class="hub-card-head"><h2>${hr("roles")}</h2>${canEdit?html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${onCreate}>${hr("newRole")}</button>`:null}</div>
  <div class="hub-rm-wide"><table class="hub-rm-table"><thead><tr><th scope="col" class="hub-rm-corner">${hm("corner")}</th>${roles.map(role=>html`<th scope="col" key=${role.id}>
    <button type="button" class="hub-rm-role" data-role=${role.id} disabled=${busy} onClick=${()=>onOpen(role.id)}><span class="hub-rm-name">${roleName(role,view)}</span> <span class="hub-rm-sub">${kindText(role)}</span> <span class="hub-rm-sub">${holders(view,role)}</span></button></th>`)}</tr></thead>
   ${groups.map(group=>html`<tbody key=${group.key}><tr class="hub-rm-group"><th scope="colgroup" colspan=${roles.length+1}>${hr(group.key)}</th></tr>
    ${group.permissions.map(p=>html`<tr key=${p}><th scope="row" title=${hr("description_"+p)}>${hr(p)}${p.startsWith("team.")?html` <span class="tag">${hr("teamFuture")}</span>`:null}</th>${roles.map(role=>{const on=grantedPermissions(role).includes(p);return html`<td key=${role.id} class=${on?"is-on":"is-off"}><span aria-hidden="true">${on?"✓":"–"}</span><span class="sr-only">${hm(on?"yes":"no")}</span></td>`;})}</tr>`)}</tbody>`)}
   <tfoot><tr><th scope="row">${hr("quota")}</th>${roles.map(role=>html`<td key=${role.id}>${role.defaultMaxFleets}</td>`)}</tr></tfoot></table></div>
  <ul class="hub-rm-narrow">${roles.map(role=>{const n=permissionTally(role,view);return html`<li key=${role.id}><button type="button" class="hub-rm-row" data-role=${role.id} disabled=${busy} onClick=${()=>onOpen(role.id)}>
    <span class="hub-rm-row-main"><strong>${roleName(role,view)}</strong><span class="hub-rm-sub">${kindText(role)} · ${assignmentCount(view,role)}</span>
     <span class="hub-rm-sub">${hm("held",n.held,n.total)} · ${hm("fleetLimit",role.defaultMaxFleets)}</span></span><span aria-hidden="true" class="hub-rm-chev">›</span></button></li>`;})}</ul></section>`;
}
/** M-4187 R5 (the M-3883 design §5): People as a table: Name, Type, Roles, Applies to. A name filter and All / People / AD groups
 *  as one switch. Roles are words, not tags; "(You)" follows your own name as text; a group by its name, with its path when two
 *  share it. A name opens that person's or group's roles, as before. No selection here (user 12-06, Q3).
 *  Prism and Lumen (#4886): each role stays with its scope. A person or group is one row per scope it holds roles in (Name and
 *  Type span them), and each such row lists that scope's roles, so "Manager for Sales North, Member for the whole Hub" never
 *  reads as two loose lists. */
function People({view,roleId=null,busy,onOpen,onAssign}){
 const [filter,setFilter]=useState("all"),[q,setQ]=useState(""),needle=q.trim().toLocaleLowerCase();
 const clash=sameNamed(view),shared=dn=>!!dn&&clash.has(groupName(dn).toLowerCase());
 const path=(dn,id=null)=>shared(dn)?html` <small class="note hub-mb-path" id=${id}>${pathText(groupPath(dn))}</small>`:null;
 const order=adminLast(view.policy.roles).map(r=>r.id),sep=hm("listSep");
 const all=assignedSubjects(view,roleId).map(row=>({...row,label:memberName(view,row.subject)}));
 const rows=all.filter(row=>(filter==="all"||row.subject.kind===filter)&&(!needle||row.label.toLocaleLowerCase().includes(needle)));
 // One part per scope, the whole Hub first, then the groups as the assignments list them; each part's roles in the matrix's order.
 const parts=row=>{const by=new Map(),put=(scope,id)=>{const k=scope?.kind==="group"?JSON.stringify(scope.group??scope.dn):"hub";if(!by.has(k))by.set(k,{key:k,scope,ids:new Set()});by.get(k).ids.add(id);};
  if(row.fixed)put({kind:"hub"},"builtin:admin");for(const a of row.assignments)put(a.scope,a.roleId);
  return [...by.values()].sort((a,b)=>(a.key==="hub"?0:1)-(b.key==="hub"?0:1)).map(part=>({...part,names:[...new Set([...part.ids].sort((a,b)=>order.indexOf(a)-order.indexOf(b)).map(id=>id==="builtin:admin"&&row.fixed&&!view.policy.roles.some(r=>r.id===id)?hr("admin"):roleName(view.policy.roles.find(r=>r.id===id),view)))]}));};
 const mine=row=>row.subject.kind==="person"&&personKey(row.subject.person)===personKey(view.actor);
 const head=[hm("memberName"),hm("memberType"),hr("roles"),hr("appliesTo")],cols=["hub-pp-c-name","hub-pp-c-type","hub-pp-c-roles","hub-pp-c-scope"];
 const shows=[["all",hr("all")],["person",hr("people")],["group",hr("groups")]];
 const scopeCell=part=>html`<td data-label=${head[3]}><span class="hub-pp-scope">${appliesTo(part.scope)}${part.scope?.kind==="group"?path(part.scope.dn??part.scope.name):null}</span></td>`;
 return html`<section class="card hub-role-people"><div class="hub-pp-bar">
   <div class="field hub-pp-find"><input type="search" class="hub-pp-filter" aria-label=${hm("filterName")} placeholder=${hm("filterName")} value=${q} disabled=${busy} onInput=${e=>setQ(e.target.value)}/></div>
   <div class="field hub-pp-show"><div class="s-seg" role="radiogroup" aria-label=${hm("show")}>${shows.map(([key,label])=>html`<label key=${key} class=${`s-seg-opt${filter===key?" on":""}`}><input type="radio" name="hubPeopleShow" value=${key} checked=${filter===key} disabled=${busy} onChange=${()=>setFilter(key)}/>${label}</label>`)}</div></div>
   ${onAssign?html`<button type="button" class="btn btn-primary hub-pp-assign" disabled=${busy} onClick=${onAssign}>${hr("assignPeople")}</button>`:null}</div>
  ${all.length?html`<table class="hub-mb-table hub-pp-table"><thead><tr>${head.map((h,i)=>html`<th scope="col" class=${cols[i]} key=${h}>${h}</th>`)}</tr></thead><tbody>
   ${rows.map((row,i)=>{const own=parts(row),n=own.length,end=i===rows.length-1?" is-end":"";
    // Prism (#4886): two groups that share a name are told apart by their path, so the name's button carries it as its description.
    const pathId=row.subject.kind==="group"&&shared(row.subject.dn)?`hubPpPath${i}`:null;
    return own.map((part,j)=>html`<tr key=${row.id+"|"+part.key} class=${[j?"is-more":"",j<n-1?"has-more":""].filter(Boolean).join(" ")}>${j===0?html`<th scope="row" rowspan=${n} class=${end.trim()} data-label=${head[0]}><span class="hub-mb-name"><button type="button" class="hub-role-row-open" disabled=${busy} aria-describedby=${pathId} onClick=${()=>onOpen(row.subject)}>${row.label}</button>${mine(row)?html`<span class="hub-pp-you">${hm("youMark")}</span>`:null}</span>${row.subject.kind==="group"?path(row.subject.dn,pathId):null}</th>
     <td rowspan=${n} class=${end.trim()} data-label=${head[1]}>${hm(row.subject.kind==="person"?"typePerson":"typeGroup")}</td>`:null}<td data-label=${head[2]}><span class="hub-pp-roles">${part.names.map((name,k)=>html`${k?sep:null}<span class="hub-pp-role">${name}</span>`)}</span></td>${scopeCell(part)}</tr>`);})}
   ${!rows.length?html`<tr><td colspan="4" class="hub-mb-empty">${t("hubRoleAssign.none")}</td></tr>`:null}</tbody></table>`:html`<p class="note">${hr("nobodyAssigned")}</p>`}</section>`;
}
function PersonRoles({view,subject,busy,onBack,onEdit,onRemove}){
 const row=assignedSubjects(view).find(row=>row.id===subjectId(subject)),own=subject.kind==="person"&&personKey(subject.person)===personKey(view.actor),canAssign=view.management.includes("roles.assign");
 return html`<section class="card hub-role-person"><button type="button" class="btn btn-sm" disabled=${busy} onClick=${onBack}>‹ ${hr("people")}</button><h2>${row?.name||hr("unknownPerson")}${own?html` <span class="tag">${hr("you")}</span>`:null}</h2>${own?html`<p class="s-info">${hr("selfHelp")}</p>`:null}
  <ul class="hub-rows">${row?.fixed?html`<li class="s-row hub-row"><span class="hub-row-text"><strong>${hr("admin")}</strong><small class="note">${hr("firstAdminHelp")}</small></span></li>`:null}
   ${row?.assignments.map(a=>html`<li class="s-row hub-row" key=${a.id}><span class="hub-row-text"><strong>${roleName(view.policy.roles.find(r=>r.id===a.roleId),view)}</strong><small class="note">${scopeName(a.scope)} · ${a.expiresAt?dateTimeText(a.expiresAt):hr("noEnd")}</small></span>
    ${canAssign?html`<div class="s-actions"><button type="button" class="btn btn-sm" disabled=${busy||own} onClick=${()=>onEdit(a)}>${hr("edit")}</button><button type="button" class="btn btn-sm danger" disabled=${busy||own} onClick=${()=>onRemove(a)}>${hr("remove")}</button></div>`:null}</li>`)}</ul></section>`;
}
const memberName=(view,s)=>s.kind==="person"?personName(view,s.person):groupName(s.dn);
const appliesTo=scope=>scope?.kind==="group"?groupName(scope.dn??scope.name):hr("wholeHub");
/** Prism (#4870): AD groups that share a name (Sales North in two OUs) are told apart by their path, wherever either shows. */
/** M-4187 R2: a role's members as a table, one row per assignment (the first administrator's fixed row first). A name opens
 *  that assignment to change its scope, end or Fleet limit; your own rows are changed by another administrator. */
function Members({view,role,busy,canAssign,picked,onPick,onAssign,onEdit,onRemove}){
 const rows=view.policy.assignments.filter(a=>a.roleId===role.id),fixed=role.id==="builtin:admin";
 const mine=s=>s.kind==="person"&&personKey(s.person)===personKey(view.actor),you=s=>mine(s)?html` <span class="tag">${hr("you")}</span>`:null;
 const head=[hm("memberName"),hm("memberType"),hr("appliesTo"),hr("ends")],clash=sameNamed(view),cols=["hub-mb-c-name","hub-mb-c-type","hub-mb-c-scope","hub-mb-c-ends"];
 const path=dn=>dn&&clash.has(groupName(dn).toLowerCase())?html` <small class="note hub-mb-path">${pathText(groupPath(dn))}</small>`:null;
 // The box's name says which scope it ticks, with the path when another group on the page shares the name (Prism #4877).
 const scopeLabel=scope=>{const dn=scope?.kind==="group"?scope.dn??scope.name:null;return dn?(clash.has(groupName(dn).toLowerCase())?`${groupName(dn)} (${groupPath(dn)})`:groupName(dn)):hr("wholeHub");};
 // M-4187 R3 (the M-3883 design §3): rows you may change carry a checkbox; your own rows and the first administrator's are
 // disabled, their reason already under the name. Ticking swaps the bar for the selection's actions; nothing else moves.
 // Prism (#4877): an AD group carried over with nested groups is the allowed list's (the Roles route refuses its removal), so it
 // is not ticked here either; its note points there.
 const nested=a=>a.subject.kind==="group"&&a.subject.includeNested===true,locked=a=>mine(a.subject)||nested(a);
 // Prism (#4877) P3: only a Hub administrator can open the allowed list (panel-hub.js offers it to admin); a delegated assigner is
 // told whom to ask instead of a link that lands back on Roles.
 const admin=view.management.includes("hub.admin");
 const pickable=canAssign?rows.filter(a=>!locked(a)).map(a=>a.id):[],sel=pickable.filter(id=>picked.has(id));
 const all=pickable.length>0&&sel.length===pickable.length,some=sel.length>0&&!all,setAll=on=>onPick(new Set(on?pickable:[]));
 const toggle=id=>{const next=new Set(sel);if(next.has(id))next.delete(id);else next.add(id);onPick(next);};
 // The label is the tap target (44 px on touch); the box itself is drawn small, as in the paste list.
 const box=(label,checked,disabled,onChange,extra={},text=null)=>html`<label class="hub-mb-hit"><input type="checkbox" aria-label=${text?null:label} checked=${checked} disabled=${disabled} onChange=${onChange} ...${extra}/>${text?html`<span>${text}</span>`:null}</label>`;
 return html`<section class="hub-role-members">${canAssign?html`<div class="hub-role-members-bar">
   ${pickable.length?html`<span class="hub-mb-all">${box(hr("selectAll"),all,busy,e=>setAll(e.target.checked),{indeterminate:some},hr("selectAll"))}</span>`:null}
   ${sel.length?html`<span class="hub-mb-count" role="status">${hm("selected",sel.length)}</span><button type="button" class="btn danger" disabled=${busy} onClick=${()=>onRemove(sel)}>${hm("removeFromRole")}</button><button type="button" class="hub-role-row-open hub-mb-clear" disabled=${busy} onClick=${()=>onPick(new Set())}>${hm("clearSelection")}</button>`
    :html`<button type="button" class="btn btn-primary" disabled=${busy} onClick=${onAssign}>${hr("assignPeople")}</button>`}</div>`:null}
  <table class=${`hub-mb-table${canAssign?" is-selectable":""}`}><thead><tr>${canAssign?html`<th scope="col" class="hub-mb-check">${box(hr("selectAll"),all,busy||!pickable.length,e=>setAll(e.target.checked),{indeterminate:some})}</th>`:null}${head.map((h,i)=>html`<th scope="col" class=${cols[i]} key=${h}>${h}</th>`)}</tr></thead><tbody>
   ${fixed?html`<tr class="is-fixed">${canAssign?html`<td class="hub-mb-check">${box(hm("selectRow",personName(view,view.root),hr("wholeHub")),false,true,()=>{})}</td>`:null}<th scope="row" data-label=${head[0]}><span class="hub-mb-name">${personName(view,view.root)}${you({kind:"person",person:view.root})}</span><small class="note">${hr("firstAdminHelp")}</small></th>
    <td data-label=${head[1]}>${hm("typePerson")}</td><td data-label=${head[2]}>${hr("wholeHub")}</td><td data-label=${head[3]}>${hr("noEnd")}</td></tr>`:null}
   ${rows.map(a=>html`<tr key=${a.id} class=${sel.includes(a.id)?"is-selected":""}>${canAssign?html`<td class="hub-mb-check">${box(hm("selectRow",memberName(view,a.subject),scopeLabel(a.scope)),sel.includes(a.id),busy||locked(a),()=>toggle(a.id))}</td>`:null}<th scope="row" data-label=${head[0]}>${canAssign&&!mine(a.subject)?html`<button type="button" class="hub-role-row-open hub-mb-name" disabled=${busy} onClick=${()=>onEdit(a)}>${memberName(view,a.subject)}</button>`:html`<span class="hub-mb-name">${memberName(view,a.subject)}${you(a.subject)}</span>`}${a.subject.kind==="group"?path(a.subject.dn):null}${mine(a.subject)&&canAssign?html`<small class="note">${hr("selfHelp")}</small>`:null}${nested(a)&&canAssign&&!mine(a.subject)?(admin?html`<small class="note">${hm("nestedHelp")}</small><a class="hub-role-row-open hub-mb-allowed" href="/ui/hub/admin?view=allowed-list">${hr("openAllowedList")}</a>`:html`<small class="note">${hm("nestedAsk")}</small>`):null}</th>
    <td data-label=${head[1]}>${hm(a.subject.kind==="person"?"typePerson":"typeGroup")}</td><td data-label=${head[2]}><span>${appliesTo(a.scope)}${a.scope?.kind==="group"?path(a.scope.dn??a.scope.name):null}</span></td><td data-label=${head[3]}>${a.expiresAt?endText(a.expiresAt):hr("noEnd")}</td></tr>`)}
   ${!rows.length&&!fixed?html`<tr><td colspan=${canAssign?5:4} class="hub-mb-empty">${hr("nobodyAssigned")}</td></tr>`:null}</tbody></table></section>`;
}
function RolePage({view,role,busy,canEdit,canAssign,picked,onPick,onBack,onAssign,onEdit,onDelete,onEditAssignment,onRemoveMany}){
 const [tab,setTab]=useState("members"),editable=canEdit&&!["admin","carried-over"].includes(role.kind)&&!role.id.startsWith("root-self:");
 // Prism (#4870): Members counts holders (a person or group once), as the table's head does; each assignment keeps its row.
 const count=assignedSubjects(view,role.id).length,tally=permissionTally(role,view);
 // The leader (#4863 captures): the role opened halfway down the page, under "Who can do what". Bring its top into view.
 const top=useRef(null);useEffect(()=>{top.current?.scrollIntoView?.({block:"start"});top.current?.querySelector("h2")?.focus?.({preventScroll:true});},[]);
 return html`<section class="hub-role-detail" ref=${top}><button type="button" class="hub-role-row-open hub-role-back" disabled=${busy} onClick=${onBack}>‹ ${hr("roles")}</button>
  <div class="hub-card-head hub-role-titlebar"><div><h2 tabindex="-1">${roleName(role,view)}</h2><p class="hub-role-facts">${kindText(role)} · ${hm("fleetLimit",role.defaultMaxFleets)}</p></div>
  ${editable&&role.kind==="custom"?html`<details class="hub-role-menu"><summary>${hr("more")}</summary><button type="button" class="btn danger" disabled=${busy} onClick=${onDelete}>${hr("delete")}</button></details>`:null}</div><p class="hub-role-desc">${roleDescription(role,view)}</p>
  <${Tabs} label=${roleName(role,view)} items=${[{key:"members",label:hm("members")+" · "+count},{key:"permissions",label:hr("permissions")+" · "+hr("permissionCount",tally.held,tally.total)}]} value=${tab} disabled=${busy} onChange=${setTab}/>
  ${tab==="members"?html`<${Members} key=${role.id} view=${view} role=${role} busy=${busy} canAssign=${canAssign} picked=${picked} onPick=${onPick} onAssign=${onAssign} onEdit=${onEditAssignment} onRemove=${onRemoveMany}/>`:html`<section class="hub-role-permissions-tab">${editable?html`<div class="hub-role-members-bar"><button type="button" class="btn" disabled=${busy} onClick=${onEdit}>${hr("editPermissions")}</button></div>`:null}
   ${role.kind==="admin"?html`<p class="s-info">${hm("adminFixed")}</p>`:null}${role.kind==="carried-over"?html`<p class="note">${hr("inherited")}</p>`:null}<${PermissionSections} permissions=${grantedPermissions(role)} readOnly=${true} administrator=${true} exporting=${offersExport(view)} marks=${{yes:hm("yes"),no:hm("no")}}/></section>`}</section>`;
}
// S-299 (Prism): a saved role change (root defaults too) tells Permissions' "Who can do what" to read again.
const permissionsChanged=()=>{try{globalThis.window?.dispatchEvent(new Event("agend:hub-permissions-changed"));}catch{/* no window */}};
/** `start`: "audit" (with a number behind it, so that asking again counts) opens the audit log, for the notice in Administration. */
export function HubRoles({client,start=null}){
 const [picked,setPicked]=useState(()=>new Set()),[back,setBack]=useState(null),[styled,setStyled]=useState(null),[styleRetry,setStyleRetry]=useState(0),[view,setView]=useState(null),[failure,setFailure]=useState(null),[busy,setBusy]=useState(false),[saved,setSaved]=useState(false),[reload,setReload]=useState(0),[tab,setTab]=useState(start?"audit":"roles"),[page,setPage]=useState(null),[wizard,setWizard]=useState(null),[assign,setAssign]=useState(null),[settings,setSettings]=useState(false),[checked,setChecked]=useState(null);
 const epoch=useRef(0),writing=useRef(false);
 useEffect(()=>{let live=true;linkRoleCss().then(out=>{if(live)setStyled(out);});return()=>{live=false;};},[styleRetry]);
 useEffect(()=>{let live=true;const mine=++epoch.current;setView(null);setChecked(null);setWizard(null);setAssign(null);setSettings(false);
  Promise.resolve().then(()=>client.roles()).then(out=>{if(!live||mine!==epoch.current)return;if(out.ok){setView(out.view);setFailure(null);if(!out.view.policy)setTab(out.view.management.includes("audit.view")?"audit":"roles");}else setFailure(roleError(out));},()=>{if(live&&mine===epoch.current)setFailure(hr("failed"));});
  const end=client.onSignedOut?.(()=>{epoch.current++;writing.current=false;setView(null);setChecked(null);setWizard(null);setAssign(null);setSettings(false);setBusy(false);setFailure(hr("denied"));});return()=>{live=false;epoch.current++;end?.();};
 },[client,reload]);
 useEffect(()=>{if(!start)return;setTab("audit");setPage(null);setWizard(null);setChecked(null);setFailure(null);},[start]);
 const preview=async(policy,origin="page",rootSelf=false)=>{
  if(writing.current)return;writing.current=true;setBusy(true);setFailure(null);setSaved(false);setChecked(null);const mine=++epoch.current;let out;try{out=rootSelf?await client.roleRootPreview():await client.rolePreview(policy);}catch{out={ok:false};}
  if(mine!==epoch.current)return;writing.current=false;setBusy(false);if(out.ok)setChecked({policy,rootSelf,origin,...out});else setFailure(roleError(out,true));
 };
 const apply=async()=>{
  if(!checked||writing.current)return;writing.current=true;setBusy(true);setFailure(null);const selected=checked,mine=++epoch.current;let out;try{out=selected.rootSelf?await client.roleRootApply(selected.previewDigest):await client.roleApply(selected.policy,selected.previewDigest);}catch{out={ok:false};}
  if(mine!==epoch.current)return;writing.current=false;setBusy(false);setChecked(null);
  if(out.ok){permissionsChanged();setPicked(new Set());if(wizard)setPage({kind:"role",id:wizard.id});setWizard(null);setAssign(null);setSettings(false);setSaved(true);setReload(n=>n+1);}else setFailure(roleError(out,true));
 };
 const remember=row=>setView(previous=>({...previous,personLabels:[...(previous.personLabels||[]).filter(p=>p.id!==personKey(row.key)),{id:personKey(row.key),name:row.name}]}));
 const close=()=>{if(busy)return;setChecked(null);setFailure(null);setWizard(null);setAssign(null);setSettings(false);};
 const openAssign=(roleId,assignment=null)=>{setChecked(null);setFailure(null);setAssign({roleId,assignment});};
 const refresh=()=>{setWizard(null);setAssign(null);setSettings(false);setChecked(null);setPage(null);setReload(n=>n+1);};
 const remove=a=>{const next=copy(view.policy);next.assignments=next.assignments.filter(row=>row.id!==a.id);void preview(next);};
 // M-4187 R3: the ticked assignments leave this role through the same checked preview, then save, as every role change.
 const removeMany=ids=>{const out=new Set(ids),next=copy(view.policy);next.assignments=next.assignments.filter(row=>!out.has(row.id));void preview(next);};
 // A selection belongs to one role's page: opening another role (or leaving) starts empty.
 useEffect(()=>{setPicked(new Set());},[page?.kind,page?.id]);
 const root=view&&personKey(view.root)===personKey(view.actor),canEdit=!!view?.management.includes("hub.admin"),canAssign=!!view?.management.includes("roles.assign"),selectedRole=view?.policy?.roles.find(r=>r.id===page?.id);
 // M-4187 R3: a role page's check-then-save (Remove from this role, Delete role) stays in the page's place: no top tabs, and
 // Permissions' summary steps aside as it does for the page (.hub-role-page-review in hub-roles.css; not .hub-role-review, the Review component's own root, which panels show too). It opens at its heading.
 // Lumen (#4881): the add drawer's Review (origin "assign") is still on the role's page, so the page behind it keeps its look.
 const roleFlow=!!(view&&selectedRole&&!wizard&&(!checked||checked.origin==="page"||checked.origin==="assign"));
 // M-4187 R4 (Lumen #4877): a check that only removes assignments confirms with what it does: "Remove from this role" on a role's
 // page (the button that started it), "Remove" from a person's roles. Anything else keeps Save changes; deleting a role, Delete role.
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const removalOnly=!!(checked?.policy&&!checked.rootSelf&&view&&same(checked.policy.roles,view.policy.roles)&&checked.policy.rolesActive===view.policy.rolesActive
  &&checked.policy.assignments.length<view.policy.assignments.length&&checked.policy.assignments.every(a=>same(a,view.policy.assignments.find(b=>b.id===a.id))));
 const deleting=!!(checked?.policy&&view&&checked.policy.roles.length<view.policy.roles.length);
 const confirm=busy?hr("saving"):deleting?hr("delete"):removalOnly?(roleFlow?hm("removeFromRole"):hr("remove")):hr("apply");
 // M-3883 §6–7: no lead sentence; the first administrator's notice heads the page on the three top tabs, so switching tabs
 // never moves the tab strip, and it goes once used.
 const rootNotice=!!(view&&root&&!view.rootSelfUsed&&!roleFlow&&!wizard&&!checked&&!page);
 // Lumen (#4892): with group permissions switched off the defaults can't take effect, and the check would list a loss, so the
 // notice stays but its button is off and says why.
 const rootOff=view?.policy?.state==="suspended";
 // Prism (#4892): the notice's button replaces the page with its review, so focus goes to the review's heading, and back to the
 // notice's button after Back.
 const rootBack=useRef(false);
 useEffect(()=>{if(roleFlow||checked?.origin!=="page"||!checked.rootSelf)return;rootBack.current=true;const h=globalThis.document?.querySelector?.(".hub-role-root-review h2");h?.scrollIntoView?.({block:"start"});h?.focus?.({preventScroll:true});},[roleFlow,checked]);
 useEffect(()=>{if(!rootNotice||!rootBack.current)return;rootBack.current=false;globalThis.document?.querySelector?.(".hub-role-root-notice .btn")?.focus?.();},[rootNotice]);
 useEffect(()=>{if(!roleFlow||checked?.origin!=="page")return;const h=globalThis.document?.querySelector?.(".hub-role-page-review h2");h?.scrollIntoView?.({block:"start"});h?.focus?.({preventScroll:true});},[roleFlow,checked]);
 if(styled!==true)return html`<section class="card"><p role="status">${hr(styled===false?"styleFailed":"styleLoading")}</p>${styled===false?html`<button type="button" class="btn" onClick=${()=>{setStyled(null);setStyleRetry(n=>n+1);}}>${hr("retry")}</button>`:null}</section>`;
 return html`<div class="hub-roles">${rootNotice?html`<aside class="hub-role-root-notice" aria-labelledby="hubRoleRootTitle"><div class="hub-role-root-text"><h2 id="hubRoleRootTitle">${hm("rootTitle")}</h2><p>${hm(rootOff?"rootTextOff":"rootText")}</p>${rootOff?html`<p class="hub-role-root-off" id="hubRoleRootOff" data-root-off>${hm("rootOff")}</p>`:null}</div><button type="button" class="btn" disabled=${busy||rootOff} aria-describedby=${rootOff?"hubRoleRootOff":null} onClick=${()=>{if(!rootOff)preview(null,"page",true);}}>${hr("rootDefaults")}</button></aside>`:null}
  ${failure&&!assign&&!settings?html`<p class="err" role="alert">${failure}</p><button type="button" class="btn" disabled=${busy} onClick=${refresh}>${hr("reloadRoles")}</button>`:null}${saved?html`<p role="status">${hr("saved")}</p>`:null}${!view&&!failure?html`<p role="status">${hr("loading")}</p>`:null}
  ${roleFlow?null:view?html`<div class="hub-role-top"><${Tabs} label=${hr("title")} items=${[...(view.policy?[{key:"roles",label:hr("roles")},{key:"people",label:hr("people")}]:[]),...(view.management.includes("audit.view")?[{key:"audit",label:hr("audit")}]:[])]} value=${tab} disabled=${busy} onChange=${key=>{setTab(key);setPage(null);setWizard(null);setChecked(null);setFailure(null);}}/>
   ${canEdit?html`<details class="hub-role-menu"><summary aria-label=${hr("rolesSettings")}>⋯</summary><button type="button" class="btn" disabled=${busy} onClick=${()=>{setSettings(true);setChecked(null);setFailure(null);}}>${hr("rolesSettings")}</button></details>`:null}</div>`:null}
   ${view?html`
   ${checked?.origin==="page"?html`<section class=${`card${roleFlow?" hub-role-page-review":""}${checked.rootSelf?" hub-role-root-review":""}`}><h2 tabindex="-1">${hr("review")}</h2><${Review} view=${view} checked=${checked}/><div class="hub-role-actions"><button type="button" class="btn" disabled=${busy} onClick=${()=>setChecked(null)}>${hr("back")}</button><button type="button" class=${`btn ${deleting||removalOnly?"danger":"btn-primary"}`} disabled=${busy} onClick=${apply}>${confirm}</button></div></section>`:
    wizard?html`<${RoleWizard} key=${wizard.id} view=${view} role=${wizard} checked=${checked?.origin==="wizard"?checked:null} busy=${busy} onCheck=${policy=>preview(policy,"wizard")} onApply=${apply} onBack=${()=>setChecked(null)} onCancel=${close}/>`:
    tab==="audit"?html`<${AuditTab} key=${reload} client=${client} view=${view}/>`:
    page?.kind==="person"?html`<${PersonRoles} view=${view} subject=${page.subject} busy=${busy} onBack=${()=>setPage(null)} onEdit=${a=>openAssign(a.roleId,a)} onRemove=${remove}/>`:
    selectedRole?html`<${RolePage} key=${selectedRole.id} view=${view} role=${selectedRole} busy=${busy} canEdit=${canEdit} canAssign=${canAssign} onBack=${()=>{setBack(selectedRole.id);setPage(null);}} picked=${picked} onPick=${setPicked} onRemoveMany=${removeMany} onEditAssignment=${a=>openAssign(a.roleId,a)} onAssign=${()=>openAssign(selectedRole.id)} onEdit=${()=>{setChecked(null);setWizard(selectedRole);}} onDelete=${()=>{const next=copy(view.policy);next.roles=next.roles.filter(r=>r.id!==selectedRole.id);next.assignments=next.assignments.filter(a=>a.roleId!==selectedRole.id);preview(next);}}/>`:
    tab==="people"?html`<${People} view=${view} busy=${busy} onOpen=${subject=>setPage({kind:"person",subject})} onAssign=${canAssign?()=>openAssign(null):null}/>`:
    view.policy?html`<${RoleMatrix} view=${view} busy=${busy} canEdit=${canEdit} focusRole=${back} onFocused=${()=>setBack(null)} onOpen=${id=>setPage({kind:"role",id})} onCreate=${()=>{setFailure(null);setWizard({id:"custom:"+crypto.randomUUID(),kind:"custom",name:"",description:"",permissions:[],defaultMaxFleets:0});}}/>`:html`<p class="note">${hr("noPolicy")}</p>`}
   ${assign?html`<${AssignPanel} view=${view} client=${client} roleId=${assign.roleId} assignment=${assign.assignment} checked=${checked?.origin==="assign"?checked:null} busy=${busy} failure=${failure} onReload=${refresh} onCheck=${policy=>preview(policy,"assign")} onApply=${apply} onBack=${()=>setChecked(null)} onClose=${close} onRemember=${remember}/>`:null}
   ${settings?html`<${Dialog} title=${checked?hr("review"):hr("rolesSettings")} busy=${busy} onClose=${close} wide=${true} cls="hub-role-panel" actions=${checked?html`<button type="button" class="btn" disabled=${busy} onClick=${()=>setChecked(null)}>${hr("back")}</button><button type="button" class="btn btn-primary" disabled=${busy} onClick=${apply}>${hr("apply")}</button>`:null}>
    ${failure?html`<p class="err" role="alert">${failure}</p><button type="button" class="btn" disabled=${busy} onClick=${refresh}>${hr("reloadRoles")}</button>`:null}${checked?html`<${Review} view=${view} checked=${checked}/>`:html`<div class="hub-role-status"><p><span class=${`tag ${view.policy.rolesActive?"ok":"warn"}`}>${hr(view.policy.rolesActive?"on":"off")}</span></p><p>${hr("offHelp")}</p>${view.policy.state==="never-enabled"?html`<p class="s-info">${hr("selfLegacy")}</p>`:view.policy.state==="suspended"?html`<p class="s-info">${hr("selfPaused")}</p>`:null}<button type="button" class="btn" disabled=${busy} onClick=${()=>{const next=copy(view.policy);next.rolesActive=!next.rolesActive;preview(next,"settings");}}>${hr(view.policy.rolesActive?"turnOff":"turnOn")}</button>
     <h3>${hr("firstAdmin")}</h3><p>${personName(view,view.root)}</p><p class="note">${hr("firstAdminHelp")}</p><a class="btn" href="/ui/hub/admin?view=allowed-list">${hr("openAllowedList")}</a></div>`}</${Dialog}>`:null}`:null}
 </div>`;
}
