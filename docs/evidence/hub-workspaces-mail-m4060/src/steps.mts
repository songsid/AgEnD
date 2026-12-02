/** M-4060 design frames: today's pages, then mock blocks injected into the same real pages (no function). */
const C:any={
 en:{ws:"Workspaces",wsLead:"Each workspace has its own people, rooms, shared agents, connected Fleets and administrators. Nothing here shows anyone's chats.",
  hubTab:"Whole Hub",thisWs:"This workspace",scopeHub:"Whole Hub",first:"First workspace",people:"people",fleets:"Fleets",admin:"Administrator",open:"Open",paused:"Paused",
  newWs:"New workspace",newName:"Legal",name:"Name",slug:"Short name in the address",slugNote:"hub.example.com/w/legal · can't be changed later",firstAdmin:"First workspace administrator",firstAdminPh:"Search by name or account",
  who:"Who can join",whoPh:"Start of an AD group name, for example leg",whoNote:"Optional. The workspace administrator can change this later.",create:"Create workspace",cancel:"Cancel",
  rows:[["Example company","First workspace","248","31","Avery Chen"],["Engineering","","42","12","Casey Lin"],["Design","","18","5","Morgan Hsu"],["Finance","Paused","9","2","Taylor Yang"]],
  switchTitle:"Switch workspace",unread:"unread",choose:"Choose a workspace",chooseLead:"Your account can use these workspaces. You can switch later from the top of the sidebar.",last:"Last used",signOut:"Sign out",
  mail:"Email",mailLead:"The Hub can email people when messages for them stay unread. It uses your organization's mail server; addresses come from the directory.",mailOn:"Email people about unread messages",
  host:"SMTP server",port:"Port",sec:"Encryption",acct:"Account",pw:"Password",pwNote:"Saved. Type a new one to replace it.",fromName:"Sender name",fromAddr:"Sender address",
  wait:"Send after a message has been unread for",waits:["5 minutes","15 minutes","1 hour"],content:"What the mail may say",contents:["Only that there are unread messages","Who wrote and where (no message text)","Who, where and the first lines of the message"],
  save:"Save",test:"Send a test mail to me",status:"Last sent today 09:42 · 37 sent in the last 24 hours, 0 failed",
  pref:"Email reminders",prefOn:"Email me when messages for me stay unread",prefNote:"Sent to a•••@example.com, the address on your organization account. A mail goes out when someone @mentions you, an agent answers your question or a one-to-one message stays unread for 15 minutes. After one mail, no more are sent until you open the Hub again.",prefAll:"Also for new messages in my rooms that don't mention me",
  mFrom:"From",mTo:"To",mSubj:"Subject",mSubject:"[AgEnD Hub] 3 unread messages for you in Engineering",mHead:"3 messages for you are unread in Engineering",
  mItems:[["<b>Casey Lin</b> mentioned you in the room <b>Design review</b>","10:12"],["The agent <b>Reports</b> answered your question","10:20"],["The agent <b>Scheduler</b> sent you a one-to-one message","10:31"]],mOpen:"Open the Hub",
  mNote:"This mail doesn't include what the messages say. No more mail is sent until you open the Hub again.",mFoot:"Don't want these? <u>Turn off email reminders</u> · Sent by hub.example.com to the address on your organization account. Replies aren't read.",
  connect:"Connect this Fleet to",connectNote:"A Fleet belongs to one workspace. To move it later, disconnect and connect again."},
 "zh-TW":{ws:"工作區",wsLead:"每個工作區有自己的成員、房間、分享的 Agent、連接的 Fleet 與管理員。這裡看不到任何人的對話。",
  hubTab:"整個 Hub",thisWs:"這個工作區",scopeHub:"整個 Hub",first:"第一個工作區",people:"人",fleets:"個 Fleet",admin:"管理員",open:"開啟",paused:"已暫停",
  newWs:"新增工作區",newName:"法務部",name:"名稱",slug:"網址裡的短名稱",slugNote:"hub.example.com/w/legal · 建立後不能變更",firstAdmin:"第一位工作區管理員",firstAdminPh:"輸入姓名或帳號搜尋",
  who:"誰可以加入",whoPh:"AD 群組名稱的開頭，例如 leg",whoNote:"可以先不填，之後由工作區管理員調整。",create:"建立工作區",cancel:"取消",
  rows:[["Example company","第一個工作區","248","31","Avery Chen"],["工程部","","42","12","Casey Lin"],["設計部","","18","5","Morgan Hsu"],["財務部","已暫停","9","2","Taylor Yang"]],
  switchTitle:"切換工作區",unread:"則未讀",choose:"選擇工作區",chooseLead:"你的帳號可以使用這些工作區。之後可以從側邊欄上方切換。",last:"上次使用",signOut:"登出",
  mail:"電子郵件",mailLead:"成員有訊息一直沒讀時，Hub 可以寄信提醒。信件經由組織的郵件伺服器寄出，收件地址來自目錄。",mailOn:"有未讀訊息時寄信提醒成員",
  host:"SMTP 伺服器",port:"連接埠",sec:"加密",acct:"帳號",pw:"密碼",pwNote:"已儲存。輸入新密碼即可取代。",fromName:"寄件者名稱",fromAddr:"寄件地址",
  wait:"訊息未讀超過多久才寄信",waits:["5 分鐘","15 分鐘","1 小時"],content:"信件可以寫什麼",contents:["只說有未讀訊息","誰寫的、在哪裡（不含訊息內容）","誰、在哪裡，加上訊息開頭幾行"],
  save:"儲存",test:"寄測試信給我",status:"上次寄出：今天 09:42 · 過去 24 小時寄出 37 封，失敗 0 封",
  pref:"電子郵件提醒",prefOn:"有給我的訊息一直沒讀時，寄信給我",prefNote:"寄到 a•••@example.com，也就是你組織帳號上的地址。有人 @ 你、Agent 回答你的提問，或一對一訊息超過 15 分鐘沒讀時才寄。寄出一封後，在你回到 Hub 之前不會再寄。",prefAll:"房間裡沒有 @ 我的新訊息也算",
  mFrom:"寄件者",mTo:"收件者",mSubj:"主旨",mSubject:"[AgEnD Hub] 工程部有 3 則給你的未讀訊息",mHead:"工程部有 3 則給你的訊息還沒讀",
  mItems:[["<b>Casey Lin</b> 在房間「<b>設計審查</b>」提到你","10:12"],["Agent「<b>報表</b>」回答了你的提問","10:20"],["Agent「<b>排程</b>」傳了一對一訊息給你","10:31"]],mOpen:"開啟 Hub",
  mNote:"這封信不含訊息內容。在你回到 Hub 之前，不會再寄下一封。",mFoot:"不想再收到？<u>關閉電子郵件提醒</u> · 由 hub.example.com 寄到你組織帳號上的地址。這個信箱不收回信。",
  connect:"把這個 Fleet 連接到",connectNote:"一個 Fleet 屬於一個工作區。之後要換，先中斷連接再重新連接。"}};
