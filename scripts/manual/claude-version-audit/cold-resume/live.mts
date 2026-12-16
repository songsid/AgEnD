// Live acceptance for the cold-cache resume prompt (2.1.319 audit, 2026-11-07): AgEnD's real startup scan
// (Daemon.dismissDialogsUntilReady + ClaudeCodeBackend) against the real Claude binary, launched by the production
// writeConfig + buildCommand with --continue, on a backdated 180k-token session.
//
// Isolation (decision bd0c88aa): everything runs inside `unshare -rn` (loopback only) — a private tmux server on a
// socket file under RIG, the Messages mock (mockapi.py) and an explicit HTTPS proxy that serves the server flags with a
// scratch CA (flags.mjs). The home is claude.ai-shaped with FAKE tokens; no real account, nothing leaves the host.
// IS_SANDBOX=1 only because the namespace maps us to uid 0 and Claude refuses --dangerously-skip-permissions as root.
//
//   RIG=<dir with sock, envs3, h1-aged-backup, w1, proxy.port, ca.pem, flags.json> BIN=<dir with 2.1.318/2.1.319/2.1.322/2.1.325> \
//     npx tsx scripts/manual/claude-version-audit/cold-resume/live.mts [case ...]
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ClaudeCodeBackend } from "../../../../src/backend/claude-code.js";
import { Daemon } from "../../../../src/daemon.js";

