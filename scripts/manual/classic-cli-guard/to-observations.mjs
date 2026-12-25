// node scripts/manual/classic-cli-guard/to-observations.mjs <run label> <GUARD_RIG_OUTPUT folder>...
// Stores a rig run as tests/fixtures/classic-cli-guard-m3339/<version>.json, one file per version, with the run's own paths taken out.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [stage, ...folders] = process.argv.slice(2);
if (!stage || !folders.length) throw new Error("usage: to-observations.mjs <stage> <output folder>...");
const byVersion = new Map();
const text = content => (typeof content === "string" ? content : (content ?? []).map(c => c.text ?? "").join("\n"))
  .replace(/\/rig\/[^\s'"\]]+/g, "<rig-file>").split("\nnode:internal")[0].slice(0, 300);
for (const folder of folders) for (const r of JSON.parse(readFileSync(join(folder, "results.json"), "utf8"))) {
  const output = join(folder, `${r.version}-${r.name}`, "output.txt");
  const reported = existsSync(output) ? /"claude_code_version":"([^"]+)"/.exec(readFileSync(output, "utf8"))?.[1] : undefined;
  if (!byVersion.has(r.version)) byVersion.set(r.version, []);
  byVersion.get(r.version).push({ version: r.version, reportedVersion: reported ?? null, case: r.name, controlOnly: r.controlOnly, tool: r.tool, exit: r.code, state: r.status.state,
    calls: r.calls, starts: r.starts, modelRequests: r.requests.length, firstCatalog: r.requests[0]?.tools ?? [],
    results: r.results.map(p => ({ error: p.is_error === true, text: text(p.content) })), stage });
}
for (const [version, rows] of byVersion) {
  writeFileSync(new URL(`../../../tests/fixtures/classic-cli-guard-m3339/${version}.json`, import.meta.url), `[\n${rows.map(r => `  ${JSON.stringify(r)}`).join(",\n")}\n]\n`, { flag: "wx" });
  console.log(`${version}: ${rows.length} observations`);
}
