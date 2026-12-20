/** Build separately from the Windows bundle. No npm install on the target. */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const dir = resolve(process.argv[2] || join(root, ".artifacts", "linux-runtime"));
const result = await build({
  absWorkingDir: root, entryPoints: ["src/linux-runtime-cli.ts"], platform: "node", target: "node22",
  banner: { js: "// agend-runtime linux x64 " + version },
  bundle: true, format: "esm", write: false, metafile: true,
  define: { AGEND_LINUX_VERSION: JSON.stringify(version) },
});
if (Object.keys(result.metafile.inputs).some(key => !/^src\/linux-runtime-(cli|host|service|binding|profile)\.ts$/.test(key)))
  throw Error("Unexpected standalone Linux package dependency");
const bytes = result.outputFiles[0].contents;
const sha256 = createHash("sha256").update(bytes).digest("hex");
const file = "agend-runtime.mjs";
await mkdir(dir, { recursive: true });
await writeFile(join(dir, file), bytes, { flag: "wx" });
await writeFile(join(dir, "bundle-manifest.json"), JSON.stringify({
  platform: "linux", arch: "x64", version, file, bytes: bytes.length, sha256,
}, null, 2) + "\n", { flag: "wx" });
