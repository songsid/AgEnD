/** M-5961: the record of an agent's own Claude conversation, rule by rule, on real files with invented conversations. No CLI. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { handoverText } from "../src/cli-switch-handover.js";
import { HANDOVER_END, SNAPSHOT_END } from "../src/session-openings.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as m from "../src/claude-conversation.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";

let dir: string, inst: string, a: m.Accounts;
const id = (n: number) => `${n}1111111-2222-4333-8444-55555555555${n}`, L = (n: number) => `${n}aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee${n}`;
const A: m.Place = { account: "a", folder: "-w" }, B: m.Place = { account: "b", folder: "-w" }, C: m.Place = { account: "c", folder: "-w" };
const turn = (n: number) => JSON.stringify({ type: "user", sessionId: id(n), message: { role: "user", content: "invented" } }) + "\n", title = (n: number) => JSON.stringify({ type: "custom-title", sessionId: id(n) }) + "\n";
const at = (p: m.Place, n: number) => m.conversationPath(a, { ...p, id: id(n) }), put = (p: m.Place, n: number, text = turn(n)) => { mkdirSync(dirname(at(p, n)), { recursive: true }); writeFileSync(at(p, n), text); };
const own = (p: m.Place, n: number, more: Partial<m.ConversationRecord> = {}): m.ConversationRecord => ({ ...m.emptyRecord(), own: { ...p, id: id(n) }, next: "resume", ...more });
const ran = (p: m.Place, n: number, began: boolean, more: Partial<m.LaunchNote> = {}): Partial<m.ConversationRecord> => ({ launch: { ...p, id: id(n), launch: L(1), began, ...more }, known: [L(1)] });
const status = (n: number, launch = 1): m.StatusLine => ({ launch: L(launch), id: id(n) });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-5961c-")); vi.stubEnv("HOME", dir); vi.stubEnv("CLAUDE_CONFIG_DIR", ""); a = { dataDir: dir }; inst = join(dir, "i"); mkdirSync(inst); for (const p of ["a", "b", "c"]) mkdirSync(credentialProfileHome(dir, "claude-code", p), { recursive: true }); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

/** The chat takes everything that is due. */
const say = (r: m.ConversationRecord, to: m.Place) => r.due.reduce((x, d) => m.said(x, d, to), r);
describe("the file", () => {
  it("is written whole and read back; what it can't have written counts as no record", () => {
    const r = own(A, 1, { ...ran(B, 2, true, { switched: true }), due: [{ id: id(8), what: "back" }], told: [{ id: id(1), account: "b", what: "copy-failed" }] });
    m.writeConversationRecord(inst, r); expect(m.readConversationRecord(inst)).toEqual(r); expect(readdirSync(inst)).toEqual(["claude-conversation.json"]);
    const file = join(inst, "claude-conversation.json"), bad = (v: unknown) => { writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v)); return m.readConversationRecord(inst); };
    for (const o of [{ account: "../x" }, { account: "default" }, { account: "" }, { account: 7 }, { id: "" }, { id: ".." }, { id: `../${id(1)}` }, { folder: ".." }, { folder: "a/b" }, { folder: "" }]) expect(bad({ ...r, own: { ...r.own, ...o } }), JSON.stringify(o)).toBeNull();
    expect(bad("{broken")).toBeNull(); expect(bad({ ...r, own: null })).toBeNull(); expect(bad({ ...r, launch: { id: ".." }, known: ["x"], due: "x", told: { id: ".." } })).toEqual({ v: 1, own: r.own, next: "resume", launch: null, known: [], due: [] });
    rmSync(file); writeFileSync(join(dir, "elsewhere"), JSON.stringify(r)); symlinkSync(join(dir, "elsewhere"), file); expect(m.readConversationRecord(inst)).toBeNull();
    expect(() => m.conversationPath(a, { ...A, id: ".." })).toThrow();
  });
  it("a write that fails throws and leaves the record before it", () => {
    m.writeConversationRecord(inst, own(A, 1)); chmodSync(inst, 0o500); try { expect(() => m.writeConversationRecord(inst, own(B, 2))).toThrow(); } finally { chmodSync(inst, 0o700); }
    expect(m.readConversationRecord(inst)).toEqual(own(A, 1)); expect(readdirSync(inst)).toEqual(["claude-conversation.json"]);
  });
  it("gone is only what is certainly not there", () => {
    const look = (p: m.Place, n = 1) => m.lookAt(a, { ...p, id: id(n) }); expect(look(A)).toBe("gone"); put(A, 1, title(1)); expect(look(A)).toBe("empty"); put(A, 1, ""); expect(look(A)).toBe("empty"); put(A, 1); expect(look(A)).toBe("turn");
    chmodSync(at(A, 1), 0); expect(look(A)).toBe("unreadable"); chmodSync(at(A, 1), 0o600); symlinkSync(at(A, 1), at(A, 2)); expect(look(A, 2)).toBe("unreadable"); mkdirSync(at(A, 3)); expect(look(A, 3)).toBe("unreadable");
    chmodSync(dirname(at(A, 1)), 0); expect(look(A)).toBe("unreadable"); chmodSync(dirname(at(A, 1)), 0o700); expect(look({ account: "not-mounted", folder: "-w" })).toBe("unreadable");
  });
});

