import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [phase, packageRoot, scratch] = process.argv.slice(2);
assert.ok(['create', 'old', 'return'].includes(phase));
assert.equal(resolve(scratch), process.env.AGEND_HOME);
assert.match(scratch, /[/\\]agend-downgrade-[^/\\]+$/);
// The previous release on the current release line, running its private Node.
const baseline = phase === 'old' ? JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).version : null;
if (phase === 'old') {
  assert.equal(baseline, '2.3.3');
  assert.match(process.versions.node, /^22\./);
}
// Fail before native execution, even if a future leaf-module import starts a
// probe. Both ESM and CJS imports see the guard. No inspector, adapters or tmux.
for (const api of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[api] = () => { throw new Error(`Forbidden process API in data-only probe: ${api}`); };
}
syncBuiltinESMExports();
try { writeFileSync('/proc/self/coredump_filter', '0'); } catch { /* non-Linux */ }
const load = relative => import(pathToFileURL(join(packageRoot, 'dist', relative)).href);
const require = createRequire(join(packageRoot, 'package.json'));
const Database = require('better-sqlite3');
const sqlitePackage = require('better-sqlite3/package.json').version;
const yaml = require('js-yaml');
const { DeliveryOutbox } = await load('delivery-outbox.js');
const { SchedulerDb } = await load('scheduler/db.js');
const { EventLog } = await load('event-log.js');
const { loadFleetConfig, loadRawFleetConfig } = await load('config.js');
const { validateFleetConfig } = await load('config-validator.js');
const statePath = join(scratch, 'probe-state.json');
const state = phase === 'create' ? {} : JSON.parse(readFileSync(statePath, 'utf8'));
const outboxPath = join(scratch, 'delivery-outbox.db');
const schedulerPath = join(scratch, 'scheduler.db');
const eventsPath = join(scratch, 'events.db');
const outbox = new DeliveryOutbox(outboxPath, `${phase}-manager`);
const scheduler = new SchedulerDb(schedulerPath);
const events = new EventLog(eventsPath);
const checks = [];
const checked = (label, fn) => { fn(); checks.push(label); };
const admit = (target, key) => outbox.admit({
  operationId: key, sourceKey: key, sourceInstance: 'scratch-source', sourceDaemonBootId: 'scratch-source-boot',
  targetInstance: target, kind: 'fleet_inbound', correlationId: key,
  payload: { type: 'fleet_inbound', content: key, meta: { message_id: key, requires_reply: 'true' } },
}).delivery;
function claim(target) {
  const row = outbox.claimNext(`${phase}-manager`, t => t === target ? 'scratch-target-boot' : null, new Set());
  assert.ok(row, target);
  return row;
}
function terminal(target, key, outcome) {
  const row = admit(target, key);
  const owner = claim(target);
  assert.equal(owner.deliveryId, row.deliveryId);
  assert.equal(outbox.begin(row.deliveryId, owner.targetDaemonBootId, owner.attemptNo), 'begun');
  assert.equal(outbox.complete(row.deliveryId, owner.targetDaemonBootId, owner.attemptNo, outcome, 'scratch evidence'), true);
  return owner;
}
/** Board rows' comments and history left for a task id (a release without the board prunes the task only). */
function boardLeftovers(id) {
  const db = new Database(schedulerPath, { readonly: true });
  try {
    return ['task_entries', 'task_events'].reduce((n, table) => n + db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE task_id = ?`).get(id).n, 0);
  } finally { db.close(); }
}
function schedule(label) {
  return scheduler.create({ cron: '0 0 * * *', message: label, source: 'scratch-source', target: label,
    reply_chat_id: '-100123', reply_thread_id: '7', reply_adapter_id: 'scratch-world' });
}
/** The old binary must leave unknown journal rows, including their exact JSON bytes, intact. */
function journalRows() {
  const db = new Database(outboxPath, { readonly: true });
  try { return db.prepare('SELECT instance_name,revision,current_json,prior_json FROM working_state_journal ORDER BY instance_name').all(); }
  finally { db.close(); }
}
/** Metadata compatibility only: old binaries do not enforce the recovery policy. */
function recoveryRows() {
  const db = new Database(outboxPath, { readonly: true });
  try {
    return Object.fromEntries([
      ['working_recovery_episodes', 'instance_name'], ['working_recovery_receipts', 'episode_key'],
      ['working_recovery_run', 'singleton'],
      ['working_recovery_cancellations', 'instance_name'],
    ].map(([table, key]) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all()]));
  } finally { db.close(); }
}
// #2122 (Fable #2604 P1): the usage ledger and its daily rollup. A published reader keeps a totals array only with
// exactly 7 entries and writes back what it revived; the totals this version writes must survive that round trip.
const usageLedgerPath = join(scratch, 'cache-ledger.json'), usageDaysPath = join(scratch, 'usage-days.json');
const hasUsageRollup = existsSync(join(packageRoot, 'dist', 'usage-rollup.js'));
if (phase === 'create') {
  const { addTurn, emptyLedger } = await load('cache-ledger.js');
  const { emptyDays, foldHours } = await load('usage-rollup.js');
  const hour = Date.UTC(2026, 0, 5, 9), ledger = emptyLedger(), days = emptyDays();
  const file = { kind: 'codex', ino: 1, offset: 0 };
  const turn = (t, model) => ({ t, model, prompt: 10_000, uncached: 2000, read: 8000, write5m: 0, write1h: 0, write: 0, output: 900, reasoning: 600 });
  addTurn(ledger, file, turn(hour + 60_000, 'gpt-5.6-sol'), 0, 'unrecorded');
  addTurn(ledger, file, turn(hour + 3 * 3_600_000, 'gpt-5.6-sol'), 0, 'unrecorded');
  // #2122 §10: a Kiro estimate. An older reader knows no `kiro:` source: it keeps the totals and reads them as unknown.
  addTurn(ledger, { kind: 'kiro', ino: 0, offset: 0 }, { ...turn(hour + 120_000, 'claude-sonnet-4.6'), write: null, reasoning: 0 }, 0, 'default');
  foldHours(days, ledger, hour + 3_600_000, 'UTC');                          // the first hour also in the rollup
  checked('the usage ledger and rollup keep 7 totals, reasoning beside them', () => {
    for (const h of Object.values(ledger.hours)) for (const t of [...Object.values(h.m), ...Object.values(h.src).flatMap(Object.values)]) assert.equal(t.length, 7);
    for (const row of days.rows) for (const t of Object.values(row.m)) assert.equal(t.length, 7);
    assert.ok(Object.values(ledger.hours).every(h => h.rs) && days.rows.filter(r => r.be === 'codex').every(r => r.r));
  });
  writeFileSync(usageLedgerPath, JSON.stringify(ledger)); writeFileSync(usageDaysPath, JSON.stringify(days));
  state.usage = { hours: Object.fromEntries(Object.entries(ledger.hours).map(([k, h]) => [k, { m: h.m, src: { 'codex:unrecorded': h.src['codex:unrecorded'] } }])), rows: days.rows.map(r => r.m) };
} else if (phase === 'old' && hasUsageRollup) {
  const { reviveLedger } = await load('cache-ledger.js');
  const { reviveDays } = await load('usage-rollup.js');
  checked('the old reader keeps every usage total and writes them back', () => {
    const ledger = reviveLedger(JSON.parse(readFileSync(usageLedgerPath, 'utf8')));
    const days = reviveDays(JSON.parse(readFileSync(usageDaysPath, 'utf8')));
    assert.deepEqual(Object.fromEntries(Object.entries(ledger.hours).map(([k, h]) => [k, { m: { ...h.m }, src: { 'codex:unrecorded': { ...h.src['codex:unrecorded'] } } }])), state.usage.hours);
    assert.deepEqual(days.rows.map(r => ({ ...r.m })).filter(m => Object.keys(m).length), state.usage.rows.filter(m => Object.keys(m).length));
    // As it does after a catch-up (cache-service save, recordCoverage): what it revived is what goes back to disk.
    writeFileSync(usageLedgerPath, JSON.stringify(ledger)); writeFileSync(usageDaysPath, JSON.stringify(days));
  });
} else if (phase === 'return') {
  const { reviveLedger } = await load('cache-ledger.js');
  const { reviveDays } = await load('usage-rollup.js');
  checked('back on the new version, every usage total is there', () => {
    const ledger = reviveLedger(JSON.parse(readFileSync(usageLedgerPath, 'utf8')));
    const days = reviveDays(JSON.parse(readFileSync(usageDaysPath, 'utf8')));
    assert.deepEqual(Object.fromEntries(Object.entries(ledger.hours).map(([k, h]) => [k, { m: { ...h.m }, src: { 'codex:unrecorded': { ...h.src['codex:unrecorded'] } } }])), state.usage.hours);
    assert.deepEqual(days.rows.map(r => ({ ...r.m })).filter(m => Object.keys(m).length), state.usage.rows.filter(m => Object.keys(m).length));
  });
}
if (phase === 'create') {
  checked('working journal has populated current and prior snapshots before downgrade', () => {
    const snapshot = { version: 1, reason: 'before_stop', observedAt: 10, lastActivityAt: 9,
      observation: { owner: { bootId: 'scratch-daemon', spawnGeneration: 1, launchAttempt: 1, launchFenceEpoch: 0 },
        backend: 'mock', configuration: 'a'.repeat(64), executionState: 'working', processStatus: 'running', backgroundWork: true,
        turn: { generation: 1, deliveryId: 'scratch-turn', correlationId: 'scratch-correlation', messageId: 'scratch-message', cancelled: false, completionDelivered: false },
        sessionId: null, backendTurnId: null, recoveryDeliveryId: 'scratch-confirmed-continuation', workOrigin: 'open', lastInputId: 'scratch-turn' },
      references: [{ kind: 'task', id: 'scratch-task-reference', version: 1, status: 'claimed' }], totalReferences: 1, unavailable: [] };
    assert.equal(outbox.observeWorkingState('scratch-journal', snapshot).revision, 1);
    outbox.observeWorkingState('scratch-journal', { ...snapshot, reason: 'execution', observedAt: 20,
      observation: { ...snapshot.observation, executionState: 'idle', backgroundWork: false, turn: null } });
    state.workingJournal = outbox.getWorkingState('scratch-journal');
    assert.equal(state.workingJournal.revision, 2);
    assert.equal(state.workingJournal.prior.observation.turn.deliveryId, 'scratch-turn');
    state.workingJournalRows = journalRows();
    assert.equal(state.workingJournalRows.length, 1);
    assert.notEqual(state.workingJournalRows[0].prior_json, null);
  });
  checked('recovery episode, receipt, cancellation and run rows populated before downgrade', () => {
    const store = outbox.workingRecovery;
    const snapshot = { ...state.workingJournal.current,
      observation: { ...state.workingJournal.current.observation, executionState: 'working', sessionId: 'scratch-owned-session', turn: null } };
    store.beginRun('scratch-recovery-boot', 42, 100);
    store.requested('scratch-recovery-boot', 'manual_restart');
    store.cancel('scratch-cancelled', snapshot.observation);
    store.discover('scratch-recovery', snapshot);
    assert.equal(outbox.admitWorkingRecovery(store.get('scratch-recovery'), 'scratch advisory; never executed', true), true);
    state.workingRecoveryRows = recoveryRows();
    assert.ok(Object.values(state.workingRecoveryRows).every(rows => rows.length > 0));
  });
  checked('new delivery consumption and acknowledgement metadata', () => {
    const delivered = terminal('consumed', 'new-consumed', 'delivered');
    assert.equal(outbox.markConsumed(delivered.deliveryId, delivered.targetDaemonBootId, delivered.attemptNo, 'mid_turn', 'scratch'), 'marked');
    const uncertain = terminal('attention', 'new-attention', 'uncertain');
    assert.equal(outbox.acknowledge(uncertain.deliveryId, 'scratch-admin'), true);
    state.consumed = delivered.deliveryId; state.attention = uncertain.deliveryId;
    const claimed = admit('claimed', 'claimed-before-crash'); claim('claimed'); state.claimed = claimed.deliveryId;
    const begun = admit('begun', 'begun-before-crash'); const c = claim('begun');
    assert.equal(outbox.begin(begun.deliveryId, c.targetDaemonBootId, c.attemptNo), 'begun'); state.begun = begun.deliveryId;
  });
  checked('new retry table, tasks and decisions', () => {
    const keep = schedule('keep-retry'); const remove = schedule('delete-retry');
    state.keepSchedule = keep.id; state.removeSchedule = remove.id;
    for (const row of [keep, remove]) scheduler.putRetry({ schedule_id: row.id, run_id: `run-${row.id}`,
      deferred_at_ms: 1, deferred_pct: 99, resets_at_ms: null, due_at_ms: 2, deadline_ms: 3, deadline_kind: 'cap' });
    scheduler.recordRun(keep.id, 'deferred → delivered (retry)', 'scratch-only history');
    state.decision = scheduler.createDecision({ project_root: scratch, scope: 'fleet', title: 'scratch decision', content: 'retained', tags: ['scratch'], created_by: 'scratch-source' }).id;
    state.task = scheduler.createTask({ title: 'scratch task', created_by: 'scratch-source', priority: 'urgent' }).id;
  });
  checked('new task board: a project, a main task with a comment and a sub task, an aged finished card', () => {
    const person = { kind: 'person', name: 'scratch-person' };
    const board = scheduler.board;
    board.createProject(person, { name: 'Scratch' });
    const main = board.createCards(person, { project: 'Scratch', cards: [{ title: 'board main' }] }).cards[0];
    const sub = board.createCards(person, { cards: [{ parent: main.code, title: 'board sub', assignee: 'scratch-worker' }] }).cards[0];
    board.updateCard(person, main.code, { comment: 'kept across the downgrade' });
    const aged = board.createCards(person, { project: 'Scratch', cards: [{ title: 'aged and finished' }] }).cards[0];
    board.updateCard(person, aged.code, { comment: 'left behind by the old prune' });
    board.moveCard(person, aged.code, 'done');
    const raw = new Database(schedulerPath);
    try { raw.prepare("UPDATE tasks SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(aged.uuid); } finally { raw.close(); }
    state.board = { main: main.uuid, sub: sub.uuid, aged: aged.uuid };
    // Comment threads (docs/design/task-board.md): a reply, a reaction, an edit and a deletion on the sub task — columns and a table
    // a previous release neither reads nor writes.
    board.updateCard(person, sub.code, { comment: 'thread root' });
    const rootId = board.detail(sub.code).comments.at(-1).id;
    board.updateCard(person, sub.code, { comment: 'thread reply', replyTo: rootId });
    board.react(person, sub.code, rootId, '👍', true);
    board.updateCard(person, sub.code, { comment: 'edited later' });
    board.editComment(person, sub.code, board.detail(sub.code).comments.at(-1).id, 'edited words');
    board.updateCard(person, sub.code, { comment: 'secret to delete' });
    board.deleteComment(person, sub.code, board.detail(sub.code).comments.at(-1).id);
    state.board.thread = { code: sub.code, rootId };
    // Comment status and unread (docs/design/task-board.md): what a comment was written for (`task_entries.wakes`) and a person's read
    // mark and floor (two tables) — a previous release neither reads nor writes them, and the comments read as they did.
    const wakes = JSON.stringify([{ to: 'scratch-worker', why: 'assignee', at: new Date().toISOString(), key: `task-board:scratch-worker:1:1:cards=${sub.uuid}` }]);
    const withWakes = new Database(schedulerPath);
    try { withWakes.prepare('UPDATE task_entries SET wakes = ? WHERE id = ?').run(wakes, rootId); } finally { withWakes.close(); }
    board.unreadFor(person.name);
    board.markRead(person.name, sub.code);
    // Handoffs (docs/design/task-board.md, "Handoffs"): that a card was handed to the instance that works it next (`task_handoffs`) — one more
    // table a previous release neither reads nor writes; its prune leaves a pruned card's rows behind and the next prune here sweeps them.
    const withHandoff = new Database(schedulerPath);
    try {
      withHandoff.prepare("INSERT INTO task_handoffs (task_id, instance, why, after_id, at, notice_key) VALUES (?, 'scratch-worker', 'ready', ?, ?, ?)")
        .run(sub.uuid, main.uuid, new Date().toISOString(), `task-board:scratch-worker:1:2:cards=${sub.uuid}`);
    } finally { withHandoff.close(); }
  });
  checked('event log and reaction queue', () => {
    events.insert('scratch', 'new-event', { sentinel: 42 });
    events.logActivity('new-activity', 'scratch', 'retained');
    events.addReaction('scratch', 'scratch-message', 'scratch-user', '👍');
  });
  const kiro = await load('backend/kiro-agent.js');
  state.spec = { workingDirectory: join(scratch, 'workspace'), instance: 'worker', fleet: kiro.kiroFleetTag(scratch),
    instanceDir: join(scratch, 'instances', 'worker'), serverNames: ['agend'] };
  mkdirSync(state.spec.instanceDir, { recursive: true });
  const agentPath = kiro.writeKiroAgent(state.spec, 'scratch instructions');
  state.agentText = readFileSync(agentPath, 'utf8'); writeFileSync(`${agentPath}.bak`, state.agentText);
  // Owned helper writes only the pointer. No hub start or adapter method is called.
  const { NeedsYouHub } = await load('needs-you-hub.js');
  const hub = new NeedsYouHub({ dataDir: scratch, log() {} });
  hub.writePointer('scratch-world', { chatId: '-100123', messageId: '42', threadId: '7' });
  state.pointerText = readFileSync(join(scratch, 'needs-you-message.json'), 'utf8');
  const { SettingsConfirmationStore } = await load('settings-confirmation.js');
  let effects = 0;
  const pending = new SettingsConfirmationStore({ audit() {} });
  pending.propose({ session: 'scratch-session', key: 'request', fingerprint: 'effect', section: 'access',
    requestedBy: 'scratch', source: 'web_session', summary: ['scratch-only'], bytes: 1,
    current: () => true, unchanged: async () => true, apply: async () => { effects++; } });
  assert.equal(pending.list('scratch-session').length, 1); pending.close();
  assert.equal(effects, 0); assert.equal(new SettingsConfirmationStore({ audit() {} }).list('scratch-session').length, 0);
  checks.push('pending is memory-only; stop never applies it');
  writeFileSync(join(scratch, 'fleet.yaml'), yaml.dump({
    needs_you: { live_message: true, dm: false }, extension_sentinel: 'unknown retained only in raw',
    web: { enabled: true, view_access: 'session', public_link: { ttl_minutes: 120, protocol: 'http2' } },
    channels: [{ id: 'A', platform: 'telegram', group_id: '-100123', access: { mode: 'locked', allowed_users: ['42'] } },
      { id: 'B', platform: 'discord', guild_id: '123', access: { mode: 'locked', allowed_users: ['43'] } }],
    instances: { worker: { backend: 'kiro-cli', working_directory: state.spec.workingDirectory } },
  }));
  const config = loadFleetConfig(join(scratch, 'fleet.yaml'));
  assert.deepEqual(config.needs_you, { live_message: true, dm: false });
  state.web = config.web; state.channelIds = config.channels.map(c => c.id);
  checks.push('new owned Kiro files, pointer and config created in scratch');
  const { setNoticeMode } = await load('notice-delivery.js');
  const notices = { defaults: {}, web: {}, instances: {} };
  setNoticeMode(notices, 'login', 'dm'); setNoticeMode(notices, 'tips', 'dm');
  // Notices no longer go by DM (hmsg-d1809f2a, hmsg-3b8ac2af): a legacy "dm" writes plain booleans, no route.
  assert.deepEqual(notices.web, { notify_login: true }); assert.equal(notices.defaults.tips, true);
  // A file written by 2.3.x before that still carries #2591's routes; it stays valid here and in the old package.
  notices.web.notice_delivery = { login: 'dm', tips: 'dm' };
  assert.equal(validateFleetConfig(notices).valid, true);
  writeFileSync(join(scratch, 'notice-fleet.yaml'), yaml.dump(notices));
  checks.push('notice config producer writes boolean fields; a legacy DM-routed file stays valid');
  const { normalizeOfficeStorage } = await load('dashboard-permissions.js');
  const office = { defaults: { dashboard: { office: true } }, instances: { officeAgent: { working_directory: scratch, dashboard: { office: false } } } };
  normalizeOfficeStorage(office);
  writeFileSync(join(scratch, 'office-fleet.yaml'), yaml.dump(office));
  writeFileSync(statePath, JSON.stringify(state));
} else if (phase === 'old') {
  checked('old recovery keeps begun work fenced and requeues only unbegun claims', () => {
    const result = outbox.recoverForBoot('old-manager');
    assert.equal(result.queued, 1); assert.equal(result.reconciliationPending, 1);
    assert.equal(outbox.get(state.claimed).state, 'queued');
    assert.equal(outbox.get(state.begun).state, 'reconciliation_pending');
    assert.equal(outbox.get(state.consumed).state, 'delivered');
    assert.equal(outbox.get(state.attention).state, 'uncertain');
    assert.equal(outbox.admit({ operationId: 'duplicate', sourceKey: 'new-consumed', sourceInstance: 'scratch-source', sourceDaemonBootId: 'scratch',
      targetInstance: 'consumed', kind: 'fleet_inbound', payload: {} }).inserted, false);
    state.oldDelivered = terminal('old-delivery', 'old-delivered', 'delivered').deliveryId;
  });
  checked('old outbox opens, recovers and writes delivery data without changing journal bytes', () => {
    assert.deepEqual(journalRows(), state.workingJournalRows);
  });
  checked('old outbox writes preserve every populated recovery metadata table byte-for-byte', () => {
    assert.deepEqual(recoveryRows(), state.workingRecoveryRows);
  });
  checked('old scheduler accepts new history; deletion cascades the new retry', () => {
    assert.ok(scheduler.get(state.keepSchedule));
    assert.equal(scheduler.getRuns(state.keepSchedule)[0].status, 'deferred → delivered (retry)');
    scheduler.update(state.keepSchedule, { message: 'edited on old', enabled: false });
    scheduler.delete(state.removeSchedule);
    assert.equal(scheduler.getDecision(state.decision).content, 'retained');
    scheduler.claimTask(state.task, 'scratch-old', {kind:'instance',name:'scratch-old'}); scheduler.completeTask(state.task, 'old completion', {kind:'instance',name:'scratch-old'});
    state.oldSchedule = schedule('created-on-old').id;
  });
  // The previous release understands projects and retains finished cards in an active project.
  assert.ok(scheduler.listTasks({ verbose: true }).some(t => t.id === state.board.main && t.title === 'board main'));
  assert.equal(await scheduler.pruneOldTasks(36500), 0);
  assert.ok(scheduler.getTask(state.board.aged));
  assert.equal(await scheduler.pruneOldTasks(30), 0);
  assert.ok(scheduler.getTask(state.board.aged));
  scheduler.claimTask(state.board.sub, 'scratch-old', {kind:'person',name:'scratch-person'});
  state.oldTask = scheduler.createTask({ title: 'created on old', created_by: 'scratch-old' }).id;
  checks.push('previous release reads board cards and preserves active-project history at both retention windows');
  checked('old event/reaction read-write', () => {
    assert.deepEqual(events.query({ type: 'new-event' })[0].payload, { sentinel: 42 });
    assert.ok(events.listActivity().some(row => row.event === 'new-activity'));
    const reaction = events.pendingReactions('scratch'); assert.ok(reaction); events.markReactionsConsumed('scratch', reaction.maxId);
    events.insert('scratch', 'old-event', { sentinel: 43 });
  });
  checked('Office switches validate in the published old package outside the closed dashboard map', () => {
    const path = join(scratch, 'office-fleet.yaml'), raw = loadRawFleetConfig(path), old = loadFleetConfig(path);
    assert.equal(validateFleetConfig(raw).valid, true);
    assert.equal(old.defaults.office_access, true); assert.equal(old.instances.officeAgent.office_access, false);
    writeFileSync(path, yaml.dump(old));
  });
  checked('DM notice config validates in the published old package and survives its normalized rewrite', () => {
    const path = join(scratch, 'notice-fleet.yaml');
    const raw = loadRawFleetConfig(path), config = loadFleetConfig(path);
    assert.equal(validateFleetConfig(raw).valid, true);
    assert.equal(config.web.notify_login, true); assert.equal(config.defaults.tips, true);
    assert.deepEqual(config.web.notice_delivery, { login: 'dm', tips: 'dm' });
    writeFileSync(path, yaml.dump(config));
  });
  checked('raw YAML retained; old normalized rewrite loses new top-level fields', () => {
    const configPath = join(scratch, 'fleet.yaml'); const text = readFileSync(configPath, 'utf8');
    const config = loadFleetConfig(configPath); const raw = loadRawFleetConfig(configPath);
    // The previous release knows needs_you but not the sentinel.
    assert.deepEqual(config.needs_you, { live_message: true, dm: false });
    assert.ok(raw.needs_you);
    assert.deepEqual(config.web, state.web); assert.deepEqual(config.channels.map(c => c.id), state.channelIds);
    const rewritten = yaml.load(yaml.dump(config));
    assert.deepEqual(rewritten.needs_you, config.needs_you);
    assert.equal(rewritten.extension_sentinel, undefined);
    assert.equal(readFileSync(configPath, 'utf8'), text); // Do not replace the original fixture.
  });
  writeFileSync(statePath, JSON.stringify(state));
} else {
  const { loginNoticeMode, tipNoticeMode } = await load('notice-delivery.js');
  checked('Office on/off switches survive the published old config round trip', () => {
    const config = loadFleetConfig(join(scratch, 'office-fleet.yaml'));
    assert.equal(validateFleetConfig(config).valid, true);
    assert.equal(config.defaults.office_access, true); assert.equal(config.instances.officeAgent.office_access, false);
    assert.equal(config.defaults.dashboard?.office, undefined); assert.equal(config.instances.officeAgent.dashboard?.office, undefined);
  });
  checked('legacy DM notice routes read as topic after the published old config round trip', () => {
    const config = loadFleetConfig(join(scratch, 'notice-fleet.yaml'));
    assert.equal(validateFleetConfig(config).valid, true);
    assert.equal(loginNoticeMode(config.web), true); assert.equal(tipNoticeMode(config), true);   // stale routes read as topic
  });
  checked('recovery receipts survive old writes and still prevent duplicate admission after return', () => {
    assert.deepEqual(recoveryRows(), state.workingRecoveryRows);
    const store = outbox.workingRecovery;
    assert.equal(outbox.admitWorkingRecovery(store.get('scratch-recovery'), 'must not duplicate', true), false);
    assert.equal(store.cancelled('scratch-cancelled', store.get('scratch-recovery').snapshot), true);
    assert.equal(store.beginRun('return-recovery-boot', 43, 200), 'manual_restart');
  });
  checked('working journal survives old writes and accepts a new atomic observation after return', () => {
    assert.deepEqual(journalRows(), state.workingJournalRows);
    assert.deepEqual(outbox.getWorkingState('scratch-journal'), state.workingJournal);
    const { managerBootId: _, ...snapshot } = state.workingJournal.current;
    const updated = outbox.observeWorkingState('scratch-journal', { ...snapshot, observedAt: 30 });
    assert.equal(updated.revision, 3);
    assert.equal(updated.current.managerBootId, 'return-manager');
    assert.deepEqual(updated.prior, state.workingJournal.prior);
  });
  checked('new consumption/ack metadata survives old writes; old delivery remains readable', () => {
    const inspect = new Database(outboxPath, { readonly: true });
    try {
      assert.equal(inspect.prepare('SELECT consumed_via FROM deliveries WHERE delivery_id=?').get(state.consumed).consumed_via, 'mid_turn');
      assert.equal(inspect.prepare('SELECT acknowledged_by FROM deliveries WHERE delivery_id=?').get(state.attention).acknowledged_by, 'scratch-admin');
      assert.equal(inspect.prepare('SELECT consumed_at FROM deliveries WHERE delivery_id=?').get(state.oldDelivered).consumed_at, null);
    } finally { inspect.close(); }
    assert.equal(outbox.get(state.oldDelivered).state, 'delivered');
    assert.equal(outbox.needsAttention('1970-01-01T00:00:00.000Z').some(r => r.deliveryId === state.attention), false);
    assert.equal(outbox.get(state.begun).state, 'reconciliation_pending');
  });
  checked('retained retry stays readable, deleted schedule retry is gone, task result survives', () => {
    assert.equal(scheduler.getRetry(state.keepSchedule).run_id, `run-${state.keepSchedule}`);
    assert.equal(scheduler.getRetry(state.removeSchedule), null);
    assert.equal(scheduler.get(state.keepSchedule).enabled, false);
    assert.equal(scheduler.get(state.keepSchedule).message, 'edited on old');
    assert.ok(scheduler.get(state.oldSchedule)); assert.equal(scheduler.getTask(state.task).status, 'done');
  });
  checked('board after old writes: main task follows its sub task, comment kept, old task numbered', () => {
    const board = scheduler.board;
    const main = board.getCard(state.board.main);
    assert.equal(main.status, 'claimed');
    assert.deepEqual(board.detail(main.code).comments.map(e => e.text), ['kept across the downgrade']);
    assert.equal(board.getCard(state.board.sub).assignee, 'scratch-old');
    assert.match(board.getCard(state.oldTask).code, /^M-\d+$/);
  });
  checked('comment threads written before the downgrade read again: reply, reaction, edit, and the deleted placeholder with no words', () => {
    const { code, rootId } = state.board.thread;
    const comments = scheduler.board.detail(code).comments;
    assert.deepEqual(comments.map(e => e.text), ['thread root', 'thread reply', 'edited words', '']);
    assert.equal(comments[1].parentId, rootId);
    assert.deepEqual(comments[0].reactions, [{ emoji: '👍', by: [{ name: 'scratch-person', kind: 'person' }] }]);
    assert.ok(comments[2].editedAt);
    assert.equal(comments[3].deleted.by, 'scratch-person');
    assert.equal(JSON.stringify(scheduler.board.detail(code)).includes('secret to delete'), false);
  });
  assert.ok(boardLeftovers(state.board.aged) > 0);
  assert.equal(await scheduler.pruneOldTasks(30), 0);
  assert.ok(scheduler.getTask(state.board.aged));
  assert.ok(boardLeftovers(state.board.aged) > 0);
  checks.push('both versions preserve active-project cards, comments and history');
  checked('new event reads old write; consumed reaction stays consumed', () => {
    assert.deepEqual(events.query({ type: 'old-event' })[0].payload, { sentinel: 43 });
    assert.equal(events.pendingReactions('scratch'), null);
  });
  const kiro = await load('backend/kiro-agent.js');
  checked('new Kiro agent and backup byte-preserved; pointer is not acknowledgement authority', () => {
    const path = kiro.kiroAgentPath(state.spec);
    assert.equal(readFileSync(path, 'utf8'), state.agentText); assert.equal(readFileSync(`${path}.bak`, 'utf8'), state.agentText);
    assert.equal(kiro.isOwnKiroAgent(JSON.parse(state.agentText), state.spec), true);
    assert.equal(readFileSync(join(scratch, 'needs-you-message.json'), 'utf8'), state.pointerText);
  });
  const { NeedsYouHub } = await load('needs-you-hub.js');
  const hub = new NeedsYouHub({ dataDir: scratch, mono: () => 0, log() {} });
  assert.deepEqual(hub.readPointers()['scratch-world'], { chatId: '-100123', messageId: '42', threadId: '7' });
  assert.equal(Array.from(hub.acks.active()).length, 0, 'restoring the Needs you pointer must not restore active acknowledgements');
}
outbox.close(); scheduler.close(); events.close();
const versions = {};
for (const [label, path] of [['outbox', outboxPath], ['scheduler', schedulerPath], ['events', eventsPath]]) {
  const db = new Database(path);
  checked(`${label} integrity and foreign keys`, () => {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok'); assert.deepEqual(db.pragma('foreign_key_check'), []);
  });
  versions[label] = db.pragma('user_version', { simple: true }); db.close();
}
// The current release line shares outbox schema 5.
assert.equal(versions.outbox, 5);
console.log(JSON.stringify({ phase, node: process.versions.node, sqlitePackage, userVersion: versions, checks }));
