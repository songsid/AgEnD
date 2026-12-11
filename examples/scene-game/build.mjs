// Offline scene build: editable public data and images, plus a presealed optional start.
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildPacks, picture } from "./tools/pack.mjs";

export const directory = fileURLToPath(new URL("./", import.meta.url));
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const read = (root, path) => readFileSync(join(root, path), "utf8");
// Ignored local secrets such as *.secret.json never enter the scene, even when they sit beside the public data.
const publicJson = (name) => name.endsWith(".json") && !name.endsWith(".secret.json");
const modules = ["portrait-layout.mjs", "idle-layout.mjs", "location-placement.mjs", "outfit-rules.mjs", "scene-actions.mjs", "battle-rules.mjs",
  "operations-rules.mjs", "realtime-battle.mjs", "realtime-view.js", "operations-flow.js", "operations-layout.js", "battle.js", "assets.js", "world.js",
  "world-map.js", "agend.js", "save.js", "affection.js", "quests.js", "interactions.js", "character.js", "face.js", "level-up.js", "messenger.js",
  "phone.js", "memories.js", "wardrobe.js", "reading.js", "story.js", "pair-match.js", "hidden-find.js", "minigames.js", "sealed.js", "pack-openings.js", "main.js"];

export function readContent(root = directory) {
  const content = {};
  for (const file of readdirSync(join(root, "content")).filter((name) => publicJson(name) && name !== "protected-start.json").sort()) {
    content[file.slice(0, -5)] = json(join(root, "content", file));
  }
  content.characters = Object.fromEntries(readdirSync(join(root, "content/characters")).filter(publicJson).sort().map((name) => {
    const person = json(join(root, "content/characters", name));
    if (person.id !== name.slice(0, -5)) throw new Error(`Character ID and filename disagree: ${name}`);
    return [person.id, person];
  }));
  if (!content.pack || !content.artwork || !content.world) throw new Error("Missing scene data");
  for (const opening of Object.values(content.pack.openings)) {
    if (opening.hidden && opening.keyAgents?.some((id) => Object.hasOwn(content.characters, id) || Object.hasOwn(content.characterDatabase?.people ?? {}, id))) {
      throw new Error("Protected character data must stay in the sealed payload");
    }
  }
  return content;
}

