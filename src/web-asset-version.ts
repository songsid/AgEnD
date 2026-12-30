/**
 * M-3314 (measured in M-3312): the web app's files under a version, cached for good, and its module graph preloaded.
 *
 * Over a slow link every file was a round trip (`no-store`), and the app's ES modules arrived in about fourteen waves —
 * each one learnt only from the one before. Now:
 *
 * - **A version in the path.** `/assets/v-<V>/<name>` and `/ui/js/v-<V>/<name>` serve exactly what the plain paths serve,
 *   through the same gates (the request is rewritten to the plain path before anything routes it), but with
 *   `max-age=31536000, immutable` — `public` for /assets (served to anyone), `private` for /ui/js (a session's). <V> is
 *   a hash of every file of the ui directory, so an update or a rollback is a new <V>: nothing cached is reused across.
 *   The plain paths stay as they were (`no-store`) for every page that names them.
 * - **Never mixed versions.** A tab opened on an older <V> that loads a module later asks for that older <V>: it gets a
 *   module that throws a SyntaxError (a stylesheet: 404), which is what the stale-tab prompt (#3822) already recognises
 *   — "this tab is older than AgEnD" with Reload — instead of a new file linked into old ones.
 * - **One import map** in the app shell maps `/assets/` and `/ui/js/` to the versioned paths, so the 800-odd absolute
 *   and relative imports in the modules need no change; it maps the versioned prefixes to themselves, so a module's
 *   relative import (already versioned by its own URL) is not versioned twice.
 * - **modulepreload.** The server reads the modules' static imports once (buildModuleGraph); the shell names the whole
 *   static closure of what this load opens, so the browser asks for all of it at once (one wave, not fourteen). The
 *   panels loaded later (Settings, Fleet…) are warmed the same way from the graph the shell carries (module-warm.js).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, type BigIntStats } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";

/** The ui directory beside this module (src/ui in tests, dist/ui when installed) — the one the file routes read. */
export const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "ui");