const RIG = process.env.RIG!, BIN = process.env.BIN!, SOCK = join(RIG, "sock");
const tmux = (...a: string[]) => execFileSync("tmux", ["-S", SOCK, ...a], { encoding: "utf8" });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const TIER = { fiveHourCredits: { default_claude_max_20x: 1000 }, creditsPerMillionTokens: { "claude-opus-5-5": 1000 } };
const CASES: Record<string, { v: string; width: number; flags: Record<string, unknown>; userSettings?: Record<string, unknown> }> = {
  "319-lookup": { v: "319", width: 160, flags: { tengu_amber_tally: TIER } },
  "319-nolookup": { v: "319", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "319-summary-lookup": { v: "319", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "319-summary-nolookup": { v: "319", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false }, tengu_eager_brooks: true } },
  "319-summary-lookup-80": { v: "319", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "319-summary-newfocus": { v: "319", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "318-lookup": { v: "318", width: 160, flags: { tengu_amber_tally: TIER } },
  // 2.1.322 audit: the new-conversation focus is where a first-sight Escape was dropped (5 of 6 launches unfixed).
  "322-lookup": { v: "322", width: 160, flags: { tengu_amber_tally: TIER } },
  "322-summary-lookup": { v: "322", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "322-summary-newfocus": { v: "322", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "325-lookup": { v: "325", width: 160, flags: { tengu_amber_tally: TIER } },
  "325-summary-lookup": { v: "325", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "325-summary-newfocus": { v: "325", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "326-lookup": { v: "326", width: 160, flags: { tengu_amber_tally: TIER } },
  "327-lookup": { v: "327", width: 160, flags: { tengu_amber_tally: TIER } },
  "326-summary-lookup": { v: "326", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "327-summary-lookup": { v: "327", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "326-summary-newfocus": { v: "326", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "327-summary-newfocus": { v: "327", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "327-summary-newfocus-80": { v: "327", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  // 2.1.329 audit (M-3477): the same cases on 2.1.328 and 2.1.329.
  "328-lookup": { v: "328", width: 160, flags: { tengu_amber_tally: TIER } },
  "329-lookup": { v: "329", width: 160, flags: { tengu_amber_tally: TIER } },
  "329-summary-lookup": { v: "329", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "328-summary-newfocus": { v: "328", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "329-summary-newfocus": { v: "329", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "329-summary-newfocus-80": { v: "329", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  // 2.1.330 audit (M-3501).
  "330-lookup": { v: "330", width: 160, flags: { tengu_amber_tally: TIER } },
  "330-summary-lookup": { v: "330", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "330-summary-newfocus": { v: "330", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "330-summary-newfocus-80": { v: "330", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  // 2.1.331 audit (M-3652): the summary row is gone; tengu_eager_brooks no longer adds a third option.
  "331-lookup": { v: "331", width: 160, flags: { tengu_amber_tally: TIER } },
  "331-nolookup": { v: "331", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "331-summary-lookup": { v: "331", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "331-summary-newfocus": { v: "331", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  "331-summary-newfocus-80": { v: "331", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_stateful_mitten: true } },
  // With the flag, 2.1.331 compacts a cold --continue on its own, with no dialog, unless idleCompaction is off.
  "331-summary-noidle": { v: "331", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.332 audit (M-3753): the same cases on 2.1.332.
  "332-lookup": { v: "332", width: 160, flags: { tengu_amber_tally: TIER } },
  "332-nolookup": { v: "332", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "332-summary-lookup": { v: "332", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "332-summary-noidle": { v: "332", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.333 audit (M-4043): the same cases on 2.1.333.
  "333-lookup": { v: "333", width: 160, flags: { tengu_amber_tally: TIER } },
  "333-nolookup": { v: "333", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "333-summary-lookup": { v: "333", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "333-summary-noidle": { v: "333", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.334 audit (M-4089): the same cases on 2.1.334.
  "334-lookup": { v: "334", width: 160, flags: { tengu_amber_tally: TIER } },
  "334-nolookup": { v: "334", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "334-summary-lookup": { v: "334", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "334-summary-noidle": { v: "334", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.337 audit (M-4172): the same cases on 2.1.337.
  "337-lookup": { v: "337", width: 160, flags: { tengu_amber_tally: TIER } },
  "337-nolookup": { v: "337", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "337-summary-lookup": { v: "337", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "337-summary-noidle": { v: "337", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.339 audit (M-4263): the same cases on 2.1.339.
  "339-lookup": { v: "339", width: 160, flags: { tengu_amber_tally: TIER } },
  "339-nolookup": { v: "339", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "339-summary-lookup": { v: "339", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "339-summary-noidle": { v: "339", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.340 audit (M-4285): the same cases on 2.1.340.
  "340-lookup": { v: "340", width: 160, flags: { tengu_amber_tally: TIER } },
  "340-nolookup": { v: "340", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "340-summary-lookup": { v: "340", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "340-summary-noidle": { v: "340", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.341 audit (M-4359): the input guide's keys are lower case ("enter to confirm · esc to resume").
  "341-lookup": { v: "341", width: 160, flags: { tengu_amber_tally: TIER } },
  "341-nolookup": { v: "341", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "341-summary-lookup": { v: "341", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "341-summary-noidle": { v: "341", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // M-4447 (2.1.346 audit): the precheck counted "Esc to cancel" (the resume footer) 2 → 1 and the body's "and is" 416 → 422.
  "346-lookup": { v: "346", width: 160, flags: { tengu_amber_tally: TIER } },
  "346-nolookup": { v: "346", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "346-summary-lookup": { v: "346", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "346-summary-noidle": { v: "346", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // M-4594 (2.1.347 audit): the literal "Esc to cancel" is gone from the binary (1 → 0; "to cancel" 24 → 22): footers composed.
  "347-lookup": { v: "347", width: 160, flags: { tengu_amber_tally: TIER } },
  "347-nolookup": { v: "347", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "347-summary-lookup": { v: "347", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "347-summary-noidle": { v: "347", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  // 2.1.348 audit (M-4644): 2.1.348 also carries a second prompt, "Continue this conversation?" ("Compact, then continue").
  "348-lookup": { v: "348", width: 160, flags: { tengu_amber_tally: TIER } },
  "348-nolookup": { v: "348", width: 160, flags: { tengu_amber_tally: { ...TIER, newConversationPointer: false } } },
  "348-summary-lookup": { v: "348", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  "348-summary-noidle": { v: "348", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true }, userSettings: { idleCompaction: false } },
  "348-summary-lookup-80": { v: "348", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true } },
  // tengu_quilted_fern is new in 2.1.348, listed beside the cold-resume flags: the likely gate of "Continue this conversation?".
  "348-fern": { v: "348", width: 160, flags: { tengu_amber_tally: TIER, tengu_quilted_fern: true } },
  "348-fern-summary": { v: "348", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_quilted_fern: true } },
  "348-fern-summary-80": { v: "348", width: 80, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_quilted_fern: true } },
  "348-fern-noidle": { v: "348", width: 160, flags: { tengu_amber_tally: TIER, tengu_eager_brooks: true, tengu_quilted_fern: true }, userSettings: { idleCompaction: false } },
};
/** Either cold-resume title: 2.1.348 adds "Continue this conversation?" beside "Resume this conversation?". */
const PROMPT_TITLE = /(Resume|Continue) this conversation\?/;
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } } as any;

async function run(name: string): Promise<boolean> {
  const c = CASES[name]!;
  writeFileSync(join(RIG, "flags.json"), JSON.stringify(c.flags));
  const home = join(RIG, `acc-${name}`), inst = join(RIG, `acc-inst-${name}`), work = join(RIG, "w1");
  rmSync(home, { recursive: true, force: true }); rmSync(inst, { recursive: true, force: true });
  cpSync(join(RIG, "h1-aged-backup"), home, { recursive: true }); mkdirSync(inst, { recursive: true });
  if (c.userSettings) { const f = join(home, ".claude", "settings.json"); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), ...c.userSettings })); }
  // An instance that has run before: its session marker, so buildCommand resumes (--continue).
  writeFileSync(join(inst, "session-id"), "acc\n");
  const envs = readFileSync(join(RIG, "envs3"), "utf8").trim().replaceAll(join(RIG, "h1"), home);
  // The production command, built in-process with the instance's env (no API key: the home is claude.ai-shaped).
  const saved = { ...process.env };
  for (const kv of envs.split(" ")) { const i = kv.indexOf("="); process.env[kv.slice(0, i)] = kv.slice(i + 1); }
  delete process.env.ANTHROPIC_API_KEY;
  const backend = new ClaudeCodeBackend(inst);
  (backend as any).binaryPath = join(BIN, `2.1.${c.v}`);
  const config = { workingDirectory: work, instanceDir: inst, instanceName: "audit", mcpServers: {}, skipPermissions: true, skipResume: false };
  backend.preTrust?.(work); backend.writeConfig(config as any);
  const cmd = backend.buildCommand(config as any);
  process.env = saved;
  if (!/--continue|--resume/.test(cmd)) throw new Error(`${name}: the production command does not resume`);
  writeFileSync(join(inst, "cmd.txt"), cmd);
  const session = `acc-${name}`.replace(/\./g, "_");
  try { execFileSync("tmux", ["-S", SOCK, "kill-session", "-t", session], { stdio: "ignore" }); } catch {}
  tmux("new-session", "-d", "-s", session, "-x", String(c.width), "-y", "50", "-c", work,
    `env -i PATH=${process.env.PATH} ${envs} bash -c '${cmd.replace(/'/g, "'\\''")}'; echo EXITED rc=$?; sleep 3600`);

  const keys: string[] = [];
  const daemon: any = new Daemon("audit", {
    working_directory: work, log_level: "error", backend: "claude-code",
    restart_policy: { max_retries: 1, backoff: "linear", reset_after: 1 }, context_guardian: { max_age_hours: 4, grace_period_ms: 600_000 },
  } as any, inst, false, backend as any, undefined, logger);
  let sawDialog = false;
  daemon.tmux = {
    capturePane: async () => { const p = tmux("capture-pane", "-p", "-t", session); if (PROMPT_TITLE.test(p) && !sawDialog) { sawDialog = true; writeFileSync(join(RIG, "frames", `acc-${name}-dialog.txt`), p); } return p; },
    sendSpecialKey: async (k: string) => { keys.push(k); tmux("send-keys", "-t", session, k); return true; },
    sendKeys: async (t: string) => { keys.push(`text:${t}`); tmux("send-keys", "-t", session, "-l", t); return true; },
    getWindowId: () => "@acc",
  };
  daemon.paneLiveness = async () => "alive";
  const ready = await daemon.dismissDialogsUntilReady(45_000, 250);
  await sleep(1500);
  const after = tmux("capture-pane", "-p", "-t", session);
  const proj = join(home, ".claude", "projects");
  const files = readdirSync(proj).flatMap(d => readdirSync(join(proj, d)).filter(f => f.endsWith(".jsonl")).map(f => join(proj, d, f)));
  const text = files.map(f => readFileSync(f, "utf8")).join("");
  const compacted = /"compact_boundary"|isCompactSummary/.test(text);
  const ok = sawDialog && ready === true && /^Escape(,Escape){0,2}$/.test(keys.join(",")) && !PROMPT_TITLE.test(after)
    && files.length === 1 && !compacted && after.includes("BIG hello");
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: dialog seen ${sawDialog}, ready ${ready}, keys [${keys.join(",")}], sessions ${files.length}, compacted ${compacted}, history kept ${after.includes("BIG hello")}, prompt gone ${!PROMPT_TITLE.test(after)}`);
  writeFileSync(join(RIG, "frames", `acc-${name}-after.txt`), after);
  tmux("kill-session", "-t", session);
  return ok;
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CASES);
if (!existsSync(SOCK)) throw new Error("no rig tmux socket");
let pass = 0;
for (const n of names) if (await run(n)) pass++;
console.log(`${pass}/${names.length} PASS`);
process.exit(pass === names.length ? 0 : 1);
