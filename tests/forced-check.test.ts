import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { forcedCheck, previewRules } from "../src/forced-check.js";
import { channelMetadata } from "../src/forced-update-table.js";
import { auditedVersion } from "../src/cli-audited.js";
import { setLocale } from "../src/locale.js";

const sample = "scripts/manual/cli-upstream-precheck/forced-check.json";
const rules = channelMetadata(readFileSync(sample, "utf8"), "latest").rules!;
const current = "2.5.0-alpha.4";

it("uses the live floors, target and audit ceiling including both boundaries", () => {
  setLocale("en");
  const view = (claude: string | null, codex: string | null, version = current) =>
    previewRules(rules, version, claude, codex).slice(-2).join("\n");
  expect(view("2.1.349", "0.176.0")).toContain("Would update AgEnD to 2.5.0.");
  expect(view("2.1.351", "0.176.0")).toContain("Check Codex after updating AgEnD.");
  expect(view("2.1.352", "0.176.0")).toContain("Would update Codex to " + auditedVersion("codex"));
  expect(view("2.1.348", "0.177.1")).toContain("Codex meets the minimum");
  expect(view("2.1.349", "0.178.0", "2.5.0")).toContain("AgEnD meets the minimum");
  expect(view(null, null)).toMatch(/Version unavailable.*\n.*Version unavailable/);
  expect(view("2.1.349", "0.176.0", "2.6.0")).toContain("2. Codex · Skip. No matching range.");
  const highFloor = { ...rules.table.codexMinimum[0]!, minCodex: "999.0.0" };
  const future = { ...rules, table: { ...rules.table, codexMinimum: [highFloor] } };
  expect(previewRules(future, current, "2.1.352", "998.0.0")[3]).toContain("Already at or above");
  expect(previewRules({ ...rules, version: current }, current, "2.1.350", "0.176.0")[2]).toContain("too old");
});

it("rejects malformed, wrong-channel and invalid nested metadata before probes", async () => {
  setLocale("en");
  const dir = mkdtempSync(join(tmpdir(), "preview-invalid-"));
  const file = join(dir, "table");
  try {
    await expect(forcedCheck(file, current)).rejects.toThrow("Cannot read");
    for (const text of ["{", "2.5.0", "{}", JSON.stringify({ version: "2.5.0-beta.1", agend: { forcedUpdates: rules.table } }),
      JSON.stringify({ version: "2.5.0", agend: { forcedUpdates: { ...rules.table, schema: 2 } } })]) {
      writeFileSync(file, text);
      await expect(forcedCheck(file, current)).rejects.toThrow("Invalid compatibility table");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each([
  ["2.1.350", "0.176.0", "UTC", "Check Codex after updating AgEnD."],
  ["2.1.352", "0.176.0", "UTC", "Would update Codex"],
  ["2.1.348", "0.178.0", "Asia/Taipei", "Codex 已達最低版本"],
])("previews local %s and %s through the CLI without state or installs", (claude, codex, tz, reason) => {
  const dir = mkdtempSync(join(tmpdir(), "preview-cli-"));
  const home = join(dir, "home");
  try {
    mkdirSync(home);
    // Keep the synthetic fix ahead of the checkout even after a release bump.
    const file = join(dir, "test.json");
    writeFileSync(file, readFileSync(sample, "utf8").replaceAll('"2.5.0"', '"998.0.0"').replace('"2.6.0"', '"999.0.0"'));
    for (const [name, version] of Object.entries({ claude, codex })) {
      const folder = join(dir, "versions", version);
      mkdirSync(folder, { recursive: true });
      const path = join(folder, name);
      writeFileSync(path, "#!/bin/sh\necho invoked > \"$HOME/ran\"\nexit 1\n", { mode: 0o755 });
      symlinkSync(path, join(dir, name));
    }
    writeFileSync(join(dir, "which"), '#!/bin/sh\necho "$PATH/$1"\n', { mode: 0o755 });
    writeFileSync(join(dir, "npm"), '#!/bin/sh\necho npm > "$HOME/ran"\nexit 1\n', { mode: 0o755 });
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "update", "--forced-check", file, "--force"], {
      encoding: "utf8", timeout: 15000, env: { HOME: home, AGEND_HOME: home, PATH: dir, TZ: tz },
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Claude Code " + claude + " · Codex " + codex);
    expect(r.stdout).toContain(reason);
    expect(readdirSync(home)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20000);

it("fails closed at the CLI for an invalid table, including with a recovery flag", () => {
  const dir = mkdtempSync(join(tmpdir(), "preview-bad-"));
  try {
    const file = join(dir, "invalid.json");
    writeFileSync(file, "{");
    const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "update", "--recover", "--forced-check", file], {
      encoding: "utf8", timeout: 15000, env: { HOME: dir, AGEND_HOME: dir, PATH: dir, TZ: "UTC" },
    });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain("Invalid compatibility table");
    expect(r.stdout).toBe("");
    expect(readdirSync(dir)).toEqual(["invalid.json"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20000);
