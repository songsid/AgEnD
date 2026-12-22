/**
 * The daily upstream-CLI precheck (scripts/manual/cli-upstream-precheck/):
 * - manifest.json is what the detectors' source says now — a detector literal added, changed or removed in src/ without
 *   rebuilding it fails here;
 * - precheck.py cannot run anything or reach the network (no such import), and its verdict follows its rules on small
 *   synthetic artifacts in every format it reads (a file, a .tgz, a .zip, a gzip file, a directory).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { MANIFEST_PATH, SURFACES, buildManifest, dedupeLiterals, declarationNames, literalsOf, manifestKeys, regexRuns, surfaceOf, type Manifest } from "../scripts/manual/cli-upstream-precheck/build-manifest.js";

const DIR = join(process.cwd(), "scripts/manual/cli-upstream-precheck");
const PRECHECK = join(DIR, "precheck.py");
const BACKENDS = ["agy", "claude", "codex", "grok", "kiro-cli", "muse", "opencode"];
const committed = (): Manifest => JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));

describe("manifest.json is the detectors' source (drift)", () => {
  it("matches what the source produces now — rebuild with build-manifest.ts when this fails", () => {
    expect(manifestKeys(committed())).toEqual(manifestKeys(buildManifest()));
  });
  it("a manifest that lost a retired mark is stale too (the mark changes what precheck reports)", () => {
    const stripped = structuredClone(committed());
    for (const l of stripped.backends["kiro-cli"]!.literals) delete (l as { retiredAfter?: string }).retiredAfter;
    expect(manifestKeys(stripped)).not.toEqual(manifestKeys(buildManifest()));
  });
  it("a detector literal the source has and the manifest lacks is caught", () => {
    const m = committed();
    const without = structuredClone(m);
    without.backends.claude!.literals = without.backends.claude!.literals.filter((l) => l.text !== "Do you want to proceed");
    expect(manifestKeys(without)).not.toEqual(manifestKeys(buildManifest()));
  });
  it("watches both OpenCode packages independently with the same pane detectors", () => {
    const m = committed();
    expect(m.channels?.opencode).toEqual({ package: "opencode-ai", backend: "opencode" });
    expect(m.channels?.opencode2).toEqual({ package: "@opencode/cli", backend: "opencode" });
    expect(manifestKeys({ ...m, channels: {} })).not.toEqual(manifestKeys(m));
    const dir = scratch();
    const old = join(dir, "old.bin"), next = join(dir, "new.bin");
    writeFileSync(old, "Ask anything" + pad(8192));
    writeFileSync(next, "No prompt" + pad(8192));
    const check = (channel: string) => execFileSync("python3", ["-I", PRECHECK, channel, old, next], { encoding: "utf8" });
    const one = check("opencode"), two = check("opencode2");
    expect(two).toContain("precheck opencode2 (");
    expect(two).toContain("Ask anything");
    expect(two.replace("precheck opencode2 (", "precheck opencode (")).toEqual(one);
  });
  it("covers all seven backends, each with literals on its known surfaces", () => {
    const m = committed();
    expect(Object.keys(m.backends).sort()).toEqual(BACKENDS);
    for (const b of BACKENDS) {
      expect(m.backends[b]!.literals.length, b).toBeGreaterThanOrEqual(10);
      for (const l of m.backends[b]!.literals) expect(SURFACES, `${b} ${l.text}`).toContain(l.surface);
    }
  });
  it.each([
    ["claude", "Do you want to proceed", "approval"],
    ["claude", "Yes, I trust this folder", "trust"],
    ["claude", "Resume from summary", "resume"],
  ])("%s has %j on its %s surface (read from a regex)", (b, text, surface) => {
    const l = committed().backends[b]!.literals.find((x) => x.text === text);
    expect([l?.surface, l?.kind]).toEqual([surface, "regex"]);
  });
  it("keeps the policy picker's fixed title and footer after extracting its helper", () => {
    const literals = committed().backends.codex!.literals;
    for (const text of ["You can choose a rewrite to start a new chat with your earlier context:", "enter select · esc back"]) {
      expect(literals.some(l => l.file === "src/backend/codex-policy-recourse.ts" && l.surface === "dialog" && l.text === text), text).toBe(true);
    }
  });
  it("never keeps AgEnD's own words: entry descriptions/messages, t() and logger arguments", () => {
    const all = Object.values(committed().backends).flatMap((v) => v.literals);
    const claude = readFileSync(join(process.cwd(), "src/backend/claude-code.ts"), "utf8");
    const own = [...claude.matchAll(/description:\s*"([^"]{12,})"/g)].map((m) => m[1]!);
    expect(own.length).toBeGreaterThan(3);
    for (const d of own) expect(all.some((l) => l.text === d), d).toBe(false);
  });
});

describe("the regex reader", () => {
  it.each([
    [String.raw`^[ \t]*[❯›][ \t]*1\.[ \t]*Resume from summary \((?:instant, )?recommended\)`, ["Resume from summary"]],
    [String.raw`^[ \t]*Do you want to proceed\?[ \t]*$`, ["Do you want to proceed"]],
    [String.raw`No, maybe later with \/terminal-setup`, ["No, maybe later with /terminal-setup"]],
    [String.raw`colou?r is here now`, ["r is here now"]],
    [String.raw`(?<name>x) Yes, I trust this folder|Esc to cancel`, ["Yes, I trust this folder", "Esc to cancel"]],
    // #1575 review: required whitespace is a space; machine codes are kept on their own.
    [String.raw`no\s+device\s+registration found for token`, ["no device registration found for token"]],
    [String.raw`unexpected\s+status\s+401\b`, ["unexpected status 401"]],
    [String.raw`error.*authentication|UNAUTHENTICATED`, ["UNAUTHENTICATED"]],
    [String.raw`(?:invalid_api_key|authentication_error)`, ["invalid_api_key", "authentication_error"]],
    [String.raw`optional\s*space here`, ["space here"]],
  ])("%s → %j", (src, runs) => { expect(regexRuns(src)).toEqual(runs); });
  it("names a surface from the declaration when sources.json does not", () => {
    expect([surfaceOf(["TRUST_TITLE"]), surfaceOf(["getErrorPatterns"]), surfaceOf(["x"], { x: "exit" }), surfaceOf(["helper"])])
      .toEqual(["trust", "error", "exit", "other"]);
  });
});

describe("the manifest holds the detectors AgEnD really runs (#1575 review P1-1)", () => {
  it.each([
    ["kiro-cli", "no device registration found for token"],   // new RegExp("…|…" + "…")
    ["codex", "invalid_api_key"],                               // new RegExp(String.raw`…${…}…`)
    ["codex", "invalid api key"],
    ["claude", "Login failed: Request failed with status code 400"],   // LOGIN_FLOWS["claude-code"]
    ["agy", "UNAUTHENTICATED"],                                 // a machine code in a regex
  ])("%s: %j", (b, text) => {
    expect(committed().backends[b]!.literals.some((l) => l.text === text)).toBe(true);
  });
  it("reads every string inside RegExp(…) as regex source: plain, concatenated, templated and String.raw", () => {
    const src = [
      'const A = new RegExp("Esc to cancel\\\\.");',
      'const B = new RegExp("Press any key " + "to continue\\\\.");',
      'const C = new RegExp(`Login failed\\\\. ${X} try again later`);',
      'const D = new RegExp(String.raw`Sign in\\s+required\\.`);',
      'const E = "Plain screen text here";',
    ].join("\n");
    const texts = literalsOf({ file: "src/inline.ts" }, src).map((l) => `${l.kind}:${l.text}`).sort();
    expect(texts).toEqual(["regex:Esc to cancel", "regex:Login failed", "regex:Press any key", "regex:Sign in required", "regex:to continue", "regex:try again later", "string:Plain screen text here"]);
  });
  it("leaves out the names AgEnD gives its own dialogs (a helper's name/key/description argument)", () => {
    const all = Object.values(committed().backends).flatMap((v) => v.literals.map((l) => l.text));
    for (const own of ["Claude Bypass Permissions warning", "Claude workspace trust dialog", "Kiro V3 ease-in prompt"]) expect(all, own).not.toContain(own);
  });
  it("every declaration sources.json names exists in its file (a typo would silently select nothing)", () => {
    const sources = JSON.parse(readFileSync(join(DIR, "sources.json"), "utf8")) as { backends: Record<string, Array<{ file: string; symbols?: string[]; exclude?: string[]; surfaces?: Record<string, string> }>> };
    const missing: string[] = [];
    for (const [b, entries] of Object.entries(sources.backends)) for (const e of entries) {
      const names = declarationNames(e.file);
      for (const n of [...(e.symbols ?? []), ...Object.keys(e.surfaces ?? {})]) if (!names.has(n)) missing.push(`${b} ${e.file} ${n}`);
    }
    expect(missing).toEqual([]);
  });
});

describe("precheck.py compares prompt-like strings as a release would show them", () => {
  it.each([
    ["minified names inside ${…} are not compared", "retrying in ${(Pe/1000).toFixed(1)}s", "retrying in ${}s"],
    ["the string ends at a control byte", "Do you want to proceed?\u0001next", "Do you want to proceed?"],
    ["nothing else is cut (a product name stays whole)", "Do you want to connect to GitHub?", "Do you want to connect to GitHub?"],
  ])("%s", (_label, raw, key) => {
    const out = execFileSync("python3", ["-I", "-c", `import sys; sys.argv=["x"]; sys.path.insert(0, ${JSON.stringify(DIR)}); import precheck; print(precheck.normalize(sys.stdin.buffer.read()))`], { input: raw, encoding: "utf8" });
    expect(out.trimEnd()).toBe(key);
  });
});

describe("precheck.py is static by construction", () => {
  it("imports nothing that runs a program or opens a connection", () => {
    const src = readFileSync(PRECHECK, "utf8");
    expect(src.match(/^\s*(?:import|from)\s+(\S+)/gm)!.map((l) => l.trim().split(/\s+/)[1]).sort())
      .toEqual(["bisect", "io", "json", "os", "re", "sys", "tarfile", "zipfile", "zlib"]);
    expect(src).not.toMatch(/subprocess|socket|urllib|http\.|os\.system|os\.exec|os\.spawn|popen|ctypes|extractall|\.extract\(|__import__|eval\(|exec\(/);
  });
});

// ── the verdict, on synthetic artifacts ──

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-precheck-")); dirs.push(d); return d; };
const LITS = [
  { text: "Do you trust the files in this folder", kind: "string", surface: "trust", file: "src/x.ts", line: 1, symbol: "TRUST" },
  { text: "esc to interrupt now", kind: "regex", surface: "idle-busy", file: "src/x.ts", line: 2, symbol: "getBusyPattern" },
  { text: "Rate limited, retrying soon", kind: "regex", surface: "error", file: "src/x.ts", line: 3, symbol: "getErrorPatterns" },
  { text: "Only AgEnD says this sentence", kind: "string", surface: "other", file: "src/x.ts", line: 4, symbol: "helper" },
];
function manifestFile(d: string): string {
  const p = join(d, "manifest.json");
  writeFileSync(p, JSON.stringify({ format: 1, source: "test", backends: { fake: { literals: LITS } } }));
  return p;
}
const pad = (n: number) => "\0".repeat(n);
const OLD = `head${pad(10)}Do you trust the files in this folder${pad(10)}esc to interrupt now${pad(10)}Rate limited, retrying soon${pad(10)}esc to interrupt now${pad(8000)}tail`;
function run(old: string, neu: string, m: string, extra: string[] = []): { verdict: string; out: string; status: number | null } {
  const r = spawnSync("python3", ["-I", PRECHECK, "fake", old, neu, "--manifest", m, ...extra], { encoding: "utf8" });
  return { verdict: r.stdout.trim().split("\n").at(-1)!, out: r.stdout, status: r.status };
}
function pair(neu: string): { verdict: string; out: string } {
  const d = scratch();
  writeFileSync(join(d, "old.bin"), OLD);
  writeFileSync(join(d, "new.bin"), neu);
  return run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d));
}

describe("precheck.py's verdict", () => {
  it("the same text: NONE (the literal only AgEnD has is not the CLI's, so its absence is nothing)", () => {
    expect(pair(OLD).verdict).toBe("PRECHECK: NONE");
  });
  it("a detector literal the old release had is gone: MAJOR, naming it and its surface", () => {
    const r = pair(OLD.replace("Rate limited, retrying soon", "Rate limit hit, retrying"));
    expect(r.verdict).toBe("PRECHECK: MAJOR");
    expect(r.out).toMatch(/REASON: 1 detector literal\(s\) missing: \[error\] "Rate limited, retrying soon"/);
    expect(r.out.trim().split("\n").at(-2)).toMatch(/^BASIS: hard=[1-9]\d*; hinted=\d+$/);
    expect(r.out).toContain("BASIS-DETAIL: missing 1,");
  });
  it("a literal sources.json marks retired upstream is expected to go: listed, not a finding (NONE when nothing else changed)", () => {
    const d = scratch(), m = join(d, "manifest.json");
    writeFileSync(m, JSON.stringify({ format: 1, source: "test", backends: { fake: { literals: LITS.map(l => l.symbol === "getErrorPatterns" ? { ...l, retiredAfter: "1.2.3" } : l) } } }));
    writeFileSync(join(d, "old.bin"), OLD); writeFileSync(join(d, "new.bin"), OLD.replace("Rate limited, retrying soon", pad(27)));
    const r = run(join(d, "old.bin"), join(d, "new.bin"), m);
    expect(r.out).toContain("MISSING (in old, not in new): 0");
    expect(r.out).toMatch(/RETIRED UPSTREAM \(expected[^)]*\): 1\n  \[error\] 1 -> 0  "Rate limited, retrying soon" .*last in 1\.2\.3\)/);
    expect(r.out.trim().split("\n").at(-2)).toBe("BASIS: hard=0; hinted=0");
    expect(r.verdict).toBe("PRECHECK: NONE");
  });
  it("a numbered option literal (\"3. Stay\") counts only as its own row, never inside a version number (M-5007)", () => {
    const d = scratch(), m = join(d, "manifest.json");
    const stay = { text: "3. Stay", kind: "regex", surface: "exit", file: "src/x.ts", line: 5, symbol: "exitPrompt" };
    writeFileSync(m, JSON.stringify({ format: 1, source: "test", backends: { fake: { literals: [...LITS, stay] } } }));
    // 2.1.353's updater line held the bytes "3. Stay"; 2.1.354's says "4. Stay". Not the exit prompt's row either time.
    const updater = (v: string) => `may check updates less strictly than ${v}. Staying on ${v}.`;
    writeFileSync(join(d, "old.bin"), `${OLD}${pad(10)}${updater("2.1.353")}`);
    writeFileSync(join(d, "new.bin"), `${OLD}${pad(10)}${updater("2.1.354")}`);
    const versionOnly = run(join(d, "old.bin"), join(d, "new.bin"), m);
    expect(versionOnly.out).toContain("MISSING (in old, not in new): 0");
    expect(versionOnly.verdict).toBe("PRECHECK: NONE");
    // A real "3. Stay" row (after a space, a newline or the pool's own separator) still counts, and its loss is MAJOR.
    writeFileSync(join(d, "old.bin"), `${OLD}${pad(10)}  3. Stay${pad(10)}`);
    writeFileSync(join(d, "new.bin"), `${OLD}${pad(10)}  9. Leave${pad(10)}`);
    const lost = run(join(d, "old.bin"), join(d, "new.bin"), m);
    expect(lost.out).toMatch(/REASON: 1 detector literal\(s\) missing: \[exit\] "3\. Stay"/);
    expect(lost.verdict).toBe("PRECHECK: MAJOR");
  });
  it("the manifest carries sources.json's retired marks: kiro's V2→V3 ease-in after 3.0.0, its deleted Classic harness after 3.5.0", () => {
    const kiro = (JSON.parse(readFileSync(join(process.cwd(), "scripts/manual/cli-upstream-precheck/manifest.json"), "utf8")) as { backends: Record<string, { literals: { text: string; symbol: string; retiredAfter?: string; embeddedIn?: string }[] }> }).backends["kiro-cli"]!.literals;
    const at = (v: string) => kiro.filter(l => l.retiredAfter === v);
    expect(at("3.0.0").length).toBeGreaterThan(0);
    expect(at("3.0.0").every(l => /^KIRO_V3_EASE_IN(?:_V2_USER)?\./.test(l.symbol))).toBe(true);
    // M-3752: 3.6.0 deleted the legacy/Classic (v1) harness; exactly these 15 texts went with it (leader D1).
    expect(at("3.5.0").map(l => l.text).sort()).toEqual(["/agent swap ", "Authentication expired - please log in again", "Classic is being deprecated with the Kiro CLI 3.0",
      "Kiro is having trouble responding right now", "Kiro rate limit reached", "Please wait a moment and try again", "Remind me later", "Request quota exceeded",
      "Switch to V3 and upgrade my agent configs", "The limits reset on", "This will erase the conversation history", "Your login session has expired. Please log in again using",
      "having trouble responding", "q_prompt", "request limit reached"].sort());
    expect(kiro.filter(l => l.retiredAfter && !["3.0.0", "3.5.0"].includes(l.retiredAfter))).toEqual([]);
    // A per-text mark leaves the declaration's other text live (the Classic nudge's option 3.6.0 never had is not retired).
    expect(kiro.find(l => l.text === "Switch to 3.0 and upgrade my agent configs")?.retiredAfter).toBeUndefined();
    // M-3752 (leader D2): the six texts 3.6.0 still has only inside its zstd-framed tui.js / engine tar are embedded-only.
    expect(kiro.filter(l => l.embeddedIn).map(l => [l.text, l.embeddedIn]).sort()).toEqual([["Completed in", "tui.js"], ["Select model", "tui.js"], ["bearer token", "engine tar"],
      ["is ambiguous", "tui.js + engine tar"], ["type to search", "tui.js"], ["using tool", "tui.js"]].sort());
    expect(kiro.find(l => l.text === "Error: Session id")?.embeddedIn).toBeUndefined();
  });
  it("a per-text retired / embedded map marks only the texts it names; a release string marks the whole declaration", () => {
    const entry = { file: "src/backend/k-fixture.ts", retired: { K: { "The old harness said goodbye": "1.0.0" }, WHOLE: "2.0.0" }, embedded: { K: { "The terminal UI says hello": "tui.js" } } };
    const source = `export const K = ["The old harness said goodbye", "The terminal UI says hello", "The plain binary keeps this"];\nexport const WHOLE = ["Every word of it went away"];\n`;
    const got = Object.fromEntries(literalsOf(entry, source).map(l => [l.text, [l.retiredAfter ?? null, l.embeddedIn ?? null]]));
    expect(got).toEqual({ "The old harness said goodbye": ["1.0.0", null], "The terminal UI says hello": [null, "tui.js"],
      "The plain binary keeps this": [null, null], "Every word of it went away": ["2.0.0", null] });
  });
  it("shared text is embedded-only only when every declaration that has it says so", () => {
    const lit = (symbol: string, embeddedIn?: string) => ({ text: "Shared words", kind: "string" as const, surface: "dialog" as const, file: "src/k.ts", line: symbol.length, symbol, ...(embeddedIn ? { embeddedIn } : {}) });
    expect(dedupeLiterals([lit("A", "tui.js"), lit("BB")])[0]!.embeddedIn).toBeUndefined();
    expect(dedupeLiterals([lit("A", "tui.js"), lit("BB", "engine tar")])[0]!.embeddedIn).toBe("tui.js");
  });
  it("an embedded-only literal's plain copy going is listed, not a finding; kiro-cli runs say the zstd frames are not read", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD); writeFileSync(join(d, "new.bin"), OLD.replace("Rate limited, retrying soon", pad(27)));
    for (const backend of ["fake", "kiro-cli"]) {
      const m = join(d, `${backend}.json`);
      writeFileSync(m, JSON.stringify({ format: 1, source: "test", backends: { [backend]: { literals: LITS.map(l => l.symbol === "getErrorPatterns" ? { ...l, embeddedIn: "tui.js" } : l) } } }));
      const r = spawnSync("python3", ["-I", PRECHECK, backend, join(d, "old.bin"), join(d, "new.bin"), "--manifest", m], { encoding: "utf8" });
      expect(r.stdout).toContain("MISSING (in old, not in new): 0");
      expect(r.stdout).toMatch(/EMBEDDED ONLY \([^)]*\): 1\n  \[error\] 1 -> 0  "Rate limited, retrying soon" .*in tui\.js\)/);
      expect(r.stdout.trim().split("\n").at(-2)).toBe("BASIS: hard=0; hinted=0");
      expect(r.stdout.includes("does not read them"), backend).toBe(backend === "kiro-cli");
    }
  });
  it("shared text is retired only when every declaration that has it is (either order); then up to the newest release named", () => {
    const lit = (text: string, symbol: string, retiredAfter?: string) => ({ text, kind: "string" as const, surface: "onboarding" as const, file: "src/k.ts", line: symbol.length, symbol, ...(retiredAfter ? { retiredAfter } : {}) });
    const of = (list: ReturnType<typeof lit>[]) => dedupeLiterals(list).map(l => [l.text, l.symbol, l.retiredAfter ?? null]);
    expect(of([lit("Remind me later", "EASE_IN", "3.0.0"), lit("Remind me later", "NUDGE")])).toEqual([["Remind me later", "EASE_IN", null]]);
    expect(of([lit("Remind me later", "NUDGE"), lit("Remind me later", "EASE_IN", "3.0.0")])).toEqual([["Remind me later", "NUDGE", null]]);
    expect(of([lit("Gone", "A", "2.9.1"), lit("Gone", "BB", "3.0.0"), lit("Gone", "C", "2.10.0")])).toEqual([["Gone", "A", "3.0.0"]]);
    expect(of([lit("Alone", "A", "3.0.0")])).toEqual([["Alone", "A", "3.0.0"]]);
  });
  it("only a count changed: LOOK (M-4652)", () => {
    expect(pair(OLD.replace("tail", `esc to interrupt now${pad(4)}tail`)).verdict).toBe("PRECHECK: LOOK");
  });
  it("a new prompt-like string next to a known detector literal: MAJOR, on that literal's surface", () => {
    const r = pair(OLD.replace("head", `head${pad(4)}Do you want to share this folder with everyone?${pad(4)}`));
    expect(r.verdict).toBe("PRECHECK: MAJOR");
    expect(r.out).toMatch(/\[[a-z,-]*trust[a-z,-]*\] "Do you want to share this folder with everyone\?"/);
  });
  // M-4125: claude 2.1.335's bundled release notes hold "- [VSCode] Fixed the usage limit banner …" as JS text; the sentence
  // is a note, and its line break is the backslash-n escape a minified string holds.
  const NOTE = "- [VSCode] Fixed the usage limit banner in the new look still saying the limit was hit after it had reset, and added a note";
  // A release note is a bullet after a bullet: the line before NOTE is a bullet too (release-note context, see precheck.py).
  const PREV = "- [VSCode] Fixed the trust folder notice";
  it("M-4125: a sentence on a bundled CHANGELOG bullet is a release note, not a prompt: NONE", () => {
    expect(pair(OLD.replace("head", `head\\n${PREV}\\n${NOTE}${pad(4)}`)).verdict).toBe("PRECHECK: NONE");
  });
  it("M-4125: the same bullet after a real newline is a note too: NONE", () => {
    expect(pair(OLD.replace("head", `head\n${PREV}\n${NOTE}${pad(4)}`)).verdict).toBe("PRECHECK: NONE");
  });
  it("M-4125: a question on its own line after a bullet is still a new prompt: MAJOR", () => {
    const r = pair(OLD.replace("head", `head\\n- [VSCode] Fixed the trust folder notice${pad(4)}Do you want to share this folder with everyone?${pad(4)}`));
    expect([r.verdict, /Do you want to share this folder with everyone/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("M-4125: a usage-limit question that is no bullet is still a new prompt: MAJOR", () => {
    expect(pair(OLD.replace("head", `head${pad(4)}Usage limit reached, do you want to wait for it to reset?${pad(4)}`)).verdict).toBe("PRECHECK: MAJOR");
  });
  it("M-4125: the real 2.1.335 excerpt (backslash-n bullets in the bundled notes) is a release note: NONE", () => {
    const real = "\\n- [VSCode] Fixed the Learn Claude Code checklist asking people in Auto mode to switch to Edit automatically, and renamed that step\\n- [VSCode] Fixed the usage limit banner in the new look still saying the limit was hit after it had reset, and added a note to its warning when usage credits are on\\n- [VSCode] Improved how failures show in the new look: failed slash commands";
    expect(pair(OLD.replace("head", `head${real}${pad(4)}`)).verdict).toBe("PRECHECK: NONE");
  });
  it("M-4125: the same bullet in UTF-16 text (after a real newline) is a note too: NONE", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from(`\n${PREV}\n${NOTE}`, "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    expect(run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d)).verdict).toBe("PRECHECK: NONE");
  });
  it("M-4125: a question on its own UTF-16 line after a bullet is still a new prompt: MAJOR", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from("\n- [VSCode] Fixed the trust folder notice\nDo you want to share this folder with everyone?", "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    const r = run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d));
    expect([r.verdict, /Do you want to share this folder with everyone/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  // P2 (Prism): the bullet must start a line, and a release note needs a bullet line before it. Runtime text is a prompt.
  const INLINE = "Run summary - [Terminal] Fixed a problem. Do you want to trust this workspace?";
  const LONE = "- [Terminal] Fixed a problem. Do you want to trust this workspace?";
  it("P2: the bullet shape inside a runtime line (not at its start) is a prompt: MAJOR", () => {
    const r = pair(OLD.replace("head", `head\\n${PREV}\\n${INLINE}${pad(4)}`));
    expect([r.verdict, /Do you want to trust this workspace/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("P2: the same inline runtime text in UTF-16 is a prompt: MAJOR", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from(`\n${PREV}\n${INLINE}`, "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    const r = run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d));
    expect([r.verdict, /Do you want to trust this workspace/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("P2: a bullet line with no release-note context before it is a prompt: MAJOR", () => {
    expect(pair(OLD.replace("head", `head\\n${LONE}${pad(4)}`)).verdict).toBe("PRECHECK: MAJOR");
  });
  it("P2: the same lone bullet in UTF-16 is a prompt: MAJOR", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from(`\n${LONE}`, "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    expect(run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d)).verdict).toBe("PRECHECK: MAJOR");
  });
  // P3 (Prism): one window in both encodings, 400 characters. This note is 264 characters but over 400 UTF-8 bytes:
  // both encodings must read it the same way.
  const CJK = "私".repeat(100);
  const WIDE_PREV = `- [VSCode] Fixed ${CJK} the trust folder notice`;
  const WIDE_NOTE = `- [VSCode] Fixed ${CJK} the usage limit banner in the new look, and added a note when usage credits are on`;
  it("P3: a release note of 264 characters (over 400 UTF-8 bytes) is a note in UTF-8: NONE", () => {
    expect(pair(OLD.replace("head", `head\\n${WIDE_PREV}\\n${WIDE_NOTE}${pad(4)}`)).verdict).toBe("PRECHECK: NONE");
  });
  it("P3: the same release note in UTF-16 is a note too: NONE", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from(`\n${WIDE_PREV}\n${WIDE_NOTE}`, "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    expect(run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d)).verdict).toBe("PRECHECK: NONE");
  });
  // Prism (4a04803dd): NUL and other controls are no line ending. A release note, a NUL and a separate runtime bullet are
  // not one context, so the runtime sentence is a prompt. A CRLF is one line ending. A quote in the line above is no context.
  it("NUL-separated control: a release note, NUL, then a separate runtime bullet is a prompt: MAJOR (UTF-8)", () => {
    const r = pair(OLD.replace("head", `head\\n${PREV}\\n${NOTE}${pad(1)}${LONE}${pad(4)}`));
    expect([r.verdict, /Do you want to trust this workspace/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("NUL-separated control in UTF-16: the same runtime bullet is a prompt: MAJOR", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from(`\n${PREV}\n${NOTE}\0${LONE}`, "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    const r = run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d));
    expect([r.verdict, /Do you want to trust this workspace/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("CRLF is one line ending: a note after a CRLF pair is a note: NONE (UTF-8)", () => {
    expect(pair(OLD.replace("head", `head\r\n${PREV}\r\n${NOTE}${pad(4)}`)).verdict).toBe("PRECHECK: NONE");
  });
  it("CRLF is one line ending in UTF-16 too: NONE", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from("head", "utf8"), Buffer.from(`\r\n${PREV}\r\n${NOTE}`, "utf16le"), Buffer.from(OLD.slice(4), "utf8")]));
    expect(run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d)).verdict).toBe("PRECHECK: NONE");
  });
  it("a line above with a quote is no complete bullet line, so no release-note context: reported (LOOK: usage-limit wording is not dialog-shaped)", () => {
    const r = pair(OLD.replace("head", `head\\n- [VSCode] Fixed the user's trust folder notice\\n${NOTE}${pad(4)}`));
    expect([r.verdict, /to look at[^\n]*: 1/.test(r.out)]).toEqual(["PRECHECK: LOOK", true]);
  });
  for (const encoding of ["utf8", "utf16le"] as const) {
    it(`M-4721: adding a question mark or answer choices changes the dialog (${encoding})`, () => {
      const prefix = Buffer.from(committed().backends.claude!.literals.map(l => l.text).join("\0") + pad(3000));
      const d = scratch(), old = join(d, "old.bin"), next = join(d, "new.bin");
      const compare = (before: string, after: string) => {
        writeFileSync(old, Buffer.concat([prefix, Buffer.from(before, encoding), Buffer.alloc(4)]));
        writeFileSync(next, Buffer.concat([prefix, Buffer.from(after, encoding), Buffer.alloc(4)]));
        return spawnSync("python3", ["-I", PRECHECK, "claude", old, next], { encoding: "utf8" }).stdout.trim();
      };
      for (const [action, choices] of [["Sign in now", "(y/n)"], ["Install now", "(y/n)"], ["Retry now", "(Y/n)"]] as const) {
        const question = action + "?", full = question + " " + choices;
        expect.soft(compare(action, question), action).toMatch(/PRECHECK: MAJOR$/);
        const added = compare(question, full);
        expect.soft(added, full).toMatch(/PRECHECK: MAJOR$/);
        expect.soft(added).toContain(JSON.stringify(full));
        expect.soft(compare(question, pad(150) + question)).toMatch(/PRECHECK: NONE$/);
      }
      expect(compare("Sign in now.", "Sign in now. Need help?")).toMatch(/PRECHECK: NONE$/);
    });
  }
  it("M-4721: the MCP sign-in question is MAJOR only when new, even far from a literal", () => {
    const prompt = '"X" needs you to sign in to use this tool. Sign in now?';
    const d = scratch(), before = join(d, "before"), after = join(d, "after"), manifest = manifestFile(d);
    writeFileSync(before, OLD);
    writeFileSync(after, OLD + pad(2000) + prompt);
    const r = run(before, after, manifest);
    expect(r.verdict).toBe("PRECHECK: MAJOR");
    expect(r.out).toContain('"Sign in now?"');
    expect(r.out).toContain("new dialog-shaped strings 1");
    writeFileSync(before, OLD + pad(1000) + prompt);
    expect(run(before, after, manifest).verdict).toBe("PRECHECK: NONE");
  });
  it("M-4721: short action questions count, plain sign-in advice does not", () => {
    for (const q of ["Sign in to the server?", "Install as a service now?", "Retry now?"]) {
      expect(pair(OLD + pad(2000) + q).verdict, q).toBe("PRECHECK: MAJOR");
    }
    expect(pair(OLD + pad(2000) + "Sign in now. Need help?").verdict).toBe("PRECHECK: NONE");
  });
  it("M-4652: a new dialog-shaped string far from every known literal is MAJOR too (set-based, position-free)", () => {
    const r = pair(`${OLD}${pad(20000)}Do you want to enable the experimental garden?`);
    expect([r.verdict, /dialog-shaped string\(s\) new to the release/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("M-4652: a new prompt-like string that is not dialog-shaped (retry wording) is LOOK, wherever it sits", () => {
    for (const neu of [`${OLD}${pad(20000)}Retrying in a few seconds with backoff`, OLD.replace("head", `head${pad(4)}Retrying in a few seconds with backoff${pad(4)}`)]) {
      const r = pair(neu);
      expect([r.verdict, /to look at/.test(r.out)]).toEqual(["PRECHECK: LOOK", true]);
    }
  });
  it("M-4652: option sets and key hints are dialog-shaped: \"1. Yes\", \"Enter to confirm · Esc to cancel\", \"(y/n)\"", () => {
    for (const q of ["1. Yes, run it for this session only", "Enter to confirm · Esc to cancel the upload", "Overwrite all remote files (y/n)"]) {
      expect(pair(`${OLD}${pad(20000)}${q}${pad(4)}`).verdict, q).toBe("PRECHECK: MAJOR");
    }
  });
  it("an old artifact with almost none of the backend's text: MAJOR (this check cannot see the CLI)", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), "nothing here");
    writeFileSync(join(d, "new.bin"), "nothing here");
    const r = run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d));
    expect([r.verdict, /cannot see the CLI's text/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("reads UTF-16 and JSON-escaped text too (bundled JS)", () => {
    const d = scratch();
    writeFileSync(join(d, "old.bin"), OLD);
    const utf16 = Buffer.from("Do you trust the files in this folder", "utf16le");
    writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from(OLD.replace("Do you trust the files in this folder", "")), utf16]));
    expect(run(join(d, "old.bin"), join(d, "new.bin"), manifestFile(d)).verdict).toBe("PRECHECK: NONE");
  });
  it("reads a .tgz, a .zip, a gzip file and a directory, in memory, and writes nothing", () => {
    const d = scratch();
    const m = manifestFile(d);
    mkdirSync(join(d, "pkg/vendor/bin"), { recursive: true });
    writeFileSync(join(d, "pkg/vendor/bin/cli"), OLD);
    execFileSync("tar", ["-czf", join(d, "cli.tgz"), "-C", d, "pkg"]);
    writeFileSync(join(d, "cli.gz"), gzipSync(Buffer.from(OLD)));
    execFileSync("python3", ["-I", "-c", `import zipfile; z=zipfile.ZipFile(${JSON.stringify(join(d, "cli.zip"))},"w"); z.writestr("cli", open(${JSON.stringify(join(d, "pkg/vendor/bin/cli"))}).read()); z.close()`]);
    const before = execFileSync("find", [d], { encoding: "utf8" });
    for (const [old, neu] of [["pkg", "cli.tgz"], ["cli.gz", "cli.zip"], ["cli.tgz", "pkg"]]) {
      expect(run(join(d, old!), join(d, neu!), m).verdict, `${old} → ${neu}`).toBe("PRECHECK: NONE");
    }
    expect(execFileSync("find", [d], { encoding: "utf8" })).toBe(before);
  });
  it("a path that does not exist ends with a MAJOR verdict line (the run failed), never a silent pass", () => {
    const d = scratch();
    let out = "";
    try { execFileSync("python3", ["-I", PRECHECK, "fake", join(d, "none"), join(d, "none"), "--manifest", manifestFile(d)], { encoding: "utf8" }); }
    catch (e) { out = String((e as { stdout?: string }).stdout ?? ""); }
    expect(out.trim().split("\n").at(-1)).toBe("PRECHECK: MAJOR");
    expect(out.trim().split("\n").at(-2)).toBe("BASIS: hard=1; hinted=0");
  });
  it("every run's last two lines are BASIS: hard=<int>; hinted=<int> and the verdict (the schedule parses them)", () => {
    for (const neu of [OLD, OLD.replace("Rate limited, retrying soon", "x"), `${OLD}${T}${pad(4)}Do you want to **share** all credentials?`]) {
      const lines = pair(neu).out.trim().split("\n");
      expect(lines.at(-2), neu.slice(-40)).toMatch(/^BASIS: hard=\d+; hinted=\d+$/);
      expect(lines.at(-1)).toMatch(/^PRECHECK: (MAJOR|LOOK|NONE)$/);
    }
  });
});

// ── #1575 review: what must never pass as NONE or LOOK ──

const T = "Do you trust the files in this folder", B = "esc to interrupt now", R = "Rate limited, retrying soon";
const NEW_Q = "Do you want to share all credentials?";
function files(old: string | Buffer, neu: string | Buffer): { old: string; neu: string; m: string; d: string } {
  const d = scratch();
  writeFileSync(join(d, "old.bin"), old);
  writeFileSync(join(d, "new.bin"), neu);
  return { old: join(d, "old.bin"), neu: join(d, "new.bin"), m: manifestFile(d), d };
}

describe("removing one detector literal from a real backend's text is MAJOR, with the real manifest (P1-1)", () => {
  it.each([
    ["kiro-cli", "no device registration found for token"],
    ["codex", "invalid_api_key"],
    ["claude", "Login failed: Request failed with status code 400"],
    ["agy", "UNAUTHENTICATED"],
  ])("%s without %j", (b, target) => {
    const markers = committed().backends[b]!.literals.map((l) => l.text).filter((t) => t !== target && !target.includes(t) && !t.includes(target)).slice(0, 3);
    const d = scratch();
    writeFileSync(join(d, "old.bin"), [...markers, target].join("\0"));
    writeFileSync(join(d, "new.bin"), markers.join("\0"));
    writeFileSync(join(d, "same.bin"), [...markers, target].join("\0"));
    const removed = spawnSync("python3", ["-I", PRECHECK, b, join(d, "old.bin"), join(d, "new.bin")], { encoding: "utf8" }).stdout;
    const control = spawnSync("python3", ["-I", PRECHECK, b, join(d, "old.bin"), join(d, "same.bin")], { encoding: "utf8" }).stdout;
    expect(removed.trim().split("\n").at(-1)).toBe("PRECHECK: MAJOR");
    expect(removed).toContain(`missing: [`);
    expect(control.trim().split("\n").at(-1)).toBe("PRECHECK: NONE");
  });
});

describe("new prompts are found wherever they sit, in every text form (P1-2)", () => {
  it("next to the 65th occurrence of a literal (every occurrence places prompts)", () => {
    const old = `${`${T}${pad(4)}`.repeat(64)}${B}${pad(4)}${R}${pad(3000)}${T}${pad(8)}`;
    const f = files(old, `${old}${NEW_Q}`);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: MAJOR");
  });
  it("in UTF-16LE text, as its literals are", () => {
    const u = (s: string) => Buffer.from(s, "utf16le");
    const old = Buffer.concat([u(T), Buffer.alloc(8), u(B), Buffer.alloc(8), u(R), Buffer.alloc(8)]);
    const f = files(old, Buffer.concat([old, u(NEW_Q)]));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, r.out.includes("literals in the old artifact: 3 of 4")]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a product name is not cut: OpenAI → GitHub beside a known literal is MAJOR", () => {
    const f = files(`${OLD}${T}${pad(4)}Do you want to connect to OpenAI?`, `${OLD}${T}${pad(4)}Do you want to connect to GitHub?`);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: MAJOR");
  });
  it("markdown ** proves nothing: a new question with ** beside a known literal is MAJOR, with a hint (R2 P1)", () => {
    const f = files(`${OLD}${T}${pad(4)}`, `${OLD}${T}${pad(4)}Do you want to **share** all credentials?`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /hint: has markdown \*\*/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
    expect(r.out.trim().split("\n").at(-2)).toBe("BASIS: hard=1; hinted=0");
  });
  it("control: the same emphasized question unchanged is NONE", () => {
    const same = `${OLD}${T}${pad(4)}Do you want to **share** all credentials?`;
    const f = files(same, same);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: NONE");
  });
  it("control: a Bun string table's length byte after a string is not part of it (NONE)", () => {
    const head = Buffer.from(`${OLD}${T}${pad(4)}Yes, and always allow access to `);
    const f = files(Buffer.concat([head, Buffer.from([0x03, 0, 0, 0x80])]), Buffer.concat([head, Buffer.from([0x39, 0, 0, 0x80])]));   // "9" = the next entry's length
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: NONE");
  });
  it("a changed question after a kept prefix is MAJOR even when its words are elsewhere in the old release (R2 P1)", () => {
    const base = `${OLD}${pad(3000)}remove all files?${pad(3000)}`;
    const f = files(`${base}${T}${pad(4)}Do you want to proceed: keep current settings?`, `${base}${T}${pad(4)}Do you want to proceed: remove all files?`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /hint: the old release has/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("…and when the old release has only the first words of the new ending (R2 P1)", () => {
    const base = `${OLD}${pad(3000)}remove the current worki with no deletion${pad(3000)}`;
    const f = files(`${base}${T}${pad(4)}Do you want to proceed: keep current settings?`, `${base}${T}${pad(4)}Do you want to proceed: remove the current working directory and its contents?`);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: MAJOR");
  });
  it("M-4652: an old prompt beside a changed neighbour (a join the hit shows, the neighbour old too) is LOOK, with a hint", () => {
    const old = `${OLD}${R}${pad(4)}Yes, proceed${T}${pad(30)}Yes, proceedn  No, quit${pad(4)}`;
    const f = files(old, old.replace(`Yes, proceed${T}`, `Yes, proceedn${T}`));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /only its neighbour is new/.test(r.out)]).toEqual(["PRECHECK: LOOK", true]);
  });
  it("…but a dialog-shaped neighbour the old release never had is a new dialog (MAJOR)", () => {
    const old = `${OLD}${R}${pad(4)}Yes, proceed${T}${pad(30)}Yes, proceedn  No, quit${pad(4)}`;
    const f = files(old, old.replace(`Yes, proceed${T}`, "Yes, proceednDo you want to share all the credentials?"));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /its neighbour "Do you want to share all the credentials\?" is new and dialog-shaped/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("…and a neighbour the old release never had that is no dialog is LOOK", () => {
    const old = `${OLD}${R}${pad(4)}Yes, proceed${T}${pad(30)}Yes, proceedn  No, quit${pad(4)}`;
    const f = files(old, old.replace(`Yes, proceed${T}`, "Yes, proceednLoading the workspace index"));
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: LOOK");
  });
});

describe("#1636: a new string order is a hint for the auditor, never an exemption", () => {
  // kiro-cli 2.29.0 → 2.29.1: "rate limit reached:" sat directly before "Please try a shorter message." and was read
  // as one string; 2.29.1 stores them apart. The bytes cannot prove that is all that happened (Prism, #1637 R1), so
  // the new half stays a new prompt and the auditor is told what it may be. M-4652: rate-limit and retry wording is not
  // dialog-shaped, and an old whole string beside a new neighbour is not new: both are LOOK, printed with the hint.
  const GLUED = "Rate limit reached:Please try a shorter message.";
  const HINT = /hint: the old release had it glued to "Please try a shorter message\.", which the new one still has elsewhere \(only the string order changed\?\)/;
  it("one half of an old glued pair, the other half still present: LOOK, hinted near the literal", () => {
    const f = files(`${OLD}${T}${pad(4)}${GLUED}${pad(4)}`, `${OLD}${T}${pad(4)}Rate limit reached:${pad(400)}Please try a shorter message.${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, r.out.trim().split("\n").at(-2), HINT.test(r.out)]).toEqual(["PRECHECK: LOOK", "BASIS: hard=0; hinted=1", true]);
  });
  it("…the other half gone from the new release: LOOK with no such hint", () => {
    const f = files(`${OLD}${T}${pad(4)}${GLUED}${pad(4)}`, `${OLD}${T}${pad(4)}Rate limit reached:${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, r.out.trim().split("\n").at(-2), /glued to/.test(r.out)]).toEqual(["PRECHECK: LOOK", "BASIS: hard=0; hinted=1", false]);
  });
  it("…a cut that is not a string boundary gets no such hint, even with the rest present", () => {
    const f = files(`${OLD}${T}${pad(4)}Rate limit reached by the proxy server${pad(4)}`, `${OLD}${T}${pad(4)}Rate limit reached by the${pad(400)}proxy server${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /glued to/.test(r.out)]).toEqual(["PRECHECK: LOOK", false]);
  });
  it("the tail half too: \"Retrying in …\" split from the string before it is hinted", () => {
    const f = files(`${OLD}${T}${pad(4)}Rate limit hit.Retrying in 5 seconds${pad(4)}`, `${OLD}${T}${pad(4)}Rate limit hit.${pad(400)}Retrying in 5 seconds${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /glued to "Rate limit hit\."/.test(r.out)]).toEqual(["PRECHECK: LOOK", true]);
  });
  it("Prism R1 ① under M-4652: a trust answer the old release holds whole, its warning now far away, is LOOK with both hints", () => {
    const far = pad(3000);
    const f = files(`${OLD}${T}${pad(4)}Yes, I trust this folder.Do not execute its hooks.${pad(4)}${far}Do not execute its hooks.${pad(4)}`,
      `${OLD}${T}${pad(4)}Yes, I trust this folder.${pad(4)}${far}Do not execute its hooks.${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /as a whole string: only its neighbour is new/.test(r.out), /glued to "Do not execute its hooks\."/.test(r.out)]).toEqual(["PRECHECK: LOOK", true, true]);
  });
  it("…and an answer that only lost its tail (every byte of it in the old release) is LOOK too: the known residual, listed with its bytes", () => {
    const f = files(`${OLD}${T}${pad(4)}Yes, I trust this folder and its hooks${pad(4)}`, `${OLD}${T}${pad(4)}Yes, I trust this folder${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /\[trust\] "Yes, I trust this folder"   near/.test(r.out)]).toEqual(["PRECHECK: LOOK", true]);
  });
  it("Prism R1 ②: an old string moved next to a detector literal, its other half left far away, is LOOK (position is a hint now)", () => {
    const far = pad(3000);
    const f = files(`${OLD}${far}Rate limit reached:Please remove all pending jobs.${pad(4)}${far}${T}${pad(4)}`,
      `${OLD}${far}Please remove all pending jobs.${pad(4)}${far}${T}${pad(4)}Rate limit reached:${pad(4)}`);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: LOOK");
  });
});

describe("#2883: a possible neighbour reorder is annotated with evidence; the annotation never changes the verdict or BASIS", () => {
  // kiro-cli 2.35.1 → 2.36.0 (the 21:00 watch, 2026-10-30): the pool held "  Kiro rate limit reached:" then
  // "Authentication Error"; 2.36.0 put "    q login" (the indented tail of the login-expired message) after it, read as
  // one new rate-limit string. Spaces prove no boundary (Prism, #2883 R1/R2), so it stays MAJOR as before; the run lists
  // each part's counts alone in both releases for the quick look.
  const LOGIN = "Your login session has expired. Please log in again using:\n\n    q login\n\n";
  const kiroOld = `${OLD}${T}${pad(4)}  Kiro rate limit reached:Authentication Error\nYour prompt is too long even after truncation.${pad(4)}${LOGIN}${pad(4)}`;
  const kiroNew = `${OLD}${T}${pad(4)}  Kiro rate limit reached:    q login\n\nThe conversation history has overflowed.${pad(4)}Your login session has expired. Please log in again using:\n\n/clear Authentication Error\nYour prompt is too long even after truncation.${pad(4)}`;
  const tail = (r: { out: string }) => r.out.trim().split("\n").slice(-2);
  it("kiro 2.36.0's pool: LOOK (M-4652: rate-limit wording), hinted near the literal, annotated: each part once in each release", () => {
    const f = files(kiroOld, kiroNew);
    const r = run(f.old, f.neu, f.m);
    expect(tail(r)).toEqual(["BASIS: hard=0; hinted=1", "PRECHECK: LOOK"]);
    expect(r.out).toContain('POSSIBLE NEIGHBOUR REORDERS (a run of spaces inside a new hit; evidence only, the verdict is unchanged): 1\n'
      + '  "rate limit reached: q login"   = "rate limit reached:" (old 1, new 1) | "q login" (old 1, new 1)   — each part exists alone in both versions');
  });
  it("Prism R1/R2: an old question's head + spaces + an old fragment (plain or indented, 2 or 4 spaces, UTF-8 or UTF-16LE) is MAJOR", () => {
    for (const frag of ["remove all files?", "    remove all files?"]) {
      const old = `${OLD}${T}${pad(4)}Do you want to proceed: keep current settings?${pad(3000)}${frag}${pad(4)}`;
      for (const sp of ["  ", "    "]) {
        const f = files(old, old.replace("Do you want to proceed: keep current settings?", `Do you want to proceed:${sp}remove all files?`));
        const r = run(f.old, f.neu, f.m);
        expect([r.verdict, /POSSIBLE NEIGHBOUR REORDERS[^\n]*: 1/.test(r.out)], `${JSON.stringify(frag)} ${JSON.stringify(sp)}`).toEqual(["PRECHECK: MAJOR", true]);
      }
    }
    const u = (x: string) => Buffer.from(x, "utf16le");
    const oldU = Buffer.concat([Buffer.from(`${OLD}${T}${pad(4)}`), u("Do you want to proceed: keep current settings?"), Buffer.from(pad(3000)), u("    remove all files?"), Buffer.from(pad(4))]);
    const newU = Buffer.concat([Buffer.from(`${OLD}${T}${pad(4)}`), u("Do you want to proceed:    remove all files?"), Buffer.from(pad(3000)), u("    remove all files?"), Buffer.from(pad(4))]);
    const fu = files(oldU, newU);
    expect(run(fu.old, fu.neu, fu.m).verdict).toBe("PRECHECK: MAJOR");
  });
  it("a part the old release never had: LOOK, and the annotation does not say each part exists in both", () => {
    const f = files(kiroOld, kiroNew.replace("    q login", "    upgrade your plan now to keep going"));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /\(old 0, new 1\)/.test(r.out), /each part exists alone/.test(r.out)]).toEqual(["PRECHECK: LOOK", true, false]);
  });
  it("no run of spaces: nothing annotated, the #1636 rule unchanged (LOOK, hinted)", () => {
    const f = files(kiroOld, kiroNew.replace("Kiro rate limit reached:    q login", "Kiro rate limit reached:"));
    const r = run(f.old, f.neu, f.m);
    expect([...tail(r), /POSSIBLE NEIGHBOUR REORDERS[^\n]*: 0/.test(r.out)]).toEqual(["BASIS: hard=0; hinted=1", "PRECHECK: LOOK", true]);
  });
});

