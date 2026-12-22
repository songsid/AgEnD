// S-426: a stand-in for the Codex CLI in the native Windows check. It is not Codex: no account, no model, no network.
// It answers the commands AgEnD's Windows exec adapter uses, and repeats the marker it finds in the message.
"use strict";
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
while (args[0] === "-c") args.splice(0, 2);                       // AgEnD's own config switches
const line = event => process.stdout.write(JSON.stringify(event) + "\n");

if (args[0] === "--version") console.log("codex-cli 0.0.0-stand-in");
else if (args[0] === "login" && args[1] === "status") console.log("Logged in (stand-in, no account)");
else if (args[0] === "exec" && args[1] === "--help") console.log("stand-in: --json --sandbox --config");
else if (args.includes("exec") && args.at(-1) === "-") {
  const resumed = args.includes("resume") ? args.at(-2) : null;
  let message = "";
  process.stdin.setEncoding("utf8").on("data", part => { message += part; }).on("end", () => {
    const marker = message.match(/marker-[0-9a-f]{8}/g)?.at(-1) ?? "no marker";
    line({ type: "thread.started", thread_id: resumed ?? randomUUID() });
    line({ type: "item.completed", item: { type: "agent_message", text: `${resumed ? "same" : "new"} conversation ${marker}` } });
    line({ type: "turn.completed" });
  });
} else { console.error("stand-in: unknown command"); process.exitCode = 2; }
