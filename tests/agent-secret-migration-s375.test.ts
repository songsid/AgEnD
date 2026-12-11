import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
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
