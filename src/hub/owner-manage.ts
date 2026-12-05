/**
 * M-4183 S-317: the Hub side of `owner-manage-v1` (design docs/design/hub-owner-management-in-fleet.md §2, §5).
 *
 * A Fleet manages its own shared agents as the owner it was paired with. Every call:
 * - G3: acts as `link.owner` (never anything the Fleet sends), whose directory eligibility is checked again; its
 *   `requireAdmin` is the configured administrator (Roles off) or the roles authority (Roles on, through core.management).
 * - G4: reaches only exposures of this Fleet and this owner with `source_kind = 'fleet'` (never a personal agent).
 * - G5: carries the revisions the browser routes check, through the same services.
 * - G6: AD groups stay a Hub admin's: the services' own hubAdminForGroups checks, plus the previous list's group entries.
 * - G10: a write's result is recorded with its effect (the services' `record` callback) and replayed only to the same
 *   Fleet, credential generation and owner, after the checks a fresh call would pass.
 * Pages are bounded in rows and in serialized bytes (OWNER_PAGE_BYTES).
 */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { canonicalArguments, personKeyString, sha256 } from "./identity.js";
import { HubProtocolError, validated } from "./validation.js";
import type { HubActor, HubRequestContext, HubTx, PersonKey } from "./types.js";
import type { HubLinkContext } from "./server.js";
import type { HubCore } from "./http/core.js";
import { exposureOf, groupGrantName, HubGrantNotLonger, readExposure, readGrant, type ExposureRow, type HubCatalogService, type HubOwnerRecord } from "./catalog.js";
import type { HubGrantSearch } from "./grant-search.js";
import type { HubSharingService } from "./sharing.js";
import type { HubPreviousAccess } from "./sharing-previous-access.js";
import type { HubRoomAgentDiscovery } from "./room-agent-discovery.js";
import { roomDiscoverySupported, roomDiscoveryView } from "./room-agent-discovery-model.js";
import { agentIntro } from "./agent-intro.js";
import { hubAdminForGroups } from "./group-admin.js";
import { HubRoomRefusal } from "./rooms/service.js";
import {
  OWNER_ACTIVITY_ROWS, OWNER_GRANTS_PAGE, OWNER_PAGE_BYTES, OWNER_PREVIEW_NAMES, OWNER_REPLAY_MS, OWNER_ROOMS_PAGE, OWNER_VIEW_PAGE,
  isOwnerWrite, ownerRequestSchema, ownerResultSchema,
  type HubOwnerRequest, type HubOwnerResult, type OwnerErrorCode, type OwnerOp, type OwnerValue,
} from "./owner-manage-model.js";

/** G3: the linked owner's directory account no longer passes the Hub's eligibility check. */
export class HubOwnerIneligible extends HubProtocolError { constructor() { super("denied"); } }

export interface HubOwnerManageDeps {
  core: HubCore;
  catalog: HubCatalogService;
  grantSearch: HubGrantSearch;
  sharing: HubSharingService;
  previousAccess: HubPreviousAccess;
  activity(ctx: HubRequestContext, exposureId: string, record?: HubOwnerRecord<null>): Promise<readonly { askerName: string; askedAt: number; stage: string }[]>;
  rooms: {
    roomsForExposurePage(ctx: HubRequestContext, exposure: string, after: { name: string; id: string } | null, limit: number): Promise<{ id: string; name: string; people: number }[]>;
    removeAgent(ctx: HubRequestContext, roomId: string, exposureId: string, fleetId: string, record?: HubOwnerRecord<void>): Promise<void>;
  };
  intros: { save(ctx: HubRequestContext, id: string, revision: number, value: unknown, record?: HubOwnerRecord<{ text: string }>): Promise<unknown> };
  quota: { setVisible(ctx: HubRequestContext, id: string, revision: number, visible: boolean, record?: HubOwnerRecord<{ visible: boolean }>): Promise<void>; visible(id: string, db?: Database.Database): boolean };
  roomDiscovery?: HubRoomAgentDiscovery;
  /** After a sharing change: what the HTTP route does (room agents re-read the publication). */
  sharingChanged?(exposureId: string): void;
}

