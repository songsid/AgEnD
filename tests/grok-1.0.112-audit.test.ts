import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GrokBackend } from '../src/backend/grok.js';
import { Daemon } from '../src/daemon.js';
import { grokSwitchVerdict } from '../src/backend/grok-model-switch.js';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/grok-1.0.112-audit/panes', name + '.pane.txt'), 'utf8');
const backend = new GrokBackend('/tmp/grok-112-audit');
const error = (pane: string) => backend.getErrorPatterns().find(p => p.pattern.test(pane));
function idle(pane: string) {
  const daemon = Object.create(Daemon.prototype);
  daemon.backend = backend;
  return daemon.paneAuthoritativelyIdle(pane);
}

describe('Grok 1.0.112 live rate limits', () => {
  it.each(['limit-1', 'long-22', 'retry-0.4'])('%s keeps its prompt during backoff but cannot take an idle-only operation', name => {
    const pane = fixture(name);
    expect(pane).toContain('Rate limited | Retrying');
    expect(backend.getReadyPattern().test(pane)).toBe(true);
    expect(backend.getBusyPattern().test(pane)).toBe(true);
    expect(idle(pane)).toBe(false);
    expect(error(pane)).toBeUndefined();
  });
  it('a retry that exhausts the budget reports a rate limit for failover', () => {
    const pane = fixture('retry-10');
    expect(backend.getBusyPattern().test(pane)).toBe(false);
    expect(error(pane)).toMatchObject({ type: 'rate_limit', action: 'failover' });
  });
  it.each(['main-idle', 'main-resumed', 'turn-10', 'limit-12'])('%s has an idle composer', name => {
    const pane = fixture(name);
    expect(backend.readInputRow(pane)).not.toBeNull();
    expect(idle(pane)).toBe(true);
    expect(error(pane)).toBeUndefined();
  });
});

describe('Grok 1.0.112 delivery boundaries', () => {
  it('a subagent retry keeps the parent busy and a manual stop needs a choice', () => {
    const waiting = fixture('sub-14');
    expect(waiting).toContain('Retrying (1/8)');
    expect(idle(waiting)).toBe(false);
    expect(error(waiting)).toBeUndefined();
    const stop = fixture('sub-stop-1');
    expect(backend.getRuntimeDialogs().some(d => d.holdOnly && d.isActive?.(stop))).toBe(true);
    expect(idle(stop)).toBe(false);
  });
  it('retains the trust prompt and the active turn across the startup sequence', () => {
    expect(backend.getStartupDialogs().some(d => d.pattern.test(fixture('main-trust')) && d.keys[0] === 'y')).toBe(true);
    expect(idle(fixture('turn-1'))).toBe(false);
    expect(fixture('main-resumed')).toContain('mock reply r1');
  });
});

describe('Grok 1.0.112 memory overlay', () => {
  it.each(['memory-3', 'toggle-1', 'status-1'])('%s obscures the composer without hiding its prompt', name => {
    const pane = fixture(name);
    expect(backend.getReadyPattern().test(pane)).toBe(true);
    expect(idle(pane)).toBe(false);
    const holds = backend.getRuntimeDialogs().filter(d => d.isActive?.(pane));
    expect(holds).toHaveLength(1);
    expect(backend.getStartupDialogs().some(d => d.isActive?.(pane) && d.holdOnly)).toBe(true);
    expect(holds[0]).toMatchObject({ keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true });
  });
  it.each(['help-1', 'closed-1', 'memory-1'])('%s leaves the composer available', name => {
    expect(idle(fixture(name))).toBe(true);
  });
});

it('a later composer supersedes a memory panel in history', () => {
  const panel = fixture('memory-3');
  expect(idle(panel + fixture('closed-1'))).toBe(true);
  expect(idle(panel.replace('┌─ Memory', '┌─ Example'))).toBe(true);
  expect(idle(panel.replace('Esc close', 'Example'))).toBe(true);
  expect(idle(panel.replace('└', ' '))).toBe(true);
});

it('recognises only fresh switch results and rejects unknown models and effort levels', () => {
  const high = { model: 'grok-4', effort: 'high' };
  const low = { model: null, effort: 'low' };
  const first = fixture('switch-0'), second = fixture('switch-1');
  expect(grokSwitchVerdict(high, '', first)?.outcome).toBe('switched');
  expect(grokSwitchVerdict(low, first, second)?.outcome).toBe('switched');
  expect(grokSwitchVerdict(low, second, second)).toBeNull();
  expect(grokSwitchVerdict(high, second, fixture('unknown-1'))?.outcome).toBe('mismatch');
  expect(grokSwitchVerdict(low, second, fixture('unsupported-1'))?.outcome).toBe('mismatch');
});
