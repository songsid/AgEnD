// M-5538: one message through AgEnD's real delivery path (Daemon, TmuxManager, the control client, the state monitor) into
// the PRIVATE agy rig pane. SRC picks the code: /repo/src (this branch) or /old/src (before it). No Fleet starts.
import { execFileSync } from "node:child_process";
const { SOCK, SESSION, INST, WORKDIR, AGEND_HOME, SRC, TEXT } = process.env;
if (!SOCK || !SESSION || !INST || !WORKDIR || !SRC || !TEXT) throw new Error("set SOCK, SESSION, INST, WORKDIR, SRC, TEXT (rig paths)");
if (!AGEND_HOME || /\/\.agend\/?$/.test(AGEND_HOME)) throw new Error("set AGEND_HOME to the rig's, never the host's");
const { TmuxManager } = await import(`${SRC}/tmux-manager.ts`);
TmuxManager.setSocketName(SOCK);
const { TmuxControlClient } = await import(`${SRC}/tmux-control.ts`);
const { Daemon } = await import(`${SRC}/daemon.ts`);
const { AntigravityBackend, readAgyInputBox } = await import(`${SRC}/backend/antigravity.ts`);
const windowId = execFileSync("/usr/bin/tmux", ["-L", SOCK, "list-windows", "-t", SESSION, "-F", "#{window_id}"], { encoding: "utf8" }).trim().split("\n")[0]!;
const warns: string[] = [];
const logger = { debug() {}, info() {}, warn(...a: unknown[]) { warns.push(JSON.stringify(a).slice(0, 220)); }, error(...a: unknown[]) { warns.push(JSON.stringify(a).slice(0, 220)); }, child() { return logger; } } as any;
const d: any = new Daemon("rig", {
  working_directory: WORKDIR, backend: "antigravity", log_level: "silent",
  restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
} as any, INST, false, new AntigravityBackend(INST), undefined, logger);
d.tmux = new TmuxManager(SESSION, windowId);
d.wake = async () => {};
const control = new TmuxControlClient(SESSION, 2_000, logger);
control.start(); await control.registerWindow(windowId); d.controlClient = control;
d.startInstanceStateMonitor();
await new Promise(r => setTimeout(r, 4_000));
const before = await d.tmux.capturePane();
let failed: unknown = null;
d.on("message_failed", (e: any) => { failed = `${e.phase}:${e.proof}`; });
const from = Date.now();
const landed = await Promise.race([d.deliverMessage(TEXT, { chatId: "c", messageId: "m" }, {}), new Promise(r => setTimeout(() => r("timed out"), 45_000))]);
await new Promise(r => setTimeout(r, 1_500));
console.log(JSON.stringify({ src: SRC, box: readAgyInputBox(before), state: d.instanceState, landed, failed, tookMs: Date.now() - from - 1_500, warns: warns.slice(-4) }));
process.exit(0);
