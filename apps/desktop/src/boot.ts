/**
 * The shell after the launch check passed and the app is ready (`main.cts`): read which fleet it is pointed at, and
 * open the window.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { startShell } from "./app.js";
import { ConfigError, loadShellConfig } from "./config.js";
import { settingsReadAtLaunch } from "./data-dir.cjs";

/** Whether a path names an existing regular file (a link to one counts). */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
import { RuntimeError } from "./daemon-runtime.js";

export async function boot(): Promise<void> {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  try {
    // The settings file was read once, before the lock (data-dir.cts): that reading is the one used, so the settings
    // and the data folder the lock is in always come from the same text.
    const atLaunch = settingsReadAtLaunch();
    const config = loadShellConfig({ env: process.env, homedir: homedir(), readFile: path => atLaunch ?? readFileSync(path, "utf-8"), isFile });
    await startShell(app, { config, logDir: join(app.getPath("userData"), "logs"), dataDir: app.getPath("userData"), locale: app.getLocale() });
  } catch (err) {
    // Only messages written in this app are printed. Anything else could quote a path or an address it was given.
    console.error(err instanceof ConfigError || err instanceof RuntimeError ? `AgEnD cannot start: ${err.message}` : "AgEnD cannot start: unexpected error");
    app.exit(1);
  }
}
