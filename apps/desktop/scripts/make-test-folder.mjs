// Assembles ONE folder that holds everything the desktop app and AgEnD write on a Windows test PC (S-447): AgEnD's
// home, the app's data and profiles, temp, the npm install of Claude Code, and Claude Code's own sign-in. It writes
// three scripts for a person to double-click: start-app.cmd, sign-in-claude.cmd, sign-out.cmd.
//
//   node apps/desktop/scripts/make-test-folder.mjs <folder> [--claude 2.1.355] [--no-claude] [--port 19480]
//        [--agent-browser on]
//
// The agents' browsers are switched off in the folder's settings unless `--agent-browser on` is given: the panel
// then offers nothing and the app refuses the call. The folder records the commit it was made from (commit.txt),
// and it is made only from a checkout without uncommitted changes: what is in it is exactly that commit.
//
// Run from the repository's root, after both builds, with the Node that AgEnD should run on. Nothing outside
// <folder> is written: no installer, no registry, no system setting. The scripts' PATH holds this folder and Windows
// only, so AgEnD finds no other AI tool on the PC. To remove everything: delete the folder.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { recordOf, uncleanInputs } from "./test-folder-tools/build-record.mjs";
import { RESTORED, keptAs, unclassified } from "./test-folder-tools/sign-in-browser.mjs";

