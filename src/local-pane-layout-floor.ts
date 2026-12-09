import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";

export const LOCAL_PANE_LAYOUT_FLOOR = ".local-pane-layout-v2";

/** Irreversible for automatic restore, including when Windows publication is unconfirmed. */
export function raiseLocalPaneLayoutFloor(home: string, state: "private" | "restart-required" | "pending" = "pending"): void {
  atomicWriteFileSync(join(home, LOCAL_PANE_LAYOUT_FLOOR), state + "\n", { mode: 0o600 });
}

export function localPaneLayoutFloorState(home: string): "private" | "restart-required" | "pending" | null {
  const file = join(home, LOCAL_PANE_LAYOUT_FLOOR);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 64) return null;
    const state = readFileSync(file, "utf8").trim();
    return state === "private" || state === "restart-required" || state === "pending" ? state : null;
  } catch { return null; }
}

export function hasLocalPaneLayoutFloor(home: string): boolean {
  try { lstatSync(join(home, LOCAL_PANE_LAYOUT_FLOOR)); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

export function retainedPackageReadsLocalPaneLayout(preimage: string): boolean {
  const file = join(preimage, "agend", "package.json");
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 65_536) return false;
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    return manifest?.agendLocalPaneLayout === 2;
  } catch { return false; }
}
