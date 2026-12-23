// Builds the shell twice: `dist/` (what `electron .` runs) and `dist-test/` (the same sources plus the tests).
// The renderer's static files are copied next to the compiled main process, where `app.ts` looks for them.
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// The compiler's own script, run with this Node: the launcher in node_modules/.bin is a .cmd file on Windows, which
// Node does not start without a shell.
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");

for (const [project, outDir, uiDir] of [
  ["tsconfig.json", "dist", join("dist", "ui")],
  ["tsconfig.test.json", "dist-test", join("dist-test", "src", "ui")],
]) {
  rmSync(join(root, outDir), { recursive: true, force: true });
  execFileSync(process.execPath, [tsc, "-p", project], { cwd: root, stdio: "inherit" });
  cpSync(join(root, "src", "ui"), join(root, uiDir), { recursive: true });
}
