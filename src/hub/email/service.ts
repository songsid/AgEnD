import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { personFromString, type HubCore } from "../http/core.js";
import type { HubTx } from "../types.js";
import { personKeyString } from "../identity.js";
import { accessNote, accessPerson, expireAccess, type AccessRow } from "../access-requests.js";
import { grantApplies, exposureOf, grantOf, grantSubjectApplies, readDirectAccess, readExposure } from "../catalog.js";
import { HubProtocolError } from "../validation.js";
import { appendHubPendingEvent, recordHubEnding, type HubPendingActor } from "../audit/pending.js";
import { emailKinds as kinds, pruneEmailActivity, readEmailActivity, recordEmailActivity } from "./activity.js";
import { defaultSenderName, line, renderNotice } from "./notice.js";
import { clampExternalCodeCap, EXTERNAL_CODE_CAP_DEFAULT, EXTERNAL_CODE_CAP_MAX, EXTERNAL_CODE_CAP_MIN } from "../device-gate/external-usage.js";
import { emailFailure, sendHubEmail, type HubEmailFailure, type HubEmailMessage, type HubSmtpSettings } from "./transport.js";

type Kind = typeof kinds[number];
type UnsubscribeTarget = [Kind, number];
// Unsubscribing: one whole statement per kind. The kind picks a statement and is never a part of one (M-5934).
const UNSUBSCRIBE_SQL: Readonly<Record<Kind, string>> = {
  mention: "UPDATE hub_email_prefs SET mention=0,mention_rev=mention_rev+1 WHERE person=?",
  direct: "UPDATE hub_email_prefs SET direct=0,direct_rev=direct_rev+1 WHERE person=?",
  answer: "UPDATE hub_email_prefs SET answer=0,answer_rev=answer_rev+1 WHERE person=?",
};
const unsubscribePayload = z.tuple([z.string(), z.array(z.tuple([z.enum(kinds), z.number().int().nonnegative()])).min(1).max(kinds.length)]);
type Lang = "en" | "zh-TW";
const minute = 60_000;
const wait = 15 * minute;
const cooldown = 30 * minute;
const testCooldown = 30_000;
const lifetime = 24 * 60 * minute;
const maxAttempts = 3;
const defaults = { language: "follow", host: "", port: 25, security: "starttls", user: "", sender: "", senderName: "", externalCodeCapPerHour: EXTERNAL_CODE_CAP_DEFAULT } as const;
const mailbox = (s: string) => s.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(s);
const prefsInput = z.strictObject({ enabled: z.boolean(), mention: z.boolean(), direct: z.boolean(), answer: z.boolean(), lang: z.enum(["en", "zh-TW"]) });
const configInput = z.strictObject({
  language: z.enum(["follow", "en", "zh-TW"]).optional(),
  enabled: z.boolean(), host: z.string().max(253).refine(s => !s || /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(s)),
  port: z.number().int().min(1).max(65535), security: z.enum(["starttls", "required", "tls", "none"]),
  user: z.string().max(256).refine(s => !/[\r\n\0]/.test(s)), password: z.string().max(4096).refine(s => !/[\r\n\0]/.test(s)).optional(),
  senderName: z.string().max(120).regex(/^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]*$/).trim().optional(),
  sender: z.string().refine(s => !s || mailbox(s)),
});
const preferenceDefaults = { enabled: 1, mention: 1, direct: 1, answer: 0, lang: "en", mention_rev: 0, direct_rev: 0, answer_rev: 0 } as const;
type PrefRow = Record<Kind | "enabled" | `${Kind}_rev`, number> & { lang: Lang };
type SettingsRow = { enabled: number; config: string; credential: string | null; skipped: number; failure: HubEmailFailure | null; failed_at: number | null };
type MailEvent = { person: string; kind: Kind; room_id: string; message_id: string; at: number; who: string; place: string; exposure_id: string | null; grant_id: string | null };
type Fence = { assertCurrent(): void };

