#!/usr/bin/env node
"use strict";
// #1450: npm's `postinstall` for @songsid/agend. It runs under whatever Node runs npm (possibly an old one) and
// decides, inside the install transaction, whether this install can run at all — refusing (exit 1) makes npm roll the
// install back (proven by the npm-rollback-proof gate, #1455):
//   - this release's bundled Node is present (supported host): prove it — exact version, N-API ≥ 10, platform/arch,
//     and a better-sqlite3 database opened in the main thread AND in a worker — then write the receipt the launcher
//     checks on every start;
//   - no bundled Node (unsupported host, none pinned yet, optional dependencies omitted): the Node running npm must
//     qualify itself.
var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var childProcess = require("child_process");
var platform = require("./runtime-platform.cjs");
var select = require("./runtime-select.cjs");
var tmuxBundle = require("./tmux-bundle.cjs");
var allowScripts = require("./npm-allow-scripts.cjs");

/** Runs on the candidate Node with argv[1] = the package dir: version, N-API, and a real DB open in both threads. */
var PROOF = [
  "const { createRequire } = require('node:module');",
  "const { Worker } = require('node:worker_threads');",
  "const dir = process.argv[1];",
  "const open = () => { const D = createRequire(require('node:path').join(dir, 'package.json'))('better-sqlite3'); const db = new D(':memory:'); const one = db.prepare('select 1 as one').get().one; db.close(); return one; };",
  "if (open() !== 1) process.exit(3);",
  "const w = new Worker(`const { createRequire } = require('node:module'); const D = createRequire(require('node:path').join(${JSON.stringify(dir)}, 'package.json'))('better-sqlite3'); const db = new D(':memory:'); const one = db.prepare('select 1 as one').get().one; db.close(); require('node:worker_threads').parentPort.postMessage(one);`, { eval: true });",
  // The worker's answer AND its clean exit (the database closed inside it): any other end fails the proof.
  "let answer = null;",
  "w.on('message', one => { answer = one; });",
  "w.on('error', () => process.exit(5));",
  "w.on('exit', code => { if (code !== 0 || answer !== 1) process.exit(4); process.stdout.write(JSON.stringify({ node: process.versions.node, napi: Number(process.versions.napi), platform: process.platform, arch: process.arch })); process.exit(0); });",
].join("\n");

