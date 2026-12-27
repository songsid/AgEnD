#!/usr/bin/env node
/**
 * Builds the website's guide pages from docs/ (M-5541), so each guide is written once.
 *
 *   node scripts/build-site-docs.mjs            writes the site pages
 *   node scripts/build-site-docs.mjs --check    writes nothing; lists the pages that differ and exits 1
 *   ... --root <dir>                            works on that copy of the repository (the tests use it)
 *
 * docs/site-pages.json says which docs/ pages are site pages. For each one, in English and in zh-TW:
 *
 *   docs/<source>.md         ->  website/src/content/docs/docs/<slug>.md
 *   docs/<source>.zh-TW.md   ->  website/src/content/docs/zh-tw/docs/<slug>.md
 *
 * The page's text is copied as it is. Six things change, and nothing else:
 *   1. the first heading becomes the page's title (front matter), with the description from the list if it has one;
 *   2. the link to the other language under that heading goes: the site has its own language switch;
 *   3. a line says the page is generated and names the file to edit;
 *   4. a picture under website/public/ is addressed as the site serves it, a PNG with its real width and height;
 *   5. a link to another docs/ page that is on the site goes to that site page, and so does a link written as a
 *      site page's full address (for a page that has no file in docs/); a link to any other file in the repository
 *      goes to GitHub at the list's `githubRef`. A link to a section of a site page (`page.md#section`) must name a
 *      section that site page has. A page written by hand may call it something else than docs/ does: the list's
 *      `anchors` then gives the site's name for the docs/ one, for each language.
 *   6. a picture written as HTML is addressed as the site serves it too, and must also be under website/public/:
 *      `<img src="…">` keeps everything but its address; a `<picture>` whose `<source>` is the dark-scheme variant
 *      (the form GitHub shows in either scheme) becomes the site's pair, one `<img>` for each scheme.
 * Code blocks and inline code are left alone.
 *
 * The generated pages are committed. tests/site-docs-generated.test.ts fails when one differs from what this makes,
 * so edit docs/, run this, and commit both.
 *
 * Exit 0 when done or in step, 1 when --check finds a difference, 2 when a page can't be built (the reason is printed).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

/** The site's base path (website/astro.config.mjs `base`); the test checks the two agree. */
export const SITE_BASE = "/AgEnD";
/** Where the site is served (astro.config.mjs `site` + `base`): a docs/ page names a site-only page by this address. */
export const SITE_URL = "https://songsid.github.io/AgEnD";
export const LIST_PATH = "docs/site-pages.json";
const LANGUAGES = [
  { lang: "en", suffix: "", dir: "website/src/content/docs/docs" },
  { lang: "zh-TW", suffix: ".zh-TW", dir: "website/src/content/docs/zh-tw/docs" },
];
const NAME = /^[a-z0-9][a-z0-9.-]*$/;

export class SiteDocsError extends Error {}
const fail = (message) => { throw new SiteDocsError(message); };

