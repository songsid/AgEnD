import { LinuxChoice, LinuxLocationDialog } from "./linux-location.js";
import {html,useEffect,useRef,useState} from "/assets/app-html.js";
import { Skeleton } from "/assets/ui-states.js";
import {useLease} from "/assets/app-ctx.js";
import {appStore,useStore} from "/assets/app-store.js";
import {register,t} from "/assets/app-i18n.js";
import {sectionPath} from "/assets/app-route.js";
import {Dialog} from "/assets/ui-dialog.js";
import {CliPicker,CliProductMark,cliLabel} from "./cli-picker.js";
import {RuntimePicker,tr} from "./agent-runtime.js";
import {ClaudeAccountSelect, accountCli} from "./credential-profile-select.js";
import {useRuntimeCatalog,runtimeCliChoices} from "./runtime-catalog.js";
import {useWindowsCliCatalog} from "./windows-cli-catalog.js";
import {useBackendRows} from "./settings-catalog.js";
import {ModelSelect} from "./settings-dialogs.js";
import {machineLabel} from "./settings-agent-filters.js";
import {removedBackendReplacement} from "./settings-model.js";
import {adaptersOf} from "./adapter-mode.js";
register("runtimeChange",{
 "zh-TW":{acpReset:"這個 Agent 現在以 ACP 執行，切換後會改回終端機模式（tmux）：沒有終端機的 ACP 模式不能用在 Windows，也不能用在不支援 ACP 的 CLI。",acpKeeps:"這個 Agent 現在以 ACP 執行，{0} 也支援 ACP，所以切換後仍是 ACP 模式（新的 CLI 對話，登入也要在 {0} 完成）。",removed:"{0} 已從 AgEnD 移除，無法繼續使用。請改選其他 CLI，建議使用 {1}。",title:"切換 Runtime 與 CLI",change:"切換 Runtime／CLI",current:"執行環境與 CLI",lead:"保留同一個 Agent 與 AgEnD 聊天歷史，在選擇的電腦開始新的 CLI 對話。",configure:"設定新環境",next:"下一步",back:"上一步",cancel:"取消",apply:"儲存切換",loading:"正在讀取 Agent 與 Runtime 狀態…",busy:"正在準備新工作區並關閉舊 CLI…",fresh:"我了解切換後會開始新的 CLI 對話",freshHint:"原有 CLI 對話與檔案會留在原電腦；不會自動複製到新環境。",stopped:"切換後 Agent 會暫停，請從 Agent 列表啟動。",directoryHint:"更換電腦時請填目標電腦的路徑；留空會建立獨立工作區。",dirty:"請先儲存或取消其他編輯，再切換 Runtime。",unknown:"請重新讀取 Agent 狀態再操作，避免重複切換。",reload:"重新讀取狀態",failed:"無法切換 Runtime",noCli:"這台電腦尚無可用的 CLI。請先到 Runtime 偵測或更新清單。",generalMove:"General 的位置不在這裡切換。請到「Agent 共用設定 → General 位置」，那裡會暫停投遞並確認舊程式已結束。",generalGo:"前往 General 位置"},
 en:{acpReset:"This Agent runs over ACP now. After the switch it goes back to terminal mode (tmux): ACP has no terminal, and cannot run on Windows or with a CLI that has no ACP.",acpKeeps:"This Agent runs over ACP now. {0} supports ACP too, so it stays in ACP mode after the switch (a fresh CLI conversation, and {0} must be signed in).",removed:"{0} was removed from AgEnD and can no longer run. Choose another CLI; {1} is its replacement.",title:"Change runtime and CLI",change:"Change runtime / CLI",current:"Runtime and CLI",lead:"Keep this Agent and its AgEnD chat history. Start a fresh CLI conversation on the selected computer.",configure:"Configure the new environment",next:"Next",back:"Back",cancel:"Cancel",apply:"Save runtime change",loading:"Loading Agent and runtime state…",busy:"Preparing the new workspace and closing the old CLI…",fresh:"I understand this starts a new CLI conversation",freshHint:"Existing CLI conversations and files stay on the original computer. They are not copied to the new environment.",stopped:"The Agent will be paused after switching. Start it from the Agent list.",directoryHint:"Use a path on the target computer. Leave empty for a separate managed workspace.",dirty:"Save or cancel other edits before changing runtime.",unknown:"Read the Agent state again before another operation to avoid switching twice.",reload:"Read state again",failed:"Could not change runtime",noCli:"No runnable CLI is available on this computer. Detect or refresh its inventory in Runtime settings.",generalMove:"General is not moved from here. Use Shared agent settings → General location, which holds deliveries and confirms the old process has exited.",generalGo:"Go to General location"}
});
const text=(key,...values)=>t(`runtimeChange.${key}`,...values);
export function AgentRuntimeSettings({name,inst,disabled=false,inherited=null,onChanged,idPrefix=""}){
 const [open,setOpen]=useState(false),general=inst.general_topic===true||name==="general";
 // The computer's name as the Runtime page shows it; a computer that is revoked or gone says so (with the start of its id), never the whole id.
 const where=["linux","windows"].includes(inst.runtime)?(inst.machine_id?machineLabel(inst.machine_id,inst.machine_name,inst.machine_status,inst.machine_missing!==true):null):null;
 const place=inst.runtime==="linux"?(where?.label||"Linux"):inst.runtime==="windows"?(where?where.label:tr("windows")):tr("wsl");
 return html`<section class="agent-runtime-settings"><div><span class="note">${text("current")}</span><p><${CliProductMark} id=${inst.backend} size=${20}/><strong class="agent-runtime-place" title=${where?.title||place}>${place}</strong><span class=${removedBackendReplacement(inst.backend)?"agent-runtime-removed":undefined}>· ${removedBackendReplacement(inst.backend)?t("settings.backendUnavailable",inst.backend):cliLabel(inst.backend)}</span></p>${inherited}</div>${general?html`<p class="note agent-runtime-general">${text("generalMove")} <a href=${`${sectionPath("agent-defaults")}#general-location`}>${text("generalGo")}</a></p>`:html`<button type="button" class="btn btn-sm" disabled=${disabled} title=${disabled?text("dirty"):undefined} onClick=${()=>setOpen(true)}>${text("change")}</button>`}${open&&!general?html`<${AgentRuntimeChangeDialog} idPrefix=${idPrefix} name=${name} inst=${inst} onClose=${()=>setOpen(false)} onChanged=${onChanged}/>`:null}</section>`;
}
export function AgentRuntimeChangeDialog({name,inst,onClose,onChanged,idPrefix=""}){
 const [linuxTarget,setLinuxTarget]=useState(null);
 const lease=useLease(`runtime-change:${name}`),claim=useRef(false);
 const {windowsCli}=useStore(appStore),machinesState=useRuntimeCatalog(),rows=useBackendRows();
 const [source,setSource]=useState(null),[step,setStep]=useState(1),[error,setError]=useState(""),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const [f,setForm]=useState({runtime:inst.runtime==="windows"?"windows":"wsl",machineId:inst.machine_id||"",backend:inst.backend||"",directory:inst.working_directory||"",model:inst.model||"",access:inst.native_sandbox||"read-only",adapter:inst.native_adapter||"exec",credentialProfile:"",fresh:false});
 const local=useWindowsCliCatalog(windowsCli===true&&f.runtime==="windows"&&!f.machineId),machines=machinesState.data?.machines||[],machine=machines.find(row=>row.id===f.machineId);
 const windows=f.runtime==="windows",acpNow=inst.cli_adapter==="acp",acpStays=acpNow&&!windows&&!!f.backend&&adaptersOf(rows,f.backend).includes("acp"),inventory=f.machineId?machine?.inventory:local.data;
 const native=windows?(f.machineId?runtimeCliChoices(machine):inventory?.clis||[]).filter(cli=>cli.path&&cli.supports?.execution!==false&&cli.supports?.resume!==false):[];
 const choices=windows?native.map(cli=>({value:cli.id,label:cliLabel(cli.id),disabled:!cli.runnable})): (rows||[]).filter(row=>row.installed!==false).map(row=>({value:row.name,label:cliLabel(row.name),disabled:["not_installed","not_signed_in","too_old"].includes(source?.runtime==="wsl"&&source.backend===row.name?(source.backendState||row.state):row.state)}));
 const selected=native.find(cli=>cli.id===f.backend),targetReady=(windows||f.runtime==="wsl")&&!!choices.find(choice=>choice.value===f.backend&&!choice.disabled)&&(!f.machineId||machine?.status==="online");
 const allowedRead=!windows||selected?.readOnlySupport!==false;
 const set=(key,value)=>setForm(old=>({...old,[key]:value}));
 const load=async()=>{
  if(claim.current)return;setSource(null);setError("");
  try{const response=await lease.fetch(`/ui/instances/${encodeURIComponent(name)}/runtime`),value=await response.json();if(!lease.current())return;if(!response.ok)throw Error(value.error||text("failed"));
   const {sandbox:access}=value;setSource(value);setUncertain(false);setStep(1);setForm({runtime:value.runtime,machineId:value.machineId||"",backend:value.backend||inst.backend||"",directory:value.directory||"",model:value.model||"",access,adapter:value.adapter,credentialProfile:typeof value.credentialProfile==="string"?value.credentialProfile:"",fresh:false});
  }catch(e){if(lease.current())setError(e.message);}
 };
 useEffect(()=>{void load();},[lease]);
 useEffect(()=>{void machinesState.refresh();},[]);
 const choose=(runtime,machineId="")=>setForm(old=>({...old,runtime,machineId,backend:"",model:"",directory:runtime===source?.runtime&&machineId===(source?.machineId||"")?source.directory:"",access:"read-only",adapter:"exec",credentialProfile:runtime==="windows"&&machineId&&machineId===(source?.machineId||"")?source?.credentialProfile||"":"",fresh:false}));
 useEffect(()=>{if(!f.backend&&choices.some(choice=>!choice.disabled))set("backend",choices.find(choice=>!choice.disabled).value);},[f.runtime,f.machineId,f.backend,choices.map(choice=>`${choice.value}:${choice.disabled}`).join(",")]);
 const submit=async()=>{
  if(claim.current||uncertain||!source||!f.fresh||!targetReady||(!allowedRead&&f.access==="read-only"))return;
  claim.current=true;setBusy(true);setError("");
  const body={requestId:crypto.randomUUID(),expectedRevision:source.revision,runtime:f.runtime,...(f.machineId?{machineId:f.machineId}:{}),backend:f.backend,model:f.model.trim(),directory:f.directory.trim(),sandbox:f.access,adapter:windows?f.adapter:"exec",startNewConversation:true,...(windows&&f.machineId&&accountCli(f.backend)&&f.credentialProfile?{credentialProfile:f.credentialProfile}:{})};
  try{const response=await lease.fetch(`/ui/instances/${encodeURIComponent(name)}/runtime`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),value=await response.json();if(!lease.current())return;
   if(!response.ok||value?.ok!==true)throw Error(value.error||text("failed"));onChanged?.();onClose();
  }catch(e){if(lease.current()){setError(e.message);setUncertain(true);}}
  finally{claim.current=false;if(lease.current())setBusy(false);}
 };
 if(linuxTarget)return html`<${LinuxLocationDialog} target=${linuxTarget} catalog=${machinesState} name=${name} revision=${source.revision} back=${()=>setLinuxTarget(null)} onClose=${onClose} done=${()=>{onChanged?.();onClose();}} />`;
 const close=()=>{if(!claim.current)onClose();};
 return html`<${Dialog} title=${text("title")} cls="agent-runtime-change-dialog" busy=${busy} onClose=${close} wide=${true} actions=${html`<button type="button" class="btn" disabled=${busy} onClick=${close}>${text("cancel")}</button>${step===2?html`<button type="button" class="btn" disabled=${busy||uncertain} onClick=${()=>setStep(1)}>${text("back")}</button>`:null}<button type="button" class="btn btn-primary" disabled=${busy||uncertain||!source||!targetReady||(step===2&&(!f.fresh||!allowedRead&&f.access==="read-only"))} onClick=${step===1?()=>setStep(2):submit}>${text(step===1?"next":"apply")}</button>`}>
  <div class="form agent-runtime-change" aria-busy=${busy}><p>${text("lead")}</p>${!source&&!error?html`<${Skeleton} variant="rows" lines=${3} label=${text("loading")} />`:null}
  ${source&&step===1?html`<${RuntimePicker} value=${f.runtime} onChange=${runtime=>choose(runtime)} windowsEnabled=${windowsCli===true} machineId=${f.machineId} machines=${machines} onMachineChange=${id=>choose("windows",id)} onRefresh=${machinesState.refresh} loaded=${!!machinesState.data && !machinesState.error}/>${!uncertain&&!busy&&!source.general?html`<${LinuxChoice} catalog=${machinesState} onPick=${setLinuxTarget}/>`:null}<div class="field"><label>${tr("backend")}</label><${CliPicker} value=${f.backend} choices=${choices} label=${tr("backend")} onChange=${backend=>setForm(old=>({...old,backend,model:"",credentialProfile:backend===old.backend&&accountCli(backend)?old.credentialProfile:"",fresh:false}))}/></div>${removedBackendReplacement(f.backend)?html`<p class="note" role="status">${text("removed",f.backend,removedBackendReplacement(f.backend))}</p>`:null}${!choices.length?html`<p class="note">${text("noCli")}</p>`:null}`:null}
  ${source&&step===2?html`<h3>${text("configure")}</h3><p><strong>${machine?.name||(windows?tr("windows"):tr("wsl"))}</strong> · ${cliLabel(f.backend)}</p><label class="field"><span>${tr("directory")}</span><input value=${f.directory} disabled=${busy||uncertain} onInput=${event=>set("directory",event.target.value)}/></label><p class="note">${text("directoryHint")}</p><div class="field"><label for=${`${idPrefix}runtime-change-model`}>${t("settings.model")}</label><${ModelSelect} id=${`${idPrefix}runtime-change-model`} disabled=${busy||uncertain} value=${f.model} onChange=${value=>set("model",value)} backend=${f.backend} instance=${!windows&&source.runtime==="wsl"&&source.backend===f.backend?name:undefined} runtime=${f.runtime} machineId=${f.machineId} profile=${f.credentialProfile} inherit=${t("settings.modelCliDefault")}/></div>
  ${windows?html`<label class="field"><span>${tr("access")}</span><select value=${f.access} disabled=${busy||uncertain} onChange=${event=>set("access",event.target.value)}><option value="read-only" disabled=${!allowedRead}>${tr("read")}</option><option value="workspace-write">${tr("write")}</option></select></label>${!allowedRead?html`<p class="note" role="status">${tr("noReadOnly")}</p>`:null}<label class="field"><span>${tr("adapter")}</span><select value=${f.adapter} disabled=${busy||uncertain} onChange=${event=>set("adapter",event.target.value)}><option value="exec">${tr("adapterExec")}</option><option value="pane" disabled=${!["codex","claude-code"].includes(f.backend)}>${tr("adapterPane")}</option></select></label>${f.machineId?html`<${ClaudeAccountSelect} id=${`${idPrefix}runtime-change-claude-account`} machine=${machine} backend=${f.backend} value=${f.credentialProfile} onChange=${value=>set("credentialProfile",value)} disabled=${busy||uncertain||machine?.status!=="online"} changeNote=${true}/>`:null}`:null}
  ${acpNow&&f.backend?(acpStays?html`<p class="note agent-runtime-acp" role="note">${text("acpKeeps",cliLabel(f.backend))}</p>`:html`<p class="note agent-runtime-acp" role="note">${text("acpReset")}</p>`):null}<p class="note">${text("freshHint")}</p><p class="note">${text("stopped")}</p><label class="check"><input type="checkbox" checked=${f.fresh} disabled=${busy||uncertain} onChange=${event=>set("fresh",event.target.checked)}/><span>${text("fresh")}</span></label>`:null}
  ${busy?html`<p role="status"><span class="out-spin" aria-hidden="true"></span> ${text("busy")}</p>`:null}${error?html`<p class="feedback error" role="alert">${error}</p>`:null}${uncertain?html`<p class="note">${text("unknown")}</p><button type="button" class="btn" onClick=${load}>${text("reload")}</button>`:null}</div>
 </${Dialog}>`;
}
AgentRuntimeSettings.workspaceVersion = 1;
