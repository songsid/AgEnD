/** Single Fleet writer. Windows v1 rejects an entire runtime-machines.json
 * containing even one non-win32 record. Never merge the two files. */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "./atomic-write.js";
import { LINUX_RUNTIME, linuxMachineId, type LinuxMachine } from "./linux-runtime.js";

const MAX_BYTES = 256 * 1024;
const invalid = () => new Error("Invalid Linux runtime machine store");
function validate(input: unknown): LinuxMachine[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  const { version, machines } = input as Record<string, unknown>;
  if (version !== 1 || Object.keys(input).length !== 2 || !Array.isArray(machines) || machines.length > 256) throw invalid();
  const seen = new Set<string>();
  return machines.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== 6) throw invalid();
    const { id, platform, name, environment, generation, status } = row;
    if (!linuxMachineId(id) || seen.has(id) || platform !== LINUX_RUNTIME
      || typeof name !== "string" || !name.trim() || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)
      || (environment !== "native" && environment !== "wsl2")
      || !Number.isSafeInteger(generation) || generation < 0
      || (status !== "pending" && status !== "approved" && status !== "revoked")) throw invalid();
    seen.add(id);
    return { id, platform, name, environment, generation, status };
  });
}

export class LinuxMachineStore {
  private readonly path: string;
  constructor(home: string) { this.path = join(home, "runtime-linux-machines.json"); }

  private exists(): boolean {
    try {
      const st = lstatSync(this.path);
      if (!st.isFile() || st.nlink !== 1 || st.size > MAX_BYTES) throw invalid();
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw err;
    }
  }

  read(): LinuxMachine[] {
    if (!this.exists()) return [];
    const text = readFileSync(this.path, "utf8");
    try { return validate(JSON.parse(text)); }
    catch { throw invalid(); }
  }

  write(machines: readonly LinuxMachine[]): void {
    const version = 1;
    const data = JSON.stringify({ version, machines: validate({ version, machines }) });
    if (Buffer.byteLength(data) > MAX_BYTES) throw invalid();
    this.exists();
    atomicWriteFileSync(this.path, data, { mode: 0o600 });
  }
}
