// watch.mts <tmux session> <window id> <scratch dir> <kiro-cli>: M-5671. The daemon's real scan of a real kiro window: kiro's dialog
// table, the taller window (TmuxManager) and the answer code, with nothing launched. Each stdin line is the title to
// answer the next question with ("-" = don't answer). One JSON line per event.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { KiroBackend } from "../../../src/backend/kiro.js";
import { Daemon } from "../../../src/daemon.js";
import { TmuxManager } from "../../../src/tmux-manager.js";

const [session, windowId, dir, binary] = process.argv.slice(2) as [string, string, string, string];
const print = (event: string, value: object = {}) => console.log(JSON.stringify({ event, at: Math.round(performance.now()), ...value }));
TmuxManager.setSocketName("m5665");
const instanceDir = join(dir, "inst");
mkdirSync(instanceDir, { recursive: true });
const backend = new KiroBackend(instanceDir);
Object.defineProperty(backend, "binaryPath", { value: binary });   // never the kiro installed on this computer
const logger: any = { debug() {}, info() {}, warn() {}, error(o: any, m: string) { print("error", { message: m ?? String(o) }); }, child: () => logger };
const d: any = new Daemon("rig", {
  working_directory: dir, backend: "kiro", log_level: "silent", restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
  context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
} as any, instanceDir, false, backend, undefined, logger);
d.tmux = new TmuxManager(session, windowId);
let title = "-";
d.on("remote_card", async ({ card }: any) => {
  print("card", { options: card.options.length, first: card.options[0]?.title, last: card.options.at(-1)?.title });
  const n = card.options.findIndex((o: { title: string }) => o.title === title) + 1;
  if (n < 1) return;
  const began = performance.now();
  print("answered", { title, ...await d.answerRemoteCard(card.identity, { kind: "option", n }), ms: Math.round(performance.now() - began) });
});
d.on("remote_card_gone", () => print("card gone"));
d.on("dialog_parked", (e: any) => print("reported to a person", { description: e.description, unrecognised: e.unrecognised === true }));
d.startErrorMonitor();
let rows = 0;
let failed = "";
setInterval(async () => {
  const g = await d.tmux.getWindowGeometry().catch((e: Error) => { if (e.message !== failed) print("error", { message: failed = e.message }); return null; });
  if (g && g.rows !== rows) print("window", { rows: rows = g.rows });
}, 250);
createInterface({ input: process.stdin }).on("line", l => { title = l; print("next", { title }); }).on("close", () => process.exit(0));
