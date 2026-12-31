/**
 * M-5865: what every administrator has to be told about how long the audit record keeps events. In the same file as the
 * people's codes: the Hub's main database would refuse to open in an older AgEnD with a table that one doesn't know.
 */
import type Database from "better-sqlite3";
import { RECORDER_CLEANING_ROWS, RECORDER_KEEP_DAYS } from "./protocol.js";

/** `longer`: the record keeps events longer than the Hub's own setting says. `shorter`: later events stay for a shorter time than before. */
export interface HubAuditKeepNotice { readonly id: number; readonly kind: "longer" | "shorter"; readonly before: number; readonly days: number; readonly at: number }
export class HubAuditNotices {
  private last: number | null = null;
  /**
   * `updated`: the Hub was there before its record. Then every administrator is told once that there is one (S-1535). Settled
   * here, at the first start and before the Hub answers anybody: later nobody could tell a new Hub from one that was there.
   */
  constructor(private readonly db: Database.Database, private readonly now: () => number = Date.now, updated = false) {
    db.exec(`CREATE TABLE IF NOT EXISTS audit_keep_state (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), days INTEGER NOT NULL, told_longer INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_keep_notices (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, before INTEGER NOT NULL, days INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_keep_seen (notice INTEGER NOT NULL REFERENCES audit_keep_notices(id), person TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(notice, person));
      CREATE TABLE IF NOT EXISTS audit_keep_first (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), at INTEGER NOT NULL);`);
    db.transaction(() => {
      if (db.prepare("INSERT OR IGNORE INTO audit_keep_first(singleton, at) VALUES(1, ?)").run(now()).changes === 0) return;
      const before = db.prepare("SELECT 1 FROM audit_keep_state").get();   // it had a record before anybody noted when
      if (updated && !before) db.prepare("INSERT INTO audit_keep_notices(kind, before, days, at) VALUES('started',0,0,?)").run(now());
    }).immediate();
  }
  /** The Hub's setting, as it is now. Returns how many days the record keeps. */
  setting(hubDays: number): number {
    const days = Math.min(RECORDER_KEEP_DAYS.most, Math.max(RECORDER_KEEP_DAYS.least, hubDays));
    if (this.last === hubDays) return days;
    this.db.transaction(() => {
      const state = this.db.prepare("SELECT days, told_longer AS told FROM audit_keep_state").get() as { days: number; told: number } | undefined;
      const add = (kind: HubAuditKeepNotice["kind"], before: number) => this.db.prepare("INSERT INTO audit_keep_notices(kind, before, days, at) VALUES(?,?,?,?)").run(kind, before, days, this.now());
      if (state && days < state.days) add("shorter", state.days);
      const longer = hubDays < days;
      if (longer && !state?.told) add("longer", hubDays);
      this.db.prepare("INSERT INTO audit_keep_state(singleton, days, told_longer) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET days=excluded.days, told_longer=excluded.told_longer").run(days, longer ? 1 : 0);
    }).immediate();
    this.last = hubDays;
    return days;
  }
  /** What this administrator hasn't put away yet. Whoever asks has checked that it is one. */
  open(person: string): HubAuditKeepNotice[] {
    return this.db.prepare("SELECT id, kind, before, days, at FROM audit_keep_notices n WHERE kind<>'started' AND NOT EXISTS (SELECT 1 FROM audit_keep_seen s WHERE s.notice=n.id AND s.person=?) ORDER BY id DESC LIMIT 20").all(person) as HubAuditKeepNotice[];
  }
  /** That this Hub has a record now, until this administrator put it away. Not among the others: a page from before this knows no words for it. */
  started(person: string): { readonly id: number } | null {
    return (this.db.prepare("SELECT id FROM audit_keep_notices n WHERE kind='started' AND NOT EXISTS (SELECT 1 FROM audit_keep_seen s WHERE s.notice=n.id AND s.person=?) ORDER BY id DESC LIMIT 1").get(person) as { id: number } | undefined) ?? null;
  }
  /** Old ones go, after who had read them, so many rows at a time. True when there may be more. `started` stays until it is put away. */
  prune(): boolean {
    const before = this.now() - 400 * 86_400_000;
    return this.db.transaction(() => {
      const seen = this.db.prepare("DELETE FROM audit_keep_seen WHERE (notice, person) IN (SELECT s.notice, s.person FROM audit_keep_notices n JOIN audit_keep_seen s ON s.notice=n.id WHERE n.at<? AND n.kind<>'started' LIMIT ?)").run(before, RECORDER_CLEANING_ROWS).changes;
      const left = RECORDER_CLEANING_ROWS - seen;
      return left === 0 || this.db.prepare("DELETE FROM audit_keep_notices WHERE id IN (SELECT id FROM audit_keep_notices n WHERE at<? AND kind<>'started' AND NOT EXISTS (SELECT 1 FROM audit_keep_seen s WHERE s.notice=n.id) LIMIT ?)").run(before, left).changes === left;
    }).immediate();
  }
  seen(id: number, person: string): boolean {
    return this.db.prepare("INSERT OR IGNORE INTO audit_keep_seen(notice, person, at) SELECT id, ?, ? FROM audit_keep_notices WHERE id=?").run(person, this.now(), id).changes === 1;
  }
}