const args = process.argv.slice(2);
const folder = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
const option = (name, fallback) => { const at = args.indexOf(name); return at >= 0 && args[at + 1] ? args[at + 1] : fallback; };
// The folder's path is written into .cmd files. A percent sign there would be read as a variable, and a quotation
// mark would end the text it stands in: such a path is refused here, before anything is made.
if (folder !== null && /[%"]/.test(folder)) { console.error('the folder\'s path must not hold a percent sign or a quotation mark: the scripts in it could not be written safely'); process.exit(2); }
// The folder holds secrets (the web token, the dashboard's session, a browser's door, Claude Code's sign-in), and on
// Windows a file's mode protects nothing: what protects them is where the folder is. Inside the person's own profile
// only that person, the system and administrators can read. A folder elsewhere (D:\\, or directly under C:\\) is
// usually readable by every user of the PC, so it is refused. The GitHub job's own scratch folder is the one
// exception, and only there: that machine has one user and is thrown away.
if (folder !== null) {
  const profile = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const fold = text => (process.platform === "win32" ? text.toLowerCase() : text);
  const inside = profile !== "" && fold(folder).startsWith(fold(resolve(profile)) + (process.platform === "win32" ? "\\" : "/"));
  if (!inside && process.env.GITHUB_ACTIONS !== "true") { console.error("the folder must be inside your own profile folder: elsewhere, other people on this PC could read the secrets in it"); process.exit(2); }
}
if (folder === null) { console.error("usage: make-test-folder.mjs <folder> [--claude <version>] [--no-claude] [--port <port>]"); process.exit(2); }
const claudeVersion = args.includes("--no-claude") ? null : option("--claude", "2.1.355");
const port = Number(option("--port", "19480"));
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 19280) { console.error("the port must be a free one above 1023, and not AgEnD's own 19280"); process.exit(2); }

const repo = resolve("."), desktop = join(repo, "apps", "desktop"), cli = join(repo, "dist", "cli.js");
const agentBrowserOn = option("--agent-browser", "off") === "on";
// Exactly one commit: the checkout's own, with nothing changed on top of it. Build output is not tracked and does not count.
const git = (...gitArgs) => spawnSync("git", gitArgs, { cwd: repo, encoding: "utf8", timeout: 30_000 });
const head = git("rev-parse", "HEAD"), changed = git("status", "--porcelain", "--untracked-files=no");
const commit = String(head.stdout ?? "").trim();
if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(commit)) { console.error("this is not a git checkout whose commit can be read: the folder would not know what it was made from"); process.exit(1); }
if (changed.status !== 0 || String(changed.stdout ?? "").trim() !== "") { console.error("the checkout has uncommitted changes: the folder is made from a commit and nothing else"); process.exit(1); }
// And no file beside the commit's own that the build would take: an untracked file anywhere, or an ignored one in a
// source folder, is compiled or copied like any other, and commit.txt would not say so.
const strays = uncleanInputs(repo);
if (strays === null) { console.error("git could not list the files it does not know: the folder would not know what it was made from"); process.exit(1); }
if (strays.length > 0) { console.error(`the checkout holds ${strays.length} file(s) that are not part of the commit and would go into the build (the first: ${strays[0]}): remove them, or use a fresh clone`); process.exit(1); }
const electron = join(desktop, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
// ── The build is made here, from this commit, so that commit.txt says what the folder runs ──
// Build output left from another commit would otherwise be packed under this commit's name. So both outputs are
// deleted and built again, with this Node and the compilers of the two installs (no .cmd file is started).
// AgEnD's build is two npm scripts: `build`, and `postbuild`, which npm runs after it. Both are done here step by
// step, in Node, because the test PC has no shell that could run them as written. Each is compared with the text
// this script was written for: a change in either stops it, so that a new step cannot be left out unnoticed.
const KNOWN_BUILD = "tsc && node scripts/build-recover.mjs";
const KNOWN_POSTBUILD = "node scripts/write-build-provenance.mjs && node scripts/build-runtime-assets.mjs && node scripts/generate-tips-html.mjs && cp -r src/plugin dist/ && cp -r src/workflow-templates dist/ && cp src/agent-cli-instructions.md dist/ && cp -r src/ui dist/ && cp -r src/general-knowledge dist/ && chmod +x dist/cli.js && cd dist/plugin/agend && ln -sf ../../channel/mcp-server.js server.js";
const rootScripts = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).scripts ?? {};
if (rootScripts.build !== KNOWN_BUILD || rootScripts.postbuild !== KNOWN_POSTBUILD || rootScripts.prebuild !== undefined) {
  console.error("AgEnD's build scripts (prebuild, build, postbuild) are not the ones this script knows how to run without a shell; nothing was built");
  process.exit(1);
}
const step = (what, cwd, file, ...stepArgs) => {
  const began = Date.now();
  const ran = spawnSync(process.execPath, [file, ...stepArgs], { cwd, stdio: "inherit", timeout: 1_800_000 });
  if (ran.status !== 0) { console.error(`${what} failed; the folder was not made`); process.exit(1); }
  console.log(`${what}: ${Math.round((Date.now() - began) / 1000)} s`);
};
for (const out of [join(repo, "dist"), join(desktop, "dist"), join(desktop, "dist-test")]) rmSync(out, { recursive: true, force: true });
for (const [what, path] of [["AgEnD's compiler (run npm ci in the repository first)", join(repo, "node_modules", "@typescript", "native", "bin", "tsc")], ["the app's compiler (run npm ci in apps/desktop first)", join(desktop, "node_modules", "typescript", "bin", "tsc")]]) {
  if (!existsSync(path)) { console.error(`${what} is not there: ${path}`); process.exit(1); }
}
step("AgEnD compiled", repo, join(repo, "node_modules", "@typescript", "native", "bin", "tsc"));
step("AgEnD's recovery bundle built", repo, join(repo, "scripts", "build-recover.mjs"));
// postbuild, in its own order.
step("AgEnD's build record written", repo, join(repo, "scripts", "write-build-provenance.mjs"));
step("AgEnD's runtime files built", repo, join(repo, "scripts", "build-runtime-assets.mjs"));
step("AgEnD's tips page built", repo, join(repo, "scripts", "generate-tips-html.mjs"));
const rootDist = join(repo, "dist");
// `cp -r src/<name> dist/`: into dist/<name>, over what the compiler already put there.
for (const name of ["plugin", "workflow-templates", "ui", "general-knowledge"]) cpSync(join(repo, "src", name), join(rootDist, name), { recursive: true });
copyFileSync(join(repo, "src", "agent-cli-instructions.md"), join(rootDist, "agent-cli-instructions.md"));
if (process.platform !== "win32") chmodSync(join(rootDist, "cli.js"), statSync(join(rootDist, "cli.js")).mode | 0o111);
// `ln -sf ../../channel/mcp-server.js server.js`. On Windows a link needs a right that a person's account may not
// have, and a copy of the server would look for the files it imports beside itself, in the plugin's folder, where
// they are not. So a file of one line is written there that loads the server from its own place: started as the
// plugin's entry, it does what the link does.
const pluginServer = join(rootDist, "plugin", "agend", "server.js");
rmSync(pluginServer, { force: true });
if (process.platform === "win32") writeFileSync(pluginServer, '#!/usr/bin/env node\nimport "../../channel/mcp-server.js";\n');
else symlinkSync("../../channel/mcp-server.js", pluginServer);
console.log("AgEnD's copied files and its plugin's entry: done");
step("the app built", desktop, join(desktop, "scripts", "build.mjs"));
for (const [what, path] of [["AgEnD's built entry", cli], ["the app's build", join(desktop, "dist", "main.cjs")], ["Electron", electron]]) {
  // Electron's program is not fetched by `npm ci` (electron@45 has no install script): run
  // `node node_modules/electron/install.js` in apps/desktop first. It checks the download against the checksums
  // that come inside the npm package.
  if (!existsSync(path)) { console.error(`${what} is not there: ${path}. Build first; for Electron: node node_modules/electron/install.js in apps/desktop.`); process.exit(1); }
}

