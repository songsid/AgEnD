"use strict";

var fs = require("fs");
var path = require("path");

var launcherSuffix = "/lib/node_modules/@songsid/agend/launcher/agend";

function installedLauncher(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || !file.endsWith(launcherSuffix)) return false;
  try {
    // Do not make a permanent link to npm link, a tarball extraction or an npm exec cache.
    if (fs.realpathSync(file) !== file || file.indexOf("/_npx/") !== -1 || !fs.statSync(file).isFile()) return false;
    var manifest = path.resolve(file, "../../package.json");
    var info = fs.lstatSync(manifest);
    if (!info.isFile() || info.size > 1024 * 1024) return false;
    var pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (pkg.name !== "@songsid/agend" || !pkg.bin || path.resolve(file, "../..", pkg.bin.agend) !== file) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (error) { return false; }
}

function entry(file) {
  try { return fs.lstatSync(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function ownedDirectory(dir, uid) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  var s = fs.lstatSync(dir);
  // Other writers could replace the entry between checking it and renaming our link.
  return s.isDirectory() && s.uid === uid && (s.mode & 0o022) === 0;
}

/** After npm's version proof (and after commit for a transactional update). State outside npm is an optional shortcut. */
function ensureStableAgendPath(home, packageDir, uid, platform) {
  if (!(uid > 0) || !["linux", "darwin"].includes(platform) || !path.isAbsolute(home)) return "skipped";
  try {
    var wanted = path.join(fs.realpathSync(packageDir), "launcher", "agend");
    if (!installedLauncher(wanted)) return "skipped";
    var local = path.join(home, ".local"), dir = path.join(local, "bin"), link = path.join(dir, "agend");
    if (!ownedDirectory(local, uid) || !ownedDirectory(dir, uid)) return "obstructed";
    var old = entry(link);
    if (!old) {
      // Exclusive creation: a concurrently created foreign name cannot be overwritten.
      fs.symlinkSync(wanted, link);
      return "created";
    }
    if (!old.isSymbolicLink() || old.uid !== uid) return "obstructed";
    var prior = fs.readlinkSync(link);
    var target = path.resolve(dir, prior);
    if (target === wanted) return "ready";
    // This feature owns direct links to an installed AgEnD launcher. Leave unknown and broken targets to the user.
    if (!installedLauncher(target)) return "obstructed";
    var tmp = fs.mkdtempSync(path.join(dir, ".agend-link-"));
    try {
      var next = path.join(tmp, "agend");
      fs.symlinkSync(wanted, next);
      var current = fs.lstatSync(link);
      if (current.dev !== old.dev || current.ino !== old.ino || fs.readlinkSync(link) !== prior) return "obstructed";
      fs.renameSync(next, link);
      return "updated";
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  } catch (error) { return "obstructed"; }
}

module.exports = { ensureStableAgendPath: ensureStableAgendPath };
