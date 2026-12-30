/**
 * M-5908: every skill the fleet's agents have, read on demand for Fleet → Skills. Read-only: nothing is stored or written.
 *
 * An agent owns its folder, so everything read here is hostile input:
 * - only the folders in SKILL_PLACES are opened, and below them only folders that hold a SKILL.md;
 * - a link is never followed, wherever it sits below the agent's folder or the person's home;
 * - only regular files are opened (without following, without blocking on a pipe) and checked again once open;
 * - entries, depth, files and bytes are bounded, and a cut is reported;
 * - a text that looks like it holds a key or password is withheld whole (the scan works line by line, a private key spans lines).
 * What a skill can do beyond its words is reported as signals. They describe; no skill is ever called safe.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { parseDocument } from "yaml";
import { scanForSecrets } from "./agent-export.js";
import { trackedFiles } from "./agent-workspace.js";
import { BUNDLED_SKILLS_DIR, listBundledSkills, readBundledSkill } from "./bundled-skills.js";
import { requestContextSkillText } from "./request-context-knowledge.js";
import { isHiddenPath } from "./workspace-file-policy.js";

export const SKILL_LIMITS = Object.freeze({ perAgent: 200, rootEntries: 2000, files: 500, depth: 8, textBytes: 1024 * 1024, headerChars: 64 * 1024, parents: 40, description: 300, name: 80, path: 300 });

/** Where one AI tool looks. `own`: below the agent's folder, `parents`: the same below each parent up to the repository's root, `nested`: a skill inside another one's folder is a skill too, `home`: below the person's home, `system`: absolute. */
interface SkillPlaces { own: readonly string[]; parents: boolean; nested?: boolean; home: readonly string[]; system?: readonly string[]; sameName: "computer" | "agent" | "unknown" }
/** From each tool's documentation (M-5906, design note 2.2); Claude Code 2.1.358, Codex 0.180.0 and Kiro 3.3.0 were also tried. `sameName`: which one the tool uses when an agent's skill and one on the computer share a name. */
export const SKILL_PLACES: Readonly<Record<string, SkillPlaces>> = Object.freeze({
  "claude-code": { own: [".claude/skills"], parents: true, home: [".claude/skills"], sameName: "computer" },
  "codex": { own: [".agents/skills"], parents: true, nested: true, home: [".agents/skills", ".codex/skills"], system: ["/etc/codex/skills"], sameName: "unknown" },
  "kiro-cli": { own: [".kiro/skills"], parents: false, home: [".kiro/skills"], sameName: "agent" },
  "grok": { own: [".grok/skills", ".agents/skills", ".claude/skills", ".cursor/skills"], parents: true, home: [".grok/skills", ".agents/skills", ".claude/skills", ".cursor/skills"], sameName: "agent" },
  "muse": { own: [".agents/skills", ".claude/skills", ".codex/skills"], parents: false, home: [".agents/skills", ".claude/skills", ".codex/skills"], sameName: "unknown" },
  "antigravity": { own: [".agents/skills"], parents: true, home: [".agents/skills", ".gemini/config/skills"], sameName: "unknown" },
  "opencode": { own: [".agents/skills", ".opencode/skills", ".claude/skills"], parents: true, home: [".agents/skills", ".config/opencode/skills", ".claude/skills"], sameName: "unknown" },
  "opencode2": { own: [".agents/skills", ".opencode/skills"], parents: true, home: [".agents/skills", ".config/opencode/skills"], sameName: "unknown" },
});

