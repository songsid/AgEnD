/** #6059: reuse Grok's launch-time version check. A cached installation
 * probe must never enable a new input path on an already running CLI. */
import { statSync } from "node:fs";
import { stat } from "node:fs/promises";

type FileIdentity = { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number };
const identity = (path: string, s: FileIdentity) => [path, s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");
type Proof = { version: string; signature: string };

export class LaunchVersion {
  private generation = 0;
  private prepared: Proof | null = null;
  private launched: Proof | null = null;

  async prepare(backend: string, path: string): Promise<void> {
    const generation = ++this.generation;
    this.prepared = this.launched = null;
    try {
      const before = await stat(path);
      if (!before.isFile()) return;
      // Availability imports Kiro, whose login detectors import Antigravity.
      // Load the probe only during launch, after the backend modules have initialized.
      const { probeBackendVersion } = await import("../backend-availability.js");
      const version = await probeBackendVersion(backend, path);
      const after = await stat(path);
      if (generation === this.generation && version && /^\d+\.\d+\.\d+$/.test(version)
        && after.isFile() && identity(path, before) === identity(path, after)) {
        this.prepared = { version, signature: identity(path, after) };
      }
    } catch { /* Unknown version: keep next-turn delivery. */ }
  }

  /** A command built without fresh preparation cannot inherit a previous launch. */
  launch(path: string): string | null {
    ++this.generation;
    this.launched = this.prepared;
    this.prepared = null;
    return this.current(path);
  }

  current(path: string): string | null {
    if (!this.launched) return null;
    try { if (identity(path, statSync(path)) === this.launched.signature) return this.launched.version; } catch { /* replaced or gone */ }
    this.launched = null;
    return null;
  }
}
