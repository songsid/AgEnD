// The program a test folder's sign-in names in BROWSER (S-481), started through open-sign-in.cmd beside it.
// Claude Code hands it one argument, its sign-in address. This program opens that address in the person's own
// browser, with the person's own folders and not the test folder's (sign-in-browser.mjs says how and why, and
// decides everything; this file only calls it).
//
//   node open-sign-in.mjs <address>      exit 0: handed to Windows. Exit 3: refused, and nothing was opened.
//
// IT NEVER PRINTS AND NEVER KEEPS ANYTHING. Not the address, and no error either: Node's own message for an address
// it cannot parse repeats the address, so every failure, whatever it is, ends here in the same silent exit.
// It has no switch and reads no variable that changes what it does. Nothing waits for this program or reads its
// result. If it refuses or fails, Claude Code has still printed its link, and the sign-in script has told the person
// to open that link themselves when no browser comes.
const REFUSED = 3;
process.on("uncaughtException", () => process.exit(REFUSED));
process.on("unhandledRejection", () => process.exit(REFUSED));
try {
  const { spawn } = await import("node:child_process");
  const { dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { openSignIn } = await import("./sign-in-browser.mjs");
  // This file is in the folder's `tools`; the test folder is one above.
  const folder = dirname(dirname(fileURLToPath(import.meta.url)));
  const opened = openSignIn(process.argv.slice(2), process.env, folder, process.platform, { spawn });
  if (opened === null) process.exit(REFUSED);
  opened.once("error", () => process.exit(REFUSED));
  opened.once("spawn", () => { opened.unref(); process.exit(0); });
} catch {
  process.exit(REFUSED);
}