/** The list, checked: a wrong shape stops here with what is wrong. */
export function readList(root) {
  const path = join(root, LIST_PATH);
  let list;
  try { list = JSON.parse(readFileSync(path, "utf8")); } catch (err) { fail(`${LIST_PATH}: ${err.message}`); }
  const strings = (value, what) => {
    if (!Array.isArray(value) || value.some(v => typeof v !== "string" || !NAME.test(v))) fail(`${LIST_PATH}: ${what} must be a list of page names`);
    return value;
  };
  if (typeof list.repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(list.repository)) fail(`${LIST_PATH}: repository must be "owner/name"`);
  if (typeof list.githubRef !== "string" || !/^[\w./-]+$/.test(list.githubRef)) fail(`${LIST_PATH}: githubRef must be a tag or branch name`);
  if (!Array.isArray(list.pages)) fail(`${LIST_PATH}: pages must be a list`);
  const pages = list.pages.map((page, i) => {
    if (!page || typeof page.source !== "string" || !NAME.test(page.source)) fail(`${LIST_PATH}: pages[${i}].source must be a docs/ page name without .md`);
    const slug = page.slug ?? page.source;
    if (typeof slug !== "string" || !NAME.test(slug) || slug.includes(".")) fail(`${LIST_PATH}: pages[${i}].slug must be a site page name without a dot`);
    const description = page.description ?? null;
    if (description !== null && (typeof description.en !== "string" || typeof description["zh-TW"] !== "string")) fail(`${LIST_PATH}: pages[${i}].description needs "en" and "zh-TW"`);
    return { source: page.source, slug, description };
  });
  const handWritten = strings(list.handWritten ?? [], "handWritten");
  const linkTo = list.linkTo ?? {};
  for (const [from, to] of Object.entries(linkTo)) if (!NAME.test(from) || typeof to !== "string" || !NAME.test(to)) fail(`${LIST_PATH}: linkTo["${from}"] must name a site page`);
  const slugs = [...pages.map(p => p.slug), ...handWritten];
  const twice = slugs.find((s, i) => slugs.indexOf(s) !== i);
  if (twice) fail(`${LIST_PATH}: the site page "${twice}" is listed twice`);
  for (const [from, to] of Object.entries(linkTo)) if (!slugs.includes(to)) fail(`${LIST_PATH}: linkTo["${from}"] names "${to}", which is not a site page`);
  const anchors = list.anchors ?? {};
  const names = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!names(anchors)) fail(`${LIST_PATH}: anchors must name hand-written site pages`);
  for (const [page, byLanguage] of Object.entries(anchors)) {
    if (!handWritten.includes(page)) fail(`${LIST_PATH}: anchors["${page}"] must name a hand-written site page`);
    if (!names(byLanguage) || Object.keys(byLanguage).some(lang => !LANGUAGES.some(l => l.lang === lang))) fail(`${LIST_PATH}: anchors["${page}"] takes "en" and "zh-TW"`);
    for (const [lang, map] of Object.entries(byLanguage)) {
      if (!names(map) || Object.values(map).some(to => typeof to !== "string" || to === "")) fail(`${LIST_PATH}: anchors["${page}"]["${lang}"] must give a site section's name for each docs/ section`);
    }
  }
  return { repository: list.repository, githubRef: list.githubRef, pages, handWritten, linkTo, anchors };
}

/**
 * The section names a Markdown page has: one for each heading, made the way GitHub and the site both make them
 * (lower case, punctuation dropped, spaces to hyphens, a number added to a repeated one), and any `id="…"` written out.
 * `from` skips the lines before it: a generated page's first heading is its title, not a section.
 */
