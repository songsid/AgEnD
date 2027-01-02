/**
 * M-5961: every pair of things that can happen to a Claude agent's conversation, one after the other, with a chat that takes what
 * it is told, refuses it, or answers late. The decisions are the real ones (claude-conversation.ts); what is expected is told from
 * outside: which conversation holds the latest work, which was given up, and what a person must have heard. Invented words only.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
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
const DURING = ["nothing", "work", "a lost message", "a /clear by AgEnD", "a /clear by AgEnD that nothing shows", "a /clear by hand", "a /clear into a file that can't be read",
  "work that no checkpoint saw", "a /resume by hand of another conversation", "its file is emptied",
  "a lost message, then a /clear by AgEnD that nothing shows"] as const;
/** How the agent comes up next. */
const START = ["again", "again without a status line", "on another account", "on another account, the copy fails", "while its file can't be read", "changed once more meanwhile", "changed once more meanwhile, the second copy fails",
  "changed once more meanwhile, the first copy fails", "a start that ends early, then again", "a respawn in the same process", "afresh, as asked",
  "on another account, the file it was in can't be read", "its CLI never comes up, then again", "Claude says it doesn't know the conversation",
  "a respawn, and Claude doesn't know the conversation", "a respawn, and Claude doesn't know it while its file can't be read", "a respawn, Claude doesn't know it, and AgEnD ends before the next launch"] as const;
const CHAT = ["takes it", "refuses until the end", "answers after the next launch", "answers while the next start copies"] as const;
type During = typeof DURING[number]; type Start = typeof START[number]; type Chat = typeof CHAT[number];
const FAILED = ["copy-failed", "unreadable", "gone"];
let serial = 0;
const uuid = () => `${String(++serial).padStart(8, "0")}-aaaa-4bbb-8ccc-dddddddddddd`;

class World {
  folder = `-w${++serial}`; at = 0; n = 0; now = 0; record = m.emptyRecord(); status: m.StatusLine | null = null; marker: object | null = null; locked: string[] = [];
  launch!: m.LaunchNote; out = new Map<string, () => void>(); opened: string | null = null; heard: Array<{ what: string; now: number }> = [];
  // ── What a person knows ──
  /** The conversation with the latest work, and its words; null: given up. */
  current: { id: string; words: string[]; at: m.Place } | null = null; retired: string[] = [];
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

