/**
 * M-4548: CI guard against stale-tab static-import skew in src/ui/ (hit twice in #5294 and #5298).
 *
 * When a user leaves a browser tab open across an AgEnD upgrade, modules already loaded by that tab
 * stay pinned to the older release's copy in the browser's ES module map. When a lazily loaded or
 * newly fetched module statically imports a named (or default) export that the older copy lacked,
 * V8's ESM linker throws `The requested module '…' does not provide an export named '…'` before any
 * code runs, breaking the page.
 *
 * This guard scans every ES module under `src/ui/` and compares its static named/default imports
 * (and static named re-exports) against the exports that the target module provided at the previous
 * reachable `v*` release tag.
 *
 * Safe patterns:
 *   1. Namespace import with a runtime feature check (preferred):
 *        import * as mod from "./mod.js";
 *        mod.newExport?.();
 *   2. Put the new export in a brand-new module file (an older tab cannot have cached a file that
 *      did not exist at the previous release tag).
 *   3. Only when a target module is genuinely unreachable from an older tab, add a narrow entry with
 *      a reason to ALLOWLIST below (self-expiring: fails once the next release tag ships the export).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, posix, relative } from "node:path";
import ts from "typescript";
import { parse as parseYaml } from "yaml";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "..");

export interface AllowlistEntry {
  /** Repo-relative POSIX path of the importing file, e.g. "src/ui/panel-chat.js". */
  importer: string;
  /** Repo-relative POSIX path of the imported target module, e.g. "src/ui/shared/chat-thread.js". */
  target: string;
  /** Original exported name (or "default"). */
  name: string;
  /** Why an older tab cannot hold a cached copy of `target` without `name`. */
  reason: string;
}

/**
 * Narrow exceptions only. Every entry is checked for staleness and MUST be removed once the next
 * release tag exports `name` from `target` (or the import is removed).
 */
export const ALLOWLIST: readonly AllowlistEntry[] = [];

export interface StaticImportRef {
  specifier: string;
  target: string;
  name: string;
  line: number;
  kind: "import" | "reexport";
}

export interface SkewViolation {
  importer: string;
  line: number;
  specifier: string;
  target: string;
  name: string;
  kind: "import" | "reexport";
}

export interface SkewScanResult {
  tag: string;
  scannedFiles: number;
  violations: SkewViolation[];
  staleAllowlist: AllowlistEntry[];
}

/** Resolve a browser module specifier from `fromRel` (repo-relative POSIX path) to a `src/ui/...` path, or null. */
export function resolveUiModuleSpecifier(specifier: string, fromRel: string): string | null {
  const bare = specifier.split(/[?#]/, 1)[0] ?? "";
  let m: RegExpExecArray | null;
  if ((m = /^\/assets\/(.+)$/.exec(bare))) {
    const resolved = posix.normalize(`src/ui/shared/${m[1]}`);
    return resolved.startsWith("src/ui/") ? resolved : null;
  }
  if ((m = /^\/ui\/js\/(.+)$/.exec(bare))) {
    const resolved = posix.normalize(`src/ui/${m[1]}`);
    return resolved.startsWith("src/ui/") ? resolved : null;
  }
  if (bare.startsWith("./") || bare.startsWith("../")) {
    const resolved = posix.normalize(posix.join(posix.dirname(fromRel), bare));
    return resolved.startsWith("src/ui/") ? resolved : null;
  }
  return null;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
  } else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(el.name, out);
    }
  }
}

