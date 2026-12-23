import * as fleetManagerModule from "../src/fleet-manager.js";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, mkdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import vm from "node:vm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleWebRequest, type WebApiContext } from "../src/web-api.js";
import {
  attachmentDelivery, displayName, MAX_SERVED_BYTES, sniffUpload, UPLOAD_LIMITS, UPLOAD_TTL_MS, uploadLimits, WebFileLedger, type UploadEntry,
} from "../src/web-upload.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

/**
 * Web track C2 — files in the web chat, Telegram parity: what may be uploaded (decided from the bytes),
 * where it goes (the instance's inbox, a name chosen by the server), what the agent is handed (the same
 * tags/meta as a Telegram photo or document), and which files the page may fetch back (by an id the
 * fleet issued, never a path). Expectations are written out by hand.
 */

// #2722: a FleetManager built on the scratch AGEND_HOME starts pino's transport, whose worker opens <scratch>/daemon.log
// 100–300 ms later — after the test, while afterEach removes the directory (ENOTEMPTY; #1599, #1778). Nothing here reads
// the log, so it is silent; the test that builds the fleet pins that nothing lands in the directory afterwards.
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
/** The directory's tree, for "nothing lands in it after the test's work" (#2722). */
const tree = (d: string): string[] => readdirSync(d, { recursive: true }).map(String).sort();
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "c2-")); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const GIF = Buffer.from("GIF89a-----");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const PDF = Buffer.from("%PDF-1.7\n...");

describe("sniffUpload: the type comes from the bytes", () => {
  it.each([
    ["png", PNG, "x.bin", { kind: "photo", mime: "image/png", ext: ".png" }],
    ["jpeg", JPG, "x", { kind: "photo", mime: "image/jpeg", ext: ".jpg" }],
    ["gif", GIF, "x", { kind: "photo", mime: "image/gif", ext: ".gif" }],
    ["webp", WEBP, "x", { kind: "photo", mime: "image/webp", ext: ".webp" }],
    ["pdf", PDF, "x.png", { kind: "document", mime: "application/pdf", ext: ".pdf" }],          // the name does not decide
    ["markdown", Buffer.from("# hi\n"), "notes.md", { kind: "document", mime: "text/plain; charset=utf-8", ext: ".md" }],
    ["utf-8 text, unknown extension", Buffer.from("你好"), "a.weird", { kind: "document", mime: "text/plain; charset=utf-8", ext: ".txt" }],
    // #1900: markup is never text the page might show — a download under its own extension.
    ["svg is a download", Buffer.from("<svg onload=alert(1)>"), "x.svg", { kind: "document", mime: "application/octet-stream", ext: ".svg" }],
    ["html is a download", Buffer.from("<script>alert(1)</script>"), "Page.HTML", { kind: "document", mime: "application/octet-stream", ext: ".html" }],
    // #1900: any other bytes are taken as a document, stored under their own (sanitised) extension.
    ["a Windows executable", Buffer.from("MZ\x90\x00\x03\x00\x00\x00", "latin1"), "setup.EXE", { kind: "document", mime: "application/octet-stream", ext: ".exe" }],
    ["a zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), "a.zip", { kind: "document", mime: "application/octet-stream", ext: ".zip" }],
    ["binary with NUL", Buffer.from("abc\x00def"), "data", { kind: "document", mime: "application/octet-stream", ext: ".bin" }],
    ["invalid UTF-8", Buffer.from([0xc3, 0x28, 0x41]), "x.dat", { kind: "document", mime: "application/octet-stream", ext: ".dat" }],
    ["a WAV (RIFF, not WebP)", Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WAVEfmt ")]), "a.wav", { kind: "document", mime: "application/octet-stream", ext: ".wav" }],
    // A name claiming a type the bytes are not keeps none of it.
    ["an executable named .png", Buffer.from("MZ\x90\x00", "latin1"), "x.png", { kind: "document", mime: "application/octet-stream", ext: ".bin" }],
    ["an extension that is not plain", Buffer.from([0, 1]), "x.tar.g z", { kind: "document", mime: "application/octet-stream", ext: ".bin" }],
    ["an extension too long", Buffer.from([0, 1]), "x.abcdefghijk", { kind: "document", mime: "application/octet-stream", ext: ".bin" }],
  ])("%s", (_n, bytes, name, expected) => {
    expect(sniffUpload(bytes, name)).toEqual(expected);
  });

  it("refuses only an empty file", () => {
    expect(sniffUpload(Buffer.alloc(0), "x.png")).toBeNull();
  });
});

describe("displayName: a label, never a path", () => {
  it.each([
    ["../../etc/passwd", "passwd"], ["C:\\Users\\a\\secret.txt", "secret.txt"], ["%2e%2e%2fx.png", "x.png"],
    [".bashrc", "bashrc"], ["a\u202Egnp.exe", "agnp.exe"], ["line\nbreak.txt", "linebreak.txt"], ["", "file"], [null, "file"],
    ["x".repeat(150), "x".repeat(100)], ["report (final).pdf", "report (final).pdf"],
    // Cut by code point (#1252 review P1), and a lone surrogate from anywhere becomes U+FFFD, so the name always encodes.
    ["x".repeat(99) + "😀😀", "x".repeat(99) + "😀"], ["a\uD83D", "a\uFFFD"], ["\uDE00b", "\uFFFDb"],
  ])("%j → %j", (raw, expected) => { expect(displayName(raw as string, "file")).toBe(expected); });
});

describe("WebFileLedger", () => {
  const png = sniffUpload(PNG, "x.png")!;
  const txt = sniffUpload(Buffer.from("hello"), "n.txt")!;

  it("stores an upload in the inbox under a name it chose, private, written once", () => {
    const ledger = new WebFileLedger();
    const inbox = join(dir, "ws", "inbox");
    const e = ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: "../../evil name.png", type: png });
    expect(e.path.startsWith(inbox + "/")).toBe(true);
    expect(e.path).toMatch(/\/web-pending-\d+-[0-9a-f]{8}\.png$/);   // pending until a message takes it (#1273)
    expect(e.path).not.toContain("evil");
    expect(e.name).toBe("evil name.png");
    expect(readFileSync(e.path)).toEqual(PNG);
    expect(statSync(e.path).mode & 0o777).toBe(0o600);
    expect(statSync(inbox).mode & 0o777).toBe(0o700);
    expect(e.id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("a message takes its uploads once, only for its own instance, before they expire, within the limits", () => {
    let now = 1_000;
    const ledger = new WebFileLedger({ now: () => now });
    const inbox = join(dir, "inbox");
    const a = ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: "a.png", type: png });
    const b = ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: Buffer.from("hello"), name: "b.txt", type: txt });
    const other = ledger.storeUpload({ instance: "x", inboxDir: inbox, bytes: PNG, name: "c.png", type: png });
    expect(ledger.takeForMessage("w", [other.id]).ok, "another chat's file").toBe(false);
    expect(ledger.takeForMessage("w", [a.id, a.id]).ok, "the same file twice").toBe(false);
    expect(ledger.takeForMessage("w", ["f".repeat(32)]).ok, "unknown").toBe(false);
    expect(ledger.takeForMessage("w", ["../x"]).ok, "not an id").toBe(false);
    const taken = ledger.takeForMessage("w", [a.id, b.id]);
    expect(taken.ok && taken.entries.map(e => e.name)).toEqual(["a.png", "b.txt"]);
    expect(ledger.takeForMessage("w", [a.id]).ok, "already sent").toBe(false);
    const late = ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: "late.png", type: png });
    now += UPLOAD_TTL_MS;
    expect(ledger.takeForMessage("w", [late.id]).ok, "expired").toBe(false);
  });

  it("an upload no message took is deleted when it expires — file and id; a sent one stays with the agent", () => {
    let now = 1_000;
    const ledger = new WebFileLedger({ now: () => now });
    const inbox = join(dir, "inbox");
    const abandoned = ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: "a.png", type: png });
    const sent = ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: "s.png", type: png });
    const fresh = () => ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: "f.png", type: png });
    const took = ledger.takeForMessage("w", [sent.id]);
    expect(took.ok).toBe(true);
    if (took.ok) ledger.commit(took.entries);
    now += UPLOAD_TTL_MS - 1;
    ledger.prune();
    expect(existsSync(abandoned.path), "not expired yet").toBe(true);
    now += 1;
    const later = fresh();                                            // any later upload sweeps
    expect(existsSync(abandoned.path), "expired unsent: deleted").toBe(false);
    expect(ledger.read(abandoned.id), "and its id is gone").toBeNull();
    expect(existsSync(sent.path), "sent: the agent's file is kept").toBe(true);
    expect(ledger.read(sent.id)?.bytes).toEqual(PNG);
    expect(existsSync(later.path)).toBe(true);
    expect(readdirSync(inbox).sort()).toEqual([basename(later.path), basename(sent.path)].sort());
  });

  it("the sweep runs on its own once the upload window passes — no later upload needed", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    try {
      const ledger = new WebFileLedger();
      const e = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "a.png", type: png });
      vi.advanceTimersByTime(UPLOAD_TTL_MS);
      expect(existsSync(e.path), "the window has only just closed").toBe(true);
      vi.advanceTimersByTime(1_000);
      expect(existsSync(e.path)).toBe(false);
      expect(ledger.read(e.id)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses more than 100 files, or more than the message's total (configured: 25 MB), without marking any of them sent", () => {
    const ledger = new WebFileLedger({ limits: () => uploadLimits({ upload_max_total_mb: 25 }) });
    const inbox = join(dir, "inbox");
    const over = Array.from({ length: 101 }, (_, i) => ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: PNG, name: `${i}.png`, type: png }).id);
    expect(ledger.takeForMessage("w", over)).toEqual({ ok: false, error: "at most 100 files per message" });
    expect(ledger.takeForMessage("w", over.slice(0, 100)), "M-5346: 100 go").toMatchObject({ ok: true });
    const big: Buffer = Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]) as Buffer;
    const three = [0, 1, 2].map(i => ledger.storeUpload({ instance: "w", inboxDir: inbox, bytes: big, name: `${i}.png`, type: png }).id);
    const res = ledger.takeForMessage("w", three);
    expect(res).toEqual({ ok: false, error: "the files together are over 25 MB" });
    expect(ledger.takeForMessage("w", three.slice(0, 2)).ok, "nothing was used up by the refusal").toBe(true);
  });

  it("serves only a regular file within the size limit, read without following a symlink", () => {
    const ledger = new WebFileLedger();
    const f = join(dir, "r.txt");
    writeFileSync(f, "ok");
    expect(ledger.registerServed({ path: dir, instance: "w" }), "a directory").toBeNull();
    expect(ledger.registerServed({ path: join(dir, "missing"), instance: "w" }), "missing").toBeNull();
    const served = ledger.registerServed({ path: f, instance: "w" })!;
    expect(ledger.read(served.id)!.bytes.toString()).toBe("ok");
    // Swapped for a symlink after it was registered: not served.
    unlinkSync(f);
    writeFileSync(join(dir, "secret"), "no");
    symlinkSync(join(dir, "secret"), f);
    expect(ledger.read(served.id)).toBeNull();
    // Changed size after registration: not served either.
    const g = join(dir, "g.txt"); writeFileSync(g, "abc");
    const sg = ledger.registerServed({ path: g, instance: "w" })!;
    writeFileSync(g, "abcdef");
    expect(ledger.read(sg.id)).toBeNull();
    expect(ledger.read("not-an-id")).toBeNull();
    expect(MAX_SERVED_BYTES).toBe(50 * 1024 * 1024);
  });

  it("forget(): an instance's files stop being served", () => {
    const ledger = new WebFileLedger();
    const e = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "a.png", type: png });
    ledger.forget("w");
    expect(ledger.read(e.id)).toBeNull();
    expect(ledger.takeForMessage("w", [e.id]).ok).toBe(false);
  });
});

