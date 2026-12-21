import { chmodSync, existsSync, writeFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { migrateAgentSecrets } from "../src/agent-secret-migration.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { saveAgentSecret, SECRETS_DIR } from "../src/agent-secrets.js";

const roots: string[] = [];
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "agend-s375-migrate-"));
  roots.push(root);
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it("verifies each separate encrypted copy before removing a shared plaintext file", async () => {
  const home = scratch(), workspace = scratch();
  const raw = "\ufefffixture value with whitespace \n";
  const legacy = await saveAgentSecret(workspace, "README", raw);
  const instances = { atlas: { working_directory: workspace }, other: { working_directory: workspace } };
  const moved = migrateAgentSecrets(home, instances);
  expect(moved.shared).toEqual([["atlas", "other"]]);
  expect([...moved.moved]).toEqual([["atlas", ["README"]], ["other", ["README"]]]);
  expect(existsSync(legacy.path)).toBe(false);
  expect(readFileSync(join(workspace, SECRETS_DIR, ".gitignore"), "utf8")).toBe("*\n");
  expect(readFileSync(join(workspace, SECRETS_DIR, ".README"), "utf8")).toContain("agend secret exec");
  for (const instance of Object.keys(instances)) {
    const store = new AgentSecretStore(home, instance);
    expect(store.get("README", "value")).toBe(raw);
    expect(store.list()[0]).toMatchObject({ level: "secret", state: "split", source: "migrated", test: { state: "none" } });
  }
  expect(migrateAgentSecrets(home, instances).moved.size).toBe(0);
});

it("migrates a shared workspace to separate ASCII and mixed-script stores", async () => {
  const home = scratch(), work = { working_directory: scratch() };
  const legacy = await saveAgentSecret(work.working_directory, "key", "fixture");
  const instances = { atlas: work, "開發-test": work };
  expect(migrateAgentSecrets(home, instances).retained).toEqual([]);
  for (const id of Object.keys(instances)) expect(new AgentSecretStore(home, id).get("key", "value")).toBe("fixture");
  expect(existsSync(legacy.path)).toBe(false);
});

it("keeps plaintext if any shared agent's copy cannot be verified, then safely retries", async () => {
  const home = scratch(), workspace = scratch();
  const legacy = await saveAgentSecret(workspace, "key", "original-fixture");
  const atlas = new AgentSecretStore(home, "atlas"), other = new AgentSecretStore(home, "other");
  other.put("key", "conflicting-fixture", { savedBy: "fixture" });
  const instances = { atlas: { working_directory: workspace }, other: { working_directory: workspace } };
  expect(migrateAgentSecrets(home, instances).retained).toEqual([["atlas", "other"]]);
  expect(readFileSync(legacy.path, "utf8")).toBe("original-fixture");
  expect(atlas.get("key", "value")).toBe("original-fixture");
  other.delete("key");
  expect(migrateAgentSecrets(home, instances).retained).toEqual([]);
  expect(existsSync(legacy.path)).toBe(false);
  expect(other.get("key", "value")).toBe("original-fixture");
});

it("does not migrate linked or publicly readable legacy values", async () => {
  const home = scratch(), workspace = scratch(), outside = scratch();
  const legacy = await saveAgentSecret(workspace, "loose", "fixture");
  chmodSync(legacy.path, 0o644);
  const link = join(workspace, SECRETS_DIR, "linked");
  symlinkSync(outside, link);
  const result = migrateAgentSecrets(home, { atlas: { working_directory: workspace } });
  expect(result.retained).toEqual([["atlas"]]);
  expect(new AgentSecretStore(home, "atlas").list()).toEqual([]);
  expect(existsSync(legacy.path)).toBe(true);
  expect(existsSync(link)).toBe(true);
});