  during(d: During): void {
    this.now++; const l = this.launch;
    if (d === "work" || d === "work that no checkpoint saw") {
      const word = `WORD${++this.n}.`; if (this.current?.id !== l.id) { this.giveUp(); this.current = { id: l.id, words: [], at: this.place() }; }
      this.put(l, this.text(l) + this.turn(word)); this.current!.words.push(word); this.status = { launch: l.launch, id: l.id }; if (d !== "work") return;
    } else if (d === "a /resume by hand of another conversation") { this.giveUp(); this.opened = null; const o = { ...this.place(), id: uuid() }, word = `WORD${++this.n}.`; this.put(o, this.turn(word)); this.current = { id: o.id, words: [word], at: this.place() }; this.status = { launch: l.launch, id: o.id }; }
    else if (d === "a lost message, then a /clear by AgEnD that nothing shows") { this.during("a lost message"); this.now--; this.during("a /clear by AgEnD that nothing shows"); return; }
    else if (d === "its file is emptied") { if (this.current) { this.put({ ...this.current.at, id: this.current.id }, ""); if (this.left.at(-1)?.end !== undefined || this.left.at(-1)?.back !== undefined || !this.left.length) this.left.push({ from: this.now }); this.giveUp(); this.troubles++; } }
    else if (d === "a lost message") { this.marker = { version: 1, armedAt: Date.parse("2027-06-01T00:00:00Z"), before: null }; this.lost.push(this.now); }
    else if (d !== "nothing") {
      this.giveUp(); if (d !== "a /clear by hand") this.save(m.switchedByAgend(this.record, l.launch));
      if (d === "a /clear by AgEnD that nothing shows") { this.status = null; this.unseen.push(this.now); }
      else { const t = { ...this.place(), id: uuid() }; this.put(t, JSON.stringify({ type: "mode", sessionId: t.id }) + "\n"); this.status = { launch: l.launch, id: t.id }; if (d === "a /clear into a file that can't be read") { this.lock(t); this.troubles++; } }
    }
    this.save(m.settle(a, this.record, l.launch, this.status));   // the daemon's checkpoint
  }
  async start(s: Start) {
    this.now++; const other = this.at + 1, third = this.at + 2, steps: Array<{ to: number; fails?: boolean }> =
      s === "on another account" || s === "on another account, the file it was in can't be read" ? [{ to: other }] : s === "on another account, the copy fails" ? [{ to: other, fails: true }] : s === "changed once more meanwhile" ? [{ to: other }, { to: third }] : s === "changed once more meanwhile, the second copy fails" ? [{ to: other }, { to: third, fails: true }]
      : s === "changed once more meanwhile, the first copy fails" ? [{ to: other, fails: true }, { to: third }] : s === "a start that ends early, then again" ? [{ to: other }, { to: other }] : s.startsWith("a respawn") ? [] : [{ to: this.at }];
    if (s === "again without a status line") this.status = null; if ((s === "while its file can't be read" || s === "a respawn, and Claude doesn't know it while its file can't be read") && this.current) this.lock({ ...this.current.at, id: this.current.id }); if (s === "on another account, the file it was in can't be read") this.lock(this.launch);
    if (s === "afresh, as asked") { this.giveUp(); if (this.left.at(-1)?.from === this.now - 1) this.left.pop(); }   // who asks for a new one needs no word of what was lost just before
    const fresh = s === "afresh, as asked"; let reason: string | undefined;
    for (const { to, fails } of steps) {
      this.at = to; const done = await m.decideStart(a, m.closeLaunch(a, this.record, this.status, this.marker as never), this.place(), fresh ? "asked" : false, async (from, into) => { if (fails) return { carried: false, reason: "no space" }; this.put(into, this.text(from)); if (this.current?.id === into.id) this.current.at = { account: into.account, folder: into.folder }; return { carried: true, bytes: 1, ms: 1, replacedOlderCopy: false }; });
      this.save(done.record); reason = done.reason; if (reason) this.troubles++; if (this.chat === "answers while the next start copies") this.answer();   // FleetManager holds an answer until the start has decided
    }
    const launch = (why: boolean) => { const l = m.decideLaunch(a, this.record, uuid(), this.place(), this.status, this.marker as never, { fresh: why }); this.save(l.record); this.launch = l.launch; this.marker = null; return l; };
    let noted = launch(fresh);
    if (s === "its CLI never comes up, then again") { this.save((await m.decideStart(a, m.closeLaunch(a, this.record, this.status, null), this.place(), false, async () => { throw Error("nothing to copy"); })).record); noted = launch(false); }
    if (s.endsWith("while its file can't be read") && !noted.resume) this.troubles++;   // never read before, so it isn't given to Claude: a new one, which the chat may hear
    if (s.includes("Claude") && noted.resume) {
      // It is about the conversation it was given. Gone with it is the work in it, unless nobody can look into the file.
      if (this.current?.id === noted.launch.id) { if (!(this.left.at(-1) && this.left.at(-1)!.back === undefined && this.left.at(-1)!.end === undefined)) this.left.push({ from: this.now }); if (m.lookAt(a, noted.launch) !== "unreadable") this.giveUp(); }
      this.save(m.refusedByClaude(this.record, noted.launch.launch)); this.troubles++; this.opened = null;
      if (s.endsWith("AgEnD ends before the next launch")) this.save((await m.decideStart(a, m.closeLaunch(a, this.record, this.status, null), this.place(), false, async (from, into) => { this.put(into, this.text(from)); if (this.current?.id === into.id) this.current.at = { account: into.account, folder: into.folder }; return { carried: true, bytes: 1, ms: 1, replacedOlderCopy: false }; })).record);
      const refused = noted.launch.id; noted = launch(false); expect(noted.launch.id, "what Claude refused isn't tried again in the next launch").not.toBe(refused);
    }
    for (const p of this.locked.splice(0)) chmodSync(p, 0o600);
    // A wake gives no second handover, so an agent that has one stays where it has it.
    if (s === "a respawn in the same process" && this.opened && this.opened !== this.launch.id && this.current && this.current.id !== this.launch.id && this.status !== null) expect.fail(`the conversation with the handover was left for ${noted.resume ? "another" : "a new one"}`);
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
    if (resume && this.launch.id === this.current.id) { expect(words, "all of its work is there").toEqual(this.current.words); this.current.at = this.place(); if (open) last.back = this.now; }
    else { expect(words, "no older work in its place").toEqual([]); if (!open) this.left.push({ from: this.now }); }
  }
  /** As FleetManager's sayConversationNotice does it: each once while it is on its way, used up by the chat's answer. Refused: nothing is heard. */
  say(takes = this.chat === "takes it") {
    const to = this.launch, before = [...this.out.keys()];
    for (let round = 0; round < 3; round++) for (const d of [...this.record.due]) {
      if (this.out.has(d.id) || !takes && this.chat === "refuses until the end") continue;
      this.heard.push({ what: d.what, now: this.now }); this.out.set(d.id, () => this.save(m.said(this.record, d, to))); if (takes) this.answer([d.id]);
    }
    if (this.chat === "answers after the next launch" || takes) this.answer(before);
  }
  answer(ids = [...this.out.keys()]) { for (const id of ids) { const taking = this.out.get(id); this.out.delete(id); taking?.(); } }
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
    expect(count(["may-be-missing"]), "not said more often than it happened").toBeLessThanOrEqual(this.lost.length); expect(count(["clear-unseen"])).toBeLessThanOrEqual(this.unseen.length); expect(count(FAILED)).toBeLessThanOrEqual(this.troubles); expect(count(["back"])).toBeLessThanOrEqual(count(FAILED));
  }
}

/** Every pair with every pair of starts, the chats taking turns. With every chat: `vitest run --mode all-pairs <this file>`. */
const ALL = (import.meta as { env?: { MODE?: string } }).env?.MODE === "all-pairs";
it.each(DURING)("first %s, then anything, with any two starts", async (first) => {
  const wrong: string[] = []; let sequences = 0, turn = DURING.indexOf(first);
  for (const s1 of START) for (const second of DURING) for (const s2 of START) for (const chat of ALL ? CHAT : [CHAT[turn++ % CHAT.length]!]) {
    const w = new World(chat); sequences++;
    try {
      const l = m.decideLaunch(a, w.record, uuid(), w.place(), null, null, { fresh: false }); w.save(l.record); w.launch = l.launch; w.during("work");
      w.during(first); await w.start(s1); w.during(second); await w.start(s2); await w.end();
    } catch (e) { wrong.push(`${first} > ${s1} > ${second} > ${s2}, a chat that ${chat}: ${String((e as Error).message).split("\n")[0]}`); for (const p of w.locked) chmodSync(p, 0o600); }
    if (START.indexOf(s2) === START.length - 1 && DURING.indexOf(second) % 2) turn++;   // so that no chat falls to the same pair each time
  }
  expect(sequences).toBe(START.length * DURING.length * START.length * (ALL ? CHAT.length : 1)); expect(wrong.slice(0, 12), `${wrong.length} of ${sequences}`).toEqual([]);
}, 240_000);
