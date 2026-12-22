/**
 * M-5025: kiro-cli 3.13.0 (the audited version) captured offline from the real binary: the V3 session frames AgEnD
 * depends on (tests/fixtures/kiro-3.13.0-audit/README.md). Two things changed since 3.6.0:
 * - a new "Warning: Kiro is running in trust all tools mode" after workspace trust, on every launch. AgEnD's existing
 *   trust-all handler already answers it (Down onto "Yes, I accept", then Enter) — pinned here;
 * - `/session-id` answers on ONE row (`• Session ID: <id> Resume with: kiro-cli --resume-id <id>`, cut with "…"), so the
 *   reader saw nothing and every V3 launch warned "did not print an id". It now reads the one-row form too.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RuntimeDialog } from "../src/backend/types.js";
import { KiroBackend, planKiroLaunch, probeKiroCliCompatibility, readKiroSessionIdAlert } from "../src/backend/kiro.js";
import { KIRO_LOGIN_REQUIRED_SCREEN } from "../src/login-flows.js";

const DIR = join(import.meta.dirname, "fixtures", "kiro-3.13.0-audit");
const pane = (name: string) => readFileSync(join(DIR, `${name}.pane.txt`), "utf-8");
const HELP = readFileSync(join(DIR, "chat-help.txt"), "utf-8");
const compat = () => probeKiroCliCompatibility("/fake/kiro-cli", (_bin, args) => (args[0] === "--version" ? "kiro-cli 3.13.0\n" : HELP));
const backend = () => {
  const b = new KiroBackend("/tmp/kiro-3130", compat());
  (b as unknown as { activeTrustAll: boolean; activeUi: string }).activeTrustAll = true;
  (b as unknown as { activeUi: string }).activeUi = "v3";
  return b;
};
const acting = (screen: string) => {
  const b = backend();
  return ([...b.getStartupDialogs(), ...b.getRuntimeDialogs()] as RuntimeDialog[])
    .filter(d => (d.isActive ? d.isActive(screen) : (d.pattern.lastIndex = 0, d.pattern.test(screen))))
    .map(d => (d.holdOnly ? "hold" : d.keys))[0] ?? null;
};
const matches = (re: RegExp, s: string) => { re.lastIndex = 0; return re.test(s); };
const W = [120, 80] as const;

describe("kiro-cli 3.13.0 (captured offline): the V3 launch, turn and session frames", () => {
  it("is 3.13.0 and still offers every flag AgEnD launches with; V3 gets --v3", () => {
    for (const flag of ["--v3", "--trust-all-tools", "--resume-id", "--agent", "--model"]) expect(HELP, flag).toContain(flag);
    expect(compat().version).toContain("3.13.0");
    expect(planKiroLaunch("v3", compat())).toEqual({ kind: "launch", ui: "v3", flags: ["--v3"] });
  });

  it.each(W)("the login wall at %i is a login screen and an auth error, never answered", (w) => {
    const p = pane(`login-wall-${w}`);
    expect(KIRO_LOGIN_REQUIRED_SCREEN.test(p)).toBe(true);
    expect(backend().getErrorPatterns().some(e => e.type === "auth_error" && matches(e.pattern, p))).toBe(true);
    expect(acting(p)).toBeNull();
  });

  it.each(W)("launch at %i: workspace trust gets Enter; then the NEW trust-all warning gets Down, then Enter — never \"don't ask again\"", (w) => {
    expect(acting(pane(`trust-${w}`))).toEqual(["Enter"]);
    const warning = pane(`trust-all-${w}`);
    expect(warning).toContain("Kiro is running in trust all tools mode");
    expect(warning).toMatch(/❯ No, exit/);
    expect(acting(warning)).toEqual(["Down"]);
    const down = pane(`trust-all-${w}-down`);
    expect(down).toMatch(/❯ Yes, I accept/);
    expect(acting(down)).toEqual(["Enter"]);
    // The cursor on "Yes, and don't ask again" is not an answer AgEnD gives.
    const third = down.replace("❯ Yes, I accept", "  Yes, I accept").replace("  Yes, and don't ask again", "❯ Yes, and don't ask again");
    expect(acting(third)).not.toEqual(["Enter"]);
  });

  it.each(W)("at %i: idle, after the turn and after a resume read ready; the running turn reads busy", (w) => {
    const b = backend(), ready = b.getReadyPattern(), busy = b.getBusyPattern();
    for (const n of [`idle-${w}`, `after-turn-${w}`, `resume-${w}-settled`]) {
      expect(matches(ready, pane(n)), n).toBe(true);
      expect(matches(busy, pane(n)), n).toBe(false);
    }
    expect(matches(busy, pane(`busy-${w}`))).toBe(true);
    expect(pane(`resume-${w}-settled`)).toContain("› hello");
  });

  it("/session-id's one-row answer is read at 120 and 80 columns (the id from its complete first half)", () => {
    expect(readKiroSessionIdAlert(pane("session-id-120"))).toBe("sess_2332a55b-12a7-46d3-b58a-097da348c4c5");
    expect(readKiroSessionIdAlert(pane("session-id-80"))).toBe("sess_20c53ed4-288b-431b-b3d1-0c7c1ec8e954");
    for (const n of ["idle-120", "after-turn-80", "resume-120-settled"]) expect(readKiroSessionIdAlert(pane(n)), n).toBeNull();
  });

  it("the one-row answer counts only when its tail is kiro's own resume hint for the same id", () => {
    const p = pane("session-id-120");
    expect(readKiroSessionIdAlert(p.replace("--resume-id sess_2332a55b", "--resume-id sess_9999a55b"))).toBeNull();
    expect(readKiroSessionIdAlert(p.replace(/Resume with: .*$/m, "Resume with: something else"))).toBeNull();
    expect(readKiroSessionIdAlert(p.replace(/Resume with: .*$/m, "Resume with: kiro-cli --resume-id sess_2332a55b-12a7-46d3-b58a-097da348c4c5"))).toBe("sess_2332a55b-12a7-46d3-b58a-097da348c4c5");
  });

  it("the rig takes the id exactly as kiro prints it, sess_ kept, on both frames (Prism on #5716)", () => {
    const script = join(import.meta.dirname, "..", "scripts", "manual", "kiro3-session-audit");
    const out = execFileSync("python3", ["-I", "-c", [
      "import sys", `sys.path.insert(0, ${JSON.stringify(script)})`, "from session_id import session_id_from",
      ...W.map(w => `print(session_id_from(open(${JSON.stringify(join(DIR, `session-id-${w}.pane.txt`))}).read()))`),
      "print(session_id_from('  › hello\\n2332a55b-12a7-46d3-b58a-097da348c4c5'))",
    ].join("\n")], { encoding: "utf8" }).trim().split("\n");
    expect(out).toEqual(["sess_2332a55b-12a7-46d3-b58a-097da348c4c5", "sess_20c53ed4-288b-431b-b3d1-0c7c1ec8e954", "None"]);
    // Both equal what AgEnD's own reader takes from the same frames.
    expect(out.slice(0, 2)).toEqual(W.map(w => readKiroSessionIdAlert(pane(`session-id-${w}`))));
  });
});
