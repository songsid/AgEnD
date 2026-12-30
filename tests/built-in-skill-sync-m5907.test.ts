/**
 * M-5907: AgEnD removes and writes its built-in skills only where it owns them, for every kind of agent: a folder of
 * its own directly in the skills folder, holding a plain SKILL.md. The list of names kept in that folder is read as
 * names only, and only as a plain file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { listBundledSkills } from "../src/bundled-skills.js";

const LIST = ".agend-managed-skills.json";
let root: string, data: string, source: string, skills: string, outside: string;
let fm: FleetManager;

const builtIn = (name: string, body = name) => {
  mkdirSync(join(source, name), { recursive: true });
  writeFileSync(join(source, name, "SKILL.md"), `---\nroles: [worker, classic]\n---\n${body}\n`);
};
const sync = (role = "worker") => (fm as unknown as { syncManagedSkills(dest: string, src: string, role: string): void }).syncManagedSkills(skills, source, role);
const listed = () => JSON.parse(readFileSync(join(skills, LIST), "utf8")) as string[];
const list = (names: string[]) => writeFileSync(join(skills, LIST), JSON.stringify(names));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-m5907-"));
  data = join(root, "data"); source = join(root, "source"); skills = join(root, "work", ".claude", "skills"); outside = join(root, "outside");
  for (const dir of [data, outside]) mkdirSync(dir);
  writeFileSync(join(outside, "keep.txt"), "keep\n");
  builtIn("alpha"); builtIn("beta");
  fm = new FleetManager(data);
  vi.spyOn(fm.logger, "warn").mockImplementation(() => {});
  vi.spyOn(fm.logger, "info").mockImplementation(() => {});
  sync();
  // A person's own skill beside AgEnD's, with a folder of its own inside.
  mkdirSync(join(skills, "mine", "notes"), { recursive: true });
  writeFileSync(join(skills, "mine", "SKILL.md"), "mine\n");
  writeFileSync(join(skills, "mine", "notes", "keep.txt"), "keep\n");
});
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

describe("M-5907: built-in skills are removed and written only where AgEnD owns them", () => {
  it("starts from two published skills and their list", () => {
    expect(listed()).toEqual(["alpha", "beta"]);
    expect(readFileSync(join(skills, "alpha", "SKILL.md"), "utf8")).toContain("alpha");
  });

  it.each([
    ["a path that leaves the folder", () => "../../../outside"],
    ["an absolute path", () => outside],
    ["a path into another skill", () => "mine/notes"],
    ["the folder above", () => ".."],
    ["the skills folder itself", () => "."],
    ["an empty name", () => ""],
    ["a name with a backslash", () => "mine\\notes"],
    ["a name in another form", () => "Other_Skill"],
    ["a hidden name", () => ".git"],
  ])("a listed name that is %s is not a skill's name: nothing is removed for it", (_what, name) => {
    mkdirSync(join(skills, "Other_Skill")); mkdirSync(join(skills, ".git"));
    list(["alpha", "beta", name()]);
    sync();
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(skills, "mine", "notes", "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(skills, "mine", "SKILL.md"), "utf8")).toBe("mine\n");
    expect(readdirSync(skills).sort()).toEqual([LIST, ".git", "Other_Skill", "alpha", "beta", "mine"].sort());
    expect(listed()).toEqual(["alpha", "beta"]);
  });

  it("a skill AgEnD no longer ships is still removed, when it is a folder of its own", () => {
    mkdirSync(join(skills, "old-skill"));
    writeFileSync(join(skills, "old-skill", "SKILL.md"), "old\n");
    list(["alpha", "beta", "old-skill", "never-there"]);
    sync();
    expect(existsSync(join(skills, "old-skill"))).toBe(false);
    expect(listed()).toEqual(["alpha", "beta"]);
  });

  it("a link or a file under a listed name is left alone, and so is what the link leads to", () => {
    symlinkSync(outside, join(skills, "old-link"));
    writeFileSync(join(skills, "old-file"), "a file\n");
    list(["alpha", "beta", "old-link", "old-file"]);
    sync();
    expect(lstatSync(join(skills, "old-link")).isSymbolicLink()).toBe(true);
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(readFileSync(join(skills, "old-file"), "utf8")).toBe("a file\n");
    expect(listed()).toEqual(["alpha", "beta"]);
  });

  it.each([
    ["AgEnD no longer ships", () => { mkdirSync(join(skills, "old-skill")); list(["alpha", "beta", "old-skill"]); return "old-skill"; }],
    ["is no longer for this kind of agent", () => { writeFileSync(join(source, "alpha", "SKILL.md"), "---\nroles: [general]\n---\nalpha\n"); rmSync(join(skills, "alpha", "SKILL.md")); return "alpha"; }],
  ])("a skill that %s is left with everything in it when its SKILL.md became a link", (_what, prepare) => {
    const name = prepare();
    symlinkSync(join(outside, "keep.txt"), join(skills, name, "SKILL.md"));
    writeFileSync(join(skills, name, "notes.txt"), "a person's notes\n");
    sync();
    expect(readFileSync(join(skills, name, "notes.txt"), "utf8")).toBe("a person's notes\n");
    expect(lstatSync(join(skills, name, "SKILL.md")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(listed()).toEqual(name === "alpha" ? ["beta"] : ["alpha", "beta"]);
  });

  it("a built-in skill's folder that became a link: nothing is written where it leads, and it is no longer AgEnD's", () => {
    rmSync(join(skills, "alpha"), { recursive: true });
    symlinkSync(outside, join(skills, "alpha"));
    builtIn("alpha", "alpha, changed"); builtIn("beta", "beta, changed");
    sync();
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(lstatSync(join(skills, "alpha")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(skills, "beta", "SKILL.md"), "utf8")).toContain("beta, changed");
    expect(listed()).toEqual(["beta"]);
  });

  it("a link with nothing behind it under a built-in name is left as it is", () => {
    rmSync(join(skills, "alpha"), { recursive: true });
    symlinkSync(join(outside, "not-there"), join(skills, "alpha"));
    list(["beta"]);
    expect(() => sync()).not.toThrow();
    expect(existsSync(join(outside, "not-there"))).toBe(false);
    expect(listed()).toEqual(["beta"]);
  });

  it("a SKILL.md that became a link: the file it leads to is not written", () => {
    rmSync(join(skills, "alpha", "SKILL.md"));
    symlinkSync(join(outside, "keep.txt"), join(skills, "alpha", "SKILL.md"));
    builtIn("alpha", "alpha, changed");
    sync();
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(lstatSync(join(skills, "alpha", "SKILL.md")).isSymbolicLink()).toBe(true);
    expect(listed()).toEqual(["beta"]);
  });

  it("a SKILL.md that shares its contents with a file elsewhere: the update replaces the name, the other file keeps its text", () => {
    rmSync(join(skills, "alpha", "SKILL.md"));
    linkSync(join(outside, "keep.txt"), join(skills, "alpha", "SKILL.md"));
    builtIn("alpha", "alpha, changed");
    sync();
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(skills, "alpha", "SKILL.md"), "utf8")).toContain("alpha, changed");
    expect(readdirSync(join(skills, "alpha"))).toEqual(["SKILL.md"]);
    expect(listed()).toEqual(["alpha", "beta"]);
  });

  it("a list that is a link is not believed and not written through; nothing is published that time", () => {
    writeFileSync(join(outside, "list.json"), JSON.stringify(["mine"]));
    rmSync(join(skills, LIST));
    symlinkSync(join(outside, "list.json"), join(skills, LIST));
    builtIn("alpha", "alpha, changed");
    sync();
    expect(readFileSync(join(outside, "list.json"), "utf8")).toBe(JSON.stringify(["mine"]));
    expect(readFileSync(join(skills, "mine", "SKILL.md"), "utf8")).toBe("mine\n");
    expect(readFileSync(join(skills, "alpha", "SKILL.md"), "utf8")).not.toContain("changed");
  });

  it("a list far larger than a list of names is read as no list: nothing is removed, and a new one is written", () => {
    writeFileSync(join(skills, LIST), JSON.stringify(["mine", "x".repeat(300 * 1024)]));
    sync();
    expect(readFileSync(join(skills, "mine", "SKILL.md"), "utf8")).toBe("mine\n");
    // With no list, the two folders that are there count as a person's own.
    expect(listed()).toEqual([]);
  });

  it.each([
    ["SKILL.md is a link", (own: string) => { mkdirSync(join(own, "alpha"), { recursive: true }); symlinkSync(join(outside, "keep.txt"), join(own, "alpha", "SKILL.md")); }],
    ["folder is a link", (own: string) => { mkdirSync(own, { recursive: true }); writeFileSync(join(outside, "SKILL.md"), "theirs\n"); symlinkSync(outside, join(own, "alpha")); }],
  ])("the note about a person's own skill of a built-in name reads a plain SKILL.md in a real folder only: the %s", (_what, prepare) => {
    const own = join(root, "work2", ".claude", "skills");
    prepare(own);
    (fm as unknown as { syncManagedSkills(dest: string, src: string, role: string): void }).syncManagedSkills(own, source, "worker");
    const said = JSON.parse(readFileSync(join(data, "skipped-skills.json"), "utf8")) as Record<string, string>;
    expect(said[own]).toBe(`alpha:${createHash("sha256").update("").digest("hex").slice(0, 16)}`);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
  });

  it("an ordinary update still lands, with nothing else left in the folder", () => {
    builtIn("alpha", "alpha, changed");
    sync();
    expect(readFileSync(join(skills, "alpha", "SKILL.md"), "utf8")).toContain("alpha, changed");
    expect(readdirSync(join(skills, "alpha"))).toEqual(["SKILL.md"]);
    expect(readdirSync(skills).sort()).toEqual([LIST, "alpha", "beta", "mine"].sort());
  });

  it("every built-in skill's name has the form a listed name must have", () => {
    const names = listBundledSkills().map(skill => skill.name);
    expect(names.length).toBeGreaterThan(30);
    for (const name of names) expect(name).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
  });
});

// The checks sit in the one function every kind of agent goes through. A ClassicBot room's agent has its workspace
// check on top (tests/classic-skills-2163.test.ts); it is called here as the others are.
describe.each(["worker", "general", "classic"])("M-5907: the same for a %s agent", role => {
  it("a path as a listed name removes nothing", () => {
    list(["alpha", "beta", "../../../outside", "mine/notes", "."]);
    sync(role);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(skills, "mine", "notes", "keep.txt"), "utf8")).toBe("keep\n");
    expect(listed()).toEqual(["alpha", "beta"]);
  });

  it("a linked skill folder gets nothing written where it leads", () => {
    rmSync(join(skills, "alpha"), { recursive: true });
    symlinkSync(outside, join(skills, "alpha"));
    builtIn("alpha", "alpha, changed");
    sync(role);
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(listed()).toEqual(["beta"]);
  });

  it("a linked SKILL.md is not written through", () => {
    rmSync(join(skills, "alpha", "SKILL.md"));
    symlinkSync(join(outside, "keep.txt"), join(skills, "alpha", "SKILL.md"));
    builtIn("alpha", "alpha, changed");
    sync(role);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(listed()).toEqual(["beta"]);
  });

  it("a SKILL.md that shares its contents with a file elsewhere is replaced, not written into", () => {
    rmSync(join(skills, "alpha", "SKILL.md"));
    linkSync(join(outside, "keep.txt"), join(skills, "alpha", "SKILL.md"));
    builtIn("alpha", "alpha, changed");
    sync(role);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(skills, "alpha", "SKILL.md"), "utf8")).toContain("alpha, changed");
  });

  it("a list that is a link is not written through", () => {
    writeFileSync(join(outside, "list.json"), JSON.stringify(["mine"]));
    rmSync(join(skills, LIST));
    symlinkSync(join(outside, "list.json"), join(skills, LIST));
    sync(role);
    expect(readFileSync(join(outside, "list.json"), "utf8")).toBe(JSON.stringify(["mine"]));
    expect(readFileSync(join(skills, "mine", "SKILL.md"), "utf8")).toBe("mine\n");
  });
});
