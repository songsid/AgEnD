/**
 * M-5051 (#5720 follow-up, the leader's option A): agents migrated by the pre-#5722 scan may be in an older
 * conversation. When the marker says `source: "workspace"` and agy's own record for the working directory (in the
 * source account) names another existing, non-subagent conversation — and the workspace is not shared — the agent's
 * topic gets ONE notice with the way back. Nothing is switched automatically.
 */
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGY_MIGRATION_MARKER, agyMigrationMismatch, markAgyMigrationMismatchNoticeShown } from "../src/backend/antigravity-home.js";
import { AntigravityBackend } from "../src/backend/antigravity.js";

const dirs: string[] = [];
const scratch = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "agend-5051-"))); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIGRATED = "11111111-1111-4111-8111-111111111111";
const RECORDED = "22222222-2222-4222-8222-222222222222";

function world(marker: Record<string, unknown> = { v: 1, migrated: true, conversationId: MIGRATED, source: "workspace", sourceProfile: null }) {
  const root = scratch(), acct = join(root, "account"), work = join(root, "work"), instanceDir = join(root, "instances", "dev-agy"), agyHome = join(instanceDir, "agy-home");
  mkdirSync(work, { recursive: true }); mkdirSync(agyHome, { recursive: true }); mkdirSync(join(acct, "conversations"), { recursive: true }); mkdirSync(join(acct, "cache"), { recursive: true });
  for (const id of [MIGRATED, RECORDED]) new Database(join(acct, "conversations", `${id}.db`)).close();
  writeFileSync(join(acct, "cache", "last_conversations.json"), JSON.stringify({ [work]: RECORDED }));
  writeFileSync(join(agyHome, AGY_MIGRATION_MARKER), JSON.stringify(marker));
  const opts = { agyHome, sourceAccountFolder: acct, workingDirectory: work, peerWorkingDirectories: () => [join(root, "elsewhere")] };
  return { root, acct, work, instanceDir, agyHome, opts };
}

describe("M-5051: which migrated agents get the notice", () => {
  it("source workspace, agy's record names another existing conversation: that id, once", () => {
    const w = world();
    expect(agyMigrationMismatch(w.opts)).toBe(RECORDED);
    markAgyMigrationMismatchNoticeShown(w.agyHome);
    expect(agyMigrationMismatch(w.opts)).toBeNull();
    // The marker keeps what it said, plus the shown flag.
    expect(JSON.parse(readFileSync(join(w.agyHome, AGY_MIGRATION_MARKER), "utf8"))).toMatchObject({ migrated: true, conversationId: MIGRATED, source: "workspace", mismatchNoticeShown: true });
  });

  it("no notice when the record agrees, names nothing usable, or the migration did not come from the scan", () => {
    expect(agyMigrationMismatch(world({ migrated: true, conversationId: RECORDED, source: "workspace" }).opts)).toBeNull();
    for (const source of ["recorded", "agy-record"]) expect(agyMigrationMismatch(world({ migrated: true, conversationId: MIGRATED, source }).opts), source).toBeNull();
    expect(agyMigrationMismatch(world({ migrated: false, reason: "no_matching_conversation" }).opts)).toBeNull();
    const missing = world();
    writeFileSync(join(missing.acct, "cache", "last_conversations.json"), JSON.stringify({ [missing.work]: "33333333-3333-4333-8333-333333333333" }));
    expect(agyMigrationMismatch(missing.opts)).toBeNull();
  });

  it("no notice in a shared workspace, or when agy's record names a subagent's conversation", () => {
    const shared = world();
    expect(agyMigrationMismatch({ ...shared.opts, peerWorkingDirectories: () => [shared.work] })).toBeNull();
    const sub = world();
    const msgs = join(sub.acct, "brain", RECORDED, ".system_generated", "messages");
    mkdirSync(msgs, { recursive: true });
    writeFileSync(join(msgs, "m.json"), JSON.stringify({ recipient: RECORDED, sourceMetadata: { tool: { conversationId: MIGRATED, toolCall: { name: "invoke_subagent" } } } }));
    expect(agyMigrationMismatch(sub.opts)).toBeNull();
  });
});

describe("M-5051: the notice, from the backend's launch preparation", () => {
  it("names the agent by its display name, the recorded id and its folder, and comes once", () => {
    const w = world();
    writeFileSync(join(w.acct, "antigravity-oauth-token"), JSON.stringify({ token: { access_token: "x" } }), { mode: 0o600 });
    const be = new AntigravityBackend(w.instanceDir, join(w.root, "home"), join(w.root, "agend"));
    const config = { instanceName: "dev-agy", displayName: "Ridge", workingDirectory: w.work, instanceDir: w.instanceDir, mcpServers: {}, peerWorkingDirectories: () => [join(w.root, "elsewhere")] } as never;
    const prepare = () => (be as unknown as { preparePerAgentHome(c: unknown, ctx: unknown): void }).preparePerAgentHome(config, { profile: null, accountFolder: w.acct, agyHome: w.agyHome });
    prepare();
    const notice = be.consumeLaunchWarning();
    expect(notice).toContain("Ridge may have resumed an older Antigravity conversation");
    expect(notice).toContain(`(${RECORDED})`);
    expect(notice).toContain("`~/.agend/instances/dev-agy`");
    expect(notice).toContain("AgEnD moves that conversation over when it starts.");
    prepare();
    expect(be.consumeLaunchWarning()).toBeNull();
  });
});