type Out = { result: HubOwnerResult; after?: () => void };
interface Recorded { generation: number; owner: string; digest: string; exposure_id: string | null; groups: number; result: string }
const ENVELOPE = 8 * 1024;

function encodeCursor(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function decodeCursor<T>(cursor: string | undefined, check: (v: unknown) => v is T): T | null {
  if (cursor === undefined) return null;
  let value: unknown;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); } catch { throw new HubProtocolError("invalid"); }
  if (!check(value)) throw new HubProtocolError("invalid");
  return value;
}
const idCursor = (v: unknown): v is { id: string } => !!v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" && Object.keys(v).length === 1;
const roomCursor = (v: unknown): v is { name: string; id: string } => !!v && typeof v === "object" && Object.keys(v).length === 2
  && typeof (v as { name?: unknown }).name === "string" && typeof (v as { id?: unknown }).id === "string";
/** The rows that fit: at most `limit`, and their JSON within the page's byte budget. `more` when any was left out. */
export function ownerPage<T>(rows: readonly T[], limit: number, budget = OWNER_PAGE_BYTES - ENVELOPE): { rows: T[]; more: boolean } {
  const out: T[] = []; let bytes = 0;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (out.length >= limit || bytes + size > budget) return { rows: out, more: true };
    out.push(row); bytes += size;
  }
  return { rows: out, more: false };
}

export class HubOwnerManage {
  constructor(private readonly d: HubOwnerManageDeps) {}

  async receive(incoming: HubOwnerRequest, link: HubLinkContext): Promise<Out> {
    let after: (() => void) | undefined;
    try {
      const request = validated(ownerRequestSchema, incoming);
      if (!link.current() || !this.d.core.live()) throw new HubProtocolError("stale");
      const ctx = this.context(link), owner = personKeyString(link.owner), generation = this.generation(link);
      await ctx.current();                                                     // G3 before anything is read
      if (!isOwnerWrite(request.op)) return { result: this.ok(request.op, await this.read(request, ctx, link)) };
      const write = request as Extract<HubOwnerRequest, { operationId: string }>;
      const digest = sha256(canonicalArguments({ op: write.op, input: write.input }));
      const replay = await this.replay(write.operationId, digest, generation, owner, ctx, link);
      if (replay) return { result: replay };
      this.prune();
      const value = await this.write(write, ctx, link, { generation, owner, digest }, fn => { after = fn; });
      return { result: this.ok(write.op, value), after };
    } catch (error) {
      return { result: this.refusal(error), after };
    }
  }

  // G3: the request context for the link's owner, never for anything the Fleet sent.
  private context(link: HubLinkContext): HubRequestContext {
    const person = link.owner, key = personKeyString(person), sessionId = `member:${link.fleetId}`;
    const live = () => this.d.core.live() && link.current();
    const current = async (): Promise<HubActor> => {
      if (!live()) throw new HubProtocolError("stale");
      if (!await this.d.core.eligible(person)) throw new HubOwnerIneligible();
      if (!live()) throw new HubProtocolError("stale");
      return { kind: "directory", person, sessionId };
    };
    return { requestId: randomUUID(), isCurrent: live, isIdentityCurrent: (p: PersonKey, s: string) => live() && personKeyString(p) === key && s === sessionId,
      current, requirePerson: async () => { await current(); return person; },
      // Roles off: the configured administrator, as a browser session's legacy check (sessions.ts isAdmin). Roles on:
      // core.management asks the roles authority with this very context instead and never calls this.
      requireAdmin: async () => {
        const actor = await current();
        if (personKeyString(this.d.core.deps.config.administrator) !== key) throw new HubProtocolError("denied");
        return actor;
      } };
  }
  private generation(link: HubLinkContext): number {
    const fleet = this.d.core.deps.store.read().fleets.find(f => f.id === link.fleetId);
    if (!fleet || fleet.status !== "active" || personKeyString(fleet.owner) !== personKeyString(link.owner)) throw new HubProtocolError("stale");
    return fleet.generation;
  }

