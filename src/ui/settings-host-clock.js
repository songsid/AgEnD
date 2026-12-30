// M-4267: "The AgEnD computer's clock", next to Host monitoring (shown whether or not monitoring is on). It says whether
// automatic time sync is on and how far this computer's clock is from the Hub (while connected) and, on WSL, from
// Windows. Sync time now runs one fixed command on the AgEnD computer — offered only where this process may set the
// clock; elsewhere the row shows the command to run with sudo. Linux (WSL too) only, and only on the computer's own
// dashboard: the server never answers it over the public link.
import { html, useEffect, useRef, useState } from '/assets/app-html.js';
import { register, t } from '/assets/app-i18n.js';
import { toast } from '/assets/ui-toast.js';
import { confirmedWrite, newKey } from './settings-confirm.js';
import { usePhone } from '/assets/agent-sheet.js';
register('hostClock', {
  en: {
    title: "The AgEnD computer's clock", autoOn: 'Automatic time sync: on', autoOff: 'Automatic time sync: off', autoUnknown: 'Automatic time sync: unknown',
    hubBehind: '{0} s behind the Hub', hubAhead: '{0} s ahead of the Hub', hubSame: 'Within 1 s of the Hub',
    windowsBehind: '{0} s behind Windows', windowsAhead: '{0} s ahead of Windows', windowsSame: 'Within 1 s of Windows',
    sync: 'Sync time now', syncing: 'Syncing…', manual: 'To set the time, run this on the AgEnD computer:', atComputer: 'Set the time at the AgEnD computer', copy: 'Copy', copied: 'Copied.',
    movedForward: 'Synced: the clock moved forward {0} s.', movedBack: 'Synced: the clock moved back {0} s.', movedNone: 'Synced: the clock was already right.',
    before: 'Before: {0}', after: 'After: {0}', failed: 'The time could not be set. Run the command below on the AgEnD computer.',
    busy: 'The time is already being set. Try again in a moment.',
  },
  'zh-TW': {
    title: 'AgEnD 電腦的時鐘', autoOn: '自動校時：開啟', autoOff: '自動校時：關閉', autoUnknown: '自動校時：無法得知',
    hubBehind: '比 Hub 慢 {0} 秒', hubAhead: '比 Hub 快 {0} 秒', hubSame: '與 Hub 相差不到 1 秒',
    windowsBehind: '比 Windows 慢 {0} 秒', windowsAhead: '比 Windows 快 {0} 秒', windowsSame: '與 Windows 相差不到 1 秒',
    sync: '立即校時', syncing: '校時中…', manual: '要校正時間，請在 AgEnD 電腦上執行：', atComputer: '在 AgEnD 電腦上校正時間', copy: '複製', copied: '已複製。',
    movedForward: '已校時：時鐘調快了 {0} 秒。', movedBack: '已校時：時鐘調慢了 {0} 秒。', movedNone: '已校時：時鐘原本就是準的。',
    before: '校時前：{0}', after: '校時後：{0}', failed: '無法校正時間。請在 AgEnD 電腦上執行下面的指令。',
    busy: '正在校正時間，請稍後再試。',
  },
});
const copy = (k, ...a) => t(`hostClock.${k}`, ...a);
/** An offset (the other clock minus this computer's, ms) as words: positive is this computer behind. */
export function clockOffsetText(source, ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const s = Math.round(Math.abs(ms) / 1000);
  return s < 1 ? copy(`${source}Same`) : copy(`${source}${ms > 0 ? 'Behind' : 'Ahead'}`, s);
}
const offsetsText = o => [clockOffsetText('hub', o?.hubMs), clockOffsetText('windows', o?.windowsMs)].filter(Boolean).join(' · ');
export function clockStepText(ms) {
  const s = Math.round(Math.abs(ms) / 1000);
  return s < 1 ? copy('movedNone') : copy(ms > 0 ? 'movedForward' : 'movedBack', s);
}
/** The page's own dashboard, by an administrator: never over the public link. */
const offered = schema => schema?.host_clock === true && !(typeof document !== 'undefined' && document.body?.dataset.publicLink === '1');

export function HostClockSettings({ ctx }) {
  return offered(ctx.schema) ? html`<${HostClockCard} />` : null;
}
function HostClockCard() {
  const phone = usePhone(), [view, setView] = useState(null), [busy, setBusy] = useState(false), [result, setResult] = useState(null);
  const live = useRef(false);
  const read = async () => {
    try { const r = await fetch('/api/settings/host-clock?windows=1'); const body = r.ok ? await r.json() : null; if (live.current) setView(body); }
    catch { if (live.current) setView(null); }
  };
  useEffect(() => { live.current = true; void read(); return () => { live.current = false; }; }, []);
  if (!view) return null;
  const sync = async () => {
    if (busy) return; setBusy(true); setResult(null);
    try {
      const r = await confirmedWrite('/api/settings/host-clock/sync', { body: { method: view.method }, key: newKey('clock'), label: copy('sync') });
      if (!live.current) return;
      if (r.body && typeof r.body.stepMs === 'number') setResult(r.body);
      else if (!r.ok && ['not_permitted', 'changed'].includes(r.body?.error)) {   // nothing ran, and the answer names the command to run now
        if (r.body.command) setView(v => v && { ...v, command: r.body.command });
        setResult({ ok: false });
      }
      else if (!r.ok && r.body?.error) toast(r.body.error === 'busy' ? copy('busy') : r.body.message || r.body.error, false);
      await read();
      // The Hub link measures the Hub's clock again after the clock moved: read once more when it has.
      setTimeout(() => { if (live.current) void read(); }, 5_000);
    } catch (err) { if (live.current) toast(err.message, false); }
    finally { if (live.current) setBusy(false); }
  };
  const copyCommand = async () => { try { await navigator.clipboard.writeText(view.command); toast(copy('copied')); } catch { toast(view.command); } };
  const auto = view.autoSync ? copy(view.autoSync.on ? 'autoOn' : 'autoOff') : copy('autoUnknown');
  const now = offsetsText(view), failed = result && result.ok === false;
  // M-5891: a command for the computer is no use on a phone, so it is folded there; open when setting the time from here failed.
  const manual = html`<div class="field" data-clock-manual><p class="note">${copy('manual')}</p><code>${view.command}</code>
      <button type="button" class="btn btn-sm" onClick=${copyCommand}>${copy('copy')}</button></div>`;
  return html`<section class="card s-group" id="host-clock" data-host-clock><div><h3>${copy('title')}</h3></div>
    <div class="s-setting-row"><div class="s-setting-copy"><p data-clock-auto>${auto}</p>${now ? html`<p class="note" data-clock-offsets>${now}</p>` : null}</div>
      ${view.canSet ? html`<button type="button" class="btn btn-sm" data-clock-sync disabled=${busy || view.syncing} onClick=${sync}>${busy ? copy('syncing') : copy('sync')}</button>` : null}</div>
    ${result && !failed ? html`<div role="status" data-clock-result><p>${clockStepText(result.stepMs)}</p>
      ${offsetsText(result.before) ? html`<p class="note">${copy('before', offsetsText(result.before))}</p>` : null}
      ${offsetsText(result.after) ? html`<p class="note">${copy('after', offsetsText(result.after))}</p>` : null}</div>` : null}
    ${failed ? html`<p role="alert" data-clock-failed>${copy('failed')}</p>` : null}
    ${!(!view.canSet || failed) ? null : phone ? html`<details class="s-at-computer" open=${!!failed}><summary>${copy('atComputer')}</summary>${manual}</details>` : manual}
  </section>`;
}