/** Parse one JS/MJS module's declared export names and any `export * from "..."` specifiers. */
export function parseModuleExports(source: string, fileName: string): { names: Set<string>; reexportAll: string[] } {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = new Set<string>();
  const reexportAll: string[] = [];
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
    const hasExport = mods?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    const hasDefault = mods?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;
    if (hasExport && hasDefault) {
      names.add("default");
      continue;
    }
    if (hasExport) {
      if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) {
        if (st.name) names.add(st.name.text);
      } else if (ts.isVariableStatement(st)) {
        for (const decl of st.declarationList.declarations) collectBindingNames(decl.name, names);
      }
    } else if (ts.isExportAssignment(st)) {
      names.add("default");
    } else if (ts.isExportDeclaration(st)) {
      if (st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) names.add(el.name.text);
      } else if (st.exportClause && ts.isNamespaceExport(st.exportClause)) {
        names.add(st.exportClause.name.text);
      } else if (!st.exportClause && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        reexportAll.push(st.moduleSpecifier.text);
      }
    }
  }
  return { names, reexportAll };
}

/** Parse all static named/default imports and static named re-exports targeting `src/ui/**`. */
export function parseStaticUiImports(source: string, fromRel: string): StaticImportRef[] {
  const sf = ts.createSourceFile(fromRel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const refs: StaticImportRef[] = [];
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause) {
      const specifier = st.moduleSpecifier.text;
      const target = resolveUiModuleSpecifier(specifier, fromRel);
      if (!target) continue;
      const line = sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1;
      if (st.importClause.name) {
        refs.push({ specifier, target, name: "default", line, kind: "import" });
      }
      const nb = st.importClause.namedBindings;
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          refs.push({ specifier, target, name: (el.propertyName ?? el.name).text, line, kind: "import" });
        }
      }
    } else if (
      ts.isExportDeclaration(st)
      && st.moduleSpecifier
      && ts.isStringLiteral(st.moduleSpecifier)
      && st.exportClause
      && ts.isNamedExports(st.exportClause)
    ) {
      const specifier = st.moduleSpecifier.text;
      const target = resolveUiModuleSpecifier(specifier, fromRel);
      if (!target) continue;
      const line = sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1;
      for (const el of st.exportClause.elements) {
        refs.push({ specifier, target, name: (el.propertyName ?? el.name).text, line, kind: "reexport" });
      }
    }
  }
  return refs;
}