function sections(file, from = 0) {
  const out = new Set(), seen = new Map();
  let fence = null;
  for (const line of readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n").slice(from)) {
    const mark = /^\s*(```+|~~~+)/.exec(line);
    if (mark && (fence === null || line.trim().startsWith(fence))) { fence = fence === null ? mark[1] : null; continue; }
    if (fence !== null) continue;
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const name = heading[1].replace(/\s+#+$/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replace(/ /g, "-");
      const times = seen.get(name) ?? 0;
      seen.set(name, times + 1);
      out.add(times ? `${name}-${times}` : name);
    }
    for (const id of line.matchAll(/\bid="([^"]+)"/g)) out.add(id[1]);
  }
  return out;
}

/** A YAML value for one line of text: plain when that is safe, quoted otherwise. */
function yamlLine(text) {
  const plain = /^\p{L}/u.test(text) && text === text.trim() && !/: | #|:$|[\\\n]/.test(text) && !/^(true|false|null|yes|no|on|off)$/i.test(text);
  return plain ? text : JSON.stringify(text);
}

function pngSize(file) {
  const head = readFileSync(file).subarray(0, 24);
  if (head.length < 24 || head.readUInt32BE(0) !== 0x89504e47 || head.toString("latin1", 12, 16) !== "IHDR") fail(`${file} is not a PNG`);
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

const attr = (text) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** One docs/ page as its site page. `where` names the source in messages. */
export function renderPage(root, list, page, language) {
  const where = `docs/${page.source}${language.suffix}.md`;
  const file = join(root, where);
  if (!existsSync(file)) fail(`${where} is missing: every site page needs both languages`);
  const lines = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  const heading = /^# (.+)$/.exec(lines[0] ?? "");
  if (!heading) fail(`${where}: the first line must be the page's "# Title"`);
  let at = 1;
  while (at < lines.length && lines[at].trim() === "") at++;
  // The link to the other language, alone on its line.
  if (/^\[[^\]]+\]\([\w.-]+\.md\)$/.test((lines[at] ?? "").trim()) && lines[at].includes(`(${page.source}`)) {
    at++;
    while (at < lines.length && lines[at].trim() === "") at++;
  }

  const sitePage = (name) => list.pages.find(p => p.source === name)?.slug ?? list.linkTo[name] ?? (list.handWritten.includes(name) ? name : null);
  const slugs = new Set([...list.pages.map(p => p.slug), ...list.handWritten]);
  /**
   * The `#section` of a link to the site page `slug`, checked against that page. `fromDocs`: the link was written to
   * the docs/ file, so the name is docs/'s and a hand-written site page may have its own for it.
   */
  const section = (slug, fragment, target, fromDocs) => {
    if (fragment.length < 2) return fragment;
    let name = fragment.slice(1);
    try { name = decodeURIComponent(name); } catch { /* as written */ }
    const made = list.pages.find(p => p.slug === slug);
    const file = made ? `docs/${made.source}${language.suffix}.md` : `${language.dir}/${slug}.md`;
    if (!existsSync(join(root, file))) fail(`${where}: the link "${target}" names a section of ${file}, which doesn't exist`);
    const mapped = made || !fromDocs ? null : list.anchors[slug]?.[language.lang]?.[name] ?? null;
    if (sections(join(root, file), made ? 1 : 0).has(mapped ?? name)) return mapped === null ? fragment : `#${mapped}`;
    fail(`${where}: the link "${target}" names the section "#${mapped ?? name}", which ${file} doesn't have`
      + (made ? "" : `; when the site page calls that section something else, give its name under "anchors" in ${LIST_PATH}`));
  };
  const link = (target) => {
    if (target.startsWith(`${SITE_URL}/`)) {
      const own = /^(?:zh-tw\/)?docs\/([a-z0-9-]+)\/?(#.*)?$/.exec(target.slice(SITE_URL.length + 1));
      if (!own) return target;
      if (!slugs.has(own[1])) fail(`${where}: the link "${target}" names a site page that isn't in ${LIST_PATH}`);
      return `../${own[1]}/${section(own[1], own[2] ?? "", target, false)}`;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#") || target.startsWith("/")) return target;
    const hash = target.indexOf("#"), path = hash < 0 ? target : target.slice(0, hash), fragment = hash < 0 ? "" : target.slice(hash);
    const repoPath = posix.normalize(posix.join("docs", path));
    if (repoPath.startsWith("..")) fail(`${where}: the link "${target}" leaves the repository`);
    const doc = /^docs\/([^/]+?)(\.zh-TW)?\.md$/.exec(repoPath), slug = doc ? sitePage(doc[1]) : null;
    if (slug) return `../${slug}/${section(slug, fragment, target, true)}`;
    if (!existsSync(join(root, repoPath))) fail(`${where}: the link "${target}" points at ${repoPath}, which doesn't exist`);
    return `https://github.com/${list.repository}/blob/${list.githubRef}/${repoPath}${fragment}`;
  };
  /** A picture's file in the repository and the address the site serves it at. */
  const servedPicture = (target) => {
    const repoPath = posix.normalize(posix.join("docs", target));
    if (!repoPath.startsWith("website/public/")) fail(`${where}: the picture "${target}" must be under website/public/, where the site serves it from`);
    if (!existsSync(join(root, repoPath))) fail(`${where}: the picture ${repoPath} doesn't exist`);
    return { repoPath, served: `${SITE_BASE}/${repoPath.slice("website/public/".length)}` };
  };
  const external = (target) => /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/");
  const picture = (alt, target) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return `![${alt}](${target})`;
    const { repoPath, served } = servedPicture(target);
    if (!repoPath.endsWith(".png")) return `![${alt}](${served})`;
    const { width, height } = pngSize(join(root, repoPath));
    return `<img src="${served}" width="${width}" height="${height}" alt="${attr(alt)}" loading="lazy">`;
  };
  const htmlPicture = (text) => text.replace(/(<img\b[^>]*?\bsrc=")([^"]+)(")/g, (all, before, target, after) => external(target) ? all : `${before}${servedPicture(target).served}${after}`);
  const prose = (text) => htmlPicture(text)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_all, alt, target) => picture(alt, target))
    .replace(/(^|[^!])\[([^\]]*)\]\(([^)\s]+)\)/g, (_all, before, label, target) => `${before}[${label}](${link(target)})`);

  const body = [];
  let fence = null;
  const rest = lines.slice(at);
  for (let i = 0; i < rest.length; i++) {
    const line = rest[i];
    const mark = /^\s*(```+|~~~+)/.exec(line);
    if (mark && (fence === null || line.trim().startsWith(fence))) { fence = fence === null ? mark[1] : null; body.push(line); continue; }
    if (fence !== null) { body.push(line); continue; }
    // A light and dark pair, written the way GitHub shows it: four lines, the dark variant first.
    const open = /^(\s*)<picture>\s*$/.exec(line);
    if (open) {
      const dark = /^\s*<source media="\(prefers-color-scheme: dark\)" srcset="([^"\s]+)">\s*$/.exec(rest[i + 1] ?? "");
      const light = /^\s*<img src="([^"]+)"((?: [a-z-]+="[^"]*")*)>\s*$/.exec(rest[i + 2] ?? "");
      const close = /^\s*<\/picture>(.*)$/.exec(rest[i + 3] ?? "");
      if (!dark || !light || !close) fail(`${where}: a <picture> must be four lines: <picture>, a <source media="(prefers-color-scheme: dark)" srcset="…">, an <img src="…" …>, and </picture>`);
      if (external(dark[1]) || external(light[1])) fail(`${where}: a <picture>'s two files must be paths in the repository`);
      body.push(`${open[1]}<img class="dark:sl-hidden" src="${servedPicture(light[1]).served}"${light[2]}>`);
      body.push(`${open[1]}<img class="light:sl-hidden" src="${servedPicture(dark[1]).served}"${light[2]}>${close[1].trimEnd()}`);
      i += 3;
      continue;
    }
    // Inline code is kept as written; everything around it is prose.
    const parts = line.split(/(`+[^`]*`+)/);
    if (parts.some((part, n) => n % 2 === 0 && /<\/?(?:picture|source)\b/.test(part))) fail(`${where}: <picture> and <source> are read only as the four-line light and dark pair`);
    body.push(parts.map((part, n) => n % 2 ? part : prose(part)).join(""));
  }
  if (fence !== null) fail(`${where}: a code block is never closed`);
  while (body.length && body[body.length - 1].trim() === "") body.pop();

  const description = page.description?.[language.lang];
  return [
    "---",
    `title: ${yamlLine(heading[1].trim())}`,
    ...(description ? [`description: ${yamlLine(description)}`] : []),
    "---",
    "",
    `<!-- Generated from ${where} by scripts/build-site-docs.mjs. Edit that file, then run the script. -->`,
    "",
    ...body,
    "",
  ].join("\n");
}

/** Every generated page: its path in the repository and its text. */
export function sitePages(root) {
  const list = readList(root), out = new Map();
  for (const page of list.pages) for (const language of LANGUAGES) out.set(`${language.dir}/${page.slug}.md`, renderPage(root, list, page, language));
  return out;
}

/** The paths whose committed text is not what sitePages() makes. */
export function outOfStep(root) {
  return [...sitePages(root)].filter(([path, text]) => !existsSync(join(root, path)) || readFileSync(join(root, path), "utf8") !== text).map(([path]) => path);
}

function main(args) {
  let root = join(dirname(fileURLToPath(import.meta.url)), ".."), check = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--check") check = true;
    else if (args[i] === "--root" && args[i + 1]) root = args[++i];
    else { console.error("usage: node scripts/build-site-docs.mjs [--check] [--root <dir>]"); return 2; }
  }
  try {
    if (check) {
      const differ = outOfStep(root);
      for (const path of differ) console.error(`out of step with docs/: ${path}`);
      if (differ.length) console.error("Run: node scripts/build-site-docs.mjs");
      return differ.length ? 1 : 0;
    }
    const pages = sitePages(root);
    for (const [path, text] of pages) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text, "utf8"); }
    console.log(`Wrote ${pages.size} site pages from docs/`);
    return 0;
  } catch (err) {
    if (!(err instanceof SiteDocsError)) throw err;
    console.error(err.message);
    return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
