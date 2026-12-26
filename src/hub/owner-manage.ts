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
import type { HubLinkContext, HubOwnerOutcome } from "./server.js";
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
import { HubTestRefusal, type HubTestQuestions } from "./test-questions.js";
import { HUB_TEST_QUESTION_CAPABILITY, type HubTestView } from "./test-question-model.js";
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
  tests?: HubTestQuestions;
  /** After a sharing change: what the HTTP route does (room agents re-read the publication). */
  sharingChanged?(exposureId: string): void;
}

type Out = HubOwnerOutcome;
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

  /** Calls with the same Fleet and operation id run one after another, so a retry racing its original gets its answer. */
  private readonly running = new Map<string, Promise<unknown>>();

  async receive(incoming: HubOwnerRequest, link: HubLinkContext): Promise<Out> {
    let after: (() => void) | undefined, acknowledgeAt: number | undefined;
    try {
      const request = validated(ownerRequestSchema, incoming);
      if (!link.current() || !this.d.core.live()) throw new HubProtocolError("stale");
      const ctx = this.context(link), owner = personKeyString(link.owner), generation = this.generation(link);
      await ctx.current();                                                     // G3 before anything is read
      if (!isOwnerWrite(request.op)) {
        const value = await this.read(request, ctx, link);
        this.assertOwner(link);                                                // G3 again before anything is disclosed
        return { result: this.ok(request.op, value) };
      }
      const write = request as Extract<HubOwnerRequest, { operationId: string }>;
      const key = `${link.fleetId}\u0000${write.operationId}`, earlier = this.running.get(key);
      const run = (async () => {
        await earlier?.catch(() => {});
        const digest = sha256(canonicalArguments({ op: write.op, input: write.input }));
        this.prune();                                                          // G10: past 24 hours an id answers nothing
        const replay = await this.replay(write.operationId, digest, generation, owner, ctx, link);
        if (replay) return replay;
        const value = await this.write(write, ctx, link, { generation, owner, digest }, fn => { after = fn; }, v => { acknowledgeAt = v; });
        return this.ok(write.op, value);
      })();
      this.running.set(key, run);
      try { return { result: await run, after, ...(acknowledgeAt !== undefined ? { acknowledgeAt } : {}) }; }
      finally { if (this.running.get(key) === run) this.running.delete(key); }
    } catch (error) {
      return { result: this.refusal(error, link), after, ...(acknowledgeAt !== undefined ? { acknowledgeAt } : {}) };
    }
  }

  // G3: the request context for the link's owner, never for anything the Fleet sent.
  private context(link: HubLinkContext, linkCurrent: () => boolean = () => link.current()): HubRequestContext {
    const person = link.owner, key = personKeyString(person), sessionId = `member:${link.fleetId}`;
    // The link, and the owner's account as the Hub holds it now: once a directory answer marks it disabled, every fence
    // of this call fails (current() reads the directory itself when the kept answer is old or unknown).
    const linkLive = () => this.d.core.live() && linkCurrent();
    const live = () => linkLive() && this.ownerStatus(link.owner) !== "disabled";
    const current = async (): Promise<HubActor> => {
      if (!linkLive()) throw new HubProtocolError("stale");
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
  private ownerStatus(person: PersonKey): string | undefined {
    return this.d.core.atomic(db => (db.prepare("SELECT status FROM hub_people WHERE person=?").get(personKeyString(person)) as { status: string } | undefined)?.status);
  }
  /** G3 at disclosure: a disabled owner is refused as such, a stale link as stale. */
  private assertOwner(link: HubLinkContext): void {
    if (this.ownerStatus(link.owner) === "disabled") throw new HubOwnerIneligible();
    if (!this.d.core.live() || !link.current()) throw new HubProtocolError("stale");
  }
  /** G6: the directory profile group grants need (M-4147): GUID-bound AD groups the Hub can resolve. */
  private groupCapable(): boolean {
    const directory = this.d.core.deps.directory;
    return directory.groupPolicy === "ad-direct-guid" && !!directory.resolvePolicyGroup;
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
    const read = () => this.d.core.atomic(db => db.prepare("SELECT generation,owner,digest,exposure_id,groups,result FROM hub_owner_operations WHERE fleet_id=? AND operation_id=? AND at>=?")
      .get(link.fleetId, operationId, this.d.core.now() - OWNER_REPLAY_MS) as Recorded | undefined);
    const row = read();
    if (!row) return null;
    if (row.generation !== generation || row.owner !== owner) throw new HubProtocolError("stale");
    if (row.digest !== digest) throw new HubProtocolError("conflict");
    // A group write's answer only to a Hub admin, on the group profile, now: the permit is held to the disclosure below.
    let admin: (() => void) | null = null;
    if (row.groups) { if (!this.groupCapable()) throw new HubProtocolError("incompatible"); admin = await hubAdminForGroups(this.d.core, ctx); }
    // After that await: the same row, still this Fleet's exposure, the profile, the permit, the owner and the link.
    this.d.core.atomic(db => {
      if (JSON.stringify(read()) !== JSON.stringify(row)) throw new HubProtocolError("stale");
      if (row.exposure_id) this.bound(db, row.exposure_id, link);
    });
    if (row.groups && !this.groupCapable()) throw new HubProtocolError("incompatible");
    admin?.();
    this.assertOwner(link);
    return validated(ownerResultSchema, JSON.parse(row.result));
  }
  private prune(): void {
    this.d.core.atomic(db => { db.prepare("DELETE FROM hub_owner_operations WHERE at<?").run(this.d.core.now() - OWNER_REPLAY_MS); });
  }
  /** The `record` callback: the replay row and the audit row, in the transaction of the effect. */
  private recorder<T, O extends OwnerOp>(link: HubLinkContext, op: O, operationId: string, w: { generation: number; owner: string; digest: string },
    ctx: HubRequestContext, exposureId: string, map: (raw: T) => OwnerValue<O>, groups: (raw: T) => boolean = () => false): HubOwnerRecord<T> {
    return (db: Database.Database, tx: HubTx, raw: T) => {
      // G3 at the effect, whatever the service's own permit: the owner and the link (this call's context) are still current.
      if (ctx.isCurrent?.() !== true) throw new HubProtocolError("stale");
      // G6 at the effect: a write that grants or keeps a whole AD group needs the group profile as it is now.
      if (groups(raw) && !this.groupCapable()) throw new HubProtocolError("incompatible");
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
    w: { generation: number; owner: string; digest: string }, defer: (refresh: () => void) => void, acknowledge: (version: number) => void): Promise<unknown> {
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
        const input = request.input, { grant, exposure } = this.d.core.atomic(db => this.boundGrant(db, input.grantId, link));
        if (grant.subject_kind === "group" && !this.groupCapable()) throw new HubProtocolError("incompatible");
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
        // Pause and Resume advance the transport authorization version in their own transaction, which makes this link
        // stale by design. Their fence and acknowledgment accept exactly the admitted version, or the one version this
        // very transaction committed (admitted + 1) on this same connection; every other frame stays fenced.
        const base = link.authorizationVersion, at = link.currentAt;
        let advanced: number | undefined;
        const transition = base === undefined || !at ? ctx : this.context(link, () => {
          const now = this.d.core.deps.store.read().revocationVersion;
          return now === base ? at(base) : advanced !== undefined && advanced === base + 1 && now === advanced && at(advanced);
        });
        await this.d.sharing.change(transition, input.exposureId, { revision: input.revision, sharingEpoch: input.sharingEpoch, paused: input.paused },
          { record: this.recorder<void, "sharing">(link, "sharing", id, w, transition, input.exposureId, () => ({})), deferRefresh: defer,
            authorizationAdvanced: version => { advanced = version; } });
        if (advanced !== undefined) acknowledge(advanced);
        try { this.d.sharingChanged?.(input.exposureId); } catch { /* the room agents re-read on their own sweep */ }
        return {};
      }
      case "previous-use": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const proof = { person: link.owner, assertCurrent: () => { if (ctx.isCurrent?.() !== true) throw new HubProtocolError("stale"); } };
        const groups = this.d.previousAccess.ownerView(proof, input.exposureId).previous?.groupCount ?? 0;
        let admin: (() => void) | null = null;
        // G6: without the group profile, or for an owner who is no Hub admin, the list's groups are skipped (not refused).
        if (groups && this.groupCapable()) try { admin = await hubAdminForGroups(this.d.core, ctx); }
        catch (e) { if (!(e instanceof HubProtocolError && e.code === "denied")) throw e; this.assertOwner(link); }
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
      case "test": {
        const input = request.input, tests = this.d.tests;
        if (!tests || !link.features.has(HUB_TEST_QUESTION_CAPABILITY)) throw new HubProtocolError("incompatible");
        const record = this.recorder<HubTestView, "test">(link, "test", id, w, ctx, input.exposureId, view => ({ test: view }));
        const row = this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        if (input.after) {
          tests.policyReady(link, row.id);
          return this.d.core.atomic((db, tx) => { const view = tests.view(db, this.bound(db, row.id, link)) ?? { state: "none" as const }; record(db, tx, view); return { test: view }; });
        }
        try { return { test: await tests.start(ctx, row.id, record) }; }
        catch (error) { if (!(error instanceof HubTestRefusal)) throw error; throw new HubProtocolError(error.code === "running" ? "conflict" : "backpressure"); }
      }
    }
  }

  private async read(request: HubOwnerRequest, ctx: HubRequestContext, link: HubLinkContext): Promise<unknown> {
    switch (request.op) {
      case "view": {
        const after = decodeCursor(request.input.cursor, idCursor);
        const canGrantGroups = await this.canGrantGroups(ctx, link);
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
        const found = await this.d.grantSearch.search(ctx, exposureId, query) as Record<string, unknown>;
        // A pasted list answers in entry order within the page's byte bound; `remaining` counts the entries left at its
        // end, which the Fleet sends again on their own (one entry's answer always fits).
        if (Array.isArray(found.resolved)) {
          const page = ownerPage(found.resolved as unknown[], found.resolved.length);
          return page.more ? { ...found, resolved: page.rows, remaining: found.resolved.length - page.rows.length } : found;
        }
        return found;
      }
      case "grant-preview": {
        const input = request.input;
        this.d.core.atomic(db => this.bound(db, input.exposureId, link));
        const view = await this.d.catalog.previewGrant(ctx, input) as { digest: string; gained: { id: string; name: string }[]; lost: { id: string; name: string }[] };
        if (!this.groupCapable()) throw new HubProtocolError("incompatible");
        const half = Math.floor((OWNER_PAGE_BYTES - ENVELOPE) / 2);
        return { digest: view.digest, gainedCount: view.gained.length, lostCount: view.lost.length,
          gained: ownerPage(view.gained, OWNER_PREVIEW_NAMES, half).rows, lost: ownerPage(view.lost, OWNER_PREVIEW_NAMES, half).rows };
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
  private async canGrantGroups(ctx: HubRequestContext, link: HubLinkContext): Promise<boolean> {
    if (!this.groupCapable()) return false;
    try { await hubAdminForGroups(this.d.core, ctx); return true; }
    // hubAdminForGroups reports any denial as a plain one: a disabled owner is told so, never shown a "no groups" hint.
    catch (e) { if (!(e instanceof HubProtocolError && e.code === "denied")) throw e; this.assertOwner(link); return false; }
  }
  private summary(db: Database.Database, row: ExposureRow, link: HubLinkContext) {
    const e = exposureOf(row), now = this.d.core.now();
    const counts = db.prepare("SELECT COUNT(*) n, MIN(expires_at) soonest FROM hub_grants WHERE exposure_id=? AND exposure_revision=? AND state='active' AND expires_at>?")
      .get(row.id, row.revision, now) as { n: number; soonest: number | null };
    const fleet = this.d.core.deps.store.read().fleets.find(f => f.id === link.fleetId);
    const kept = !!fleet && !!db.prepare(`SELECT 1 FROM hub_stopped_ask_lists WHERE exposure_id=? AND owner=? AND fleet_id=? AND generation=? AND expires_at>?`)
      .get(row.id, row.owner, link.fleetId, fleet.generation, now);
    const tests = link.features.has(HUB_TEST_QUESTION_CAPABILITY) ? this.d.tests : undefined, test = tests?.view(db, row);
    const findable = roomDiscoverySupported(db) ? roomDiscoveryView(db, e) : null;
    return { id: row.id, revision: row.revision, displayName: row.display_name, state: e.state, sharingEpoch: row.sharing_epoch ?? 0,
      grantCount: counts.n, earliestExpiry: counts.soonest, quotaVisible: this.d.quota.visible(row.id, db),
      findable: findable ? { on: findable.findable, available: findable.available, revision: findable.revision } : { on: false, available: false, revision: 0 },
      previousList: kept, ...(test ? { test } : {}), ...(tests?.waitsForPolicy(db, row.id) ? { testAfterPolicy: true as const } : {}) };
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
  private refusal(error: unknown, link: HubLinkContext): HubOwnerResult {
    // G3: an authority loss (a denial, a stale fence) while the Hub now holds the owner as disabled is that refusal.
    let disabled = false;
    if (error instanceof HubProtocolError && ["denied", "stale", "revoked"].includes(error.code)) { try { disabled = this.ownerStatus(link.owner) === "disabled"; } catch { /* closing */ } }
    const code: OwnerErrorCode = error instanceof HubOwnerIneligible || disabled ? "owner-ineligible"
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
