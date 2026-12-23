// S-487 (from S-447's native Windows check): a stand-in for Claude Code in the MSIX run. It is not Claude Code: no account, no model, no network.
// It answers the commands AgEnD's Windows exec adapter uses, repeats the marker it finds in the message, and writes
// down the arguments it was started with, so that the check can show the exact command line a real one would get.
//
// Two files beside it change what it says, for the cases a person can meet:
//   signed-out    its sign-in question is answered with "not signed in"
//   replay.json   a message is answered with these lines and this exit code: what the real Claude Code printed in the
//                 same run when it was started with no sign-in ({ "lines": [...], "code": 1 })
//   hold.json     for the MSIX run, { "ms": 6000, "touch": ["C:\\...", ...] }: before a message is answered, a small file
//                 is written at each of these paths, and the answer waits that long. Every start writes its process
//                 number to pids.jsonl, so that the run can ask Windows which package it counts this process in.
"use strict";
const { randomUUID } = require("node:crypto");
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const args = process.argv.slice(2);
const line = event => process.stdout.write(JSON.stringify(event) + "\n");
try { appendFileSync(join(__dirname, "started-with.jsonl"), JSON.stringify(args) + "\n"); } catch { /* the check then sees no record, and says so */ }

try { appendFileSync(join(__dirname, "pids.jsonl"), JSON.stringify({ pid: process.pid, print: args.includes("--print") }) + "\n"); } catch { /* as above */ }
let hold = null;
try { hold = JSON.parse(readFileSync(join(__dirname, "hold.json"), "utf8")); } catch { /* the usual case: nothing to hold */ }

if (args.includes("--version")) console.log("2.1.355 (Claude Code)");
else if (args.includes("--help")) {
  // The flags AgEnD looks for in the real help text before it calls the CLI usable, read-only capable and able to take its tools.
  console.log("stand-in: --print --output-format --input-format --permission-prompts --permission-mode --tools --strict-mcp-config --mcp-config --allowedTools --setting-sources --settings --resume");
} else if (args.includes("auth") && args.includes("status")) {
  console.log(JSON.stringify(existsSync(join(__dirname, "signed-out")) ? { loggedIn: false } : { loggedIn: true, authMethod: "claude.ai" }));
} else if (args.includes("--print")) {
  const at = args.indexOf("--resume"), resumed = at >= 0 ? args[at + 1] : null;
  let message = "";
  process.stdin.setEncoding("utf8").on("data", part => { message += part; }).on("end", async () => {
    if (hold) {
      const touched = (hold.touch ?? []).map(path => { try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "written by the stand-in\n"); return { path, written: true }; } catch (error) { return { path, written: false, why: error.code ?? "error" }; } });
      try { appendFileSync(join(__dirname, "pids.jsonl"), JSON.stringify({ pid: process.pid, touched }) + "\n"); } catch { /* as above */ }
      await new Promise(done => setTimeout(done, Math.min(Number(hold.ms) || 0, 20_000)));
    }
    const replay = join(__dirname, "replay.json");
    if (existsSync(replay)) {
      const { lines, code } = JSON.parse(readFileSync(replay, "utf8"));
      for (const text of lines) process.stdout.write(text + "\n");
      process.exitCode = code;
      return;
    }
    const marker = message.match(/marker-[0-9a-f]{8}/g)?.at(-1) ?? "no marker";
    const session_id = resumed ?? randomUUID(), text = `${resumed ? "same" : "new"} conversation ${marker}`;
    line({ type: "system", subtype: "init", session_id });
    line({ type: "assistant", session_id, message: { role: "assistant", content: [{ type: "text", text }] } });
    line({ type: "result", subtype: "success", is_error: false, result: text, session_id });
  });
} else { console.error("stand-in: unknown command"); process.exitCode = 2; }
