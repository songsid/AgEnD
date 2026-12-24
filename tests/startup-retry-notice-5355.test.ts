/**
 * M-5355: the "N agents failed to start, retrying" notice is taken back once the automatic retry has worked: edited to
 * name those still failing, deleted with the last one. Real routing over scripted adapters, and a web-only fleet's Notices.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { STARTUP_RETRY_NOTICE_LEDGER_FILE } from "../src/startup-retry-notices.js";
import { WebNotices, WEB_NOTICES_FILE } from "../src/web-notices.js";
import { setLocale, t } from "../src/locale.js";

const GROUP = "111111111111111111", GENERAL = "222222222222222222";
let dir: string;
const fleets: any[] = [];
const windowMs = FleetManager.STARTUP_RETRY_NOTICE_AGGREGATE_MS;
beforeAll(() => { (FleetManager as any).STARTUP_RETRY_NOTICE_AGGREGATE_MS = 40; });   // the one-second window, shortened
afterAll(() => { (FleetManager as any).STARTUP_RETRY_NOTICE_AGGREGATE_MS = windowMs; });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-5355-")); setLocale("en"); });
afterEach(async () => {
  for (const fm of fleets.splice(0)) await close(fm);
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function close(fm: any): Promise<void> {
  for (const p of fm.startupRetries.values()) clearTimeout(p.timer);
  for (const p of fm.startupRetryNotices.values()) clearTimeout(p.timer);
  fm.startupRetryLive.dispose();
  await fm.startupRetryNoticeStore?.dispose();
  fm.stormWindow.shutdown(); fm.spawnGate.shutdown();
}

function chat() {
  const messages = new Map<string, string>();
  const fail = { delete: false, edits: 0 };   // edits: how many more edits fail
  let next = 100;
  const adapter = {
    sendText: vi.fn(async (chatId: string, text: string, opts?: { threadId?: string }) => {
      const messageId = String(next++); messages.set(messageId, text);
      return { messageId, chatId, threadId: opts?.threadId };
    }),
    editMessage: vi.fn(async (_c: string, id: string, text: string) => { if (fail.edits > 0) { fail.edits--; throw new Error("rate limited"); } messages.set(id, text); }),
    deleteMessage: vi.fn(async (_c: string, id: string) => { if (fail.delete) throw new Error("no permission"); messages.delete(id); }),
  };
  return { messages, fail, adapter, texts: () => [...messages.values()] };
}

function fleet(connection: ReturnType<typeof chat> | null, type = "discord", general = true) {
  const fm = new FleetManager(dir) as any;
  fleets.push(fm);
  const channel = { id: type, type, mode: "topic", group_id: GROUP, ...(general ? {} : { options: { general_channel_id: "999" } }) };
  fm.fleetConfig = {
    defaults: { startup: { concurrency: 4, stagger_delay_ms: 0 } }, channels: connection ? [channel] : [],
    instances: {
      ...(general ? { general: { general_topic: true, topic_id: GENERAL, channel_id: type } } : {}),
      ...Object.fromEntries(["a", "b", "c"].map(n => [n, { working_directory: join(dir, n) }])),
    },
  };
  if (connection) {
    fm.worlds.set(type, { id: type, type, adapter: connection.adapter, groupId: GROUP, channelConfig: channel });
    fm.adapter = connection.adapter;
  }
  fm.sse = vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
  /** The next start of each agent: true works. */
  const works: Record<string, boolean> = {};
  vi.spyOn(fm, "startConfiguredInstance").mockImplementation((async (name: string) => {
    if (!works[name]) throw new Error("CLI failed to start after retry");
    fm.daemons.set(name, {});
  }) as never);
  const failAll = async (...names: string[]) => { for (const n of names) fm.scheduleStartupRetry(n, 0); };
  /** Run the retry that is due for `name` now, instead of waiting out its backoff. */
  const retry = async (name: string, ok: boolean) => {
    const pending = fm.startupRetries.get(name); clearTimeout(pending.timer); works[name] = ok;
    await fm.runStartupRetry(name, pending.attempt);
  };
  return { fm, failAll, retry };
}
const scheduled = (...names: string[]) => t("fleet.startup_retry_scheduled", names.length, names.join(", "), "1m");
const ledger = () => JSON.parse(readFileSync(join(dir, STARTUP_RETRY_NOTICE_LEDGER_FILE), "utf8"));
const soon = { timeout: 5_000 };

