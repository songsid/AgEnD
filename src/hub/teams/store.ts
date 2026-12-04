/** Selected Hub rosters. Reading them never expands an AD department or grants an action. */
import type Database from "better-sqlite3";
import type { HubHttpMigration } from "../http/schema.js";
import type { HubRequestContext, PersonId } from "../types.js";
import { HubProtocolError } from "../validation.js";
import type { HubTeamReader, HubTeamSnapshot } from "./types.js";

export const HUB_TEAMS_MIGRATION: HubHttpMigration = Object.freeze({ component: "s5-teams", version: 1,
  up(db: Database.Database) { db.exec(`
CREATE TABLE hub_teams (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0), name TEXT NOT NULL,
  department_realm TEXT NOT NULL, department_guid TEXT NOT NULL, department_name TEXT NOT NULL,
  lead TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1))
);
CREATE TABLE hub_team_members (
  team_id TEXT NOT NULL REFERENCES hub_teams(id), person TEXT NOT NULL,
  display_name TEXT NOT NULL, login_label TEXT NOT NULL, department TEXT NOT NULL,
  PRIMARY KEY(team_id,person)
);
CREATE INDEX hub_team_member_person ON hub_team_members(person,team_id);
`); } });

/** V1 rows keep their first-lead column for older readers; v2 owns the full lead set. */
export const HUB_TEAM_MANAGEMENT_MIGRATION: HubHttpMigration = Object.freeze({ component: "s5-team-management", version: 1,
  up(db: Database.Database) { db.exec(`
CREATE TABLE hub_team_leads (team_id TEXT NOT NULL REFERENCES hub_teams(id), person TEXT NOT NULL, position INTEGER NOT NULL,
 PRIMARY KEY(team_id,person), UNIQUE(team_id,position));
INSERT INTO hub_team_leads SELECT id,lead,0 FROM hub_teams;
CREATE TABLE hub_team_creation_policy (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, creators TEXT NOT NULL);
INSERT INTO hub_team_creation_policy VALUES(1,1,'[]');
`); } });
export function teamLeads(db: Database.Database, id: string): string[] {
  const leads = (db.prepare("SELECT person FROM hub_team_leads WHERE team_id=? ORDER BY position").all(id) as {person:string}[]).map(row => row.person);
  // Retained v1 imports may have only the original primary-lead field.
  const legacy = db.prepare("SELECT lead FROM hub_teams WHERE id=?").get(id) as {lead:string} | undefined;
  if (legacy && leads[0] !== legacy.lead) return [legacy.lead];
  return leads.length ? leads : legacy ? [legacy.lead] : [];
}
export function writeTeamLeads(db: Database.Database, id: string, leads: readonly string[]): void {
  db.prepare("DELETE FROM hub_team_leads WHERE team_id=?").run(id);
  leads.forEach((lead, i) => db.prepare("INSERT INTO hub_team_leads VALUES(?,?,?)").run(id,lead,i));
}

export interface TeamRow {
  id: string; revision: number; name: string; department_realm: string; department_guid: string;
  department_name: string; lead: string; created_at: number; updated_at: number; deleted: number;
}
export interface TeamMemberRow { team_id: string; person: string; display_name: string; login_label: string; department: string }
export const readTeamRow = (db: Database.Database, id: string): TeamRow | undefined =>
  db.prepare("SELECT * FROM hub_teams WHERE id=? AND deleted=0").get(id) as TeamRow | undefined;
export const teamMembers = (db: Database.Database, id: string): TeamMemberRow[] =>
  db.prepare("SELECT * FROM hub_team_members WHERE team_id=? ORDER BY person").all(id) as TeamMemberRow[];

function read(db: Database.Database, id: string): HubTeamSnapshot | null {
  const row = readTeamRow(db, id); if (!row) return null;
  return { id: row.id, revision: row.revision, name: row.name,
    department: row.department_guid ? { realm: row.department_realm, objectGuid: row.department_guid } : null, lead: row.lead, leads: teamLeads(db,id),
    members: teamMembers(db, id).map(member => member.person) };
}

/** All calls use the caller's current synchronous transaction, including its final comparison. */
export const hubTeamReader: Readonly<Required<HubTeamReader>> = Object.freeze({
  read,
  visible(db: Database.Database, id: string, viewer: PersonId) {
    return !!db.prepare(`SELECT 1 FROM hub_teams t WHERE t.id=@id AND ${visibleTeamWhere}`).get({ id, viewer });
  },
  expand(db: Database.Database, ids: readonly string[]) {
    const teams: { id: string; revision: number }[] = [], people = new Set<PersonId>(), missing: string[] = [];
    for (const id of [...new Set(ids)].sort()) {
      const team = read(db, id);
      if (!team) { missing.push(id); continue; }
      teams.push({ id: team.id, revision: team.revision });
      for (const person of team.members) people.add(person);
    }
    return { teams, people: [...people].sort(), missing };
  },
  isMember(db: Database.Database, id: string, person: PersonId) {
    const team = read(db, id);
    return team ? { revision: team.revision, member: team.members.includes(person) } : null;
  },
});

/** null is issued only after the request proves Hub admin authority. */
export async function teamVisibility(ctx: HubRequestContext, person: PersonId): Promise<PersonId | null> {
  try {
    await ctx.requireAdmin();
    return null;
  } catch (error) {
    if (!(error instanceof HubProtocolError) || error.code !== "denied") throw error;
    return person;
  }
}

// Match teamLeads: when the persisted primary lead disagrees, ignore stale secondary leads.
export const visibleTeamWhere = `t.deleted=0 AND (@viewer IS NULL OR t.lead=@viewer
  OR EXISTS (SELECT 1 FROM hub_team_members m WHERE m.team_id=t.id AND m.person=@viewer)
  OR (t.lead=(SELECT person FROM hub_team_leads WHERE team_id=t.id ORDER BY position LIMIT 1)
    AND EXISTS (SELECT 1 FROM hub_team_leads l WHERE l.team_id=t.id AND l.person=@viewer)))`;

/** A legacy reader cannot prove non-admin visibility. Callers still check that a selection exists. */
export function teamInScope(reader: HubTeamReader, db: Database.Database, id: string, viewer: PersonId | null): boolean {
  return viewer === null || reader.visible?.(db, id, viewer) === true;
}

/** Feedback only; closed picker contracts deliberately keep the original three fields. */
export function hubTeamCandidates(db: Database.Database, prefix: string, viewer: PersonId | null): readonly { id: string; name: string; people: number }[] {
  const escaped = prefix.trim().replace(/[\\%_]/g, value => "\\" + value);
  return (db.prepare(`SELECT t.id,t.name,COUNT(m.person) AS people FROM hub_teams t
    LEFT JOIN hub_team_members m ON m.team_id=t.id WHERE ${visibleTeamWhere} AND t.name LIKE @prefix ESCAPE '\\'
    GROUP BY t.id ORDER BY t.name COLLATE NOCASE,t.id LIMIT 20`).all({ viewer, prefix: escaped + "%" }) as { id: string; name: string; people: number }[]);
}