export type SkillSource = "builtin" | "agent" | "project" | "computer";
export type SkillSignal = "onload" | "tools" | "hooks" | "plugin" | "server" | "scripts" | "other";
/** Why a text is not shown. "link": SKILL.md itself is a link. "unreadable": it is there and cannot be read as a plain file. */
export type SkillWithheld = { reason: "secret"; line: number } | { reason: "too_large" | "link" | "unreadable" };
export interface SkillAgent {
  name: string; backend: string; folder: string;
  /** Its folder is not on this computer's own system: a Windows computer, or another paired one. */
  remote?: "windows" | "other" | null;
  /** Claude Code with its own sign-in: that account's configuration folder. */
  configHome?: string;
}
export interface SkillVersion { hash: string; /** A link to another folder: listed, never read. */ linked: boolean; agents: string[]; folders: string[]; header: string | null; files: string[]; hiddenFiles: number; cut: boolean; changed: string | null; signals: SkillSignal[]; withheld: SkillWithheld | null }
/** `id` names a row in a request; `name` is only for showing (its special characters are spelled out). */
export interface SkillRow { id: string; name: string; description: string; source: SkillSource; /** AgEnD ships a skill of this name with another text (changed here, or from another release). */ differs: boolean; versions: SkillVersion[]; hiddenFor: string[]; ownFor: string[] }
export interface SkillList { skills: SkillRow[]; unread: Array<{ agent: string; reason: "windows" | "other" | "no_folder" | "too_many" }>; linkedFolders: string[] }

// ── What is shown ──

/** Control, invisible and direction-changing characters, spelled out so they cannot change how the rest reads. Newlines and tabs stay in a text. */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;
const mark = (c: string): string => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
export function plainText(text: string): string { return text.replace(/\r\n/g, "\n").replace(INVISIBLE, mark); }
function plainLine(text: string, max: number): string {
  const line = plainText(text.trim()).replace(/[\n\t]+/g, " "), chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : line;
}
/** The scan also reads the text without its invisible characters: one inside a key must not hide it. */
function secretLine(text: string): number | null {
  const hit = scanForSecrets("SKILL.md", text)[0] ?? scanForSecrets("SKILL.md", text.replace(/\r\n/g, "\n").replace(INVISIBLE, ""))[0];
  return hit ? hit.line : null;
}
/** A name or path as shown: one that itself looks like a key is not. */
const nameLine = (text: string, max: number): string => (secretLine(text) === null ? plainLine(text, max) : "[…]");

// ── What a SKILL.md says about itself ──

const KNOWN_FIELDS = new Set(["name", "description", "when_to_use", "license", "compatibility", "metadata", "argument-hint", "arguments", "disable-model-invocation", "user-invocable", "paths", "disallowed-tools", "allowed-tools", "hooks",
  "roles"]);   // `roles` is AgEnD's own (who gets a built-in skill)
