// stdin-test.mjs: does a line on the ssh session's input reach a program that is started on the test PC? (S-602)
//
//   node stdin-test.mjs
//
// It prints "waiting", reads ONE line from its input, says only whether that line was the word PING, and ends.
// It never prints a line it read. Without a line it ends by itself after 60 seconds. It starts nothing and writes
// no file. Exit code 0 only when the first line is the word PING; 1 otherwise.
import { createInterface } from "node:readline";

console.log("waiting");
const limit = setTimeout(() => { console.log("no line came within 60 s"); process.exit(1); }, 60_000);
const input = createInterface({ input: process.stdin, terminal: false });
input.once("line", line => {
  clearTimeout(limit);
  const ping = line.trim() === "PING";
  console.log(ping ? "the first line was PING" : `the first line was something else, of ${line.length} characters`);
  process.exit(ping ? 0 : 1);
});
input.once("close", () => { clearTimeout(limit); console.log("the input ended before a line came"); process.exit(1); });
