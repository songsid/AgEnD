/** Room creator policy and metadata-only administration; no role-model activation. */
import { systemLines } from "./system-text.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { z } from "zod";
import { personKeyString } from "../identity.js";
import { personFromString, type HubCore, type HubOperationPermit } from "../http/core.js";
import type { HubRequestContext } from "../types.js";
import { HubProtocolError, validated } from "../validation.js";
import type { HubRoomCreationPermit } from "../roles/authority.js";
import type { RoomEvent } from "./types.js";
import { previewWaitingCleanup, runWaitingCleanup } from "./delivery-state.js";

type DB = Database.Database;
const personId = z.string().max(128).regex(/^[a-z][a-z0-9_-]{0,63}\/[a-f0-9-]{36}$/);
const namedCreators = z.strictObject({ people: z.array(personId).max(200), teams: z.array(z.string().uuid()).max(100) });
const policy = z.union([namedCreators, z.strictObject({ everyone: z.boolean() })]);
const everyoneEnabled = (db: DB) => !!db.prepare("SELECT 1 FROM hub_room_creation_everyone WHERE enabled=1").get();
/** S-300: the named-creator rule, with the sources it matched (the first administrator, the person's own row, their teams).
 * canCreateRoom is this rule's yes/no, so an administrator's per-person view cannot drift from the decision. */
export function roomCreatorSources(core: HubCore, db: DB, person: string): ({ kind: "administrator" } | { kind: "person" } | { kind: "team"; teamId: string })[] {
  const out: ({ kind: "administrator" } | { kind: "person" } | { kind: "team"; teamId: string })[] = [];
  if (person === personKeyString(core.deps.config.administrator)) out.push({ kind: "administrator" });
  if (db.prepare("SELECT 1 FROM hub_room_creators WHERE kind='person' AND subject=?").get(person)) out.push({ kind: "person" });
  for (const row of db.prepare("SELECT subject FROM hub_room_creators WHERE kind='team' ORDER BY subject").all() as { subject: string }[])
    if (core.deps.roomTeams?.isMember(db, row.subject, person)?.member === true) out.push({ kind: "team", teamId: row.subject });
  return out;
}
export function canCreateRoom(core: HubCore, db: DB, person: string): boolean {
  return roomCreatorSources(core, db, person).length > 0;
}
/** The switch opens a second path for signed-in people with a current chat-use permit. */
export async function everyoneRoomCreation(core: HubCore, ctx: HubRequestContext, person: string,
  listProof?: { person: string; permit: HubOperationPermit }) {
  if (ctx.application || !core.atomic(everyoneEnabled)) return undefined;
  const groups = core.deps.groups;
  const permit = listProof?.person === person ? listProof.permit : await core.groupAsker(personFromString(person), core.groupContext(ctx));
  return (db: DB) => {
    if (!everyoneEnabled(db)) return false;
    if (core.deps.groups !== groups) throw new HubProtocolError("unavailable");
    permit.assertCurrent();
    return true;
  };
}
/** Prepare once per operation; the legacy SQL branch is re-read at every checkpoint.
 * Room managers may keep using their existing member picker after a creator grant is removed. */
