/**
 * The shell's entry point: a packaged app runs this first, and `electron .` runs it through Electron's launcher.
 *
 * It is CommonJS and synchronous on purpose. In a packaged app Electron runs a CommonJS entry before Chromium starts
 * its services, so a refused switch is taken off the command line before anything can act on it: with
 * `--remote-debugging-port`, the port is never opened. An ES-module entry is loaded later, when it is too late for that.
 *
 * What an in-app check cannot stop is Node's own `--inspect`: Node starts its inspector before any app code runs.
 * The shell still refuses and exits at once, with no window, no session and no token read. Closing that gap for
 * good is a packaging step (Electron's `EnableNodeCliInspectArguments` fuse), outside this prototype.
 *
 * Everything that must happen before the app is ready is here: the launch check, the private scheme's privileges and
 * the single-instance lock. The rest of the shell is ES modules, loaded once the app is ready (`boot.ts`).
 */
import { app, protocol } from "electron";
import * as inspector from "node:inspector";
import { REFUSED_LAUNCH_EXIT_CODE, SHELL_SCHEME, SHELL_SCHEME_PRIVILEGES, findRefusedSwitches } from "./policy.cjs";

const refused = new Set(findRefusedSwitches(process.argv.slice(1), process.env.NODE_OPTIONS));
if (inspector.url() !== undefined) refused.add("inspect");

if (refused.size > 0) {
  for (const name of refused) app.commandLine.removeSwitch(name);
  console.error(`AgEnD does not start with ${[...refused].sort().map(name => `--${name}`).join(", ")}: that would open the signed-in dashboard to other programs, or switch off what protects it.`);
  app.exit(REFUSED_LAUNCH_EXIT_CODE);
} else if (!app.requestSingleInstanceLock()) {
  // Another shell is running for this person: it comes to the front (boot.ts), and this one leaves.
  app.exit(0);
} else {
  protocol.registerSchemesAsPrivileged([{ scheme: SHELL_SCHEME, privileges: { ...SHELL_SCHEME_PRIVILEGES } }]);
  void app.whenReady()
    .then(() => import("./boot.js"))
    .then(module => module.boot())
    .catch(() => {
      // boot() reports its own failures. Reaching this means the shell's own files could not be loaded.
      console.error("AgEnD cannot start: its files could not be loaded");
      app.exit(1);
    });
}