const data = join(folder, "data");
const dirs = { app: join(data, "app"), home: join(data, "agend-home"), appData: join(data, "appdata"), localAppData: join(data, "localappdata"), temp: join(data, "temp"), claude: join(data, "claude"), node: join(folder, "node"), tools: join(folder, "tools") };
const npmPrefix = join(dirs.appData, "npm");     // where AgEnD looks for a person's npm installs on Windows

// ── What AgEnD and the app are given: this folder and Windows, and nothing else of the PC ──
const sys = process.env.SystemRoot ?? "C:\\Windows";
const pathFolders = [dirs.node, npmPrefix, join(sys, "System32"), sys, join(sys, "System32", "WindowsPowerShell", "v1.0")];
const env = {
  PATH: pathFolders.join(process.platform === "win32" ? ";" : ":"),
  SystemRoot: sys, SystemDrive: process.env.SystemDrive ?? "C:", windir: sys, ComSpec: process.env.ComSpec ?? join(sys, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
  USERPROFILE: process.env.USERPROFILE ?? "", USERNAME: process.env.USERNAME ?? "",
  // Where Windows keeps installed programs: the app looks there for Chrome, for the agents' browsers.
  ...Object.fromEntries(["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"].filter(name => process.env[name]).map(name => [name, process.env[name]])),
  APPDATA: dirs.appData, LOCALAPPDATA: dirs.localAppData, TEMP: dirs.temp, TMP: dirs.temp,
  AGEND_HOME: dirs.home, CLAUDE_CONFIG_DIR: dirs.claude, DISABLE_AUTOUPDATER: "1",
};
// Every name env.cmd will set must be one the browser's start knows what to do with (sign-in-browser.mjs): put back,
// taken out, or left. This is asked here, before the first folder or file of the test folder is made, so that a
// refusal leaves nothing half made. (The two builds above are the checkout's, not the folder's.)
const unsorted = unclassified([...Object.keys(env), "AGEND_DESKTOP_CONFIG"]);
if (unsorted.length > 0) { console.error(`env.cmd would set ${unsorted.join(", ")}, which sign-in-browser.mjs does not know: say there whether a browser gets it back, loses it or keeps it. Nothing of the folder was made.`); process.exit(1); }

for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
mkdirSync(npmPrefix, { recursive: true });

// Node, copied in, so that the scripts need nothing from the PC.
const nodeExe = join(dirs.node, process.platform === "win32" ? "node.exe" : "node");
if (!existsSync(nodeExe)) copyFileSync(process.execPath, nodeExe);

// ── Claude Code, pinned by content, inside this folder ──
// A person signs in to this program with a real account, so what is installed is pinned by hash, not only by
// version. The two archives are downloaded, their SHA-512 is compared with the values below BEFORE anything of them
// is unpacked or started, and the program is unpacked from those bytes by this script. npm is not used: nothing is
// resolved, no other package comes along, and no install script exists to run. A mismatch stops everything.
// The values are the registry's own for these two versions, looked up on 2026-12-23 (`npm view <name>@<version> dist.integrity`).
const PINNED = {
  "2.1.355": [
    { name: "@anthropic-ai/claude-code", file: "claude-code-2.1.355.tgz", sha512: "pVYyxY3/t1TRy3PUW27VN7BQQTxDF6xJpaApE7m8TeQk7RIkiV5nhphw34wNvCNYVG++xEDzLnfuy0E6x47pIA==" },
    { name: "@anthropic-ai/claude-code-win32-x64", file: "claude-code-win32-x64-2.1.355.tgz", sha512: "at4E9QCpyNIKHVGQaMSfF/vRqMBvYmGGJvbS3QCBhNERi7WD8ACch9WwEgA2im2AQBnBM/UJ+8gC/aQT1yETkA==" },
  ],
};

/** The files of a gzipped tar archive, as [path inside the archive, bytes]. Only plain files; long names are followed. */
function filesOfArchive(tgz) {
  const tar = gunzipSync(tgz), found = [];
  let at = 0, longName = null;
  const text = (from, length) => { const part = tar.subarray(from, from + length); const end = part.indexOf(0); return part.subarray(0, end < 0 ? length : end).toString("utf8"); };
  while (at + 512 <= tar.length) {
    const name = text(at, 100);
    if (name === "" && tar.subarray(at, at + 512).every(byte => byte === 0)) break;
    const size = parseInt(text(at + 124, 12).trim() || "0", 8), type = String.fromCharCode(tar[at + 156] || 48), prefix = text(at + 345, 155);
    const body = tar.subarray(at + 512, at + 512 + size);
    if (type === "L") longName = body.toString("utf8").replace(/\0+$/, "");
    else if (type === "x") { const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8")); if (path) longName = path[1]; }
    else {
      const path = longName ?? (prefix ? `${prefix}/${name}` : name);
      longName = null;
      if (type === "0" || type === "\0") found.push([path, body]);
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}

let claudeExe = null;
if (claudeVersion !== null) {
  const pinned = PINNED[claudeVersion];
  if (!pinned) { console.error(`Claude Code ${claudeVersion} is not a version this script has hashes for`); process.exit(1); }
  const downloads = join(folder, "downloads");
  mkdirSync(downloads, { recursive: true });
  for (const pkg of pinned) {
    const kept = join(downloads, pkg.file);
    let bytes;
    if (existsSync(kept)) bytes = readFileSync(kept);
    else {
      const answer = await fetch(`https://registry.npmjs.org/${pkg.name}/-/${pkg.file}`, { redirect: "error", signal: AbortSignal.timeout(600_000) });
      if (!answer.ok) { console.error(`${pkg.file} could not be downloaded (HTTP ${answer.status})`); process.exit(1); }
      bytes = Buffer.from(await answer.arrayBuffer());
    }
    // Before anything else is done with these bytes.
    const sha512 = createHash("sha512").update(bytes).digest("base64");
    if (sha512 !== pkg.sha512) { console.error(`${pkg.file} is not the file this script expects (its SHA-512 differs). Nothing was installed.`); rmSync(kept, { force: true }); process.exit(1); }
    writeFileSync(kept, bytes);
    const target = join(npmPrefix, "node_modules", ...pkg.name.split("/"));
    rmSync(target, { recursive: true, force: true });
    for (const [path, body] of filesOfArchive(bytes)) {
      const inside = path.replace(/^package\//, "");
      // Nothing outside the package's own folder is written, whatever a path in the archive says.
      if (inside === "" || inside.split(/[\\/]/).includes("..") || /^([A-Za-z]:|[\\/])/.test(inside)) { console.error(`${pkg.file} holds a path this script does not unpack`); process.exit(1); }
      mkdirSync(dirname(join(target, inside)), { recursive: true });
      writeFileSync(join(target, inside), body);
    }
    console.log(`verified and unpacked ${pkg.file}`);
  }
  // The shim npm would write, which is how AgEnD recognises an npm install of Claude Code (src/windows-cli-worker.ts).
  writeFileSync(join(npmPrefix, "claude.cmd"), ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0",
    '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*', ""].join("\r\n"));
  // The real program is in the platform's own package.
  const exe = join(npmPrefix, "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe");
  claudeExe = existsSync(exe) && statSync(exe).size > 10 * 1024 * 1024 ? exe : null;
  if (claudeExe === null) { console.error("Claude Code was unpacked, but its platform package holds no program of the expected size"); process.exit(1); }
}

if (!existsSync(join(dirs.home, "fleet.yaml"))) writeFileSync(join(dirs.home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`);
const configPath = join(folder, "desktop.json");
// The app's own data is named outright: Electron does not follow a changed APPDATA on Windows (the second Windows
// run found its data in the runner's real profile).
writeFileSync(configPath, `${JSON.stringify({ dataDir: dirs.app, runtime: { kind: "local", agendHome: dirs.home, agendCommand: "agend", node: nodeExe, entry: cli, env }, agentBrowser: { enabled: agentBrowserOn } }, null, 2)}\n`);
writeFileSync(join(folder, "commit.txt"), `${commit}\n`);
// The built files stay in the checkout, and the folder only names them. So what was built for this folder is written
// down here, and start-app.cmd compares it before it starts anything: a checkout that was built again since, at this
// commit or another, is not what commit.txt says, and the app is not started from it.
const buildRecord = join(folder, "build-record.json");
writeFileSync(buildRecord, `${JSON.stringify(recordOf(commit, [join(repo, "dist"), join(desktop, "dist")]), null, 2)}\n`);

// What a person sees in the sign-in and sign-out windows, and the checks behind them: one program, copied in.
copyFileSync(join(desktop, "scripts", "test-folder-tools", "claude-session.mjs"), join(dirs.tools, "claude-session.mjs"));
for (const tool of ["build-record.mjs", "verify-build.mjs"]) copyFileSync(join(desktop, "scripts", "test-folder-tools", tool), join(dirs.tools, tool));
// S-481: the program the sign-in names in BROWSER, so that the person's browser starts with the person's own folders
// and not this folder's. Two fixed lines: Node by its full path from where this file is, and whatever it was given,
// handed on untouched. Nothing in it is expanded late, and Node is never looked for on PATH.
for (const tool of ["sign-in-browser.mjs", "open-sign-in.mjs"]) copyFileSync(join(desktop, "scripts", "test-folder-tools", tool), join(dirs.tools, tool));
const browserOpener = join(dirs.tools, "open-sign-in.cmd");
writeFileSync(browserOpener, ["@echo off", `"%~dp0..\\node\\node.exe" "%~dp0open-sign-in.mjs" %*`, ""].join("\r\n"));

// ── The three scripts. Each sets the same environment first, from its own place on disk. ──
const q = text => `"${text}"`;
// The person's own four folders are kept under other names BEFORE they are changed, and only once, so that a second
// call in the same window cannot keep this folder's. One line each and no brackets: a path may hold a bracket.
const keepOwn = RESTORED.map(name => `if not defined ${keptAs(name)} set "${keptAs(name)}=%${name}%"`);
const envCmd = ["@echo off", "rem The person's own folders, kept for the browser that a sign-in opens.", ...keepOwn, "rem Everything AgEnD, the app and Claude Code write stays in this folder.", ...Object.entries(env).map(([name, value]) => `set "${name}=${value}"`), `set "AGEND_DESKTOP_CONFIG=${configPath}"`, ""].join("\r\n");
writeFileSync(join(folder, "env.cmd"), envCmd);
writeFileSync(join(folder, "start-app.cmd"), ["@echo off", 'call "%~dp0env.cmd"',
  // Nothing is started unless the built files are still the ones this folder was made with. The window stays open on a refusal, so that it can be read.
  `${q(nodeExe)} ${q(join(dirs.tools, "verify-build.mjs"))} ${q(buildRecord)}`, "if errorlevel 1 (", "  pause", "  exit /b 1", ")",
  `start "" ${q(electron)} ${q(desktop)}`, ""].join("\r\n"));
if (claudeExe !== null) {
  // Each of these sets the folder's environment and hands over to the one program, which prints every sentence
  // itself (Traditional Chinese with English below) and keeps or shows only names of Claude or Anthropic.
  const session = mode => `${q(nodeExe)} ${q(join(dirs.tools, "claude-session.mjs"))} ${mode} ${q(claudeExe)} ${q(data)}`;
  // BROWSER is set here and nowhere else: the opener is for Claude's sign-in, and opens nothing but that. `setlocal`
  // keeps it, and everything env.cmd sets, inside this script: started from a command prompt that is already open,
  // it leaves that prompt's own variables as they were, a BROWSER of the person's included.
  writeFileSync(join(folder, "sign-in-claude.cmd"), ["@echo off", "setlocal DisableDelayedExpansion", 'call "%~dp0env.cmd"', `set "BROWSER=${browserOpener}"`, session("sign-in"), "pause", ""].join("\r\n"));
  writeFileSync(join(folder, "sign-out.cmd"), ["@echo off", 'call "%~dp0env.cmd"', session("sign-out"), "pause", ""].join("\r\n"));
  writeFileSync(join(folder, "claude-status.cmd"), ["@echo off", 'call "%~dp0env.cmd"', session("status"), ""].join("\r\n"));
}
console.log(JSON.stringify({ folder, commit, builtHere: true, port, agentBrowser: agentBrowserOn ? "on" : "off", claude: claudeVersion, claudeProgramFound: claudeExe !== null, scripts: readdirSync(folder).filter(name => name.endsWith(".cmd")) }));
