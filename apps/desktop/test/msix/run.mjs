// S-487: does the desktop app work from inside an MSIX package, as the Microsoft Store would install it?
// The first run, two questions: does it start, and what happens to the background AgEnD when the package is updated
// or removed. On GitHub's Windows machine only.
//
// What it does, in order:
//   1. stages a package folder: Electron and the app, AgEnD's dist with its packages, Node, a manifest, three logos
//   2. packs it twice (versions 0.0.1.0 and 0.0.2.0) with the Windows SDK's makeappx
//   3. makes a throw-away certificate in this user's store, with a key that cannot be exported, and signs both
//      packages by its thumbprint. No key file exists at any time; only the public certificate is written out, to
//      make this machine trust the packages
//   4. installs version 1, starts the app's test main from inside the package, and looks at what happened
//   5. installs version 2 over a running AgEnD (without and with -ForceApplicationShutdown), then removes the package
//      while AgEnD runs, and records each time what Windows says and what is left
//   6. removes the package and the certificate
// Nothing is downloaded for packaging. One download: the portable Node, compared with a fixed SHA-256.
// Kept afterwards: logs and pictures of the app's own pages. Never the signed package, never anything of the certificate
// but its thumbprint.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { cliPart, helpers, lookAtOwnProcess } from "./cli-part.mjs";