describe("attachmentDelivery: what the agent is handed is what Telegram gives it", () => {
  const entry = (kind: "photo" | "document", path: string, name: string) => ({ id: "x", instance: "w", path, kind, mime: "", name, size: 1, expiresAt: 0, state: "sent" }) as UploadEntry;
  it("photos then files, each tagged, the first in image_path / attachment_path, all in *_paths", () => {
    const d = attachmentDelivery("look", [entry("photo", "/i/a.png", "a.png"), entry("document", "/i/r.pdf", "report.pdf"), entry("photo", "/i/b.jpg", "b.jpg")]);
    expect(d.text).toBe("[📷 Image: /i/a.png]\n[📷 Image: /i/b.jpg]\n[📎 File: report.pdf → /i/r.pdf]\nlook");
    expect(d.meta).toEqual({ image_path: "/i/a.png", image_paths: "/i/a.png,/i/b.jpg", attachment_path: "/i/r.pdf" });
  });
  it("no files: the text alone, no meta", () => {
    expect(attachmentDelivery("hi", [])).toEqual({ text: "hi", meta: {} });
  });
});

// ── the routes ─────────────────────────────────────────────────────────────────────────────────────────────

const TOKEN = "u".repeat(48);
function call(method: string, url: string, ctx: WebApiContext, opts: { body?: Buffer | string; headers?: Record<string, string> } = {}) {
  const req = Object.assign(new EventEmitter(), {
    method, url, headers: { "x-agend-token": TOKEN, ...(opts.headers ?? {}) },
    destroy() {}, resume() {},
  });
  const res = Object.assign(new EventEmitter(), {
    status: 0, headers: {} as Record<string, unknown>, body: Buffer.alloc(0) as Buffer,
    setHeader(k: string, v: unknown) { res.headers[k.toLowerCase()] = v; },
    writeHead(s: number) { res.status = s; return res; }, write() { return true; },
    end(chunk?: unknown) { if (chunk) res.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)); return res; },
  });
  handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL(url, "http://localhost"), ctx);
  setImmediate(() => { if (opts.body !== undefined) req.emit("data", Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body)); req.emit("end"); });
  return { res, done: () => vi.waitFor(() => expect(res.status).not.toBe(0)) };
}
function ctx(over: Record<string, unknown> = {}) {
  const delivered: Array<{ content: string; meta: Record<string, string> }> = [];
  const events: Array<{ event: string; data: any }> = [];
  const c = {
    webToken: TOKEN, dataDir: dir, sseClients: new Set(), fleetConfig: { instances: { w: { working_directory: dir } } },
    instanceIpcClients: new Map([["w", { send() {} }], ["x", { send() {} }]]),
    adapter: null, logger: { info() {}, debug() {}, error() {} }, eventLog: null, lastInboundUser: new Map(),
    deliverToInstance: async (_n: string, p: { content: string; meta: Record<string, string> }) => { delivered.push(p); },
    emitSseEvent: (event: string, data: unknown) => { events.push({ event, data }); },
    getUiStatus: () => ({}), webFiles: new WebFileLedger(),
    ...over,
  } as unknown as WebApiContext;
  return { c, delivered, events };
}
async function upload(c: WebApiContext, instance: string, bytes: Buffer, name: string, headers: Record<string, string> = {}) {
  const r = call("POST", `/ui/upload?instance=${encodeURIComponent(instance)}`, c, { body: bytes, headers: { "x-agend-filename": encodeURIComponent(name), ...headers } });
  await r.done();
  return { status: r.res.status, body: JSON.parse(r.res.body.toString() || "{}") };
}

