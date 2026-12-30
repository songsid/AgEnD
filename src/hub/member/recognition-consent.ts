/**
 * M-5947: the Fleet administrator's switch behind account recognition (account-recognition.ts). Off until it is turned on
 * here, for this one pairing: the row is keyed by the digest of the saved pairing (Hub, its issuer key, Fleet, owner and
 * this membership's own credential), so another Hub, account, Fleet or a new membership starts off again. Nothing the Hub
 * sends can turn it on. It counts only while the current link agreed on signed question sources; turning it off needs no link.
 */
import { createHash, createPublicKey, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { personKeyString } from "../identity.js";
import type { HubMemberProfile } from "../profile.js";
import { HUB_QUESTION_SOURCE_CAPABILITY } from "../question-source.js";
import { HubProtocolError } from "../validation.js";
import type { HubAccountRecognition } from "./account-recognition.js";

export interface HubAccountRecognitionView {
  on: boolean;
  /** It can be turned on now. Not: `offline` (nothing to check against) or `hub-older` (this Hub signs no question source). */
  available: boolean; reason?: "offline" | "hub-older";
  /** Names the pairing on screen: turning it on for one that has changed since is refused. */
  binding: string; hub: { name: string; webOrigin: string };
  /** `account` is what a question is compared with; `accountName` only helps to recognize it. Either name may be empty. */
  account: string; accountName: string;
}
export interface HubAccountRecognitionConsentOptions {
  db: Database.Database; profile: HubMemberProfile; profileDigest: string;
  /** The saved pairing is still this one, and this member side still runs. */
  current(): boolean;
  link(): { current(): boolean; readonly features?: ReadonlySet<string> } | null;
  hubName(): string | null; accountName(): string | null; now(): number;
}
/** The Hub writes both names, and the question to turn this on shows them: one line each, so neither can look like more of the question. */
const oneLine = (name: string | null) => (name ?? "").replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/gu, " ").trim();
interface Row { hub: string; issuer: string; fleet: string; account: string; revision: string }

export class HubAccountRecognitionConsent {
  private closed = false;
  private readonly binding: string;
  constructor(private readonly options: HubAccountRecognitionConsentOptions) {
    this.binding = createHash("sha256").update(JSON.stringify(["agend-hub-account-recognition-v1", options.profileDigest])).digest("hex");
    // Beside the versioned tables, as the question sources are: an older build ignores it and still opens this database.
    options.db.exec("CREATE TABLE IF NOT EXISTS hub_member_account_recognition(binding TEXT PRIMARY KEY, hub TEXT NOT NULL, issuer TEXT NOT NULL, fleet TEXT NOT NULL, account TEXT NOT NULL, revision TEXT NOT NULL, enabled_at INTEGER NOT NULL)");
    options.db.prepare("DELETE FROM hub_member_account_recognition WHERE binding<>?").run(this.binding);
  }
  private current(): boolean { try { return !this.closed && this.options.current(); } catch { return false; } }
  /** Null: not connected now. */
  private agreed(): boolean | null { const l = this.options.link(); return l?.current() ? l.features?.has(HUB_QUESTION_SOURCE_CAPABILITY) === true : null; }
  private wanted(): Omit<Row, "revision"> {
    const p = this.options.profile;
    return { hub: p.hub.hubId, issuer: p.issuerKeyId, fleet: p.fleetId, account: personKeyString(p.owner) };
  }
  /** The saved choice, only while it still names every part of the pairing it was made for. */
  private saved(): Row | null {
    const row = this.options.db.prepare("SELECT hub,issuer,fleet,account,revision FROM hub_member_account_recognition WHERE binding=?").get(this.binding) as Row | undefined, want = this.wanted();
    return row && row.hub === want.hub && row.issuer === want.issuer && row.fleet === want.fleet && row.account === want.account ? row : null;
  }
  view(): HubAccountRecognitionView {
    const agreed = this.agreed(), available = agreed === true && this.current(), p = this.options.profile;
    return { on: this.saved() !== null, available, ...(available ? {} : { reason: agreed === false ? "hub-older" as const : "offline" as const }),
      binding: this.binding, hub: { name: oneLine(this.options.hubName()), webOrigin: p.hub.webOrigin }, account: personKeyString(p.owner), accountName: oneLine(this.options.accountName()) };
  }
  /** `binding`: the pairing the administrator was shown. On again after off is a new choice, with a new revision. */
  set(on: boolean, binding?: string): HubAccountRecognitionView {
    if (!on) { this.clear(); return this.view(); }
    if (binding !== this.binding) throw new HubProtocolError("conflict");
    if (!this.current() || this.agreed() !== true) throw new HubProtocolError("unavailable");
    if (!this.saved()) {
      const w = this.wanted();
      this.options.db.prepare("INSERT OR REPLACE INTO hub_member_account_recognition VALUES(?,?,?,?,?,?,?)").run(this.binding, w.hub, w.issuer, w.fleet, w.account, randomUUID(), this.options.now());
    }
    return this.view();
  }
  /** Off, or the Hub ended or refused this membership: the choice is gone, not paused. */
  clear(): void { this.options.db.prepare("DELETE FROM hub_member_account_recognition").run(); }
  /** What a question is checked against now; null while off, offline, on a Hub without signed sources, or for a pairing that changed. */
  recognition(): HubAccountRecognition | null {
    if (this.agreed() !== true || !this.current()) return null;
    const row = this.saved(), p = this.options.profile;
    return row && { revision: row.revision, hubId: p.hub.hubId, issuerKeyId: p.issuerKeyId, issuerPublicKey: createPublicKey(p.hub.issuerPublicKey), fleetId: p.fleetId, account: p.owner };
  }
  close(): void { this.closed = true; }
}
