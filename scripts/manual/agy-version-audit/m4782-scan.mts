// M-4782: AgEnD's real startup scan (Daemon.dismissDialogsUntilReady + AntigravityBackend) on the PRIVATE agy audit pane
// of a launch whose --model the catalog does not list. Records every key the scan sends: 1.6.0's "Failed to resolve model
// selection … Press Enter to retry or Esc to close" must get none (held for a person). No Fleet starts.
import { execFileSync } from "node:child_process";
import { TmuxManager } from "../../../src/tmux-manager.js";
import { Daemon } from "../../../src/daemon.js";
import { AntigravityBackend } from "../../../src/backend/antigravity.js";

const { SOCK, SESSION, INST, WORKDIR, AGEND_HOME } = process.env;
if (!SOCK || !SESSION || !INST || !WORKDIR) throw new Error("set SOCK, SESSION, INST, WORKDIR (rig paths)");
if (!AGEND_HOME || /\/\.agend\/?$/.test(AGEND_HOME)) throw new Error("set AGEND_HOME to the rig's, never the host's");
TmuxManager.setSocketName(SOCK);
const windowId = execFileSync("tmux", ["-L", SOCK, "list-windows", "-t", SESSION, "-F", "#{window_id}"], { encoding: "utf8" }).trim().split("\n")[0]!;
const warns: string[] = [];
const logger = { debug() {}, info() {}, warn(...a: unknown[]) { warns.push(JSON.stringify(a).slice(0, 300)); }, error(...a: unknown[]) { warns.push(JSON.stringify(a).slice(0, 300)); }, child() { return logger; } } as any;
const backend = new AntigravityBackend(INST);
const d: any = new Daemon("rig", {
  working_directory: WORKDIR, backend: "antigravity", log_level: "silent",
  restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
} as any, INST, false, backend, undefined, logger);
const tmux = new TmuxManager(SESSION, windowId);
const keys: string[] = [];
const sendSpecialKey = tmux.sendSpecialKey.bind(tmux), sendKeys = tmux.sendKeys.bind(tmux);
(tmux as any).sendSpecialKey = async (k: any, t?: number) => { keys.push(k); return sendSpecialKey(k, t); };
(tmux as any).sendKeys = async (t: string) => { keys.push(`text:${t}`); return sendKeys(t); };
d.tmux = tmux;
d.paneLiveness = async () => "alive";
const pane = await tmux.capturePane();
const acting = (list: Array<{ pattern: RegExp; isActive?: (p: string) => boolean; description: string; keys?: string[] }>) =>
  list.filter(x => (x.isActive ? x.isActive(pane) : x.pattern.test(pane))).map(x => ({ description: x.description, keys: x.keys ?? [] }));
const ready = await d.dismissDialogsUntilReady(15_000, 250);
console.log(JSON.stringify({
  ready, keys, warns: warns.slice(0, 6),
  startupDialogs: acting(backend.getStartupDialogs()), runtimeDialogs: acting(backend.getRuntimeDialogs()),
  readyPattern: backend.getReadyPattern().test(pane),
}, null, 1));
process.exit(0);
