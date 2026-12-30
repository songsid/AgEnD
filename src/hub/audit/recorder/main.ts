/**
 * M-5864: the audit recorder's process. Started by the Hub (supervisor.ts) with an empty environment; everything it needs
 * comes down its standard input. It ends with the Hub: when that pipe closes, so does the record.
 *
 * It runs as the same user as the Hub. That keeps the Hub fast and its database closed to whatever reads the record; it
 * does not keep out somebody who has this account. That would take a user of its own.
 */
import { setPriority } from "node:os";
import { FrameReader, encodeFrame } from "./protocol.js";
import { RecorderSession } from "./session.js";

process.umask(0o077);
try { setPriority(10); } catch { /* the usual priority then */ }
const reader = new FrameReader(), session = new RecorderSession();
let over = false;
const end = (code: number): void => {
  if (over) return;
  over = true;
  try { session.close(); } catch { /* every commit is on the disk already */ }
  process.exit(code);
};
process.stdout.on("error", () => end(1));
process.stdin.on("error", () => end(1));
process.stdin.on("end", () => end(0));
process.stdin.on("data", (piece: Buffer) => {
  if (over) return;
  let messages: unknown[];
  try { messages = reader.push(piece); } catch { return end(2); }
  for (const message of messages) {
    const answer = session.handle(message);
    if (!answer) return end(2);
    process.stdout.write(encodeFrame(answer));
  }
});
// A stop of the whole service reaches this process as well; the Hub closes the pipe when it's done with it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => undefined);
