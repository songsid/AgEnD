/**
 * M-5961: every pair of things that can happen to a Claude agent's conversation, one after the other, with a chat that takes what
 * it is told, refuses it, or answers late. The decisions are the real ones (claude-conversation.ts); what is expected is told from
 * outside: which conversation holds the latest work, which was given up, and what a person must have heard. Invented words only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as m from "../src/claude-conversation.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";
import { HANDOVER_END } from "../src/session-openings.js";

let dir: string, a: m.Accounts;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "agend-5961p-")); vi.stubEnv("HOME", dir); vi.stubEnv("AGEND_HOME", dir); a = { dataDir: dir }; for (const p of ["a", "b", "c"]) mkdirSync(credentialProfileHome(dir, "claude-code", p), { recursive: true }); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });

/** While the CLI runs. */
const DURING = ["nothing", "work", "a lost message", "a /clear by AgEnD", "a /clear by AgEnD that nothing shows", "a /clear by hand", "a /clear into a file that can't be read"] as const;
/** How the agent comes up next. */
const START = ["again", "again without a status line", "on another account", "on another account, the copy fails", "while its file can't be read", "changed once more meanwhile", "changed once more meanwhile, the second copy fails",
  "changed once more meanwhile, the first copy fails", "a start that ends early, then again", "a respawn in the same process", "afresh, as asked"] as const;
const CHAT = ["takes it", "refuses until the end", "answers late"] as const;
type During = typeof DURING[number]; type Start = typeof START[number]; type Chat = typeof CHAT[number];
const FAILED = ["copy-failed", "unreadable", "gone"];
let serial = 0;
const uuid = () => `${String(++serial).padStart(8, "0")}-aaaa-4bbb-8ccc-dddddddddddd`;

class World {
  folder = `-w${++serial}`; at = 0; n = 0; now = 0; record = m.emptyRecord(); status: m.StatusLine | null = null; marker: object | null = null; locked: string[] = [];
  launch!: m.LaunchNote; late: Array<() => void> = []; opened: string | null = null; heard: Array<{ what: string; now: number }> = [];
  // ── What a person knows ──
  /** The conversation with the latest work, and its words; null: given up. */
  current: { id: string; words: string[] } | null = null; retired: string[] = [];
  lost: number[] = []; unseen: number[] = []; troubles = 0;
  /** It didn't go on at `from`, was back at `back`, or was given up for good at `end`. */
  left: Array<{ from: number; back?: number; end?: number }> = [];
  constructor(private readonly chat: Chat) {}
  place(k = this.at): m.Place { return { account: "abc"[k % 3]!, folder: this.folder }; }
  path(c: m.Conversation) { return m.conversationPath(a, c); }
  text(c: m.Conversation) { return existsSync(this.path(c)) ? readFileSync(this.path(c), "utf8") : ""; }
  put(c: m.Conversation, text: string) { const p = this.path(c); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }
  lock(c: m.Conversation) { const p = this.path(c); if (existsSync(p)) { chmodSync(p, 0); this.locked.push(p); } }
  save(r: m.ConversationRecord) { this.record = JSON.parse(JSON.stringify(r)); }
  turn(text: string) { return JSON.stringify({ type: "user", timestamp: new Date(Date.parse("2026-12-31T00:00:00Z") + ++this.n * 1000).toISOString(), message: { role: "user", content: text } }) + "\n"; }
  giveUp() { if (!this.current) return; this.retired.push(...this.current.words); this.current = null; const l = this.left.at(-1); if (l && l.back === undefined) l.end ??= this.now; }