describe("M-5487: setup's last step tries a failed start at once", () => {
  it("runs the pending try now, once; nothing for an agent without one", async () => {
    const { fm, failAll } = fleet(null, "discord", false); await failAll("a"); clearTimeout(fm.startupRetries.get("a").timer);
    const start = vi.mocked(fm.startConfiguredInstance); start.mockImplementation((async (n: string) => { fm.daemons.set(n, {}); }) as never);
    fm.retryStartNow("b"); fm.retryStartNow("a"); fm.retryStartNow("a");
    await vi.waitFor(() => expect(fm.daemons.has("a")).toBe(true), soon); expect(start).toHaveBeenCalledOnce(); expect(fm.pendingStartupRetry("a")).toBeNull();
  });
});

describe("M-5355: the notice in General follows the retries", () => {
  it.each(["discord", "telegram"])("%s: edited to those still failing, deleted when all have started", async type => {
    const c = chat(), { failAll, retry } = fleet(c, type);
    await failAll("a", "b", "c");
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a", "b", "c")]), soon);
    expect(c.adapter.sendText.mock.calls[0]![2]).toMatchObject({ threadId: GENERAL });
    await retry("b", true);
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a", "c")]), soon);
    await retry("a", true); await retry("c", true);
    await vi.waitFor(() => expect(c.texts()).toEqual([]), soon);
    await vi.waitFor(() => expect(ledger()).toEqual([]), soon);
    expect(c.adapter.sendText).toHaveBeenCalledTimes(1);
    expect(c.adapter.editMessage).toHaveBeenCalledTimes(1);          // the last two went together
  });

  it("no General: the notice is in the fleet's notice channel, and goes from there", async () => {
    const c = chat(), { failAll, retry } = fleet(c, "discord", false);
    await failAll("a");
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a")]), soon);
    await retry("a", true);
    await vi.waitFor(() => expect(c.texts()).toEqual([]), soon);
  });

  it("the platform refuses the delete: one short line instead", async () => {
    const c = chat(), { failAll, retry } = fleet(c);
    await failAll("a");
    await vi.waitFor(() => expect(c.texts()).toHaveLength(1), soon);
    c.fail.delete = true;
    await retry("a", true);
    await vi.waitFor(() => expect(c.texts()).toEqual([t("fleet.startup_retry_resolved")]), soon);
  });

  it("the last retry fails and the platform refuses the delete: nothing says it was resolved", async () => {
    const c = chat(), { fm, failAll, retry } = fleet(c);
    await failAll("a", "b");
    await vi.waitFor(() => expect(c.texts()).toHaveLength(1), soon);
    c.fail.delete = true;
    await retry("b", true);                                           // one started, the other never does: still not resolved
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a")]), soon);
    await retry("a", false); await retry("a", false); await retry("a", false);
    await vi.waitFor(() => expect(c.adapter.deleteMessage).toHaveBeenCalled(), soon);
    await vi.waitFor(() => expect(ledger()).toMatchObject([{ attempts: 1 }]), soon);   // the delete is tried again later
    expect(c.texts()).toEqual([scheduled("a"), t("fleet.startup_retry_gave_up", 1, "a")]);
    expect(c.texts().join()).not.toContain(t("fleet.startup_retry_resolved"));
    expect(fm.daemons.has("a")).toBe(false);
  });

  it("stopped by a person, or left by the previous run: not said to be resolved either", async () => {
    const c = chat(), first = fleet(c);
    await first.failAll("a");
    await vi.waitFor(() => expect(c.texts()).toHaveLength(1), soon);
    c.fail.delete = true;
    first.fm.cancelStartupRetry("a");
    await vi.waitFor(() => expect(ledger()).toMatchObject([{ attempts: 1 }]), soon);
    expect(c.texts()).toEqual([scheduled("a")]);
    await close(first.fm); fleets.length = 0;
    await fleet(c).fm.startupRetryStore.sweep();
    expect(c.texts()).toEqual([scheduled("a")]); expect(c.adapter.editMessage).not.toHaveBeenCalled();
  });

  it("recovered, but the notice could not be changed before a restart: the next run, failing again, doesn't say it was resolved", async () => {
    const c = chat(), first = fleet(c);
    await first.failAll("a");
    await vi.waitFor(() => expect(c.texts()).toHaveLength(1), soon);
    c.fail.delete = true; c.fail.edits = 1;
    await first.retry("a", true);
    await vi.waitFor(() => expect(ledger()).toMatchObject([{ attempts: 1, recovered: true }]), soon);
    expect(c.texts()).toEqual([scheduled("a")]);
    await close(first.fm); fleets.length = 0;
    const next = fleet(c);
    await next.failAll("a");
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a"), scheduled("a")]), soon);
    await next.fm.startupRetryStore.sweep();
    expect(c.adapter.editMessage).toHaveBeenCalledTimes(1);           // the first run's, which failed: edits work now, and none is made
    expect(c.texts()).toEqual([scheduled("a"), scheduled("a")]);
    expect(JSON.stringify(ledger())).not.toContain("recovered");
  });

  it("a retry that fails again keeps its agent in the notice", async () => {
    const c = chat(), { fm, failAll, retry } = fleet(c);
    await failAll("a", "b");
    await vi.waitFor(() => expect(c.texts()).toHaveLength(1), soon);
    await retry("a", false); await retry("b", true);
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a")]), soon);
    expect(fm.pendingStartupRetry("a")).toEqual({ attempt: 1 });
  });

  it("the last retry fails: the final message is posted as before, and the retry notice goes", async () => {
    const c = chat(), { failAll, retry } = fleet(c);
    await failAll("a");
    await vi.waitFor(() => expect(c.texts()).toHaveLength(1), soon);
    await retry("a", false); await retry("a", false); await retry("a", false);
    await vi.waitFor(() => expect(c.texts()).toEqual([t("fleet.startup_retry_gave_up", 1, "a")]), soon);
    expect(c.adapter.sendText).toHaveBeenCalledTimes(2);
  });

  it("an agent a person stops leaves the notice; one stopped before it was posted is never named", async () => {
    const c = chat(), { fm, failAll } = fleet(c);
    await failAll("a", "b", "c");
    fm.cancelStartupRetry("c");
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("a", "b")]), soon);
    fm.cancelStartupRetry("a");
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("b")]), soon);
  });

  it("the outage line stays only while an agent of that backend is named", async () => {
    const c = chat(), { fm, failAll, retry } = fleet(c);
    vi.spyOn(fm, "backendNameOf").mockImplementation(((n: string) => n === "a" ? "kiro-cli" : "codex") as never);
    vi.spyOn(fm.backendOutage, "isActive").mockImplementation(((b: string) => b === "kiro-cli") as never);
    await failAll("a", "b");
    await vi.waitFor(() => expect(c.texts()).toEqual([`${scheduled("a", "b")}\n${t("fleet.startup_retry_outage", "kiro-cli")}`]), soon);
    await retry("a", true);
    await vi.waitFor(() => expect(c.texts()).toEqual([scheduled("b")]), soon);
  });

  it("a Fleet restart takes back what the previous process left", async () => {
    const c = chat(), first = fleet(c);
    await first.failAll("a");
    await vi.waitFor(() => expect(ledger()).toHaveLength(1), soon);
    await close(first.fm); fleets.length = 0;
    expect(c.texts()).toHaveLength(1);
    const next = fleet(c);
    await next.fm.startupRetryStore.sweep();
    expect(c.texts()).toEqual([]);
    expect(ledger()).toEqual([]);
  });
});