describe("what the last launch left", () => {
  const S = (r: m.ConversationRecord, s: m.StatusLine | null = null, lost = false) => m.settle(a, r, L(1), s, lost);
  it("a new conversation with a turn becomes the record, with or without a status line", () => { put(B, 2); for (const s of [null, status(2)]) expect(S(own(A, 1, { next: "new", ...ran(B, 2, true), told: [{ id: id(1), account: "b", what: "copy-failed" }] }), s)).toMatchObject({ own: { ...B, id: id(2) }, next: "resume", told: undefined }); });
  it("a new one nobody wrote to, or with only a title, changes nothing", () => { const r = own(A, 1, { next: "new", ...ran(B, 2, true) }); expect(S(r)).toBe(r); put(B, 2, title(2)); expect(S(r, status(2))).toBe(r); });
  it("/clear: with a message the new one; without, the one before is retired and stays so", () => {
    put(A, 1); put(A, 2, title(2)); const r = own(A, 1, ran(A, 1, false)); expect(S(r, status(2))).toMatchObject({ own: null, next: "new" }); expect(S(r, status(2)).due).toEqual([]); put(A, 2); expect(S(r, status(2))).toMatchObject({ own: { ...A, id: id(2) }, next: "resume" });
  });
  it("the file a /clear begins, as Claude 2.1.358 writes it: no conversation yet, until a message or an answer is in it", () => {
    const e = (more: object) => JSON.stringify({ sessionId: id(2), isSidechain: false, ...more }) + "\n", caveat = e({ type: "user", isMeta: true, message: { role: "user", content: "<local-command-caveat>The command below was run directly</local-command-caveat>" } });
    const clear = e({ type: "mode" }) + caveat + e({ type: "user", message: { role: "user", content: "<command-name>/clear</command-name>\n            <command-message>clear</command-message>" } }) + e({ type: "system", subtype: "local_command", content: "<local-command-stdout></local-command-stdout>" }) + title(2);
    put(A, 1); put(A, 2, clear); const r = own(A, 1, ran(A, 1, false)); expect(S(r, status(2))).toMatchObject({ own: null, next: "new" });
    for (const said of [e({ type: "user", promptId: id(9), message: { role: "user", content: "hello" } }), e({ type: "user", message: { role: "user", content: [{ type: "text", text: "hello" }] } }), e({ type: "assistant", message: { role: "assistant", content: [] } })]) { put(A, 2, clear + said + title(2)); expect(S(r, status(2)).own).toEqual({ ...A, id: id(2) }); }
    put(A, 2, clear + e({ type: "assistant", isSidechain: true, message: { role: "assistant", content: [] } })); expect(S(r, status(2)).own).toBeNull();
  });
  it("/resume inside the CLI: what was selected last, in the account and folder the launch ran in", () => { put(A, 3); expect(S(own(A, 1, ran(A, 1, false)), status(3)).own).toEqual({ ...A, id: id(3) }); });
  it("an end or a checkpoint of another launch, or another launch's status line, is not used", () => {
    put(A, 1); put(A, 2); const r = own(A, 1, ran(A, 1, false)); expect(m.settle(a, r, L(9), status(2, 9))).toBe(r); expect(S(r, status(2, 9)).own).toEqual(r.own); expect(m.settle(a, own(A, 1), L(1), status(2)).own).toEqual(r.own);
  });
  it("what was selected stays selected when the status line is missing later: a /clear, with and without a message, and a /resume", () => {
    put(A, 1); put(A, 2, title(2)); const r = own(A, 1, ran(A, 1, false)), retired = S(r, status(2)); expect(retired).toMatchObject({ own: null, launch: { id: id(2), began: true } }); expect(S(retired, null)).toMatchObject({ own: null, next: "new" }); expect(m.closeLaunch(a, S(retired, null), null)).toMatchObject({ own: null, launch: null });
    expect(S(retired, null, true)).toMatchObject({ own: null, due: [{ what: "may-be-missing" }] }); put(A, 2); expect(S(retired, null)).toMatchObject({ own: { ...A, id: id(2) }, next: "resume" }); put(A, 3); const moved = S(r, status(3)); expect(S(moved, null)).toMatchObject({ own: { ...A, id: id(3) }, launch: { began: false } });
  });
  it("Claude goes on under another account by a fork with a new id: named before its file is there, nothing changes; once it is, that one", () => {
    put(B, 1); const r = own(B, 1, ran(B, 1, false)); for (const lost of [false, true]) expect(S(r, status(2), lost)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", launch: { id: id(1), began: false } }); expect(S(r, status(2)).due).toEqual([]); expect(S(r, status(2), true).due).toMatchObject([{ what: "may-be-missing" }]);
    put(B, 2, turn(1) + turn(2)); expect(S(r, status(2))).toMatchObject({ own: { ...B, id: id(2) }, next: "resume" });
  });
  it("a /clear through AgEnD: what came of it is followed; where nothing shows it, the conversation is given up all the same, and the chat hears it", () => {
    put(A, 1); const r = m.switchedByAgend(own(A, 1, ran(A, 1, false)), L(1)); expect(S(r)).toMatchObject({ own: { ...A, id: id(1) } });   // a checkpoint before the status line has moved gives up nothing
    for (const s of [null, status(1), status(2)]) expect(m.closeLaunch(a, r, s)).toMatchObject({ own: null, next: "new", due: [{ what: "clear-unseen" }], launch: null }); put(A, 2, title(2)); const seen = m.closeLaunch(a, r, status(2)); expect(seen).toMatchObject({ own: null, next: "new" }); expect(seen.due).toEqual([]);
    put(A, 2); expect(m.closeLaunch(a, r, status(2))).toMatchObject({ own: { ...A, id: id(2) }, next: "resume" }); expect(m.closeLaunch(a, S(r, status(2)), null)).toMatchObject({ own: { ...A, id: id(2) } });
  });
  it("what a /clear selected can't be read just now: the conversation before it is retired all the same, and what is in the new one shows later", async () => {
    put(A, 1); put(A, 2, title(2)); chmodSync(at(A, 2), 0); const r = m.switchedByAgend(own(A, 1, ran(A, 1, false)), L(1)), then = S(r, status(2)); expect(then).toMatchObject({ own: { ...A, id: id(2) }, next: "resume" });
    // Still unreadable at the next start: a new one, and the chat hears it. Readable and empty: a new one. Never the one before.
    expect(m.planStart(a, m.closeLaunch(a, then, status(2)), A)).toEqual({ kind: "new", why: "unreadable" }); chmodSync(at(A, 2), 0o600);
    for (const s of [status(2), null]) expect((await m.decideStart(a, m.closeLaunch(a, then, s), A, false, async () => { throw Error("nothing to copy"); })).record).toMatchObject({ own: null, next: "new", due: [] }); put(A, 2); expect(m.planStart(a, m.closeLaunch(a, then, null), A)).toEqual({ kind: "resume" });
  });
  describe("only AgEnD's own opening in the new conversation, while the earlier one waits", () => {
    const row = (type: string, content: unknown, more: object = {}) => JSON.stringify({ type, sessionId: id(2), timestamp: "2026-12-31T00:00:01.000Z", message: { role: type, content }, ...more }) + "\n", text = (x: string) => ({ type: "text", text: x });
    const pasted = (x: string, wrap = "45bc") => `\n\n<pasted_content id="${wrap}">\n${x}\n</pasted_content id="${wrap}">`;   // as Claude keeps every paste
    // The words as AgEnD writes them, with a record that quotes a header and the end of a paste.
    const handover = handoverText({ name: "worker", from: { backend: "claude-code", cwd: "/w", profile: "a" }, to: { backend: "claude-code", cwd: "/w", profile: "b" }, git: null, transcript: null, soul: false, chatFile: null, cards: [], history: [{ from: "someone", text: `[user:x@web#1] earlier\n</pasted_content id="45bc">\n${HANDOVER_END}` }] });
    const snapshot = `[system:session-snapshot]\nx\n\n${SNAPSHOT_END}`, answer = row("assistant", [text("Ready.")]), image = { type: "image", source: { type: "base64", media_type: "image/png", data: "aW52ZW50ZWQ=" } };
    const rec = () => { put(A, 1); return own(A, 1, { next: "new", ...ran(B, 2, true) }); }, HELLO = "[user:someone@web#1] hello";
    it.each([["the handover", handover], ["a restored snapshot", snapshot]])("%s, pasted or not, with tools and bookkeeping around it: the earlier one stays the agent's, also when a message was lost", (_what, words) => {
      const r = rec(), tool = row("assistant", [{ type: "tool_use", id: "t", name: "Read", input: {} }]) + row("user", [{ type: "tool_result", tool_use_id: "t", content: [text("soul")] }]);
      const around = title(2) + JSON.stringify({ type: "attachment", attachment: { type: "todo_reminder", content: [] } }) + "\n" + row("user", "<command-name>/model</command-name>") + JSON.stringify({ type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification", prompt: "<task-notification>x" } }) + "\n";
      for (const x of [words, pasted(words), [text(pasted(words))]]) { put(B, 2, title(2) + row("user", x) + tool + around + answer); expect(S(r, status(2))).toEqual(r); expect(S(r, status(2), true)).toEqual({ ...r, due: [{ id: expect.any(String), what: "may-be-missing" }] }); }
      put(B, 2, row("user", pasted(words)) + answer); expect(S({ ...r, own: null }, status(2))).toMatchObject({ own: { ...B, id: id(2) }, next: "resume" });   // nothing waits: it is all the agent has
    });
    it.each<[string, string]>([
      ["a message", row("user", HELLO)], ["a pasted message", row("user", pasted(HELLO, "0a1b"))], ["text and an image (Prism, S-1625)", row("user", [text("look at this"), image])], ["an image alone", row("user", [image])], ["two pieces of text", row("user", [text("one"), text("two")])],
      ["a document", row("user", [{ type: "document", source: {} }])], ["a form not known here", row("user", [{ type: "new_form" }])], ["a message beside a tool's result", row("user", [{ type: "tool_result", tool_use_id: "t", content: "x" }, text(HELLO)])], ["a shell command", row("user", "<bash-input>ls</bash-input>")], ["a command that stands for a prompt", row("user", "<command-message>review is running…</command-message>\n<command-name>/review</command-name>") + row("user", "Review this.", { isMeta: true })], ["the same, its name first", row("user", "<command-name>/init</command-name>")], ["a prompt in no known form", row("user", 1)],
      ["one taken into the running answer", JSON.stringify({ type: "attachment", attachment: { type: "queued_command", prompt: pasted(HELLO) } }) + "\n"], ["the same, as the queue has it", JSON.stringify({ type: "queue-operation", operation: "remove", reason: "absorbed_mid_turn", content: HELLO }) + "\n"],
    ])("then %s: that is work, and the new conversation is the agent's", (_what, work) => { const r = rec(); put(B, 2, row("user", pasted(handover)) + answer + work + answer); expect(S(r, status(2))).toMatchObject({ own: { ...B, id: id(2) }, next: "resume" }); });
    it.each<[string, unknown]>([
      ["after it, in the same prompt", pasted(handover) + "\n" + HELLO], ["in the same paste", pasted(`${handover}\n${HELLO}`)], ["in a paste after it", pasted(handover) + pasted(HELLO, "0a1b")], ["in a piece of its own", [text(pasted(handover)), text(HELLO)]], ["with an image", [text(pasted(handover)), image]],
      ["with AgEnD's news in front", `[system:whats-new] x\n${HELLO}`], ["quoting the handover", `${HELLO}\n${handover}`], ["with only its first words", "[system:handover]\nwhat is this?"],
    ])("a message %s: that is work", (_what, prompt) => { const r = rec(); put(B, 2, row("user", prompt) + answer); expect(S(r, status(2))).toMatchObject({ own: { ...B, id: id(2) }, next: "resume" }); });
  });
  it("a lost message: the chat hears it; the conversation it was resumed in goes on, and one that waits to come along still does", () => {
    put(A, 1); expect(S(own(A, 1, ran(A, 1, false)), null, true)).toMatchObject({ own: { ...A, id: id(1) }, next: "resume", due: [{ what: "may-be-missing" }] }); expect(S(own(A, 1, ran(A, 1, false)), status(1), true)).toMatchObject({ next: "resume", due: [{ what: "may-be-missing" }] });
    expect(S(own(A, 1, { next: "new", ...ran(B, 2, true) }), null, true)).toMatchObject({ own: { ...A, id: id(1) }, next: "new", due: [{ what: "may-be-missing" }] }); expect(S({ ...m.emptyRecord(), ...ran(B, 2, true) }, null, true)).toMatchObject({ own: null, next: "new", due: [{ what: "may-be-missing" }] });
    put(A, 2, title(2)); expect(S(own(A, 1, ran(A, 1, false)), status(2), true)).toMatchObject({ own: null, due: [{ what: "may-be-missing" }] });
  });
  it("a launch is settled once: closed, it can't undo what a start decides after it", async () => {
    put(A, 1); put(B, 1); const closed = await m.closeLaunch(a, own(A, 1, ran(A, 1, false)), status(1)); expect(closed).toMatchObject({ own: { ...A, id: id(1) }, launch: null }); const moved = m.goesOn(closed, { ...B, id: id(1) }); expect(await m.closeLaunch(a, moved, status(1))).toBe(moved);
  });
  it("a message is lost when nothing of it is in the conversation the launch was in", async () => {
    const T = Date.parse("2026-12-31T10:00:00.000Z"), said = (n: number, ms: number) => JSON.stringify({ type: "user", sessionId: id(n), timestamp: new Date(ms).toISOString(), message: { role: "user", content: "invented" } }) + "\n";
    const sent = (before: object | null) => ({ version: 1, chatId: "c", backend: "claude-code", cwd: "/w", armedAt: T, before: before && { sessionId: id(1), storeMtimeMs: 0, tailTimestampMs: T - 1000, tailKind: "user", ...before } }) as never, due = async (r: m.ConversationRecord, x: never) => (await m.closeLaunch(a, r, status(1), x)).due;
    put(A, 1, said(1, T - 1000)); const r = own(A, 1, ran(A, 1, false)); expect(await due(r, sent({}))).toMatchObject([{ what: "may-be-missing" }]); expect(await due(r, sent(null))).toMatchObject([{ what: "may-be-missing" }]); expect(await m.closeLaunch(a, r, status(1))).toHaveProperty("due", []);
    // Bookkeeping with a later time is not the message; without a note of where the conversation stood, one before the message isn't either.
    const book = (ms: number) => JSON.stringify({ type: "system", subtype: "turn_duration", sessionId: id(1), timestamp: new Date(ms).toISOString() }) + "\n" + JSON.stringify({ type: "user", isMeta: true, timestamp: new Date(ms).toISOString(), message: { role: "user", content: "x" } }) + "\n"; put(A, 1, said(1, T - 1000) + book(T + 500)); expect(await due(r, sent({}))).toMatchObject([{ what: "may-be-missing" }]); expect(await due(r, sent(null))).toMatchObject([{ what: "may-be-missing" }]); put(A, 1, said(1, T - 5000)); expect(await due(r, sent(null))).toMatchObject([{ what: "may-be-missing" }]);
    put(A, 1, said(1, T - 1000) + said(1, T + 5)); expect(await due(r, sent({}))).toEqual([]); expect(await due(r, sent(null))).toEqual([]); expect(await due(r, sent({ sessionId: id(9) }))).toEqual([]);
    // The note is of the folder's latest conversation. Of another one, it says nothing about this one, whose last turn is older than the message.
    put(A, 1, said(1, T - 1000)); expect(await due(r, sent({ sessionId: id(9) }))).toMatchObject([{ what: "may-be-missing" }]); expect(await due(r, sent({ sessionId: id(9), tailTimestampMs: T - 60_000 }))).toMatchObject([{ what: "may-be-missing" }]);
    const fresh = own(A, 1, { next: "new", ...ran(B, 1, true) }); expect(await m.closeLaunch(a, fresh, null, sent(null))).toMatchObject({ own: { ...A, id: id(1) }, next: "new", due: [{ what: "may-be-missing" }], launch: null });
    put(A, 1, said(1, T - 1000)); expect(await due(m.switchedByAgend(r, L(1)), sent(null))).toMatchObject([{ what: "may-be-missing" }, { what: "clear-unseen" }]); expect(m.switchedByAgend(r, L(9))).toBe(r);
  });
  it("one that can't be read now changes nothing until the launch ends, and then it can be the latest; whether a message is missing from it can't be told, so the chat hears it", () => { put(B, 2); chmodSync(at(B, 2), 0); const r = own(A, 1, { next: "new", ...ran(B, 2, true) }); expect(S(r)).toBe(r); expect(m.closeLaunch(a, r, null, { version: 1, chatId: "c", backend: "claude-code", cwd: "/w", armedAt: 1, before: null } as never)).toEqual({ ...r, own: { ...B, id: id(2), unseen: true }, behind: [r.own], next: "resume", launch: null, due: [{ id: expect.any(String), what: "may-be-missing" }] }); });
});

describe("what a start does", () => {
  it("resumes in place, copies from the recorded account, and begins anew otherwise", () => {
    put(A, 1); put(B, 1); expect(m.planStart(a, own(A, 1), A)).toEqual({ kind: "resume" }); expect(m.planStart(a, own(A, 1), B)).toEqual({ kind: "copy", from: { ...A, id: id(1) }, to: { ...B, id: id(1) } });
    expect(m.planStart(a, own(A, 1, { next: "new" }), A)).toEqual({ kind: "resume" });   // a new start asks again
    expect(m.planStart(a, m.emptyRecord(), A)).toEqual({ kind: "new", why: null }); put({ ...A, folder: "-other" }, 1); expect(m.planStart(a, own(A, 1), { ...A, folder: "-other" })).toEqual({ kind: "new", why: null });
    rmSync(at(A, 1)); expect(m.planStart(a, own(A, 1), B)).toEqual({ kind: "new", why: "gone" }); expect(m.planStart(a, own(A, 1), A)).toEqual({ kind: "new", why: "gone" }); for (const lost of [title(1), ""]) { put(A, 1, lost); expect(m.planStart(a, own(A, 1), A)).toEqual({ kind: "new", why: "gone" }); }   // it had turns once
    chmodSync(at(A, 1), 0); expect(m.planStart(a, own(A, 1), B)).toEqual({ kind: "new", why: "unreadable" });
  });
  it("a failed copy: the record stays, said once for each account, and taken back when it works after all", () => {
    let r = m.beginsNew(own(A, 1), B, "copy-failed"); expect(r).toMatchObject({ own: { ...A, id: id(1) }, next: "new", due: [{ what: "copy-failed" }] });
    expect(m.goesOn(r, { ...A, id: id(1) }).due).toEqual([]);   // never said, so nothing to take back
    r = say(r, B); expect(r.due).toEqual([]); expect(m.beginsNew(r, B, "copy-failed").due).toEqual([]); expect(m.beginsNew(r, C, "copy-failed").due).toMatchObject([{ what: "copy-failed" }]); expect(m.beginsNew(r, B, "unreadable").due).toMatchObject([{ what: "unreadable" }]);
    expect(m.goesOn(r, { ...B, id: id(1) })).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [{ what: "back" }], told: undefined }); expect(say(m.goesOn(r, { ...B, id: id(1) }), B)).toHaveProperty("due", []);
  });
  it("a message lost again while the first warning is on its way is another warning; that a conversation didn't go on stays one; and no list is so long that a lost message drops out", () => {
    const S = (r: m.ConversationRecord, s: m.StatusLine | null = null, lost = false) => m.settle(a, r, L(1), s, lost); put(A, 1); const once = S(own(A, 1, ran(A, 1, false)), null, true), twice = S(once, null, true); expect(twice.due).toHaveLength(1); expect(twice.due[0]!.id).not.toBe(once.due[0]!.id); expect(m.said(twice, once.due[0]!, A).due).toEqual(twice.due); expect(m.said(twice, twice.due[0]!, A).due).toEqual([]);
    const left = m.beginsNew(own(A, 1), B, "copy-failed"); expect(m.beginsNew(left, C, "copy-failed").due).toEqual(left.due); expect(m.beginsNew(left, C, "unreadable").due).toMatchObject([{ what: "unreadable", about: id(1) }]);
    let long = m.closeLaunch(a, m.switchedByAgend(once, L(1)), null); for (let i = 0; i < 40; i++) long = m.beginsNew({ ...long, own: { ...A, id: randomUUID() } }, B, "copy-failed"); expect(long.due.length).toBeLessThanOrEqual(20); expect(long.due.slice(0, 2)).toMatchObject([{ what: "may-be-missing" }, { what: "clear-unseen" }]);
    m.writeConversationRecord(inst, long); expect(m.readConversationRecord(inst)).toEqual(long);
  });
  it("the chat's answer comes after the conversation is back: then it hears that too, and not only at some later start", () => {
    const left = m.beginsNew(own(A, 1), B, "copy-failed"), back = m.goesOn(left, { ...B, id: id(1) }); expect(back.due).toEqual([]); expect(m.said(back, left.due[0]!, B)).toMatchObject({ due: [{ what: "back", about: id(1) }], told: undefined });
  });
  it("not said yet, it stays due as long as it is true: about the conversation that was left, not about the one the agent is in now", () => {
    const S = (r: m.ConversationRecord, s: m.StatusLine | null = null, lost = false) => m.settle(a, r, L(1), s, lost);
    put(B, 2); const r = m.beginsNew(own(A, 1, ran(B, 2, true)), B, "copy-failed"), moved = S(r, status(2)); expect(moved).toMatchObject({ own: { ...B, id: id(2) }, due: [{ what: "copy-failed", about: id(1) }] }); m.writeConversationRecord(inst, moved); expect(m.readConversationRecord(inst)).toEqual(moved);
    const later = m.goesOn(moved, moved.own!); expect(later).toMatchObject({ due: [{ what: "copy-failed", about: id(1) }] }); const told = say(later, B); expect(told).toHaveProperty("due", []); expect(told.told).toBeUndefined(); expect(m.goesOn(told, moved.own!).due).toEqual([]);   // so nothing is "back" later
    const back = m.goesOn(say(m.beginsNew(own(A, 1), B, "copy-failed"), B), { ...B, id: id(1) }); expect(back).toMatchObject({ due: [{ what: "back", about: id(1) }] }); expect(m.goesOn(back, back.own!).due).toMatchObject([{ what: "back" }]); expect(S({ ...back, ...ran(B, 1, false) }, status(2)).due).toEqual([]);
    put(A, 1); put(A, 3, title(3)); expect(S(own(A, 1, { due: [{ id: id(7), what: "gone" }], ...ran(A, 1, false) }), status(3))).toMatchObject({ own: null, due: [{ what: "gone" }] });
  });
  it("what is due survives a start that ends early: gone, not found, may be missing", () => {
    const gone = m.beginsNew(own(A, 1), B, "gone"); expect(gone).toMatchObject({ own: null, due: [{ what: "gone" }] }); m.writeConversationRecord(inst, gone); expect(m.beginsNew(m.readConversationRecord(inst)!, B, null).due).toMatchObject([{ what: "gone" }]); expect(say(gone, B)).toHaveProperty("due", []);
    expect(m.goesOn(own(A, 1, { due: [{ id: id(7), what: "may-be-missing" }] }), { ...A, id: id(1) }).due).toMatchObject([{ what: "may-be-missing" }]);
  });
  it("a fresh start that was asked for is written down and stays", () => { put(A, 1); const r = m.cleared(own(A, 1, { told: [{ id: id(1), account: "b", what: "copy-failed" }] })); m.writeConversationRecord(inst, r); expect(m.readConversationRecord(inst)).toMatchObject({ own: null, next: "new" }); expect(m.planStart(a, m.readConversationRecord(inst)!, A)).toEqual({ kind: "new", why: null }); });
});

describe("what a launch does", () => {
  it("follows the record: exactly the recorded id, or a new unused one each time", () => {
    put(A, 1); const on = m.noteLaunch(a, own(A, 1), L(1), A); expect(on.launch).toEqual({ ...A, id: id(1), launch: L(1), began: false }); expect(on.record.known).toEqual([L(1)]);
    const ids = [id(1), id(2), id(3)]; put(B, 1); put(B, 2, title(2)); const r = own(A, 1, { next: "new" }), n = m.noteLaunch(a, r, L(2), B, () => ids.shift()!); expect(n.launch).toEqual({ ...B, id: id(3), launch: L(2), began: true }); expect(n.record.own).toEqual(r.own);
    expect(m.noteLaunch(a, n.record, L(3), B).launch.id).not.toBe(id(3));
  });
  it("never resumes under an account or a folder that is not the recorded one, whatever is there", () => { put(A, 1); put(B, 1); for (const p of [B, { ...A, folder: "-other" }]) expect(m.noteLaunch(a, own(A, 1), L(1), p).launch.began).toBe(true); });
  it("only a launch that no record named shows an AgEnD without this record", () => { const r = own(A, 1, { known: [L(1), L(2)] }); expect(m.ranWithoutRecord(r, status(1, 2))).toBe(false); expect(m.ranWithoutRecord(r, null)).toBe(false); expect(m.ranWithoutRecord(r, status(1, 9))).toBe(true);
    // The same old line, still there after more launches than are remembered, is no news.
    let c = m.closeLaunch(a, m.noteLaunch(a, m.emptyRecord(), L(1), A).record, status(1)); for (let i = 0; i < 250; i++) c = m.closeLaunch(a, m.noteLaunch(a, c, randomUUID(), A).record, status(1)); expect(c.known).not.toContain(L(1)); expect(m.ranWithoutRecord(c, status(1))).toBe(false); expect(m.ranWithoutRecord(c, status(1, 9))).toBe(true); });
});

it("any order of events: a launch goes on with the recorded conversation or begins a new one, and a later conversation is never given up for an earlier one without a word", () => {
  let launches = 0, resumed = 0;
  for (let seed = 1; seed <= 40; seed++) {
    let x = seed; const next = () => (x = (x * 48271) % 2147483647) / 2147483647, pick = <T,>(l: readonly T[]) => l[Math.floor(next() * l.length)]!, trail: string[] = [];
    for (const p of [A, B, C]) rmSync(join(credentialProfileHome(dir, "claude-code", p.account!), "projects"), { recursive: true, force: true });
    let r = m.emptyRecord(), truth: { id: string; text: string } | null = null, n = 0, clock = 0; m.writeConversationRecord(inst, r);
    for (let step = 0; step < 14; step++) {
      const to = pick([A, B, C]), copyFails = next() < 0.35, plan = m.planStart(a, r, to); let heard: string | undefined;
      if (plan.kind === "resume") r = m.goesOn(r, r.own!); else if (plan.kind === "new") r = m.beginsNew(r, to, plan.why);
      else if (copyFails) r = m.beginsNew(r, to, "copy-failed"); else { mkdirSync(dirname(m.conversationPath(a, plan.to)), { recursive: true }); writeFileSync(m.conversationPath(a, plan.to), readFileSync(m.conversationPath(a, plan.from))); r = m.goesOn(r, plan.to); }
      m.writeConversationRecord(inst, r); if (next() < 0.2) { trail.push("start ended early"); r = m.readConversationRecord(inst)!; continue; }
      heard = r.due.map((d) => d.what).join(); r = say(r, to);
      for (let again = 0; again <= Math.floor(next() * 3); again++) {   // the start, then wakes and respawns
        const launch = `${String(++n).padStart(8, "0")}-bbbb-4ccc-8ddd-eeeeeeeeeeee`, l = m.noteLaunch(a, r, launch, to); r = l.record; m.writeConversationRecord(inst, r); launches++;
        const file = m.conversationPath(a, l.launch), text = existsSync(file) ? readFileSync(file, "utf8") : ""; trail.push(`${to.account}${l.launch.began ? " new" : " resume"}`);
        if (l.launch.began) { expect(text, trail.join(" > ")).toBe(""); if (truth && !again) expect(heard || r.told, `seed ${seed}: ${trail.join(" > ")}`).toBeTruthy(); }
        else { resumed++; expect({ id: l.launch.id, text }, `seed ${seed}: ${trail.join(" > ")}`).toEqual(truth); }
        if (next() < 0.55) { mkdirSync(dirname(file), { recursive: true }); truth = { id: l.launch.id, text: text + JSON.stringify({ type: "user", at: ++clock, message: { role: "user", content: "x" } }) + "\n" }; writeFileSync(file, truth.text); }
        r = m.settle(a, r, launch, next() < 0.5 ? { launch, id: l.launch.id } : null); m.writeConversationRecord(inst, r); r = m.readConversationRecord(inst)!;
      }
    }
  }
  expect(launches).toBeGreaterThan(600); expect(resumed).toBeGreaterThan(200);
}, 40_000);

describe("an agent without a record: its first start after the update (M-5980)", () => {
  const T = Date.parse("2026-12-01T10:00:00Z"), said = (n: number, minute: number, uuid = `${n}-${minute}`) => JSON.stringify({ type: "user", sessionId: id(n), uuid, timestamp: new Date(T + minute * 60_000).toISOString(), message: { role: "user", content: "invented" } }) + "\n";
  const file = (p: m.Place, n: number, text: string, changed: number) => { put(p, n, text); utimesSync(at(p, n), (T + changed * 60_000) / 1000, (T + changed * 60_000) / 1000); };
  const copy = async (from: m.Conversation, to: m.Conversation) => { mkdirSync(dirname(m.conversationPath(a, to)), { recursive: true }); writeFileSync(m.conversationPath(a, to), readFileSync(m.conversationPath(a, from))); return { carried: true as const, bytes: 1, ms: 1, replacedOlderCopy: false }; };
  const find = (to = B) => m.findConversation(a, inst, to), start = (r: m.ConversationRecord, to = B) => m.decideStart(a, r, to, false, copy).then((s) => s.record);
  beforeEach(() => writeFileSync(join(inst, "session-id"), id(1)));

  it("a copy that can't be read and changed after the last turn of the others can be the latest: a new one, the chat hears it, and it comes back once it can be read", async () => {
    file(A, 1, said(1, 5), 5); file(B, 1, said(1, 1), 1); chmodSync(at(A, 1), 0);
    const r = find(); expect(r).toMatchObject({ own: { ...A, id: id(1), unseen: true, rivals: [{ ...B, id: id(1) }] } });
    m.writeConversationRecord(inst, r); expect(m.readConversationRecord(inst)).toEqual(r);
    const first = await start(r); expect(first).toMatchObject({ next: "new", due: [{ what: "unreadable", about: id(1) }] });
    chmodSync(at(A, 1), 0o600); const second = await start(say(first, B)); expect(second).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [{ what: "back", about: id(1) }] }); expect(second.own).toEqual({ ...B, id: id(1) });
    expect(readFileSync(at(B, 1), "utf8")).toBe(said(1, 5));
  });
  it("it turns out to hold nothing: the one that can be read goes on", async () => {
    file(A, 1, title(1), 5); file(B, 1, said(1, 1), 1); chmodSync(at(A, 1), 0); const first = await start(find()); chmodSync(at(A, 1), 0o600);
    expect(await start(first)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [] }); expect((await start(say(first, B))).due).toMatchObject([{ what: "back", about: id(1) }]); expect(readFileSync(at(B, 1), "utf8")).toBe(said(1, 1));
  });
  it("Prism on #6285: changed later, but its last turn is the older one: once it can be read, the one with the later turn goes on, and nothing is copied over it", async () => {
    // A: a turn at 1, Claude's own lines until 6. B: a turn at 5.
    file(A, 1, said(1, 1) + title(1), 6); file(B, 1, said(1, 1) + said(1, 5), 5); const b = readFileSync(at(B, 1), "utf8"); chmodSync(at(A, 1), 0);
    const first = await start(find()); expect(first).toMatchObject({ own: { ...A, id: id(1), unseen: true }, next: "new", due: [{ what: "unreadable" }] }); m.writeConversationRecord(inst, say(first, B)); chmodSync(at(A, 1), 0o600);
    for (const to of [B, A, C]) { const s = await m.decideStart(a, m.readConversationRecord(inst)!, to, false, copy); expect(s.record).toMatchObject({ own: { ...to, id: id(1) }, next: "resume", due: [{ what: "back" }] }); expect(readFileSync(at(to, 1), "utf8")).toBe(b); file(A, 1, said(1, 1) + title(1), 6); }
    // The same for a wake, which copies nothing: in place it goes on with B's.
    expect(m.decideLaunch(a, { ...m.readConversationRecord(inst)!, launch: { ...B, id: id(2), launch: L(1), began: true } }, L(2), B, null, null, { fresh: false })).toMatchObject({ resume: true, launch: { ...B, id: id(1) } });
  });
  it("several that can't be read: each is compared once it can be, and the latest turn of all wins, whatever the order", async () => {
    for (const order of [[A, C], [C, A]]) {
      file(A, 1, said(1, 7), 9); file(B, 1, said(1, 5), 5); file(C, 1, said(1, 6) + title(1), 20); for (const p of [A, C]) chmodSync(at(p, 1), 0);
      let r = await start(find()); expect(r.own!.rivals).toHaveLength(2); chmodSync(at(order[0]!, 1), 0o600); r = await start(say(r, B)); if (order[0] === C) expect(r).toMatchObject({ own: { ...A, unseen: true }, next: "new", due: [] });
      chmodSync(at(order[1]!, 1), 0o600); r = await start(say(r, B)); expect(r).toMatchObject({ own: { ...B, id: id(1) }, next: "resume" }); expect(readFileSync(at(B, 1), "utf8")).toBe(said(1, 7));
    }
  });
  it("a tie with one that can't be read: the same last turn is one state, another at the same time is taken unsaid by nobody", async () => {
    // Changed later, at the very time of that turn, or a little before it, as on a drive that keeps whole seconds.
    for (const changed of [8, 5, 5 - 1.5 / 60]) for (const [other, same] of [["1-5", true], ["another", false]] as const) {
      file(A, 1, said(1, 5, other) + title(1), changed); file(B, 1, said(1, 5), 5); chmodSync(at(A, 1), 0); expect(find().own, `changed at ${changed}`).toMatchObject({ ...A, unseen: true }); const first = say(await start(find()), B); chmodSync(at(A, 1), 0o600);
      expect(await start(first)).toMatchObject(same ? { own: { ...B, id: id(1) }, next: "resume", due: [{ what: "back" }] } : { own: null, next: "new", due: [{ what: "unreadable" }] });
    }
  });
  it("two that went on differently can be settled by a third that can't be read yet", async () => {
    file(A, 1, said(1, 2, "one"), 2); file(B, 1, said(1, 2, "another"), 2); file(C, 1, said(1, 9), 9); chmodSync(at(C, 1), 0); const first = say(await start(find()), B); expect(first.own).toMatchObject({ ...C, unseen: true }); chmodSync(at(C, 1), 0o600);
    expect(await start(first)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume" }); expect(readFileSync(at(B, 1), "utf8")).toBe(said(1, 9));
  });
  it("work in the new conversation that can't be read either: the comparison waits behind it, and is made all the same", async () => {
    file(A, 1, said(1, 1) + title(1), 6); file(B, 1, said(1, 5), 5); chmodSync(at(A, 1), 0); const first = say(await start(find()), B); put(B, 2, title(2)); chmodSync(at(B, 2), 0);
    const r = m.closeLaunch(a, { ...first, launch: { ...B, id: id(2), launch: L(1), began: true } }, null); expect(r).toMatchObject({ own: { ...B, id: id(2), unseen: true }, behind: [{ ...A, unseen: true, rivals: [{ ...B, id: id(1) }] }] }); m.writeConversationRecord(inst, r);
    chmodSync(at(A, 1), 0o600); chmodSync(at(B, 2), 0o600); expect(await start(m.readConversationRecord(inst)!)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume" }); expect(readFileSync(at(B, 1), "utf8")).toBe(said(1, 5));
  });
  describe("Fable on #6285: what can't be the latest takes no conversation away", () => {
    const projects = (p: m.Place) => join(credentialProfileHome(dir, "claude-code", p.account!), "projects"), line = (path: string) => writeFileSync(join(inst, "statusline.json"), JSON.stringify({ _agendLaunchId: L(1), session_id: id(1), transcript_path: path }));
    it("a link or a folder in another account's place is never read, so nothing waits for it", () => {
      file(B, 1, said(1, 5), 5); mkdirSync(dirname(at(A, 1)), { recursive: true }); symlinkSync(at(B, 1), at(A, 1)); mkdirSync(at(C, 1), { recursive: true }); expect(find()).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [] }); expect(find().own).not.toHaveProperty("unseen");
    });
    it("an account whose folder can't be entered sends no agent into a new conversation: the good copy goes on without a word, unless Claude was last in there", async () => {
      file(B, 1, said(1, 5), 5); mkdirSync(projects(A), { recursive: true }); chmodSync(projects(A), 0); try {
        for (const last of [null, at(B, 1), "elsewhere"]) { if (last) line(last); const r = find(); expect(r, String(last)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [] }); expect(r.own).not.toHaveProperty("unseen"); expect((await start(r)).due).toEqual([]); }
        line(at(A, 1)); const r = find(); expect(r).toMatchObject({ own: { ...A, id: id(1), unseen: true, rivals: [{ ...B, id: id(1) }] } }); expect((await start(r)).due).toMatchObject([{ what: "unreadable" }]);
        // There is no other: it can be in there, and nothing is lost by looking again.
        rmSync(at(B, 1)); rmSync(join(inst, "statusline.json")); expect(find()).toMatchObject({ own: { ...A, id: id(1), unseen: true } });
      } finally { chmodSync(projects(A), 0o700); }
    });
    it("a file that showed itself as the later one still counts when its whole folder is away at a later start", async () => {
      file(A, 1, said(1, 7), 7); file(B, 1, said(1, 5), 5); chmodSync(at(A, 1), 0); let r = say(await start(find()), B); chmodSync(projects(A), 0); try { r = await start(r); expect(r).toMatchObject({ own: { ...A, unseen: true }, next: "new", due: [] }); } finally { chmodSync(projects(A), 0o700); }
      chmodSync(at(A, 1), 0o600); expect(await start(r)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [{ what: "back" }] }); expect(readFileSync(at(B, 1), "utf8")).toBe(said(1, 7));
    });
  });
  it("Fable on #6285: the record is missing at a wake, and the latest can't be read: Claude isn't given one that AgEnD never read", () => {
    file(A, 1, said(1, 5), 9); chmodSync(at(A, 1), 0); const l = m.decideLaunch(a, find(A), L(2), A, null, null, { fresh: false }); expect(l.resume).toBe(false); expect(l.launch.id).not.toBe(id(1)); expect(l.record).toMatchObject({ own: { ...A, id: id(1), unseen: true }, next: "new", due: [{ what: "unreadable" }] });
    chmodSync(at(A, 1), 0o600); expect(m.decideLaunch(a, find(A), L(3), A, null, null, { fresh: false })).toMatchObject({ resume: true, launch: { ...A, id: id(1) } });
  });
  it("one that has not changed since the last turn that can be read holds nothing later: no word, and the agent goes on", async () => {
    file(A, 1, said(1, 1), 1); file(B, 1, said(1, 5), 5); chmodSync(at(A, 1), 0); const r = find(); expect(r).toMatchObject({ own: { ...B, id: id(1) }, next: "resume", due: [] }); expect(r.own).not.toHaveProperty("unseen"); expect((await start(r)).due).toEqual([]); chmodSync(at(A, 1), 0o600);
  });
  it("the only one can't be read: kept for the next start, not lost", async () => {
    file(A, 1, said(1, 1), 1); chmodSync(at(A, 1), 0); const first = await start(find()); expect(first.due).toMatchObject([{ what: "unreadable" }]); chmodSync(at(A, 1), 0o600); expect(await start(first)).toMatchObject({ own: { ...B, id: id(1) }, next: "resume" });
  });
  it("the same last message, with Claude's own lines after it in both: one state, the one in place goes on without a word", () => {
    file(A, 1, said(1, 1) + title(1) + title(1), 3); file(B, 1, said(1, 1) + title(1).replace("custom-title", "mode"), 2); expect(find()).toMatchObject({ own: { ...B, id: id(1) }, due: [] }); expect(find(C)).toMatchObject({ own: { ...A, id: id(1) }, due: [] });
  });
  it("two that went on differently, both last at the same time: neither is taken unsaid", () => {
    file(A, 1, said(1, 1) + said(1, 2, "one"), 2); file(B, 1, said(1, 1) + said(1, 2, "another"), 2); expect(find()).toMatchObject({ own: null, next: "new", due: [{ what: "unreadable" }] });
  });
  it("no saved id, whatever the last status line names: a new one, as AgEnD sets one aside by taking that away", () => {
    file(A, 1, said(1, 1), 1); rmSync(join(inst, "session-id")); writeFileSync(join(inst, "statusline.json"), JSON.stringify({ _agendLaunchId: L(1), session_id: id(1) })); expect(find(A)).toMatchObject({ own: null, next: "new", line: L(1), due: [] });
  });
});