function refuse(reason, recovery) {
  // M-5400: a prerelease names itself: the installer without a version would put the latest stable in its place.
  var version = "";
  try { version = String(require("../package.json").version); } catch (e) { version = ""; }
  var pick = /^[0-9][0-9A-Za-z.+]*-[0-9A-Za-z.+-]+$/.test(version) ? "AGEND_VERSION=" + version + " " : "";
  // #2264: one repair, whatever happened before: the installer (it puts back what an interrupted install moved aside).
  process.stderr.write("\n  AgEnD cannot be installed here: " + reason + ".\n  npm is rolling this install back; a previous install, if any, stays.\n  " + recovery
    + "\n  If `agend` is missing afterwards, run the installer again: curl -fsSL https://songsid.github.io/AgEnD/install.sh | " + pick + "bash\n\n");
  process.exit(1);
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** #1519 P7: the last line of a successful install (npm shows it with --foreground-scripts; install.sh says the same). */
var NEXT_STEP = "  Next: run `agend quickstart` to set up AgEnD.";

/**
 * M-2457 §6.1: verify the bundled tmux for this host, if this release pins one, and write its receipt; refuse the
 * install when it fails. No pin for the host (none published yet): nothing to do. Pinned but not installed
 * (--omit=optional, a mirror without it): a warning here; AgEnD itself refuses to start without it (§8).
 */
function checkBundledTmux(pkg, host, log, d) {
  var pin = tmuxBundle.pinnedTmux(pkg.manifest, host);
  if (!pin) return;
  var candidate = tmuxBundle.tmuxCandidate(pkg.dir, pin);
  if (!candidate.exists && platform.installedBeside(pkg.dir, pin)) {
    log("  ⚠ AgEnD's bundled tmux was installed beside AgEnD, not inside it (npm does this without -g). AgEnD will not start from here. Install AgEnD globally: " + allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
    return;
  }
  if (!candidate.exists) {
    log("  ⚠ AgEnD's bundled tmux (" + pin.name + ") was not installed (--omit=optional, or a registry mirror without it); AgEnD will not start until it is.");
    return;
  }
  var proved = tmuxBundle.verifyTmux(candidate, pin, d.tmuxDeps);
  if (!proved.ok) refuse(proved.reason, allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version) + " (if it fails again, report it: the tmux package did not pass its check here)");
  try {
    tmuxBundle.writeReceipt(pkg.dir, pin, proved, host);
  } catch (e) {
    refuse(String(e && e.message || e), "install it under a plain path");
  }
  log("  ✓ AgEnD's bundled tmux " + proved.tmux + " verified (sha256, -V, a private-socket start and kill)");
}

function main(deps) {
  var d = deps || {};
  var pkg = select.packageDir(d.launcherDir || __dirname);
  if (!pkg) refuse("the installed package is not @songsid/agend", allowScripts.installCommand("@songsid/agend"));
  // A receipt describes THIS install's verification and nothing else: whatever is there now (one npm left behind, one
  // copied in) goes first, so selection and installation see the same state (runtime-select.cjs).
  [select.KEY, select.RECEIPT, tmuxBundle.RECEIPT].forEach(function (name) {
    var file = path.join(pkg.dir, name);
    if (select.absent(file)) return;
    try { fs.unlinkSync(file); } catch (e) { /* checked below */ }
    if (!select.absent(file)) refuse("an old runtime receipt at " + file + " cannot be removed", "remove it, then: " + allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
  });
  // #2264: no install lock is consulted here. A manual `npm install -g` is never refused because of one (a lock that
  // could not be read used to block every install until removed by hand); only two installers exclude each other.
  var host = d.host || platform.hostPlatform();
  var running = d.versions || { node: process.versions.node, napi: Number(process.versions.napi) };
  var engines = (pkg.manifest.engines && pkg.manifest.engines.node) || ">=22.14.0";
  var pin = select.pinnedRuntime(pkg.manifest, host);
  var support = platform.runtimeSupport(host);
  var log = d.log || function (line) { process.stdout.write(line + "\n"); };
  // M-2457: the bundled tmux is proved before the install is accepted (a refusal keeps the previous version).
  var installed = function () { checkBundledTmux(pkg, host, log, d); log(NEXT_STEP); return 0; };
  // #2264: `npm exec --package @songsid/agend@<v> -- agend-install` fetches a release only to run its installer. npm
  // hoists the bundled Node out of <pkg>/node_modules there, and nothing runs `agend` from that copy: the installer's own
  // `npm install -g` proves the bundled Node where AgEnD is installed. Refusing here (an old Node running npm, the
  // runtime not at its exact path) would stop the update before the installer starts — the real Mac rehearsal.
  var env = d.env || process.env;
  if (env.npm_command === "exec" && !(pin && support.supported && select.runtimeCandidate(pkg.dir, pin).exists)) {
    log("  ℹ Fetched to run its installer (npm exec); the bundled Node is checked by the install itself.");
    return 0;
  }

  if (pin && support.supported) {
    var candidate = select.runtimeCandidate(pkg.dir, pin);
    if (candidate.exists) {
      if (!candidate.manifest || candidate.manifest.name !== pin.name || candidate.manifest.version !== pin.version) {
        refuse("the bundled Node package is not " + pin.name + "@" + pin.version, allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
      }
      var st;
      try { st = fs.lstatSync(candidate.node); } catch (e) { st = null; }
      if (!st || !st.isFile()) refuse("the bundled Node binary is missing or not a regular file", allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
      var r = childProcess.spawnSync(candidate.node, ["-e", PROOF, pkg.dir], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
      var seen = null;
      try { seen = r.status === 0 ? JSON.parse(String(r.stdout).trim()) : null; } catch (e) { seen = null; }
      var wantNode = pin.version.replace(/-agend\.\d+$/, "");
      if (!seen || seen.node !== wantNode || !(seen.napi >= select.MIN_NAPI) || seen.platform !== host.platform || seen.arch !== host.arch) {
        refuse("the bundled Node did not pass its check (" + (seen ? "Node " + seen.node + ", N-API " + seen.napi + ", " + seen.platform + "-" + seen.arch : "exit " + (r.status === null ? r.signal : r.status) + ": " + String(r.stderr || "").trim().split("\n").pop()) + ")", allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
      }
      var real = fs.realpathSync(candidate.node);
      // The receipt contract (runtime-select.cjs) keeps every string plain, so a shell can check it exactly too.
      if (!select.PLAIN.test(real)) refuse("AgEnD's install path " + JSON.stringify(real) + " contains a quote, backslash or control character", "install it under a plain path");
      var finalStat = fs.statSync(real);
      var receipt = {
        receipt: 2, pinnedVersion: pin.version, nodePath: real, size: finalStat.size, mtime: Math.floor(finalStat.mtimeMs / 1000), sha256: sha256(real),
        napi: seen.napi, platform: host.platform, arch: host.arch, libc: host.glibc ? "glibc" : null, verifiedAt: new Date().toISOString(),
      };
      var tmp = path.join(pkg.dir, select.RECEIPT + "." + process.pid + ".tmp");
      fs.writeFileSync(tmp, select.receiptText(receipt));
      fs.renameSync(tmp, path.join(pkg.dir, select.RECEIPT));
      // The admission key goes LAST: it binds the receipt just written (runtime-select.cjs).
      var key = select.runtimeKey(pkg.dir, candidate, host);
      if (key === null) refuse("the bundled Node's admission key cannot be computed", allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
      var keyTmp = path.join(pkg.dir, select.KEY + "." + process.pid + ".tmp");
      fs.writeFileSync(keyTmp, key);
      fs.renameSync(keyTmp, path.join(pkg.dir, select.KEY));
      log("  ✓ AgEnD will run on its bundled Node " + seen.node + " (verified: N-API " + seen.napi + ", a database opened in the main thread and a worker)");
      return installed();
    }
    var beside = platform.installedBeside(pkg.dir, pin);   // S-1502: installed without -g
    if (select.qualifies(running, engines)) {
      log("  ⚠ AgEnD's bundled Node was " + (beside ? "installed beside AgEnD, not inside it (npm does this without -g)" : "not installed (--omit=optional?)") + "; it will run on this Node " + running.node);
      return installed();
    }
    refuse("its bundled Node (" + pin.name + ") was " + (beside ? "installed beside AgEnD, not inside it (npm does this without -g)" : "not installed") + ", and this Node " + running.node + " is older than AgEnD needs (" + engines + ")",
      beside ? "Install AgEnD globally: " + allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version) : "If optional dependencies were omitted or a registry mirror blocks " + pin.name + ", allow it and retry; or install Node " + engines + " first.");
  }
  if (select.qualifies(running, engines)) return installed();
  refuse((pin ? support.reason : "this release bundles no Node") + ", and this Node " + running.node + " is older than AgEnD needs (" + engines + ")",
    "Install Node " + engines + ", then: " + allowScripts.installCommand("@songsid/agend@" + pkg.manifest.version));
}

module.exports = { main: main, PROOF: PROOF, NEXT_STEP: NEXT_STEP };
if (require.main === module) process.exit(main() || 0);
