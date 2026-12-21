/** Build separately from the Windows bundle. No npm install on the target. */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const paired = process.argv[2] === "--paired-linux";
const dir = resolve(process.argv[paired ? 3 : 2] || join(root, ".artifacts", paired ? "linux-paired" : "linux-runtime"));
const result = await build({
  absWorkingDir: root, entryPoints: [paired ? "src/linux-runtime-target.ts" : "src/linux-runtime-cli.ts"], platform: "node", target: "node22",
  banner: { js: "// agend-runtime linux x64 " + version +
    (paired ? '\nimport { createRequire } from "node:module"; const require = createRequire(import.meta.url);' : "") },
  plugins: paired ? [{ name: "local-enrollment", setup(builder) {
    builder.onResolve({ filter: /^\.\/linux-runtime-binding\.js$/ }, () => ({ path: join(root, "src/linux-runtime-opt-in.ts") }));
  } }] : [],
  bundle: true, format: "esm", write: false, metafile: true,
  define: { AGEND_LINUX_VERSION: JSON.stringify(version), ...(paired ? {
    "process.env.WS_NO_BUFFER_UTIL": "true", "process.env.WS_NO_UTF_8_VALIDATE": "true",
  } : {}) },
});
const base = /^src\/linux-runtime-(cli|host|service|binding|profile)\.ts$/;
const target = /^src\/linux-runtime-(target|opt-in|enrollment|connection|worker|identity|inventory|launcher|turns|readiness|exec|transcript)\.ts$/;
const shared = /^src\/(runtime-protocol|child-process|sync-work-attribution|atomic-write|windows-cli-providers|claude-auth-status|cli-capability|cli-registry|cli-spec-[a-z0-9-]+)\.ts$/;
const sockets = /^(?:.*\/)?node_modules\/ws\/(?:wrapper\.mjs|lib\/[a-z-]+\.js)$/;
if (Object.keys(result.metafile.inputs).some(key => !base.test(key) &&
    !(paired && (target.test(key) || shared.test(key) || sockets.test(key)))))
  throw Error("Unexpected standalone Linux package dependency");
const bytes = result.outputFiles[0].contents;
const sha256 = createHash("sha256").update(bytes).digest("hex");
const file = "agend-runtime.mjs";
await mkdir(dir, { recursive: true });
await writeFile(join(dir, file), bytes, { flag: "wx" });
await writeFile(join(dir, "bundle-manifest.json"), JSON.stringify({
  platform: "linux", arch: "x64", version, file, bytes: bytes.length, sha256,
}, null, 2) + "\n", { flag: "wx" });
