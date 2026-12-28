/** #6059: reuse Grok's launch-time version check. A cached installation
 * probe must never enable a new input path on an already running CLI. */
import { probeOfflineVersion } from "../offline-version.js";
import { statSync } from "node:fs";
import { stat } from "node:fs/promises";

type FileIdentity = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number };
const identity = (path: string, s: FileIdentity) => [path, s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");
type Proof = { version: string; signature: string };

export class LaunchVersion {
  private generation = 0;
  private prepared: Proof | null = null;
  private launched: Proof | null = null;
  private fresh = false;

  async prepare(backend: string, path: string, probe = probeOfflineVersion): Promise<void> {
    const generation = ++this.generation;
    this.fresh = false;
    this.prepared = this.launched = null;
    try {
      const before = await stat(path);
      if (!before.isFile()) return;
      const version = await probe(backend, path);
      const after = await stat(path);
      if (generation === this.generation && version && /^\d+\.\d+\.\d+$/.test(version)
        && after.isFile() && identity(path, before) === identity(path, after)) {
        this.fresh = true;
        this.prepared = { version, signature: identity(path, after) };
      }
    } catch { /* Unknown version: keep next-turn delivery. */ }
  }

  /** Grok may rebuild a command with skipResume after a failed resume.
   * The same file still supports --session-id, but handoff needs a fresh launch. */
  commandVersion(path: string): string | null {
    try {
      if (this.prepared && identity(path, statSync(path)) === this.prepared.signature) return this.prepared.version;
    } catch { /* replaced or gone */ }
    this.prepared = null;
    return null;
  }

  /** A command built without fresh preparation cannot inherit a previous launch. */
  launch(path: string): string | null {
    ++this.generation;
    this.launched = this.fresh ? this.prepared : null;
    this.fresh = false;
    return this.current(path);
  }

  current(path: string): string | null {
    if (!this.launched) return null;
    try { if (identity(path, statSync(path)) === this.launched.signature) return this.launched.version; } catch { /* replaced or gone */ }
    this.launched = null;
    return null;
  }
}