function settings(db: Database.Database): SettingsRow {
  return db.prepare("SELECT * FROM hub_email_settings WHERE id=1").get() as SettingsRow;
}
function prefs(db: Database.Database, person: string): PrefRow {
  return db.prepare("SELECT * FROM hub_email_prefs WHERE person=?").get(person) as PrefRow ?? preferenceDefaults;
}
function exportPrefs(p: PrefRow) {
  return { enabled: !!p.enabled, mention: !!p.mention, direct: !!p.direct, answer: !!p.answer, lang: p.lang };
}
function configured(row: SettingsRow): HubSmtpSettings & { language: Lang | "follow"; externalCodeCapPerHour: number } {
  const parsed = { ...defaults, ...JSON.parse(row.config) };
  return { ...parsed, externalCodeCapPerHour: clampExternalCodeCap(parsed.externalCodeCapPerHour) };
}
function sameSettings(a: SettingsRow, b: SettingsRow) {
  return a.enabled === b.enabled && a.config === b.config && a.credential === b.credential;
}
// Some text-only mail clients make links automatically. Break schemes, host labels
// and address separators in user text, leaving the Hub's own request URL intact.
function mailText(value: string) {
  return line(value, value.length).replace(/([a-z][a-z0-9+.-]*):(?=\S)/gi, "$1[:]")
    .replace(/[.．｡](?=[\p{L}\p{N}-])/gu, "[.]").replaceAll("@", "[@]");
}

export class HubEmail {
  private readonly passwordKey: Buffer;
  private readonly unsubscribeKey: Buffer;
  private readonly timer: ReturnType<typeof setInterval>;
  private active: Promise<void> | undefined;
  private stopped = false;
  private testAfter = 0;

  constructor(private readonly core: HubCore, key: Buffer, private readonly deliver = sendHubEmail) {
    this.passwordKey = Buffer.from(hkdfSync("sha256", key, "", "hub-email-password-v1", 32));
    this.unsubscribeKey = Buffer.from(hkdfSync("sha256", key, "", "hub-email-unsubscribe-v1", 32));
    this.timer = setInterval(() => { void this.tick(); }, 15_000);
    this.timer.unref();
  }