if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this runs on GitHub's Windows machine only"); process.exit(2); }
const repo = resolve("."), desktop = join(repo, "apps", "desktop");
const out = resolve(process.env.OUT ?? "msix-check"), work = resolve(process.env.RUNNER_TEMP ?? tmpdir(), "msix-work");
for (const dir of [out, work]) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); }
mkdirSync(join(out, "logs"));
const NAME = "AgEnD.MsixTest", PUBLISHER = "CN=AgEnD MSIX test", APP_ALIAS = "agend-msix-test.exe", NODE_ALIAS = "agend-msix-node.exe";
const NODE = { file: "node-v22.24.0-win-x64.zip", from: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip", sha256: "4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366", folder: "node-v22.24.0-win-x64" };
const port = 19391, base = `http://127.0.0.1:${port}`;
// Three parts, one per run (MSIX_PART): "first" is start, update and removal; "cli" is AI CLIs and an agent with the
// CLIs where a person's npm puts them; "profile" is the last step: AgEnD's home and its CLIs in the profile, an agent's
// browser, and the Windows App Certification Kit (cli-part.mjs for the CLIs of both).
// "store" is the package in the shape the Store would need: one application, no second one for Node, and so no
// command-line name for Node. It is installed, and the app's own test runs in it, with AgEnD started only by the app.
const PART = ["cli", "profile", "store"].includes(process.env.MSIX_PART) ? process.env.MSIX_PART : "first";
const VERSIONS = PART === "first" || PART === "profile" ? ["0.0.1.0", "0.0.2.0"] : ["0.0.1.0"];
/** The parts whose AgEnD home is where AgEnD keeps it for a person: %USERPROFILE%\.agend. */
const HOME_IN_PROFILE = PART === "profile" || PART === "store";
// The two later parts write into the real profile of the machine they run on (small files, a stand-in, and in the
// last one AgEnD's home itself): only on GitHub's machine, which is thrown away after the job.
if (PART !== "first" && process.env.GITHUB_ACTIONS !== "true") { console.error(`the "${PART}" part writes into the real profile folder, so it runs on GitHub's Windows machine only`); process.exit(2); }
/** Values that must not reach the log or a kept file: the web token, a sign-in code, a session's cookie. */
const secrets = new Set();

const checks = [], notes = [];
const check = (name, ok, info) => { checks.push({ name, ok: Boolean(ok), ...(info === undefined ? {} : { info }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${info !== undefined && !ok ? ` ${JSON.stringify(info).slice(0, 1500)}` : ""}`); };
/** Something found out, not required to be one way or the other. */
const note = (what, value) => { notes.push({ what, value }); console.log(`note ${what}: ${typeof value === "string" ? value : JSON.stringify(value)}`.slice(0, 2500)); };
const sleep = ms => new Promise(done => setTimeout(done, ms));
/** One PowerShell script, handed over encoded so that no quoting layer in between can change it. */
const ps = (script, timeout = 300_000) => {
  const ran = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return { code: ran.status, out: String(ran.stdout ?? "").trim(), err: String(ran.stderr ?? "").trim() };
};
const names = dir => { try { return readdirSync(dir); } catch { return []; } };
/** Every file under a folder, however deep. */
const filesUnder = dir => names(dir).flatMap(name => { const path = join(dir, name); let isDir = false; try { isDir = statSync(path).isDirectory(); } catch { /* not readable */ } return isDir ? filesUnder(path) : [path]; });
const tree = (dir, depth) => names(dir).flatMap(name => { const path = join(dir, name); let isDir = false; try { isDir = statSync(path).isDirectory(); } catch { /* not readable */ } return [isDir ? `${name}\\` : name, ...(isDir && depth > 1 ? tree(path, depth - 1).map(inner => `${name}\\${inner}`) : [])]; });

// ── The tools, which must be on this machine already ──
const kits = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
const sdk = names(kits).filter(name => /^10\.\d+\.\d+\.\d+$/.test(name)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse()
  .map(name => join(kits, name, "x64")).find(dir => existsSync(join(dir, "makeappx.exe")) && existsSync(join(dir, "signtool.exe")));
check("makeappx and signtool of the Windows SDK are on this machine", sdk !== undefined, { looked: kits, found: names(kits).slice(0, 12) });
if (sdk === undefined) { writeFileSync(join(out, "result.json"), JSON.stringify({ ok: false, checks, notes }, null, 2)); process.exit(1); }
note("the Windows SDK used", sdk.replace(kits, "<kits>"));
note("the Windows App Certification Kit is on this machine", existsSync("C:\\Program Files (x86)\\Windows Kits\\10\\App Certification Kit\\appcert.exe"));

// ── 1. The package folder ──
const stage = join(work, "stage");
/** A plain square picture: the manifest needs three logos, and nothing here depends on what they show. */
function png(size, file) {
  const row = Buffer.alloc(1 + size * 4); for (let x = 0; x < size; x += 1) row.set([0x1f, 0x4b, 0x6e, 0xff], 1 + x * 4);
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, "ascii"), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4); length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([length, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 6, 0, 0, 0], 8);
  writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk("IEND", Buffer.alloc(0))]));
}
/**
 * The manifest. makeappx refuses one for reasons that only show when it is tried (the first run stopped on one), so a
 * few forms are prepared and the first that packs is used: see pickManifest. They differ in two things: how the
 * package's Node gets its command-line name (as a console program, as a plain program, or not at all), and the order
 * of the parts: "after" is the order Visual Studio writes (dependencies, resources, applications, capabilities);
 * "before" is the order of the first run, which makeappx read as far as the applications without complaint.
 */
const VARIANTS = [["console", "after"], ["console", "before"], ["plain", "after"], ["plain", "before"], ["none", "after"], ["none", "before"]]
  .map(([node, capabilities]) => ({ node, capabilities, name: `Node's command-line name: ${node}; parts in ${capabilities === "after" ? "Visual Studio's order" : "the first run's order"}` }));
const manifest = (version, variant) => {
  const capabilities = `  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>\n`;
  const dependencies = `  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.22621.0" /></Dependencies>\n`;
  const resources = `  <Resources><Resource Language="en-us" /></Resources>\n`;
  // A console program with a command-line name must be allowed to run more than once: makeappx says so.
  const nodeName = variant.node === "console"
    ? `        <uap5:Extension Category="windows.appExecutionAlias" Executable="node\\node.exe" EntryPoint="Windows.FullTrustApplication">
          <uap5:AppExecutionAlias desktop4:Subsystem="console"><uap5:ExecutionAlias Alias="${NODE_ALIAS}" /></uap5:AppExecutionAlias>
        </uap5:Extension>`
    : `        <uap3:Extension Category="windows.appExecutionAlias" Executable="node\\node.exe" EntryPoint="Windows.FullTrustApplication">
          <uap3:AppExecutionAlias><desktop:ExecutionAlias Alias="${NODE_ALIAS}" /></uap3:AppExecutionAlias>
        </uap3:Extension>`;
  const nodeApplication = variant.node === "none" ? "" : `    <Application Id="Node" Executable="node\\node.exe" EntryPoint="Windows.FullTrustApplication"${variant.node === "console" ? ' desktop4:SupportsMultipleInstances="true"' : ""}>
      <uap:VisualElements DisplayName="AgEnD (MSIX test) Node" Description="The Node inside the test package" BackgroundColor="transparent" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" AppListEntry="none" />
      <Extensions>
${nodeName}
      </Extensions>
    </Application>
`;
  return `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:uap3="http://schemas.microsoft.com/appx/manifest/uap/windows10/3"
  xmlns:uap5="http://schemas.microsoft.com/appx/manifest/uap/windows10/5"
  xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10"
  xmlns:desktop4="http://schemas.microsoft.com/appx/manifest/desktop/windows10/4"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap uap3 uap5 desktop desktop4 rescap">
  <Identity Name="${NAME}" Publisher="${PUBLISHER}" Version="${version}" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>AgEnD (MSIX test)</DisplayName>
    <PublisherDisplayName>AgEnD test, not for use</PublisherDisplayName>
    <Logo>Assets\\StoreLogo.png</Logo>
  </Properties>
${variant.capabilities === "after" ? `${dependencies}${resources}` : `${resources}${dependencies}${capabilities}`}  <Applications>
    <Application Id="AgEnD" Executable="app\\electron.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="AgEnD (MSIX test)" Description="AgEnD desktop app, a test package" BackgroundColor="transparent" Square150x150Logo="Assets\\Square150x150Logo.png" Square44x44Logo="Assets\\Square44x44Logo.png" />
      <Extensions>
        <uap3:Extension Category="windows.appExecutionAlias" Executable="app\\electron.exe" EntryPoint="Windows.FullTrustApplication">
          <uap3:AppExecutionAlias><desktop:ExecutionAlias Alias="${APP_ALIAS}" /></uap3:AppExecutionAlias>
        </uap3:Extension>
      </Extensions>
    </Application>
${nodeApplication}  </Applications>
${variant.capabilities === "after" ? capabilities : ""}</Package>
`;
};
/**
 * Tries each prepared manifest on a nearly empty package folder, a second each, and returns the first that makeappx
 * packs. A mistake in the manifest then shows in the job's first minute, before anything is built.
 */
function pickManifest() {
  const probe = join(work, "manifest-probe");
  for (const part of ["app", "node", "Assets"]) mkdirSync(join(probe, part), { recursive: true });
  // The files a manifest names must be there. A small program of Windows stands in for the two real ones.
  const standIn = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe");
  copyFileSync(standIn, join(probe, "app", "electron.exe")); copyFileSync(standIn, join(probe, "node", "node.exe"));
  png(50, join(probe, "Assets", "StoreLogo.png")); png(150, join(probe, "Assets", "Square150x150Logo.png")); png(44, join(probe, "Assets", "Square44x44Logo.png"));
  for (const variant of VARIANTS) {
    writeFileSync(join(probe, "AppxManifest.xml"), manifest("0.0.1.0", variant));
    const packed = spawnSync(join(sdk, "makeappx.exe"), ["pack", "/d", probe, "/p", join(work, "manifest-probe.msix"), "/o"], { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    const why = `${packed.stdout ?? ""}\n${packed.stderr ?? ""}`.split(/\r?\n/).filter(line => /error/i.test(line)).map(line => line.replace(/^MakeAppx : error: /, "")).slice(0, 2).join(" | ").slice(0, 600);
    console.log(`manifest "${variant.name}": ${packed.status === 0 ? "makeappx packs it" : `refused: ${why}`}`);
    if (packed.status === 0) return variant;
  }
  return null;
}
const variant = pickManifest();
check("makeappx accepts one of the prepared manifests", variant !== null);
if (variant === null || process.argv.includes("--manifest-only")) {
  console.log(variant === null ? "no prepared manifest packs: nothing else was done" : `the manifest that will be used: ${variant.name}`);
  process.exit(variant === null ? 1 : 0);
}
note("the manifest used", variant.name);
/** Whether the package's Node has a command-line name of its own in the manifest that packed. */
const nodeHasName = variant.node !== "none" && PART !== "store";
{
  const began = Date.now();
  // Electron's own folder, and the app beside it (not as Electron's built-in app, so that the test main can be named when it starts).
  cpSync(join(desktop, "node_modules", "electron", "dist"), join(stage, "app"), { recursive: true });
  const app = join(stage, "agend-app");
  mkdirSync(join(app, "node_modules"), { recursive: true });
  copyFileSync(join(desktop, "package.json"), join(app, "package.json"));
  for (const part of ["dist", "dist-test"]) cpSync(join(desktop, part), join(app, part), { recursive: true });
  for (const needed of Object.keys(JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).dependencies ?? {})) cpSync(join(desktop, "node_modules", needed), join(app, "node_modules", needed), { recursive: true });
  // AgEnD as its npm package would hold it (the "files" of its package.json), with the packages it needs to run, installed from the committed lock file.
  const agend = join(stage, "agend"), root = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  mkdirSync(agend);
  for (const file of ["package.json", "package-lock.json"]) copyFileSync(join(repo, file), join(agend, file));
  const installed = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "npm ci --omit=dev --ignore-scripts"], { cwd: agend, encoding: "utf8", timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(out, "logs", "npm-ci-for-the-package.log"), `${installed.stdout ?? ""}\n${installed.stderr ?? ""}`);
  check("AgEnD's packages for running are installed into the package folder from the lock file", installed.status === 0, { exit: installed.status });
  for (const entry of root.files ?? []) { const from = join(repo, entry); if (existsSync(from)) cpSync(from, join(agend, entry), { recursive: true }); }
  // Node, portable, by its fixed hash.
  const zip = join(work, NODE.file), answer = await fetch(NODE.from, { redirect: "error", signal: AbortSignal.timeout(300_000) });
  const bytes = Buffer.from(await answer.arrayBuffer()), sum = createHash("sha256").update(bytes).digest("hex");
  check("the portable Node has the fixed SHA-256", answer.ok && sum === NODE.sha256, { status: answer.status, sum });
  if (sum !== NODE.sha256) throw new Error("the Node archive is not the expected one; nothing was unpacked");
  writeFileSync(zip, bytes);
  const unpacked = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", work, ...(PART === "cli" || PART === "profile" ? [] : [`${NODE.folder}/node.exe`])], { timeout: 300_000, stdio: "ignore" });
  check("node.exe is unpacked", unpacked.status === 0 && existsSync(join(work, NODE.folder, "node.exe")));
  mkdirSync(join(stage, "node")); copyFileSync(join(work, NODE.folder, "node.exe"), join(stage, "node", "node.exe"));
  // For the part that installs a CLI with npm: npm beside the package's Node, where AgEnD's own installer looks for it.
  if (PART === "cli" || PART === "profile") { cpSync(join(work, NODE.folder, "node_modules", "npm"), join(stage, "node", "node_modules", "npm"), { recursive: true }); check("npm is beside the package's Node", existsSync(join(stage, "node", "node_modules", "npm", "bin", "npm-cli.js"))); }
  mkdirSync(join(stage, "Assets"));
  png(50, join(stage, "Assets", "StoreLogo.png")); png(150, join(stage, "Assets", "Square150x150Logo.png")); png(44, join(stage, "Assets", "Square44x44Logo.png"));
  note("the package folder was staged in seconds", Math.round((Date.now() - began) / 1000));
  note("the package folder's top level", names(stage));
}

let thumbprint = "", exit = 1;
// AgEnD's home is inside the scratch folder: the app's test main drives only a fleet whose home is there, and says so.
// In the last step it is where AgEnD keeps it for a person: %USERPROFILE%\.agend, which must not be there before.
const scratch = join(work, "scratch"), home = HOME_IN_PROFILE ? join(process.env.USERPROFILE ?? work, ".agend") : join(scratch, "agend-home"), priv = join(work, "private");
if (HOME_IN_PROFILE && existsSync(home)) { console.error("this machine has an AgEnD home in its profile already; the last step runs only where there is none"); process.exit(2); }
/** How one question to AgEnD's address ends: "answers", "refused" (nothing listens there), "silent" (no answer within 4 s), or the error's own name. */
const ask = async () => {
  try { const answer = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) }); return (await answer.json()).startupComplete === true ? "answers" : "answers, not ready"; }
  catch (error) { const code = String(error?.cause?.code ?? error?.name ?? "error"); return code === "ECONNREFUSED" ? "refused" : code === "TimeoutError" || code === "AbortError" ? "silent" : code; }
};
/** Whether Windows holds a process still: how many of its threads are suspended, of how many. */
const threadsOf = pid => ps(`$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if (-not $p) { 'no such process' } else { "$(@($p.Threads | Where-Object { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count) of $($p.Threads.Count) threads suspended" }`).out || "no answer";
const lock = () => { try { return JSON.parse(readFileSync(join(home, "fleet.lock"), "utf8")); } catch { return null; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const health = async () => { try { const answer = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) }); return { answering: true, ...(await answer.json()) }; } catch { return { answering: false }; } };
const installedNow = () => { const got = ps(`$p = Get-AppxPackage -Name '${NAME}'; if ($p) { "$($p.Version)|$($p.PackageFullName)|$($p.PackageFamilyName)|$($p.InstallLocation)|$($p.Status)" }`); const [version, fullName, familyName, location, status] = got.out.split("|"); return got.out === "" ? null : { version, fullName, familyName, location, status }; };
/** What Windows answers to an install or a removal: "done", or its error code and first lines. */
const appx = command => { const got = ps(`try { ${command} -ErrorAction Stop; 'done' } catch { 'HRESULT 0x{0:X8}' -f $_.Exception.HResult; $_.Exception.Message }`, 900_000); return got.out.split(/\r?\n/).filter(Boolean).slice(0, 6).join(" | ").slice(0, 900) || `no answer (exit ${got.code}) ${got.err.slice(0, 300)}`; };
/** Whether Windows counts a process as part of a package: its package's full name, "none", or why it could not be asked. */
const identityOf = pid => ps(`Add-Type -Namespace Probe -Name Pkg -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid); [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern int GetPackageFullName(IntPtr process, ref uint length, System.Text.StringBuilder name); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);'
$h = [Probe.Pkg]::OpenProcess(0x1000, $false, ${Number(pid)}); if ($h -eq [IntPtr]::Zero) { 'could not open the process'; return }
$n = 512; $b = New-Object System.Text.StringBuilder 512; $r = [Probe.Pkg]::GetPackageFullName($h, [ref]$n, $b); [void][Probe.Pkg]::CloseHandle($h)
if ($r -eq 0) { $b.ToString() } elseif ($r -eq 15700) { 'none' } else { "error $r" }`).out || "no answer";
/** AgEnD as it is right now: its lock's process, whether that runs, whether it answers, and whose package Windows says it is in. */
const agendNow = async () => { const held = lock(), answer = await health(); return { pid: held?.pid ?? null, running: held ? alive(held.pid) : false, answers: answer.answering && answer.startupComplete === true, package: held && alive(held.pid) ? identityOf(held.pid) : "not running" }; };

main: try {
  // ── 2. Two packages ──
  const packages = {};
  for (const version of VERSIONS) {
    // In the last step the second package is the same without a second application for Node (and so without Node's
    // own command-line name): only the certification kit is run on it, to see what it then still finds.
    writeFileSync(join(stage, "AppxManifest.xml"), manifest(version, PART === "store" || (PART === "profile" && version === "0.0.2.0") ? { ...variant, node: "none" } : variant));
    const file = join(work, `agend-${version}.msix`), began = Date.now();
    const packed = spawnSync(join(sdk, "makeappx.exe"), ["pack", "/d", stage, "/p", file, "/o"], { encoding: "utf8", timeout: 1_800_000, maxBuffer: 256 * 1024 * 1024 });
    writeFileSync(join(out, "logs", `makeappx-${version}.log`), `${String(packed.stdout ?? "").split(/\r?\n/).filter(line => !/^Processing "/.test(line)).join("\n")}\n${packed.stderr ?? ""}`);
    // The second package of the last step is an extra for the certification kit alone: if it does not pack, that is said and the run goes on.
    const extra = PART === "profile" && version === "0.0.2.0";
    if (extra && packed.status !== 0) { note("the package without a second application for Node could not be packed, so the kit is not run on it", String(packed.stdout ?? "").trim().split(/\r?\n/).filter(line => /error/i.test(line)).slice(0, 3)); continue; }
    check(`makeappx packs version ${version}`, packed.status === 0 && existsSync(file), { exit: packed.status, last: String(packed.stdout ?? "").trim().split(/\r?\n/).slice(-6) });
    if (packed.status !== 0) throw new Error("the package could not be made");
    packages[version] = file;
    note(`version ${version}: megabytes, and seconds to pack`, [Math.round(statSync(file).size / 1024 / 1024), Math.round((Date.now() - began) / 1000)]);
  }

  // ── 3. The certificate: made here, key not exportable, gone with this machine ──
  const made = ps(`$c = New-SelfSignedCertificate -Type Custom -Subject '${PUBLISHER}' -KeyUsage DigitalSignature -FriendlyName 'AgEnD MSIX test, throw-away' -CertStoreLocation 'Cert:\\CurrentUser\\My' -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(2) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
Export-Certificate -Cert $c -FilePath '${join(work, "public.cer")}' | Out-Null
Import-Certificate -FilePath '${join(work, "public.cer")}' -CertStoreLocation 'Cert:\\LocalMachine\\TrustedPeople' | Out-Null
$c.Thumbprint`);
  thumbprint = made.out.split(/\r?\n/).pop()?.trim() ?? "";
  check("a throw-away certificate is made in this user's store and its public part trusted by this machine", /^[0-9A-F]{40}$/.test(thumbprint), { exit: made.code, err: made.err.slice(0, 500) });
  if (!/^[0-9A-F]{40}$/.test(thumbprint)) throw new Error("no certificate");
  const exportable = ps(`try { $c = Get-Item 'Cert:\\CurrentUser\\My\\${thumbprint}'; [void]$c.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, 'x'); 'exported' } catch { 'refused' }`);
  check("Windows refuses to export the certificate's key", exportable.out.endsWith("refused"), { answer: exportable.out.slice(0, 200) });
  if (!exportable.out.endsWith("refused")) throw new Error("the certificate's key could be exported; nothing was signed or installed");
  for (const [version, file] of Object.entries(packages)) {
    const signed = spawnSync(join(sdk, "signtool.exe"), ["sign", "/fd", "SHA256", "/sha1", thumbprint, "/s", "My", file], { encoding: "utf8", timeout: 600_000 });
    writeFileSync(join(out, "logs", `signtool-${version}.log`), `${signed.stdout ?? ""}\n${signed.stderr ?? ""}`);
    check(`version ${version} is signed by the certificate's thumbprint`, signed.status === 0, { exit: signed.status, said: String(signed.stderr || signed.stdout || "").trim().split(/\r?\n/).slice(-3) });
  }
  const keyFiles = filesUnder(work).filter(file => /\.(pfx|pvk|key|p12)$/i.test(file) && !file.startsWith(join(stage, "agend", "node_modules")) && !file.startsWith(join(stage, "agend-app", "node_modules")));
  check("no key file exists: no .pfx, .pvk, .key or .p12 anywhere in the work folder (the packages' own files of installed npm packages aside)", keyFiles.length === 0, keyFiles.map(file => file.replace(work, "<work>")).slice(0, 8));

  // ── 4. Install version 1, and start the app from inside the package ──
  const first = appx(`Add-AppxPackage -Path '${packages["0.0.1.0"]}'`);
  let pkg = installedNow();
  check("version 0.0.1.0 installs", first === "done" && pkg?.version === "0.0.1.0", { windows: first, installed: pkg });
  if (pkg === null) throw new Error("the package is not installed");
  note("where Windows installed it", pkg.location.replace(/\\[^\\]*$/, "\\<package full name>"));
  const aliases = join(process.env.LOCALAPPDATA, "Microsoft", "WindowsApps");
  // Read from the folder's own list: such a name is a link that an ordinary "does this file exist" does not follow.
  const aliasNames = names(aliases).map(name => name.toLowerCase());
  check("both command-line names of the package are there", aliasNames.includes(APP_ALIAS) && (!nodeHasName || aliasNames.includes(NODE_ALIAS)), names(aliases).filter(name => /agend/i.test(name)));
  // Can a program that is not in the package read the package's files? (This runner is one.)
  let outsideReads = "yes";
  try { readFileSync(join(pkg.location, "AppxManifest.xml")); } catch (error) { outsideReads = `no (${error.code})`; }
  note("a program outside the package can read the package's files", outsideReads);

  // The settings name the Node and the AgEnD inside the package. AgEnD's home, the result files and the pictures are
  // outside it. No data folder is named for the app: where Electron puts its own data from inside a package is one of the things to see.
  const settings = join(work, "desktop.json");
  const paths = location => ({ node: join(location, "node", "node.exe"), entry: join(location, "agend", "dist", "cli.js"), testMain: join(location, "agend-app", "dist-test", "test", "e2e", "win-harness.js") });
  const sys = process.env.SystemRoot ?? "C:\\Windows";
  const runtimeEnv = location => ({ PATH: [join(location, "node"), join(sys, "System32"), sys, join(sys, "System32", "WindowsPowerShell", "v1.0")].join(";"), SystemRoot: sys, SystemDrive: process.env.SystemDrive ?? "C:", windir: sys,
    ComSpec: process.env.ComSpec ?? join(sys, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD", USERPROFILE: process.env.USERPROFILE, USERNAME: process.env.USERNAME ?? "",
    ...Object.fromEntries(["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"].filter(name => process.env[name]).map(name => [name, process.env[name]])),
    APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: tmpdir(), TMP: tmpdir(), AGEND_HOME: home, DISABLE_AUTOUPDATER: "1" });
  const writeSettings = location => writeFileSync(settings, `${JSON.stringify({ runtime: { kind: "local", agendHome: home, agendCommand: "agend", ...(({ node, entry }) => ({ node, entry }))(paths(location)), env: runtimeEnv(location) }, agentBrowser: { enabled: HOME_IN_PROFILE } }, null, 2)}\n`);
  for (const dir of [home, priv, scratch]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`);
  writeSettings(pkg.location);
  const outsideBefore = { appData: names(process.env.APPDATA), localAppData: names(process.env.LOCALAPPDATA), profile: names(process.env.USERPROFILE) };

  /** Starts a program of the package by its command-line name, so that it runs with the package's identity. Directly if Node can; else through cmd. */
  const startByAlias = (alias, args, env, wait) => new Promise(done => {
    const file = join(aliases, alias), log = [];
    const settle = how => child => { child.stdout?.on("data", chunk => log.push(chunk)); child.stderr?.on("data", chunk => log.push(chunk)); if (!wait) { child.unref(); done({ how, pid: child.pid, code: null, log: "" }); return; }
      const limit = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 600_000); child.once("exit", code => { clearTimeout(limit); done({ how, pid: child.pid, code, log: Buffer.concat(log).toString("utf8") }); }); };
    const stdio = wait ? ["ignore", "pipe", "pipe"] : "ignore";
    const direct = spawn(file, args, { env, cwd: work, stdio, detached: !wait, windowsHide: true });
    direct.once("error", error => {
      // cmd's own "start" finds a command-line name of a package. The line is written out whole, so that its quotes arrive as written.
      const line = `start "" ${wait ? "/wait " : ""}"${file}" ${args.map(arg => `"${arg}"`).join(" ")}`;
      const through = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { env, cwd: work, stdio, detached: !wait, windowsHide: true, windowsVerbatimArguments: true });
      through.once("error", second => done({ how: `not started: ${error.code}, then ${second.code}`, pid: null, code: null, log: "" }));
      through.once("spawn", () => settle(`through cmd (directly: ${error.code})`)(through));
    });
    direct.once("spawn", () => settle("directly")(direct));
  });
  const runApp = async (phase, location) => {
    const ran = await startByAlias(APP_ALIAS, [paths(location).testMain], { ...runtimeEnv(location), AGEND_DESKTOP_CONFIG: settings, E2E_PHASE: phase, E2E_OUT: out, E2E_PRIVATE: priv, E2E_SCRATCH: HOME_IN_PROFILE ? process.env.USERPROFILE : scratch, E2E_RUNTIME_CARD: "0", E2E_AGENT_BROWSER: HOME_IN_PROFILE ? "1" : "0" }, true);
    writeFileSync(join(out, "logs", `app-${phase}.log`), ran.log);
    let result; try { result = JSON.parse(readFileSync(join(out, `result-${phase}.json`), "utf8")); } catch { result = { ok: false, checks: [], error: "the app's test main left no result" }; }
    for (const entry of result.checks) checks.push({ name: `[${phase}, inside the package] ${entry.name}`, ok: entry.ok });
    for (const entry of result.checks.filter(entry => !entry.ok)) console.log(`FAIL [${phase}, inside the package] ${entry.name}`);
    return { ran, result };
  };

  // The second step is a run of its own: AI CLIs and an agent. It ends here; the block at the end removes what is left.
  if (PART === "store") {
    // ── The package without a second application for Node: the shape the Store would need, and the one the
    // certification kit passed. Nothing here uses a command-line name for Node: there is none. AgEnD is started by
    // the app alone, with the package's Node named by its path in the settings, as in the product. ──
    const shared = { check, note, ps, sleep, work, scratch, home, out, base, pkg, desktop, NODE_ALIAS, startByAlias, paths, runtimeEnv, identityOf, appx, installedNow, health, agendNow, secrets, PART };
    check("the package has the app's command-line name and none for Node", aliasNames.includes(APP_ALIAS) && !aliasNames.includes(NODE_ALIAS), names(aliases).filter(name => /agend/i.test(name)));
    const first = await runApp("start", pkg.location);
    check("in the package without a second application: the first page, Windows, Start, the dashboard signed in; every check of the app's own test passed", first.result.ok === true && first.ran.code === 0,
      { how: first.ran.how, exit: first.ran.code, error: first.result.error, failed: first.result.checks.filter(entry => !entry.ok).map(entry => entry.name).slice(0, 8), total: first.result.checks.length });
    const left = await agendNow();
    check("AgEnD, started by the app alone, keeps running after the app's window was closed, and Windows counts it in the package", left.running && left.answers && String(left.package).startsWith(`${NAME}_`), left);
    const again = await runApp("reopen", pkg.location);
    check("in the package without a second application: a new app finds the fleet, an agent's browser goes on and off, and Stop works; every check passed", again.result.ok === true && again.ran.code === 0,
      { exit: again.ran.code, error: again.result.error, failed: again.result.checks.filter(entry => !entry.ok).map(entry => entry.name).slice(0, 8), total: again.result.checks.length });
    await sleep(3000);
    const after = await agendNow();
    check("after Stop AgEnD is gone: no process, no answer, no lock", !after.running && !after.answers && lock() === null, { ...after, lock: lock() === null ? "gone" : "still there" });
    // ── AgEnD's look at its own process, which its install lock needs: timed while the package's files are still there ──
    await lookAtOwnProcess(shared);
    const removed = appx(`Remove-AppxPackage -Package '${pkg.fullName}'`);
    await sleep(3000);
    note("removing the package", { windows: removed, stillInstalled: installedNow() !== null });
    check("after the removal AgEnD's home in the profile is whole", existsSync(join(home, "fleet.yaml")) && names(home).length > 3, names(home).slice(0, 40));
    exit = checks.every(entry => entry.ok) ? 0 : 1;
    break main;
  }
  if (PART !== "first") {
    const shared = { check, note, ps, sleep, work, scratch, home, out, base, pkg, desktop, NODE_ALIAS, startByAlias, paths, runtimeEnv, identityOf, appx, installedNow, health, agendNow, secrets, PART };
    if (PART === "profile") {
      // ── An agent's browser, from inside the package, with AgEnD's home in the profile: the app's own test drives it ──
      const { landed, shown, inside, jobs, helper } = helpers(shared);
      const first = await runApp("start", pkg.location);
      check("from inside the package, with AgEnD's home in %USERPROFILE%\\.agend: the first page, Windows, Start, the dashboard signed in; every check of the app's own test passed", first.result.ok === true && first.ran.code === 0,
        { exit: first.ran.code, error: first.result.error, failed: first.result.checks.filter(entry => !entry.ok).map(entry => entry.name).slice(0, 8), total: first.result.checks.length });
      // The app turns the browser on and waits; the looks are taken while it is on; then the app is ended hard.
      const killNote = join(priv, "kill-me.json"), waiting = runApp("kill", pkg.location);
      let told = null;
      for (let i = 0; i < 300 && told === null; i += 1) { await sleep(1000); try { told = JSON.parse(readFileSync(killNote, "utf8")); } catch { /* not yet */ } }
      if (told === null) check("the app turned an agent's browser on and waited", false, "it never said that it was ready");
      else {
        note("an agent's browser is on: its config file, by the path the app shows", shown(told.config));
        note("that config file, for a program outside the package", { "is there by the path the app shows": existsSync(told.config), "where it really is": landed(told.config) });
        note("the browser's profile folder", { "by the path the app names": shown(told.profile), "where it really is": landed(told.profile) });
        // An agent's CLI is a program outside the package that a program of the package started: does such a one see the file by that path?
        const innerJob = join(jobs, "browser-look.json"), innerAnswer = join(jobs, "browser-look-answer.json");
        writeFileSync(innerJob, JSON.stringify({ op: "look", paths: [told.config, told.profile], answer: innerAnswer }));
        await inside({ op: "run", file: process.execPath, args: [helper, innerJob] });
        let seen = null; try { seen = JSON.parse(readFileSync(innerAnswer, "utf8")).map(entry => entry.kind); } catch { /* it said nothing */ }
        note("the same two paths, for a program outside the package that a program of the package started (as AgEnD starts an agent's CLI)", seen === null ? "no answer" : { config: seen[0], profile: seen[1] });
        const browsers = /['\[\]*?`$]/.test(told.profile) ? [] : ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${told.profile}*' } | ForEach-Object { "$($_.ProcessId)|$($_.Name)" }`).out.split(/\r?\n/).filter(Boolean).map(line => line.split("|"));
        check("the agent's browser runs, started from inside the package with the Chrome installed on this PC", browsers.length > 0 && browsers.every(([, name]) => /^chrome\.exe$/i.test(name)), { processes: browsers.length, names: [...new Set(browsers.map(([, name]) => name))] });
        if (browsers.length > 0) note("the agent's browser: which package Windows counts its process in", identityOf(Number(browsers[0][0])));
        spawnSync("taskkill", ["/F", "/PID", String(Number(told.pid))], { timeout: 30_000, stdio: "ignore" });
        await waiting;
        await sleep(5000);
      }
      const again = await runApp("reopen", pkg.location);
      check("from inside the package: a new app finds the fleet, the config file left by the app that was ended hard is gone, the browser goes on and off, and Stop works", again.result.ok === true && again.ran.code === 0,
        { exit: again.ran.code, error: again.result.error, failed: again.result.checks.filter(entry => !entry.ok).map(entry => entry.name).slice(0, 8), total: again.result.checks.length });
      if (told !== null) note("after Off and Stop: the browser's profile folder", { "where it really is": landed(told.profile) });
    }
    await cliPart(shared);
    if (PART === "profile") {
      // ── The Windows App Certification Kit, on the signed package; its report is kept ──
      // The package is not installed any more at this point. Started this way the kit looks at the package file
      // only: in the fifth run its log said it ran "without application deployment", so it neither installed nor
      // started the package. What it finds is about the package's contents and manifest, not about the app running.
      const kit = "C:\\Program Files (x86)\\Windows Kits\\10\\App Certification Kit\\appcert.exe";
      if (installedNow() !== null) appx(`Remove-AppxPackage -Package '${installedNow().fullName}'`);
      if (!existsSync(kit)) note("the Windows App Certification Kit", "not on this machine");
      else for (const [version, what, file] of [["0.0.1.0", "the test package as it was tried, with a second application for Node", "appcert-report.xml"], ["0.0.2.0", "the same package without the second application for Node", "appcert-report-without-node-application.xml"]]) {
        const report = join(out, file);
        if (packages[version] === undefined) continue;
        spawnSync(kit, ["reset"], { timeout: 300_000, stdio: "ignore", windowsHide: true });
        const began = Date.now();
        const ran = spawnSync(kit, ["test", "-appxpackagepath", packages[version], "-reportoutputpath", report], { encoding: "utf8", timeout: 1_500_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
        writeFileSync(join(out, "logs", `appcert-${version}.log`), `${ran.stdout ?? ""}\n${ran.stderr ?? ""}\n${ran.error?.code ?? ""}`);
        let overall = "no report", notPassed = [];
        try {
          const text = readFileSync(report, "utf8");
          overall = /OVERALL_RESULT="([A-Z_]+)"/.exec(text)?.[1] ?? "not said";
          // Each test by itself: its name, whether the kit calls it optional, and its own result.
          notPassed = [...text.matchAll(/<TEST\b([^>]*)>([\s\S]*?)<\/TEST>/g)].map(([, attributes, body]) => ({ name: /NAME="([^"]*)"/.exec(attributes)?.[1] ?? "?", optional: /OPTIONAL="TRUE"/.test(attributes), result: /<RESULT><!\[CDATA\[(\w+)\]\]><\/RESULT>/.exec(body)?.[1] ?? "?" }))
            .filter(test => test.result !== "PASS").map(test => `${test.result}${test.optional ? " (optional)" : ""}: ${test.name}`);
        } catch { /* it left no report */ }
        note(`the Windows App Certification Kit on ${what}`, { exit: ran.status ?? ran.error?.code, minutes: Math.round((Date.now() - began) / 60_000), overall, notPassed, report: existsSync(report) ? `kept as ${file}` : "none",
          "its log says it ran without deploying the package": /without application deployment/i.test(`${ran.stdout ?? ""}${ran.stderr ?? ""}`) });
        check(`the Windows App Certification Kit ran on ${what} and left its report`, existsSync(report), { exit: ran.status ?? ran.error?.code });
        const left = installedNow();
        if (left !== null) note("the kit left the package installed; removing it", appx(`Remove-AppxPackage -Package '${left.fullName}'`));
      }
    }
    exit = checks.every(entry => entry.ok) ? 0 : 1;
    break main;
  }

  // Question 1: does it start?
  const started = await runApp("start", pkg.location);
  check("from inside the package: the first page, Windows, Start, the dashboard signed in; every check of the app's own test passed", started.result.ok === true && started.ran.code === 0,
    { how: started.ran.how, exit: started.ran.code, error: started.result.error, failed: started.result.checks.filter(entry => !entry.ok).map(entry => entry.name).slice(0, 8), total: started.result.checks.length });
  note("how the app was started by its command-line name", started.ran.how);
  await sleep(3000);
  const afterClose = await agendNow();
  check("AgEnD keeps running after the app's window was closed", afterClose.running && afterClose.answers, afterClose);
  note("AgEnD, started by the packaged app: which package Windows counts its process in", afterClose.package);
  // Where things were written, seen from this runner, which is outside the package.
  const privateRoot = join(process.env.LOCALAPPDATA, "Packages", pkg.familyName);
  note("the package's private folder, top two levels", tree(privateRoot, 2).slice(0, 60));
  note("new names in the real Roaming folder, seen from outside", names(process.env.APPDATA).filter(name => !outsideBefore.appData.includes(name)));
  note("new names in the real Local folder, seen from outside", names(process.env.LOCALAPPDATA).filter(name => !outsideBefore.localAppData.includes(name)));
  note("new names in the profile folder", names(process.env.USERPROFILE).filter(name => !outsideBefore.profile.includes(name)));
  note("AgEnD's home (outside the package and outside AppData), top level", names(home));

  const reopened = await runApp("reopen", pkg.location);
  check("from inside the package: a second start finds the running AgEnD, shows the dashboard without a new sign-in, and Stop works", reopened.result.ok === true && reopened.ran.code === 0,
    { exit: reopened.ran.code, error: reopened.result.error, failed: reopened.result.checks.filter(entry => !entry.ok).map(entry => entry.name).slice(0, 8) });
  await sleep(2000);
  const afterStop = await agendNow();
  check("after Stop AgEnD is gone: no process, no answer, no lock", !afterStop.running && !afterStop.answers && lock() === null, afterStop);

  // ── 5. Question 2: an update and a removal while AgEnD runs ──
  /** Starts AgEnD with the package's own Node, by that Node's command-line name, so that it runs with the package's identity. */
  const startAgend = async location => {
    if ((await agendNow()).answers) return "already running";
    if (!nodeHasName) return "not possible: in the manifest that packed, the package's Node has no command-line name";
    const ran = await startByAlias(NODE_ALIAS, [paths(location).entry, "fleet", "start"], runtimeEnv(location), false);
    for (let i = 0; i < 60; i += 1) { await sleep(2000); if ((await health()).startupComplete === true) return `started ${ran.how}`; }
    return `did not come up (${ran.how})`;
  };
  const how = await startAgend(pkg.location);
  let now = await agendNow();
  if (nodeHasName) check("AgEnD starts with the package's own Node, by its command-line name", now.running && now.answers, { how, ...now });
  else note("AgEnD could not be started for the update and the removal, so those two were tried with no AgEnD running", how);
  note("AgEnD, started by the packaged Node: which package Windows counts its process in", now.package);

  // An update over a running AgEnD, as the Store would do it without asking.
  const pidBefore = now.pid;
  const plain = appx(`Add-AppxPackage -Path '${packages["0.0.2.0"]}'`);
  // In the second run AgEnD was the same process after a refused update and did not answer when asked once. So it is
  // asked at once, before anything else, and then every 2 s for a minute: how each question ends, and from when it answers.
  const asked = Date.now(), heard = [`0 s: ${await ask()}`], threadsRightAfter = threadsOf(pidBefore);
  let answersAfterSeconds = heard[0].endsWith(": answers") ? 0 : null;
  while (answersAfterSeconds === null && Date.now() - asked < 60_000) {
    await sleep(2000);
    const said = await ask(), at = Math.round((Date.now() - asked) / 1000);
    if (!heard.at(-1).endsWith(`: ${said}`)) heard.push(`${at} s: ${said}`);
    if (said === "answers") answersAfterSeconds = at;
  }
  pkg = installedNow(); now = await agendNow();
  note("update to 0.0.2.0 while AgEnD runs, without -ForceApplicationShutdown", { windows: plain, installedVersion: pkg?.version ?? "none", status: pkg?.status, agendSameProcess: now.pid === pidBefore && now.running,
    threadsRightAfter, threadsAMinuteLater: threadsOf(pidBefore), asked: heard, answersAfterSeconds });
  if (pkg?.version === "0.0.1.0") check("after a refused update AgEnD is still the same process and answers again within a minute", now.pid === pidBefore && now.running && answersAfterSeconds !== null, { asked: heard, threadsRightAfter });
  if (pkg?.version !== "0.0.2.0") {
    const forced = appx(`Add-AppxPackage -Path '${packages["0.0.2.0"]}' -ForceApplicationShutdown`);
    pkg = installedNow(); now = await agendNow();
    note("the same update with -ForceApplicationShutdown", { windows: forced, installedVersion: pkg?.version ?? "none", status: pkg?.status, agendSameProcess: now.pid === pidBefore && now.running, agendAnswers: now.answers });
  } else note("the same update with -ForceApplicationShutdown", "not tried: the plain update already went through");
  note("after the update: AgEnD's lock, and what is left in its home", { lock: lock() === null ? "gone" : "still there", home: names(home) });
  check("after the update the package is version 0.0.2.0", pkg?.version === "0.0.2.0", pkg);

  // A removal while AgEnD runs. If the update ended AgEnD, it is started again first, from the new version.
  if (pkg !== null) {
    // A lock left by a process that Windows ended is AgEnD's own to take over at its next start; nothing is removed by hand.
    writeSettings(pkg.location);
    const again = await startAgend(pkg.location);
    now = await agendNow();
    note("AgEnD before the removal", { how: again, ...now });
    if (nodeHasName) check("after the update AgEnD runs again on the same home, from the new version, over a lock its ended process may have left", now.running && now.answers, { how: again, ...now });
    const pidThen = now.pid, removed = appx(`Remove-AppxPackage -Package '${pkg.fullName}'`);
    await sleep(3000);
    const left = installedNow(); now = await agendNow();
    note("removing the package while AgEnD runs", { windows: removed, stillInstalled: left !== null, agendSameProcess: now.pid === pidThen && now.running, agendAnswers: now.answers });
    note("after the removal: the package's private folder", existsSync(privateRoot) ? tree(privateRoot, 2).slice(0, 40) : "gone");
    note("after the removal: AgEnD's home, which was outside the package", { lock: lock() === null ? "gone" : "still there", home: names(home) });
    note("after the removal: the command-line names", names(aliases).filter(name => /agend/i.test(name)));
    check("the package is removed", left === null, left);
    // The same home now holds the lock of a process that Windows ended with the package. The package is installed once
    // more and AgEnD started on that home, from inside it; then AgEnD's own stop, which must leave no lock.
    const back = appx(`Add-AppxPackage -Path '${packages["0.0.2.0"]}'`), reinstalled = installedNow();
    if (reinstalled !== null && nodeHasName) {
      writeSettings(reinstalled.location);
      const recovered = await startAgend(reinstalled.location);
      now = await agendNow();
      check("after the removal: installed again, AgEnD starts on the same home over the leftover lock", now.running && now.answers, { windows: back, how: recovered, ...now });
      const stopped = await startByAlias(NODE_ALIAS, [paths(reinstalled.location).entry, "fleet", "stop", "--yes"], runtimeEnv(reinstalled.location), true);
      await sleep(3000);
      now = await agendNow();
      check("and AgEnD's own stop, from inside the package, ends it cleanly: no process, no answer, no lock", stopped.code === 0 && !now.running && !now.answers && lock() === null, { exit: stopped.code, how: stopped.how, running: now.running, answers: now.answers, lock: lock() === null ? "gone" : "still there" });
    } else note("after the removal: the start on the leftover lock was not tried", { windows: back, installed: reinstalled !== null, nodeHasName });
  }
  exit = checks.every(entry => entry.ok) ? 0 : 1;
} catch (error) {
  check("the run reached its end", false, String(error?.message ?? error).slice(0, 500));
} finally {
  // Whatever happened: no AgEnD of this run is left, the package is gone, and the certificate is out of both stores.
  const held = lock();
  if (held && alive(held.pid)) { try { process.kill(held.pid); } catch { /* gone */ } }
  const still = installedNow();
  if (still !== null) console.log(`clean-up: ${appx(`Remove-AppxPackage -Package '${still.fullName}'`)}`);
  if (thumbprint !== "") {
    const gone = ps(`Remove-Item 'Cert:\\CurrentUser\\My\\${thumbprint}' -DeleteKey -ErrorAction SilentlyContinue; Remove-Item 'Cert:\\LocalMachine\\TrustedPeople\\${thumbprint}' -ErrorAction SilentlyContinue; "$(Test-Path 'Cert:\\CurrentUser\\My\\${thumbprint}') $(Test-Path 'Cert:\\LocalMachine\\TrustedPeople\\${thumbprint}')"`);
    check("the certificate and its key are removed from both stores", gone.out.trim().endsWith("False False"), { answer: gone.out.slice(-60) });
  }
  // AgEnD's own logs help to explain a failure. Its home (token, databases) is never kept; the token is cut from what is.
  let token = ""; try { token = readFileSync(join(home, "web.token"), "utf8").trim(); } catch { /* never started */ }
  if (token.length >= 16) secrets.add(token);
  for (const name of ["daemon.log", "fleet.log", "fleet-fatal.log"]) { try { writeFileSync(join(out, "logs", `agend-${name}`), readFileSync(join(home, name), "utf8")); } catch { /* not written */ } }
  let cut = 0;
  const kept = dir => names(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? kept(path) : [path]; });
  for (const file of kept(out)) { const bytes = readFileSync(file); if ([...secrets].some(secret => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le")))) { rmSync(file, { force: true }); cut += 1; } }
  check("no kept file holds AgEnD's web token, a sign-in code or a session's cookie", cut === 0, { deleted: cut });
  if (!checks.every(entry => entry.ok)) exit = 1;
  const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
  // The result is written after that search, so the same values are taken out of it here.
  writeFileSync(join(out, "result.json"), `${[...secrets].reduce((text, secret) => text.replaceAll(secret, "[removed]"), JSON.stringify({ ok: exit === 0, part: PART, total: checks.length, failed, notes, checks }, null, 2))}\n`);
  console.log(`RESULT: ${exit === 0 ? "PASS" : "FAIL"} (${checks.length - failed.length}/${checks.length})`);
  try { rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch { console.log("the work folder could not be removed"); }
}
process.exit(exit);
