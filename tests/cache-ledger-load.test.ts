import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { reviveLedger } from "../src/cache-ledger.js";
import * as loader from "../src/cache-ledger-load.js";
import { CacheService } from "../src/cache-service.js";

const dir = mkdtempSync(join(tmpdir(), "ledger-load-"));
const path = join(dir, "usage.json");
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("shares a cold load and publishes only the complete v2 ledger including its rebuild", async () => {
  const events = Object.fromEntries(Array.from({ length: 3200 }, (_, i) =>
    [i.toString(16).padStart(64, "0"), { path: "fixture", t: i }]));
  const cursor = { offset: 20, ino: 4 };
  const raw = { v: 2, codexMethod: 1, codexEvents: { ...events, bad: false }, codexGapFloor: 4, writesSeen: true,
    files: { ["__proto__"]: cursor, constructor: cursor, invalid: {} },
    hours: { 0: { g: [], m: { constructor: [1,2,3,4,5,6,7] } } },
    gaps: Array(600).fill([1,2,3,"a",4,"b",5,null,6]) };
  const json = JSON.stringify({ ...raw, codexRebuild: raw });
  expect(json.length).toBeGreaterThan(256 * 1024);
  writeFileSync(path, json);
  const spy = vi.spyOn(loader, "loadLedger");
  const service = new CacheService({} as never);
  const read = () => service["ledgerFor"]({ name: "test", ledgerPath: path } as never);
  const [a,b] = await Promise.all([read(),read()]);
  expect(a).toBe(b);
  expect(await read()).toBe(a);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(Object.getPrototypeOf(a.files)).toBeNull();
  expect(Object.getPrototypeOf(a.codexRebuild!.hours["0"].m)).toBeNull();
  expect(JSON.stringify(a)).toBe(JSON.stringify(reviveLedger(JSON.parse(json))));
});

it("treats an incomplete large file like an incomplete small one", async () => {
  writeFileSync(path, "{".padEnd(300000));
  expect(await loader.loadLedger(path)).toStrictEqual(reviveLedger(null));
});
