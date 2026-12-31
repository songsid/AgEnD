/**
 * M-5864, M-5865: which person a code in the audit record stands for. The code is random, so without this file it says nothing.
 * A database file of its own, beside the Hub's main one and readable by the Hub alone: the recorder never gets it, and an
 * older AgEnD, which refuses tables it doesn't know in the main database, isn't kept from opening that one.
 */
import type Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openHubDatabase } from "../../db.js";
import { HUB_AUDIT_PEOPLE_FILE } from "../record-files.js";
import { RECORDER_CLEANING_ROWS } from "./protocol.js";

export { HUB_AUDIT_PEOPLE_FILE };
const KEPT = 2_048;
const today = (now: () => number): number => Math.floor(now() / 86_400_000);

export class HubAuditPeople {
  private readonly known = new Map<string, { code: string; day: number }>();
  constructor(readonly db: Database.Database, private readonly now: () => number = Date.now) {
    db.exec("CREATE TABLE IF NOT EXISTS audit_people (person TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, made_at INTEGER NOT NULL)");
    // An older list doesn't say when a code was last used: that may have been today.
    if (!(db.pragma("table_info(audit_people)") as { name: string }[]).some(column => column.name === "used_day")) db.transaction(() => {
      db.exec("ALTER TABLE audit_people ADD COLUMN used_day INTEGER NOT NULL DEFAULT 0; CREATE INDEX audit_people_used ON audit_people(used_day)");
      db.prepare("UPDATE audit_people SET used_day = max(made_at / 86400000, ?)").run(today(this.now));
    }).immediate();
  }
  static open(home: string, now?: () => number): HubAuditPeople {
    const db = openHubDatabase(home, HUB_AUDIT_PEOPLE_FILE, { create: !existsSync(join(home, HUB_AUDIT_PEOPLE_FILE)) });
    db.pragma("cache_size = -512"); db.pragma("mmap_size = 0");   // a small list, not the Hub's main database
    return new HubAuditPeople(db, now);
  }
  /** One commit for all the codes `work` makes. When it fails, none of them exist. */
  together<T>(work: () => T): T {
    try { return this.db.transaction(work)(); }
    catch (error) { this.known.clear(); throw error; }
  }
  /** Stored before it is used: a code that went out always has its person here, and the last day it was used. */
  code(person: string): string {
    const day = today(this.now), known = this.known.get(person);
    if (known && known.day >= day) return known.code;
    const row = this.db.prepare("SELECT code FROM audit_people WHERE person=?").pluck().get(person) as string | undefined, code = row ?? randomBytes(16).toString("hex");
    if (row) this.db.prepare("UPDATE audit_people SET used_day=? WHERE person=? AND used_day<?").run(day, person, day);
    else this.db.prepare("INSERT INTO audit_people(person, code, made_at, used_day) VALUES(?,?,?,?)").run(person, code, this.now(), day);
    if (this.known.size >= KEPT) this.known.clear();
    this.known.set(person, { code, day });
    return code;
  }
  /** The code somebody has, without giving them one. */
  codeOf(person: string): string | null { return (this.db.prepare("SELECT code FROM audit_people WHERE person=?").pluck().get(person) as string | undefined) ?? null; }
  /** Who a code is; null when nobody can tell any more. */
  personOf(code: string): string | null { return (this.db.prepare("SELECT person FROM audit_people WHERE code=?").pluck().get(code) as string | undefined) ?? null; }
  /** Forget who the codes were that no event has any more, so many at a time. Somebody who comes back gets a new one. */
  forget(unused: number): number {
    const gone = this.db.prepare("DELETE FROM audit_people WHERE person IN (SELECT person FROM audit_people WHERE used_day<? LIMIT ?)").run(unused, RECORDER_CLEANING_ROWS).changes;
    if (gone) this.known.clear();
    return gone;
  }
  close(): void { this.db.close(); }
}