  // G4: an exposure of this Fleet and this owner, shared from the Fleet (never a personal agent).
  private bound(db: Database.Database, id: string, link: HubLinkContext): ExposureRow {
    const row = readExposure(db, id);
    if (!row || row.owner !== personKeyString(link.owner) || row.fleet_id !== link.fleetId || row.source_kind === "personal") throw new HubProtocolError("not-found");
    return row;
  }
  private boundGrant(db: Database.Database, grantId: string, link: HubLinkContext) {
    const g = readGrant(db, grantId);
    if (!g || g.owner !== personKeyString(link.owner)) throw new HubProtocolError("not-found");
    return { grant: g, exposure: this.bound(db, g.exposure_id, link) };
  }

  /** G10: a recorded result, after the checks a fresh call would pass; null when there is none. */
  private async replay(operationId: string, digest: string, generation: number, owner: string, ctx: HubRequestContext, link: HubLinkContext): Promise<HubOwnerResult | null> {
    const row = this.d.core.atomic(db => db.prepare("SELECT generation,owner,digest,exposure_id,groups,result FROM hub_owner_operations WHERE fleet_id=? AND operation_id=?")
      .get(link.fleetId, operationId) as Recorded | undefined);
    if (!row) return null;
    if (row.generation !== generation || row.owner !== owner) throw new HubProtocolError("stale");
    if (row.digest !== digest) throw new HubProtocolError("conflict");
    if (row.exposure_id) this.d.core.atomic(db => this.bound(db, row.exposure_id!, link));
    if (row.groups) await hubAdminForGroups(this.d.core, ctx);
    if (!link.current()) throw new HubProtocolError("stale");
    return validated(ownerResultSchema, JSON.parse(row.result));
  }
  private prune(): void {
    this.d.core.atomic(db => { db.prepare("DELETE FROM hub_owner_operations WHERE at<?").run(this.d.core.now() - OWNER_REPLAY_MS); });
  }
  /** The `record` callback: the replay row and the audit row, in the transaction of the effect. */
  private recorder<T, O extends OwnerOp>(link: HubLinkContext, op: O, operationId: string, w: { generation: number; owner: string; digest: string },
    ctx: HubRequestContext, exposureId: string, map: (raw: T) => OwnerValue<O>, groups: (raw: T) => boolean = () => false): HubOwnerRecord<T> {
    return (db: Database.Database, tx: HubTx, raw: T) => {
      const result = validated(ownerResultSchema, { ok: true, op, value: map(raw) });
      db.prepare("INSERT INTO hub_owner_operations(fleet_id,operation_id,generation,owner,op,digest,exposure_id,groups,result,at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(link.fleetId, operationId, w.generation, w.owner, op, w.digest, exposureId, groups(raw) ? 1 : 0, JSON.stringify(result), this.d.core.now());
      this.audit(tx, ctx, link, op, exposureId);
    };
  }
  private audit(tx: HubTx, ctx: HubRequestContext, link: HubLinkContext, op: OwnerOp, exposureId: string): void {
    this.d.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person: link.owner }, action: "owner.fleet-request", result: "completed",
      fleetId: link.fleetId, exposureId, ownerAtEvent: link.owner, reasonCode: op });
  }

  private async write(request: Extract<HubOwnerRequest, { operationId: string }>, ctx: HubRequestContext, link: HubLinkContext,
    w: { generation: number; owner: string; digest: string }, defer: (refresh: () => void) => void): Promise<unknown> {
    const id = request.operationId;
    switch (request.op) {
      case "grant": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const g = await this.d.catalog.grant(ctx, { exposureId: input.exposureId, exposureRevision: input.exposureRevision, days: input.days, subject: input.subject,
          ...(input.login !== undefined ? { login: input.login } : {}), ...(input.previewDigest ? { previewDigest: input.previewDigest } : {}) },
          this.recorder(link, "grant", id, w, ctx, input.exposureId, x => ({ grantId: x.id, revision: x.revision, expiresAt: x.expiresAt }), x => x.subject.kind === "group"));
        return { grantId: g.id, revision: g.revision, expiresAt: g.expiresAt };
      }
      case "extend": {
        const input = request.input, { exposure } = this.d.core.atomic(db => this.boundGrant(db, input.grantId, link));
        const g = await this.d.catalog.extendGrant(ctx, input,
          this.recorder(link, "extend", id, w, ctx, exposure.id, x => ({ grantId: x.id, revision: x.revision, expiresAt: x.expiresAt }), x => x.subject.kind === "group"));
        return { grantId: g.id, revision: g.revision, expiresAt: g.expiresAt };
      }
      case "revoke": {
        const input = request.input, { exposure } = this.d.core.atomic(db => this.boundGrant(db, input.grantId, link));
        await this.d.catalog.revokeGrant(ctx, input.grantId, input.revision, this.recorder<void, "revoke">(link, "revoke", id, w, ctx, exposure.id, () => ({})));
        return {};
      }
      case "sharing": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        await this.d.sharing.change(ctx, input.exposureId, { revision: input.revision, sharingEpoch: input.sharingEpoch, paused: input.paused },
          { record: this.recorder<void, "sharing">(link, "sharing", id, w, ctx, input.exposureId, () => ({})), deferRefresh: defer });
        try { this.d.sharingChanged?.(input.exposureId); } catch { /* the room agents re-read on their own sweep */ }
        return {};
      }
      case "previous-use": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const proof = { person: link.owner, assertCurrent: () => { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("stale"); } };
        const groups = this.d.previousAccess.ownerView(proof, input.exposureId).previous?.groupCount ?? 0;
        let admin: (() => void) | null = null;
        if (groups) try { admin = await hubAdminForGroups(this.d.core, ctx); } catch (e) { if (!(e instanceof HubProtocolError && e.code === "denied") || e instanceof HubOwnerIneligible) throw e; }
        return this.d.previousAccess.ownerUse(ctx, proof, input.exposureId, { revision: input.revision, digest: input.digest }, admin,
          this.recorder(link, "previous-use", id, w, ctx, input.exposureId, x => x, () => !!admin && groups > 0));
      }
      case "intro": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        let saved = "";
        await this.d.intros.save(ctx, input.exposureId, input.revision, input.text,
          this.recorder<{ text: string }, "intro">(link, "intro", id, w, ctx, input.exposureId, x => { saved = x.text; return { text: x.text }; }));
        return { text: saved };
      }
      case "quota": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        await this.d.quota.setVisible(ctx, input.exposureId, input.revision, input.visible,
          this.recorder<{ visible: boolean }, "quota">(link, "quota", id, w, ctx, input.exposureId, x => x));
        return { visible: input.visible };
      }
      case "room-discovery": {
        const input = request.input, discovery = this.d.roomDiscovery;
        if (!discovery) throw new HubProtocolError("incompatible");
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const view = await discovery.setting(ctx, input.exposureId, { exposureRevision: input.exposureRevision, ifRevision: input.ifRevision, findable: input.findable },
          this.recorder(link, "room-discovery", id, w, ctx, input.exposureId, x => ({ on: x.findable, available: x.available, revision: x.revision })));
        return { on: view.findable, available: view.available, revision: view.revision };
      }
      case "room-remove": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        await this.d.rooms.removeAgent(ctx, input.roomId, input.exposureId, link.fleetId, this.recorder<void, "room-remove">(link, "room-remove", id, w, ctx, input.exposureId, () => ({})));
        return {};
      }
    }
  }

  private async read(request: HubOwnerRequest, ctx: HubRequestContext, link: HubLinkContext): Promise<unknown> {
    switch (request.op) {
      case "view": {
        const after = decodeCursor(request.input.cursor, idCursor);
        const canGrantGroups = await this.canGrantGroups(ctx);
        return this.d.core.atomic(db => {
          const rows = db.prepare(`SELECT * FROM hub_exposures WHERE fleet_id=? AND owner=? AND state<>'withdrawn' ${fleetOnly(db)}
            ${after ? "AND id>?" : ""} ORDER BY id LIMIT ?`).all(...[link.fleetId, personKeyString(link.owner), ...(after ? [after.id] : []), OWNER_VIEW_PAGE + 1]) as ExposureRow[];
          const page = ownerPage(rows.map(r => this.summary(db, r, link)), OWNER_VIEW_PAGE);
          const name = db.prepare("SELECT display_name FROM hub_people WHERE person=?").get(personKeyString(link.owner)) as { display_name: string } | undefined;
          return { exposures: page.rows, ...(page.more ? { cursor: encodeCursor({ id: page.rows.at(-1)!.id }) } : {}), canGrantGroups, ownerName: name?.display_name ?? "" };
        }, this.fence(ctx));
      }
      case "detail": {
        const id = request.input.exposureId;
        return this.d.core.atomic(db => {
          const row = this.bound(db, id, link), intro = agentIntro(db, id);
          const grants = this.grantPage(db, row, null, OWNER_PAGE_BYTES - ENVELOPE - 16 * 1024);
          return { exposure: this.summary(db, row, link), intro: intro.intro ? { text: intro.intro, by: intro.introBy ?? "default" } : null, ...grants };
        }, this.fence(ctx));
      }
      case "grants": {
        const input = request.input, after = decodeCursor(input.cursor, idCursor);
        return this.d.core.atomic(db => this.grantPage(db, this.bound(db, input.exposureId, link), after), this.fence(ctx));
      }
      case "search": {
        const { exposureId, ...query } = request.input;
        this.d.core.atomic(db => this.bound(db, exposureId, link));
        return this.d.grantSearch.search(ctx, exposureId, query);
      }
      case "grant-preview": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const view = await this.d.catalog.previewGrant(ctx, input) as { digest: string; gained: { id: string; name: string }[]; lost: { id: string; name: string }[] };
        return { digest: view.digest, gainedCount: view.gained.length, lostCount: view.lost.length,
          gained: view.gained.slice(0, OWNER_PREVIEW_NAMES), lost: view.lost.slice(0, OWNER_PREVIEW_NAMES) };
      }
      case "previous-view": {
        const id = request.input.exposureId;
        this.d.core.atomic(db => this.bound(db, id, link));
        return this.d.previousAccess.ownerView({ person: link.owner, assertCurrent: () => { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("stale"); } }, id);
      }
      case "activity": {
        const id = request.input.exposureId;
        this.d.core.atomic(db => this.bound(db, id, link));
        // G8: the read stays audited (exposure.activity-read), with the Fleet named beside it in the same transaction.
        const rows = await this.d.activity(ctx, id, (_db, tx) => this.audit(tx, ctx, link, "activity", id));
        return { activity: rows.slice(0, OWNER_ACTIVITY_ROWS).map(r => ({ askerName: r.askerName, askedAt: r.askedAt, stage: r.stage })) };
      }
      case "rooms": {
        const input = request.input, after = decodeCursor(input.cursor, roomCursor);
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const page = ownerPage(await this.d.rooms.roomsForExposurePage(ctx, input.exposureId, after, OWNER_ROOMS_PAGE + 1), OWNER_ROOMS_PAGE);
        const last = page.rows.at(-1);
        return { rooms: page.rows, ...(page.more && last ? { cursor: encodeCursor({ name: last.name, id: last.id }) } : {}) };
      }
      default: throw new HubProtocolError("invalid");
    }
  }

  private fence(ctx: HubRequestContext) { return { assertCurrent: () => { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("stale"); } }; }
  private async canGrantGroups(ctx: HubRequestContext): Promise<boolean> {
    const directory = this.d.core.deps.directory;
    if (directory.groupPolicy !== "ad-direct-guid" || !directory.resolvePolicyGroup) return false;
    try { await hubAdminForGroups(this.d.core, ctx); return true; }
    catch (e) { if (e instanceof HubProtocolError && e.code === "denied" && !(e instanceof HubOwnerIneligible)) return false; throw e; }
  }
  private summary(db: Database.Database, row: ExposureRow, link: HubLinkContext) {
    const e = exposureOf(row), now = this.d.core.now();
    const counts = db.prepare("SELECT COUNT(*) n, MIN(expires_at) soonest FROM hub_grants WHERE exposure_id=? AND exposure_revision=? AND state='active' AND expires_at>?")
      .get(row.id, row.revision, now) as { n: number; soonest: number | null };
    const fleet = this.d.core.deps.store.read().fleets.find(f => f.id === link.fleetId);
    const kept = !!fleet && !!db.prepare(`SELECT 1 FROM hub_stopped_ask_lists WHERE exposure_id=? AND owner=? AND fleet_id=? AND generation=? AND expires_at>?`)
      .get(row.id, row.owner, link.fleetId, fleet.generation, now);
    const findable = roomDiscoverySupported(db) ? roomDiscoveryView(db, e) : null;
    return { id: row.id, revision: row.revision, displayName: row.display_name, state: e.state, sharingEpoch: row.sharing_epoch ?? 0,
      grantCount: counts.n, earliestExpiry: counts.soonest, quotaVisible: this.d.quota.visible(row.id, db),
      findable: findable ? { on: findable.findable, available: findable.available, revision: findable.revision } : { on: false, available: false, revision: 0 },
      previousList: kept };
  }
  private grantPage(db: Database.Database, row: ExposureRow, after: { id: string } | null, budget?: number) {
    const now = this.d.core.now();
    const grants = db.prepare(`SELECT * FROM hub_grants WHERE exposure_id=? AND exposure_revision=? AND state='active' ${after ? "AND id>?" : ""} ORDER BY id LIMIT ?`)
      .all(...[row.id, row.revision, ...(after ? [after.id] : []), OWNER_GRANTS_PAGE + 1]) as NonNullable<ReturnType<typeof readGrant>>[];
    const mapped = grants.map(g => {
      const subject = g.subject_kind === "team" ? { kind: "team" as const, teamId: g.subject, name: this.d.core.deps.roomTeams?.read?.(db, g.subject)?.name ?? g.subject_label ?? "" }
        : g.subject_kind === "group" ? { kind: "group" as const, group: personFromKey(g.subject), name: groupGrantName(g.subject_label ?? g.subject), ...(g.include_nested === 1 ? { includeNested: true as const } : {}) }
        : (() => { const n = db.prepare("SELECT display_name, login_label FROM hub_people WHERE person=?").get(g.subject) as { display_name: string; login_label: string } | undefined;
          return { kind: "person" as const, person: personFromKey(g.subject), name: n?.display_name ?? "", login: n?.login_label ?? "" }; })();
      return { id: g.id, revision: g.revision, expiresAt: g.expires_at, expired: g.expires_at <= now, approvedAt: g.approved_at, subject };
    });
    const page = ownerPage(mapped, OWNER_GRANTS_PAGE, budget);
    return { grants: page.rows, ...(page.more ? { cursor: encodeCursor({ id: page.rows.at(-1)!.id }) } : {}) };
  }

  private ok(op: OwnerOp, value: unknown): HubOwnerResult {
    return validated(ownerResultSchema, { ok: true, op, value });
  }
  private refusal(error: unknown): HubOwnerResult {
    const code: OwnerErrorCode = error instanceof HubOwnerIneligible ? "owner-ineligible"
      : error instanceof HubGrantNotLonger ? "not-longer"
      : error instanceof HubRoomRefusal ? (error.status === 404 ? "not-found" : error.status === 403 ? "denied" : error.status === 409 ? "conflict" : "unavailable")
      : error instanceof HubProtocolError ? ({ invalid: "invalid", "not-found": "not-found", conflict: "conflict", denied: "denied", stale: "stale", revoked: "stale",
        incompatible: "unsupported", backpressure: "limited", unavailable: "unavailable" } as Record<string, OwnerErrorCode>)[error.code] ?? "unavailable"
      : "unavailable";
    if (!(error instanceof HubProtocolError) && !(error instanceof HubGrantNotLonger) && !(error instanceof HubRoomRefusal)) {
      // An unexpected failure answers `unavailable`; its detail stays on the Hub (no message crosses the link).
      try { this.d.core.deps.log?.("warn", "Hub owner call failed", { error: error instanceof Error ? error.constructor.name : typeof error }); } catch { /* diagnostics only */ }
    }
    return { ok: false, code, retryable: code === "unavailable" || code === "limited" || code === "stale" };
  }
}

/** Personal agents are mounted only with their schema; without it every exposure is a Fleet's (agent-intro-tool.ts). */
function fleetOnly(db: Database.Database): string {
  return (db.prepare("PRAGMA table_info(hub_exposures)").all() as { name: string }[]).some(c => c.name === "source_kind") ? "AND source_kind='fleet'" : "";
}
function personFromKey(key: string): PersonKey {
  const at = key.indexOf("/");
  return { realm: key.slice(0, at), objectId: key.slice(at + 1) };
}
