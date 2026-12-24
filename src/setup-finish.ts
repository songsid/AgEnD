/**
 * M-5487: the end of `agend quickstart` and `agend init`. Setup says "complete" only after the first agent has answered;
 * otherwise it names what is missing and the next step. The running fleet does the asking (setup-check.ts); this side only
 * starts it, on the person's yes, and tells how it goes. A check that fails undoes nothing.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { t } from "./locale.js";
import type { SetupCheckReason, SetupCheckView } from "./setup-check.js";

const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;

/** A fleet that has just been started: its first start may unpack and migrate before its dashboard answers. */
export const SETUP_FLEET_WAIT_MS = 90_000;
/** Longer than the check can take (setup-check.ts: ready + answer), so its own words end the wait. */
const CHECK_CAP_MS = 7 * 60_000;

export type FinishOutcome = "answered" | "later" | "unfinished" | "unavailable";
export interface FinishDeps {
  dataDir: string;
  port: number;
  /** The command that continues here. */
  command: string;
  /** How a fleet that isn't running is started: `agend start` refuses beside a service that could not be installed (#2356). */
  startCommand?: string;
  say(line: string): void;
  ask(question: string): Promise<string>;
  fetch?: typeof fetch;
  now?(): number;
  sleep?(ms: number): Promise<void>;
}

/** Enter, y and yes are a yes, as in the rest of quickstart. */
export const yes = (answer: string): boolean => /^(|y|yes)$/i.test(answer.trim());

/** What is missing, and the next step. */
export function reasonLine(reason: SetupCheckReason, agent: string | null): string {
  return reason === "no_agent" ? t("setup.check.reason.no_agent") : t(`setup.check.reason.${reason}`, agent ?? "", "agend logs");
}

export async function finishSetup(deps: FinishDeps, opts: { fleetStarting: boolean }): Promise<FinishOutcome> {
  const doFetch = deps.fetch ?? fetch, now = deps.now ?? (() => performance.now()), sleep = deps.sleep ?? (ms => new Promise<void>(r => { setTimeout(r, ms); }));
  const call = async (method: "GET" | "POST", agent?: string): Promise<SetupCheckView | null> => {
    try {
      const token = readFileSync(join(deps.dataDir, "web.token"), "utf8").trim();
      const res = await doFetch(`http://127.0.0.1:${deps.port}/ui/setup-check${agent === undefined ? "" : `?agent=${encodeURIComponent(agent)}`}`, { method, headers: { "X-Agend-Token": token }, signal: AbortSignal.timeout(5_000) });
      return res.ok ? await res.json() as SetupCheckView : null;
    } catch { return null; }
  };
  const unfinished = (line: string, running: boolean): FinishOutcome => {
    deps.say(`  ${yellow("!")} ${line}`);
    deps.say(`\n  ${bold(t("setup.check.unfinished"))} ${t(running ? "setup.check.kept_running" : "setup.check.kept")}`);
    deps.say(`  ${t("setup.check.again", bold(deps.command))}\n`);
    return "unfinished";
  };
  const done = (agent: string | null): FinishOutcome => {
    deps.say(`  ${green("✓")} ${agent ? t("setup.check.answered", agent) : t("setup.check.answered_before")}`);
    deps.say(`\n  ${bold(t("setup.check.complete"))}\n`);
    return "answered";
  };

  deps.say(`\n${bold(t("setup.check.title"))}`);
  let view = await call("GET");
  if (!view && opts.fleetStarting) {
    deps.say(`  ${t("setup.check.starting")}`);
    for (const until = now() + SETUP_FLEET_WAIT_MS; !view && now() < until; view = await call("GET")) await sleep(1_000);
  }
  if (!view) return unfinished(t("setup.check.reason.fleet_down", bold(deps.startCommand ?? "agend start")), false);
  if (view.state === "none") return "unavailable";
  if (view.state === "answered") return done(view.agent);

  /** The agent the person agreed to ask; null: not now. */
  const agree = async (agent: string): Promise<string | null> => {
    if (yes(await deps.ask(`  ${t("setup.check.offer", agent)} [Y/n] `))) return agent;
    deps.say(`  ${t("setup.check.later", bold(deps.command))}\n`);
    return null;
  };
  if (!view.agent) return unfinished(reasonLine("no_agent", null), true);
  let target = await agree(view.agent);
  if (!target) return "later";
  view = await call("POST", target);
  let told = "", missed = 0;
  for (const until = now() + CHECK_CAP_MS; now() < until; view = await call("GET")) {
    // The fleet may restart under us (an update, a crash): a few missed answers are not the end.
    if (!view) { if (++missed > 10) break; await sleep(1_000); continue; }
    missed = 0;
    if (view.state === "answered") return done(view.agent);
    if (view.state === "failed") return unfinished(reasonLine(view.reason, view.agent), true);
    if (view.state === "open") {
      if (!view.agent) return unfinished(reasonLine("no_agent", null), true);
      // Another agent is the first one now: the person is asked about it too. The same one: a restarted fleet, asked again as they wanted.
      if (view.agent !== target) { target = await agree(view.agent); if (!target) return "later"; told = ""; }
      view = await call("POST", target); await sleep(1_000); continue;
    }
    if (view.state !== "none" && view.state !== told) {
      told = view.state;
      deps.say(`  ${t(view.state === "asked" ? "setup.check.asked" : "setup.check.waiting", view.agent ?? "")}`);
    }
    await sleep(1_000);
  }
  return unfinished(t("setup.check.reason.fleet_down", bold(deps.startCommand ?? "agend start")), false);
}
