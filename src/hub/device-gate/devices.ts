/**
 * M-5838 (#6110): device passes. A pass belongs to one person at one external address and lets that browser see the
 * sign-in page there; it never signs anyone in. Only the SHA-256 of its random value is kept, with no fingerprint and
 * no network address. It ends after 90 days without use, when it is removed, or when its address leaves the list.
 */
import type Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { HubMigration } from "../db.js";
import type { PersonKey } from "../types.js";
import { personKeyString } from "../identity.js";
import { recordHubEnding } from "../audit/pending.js";
import { readHubSqlRow, readHubSqlRows, runHubSql } from "../read-statement.js";

const DAY = 24 * 60 * 60_000;
export const DEVICE_IDLE_MS = 90 * DAY;
/** Use is written at most this often, so an open page doesn't write on every request. */
const TOUCH_MS = 60 * 60_000;

export const HUB_DEVICES_MIGRATION: HubMigration = Object.freeze({ component: "m5838-devices", version: 1, up(db: Database.Database) {
  // No reference to hub_people: its first row is what claims the administrator, and only a sign-in may make one.
  db.exec(`CREATE TABLE hub_devices(id TEXT PRIMARY KEY, pass_hash TEXT NOT NULL UNIQUE CHECK(length(pass_hash)=64),
      person TEXT NOT NULL, realm TEXT NOT NULL, object_id TEXT NOT NULL, login TEXT NOT NULL CHECK(length(login)<=256),
      origin TEXT NOT NULL CHECK(length(origin) BETWEEN 9 AND 300), browser TEXT NOT NULL CHECK(length(browser)<=60),
      created_at INTEGER NOT NULL, used_at INTEGER NOT NULL,
      ended_at INTEGER, ended_by TEXT CHECK(ended_by IN ('person','administrator','replaced','address')),
      CHECK((ended_at IS NULL)=(ended_by IS NULL)));
    CREATE INDEX hub_devices_person ON hub_devices(person, used_at);
    CREATE INDEX hub_devices_used ON hub_devices(used_at);
    CREATE TABLE hub_session_devices(session_id TEXT PRIMARY KEY REFERENCES hub_sessions(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL REFERENCES hub_devices(id) ON DELETE CASCADE);
    CREATE INDEX hub_session_devices_device ON hub_session_devices(device_id);`);
} });

export interface HubDevice { readonly id: string; readonly person: PersonKey; readonly login: string; readonly origin: string; readonly browser: string; readonly createdAt: number; readonly usedAt: number }
interface Row { id: string; realm: string; object_id: string; login: string; origin: string; browser: string; created_at: number; used_at: number }
const COLUMNS = "id, realm, object_id, login, origin, browser, created_at, used_at";
const view = (r: Row): HubDevice => ({ id: r.id, person: { realm: r.realm, objectId: r.object_id }, login: r.login, origin: r.origin, browser: r.browser, createdAt: r.created_at, usedAt: r.used_at });
const digest = (pass: string) => createHash("sha256").update(pass).digest("hex");

export const hubDeviceCookieName = (hubId: string) => `__Host-agend_hub_device_${hubId}`;
export const hubDeviceTicketCookieName = (hubId: string) => `__Host-agend_hub_code_${hubId}`;
/** One cookie by its exact name; two values for it, and neither is trusted. */
export function readNamedCookie(header: string | string[] | undefined, name: string): string | null {
  const text = Array.isArray(header) ? header.join("; ") : header;
  if (typeof text !== "string" || text.length > 16_384) return null;
  const found = text.split(";").map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  return found.length === 1 ? found[0]!.slice(name.length + 1) : null;
}
/** Lax: with Strict, following a link from another site would show the gate to a registered browser. The pass signs nobody in. */
export const hubDeviceCookie = (hubId: string, pass: string) => `${hubDeviceCookieName(hubId)}=${pass}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${DEVICE_IDLE_MS / 1000}`;
export const hubClearDeviceCookie = (hubId: string) => `${hubDeviceCookieName(hubId)}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
/** Strict: another site must not be able to finish a code it asked for in someone's browser. */
export const hubTicketCookie = (hubId: string, ticket: string, lifeMs: number) => `${hubDeviceTicketCookieName(hubId)}=${ticket}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(lifeMs / 1000)}`;
export const hubClearTicketCookie = (hubId: string) => `${hubDeviceTicketCookieName(hubId)}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;

