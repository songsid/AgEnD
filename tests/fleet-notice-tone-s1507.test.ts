/**
 * S-1507: on the web's Notices a real error stands out and a routine notice does not, on a web-only fleet with a General
 * and without one. The fleet's own notices are kept as "Fleet" (never as "Agent · general"), red unless the caller marks
 * them routine with `tone: "info"`.
 * 1. Every place in the code that sends one is listed here with its look: a new one, or a changed look, fails until it is listed.
 * 2. The real senders, with a General, without one, and with a native-exec General.
 * 3. A chat fleet is unchanged: General says it, nothing is kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale, t } from "../src/locale.js";

type Look = "error" | "info" | "either";
/** What each sender says (the start of its first argument) and how it looks. "either": the outcome decides (checked below). */
const SENDERS: Record<string, Look[]> = {
  // ── errors ──
  'who ? t("update.held_message_refused_from"': ["error"],
  't("kiro_reconcile.audit_failed")': ["error"],
  '`⚠️ Reply buttons are off until AgEnD restarts': ["error"],
  't("storm.window_loss"': ["error"],
  't("storm.opened"': ["error"],
  't("storm.extended"': ["error"],
  't("fleet.reload_failed"': ["error"],
  't("fleet.reload_rejected"': ["error"],
  't("fleet.backend_binary_missing"': ["error"],
  't("fleet.resume_blocked"': ["error"],
  't("fleet.cli_unsupported"': ["error"],
  't("fleet.startup_retry_gave_up"': ["error"],
  't("discord.slash_registration_failed"': ["error"],
  't("fleet.topic_probe_unknown"': ["error"],
  't("fleet.topic_probe_bulk"': ["error"],
  't("fleet.topic_quarantined"': ["error"],
  't(key)': ["error"],                                                  // events.db locked, wrong driver, not openable
  't("classic.unrecoverable_ids"': ["error"],
  't("dashboard.port_in_use"': ["error"],
  't("dashboard.server_failed"': ["error"],
  '`⚠️ Fleet caught an unhandled error': ["error"],
  '`⚠️ ${externalSpikeText(spike, t)}`': ["error"],
  't("signin.totp_notice_attempts")': ["error"],
  't("signin.totp_notice_paused"': ["error"],
  't("outside.notice_paused"': ["error"],
  't("outside.notice_ended", t("outside.reason_failed"))': ["error"],
  'unmovedSecretsNotice(left)': ["error"],
  // ── routine ──
  't("web.guest_login_notice"': ["info"],
  't(this.webOnlyPromptPlace() ? "web.login_notice_web_only" : "web.login_notice"': ["info"],
  't("outside.notice_signed_in"': ["info"],
  't("restart.settings_done"': ["info"],
  't("restart.settings_triggered")': ["info"],
  't("outside.notice_ended", t("outside.reason_expired"))': ["info"],
  't("login.web_dashboard_notice"': ["info", "info", "info", "info"],
  't("signin.totp_notice_signed_in"': ["info"],
  't(had ? "outside.reenrolled_notice_by" : "outside.enrolled_notice_by"': ["info"],
  't("outside.removed_notice_by"': ["info"],
  't(on ? "outside.strict_on_notice_by" : "outside.strict_off_notice_by"': ["info"],
  'hubLinkNoticeText(entry,who)': ["info"],
  'approvedRuntimeNotice(computer, who)': ["info"],
  '`🔔 ${lines.map(': ["info"],
  'requestContextEnabledNotice(getLocale())': ["info"],
  'this.needsYouNotice(t("hub_owner.waiting"))': ["info"],
  't("tmux.own_server_notice")': ["info"],
  '[`🔒 ${t("secrets.trip.title")}`': ["info"],
  '`🔒 ${t(count === 1 ? "secrets.unread.one"': ["info"],
  'getLocale() === "zh-TW" ? `🔒 ${names.join("、")}': ["info"],
  // ── the outcome decides ──
  'hostAlertSummary(changes,getLocale())': ["either"],
  'outcome.text': ["either", "either"],
  't(reason === "timeout" ? "storm.timed_out" : "storm.recovered"': ["either"],
  // ── a text handed on, in the order of the code ──
  'text': [
    "either",   // attemptOwnerNotice: the kept notice's own look
    "info",     // a computer that joined with an install token
    "info",     // officeShareNotice
    "either",   // officePackNotice: applied, or partly refused
    "info",     // officePackNotice: waits for a yes, and no General can carry its buttons
    "info",     // postSettingsRemoteNotice
    "either",   // postFleetSecurityNotice: its caller's
    "info",     // an agent's secret was split or tested
    "error",    // postStartupRetryNotice, a native-exec General
    "error",    // requestWebFullRestart: a restart that was refused or could not start
    "info",     // quota reminders
    "info",     // postFleetNews
    "error",    // noteBackendOutage
  ],
};

