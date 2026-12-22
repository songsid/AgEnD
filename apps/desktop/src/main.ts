/**
 * The shell's entry point: `electron .` runs this.
 *
 * Order matters here. The launch is checked before anything else exists, so a refused one has no window, no session
 * and no signed-in page to protect. Then the private scheme is registered, which must happen before the app is ready.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import inspector from "node:inspector";
import { app, BrowserWindow } from "electron";
import { registerShellScheme, startShell } from "./app.js";
import { ConfigError, loadShellConfig } from "./config.js";
import { RuntimeError } from "./daemon-runtime.js";
import { REFUSED_LAUNCH_EXIT_CODE, refusedLaunchSwitches } from "./hardening.js";

const refused = refusedLaunchSwitches(app, process.argv.slice(1), process.env.NODE_OPTIONS, inspector.url());
if (refused.length > 0) {
  console.error(`AgEnD does not start with ${refused.map(name => `--${name}`).join(", ")}: it would open the signed-in dashboard to other programs.`);
  app.exit(REFUSED_LAUNCH_EXIT_CODE);
} else if (!app.requestSingleInstanceLock()) {
  // Another shell is running for this user: it is brought to the front (below), and this one leaves.
  app.exit(0);
} else {
  registerShellScheme();
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  void app.whenReady().then(async () => {
    try {
      const config = loadShellConfig({ env: process.env, homedir: homedir(), readFile: path => readFileSync(path, "utf-8") });
      await startShell(app, { config, logDir: join(app.getPath("userData"), "logs"), locale: app.getLocale() });
    } catch (err) {
      // Only messages written in this app are printed. Anything else could quote a path or an address it was given.
      console.error(err instanceof ConfigError || err instanceof RuntimeError ? `AgEnD cannot start: ${err.message}` : "AgEnD cannot start: unexpected error");
      app.exit(1);
    }
  });
}