describe("M-5355: a web-only fleet's Notices", () => {
  it("the Notice is reworded, then removed, and open pages are told both", async () => {
    const { fm, failAll, retry } = fleet(null, "discord", false);
    const items = () => fm.webNoticeStore().view().items.map((n: any) => n.text);
    await failAll("a", "b");
    await vi.waitFor(() => expect(items()).toEqual([scheduled("a", "b")]), soon);
    await retry("a", true);
    await vi.waitFor(() => expect(items()).toEqual([scheduled("b")]), soon);
    await retry("b", true);
    await vi.waitFor(() => expect(items()).toEqual([]), soon);
    const told = fm.sse.mock.calls.filter((x: any[]) => x[0] === "notice").map((x: any[]) => x[1]);
    expect(told).toMatchObject([{ notice: { id: 1 }, unread: 1 }, { notice: { id: 1, text: scheduled("b") }, changed: true }, { removed: 1, unread: 0 }]);
    // Each says which change it is, one after the other; the last is what a poll and the list name now.
    const revs = told.map((x: any) => x.rev); expect(revs).toEqual([revs[0], revs[0] + 1, revs[0] + 2]);
    expect([fm.getUiStatus().notices_rev, fm.webNoticesFeed().view().rev]).toEqual([revs[2], revs[2]]);
  });

  it("the store: ids are not reused after a removal, and it is gone after a restart too", () => {
    const path = join(dir, WEB_NOTICES_FILE), log = { warn: vi.fn() };
    const store = new WebNotices(path, log);
    store.add({ kind: "fleet", text: "one" }); store.add({ kind: "fleet", text: "two" });
    expect(store.remove(2)).toBe(true); expect(store.remove(2)).toBe(false); expect(store.reword(2, "x")).toBeNull();
    const again = new WebNotices(path, log);
    expect(again.view()).toMatchObject({ items: [{ id: 1, text: "one" }] });
    expect(again.add({ kind: "fleet", text: "three" }).id).toBe(3);
  });

  it("the store: every change moves the change number on, also over a restart, a clock set back and a write that failed", () => {
    const path = join(dir, WEB_NOTICES_FILE), log = { warn: vi.fn() };
    let at = 1_000_000;
    const store = new WebNotices(path, log, () => at), seen = [store.revision()];
    const step = (work: () => unknown) => { work(); seen.push(store.revision()); };
    step(() => store.add({ kind: "fleet", text: "one" })); step(() => store.addDurable({ kind: "fleet", text: "two" }));
    step(() => store.reword(1, "less")); step(() => store.remove(2));
    expect(seen).toEqual([1_000_000, 1_000_001, 1_000_002, 1_000_003, 1_000_004]);
    store.remove(2); store.reword(2, "x"); store.markSeen(1); expect(store.revision()).toBe(1_000_004);   // nothing changed
    at = 5; expect(new WebNotices(path, log, () => at).revision()).toBeGreaterThan(1_000_004);
    rmSync(path); at = 2_000_000; expect(new WebNotices(path, log, () => at).revision()).toBeGreaterThan(1_000_004);
  });

  const n = (id: number, text = `n${id}`) => ({ id, at: 1, kind: "fleet", text });
  const texts = (page: any) => page.items.map((x: any) => x.text);
  const page = (): Promise<any> => import("../src/ui/shared/app-store.js" as string);
  const list = (rev: number, ...items: unknown[]) => ({ enabled: true, items, seen: 0, rev });

  it("the page: a change that arrives during a list read is kept, whatever the older list says", async () => {
    const S = await page(), start = S.mergeNoticeList(null, list(10, n(2, "A, B"), n(1)));
    // Prism on #5819: the read was taken at 10; meanwhile the notice is reworded (11), and one more comes (12).
    let cur = S.addNotice(start, n(2, "B"), { notice: n(2, "B"), changed: true, rev: 11 });
    cur = S.addNotice(cur, n(3), { notice: n(3), rev: 12 });
    cur = S.mergeNoticeList(cur, list(10, n(2, "A, B"), n(1)));
    expect([texts(cur), cur.rev]).toEqual([["n3", "B", "n1"], 12]);
    // Taken back (13): neither that list nor an event sent before brings it back; the next list agrees.
    cur = S.addNotice(cur, undefined, { removed: 2, rev: 13 });
    expect([texts(cur), cur.unread, cur.rev]).toEqual([["n3", "n1"], 2, 13]);
    expect(texts(S.mergeNoticeList(cur, list(12, n(3), n(2, "B"), n(1))))).toEqual(["n3", "n1"]);
    expect(S.addNotice(cur, n(2, "B"), { notice: n(2, "B"), changed: true, rev: 11 })).toBe(cur);
    expect(texts(S.mergeNoticeList(cur, list(13, n(3), n(1))))).toEqual(["n3", "n1"]);
    // A newer list wins over what the page has; an older one than the page's last changes nothing.
    const newer = S.mergeNoticeList(cur, list(15, n(3, "again"))); expect([texts(newer), newer.rev]).toEqual([["again"], 15]);
    expect(texts(S.mergeNoticeList(newer, list(14, n(3), n(1))))).toEqual(["again"]);
  });

  it("the page: an event it missed leaves it behind, so the next status asks for the list", async () => {
    const S = await page(), start = S.mergeNoticeList(null, list(10, n(1)));
    const next = S.addNotice(start, n(3), { notice: n(3), rev: 12 });    // 11 never came
    expect([S.noticesCatchUp({ notices: next, noticesNewest: 3, noticesRev: 12 }), S.noticesCatchUp({ notices: start, noticesNewest: 1, noticesRev: 10 })]).toEqual([12, 0]);
  });

  it("a page that only polls (no events, no reconnect) sees the notice reworded and taken back", async () => {
    const S = await page(), { fm, failAll, retry } = fleet(null, "discord", false);
    const store = S.createStore({ notices: null, noticesNewest: null, noticesRev: null });
    let reads = 0;
    const sync = S.createNoticesSync({ store, fetchList: async () => { reads++; return { enabled: true, ...JSON.parse(JSON.stringify(fm.webNoticesFeed().view())) }; } });
    /** One poll: the status frame's numbers, as app.js hands them on. */
    const poll = async () => { const d = fm.getUiStatus(); store.set({ noticesNewest: d.notices_newest, noticesRev: d.notices_rev }); sync.recheck(); await new Promise(r => setTimeout(r, 5)); };
    sync.start(); await poll(); expect(texts(store.get().notices)).toEqual([]);
    const shows = (...want: string[]) => vi.waitFor(async () => { await poll(); expect(texts(store.get().notices)).toEqual(want); }, soon);
    await failAll("a", "b"); await shows(scheduled("a", "b"));
    await retry("a", true); await shows(scheduled("b"));
    await retry("b", true); await shows();
    const settled = reads; await poll(); await poll(); expect(reads).toBe(settled);      // nothing new: nothing is read again
  });

  it("the status frame's change number reaches the page's store", async () => {
    const S = await page();
    S.applyStatus({ instances: [], notices_newest: 7, notices_rev: 42 }); expect(S.appStore.get().noticesRev).toBe(42);
    S.applyStatus({ instances: [] }); expect(S.appStore.get().noticesRev).toBeNull();
  });
});

it("a Fleet that never had a failed start writes no ledger", () => {
  fleet(chat());
  expect(existsSync(join(dir, STARTUP_RETRY_NOTICE_LEDGER_FILE))).toBe(false);
});
