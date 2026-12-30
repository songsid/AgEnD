/** M-5908: the reader behind Fleet → Skills. An agent owns its folder, so what it holds is treated as hostile input. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dependencySignal, plainText, readHeader, SKILL_LIMITS, SKILL_PLACES, SkillInventory, textSignals, type SkillAgent, type SkillList } from "../src/skill-inventory.js";
import { BUNDLED_SKILLS_DIR, listBundledSkills, readBundledSkill } from "../src/bundled-skills.js";
import { requestContextSkillText } from "../src/request-context-knowledge.js";

let top: string, home: string, dir: string, inv: SkillInventory;
beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "agend-skills-"))); home = join(top, "home"); dir = join(top, "work"); mkdirSync(home); mkdirSync(dir);
  inv = new SkillInventory({ home, system: (p) => join(top, "system", p) });
});
afterEach(() => rmSync(top, { recursive: true, force: true }));
const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const md = (name: string, more = "", body = "Do it.\n") => `---\nname: ${name}\ndescription: About ${name}.\n${more}---\n\n${body}`;
const agent = (name: string, backend = "claude-code", folder = dir, more: Partial<SkillAgent> = {}): SkillAgent => ({ name, backend, folder, ...more });
const row = (l: SkillList, name: string, source?: string) => l.skills.find((k) => k.name === name && (!source || k.source === source))!;
const shipped = (name: string) => (readBundledSkill(name) as { text: string }).text;

describe("where a skill comes from", () => {
  it("a built-in one is told by its text, in every form AgEnD writes it, not by the list AgEnD keeps beside it", async () => {
    put(join(dir, ".claude/skills/browser/SKILL.md"), shipped("browser"));
    put(join(dir, ".claude/skills/worker-collaboration/SKILL.md"), requestContextSkillText("worker-collaboration", shipped("worker-collaboration"), "active"));
    put(join(dir, ".claude/skills/secrets/SKILL.md"), `${shipped("secrets")}\nAnd one more line.\n`);
    put(join(dir, ".claude/skills/mine/SKILL.md"), md("mine"));
    put(join(dir, ".claude/skills/hub/SKILL.md"), shipped("hub")); put(join(dir, ".claude/skills/hub/extra.sh"), "echo hi\n");
    put(join(dir, ".claude/skills/.agend-managed-skills.json"), JSON.stringify(["browser", "secrets", "mine", "hub"]));
    const l = await inv.list([agent("a")]);
    expect(Object.fromEntries(l.skills.map((k) => [k.name, k.source]))).toEqual({ browser: "builtin", "worker-collaboration": "builtin", secrets: "agent", mine: "agent", hub: "agent" });
    expect(row(l, "hub").versions[0]!.signals).toContain("scripts");
    expect(l.skills.filter((k) => k.differs).map((k) => k.name)).toEqual(["hub", "secrets"]);
  });
  it("no built-in skill as shipped carries a tag", async () => {
    for (const { name } of listBundledSkills(BUNDLED_SKILLS_DIR)) put(join(dir, `.claude/skills/${name}/SKILL.md`), shipped(name));
    const l = await inv.list([agent("a")]);
    expect(l.skills.length).toBe(listBundledSkills().length);
    expect(l.skills.filter((k) => k.source !== "builtin" || k.versions[0]!.signals.length || k.versions[0]!.withheld)).toEqual([]);
  });
  it("git decides between the project's and the agent's own; the computer's has its date and a home path", async () => {
    execFileSync("git", ["-C", dir, "init", "-q"]);
    put(join(dir, ".agents/skills/rules/SKILL.md"), md("rules")); put(join(dir, ".agents/skills/notes/SKILL.md"), md("notes"));
    execFileSync("git", ["-C", dir, "add", ".agents/skills/rules/SKILL.md"]);
    put(join(home, ".agents/skills/tidy/SKILL.md"), md("tidy"));
    const l = await inv.list([agent("a", "codex")]);
    expect([row(l, "rules").source, row(l, "notes").source, row(l, "tidy").source]).toEqual(["project", "agent", "computer"]);
    expect(row(l, "rules").versions[0]).toMatchObject({ folders: [".agents/skills/rules"], changed: null, agents: ["a"] });
    expect(row(l, "tidy").versions[0]!.folders).toEqual(["~/.agents/skills/tidy"]);
    expect(Date.parse(row(l, "tidy").versions[0]!.changed!)).toBeGreaterThan(0);
  });
  it("a parent folder's skills count up to the repository's root and not above it", async () => {
    execFileSync("git", ["-C", dir, "init", "-q"]); const sub = join(dir, "packages/app"); mkdirSync(sub, { recursive: true });
    put(join(dir, ".claude/skills/shared/SKILL.md"), md("shared")); put(join(top, ".claude/skills/above/SKILL.md"), md("above"));
    expect((await inv.list([agent("a", "claude-code", sub)])).skills.map((k) => [k.name, k.source])).toEqual([["shared", "project"]]);
    const loose = join(top, "loose/deep"); mkdirSync(loose, { recursive: true });
    expect((await new SkillInventory({ home }).list([agent("b", "claude-code", loose)])).skills).toEqual([]);
  });
  it("a Claude account's linked skills folder is the computer's; a real folder there is that account's own", async () => {
    put(join(home, ".claude/skills/common/SKILL.md"), md("common"));
    const linked = join(top, "acc1"), own = join(top, "acc2"); mkdirSync(linked); symlinkSync(join(home, ".claude/skills"), join(linked, "skills")); put(join(own, "skills/private/SKILL.md"), md("private"));
    const l = await inv.list([agent("a", "claude-code", dir, { configHome: linked }), agent("b", "claude-code", dir, { configHome: own })]);
    expect(l.skills.map((k) => [k.name, k.source, k.versions[0]!.agents])).toEqual([["common", "computer", ["a"]], ["private", "computer", ["b"]]]);
    expect(l.linkedFolders).toEqual([]);
  });
});

describe("agents and versions", () => {
  it("two agents in one folder share one version; another text under the name is a second version", async () => {
    const other = join(top, "other"); mkdirSync(other);
    put(join(dir, ".claude/skills/plan/SKILL.md"), md("plan")); put(join(other, ".agents/skills/plan/SKILL.md"), md("plan", "", "Another way.\n"));
    const k = row(await inv.list([agent("a"), agent("b"), agent("c", "codex", other)]), "plan");
    expect(k.versions.map((v) => v.agents)).toEqual([["a", "b"], ["c"]]);
  });
  it("equal main text and equal sizes with other tags are two versions, whichever agent is read first", async () => {
    const quiet = join(top, "quiet"), loud = join(top, "loud"), inner = (field: string) => `---\nname: in\n${field}: Read\n---\n`;
    for (const [at, field] of [[quiet, "compatibility"], [loud, "allowed-tools"]] as const) { put(join(at, ".claude/skills/same/SKILL.md"), md("same")); put(join(at, ".claude/skills/same/x/SKILL.md"), inner(field)); }
    expect(inner("compatibility").length).toBe(inner("allowed-tools").length);
    for (const order of [[quiet, loud], [loud, quiet]]) {
      const l = await new SkillInventory({ home }).list(order.map((at) => agent(at === loud ? "loud" : "quiet", "claude-code", at)));
      expect(Object.fromEntries(row(l, "same").versions.map((v) => [v.agents.join(), v.signals.includes("tools")]))).toEqual({ quiet: false, loud: true });
    }
  });
  it("a linked and a real copy under one name are two versions, and only the real one can be read", async () => {
    const real = join(top, "real"), away = join(top, "away"); put(join(real, ".claude/skills/browser/SKILL.md"), md("browser")); put(join(top, "else/SKILL.md"), md("browser"));
    mkdirSync(join(away, ".claude/skills"), { recursive: true }); symlinkSync(join(top, "else"), join(away, ".claude/skills/browser"));
    const both = [agent("real", "claude-code", real), agent("away", "claude-code", away)];
    for (const agents of [both, [...both].reverse()]) {
      const one = new SkillInventory({ home }), k = row(await one.list(agents), "browser");
      expect(Object.fromEntries(k.versions.map((v) => [v.agents.join(), v.linked]))).toEqual({ real: false, away: true });
      expect(k.differs).toBe(true);
      expect((await one.text(agents, k.id, k.versions.find((v) => !v.linked)!.hash)).ok).toBe(true);
      expect((await one.text(agents, k.id, k.versions.find((v) => v.linked)!.hash)).ok).toBe(false);
    }
    expect(row(await new SkillInventory({ home }).list([both[1]!]), "browser").differs).toBe(false);   // never read: nothing is said about its text
  });
  it("the same name on the computer: Claude Code uses that one, Kiro and Grok the agent's own, and nothing is claimed for Codex", async () => {
    for (const p of [".claude", ".kiro", ".grok", ".agents"]) { put(join(home, p, "skills/x/SKILL.md"), md("x", "", "Computer.\n")); put(join(dir, p, "skills/x/SKILL.md"), md("x", "", "Own.\n")); }
    const one = async (backend: string) => { const l = await inv.list([agent("a", backend)]); return [row(l, "x", "agent").hiddenFor, row(l, "x", "computer").ownFor]; };
    expect(await one("claude-code")).toEqual([["a"], []]); expect(await one("kiro-cli")).toEqual([[], ["a"]]);
    expect(await one("grok")).toEqual([[], ["a"]]); expect(await one("codex")).toEqual([[], []]);
  });
  it("an agent that cannot be read is named with the reason, never shown as having none", async () => {
    const l = await inv.list([agent("win", "codex", "C:\\work", { remote: "windows" }), agent("far", "codex", dir, { remote: "other" }), agent("gone", "codex", join(top, "nowhere")), agent("rel", "codex", "work")]);
    expect(l.unread).toEqual([{ agent: "win", reason: "windows" }, { agent: "far", reason: "other" }, { agent: "gone", reason: "no_folder" }, { agent: "rel", reason: "no_folder" }]);
  });
  it("Codex: its own personal folder counts, and a skill inside another one's folder is one of its own; not so for Claude Code", async () => {
    for (const root of [".agents/skills", ".claude/skills"]) for (const at of ["outer", "outer/inner", "outer/inner/deep", "outer/.hid", "group/lone"]) put(join(dir, root, at, "SKILL.md"), md(at.split("/").pop()!));
    put(join(home, ".codex/skills/personal/SKILL.md"), md("personal")); put(join(home, ".codex/skills/.system/imagegen/SKILL.md"), md("imagegen"));
    const codex = await inv.list([agent("c", "codex")]);
    expect(codex.skills.map((k) => [k.name, k.source, k.versions[0]!.folders[0]])).toEqual([["deep", "agent", ".agents/skills/outer/inner/deep"], ["inner", "agent", ".agents/skills/outer/inner"], ["lone", "agent", ".agents/skills/group/lone"], ["outer", "agent", ".agents/skills/outer"], ["personal", "computer", "~/.codex/skills/personal"]]);
    const inner = row(codex, "inner"); expect(await inv.text([], inner.id, inner.versions[0]!.hash)).toMatchObject({ ok: true, text: expect.stringContaining("name: inner") });
    expect((await new SkillInventory({ home }).list([agent("a")])).skills.map((k) => k.name)).toEqual(["outer"]);
  });
  it("a folder that two tools share is read for each by its own rule, whichever comes first", async () => {
    for (const at of ["outer", "outer/inner"]) put(join(dir, ".agents/skills", at, "SKILL.md"), md(at.split("/").pop()!));
    for (const order of [["codex", "antigravity"], ["antigravity", "codex"]]) {
      const l = await new SkillInventory({ home }).list(order.map((b) => agent(b, b)));
      expect(row(l, "outer").versions[0]!.agents.slice().sort()).toEqual(["antigravity", "codex"]); expect(row(l, "inner").versions[0]!.agents).toEqual(["codex"]);
    }
  });
  it("git decides for a skill inside another one too, by its own file", async () => {
    execFileSync("git", ["-C", dir, "init", "-q"]); for (const at of ["outer", "outer/inner"]) put(join(dir, ".agents/skills", at, "SKILL.md"), md(at.split("/").pop()!));
    execFileSync("git", ["-C", dir, "add", ".agents/skills/outer/inner/SKILL.md"]);
    const l = await inv.list([agent("c", "codex")]); expect([row(l, "inner").source, row(l, "outer").source]).toEqual(["project", "agent"]);
  });
  it("every AI tool AgEnD runs has its folders", () => {
    expect(Object.keys(SKILL_PLACES).sort()).toEqual(["antigravity", "claude-code", "codex", "grok", "kiro-cli", "muse", "opencode", "opencode2"]);
  });
});

describe("what a skill can do beyond its words", () => {
  const cases: Array<[string, string, string[]]> = [
    ["plain", md("a"), []],
    ["a command on load", md("a", "", "Now: !`date`\n"), ["onload"]],
    ["a block run on load", md("a", "", "```!\ndate\n```\n"), ["onload"]],
    ...["- ```!\n  date\n  ```\n", "1. ```!\n   date\n   ```\n", "Run ```!\ndate\n```\n", "Run ```!date``` now\n", "> ```!\n> date\n> ```\n", "````!\ndate\n````\n", "<!-- !`date` -->\n", "```text\n!`date`\n```\n"]
      .map((body): [string, string, string[]] => [`a command Claude Code runs on load: ${JSON.stringify(body)}`, md("a", "", body), ["onload"]]),
    ["ordinary code", md("a", "", "Wow! `date`\n\n```sh\ndate\n```\n"), []],
    ["tools", md("a", "allowed-tools: Bash\n"), ["tools"]],
    ["a key over two lines", md("a", "? allowed-tools\n: Bash\n"), ["tools"]],
    ["a quoted key", md("a", '"allowed-tools": Bash\n'), ["tools"]],
    ["an underscore and capitals", md("a", "Allowed_Tools: Bash\n"), ["tools"]],
    ["a header in braces", "---\n{name: a, hooks: {Stop: []}}\n---\nx", ["hooks"]],
    ["a header the parser refuses", "---\nname: [a\nhooks: x\nallowed-tools: Bash\n---\nx", ["hooks", "tools"]],
    ["Windows line ends and a byte mark", "\uFEFF---\r\nname: a\r\nhooks: x\r\n---\r\nx", ["hooks"]],
    ["a header that never ends", "---\nname: a\nallowed-tools: Bash\n", ["tools"]],
    ["an unknown field", md("a", "model: big\n"), ["other"]],
    ["AgEnD's own field", md("a", "roles: [worker]\n"), []],
  ];
  it.each(cases)("%s", (_what, text, want) => expect([...textSignals(text)].sort()).toEqual([...want].sort()));
  it("scripts, a plugin, a second skill in a dot folder and Codex's dependencies count for the whole skill", async () => {
    const at = (n: string) => join(dir, ".claude/skills", n);
    for (const n of ["script", "exec", "plugin", "nested", "codex", "server", "pictures"]) put(join(at(n), "SKILL.md"), md(n));
    put(join(at("script"), "run.py"), "print()\n"); put(join(at("exec"), "notes.md"), "x\n"); chmodSync(join(at("exec"), "notes.md"), 0o755);
    put(join(at("plugin"), ".claude-plugin/plugin.json"), "{}"); put(join(at("nested"), ".more/skills/b/SKILL.md"), md("b", "hooks: x\n"));
    put(join(at("codex"), "agents/openai.yaml"), "dependencies:\n  tools: []\n"); put(join(at("server"), "agents/openai.yaml"), "dependencies:\n  tools:\n    - type: \"mcp\"\n      value: \"x\"\n"); put(join(at("pictures"), "a.png"), "x"); put(join(at("pictures"), "LICENSE"), "x");
    const l = await inv.list([agent("a")]);
    expect(Object.fromEntries(l.skills.map((k) => [k.name, k.versions[0]!.signals]))).toEqual({ script: ["scripts"], exec: ["scripts"], plugin: ["plugin"], nested: ["hooks"], codex: ["other"], server: ["server"], pictures: [] });
  });
  const mcp = 'dependencies:\n  tools:\n    - type: "mcp"\n      value: "issues"\n', words = 'interface:\n  short_description: "Has no dependencies and works without MCP"\n';
  it.each<[string, string, "server" | "other" | null]>([
    ["a named MCP server", mcp, "server"], ["one among others, in capitals", 'dependencies:\n  tools:\n    - type: env_var\n      value: TOKEN\n    - {type: MCP, value: issues}\n', "server"],
    ["words about MCP only", words, null], ["an empty list beside words about MCP", `${words}dependencies:\n  tools: []\n`, "other"], ["a comment about MCP", '# dependencies: mcp\ninterface:\n  display_name: "x"\n', null],
    ["another kind that mentions MCP", 'dependencies:\n  tools:\n    - type: env_var\n      value: MCP_TOKEN\n      description: for the mcp server\n', "other"], ["an MCP entry without a name", "dependencies:\n  tools:\n    - type: mcp\n", "other"],
    ["dependencies of another shape", "dependencies: mcp\n", "other"], ["empty dependencies", "dependencies:\n", "other"], ["a file that does not parse", "dependencies: [mcp\n  x: }", "other"], ["a list instead of a map", "- type: mcp\n", "other"], ["an empty file", "", null],
  ])("Codex's openai.yaml: %s", (_what, yaml, want) => expect(dependencySignal(yaml)).toBe(want));
  it("the header's name is kept when it differs from the folder", async () => {
    put(join(dir, ".claude/skills/excel/SKILL.md"), md("excel-reader"));
    expect(row(await inv.list([agent("a")]), "excel").versions[0]!.header).toBe("excel-reader");
    expect(readHeader("no header at all")).toMatchObject({ name: null, description: "" });
  });
});

describe("hostile folders", () => {
  it("never follows a link: a skill, its SKILL.md, a file in it, the folder itself or one above it", async () => {
    const out = join(top, "outside"); put(join(out, "SKILL.md"), md("outside", "", "OUTSIDE\n")); put(join(out, "deep/SKILL.md"), md("deep", "hooks: x\n"));
    const s = join(dir, ".claude/skills"); mkdirSync(join(s, "file"), { recursive: true });
    symlinkSync(out, join(s, "whole")); symlinkSync(join(out, "SKILL.md"), join(s, "file/SKILL.md"));
    put(join(s, "part/SKILL.md"), md("part")); symlinkSync(join(out, "deep"), join(s, "part/more"));
    const l = await inv.list([agent("a")]);
    expect(l.skills.map((k) => [k.name, k.versions[0]!.linked])).toEqual([["file", false], ["part", false], ["whole", true]]);
    // Its SKILL.md alone is the link: a tool still loads that skill, so it is listed, and nothing is claimed about the text.
    expect(row(l, "file")).toMatchObject({ description: "", differs: false, versions: [{ files: ["SKILL.md"], signals: [], withheld: { reason: "link" }, changed: null }] });
    expect(await inv.text([], row(l, "file").id, row(l, "file").versions[0]!.hash)).toEqual({ ok: false, reason: "withheld" });
    expect(row(l, "whole")).toMatchObject({ description: "", versions: [{ files: [], signals: [], agents: ["a"] }] });
    expect(row(l, "part").versions[0]!.signals).toEqual(["scripts"]);
    expect(await inv.text([], row(l, "whole").id, row(l, "whole").versions[0]!.hash)).toMatchObject({ ok: false });
    const b = join(top, "b"); mkdirSync(join(b, ".agents"), { recursive: true }); symlinkSync(s, join(b, ".agents/skills"));
    const c = join(top, "c"); mkdirSync(c); symlinkSync(join(dir, ".claude"), join(c, ".claude"));
    const two = await inv.list([agent("b", "codex", b), agent("c", "claude-code", c)]);
    expect(two.skills).toEqual([]); expect(two.linkedFolders).toEqual([".agents/skills", ".claude/skills"]);
  });
  it("a pipe named SKILL.md does not hang the list, and is said to be unread", async () => {
    mkdirSync(join(dir, ".claude/skills/pipe"), { recursive: true }); execFileSync("mkfifo", [join(dir, ".claude/skills/pipe/SKILL.md")]);
    put(join(dir, ".claude/skills/ok/SKILL.md"), md("ok")); execFileSync("mkfifo", [join(dir, ".claude/skills/ok/in")]);
    expect((await inv.list([agent("a")])).skills.map((k) => [k.name, k.versions[0]!.signals])).toEqual([["ok", ["scripts"]], ["pipe", ["scripts"]]]);
    expect(row(await inv.list([agent("a")]), "pipe").versions[0]!.withheld).toEqual({ reason: "unreadable" });
  }, 5000);
  it("SKILL.md in another case counts, a folder of that name does not", async () => {
    put(join(dir, ".claude/skills/low/skill.md"), md("low", "allowed-tools: Bash\n")); put(join(dir, ".claude/skills/none/SKILL.md/x.md"), "x"); put(join(dir, ".claude/skills/plain/notes.md"), "x");
    mkdirSync(join(dir, ".claude/skills/lowlink")); symlinkSync(join(dir, ".claude/skills/low/skill.md"), join(dir, ".claude/skills/lowlink/Skill.md"));
    const l = await inv.list([agent("a")]), low = row(l, "low");
    expect(l.skills.map((k) => [k.name, k.versions[0]!.signals, k.versions[0]!.withheld])).toEqual([["low", ["tools"], null], ["lowlink", [], { reason: "link" }]]);
    expect(await inv.text([], low.id, low.versions[0]!.hash)).toMatchObject({ ok: true, text: expect.stringContaining("name: low") });
  });
  it("withholds the whole text, the description and the name inside when a line looks like a key", async () => {
    const key = "ghp_" + "a1B2".repeat(9);
    put(join(dir, ".claude/skills/a/SKILL.md"), md("a", "", `Line\nuse ${key}\n`));
    put(join(dir, ".claude/skills/b/SKILL.md"), `---\nname: ${key}\ndescription: use ${key}\n---\nx`);
    put(join(dir, ".claude/skills/c/SKILL.md"), md("c", "", `use ${key.slice(0, 9)}\u200b${key.slice(9)}\n`));
    const l = await inv.list([agent("x")]);
    expect(l.skills.map((k) => k.versions[0]!.withheld)).toEqual([{ reason: "secret", line: 7 }, { reason: "secret", line: 2 }, { reason: "secret", line: 6 }]);
    expect(JSON.stringify(l)).not.toContain(key.slice(0, 9));
    for (const k of l.skills) expect(await inv.text([], k.id, k.versions[0]!.hash)).toEqual({ ok: false, reason: "withheld" });
  });
  it("a name that itself looks like a key is not shown: a skill's, a folder's or a file's", async () => {
    const key = "ghp_" + "a1B2".repeat(9); put(join(dir, `.claude/skills/${key}/SKILL.md`), md("a")); put(join(dir, `.claude/skills/${key}/${key}.md`), "x");
    const l = await inv.list([agent("a")]);
    expect(l.skills[0]).toMatchObject({ name: "[…]", versions: [{ folders: ["[…]"], files: ["SKILL.md"], hiddenFiles: 1 }] }); expect(JSON.stringify(l)).not.toContain(key);
  });
  it("files with private names are counted, not named; .git is left alone", async () => {
    const s = join(dir, ".claude/skills/a"); put(join(s, "SKILL.md"), md("a")); put(join(s, ".env"), "X=1"); put(join(s, "keys/id_rsa"), "x"); put(join(s, ".git/config"), "x"); put(join(s, "guide.md"), "x");
    expect(row(await inv.list([agent("a")]), "a").versions[0]).toMatchObject({ files: ["SKILL.md", "guide.md"], hiddenFiles: 2 });
  });
  it("invisible and direction-changing characters are spelled out in every shown text", async () => {
    expect(plainText("a\u202eb\u200b\r\nc\td\u0007\u{e0041}")).toBe("a[U+202E]b[U+200B]\nc\td[U+0007][U+E0041]");
    put(join(dir, ".claude/skills/a\u202eb/SKILL.md"), "---\nname: n\u200b\ndescription: d\u202e e\n---\nt\u2066\n"); put(join(dir, ".claude/skills/a\u202eb/f\u202eg.md"), "x");
    const l = await inv.list([agent("a")]), k = l.skills[0]!;
    expect([k.name, k.description, k.versions[0]!.header, k.versions[0]!.files]).toEqual(["a[U+202E]b", "d[U+202E] e", "n[U+200B]", ["SKILL.md", "f[U+202E]g.md"]]);
  });
  it("limits: skills per agent, files, depth and size, each cut reported", async () => {
    const s = join(dir, ".claude/skills");
    for (let i = 0; i < SKILL_LIMITS.perAgent + 5; i++) put(join(s, `s${String(i).padStart(3, "0")}/SKILL.md`), md("s"));
    const l = await inv.list([agent("a")]);
    expect(l.skills.length).toBe(SKILL_LIMITS.perAgent); expect(l.unread).toEqual([{ agent: "a", reason: "too_many" }]);
    const big = join(top, "big"), b = join(big, ".claude/skills"); mkdirSync(big);
    put(join(b, "large/SKILL.md"), md("large", "allowed-tools: Bash\n", "x".repeat(SKILL_LIMITS.textBytes))); put(join(b, "many/SKILL.md"), md("many")); for (let i = 0; i < SKILL_LIMITS.files + 1; i++) put(join(b, `many/f${i}.md`), "x");
    put(join(b, "deep/SKILL.md"), md("deep")); put(join(b, `deep/${"d/".repeat(SKILL_LIMITS.depth + 2)}x.md`), "x");
    const v = (await inv.list([agent("b", "claude-code", big)])).skills.map((k) => [k.name, k.versions[0]!.cut, k.versions[0]!.withheld]);
    expect(v).toEqual([["deep", true, null], ["large", false, { reason: "too_large" }], ["many", true, null]]);
    expect(row(await inv.list([agent("b", "claude-code", big)]), "large").versions[0]!.signals).toEqual(["tools"]);   // too long to show, not to warn about
  }, 20_000);
});

describe("one skill's text", () => {
  it("is the listed one or refused as changed; an unknown skill is not found", async () => {
    const f = join(dir, ".claude/skills/a/SKILL.md"); put(f, md("a"));
    const k = row(await inv.list([agent("a")]), "a"), hash = k.versions[0]!.hash;
    expect(await inv.text([agent("a")], k.id, hash)).toEqual({ ok: true, text: md("a") });
    expect(await inv.text([agent("a")], "../a", hash)).toEqual({ ok: false, reason: "not_found" });
    expect(await inv.text([agent("a")], k.id, "0")).toEqual({ ok: false, reason: "changed" });
    appendFileSync(f, "more\n");
    expect(await inv.text([agent("a")], k.id, hash)).toEqual({ ok: false, reason: "changed" });
    expect(await new SkillInventory({ home }).text([agent("a")], k.id, hash)).toEqual({ ok: false, reason: "changed" });
  });
  it("a second refresh joins the one that runs", async () => {
    put(join(dir, ".claude/skills/a/SKILL.md"), md("a"));
    const [x, y] = await Promise.all([inv.list([agent("a")]), inv.list([agent("a")])]);
    expect(x).toBe(y); expect(await inv.list([agent("a")])).not.toBe(x);
  });
});