/** A versioned path: the area (`assets` or `ui/js`), the version, the rest (the plain path's name). */
export const VERSIONED_ASSET_PATH = /^\/(assets|ui\/js)\/v-([0-9a-f]{12})\/([^/?#]+)$/;
export const IMMUTABLE_PUBLIC = "public, max-age=31536000, immutable";
export const IMMUTABLE_PRIVATE = "private, max-age=31536000, immutable";
/** What an older tab's module request gets: the stale-tab prompt's SyntaxError, never a newer file. */
export const STALE_MODULE_BODY = "throw new SyntaxError(\"AgEnD was updated: this tab is older than the server. Reload it.\");\n";

function filesUnder(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(dir, p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

// Keep the latest observations separate from the startup hashes: a changed file must
// stay stale on subsequent checks, and a rollback to the original bytes must recover.
type Observed = Map<string, { stat: BigIntStats; sum: string }>;
function fileHash(path: string, observed?: Observed): string {
  const stat = observed && statSync(path, { bigint: true });
  const prior = observed?.get(path);
  if (prior && stat && prior.stat.dev === stat.dev && prior.stat.ino === stat.ino &&
      prior.stat.size === stat.size && prior.stat.mtimeNs === stat.mtimeNs && prior.stat.ctimeNs === stat.ctimeNs) {
    return prior.sum;
  }
  const sum = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (observed && stat) observed.set(path, { stat, sum });
  return sum;
}

/** Every file of `uiDir` (its path under it) and the SHA-256 of its bytes, in a fixed order. */
function snapshotOf(uiDir: string, observed?: Observed): Map<string, string> {
  const files = new Map<string, string>();
  for (const f of filesUnder(uiDir).sort()) files.set(f, fileHash(join(uiDir, f), observed));
  return files;
}
const versionOf = (files: ReadonlyMap<string, string>): string => {
  const h = createHash("sha256");
  for (const [f, sum] of files) { h.update(f); h.update("\0"); h.update(sum); h.update("\0"); }
  return h.digest("hex").slice(0, 12);
};

/** <V>: the first 12 hex of a SHA-256 over every file of `uiDir` (its path and its bytes' hash), in a fixed order. */
export function computeAssetVersion(uiDir: string = UI_DIR): string { return versionOf(snapshotOf(uiDir)); }

/**
 * This process's <V> and the files it describes, taken once — eagerly when the listener starts (warmAssetVersion), so
 * it describes the files this process started with. An update or a rollback rewrites the files under a still-running
 * process (npm replaces the package, then the fleet restarts — minutes later, #4148): what is served under <V> must be
 * exactly what <V> named, so a versioned file is checked against this snapshot on every request (assetIntact), and the
 * shell is versioned only while the whole directory still matches (assetsUnchanged).
 */
let memo: { dir: string; v: string; files: Map<string, string>; observed: Observed; checkedAt: number; ok: boolean } | null = null;
function snapshot(uiDir: string = UI_DIR) {
  if (!memo || memo.dir !== uiDir) {
    const observed: Observed = new Map();
    const files = snapshotOf(uiDir, observed);
    memo = { dir: uiDir, v: versionOf(files), files, observed, checkedAt: -Infinity, ok: true };
  }
  return memo;
}
/** This process's <V>. */
export function assetVersion(uiDir: string = UI_DIR): string { return snapshot(uiDir).v; }
/** Take the snapshot now (the listener's start), not at the first page, which may come after an update rewrote the files. */
export function warmAssetVersion(): void { try { snapshot(); } catch { /* no ui directory: nothing is versioned */ } }
/** Whether `sha256Hex` (lowercase hex), served as the ui file `rel`, matches what <V> describes. */
export function assetHashMatches(rel: string, sha256Hex: string): boolean {
  const want = snapshot().files.get(rel.split("\\").join("/"));
  return want !== undefined && want === sha256Hex;
}
/** Whether `bytes`, served as the ui file `rel`, are exactly what <V> describes (a file changed or added since: no). */
export function assetIntact(rel: string, bytes: Buffer | string): boolean {
  return assetHashMatches(rel, createHash("sha256").update(bytes).digest("hex"));
}
/** Re-enumerate at most once a second so additions and deletions also invalidate the shell. */
export function assetsUnchanged(now: number = performance.now(), uiDir: string = UI_DIR): boolean {
  try {
    const snap = snapshot(uiDir);
    if (now - snap.checkedAt < 1000) return snap.ok;
    snap.checkedAt = now;
    snap.ok = false;
    const names = filesUnder(uiDir);
    snap.ok = names.length === snap.files.size && names.every(name => {
      const expected = snap.files.get(name);
      return expected !== undefined && fileHash(join(uiDir, name), snap.observed) === expected;
    });
    return snap.ok;
  } catch { return false; }
}
/** Tests: whether the snapshot was taken already (without taking it). */
export function assetVersionTaken(): boolean { return memo !== null; }
/** Tests: the snapshot's file hashes, to change as if the files on disk had been rewritten since (forces a re-check). */
export function assetSnapshotForTests(): Map<string, string> { const snap = snapshot(); snap.checkedAt = -Infinity; return snap.files; }
/** Tests and smokes: forget the snapshot, or pin <V> over the files as they are (what an update looks like to an open tab). */
export function resetAssetVersion(pin?: string): void {
  memo = null;
  if (pin) snapshot().v = pin;
}

const marks = new WeakMap<IncomingMessage, { current: boolean; version: string }>();

/**
 * Before anything routes the request (the public link's route list, the session gate, the handlers): a versioned path
 * is rewritten to its plain path, and the request remembers it was versioned and whether that is this process's <V>.
 * Anything else is left as it is. Once per request (the public link's gateway and the listener both call it).
 */
export function takeAssetVersion(req: IncomingMessage, current: () => string = () => assetVersion()): void {
  if (marks.has(req)) return;
  const raw = req.url ?? "/";
  const q = raw.search(/[?#]/);
  const path = q < 0 ? raw : raw.slice(0, q);
  const m = VERSIONED_ASSET_PATH.exec(path);
  if (!m) return;
  req.url = `/${m[1]}/${m[3]}${q < 0 ? "" : raw.slice(q)}`;
  marks.set(req, { current: m[2] === current(), version: m[2] });
}

/** The version mark takeAssetVersion left (undefined: a plain path). */
export function assetVersionMark(req: IncomingMessage): { current: boolean; version: string } | undefined { return marks.get(req); }

/** A request for an older (or another) <V>: a module that throws the stale-tab SyntaxError; anything else 404. */
export function answerStaleAsset(res: ServerResponse, path: string): void {
  if (path.endsWith(".js")) {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    res.end(STALE_MODULE_BODY);
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error: "not found" }));
}

/** A stylesheet served under <V>: its own `url("/assets/…")` (fonts, @import) under the same <V>. */
export function versionCss(css: string, version: string): string {
  return css.split('url("/assets/').join(`url("/assets/v-${version}/`);
}

export type ModuleGraph = ReadonlyMap<string, readonly string[]>;

const STATIC_IMPORT = /(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"'\n]+)["']/g;

/** The static imports of a module's source (side-effect imports and re-exports included; dynamic `import()` not). */
export function staticImportsOf(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(STATIC_IMPORT)) out.push(m[1]);
  for (const m of source.matchAll(/(?:import|export)\{[^}]*\}from"([^"]+)"/g)) out.push(m[1]);   // minified vendor files
  for (const m of source.matchAll(/import\s*\w+\s*from"([^"]+)"/g)) out.push(m[1]);
  return [...new Set(out)];
}

/**
 * The served modules (every `/assets/<name>.js`, every `/ui/js/<name>.js`) and the served modules each one imports
 * statically, by plain URL. An import that names nothing served (a vendor path, a typo in a comment) is left out, so a
 * preload never asks for a file that is not there.
 */
export function buildModuleGraph(uiDir: string, assets: ReadonlyArray<readonly [string, string]>): ModuleGraph {
  const files = new Map<string, string>();
  for (const [name, file] of assets) if (name.endsWith(".js")) files.set(`/assets/${name}`, join(uiDir, file));
  for (const f of readdirSync(uiDir)) if (/^[a-z0-9_-]+\.js$/.test(f)) files.set(`/ui/js/${f}`, join(uiDir, f));
  const graph = new Map<string, string[]>();
  for (const [url, file] of files) {
    let source: string;
    try { source = readFileSync(file, "utf-8"); } catch { continue; }
    const deps: string[] = [];
    for (const spec of staticImportsOf(source)) {
      if (!spec.startsWith("/") && !spec.startsWith("./") && !spec.startsWith("../")) continue;
      const to = new URL(spec, `http://h${url}`).pathname;
      if (files.has(to) && to !== url && !deps.includes(to)) deps.push(to);
    }
    graph.set(url, deps);
  }
  return graph;
}

/** Every module the entries import statically, directly or not, the entries first (breadth first). */
export function staticClosure(graph: ModuleGraph, entries: readonly string[]): string[] {
  const seen = new Set<string>(), queue = entries.filter(e => graph.has(e));
  for (const e of queue) seen.add(e);
  for (let i = 0; i < queue.length; i++) for (const d of graph.get(queue[i]) ?? []) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  return queue;
}

/**
 * How many waves of requests loading `entries` takes when `preloaded` are asked for at once up front: a module that is
 * not preloaded is asked for only once the module importing it has arrived. 1 = everything in the first wave.
 */
export function loadWaves(graph: ModuleGraph, entries: readonly string[], preloaded: ReadonlySet<string>): number {
  const wave = new Map<string, number>();
  const queue: string[] = [];
  for (const e of entries) if (graph.has(e) && !wave.has(e)) { wave.set(e, 1); queue.push(e); }
  for (const p of preloaded) if (graph.has(p) && !wave.has(p)) { wave.set(p, 1); queue.push(p); }
  // Breadth first by wave: a module's import arrives one wave after it unless it was asked for earlier.
  for (let i = 0; i < queue.length; i++) {
    const u = queue[i], w = wave.get(u)!;
    for (const d of graph.get(u) ?? []) if (!wave.has(d)) { wave.set(d, w + 1); queue.push(d); }
  }
  let max = 0;
  for (const u of staticClosure(graph, entries)) max = Math.max(max, wave.get(u) ?? 0);
  return max;
}

/** A plain module URL under <V>. */
export const versioned = (url: string, version: string): string => url.replace(/^\/(assets|ui\/js)\//, `/$1/v-${version}/`);

/**
 * The app shell under <V>: its own `/assets/` scripts and stylesheets versioned, then — before any of them — the import
 * map and one modulepreload per module of `preload`, and (when given) the module graph module-warm.js reads for the
 * panels opened later. `<script type="importmap">` is the one inline script spelling sendPanelHtml gives the nonce to
 * besides a bare `<script>`; the graph is data (`application/json`), which no policy runs.
 */
export function versionShell(html: string, version: string, preload: readonly string[], graph?: ModuleGraph): string {
  const pre = `/v-${version}/`;
  const map = { imports: { "/assets/": `/assets${pre}`, "/ui/js/": `/ui/js${pre}`, [`/assets${pre}`]: `/assets${pre}`, [`/ui/js${pre}`]: `/ui/js${pre}` } };
  const head = [`<script type="importmap">${JSON.stringify(map)}</script>`,
    ...preload.map(u => `<link rel="modulepreload" href="${versioned(u, version)}">`),
    ...(graph ? [`<script type="application/json" id="agend-modules">${JSON.stringify(Object.fromEntries(graph)).replace(/</g, "\\u003c")}</script>`] : [])].join("\n");
  const body = html.replace(/(src|href)="\/assets\//g, `$1="/assets${pre}`);
  const at = body.search(/<script|<link rel="stylesheet"/);
  return at < 0 ? body : `${body.slice(0, at)}${head}\n${body.slice(at)}`;
}

export type AssetEncoding = "br" | "gzip" | "identity";

/**
 * M-4849 W1-5: static, identical-for-everyone asset MIME types eligible for pre-compression.
 * HTML shells (per-request CSP nonces), JSON APIs, and text/event-stream SSE are strictly excluded (BREACH).
 */
export function isCompressibleAssetType(contentType: string): boolean {
  const mime = contentType.split(";")[0]!.trim().toLowerCase();
  return mime === "text/javascript" || mime === "application/javascript" || mime === "text/css" || mime === "image/svg+xml";
}

/** RFC 9110 Accept-Encoding negotiation over br / gzip / identity; respects q=0 exclusions and bounds header size. */
export function negotiateAssetEncoding(header: string | string[] | undefined): AssetEncoding {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw || raw.length > 512) return "identity";
  let brQ = -1, gzipQ = -1, starQ = -1;
  for (const part of raw.split(",")) {
    const tokens = part.split(";").map(s => s.trim()).filter(Boolean);
    if (!tokens.length) continue;
    const coding = tokens[0]!.toLowerCase();
    let q = 1;
    let valid = true;
    for (let i = 1; i < tokens.length; i++) {
      const m = /^q\s*=\s*(1(?:\.0{0,3})?|0(?:\.\d{0,3})?)$/i.exec(tokens[i]!);
      if (m) q = Number(m[1]);
      else if (/^q\s*=/i.test(tokens[i]!)) { valid = false; break; }
    }
    if (!valid) continue;
    if (coding === "br") brQ = brQ < 0 ? q : Math.max(brQ, q);
    else if (coding === "gzip" || coding === "x-gzip") gzipQ = gzipQ < 0 ? q : Math.max(gzipQ, q);
    else if (coding === "*") starQ = starQ < 0 ? q : Math.max(starQ, q);
  }
  const effBr = brQ >= 0 ? brQ : starQ > 0 ? starQ : 0;
  const effGzip = gzipQ >= 0 ? gzipQ : starQ > 0 ? starQ : 0;
  if (effBr > 0 && effBr >= effGzip) return "br";
  if (effGzip > 0) return "gzip";
  return "identity";
}

export interface CompressedAsset {
  readonly raw: Buffer;
  readonly baseEtag: string;
  br?: Buffer | null;
  gzip?: Buffer | null;
}

const MIN_COMPRESS_BYTES = 256;

/**
 * Select and lazily pre-compress a static asset for `acceptEncoding`. Each encoded representation gets its own strong
 * ETag (`"<hash>-br"` / `"<hash>-gz"`) while identity keeps `"<hash>"` unchanged (RFC 9110 §8.8.3.3).
 */
export function selectAssetRepresentation(
  asset: CompressedAsset,
  acceptEncoding: string | string[] | undefined,
): { body: Buffer; encoding: AssetEncoding; etag: string } {
  const wanted = negotiateAssetEncoding(acceptEncoding);
  if (wanted === "identity" || asset.raw.length < MIN_COMPRESS_BYTES) {
    return { body: asset.raw, encoding: "identity", etag: asset.baseEtag };
  }
  if (wanted === "br") {
    if (asset.br === undefined) {
      const out = brotliCompressSync(asset.raw, {
        params: {
          [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
          [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: asset.raw.length,
        },
      });
      asset.br = out.length < asset.raw.length ? out : null;
    }
    if (asset.br) return { body: asset.br, encoding: "br", etag: `${asset.baseEtag.slice(0, -1)}-br"` };
  }
  if (wanted === "gzip") {
    if (asset.gzip === undefined) {
      const out = gzipSync(asset.raw, { level: 6 });
      asset.gzip = out.length < asset.raw.length ? out : null;
    }
    if (asset.gzip) return { body: asset.gzip, encoding: "gzip", etag: `${asset.baseEtag.slice(0, -1)}-gz"` };
  }
  return { body: asset.raw, encoding: "identity", etag: asset.baseEtag };
}