const CSS=`.m-ws-list{list-style:none;margin:12px 0;padding:0;display:grid;gap:8px}.m-ws-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;padding:12px 14px;border:1px solid var(--border,rgba(128,128,128,.3));border-radius:10px}.m-ws-row b{flex:1 1 160px;min-width:0}@media(max-width:600px){.m-ws-row b{flex-basis:100%}.m-ws-row .btn{margin-inline-start:auto}}.m-ws-row .muted{font-size:13px}.m-pop{display:block;position:absolute;z-index:50;left:8px;right:8px;top:100%;padding:6px;border:1px solid var(--border,rgba(128,128,128,.35));border-radius:10px;background:var(--surface,var(--bg,#fff));box-shadow:0 8px 24px rgba(0,0,0,.18)}.m-pop h4{margin:6px 10px;font-size:12px;font-weight:600;opacity:.7}.m-pop .side-row{width:100%}.m-sw{display:inline-flex;align-items:center;gap:4px;border:0;background:none;padding:2px 0;font:inherit;font-size:13px;color:inherit;cursor:pointer}.m-choose{display:grid;gap:8px;margin:16px 0}.m-choose button{display:flex;justify-content:space-between;align-items:center;gap:10px;text-align:start;padding:12px 14px;border-radius:10px;border:1px solid var(--border,rgba(128,128,128,.35));background:none;color:inherit;font:inherit;cursor:pointer}.m-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 16px}.m-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}`;
const sel=(label:string,opts:string[],pick:number)=>`<label class="field"><span>${label}</span><select>${opts.map((o,i)=>`<option${i===pick?" selected":""}>${o}</option>`).join("")}</select></label>`;
const inp=(label:string,val:string,extra="")=>`<label class="field"><span>${label}</span><input value="${val}" ${extra}></label>`;
export async function run({page,shot,signIn,origin,lang,device}:any){
 const t=C[lang],phone=device==="phone";
 const css=()=>page.addStyleTag({content:CSS});
 // sign-in page: today, then the chooser
 await page.goto(origin+"/ui/hub");await page.locator("#hubLogin").waitFor();await shot("signin-today",{fullPage:false});
 await css();await page.evaluate((t:any)=>{const card=document.querySelector(".hub-signin-card")!;card.querySelector("h1")!.textContent=t.choose;card.querySelector(".hub-signin-lead")!.textContent=t.chooseLead;card.querySelector(".hub-signin-preview")?.remove();
  const f=card.querySelector("form")!;const d=document.createElement("div");d.className="m-choose";d.innerHTML=t.rows.slice(0,3).map((r:any,i:number)=>`<button type="button"><b>${r[0]}</b><span class="muted">${i===1?t.last:i===0?"3 "+t.unread:""}</span></button>`).join("");f.replaceWith(d);
  card.querySelector(".hub-signin-msg")!.innerHTML=`<button type="button" class="btn btn-link">${t.signOut}</button>`;},t);
 await shot("choose-new",{fullPage:false});
 // admin: this hub today
 await page.setViewportSize(phone?{width:390,height:1500}:{width:1280,height:1180});
 await signIn("/ui/hub/admin?view=this-hub");await page.locator(".hub-this-hub").waitFor();await page.waitForTimeout(800);await shot("admin-today");
 await css();
 const hubTab=()=>page.evaluate((t:any)=>{const nav=document.querySelector(".hub-admin-tabs")!;const cur=nav.querySelector(".active")!;cur.textContent=t.thisWs;cur.classList.remove("active");cur.removeAttribute("aria-current");
  const a=document.createElement("a");a.className="hub-admin-tab active";a.href="#";a.textContent=t.hubTab;nav.append(a);a.scrollIntoView({inline:"end",block:"nearest"});document.querySelector(".panel-sub .s-scope")!.textContent=t.scopeHub;},t);
 await hubTab();
 await page.evaluate((t:any)=>{const lay=document.querySelector(".s-section-layout")!;
  lay.innerHTML=`<section class="card"><div class="hub-card-head"><h3>${t.ws}</h3><button type="button" class="btn btn-sm btn-primary">${t.newWs}</button></div><p class="note">${t.wsLead}</p><ul class="m-ws-list">${t.rows.map((r:any)=>`<li class="m-ws-row"><b>${r[0]} ${r[1]?`<span class="tag${r[1]===t.paused?" warn":""}">${r[1]}</span>`:""}</b><span class="muted">${r[2]} ${t.people} · ${r[3]} ${t.fleets}</span><span class="muted">${t.admin}${t.admin==="Administrator"?": ":"："}${r[4]}</span><button type="button" class="btn btn-sm">${t.open}</button></li>`).join("")}</ul></section>
  <section class="card"><h3>${t.newWs}</h3><form class="form"><div class="m-grid"><label class="field"><span>${t.name}</span><input value="${t.newName}"></label><label class="field"><span>${t.slug}</span><input value="legal"><small class="note">${t.slugNote}</small></label></div><label class="field"><span>${t.firstAdmin}</span><input type="search" value="Riley Tsai" placeholder="${t.firstAdminPh}"></label><label class="field"><span>${t.who}</span><input type="search" placeholder="${t.whoPh}"><small class="note">${t.whoNote}</small></label><div class="m-actions"><button type="button" class="btn btn-primary">${t.create}</button><button type="button" class="btn">${t.cancel}</button></div></form></section>`;},t);
 await shot("workspaces-new");
 // mail card under the same Whole Hub tab
 await page.evaluate(({t,sel,inp}:any)=>{const S=new Function("return "+sel)(),I=new Function("return "+inp)();const lay=document.querySelector(".s-section-layout")!;
  lay.innerHTML=`<section class="card"><h3>${t.mail}</h3><p class="note">${t.mailLead}</p><form class="form"><label class="check"><input type="checkbox" role="switch" class="s-ui-toggle" checked><span>${t.mailOn}</span></label><div class="m-grid">${I(t.host,"smtp.example.com")}${I(t.port,"587")}${S(t.sec,["STARTTLS","TLS"],0)}${I(t.acct,"hub-mailer")}<label class="field"><span>${t.pw}</span><input type="password" value="••••••••••"><small class="note">${t.pwNote}</small></label>${I(t.fromName,"AgEnD Hub")}${I(t.fromAddr,"hub-noreply@example.com")}</div>${S(t.wait,t.waits,1)}${S(t.content,t.contents,1)}<div class="m-actions"><button type="button" class="btn btn-primary">${t.save}</button><button type="button" class="btn">${t.test}</button></div><p class="note" role="status">${t.status}</p></form></section>`;},{t,sel:sel.toString(),inp:inp.toString()});
 await shot("mail-new");
 // notices: today, then the person's reminder card
 await page.goto(origin+"/ui/hub?view=notices");await page.locator(".hub-notices-col").waitFor();await page.waitForTimeout(800);await shot("notices-today");
 await css();await page.evaluate((t:any)=>{const col=document.querySelector(".hub-notices-col")!;const s=document.createElement("section");s.className="card";s.innerHTML=`<h2>${t.pref}</h2><label class="check"><input type="checkbox" role="switch" class="s-ui-toggle" checked><span>${t.prefOn}</span></label><p class="note">${t.prefNote}</p><label class="check"><input type="checkbox" role="switch" class="s-ui-toggle"><span>${t.prefAll}</span></label>`;col.insertBefore(s,col.querySelector(".s-section-layout"));},t);
 await shot("mailpref-new");
 // the mail itself (rendered mail HTML, not an app page)
 await page.setViewportSize(phone?{width:390,height:700}:{width:760,height:620});
 await page.goto("about:blank");await page.setContent(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#eceef1;font-family:system-ui,'Noto Sans CJK TC',sans-serif;color:#1b1d21"><div style="background:#fff;border-bottom:1px solid #d9dce1;padding:12px 16px;font-size:13px;line-height:1.7"><div><b>${t.mFrom}</b> AgEnD Hub &lt;hub-noreply@example.com&gt;</div><div><b>${t.mTo}</b> alex@example.com</div><div><b>${t.mSubj}</b> ${t.mSubject}</div></div><div style="max-width:520px;margin:20px auto;background:#fff;border:1px solid #d9dce1;border-radius:12px;padding:24px"><div style="font-size:13px;color:#5b6068">AgEnD Hub · Example company</div><h1 style="font-size:20px;margin:10px 0 14px">${t.mHead}</h1><ul style="list-style:none;margin:0;padding:0;font-size:15px;line-height:1.5">${t.mItems.map((i:any)=>`<li style="padding:10px 0;border-top:1px solid #eceef1">${i[0]}<span style="color:#5b6068;font-size:13px"> · ${i[1]}</span></li>`).join("")}</ul><p style="margin:18px 0"><a style="display:inline-block;background:#111;color:#fff;text-decoration:none;border-radius:999px;padding:10px 20px;font-weight:600;font-size:15px">${t.mOpen}</a></p><p style="font-size:13px;color:#5b6068;line-height:1.6;margin:0">${t.mNote}</p><hr style="border:0;border-top:1px solid #eceef1;margin:16px 0"><p style="font-size:12px;color:#5b6068;line-height:1.6;margin:0">${t.mFoot}</p></div></body>`);
 await shot("mail-letter",{fullPage:true});
 await page.setViewportSize(phone?{width:390,height:844}:{width:1280,height:900});
 // chats: sidebar today, then the switcher
 await page.goto(origin+"/ui/hub");await page.locator(".hub-launch").waitFor();await page.waitForTimeout(600);
 await page.evaluate(()=>document.querySelector(".hub-launch-banner")?.remove());
 if(phone){await page.locator("#sbOpen").first().click();await page.waitForTimeout(500);}
 await shot("chats-today",{fullPage:false});
 await css();await page.evaluate((t:any)=>{const n=document.querySelector(".side-brand-name")!;const cur=t.rows[1][0];n.outerHTML=`<button type="button" class="m-sw" aria-haspopup="menu" aria-expanded="true">${cur} ▾</button>`;
  const side=document.querySelector(".side-head") as HTMLElement;side.style.position="relative";side.style.zIndex="60";side.style.overflow="visible";const p=document.createElement("div");p.className="m-pop";p.setAttribute("role","menu");
  p.innerHTML=`<h4>${t.switchTitle}</h4>`+t.rows.slice(0,3).map((r:any,i:number)=>`<button type="button" class="side-row${i===1?" active":""}" role="menuitemradio" aria-checked="${i===1}"><span class="grow">${r[0]}</span>${i===0?`<span class="tag">3</span>`:i===1?"✓":""}</button>`).join("");side.append(p);},t);
 await shot("switcher-new",{fullPage:false});
}