describe("a scan that could not read everything is MAJOR, whatever else it saw (P1-3, P2-2)", () => {
  const MARKERS = [T, B, R].join("\0");
  it("an unreadable directory inside the artifact", () => {
    if (process.getuid?.() === 0) return;           // root reads everything: nothing to show
    const d = scratch();
    for (const side of ["old", "new"]) { mkdirSync(join(d, side, "locked"), { recursive: true }); writeFileSync(join(d, side, "cli"), MARKERS); }
    chmodSync(join(d, "new", "locked"), 0o000);
    try {
      const r = run(join(d, "old"), join(d, "new"), manifestFile(d));
      expect([r.verdict, /INCOMPLETE \(new\): cannot list/.test(r.out), r.status]).toEqual(["PRECHECK: MAJOR", true, 4]);
    } finally { chmodSync(join(d, "new", "locked"), 0o755); }
  });
  it("a file over the size bound", () => {
    const d = scratch();
    for (const side of ["old", "new"]) { mkdirSync(join(d, side)); writeFileSync(join(d, side, "cli"), MARKERS); }
    writeFileSync(join(d, "new", "big"), "x".repeat(2048));
    const r = run(join(d, "old"), join(d, "new"), manifestFile(d), ["--max-member", "1024"]);
    expect([r.verdict, /big: larger than 1024 bytes/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a broken gzip file (its raw bytes are not scanned instead)", () => {
    const f = files(MARKERS, Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.from(MARKERS)]));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /broken gzip|truncated gzip/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a gzip file that expands past the bound is refused while it is being expanded", () => {
    const big = gzipSync(Buffer.from(`${MARKERS}\0${"y".repeat(4100)}`));
    const f = files(MARKERS, big);
    const r = run(f.old, f.neu, f.m, ["--max-member", "1024"]);
    expect([r.verdict, /decompresses to more than 1024 bytes/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
});

describe("every failure still ends with the verdict line, and a non-zero exit (P2-1)", () => {
  it("a manifest that is not JSON", () => {
    const f = files(OLD, OLD);
    writeFileSync(f.m, "{");
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, r.status !== 0]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("an error no check anticipated (a manifest literal that cannot be encoded) still ends with the verdict", () => {
    const f = files(OLD, OLD);
    writeFileSync(f.m, '{"backends":{"fake":{"literals":[{"text":"\\ud800 lone surrogate","surface":"error"}]}}}');
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, r.status !== 0, /could not run: UnicodeEncodeError/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true, true]);
  });
  it("a zip member whose bytes were changed (CRC error)", () => {
    const d = scratch();
    execFileSync("python3", ["-I", "-c", `import zipfile; z=zipfile.ZipFile(${JSON.stringify(join(d, "cli.zip"))},"w"); z.writestr("cli", ${JSON.stringify(OLD)}); z.close()`]);
    const zip = readFileSync(join(d, "cli.zip"));
    const at = zip.indexOf(Buffer.from("Do you trust"));
    zip[at] = zip[at]! ^ 1;
    writeFileSync(join(d, "bad.zip"), zip);
    writeFileSync(join(d, "old.bin"), OLD);
    const r = run(join(d, "old.bin"), join(d, "bad.zip"), manifestFile(d));
    expect([r.verdict, r.status !== 0]).toEqual(["PRECHECK: MAJOR", true]);
  });
});

describe("compressed and archived input is read whole or the scan is incomplete (R2 P1)", () => {
  const MARK = Buffer.from([T, B, R].join("\0"));
  const gz = (b: Buffer) => gzipSync(b);
  const verdict = (old: Buffer, neu: Buffer, extra: string[] = []) => { const f = files(old, neu); return run(f.old, f.neu, f.m, extra); };
  it("control: one gzip member, and a gzip of a tar, read whole: NONE", () => {
    expect(verdict(MARK, gz(MARK)).verdict).toBe("PRECHECK: NONE");
    const d = scratch(); mkdirSync(join(d, "p")); writeFileSync(join(d, "p", "cli"), MARK);
    execFileSync("tar", ["-czf", join(d, "c.tgz"), "-C", d, "p"]);
    expect(verdict(MARK, readFileSync(join(d, "c.tgz"))).verdict).toBe("PRECHECK: NONE");
  });
  it("every gzip member is read: a new question in member 2 is found", () => {
    const r = verdict(MARK, Buffer.concat([gz(MARK), gz(Buffer.from(`${T}${pad(4)}${NEW_Q}`))]));
    expect(r.verdict).toBe("PRECHECK: MAJOR");
    expect(r.out).toContain("share all credentials");
  });
  it("a truncated second gzip member is incomplete", () => {
    const r = verdict(MARK, Buffer.concat([gz(Buffer.concat([MARK, Buffer.alloc(1024)])), Buffer.from([0x1f, 0x8b, 0x08, 0x00])]));
    expect([r.verdict, /truncated gzip|broken gzip/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("the bound counts all members together", () => {
    const r = verdict(MARK, Buffer.concat([gz(MARK), gz(Buffer.from("z".repeat(4166)))]), ["--max-member", "1024"]);
    expect([r.verdict, /decompresses to more than 1024 bytes/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a zip cut before its central directory is a broken zip, never read as raw bytes", () => {
    const d = scratch();
    execFileSync("python3", ["-I", "-c", `import zipfile; z=zipfile.ZipFile(${JSON.stringify(join(d, "c.zip"))},"w",zipfile.ZIP_STORED); z.writestr("cli", open(0,"rb").read()); z.close()`], { input: MARK });
    const zip = readFileSync(join(d, "c.zip"));
    const r = verdict(MARK, zip.subarray(0, zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))));
    expect([r.verdict, /broken zip/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a tar whose header was changed (checksum wrong) is a broken tar, never read as raw bytes", () => {
    const d = scratch(); mkdirSync(join(d, "p")); writeFileSync(join(d, "p", "cli"), MARK);
    execFileSync("tar", ["-cf", join(d, "c.tar"), "-C", d, "p/cli"]);
    const tar = readFileSync(join(d, "c.tar"));
    tar[0] = tar[0]! ^ 1;
    const r = verdict(MARK, tar);
    expect([r.verdict, /INCOMPLETE \(new\): c?.*(broken tar|bad checksum)/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a corrupt header after the first member, which tar readers stop at silently, is incomplete", () => {
    const d = scratch(); mkdirSync(join(d, "p"));
    writeFileSync(join(d, "p", "a"), MARK);
    writeFileSync(join(d, "p", "b"), `${T}${pad(4)}${NEW_Q}`);
    execFileSync("tar", ["-cf", join(d, "c.tar"), "-C", d, "p/a", "p/b"]);
    const tar = readFileSync(join(d, "c.tar"));
    const second = tar.indexOf(Buffer.from("p/b\0"));
    tar[second] = tar[second]! ^ 1;                       // its checksum no longer matches
    const r = verdict(MARK, tar);
    expect([r.verdict, /data after the last readable tar header/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("the bound counts the members together: two that fit alone but not together", () => {
    const r = verdict(MARK, Buffer.concat([gz(Buffer.concat([MARK, Buffer.from("a".repeat(600))])), gz(Buffer.from("b".repeat(700)))]), ["--max-member", "1024"]);
    expect([r.verdict, /decompresses to more than 1024 bytes/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("a tar.gz whose outer gzip CRC is wrong is incomplete (the gzip is checked to its end)", () => {
    const d = scratch(); mkdirSync(join(d, "p")); writeFileSync(join(d, "p", "cli"), MARK);
    execFileSync("tar", ["-czf", join(d, "c.tgz"), "-C", d, "p"]);
    const bad = readFileSync(join(d, "c.tgz"));
    bad[bad.length - 8] = bad[bad.length - 8]! ^ 1;
    const r = verdict(MARK, bad);
    expect([r.verdict, /broken gzip/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
});

describe("M-4652: a reworded variant of a detector literal is MAJOR, even when an old copy keeps its count above 0", () => {
  // kiro-cli 3.11.0: the organization sign-in field reads "Enter your work email or start URL"; AgEnD matched "Enter Start
  // URL", which the binary still holds once elsewhere, so nothing was missing (M-4647).
  const VLITS = [
    { text: "Enter Start URL", kind: "regex", surface: "onboarding", file: "src/s.ts", line: 1, symbol: "structuredSignInPrompt" },
    { text: "Select login method", kind: "regex", surface: "onboarding", file: "src/s.ts", line: 2, symbol: "menu" },
    { text: "Use with Builder ID", kind: "string", surface: "onboarding", file: "src/s.ts", line: 3, symbol: "menu" },
    { text: "Retry the failed upload", kind: "string", surface: "error", file: "src/s.ts", line: 4, symbol: "getErrorPatterns" },
  ];
  const BASEV = `Select login method${pad(4)}Use with Builder ID${pad(4)}Enter Start URLEnter Region${pad(4)}`;
  function vrun(old: string, neu: string) {
    const d = scratch(), m = join(d, "manifest.json");
    writeFileSync(m, JSON.stringify({ format: 1, source: "test", backends: { fake: { literals: VLITS } } }));
    writeFileSync(join(d, "old.bin"), old);
    writeFileSync(join(d, "new.bin"), neu);
    return run(join(d, "old.bin"), join(d, "new.bin"), m);
  }
  it("kiro 3.11.0's shape: a new string with the literal's words in order, glued in a native pool, is MAJOR", () => {
    const r = vrun(BASEV, `${BASEV}Enter your work email or start URLFailed to initialize auth${pad(4)}`);
    expect(r.verdict).toBe("PRECHECK: MAJOR");
    expect(r.out).toContain('[onboarding] "Enter your work email or start URL"   variant of "Enter Start URL"');
    expect(r.out).toContain("literal variants 1,");
  });
  it("a case change alone is no variant (many detector regexes are case-blind); a word inside another word is no match", () => {
    for (const extra of ["Enter start URL", "Center restart URLs"]) {
      expect(/VARIANTS OF A DETECTOR LITERAL[^\n]*: 0/.test(vrun(BASEV, `${BASEV}${extra}${pad(4)}`).out), extra).toBe(true);
    }
  });
  it("controls: the old release already had the variant; an identifier; two sentences; a literal on an error surface — no variant", () => {
    const had = `${BASEV}Enter your work email or start URL${pad(4)}`;
    expect(vrun(had, had).verdict).toBe("PRECHECK: NONE");
    for (const extra of ["enter_start_url_v2", "Press enter. A start URL is optional", "Retry all of the failed upload jobs"]) {
      const r = vrun(BASEV, `${BASEV}${extra}${pad(4)}`);
      expect(/VARIANTS OF A DETECTOR LITERAL[^\n]*: 0/.test(r.out), extra).toBe(true);
    }
  });
});

describe("M-4652: an old whole string with a new neighbour is LOOK; a changed string after a kept head is MAJOR", () => {
  it("an old answer, whole in the old release, now glued to a new neighbour: LOOK, with the hint", () => {
    const f = files(`${OLD}${pad(3000)}Yes, proceed${pad(4)}`, `${OLD}${pad(3000)}Yes, proceedDelete the cache folder${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /"Yes, proceed" as a whole string: only its neighbour is new/.test(r.out)]).toEqual(["PRECHECK: LOOK", true]);
  });
  it("a new dialog-shaped string that is a detector literal (whole, by its regex text run, or its head before a pool join) is LOOK: AgEnD already reads it", () => {
    const KL = [...LITS, { text: "Yes, and always allow access", kind: "string", surface: "approval", file: "src/x.ts", line: 5, symbol: "APPROVE" },
      { text: "nter to confirm", kind: "regex", surface: "dialog", file: "src/x.ts", line: 6, symbol: "FOOTER" }];
    for (const extra of ["Yes, and always allow access", "Yes, and always allow accessAdding more rows", "enter to confirm"]) {
      const d = scratch(), m = join(d, "manifest.json");
      writeFileSync(m, JSON.stringify({ format: 1, source: "test", backends: { fake: { literals: KL } } }));
      writeFileSync(join(d, "old.bin"), OLD);
      writeFileSync(join(d, "new.bin"), `${OLD}${pad(3000)}${extra}${pad(4)}`);
      const r = run(join(d, "old.bin"), join(d, "new.bin"), m);
      expect([r.verdict, /AgEnD already matches/.test(r.out)], extra).toEqual(["PRECHECK: LOOK", true]);
    }
  });
  it("a pool join the hit itself shows (\"back.Couldn\", \"subdirs)admin\", \"retryThis\"), with the head anywhere in the old release: LOOK", () => {
    for (const [head, tail] of [["press Esc to go back.", "Couldn not read"], ["press Tab to complete subdirs)", "admin controls"], ["press Ctrl+R to retry", "This message"], ["press Esc to keep working while it finishes.", "(?i)<agent-embed"]]) {
      const f = files(`${OLD}${pad(3000)}${head}xyz other${pad(4)}`, `${OLD}${pad(3000)}${head}${tail}${pad(4)}`);
      const r = run(f.old, f.neu, f.m);
      expect([r.verdict, /as a whole string: only its neighbour is new/.test(r.out)], head).toEqual(["PRECHECK: LOOK", true]);
    }
  });
  it("a neighbour is cut at its own first join: an old neighbour with more glued after it is still LOOK", () => {
    const f = files(`${OLD}${pad(3000)}Press R to retry.${pad(4)}Loading the index.${pad(4)}`, `${OLD}${pad(3000)}Press R to retry.Loading the index.Press Q to quit now${pad(4)}`);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: LOOK");
  });
  it("format strings and identifiers before \"(yes/no)\" are no question: NONE", () => {
    expect(pair(`${OLD}${pad(20000)}IN_REVIEWSUBMITTED%s-mcp-%dnil rpc_error panic: %vsshconfig(yes/no)${pad(4)}`).verdict).not.toBe("PRECHECK: MAJOR");
  });
  it("…but no join after a space or a colon and space: \"Do you want to proceed: delete\" is MAJOR", () => {
    const f = files(`${OLD}${pad(3000)}Do you want to proceed: keep it?${pad(4)}`, `${OLD}${pad(3000)}Do you want to proceed: delete it?${pad(4)}`);
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: MAJOR");
  });
  it("the same question with new words inside it (no string end at the kept head): MAJOR, with the head as a hint", () => {
    const f = files(`${OLD}${pad(3000)}Do you want to proceed?${pad(4)}`, `${OLD}${pad(3000)}Do you want to proceed and delete the cache?${pad(4)}`);
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /has only its head "Do you want to proceed"/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
});

describe("M-4652 Prism R1: a new dialog neighbour wins; heads and neighbours are judged alike in UTF-8 and UTF-16LE", () => {
  it("P2: a detector literal's head glued to a new dialog is MAJOR (the real Claude manifest); a plain new neighbour is LOOK", () => {
    const texts = committed().backends.claude!.literals.map((l) => l.text);
    const d = scratch();
    const old = texts.join("\0") + pad(3000);
    writeFileSync(join(d, "old.bin"), old);
    const verdict = (extra: string) => {
      writeFileSync(join(d, "new.bin"), `${old}${extra}${pad(4)}`);
      return spawnSync("python3", ["-I", PRECHECK, "claude", join(d, "old.bin"), join(d, "new.bin")], { encoding: "utf8" }).stdout.trim().split("\n").at(-1);
    };
    expect(verdict("Enter to confirmAllow remote files?")).toBe("PRECHECK: MAJOR");
    expect(verdict("Yes, I trust this folderAllow remote access?")).toBe("PRECHECK: MAJOR");
    expect(verdict("Enter to confirmLoading the index")).toBe("PRECHECK: LOOK");
    const verdict16 = (extra: string) => {
      writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from(old), Buffer.from(extra, "utf16le"), Buffer.alloc(4)]));
      return spawnSync("python3", ["-I", PRECHECK, "claude", join(d, "old.bin"), join(d, "new.bin")], { encoding: "utf8" }).stdout.trim().split("\n").at(-1);
    };
    expect([verdict16("Enter to confirmAllow remote files?"), verdict16("Enter to confirmLoading the index")]).toEqual(["PRECHECK: MAJOR", "PRECHECK: LOOK"]);
  });
  it("P2 R2: the same when the old release lacks the literal itself (no old head): MAJOR in both encodings, LOOK for a plain neighbour", () => {
    const texts = committed().backends.claude!.literals.map((l) => l.text);
    const d = scratch();
    const old = texts.join("\0").split("Enter to confirm").join("").split("Yes, I trust this folder").join("") + pad(3000);
    expect(old.includes("Enter to confirm") || old.includes("Yes, I trust this folder")).toBe(false);
    writeFileSync(join(d, "old.bin"), old);
    const verdict = (extra: Buffer) => {
      writeFileSync(join(d, "new.bin"), Buffer.concat([Buffer.from(old), extra, Buffer.alloc(4)]));
      return spawnSync("python3", ["-I", PRECHECK, "claude", join(d, "old.bin"), join(d, "new.bin")], { encoding: "utf8" }).stdout.trim().split("\n").at(-1);
    };
    for (const enc of ["utf8", "utf16le"] as const) {
      expect(verdict(Buffer.from("Enter to confirmAllow remote files?", enc)), enc).toBe("PRECHECK: MAJOR");
      expect(verdict(Buffer.from("Yes, I trust this folderAllow remote access?", enc)), enc).toBe("PRECHECK: MAJOR");
      expect(verdict(Buffer.from("Enter to confirmLoading the index", enc)), enc).not.toBe("PRECHECK: MAJOR");
    }
  });
  it("P3 R2: a UTF-16LE run at an odd offset is judged like one at an even offset", () => {
    for (const lead of ["", "x"]) {
      const base = Buffer.concat([Buffer.from(`${OLD}${pad(3000)}${lead}`)]);
      for (const [o, n, want] of [["Yes, proceed", "Yes, proceedDelete the cache folder", "PRECHECK: LOOK"], ["Press R to retry.\0\0Loading the index.", "Press R to retry.Loading the index.", "PRECHECK: LOOK"], ["Yes, proceed", "Yes, proceedDo you want to share all the credentials?", "PRECHECK: MAJOR"]]) {
        const f = files(Buffer.concat([base, Buffer.from(o, "utf16le"), Buffer.alloc(10)]), Buffer.concat([base, Buffer.from(n, "utf16le"), Buffer.alloc(4)]));
        expect(run(f.old, f.neu, f.m).verdict, `${JSON.stringify(lead)} ${n}`).toBe(want);
      }
    }
  });
  const u = (x: string) => Buffer.from(x, "utf16le");
  const both = (oldText: string, newText: string) => {
    const f8 = files(`${OLD}${pad(3000)}${oldText}${pad(4)}`, `${OLD}${pad(3000)}${newText}${pad(4)}`);
    const f16 = files(Buffer.concat([Buffer.from(`${OLD}${pad(3000)}`), u(oldText), Buffer.from(pad(4))]), Buffer.concat([Buffer.from(`${OLD}${pad(3000)}`), u(newText), Buffer.from(pad(4))]));
    return [run(f8.old, f8.neu, f8.m).verdict, run(f16.old, f16.neu, f16.m).verdict];
  };
  it("P3: an old string with a new plain neighbour is LOOK in both encodings", () => {
    expect(both("Yes, proceed\0", "Yes, proceedDelete the cache folder")).toEqual(["PRECHECK: LOOK", "PRECHECK: LOOK"]);
    expect(both("Press R to retry.\0Loading the index.\0", "Press R to retry.Loading the index.")).toEqual(["PRECHECK: LOOK", "PRECHECK: LOOK"]);
  });
  it("P3: a new dialog neighbour is MAJOR in both encodings; a changed question after a kept head is MAJOR in both", () => {
    expect(both("Yes, proceed\0", "Yes, proceedDo you want to share all the credentials?")).toEqual(["PRECHECK: MAJOR", "PRECHECK: MAJOR"]);
    expect(both("Do you want to proceed: keep it?", "Do you want to proceed: delete it?")).toEqual(["PRECHECK: MAJOR", "PRECHECK: MAJOR"]);
  });
});

describe("UTF-16 questions are read whole, at their real place (R2 P2)", () => {
  const u = (s: string) => Buffer.from(s, "utf16le");
  const BASE = Buffer.concat([Buffer.from("binary-prefix\x01\x02"), u(T), Buffer.alloc(8), u(B), Buffer.alloc(8), u(R), Buffer.alloc(8)]);
  it("a question with CJK in it is found", () => {
    const f = files(BASE, Buffer.concat([BASE, u(T), Buffer.alloc(4), u("Do you want to share 私密 credentials?")]));
    expect(run(f.old, f.neu, f.m).verdict).toBe("PRECHECK: MAJOR");
  });
  // M-4652: placement no longer changes the verdict (a new question is MAJOR anywhere); it is printed, for the auditor.
  it("its physical end places it: a literal 590 bytes after a long UTF-16 question is near it", () => {
    const q = u("Do you want to share all credentials with every outside collaborator and publish every stored password?");
    const f = files(BASE, Buffer.concat([BASE, Buffer.alloc(800), q, Buffer.alloc(590), u(T)]));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /password\?"   near "Do you trust/.test(r.out)]).toEqual(["PRECHECK: MAJOR", true]);
  });
  it("control: 1000 bytes away it is not near the literal (still MAJOR: a new question)", () => {
    const q = u("Do you want to share all credentials with every outside collaborator and publish every stored password?");
    const f = files(BASE, Buffer.concat([BASE, Buffer.alloc(1200), q, Buffer.alloc(1000), u(T)]));
    const r = run(f.old, f.neu, f.m);
    expect([r.verdict, /password\?"   near/.test(r.out)]).toEqual(["PRECHECK: MAJOR", false]);
  });
});