  private seal(password: string, cfg: HubSmtpSettings): string {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.passwordKey, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([cfg.host, cfg.port, cfg.security, cfg.user])));
    return Buffer.concat([iv, cipher.update(password, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
  }
  private password(row: SettingsRow, cfg: HubSmtpSettings): string {
    if (!row.credential) return "";
    const buf = Buffer.from(row.credential, "base64"), decipher = createDecipheriv("aes-256-gcm", this.passwordKey, buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(JSON.stringify([cfg.host, cfg.port, cfg.security, cfg.user])));
    decipher.setAuthTag(buf.subarray(-16));
    return Buffer.concat([decipher.update(buf.subarray(12, -16)), decipher.final()]).toString("utf8");
  }

  private send(row: SettingsRow, cfg: HubSmtpSettings, message: HubEmailMessage) {
    const senderName = cfg.senderName || defaultSenderName(this.core.deps.config.name);
    return this.deliver({ ...cfg, senderName }, this.password(row, cfg), message);
  }

  /** A `change` names its actor, the administrator behind `fence`: it is recorded (M-5863). */
  admin(fence: Fence, change?: { input: unknown; actor: HubPendingActor }) {
    const valid = change === undefined ? null : configInput.safeParse(change.input);
    if (valid && !valid.success) throw new HubProtocolError("invalid");
    return this.core.atomic(db => {
      let row = settings(db);
      if (valid?.success) {
        const { enabled, password, ...cfg } = valid.data, old = configured(row);
        // An older admin tab saves SMTP settings without newer fields; externalCodeCapPerHour is only changed via its audited cap endpoint.
        cfg.language ??= old.language;
        cfg.senderName ??= old.senderName;
        if (enabled && (!cfg.host || !cfg.sender) || cfg.user && cfg.security === "none" || password && !cfg.user) throw new HubProtocolError("invalid");
        const same = cfg.host === old.host && cfg.port === old.port && cfg.security === old.security && cfg.user === old.user;
        const credential = cfg.user && password ? this.seal(password, cfg) : cfg.user && same ? row.credential : null;
        if (cfg.user && !credential) throw new HubProtocolError("invalid");
        db.prepare("UPDATE hub_email_settings SET enabled=?,config=?,credential=?,failure=NULL,failed_at=NULL WHERE id=1")
          .run(+enabled, JSON.stringify({ ...cfg, externalCodeCapPerHour: old.externalCodeCapPerHour }), credential);
        // Which part changed, never what it was or is. No record, no change (M-5863), except for turning e-mail off: that
        // is never refused, whatever else the form changed with it, and what can't be recorded is counted as missing.
        const record: typeof recordHubEnding = row.enabled && !enabled ? recordHubEnding : appendHubPendingEvent;
        const parts = [[+enabled !== row.enabled, enabled ? "turned-on" : "turned-off"], [!same, "server"], [cfg.sender !== old.sender || cfg.senderName !== old.senderName, "sender"],
          [!!password || !!row.credential && !credential, "password"], [cfg.language !== old.language, "language"]] as const;
        for (const [changed, reason] of parts) if (changed) record(db, { action: "settings.email-changed", reason, channel: "web", actor: change!.actor, at: this.core.now() });
        if (!enabled) db.exec("DELETE FROM hub_email_queue");
        if (!same || !row.enabled) db.exec("UPDATE hub_email_delivery SET failures=0");
        row = settings(db);
      }
      const { externalCodeCapPerHour: _cap, ...smtp } = configured(row);
      return { ...smtp, defaultSenderName: defaultSenderName(this.core.deps.config.name), enabled: !!row.enabled, hasPassword: !!row.credential, skipped: row.skipped,
        activity: readEmailActivity(db, this.core.now()),
        ...(row.failure ? { failure: { reason: row.failure, at: row.failed_at } } : {}) };
    }, fence);
  }

  preferences(person: string, fence: Fence, input?: unknown) {
    const parsed = input === undefined ? null : prefsInput.safeParse(input);
    if (parsed && !parsed.success) throw new HubProtocolError("invalid");
    return this.core.atomic(db => {
      if (parsed?.success) {
        const p = parsed.data;
        db.prepare(`INSERT INTO hub_email_prefs(person,enabled,mention,direct,answer,lang) VALUES(?,?,?,?,?,?)
          ON CONFLICT(person) DO UPDATE SET enabled=excluded.enabled,lang=excluded.lang,
            mention=excluded.mention,direct=excluded.direct,answer=excluded.answer,
            mention_rev=mention_rev+(mention<>excluded.mention),direct_rev=direct_rev+(direct<>excluded.direct),
            answer_rev=answer_rev+(answer<>excluded.answer)`).run(person, +p.enabled, +p.mention, +p.direct, +p.answer, p.lang);
        const remove = db.prepare("DELETE FROM hub_email_queue WHERE person=? AND kind=?");
        for (const kind of kinds) if (!p.enabled || !p[kind]) remove.run(person, kind);
      }
      return exportPrefs(prefs(db, person));
    }, fence);
  }

  language(person: string, fence: Fence, value: unknown) {
    if (value !== "en" && value !== "zh-TW") throw new HubProtocolError("invalid");
    this.core.atomic(db => {
      db.prepare(`INSERT INTO hub_email_prefs(person,lang) VALUES(?,?)
        ON CONFLICT(person) DO UPDATE SET lang=excluded.lang WHERE lang<>excluded.lang`).run(person, value);
    }, fence);
  }

  private token(person: string, targets: UnsubscribeTarget[]): string {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.unsubscribeKey, iv);
    return Buffer.concat([iv, cipher.update(JSON.stringify([person, targets])), cipher.final(), cipher.getAuthTag()]).toString("base64url");
  }

  unsubscribe(token: unknown): void {
    if (typeof token !== "string" || !/^[\w-]{40,512}$/.test(token)) throw new HubProtocolError("invalid");
    let payload: z.infer<typeof unsubscribePayload>;
    try {
      const buf = Buffer.from(token, "base64url");
      if (buf.toString("base64url") !== token) throw new Error("invalid encoding");
      const decipher = createDecipheriv("aes-256-gcm", this.unsubscribeKey, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(-16));
      payload = unsubscribePayload.parse(JSON.parse(Buffer.concat([decipher.update(buf.subarray(12, -16)), decipher.final()]).toString("utf8")));
    } catch { throw new HubProtocolError("invalid"); }
    const [person, targets] = payload;
    this.core.atomic(db => {
      const p = prefs(db, person);
      const current = targets.filter(([kind, revision]) => p[kind] && p[`${kind}_rev`] === revision);
      if (!current.length) return;
      db.prepare("INSERT OR IGNORE INTO hub_email_prefs(person) VALUES(?)").run(person);
      for (const [kind] of current) {
        db.prepare(UNSUBSCRIBE_SQL[kind]).run(person);
        db.prepare("DELETE FROM hub_email_queue WHERE person=? AND kind=?").run(person, kind);
      }
    });
  }

  private async recipient(person: string): Promise<string | null | undefined> {
    const selected = personFromString(person);
    // Delivery always needs a fresh address, under the mount's physical read limit.
    const result = await this.core.freshPerson(selected, {
      requestId: "email-recipient", current: () => !this.stopped && this.core.live(),
    }, selected);
    if (!result.eligible) {
      if (result.reason === "unavailable") throw new HubProtocolError("unavailable");
      return undefined;
    }
    if (personKeyString(result.person.key) !== person) return undefined;
    const address = result.person.email?.trim();
    return address && mailbox(address) ? address : null;
  }

  /** M-5838: whether device codes can be sent: email is on, with a server and a sender. */
  canSendCodes(): boolean {
    if (this.stopped) return false;
    const row = this.core.atomic(settings), cfg = configured(row);
    return !!row.enabled && !!cfg.host && !!cfg.sender;
  }
  /** M-5838: one device code, outside the notification queue and preferences. Never throws; the caller tells the administrator. */
  async sendCode(to: string, message: { subject: string; text: string; html: string }): Promise<boolean> {
    if (!this.canSendCodes() || !mailbox(to)) return false;
    const row = this.core.atomic(settings);
    try { await this.send(row, configured(row), { to, ...message }); return true; }
    catch { return false; }
  }
  /** M-5856: security notice email (e.g. new browser registered). Outside notification prefs and never blocked by the external code cap. */
  async sendSecurityNotice(to: string, message: { subject: string; text: string; html: string }): Promise<boolean> {
    return this.sendCode(to, message);
  }
  /** M-5856: Hub-wide hourly cap on external verification-code emails (5–1000, default 60). */
  externalCodeCap(): number {
    if (this.stopped) return EXTERNAL_CODE_CAP_DEFAULT;
    try { return configured(this.core.atomic(settings)).externalCodeCapPerHour; }
    catch { return EXTERNAL_CODE_CAP_DEFAULT; }
  }
  /** M-5856: update the Hub-wide hourly external code cap inside hub_email_settings.config (no schema change), atomically with caller's audit hook. */
  setExternalCodeCap(fence: Fence, value: unknown, onWrite?: (tx: HubTx, cap: number) => void): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < EXTERNAL_CODE_CAP_MIN || value > EXTERNAL_CODE_CAP_MAX) {
      throw new HubProtocolError("invalid");
    }
    return this.core.atomic((db, tx) => {
      const row = settings(db), cfg = { ...configured(row), externalCodeCapPerHour: value };
      db.prepare("UPDATE hub_email_settings SET config=? WHERE id=1").run(JSON.stringify(cfg));
      onWrite?.(tx, value);
      return value;
    }, fence);
  }
  /** M-5856: resolved language for a person's security email (Hub language setting, else saved preference, else browser fallback). */
  emailLanguageFor(personKey: string, fallback: Lang): Lang {
    try {
      return this.core.atomic(db => {
        const cfg = configured(settings(db));
        if (cfg.language !== "follow") return cfg.language;
        const row = db.prepare("SELECT lang FROM hub_email_prefs WHERE person=?").get(personKey) as { lang?: Lang } | undefined;
        return row?.lang === "en" || row?.lang === "zh-TW" ? row.lang : fallback;
      });
    } catch { return fallback; }
  }

  async test(person: string, fence: Fence): Promise<{ ok: true } | { ok: false; reason: HubEmailFailure | "no-address" }> {
    const now = this.core.now();
    if (now < this.testAfter) throw new HubProtocolError("backpressure");
    this.testAfter = now + testCooldown;
    const row = this.core.atomic(settings, fence), cfg = configured(row);
    if (!cfg.host || !cfg.sender) throw new HubProtocolError("invalid");
    let to: string | null | undefined;
    try { to = await this.recipient(person); }
    catch {
      this.core.atomic(db => recordEmailActivity(db, this.core.now(), ["test"], "directory"));
      return { ok: false, reason: "directory" };
    }
    if (!to) return { ok: false, reason: "no-address" };
    const lang = cfg.language === "follow" ? this.core.atomic(db => prefs(db, person).lang, fence) : cfg.language;
    if (!sameSettings(row, this.core.atomic(settings, fence))) throw new HubProtocolError("stale");
    try { await this.send(row, cfg, { to, ...renderNotice(this.core.deps.config, lang, [], []) }); }
    catch (error) {
      const reason = emailFailure(error);
      this.core.atomic(db => recordEmailActivity(db, this.core.now(), ["test"], reason));
      return { ok: false, reason };
    }
    this.core.atomic(db => recordEmailActivity(db, this.core.now(), ["test"]));
    return { ok: true };
  }

  private read(person: string, through: number): MailEvent[] {
    return this.core.atomic(db => db.prepare("SELECT * FROM hub_email_unread WHERE person=? AND at<=? ORDER BY at,room_id,message_id LIMIT 100")
      .all(person, through) as MailEvent[]);
  }
  private remove(db: Database.Database, events: readonly MailEvent[]) {
    // A room mention can win over the answer notice for this person. Finish both candidates together.
    const drop = db.prepare("DELETE FROM hub_email_queue WHERE person=? AND kind=? AND room_id=? AND message_id=?");
    for (const e of events) {
      drop.run(e.person, e.kind, e.room_id, e.message_id);
      if (e.grant_id === null && e.kind !== "direct") {
        drop.run(e.person, e.kind === "mention" ? "answer" : "mention", e.room_id, e.message_id);
      }
    }
  }
  private content(person: string, p: PrefRow, language: Lang | "follow", events: readonly MailEvent[], to: string): HubEmailMessage {
    const hub = this.core.deps.config;
    const unsubscribe = new URL("/hub/email/unsubscribe", hub.webOrigin);
    const targets = kinds.filter(kind => events.some(e => e.kind === kind)).map((kind): UnsubscribeTarget => [kind, p[`${kind}_rev`]]);
    const links = targets.map(target => ({ kind: target[0], token: this.token(person, [target]) }));
    // A mail client offers one action for the digest. Its token covers only the kinds present in this message.
    unsubscribe.searchParams.set("list", this.token(person, targets));
    return { to, ...renderNotice(hub, language === "follow" ? p.lang : language, events, links),
      ...(unsubscribe.protocol === "https:" ? { listUnsubscribe: unsubscribe.href } : {}) };
  }

  private async checkDirect(event: MailEvent, person: string): Promise<Fence | null> {
    if (!event.grant_id || !event.exposure_id) return null;
    const asker = personFromString(person);
    const owner = this.core.atomic(db => readExposure(db, event.exposure_id!)?.owner);
    if (!owner || !await this.core.eligibleOrUnavailable(personFromString(owner))) throw new HubProtocolError("revoked");
    const permit = await this.core.exposureGrant(event.exposure_id, event.grant_id, asker, { requestId: randomUUID(), current: () => !this.stopped });
    return { assertCurrent: () => {
      permit.assertCurrent();
      this.core.atomic(db => {
        const grant = readDirectAccess(db, event.grant_id!);
        const source = readExposure(db, event.exposure_id!);
        if (!grant || !source || exposureOf(source).state === "withdrawn" || grant.state !== "active" ||
          this.core.now() >= grant.expires_at || !grantSubjectApplies(grantOf(grant), asker, permit.grant) ||
          !grantOf(grant).permissions.includes("read-own-room")) throw new HubProtocolError("revoked");
      });
    } };
  }

  private async sendPerson(person: string, row: SettingsRow) {
    const now = this.core.now(), through = now - wait;
    const candidates = this.read(person, through);
    if (!candidates.length) return;
    let to: string | null | undefined;
    try { to = await this.recipient(person); } catch { this.failed(person, row, candidates, "directory"); return; }
    if (!to) {
      this.core.atomic(db => {
        if (!sameSettings(row, settings(db))) return;
        const unread = this.read(person, through);
        this.remove(db, unread);
        if (to === null) db.prepare("UPDATE hub_email_settings SET skipped=skipped+? WHERE id=1").run(unread.length);
      });
      return;
    }

    const checks = new Map<string, Fence | null>();
    for (const e of candidates) {
      if (!e.grant_id || checks.has(e.room_id)) continue;
      try { checks.set(e.room_id, await this.checkDirect(e, person)); }
      catch (error) {
        if (error instanceof HubProtocolError && ["revoked", "not-found", "denied"].includes(error.code)) checks.set(e.room_id, null);
        else { this.failed(person, row, candidates, "directory"); return; }
      }
    }
    if (this.stopped) return;
    const cfg = configured(row);
    const batch = this.core.atomic(db => {
      if (!sameSettings(row, settings(db))) return null;
      const p = prefs(db, person);
      const pending = this.read(person, through), allowed: MailEvent[] = [];
      for (const e of pending) {
        if (e.grant_id) {
          if (!checks.has(e.room_id)) continue; // appeared while resolving other rooms
          const check = checks.get(e.room_id);
          if (!check) { this.remove(db, [e]); continue; }
          try { check.assertCurrent(); } catch { continue; }
        }
        allowed.push(e);
      }
      if (!allowed.length) return null;
      // Reserve before SMTP. A crash after relay acceptance cannot cause an immediate duplicate after restart.
      db.prepare(`INSERT INTO hub_email_delivery(person,next_at) VALUES(?,?)
        ON CONFLICT(person) DO UPDATE SET next_at=excluded.next_at`).run(person, this.core.now() + cooldown);
      return { allowed, message: this.content(person, p, cfg.language, allowed, to) };
    });
    if (!batch) return;
    try { await this.send(row, cfg, batch.message); }
    catch (error) { this.failed(person, row, batch.allowed, emailFailure(error)); return; }
    if (!this.stopped) this.core.atomic(db => {
      recordEmailActivity(db, this.core.now(), batch.allowed.map(event => event.kind));
      this.remove(db, batch.allowed);
      db.prepare("UPDATE hub_email_delivery SET failures=0 WHERE person=?").run(person);
    });
  }

  private failed(person: string, row: SettingsRow, events: readonly MailEvent[], reason: HubEmailFailure) {
    if (this.stopped) return;
    this.core.atomic(db => {
      const now = this.core.now();
      recordEmailActivity(db, now, events.map(event => event.kind), reason);
      if (!sameSettings(row, settings(db))) return;
      const { failures } = db.prepare(`INSERT INTO hub_email_delivery(person,next_at,failures) VALUES(?,?,1)
        ON CONFLICT(person) DO UPDATE SET next_at=excluded.next_at,failures=failures+1 RETURNING failures`)
        .get(person, now + cooldown) as { failures: number };
      if (failures >= maxAttempts) {
        this.remove(db, events);
        db.prepare("UPDATE hub_email_settings SET failure=?,failed_at=? WHERE id=1").run(reason, now);
        db.prepare("UPDATE hub_email_delivery SET failures=0 WHERE person=?").run(person);
      }
    });
  }

  async tick() {
    if (this.stopped || this.active || !this.core.live()) return;
    this.active = this.drain();
    try { await this.active; }
    catch { if (!this.stopped) this.core.deps.log?.("warn", "Hub email queue could not be processed"); }
    finally { this.active = undefined; }
  }
  /** Person requests are transactional mail, independent of room unread markers.
   * The state in the WHERE clause makes an in-flight send unable to clear the next decision. */
  private async sendAccess(row: SettingsRow, event: AccessRow) {
    const incoming = event.state === "pending";
    const person = incoming ? event.owner : event.requester;
    const peer = incoming ? event.requester : event.owner;
    const finish = (retry = false) => this.core.atomic(db => {
      const due = retry && event.attempts + 1 < maxAttempts ? this.core.now() + cooldown : null;
      db.prepare("UPDATE hub_access_requests SET mail_due=?,attempts=attempts+1 WHERE id=? AND state=?")
        .run(due,event.id,event.state);
    });
    try {
      const to = await this.recipient(person);
      if (!to || !await this.core.eligibleOrUnavailable(personFromString(peer))) return finish();
      const checks = new Map<string, Fence>();
      const asker = personFromString(event.requester);
      for (const id of JSON.parse(event.grants) as string[]) {
        const grant = this.core.atomic(db => readDirectAccess(db,id));
        if (!grant) continue;
        try {
          checks.set(id,await this.core.exposureGrant(grant.exposure_id,id,asker,{requestId:randomUUID(),current:()=>!this.stopped}));
        } catch (e) {
          if (!(e instanceof HubProtocolError && ["denied","revoked","not-found"].includes(e.code))) throw e;
        }
      }
      if (this.stopped) return;
      const cfg = configured(row);
      const message = this.core.atomic(db => {
        if (!sameSettings(row,settings(db))) throw new HubProtocolError("unavailable");
        const p = prefs(db,person);
        if (!p.enabled || !db.prepare("SELECT 1 FROM hub_access_requests WHERE id=? AND state=? AND mail_due IS NOT NULL")
          .get(event.id,event.state) || (incoming && event.expires <= this.core.now())) return;
        const names: string[] = [];
        for (const [id,permit] of checks) {
          permit.assertCurrent();
          const g = readDirectAccess(db,id), e = g && readExposure(db,g.exposure_id);
          if (g && e && e.owner === peer && exposureOf(e).state === "published" &&
              grantApplies(grantOf(g),exposureOf(e),asker,this.core.now())) names.push(line(e.display_name));
        }
        const profile = accessPerson(db,peer);
        if (!profile || (event.state === "allowed" && !names.length)) return;
        const who = line(profile.name || profile.login);
        const zh = (cfg.language === "follow" ? p.lang : cfg.language) === "zh-TW";
        const subject = zh ? "開通申請" : "Access requests";
        const summary = incoming
          ? zh ? `${who} 申請開通 ${event.days} 天。` : `${who} asked for access for ${event.days} ${event.days === 1 ? "day" : "days"}.`
          : event.state === "declined"
            ? zh ? `${who} 拒絕了你的申請。` : `${who} declined your request.`
            : zh ? `${who} 已開通 ${names.join("、")} 的提問權限。` : `${who} allowed access to ${names.join(", ")}.`;
        const link = new URL("/ui/hub?view=notices&request=" + event.id,this.core.deps.config.webOrigin);
        const text = [summary, ...(incoming ? [mailText(accessNote(this.core,event))] : []), link.href].join("\n\n");
        return { to, subject, text };
      });
      if (message) await this.send(row,cfg,message);
      finish();
    } catch { finish(true); }
  }

  private async drain() {
    const now = this.core.now();
    const { row, people } = this.core.atomic(db => {
      const row = settings(db);
      pruneEmailActivity(db, now);
      if (!row.enabled) return { row, people: [] };
      db.prepare("DELETE FROM hub_email_queue WHERE at<?").run(now - lifetime);
      db.prepare("DELETE FROM hub_email_delivery WHERE next_at<? AND failures=0").run(now - lifetime);
      const people = db.prepare(`SELECT q.person,MIN(q.at) AS oldest FROM hub_email_unread q
        LEFT JOIN hub_email_delivery d ON d.person=q.person
        WHERE q.at<=? AND COALESCE(d.next_at,0)<=? GROUP BY q.person ORDER BY oldest LIMIT 20`).all(now - wait, now) as { person: string }[];
      return { row, people };
    });
    if (row.enabled) {
      const due = this.core.atomic(db => {
        expireAccess(db,now);
        return db.prepare("SELECT * FROM hub_access_requests WHERE mail_due<=? ORDER BY mail_due LIMIT 20").all(now) as AccessRow[];
      });
      for (const event of due) {
        if (this.stopped) break;
        await this.sendAccess(row,event);
      }
    }
    for (const { person } of people) {
      if (this.stopped || !sameSettings(row, this.core.atomic(settings))) break;
      await this.sendPerson(person, row);
    }
  }

  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    // The composition closes the database only after its SMTP worker has stopped.
    await this.active?.catch(() => {});
    this.passwordKey.fill(0);
    this.unsubscribeKey.fill(0);
  }
}
