// Builds the room into one HTML file plus its declaration and owner settings:
//   dist/office-room.html, dist/office-room.manifest.json, dist/office-room.settings.json
// Everything is inline (the Test Room frame allows no network): scripts, style, content and the one picture from this
// repository (assets/official/). Run from anywhere: node examples/test-room/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { buildManifest, SCENE_SETTINGS } from "./src/rules.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));
const read = (name) => readFileSync(join(here, name), "utf8");
const strip = (source) => source.replace(/^import .*\n/gm, "").replace(/^export (?=function |const |async function )/gm, "");

export function buildRoom() {
  const content = JSON.parse(read("content.json"));
  const picture = readFileSync(join(here, "assets", content.room.background));
  const scripts = ["src/figure.js", "src/rules.mjs", "src/main.js"].map((name) => strip(read(name))).join("\n");
  const style = read("style.css");
  const contentJson = JSON.stringify(content).replaceAll("<", "\\u003c");
  if (/<\/script/i.test(scripts) || /<\/style/i.test(style)) throw new Error("script or style contains an HTML end tag");
  const html = read("shell.html")
    .replace("/* ROOM_STYLE */", () => style)
    .replace("/* ROOM_CONTENT */", () => contentJson)
    .replace("/* ROOM_BACKGROUND */", () => `data:image/png;base64,${picture.toString("base64")}`)
    .replace("/* ROOM_SCRIPTS */", () => `"use strict";\n(() => {\n${scripts}\n})();`);
  if (Buffer.byteLength(html) > 8 * 1024 * 1024) throw new Error("HTML over 8 MiB");
  const manifest = buildManifest(content);
  if (JSON.stringify(manifest).length > 32 * 1024) throw new Error("manifest over 32 KiB");
  return { html, manifest, settings: SCENE_SETTINGS };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { html, manifest, settings } = buildRoom();
  const out = join(here, "dist");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "office-room.html"), html);
  writeFileSync(join(out, "office-room.manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(join(out, "office-room.settings.json"), JSON.stringify(settings, null, 2) + "\n");
  console.log(`dist/office-room.html ${Buffer.byteLength(html)} bytes`);
}
