import { html, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { useLease } from "/assets/app-ctx.js";
import { Dialog } from "/assets/ui-dialog.js";
import { cliLabel } from "./cli-picker.js";

register("linuxLocation", {
  en: {
    root: "Running as root",
    wsl: "Start this WSL distribution to reconnect.",
    offline: "Check the Runtime service and the connection to your Fleet.",
    title: "Paired Linux computer",
    account: "Account on this computer",
    project: "Workspace",
    private: "New private workspace",
    relative: "Subfolder (optional)",
    guide: "Install the CLI and sign in on that computer. Each message starts a separate run. Persistent terminals are unavailable.",
    probe: "Check readiness",
    ready: "Ready to run",
    blocked: "Check the CLI, sign-in, folder and access on that computer. No other location will be used.",
    switch: "Stop the current CLI and switch to {0}? This starts a fresh CLI session and keeps the chat history. Files stay where they are.",
    unknown: "Could not confirm the result. Check the agent’s location and running tasks before trying again.",
    busy: "Wait for current work to finish and confirm the old CLI has stopped before switching.",
    write: "Workspace write",
  },
  "zh-TW": {
    root: "以 root 身分執行",
    wsl: "啟動此 WSL 發行版即可重新連線。",
    offline: "請檢查 Runtime 服務和連往 Fleet 的網路。",
    title: "已配對的 Linux 電腦",
    account: "這台電腦上的帳號",
    project: "工作目錄",
    private: "新的私人工作目錄",
    relative: "子資料夾（選填）",
    guide: "請在該電腦安裝 CLI 並登入。每則訊息都會分開執行。目前無法使用常駐終端。",
    probe: "檢查執行環境",
    ready: "可以執行",
    blocked: "請檢查該電腦上的 CLI、登入狀態、資料夾和存取權限。不會改用其他位置。",
    switch: "要停止目前的 CLI 並切換到 {0} 嗎？系統會開啟新的 CLI 工作階段並保留聊天紀錄。檔案會留在原處。",
    unknown: "無法確認結果。請先檢查 Agent 的執行位置和正在執行的任務，再試一次。",
    busy: "請等目前的工作完成，確認原本的 CLI 已停止後再切換。",
    write: "工作目錄可寫入",
  },
});
const text = (key,...values) => t(`linuxLocation.${key}`,...values);
const label = m => `${m.name} · ${m.environment === "wsl2" ? "WSL 2" : "Linux"} · ${m.id}`;

export function LinuxChoice({ catalog, onPick }) {
  const rows = catalog.data?.linuxLocations;
  if (catalog.error || !Array.isArray(rows) || !rows.length) return null;
  return html`<fieldset class="agent-runtime-picker linux-locations"><legend>${text("title")}</legend>
    ${rows.map(m => html`<div key=${m.id}>
      <button type="button" class="btn" disabled=${!m.online || !m.inventory} onClick=${()=>onPick(m)}>
        <bdi>${label(m)}</bdi></button>
      ${m.root ? html`<span class="note lbar">${text("root")}</span>` : null}
      ${!m.online ? html`<p class="note">${text(m.environment==="wsl2" ? "wsl" : "offline")}</p>`
        : !m.inventory ? html`<p class="note">${text("blocked")}</p>` : null}
    </div>`)}
  </fieldset>`;
}

export function LinuxLocationDialog({ target, catalog, name, revision, back, onClose, done }) {
  const lease=useLease(target.id);
  const claim=useRef(false);
  const [form,setForm]=useState({name:name || "",backend:"",account:"",root:"",relative:"",write:false});
  const [receipt,setReceipt]=useState(null), [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const machine=catalog.data?.linuxLocations?.find(m=>m.id===target.id && m.generation===target.generation);
  const inventory=!catalog.error && machine?.online && machine.inventory;
  const accounts=(inventory?.accounts || []).filter(a=>a.backend===form.backend);
  const account=accounts.find(a=>a.name===form.account && a.status==="ready");
  const roots=inventory?.roots || [], root=roots.find(r=>r.id===form.root);
  const writable=account?.writable && (!form.root || root?.writable);
  const valid=!!inventory && !!form.name.trim() && !!account && (!form.root || !!root) && (!form.write || writable);
  const current=valid && receipt?.snapshot===JSON.stringify(inventory);
  const uncertain=error==="unknown";
  const change=patch=>{ setForm({...form,...patch});setReceipt(null);setConfirmed(false);setError(""); };
  const submit=async save=>{
    if(claim.current || !valid || uncertain || (save && (!current || (name && !confirmed))))return;
    claim.current=true;setBusy(true);setError("");
    const body=save ? {ticket:receipt.ticket,confirmed:true} : {
      name:form.name.trim(),revision:name ? revision : null,machineId:target.id,generation:target.generation,
      backend:form.backend,account:form.account,permission:form.write?"workspace-write":"read-only",
      workspace:form.root ? {kind:"project",root:form.root,relative:form.relative} : {kind:"private"},
    };
    try {
      const res=await lease.fetch("/ui/runtimes/linux/"+(save?"save":"check"),{
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
      });
      const result=await res.json();
      if(!lease.current())return;
      if(!res.ok || (save ? result.ok!==true : !result.ticket)){
        setReceipt(null);setConfirmed(false);setError(save?"unknown":"blocked");return;
      }
      if(save)done({...result,location:label(target),cli:cliLabel(form.backend),workspace:form.root ? [form.root,form.relative].filter(Boolean).join("/") : text("private")});
      else setReceipt({ticket:result.ticket,snapshot:JSON.stringify(inventory)});
    } catch { if(lease.current())setError(save?"unknown":"blocked"); }
    finally { claim.current=false;if(lease.current())setBusy(false); }
  };
  return html`<${Dialog} title=${text("title")} cls="linux-location" wide=${true} busy=${busy} onClose=${()=>{if(!claim.current)onClose()}}
    actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${uncertain?onClose:back}>${t(uncertain?"fleet.cancel":"runtime.back")}</button>
      <button type="button" class="btn btn-primary" disabled=${busy||!valid||uncertain||(current&&name&&!confirmed)} onClick=${()=>submit(current)}>
        ${current?t(name?"runtimeChange.apply":"fleet.create"):text("probe")}</button>`}>
    <div class="form">
      <strong><bdi>${label(target)}</bdi></strong><p class="note">${text("guide")}</p>
      ${target.root?html`<p class="note lbar">${text("root")}</p>`:null}
      <fieldset class="form" disabled=${busy||uncertain||!inventory}>
        ${!name?html`<label class="field"><span>${t("fleet.topic")}</span><input value=${form.name} onInput=${e=>change({name:e.target.value})}/></label>`:null}
        <label class="field"><span>${t("runtime.backend")}</span><select value=${form.backend} onChange=${e=>change({backend:e.target.value,account:"",write:false})}>
          <option value="">—</option>${["codex","claude-code"].map(id=>html`<option value=${id}>${cliLabel(id)}</option>`)}</select></label>
        <label class="field"><span>${text("account")}</span><select value=${form.account} onChange=${e=>change({account:e.target.value,write:false})}>
          <option value="">—</option>${accounts.map(a=>html`<option value=${a.name} disabled=${a.status!=="ready"}>${a.name}</option>`)}</select></label>
        <label class="field"><span>${text("project")}</span><select value=${form.root} onChange=${e=>change({root:e.target.value,relative:"",write:false})}>
          <option value="">${text("private")}</option>${roots.map(r=>html`<option value=${r.id}>${r.id}</option>`)}</select></label>
        ${form.root?html`<label class="field"><span>${text("relative")}</span><input value=${form.relative} onInput=${e=>change({relative:e.target.value})}/></label>`:null}
        <label class="field"><span>${t("runtime.access")}</span><select value=${form.write?"write":"read"} onChange=${e=>change({write:e.target.value==="write"})}>
          <option value="read">${t("runtime.read")}</option><option value="write" disabled=${!writable}>${text("write")}</option></select></label>
      </fieldset>
      ${name && (!current||uncertain)?html`<p class="note">${text("busy")}</p>`:null}
      ${current?html`<p role="status">${text("ready")}</p>`:null}
      ${current&&name?html`<label class="check"><input type="checkbox" checked=${confirmed} disabled=${busy} onChange=${e=>setConfirmed(e.target.checked)}/><span>${text("switch","\u2068"+label(target)+"\u2069")}</span></label>`:null}
      ${error||!inventory||(form.backend&&!accounts.some(a=>a.status==="ready"))?html`<p role="alert">${text(error||"blocked")}</p>`:null}
    </div>
  </${Dialog}>`;
}
