// The program a test folder's sign-in names in BROWSER (S-481), started through open-sign-in.cmd beside it.
// Claude Code hands it one argument, its sign-in address. This program opens that address in the person's own
// browser, with the person's own folders and not the test folder's (sign-in-browser.mjs says how and why).
//
//   node open-sign-in.mjs <address>      exit 0: handed to Windows. Exit 3: refused, and nothing was opened.
//
// IT NEVER PRINTS AND NEVER KEEPS ANYTHING. Not the address, and no error either: Node's own message for an address
// it cannot parse repeats the address, so every failure, whatever it is, ends here in the same silent exit.
// Nothing waits for this program or reads its result. If it refuses or fails, Claude Code has still printed its
// link, and the sign-in script has told the person to open that link themselves when no browser comes.
const REFUSED = 3;
process.on("uncaughtException", () => process.exit(REFUSED));
process.on("unhandledRejection", () => process.exit(REFUSED));
try {
  const { spawn } = await import("node:child_process");
  const { dirname, join, win32 } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { acceptedAddress, browserEnvironment } = await import("./sign-in-browser.mjs");
  // This file is in the folder's `tools`; the test folder is one above.
  const folder = dirname(dirname(fileURLToPath(import.meta.url)));
  const address = acceptedAddress(process.argv.slice(2));
  const env = address === null ? null : browserEnvironment(process.env, folder);
  const system = String(process.env.SystemRoot ?? "");
  if (process.platform !== "win32" || address === null || env === null || !win32.isAbsolute(system)) process.exit(REFUSED);
  // The way Windows itself opens an address, and the way Claude Code was seen to do it: rundll32.exe, by its full
  // path, with no shell. The address is one item of the argument list. Node puts an item into quotation marks only
  // when it holds a space, a tab or a quotation mark, and the check above allows none of them: THAT is what keeps
  // the address one argument, and why it is asked once more here, beside the start. Do not loosen one without the other.
  if (/[\s"]/.test(address)) process.exit(REFUSED);
  const opened = spawn(join(system, "System32", "rundll32.exe"), ["url.dll,FileProtocolHandler", address], { env, shell: false, stdio: "ignore", detached: true });
  opened.once("error", () => process.exit(REFUSED));
  opened.once("spawn", () => { opened.unref(); process.exit(0); });
} catch {
  process.exit(REFUSED);
}
