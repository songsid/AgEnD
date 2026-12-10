// Real offline build and host-format checks; no live fleet, credentials or model processes.
import { beforeAll, expect, test } from "vitest";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Script, createContext } from "node:vm";
import { buildGame, directory, readContent } from "../build.mjs";
import { buildPacks, LIMITS, picture, sourceFile } from "../tools/pack.mjs";
import { SKIN_LIMITS, checkSkinUpload } from "../../../src/web-office-skins.ts";
import { parseSceneManifest } from "../../../src/scene-actions.ts";
import { parseSceneFeaturePatch } from "../../../src/ui/test-room-features.js";
import { checkPackSet } from "../../../src/web-office-pack-sets.ts";

let built;
beforeAll(() => { built = buildGame(); }, 60_000);

test("all three packs pass the host's real upload checker with matching hashes and budgets", () => {
  const records = new Map();
  for (const [key, value] of Object.entries(LIMITS)) expect(value).toBe(SKIN_LIMITS[key]);
  expect(built.packs).toHaveLength(3);
  for (const { payload, member, summary } of built.packs) {
    const checked = checkSkinUpload(payload, "example-test", 0);
    expect(checked.ok, checked.detail ?? checked.error).toBe(true);
    expect(checked.record.sha).toBe(member.sha);
    expect(checked.record.bytes).toBe(summary.bytes);
    expect(checked.record.files[member.versionTag]).toBeDefined();
    records.set(member.id, checked.record);
  }
  expect(checkPackSet({ id: "example", name: "Example", members: built.suite.members.map((member) => ({ pack: member.id, sha: member.sha })) }, records).ok).toBe(true);
}, 30_000);

test("scene output has no build placeholders, compiles, and stays under the scene HTML limit", () => {
  expect(Buffer.byteLength(built.html)).toBeLessThanOrEqual(8 * 1024 * 1024);
  expect(built.html).not.toMatch(/\/\* GAME_(?:CONTENT|STYLE|SCRIPTS) \*\//);
  const scripts = [...built.html.matchAll(/<script[^>]*>([^]*?)<\/script>/g)];
  expect(scripts).toHaveLength(2);
  expect(() => new Script(scripts[1][1])).not.toThrow();
  const content = JSON.parse(scripts[0][1]);
  expect(built.html).toContain(`data-main-world="${content.world.mainWorld}"`);
  expect(content.artwork.packageSet).toEqual(built.suite);
  expect(content.artwork.packId).toBe(built.suite.members[0].id);
  expect(content.artwork.files).toEqual(built.suite.members.flatMap((member) => member.files));
});

test("the scene declaration and owner settings pass the host's own checks", () => {
  expect(parseSceneManifest(built.manifest).ok).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(built.manifest))).toBeLessThanOrEqual(32 * 1024);
  expect(parseSceneFeaturePatch(built.settings.features)).toEqual(built.settings.features);
});

test("public character data and pictures exclude the protected character; the sealed payload is copied unchanged", () => {
  const source = readContent();
  const payload = JSON.parse(readFileSync(join(directory, "content/protected-start.json"), "utf8"));
  const output = JSON.parse(built.html.match(/<script id="content"[^>]*>([^]*?)<\/script>/)[1]);
  expect(output.pack.startKey).toEqual(payload.key);
  expect(output.pack.sealed).toEqual(payload.sealed);
  for (const opening of Object.values(source.pack.openings).filter((entry) => entry.hidden)) {
    for (const id of opening.keyAgents) {
      expect(source.characters[id]).toBeUndefined();
      expect(source.characterDatabase.people[id]).toBeUndefined();
      expect(built.suite.members.flatMap((member) => member.files).some((name) => name.startsWith(`chars/${id}/`))).toBe(false);
    }
  }
});

test("the optional public scene omits the sealed start and its login metadata", () => {
  const publicBuild = buildGame({ publicOnly: true });
  const content = JSON.parse(publicBuild.html.match(/<script id="content"[^>]*>([^]*?)<\/script>/)[1]);
  expect(content.pack.startKey).toBeUndefined();
  expect(content.pack.sealed).toBeUndefined();
  expect(Object.values(content.pack.openings).some((opening) => opening.hidden)).toBe(false);
}, 60_000);

test("asset paths cannot escape through traversal or symlinks", () => {
  const temp = mkdtempSync(join(tmpdir(), "scene-example-path-"));
  try {
    mkdirSync(join(temp, "assets"));
    writeFileSync(join(temp, "outside.png"), "outside");
    symlinkSync(join(temp, "outside.png"), join(temp, "assets/link.png"));
    expect(() => sourceFile(join(temp, "assets"), "../outside.png")).toThrow();
    expect(() => sourceFile(join(temp, "assets"), "link.png")).toThrow("outside its source directory");
    expect(sourceFile(join(directory, "assets"), "build-marker.png")).toContain("build-marker.png");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("duplicated source assets are refused before an invalid pack set can be written", () => {
  const config = JSON.parse(readFileSync(join(directory, "build.json"), "utf8"));
  config.groups[1].files.push(config.groups[0].files[0]);
  expect(() => buildPacks(config, {}, join(directory, "assets"))).toThrow("Duplicate or reserved asset");
});

test("image dimension checks reject a header above the official limit", () => {
  const temp = mkdtempSync(join(tmpdir(), "scene-example-size-"));
  try {
    const bytes = Buffer.from(readFileSync(join(directory, "assets/build-marker.png")));
    bytes.writeUInt32BE(LIMITS.side + 1, 16);
    writeFileSync(join(temp, "large.png"), bytes);
    expect(() => picture(temp, "large.png")).toThrow("Invalid image dimensions");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("the browser's crypto opens a synthetic account and ciphertext, refusing a wrong password and changed tag", async () => {
  const account = "example account", password = "synthetic test password";
  const salt = randomBytes(16), key = randomBytes(32), iterations = 10_000;
  const master = pbkdf2Sync(`${account}\n${password}`, salt, iterations, 32, "sha256");
  const label = (name) => createHmac("sha256", master).update(name).digest();
  const seal = (key, text) => {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
    return { iv, data: Buffer.concat([cipher.update(text), cipher.final(), cipher.getAuthTag()]) };
  };
  const wrapped = seal(label("start-key/wrap"), key);
  const box = seal(key, JSON.stringify({ example: "synthetic protected dialogue" }));
  const startKey = { version: 2, kdf: { salt: salt.toString("hex"), iterations }, verify: label("start-key/verify").toString("hex"),
    wrap: { iv: wrapped.iv.toString("hex"), data: wrapped.data.toString("base64") } };
  const context = createContext({ content: { pack: { startKey } }, TextEncoder, TextDecoder, Uint8Array, setTimeout, atob });
  new Script(readFileSync(join(directory, "src/sealed.js"), "utf8") + "\n" + readFileSync(join(directory, "src/pack-openings.js"), "utf8") +
    "\nglobalThis.cryptoTest = { openStartKey, openSealedJson };").runInContext(context);
  const opened = await context.cryptoTest.openStartKey(account, password);
  expect(Buffer.from(opened)).toEqual(key);
  expect(await context.cryptoTest.openStartKey(account, "wrong")).toBeNull();
  const sealed = { iv: box.iv.toString("base64"), data: box.data.toString("base64") };
  expect(JSON.parse(JSON.stringify(await context.cryptoTest.openSealedJson(opened, sealed)))).toEqual({ example: "synthetic protected dialogue" });
  box.data[box.data.length - 1] ^= 1;
  expect(await context.cryptoTest.openSealedJson(opened, { ...sealed, data: box.data.toString("base64") })).toBeNull();
});
