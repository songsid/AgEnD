/**
 * One desktop app at a time holds an AgEnD home's agent browsers (S-467).
 *
 * Each agent's config file is written into AgEnD's own home, under `agent-browsers`. The app's single-instance lock
 * is kept in the app's own data folder, so two apps with different data folders can be pointed at one AgEnD home.
 * Without this the second one would, when it starts, remove the files of the first one's live browsers as
 * "leftovers", and a second On would replace a file the first app still stands behind.
 *
 * The holder is whoever listens on a name made from the home's real place: a named pipe on Windows, a socket that is
 * no file on Linux. The system gives the name to one process and takes it back when that process ends, however it
 * ends: nothing is left to go stale, and no process id is trusted. Nothing is said over it. A program that takes the
 * name first can only make the app offer no browser.
 *
 * Whenever it is not clear that this app alone holds the home, the answer is "not held". There is no second lock on
 * top of this one, and nothing is ever cleared away that somebody else may hold:
 *   - the home's real place cannot be found out (no right to look, a loop of links): not held. Taking the home under
 *     its spelling instead would give two apps two names for one home
 *   - any other system (macOS): not held, so no agent browser is offered there yet. Such a system has only names
 *     that are files, and a file stays behind when its app ends hard; two apps that both "cleared a leftover" would
 *     both hold the home. It needs a way of its own, and the app is untested there anyway
 *
 * An app that does not hold the home sweeps nothing there, writes nothing there, and offers no On; it says why.
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:net";
import { join, resolve } from "node:path";
import { realThroughAncestors } from "../agent-browser-link.js";

/** Why a home is not held: another program holds it; it could not be made sure that none does; or this system has no way to hold one yet. */
export type NotHeld = "held" | "unknown" | "unsupported";

export interface HomeClaim {
  /** Whether this app holds the home's agent browsers. */
  owned: boolean;
  /**
   * When it does not: "held" (another program holds the home's name), "unknown" (it could not be made sure that
   * nobody does: the home's place is not known, or the name could not be asked for), or "unsupported" (this system
   * has no way to hold a home yet). Absent when it holds the home, or never asked for it.
   */
  why?: NotHeld;
  /** Gives the home back. Safe to call more than once, and when it was never held. */
  release(): void;
}

const notHeld = (why?: NotHeld): HomeClaim => ({ owned: false, ...(why === undefined ? {} : { why }), release: () => { /* nothing is held */ } });

/** Whether this system gives a name to one process and takes it back when that process ends. */
export const canHoldHome = (platform: NodeJS.Platform = process.platform): boolean => platform === "win32" || platform === "linux";

/**
 * The name one home is held under, or null when there is none: the home's real place cannot be found out, or this
 * system cannot hold a home. Made from where the home really is, so that two spellings of one folder (a link,
 * another case on Windows) are one name. A part of the path that does not exist yet is taken as written
 * (`realThroughAncestors`); any other failure gives no name.
 */
export function homeOwnerAddress(home: string, platform: NodeJS.Platform = process.platform, real?: (path: string) => string): string | null {
  if (!canHoldHome(platform)) return null;
  const place = realThroughAncestors(resolve(home), real);
  if (place === null) return null;
  const key = createHash("sha256").update(platform === "win32" ? place.toLowerCase() : place).digest("hex").slice(0, 32);
  return platform === "win32" ? `\\\\.\\pipe\\agend-agent-browsers-${key}` : `\0agend-agent-browsers-${key}`;
}

function listen(address: string): Promise<Server | NodeJS.ErrnoException> {
  return new Promise(done => {
    const server = createServer(socket => { socket.destroy(); });      // nothing is said over it
    server.once("error", (error: NodeJS.ErrnoException) => done(error));
    server.listen(address, () => { server.removeAllListeners("error"); server.on("error", () => { /* the name is held or it is not */ }); server.unref(); done(server); });
  });
}

/**
 * Tries to hold a home's agent browsers. Never throws, and never removes anything: whatever goes wrong or is not
 * clear, the answer is "not held", and the app then leaves the home's browser files alone.
 */
export async function claimBrowserHome(home: string, platform: NodeJS.Platform = process.platform, real?: (path: string) => string): Promise<HomeClaim> {
  try {
    if (!canHoldHome(platform)) return notHeld("unsupported");
    const address = homeOwnerAddress(home, platform, real);
    if (address === null) return notHeld("unknown");
    const held = await listen(address);
    // "In use" is the system saying that another process has the name. Anything else is not an answer.
    if (held instanceof Error) return notHeld(held.code === "EADDRINUSE" ? "held" : "unknown");
    let released = false;
    return { owned: true, release: () => { if (released) return; released = true; held.close(); } };
  } catch {
    return notHeld("unknown");
  }
}

/**
 * What an app does about a home's agent browsers when it starts, in this order and no other:
 *   - its browsers are switched off in its settings: it never asks for the home, so it takes nothing from an app
 *     that uses them, and it sweeps nothing
 *   - otherwise it asks for the home, and only when it holds it does it remove the files left there by a run that
 *     ended hard (`sweep`). A file that is there while another app holds the home is that app's live browser
 * Nothing else is swept at the start: no folder is cleared that this app has not been given.
 */
export async function takeBrowserHome(home: string, enabled: boolean, sweep: (linkDir: string) => unknown, claim: (home: string) => Promise<HomeClaim> = claimBrowserHome): Promise<HomeClaim> {
  if (!enabled) return notHeld();
  const held = await claim(home);
  if (held.owned) sweep(join(home, "agent-browsers"));
  return held;
}
