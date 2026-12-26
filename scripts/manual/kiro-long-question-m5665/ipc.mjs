// ipc.mjs <socket> <log>: the peer of kiro's test IPC socket. Each stdin line is one command for the TUI.
import fs from "node:fs"; import net from "node:net"; import readline from "node:readline";
const [sock, logFile] = process.argv.slice(2);
const log = s => fs.appendFileSync(logFile, `${s.slice(0, 600)}\n`);
let id = 0, conn = null; const waiting = [];
const send = line => { log(`> ${line}`); conn.write(`${line}\n`); };
const server = net.createServer(c => { conn = c; log("connected"); c.setEncoding("utf8"); c.on("data", d => log(`< ${d.trimEnd()}`)); c.on("error", () => {}); c.on("close", () => { conn = null; log("closed"); }); for (const l of waiting.splice(0)) send(l); });
server.listen(sock);
const input = readline.createInterface({ input: process.stdin });
input.on("line", l => { const line = JSON.stringify({ id: `a${++id}`, kind: "command", data: JSON.parse(l) }); if (conn) send(line); else waiting.push(line); });
input.on("close", () => process.exit(0));
