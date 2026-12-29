/**
 * M-5851: the cua-driver skill guides installing and safely using Cua Driver from WSL2 to control the Windows desktop
 * over stdio MCP. Keep its frontmatter, registration, pinned version/hash block, install/telemetry/MCP rules, safety
 * boundaries, stop/remove steps, and known traps intact.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GENERAL_SKILL_NAMES } from "../src/general-role.js";

const path = join(import.meta.dirname, "..", "src/general-knowledge/skills/cua-driver/SKILL.md");
const raw = readFileSync(path, "utf8");
const skill = raw.replace(/\s+/g, " ");

describe("cua-driver skill (M-5851)", () => {
  it("registers in GENERAL_SKILL_NAMES with general + worker frontmatter", () => {
    expect(GENERAL_SKILL_NAMES).toContain("cua-driver");
    expect(raw).toMatch(/^---\nname: cua-driver\n/);
    expect(raw).toMatch(/\nroles: \[general, worker\]\n/);
  });

  it("pins version 0.88.1 and checksums in one dedicated section", () => {
    const start = raw.indexOf("## Pinned version and checksums");
    const end = raw.indexOf("\n## ", start + 1);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const versionSection = raw.slice(start, end);
    const outsideVersionSection = raw.slice(0, start) + raw.slice(end);
    expect(versionSection).toContain("cua-driver-rs-v0.88.1");
    expect(versionSection).toContain("0f099d5b8c0969171ddcb3605d5f3fcca6bf6e7615c306645b05f959a26e8644");
    expect(versionSection).toContain("f2f784c0733e899499fcc16a2e42e67d1639e26175e6711549d3997bb53d669f");
    expect(versionSection).toContain("cosign verify-blob");
    expect(outsideVersionSection).not.toContain("0.88.1");
  });

  it("covers safe install, telemetry disable, per-user start, single-agent local MCP, verify, stop and remove", () => {
    expect(skill).toContain("never run `irm ... | iex`");
    expect(skill).toContain("-NoAutoStart");
    expect(skill).toContain("cua-driver telemetry disable");
    expect(skill).toContain("Start-Process -WindowStyle Hidden");
    expect(skill).toContain("is untested");
    expect(skill).toContain("cua-driver autostart enable");
    expect(skill).toContain("claude mcp add --scope local cua-driver");
    expect(skill).toContain("Never run `cua-driver connect`");
    expect(skill).toContain("Never edit AgEnD's generated `mcp-config.json`");
    expect(skill).toContain("cua-driver doctor");
    expect(skill).toContain("cua-driver stop");
    expect(skill).toContain("claude mcp remove cua-driver -s local");
    expect(skill).toContain("https://cua.ai/driver/uninstall.ps1");
  });

  it("states safety boundaries and known WSL/Windows traps", () => {
    expect(skill).toContain("off by default");
    expect(skill).toContain("only the owner of that Windows account may ask, in their own message");
    expect(skill).toContain("Never use desktop control to operate the AgEnD dashboard or the person's chat apps");
    expect(skill).toContain("not the person's consent");
    expect(skill).toContain("Check the desktop is unlocked first");
    expect(skill).toContain("any payment");
    expect(skill).toContain("any sign-in");
    expect(skill).toContain("submitting forms");
    expect(skill).toContain("deleting files");
    expect(skill).toContain("No other people's data");
    expect(skill).toContain("stays in the session record");
    expect(skill).toContain("do not edit the pinned values");
    expect(skill).toContain("Prefer UIA actions over coordinates");
    expect(skill).toContain('{profile: "isolated"}');
    expect(skill).toContain("existing-profile");
    expect(skill).toContain("Leave the person's own browser windows alone");
    expect(skill).toContain("never the agent");
    expect(skill).toContain("Windows Firewall");
    expect(skill).toContain("cp950");
    expect(skill).toContain("session 0");
    expect(skill).toContain("administrator");
  });
});
