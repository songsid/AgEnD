/**
 * M-4044 (grok 1.0.97 audit): "Subagents are still running. Stop them?" — grok's answer to Ctrl+C (AgEnD's cancel key)
 * on a turn waiting for a subagent. Captured live, in isolation (docker, network none, a local model mock, no account),
 * on 1.0.70 (this host's), 1.0.92 (the audited one) and 1.0.97. Before this, AgEnD read the modal as busy with no input
 * box and answered nothing: the person's Stop did nothing. Now AgEnD's own Stop answers "1" + Enter (Stop running: the
 * subagent and the turn both stop), and a person's own Ctrl+C in an attached pane is held for them, never answered.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GrokBackend, GROK_STOP_ANSWER_MS, grokStopSubagentsShowing, readGrokInputBox } from '../src/backend/grok.js';

const dir = join(import.meta.dirname, 'fixtures', 'grok-1.0.97-audit', 'panes');
const fixture = (name: string) => readFileSync(join(dir, `${name}.pane.txt`), 'utf8');
const active = (b: GrokBackend, pane: string) => b.getRuntimeDialogs().filter(d =>
  d.isActive ? d.isActive(pane) : (d.pattern.lastIndex = 0, d.pattern.test(pane)));
const DIALOGS = ['stop-subagents-dialog-1.0.70', 'stop-subagents-dialog-1.0.92', 'stop-subagents-dialog'];   // 1.0.97 last
afterEach(() => { vi.useRealTimers(); });

describe('Grok "Subagents are still running. Stop them?" (1.0.70, 1.0.92, 1.0.97)', () => {
  it('the captures show both preselections: Stop running on 1.0.70, Continue to run from 1.0.92', () => {
    expect(fixture('stop-subagents-dialog-1.0.70')).toMatch(/1 \(●\) Stop running/);
    expect(fixture('stop-subagents-dialog-1.0.92')).toMatch(/2 \(●\) Continue to run/);
    expect(fixture('stop-subagents-dialog')).toMatch(/2 \(●\) Continue to run/);
  });

  it.each(DIALOGS)('%s: right after AgEnD\'s own Stop, it is answered 1 + Enter (Stop running)', name => {
    const b = new GrokBackend('/tmp/m4044');
    const pane = fixture(name);
    expect(grokStopSubagentsShowing(pane)).toBe(true);
    expect(readGrokInputBox(pane)).toBeNull();
    b.noteCancelSent();
    const d = active(b, pane);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ keys: ['1', 'Enter'], blocksDelivery: true, answeredByAgend: true });
    expect(d[0]!.holdOnly).toBeUndefined();
  });

  it.each(DIALOGS)('%s: without AgEnD\'s Stop (a person\'s Ctrl+C), it is held for them and never answered', name => {
    const d = active(new GrokBackend('/tmp/m4044'), fixture(name));
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true });
  });

  it('AgEnD\'s Stop counts only for a few seconds: a modal first seen after that is held, not answered', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const pane = fixture('stop-subagents-dialog');
    const inTime = new GrokBackend('/tmp/m4044');
    inTime.noteCancelSent();
    vi.advanceTimersByTime(GROK_STOP_ANSWER_MS);
    expect(active(inTime, pane)[0]?.keys).toEqual(['1', 'Enter']);
    const late = new GrokBackend('/tmp/m4044');
    late.noteCancelSent();
    vi.advanceTimersByTime(GROK_STOP_ANSWER_MS + 1);
    expect(active(late, pane)[0]).toMatchObject({ keys: [], holdOnly: true });
  });

  it.each([
    'subagent-fg-waiting', 'subagent-fg-escape-hint', 'subagent-bg-idle', 'subagent-bg-new-message',
    'stop-subagents-second-ctrl-c', 'stop-subagents-second-ctrl-c-1.0.70', 'stop-subagents-second-ctrl-c-1.0.92',
    'stop-subagents-answer-1-enter', 'stop-subagents-answer-enter', 'stop-subagents-answer-escape',
  ])('%s: no stop-subagents dialog (the modal is not on screen)', name => {
    const b = new GrokBackend('/tmp/m4044');
    b.noteCancelSent();
    expect(grokStopSubagentsShowing(fixture(name))).toBe(false);
    expect(active(b, fixture(name)).filter(d => /Subagents are still running/.test(d.description))).toEqual([]);
  });

  it('after "1" + Enter the subagent and the turn are both stopped, and the composer is back', () => {
    const pane = fixture('stop-subagents-answer-1-enter');
    expect(pane).toMatch(/Subagent cancelled in/);
    expect(pane).toMatch(/Turn cancelled by user/);
    expect(pane).not.toMatch(/subagent still running/);
    expect(readGrokInputBox(pane)).not.toBeNull();
  });

  it('a transcript quoting the question above a live composer is not the dialog', () => {
    const pane = fixture('subagent-bg-idle').replace('tool done r1', 'tool done r1\n  Subagents are still running. Stop them?\n  1 (○) Stop running\n  Enter:confirm  │  Esc:keep running');
    const b = new GrokBackend('/tmp/m4044');
    b.noteCancelSent();
    expect(grokStopSubagentsShowing(pane)).toBe(false);
  });

  it('a background subagent leaves the pane idle with its composer: delivery works as before', () => {
    const b = new GrokBackend('/tmp/m4044');
    for (const name of ['subagent-bg-idle', 'subagent-bg-new-message']) {
      expect(b.getBusyPattern().test(fixture(name))).toBe(false);
      expect(readGrokInputBox(fixture(name))).not.toBeNull();
    }
  });

  it('every saved pane is a real capture (none empty)', () => {
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8').trim().length).toBeGreaterThan(0);
  });
});

describe('one Stop, one answer (Prism #4683)', () => {
  it('an answered modal ends the episode: a second modal without another Stop is held', () => {
    const b = new GrokBackend('/tmp/m4044');
    b.noteCancelSent();
    expect(active(b, fixture('stop-subagents-dialog'))[0]?.keys).toEqual(['1', 'Enter']);
    expect(active(b, fixture('stop-subagents-dialog'))[0]?.keys).toEqual(['1', 'Enter']);   // both keys of the answer
    active(b, fixture('stop-subagents-answer-1-enter'));                                        // it is gone: consumed
    expect(active(b, fixture('stop-subagents-dialog'))[0]).toMatchObject({ keys: [], holdOnly: true });
  });

  it('the answering modal is typed, never pasted (literalKeys)', () => {
    const b = new GrokBackend('/tmp/m4044');
    b.noteCancelSent();
    expect(active(b, fixture('stop-subagents-dialog'))[0]).toMatchObject({ keys: ['1', 'Enter'], literalKeys: true });
  });
});

describe('the daemon tells the backend about its own Stop', () => {
  const daemonWith = async (backend: any, send: (k: string) => Promise<boolean>) => {
    const { Daemon } = await import('../src/daemon.js');
    const d = Object.create(Daemon.prototype) as any;
    d.backend = backend; d.tmux = { sendSpecialKey: send, capturePane: async () => 'screen' }; d.nativePaneLifecycle = null;
    return d;
  };
  it('only after the cancel key is confirmed sent', async () => {
    const order: string[] = [];
    const d = await daemonWith({ getCancelKey: () => 'C-c', noteCancelSent: () => { order.push('note'); } }, async k => { order.push(`key:${k}`); return true; });
    await d.sendEscape();
    expect(order).toEqual(['key:C-c', 'note']);
  });
  it('a refused or failed write, or a native pane that withholds the key, notes nothing', async () => {
    const note = vi.fn();
    await (await daemonWith({ getCancelKey: () => 'C-c', noteCancelSent: note }, async () => false)).sendEscape();
    await expect((await daemonWith({ getCancelKey: () => 'C-c', noteCancelSent: note }, async () => { throw new Error('tmux gone'); })).sendEscape()).rejects.toThrow('tmux gone');
    const native = await daemonWith({ getCancelKey: () => 'C-c', noteCancelSent: note }, async () => true);
    native.nativePaneLifecycle = {}; native.tmux.capturePane = async () => { throw new Error('no screen'); };
    await native.sendEscape();
    expect(note).not.toHaveBeenCalled();
  });
  it('a backend without the hook is unaffected', async () => {
    const keys: string[] = [];
    const d = await daemonWith({ getCancelKey: () => 'Escape' }, async k => { keys.push(k); return true; });
    await d.sendEscape();
    expect(keys).toEqual(['Escape']);
  });
});

/** The real Daemon's runtime poller on the captured 1.0.97 panes (the 2872 rig's shape). */
async function grokDaemon(initial: string) {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { Daemon } = await import('../src/daemon.js');
  const dir = mkdtempSync(join(tmpdir(), 'm4044-'));
  writeFileSync(join(dir, 'window-id'), '@9');
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const daemon = new Daemon('grok-m4044', {
    working_directory: '/tmp', backend: 'grok',
    restart_policy: { max_retries: 0, backoff: 'linear', reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    hang_detector: { enabled: false, timeout_minutes: 10, idle_debounce_ms: 10 },
    log_level: 'silent',
  } as any, dir, false, new GrokBackend(dir), undefined, { child: () => logger } as any) as any;
  const state = { pane: initial, picked: false, cancelOk: true, enterKeepsModal: false, onEnter: null as null | (() => void), duringEnter: null as null | (() => Promise<void>) };
  const tmux = {
    capturePane: vi.fn(async () => state.pane), isWindowAlive: vi.fn(async () => true),
    sendSpecialKey: vi.fn(async (k: string) => {
      if (k === 'Enter' && state.duringEnter) { const during = state.duringEnter; state.duringEnter = null; await during(); }
      if (k === 'C-c') { if (!state.cancelOk) return false; if (state.pane === fixture('subagent-fg-waiting')) state.pane = fixture('stop-subagents-dialog'); return true; }
      if (k === 'Enter' && state.picked && !state.enterKeepsModal) { state.pane = fixture('stop-subagents-answer-1-enter'); state.picked = false; }
      if (k === 'Enter') { const after = state.onEnter; state.onEnter = null; if (after) queueMicrotask(after); }
      return true;
    }),
    sendKeys: vi.fn(async (k: string) => { if (k === '1') state.picked = true; return true; }),
    pasteText: vi.fn(async () => true), pasteBuffer: vi.fn(async () => true),
    getWindowId: () => '@9', getLastPasteError: () => null, isLastPasteFailureRecoverable: () => true, getLastSendSpecialKeyError: () => null,
  };
  daemon.tmux = tmux;
  daemon.isPaneIdleForDelivery = vi.fn(() => true);
  return { daemon, tmux, state };
}
const enters = (tmux: any) => tmux.sendSpecialKey.mock.calls.filter((c: any[]) => c[0] === 'Enter').length;

describe('in the real Daemon (Prism #4683)', () => {
  it('AgEnD\'s Stop: the poller types "1" and presses Enter once; nothing is pasted; the turn and subagent stop', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    await daemon.sendEscape();
    expect(state.pane).toBe(fixture('stop-subagents-dialog'));
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tmux.sendKeys.mock.calls.map((c: any[]) => c[0])).toEqual(['1']);
    expect(enters(tmux)).toBe(1);
    expect(tmux.pasteText).not.toHaveBeenCalled();
    expect(state.pane).toBe(fixture('stop-subagents-answer-1-enter'));
    daemon.freezeRuntimeMonitors();
  });

  it('a Stop whose key was not delivered: the same modal (a person\'s) is held, never answered', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    state.cancelOk = false;
    await daemon.sendEscape();
    state.pane = fixture('stop-subagents-dialog');                 // a person's Ctrl+C in an attached pane, within the window
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tmux.sendKeys).not.toHaveBeenCalled();
    expect(enters(tmux)).toBe(0);
    expect(tmux.pasteText).not.toHaveBeenCalled();
    daemon.freezeRuntimeMonitors();
  });

  it('Enter accepted but the same modal still showing through the settle and later polls: one 1 and one Enter, then held', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    state.enterKeepsModal = true;
    await daemon.sendEscape();
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.pane).toBe(fixture('stop-subagents-dialog'));
    expect(tmux.sendKeys.mock.calls.map((c: any[]) => c[0])).toEqual(['1']);
    expect(enters(tmux)).toBe(1);
    expect(tmux.pasteText).not.toHaveBeenCalled();
    const answer = daemon.runtimeDialogs().find((d: any) => d.description.includes("after AgEnD's Stop"));
    expect(answer.isActive(state.pane)).toBe(false);                           // spent
    daemon.freezeRuntimeMonitors();
  });

  it('the monitors freeze right after the accepted Enter (in the final wait): the answer is already spent', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    state.enterKeepsModal = true;
    state.onEnter = () => daemon.freezeRuntimeMonitors();
    await daemon.sendEscape();
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(enters(tmux)).toBe(1);
    const answer = daemon.runtimeDialogs().find((d: any) => d.description.includes("after AgEnD's Stop"));
    expect(answer.isActive(fixture('stop-subagents-dialog'))).toBe(false);
  });

  it('a newer Stop delivered during the final wait survives the earlier answer completing', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    state.enterKeepsModal = true;
    let newer = false;
    state.onEnter = () => { void daemon.sendEscape().then(() => { newer = true; }); };
    await daemon.sendEscape();
    daemon.startErrorMonitor();
    await vi.waitFor(() => expect(enters(tmux)).toBe(1), { timeout: 30_000, interval: 1 }).catch(() => undefined);
    for (let i = 0; i < 300 && !(enters(tmux) >= 1 && newer); i++) await vi.advanceTimersByTimeAsync(100);
    expect(newer).toBe(true);
    await vi.advanceTimersByTimeAsync(250);                         // the earlier answer's final wait ends
    daemon.freezeRuntimeMonitors();
    expect((daemon.backend as any).ownStop).not.toBeNull();           // the newer Stop is still armed
    const answer = daemon.runtimeDialogs().find((d: any) => d.description.includes("after AgEnD's Stop"));
    expect(answer.isActive(fixture('stop-subagents-dialog'))).toBe(true);
  });

  it('a newer Stop delivered while the answer\'s Enter write is still in flight survives that write completing', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    state.enterKeepsModal = true;
    let newer = false;
    state.duringEnter = async () => { await daemon.sendEscape(); newer = true; };
    await daemon.sendEscape();
    daemon.startErrorMonitor();
    for (let i = 0; i < 300 && !(enters(tmux) >= 1 && newer); i++) await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(250);
    daemon.freezeRuntimeMonitors();
    expect(newer).toBe(true);
    expect((daemon.backend as any).ownStop).not.toBeNull();
  });

  it('one Stop answers one modal: a second one before the window ends, with no new Stop, is held', async () => {
    vi.useFakeTimers();
    const { daemon, tmux, state } = await grokDaemon(fixture('subagent-fg-waiting'));
    await daemon.sendEscape();
    daemon.startErrorMonitor();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(state.pane).toBe(fixture('stop-subagents-answer-1-enter'));
    await vi.advanceTimersByTimeAsync(1_000);                       // the poller sees it gone
    state.pane = fixture('stop-subagents-dialog');                  // another subagent, a person's Ctrl+C
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tmux.sendKeys.mock.calls.map((c: any[]) => c[0])).toEqual(['1']);
    expect(enters(tmux)).toBe(1);
    daemon.freezeRuntimeMonitors();
  });
});