/** "Chrome on Windows", for people to recognise a browser by. Only names from these lists, never the header's own text. */
export function browserName(userAgent: unknown): string {
  const ua = typeof userAgent === "string" ? userAgent.slice(0, 512) : "";
  const first = (list: readonly (readonly [RegExp, string])[]) => list.find(([test]) => test.test(ua))?.[1];
  const browser = first([[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\/|Opera/, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"]]);
  const system = first([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS X|Macintosh/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
  return browser && system ? `${browser} on ${system}` : browser ?? system ?? "";
}

/** Each call runs inside the caller's transaction. */
export const hubDevices = {
  add(db: Database.Database, input: { person: PersonKey; login: string; origin: string; browser: string }, now: number): { device: HubDevice; pass: string } {
    const pass = randomBytes(32).toString("hex"), id = randomUUID();
    runHubSql(db, `INSERT INTO hub_devices(id, pass_hash, person, realm, object_id, login, origin, browser, created_at, used_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      id, digest(pass), personKeyString(input.person), input.person.realm, input.person.objectId, input.login.slice(0, 256), input.origin, input.browser.slice(0, 60), now, now);
    return { pass, device: { id, person: input.person, login: input.login.slice(0, 256), origin: input.origin, browser: input.browser.slice(0, 60), createdAt: now, usedAt: now } };
  },
  /** The live pass a browser holds for this address, in this directory; its use is noted. */
  find(db: Database.Database, pass: unknown, origin: string, realm: string, now: number): HubDevice | null {
    if (typeof pass !== "string" || !/^[a-f0-9]{64}$/.test(pass)) return null;
    const row = readHubSqlRow(db, `SELECT ${COLUMNS} FROM hub_devices WHERE pass_hash=? AND origin=? AND realm=? AND ended_at IS NULL AND used_at>?`, digest(pass), origin, realm, now - DEVICE_IDLE_MS) as Row | undefined;
    if (!row) return null;
    if (now - row.used_at > TOUCH_MS) runHubSql(db, "UPDATE hub_devices SET used_at=? WHERE id=?", now, row.id);
    return view(row);
  },
  bindSession(db: Database.Database, sessionId: string, deviceId: string): void {
    runHubSql(db, "INSERT INTO hub_session_devices(session_id, device_id) VALUES(?,?)", sessionId, deviceId);
  },
  /** Whether a sign-in made at a gated address still has its pass. */
  sessionLive(db: Database.Database, sessionId: string, origin: string, now: number): boolean {
    return readHubSqlRow(db, `SELECT 1 FROM hub_session_devices l JOIN hub_devices d ON d.id=l.device_id
      WHERE l.session_id=? AND d.origin=? AND d.ended_at IS NULL AND d.used_at>?`, sessionId, origin, now - DEVICE_IDLE_MS) !== undefined;
  },
  ofPerson(db: Database.Database, person: PersonKey, now: number): HubDevice[] {
    return (readHubSqlRows(db, `SELECT ${COLUMNS} FROM hub_devices WHERE person=? AND ended_at IS NULL AND used_at>? ORDER BY used_at DESC, id LIMIT 200`, personKeyString(person), now - DEVICE_IDLE_MS) as Row[]).map(view);
  },
  /** Everyone's live passes, the most recently used first; `q` narrows by name, account, address or browser. */
  all(db: Database.Database, q: string, limit: number, now: number): { rows: (HubDevice & { name: string })[]; more: boolean } {
    const needle = q.trim().toLowerCase();
    const rows = readHubSqlRows(db, `SELECT ${COLUMNS.split(", ").map(c => `d.${c}`).join(", ")}, COALESCE(NULLIF(p.display_name,''), d.login) AS name FROM hub_devices d LEFT JOIN hub_people p ON p.person=d.person
      WHERE d.ended_at IS NULL AND d.used_at>? AND (?='' OR instr(lower(COALESCE(p.display_name,'')),?)>0 OR instr(lower(d.login),?)>0 OR instr(lower(d.origin),?)>0 OR instr(lower(d.browser),?)>0)
      ORDER BY d.used_at DESC, d.id LIMIT ?`, now - DEVICE_IDLE_MS, needle, needle, needle, needle, needle, limit + 1) as (Row & { name: string })[];
    return { rows: rows.slice(0, limit).map(r => ({ ...view(r), name: r.name })), more: rows.length > limit };
  },
  /** End a pass and every sign-in made with it. With `owner`, only that person's own. */
  /** The sign-in sessions this browser made, ended ones too. */
  sessionsOf(db: Database.Database, id: string): string[] {
    return (readHubSqlRows(db, "SELECT session_id FROM hub_session_devices WHERE device_id=?", id) as { session_id: string }[]).map(row => row.session_id);
  },
  end(db: Database.Database, id: string, by: "person" | "administrator" | "replaced", now: number, owner?: PersonKey): HubDevice | null {
    const row = readHubSqlRow(db, `SELECT ${COLUMNS}, person FROM hub_devices WHERE id=? AND ended_at IS NULL`, id) as (Row & { person: string }) | undefined;
    if (!row || owner && row.person !== personKeyString(owner)) return null;
    runHubSql(db, "UPDATE hub_devices SET ended_at=?, ended_by=? WHERE id=?", now, by, id);
    runHubSql(db, "UPDATE hub_sessions SET state='ended' WHERE state='active' AND id IN (SELECT session_id FROM hub_session_devices WHERE device_id=?)", id);
    return view(row);
  },
  /** At start: passes for an address no longer listed end (listing it again starts over); long-ended rows go. */
  settle(db: Database.Database, external: readonly string[], now: number): void {
    const gone = `ended_at IS NULL${external.length ? ` AND origin NOT IN (${external.map(() => "?").join(",")})` : ""}`;
    db.transaction(() => {
      for (const row of db.prepare(`SELECT id, realm, object_id FROM hub_devices WHERE ${gone}`).all(...external) as Pick<Row, "id" | "realm" | "object_id">[]) {
        recordHubEnding(db, { action: "device.ended", reason: "address-removed", channel: "host", actor: { kind: "local-host" }, at: now, targetId: row.id,
          targetPerson: { realm: row.realm, objectId: row.object_id } });
      }
      db.prepare(`UPDATE hub_devices SET ended_at=?, ended_by='address' WHERE ${gone}`).run(now, ...external);
    })();
    db.prepare("DELETE FROM hub_devices WHERE used_at<=? OR ended_at<=?").run(now - 2 * DEVICE_IDLE_MS, now - DEVICE_IDLE_MS);
  },
};
