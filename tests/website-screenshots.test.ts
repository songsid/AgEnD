import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const website = join(ROOT, "website");

it("the dark landing page uses the framed masters from the release notes", () => {
  for (const file of ["chat", "needs", "org", "usage"]) {
    const plate = "whats-new-2.2/" + file + "-dark.webp";
    const master = readFileSync(join(ROOT, "docs", "assets", plate));
    expect(readFileSync(join(website, "public/assets", plate)).equals(master), plate).toBe(true);
  }
});

it.each(["en", "zh-TW"])("guide images reserve their actual dimensions and use %s", locale => {
  const dir = join(website, "src/content/docs", locale === "en" ? "" : "zh-tw", "docs");
  const seen = new Set<string>();
  for (const name of readdirSync(dir).filter(name => name.endsWith(".md"))) {
    const page = readFileSync(join(dir, name), "utf8");
    for (const [, src, width, height] of page.matchAll(/<img src="\/AgEnD\/assets\/([^"]+\.png)" width="(\d+)" height="(\d+)"/g)) {
      expect(src.endsWith("." + locale + ".png"), src).toBe(true);
      const png = readFileSync(join(website, "public/assets", src));
      // The first chunk of every PNG is IHDR.
      expect([+width, +height], src).toEqual([png.readUInt32BE(16), png.readUInt32BE(20)]);
      seen.add(src);
    }
  }
  expect(seen.size).toBeGreaterThanOrEqual(22);
});

it("small muted text and keyboard focus are legible on each site surface", () => {
  const css = readFileSync(join(website, "src/styles/global.css"), "utf8");
  function luminance(token: string) {
    const hex = css.match(new RegExp("--color-" + token + ": #([a-f0-9]{6});", "i"))![1];
    const [r, g, b] = hex.match(/../g)!.map(pair => {
      const c = parseInt(pair, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const surface of ["bg", "surface", "raised"]) {
    for (const text of ["text-secondary", "text-muted", "accent"]) {
      expect((luminance(text) + 0.05) / (luminance(surface) + 0.05), text + " on " + surface).toBeGreaterThanOrEqual(4.5);
    }
  }
});
