import { confirmedWrite } from './settings-confirm.js';
import { hostAlertText } from './host-alerts.js';
import {monitoringHelp} from './host-monitoring-help.js';
import {HostAlertSettings} from './settings-host-alerts.js';
import { html, useEffect, useRef, useState } from '/assets/app-html.js';
import { register, t } from '/assets/app-i18n.js';
import { confirmDialog } from '/assets/ui-confirm.js';
import { useDraft, syncStage } from './settings-draft.js';
import { fleetPath } from '/assets/app-route.js';
import { hostMonitoringVisible } from './settings-capabilities.js';
register('hostMonitoring', {
  en: { turnOn:'Turn on',dismiss:"Don't show again", open:'View host health',title:'Host monitoring', enabled:'Monitor the AgEnD computer', agents:'Include agent footprint',
    hint:'Samples every 30–60 seconds with a background history worker; keeps up to 64 MiB locally. Memory and writes vary by computer.',
    agentHint:'Optional: samples agent CPU and memory every minute, up to 128 agents and 4096 processes on the AgEnD computer. Above either limit, the sample is unavailable. Cost grows with agent and process counts; reads known file metadata without scanning workspaces.',
    off:'Host monitoring is on by default. Turning it off stops sampling and removes the history.',
    agentUnavailable:'Agent footprint is not available in this version of AgEnD.',
    stopTitle:'Turn off host monitoring?', stopBody:'This stops monitoring and its alerts, and removes the recorded host history. Turning it on again starts a new history.', stop:'Turn off',
    drive:'Windows drive holding this WSL distribution', auto:'Identify automatically', refresh:'Refresh drive list', driveHint:'If automatic identification is unavailable, choose the drive that holds this distribution’s virtual disk. Mounted local drives are listed from the latest sample while monitoring is on; Refresh reads that sample without starting a probe.',
    wslUpdateTitle:'WSL update recommended',
    wslUpdate:'The AgEnD computer runs WSL {0}. Before 3.0.1, WSL can slowly use more and more CPU while AgEnD runs Windows programs, until WSL restarts. When you’re ready, run {1} in Windows PowerShell or Command Prompt. Updating stops WSL, and AgEnD with it, until they start again.',
    wslCheck:'On WSL, AgEnD also checks the WSL version at startup and once a day for the update notice, even while monitoring is off.', },
  'zh-TW': { turnOn:'開啟',dismiss:'不再顯示', open:'查看主機狀態',title:'主機監測', enabled:'監測 AgEnD 電腦', agents:'包含 Agent 資源用量',
    hint:'每 30–60 秒取樣並在背景保存歷史，本機資料最多 64 MiB。記憶體與寫入量依電腦而異。',
    agentHint:'選用：每分鐘讀取 Agent 的 CPU 和記憶體用量，每次最多 128 個 Agent、全機 4096 個行程。超過任一上限時，該次讀數會顯示無法取得。Agent 與行程越多，耗用的資源越多；只讀已知檔案的資訊，不掃描工作區。',
    off:'主機監測預設開啟。關閉後會停止取樣並刪除歷史紀錄。',
    agentUnavailable:'這個 AgEnD 版本尚未提供 Agent 資源用量。',
    stopTitle:'關閉主機監測？', stopBody:'這會停止監測與通知，並移除已記錄的主機歷史。重新開啟時會建立新的歷史。', stop:'關閉',
    drive:'這個 WSL 發行版本的 Windows 磁碟', auto:'自動辨識', refresh:'重新整理磁碟清單', driveHint:'無法自動辨識時，請選擇存放這個發行版本虛擬磁碟的磁碟。監測開啟後會依最新取樣列出已掛載的本機磁碟；重新整理只讀取該取樣，不會啟動探測。',
    wslUpdateTitle:'建議更新 WSL',
    wslUpdate:'AgEnD 電腦的 WSL 是 {0} 版。3.0.1 之前的 WSL 在 AgEnD 執行 Windows 程式時，可能逐漸耗用越來越多 CPU，直到 WSL 重新啟動。準備好時，請在 Windows 的 PowerShell 或命令提示字元執行 {1}。更新會停止 WSL，AgEnD 也會一起停止，直到它們再次啟動。',
    wslCheck:'在 WSL 上，AgEnD 也會在啟動時和每天一次檢查 WSL 版本，用來提示更新，監測關閉時也一樣。', },
});
const copy = k => t(`hostMonitoring.${k}`);
/** M-4276: WSL before 3.0.1 (the fleet reads its version at start and once a day): its version and how to update, `wsl --update` as code. */
function WslUpdateNotice({ version }) {
  const [before, after = ''] = t('hostMonitoring.wslUpdate', version).split('{1}');
  return html`<div class="s-info" role="status" data-wsl-update><span><strong>${copy('wslUpdateTitle')}</strong> ${before}<code>wsl --update</code>${after}</span></div>`;
}
export function HostMonitoringSettings({ ctx }) {
  const available = hostMonitoringVisible(ctx.schema);
  useEffect(() => { if (!available) {syncStage(ctx, 'host-monitoring', null);syncStage(ctx,'host-alerts',null);} }, [available]);
  // A collector alone is not a visible feature: S-207 must provide its page too.
  // A separate child keeps hook order stable across capability transitions.
  return available ? html`<${AvailableHostMonitoringSettings} ctx=${ctx} />` : null;
}
function AvailableHostMonitoringSettings({ ctx }) {
  const base = { enabled:ctx.fleet.monitoring?.enabled ?? true, agent_footprint:ctx.fleet.monitoring?.agent_footprint === true,
    ...(typeof ctx.fleet.monitoring?.wsl_drive === 'string' ? {wsl_drive:ctx.fleet.monitoring.wsl_drive} : {}) };
  const [form, setForm] = useDraft(ctx, 'host-monitoring', () => base);
  const [health,setHealth] = useState(null), [reading,setReading] = useState(false);
  const live=useRef(false),seq=useRef(0);
  const refresh=async()=>{
    const request=++seq.current;setReading(true);
    try {const r=await fetch('/ui/host-health');const snapshot=r.ok?await r.json():null;if(live.current&&request===seq.current)setHealth(snapshot);}
    catch {if(live.current&&request===seq.current)setHealth(null);}
    finally {if(live.current&&request===seq.current)setReading(false);}
  };
  useEffect(()=>{live.current=true;void refresh();return()=>{live.current=false;seq.current++;};},[]);
  const [decision,setDecision] = useState('idle');
  const decide = async suggestion => {
    setDecision('saving');
    try {
      const result = await confirmedWrite('/api/settings/fleet/monitoring', {
        method:'PUT', body:{suggestion}, label:copy('title'),
      });
      if (!result.ok) { setDecision('failed'); return; }
      setDecision('done');
      await ctx.reload();
    } catch { setDecision('failed'); }
  };
  const saving = decision === 'saving' || decision === 'done';
  const agentsAvailable = ctx.schema?.host_monitoring_agents === true;
  useEffect(() => {
    const changed = form.enabled !== base.enabled || form.agent_footprint !== base.agent_footprint || (form.wsl_drive ?? '') !== (base.wsl_drive ?? '');
    syncStage(ctx, 'host-monitoring', changed ? {label:copy('title'), impact:'now', request:{method:'PUT',url:'/api/settings/fleet/monitoring',body:{enabled:form.enabled,agent_footprint:form.agent_footprint,...(Object.hasOwn(form,'wsl_drive')?{wsl_drive:form.wsl_drive}:{})}}} : null);
  }, [form]);
  const setEnabled = async (checked, control) => {
    if (!checked && form.enabled && !(await confirmDialog({title:copy('stopTitle'),message:copy('stopBody'),confirmLabel:copy('stop'),danger:true}))) {
      // The browser toggled its native property before the asynchronous question.
      // Cancel leaves the draft unchanged, so restore the displayed value too.
      control.checked = form.enabled;
      return;
    }
    setForm(f=>({...f,enabled:checked}));
  };
  const row = (id,key,hint,disabled,change) => html`<div class="s-setting-row"><div class="s-setting-copy"><label for=${id}>${copy(key)}</label><p class="note" id=${`${id}-hint`}>${copy(hint)}</p></div>
    <input class="s-ui-toggle" type="checkbox" role="switch" id=${id} checked=${form[key === 'agents' ? 'agent_footprint':'enabled']} disabled=${disabled} aria-describedby=${`${id}-hint`} onChange=${e=>change(e.target.checked, e.target)} /></div>`;
  return html`<section class="card s-group" id="host-monitoring"><div class="s-group-head"><h3>${copy('title')}</h3><a class="btn btn-sm" href=${fleetPath('host-health')}>${copy('open')}</a></div><p class="note" data-monitoring-platform-help>${monitoringHelp(ctx.schema?.host_monitoring_platform??health?.platform,'settings')}</p>
    ${typeof health?.wslUpdate?.version === 'string' ? html`<${WslUpdateNotice} version=${health.wslUpdate.version} />` : null}
    ${ctx.schema.host_monitoring_suggestion && !base.enabled && !form.enabled && decision !== 'done' ? html`
      <div class="s-info" data-monitoring-suggestion>
        <span>${hostAlertText('suggest')}</span>
        <button type="button" class="btn btn-sm btn-primary" disabled=${saving} onClick=${()=>decide('enable')}>${copy('turnOn')}</button>
        <button type="button" class="btn btn-sm" disabled=${saving} onClick=${()=>decide('dismiss')}>${copy('dismiss')}</button>
        ${decision === 'failed' ? html`<span role="alert">${hostAlertText('error')}</span>` : null}
      </div>` : null}
    ${row('hostMonitoringEnabled','enabled','hint',saving,setEnabled)}
    ${row('hostMonitoringAgents','agents','agentHint',!agentsAvailable || !form.enabled,checked=>setForm(f=>({...f,agent_footprint:checked})))}
    ${health?.platform === 'wsl' || base.wsl_drive ? html`<div class="field"><label for="hostMonitoringDrive">${copy('drive')}</label>
      <select id="hostMonitoringDrive" value=${form.wsl_drive ?? ''} onChange=${e=>setForm(f=>({...f,wsl_drive:e.target.value}))}>
        <option value="">${copy('auto')}</option>${[...new Set([...(health?.disks?.value?.availableDrives ?? []),form.wsl_drive])].filter(v=>typeof v==='string'&&/^[A-Z]$/.test(v)).slice(0,26).map(d=>html`<option value=${d}>${d}:</option>`)}</select>
      <p class="note">${copy('driveHint')}</p><button type="button" class="btn btn-sm" disabled=${reading} onClick=${refresh}>${copy('refresh')}</button></div>` : null}
    ${!agentsAvailable ? html`<p class="note">${copy('agentUnavailable')}</p>` : null}
    <p class="note">${copy('off')}</p>${(ctx.schema?.host_monitoring_platform??health?.platform) === 'wsl' ? html`<p class="note" data-wsl-check>${copy('wslCheck')}</p>` : null}<${HostAlertSettings} ctx=${ctx} health=${health}/></section>`;
}
