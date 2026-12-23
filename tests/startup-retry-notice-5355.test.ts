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
  const fail = { delete: false };
  let next = 100;
  const adapter = {
    sendText: vi.fn(async (chatId: string, text: string, opts?: { threadId?: string }) => {
      const messageId = String(next++); messages.set(messageId, text);
      return { messageId, chatId, threadId: opts?.threadId };
    }),
    editMessage: vi.fn(async (_c: string, id: string, text: string) => { messages.set(id, text); }),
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
  });

  it("the store: ids are not reused after a removal, and it is gone after a restart too", () => {
    const path = join(dir, WEB_NOTICES_FILE), log = { warn: vi.fn() };
    const store = new WebNotices(path, log);
    store.add({ kind: "fleet", text: "one" }); store.add({ kind: "fleet", text: "two" });
    expect(store.remove(2)).toBe(true); expect(store.remove(2)).toBe(false); expect(store.reword(2, "x")).toBeNull();
    const again = new WebNotices(path, log);
    expect(again.view()).toMatchObject({ items: [{ id: 1, text: "one" }], last: 2 });
    expect(again.add({ kind: "fleet", text: "three" }).id).toBe(3);
  });

  it("the page: a removed notice stays away, whatever an older list read says; a page that missed the event drops it at the next read", async () => {
    const S: any = await import("../src/ui/shared/app-store.js" as string);
    const n = (id: number, text = `n${id}`) => ({ id, at: 1, kind: "fleet", text });
    const start = S.mergeNoticeList(null, { enabled: true, items: [n(2), n(1)], seen: 0, last: 2 });
    const reworded = S.addNotice(start, n(2, "less"), { notice: n(2, "less"), changed: true });
    expect(reworded.items.map((x: any) => x.text)).toEqual(["less", "n1"]);
    expect(S.addNotice(start, n(9), { notice: n(9), changed: true })).toBe(start);
    const removed = S.addNotice(reworded, undefined, { removed: 2 });
    expect([removed.items.map((x: any) => x.id), removed.unread]).toEqual([[1], 1]);
    expect(S.mergeNoticeList(removed, { enabled: true, items: [n(2), n(1)], seen: 0, last: 2 }).items.map((x: any) => x.id)).toEqual([1]);
    expect(S.mergeNoticeList(start, { enabled: true, items: [n(1)], seen: 0, last: 2 }).items.map((x: any) => x.id)).toEqual([1]);
    expect(S.mergeNoticeList(start, { enabled: true, items: [], seen: 0, last: 1 }).items.map((x: any) => x.id)).toEqual([2]);
  });
});

it("a Fleet that never had a failed start writes no ledger", () => {
  fleet(chat());
  expect(existsSync(join(dir, STARTUP_RETRY_NOTICE_LEDGER_FILE))).toBe(false);
});
