/** Shared private server layout. Importing this module never opens, creates or migrates state. */
import { closeSync, lstatSync, openSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { HubStateError, type HubStateSet } from "../db.js";
import { ensurePrivateDirectory, readPrivateFile } from "../private-files.js";

export const SERVER_SET: HubStateSet = Object.freeze({
  database: "hub/hub.sqlite",
  floors: Object.freeze(["hub/floors/transport"]),
  keys: Object.freeze(["hub/keys/content.key"]),
});

/** The authority files identify a Hub even when its switch and listeners are off. */
export function isHubServerStatePath(rel: string): boolean {
  return rel === SERVER_SET.database || SERVER_SET.floors.includes(rel);
}

export function hasHubServerState(home: string): boolean {
  return [SERVER_SET.database, ...SERVER_SET.floors].some(rel => {
    try { lstatSync(join(home, rel)); return true; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // An unreadable path may still contain Hub authority.
      return code !== "ENOENT" && code !== "ENOTDIR";
    }
  });
}

/** Create a private file with random bytes, exclusively (never overwrite). */
export function createKeyFile(home: string, rel: string): void {
  ensurePrivateDirectory(home, rel.slice(0, rel.lastIndexOf("/")));
  const fd = openSync(`${home}/${rel}`, "wx", 0o600);
  try { writeSync(fd, randomBytes(32).toString("base64")); } finally { closeSync(fd); }
}

export function readKeyFile(home: string, rel: string): Buffer {
  const key = Buffer.from(readPrivateFile(home, rel, 256).trim(), "base64");
  if (key.length !== 32) throw new HubStateError("hub-storage", `${rel} is not a 32-byte key`);
  return key;
}