// The images are downloaded separately; stop before building if any image listed in assets-manifest.json is absent.
export function checkAssets(root = directory, assets = join(root, "assets")) {
  const missing = json(join(root, "assets-manifest.json")).files.map(({ path }) => path.replace(/^assets\//, ""))
    .filter((name) => { try { return !statSync(join(assets, name)).isFile(); } catch { return true; } });
  if (missing.length) throw new Error(`${missing.length} image(s) listed in assets-manifest.json are missing, starting with assets/${missing[0]}. Run \`node tools/fetch-assets.mjs\` first`);
}

function inlineCss(root, assets, name) {
  return read(root, name).replace(/scene-asset:([a-z0-9/._-]+\.(?:png|webp))/g, (_, source) => {
    const image = picture(assets, source);
    return `data:image/${source.endsWith(".webp") ? "webp" : "png"};base64,${image.bytes.toString("base64")}`;
  });
}

export function buildGame({ root = directory, assets = join(root, "assets"), publicOnly = false } = {}) {
  checkAssets(root, assets);
  const content = readContent(root);
  const config = json(join(root, "build.json"));
  const protectedStart = json(join(root, "content/protected-start.json"));
  if (protectedStart.key?.version !== 2 || !protectedStart.sealed?.iv || !protectedStart.sealed?.data) throw new Error("Invalid presealed start");
  if (publicOnly) {
    for (const [id, opening] of Object.entries(content.pack.openings)) if (opening.hidden) delete content.pack.openings[id];
  } else {
    content.pack.startKey = protectedStart.key;
    content.pack.sealed = protectedStart.sealed;
  }
  const packs = buildPacks(config, { layout: content.artwork.layout, avatars: content.artwork.avatars, aliases: content.artwork.aliases }, assets);
  const suite = { legacyId: config.id, members: packs.map((pack) => pack.member) };
  Object.assign(content.artwork, { packId: packs[0].member.id, title: config.title, versionTag: packs[0].member.versionTag,
    files: suite.members.flatMap((member) => member.files), packageSet: suite });
  const sources = modules.map((name) => read(root, `src/${name}`).replace(/^import .*\n/gm, "")
    .replace(/^export (?=function |const |let |async function )/gm, "").replace(/^export\s*\{[^}]*\};?\s*$/gm, "")).join("\n");
  const css = ["style.css", "battle.css", "realtime.css", "operations.css", "ui-overrides.css"].map((name) => inlineCss(root, assets, name)).join("\n");
  if (/<\/script/i.test(sources) || /<\/style/i.test(css)) throw new Error("Script or style contains an HTML end tag");
  if (!/^[a-z][a-z0-9-]*$/.test(content.world.mainWorld)) throw new Error("Invalid main-world ID");
  const html = read(root, "shell.html").replace('<script id="content" type="application/json">',
    `<script id="content" type="application/json" data-main-world="${content.world.mainWorld}">`).replace("/* GAME_STYLE */", () => css)
    .replace("/* GAME_CONTENT */", () => JSON.stringify(content).replaceAll("<", "\\u003c"))
    .replace("/* GAME_SCRIPTS */", () => `"use strict";\n(() => {\n${sources}\n})();`);
  if (/\/\* GAME_(STYLE|CONTENT|SCRIPTS) \*\//.test(html) || Buffer.byteLength(html) > 8 * 1024 * 1024) throw new Error("Invalid scene output or HTML over 8 MiB");
  const manifest = { actions: [], state: {}, interactions: Object.values(content.interactions).map(({ id, name }) => ({ id, label: name })) };
  const settings = { actions: false, signals: true, saveBytes: 256 * 1024,
    features: { startupContext: true, startupSave: true, memberUpdates: true, visibilityUpdates: true, talkOpenId: true, assetBytes: true,
      multiPack: true, talkDock: true, talkPhone: true, dialoguePhases: true, talkResult: true, talkPhoneActions: true } };
  return { html, packs, suite, manifest, settings };
}

const isLink = (path) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

// Writes a new file and renames it into place, so an existing symlink at that name is replaced instead of followed.
function writeFresh(file, text) {
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, text, { flag: "wx" });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

// Without an explicit output, writes to the example's own dist/ and refuses a symlinked dist/.
export function writeBuild(output, options = {}) {
  const result = buildGame(options);
  if (!output) {
    output = join(options.root ?? directory, "dist");
    if (isLink(output)) throw new Error(`Refusing to write through the symlink ${output}; choose a directory with --output`);
  }
  mkdirSync(output, { recursive: true });
  writeFresh(join(output, "scene.html"), result.html);
  writeFresh(join(output, "scene.manifest.json"), JSON.stringify(result.manifest, null, 2) + "\n");
  writeFresh(join(output, "scene.settings.json"), JSON.stringify(result.settings, null, 2) + "\n");
  for (const pack of result.packs) writeFresh(join(output, `${pack.member.id}.skin.json`), JSON.stringify(pack.payload));
  writeFresh(join(output, "star-tavern.suite.json"), JSON.stringify(result.suite, null, 2) + "\n");
  return { ...result, output };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { output: { type: "string" }, "public-only": { type: "boolean" } } });
    const result = writeBuild(values.output ? resolve(values.output) : undefined, { publicOnly: values["public-only"] === true });
    console.log(`Built scene.html (${Buffer.byteLength(result.html)} bytes)`);
    for (const pack of result.packs) console.log(JSON.stringify(pack.summary));
    console.log(`Output: ${result.output}`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
