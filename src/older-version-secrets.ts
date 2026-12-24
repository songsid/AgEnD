/**
 * M-5523: going back below 2.5 leaves agents without their secrets. 2.5 keeps them in its own store (agent-secret-store.ts),
 * which 2.4.x and older know nothing of, and no backup of AGEND_HOME brings back the files 2.5 moved out of a working
 * folder elsewhere. Said before anything is stopped or installed, naming the agents (never a secret's name or value).
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { AgentSecretStore } from "./agent-secret-store.js";
import { validSecretName } from "./agent-secrets.js";
import { t } from "./locale.js";
import { isExactVersion } from "./update-semver.js";

/**
 * Whether this version is from before the store (2.5): an exact one, or a whole `2.4` or `2.4.x`, which npm only fills with
 * that minor's releases. Anything else (a tag, a range that could also reach 2.5) is not judged.
 */
export function beforeSecretStore(version: string): boolean {
  const asked = version.trim(), m = isExactVersion(asked) ? /^v?(\d+)\.(\d+)\./i.exec(asked) : /^v?(\d+)\.(\d+)(?:\.x)?$/.exec(asked);
  return !!m && (Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 5));
}

/** A sealed record at or below this folder (a Hub sender's lie deeper); what was removed doesn't count. */
function holdsSecret(dir: string, depth = 0): boolean {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  return entries.some(e => (e.isFile() && e.name.endsWith(".enc")) || (e.isDirectory() && depth < 3 && !e.name.startsWith(".removed-") && holdsSecret(join(dir, e.name), depth + 1)));
}

/** The agents with a secret in the store: the configured ones by name, and any other the store has a readable folder for. */
export function agentsWithSecrets(home: string, configured: Iterable<string>): string[] {
  const names = new Set<string>();
  for (const name of configured) {
    try { if (holdsSecret(new AgentSecretStore(home, name).directory)) names.add(name); } catch { /* no store, or a name it can't hold */ }
  }
  const root = join(home, "agent-secrets");
  let folders: string[] = [];
  try { folders = readdirSync(root); } catch { /* none yet */ }
  for (const name of folders) if (validSecretName(name) && holdsSecret(join(root, name))) names.add(name);
  return [...names].sort();
}

/**
 * Before going to an older version: true to go on. Nothing is said when it isn't older than the store or no agent has a
 * secret. A person at a terminal is asked once; a script, or `--yes`, is told and goes on.
 */
export async function olderVersionSecretsOk(o: { home: string; to: string; configured: Iterable<string>; ask?: ((question: string) => Promise<string>) | null; say(line: string): void }): Promise<boolean> {
  if (!beforeSecretStore(o.to)) return true;
  const agents = agentsWithSecrets(o.home, o.configured);
  if (!agents.length) return true;
  const version = o.to.trim().replace(/^v/, "");
  o.say(`\n  ⚠ ${t("older.secrets.lost", version, agents.join(t("older.secrets.sep")))}`);
  o.say(`    ${t("older.secrets.kept")}\n`);
  if (!o.ask) return true;
  if (/^y(es)?$/i.test((await o.ask(`  ${t("older.secrets.ask", version)} [y/N] `)).trim())) return true;
  o.say(`  ${t("older.secrets.stayed")}\n`);
  return false;
}
