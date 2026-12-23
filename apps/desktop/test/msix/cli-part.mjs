// S-487, the second step: AI CLIs and an agent, from inside the MSIX package. Called by run.mjs (MSIX_PART=cli) once the
// package is installed; run.mjs still removes the package and the certificate at the end.
//
// The questions:
//   1. Where does a new file land when a program of the package writes it, and when a program OUTSIDE the package that
//      a program of the package started writes it? Which package does Windows count such a child in?
//   2. A Claude Code that was installed outside before (a stand-in, in the real %APPDATA%\npm): does AgEnD, inside the
//      package, find it, and does an agent with it answer twice?
//   3. The pinned Claude Code, installed by npm from inside the package: where do its files land, can a program outside
//      see and start them, does AgEnD find it, and does it say that nobody is signed in?
//   4. Where would a sign-in land: what the real Claude Code writes with no CLAUDE_CONFIG_DIR.
// The last step (MSIX_PART=profile) runs the same with the CLIs in a folder of AgEnD's own in the profile
// (%USERPROFILE%\.agend\cli), and adds two things: the mixed case (an older Claude Code of the person's own in the
// real %APPDATA%\npm, updated by npm from inside), and AgEnD's own installer run from inside the package.
// No account, no model, no sign-in anywhere. Windows' credential store is never looked at, and no file of Claude Code's
// own folder is opened: only names are listed.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The same two archives, by the same SHA-512, as the test folder's script pins (apps/desktop/scripts/make-test-folder.mjs).
const PINNED = [
  { name: "@anthropic-ai/claude-code", file: "claude-code-2.1.355.tgz", sha512: "pVYyxY3/t1TRy3PUW27VN7BQQTxDF6xJpaApE7m8TeQk7RIkiV5nhphw34wNvCNYVG++xEDzLnfuy0E6x47pIA==" },
  { name: "@anthropic-ai/claude-code-win32-x64", file: "claude-code-win32-x64-2.1.355.tgz", sha512: "at4E9QCpyNIKHVGQaMSfF/vRqMBvYmGGJvbS3QCBhNERi7WD8ACch9WwEgA2im2AQBnBM/UJ+8gC/aQT1yETkA==" },
];

