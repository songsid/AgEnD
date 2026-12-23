// Assembles ONE folder that holds everything the desktop app and AgEnD write on a Windows test PC (S-447): AgEnD's
// home, the app's data and profiles, temp, the npm install of Claude Code, and Claude Code's own sign-in. It writes
// three scripts for a person to double-click: start-app.cmd, sign-in-claude.cmd, sign-out.cmd.
//
//   node apps/desktop/scripts/make-test-folder.mjs <folder> [--claude 2.1.355] [--no-claude] [--port 19480]
//
// Run from the repository's root, after both builds, with the Node that AgEnD should run on. Nothing outside
// <folder> is written: no installer, no registry, no system setting. The scripts' PATH holds this folder and Windows
// only, so AgEnD finds no other AI tool on the PC. To remove everything: delete the folder.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const folder = args[0] && !args[0].startsWith("--") ? resolve(args[0]) : null;
const option = (name, fallback) => { const at = args.indexOf(name); return at >= 0 && args[at + 1] ? args[at + 1] : fallback; };
if (folder === null) { console.error("usage: make-test-folder.mjs <folder> [--claude <version>] [--no-claude] [--port <port>]"); process.exit(2); }
const claudeVersion = args.includes("--no-claude") ? null : option("--claude", "2.1.355");
const port = Number(option("--port", "19480"));
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 19280) { console.error("the port must be a free one above 1023, and not AgEnD's own 19280"); process.exit(2); }

const repo = resolve("."), desktop = join(repo, "apps", "desktop"), cli = join(repo, "dist", "cli.js");
const electron = join(desktop, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
for (const [what, path] of [["AgEnD's built entry", cli], ["the app's build", join(desktop, "dist", "main.cjs")], ["Electron", electron]]) {
  // Electron's program is not fetched by `npm ci` (electron@45 has no install script): run
  // `node node_modules/electron/install.js` in apps/desktop first. It checks the download against the checksums
  // that come inside the npm package.
  if (!existsSync(path)) { console.error(`${what} is not there: ${path}. Build first; for Electron: node node_modules/electron/install.js in apps/desktop.`); process.exit(1); }
}

const data = join(folder, "data");
const dirs = { home: join(data, "agend-home"), appData: join(data, "appdata"), localAppData: join(data, "localappdata"), temp: join(data, "temp"), claude: join(data, "claude"), node: join(folder, "node"), tools: join(folder, "tools") };
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
const npmPrefix = join(dirs.appData, "npm");     // where AgEnD looks for a person's npm installs on Windows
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
if (!existsSync(join(dirs.home, "fleet.yaml"))) writeFileSync(join(dirs.home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`);
const configPath = join(folder, "desktop.json");
writeFileSync(configPath, `${JSON.stringify({ runtime: { kind: "local", agendHome: dirs.home, agendCommand: "agend", node: nodeExe, entry: cli, env } }, null, 2)}\n`);

// A sign-in status that shows one word and never the account: the CLI's own answer holds an e-mail address.
writeFileSync(join(dirs.tools, "claude-status.mjs"), `import { spawnSync } from "node:child_process";
const exe = process.argv[2];
const asked = spawnSync(exe, ["auth", "status"], { encoding: "utf8", timeout: 30000, windowsHide: true });
let signedIn = null;
for (const match of String(asked.stdout ?? "").matchAll(/\\{[^{}]*\\}/g)) {
  try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") { signedIn = answer.loggedIn; break; } } catch { /* not the answer */ }
}
console.log(signedIn === true ? "Signed in." : signedIn === false ? "Not signed in." : "Could not tell whether Claude Code is signed in.");
process.exit(signedIn === true ? 0 : signedIn === false ? 1 : 2);
`);

// ── The three scripts. Each sets the same environment first, from its own place on disk. ──
const q = text => `"${text}"`;
const envCmd = ["@echo off", "rem Everything AgEnD, the app and Claude Code write stays in this folder.", ...Object.entries(env).map(([name, value]) => `set "${name}=${value}"`), `set "AGEND_DESKTOP_CONFIG=${configPath}"`, ""].join("\r\n");
writeFileSync(join(folder, "env.cmd"), envCmd);
writeFileSync(join(folder, "start-app.cmd"), ["@echo off", 'call "%~dp0env.cmd"', `start "" ${q(electron)} ${q(desktop)}`, ""].join("\r\n"));
// Windows' own credential store, names only: which entries exist. Compared before and after a sign-in, it shows
// whether Claude Code keeps anything outside this folder. No secret is in a name; nothing here leaves the screen.
writeFileSync(join(folder, "credential-names.cmd"), ["@echo off", "rem The names of the entries in Windows' credential store, and nothing of their content.", 'cmdkey /list | findstr /I /C:"Target:"', ""].join("\r\n"));
if (claudeExe !== null) {
  const status = `${q(nodeExe)} ${q(join(dirs.tools, "claude-status.mjs"))} ${q(claudeExe)}`;
  const names = file => `call "%~dp0credential-names.cmd" > ${q(join(data, file))} 2>nul`;
  const compare = ["fc " + q(join(data, "credential-names-before.txt")) + " " + q(join(data, "credential-names-after.txt")) + " >nul 2>&1",
    "if errorlevel 1 (echo Windows' credential store has other entries than before the sign-in. Their names:& type " + q(join(data, "credential-names-after.txt")) + ") else (echo Windows' credential store is unchanged: the sign-in is kept in this folder only.)"];
  writeFileSync(join(folder, "sign-in-claude.cmd"), ["@echo off", 'call "%~dp0env.cmd"', names("credential-names-before.txt"), "echo Claude Code will now ask you to sign in. Nothing you type here is kept by this script.",
    `${q(claudeExe)} auth login`, "echo.", status, names("credential-names-after.txt"), ...compare, "pause", ""].join("\r\n"));
  writeFileSync(join(folder, "sign-out.cmd"), ["@echo off", 'call "%~dp0env.cmd"', `${q(claudeExe)} auth logout >nul 2>&1`, status, names("credential-names-after-sign-out.txt"),
    `findstr /I "claude anthropic" ${q(join(data, "credential-names-after-sign-out.txt"))} >nul 2>&1`,
    "if errorlevel 1 (echo Windows' credential store holds no entry of Claude.) else (echo Windows' credential store still holds an entry of Claude. Do not delete the folder yet.)",
    "echo If it says Not signed in, and no entry of Claude is left, this folder can be deleted.", "pause", ""].join("\r\n"));
  writeFileSync(join(folder, "claude-status.cmd"), ["@echo off", 'call "%~dp0env.cmd"', status, ""].join("\r\n"));
}
console.log(JSON.stringify({ folder, port, claude: claudeVersion, claudeProgramFound: claudeExe !== null, scripts: readdirSync(folder).filter(name => name.endsWith(".cmd")) }));
