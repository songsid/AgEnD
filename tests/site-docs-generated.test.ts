/**
 * M-5541: the website's guide pages are built from docs/ by scripts/build-site-docs.mjs, and the built pages are
 * committed. This fails when a committed page is not what the script makes, when a site page is neither generated nor
 * named as written by hand, and when the script stops doing one of the five things it does to a page.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts", "build-site-docs.mjs");
const EN = "website/src/content/docs/docs", ZH = "website/src/content/docs/zh-tw/docs";
const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
const list = JSON.parse(readFileSync(join(ROOT, "docs", "site-pages.json"), "utf8")) as {
  repository: string; githubRef: string; pages: { source: string; slug?: string }[]; linkTo: Record<string, string>; handWritten: string[];
};
const generated = list.pages.map(p => p.slug ?? p.source);
const pagesIn = (dir: string) => readdirSync(join(ROOT, dir)).filter(f => f.endsWith(".md")).map(f => f.slice(0, -3)).sort();

describe("the site pages in this repository", () => {
  it("are what the script makes from docs/", () => {
    const check = run("--check");
    expect(check.stderr + check.stdout, "run: node scripts/build-site-docs.mjs").toBe("");
    expect(check.status).toBe(0);
  });

  it("are each generated or named as written by hand, in both languages", () => {
    const named = [...generated, ...list.handWritten].sort();
    expect(pagesIn(EN)).toEqual(named);
    expect(pagesIn(ZH)).toEqual(named);
  });

  it("say on their first line of text which file to edit", () => {
    for (const page of list.pages) {
      for (const [dir, suffix] of [[EN, ""], [ZH, ".zh-TW"]] as const) {
        const text = readFileSync(join(ROOT, dir, `${page.slug ?? page.source}.md`), "utf8");
        expect(text, `${dir}/${page.source}`).toContain(`<!-- Generated from docs/${page.source}${suffix}.md by scripts/build-site-docs.mjs.`);
      }
    }
  });

  it("have an entry in the sidebar, and the sidebar names no page that isn't there", () => {
    const config = readFileSync(join(ROOT, "website", "astro.config.mjs"), "utf8");
    const sidebar = [...config.matchAll(/slug: 'docs\/([^']+)'/g)].map(m => m[1]!).sort();
    expect(sidebar).toEqual(pagesIn(EN));
  });

  it("are addressed the way the script addresses them", () => {
    const config = readFileSync(join(ROOT, "website", "astro.config.mjs"), "utf8"), script = readFileSync(SCRIPT, "utf8");
    const site = /site: '([^']+)'/.exec(config)![1]!, base = /base: '([^']+)'/.exec(config)![1]!;
    expect(/export const SITE_BASE = "([^"]+)"/.exec(script)![1]).toBe(base);
    expect(/export const SITE_URL = "([^"]+)"/.exec(script)![1]).toBe(site + base);
  });
});

describe("the script, on a small repository of its own", () => {
  const made: string[] = [];
  afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  /** A PNG header is enough: the script reads the size from it. */
  const png = (width: number, height: number) => {
    const b = Buffer.alloc(24);
    b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1");
    b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
    return b;
  };
  function repo(guide: string, listed: Record<string, unknown> = {}) {
    const root = mkdtempSync(join(tmpdir(), "site-docs-")); made.push(root);
    const put = (path: string, data: string | Buffer) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), data); };
    put("docs/site-pages.json", JSON.stringify({ repository: "example/repo", githubRef: "v9.9.9", pages: [{ source: "guide" }, { source: "notes-1.2", slug: "notes" }],
      handWritten: ["start"], linkTo: {}, ...listed }));
    put("docs/guide.md", guide);
    put("docs/guide.zh-TW.md", "# 指南\n\n[English](guide.md)\n\n內文。\n");
    put("docs/notes-1.2.md", "# Notes\n\nText.\n");
    put("docs/notes-1.2.zh-TW.md", "# 筆記\n\n內文。\n");
    put("docs/other.md", "# Other\n");
    put("README.md", "# Readme\n");
    put("website/public/assets/guide/shot.en.png", png(640, 480));
    put("website/public/assets/guide/mark.svg", "<svg/>");
    return { root, read: (path: string) => readFileSync(join(root, path), "utf8"), put };
  }
  const GUIDE = [
    "# A guide: with a colon",
    "",
    "[繁體中文](guide.zh-TW.md)",
    "",
    "See [the notes](notes-1.2.md#part), [start](https://songsid.github.io/AgEnD/docs/start/), [other](other.md) and [the readme](../README.md).",
    "",
    "![A \"quoted\" shot](../website/public/assets/guide/shot.en.png)",
    "![Mark](../website/public/assets/guide/mark.svg)",
    "",
    "Type `[x](other.md)` as it is.",
    "",
    "```",
    "[kept](other.md) ![kept](../website/public/assets/guide/shot.en.png)",
    "```",
    "",
  ].join("\n");

  it("changes five things and leaves the rest of the page as written", () => {
    const r = repo(GUIDE);
    const built = run("--root", r.root);
    expect(built.stderr).toBe(""); expect(built.status).toBe(0);
    expect(r.read(`${EN}/guide.md`)).toBe([
      "---",
      'title: "A guide: with a colon"',
      "---",
      "",
      "<!-- Generated from docs/guide.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->",
      "",
      "See [the notes](../notes/#part), [start](../start/), [other](https://github.com/example/repo/blob/v9.9.9/docs/other.md) and [the readme](https://github.com/example/repo/blob/v9.9.9/README.md).",
      "",
      '<img src="/AgEnD/assets/guide/shot.en.png" width="640" height="480" alt="A &quot;quoted&quot; shot" loading="lazy">',
      "![Mark](/AgEnD/assets/guide/mark.svg)",
      "",
      "Type `[x](other.md)` as it is.",
      "",
      "```",
      "[kept](other.md) ![kept](../website/public/assets/guide/shot.en.png)",
      "```",
      "",
    ].join("\n"));
    expect(r.read(`${ZH}/guide.md`)).toBe("---\ntitle: 指南\n---\n\n<!-- Generated from docs/guide.zh-TW.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->\n\n內文。\n");
    expect(r.read(`${EN}/notes.md`)).toContain("title: Notes");
  });

  it("--check passes right after a build, and fails once a docs/ page or a site page is edited", () => {
    const r = repo(GUIDE);
    expect(run("--root", r.root).status).toBe(0);
    expect(run("--root", r.root, "--check").status).toBe(0);
    r.put("docs/guide.zh-TW.md", "# 指南\n\n[English](guide.md)\n\n改過的內文。\n");
    const docsEdited = run("--root", r.root, "--check");
    expect(docsEdited.status).toBe(1); expect(docsEdited.stderr).toContain(`${ZH}/guide.md`); expect(docsEdited.stderr).not.toContain(`${EN}/guide.md`);
    expect(run("--root", r.root).status).toBe(0);
    r.put(`${EN}/notes.md`, r.read(`${EN}/notes.md`) + "An edit on the site page.\n");
    const siteEdited = run("--root", r.root, "--check");
    expect(siteEdited.status).toBe(1); expect(siteEdited.stderr).toContain(`${EN}/notes.md`);
  });

  it("puts the description from the list into both languages", () => {
    const r = repo(GUIDE, { pages: [{ source: "guide", description: { en: "What this is.", "zh-TW": "這是什麼。" } }] });
    expect(run("--root", r.root).status).toBe(0);
    expect(r.read(`${EN}/guide.md`)).toContain("\ndescription: What this is.\n---\n");
    expect(r.read(`${ZH}/guide.md`)).toContain("\ndescription: 這是什麼。\n---\n");
  });

  it.each([
    ["a missing zh-TW twin", (r: ReturnType<typeof repo>) => rmSync(join(r.root, "docs/guide.zh-TW.md")), "docs/guide.zh-TW.md is missing"],
    ["a page without a title", (r: ReturnType<typeof repo>) => r.put("docs/guide.md", "No heading.\n"), "the first line must be"],
    ["a link to a file that isn't there", (r: ReturnType<typeof repo>) => r.put("docs/guide.md", "# G\n\n[gone](gone.md)\n"), "which doesn't exist"],
    ["a picture outside website/public", (r: ReturnType<typeof repo>) => r.put("docs/guide.md", "# G\n\n![x](assets/x.png)\n"), "must be under website/public/"],
    ["a picture that isn't there", (r: ReturnType<typeof repo>) => r.put("docs/guide.md", "# G\n\n![x](../website/public/assets/guide/none.png)\n"), "doesn't exist"],
    ["a site address that isn't a listed page", (r: ReturnType<typeof repo>) => r.put("docs/guide.md", "# G\n\n[x](https://songsid.github.io/AgEnD/docs/nowhere/)\n"), "isn't in docs/site-pages.json"],
    ["a code block left open", (r: ReturnType<typeof repo>) => r.put("docs/guide.md", "# G\n\n```\nopen\n"), "never closed"],
    ["one site page listed twice", (r: ReturnType<typeof repo>) => r.put("docs/site-pages.json", JSON.stringify({ repository: "a/b", githubRef: "v1", pages: [{ source: "guide" }], handWritten: ["guide"] })), "listed twice"],
  ])("stops, says why and writes nothing for %s", (_name, breakIt, why) => {
    const r = repo(GUIDE);
    breakIt(r);
    const built = run("--root", r.root);
    expect(built.status).toBe(2);
    expect(built.stderr).toContain(why);
    expect(() => r.read(`${EN}/guide.md`)).toThrow();
  });
});