export function helpers(ctx) {
  const { sleep, work, scratch, home, out, base, pkg, NODE_ALIAS, startByAlias, paths, runtimeEnv, identityOf, appx, installedNow, health, agendNow, secrets, desktop } = ctx;
  // Everything said here goes through the same sieve: no sign-in code, cookie or token reaches the log or the result.
  const hide = secret => { if (secret?.length >= 8) secrets.add(secret); return secret; };
  const scrub = text => [...secrets].reduce((clean, secret) => clean.replaceAll(secret, "[removed]"), String(text));
  const clean = value => value === undefined ? undefined : JSON.parse(scrub(JSON.stringify(value)));
  const check = (name, ok, info) => ctx.check(name, ok, clean(info));
  const note = (what, value) => ctx.note(what, clean(value));
  const must = (ok, message) => { if (!ok) throw new Error(message); };
  /** One group of steps. A fault in it is one failed check with its reason, and the groups after it still run. */
  const group = async (name, steps) => { try { await steps(); } catch (error) { check(`${name}: ran to its end`, false, { error: scrub(String(error?.message ?? error)).slice(0, 700) }); } };

  const real = { roaming: process.env.APPDATA, local: process.env.LOCALAPPDATA, profile: process.env.USERPROFILE };
  const privateRoot = join(real.local, "Packages", pkg.familyName);
  const priv = { roaming: join(privateRoot, "LocalCache", "Roaming"), local: join(privateRoot, "LocalCache", "Local") };
  /** The place inside the package's private folder that stands for a path under AppData; null for a path elsewhere. */
  const twin = path => { const low = path.toLowerCase(); for (const kind of ["roaming", "local"]) if (low.startsWith(`${real[kind].toLowerCase()}\\`)) return join(priv[kind], path.slice(real[kind].length + 1)); return null; };
  /** Seen by this runner, which is outside the package: where a path's file really is. */
  const landed = path => { const there = existsSync(path), other = twin(path), inPrivate = other !== null && existsSync(other); return there && inPrivate ? "both the real place and the package's private place" : there ? "the real place" : inPrivate ? "the package's private place" : "nowhere"; };
  /** A path as it may be printed: the three personal folders by their names. */
  const shown = text => String(text).replaceAll(privateRoot, "<private>").replaceAll(real.roaming, "%APPDATA%").replaceAll(real.local, "%LOCALAPPDATA%").replaceAll(real.profile, "%USERPROFILE%").replaceAll(pkg.location, "<package>").replaceAll(work, "<work>");
  const names = dir => { try { return readdirSync(dir); } catch { return []; } };
  /** Every file and folder under a folder, as paths from it; names only, nothing is opened. */
  const under = (dir, depth = 4) => { try { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? [`${entry.name}\\`, ...(depth > 1 ? under(join(dir, entry.name), depth - 1).map(inner => `${entry.name}\\${inner}`) : [])] : [entry.name]); } catch { return []; } };

  // ── The helper, run by the package's Node ("inside") or by this runner's Node ("outside") ──
  const jobs = join(work, "jobs"), helper = join(work, "inside.cjs");
  mkdirSync(jobs, { recursive: true });
  copyFileSync(join(desktop, "test", "msix", "inside.cjs"), helper);
  const sys = process.env.SystemRoot ?? "C:\\Windows";
  const insideEnv = (first = [], more = {}) => { const env = runtimeEnv(pkg.location); return { ...env, PATH: [...first, env.PATH].join(";"), ...more }; };
  let jobNo = 0;
  const inside = async (spec, env = insideEnv()) => {
    jobNo += 1;
    const file = join(jobs, `job-${jobNo}.json`), answer = join(jobs, `answer-${jobNo}.json`);
    writeFileSync(file, JSON.stringify({ ...spec, answer }));
    const ran = await startByAlias(NODE_ALIAS, [helper, file], env, true);
    try { return JSON.parse(readFileSync(answer, "utf8")); } catch { return { error: `the helper left no answer (${ran.how}, exit ${ran.code})`, log: scrub(ran.log).slice(0, 400) }; }
  };
  /** Runs a program from inside the package with its input held open, and asks Windows which package it counts that process in. */
  const countedIn = async (file, args, env = insideEnv()) => {
    const tag = randomBytes(4).toString("hex"), pidFile = join(jobs, `pid-${tag}.txt`), releaseFile = join(jobs, `release-${tag}.txt`);
    const running = inside({ op: "run", file, args, hold: { pidFile, releaseFile }, timeoutMs: 45_000 }, env);
    let answer = "the program was never started";
    for (let i = 0; i < 100 && !existsSync(pidFile); i += 1) await sleep(200);
    if (existsSync(pidFile)) { const pid = Number(readFileSync(pidFile, "utf8")); answer = identityOf(pid); }
    writeFileSync(releaseFile, "");
    const ended = await running;
    return { package: answer, ended: ended.started === false ? `not started: ${ended.why}` : `exit ${ended.code ?? ended.signal}` };
  };

  /** What a program gets that this runner starts OUTSIDE the package, as a person's terminal would: Windows, the profile's folders, and nothing of the job's own environment. */
  const outsideEnv = (first = []) => ({ PATH: [...first, join(sys, "System32"), sys].join(";"), SystemRoot: sys, SystemDrive: process.env.SystemDrive ?? "C:", windir: sys, ComSpec: process.env.ComSpec ?? join(sys, "System32", "cmd.exe"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD", USERPROFILE: real.profile, USERNAME: process.env.USERNAME ?? "", APPDATA: real.roaming, LOCALAPPDATA: real.local, TEMP: process.env.TEMP ?? "", TMP: process.env.TMP ?? "", DISABLE_AUTOUPDATER: "1" });
  return { hide, scrub, check, note, must, group, real, privateRoot, priv, twin, landed, shown, names, under, jobs, helper, sys, insideEnv, outsideEnv, inside, countedIn };
}

export async function cliPart(ctx) {
  const { sleep, work, scratch, home, out, base, pkg, NODE_ALIAS, startByAlias, paths, identityOf, appx, installedNow, health, agendNow, desktop } = ctx;
  const { hide, scrub, check, note, must, group, real, privateRoot, priv, twin, landed, shown, names, under, jobs, helper, sys, insideEnv, outsideEnv, inside, countedIn } = helpers(ctx);
  /** The last step ("profile"): the CLIs in a folder of AgEnD's own in the profile, outside AppData. Otherwise ("cli"): in %APPDATA%\\npm, as a person's `npm install -g` puts them. */
  const profile = ctx.PART === "profile";
  // Before anything of this part runs. Names only.
  const claudeDir = join(real.profile, ".claude"), claudeJson = join(real.profile, ".claude.json");
  const atStart = { dir: under(claudeDir), json: existsSync(claudeJson), roaming: names(real.roaming), local: names(real.local), privateRoaming: under(priv.roaming, 2), privateLocal: under(priv.local, 2) };

  const probes = [join(real.roaming, "agend-msix-probe"), join(real.local, "agend-msix-probe"), join(real.profile, ".agend-msix-probe")];
  const outsideNode = process.execPath;
  const placed = [];   // what this run puts into the real profile, and takes away again at the end

  // ── 1. Where new files land ──
  if (!profile) await group("where new files land", async () => {
    placed.push(...probes);
    const first = await inside({ op: "write", paths: probes.map(dir => join(dir, "by-the-packaged-node.txt")) });
    note("a new file written by the package's Node: what the program was told, and where the file is", probes.map((dir, i) => ({ at: shown(dir), written: first[i]?.written ?? first.error, lands: landed(join(dir, "by-the-packaged-node.txt")) })));
    // A program whose file is outside the package (this runner's Node), started by the package's Node.
    const inner = join(jobs, "child-write.json"), innerAnswer = join(jobs, "child-write-answer.json");
    writeFileSync(inner, JSON.stringify({ op: "write", paths: probes.map(dir => join(dir, "by-an-outside-program.txt")), answer: innerAnswer }));
    const child = await inside({ op: "run", file: outsideNode, args: [helper, inner] });
    let wrote = []; try { wrote = JSON.parse(readFileSync(innerAnswer, "utf8")); } catch { /* it said nothing */ }
    note("a new file written by a program outside the package that the package's Node started", probes.map((dir, i) => ({ at: shown(dir), written: wrote[i]?.written ?? `no answer (exit ${child.code})`, lands: landed(join(dir, "by-an-outside-program.txt")) })));
    note("that outside program: which package Windows counts its process in", await countedIn(outsideNode, ["-e", "process.stdin.resume()"]));
    note("for comparison, the package's own Node started the same way", await countedIn(paths(pkg.location).node, ["-e", "process.stdin.resume()"]));
    // A file that is in the real AppData already: is it changed where it is?
    const old = join(probes[0], "made-outside-first.txt");
    mkdirSync(probes[0], { recursive: true }); writeFileSync(old, "outside\n");
    const over = await inside({ op: "write", paths: [old], text: "inside\n" });
    let now = ""; try { now = readFileSync(old, "utf8").trim(); } catch { now = "(gone)"; }
    note("a file made outside in the real %APPDATA% and then written again from inside", { written: over[0]?.written ?? over.error, theRealFileNowSays: now, alsoInThePrivatePlace: existsSync(twin(old)) });
    const profile = [landed(join(probes[2], "by-the-packaged-node.txt")), landed(join(probes[2], "by-an-outside-program.txt"))];
    check("a new file under the profile folder, outside AppData, lands in the real place, whichever of the two wrote it", profile.every(where => where === "the real place"), profile);
  });

  // ── AgEnD, inside the package, with %APPDATA%\npm first on its PATH ──
  const npmReal = join(real.roaming, "npm"), npmWasThere = existsSync(npmReal);
  // The folder of AgEnD's own for CLIs in the last step: in the profile, outside AppData, and not under Desktop or
  // Documents (OneDrive may hold those). npm's "global" folder is one below it; AgEnD's own installer uses it directly.
  const cliRoot = join(real.profile, ".agend", "cli");
  const prefix = profile ? join(cliRoot, "npm") : npmReal, prefixWasThere = existsSync(prefix);
  const place = profile ? "%USERPROFILE%\\.agend\\cli\\npm" : "the real %APPDATA%\\npm";
  const workDir = join(scratch, "cli-work");
  mkdirSync(workDir, { recursive: true });
  const agendEnv = insideEnv([prefix], profile ? { AGEND_MANAGED_CLI_ROOT: cliRoot } : {});
  const ask = (path, init = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });
  let call = null;
  const startAgend = async () => {
    if ((await health()).startupComplete !== true) {
      const ran = await startByAlias(NODE_ALIAS, [paths(pkg.location).entry, "fleet", "start"], agendEnv, false);
      let up = false;
      for (let i = 0; i < 60 && !up; i += 1) { await sleep(2000); up = (await health()).startupComplete === true; }
      must(up, `AgEnD did not come up (${ran.how})`);
    }
    // A session as a browser gets one: a one-time code, exchanged for a cookie and the CSRF value every write must carry.
    const token = hide(readFileSync(join(home, "web.token"), "utf8").trim());
    const issued = await ask("/auth/issue-code", { method: "POST", headers: { "X-Agend-Token": token } });
    must(issued.ok, `sign-in code refused: ${issued.status}`);
    const code = hide((await issued.json()).code); hide(code.replaceAll("-", ""));
    const login = await ask("/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ code }) });
    must(login.ok, `sign-in refused: ${login.status}`);
    const cookies = login.headers.getSetCookie().map(c => c.split(";")[0]);
    for (const c of cookies) { const value = hide(c.slice(c.indexOf("=") + 1)); hide(decodeURIComponent(value)); }
    const csrf = hide((await login.json()).csrf); must(csrf, "the sign-in gave no CSRF value");
    const cookie = cookies.join("; ");
    call = async (method, path, body, ms = 60_000) => {
      const answer = await ask(path, { method, headers: { Cookie: cookie, ...(body ? { Origin: base, "X-Agend-CSRF": csrf, "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, ms)) });
      const value = await answer.json().catch(() => ({}));
      must(answer.ok, `${method} ${path.replace(/[0-9a-f-]{36}/g, "<id>")}: ${answer.status} ${scrub(String(value.error ?? "")).slice(0, 300)}`);
      return value;
    };
  };
  const claudeAsAgendSeesIt = async () => { const { clis } = await call("POST", "/ui/windows-cli/probe", { force: true }, 120_000); return clis.find(cli => cli.id === "claude-code") ?? null; };
  const facts = found => found === null ? "not in the list" : { path: found.path ? shown(found.path) : null, runnable: found.runnable, reason: found.reason, version: found.version, signedIn: found.authenticated, readOnly: found.readOnlySupport };
  /** The form's body for a Windows agent on "Run once per message (default)". */
  const formBody = (name, directory) => ({ runtime: "windows", topic_name: name, backend: "claude-code", directory, description: "", systemPrompt: "", sandbox: "read-only" });
  /** Makes an agent as the dashboard's form does, and follows the request as its page does (202 with a pending change, then "applied"). */
  const createAsTheForm = async body => {
    const first = await call("POST", "/ui/instances", body);
    if (typeof first.name === "string" && first.name) return first.name;
    const id = first.pending_change?.id;
    must(first.result === "pending_confirmation" && typeof id === "string" && id, `the create call gave neither an agent nor a pending change: ${Object.keys(first).join(",")}`);
    let view = first.pending_change;
    const until = Date.now() + 60_000;
    while (view.state === "pending" || view.state === "applying") { must(Date.now() < until, "the change was not final after 60 s"); await sleep(250); view = await call("GET", `/api/settings/pending/${encodeURIComponent(id)}`); }
    must(view.state === "applied", `the change ended as ${JSON.stringify({ state: view.state, reason_code: view.outcome?.reason_code, message: view.outcome?.message })}`);
    const name = view.outcome?.result?.name;
    must(typeof name === "string" && name, "the applied change named no agent");
    return name;
  };
  /** One message to an agent, whatever comes of it. */
  const turnOf = async (name, prompt) => {
    const at = `/ui/instances/${encodeURIComponent(name)}`, requestId = randomUUID(), until = Date.now() + 90_000, left = () => until - Date.now();
    try { await call("POST", `${at}/messages`, { requestId, prompt }, left()); } catch (error) { return { accepted: false, said: `the message was not accepted: ${String(error.message)}` }; }
    for (;;) {
      const { agent } = await call("GET", at, undefined, left()), turn = agent.turns.find(t => t.id === requestId);
      must(left() > 0, `the turn did not end within 90 s (${turn?.status ?? "not started"})`);
      if (turn?.finishedAt) return { accepted: true, status: turn.status, output: String(turn.output ?? ""), threadId: agent.threadId,
        said: `turn ${turn.status}; error: ${JSON.stringify(scrub(String(turn.error ?? "")).slice(0, 400))}; output: ${JSON.stringify(scrub(String(turn.output ?? "")).slice(0, 400))}` };
      await sleep(250);
    }
  };

  /** The two pinned archives, fetched and compared once; and the SHA-256 of the program in the platform one. */
  let fetched = null;
  const pinnedArchives = () => fetched ??= (async () => {
    const dir = join(work, "claude-pinned"), reference = join(dir, "reference");
    mkdirSync(reference, { recursive: true });
    for (const pinned of PINNED) {
      const answer = await fetch(`https://registry.npmjs.org/${pinned.name}/-/${pinned.file}`, { redirect: "error", signal: AbortSignal.timeout(600_000) });
      must(answer.ok, `${pinned.file} could not be downloaded: ${answer.status}`);
      const bytes = Buffer.from(await answer.arrayBuffer());
      must(createHash("sha512").update(bytes).digest("base64") === pinned.sha512, `${pinned.file} is not the pinned file; nothing was installed or started`);
      writeFileSync(join(dir, pinned.file), bytes);
    }
    // The program we expect npm to end up with: the one in the pinned platform archive.
    const tar = spawnSync(join(sys, "System32", "tar.exe"), ["-xzf", join(dir, PINNED[1].file), "-C", reference], { timeout: 300_000, windowsHide: true, stdio: "ignore" });
    must(tar.status === 0 && existsSync(join(reference, "package", "claude.exe")), `the pinned platform archive could not be unpacked (${tar.status})`);
    const expected = createHash("sha256").update(readFileSync(join(reference, "package", "claude.exe"))).digest("hex");
    return { dir, expected };
  })();

  // ── The mixed case (last step only): the person has an older Claude Code in the real %APPDATA%\npm, and npm updates it ──
  // Done twice with the same npm, the same archive and the same flags: once by a Node outside the package, once by
  // the package's Node. Only what differs between the two is the package's doing. (npm's install script is off in
  // both, as in AgEnD's own installer; in 2.1.355 the package's bin\claude.exe is a placeholder until that script
  // replaces it, so a `claude` that no longer starts afterwards may be the flag's doing and not the package's.)
  // AgEnD is not running here.
  const mixedCase = from => group(`an older Claude Code in the real %APPDATA%\\npm, updated by npm from ${from} the package`, async () => {
    const old = join(npmReal, "node_modules", "@anthropic-ai", "claude-code"), shim = join(npmReal, "claude.cmd");
    must(!existsSync(shim) && !existsSync(old), "there is a Claude Code in %APPDATA%\\npm already; nothing was put there");
    mkdirSync(old, { recursive: true });
    const mine = [shim, old, ...(existsSync(npmReal) && names(npmReal).length === 1 && !npmWasThere ? [npmReal] : [])];
    placed.push(...mine);
    // As npm lays out a package whose program is a script: claude.cmd runs Node on the package's cli.js.
    writeFileSync(shim, '@ECHO off\r\nnode "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
    writeFileSync(join(old, "cli.js"), 'console.log("0.0.1 (an older Claude Code of the person\'s own: a stand-in)");\n');
    writeFileSync(join(old, "package.json"), `${JSON.stringify({ name: "@anthropic-ai/claude-code", version: "0.0.1", bin: { claude: "cli.js" } })}\n`);
    /** `claude --version` as the person's own terminal runs it: outside the package, through claude.cmd. */
    const asThePerson = () => { const ran = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", shim, "--version"], { env: outsideEnv([dirname(process.execPath)]), encoding: "utf8", timeout: 60_000, windowsHide: true }); return { exit: ran.status ?? ran.error?.code ?? null, says: shown(`${ran.stdout ?? ""} ${ran.stderr ?? ""}`.replace(/\s+/g, " ").trim()).slice(0, 260) }; };
    const before = asThePerson();
    must(before.exit === 0 && before.says.includes("0.0.1"), `the older one does not start from a terminal outside to begin with: ${JSON.stringify(before)}`);
    const { dir, expected } = await pinnedArchives();
    const node = paths(pkg.location).node, npmCli = join(pkg.location, "node", "node_modules", "npm", "bin", "npm-cli.js");
    const settings = { npm_config_prefix: npmReal, npm_config_cache: join(work, "npm-cache"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_registry: "https://registry.npmjs.org/", npm_config_ignore_scripts: "true" };
    const npmArgs = [npmCli, "install", "-g", "--ignore-scripts", "--no-audit", "--no-fund", join(dir, PINNED[0].file)];
    let installed;
    if (from === "inside") installed = await inside({ op: "run", file: node, args: npmArgs, timeoutMs: 540_000 }, insideEnv([npmReal], settings));
    else { const ran = spawnSync(process.execPath, npmArgs, { env: { ...outsideEnv([dirname(process.execPath), npmReal]), ...settings }, encoding: "utf8", timeout: 540_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }); installed = { code: ran.status, stdout: ran.stdout, stderr: ran.stderr, why: ran.error?.code }; }
    writeFileSync(join(out, "logs", `npm-update-claude-mixed-from-${from}.log`), scrub(`${installed.stdout ?? ""}\n${installed.stderr ?? ""}\n${installed.why ?? ""}`));
    // The person's own `claude` may now reach the program npm just installed. It is started again only if that
    // program is the pinned one, compared as the one who installed it sees it; otherwise the second start is left out.
    const candidates = [join(old, "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe"), join(npmReal, "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe")];
    let sha256 = null;
    if (from === "inside") { const hashed = await inside({ op: "look", paths: candidates, hash: true }); sha256 = Array.isArray(hashed) ? hashed.find(entry => entry.kind === "file")?.sha256 ?? null : null; }
    else { const found = candidates.find(path => existsSync(path)); sha256 = found === undefined ? null : createHash("sha256").update(readFileSync(found)).digest("hex"); }
    const after = sha256 === expected ? asThePerson() : { exit: null, says: sha256 === null ? "not started: no new program was found to compare" : "not started: the installed program is not the pinned one" };
    // The placeholder of the package, started by itself: what does it say when the install script has not replaced it?
    const placeholder = join(old, "bin", "claude.exe");
    let shimNow = ""; try { shimNow = readFileSync(shim, "utf8"); } catch { shimNow = "(gone)"; }
    let placeholderBytes = null; try { placeholderBytes = statSync(placeholder).size; } catch { /* not in the real place */ }
    note(`the mixed case, npm from ${from}: what npm said`, { exit: installed.code ?? installed.why, last: String(installed.stderr ?? "").trim().split(/\r?\n/).slice(-3) });
    note(`the mixed case, npm from ${from}: where each file is afterwards, seen from outside the package`, {
      "claude.cmd": landed(shim), "the real claude.cmd now runs": /bin\\claude\.exe/.test(shimNow) ? "the new package's bin\\claude.exe" : /cli\.js/.test(shimNow) ? "the old cli.js, as before" : "something else",
      "the old cli.js": landed(join(old, "cli.js")), "package.json": landed(join(old, "package.json")), "the new bin\\claude.exe": landed(placeholder), "bin\\claude.exe in the real place, bytes": placeholderBytes,
      "the new platform program": landed(candidates[0]), "the real folder, three levels": under(npmReal, 3).slice(0, 30), "the private place, three levels": under(join(priv.roaming, "npm"), 3).slice(0, 30) });
    note(`the mixed case, npm from ${from}: the person's own \`claude --version\` in a terminal outside, before and after`, { before, after, stillStarts: after.exit === 0, stillTheirOwnVersion: after.says.includes("0.0.1") });
    // Both halves go again, and only what this group put there: npm's three command files and the one package, as
    // the package sees them and as they really are. Nothing else in %APPDATA%\npm is touched, on either side.
    // The platform package too, should npm have put it beside the main one instead of inside it.
    const ours = [join(npmReal, "claude"), join(npmReal, "claude.cmd"), join(npmReal, "claude.ps1"), old, join(npmReal, "node_modules", "@anthropic-ai", "claude-code-win32-x64")];
    await inside({ op: "run", file: node, args: ["-e", "for (const path of process.argv.slice(1)) require('node:fs').rmSync(path, { recursive: true, force: true })", ...ours] });
    for (const path of ours) rmSync(path, { recursive: true, force: true });
    return { before, after };
  });
  if (profile) { await mixedCase("outside"); await mixedCase("inside"); }

  // ── 2. A Claude Code installed outside before: a stand-in in the real %APPDATA%\npm, laid out as npm lays one out ──
  let recordedArgs = null;
  await group("a Claude Code installed outside before", async () => {
    const standIn = join(prefix, "node_modules", "@anthropic-ai", "claude-code"), shim = join(prefix, "claude.cmd"), nodeBeside = join(prefix, "node.exe");
    must(!existsSync(shim) && !existsSync(standIn), "this machine has a Claude Code in that folder already; nothing was put there");
    mkdirSync(standIn, { recursive: true });
    placed.push(shim, standIn, ...(existsSync(nodeBeside) ? [] : [nodeBeside]), ...(prefixWasThere ? [] : [prefix]));
    writeFileSync(shim, '@ECHO off\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
    copyFileSync(join(desktop, "test", "msix", "stand-in-claude.cjs"), join(standIn, "cli.js"));
    if (!existsSync(nodeBeside)) copyFileSync(outsideNode, nodeBeside);
    // Its two records are made here, outside, so that they are real files before anything inside writes to them.
    const startedWith = join(standIn, "started-with.jsonl"), pids = join(standIn, "pids.jsonl");
    writeFileSync(startedWith, ""); writeFileSync(pids, "");
    /** A record's lines, from the real file and from its private twin, whichever has them. */
    const lines = file => [file, twin(file)].flatMap(path => { try { return readFileSync(path, "utf8").split("\n").filter(Boolean).map(text => JSON.parse(text)); } catch { return []; } });

    await startAgend();
    note("AgEnD for this part: which package Windows counts its process in", (await agendNow()).package);
    const found = await claudeAsAgendSeesIt();
    check(`AgEnD, inside the package, finds a Claude Code that was installed outside before (in ${place}) and calls it usable`, found !== null && Boolean(found.path) && found.runnable === true, facts(found));

    const name = await createAsTheForm(formBody("Claude outside", workDir));
    const say = async expected => { const marker = `marker-${randomBytes(4).toString("hex")}`, turn = await turnOf(name, `Please answer with ${marker}.`); must(turn.accepted && turn.status === "completed" && turn.output.includes(`${expected} ${marker}`), turn.said); return turn.threadId; };
    const one = await say("new conversation"), two = await say("same conversation");
    const started = lines(startedWith).filter(args => args.includes("--print"));
    check("an agent with it, made as the dashboard makes it, answers twice in one conversation", Boolean(one) && one === two && started.length === 2 && started[1].includes("--resume"), { messages: started.length });
    recordedArgs = started[0] ?? null;
    note("where the stand-in's own record of its starts was written", { real: statSync(startedWith).size > 0, private: existsSync(twin(startedWith)) });

    // A third message, held for a few seconds: which package is the CLI counted in, and where do its own new files land?
    const touch = probes.map(dir => join(dir, "by-the-cli-agend-started.txt")), before = lines(pids).length;
    writeFileSync(join(standIn, "hold.json"), JSON.stringify({ ms: 9000, touch }));
    const third = turnOf(name, `Please answer with marker-${randomBytes(4).toString("hex")}.`);
    let pid = null;
    for (let i = 0; i < 60 && pid === null; i += 1) { await sleep(250); pid = lines(pids).slice(before).find(entry => entry.print === true)?.pid ?? null; }
    const counted = pid === null ? "its process number was never written" : identityOf(pid);
    const turn = await third;
    rmSync(join(standIn, "hold.json"), { force: true });
    note("the CLI that AgEnD started for a message: which package Windows counts its process in", counted);
    note("the CLI's own new files, written while it answered", { turn: turn.said.slice(0, 120), files: touch.map(path => ({ at: shown(dirname(path)), lands: landed(path) })) });
  });

  // The stand-in goes, so that the real one below is the only Claude Code there is.
  for (const path of placed.filter(path => path.toLowerCase().startsWith(prefix.toLowerCase()))) rmSync(path, { recursive: true, force: true });

  // ── 3. The pinned Claude Code, installed by npm from inside the package ──
  let exe = null;
  await group("the pinned Claude Code, installed by npm from inside the package", async () => {
    const { dir, expected } = await pinnedArchives();
    // AgEnD is stopped for the install: with this folder on its PATH, its own look for CLIs could otherwise start the
    // program before it has been compared with the pinned one. It is started again after the comparison.
    const wasRunning = (await health()).answering;
    if (wasRunning) { await startByAlias(NODE_ALIAS, [paths(pkg.location).entry, "fleet", "stop", "--yes"], agendEnv, true); await sleep(3000); call = null; must(!(await health()).answering, "AgEnD did not stop for the install"); }

    const node = paths(pkg.location).node, npmCli = join(pkg.location, "node", "node_modules", "npm", "bin", "npm-cli.js");
    must(existsSync(npmCli), "the package holds no npm beside its Node");
    const npmDefault = await inside({ op: "run", file: node, args: [npmCli, "config", "get", "prefix"] });
    note("npm inside the package: the folder it installs \"global\" packages into when nothing is set", shown(String(npmDefault.stdout ?? npmDefault.why ?? "").trim()));
    // As a person's `npm install -g` does it, into %APPDATA%\npm. The package's install script is not run (AgEnD's own
    // installer does not run it either); AgEnD takes the program from the platform package.
    const npmEnv = insideEnv([prefix], { npm_config_prefix: prefix, npm_config_cache: join(work, "npm-cache"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false",
      npm_config_registry: "https://registry.npmjs.org/", npm_config_ignore_scripts: "true" });
    const began = Date.now();
    const installed = await inside({ op: "run", file: node, args: [npmCli, "install", "-g", "--ignore-scripts", "--no-audit", "--no-fund", join(dir, PINNED[0].file)], timeoutMs: 540_000 }, npmEnv);
    writeFileSync(join(out, "logs", "npm-install-claude-inside.log"), scrub(`${installed.stdout ?? ""}\n${installed.stderr ?? ""}\n${installed.why ?? ""}`));
    const shim = join(prefix, "claude.cmd");
    const candidates = [join(prefix, "node_modules", "@anthropic-ai", "claude-code", "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe"), join(prefix, "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe")];
    const seenInside = await inside({ op: "look", paths: [shim, ...candidates], hash: true });
    const program = Array.isArray(seenInside) ? seenInside.slice(1).find(entry => entry.kind === "file") ?? null : null;
    check(`npm, started from inside the package, installs the pinned Claude Code into ${place}, as the package sees it`, installed.code === 0 && Array.isArray(seenInside) && seenInside[0].kind === "file" && program !== null,
      { exit: installed.code ?? installed.why, seconds: Math.round((Date.now() - began) / 1000), last: String(installed.stderr ?? "").trim().split(/\r?\n/).slice(-4), seen: Array.isArray(seenInside) ? seenInside.map(entry => `${shown(entry.path)}: ${entry.kind}`) : seenInside });
    must(program !== null, "no program was installed, so nothing was started");
    check("the program npm installed is the one in the pinned archive (same SHA-256)", program.sha256 === expected, { megabytes: Math.round(program.size / 1024 / 1024) });
    must(program.sha256 === expected, "the installed program is not the pinned one; it was not started");
    exe = program.path;
    if (wasRunning) await startAgend();
    note("where the files of that install are, seen from outside the package", { "the folder was there before this run": prefixWasThere, "claude.cmd": landed(shim), "the program": landed(exe), "the folder as a program outside lists it": names(prefix), "the private place": under(join(priv.roaming, "npm"), 1) });
    if (profile) check("installed into a folder in the profile outside AppData, its files are in the real place, not the package's private one", landed(shim) === "the real place" && landed(exe) === "the real place", { "claude.cmd": landed(shim), program: landed(exe) });

    // What a person would notice in their own terminal.
    const where = spawnSync(join(sys, "System32", "where.exe"), ["claude"], { env: outsideEnv([prefix]), encoding: "utf8", timeout: 30_000, windowsHide: true });
    note("a terminal outside the package, with that folder on its PATH: `where claude`", { exit: where.status, says: shown(`${where.stdout ?? ""} ${where.stderr ?? ""}`.replace(/\s+/g, " ").trim()).slice(0, 300) });
    if (profile) {
      const direct = spawnSync(exe, ["--version"], { env: outsideEnv(), encoding: "utf8", timeout: 60_000, windowsHide: true });
      check("a terminal outside the package finds it and starts it by its path", where.status === 0 && direct.status === 0 && /\d+\.\d+\.\d+/.test(String(direct.stdout)), { where: where.status, exit: direct.status ?? direct.error?.code, says: String(direct.stdout ?? "").trim().slice(0, 80) });
    }
    const privateExe = twin(exe);
    if (privateExe === null) { /* not under AppData: there is no private place for it */ }
    else if (existsSync(privateExe)) {
      const direct = spawnSync(privateExe, ["--version"], { env: outsideEnv(), encoding: "utf8", timeout: 60_000, windowsHide: true });
      note("a program outside the package starts it by its path in the private place", { exit: direct.status ?? direct.error?.code, says: `${direct.stdout ?? ""} ${direct.stderr ?? ""}`.replace(/\s+/g, " ").trim().slice(0, 200) });
    } else note("a program outside the package starts it by its path in the private place", "not tried: it is not in the private place");
    const version = await inside({ op: "run", file: exe, args: ["--version"], env: { DISABLE_AUTOUPDATER: "1" } });
    check("a program of the package starts it", version.started === true && version.code === 0 && /\d+\.\d+\.\d+/.test(String(version.stdout)), { exit: version.code ?? version.why, says: String(version.stdout ?? "").trim().slice(0, 120) });
    note("it, started from inside with its input held open: which package Windows counts its process in", await countedIn(exe, ["--print", "--input-format", "text"]));

    if (call !== null) {
      // Found, by its version, and not signed in: AgEnD then asks for a sign-in before it runs a task, which is right.
      const found = await claudeAsAgendSeesIt();
      check("AgEnD, inside the package, finds the Claude Code that npm installed from inside: its version, nobody signed in, and it asks for a sign-in",
        found !== null && Boolean(found.path) && String(found.version).includes("2.1.355") && found.authenticated === false && found.runnable === false && /Sign in to this Windows CLI/.test(String(found.reason)), facts(found));
    } else note("AgEnD and the Claude Code installed from inside", "not asked: AgEnD was not running");
  });

  // ── AgEnD's own installer (last step only): from outside the package for comparison, then from inside ──
  // In the fifth run it gave up after 10 s from inside: "could not lock its Runtime install folder". Its lock needs
  // AgEnD's look at its own process (a PowerShell question with a limit of 10 s), so that look is timed here three
  // times before each try, and the lock is tried by itself too. The same from a Node outside the package tells
  // whether the package is the cause or this machine's slow answer.
  let managedExe = null;
  if (profile) await group("AgEnD's own installer, from outside the package and from inside", async () => {
    const script = join(work, "own-installer.mjs"), dist = join(pkg.location, "agend", "dist");
    must(existsSync(join(dist, "runtime-cli-install.js")) && existsSync(join(dist, "runtime-update-lock.js")), "the package holds no installer module");
    // The call the Runtime makes for "Install" in the dashboard, with the folder named by this run: its own pin, its
    // own integrity and signature checks, and its pointer file written last.
    writeFileSync(script, `import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [dist, root] = process.argv.slice(2);
const load = name => import(pathToFileURL(join(dist, name)).href);
const locks = await load("runtime-update-lock.js"), installer = await load("runtime-cli-install.js");
const said = { looks: [], lockAlone: null, tries: [], pin: installer.INSTALLABLE_CLIS["claude-code"].version };
for (let i = 0; i < 3; i += 1) { const at = Date.now(); const seen = await locks.observeRuntimeProcess(process.pid); said.looks.push({ state: seen.state, ms: Date.now() - at }); }
mkdirSync(root, { recursive: true });
try { const at = Date.now(); const lock = await locks.acquireRuntimeInstallLock(root, { type: "installer" }); lock.release(); said.lockAlone = { ok: true, ms: Date.now() - at }; }
catch (error) { said.lockAlone = { ok: false, reason: error?.reason ?? null, message: String(error?.message ?? error).slice(0, 200) }; }
for (let i = 0; i < 2 && !said.tries.some(tried => tried.ok); i += 1) {
  const steps = [], at = Date.now();
  try { const done = await installer.installManagedCli("claude-code", { root, report: step => steps.push(step) }); said.tries.push({ ok: true, version: done.version, command: done.command, steps, seconds: Math.round((Date.now() - at) / 1000) }); }
  catch (error) { said.tries.push({ ok: false, reason: error?.reason ?? null, message: String(error?.message ?? error).slice(0, 300), steps, seconds: Math.round((Date.now() - at) / 1000) }); }
}
console.log("RESULT " + JSON.stringify(said));
`);
    const read = text => { try { return JSON.parse(String(text ?? "").split(/\r?\n/).filter(line => line.startsWith("RESULT ")).pop().slice(7)); } catch { return null; } };
    const brief = said => said === null ? null : { ...said, tries: said.tries.map(tried => ({ ...tried, ...(tried.command ? { command: shown(tried.command) } : {}) })) };
    // From outside: this runner's own Node (npm is beside it), into a folder of its own next to the other.
    const rootOutside = join(real.profile, ".agend", "cli-from-outside");
    const outside = spawnSync(process.execPath, [script, dist, rootOutside], { env: outsideEnv([dirname(process.execPath)]), encoding: "utf8", timeout: 900_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    const saidOutside = read(outside.stdout);
    note("AgEnD's own installer, run by a Node OUTSIDE the package (for comparison): its looks at its own process, the lock by itself, and each try", brief(saidOutside) ?? { exit: outside.status ?? outside.error?.code, output: scrub(`${outside.stdout ?? ""} ${outside.stderr ?? ""}`).replace(/\s+/g, " ").trim().slice(0, 500) });
    // From inside: the package's Node, into the folder AgEnD is told about.
    const ran = await inside({ op: "run", file: paths(pkg.location).node, args: [script, dist, cliRoot], timeoutMs: 590_000 }, insideEnv([prefix]));
    const said = read(ran.stdout), done = said?.tries.find(tried => tried.ok) ?? null;
    note("AgEnD's own installer, run by the package's Node, from INSIDE: the same", brief(said) ?? { exit: ran.code ?? ran.why, output: scrub(`${ran.stdout ?? ""} ${ran.stderr ?? ""}`).replace(/\s+/g, " ").trim().slice(0, 500) });
    const outsideDone = saidOutside?.tries.find(tried => tried.ok) ?? null;
    note("AgEnD's own installer: inside against outside", { "from outside": outsideDone !== null ? "installed" : saidOutside === null ? "no answer" : `failed: ${saidOutside.tries.at(-1)?.message}`, "from inside": done !== null ? "installed" : said === null ? "no answer" : `failed: ${said.tries.at(-1)?.message}`,
      "its look at its own process, slowest of three, ms": { outside: saidOutside === null ? null : Math.max(...saidOutside.looks.map(look => look.ms)), inside: said === null ? null : Math.max(...said.looks.map(look => look.ms)) } });
    check("AgEnD's own installer, started from inside the package, installs its pinned Claude Code into %USERPROFILE%\\.agend\\cli, verified, in the real place",
      done !== null && existsSync(done.command) && landed(done.command) === "the real place", said === null ? { exit: ran.code ?? ran.why } : { tries: said.tries.map(tried => tried.ok ? "installed" : `${tried.reason}: ${tried.message}`), looks: said.looks, lockAlone: said.lockAlone });
    must(done !== null && existsSync(done.command), "nothing was installed by it from inside");
    managedExe = done.command;
    const direct = spawnSync(managedExe, ["--version"], { env: outsideEnv(), encoding: "utf8", timeout: 60_000, windowsHide: true });
    check("a terminal outside the package starts that one by its path", direct.status === 0 && String(direct.stdout).includes(done.version), { exit: direct.status ?? direct.error?.code, says: String(direct.stdout ?? "").trim().slice(0, 80) });
    if (call !== null) {
      const found = await claudeAsAgendSeesIt();
      check("AgEnD finds it through its own folder for CLIs (AGEND_MANAGED_CLI_ROOT), before anything on the PATH: that version, nobody signed in",
        found !== null && String(found.path ?? "").toLowerCase().startsWith(join(cliRoot, "claude-code").toLowerCase()) && String(found.version).includes(done.version) && found.authenticated === false, facts(found));
    } else note("AgEnD and the Claude Code its own installer put there", "not asked: AgEnD was not running");
  });

  // ── 4. The real Claude Code says that nobody is signed in; and what it writes with no CLAUDE_CONFIG_DIR ──
  if (!profile) await group("the real Claude Code with no sign-in", async () => {
    must(exe !== null, "there is no real Claude Code to start");
    const before = atStart;
    note("at the start of this part, before any Claude Code ran: %USERPROFILE%\\.claude and %USERPROFILE%\\.claude.json", { ".claude": before.dir.length === 0 ? "not there or empty" : before.dir.slice(0, 20), ".claude.json": before.json });
    // With the arguments AgEnD gave the stand-in for a first message; the path of AgEnD's own tools file is replaced by an empty one.
    const emptyTools = join(work, "no-tools.json");
    writeFileSync(emptyTools, '{"mcpServers":{}}');
    const args = recordedArgs === null ? ["--print", "--verbose", "--input-format", "text", "--output-format", "stream-json"] : recordedArgs.map((arg, at) => (recordedArgs[at - 1] === "--mcp-config" ? emptyTools : arg));
    const ran = await inside({ op: "run", file: exe, args, input: "Please answer with one word.", cwd: workDir, timeoutMs: 60_000 });
    const said = `${ran.stdout ?? ""}\n${ran.stderr ?? ""}`;
    check("the real Claude Code, started from inside the package with AgEnD's arguments and no CLAUDE_CONFIG_DIR, ends by itself and says that nobody is signed in",
      ran.started === true && ran.code !== null && !/unknown option|unknown argument|error: option|Usage: claude/i.test(said) && /log ?in|logged in|sign(ed)? ?in|authenticat|api key|credential/i.test(said),
      { arguments: recordedArgs === null ? "a short list of this run's own (AgEnD's were not recorded)" : "as AgEnD gave the stand-in", exit: ran.code ?? ran.why ?? ran.signal, says: scrub(said).replace(/\s+/g, " ").trim().slice(0, 500) });
    const status = await inside({ op: "run", file: exe, args: ["auth", "status"], timeoutMs: 60_000 });
    note("its own answer to `claude auth status`", { exit: status.code ?? status.why, says: scrub(`${status.stdout ?? ""} ${status.stderr ?? ""}`).replace(/\s+/g, " ").trim().slice(0, 300) });
    if (call !== null) {
      try { const name = await createAsTheForm(formBody("Claude real", workDir)); note("a message to an agent with the real Claude Code, nobody signed in: what the chat gets", (await turnOf(name, "Please answer with one word.")).said); }
      catch (error) { note("an agent with the real Claude Code, nobody signed in", `it was not created: ${scrub(String(error.message)).slice(0, 400)}`); }
    }
    // Names only. No file of these folders is opened.
    const after = { dir: under(claudeDir), roaming: names(real.roaming), local: names(real.local), privateRoaming: under(priv.roaming, 2), privateLocal: under(priv.local, 2) };
    const fresh = (now, then) => now.filter(name => !then.includes(name));
    note("where a sign-in would land: new names in the real %USERPROFILE%\\.claude since the start of this part", fresh(after.dir, before.dir).slice(0, 60));
    note("and beside it", { "%USERPROFILE%\\.claude.json is there now": existsSync(claudeJson), "was there before": before.json,
      "new names in the real %APPDATA%": fresh(after.roaming, before.roaming), "new names in the real %LOCALAPPDATA%": fresh(after.local, before.local),
      "new names in the private Roaming, two levels": fresh(after.privateRoaming, before.privateRoaming).filter(name => !/^(npm|agend-msix-probe)\\/.test(name)).slice(0, 40), "new names in the private Local, two levels": fresh(after.privateLocal, before.privateLocal).slice(0, 40) });
  });

  // ── 5. AgEnD stops; the package goes; what is left of the CLI ──
  await group("after the package is removed", async () => {
    if ((await health()).answering) { const stopped = await startByAlias(NODE_ALIAS, [paths(pkg.location).entry, "fleet", "stop", "--yes"], agendEnv, true); await sleep(3000); note("AgEnD's own stop before the removal", { exit: stopped.code, answers: (await health()).answering }); }
    const privateExe = exe === null ? null : twin(exe), hadPrivate = privateExe !== null && existsSync(privateExe);
    const removed = appx(`Remove-AppxPackage -Package '${pkg.fullName}'`);
    await sleep(3000);
    note("removing the package", { windows: removed, stillInstalled: installedNow() !== null });
    note("after the removal: the Claude Code that npm installed from inside", { wasInThePrivatePlace: hadPrivate, isStillInThePrivatePlace: privateExe !== null && existsSync(privateExe), "claude.cmd in its folder, seen from outside": existsSync(join(prefix, "claude.cmd")), "the private folder": existsSync(privateRoot) ? "still there" : "gone" });
    if (profile) {
      const still = exe !== null && existsSync(exe) ? spawnSync(exe, ["--version"], { env: outsideEnv(), encoding: "utf8", timeout: 60_000, windowsHide: true }) : null;
      check("after the removal the Claude Code in the profile's folder is still there and still starts", still !== null && still.status === 0, { there: exe !== null && existsSync(exe), exit: still?.status ?? null });
      if (managedExe !== null) check("and so is the one AgEnD's own installer put there", existsSync(managedExe), { there: existsSync(managedExe) });
      check("after the removal AgEnD's home in the profile is whole", existsSync(join(home, "fleet.yaml")) && names(home).length > 3, names(home).slice(0, 40));
    }
    note("after the removal: what a sign-in would have left", { "%USERPROFILE%\\.claude": existsSync(join(real.profile, ".claude")), "%USERPROFILE%\\.claude.json": existsSync(join(real.profile, ".claude.json")) });
  });

  // What this run put into the real profile goes again; the machine is thrown away after the job in any case.
  for (const path of placed) rmSync(path, { recursive: true, force: true });
}

/**
 * AgEnD's look at its own process, timed. Its install lock needs that look (`observeRuntimeProcess`: one PowerShell
 * call, `Get-Process` and `Get-CimInstance Win32_OperatingSystem`, with a limit of 10 s), and in two runs it ran into
 * the limit every time, from inside the package and from outside alike. Both of those ran with this test's small
 * environment. So here, from a Node outside the package, the same look and its two halves are timed with four
 * environments: the small one, the small one with one more variable (twice), and this machine's ordinary one
 * without anything of the job's own. With the ordinary one the installer is tried once.
 * Printed: durations, and whether an answer came. Never a variable's value, and no output of the calls.
 */
export async function lookAtOwnProcess(ctx) {
  const { work, pkg } = ctx;
  const { check, note, group, real, sys, outsideEnv } = helpers(ctx);
  await group("AgEnD's look at its own process, timed with four environments", async () => {
    const dist = join(pkg.location, "agend", "dist"), script = join(work, "look-at-own-process.mjs");
    writeFileSync(script, `import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [dist, root, install] = process.argv.slice(2);
const load = name => import(pathToFileURL(join(dist, name)).href);
const locks = await load("runtime-update-lock.js");
const said = { looks: [], lockAlone: null, installer: null };
for (let i = 0; i < 2; i += 1) { const at = Date.now(); const seen = await locks.observeRuntimeProcess(process.pid); said.looks.push({ state: seen.state, ms: Date.now() - at }); }
mkdirSync(root, { recursive: true });
try { const at = Date.now(); const lock = await locks.acquireRuntimeInstallLock(root, { type: "installer" }); lock.release(); said.lockAlone = { ok: true, ms: Date.now() - at }; }
catch (error) { said.lockAlone = { ok: false, reason: error?.reason ?? null }; }
if (install === "yes") {
  const installer = await load("runtime-cli-install.js"), steps = [], at = Date.now();
  try { const done = await installer.installManagedCli("claude-code", { root, report: step => steps.push(step) }); said.installer = { ok: true, version: done.version, steps, seconds: Math.round((Date.now() - at) / 1000) }; }
  catch (error) { said.installer = { ok: false, reason: error?.reason ?? null, message: String(error?.message ?? error).slice(0, 200), steps, seconds: Math.round((Date.now() - at) / 1000) }; }
}
console.log("RESULT " + JSON.stringify(said));
`);
    const read = text => { try { return JSON.parse(String(text ?? "").split(/\r?\n/).filter(line => line.startsWith("RESULT ")).pop().slice(7)); } catch { return null; } };
    const small = outsideEnv([dirname(process.execPath)]);
    // This machine's ordinary variables, as a program started by a person would have them: everything but what the
    // job itself added, and nothing whose name sounds like a secret.
    const ordinary = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined && !/^(GITHUB_|ACTIONS_|RUNNER_|INPUT_|npm_|AGENT_|MSIX_|AGEND_|E2E_|OUT$|CI$)|TOKEN|SECRET|PASSWORD|CREDENTIAL|_KEY$/i.test(name)));
    ordinary.DISABLE_AUTOUPDATER = "1";
    const withOne = name => { const key = Object.keys(process.env).find(candidate => candidate.toUpperCase() === name.toUpperCase()); return key === undefined ? null : { ...small, [key]: process.env[key] }; };
    const environments = [["the test's small environment", small, "no"], ["the small one and PSModulePath", withOne("PSModulePath"), "no"], ["the small one and COMPUTERNAME", withOne("COMPUTERNAME"), "no"], ["this machine's ordinary environment, without the job's own variables", ordinary, "yes"]];
    const powershell = join(sys, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    /** One PowerShell question with a limit of 60 s: did an answer come, and after how long. */
    const timed = (command, env) => { const at = Date.now(); const ran = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${command}; 'answered'`, "utf16le").toString("base64")], { env, encoding: "utf8", timeout: 60_000, windowsHide: true });
      return { answered: ran.status === 0 && String(ran.stdout).includes("answered"), ms: Date.now() - at, ...(ran.status === 0 ? {} : { ended: ran.error?.code === "ETIMEDOUT" ? "no answer within 60 s" : `exit ${ran.status}` }) }; };
    const results = {};
    for (const [label, env, install] of environments) {
      if (env === null) { results[label] = "this machine has no such variable"; continue; }
      const halves = { variables: Object.keys(env).length,
        "Get-Process for this process": timed(`$p = Get-Process -Id ${process.pid}`, env),
        "Get-CimInstance Win32_OperatingSystem": timed("$o = Get-CimInstance Win32_OperatingSystem", env),
        "the one process alone, by [wmi]": timed(`$w = [wmi]"Win32_Process.Handle='${process.pid}'"`, env) };
      const ran = spawnSync(process.execPath, [script, dist, join(real.profile, ".agend", `cli-look-${Object.keys(results).length}`), install], { env, encoding: "utf8", timeout: 900_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      const said = read(ran.stdout);
      results[label] = { ...halves, "AgEnD's own look, twice (its limit is 10 s)": said?.looks ?? `no answer (exit ${ran.status ?? ran.error?.code})`, "its install lock by itself": said?.lockAlone ?? null, ...(install === "yes" ? { "its installer, once": said?.installer ?? null } : {}) };
      note(`AgEnD's look at its own process, with ${label}`, results[label]);
    }
    const answers = label => typeof results[label] === "object" && Array.isArray(results[label]["AgEnD's own look, twice (its limit is 10 s)"]) && results[label]["AgEnD's own look, twice (its limit is 10 s)"].some(look => look.state === "alive");
    note("AgEnD's look at its own process: which environments it answered in", Object.fromEntries(environments.map(([label]) => [label, answers(label)])));
    check("the timing of AgEnD's look at its own process ran in every environment that could be built", environments.every(([label, env]) => env === null || typeof results[label] === "object"));
  });
}
