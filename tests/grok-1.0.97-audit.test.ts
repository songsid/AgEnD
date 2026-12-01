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

  it('AgEnD\'s Stop counts only for a few seconds: after that the same modal is held, not answered', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const b = new GrokBackend('/tmp/m4044'), pane = fixture('stop-subagents-dialog');
    b.noteCancelSent();
    vi.advanceTimersByTime(GROK_STOP_ANSWER_MS);
    expect(active(b, pane)[0]?.keys).toEqual(['1', 'Enter']);
    vi.advanceTimersByTime(1);
    expect(active(b, pane)[0]).toMatchObject({ keys: [], holdOnly: true });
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

describe('the daemon tells the backend about its own Stop', () => {
  it('sendEscape notes the cancel on the backend before it sends the key', async () => {
    const { Daemon } = await import('../src/daemon.js');
    const order: string[] = [];
    const d = Object.create(Daemon.prototype) as any;
    d.backend = { getCancelKey: () => 'C-c', noteCancelSent: () => { order.push('note'); } };
    d.tmux = { sendSpecialKey: async (k: string) => { order.push(`key:${k}`); } };
    d.nativePaneLifecycle = null;
    await d.sendEscape();
    expect(order).toEqual(['note', 'key:C-c']);
  });

  it('a backend without the hook is unaffected', async () => {
    const { Daemon } = await import('../src/daemon.js');
    const keys: string[] = [];
    const d = Object.create(Daemon.prototype) as any;
    d.backend = { getCancelKey: () => 'Escape' };
    d.tmux = { sendSpecialKey: async (k: string) => { keys.push(k); } };
    d.nativePaneLifecycle = null;
    await d.sendEscape();
    expect(keys).toEqual(['Escape']);
  });
});