  during(d: During) {
    this.now++; const l = this.launch;
    if (d === "work") {
      const word = `WORD${++this.n}.`; if (this.current?.id !== l.id) { this.giveUp(); this.current = { id: l.id, words: [] }; }
      this.put(l, this.text(l) + this.turn(word)); this.current!.words.push(word); this.status = { launch: l.launch, id: l.id };
    } else if (d === "a lost message") { this.marker = { version: 1, armedAt: Date.parse("2027-06-01T00:00:00Z"), before: null }; this.lost.push(this.now); }
    else if (d !== "nothing") {
      this.giveUp(); if (d !== "a /clear by hand") this.save(m.switchedByAgend(this.record, l.launch));
      if (d === "a /clear by AgEnD that nothing shows") { this.status = null; this.unseen.push(this.now); }
      else { const t = { ...this.place(), id: uuid() }; this.put(t, JSON.stringify({ type: "mode", sessionId: t.id }) + "\n"); this.status = { launch: l.launch, id: t.id }; if (d === "a /clear into a file that can't be read") { this.lock(t); this.troubles++; } }
    }
    this.save(m.settle(a, this.record, l.launch, this.status));   // the daemon's checkpoint
  }
  async start(s: Start) {
    this.now++; const other = this.at + 1, third = this.at + 2, steps: Array<{ to: number; fails?: boolean }> =
      s === "on another account" ? [{ to: other }] : s === "on another account, the copy fails" ? [{ to: other, fails: true }] : s === "changed once more meanwhile" ? [{ to: other }, { to: third }] : s === "changed once more meanwhile, the second copy fails" ? [{ to: other }, { to: third, fails: true }]
      : s === "changed once more meanwhile, the first copy fails" ? [{ to: other, fails: true }, { to: third }] : s === "a start that ends early, then again" ? [{ to: other }, { to: other }] : s === "a respawn in the same process" ? [] : [{ to: this.at }];
    if (s === "again without a status line") this.status = null; if (s === "while its file can't be read" && this.record.own) this.lock(this.record.own);
    if (s === "afresh, as asked") this.giveUp(); const fresh = s === "afresh, as asked"; let reason: string | undefined;
    for (const { to, fails } of steps) {
      this.at = to; const done = await m.decideStart(a, m.closeLaunch(a, this.record, this.status, this.marker as never), this.place(), fresh, async (from, into) => { if (fails) return { carried: false, reason: "no space" }; this.put(into, this.text(from)); return { carried: true, bytes: 1, ms: 1, replacedOlderCopy: false }; });
      this.save(done.record); reason = done.reason; if (reason) this.troubles++;
    }
    const noted = m.decideLaunch(a, this.record, uuid(), this.place(), this.status, this.marker as never, { fresh }); this.save(noted.record); this.launch = noted.launch; this.marker = null;
    for (const p of this.locked.splice(0)) chmodSync(p, 0o600);
    // A wake gives no second handover, so an agent that has one stays where it has it.
    if (s === "a respawn in the same process" && this.opened && this.opened !== this.launch.id && this.current && this.status !== null) expect.fail(`the conversation with the handover was left for ${noted.resume ? "another" : "a new one"}`);
    this.judge(noted.resume); this.opened = reason ? noted.launch.id : s === "a respawn in the same process" ? this.opened : null; this.status = { launch: noted.launch.launch, id: noted.launch.id };
    if (reason) this.put(noted.launch, this.turn(`[system:handover]\nx\n\n${HANDOVER_END}`));   // S-1599's handover, taken
    this.say();
  }
  /** What was launched, against what a person knows. */
  judge(resume: boolean) {
    const words = this.text(this.launch).match(/WORD\d+\./g) ?? [], last = this.left.at(-1), open = last && last.back === undefined && last.end === undefined;
    if (!resume) expect(words, "a new conversation is new").toEqual([]);
    for (const w of this.retired) if (this.current?.id !== this.launch.id) expect(words, "nothing that was given up comes back").not.toContain(w);
    if (!this.current) return;
    if (resume && this.launch.id === this.current.id) { expect(words, "all of its work is there").toEqual(this.current.words); if (open) last.back = this.now; }
    else { expect(words, "no older work in its place").toEqual([]); if (!open) this.left.push({ from: this.now }); }
  }
  /** As FleetManager's sayConversationNotice does it: each on its own, used up by the chat's answer. */
  say(takes = this.chat === "takes it") {
    const late = this.late.splice(0), to = this.launch, out = [...this.record.due];
    if (this.chat === "answers late" && !takes) { for (const d of out) { this.heard.push({ what: d.what, now: this.now }); this.late.push(() => this.save(m.said(this.record, d, to))); } late.forEach((f) => f()); return; }
    late.forEach((f) => f());
    if (takes) for (let round = 0; round < 3 && this.record.due.length; round++) for (const d of [...this.record.due]) { this.heard.push({ what: d.what, now: this.now }); this.save(m.said(this.record, d, to)); }
  }
  /** Everything is well again, and the chat takes what it is told. */
  async end() {
    for (let i = 0; i < 2; i++) { await this.start("again"); this.say(true); }
    const count = (whats: string[], from = 0, to = Infinity) => this.heard.filter((h) => whats.includes(h.what) && h.now >= from && h.now < to).length;
    if (this.current) expect(this.launch.id, "at the end the agent is in the conversation with the latest work").toBe(this.current.id);
    for (const t of this.lost) expect(count(["may-be-missing"], t), "a lost message is told").toBeGreaterThan(0);
    for (const t of this.unseen) expect(count(["clear-unseen"], t), "a /clear that nothing showed is told").toBeGreaterThan(0);
    for (const l of this.left) {
      if (l.back === undefined) expect(count(FAILED, l.from), "a conversation that was left is told").toBeGreaterThan(0);
      else if (this.current && l === this.left.at(-1)) expect(count(["back"], l.back) > 0, "that it is back is told exactly if that it was left had been").toBe(count(FAILED, l.from, l.back) > 0);
    }
    expect(this.record.due, "nothing is left to say").toEqual([]);
    const often = this.chat === "answers late" ? 2 : 1;   // until the answer is there, a later launch can't know that it was heard
    expect(count(["may-be-missing"]), "not said more often than it happened").toBeLessThanOrEqual(this.lost.length * often); expect(count(["clear-unseen"])).toBeLessThanOrEqual(this.unseen.length * often); expect(count(FAILED)).toBeLessThanOrEqual(this.troubles * often + (often - 1)); expect(count(["back"])).toBeLessThanOrEqual(count(FAILED));
  }
}

describe.each(CHAT)("a chat that %s", (chat) => {
  it.each(DURING)("first %s, then anything, with any two starts", async (first) => {
    const wrong: string[] = []; let sequences = 0;
    for (const s1 of START) for (const second of DURING) for (const s2 of START) {
      const w = new World(chat); sequences++;
      try {
        w.record = { ...m.emptyRecord() }; const l = m.decideLaunch(a, w.record, uuid(), w.place(), null, null, { fresh: false }); w.save(l.record); w.launch = l.launch; w.during("work");
        w.during(first); await w.start(s1); w.during(second); await w.start(s2); await w.end();
      } catch (e) { wrong.push(`${first} > ${s1} > ${second} > ${s2}: ${String((e as Error).message).split("\n")[0]}`); for (const p of w.locked) chmodSync(p, 0o600); }
    }
    expect(sequences).toBe(START.length * DURING.length * START.length); expect(wrong.slice(0, 12), `${wrong.length} of ${sequences}`).toEqual([]);
  }, 60_000);
});