interface Header { fields: Set<string>; name: string | null; description: string }
export function readHeader(raw: string): Header {
  const text = raw.replace(/^\uFEFF/, ""), fields = new Set<string>();
  const block = /^---[ \t]*\r?\n([\s\S]*?)(?:\r?\n---[ \t]*(?:\r?\n|$)|$(?![\s\S]))/.exec(text)?.[1]?.slice(0, SKILL_LIMITS.headerChars);
  if (block === undefined) return { fields, name: null, description: "" };
  let parsed: Record<string, unknown> = {};
  try {
    const doc = parseDocument(block, { uniqueKeys: false }), value: unknown = doc.toJS({ maxAliasCount: 20 });
    if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch { /* a header the parser refuses is still read line by line below: a tool may be more lenient */ }
  for (const key of Object.keys(parsed)) fields.add(key.trim().toLowerCase());
  for (const m of block.matchAll(/^["']?([A-Za-z][\w-]*)["']?[ \t]*:/gm)) fields.add(m[1]!.toLowerCase());
  const said = (key: string): string => (typeof parsed[key] === "string" ? parsed[key] as string : new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(block)?.[1]?.replace(/^["']|["']$/g, "") ?? "");
  return { fields, name: said("name").trim() || null, description: said("description").trim() };
}
/** Signals of one SKILL.md. `!` before a backtick, and a code block opened with `!`, run as the skill loads (Claude Code):
 * the block also in a list or after other words on its line (M-5906, measured on 2.1.358). */
export function textSignals(text: string, { fields }: Pick<Header, "fields"> = readHeader(text)): Set<SkillSignal> {
  const out = new Set<SkillSignal>();
  if (/!`|`{3}!/.test(text) || /^[ \t>]*(?:`{3,}|~{3,})[ \t]*!/m.test(text)) out.add("onload");
  for (const f of fields) {
    const flat = f.replace(/[_-]/g, "");
    if (flat === "allowedtools") out.add("tools"); else if (f === "hooks") out.add("hooks"); else if (!KNOWN_FIELDS.has(f)) out.add("other");
  }
  return out;
}

/** What a Codex skill's agents/openai.yaml asks for: "server" only for an entry in dependencies.tools that names an MCP server.
 * "other" for any other dependency, and for a file that cannot be understood: it is never passed over. */
export function dependencySignal(yaml: string): "server" | "other" | null {
  try {
    const doc = parseDocument(yaml, { uniqueKeys: false });
    if (doc.errors.length) return "other";
    const value: unknown = doc.toJS({ maxAliasCount: 20 });
    if (value === null || value === undefined) return null;
    if (typeof value !== "object" || Array.isArray(value)) return "other";
    if (!("dependencies" in value)) return null;
    const tools = (value.dependencies as { tools?: unknown } | null)?.tools;
    const named = (t: unknown): boolean => { const e = t as { type?: unknown; value?: unknown } | null; return typeof e?.type === "string" && e.type.trim().toLowerCase() === "mcp" && typeof e.value === "string" && e.value.trim() !== ""; };
    return Array.isArray(tools) && tools.some(named) ? "server" : "other";
  } catch { return "other"; }
}

// ── Reading, without following anything ──

const under = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
type Kind = "dir" | "link" | "none";
/** `rel` below `base` (a real path): a folder reached through real folders only, or where a link stands in the way. */
async function folderKind(base: string, rel: string): Promise<Kind> {
  let at = base;
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    const st = await lstat(at).catch(() => null);
    if (!st) return "none";
    if (st.isSymbolicLink()) return "link";
    if (!st.isDirectory()) return "none";
  }
  return "dir";
}
type Read = { ok: true; text: string; mtime: Date } | { ok: false; reason: "missing" } | { ok: false; reason: "too_large"; text: string; mtime: Date };
/** One regular file, whose real place is still the one asked for once it is open. */
async function readRegular(path: string): Promise<Read> {
  const before = await lstat(path).catch(() => null);
  if (!before?.isFile()) return { ok: false, reason: "missing" };
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!fh) return { ok: false, reason: "missing" };
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev || await realpath(path).catch(() => null) !== path) return { ok: false, reason: "missing" };
    const buf = Buffer.alloc(SKILL_LIMITS.textBytes + 1);
    let n = 0;
    while (n < buf.length) { const { bytesRead } = await fh.read(buf, n, buf.length - n, n); if (!bytesRead) break; n += bytesRead; }
    if (n > SKILL_LIMITS.textBytes) return { ok: false, reason: "too_large", text: buf.subarray(0, SKILL_LIMITS.textBytes).toString("utf8"), mtime: st.mtime };
    return { ok: true, text: buf.subarray(0, n).toString("utf8"), mtime: st.mtime };
  } finally { await fh.close().catch(() => {}); }
}
interface Entry { name: string; dir: boolean; file: boolean; link: boolean }
/** A folder's entries, at most `max` of them, sorted. */
async function entriesOf(dir: string, max: number): Promise<{ entries: Entry[]; cut: boolean }> {
  const entries: Entry[] = [];
  let cut = false;
  try {
    for await (const e of await opendir(dir)) {
      if (entries.length >= max) { cut = true; break; }
      entries.push({ name: e.name, dir: e.isDirectory(), file: e.isFile(), link: e.isSymbolicLink() });
    }
  } catch { /* gone or not readable: what was read so far */ }
  return { entries: entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)), cut };
}

const PLAIN_FILE = /(?:^|\/)(?:license|licence|notice|readme|changelog|authors|copying)$|\.(?:md|markdown|mdx|txt|rst|json|jsonl|ya?ml|toml|csv|tsv|xml|html?|css|svg|png|jpe?g|gif|webp|avif|bmp|ico|pdf|docx|xlsx|pptx|ttf|otf|woff2?)$/i;
const sha = (...parts: string[]): string => { const h = createHash("sha256"); for (const p of parts) h.update(`${Buffer.byteLength(p)}:`).update(p); return h.digest("hex").slice(0, 32); };

interface Found { name: string; dir: string; main: string; linked: boolean; textHash: string; version: string; builtin: boolean; header: Header; files: string[]; hiddenFiles: number; cut: boolean; changed: Date | null; signals: SkillSignal[]; withheld: SkillWithheld | null; safeDescription: string }

/** The shipped texts by name: a skill is built in only when its text is one AgEnD ships, whatever any file in the agent's folder claims (M-5907). */
function shippedHashes(dir: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const { name } of listBundledSkills(dir)) {
    const r = readBundledSkill(name, dir), texts = new Set<string>();
    if (r.ok) for (const mode of [null, "active", "draining", "off"] as const) { try { texts.add(sha(requestContextSkillText(name, r.text, mode))); } catch { /* not a text this mode changes */ } }
    out.set(name, texts);
  }
  return out;
}

/** A folder's SKILL.md, in any case (one file on a Mac or on Windows) and whatever it is: one that cannot be read is said, never left out. */
async function mainOf(dir: string): Promise<{ name: string; link: boolean } | null> {
  const st = await lstat(join(dir, "SKILL.md")).catch(() => null), named = (await entriesOf(dir, SKILL_LIMITS.files)).entries.filter((e) => !e.dir && e.name.toLowerCase() === "skill.md");
  return named.find((e) => e.name === "SKILL.md") ?? named[0] ?? (st && !st.isDirectory() ? { name: "SKILL.md", link: st.isSymbolicLink() } : null);
}
async function readSkill(dir: string, name: string, shipped: Map<string, Set<string>>): Promise<Found | null> {
  const file = await mainOf(dir);
  if (!file) return null;
  // Too long to show: its first part still says what the skill can do.
  const main = await readRegular(join(dir, file.name)), unread = !main.ok && main.reason === "missing", text = "text" in main ? main.text : "", header = readHeader(text), signals = textSignals(text, header), files: string[] = [], shape: string[] = [];
  let hiddenFiles = 0, cut = false, seen = 0;
  const walk = async (at: string, rel: string, depth: number): Promise<void> => {
    const { entries, cut: more } = await entriesOf(at, SKILL_LIMITS.files);
    cut ||= more;
    for (const e of entries) {
      if (seen >= SKILL_LIMITS.files) { cut = true; return; }
      seen++;
      const path = rel ? `${rel}/${e.name}` : e.name, abs = join(at, e.name);
      if (e.dir) {
        if (e.name === ".git") continue;
        if (e.name === ".claude-plugin" && (await lstat(join(abs, "plugin.json")).catch(() => null))) signals.add("plugin");
        if (depth >= SKILL_LIMITS.depth) cut = true; else await walk(abs, path, depth + 1);
        continue;
      }
      const st = e.link ? null : await lstat(abs).catch(() => null), runs = e.link || !st?.isFile() || (st.mode & 0o111) !== 0 || !PLAIN_FILE.test(path);
      shape.push(`${path}\0${st?.size ?? -1}\0${runs ? 1 : 0}`);
      if (runs && !(e.link && path === file.name)) signals.add("scripts");
      // A second skill, or a Codex description that names tools to add, counts as part of this one.
      if (path !== file.name && e.name.toLowerCase() === "skill.md") { const r = await readRegular(abs); if ("text" in r) for (const x of textSignals(r.text)) signals.add(x); }
      if (/(?:^|\/)agents\/openai\.ya?ml$/i.test(path)) { const r = await readRegular(abs); const said = r.ok ? dependencySignal(r.text) : "other"; if (said) signals.add(said); }
      if (isHiddenPath(path) || secretLine(path) !== null) hiddenFiles++; else files.push(plainLine(path, SKILL_LIMITS.path));
    }
  };
  await walk(dir, "", 0);
  const textHash = sha(text), builtin = main.ok && shape.length === 1 && !!shipped.get(name)?.has(textHash);
  const line = builtin ? null : secretLine(text);
  return { name, dir, main: file.name, linked: false, textHash, version: sha(textHash, [...signals].sort().join(), ...shape), builtin, header, files, hiddenFiles, cut, changed: "mtime" in main ? main.mtime : null, signals: builtin ? [] : [...signals],
    withheld: unread ? { reason: file.link ? "link" : "unreadable" } : !main.ok ? { reason: "too_large" } : line !== null ? { reason: "secret", line } : null,
    // A description can fold several lines into one, so it is scanned once more as it will be shown.
    safeDescription: line !== null || secretLine(header.description) !== null ? "" : plainLine(header.description, SKILL_LIMITS.description) };
}
const linkedSkill = (dir: string, name: string): Found => ({ name, dir, main: "SKILL.md", linked: true, textHash: "", version: sha("linked", dir), builtin: false, header: { fields: new Set(), name: null, description: "" }, files: [], hiddenFiles: 0, cut: false, changed: null, signals: [], withheld: null, safeDescription: "" });

// ── The whole list ──

interface FolderRead { skills: Found[]; linked: boolean; cut: boolean }
interface Place { base: string; rel: string; source: "computer" | "own" | "parent"; nested?: boolean }
interface Kept { row: SkillRow; texts: Map<string, { path: string; textHash: string }> }

async function placesOf(agent: SkillAgent, root: string, home: string, system: (p: string) => string): Promise<Place[]> {
  const where = SKILL_PLACES[agent.backend];
  if (!where) return [];
  const out: Place[] = where.own.map((rel) => ({ base: root, rel, source: "own" as const }));
  if (where.parents) {
    const above: string[] = [];
    let at = root, repo = false;
    for (let i = 0; i < SKILL_LIMITS.parents; i++) {
      if (await lstat(join(at, ".git")).catch(() => null)) { repo = true; break; }
      const up = dirname(at);
      if (up === at) break;
      at = up; above.push(at);
    }
    // Outside a repository the tools look in the agent's folder only. The home folder's own are listed as the computer's.
    if (repo) for (const base of above) if (base !== home) out.push(...where.own.map((rel) => ({ base, rel, source: "parent" as const })));
  }
  for (const rel of where.home) {
    if (agent.backend === "claude-code" && agent.configHome) {
      const own = await lstat(join(agent.configHome, "skills")).catch(() => null);
      // AgEnD links each account's skills folder to the shared one; a real folder there is that account's own.
      out.push(own?.isDirectory() ? { base: await realpath(agent.configHome).catch(() => agent.configHome!), rel: "skills", source: "computer" } : { base: home, rel, source: "computer" });
    } else out.push({ base: home, rel, source: "computer" });
  }
  for (const abs of where.system ?? []) { const p = system(abs); out.push({ base: dirname(p), rel: basename(p), source: "computer" }); }
  return where.nested ? out.map((p) => ({ ...p, nested: true })) : out;
}

export interface SkillInventoryOptions { home?: string; bundled?: string; system?: (path: string) => string }
export class SkillInventory {
  private running: Promise<Map<string, Kept>> | null = null;
  private last: Map<string, Kept> | null = null;
  private view: SkillList | null = null;
  constructor(private readonly options: SkillInventoryOptions = {}) {}

  /** The list, read now. A second caller while one is running gets that one's answer. */
  async list(agents: readonly SkillAgent[]): Promise<SkillList> { await this.scan(agents); return this.view!; }

  /** One version's SKILL.md, read again: only a skill the list named, and only the text it named. */
  async text(agents: readonly SkillAgent[], id: string, version: string): Promise<{ ok: true; text: string } | { ok: false; reason: "not_found" | "changed" | "withheld" }> {
    const kept = (this.last ?? await this.scan(agents)).get(id), row = kept?.row.versions.find((v) => v.hash === version), at = kept?.texts.get(version);
    if (!row || !at) return { ok: false, reason: kept ? "changed" : "not_found" };
    if (row.withheld) return { ok: false, reason: "withheld" };
    const r = await readRegular(at.path);
    if (!r.ok || sha(r.text) !== at.textHash) return { ok: false, reason: "changed" };
    return { ok: true, text: plainText(r.text) };
  }

  private scan(agents: readonly SkillAgent[]): Promise<Map<string, Kept>> {
    this.running ??= this.read(agents).then((kept) => (this.last = kept)).finally(() => { this.running = null; });
    return this.running;
  }

  private async read(agents: readonly SkillAgent[]): Promise<Map<string, Kept>> {
    const home = await realpath(this.options.home ?? homedir()).catch(() => this.options.home ?? homedir()), system = this.options.system ?? ((p: string) => p);
    const shipped = shippedHashes(this.options.bundled ?? BUNDLED_SKILLS_DIR), folders = new Map<string, Promise<FolderRead>>(), tracked = new Map<string, Promise<Set<string>>>();
    const kept = new Map<string, Kept>(), unread: SkillList["unread"] = [], linkedFolders = new Set<string>();
    const show = (path: string, root: string | null): string => nameLine(root && under(path, root) ? relative(root, path) : under(path, home) ? `~/${relative(home, path)}` : path, SKILL_LIMITS.path);
    const folder = (p: Place): Promise<FolderRead> => {
      const key = `${p.nested ? "+" : ""}${join(p.base, p.rel)}`;
      let r = folders.get(key);
      if (!r) folders.set(key, r = readFolder(p, shipped));
      return r;
    };
    for (const agent of agents) {
      if (agent.remote) { unread.push({ agent: agent.name, reason: agent.remote }); continue; }
      const root = isAbsolute(agent.folder) ? await realpath(agent.folder).catch(() => null) : null;
      if (!root || !(await lstat(root).catch(() => null))?.isDirectory()) { unread.push({ agent: agent.name, reason: "no_folder" }); continue; }
      const mine: Array<{ key: string; found: Found; computer: boolean }> = [], done = new Set<string>();
      let cut = false;
      for (const place of await placesOf(agent, root, home, system)) {
        const at = join(place.base, place.rel);
        if (done.has(at)) continue;   // an agent working in the home folder: its own folder is the computer's too
        done.add(at);
        const computer = place.source === "computer" || place.base === home, read = await folder(place);
        if (read.linked) { linkedFolders.add(show(at, place.source === "own" && !computer ? root : null)); continue; }
        cut ||= read.cut;
        for (const found of read.skills) {
          if (mine.length >= SKILL_LIMITS.perAgent) { cut = true; break; }
          let source: SkillSource = found.builtin ? "builtin" : computer ? "computer" : place.source === "parent" ? "project" : "agent";
          if (source === "agent") {
            let t = tracked.get(at);
            if (!t) tracked.set(at, t = trackedFiles(root, place.rel));
            if ((await t).has(join(relative(root, found.dir), found.main))) source = "project";
          }
          const id = sha(source, found.name);
          mine.push({ key: id, found, computer });
          const shownAt = show(found.dir, computer ? null : root);
          let k = kept.get(id);
          if (!k) kept.set(id, k = { row: { id, name: nameLine(found.name, SKILL_LIMITS.name), description: "", source, differs: false, versions: [], hiddenFor: [], ownFor: [] }, texts: new Map() });
          if (!found.linked && found.withheld?.reason !== "link" && found.withheld?.reason !== "unreadable" && source !== "builtin" && shipped.has(found.name)) k.row.differs = true;
          k.row.description ||= found.safeDescription;
          let v = k.row.versions.find((x) => x.hash === found.version);
          if (!v) {
            const inside = found.withheld?.reason === "secret" ? null : found.header.name;
            k.row.versions.push(v = { hash: found.version, linked: found.linked, agents: [], folders: [], header: inside && inside !== found.name ? nameLine(inside, SKILL_LIMITS.name) : null, files: found.files, hiddenFiles: found.hiddenFiles, cut: found.cut,
              changed: source === "computer" ? found.changed?.toISOString() ?? null : null, signals: found.signals, withheld: found.withheld });
            if (!found.linked) k.texts.set(found.version, { path: join(found.dir, found.main), textHash: found.textHash });
          }
          if (!v.agents.includes(agent.name)) v.agents.push(agent.name);
          if (!v.folders.includes(shownAt)) v.folders.push(shownAt);
        }
      }
      if (cut) unread.push({ agent: agent.name, reason: "too_many" });
      // The same name in the agent's folder and on the computer: say which one the tool uses, where its documentation does.
      const rule = SKILL_PLACES[agent.backend]?.sameName;
      for (const a of mine) for (const b of mine) {
        if (a.computer || !b.computer || a.found.name !== b.found.name || a.found.linked || b.found.linked) continue;
        const loser = rule === "computer" ? kept.get(a.key)!.row.hiddenFor : rule === "agent" ? kept.get(b.key)!.row.ownFor : null;
        if (loser && !loser.includes(agent.name)) loser.push(agent.name);
      }
    }
    const order = (a: SkillRow, b: SkillRow): number => a.name.localeCompare(b.name, "en") || a.source.localeCompare(b.source, "en");
    this.view = { skills: [...kept.values()].map((k) => k.row).sort(order), unread, linkedFolders: [...linkedFolders].sort() };
    return kept;
  }
}

async function readFolder(p: Place, shipped: Map<string, Set<string>>): Promise<FolderRead> {
  const kind = await folderKind(p.base, p.rel);
  if (kind !== "dir") return { skills: [], linked: kind === "link", cut: false };
  const at = join(p.base, p.rel), { entries, cut } = await entriesOf(at, SKILL_LIMITS.rootEntries), skills: Found[] = [];
  let more = cut, visited = 0;
  // Codex also loads a skill inside another one's folder, but none below a folder whose name starts with a dot.
  const below = async (dir: string, depth: number): Promise<void> => {
    const inside = await entriesOf(dir, SKILL_LIMITS.files);
    more ||= inside.cut;
    for (const e of inside.entries) {
      if (!e.dir || e.name.startsWith(".")) continue;
      if (depth > SKILL_LIMITS.depth || ++visited > SKILL_LIMITS.files || skills.length > SKILL_LIMITS.perAgent) { more = true; return; }
      const found = await readSkill(join(dir, e.name), e.name, shipped);
      if (found) skills.push(found);
      await below(join(dir, e.name), depth + 1);
    }
  };
  for (const e of entries) {
    if (skills.length > SKILL_LIMITS.perAgent) { more = true; break; }
    if (e.link) { skills.push(linkedSkill(join(at, e.name), e.name)); continue; }
    if (!e.dir) continue;
    const found = await readSkill(join(at, e.name), e.name, shipped);
    if (found) skills.push(found);
    if (p.nested && !e.name.startsWith(".")) await below(join(at, e.name), 1);
  }
  return { skills, linked: false, cut: more };
}
