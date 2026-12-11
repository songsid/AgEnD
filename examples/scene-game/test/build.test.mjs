// Real offline build and host-format checks; no live fleet, network, credentials or model processes.
// The downloaded images are not needed: every image listed in assets-manifest.json is replaced by a 1x1 stand-in.
import { afterAll, beforeAll, expect, test } from "vitest";
import { cpSync, existsSync, lstatSync, readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createCipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Script, createContext } from "node:vm";
import { buildGame, checkAssets, directory, readContent, writeBuild } from "../build.mjs";
import { buildPacks, LIMITS, picture, sourceFile } from "../tools/pack.mjs";
import { fetchAssets } from "../tools/fetch-assets.mjs";
import { SKIN_LIMITS, checkSkinUpload } from "../../../src/web-office-skins.ts";
import { parseSceneManifest } from "../../../src/scene-actions.ts";
import { parseSceneFeaturePatch } from "../../../src/ui/test-room-features.js";
import { checkPackSet } from "../../../src/web-office-pack-sets.ts";

const STAND_INS = {
  png: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
  webp: Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64"),
};
const manifest = JSON.parse(readFileSync(join(directory, "assets-manifest.json"), "utf8"));
const assets = mkdtempSync(join(tmpdir(), "scene-example-assets-"));
for (const { path } of manifest.files) {
  const file = join(assets, path.replace(/^assets\//, ""));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, STAND_INS[path.endsWith(".webp") ? "webp" : "png"]);
}

let built;
beforeAll(() => { built = buildGame({ assets }); }, 60_000);
afterAll(() => rmSync(assets, { recursive: true, force: true }));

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
  const publicBuild = buildGame({ assets, publicOnly: true });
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
    expect(sourceFile(assets, "build-marker.png")).toContain("build-marker.png");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("duplicated source assets are refused before an invalid pack set can be written", () => {
  const config = JSON.parse(readFileSync(join(directory, "build.json"), "utf8"));
  config.groups[1].files.push(config.groups[0].files[0]);
  expect(() => buildPacks(config, {}, assets)).toThrow("Duplicate or reserved asset");
});

test("image dimension checks reject a header above the official limit", () => {
  const temp = mkdtempSync(join(tmpdir(), "scene-example-size-"));
  try {
    const bytes = Buffer.from(readFileSync(join(assets, "build-marker.png")));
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

test("the asset manifest lists exactly the images the build reads, and a missing one stops the build early", () => {
  const config = JSON.parse(readFileSync(join(directory, "build.json"), "utf8"));
  const used = new Set(["build-marker.png", ...config.groups.flatMap((group) => group.files)]);
  for (const name of readdirSync(directory).filter((file) => file.endsWith(".css"))) {
    for (const [, source] of readFileSync(join(directory, name), "utf8").matchAll(/scene-asset:([a-z0-9/._-]+\.(?:png|webp))/g)) used.add(source);
  }
  expect(manifest.files.map(({ path }) => path).sort()).toEqual([...used].map((name) => `assets/${name}`).sort());
  const temp = mkdtempSync(join(tmpdir(), "scene-example-missing-"));
  try {
    expect(() => buildGame({ assets: temp })).toThrow("Run `node tools/fetch-assets.mjs` first");
    expect(() => checkAssets(directory, assets)).not.toThrow();
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("fetch-assets checks size and sha256, falls back to the next mirror, skips good files and refuses unsafe paths", async () => {
  const good = { "assets/a.png": STAND_INS.png, "assets/sub/b.webp": STAND_INS.webp };
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const [, mirror, ...rest] = request.url.split("/");
    const body = good[decodeURIComponent(rest.join("/"))];
    if (!body) return response.writeHead(404).end();
    // The first mirror serves damaged bytes; the second serves the real ones.
    response.writeHead(200).end(mirror === "bad" ? Buffer.concat([body.subarray(0, -1), Buffer.from([body.at(-1) ^ 1])]) : body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const root = mkdtempSync(join(tmpdir(), "scene-example-fetch-"));
  const entry = (path, bytes) => ({ path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  const write = (files) => writeFileSync(join(root, "assets-manifest.json"), JSON.stringify({ files, mirrors: [`${base}/bad/`, `${base}/good/`] }));
  const logs = [];
  const fetchHere = () => fetchAssets({ root, log: (line) => logs.push(line) });
  try {
    write(Object.entries(good).map(([path, bytes]) => entry(path, bytes)));
    expect(await fetchHere()).toEqual({ downloaded: 2, present: 0, failed: [] });
    for (const [path, bytes] of Object.entries(good)) expect(readFileSync(join(root, path))).toEqual(bytes);
    expect(requests.filter((url) => url.startsWith("/bad/"))).toHaveLength(2);
    requests.length = 0;
    expect(await fetchHere()).toEqual({ downloaded: 0, present: 2, failed: [] });
    expect(requests).toEqual([]);

    writeFileSync(join(root, "assets/a.png"), "changed");
    write([entry("assets/a.png", good["assets/a.png"]), entry("assets/missing.png", STAND_INS.png), entry("assets/sub/b.webp", STAND_INS.png)]);
    expect(await fetchHere()).toEqual({ downloaded: 1, present: 0, failed: ["assets/missing.png", "assets/sub/b.webp"] });
    expect(logs.join("\n")).toContain("assets/missing.png: no mirror gave matching bytes");
    expect(readFileSync(join(root, "assets/sub/b.webp"))).toEqual(STAND_INS.webp);
    expect(readdirSync(join(root, "assets/sub")).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    requests.length = 0;
    for (const path of ["../outside.png", "assets/../build.mjs", "/etc/passwd", "C:/x.png", "assets\\x.png", "build.mjs", "assets//x.png"]) {
      write([entry(path, STAND_INS.png)]);
      await expect(fetchHere()).rejects.toThrow(/Refusing/);
    }
    expect(requests).toEqual([]);
    expect(existsSync(join(root, "outside.png")) || existsSync(join(dirname(root), "outside.png"))).toBe(false);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(root, { recursive: true, force: true });
  }
});

// A copy of the example's public files (no images, output or secret files) for tests that add local files to it.
function exampleCopy(prefix) {
  const temp = mkdtempSync(join(tmpdir(), prefix));
  const root = join(temp, "example");
  cpSync(directory, root, { recursive: true, filter: (source) => source !== join(directory, "assets") && source !== join(directory, "dist") && !source.endsWith(".secret.json") });
  return { temp, root };
}

test("ignored *.secret.json files beside the public data never reach either scene", () => {
  const { temp, root } = exampleCopy("scene-example-secret-");
  try {
    writeFileSync(join(root, "content/local.secret.json"), JSON.stringify({ value: "SECRET-CONTENT-MARKER" }));
    writeFileSync(join(root, "content/characters/local.secret.json"), JSON.stringify({ id: "local.secret", name: "SECRET-CHARACTER-MARKER" }));
    writeFileSync(join(root, "content/zz-extra.json"), JSON.stringify({ value: "PUBLIC-EXTRA-MARKER" }));
    for (const publicOnly of [false, true]) {
      const { html } = buildGame({ root, assets, publicOnly });
      expect(html).toContain("PUBLIC-EXTRA-MARKER");
      expect(html).not.toContain("SECRET-CONTENT-MARKER");
      expect(html).not.toContain("SECRET-CHARACTER-MARKER");
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
}, 60_000);

test("the default output replaces symlinks at its filenames and refuses a symlinked dist/; --output may be a link", () => {
  const { temp, root } = exampleCopy("scene-example-output-");
  const outside = join(temp, "outside");
  try {
    mkdirSync(outside);
    writeFileSync(join(outside, "victim.html"), "keep");
    mkdirSync(join(root, "dist"));
    symlinkSync(join(outside, "victim.html"), join(root, "dist/scene.html"));
    const { html } = writeBuild(undefined, { root, assets });
    expect(readFileSync(join(outside, "victim.html"), "utf8")).toBe("keep");
    expect(lstatSync(join(root, "dist/scene.html")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(root, "dist/scene.html"), "utf8")).toBe(html);
    expect(readdirSync(join(root, "dist")).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    rmSync(join(root, "dist"), { recursive: true });
    symlinkSync(outside, join(root, "dist"));
    expect(() => writeBuild(undefined, { root, assets })).toThrow("choose a directory with --output");
    expect(readdirSync(outside)).toEqual(["victim.html"]);

    writeBuild(join(root, "dist"), { root, assets });
    expect(readdirSync(outside)).toContain("scene.html");
  } finally { rmSync(temp, { recursive: true, force: true }); }
}, 60_000);

test("fetch-assets never writes through a symlinked directory and replaces a symlinked file instead of following it", async () => {
  const requests = [];
  const server = createServer((request, response) => { requests.push(request.url); response.writeHead(200).end(STAND_INS.png); });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const temp = mkdtempSync(join(tmpdir(), "scene-example-links-"));
  const root = join(temp, "example"), outside = join(temp, "outside");
  const entry = { path: "assets/sub/a.png", bytes: STAND_INS.png.length, sha256: createHash("sha256").update(STAND_INS.png).digest("hex") };
  const write = (files) => writeFileSync(join(root, "assets-manifest.json"), JSON.stringify({ files, mirrors: [`http://127.0.0.1:${server.address().port}/`] }));
  const logs = [];
  const fetchHere = () => fetchAssets({ root, log: (line) => logs.push(line) });
  try {
    mkdirSync(join(root, "assets"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, "victim.png"), "keep");
    write([entry]);

    symlinkSync(outside, join(root, "assets/sub"));
    expect(await fetchHere()).toEqual({ downloaded: 0, present: 0, failed: ["assets/sub/a.png"] });
    expect(logs.join("\n")).toContain("refusing to write through assets/sub");
    rmSync(join(root, "assets/sub"));

    rmSync(join(root, "assets"), { recursive: true });
    symlinkSync(outside, join(root, "assets"));
    expect(await fetchHere()).toEqual({ downloaded: 0, present: 0, failed: ["assets/sub/a.png"] });
    expect(logs.join("\n")).toContain("refusing to write through assets,");
    expect(requests).toEqual([]);
    expect(readdirSync(outside)).toEqual(["victim.png"]);
    rmSync(join(root, "assets"));

    mkdirSync(join(root, "assets/sub"), { recursive: true });
    symlinkSync(join(outside, "victim.png"), join(root, "assets/sub/a.png"));
    expect(await fetchHere()).toEqual({ downloaded: 1, present: 0, failed: [] });
    expect(lstatSync(join(root, "assets/sub/a.png")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(root, "assets/sub/a.png"))).toEqual(STAND_INS.png);
    expect(readFileSync(join(outside, "victim.png"), "utf8")).toBe("keep");
    expect(readdirSync(outside)).toEqual(["victim.png"]);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(temp, { recursive: true, force: true });
  }
});

test("fetch-assets checks the folders again after the download and removes only its own temporary files", async () => {
  let duringDownload = () => {};
  const server = createServer((request, response) => {
    duringDownload();
    response.writeHead(200).end(STAND_INS.png);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const temp = mkdtempSync(join(tmpdir(), "scene-example-race-"));
  const root = join(temp, "example"), outside = join(temp, "outside");
  const entry = { path: "assets/sub/a.png", bytes: STAND_INS.png.length, sha256: createHash("sha256").update(STAND_INS.png).digest("hex") };
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "assets-manifest.json"),
    JSON.stringify({ files: [entry], mirrors: [`http://127.0.0.1:${server.address().port}/`] }));
  const logs = [];
  const fetchHere = (options = {}) => fetchAssets({ root, log: (line) => logs.push(line), ...options });
  const swap = (folder) => () => { rmSync(folder, { recursive: true, force: true }); symlinkSync(outside, folder); duringDownload = () => {}; };
  const reset = () => { rmSync(join(root, "assets"), { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); mkdirSync(outside); writeFileSync(join(outside, "victim.png"), "keep"); };
  try {
    for (const [label, prepare, folder] of [
      ["an existing folder", () => mkdirSync(join(root, "assets/sub"), { recursive: true }), "assets/sub"],
      ["a folder that did not exist yet", () => mkdirSync(join(root, "assets")), "assets/sub"],
      ["the assets folder itself", () => mkdirSync(join(root, "assets/sub"), { recursive: true }), "assets"],
    ]) {
      reset();
      prepare();
      duringDownload = swap(join(root, folder));
      logs.length = 0;
      expect(await fetchHere(), label).toEqual({ downloaded: 0, present: 0, failed: ["assets/sub/a.png"] });
      expect(logs.join("\n"), label).toContain(`refusing to write through ${folder}`);
      expect(readdirSync(outside), label).toEqual(["victim.png"]);
      expect(readFileSync(join(outside, "victim.png"), "utf8"), label).toBe("keep");
    }

    reset();
    mkdirSync(join(root, "assets/sub"), { recursive: true });
    writeFileSync(join(root, "assets/sub/a.png.fixed.tmp"), "someone else's file");
    logs.length = 0;
    expect(await fetchHere({ tempSuffix: () => "fixed" })).toEqual({ downloaded: 0, present: 0, failed: ["assets/sub/a.png"] });
    expect(logs.join("\n")).toContain("could not be written");
    expect(readFileSync(join(root, "assets/sub/a.png.fixed.tmp"), "utf8")).toBe("someone else's file");

    rmSync(join(root, "assets/sub/a.png.fixed.tmp"));
    mkdirSync(join(root, "assets/sub/a.png"));
    expect(await fetchHere({ tempSuffix: () => "fixed" })).toEqual({ downloaded: 0, present: 0, failed: ["assets/sub/a.png"] });
    expect(readdirSync(join(root, "assets/sub"))).toEqual(["a.png"]);
    rmSync(join(root, "assets/sub/a.png"), { recursive: true });
    expect(await fetchHere()).toEqual({ downloaded: 1, present: 0, failed: [] });
    expect(readdirSync(join(root, "assets/sub"))).toEqual(["a.png"]);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(temp, { recursive: true, force: true });
  }
});