it.each(["empty", "moved", "previous"])("M-4462 seals a workspace after the %s scan even across roster changes", async kind => {
  const home = scratch(), workspace = scratch();
  const agent = { working_directory: workspace };
  if (kind === "previous") {
    // An older Fleet wrote only the workspace README.
    await saveAgentSecret(workspace, "old", "fixture");
    migrateAgentSecrets(scratch(), { atlas: agent });
  } else {
    if (kind === "moved") await saveAgentSecret(workspace, "old", "fixture");
    migrateAgentSecrets(home, { atlas: agent });
    rmSync(join(workspace, SECRETS_DIR, ".README"), { force: true });
  }
  const later = await saveAgentSecret(workspace, "later", "later-fixture");
  expect(migrateAgentSecrets(home, { atlas: agent, other: agent }).moved.size).toBe(0);
  expect(existsSync(later.path)).toBe(true);
  for (const name of ["atlas", "other"]) expect(new AgentSecretStore(home, name).list().map(row => row.name)).not.toContain("later");
});

it("M-4462 retries only the original shared file and recipients after partial import", async () => {
  const home = scratch(), workspace = scratch(), agent = { working_directory: workspace };
  const original = await saveAgentSecret(workspace, "first", "fixture");
  const other = new AgentSecretStore(home, "other");
  other.put("first", "conflict", { savedBy: "fixture" });
  const group = { atlas: agent, other: agent };
  expect(migrateAgentSecrets(home, group).retained).toHaveLength(1);
  other.delete("first");
  const later = await saveAgentSecret(workspace, "later", "added-later");
  expect(migrateAgentSecrets(home, { ...group, added: agent }).moved.size).toBe(0);
  expect(new AgentSecretStore(home, "added").list()).toEqual([]);
  expect(existsSync(original.path)).toBe(true);
  expect(migrateAgentSecrets(home, { other: agent, atlas: agent }).retained).toEqual([]);
  expect(other.get("first", "value")).toBe("fixture");
  expect(existsSync(original.path)).toBe(false);
  expect(existsSync(later.path)).toBe(true);
});

it("M-4462 leaves a changed pending file untouched", async () => {
  const home = scratch(), workspace = scratch(), agent = { working_directory: workspace };
  const original = await saveAgentSecret(workspace, "first", "fixture");
  const store = new AgentSecretStore(home, "atlas");
  store.put("first", "conflict", { savedBy: "fixture" });
  migrateAgentSecrets(home, { atlas: agent });
  store.delete("first");
  writeFileSync(original.path, "changed-fixture");
  expect(migrateAgentSecrets(home, { atlas: agent }).retained).toHaveLength(1);
  expect(store.list()).toEqual([]);
  expect(readFileSync(original.path, "utf8")).toBe("changed-fixture");
});

it("M-4462 does not re-import a deleted record when the notice is removed and the old name reused", async () => {
  const home = scratch(), workspace = scratch(), group = { atlas: { working_directory: workspace } };
  const legacy = await saveAgentSecret(workspace, "first", "initial");
  const notice = join(workspace, SECRETS_DIR, ".README");
  const first = migrateAgentSecrets(home, group);
  expect(first.moved.get("atlas")).toEqual(["first"]);
  expect(existsSync(legacy.path)).toBe(false);
  rmSync(notice);
  const later = await saveAgentSecret(workspace, "first", "newer");
  new AgentSecretStore(home, "atlas").delete("first");
  expect(migrateAgentSecrets(home, group).moved.size).toBe(0);
  expect(readFileSync(later.path, "utf8")).toBe("newer");
});

it("M-4462 refuses a same-name replacement during a partial import", async () => {
  const home = scratch(), workspace = scratch();
  const agent = { working_directory: workspace, agent_nonce: "one" };
  const original = await saveAgentSecret(workspace, "first", "initial");
  const store = new AgentSecretStore(home, "atlas");
  store.put("first", "conflict", { savedBy: "fixture" });
  migrateAgentSecrets(home, { atlas: agent });
  store.delete("first");
  expect(migrateAgentSecrets(home, { atlas: { ...agent, agent_nonce: "two" } }).retained).toEqual([["atlas"]]);
  expect(store.list()).toEqual([]);
  expect(existsSync(original.path)).toBe(true);
});