/** Find the previous reachable `v*` release tag in `cwd`; fails closed if none is reachable. */
export function findPreviousReleaseTag(cwd: string): string {
  let ref = "HEAD";
  let headExactTag: string | null = null;
  try {
    headExactTag = execFileSync("git", ["describe", "--exact-match", "--tags", "--match", "v*", "HEAD"], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim() || null;
  } catch {
    headExactTag = null;
  }
  if (headExactTag) {
    try {
      execFileSync("git", ["rev-parse", "--verify", "HEAD~1"], {
        cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      });
      ref = "HEAD~1";
    } catch {
      // Initial commit has no parent; fall through to compare against HEAD itself.
    }
  }
  try {
    const tag = execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", ref], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (!tag) throw new Error("empty git describe output");
    return tag;
  } catch (err) {
    if (headExactTag && ref === "HEAD~1") return headExactTag;
    throw new Error(
      `No reachable v* release tag found from ${ref} in ${cwd}. ` +
      `This guard requires git history and release tags (CI: fetch-depth: 0; local: git fetch --tags --unshallow). ` +
      `(${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

/** Batch-read UTF-8 blobs at `<tag>:<rel>` in one git process (missing paths return undefined). */
function readFilesAtTag(cwd: string, tag: string, paths: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (paths.length === 0) return out;
  const input = paths.map(p => `${tag}:${p}\n`).join("");
  const buf = execFileSync("git", ["cat-file", "--batch"], {
    cwd,
    input,
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let offset = 0;
  for (const rel of paths) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = buf.subarray(offset, nl).toString("utf8");
    offset = nl + 1;
    if (header.endsWith(" missing")) continue;
    const parts = header.split(" ");
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || size < 0) throw new Error(`Unexpected git cat-file header for ${tag}:${rel}: ${header}`);
    if (parts[1] === "blob") out.set(rel, buf.subarray(offset, offset + size).toString("utf8"));
    offset += size + 1; // trailing LF after payload
  }
  return out;
}

function listUiModules(repoDir: string): string[] {
  const uiRoot = join(repoDir, "src", "ui");
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        if (entry.name === "vendor") continue;
        walk(join(dir, entry.name));
      } else if (/\.[m]?js$/.test(entry.name)) {
        out.push(relative(repoDir, join(dir, entry.name)).replace(/\\/g, "/"));
      }
    }
  };
  walk(uiRoot);
  return out;
}

/** Scan `src/ui/**` in `repoDir` against `tag` (default: previous reachable `v*` release tag). */
export function scanUiStaleTabImports(
  repoDir: string,
  opts: { tag?: string; allowlist?: readonly AllowlistEntry[] } = {},
): SkewScanResult {
  const tag = opts.tag ?? findPreviousReleaseTag(repoDir);
  const allowlist = opts.allowlist ?? ALLOWLIST;
  const files = listUiModules(repoDir);

  // List every src/ui file that existed at `tag` in one git call.
  const taggedList = execFileSync("git", ["ls-tree", "-r", "--name-only", tag, "--", "src/ui"], {
    cwd: repoDir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  const existedAtTag = new Set(taggedList.split(/\r?\n/).filter(Boolean));

  const perFileRefs = new Map<string, StaticImportRef[]>();
  const neededAtTag = new Set<string>();
  for (const rel of files) {
    const refs = parseStaticUiImports(readFileSync(join(repoDir, rel), "utf8"), rel);
    perFileRefs.set(rel, refs);
    for (const r of refs) {
      if (existedAtTag.has(r.target)) neededAtTag.add(r.target);
    }
  }

  // Batch-read imported target modules at `tag`, expanding transitive `export * from` edges if needed.
  const tagSourceCache = new Map<string, string>();
  const parsedExportsCache = new Map<string, { names: Set<string>; reexportAll: string[] }>();
  let frontier = [...neededAtTag];
  while (frontier.length > 0) {
    const batch = readFilesAtTag(repoDir, tag, frontier);
    const nextFrontier: string[] = [];
    for (const [rel, src] of batch) {
      tagSourceCache.set(rel, src);
      const parsed = parseModuleExports(src, rel);
      parsedExportsCache.set(rel, parsed);
      for (const spec of parsed.reexportAll) {
        const sub = resolveUiModuleSpecifier(spec, rel);
        if (sub && existedAtTag.has(sub) && !tagSourceCache.has(sub) && !nextFrontier.includes(sub)) {
          nextFrontier.push(sub);
        }
      }
    }
    frontier = nextFrontier;
  }

  const resolvedExportsCache = new Map<string, Set<string>>();
  const exportsAtTag = (rel: string, visiting = new Set<string>()): Set<string> | null => {
    if (!existedAtTag.has(rel)) return null;
    const cached = resolvedExportsCache.get(rel);
    if (cached) return cached;
    const parsed = parsedExportsCache.get(rel);
    if (!parsed) return null;
    if (visiting.has(rel)) return new Set(parsed.names);
    visiting.add(rel);
    const all = new Set(parsed.names);
    for (const spec of parsed.reexportAll) {
      const sub = resolveUiModuleSpecifier(spec, rel);
      if (!sub) continue;
      const subExports = exportsAtTag(sub, visiting);
      if (subExports) {
        // Per ECMAScript `export * from`, `default` is never re-exported by `*`.
        for (const n of subExports) if (n !== "default") all.add(n);
      }
    }
    visiting.delete(rel);
    resolvedExportsCache.set(rel, all);
    return all;
  };

  const allowKey = (importer: string, target: string, name: string) => `${importer}\0${target}\0${name}`;
  const allowMap = new Map<string, AllowlistEntry>();
  for (const entry of allowlist) allowMap.set(allowKey(entry.importer, entry.target, entry.name), entry);
  const usedAllow = new Set<string>();

  const violations: SkewViolation[] = [];
  for (const [rel, refs] of perFileRefs) {
    for (const ref of refs) {
      const oldExports = exportsAtTag(ref.target);
      if (!oldExports) continue; // Brand-new module since `tag`: an older tab cannot hold a stale copy.
      if (oldExports.has(ref.name)) continue;
      const key = allowKey(rel, ref.target, ref.name);
      if (allowMap.has(key)) {
        usedAllow.add(key);
        continue;
      }
      violations.push({
        importer: rel,
        line: ref.line,
        specifier: ref.specifier,
        target: ref.target,
        name: ref.name,
        kind: ref.kind,
      });
    }
  }

  const staleAllowlist = allowlist.filter(e => !usedAllow.has(allowKey(e.importer, e.target, e.name)));
  return { tag, scannedFiles: files.length, violations, staleAllowlist };
}

/** Build an actionable failure message documenting the namespace-import fix pattern and ALLOWLIST. */
export function formatViolations(tag: string, violations: readonly SkewViolation[]): string {
  const first = violations[0]!;
  const nsVar = basename(first.target).replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase()).replace(/^[^a-zA-Z_$]/, "_");
  const exampleExpr = first.name === "default" ? `${nsVar}.default` : `${nsVar}.${first.name}`;
  const lines = [
    `Stale-tab static-import skew detected against release tag ${tag} (${violations.length} violation${violations.length === 1 ? "" : "s"}):`,
    ...violations.map(v => {
      const verb = v.kind === "reexport" ? "re-exports" : "imports";
      const binding = v.name === "default" ? "default" : `{ ${v.name} }`;
      return `  - ${v.importer}:${v.line} ${verb} ${binding} from "${v.specifier}" (${v.target} did not export "${v.name}" at ${tag})`;
    }),
    "",
    "Why this fails:",
    `  A browser tab opened on ${tag} keeps the older copy of any module it already loaded.`,
    "  When a newer module statically imports a named/default export that the older copy lacks,",
    '  ES module linking throws `does not provide an export named ...` and breaks the page.',
    "",
    "How to fix (preferred — namespace import with a feature check):",
    `  // Instead of: import ${first.name === "default" ? "def" : `{ ${first.name} }`} from "${first.specifier}";`,
    `  import * as ${nsVar} from "${first.specifier}";`,
    `  if (typeof ${exampleExpr} === "function") ${exampleExpr}(/* ... */); // or ${exampleExpr}?.(...)`,
    "",
    "Alternatives:",
    `  - Place the new export in a brand-new module file (a tab from ${tag} cannot have cached it).`,
    "  - Only if the target module is genuinely unreachable from an older tab, add a narrow entry",
    "    with a reason to ALLOWLIST in tests/ui-stale-tab-import-guard-m4548.test.ts (must be removed",
    "    once the next release tag includes the export).",
  ];
  return lines.join("\n");
}

// ── Test suite ──────────────────────────────────────────────────────────────────────────────────────

const scratchDirs: string[] = [];
function makeTempRepo(): { dir: string; git: (...args: string[]) => string; write: (rel: string, content: string) => void } {
  const dir = mkdtempSync(join(tmpdir(), "agend-m4548-"));
  scratchDirs.push(dir);
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (rel: string, content: string) => {
    const abs = join(dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf8");
  };
  git("init", "-q");
  return { dir, git, write };
}

afterEach(() => {
  for (const d of scratchDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("M-4548: UI stale-tab static-import skew guard", () => {
  let cachedLive: SkewScanResult | undefined;
  const liveScan = () => (cachedLive ??= scanUiStaleTabImports(REPO_ROOT));

  it("src/ui has no static named/default imports missing from the previous release tag", () => {
    const res = liveScan();
    expect(res.scannedFiles).toBeGreaterThan(100);
    expect(res.tag).toMatch(/^v\d+\.\d+\.\d+/);
    if (res.violations.length > 0) {
      throw new Error(formatViolations(res.tag, res.violations));
    }
    expect(res.violations).toEqual([]);
  });

  it("ALLOWLIST has no stale entries (every entry must correspond to a real skew against the previous release tag)", () => {
    const res = liveScan();
    expect(res.staleAllowlist).toEqual([]);
  });

  it("CI test-shard checks out full history (fetch-depth: 0) so release tags are always available", () => {
    const ci = parseYaml(readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }>;
    };
    const checkout = ci.jobs["test-shard"]?.steps?.find(s => typeof s.uses === "string" && s.uses.startsWith("actions/checkout@"));
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
  });

  it("flags static named, aliased, default, and re-exported bindings missing at the previous release tag, and documents the namespace-import fix & ALLOWLIST", () => {
    const r = makeTempRepo();
    r.write("src/ui/shared/base.js", "export const baseVal = 1;\nexport default function defBase() {}\n");
    r.write("src/ui/shared/helper.js", [
      'export * from "./base.js";',
      "export function oldFn() {}",
      "export const { destructA, nested: renamedB } = { destructA: 1, nested: 2 };",
      "const priv = 3; export { priv as exportedPriv };",
      "",
    ].join("\n"));
    r.write("src/ui/hub-attachments.js", "export function uploadChosen() {}\n");
    r.write("src/ui/panel.js", [
      'import { oldFn, destructA, renamedB, exportedPriv, baseVal } from "/assets/helper.js";',
      'import { uploadChosen } from "./hub-attachments.js";',
      "export const ok = [oldFn, destructA, renamedB, exportedPriv, baseVal, uploadChosen];",
      "",
    ].join("\n"));
    r.git("add", "-A");
    r.git("commit", "-qm", "v1.0.0 baseline");
    r.git("tag", "-a", "v1.0.0", "-m", "v1.0.0");

    // Control: clean baseline passes.
    expect(scanUiStaleTabImports(r.dir).violations).toEqual([]);

    // Introduce new exports after v1.0.0, then statically import/re-export them across specifier forms.
    r.write("src/ui/shared/helper.js", [
      'export * from "./base.js";',
      "export function oldFn() {}",
      "export const { destructA, nested: renamedB } = { destructA: 1, nested: 2 };",
      "const priv = 3; export { priv as exportedPriv };",
      "export function brandNewHelper() {}",
      "export default function newDefault() {}",
      "",
    ].join("\n"));
    r.write("src/ui/hub-attachments.js", "export function uploadChosen() {}\nexport function abortUpload() {}\n");
    r.write("src/ui/brand-new-module.js", "export function safeBecauseNewFile() {}\n");
    r.write("src/ui/panel.js", [
      'import newDef, { oldFn, brandNewHelper as aliasedNew, baseVal } from "/assets/helper.js";',
      'import { uploadChosen, abortUpload } from "/ui/js/hub-attachments.js?retry=1";',
      'import { safeBecauseNewFile } from "./brand-new-module.js";',
      'export { abortUpload as reexportedAbort } from "./hub-attachments.js";',
      "export const x = [newDef, oldFn, aliasedNew, baseVal, uploadChosen, abortUpload, safeBecauseNewFile];",
      "",
    ].join("\n"));

    const res = scanUiStaleTabImports(r.dir);
    expect(res.tag).toBe("v1.0.0");
    expect(res.violations).toEqual([
      { importer: "src/ui/panel.js", line: 1, specifier: "/assets/helper.js", target: "src/ui/shared/helper.js", name: "default", kind: "import" },
      { importer: "src/ui/panel.js", line: 1, specifier: "/assets/helper.js", target: "src/ui/shared/helper.js", name: "brandNewHelper", kind: "import" },
      { importer: "src/ui/panel.js", line: 2, specifier: "/ui/js/hub-attachments.js?retry=1", target: "src/ui/hub-attachments.js", name: "abortUpload", kind: "import" },
      { importer: "src/ui/panel.js", line: 4, specifier: "./hub-attachments.js", target: "src/ui/hub-attachments.js", name: "abortUpload", kind: "reexport" },
    ]);

    // Verify failure message documents both the namespace-import pattern and ALLOWLIST.
    const msg = formatViolations(res.tag, res.violations);
    expect(msg).toContain("v1.0.0");
    expect(msg).toContain("import * as ");
    expect(msg).toContain("ALLOWLIST");
    expect(msg).toContain("brandNewHelper");
    expect(msg).toContain("abortUpload");

    // Note: `export * from "./base.js"` does NOT re-export `default` per ESM spec, so `newDef` WAS flagged!
    // Switching to namespace imports (and keeping brand-new-module named import) clears all violations.
    r.write("src/ui/panel.js", [
      'import * as helper from "/assets/helper.js";',
      'import * as hubAttachments from "./hub-attachments.js";',
      'import { safeBecauseNewFile } from "./brand-new-module.js";',
      "export const x = [helper.default?.(), helper.brandNewHelper?.(), hubAttachments.abortUpload?.(), safeBecauseNewFile];",
      "",
    ].join("\n"));
    expect(scanUiStaleTabImports(r.dir).violations).toEqual([]);
  });

  it("supports narrow ALLOWLIST entries and flags stale entries once the export ships or disappears", () => {
    const r = makeTempRepo();
    r.write("src/ui/mod.js", "export const oldOne = 1;\n");
    r.write("src/ui/consumer.js", 'import { oldOne } from "./mod.js";\nexport const x = oldOne;\n');
    r.git("add", "-A");
    r.git("commit", "-qm", "v1.0.0");
    r.git("tag", "v1.0.0");

    r.write("src/ui/mod.js", "export const oldOne = 1;\nexport const newOne = 2;\n");
    r.write("src/ui/consumer.js", 'import { oldOne, newOne } from "./mod.js";\nexport const x = [oldOne, newOne];\n');

    const entry: AllowlistEntry = { importer: "src/ui/consumer.js", target: "src/ui/mod.js", name: "newOne", reason: "test exception" };
    const stale: AllowlistEntry = { importer: "src/ui/consumer.js", target: "src/ui/mod.js", name: "oldOne", reason: "already shipped" };
    const res = scanUiStaleTabImports(r.dir, { allowlist: [entry, stale] });
    expect(res.violations).toEqual([]);
    expect(res.staleAllowlist).toEqual([stale]);
  });

  it("on a tagged release commit compares against the previous release tag, and fails closed when no v* tag exists", () => {
    const r = makeTempRepo();
    r.write("src/ui/a.js", "export const v1 = 1;\n");
    r.git("add", "-A");
    r.git("commit", "-qm", "initial");

    // No v* tag at all (e.g. broken shallow clone): must fail closed, never silently skip.
    expect(() => findPreviousReleaseTag(r.dir)).toThrow(/No reachable v\* release tag/);

    r.git("tag", "v1.0.0");
    r.write("src/ui/a.js", "export const v1 = 1;\nexport const v2 = 2;\n");
    r.write("src/ui/b.js", 'import { v2 } from "./a.js";\nexport const x = v2;\n');
    r.git("add", "-A");
    r.git("commit", "-qm", "release v1.0.1");
    r.git("tag", "v1.0.1");

    // HEAD is tagged v1.0.1 -> compares against previous tag v1.0.0 and catches `v2`!
    expect(findPreviousReleaseTag(r.dir)).toBe("v1.0.0");
    const res = scanUiStaleTabImports(r.dir);
    expect(res.tag).toBe("v1.0.0");
    expect(res.violations.map(v => v.name)).toEqual(["v2"]);
  });
});
