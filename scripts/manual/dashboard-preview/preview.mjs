// Run from the trusted tools checkout. Only tracked UI blobs are inputs.
// No checkout of the candidate, package resolution, lifecycle scripts or server imports.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 5_000_000 }).trimEnd();
const trusted = name => readFileSync(new URL(name, import.meta.url), "utf8");

export function pin(ref) {
  if (!/^[a-zA-Z0-9][\w./-]{0,199}$/.test(ref) || ref.includes("..")) throw Error("Expected branch or PR number");
  // A PR must still have a branch in this repository at the exact PR head.
  const pr = /^\d+$/.test(ref);
  const branch = pr ? "refs/pull/" + ref + "/head" : "refs/heads/" + ref;
  const remote = "https://github.com/songsid/AgEnD.git";
  const rows = git("ls-remote", remote, branch, ...(pr ? ["refs/heads/*"] : [])).split("\n").map(row => row.split("\t"));
  const sha = rows.find(([, name]) => name === branch)?.[0];
  if (!sha || !rows.some(([oid, name]) => oid === sha && name.startsWith("refs/heads/"))) throw Error("No matching internal branch");
  git("fetch", "--no-tags", "--no-write-fetch-head", remote, sha);
  return sha;
}

export async function pack(commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error("Full commit required");
  const blob = file => git("cat-file", "blob", commit + ":src/ui/shared/" + file);
  const result = await build({
    stdin: { contents: trusted("frame.js"), sourcefile: "preview.js" },
    bundle: true, write: false, format: "iife", target: "es2022", minify: true,
    define: { "import.meta.url": "undefined" }, // No versioned asset requests from the inert bundle.
    plugins: [{
      name: "pinned-ui",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args => {
          const path = posix.join(posix.dirname(args.importer), args.path);
          if (!args.path.startsWith(".") || !/^[\w.-]+\.js$/.test(path)) throw Error("Unsupported UI import " + args.path);
          return { path, namespace: "ui" };
        });
        builder.onLoad({ filter: /.*/, namespace: "ui" }, ({ path }) => ({
          contents: path === "app-prefs.js" ? trusted("preferences.js") : blob(path),
          loader: "js",
        }));
      },
    }],
  });
  // The opaque frame has no asset access. Keep local emoji faces and use the system text stack.
  const css = ["tokens.css", "app.css"].map(blob).join("\n").replace(/@font-face\s*\{[^}]*url\([^}]*\}/gi, "");
  const bytes = Buffer.from(JSON.stringify({ css, js: result.outputFiles[0].text }));
  if (bytes.length > 4_194_304) throw Error("Preview exceeds 4 MiB");
  return bytes;
}

export function serve(bytes, port, generation) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const server = createServer((req, res) => {
    const address = server.address();
    if (!address || typeof address === "string" || req.headers.host !== "127.0.0.1:" + address.port ||
        req.headers["x-preview-generation"] !== generation || req.method !== "GET" ||
        !["/bundle", "/alive"].includes(req.url)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    res.end(req.url === "/bundle" ? bytes : digest);
  });
  return { server, digest, listen: () => server.listen(port, "127.0.0.1") };
}

async function main([action, ref, rawPort = "48632"]) {
  const file = join(process.env.AGEND_HOME || join(homedir(), ".agend"), "dashboard-preview.json");
  if (action === "stop") {
    try { unlinkSync(file); } catch (err) { if (err.code !== "ENOENT") throw err; }
    return;
  }
  const port = Number(rawPort);
  if (action !== "start" || !ref || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Use start <reviewed internal branch or PR number> [port], or stop");
  const commit = pin(ref);
  const generation = randomBytes(32).toString("hex");
  const { server, digest, listen } = serve(await pack(commit), port, generation);
  const record = JSON.stringify({ port, generation, digest, commit, ref });
  const owns = () => { try { return readFileSync(file, "utf8") === record; } catch { return false; } };
  server.once("listening", () => {
    try { writeFileSync(file, record, { mode: 0o600, flag: "wx" }); }
    catch (err) { server.close(); throw err; }
    const poll = setInterval(() => { if (!owns()) { clearInterval(poll); server.close(); server.closeAllConnections(); } }, 500);
    const stop = () => { if (owns()) unlinkSync(file); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    console.log("Preview", commit, "on loopback port", port, "— open /preview on your signed-in dashboard. Ctrl+C to stop.");
  });
  listen();
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main(process.argv.slice(2));
