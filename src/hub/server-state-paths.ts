/** State names and presence checks for code that may be bundled without native modules. */
import { lstatSync } from "node:fs";
import { join } from "node:path";

export const HUB_SERVER_DATABASE = "hub/hub.sqlite";
export const HUB_SERVER_FLOORS = Object.freeze(["hub/floors/transport"]);
const authorityPaths = [HUB_SERVER_DATABASE, ...HUB_SERVER_FLOORS];

export function isHubServerStatePath(rel: string): boolean {
  return authorityPaths.includes(rel);
}

/** The authority files identify a Hub even when its switch and listeners are off. */
export function hasHubServerState(home: string): boolean {
  return authorityPaths.some(rel => {
    try { lstatSync(join(home, rel)); return true; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // An unreadable path may still contain Hub authority.
      return code !== "ENOENT" && code !== "ENOTDIR";
    }
  });
}
