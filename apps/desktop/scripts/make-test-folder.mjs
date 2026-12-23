// Assembles ONE folder that holds everything the desktop app and AgEnD write on a Windows test PC (S-447): AgEnD's
// home, the app's data and profiles, temp, the npm install of Claude Code, and Claude Code's own sign-in. It writes
// three scripts for a person to double-click: start-app.cmd, sign-in-claude.cmd, sign-out.cmd.
//
//   node apps/desktop/scripts/make-test-folder.mjs <folder> [--claude 2.1.355] [--no-claude] [--port 19480]
//
// Run from the repository's root, after both builds, with the Node that AgEnD should run on. Nothing outside
// <folder> is written: no installer, no registry, no system setting. The scripts' PATH holds this folder and Windows
// only, so AgEnD finds no other AI tool on the PC. To remove everything: delete the folder.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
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

// ── Claude Code, pinned, inside this folder ──
const filesNamed = (dir, name, depth = 6) => { try { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? (depth > 0 ? filesNamed(join(dir, entry.name), name, depth - 1) : []) : entry.name === name ? [join(dir, entry.name)] : []); } catch { return []; } };
let claudeExe = null;
if (claudeVersion !== null) {
  // npm's own script, run with this Node: npm.cmd cannot be started without a shell.
  const npmCli = [join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), join(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")].find(existsSync);
  if (!npmCli) { console.error("npm was not found next to this Node"); process.exit(1); }
  const install = spawnSync(process.execPath, [npmCli, "install", "--global", "--prefix", npmPrefix, "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", `@anthropic-ai/claude-code@${claudeVersion}`],
    { stdio: "inherit", env: { ...process.env, APPDATA: dirs.appData, LOCALAPPDATA: dirs.localAppData, npm_config_cache: join(data, "npm-cache") } });
  if (install.status !== 0) { console.error("Claude Code could not be installed"); process.exit(1); }
  // The real program is in the platform's own package; bin\claude.exe is a small placeholder when scripts are off.
  const found = filesNamed(npmPrefix, process.platform === "win32" ? "claude.exe" : "claude").filter(path => statSync(path).size > 10 * 1024 * 1024);
  claudeExe = found[0] ?? null;
  if (claudeExe === null) { console.error("Claude Code was installed, but its platform package with the real program is not there"); process.exit(1); }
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
if (claudeExe !== null) {
  const status = `${q(nodeExe)} ${q(join(dirs.tools, "claude-status.mjs"))} ${q(claudeExe)}`;
  writeFileSync(join(folder, "sign-in-claude.cmd"), ["@echo off", 'call "%~dp0env.cmd"', "echo Claude Code will now ask you to sign in. Nothing you type here is kept by this script.", `${q(claudeExe)} auth login`, "echo.", status, "pause", ""].join("\r\n"));
  writeFileSync(join(folder, "sign-out.cmd"), ["@echo off", 'call "%~dp0env.cmd"', `${q(claudeExe)} auth logout >nul 2>&1`, status, "echo If it says Not signed in, this folder can be deleted.", "pause", ""].join("\r\n"));
  writeFileSync(join(folder, "claude-status.cmd"), ["@echo off", 'call "%~dp0env.cmd"', status, ""].join("\r\n"));
}
console.log(JSON.stringify({ folder, port, claude: claudeVersion, claudeProgramFound: claudeExe !== null, scripts: readdirSync(folder).filter(name => name.endsWith(".cmd")) }));
