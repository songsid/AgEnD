/**
 * One desktop app at a time holds an AgEnD home's agent browsers (S-467).
 *
 * Each agent's config file is written into AgEnD's own home, under `agent-browsers`. The app's single-instance lock
 * is kept in the app's own data folder, so two apps with different data folders can be pointed at one AgEnD home.
 * Without this the second one would, when it starts, remove the files of the first one's live browsers as
 * "leftovers", and a second On would replace a file the first app still stands behind.
 *
 * The holder is whoever listens on a name made from the home's real place: a named pipe on Windows, a socket that is
 * no file on Linux, a socket file in the temp folder elsewhere. The system gives the name to one process and takes it
 * back when that process ends, however it ends: nothing is left to go stale, and no process id is trusted.
 * Nothing is said over it. A program that takes the name first can only make the app offer no browser.
 *
 * An app that does not hold the home sweeps nothing there, writes nothing there, and offers no On; it says why.
 */
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { realThroughAncestors } from "../agent-browser-link.js";

export interface HomeClaim {
  /** Whether this app holds the home's agent browsers. */
  owned: boolean;
  /** Gives the home back. Safe to call more than once, and when it was never held. */
  release(): void;
}

/**
 * The name one home is held under. Made from where the home really is, so that two spellings of one folder (a link,
 * another case on Windows) are one name; a home that cannot be resolved is taken as written.
 */
export function homeOwnerAddress(home: string, platform: NodeJS.Platform = process.platform, real?: (path: string) => string, tempDir: string = tmpdir()): string {
  const place = realThroughAncestors(resolve(home), real) ?? resolve(home);
  const key = createHash("sha256").update(platform === "win32" || platform === "darwin" ? place.toLowerCase() : place).digest("hex").slice(0, 32);
  if (platform === "win32") return `\\\\.\\pipe\\agend-agent-browsers-${key}`;
  if (platform === "linux") return `\0agend-agent-browsers-${key}`;
  return join(tempDir, `agend-ab-${key.slice(0, 16)}.sock`);
}

function listen(address: string): Promise<Server | NodeJS.ErrnoException> {
  return new Promise(done => {
    const server = createServer(socket => { socket.destroy(); });      // nothing is said over it
    server.once("error", (error: NodeJS.ErrnoException) => done(error));
    server.listen(address, () => { server.removeAllListeners("error"); server.on("error", () => { /* the name is held or it is not */ }); server.unref(); done(server); });
  });
}

/** Whether somebody answers on a socket file. A file nobody listens on was left by a process that ended hard. */
function answers(address: string): Promise<boolean> {
  return new Promise(done => {
    const socket = connect(address);
    const end = (value: boolean): void => { socket.destroy(); done(value); };
    socket.once("connect", () => end(true));
    socket.once("error", () => end(false));
    socket.setTimeout(1000, () => end(true));       // no answer either way: taken as held
  });
}

/**
 * Tries to hold a home's agent browsers. Never throws: whatever goes wrong, the answer is "not held", and the app
 * then leaves the home's browser files alone.
 */
export async function claimBrowserHome(home: string, platform: NodeJS.Platform = process.platform, real?: (path: string) => string, tempDir?: string): Promise<HomeClaim> {
  const none: HomeClaim = { owned: false, release: () => { /* nothing is held */ } };
  try {
    const address = homeOwnerAddress(home, platform, real, tempDir);
    const isFile = !address.startsWith("\0") && !address.startsWith("\\\\");
    let held = await listen(address);
    // Only a socket FILE can outlive its process. One that nobody answers on is removed, and the name is asked for once more.
    if (held instanceof Error && held.code === "EADDRINUSE" && isFile && !(await answers(address))) {
      rmSync(address, { force: true });
      held = await listen(address);
    }
    if (held instanceof Error) return none;
    const server = held;
    let released = false;
    return { owned: true, release: () => { if (released) return; released = true; server.close(); if (isFile) rmSync(address, { force: true }); } };
  } catch {
    return none;
  }
}

/**
 * What an app does about a home's agent browsers when it starts, in this order and no other:
 *   - its browsers are switched off in its settings: it never asks for the home, so it takes nothing from an app
 *     that uses them, and it sweeps nothing
 *   - otherwise it asks for the home, and only when it holds it does it remove the files left there by a run that
 *     ended hard (`sweep`). A file that is there while another app holds the home is that app's live browser
 */
export async function takeBrowserHome(home: string, enabled: boolean, sweep: (linkDir: string) => unknown, claim: (home: string) => Promise<HomeClaim> = claimBrowserHome): Promise<HomeClaim> {
  if (!enabled) return { owned: false, release: () => { /* never asked for */ } };
  const held = await claim(home);
  if (held.owned) sweep(join(home, "agent-browsers"));
  return held;
}