export async function prepareRoomCreation(core: HubCore, ctx: HubRequestContext, person: string,
  alternative: (db: DB) => boolean = () => false) {
  const legacy = (db: DB) => canCreateRoom(core, db, person) || alternative(db);
  let role: HubRoomCreationPermit | undefined;
  const provider = core.deps.roomCreation;
  let everyone: Awaited<ReturnType<typeof everyoneRoomCreation>>;
  let failure: unknown;
  const alreadyAllowed = core.atomic(legacy);
  if (!alreadyAllowed) {
    try { everyone = await everyoneRoomCreation(core, ctx, person); }
    catch (error) { failure = error; }
  }
  if (!alreadyAllowed && !everyone && provider) {
    try { role = await provider.requireRoomCreation(ctx); }
    catch (error) {
      // An optional role service cannot narrow an independently current legacy grant.
      if (!core.atomic(legacy) && !(error instanceof HubProtocolError && error.code === "denied")) throw error;
    }
  }
  const allows = (db: DB) => {
    if (legacy(db)) return true;
    if (everyone?.(db)) return true;
    if (!role) {
      if (failure) throw failure;
      return false;
    }
    if (provider !== core.deps.roomCreation) throw new HubProtocolError("unavailable");
    role.assertCurrent(); return true;
  };
  return { allows, assertCurrent() {
    if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked");
    core.atomic(db => { if (!allows(db)) throw new HubProtocolError("denied"); });
  } };
}
export class HubRoomAdmin {
  constructor(private readonly core: HubCore, private readonly publish: (event: RoomEvent) => void, private readonly archived: (id: string) => void,
    private readonly emitUpdatedPosts: (roomId: string, postIds: string[]) => void = () => {}) {}
  private readPolicy(db: DB) {
    const rows = db.prepare("SELECT kind,subject FROM hub_room_creators ORDER BY kind,subject").all() as { kind: "person" | "team"; subject: string }[];
    return { people: rows.filter(r => r.kind === "person").map(r => r.subject), teams: rows.filter(r => r.kind === "team").map(r => r.subject) };
  }
  async creators(ctx: HubRequestContext, input?: unknown) {
    const permit = await this.core.management(ctx, "hub.admin");
    if (input === undefined) return this.core.atomic(db => {
      const selected = this.readPolicy(db);
      return {
        everyone: everyoneEnabled(db),
        people: selected.people.map(id => ({ id, name: (db.prepare("SELECT display_name FROM hub_people WHERE person=? UNION ALL SELECT display_name FROM hub_room_people WHERE person=? LIMIT 1").get(id, id) as { display_name: string } | undefined)?.display_name ?? id })),
        teams: selected.teams.map(id => { const team = this.core.deps.roomTeams?.read(db, id); return { id, name: team?.name ?? id, people: team?.members.length ?? 0 }; }),
      };
    }, { assertCurrent: () => permit.assertCurrent() });
    const body = validated(policy, input);
    if ("people" in body) for (const person of body.people) if (!await this.core.eligible(personFromString(person))) throw new HubProtocolError("invalid");
    return this.core.atomic((db, tx) => {
      if ("everyone" in body) {
        if (body.everyone) db.prepare("INSERT OR IGNORE INTO hub_room_creation_everyone(enabled) VALUES(1)").run();
        else db.prepare("DELETE FROM hub_room_creation_everyone").run();
      } else {
        for (const team of body.teams) if (!this.core.deps.roomTeams?.read(db, team)) throw new HubProtocolError("invalid");
        db.prepare("DELETE FROM hub_room_creators").run();
        for (const person of new Set(body.people)) db.prepare("INSERT INTO hub_room_creators(kind,subject) VALUES('person',?)").run(person);
        for (const team of new Set(body.teams)) db.prepare("INSERT INTO hub_room_creators(kind,subject) VALUES('team',?)").run(team);
      }
      this.core.audit(tx, { requestId: ctx.requestId, actor: permit.actor.kind === "directory" ? { kind: "person", person: permit.actor.person } : { kind: "local-host" }, action: "room.creators", result: "completed" });
      return "everyone" in body ? { everyone: everyoneEnabled(db) } : this.readPolicy(db);
    }, { assertCurrent: () => permit.assertCurrent() });
  }
  async list(ctx: HubRequestContext) {
    const permit = await this.core.management(ctx, "hub.admin");
    return this.core.atomic(db => ({ rooms: (db.prepare(`SELECT r.id,r.name,r.created_at,r.archived,
      (SELECT COUNT(*) FROM hub_room_members m WHERE m.room_id=r.id AND m.kind='person') people,
      (SELECT COUNT(*) FROM hub_room_members m WHERE m.room_id=r.id AND m.kind='agent') agents,
      COALESCE((SELECT MAX(p.created_at) FROM hub_room_posts p WHERE p.room_id=r.id),r.created_at) lastAt
      FROM hub_group_rooms r WHERE r.assistant_for IS NULL ORDER BY lastAt DESC,r.id`).all() as { id: string; name: string; archived: number; people: number; agents: number; lastAt: number }[]).map(r => ({
        id: r.id, name: r.name, people: r.people, agents: r.agents, managers: (db.prepare(`SELECT COALESCE(p.display_name,rp.display_name,m.subject) name FROM hub_room_members m
          LEFT JOIN hub_people p ON p.person=m.subject LEFT JOIN hub_room_people rp ON rp.person=m.subject
          WHERE m.room_id=? AND m.kind='person' AND m.role='manager' ORDER BY name,m.id`).all(r.id) as { name: string }[]).map(x => x.name),
        lastAt: r.lastAt, archived: r.archived === 1,
      })) }), { assertCurrent: () => permit.assertCurrent() });
  }
  async join(ctx: HubRequestContext, id: string) {
    const permit = await this.core.management(ctx, "hub.admin"), person = await ctx.requirePerson(), me = personKeyString(person);
    this.core.atomic((db, tx) => {
      const room = db.prepare("SELECT history_for_new FROM hub_group_rooms WHERE id=? AND assistant_for IS NULL").get(id) as { history_for_new: string } | undefined;
      if (!room) throw new HubProtocolError("not-found");
      const old = db.prepare("SELECT id,role FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(id, me) as { id: string; role: string } | undefined;
      if (old?.role === "manager") return;
      const sequence = (db.prepare("SELECT COALESCE(MAX(sequence),0)+1 n FROM hub_room_posts WHERE room_id=?").get(id) as { n: number }).n;
      if (old) db.prepare("UPDATE hub_room_members SET role='manager' WHERE id=?").run(old.id);
      else db.prepare("INSERT INTO hub_room_members(id,room_id,kind,subject,role,joined_sequence) VALUES(?,?,'person',?,'manager',?)").run(randomUUID(), id, me, room.history_for_new === "all" ? 0 : sequence);
      const name = (db.prepare("SELECT display_name FROM hub_people WHERE person=?").get(me) as { display_name: string } | undefined)?.display_name ?? me;
      db.prepare(`INSERT INTO hub_room_posts(id,room_id,sequence,author_kind,author_id,author_subject,author_name,content_ref,digest,mentions,created_at)
        VALUES(?,?,?,'system','admin-joined',?,?,?,'','[]',?)`).run(randomUUID(), id, sequence, me, name,
          this.core.deps.content.put(tx, { question: systemLines.adminJoined(name) }), this.core.now());
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person }, action: "room.admin-joined", result: "completed", roomId: id });
    }, { assertCurrent: () => { permit.assertCurrent(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } });
    this.publish({ type: "room.changed", roomId: id, data: { roomId: id } }); this.publish({ type: "member.changed", roomId: id, data: { roomId: id } }); return { ok: true };
  }
  async archive(ctx: HubRequestContext, id: string, input: unknown) {
    const permit = await this.core.management(ctx, "hub.admin"), body = validated(z.strictObject({ archived: z.boolean() }), input);
    this.core.atomic((db, tx) => {
      if (!db.prepare("SELECT 1 FROM hub_group_rooms WHERE id=? AND assistant_for IS NULL").get(id)) throw new HubProtocolError("not-found");
      db.prepare("UPDATE hub_group_rooms SET archived=? WHERE id=?").run(Number(body.archived), id);
      this.core.audit(tx, { requestId: ctx.requestId, actor: permit.actor.kind === "directory" ? { kind: "person", person: permit.actor.person } : { kind: "local-host" }, action: "room.admin-archived", result: "completed", roomId: id });
    }, { assertCurrent: () => permit.assertCurrent() });
    if (body.archived) this.archived(id);
    this.publish({ type: "room.changed", roomId: id, data: { roomId: id } }); return { ok: true };
  }
  /** M-5858: metadata-only preview of pre-#6099 waiting questions eligible for the one-time "answered together" clean-up. */
  async waitingCleanup(ctx: HubRequestContext) {
    if (ctx.application) throw new HubProtocolError("denied");
    const permit = await this.core.management(ctx, "hub.admin");
    await ctx.requirePerson();
    return this.core.atomic(db => previewWaitingCleanup(db), {
      assertCurrent: () => { permit.assertCurrent(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); },
    });
  }
  /** M-5858: execute the one-time clean-up (done once; atomic singleton record; metadata-only admin action). */
  async runWaitingCleanup(ctx: HubRequestContext) {
    if (ctx.application) throw new HubProtocolError("denied");
    const permit = await this.core.management(ctx, "hub.admin"), person = await ctx.requirePerson(), me = personKeyString(person);
    const outcome = this.core.atomic((db, tx) => {
      const done = runWaitingCleanup(db, this.core.now(), me);
      if (done.alreadyDone) return done;
      this.core.audit(tx, { requestId: ctx.requestId, actor: { kind: "person", person }, action: "room.waiting-cleanup",
        result: "completed", reasonCode: "answered-together" });
      return done;
    }, { assertCurrent: () => { permit.assertCurrent(); if (ctx.isCurrent?.() !== true) throw new HubProtocolError("revoked"); } });
    if (outcome.alreadyDone) return { ok: false as const, alreadyDone: true as const };
    for (const { roomId, postIds } of outcome.changedPosts) {
      this.emitUpdatedPosts(roomId, postIds);
      this.publish({ type: "room.changed", roomId, data: { roomId } });
    }
    return { ok: true as const, closedCount: outcome.closedCount, roomCount: outcome.roomCount, completedAt: outcome.completedAt };
  }
}
