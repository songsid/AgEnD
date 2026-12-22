/** M-5244 (Prism on #5780): the session-management skill's lookup commands give what AgEnD's own code computes. */
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { credentialProfileLaunchAt } from "../src/backend/credential-profile.js";

const SKILL = readFileSync(join(process.cwd(), "src/general-knowledge/skills/session-management/SKILL.md"), "utf8");
const root = realpathSync(mkdtempSync(join(tmpdir(), "agend-5244-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A `name=$(node <flag> '<script>' "<placeholder>")` line of the skill, run with a real value for the placeholder. */
function run(name: string, value: string): string {
  const m = new RegExp(`^${name}=\\$\\(node (-e|-p) '([^']+)' "<[^"]+"\\)$`, "m").exec(SKILL);
  if (!m) throw new Error(`the skill's ${name}= line moved`);
  return execFileSync(process.execPath, [m[1]!, m[2]!, value], { encoding: "utf8" }).trim();
}

describe("session-management skill: its commands match the code", () => {
  it("the Claude Code project folder: short, symlinked, over 200 characters, and outside ASCII", () => {
    const plain = join(root, ".agend", "work_dir one"), long = join(root, "a".repeat(120), "b".repeat(120)), wide = join(root, "專案", "🦊");
    for (const d of [plain, long, wide]) mkdirSync(d, { recursive: true });
    const link = join(root, "link"); symlinkSync(plain, link);
    for (const d of [plain, link, long, wide, join(root, "gone")]) expect(run("enc", d), d).toBe(claudeProjectKey(d));
    expect(run("enc", long)).toMatch(/^.{200}-[0-9a-z]+$/);
  });
  it("Antigravity's own store: the folder and variable AgEnD launches agy with", () => {
    const home = join(homedir(), ".agend", "instances", "atlas", "agy-home"), launch = credentialProfileLaunchAt("antigravity", home)!;
    expect(launch.args).toEqual(["--app_data_dir", run("home", home)]);
    expect(SKILL).toContain(`${Object.entries(launch.env).map(([k, v]) => `${k}='${v}'`).join(" ")} agy --app_data_dir "$home" --conversation`);
  });
});