describe("POST /ui/upload", () => {
  beforeEach(() => { vi.stubEnv("AGEND_HOME", dir); });

  it("stores the file in that instance's workspace inbox and answers with an id — never the path", async () => {
    const { c } = ctx();
    const r = await upload(c, "w", PNG, "shot.png", { "content-type": "application/x-anything" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), kind: "photo", name: "shot.png", size: PNG.length, mime: "image/png" });
    expect(JSON.stringify(r.body)).not.toContain(dir);
    expect(readdirSync(join(dir, "workspaces", "w", "inbox"))).toHaveLength(1);
  });

  it.each(["../w", "..", "a/b", "nobody", ""])("refuses instance %j (404) and writes nothing", async (name) => {
    const { c } = ctx();
    expect((await upload(c, name, PNG, "x.png")).status).toBe(404);
    expect(() => readdirSync(join(dir, "workspaces"))).toThrow();
  });

  it("an instance name that is not one path segment is refused even if something registered it", async () => {
    const { c } = ctx({ instanceIpcClients: new Map([["../escape", { send() {} }], ["a/b", { send() {} }], ["..", { send() {} }]]) });
    for (const bad of ["../escape", "a/b", ".."]) expect((await upload(c, bad, PNG, "x.png")).status, bad).toBe(404);
    expect(() => readdirSync(join(dir, "workspaces"))).toThrow();
  });

  it("refuses an empty file (415)", async () => {
    const { c } = ctx();
    const r = await upload(c, "w", Buffer.alloc(0), "empty.txt");
    expect(r.status).toBe(415);
  });

  // #1900: any type is taken, as Discord and Telegram do; what is not an image, PDF or text is only ever a download.
  it.each([
    ["a zip", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]), "bundle.zip", ".zip"],
    ["a docx", Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("[Content_Types].xml\x00word/document.xml")]), "Report.DOCX", ".docx"],
    ["an executable", Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00", "latin1"), "setup.exe", ".exe"],
    ["an HTML page", Buffer.from("<!doctype html><script>alert(document.cookie)</script>"), "page.html", ".html"],
    ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), "logo.svg", ".svg"],
  ])("%s uploads, reaches the agent from the inbox, and comes back as a download only", async (_n, bytes, name, ext) => {
    const { c } = ctx();
    const up = await upload(c, "w", bytes, name);
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ kind: "document", name, mime: "application/octet-stream", size: bytes.length });
    const [stored] = readdirSync(join(dir, "workspaces", "w", "inbox"));
    expect(stored).toMatch(new RegExp(`^web-pending-\\d+-[0-9a-f]{8}\\${ext}$`));
    const got = call("GET", `/ui/file/${up.body.id}`, c);
    await got.done();
    expect(got.res.status).toBe(200);
    expect(got.res.headers["content-type"]).toBe("application/octet-stream");
    expect(got.res.headers["content-disposition"]).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    expect(got.res.headers["x-content-type-options"]).toBe("nosniff");
    expect(Buffer.compare(got.res.body, bytes)).toBe(0);
    expect(c.webFiles!.mediaOf(up.body.id)).toBeNull();          // never played inline either
    const taken = c.webFiles!.takeForMessage("w", [up.body.id]);
    expect(taken.ok).toBe(true);
    const entry = (taken as { entries: UploadEntry[] }).entries[0]!;
    expect(attachmentDelivery("", [entry]).text).toContain(`[📎 File: ${name} → ${entry.path}]`);
  });

  it("refuses over the per-file limit — by Content-Length before reading, and while streaming", async () => {
    const { c } = ctx();
    expect((await upload(c, "w", PNG, "x.png", { "content-length": String(UPLOAD_LIMITS.maxFileBytes + 1) })).status).toBe(413);
    expect((await upload(c, "w", Buffer.concat([PNG, Buffer.alloc(UPLOAD_LIMITS.maxFileBytes)]), "x.png")).status).toBe(413);
  });

  it("a long Unicode name is cut by code point: the upload and its download both work (#1252 review P1)", async () => {
    const { c } = ctx();
    const name = "x".repeat(99) + "😀.txt";                          // the 100th code point is the emoji
    const up = await upload(c, "w", Buffer.from("hello"), name);
    expect(up.status).toBe(200);
    expect(up.body.name).toBe("x".repeat(99) + "😀");                 // whole, never half a surrogate pair
    const got = call("GET", `/ui/file/${up.body.id}`, c);
    await got.done();
    expect(got.res.status).toBe(200);
    expect(got.res.headers["content-disposition"]).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("x".repeat(99) + "😀")}`);
    expect(got.res.body.toString()).toBe("hello");
  });

  it("a ClassicBot room (in classicBot.yaml, not fleet.yaml) takes uploads; unregistered or stopped mid-body it does not (#1252 review r2)", async () => {
    const classic = new Set(["room"]);
    const { c } = ctx({
      fleetConfig: { instances: {} },                                 // the room is not a fleet instance…
      instanceIpcClients: new Map([["room", { send() {} }]]),
      isClassicInstance: (n: string) => classic.has(n),              // …it is a Classic one
    });
    const ok = await upload(c, "room", PNG, "a.png");
    expect(ok.status).toBe(200);
    expect(readdirSync(join(dir, "workspaces", "room", "inbox"))).toHaveLength(1);
    const ipc = (c as unknown as { instanceIpcClients: Map<string, unknown> }).instanceIpcClients;
    for (const remove of [() => { classic.delete("room"); c.webFiles!.forget("room"); }, () => { ipc.delete("room"); }]) {
      classic.add("room"); ipc.set("room", { send() {} });
      const req = Object.assign(new EventEmitter(), { method: "POST", url: "/ui/upload?instance=room", headers: { "x-agend-token": TOKEN, "x-agend-filename": "b.png" }, destroy() {}, resume() {} });
      const res = Object.assign(new EventEmitter(), { status: 0, headers: {} as Record<string, unknown>, body: "",
        setHeader() {}, writeHead(st: number) { res.status = st; return res; }, end(b?: unknown) { res.body = String(b ?? ""); return res; } });
      handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL("http://localhost/ui/upload?instance=room"), c);
      req.emit("data", PNG);
      remove();
      req.emit("end");
      expect(res.status).toBe(404);
    }
    expect(readdirSync(join(dir, "workspaces", "room", "inbox")), "only the first upload was stored").toHaveLength(1);
  });

  it("an instance deleted while the body was still arriving gets nothing stored and no id (#1252 review P2-3)", async () => {
    const { c } = ctx();
    const ipc = (c as unknown as { instanceIpcClients: Map<string, unknown> }).instanceIpcClients;
    const config = (c as unknown as { fleetConfig: { instances: Record<string, unknown> } }).fleetConfig;
    for (const remove of [
      () => { ipc.delete("w"); delete config.instances.w; c.webFiles!.forget("w"); },   // deleted
      () => { ipc.delete("w"); },                                                         // stopped: its IPC is gone
    ]) {
      ipc.set("w", { send() {} }); config.instances.w = { working_directory: dir };
      const req = Object.assign(new EventEmitter(), { method: "POST", url: "/ui/upload?instance=w", headers: { "x-agend-token": TOKEN, "x-agend-filename": "a.png" }, destroy() {}, resume() {} });
      const res = Object.assign(new EventEmitter(), { status: 0, headers: {} as Record<string, unknown>, body: "",
        setHeader() {}, writeHead(st: number) { res.status = st; return res; }, end(b?: unknown) { res.body = String(b ?? ""); return res; } });
      handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL("http://localhost/ui/upload?instance=w"), c);
      req.emit("data", PNG);                                         // the body is still arriving…
      remove();                                                      // …when the instance goes away
      req.emit("end");
      expect(res.status).toBe(404);
    }
    expect(() => readdirSync(join(dir, "workspaces", "w", "inbox"))).toThrow();   // nothing was ever written
  });

  it("needs the same credential as every /ui route", async () => {
    const { c } = ctx();
    const r = call("POST", "/ui/upload?instance=w", c, { body: PNG, headers: { "x-agend-token": "wrong".padEnd(48, "x") } });
    await r.done();
    expect(r.res.status).toBe(401);
  });
});

describe("POST /ui/send with files", () => {
  beforeEach(() => { vi.stubEnv("AGEND_HOME", dir); });
  const send = async (c: WebApiContext, body: unknown) => {
    const r = call("POST", "/ui/send", c, { body: JSON.stringify(body) });
    await r.done();
    return { status: r.res.status, body: JSON.parse(r.res.body.toString()) };
  };

  it("hands the agent the Telegram tags and meta, and shows the chat the files by id (no path)", async () => {
    const { c, delivered, events } = ctx();
    const img = (await upload(c, "w", PNG, "shot.png")).body;
    const doc = (await upload(c, "w", Buffer.from("notes"), "n.md")).body;
    expect((await send(c, { instance: "w", message: "see", attachments: [img.id, doc.id] })).status).toBe(200);
    const inbox = join(dir, "workspaces", "w", "inbox");
    expect(delivered[0]!.content).toMatch(new RegExp(`^\\[📷 Image: ${inbox}/web-\\d+-[0-9a-f]{8}\\.png\\]\\n\\[📎 File: n\\.md → ${inbox}/web-\\d+-[0-9a-f]{8}\\.md\\]\\nsee$`));
    expect(delivered[0]!.meta.image_path).toMatch(/\.png$/);
    expect(delivered[0]!.meta.attachment_path).toMatch(/\.md$/);
    const shown = events.find(e => e.event === "message")!.data;
    expect(shown.attachments.map((a: { name: string }) => a.name)).toEqual(["shot.png", "n.md"]);
    expect(JSON.stringify(shown)).not.toContain(inbox);
  });

  it.each([20, 100])("M-5346: %i files on one message all reach the agent and the chat; the 101st is refused in words", async (count) => {
    const { c, delivered, events } = ctx();
    const ids: string[] = [];
    for (let i = 0; i < count; i++) ids.push((await upload(c, "w", PNG, `${i}.png`)).body.id);
    if (count === 100) {
      const over = await send(c, { instance: "w", message: "all", attachments: [...ids, "f".repeat(32)] });
      expect(over).toEqual({ status: 400, body: { error: "attachments: at most 100 files per message" } });
      expect(delivered).toEqual([]);
    }
    expect((await send(c, { instance: "w", message: "all", attachments: ids })).status).toBe(200);
    expect(delivered[0]!.content.match(/\[📷 Image: /g)).toHaveLength(count);
    expect(delivered[0]!.content.endsWith("\nall")).toBe(true);
    expect(events.find(e => e.event === "message")!.data.attachments.map((a: { id: string }) => a.id)).toEqual(ids);
  });

  it("a message may be files only; neither text nor files is refused", async () => {
    const { c } = ctx();
    const img = (await upload(c, "w", PNG, "a.png")).body;
    expect((await send(c, { instance: "w", message: "", attachments: [img.id] })).status).toBe(200);
    expect((await send(c, { instance: "w", message: "  " })).status).toBe(400);
  });

  it("an id that is used up, another chat's, or not ours is refused and nothing is delivered", async () => {
    const { c, delivered } = ctx();
    const img = (await upload(c, "w", PNG, "a.png")).body;
    const other = (await upload(c, "x", PNG, "b.png")).body;
    expect((await send(c, { instance: "w", message: "1", attachments: [img.id] })).status).toBe(200);
    expect((await send(c, { instance: "w", message: "2", attachments: [img.id] })).status).toBe(400);
    expect((await send(c, { instance: "w", message: "3", attachments: [other.id] })).status).toBe(400);
    expect((await send(c, { instance: "w", message: "4", attachments: ["../../etc/passwd"] })).status).toBe(400);
    expect(delivered).toHaveLength(1);
  });
});

describe("a message's files are only used up once the agent has them (#1252 review P2-2)", () => {
  beforeEach(() => { vi.stubEnv("AGEND_HOME", dir); });
  const send = async (c: WebApiContext, body: unknown) => {
    const r = call("POST", "/ui/send", c, { body: JSON.stringify(body) });
    await r.done();
    return { status: r.res.status, body: JSON.parse(r.res.body.toString()) };
  };

  it.each([
    ["answers false (the IPC went away, or the instance restarted)", async () => false],
    ["throws", async () => { throw new Error("socket closed"); }],
  ])("delivery that %s: 503, nothing shown, and the same ids can be sent again", async (_why, fail) => {
    let outcome: () => Promise<unknown> = fail;
    const delivered: unknown[] = [];
    const { c, events } = ctx({ deliverToInstance: async (_n: string, p: unknown) => { const r = await outcome(); delivered.push(p); return r; } });
    const img = (await upload(c, "w", PNG, "a.png")).body;
    expect((await send(c, { instance: "w", message: "hi", attachments: [img.id] })).status).toBe(503);
    expect(events.filter(e => e.event === "message")).toEqual([]);
    outcome = async () => true;
    expect((await send(c, { instance: "w", message: "hi", attachments: [img.id] })).status, "retry with the same id").toBe(200);
    expect((await send(c, { instance: "w", message: "again", attachments: [img.id] })).status, "now it is used up").toBe(400);
  });

  it.each([
    ["a same-size regular file", (p: string) => { const o = join(dir, "other.png"); writeFileSync(o, Buffer.alloc(PNG.length, 7)); renameSync(o, p); }],
    ["a symlink", (p: string) => { const t = join(dir, "secret.bin"); writeFileSync(t, Buffer.alloc(PNG.length, 7)); unlinkSync(p); symlinkSync(t, p); }],
  ])("the file swapped for %s while it was being delivered: the failed send's retry is refused (400) and the id serves nothing (#1304 review r2)", async (_what, swap) => {
    let attempts = 0;
    const { c } = ctx({ deliverToInstance: async (_n: string, p: { meta: Record<string, string> }) => { attempts++; swap(p.meta.image_path!); return false; } });
    const img = (await upload(c, "w", PNG, "a.png")).body;
    expect((await send(c, { instance: "w", message: "hi", attachments: [img.id] })).status).toBe(503);
    expect((await send(c, { instance: "w", message: "hi", attachments: [img.id] })).status, "not the file that was uploaded").toBe(400);
    expect(attempts, "nothing delivered on the retry").toBe(1);
    expect(c.webFiles!.read(img.id)).toBeNull();
  });

  it("two sends of the same file at once: one takes it, the other is refused while it is on its way", async () => {
    let finish!: (v: boolean) => void;
    const { c } = ctx({ deliverToInstance: () => new Promise<boolean>(r => { finish = r; }) });
    const img = (await upload(c, "w", PNG, "a.png")).body;
    const first = call("POST", "/ui/send", c, { body: JSON.stringify({ instance: "w", message: "1", attachments: [img.id] }) });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect((await send(c, { instance: "w", message: "2", attachments: [img.id] })).status).toBe(400);
    finish(true);
    await first.done();
    expect(first.res.status).toBe(200);
  });

  it("a file whose window closes while its message is being delivered is not swept from under it", () => {
    let now = 0;
    const ledger = new WebFileLedger({ now: () => now });
    const png = sniffUpload(PNG, "a.png")!;
    const a = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "a.png", type: png });
    const b = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "b.png", type: png });
    const ta = ledger.takeForMessage("w", [a.id]); const tb = ledger.takeForMessage("w", [b.id]);
    if (!ta.ok || !tb.ok) throw new Error("not taken");
    now += UPLOAD_TTL_MS + 1;
    ledger.prune();
    expect([existsSync(a.path), existsSync(b.path)], "both reserved: kept").toEqual([true, true]);
    ledger.commit(ta.entries);                                       // delivered: the agent's
    ledger.release(tb.entries);                                      // not delivered, and its window has closed: gone
    expect([existsSync(a.path), existsSync(b.path)]).toEqual([true, false]);
    expect(ledger.read(b.id)).toBeNull();
  });

  it("commit is final: a later release cannot hand a delivered file to another message", () => {
    const ledger = new WebFileLedger({ now: () => 0 });
    const e = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "a.png", type: sniffUpload(PNG, "a.png")! });
    const t = ledger.takeForMessage("w", [e.id]);
    if (!t.ok) throw new Error("not taken");
    ledger.commit(t.entries);
    ledger.release(t.entries);
    expect(ledger.takeForMessage("w", [e.id]).ok).toBe(false);
  });
});

describe("the upload window is measured on an elapsed clock, not the wall clock (#1252 review P2-4)", () => {
  afterEach(() => { vi.useRealTimers(); });
  const png = () => sniffUpload(PNG, "a.png")!;

  it("the wall clock jumping forward does not expire an upload early", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    const ledger = new WebFileLedger();
    const a = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "a.png", type: png() });
    vi.advanceTimersByTime(5 * 60_000);
    vi.setSystemTime(Date.now() + 60 * 60_000);                       // an hour ahead
    ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "b.png", type: png() });   // sweeps
    expect(existsSync(a.path)).toBe(true);
    expect(ledger.takeForMessage("w", [a.id]).ok).toBe(true);
  });

  it("the wall clock jumping back does not keep an upload past its sweep", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    const ledger = new WebFileLedger();
    const a = ledger.storeUpload({ instance: "w", inboxDir: join(dir, "inbox"), bytes: PNG, name: "a.png", type: png() });
    vi.setSystemTime(Date.now() - 60 * 60_000);                       // an hour back
    vi.advanceTimersByTime(UPLOAD_TTL_MS + 1_000);                    // the one sweep timer fires
    expect(existsSync(a.path)).toBe(false);
    expect(ledger.read(a.id)).toBeNull();
  });
});

describe("GET /ui/file/<id>", () => {
  beforeEach(() => { vi.stubEnv("AGEND_HOME", dir); });
  const get = async (c: WebApiContext, id: string, headers?: Record<string, string>) => { const r = call("GET", `/ui/file/${id}`, c, { headers }); await r.done(); return r.res; };

  it("an image is shown inline with its own type, sandboxed, not sniffed, not cached", async () => {
    const { c } = ctx();
    const img = (await upload(c, "w", PNG, "a.png")).body;
    const res = await get(c, img.id);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-disposition"]).toBe("inline; filename*=UTF-8''a.png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(String(res.headers["content-security-policy"])).toContain("sandbox");
    expect(res.body).toEqual(PNG);
  });

  it("anything else is a download, served as plain text or octet-stream — never as HTML", async () => {
    const { c } = ctx();
    const html = (await upload(c, "w", Buffer.from("<script>alert(1)</script>"), "x.html")).body;
    const res = await get(c, html.id);
    expect(res.headers["content-type"]).toBe("application/octet-stream");          // #1900: markup is never even text
    expect(String(res.headers["content-disposition"])).toMatch(/^attachment; filename\*=UTF-8''x\.html$/);
    const txt = (await upload(c, "w", Buffer.from("plain"), "notes.md")).body;
    expect((await get(c, txt.id)).headers["content-type"]).toBe("text/plain; charset=utf-8");
  });

  it("whatever type a file was registered with, only the four image types are ever served as themselves", async () => {
    const { c } = ctx();
    const page = join(dir, "page.html"); writeFileSync(page, "<script>alert(1)</script>");
    const f = (c as unknown as { webFiles: WebFileLedger }).webFiles.registerServed({ path: page, mime: "text/html", instance: "w" })!;
    const res = await get(c, f.id);
    expect(res.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(String(res.headers["content-disposition"])).toMatch(/^attachment;/);
    const svg = join(dir, "x.svg"); writeFileSync(svg, "<svg/>");
    const g = (c as unknown as { webFiles: WebFileLedger }).webFiles.registerServed({ path: svg, mime: "image/svg+xml", instance: "w" })!;
    expect((await get(c, g.id)).headers["content-type"]).toBe("application/octet-stream");
  });

  it("unknown or malformed ids are 404; the route needs the /ui credential", async () => {
    const { c } = ctx();
    expect((await get(c, "f".repeat(32))).status).toBe(404);
    expect((await get(c, "..%2f..%2fetc%2fpasswd")).status).toBe(404);
    const img = (await upload(c, "w", PNG, "a.png")).body;
    expect((await get(c, img.id, { "x-agend-token": "nope".padEnd(48, "x") })).status).toBe(401);
  });
});

describe("deleting an instance stops serving its files", () => {
  it("removeInstance forgets the instance's files once the removal succeeded", async () => {
    vi.stubEnv("AGEND_HOME", dir);
    const { FleetManager } = fleetManagerModule;
    const { authorizeExplicitInstanceRemoval } = await import("../src/instance-removal.js");
    const fm = new FleetManager(dir);
    const any = fm as unknown as Record<string, any>;
    const f = join(dir, "r.txt"); writeFileSync(f, "x");
    const served = fm.webFiles.registerServed({ path: f, instance: "w" })!;
    any.lifecycle = { refuseUncommittedWork: async () => {}, daemons: new Map(), remove: async () => { throw new Error("refused"); } };
    await expect(fm.removeInstance("w", authorizeExplicitInstanceRemoval("dashboard-confirmed"))).rejects.toThrow();
    expect(fm.webFiles.read(served.id), "a failed removal keeps them").not.toBeNull();
    any.lifecycle = { refuseUncommittedWork: async () => {}, daemons: new Map(), remove: async () => {} };
    any.statuslineWatcher = { unwatch() {} };
    await fm.removeInstance("w", authorizeExplicitInstanceRemoval("dashboard-confirmed"));
    expect(fm.webFiles.read(served.id)).toBeNull();
    const after = tree(dir);
    await new Promise(r => setTimeout(r, 300));
    expect(tree(dir), "nothing is written into the scratch home after the work (a late daemon.log: #2722)").toEqual(after);
  });
});

describe("files an agent attaches to its reply are shown in the web chat", () => {
  it("registered by id when they exist; a missing one is left out; the path never reaches the chat", async () => {
    // #1770: the reply's files are copied into <AGEND_HOME>/workspaces/<instance>/web-files — a scratch home, never the real one.
    vi.stubEnv("AGEND_HOME", join(dir, "home"));
    const { FleetManager } = fleetManagerModule;
    const fm = new FleetManager(dir);
    const any = fm as unknown as Record<string, any>;
    const events: any[] = [];
    any.emitSseEvent = (event: string, data: unknown) => events.push({ event, data });
    any.getInstanceIdle = () => true; any.clearCancelButton = () => {}; any.reactDone = () => {};
    mkdirSync(join(dir, "out"));
    const chart = join(dir, "out", "chart.png"); writeFileSync(chart, PNG);
    await any.afterReplyRouted("w", { text: "here", files: [chart, join(dir, "out", "missing.pdf")] });
    const msg = events.find(e => e.event === "message").data;
    expect(msg.attachments).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{32}$/), kind: "photo", name: "chart.png", size: PNG.length, mime: "image/png" }]);
    expect(JSON.stringify(msg)).not.toContain(join(dir, "out"));
    expect(fm.webFiles.read(msg.attachments[0].id)!.bytes).toEqual(PNG);
  });
});

// ── the page ────────────────────────────────────────────────────────────────────────────────────────────────

describe("chat-render.js: file helpers", () => {
  const SRC = readFileSync(join(process.cwd(), "src", "ui", "shared", "chat-render.js"), "utf8");
  const c = vm.createContext({}); vm.runInContext(SRC, c);
  const R = (c as any).AgendChatRender;
  const f = (name: string, size: number) => ({ name, size });

  it("checkFiles keeps what fits and says why it refused the rest", () => {
    const MB = 1024 * 1024;
    // #1937: the defaults, 50 MB a file and 100 MB a message (no <body data-upload-limits> here).
    const r = R.checkFiles([f("a", 40 * MB)], [f("empty", 0), f("big", 50 * MB + 1), f("b", 40 * MB), f("c", 40 * MB), f("d", 1 * MB)]);
    expect(r.kept.map((x: { name: string }) => x.name)).toEqual(["a", "b", "d"]);
    expect(r.rejected).toEqual([{ name: "empty", reason: "empty" }, { name: "big", reason: "too-large" }, { name: "c", reason: "too-much" }]);
    const over = R.checkFiles([], Array.from({ length: 101 }, (_, i) => f(String(i + 1), 10)));
    expect(over.kept).toHaveLength(100);
    expect(over.rejected).toEqual([{ name: "101", reason: "too-many" }]);
  });

  it("attachmentsHtml: only fleet-issued ids become URLs, names are text, images inline, others downloads", () => {
    const id = "a".repeat(32);
    expect(R.attachmentsHtml([{ id, kind: "photo", name: '"><img src=x onerror=alert(1)>', size: 1 }]))
      .toBe(`<div data-trust="attachment" class="atts"><a class="att-img" href="/ui/file/${id}" target="_blank" rel="noopener noreferrer"><img src="/ui/file/${id}" alt="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;" loading="lazy"></a></div>`);
    expect(R.attachmentsHtml([{ id, kind: "document", name: "r.pdf", size: 2048 }])).toContain(`download="r.pdf">📎 r.pdf <span class="att-size">2.0 KB</span>`);
    expect(R.attachmentsHtml([{ id: "javascript:alert(1)", kind: "photo", name: "x" }, { id: "../etc", kind: "document", name: "y" }])).toBe("");
    expect(R.attachmentsHtml(undefined)).toBe("");
  });
});

// The page's files: the chat store (chat-store.js) holds what waits to go and what is in flight, and the mounted
// composer (panel-chat.js) takes the paste.

// Served ES modules: no type declarations for them, so each import is typed by hand.
type Served = any;
const storeMod = (): Promise<Served> => import("/ui/js/chat-store.js");
const panelMod = (): Promise<Served> => import("/ui/js/panel-chat.js");
const stringsMod = (): Promise<Served> => import("/ui/js/chat-strings.js");
const streamMod = (): Promise<Served> => import("/assets/app-stream.js");
const i18nMod = (): Promise<Served> => import("/assets/app-i18n.js");
const appStoreMod = (): Promise<Served> => import("/assets/app-store.js");

type Reply = { ok?: boolean; status?: number; body?: unknown };
type Call = { path: string; method: string; headers: Record<string, string>; body: any };
/** The network the store sees: every request is recorded; `route` answers it (default: an empty success). */
function fakeNet() {
  const calls: Call[] = [];
  const net = {
    calls,
    route: (async (_path: string, _o: any): Promise<Reply> => ({ body: {} })) as (path: string, o: any) => Promise<Reply>,
    fetch: async (path: string, o: any = {}) => {
      calls.push({ path, method: o.method ?? "GET", headers: o.headers ?? {}, body: typeof o.body === "string" ? JSON.parse(o.body) : o.body });
      const r = await net.route(path, o);
      return { ok: r.ok ?? true, status: r.status ?? (r.ok === false ? 500 : 200), json: async () => r.body };
    },
  };
  return net;
}
const flush = () => new Promise(r => setImmediate(r));
/** A reply that is held until the test opens it. */
function gate<T = Reply>() {
  let open!: (v: T) => void;
  const promise = new Promise<T>(r => { open = r; });
  return { promise, open };
}

/** The chat store on its own, its deps driven directly (what boot() injects, with the fetch and toast under test). */
async function chatStore() {
  const { createChatStore } = await storeMod();
  await stringsMod();
  const { t } = await i18nMod();
  const net = fakeNet();
  const toasts: string[] = [];
  const store = createChatStore({ fetch: net.fetch, toast: (m: string) => { toasts.push(m); }, announce: () => {}, t, setTimeout: () => 0 });
  store.setCurrent("w");
  return { store, net, toasts };
}

const MB_BYTES = 1024 * 1024;

describe("chat store: files in a send (chat-store.js, driven directly)", () => {
  it("M-5346: files past the count share one notice, the other refusals keep their own", async () => {
    const s = await chatStore();
    s.store.addFiles("w", [{ name: "empty", size: 0 }, ...Array.from({ length: 150 }, (_, i) => ({ name: `${i + 1}.png`, size: 10 }))]);
    expect(s.store.state.pendingFiles.w).toHaveLength(100);
    expect(s.toasts).toEqual(["empty: empty file", "101.png +49: at most 100 files per message"]);
    s.toasts.length = 0;
    s.store.addFiles("w", [{ name: "one.png", size: 10 }]);
    expect(s.toasts).toEqual(["one.png: at most 100 files per message"]);
  });

  it("uploads each file, then sends the message naming them", async () => {
    const s = await chatStore();
    s.net.route = async (path, o) => (path.startsWith("/ui/upload")
      ? { body: { id: o.headers["X-Agend-Filename"] === "a.png" ? "1".repeat(32) : "2".repeat(32) } }
      : { body: { sent: true } });
    s.store.state.pendingFiles.w = [{ name: "a.png", size: 3, type: "image/png" }, { name: "b.txt", size: 2, type: "text/plain" }];
    s.store.setDraft("w", "with files");
    await s.store.send("w");
    expect(s.net.calls.map(c => c.path)).toEqual(["/ui/upload?instance=w", "/ui/upload?instance=w", "/ui/send"]);
    expect(s.net.calls.slice(0, 2).map(c => c.headers["X-Agend-Filename"])).toEqual(["a.png", "b.txt"]);
    expect(s.net.calls[2]!.body).toEqual({ instance: "w", message: "with files", attachments: ["1".repeat(32), "2".repeat(32)], clientId: expect.stringMatching(/^c[0-9a-f]{24}$/) });
    expect(s.store.state.pendingFiles.w.length).toBe(0);
    expect(s.store.state.outgoing.w[0].files.map((f: any) => [f.name, f.state, f.id])).toEqual([["a.png", "done", "1".repeat(32)], ["b.txt", "done", "2".repeat(32)]]);
  });

  it("an upload that fails: the message is never sent; its bubble keeps the text and the file (marked), with the server's reason", async () => {
    const s = await chatStore();
    s.net.route = async (path) => (path.startsWith("/ui/upload") ? { ok: false, status: 415, body: { error: "unsupported file type" } } : { body: { sent: true } });
    s.store.state.pendingFiles.w = [{ name: "x.exe", size: 3, type: "" }];
    s.store.setDraft("w", "keep me");
    await s.store.send("w");
    expect(s.net.calls.map(c => c.path), "the message is never sent").not.toContain("/ui/send");
    const [e] = s.store.state.outgoing.w;
    expect([e.text, e.outgoing.state, e.outgoing.error, e.files.map((f: any) => [f.name, f.state])]).toEqual(["keep me", "failed", "x.exe: unsupported file type", [["x.exe", "failed"]]]);
    expect([s.store.state.pendingFiles.w, s.store.state.drafts.w, s.toasts]).toEqual([[], "", ["x.exe: unsupported file type"]]);
  });

  it("files alone can be sent; nothing at all sends nothing", async () => {
    const s = await chatStore();
    s.net.route = async (path) => (path.startsWith("/ui/upload") ? { body: { id: "3".repeat(32) } } : { body: { sent: true } });
    await s.store.send("w");
    expect(s.net.calls).toEqual([]);
    s.store.state.pendingFiles.w = [{ name: "a.png", size: 3, type: "image/png" }];
    await s.store.send("w");
    expect(s.net.calls.at(-1)).toMatchObject({ path: "/ui/send", body: { instance: "w", message: "", attachments: ["3".repeat(32)] } });
  });

  it("files chosen while a send is on its way are the next message's, and never lost when that send fails (#1252 review P2-5)", async () => {
    const s = await chatStore();
    const failSend = gate();
    s.net.route = async (path) => (path === "/ui/send" ? failSend.promise : { body: { id: "4".repeat(32) } });
    s.store.state.pendingFiles.w = [0, 1, 2, 3, 4].map(i => ({ name: "old" + i, size: 1, type: "text/plain" }));
    const sending = s.store.send("w");
    await flush();
    // The five on their way belong to that message: the next one has its own room.
    s.store.addFiles("w", [0, 1, 2, 3, 4].map(i => ({ name: "new" + i, size: 1, type: "text/plain" })));
    expect([s.store.state.pendingFiles.w.length, s.toasts]).toEqual([5, []]);
    failSend.open({ body: { error: "Instance delivery failed" } });
    await sending;
    // The failed send keeps its five (Retry sends them); the five chosen meanwhile are still waiting in the composer.
    expect([s.store.state.outgoing.w[0].files.map((f: any) => f.name), s.store.state.pendingFiles.w.map((f: { name: string }) => f.name)])
      .toEqual([["old0", "old1", "old2", "old3", "old4"], ["new0", "new1", "new2", "new3", "new4"]]);
  });

  it("addFiles refuses what does not fit and says why", async () => {
    const s = await chatStore();
    s.store.addFiles("w", [{ name: "huge.bin", size: 50 * MB_BYTES + 1 }, { name: "ok.png", size: 5 }]);
    expect(s.store.state.pendingFiles.w.map((f: { name: string }) => f.name)).toEqual(["ok.png"]);
    expect(s.toasts).toEqual(["huge.bin: over 50 MB"]);
  });
});

// ── the composer, mounted: a paste becomes a file, or stays text ───────────────────────────────────────────────

describe("the composer's paste (panel-chat.js, mounted)", () => {
  const LONG = "x".repeat(10_001);
  let a: { p: AppPage; chat: Served; toasts: string[]; mount: (name: string) => Promise<void> };
  let seq = 0;
  beforeAll(async () => {
      const p = page({ storage: { agend_tour_done: "1" } });
    const { boot, ChatPanel } = await panelMod();
    const { createStream } = await streamMod();
    const { applyStatus } = await appStoreMod();
    const net = fakeNet();
    const toasts: string[] = [];
    const chat = boot({ stream: createStream({ mode: "view" }), deps: { fetch: net.fetch, toast: (m: string) => { toasts.push(m); } } });
    const instances = new Set<string>();
    const mount = async (name: string) => {
      instances.add(name);
      applyStatus({ instances: [...instances].map(n => ({ name: n, status: "running", state: "idle", execution_state: "idle" })), uptime: 1 });
      await p.mount(h(ChatPanel, { route: { instance: name }, navKey: name }));
    };
    a = { p, chat, toasts, mount };
  });
  afterAll(async () => { await a.p.unmount(); a.p.restore(); });
  beforeEach(() => { a.toasts.length = 0; });
  afterEach(async () => { await a.p.unmount(); });

  const $ = (id: string) => a.p.document.getElementById(id)!;
  /** A fresh chat for each test: its own instance name, so no state carries over. */
  const freshChat = async () => { const name = `paste-${++seq}`; await a.mount(name); await settle(); return name; };
  const names = (name: string) => (a.chat.state.pendingFiles[name] ?? []).map((f: { name: string }) => f.name.replace(/\d+/, "T"));
  /** A paste into the composer; true when the browser's own paste was stopped. */
  function paste(text: string) {
    let prevented = false;
    fire($("msgIn"), "paste", { clipboardData: { files: [], getData: () => text }, preventDefault: () => { prevented = true; } });
    return prevented;
  }

  it("a long paste that fits is attached as a text file (the browser's paste stopped), and As text puts it back", async () => {
    const name = await freshChat();
    expect(paste(LONG)).toBe(true);
    await settle();
    expect(a.chat.state.pendingFiles[name].map((f: { name: string; size: number }) => [f.name.replace(/\d+/, "T"), f.size])).toEqual([["pasted-T.txt", 10_001]]);
    expect(a.toasts).toEqual(["A long paste (10,001 characters) was attached as a text file"]);
    a.p.document.querySelectorAll(".as-text")[0]!.click();
    await settle();
    expect($("msgIn").value).toBe(LONG);
    expect(a.chat.state.pendingFiles[name]).toEqual([]);
  });

  it.each([
    ["100 files are already attached", () => Array.from({ length: 100 }, (_, i) => ({ name: `${i}.png`, size: 10 }))],
    ["100 MB is already taken", () => [{ name: "a.pdf", size: 50 * MB_BYTES }, { name: "b.pdf", size: 45 * MB_BYTES }, { name: "c.pdf", size: 5 * MB_BYTES - 5_000 }]],
  ])("no room — %s: nothing is attached, the browser pastes the text as usual", async (_why, pending) => {
    const name = await freshChat();
    a.chat.state.pendingFiles[name] = pending();
    const before = names(name);
    expect(paste(LONG), "not prevented: the text lands in the composer").toBe(false);
    expect(names(name)).toEqual(before);
    expect(a.toasts).toEqual(["No room for another attachment: the long paste stays as text"]);
  });

  it("a paste over the per-file limit is never a file: the browser pastes it as text (#1937: the page's limit)", async () => {
    const name = await freshChat();
    a.p.document.body.dataset.uploadLimits = JSON.stringify({ maxFileBytes: 64 * 1024, maxFiles: 5, maxTotalBytes: 128 * 1024 });
    try {
      expect(paste("y".repeat(64 * 1024 + 1))).toBe(false);
      expect(names(name)).toEqual([]);
      expect(paste("y".repeat(64 * 1024)), "exactly at the limit: attached").toBe(true);
    } finally { delete a.p.document.body.dataset.uploadLimits; }
  });

  it("files of a send already on its way are that message's: a long paste still attaches to the next one", async () => {
    const name = await freshChat();
    a.chat.state.outgoing[name] = [{ boot: "out", id: 900, instance: name, role: "user", sender: "You", text: "", clientId: "c" + "0".repeat(24), outgoing: { state: "sending" },
      files: [1, 2, 3, 4, 5].map(i => ({ name: i + ".png", size: 10, state: "uploading", loaded: 0, total: 10 })) }];
    expect(paste(LONG)).toBe(true);
    a.chat.state.outgoing[name] = [];
  });

  it("a short paste is just a paste", async () => {
    await freshChat();
    expect(paste("x".repeat(4_000))).toBe(false);                 // the limit itself (#1269: 4,000)
    expect(a.toasts).toEqual([]);
  });
});