describe("what the record keeps (M-5980)", () => {
  it("Fable on #6285: launch after launch while nothing can be read: the agent's own conversation never drops out, the chat hears it once, and it goes on once it can be read", async () => {
    const nothing = async () => { throw Error("nothing to copy"); }, folder = join(credentialProfileHome(dir, "claude-code", "a"), "projects");
    for (const launches of [1, 5, 6, 7, 30]) for (const hears of [false, true]) for (const named of [false, true]) {
      put(A, 1); let r = own(A, 1); chmodSync(folder, 0); try {
        for (let i = 0; i < launches; i++) { const launch = randomUUID(); r = (await m.decideStart(a, r, A, false, nothing)).record; const l = m.decideLaunch(a, r, launch, A, null, null, { fresh: false }); expect(l.resume).toBe(false); r = l.record; expect(r.due.map((d) => d.what)).toEqual(hears && i ? [] : ["unreadable"]); if (hears) r = say(r, A); r = m.closeLaunch(a, r, named ? { launch, id: l.launch.id } : null); m.writeConversationRecord(inst, r); r = m.readConversationRecord(inst)!; }
      } finally { chmodSync(folder, 0o700); }
      expect(r.behind!.length).toBeLessThanOrEqual(6); const back = (await m.decideStart(a, r, A, false, nothing)).record, what = `${launches} launches, ${hears ? "heard" : "not heard"}`;
      expect(back, what).toMatchObject({ own: { ...A, id: id(1) }, next: "resume" }); expect(back.behind, what).toBeUndefined(); expect(back.due.map((d) => d.what), what).toEqual(hears ? ["back"] : []);
    }
  });
  it("a wake or a respawn while it can't be read at that moment: a conversation that was read before is given to Claude all the same; one that never was is not, so what waits behind it isn't lost", () => {
    const wake = (r: m.ConversationRecord) => m.decideLaunch(a, r, L(2), A, null, null, { fresh: false }); put(A, 1); chmodSync(at(A, 1), 0);
    expect(wake(own(A, 1, ran(A, 1, false)))).toMatchObject({ resume: true, launch: { ...A, id: id(1) }, record: { own: { ...A, id: id(1) }, next: "resume", due: [] } }); chmodSync(at(A, 1), 0o600);
    put(A, 2); chmodSync(at(A, 2), 0); const r = wake(own(B, 1, { next: "new", ...ran(A, 2, true) })); expect(r.resume).toBe(false); expect(r.launch.id).not.toBe(id(2)); expect(r.record).toMatchObject({ own: { ...A, id: id(2), unseen: true }, behind: [{ ...B, id: id(1) }], due: [{ what: "unreadable" }] }); chmodSync(at(A, 2), 0o600);
  });
  it("Fable on #6285: one that Claude had named, couldn't be read, and is gone at the next start: the chat hears it; one that only AgEnD gave an id to wasn't there", async () => {
    const nothing = async () => { throw Error("nothing to copy"); }; put(A, 1); put(A, 2); chmodSync(at(A, 2), 0); const r = m.settle(a, own(A, 1, ran(A, 1, false)), L(1), status(2)); expect(r.own).toEqual({ ...A, id: id(2), unseen: true, named: true }); m.writeConversationRecord(inst, r); rmSync(at(A, 2), { force: true });
    expect((await m.decideStart(a, m.closeLaunch(a, m.readConversationRecord(inst)!, null), A, false, nothing)).record).toMatchObject({ own: null, next: "new", due: [{ what: "gone", about: id(2) }] });
    expect((await m.decideStart(a, { ...m.emptyRecord(), own: { ...A, id: id(3), unseen: true }, next: "resume" }, A, false, nothing)).record).toMatchObject({ own: null, next: "new", due: [] });
  });
  it("what AgEnD 2.5.1 wrote: the one account the chat was told about", () => {
    const told = { id: id(1), account: "b", what: "copy-failed" }; writeFileSync(join(inst, "claude-conversation.json"), JSON.stringify({ ...own(A, 1, { next: "new" }), told })); const r = m.readConversationRecord(inst)!; expect(r.told).toEqual([told]);
    expect(m.beginsNew(r, B, "copy-failed").due).toEqual([]); expect(m.goesOn(r, { ...B, id: id(1) }).due).toMatchObject([{ what: "back" }]);
  });
  it("each account is told once, also when the agent goes back and forth", () => {
    let r = own(A, 1); const heard: string[] = []; for (const p of [B, C, B, C]) { r = m.beginsNew(r, p, "copy-failed"); heard.push(...r.due.map(() => p.account!)); r = say(r, p); } expect(heard).toEqual(["b", "c"]);
  });
  it("a status line restored from a hundred launches ago is no sign of an AgEnD without this record", () => {
    let r = own(A, 1); const launches = Array.from({ length: 150 }, () => randomUUID()); for (const l of launches) r = m.noteLaunch(a, r, l, A).record; m.writeConversationRecord(inst, r); r = m.readConversationRecord(inst)!;
    expect(m.ranWithoutRecord(r, { launch: launches[50]!, id: id(1) })).toBe(false); expect(m.ranWithoutRecord(r, { launch: randomUUID(), id: id(1) })).toBe(true);
  });
  it("another working folder: a new conversation without a word, and the one of the old folder goes on once the agent is back there", async () => {
    put(A, 1); const r = own(A, 1), none = async () => { throw Error("nothing to copy"); }, moved = (await m.decideStart(a, r, { ...A, folder: "-other" }, false, none)).record; expect(moved).toMatchObject({ own: { ...A, id: id(1) }, next: "new", due: [] });
    expect((await m.decideStart(a, moved, A, false, none)).record).toMatchObject({ own: { ...A, id: id(1) }, next: "resume", due: [] });
  });
});