/** Where the bracket that opens at `open` closes; quotes and template literals (and what is inside their ${}) are skipped. */
function closeOf(src: string, open: number): number {
  for (let i = open + 1; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'") { for (i++; src[i] !== c; i++) if (src[i] === "\\") i++; }
    else if (c === "`") { for (i++; src[i] !== "`"; i++) { if (src[i] === "\\") i++; else if (src[i] === "$" && src[i + 1] === "{") i = closeOf(src, i + 1); } }
    else if (c === "(" || c === "[" || c === "{") i = closeOf(src, i);
    else if (c === ")" || c === "]" || c === "}") return i;
  }
  throw new Error("unbalanced call");
}
/** A call's look: no tone = error; a tone behind a condition = either. */
function lookOf(args: string): Look {
  if (/tone \? \{ tone|failed \? \{\}|outcome\.ok \?|unresolved\.length === 0 \?|changes\.every\(/.test(args)) return "either";
  return /tone:\s*"info"|,\s*"info"$/.test(args) ? "info" : "error";
}
function senders(): Array<{ text: string; look: Look; where: string }> {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter(f => /\.ts$/.test(f) && !f.endsWith(".d.ts")).sort().map(f => join("src", f));
  const out: Array<{ text: string; look: Look; where: string }> = [];
  const call = /(?:\.|\?\.)(?:(notifyFleetError|postFleetSecurityNotice|deliverOwnerNotice)\(|(recordWebNotice|recordWebNoticeDurable)\(\s*"fleet"\s*,)/g;
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    if (!/notifyFleetError|recordWebNotice/.test(src)) continue;
    for (const m of src.matchAll(call)) {
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      if (/^\s*(?:\*|\/\/)/.test(src.slice(lineStart, m.index))) continue;        // a comment
      const open = src.indexOf("(", m.index), args = src.slice(open + 1, closeOf(src, open)).replace(/\s+/g, " ").replace(/\( /g, "(").trim().replace(/^"fleet"\s*,\s*/, "");
      if (/^body\b/.test(args)) continue;                                           // notifyFleetError's own record
      out.push({ text: args, look: lookOf(args), where: `${file}:${src.slice(0, m.index).split("\n").length}` });
    }
  }
  return out;
}

describe("S-1507 1. every sender of a fleet notice has a look someone chose", () => {
  it("the list and the code agree, one for one", () => {
    const left = new Map(Object.entries(SENDERS).map(([k, v]) => [k, [...v]]));
    const keys = [...left.keys()].filter(k => k !== "text").sort((a, b) => b.length - a.length);
    const wrong: string[] = [], plain: Look[] = [];
    for (const s of senders()) {
      if (/^text\b/.test(s.text)) { plain.push(s.look); continue; }
      const key = keys.find(k => s.text.startsWith(k));
      const want = key === undefined ? undefined : left.get(key)!.shift();
      if (want !== s.look) wrong.push(`${s.where} is "${s.look}", listed as "${want ?? "nothing: add it to SENDERS"}": ${s.text.slice(0, 90)}`);
    }
    expect(wrong).toEqual([]);
    expect([...left].filter(([k, v]) => k !== "text" && v.length)).toEqual([]);
    expect(plain).toEqual(SENDERS.text);
  });
});

const dirs: string[] = [], fleets: FleetManager[] = [];
beforeEach(() => { setLocale("en"); });
afterEach(() => {
  for (const fm of fleets.splice(0)) { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});
const GENERAL = { general: { working_directory: "/tmp/g", general_topic: true } };
const NATIVE = { general: { working_directory: "C:\\g", general_topic: true, runtime: "windows", windows: { mode: "native-exec" } } };
function fleet(general: Record<string, unknown> = {}, config: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agend-s1507-")); dirs.push(dir);
  vi.stubEnv("AGEND_HOME", dir);
  const fm = new FleetManager(dir); fleets.push(fm);
  fm.fleetConfig = { defaults: {}, instances: { ...general, "agent-1": { working_directory: dir } }, ...config } as never;
  const sse: Array<[string, any]> = [];
  vi.spyOn(fm, "emitSseEvent").mockImplementation((event: string, data: unknown) => { sse.push([event, data]); });
  const any = fm as any;
  const looks = () => (any.webNoticeStore().view().items as Array<Record<string, any>>).map(n => [n.kind, n.instance ?? null, n.tone ?? "error"]).reverse();
  return { fm, any, dir, sse, looks };
}
const ERROR = ["fleet", null, "error"], INFO = ["fleet", null, "info"];

describe.each([["with a General", GENERAL], ["without a General", {}]])("S-1507 2. a web-only fleet %s", (_name, general) => {
  it("an error is the fleet's and red; a sign-in is the fleet's and neutral", () => {
    const f = fleet(general);
    expect(f.fm.notifyFleetError(t("dashboard.port_in_use", 19280))).toBe(true);
    f.fm.onWebLogin({ tier: "admin", label: "Chrome on Mac", surface: "local", handle: "0123456789" });
    f.any.postFleetSecurityNotice(t("signin.totp_notice_attempts"));
    f.any.postFleetSecurityNotice(t("outside.removed_notice_by", "Owner"), { tone: "info" });
    expect(f.looks()).toEqual([ERROR, INFO, ERROR, INFO]);
    expect(f.sse.filter(([e]) => e === "notice").map(([, d]) => d.notice.tone ?? "error")).toEqual(f.looks().map(l => l[2]));
  });

  it("tmux recovery: neutral only when every agent is back", () => {
    const f = fleet(general);
    const snap = (recovered: string[]) => ({ kind: "server", affected: ["a", "b"], recovered, crashCount: 1, backoffMs: 1000 });
    f.fm.stormWindow.emit("closed", snap(["a", "b"]) as never, "recovered" as never);
    f.fm.stormWindow.emit("closed", snap(["a"]) as never, "recovered" as never);
    f.fm.stormWindow.emit("closed", snap(["a", "b"]) as never, "timeout" as never);
    expect(f.looks()).toEqual([INFO, ERROR, ERROR]);
  });

  it("the Office: shared is neutral; a pack change is neutral unless part of it was refused", async () => {
    const f = fleet(general);
    f.fm.officeShareNotice("revoked", "Owner", null, 2);
    await f.any.officePackNotice("uploaded a");
    await f.any.officePackNotice("uploaded a — b is too large", undefined, true);
    expect(f.looks()).toEqual([INFO, INFO, ERROR]);
  });

  it("an owner notice keeps its look when it is delivered later", () => {
    const f = fleet(general);
    const real = f.fm.notifyFleetError.bind(f.fm), off = vi.spyOn(f.fm, "notifyFleetError").mockReturnValue(false);
    f.fm.deliverOwnerNotice("🔒 moved", "info");
    f.fm.deliverOwnerNotice("🔒 could not be moved");
    expect(f.looks()).toEqual([]);
    off.mockImplementation(real);
    expect(f.fm.flushOwnerNotices()).toBe(0);
    expect(f.looks()).toEqual([INFO, ERROR]);
    if (f.any.ownerNoticeTimer) clearTimeout(f.any.ownerNoticeTimer);
  });

  it("host health: neutral only when everything in it has recovered", () => {
    const f = fleet(general);
    const record = { key: "cpu", kind: "cpu", level: "urgent", value: 97 };
    // The real wiring, with nothing started: no reading of this computer, and nothing run to ask for its version.
    Object.assign(f.any, { wslVersionWatch: { start: () => {} }, hostHistory: {}, hostFootprint: {}, hostMonitor: { start: () => {}, snapshot: () => undefined } });
    f.any.startHostMonitoringRuntime();
    const deliver = f.any.hostAlerts.options.deliver as (changes: unknown[], ack: () => void) => boolean;
    deliver([{ transition: "resolved", record }], () => {});
    deliver([{ transition: "resolved", record }, { transition: "opened", record }], () => {});
    expect(f.looks()).toEqual([INFO, ERROR]);
  });
});

describe("S-1507 2b. a web-only fleet whose General runs natively on Windows", () => {
  it("keeps the notice, and still shows it as one passing line in General's chat", () => {
    const f = fleet(NATIVE);
    f.fm.notifyFleetError(t("dashboard.port_in_use", 19280));
    expect(f.looks()).toEqual([ERROR]);
    expect(f.sse.filter(([e]) => e === "message").map(([, d]) => [d.instance, d.role])).toEqual([["general", "status"]]);
  });
});

describe("S-1507 3. a chat fleet", () => {
  it("is unchanged: General's topic gets it, nothing is kept", () => {
    const f = fleet(GENERAL, { channel: { type: "telegram", mode: "topic", bot_token_env: "T", group_id: "-100", access: { mode: "locked", allowed_users: ["1"] } } });
    const topic = vi.spyOn(f.fm, "notifyInstanceTopic").mockReturnValue(true);
    expect(f.fm.notifyFleetError(t("dashboard.port_in_use", 19280))).toBe(true);
    expect(topic.mock.calls.map(c => c[0])).toEqual(["general"]);
    expect(f.looks()).toEqual([]);
  });
});
