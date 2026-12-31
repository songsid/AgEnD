/**
 * S-1599 (#6237): the transcript a handover names is the last one of this working directory, for each CLI that keeps one
 * in a file; nothing is named for the CLIs that keep their conversations in a database (Kiro's also holds the login).
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kasBucket } from "../src/backend/kiro-kas-store.js";
import { oldTranscript } from "../src/cli-transcripts.js";

const A = "019fa7a4-0000-7000-8000-000000000001", B = "019fa7a4-0000-7000-8000-000000000002", C = "019fa7a4-0000-7000-8000-000000000003";
let home: string, work: string, inst: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "agend-s1599-t-")); work = join(home, "work"); inst = join(home, "inst"); mkdirSync(work); mkdirSync(inst); });
afterEach(() => rmSync(home, { recursive: true, force: true }));
/** `age`: minutes ago. */
function put(path: string, text: string, age = 0): string {
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text);
  const at = new Date(Date.now() - age * 60_000); utimesSync(path, at, at);
  return path;
}
const find = (backend: string, cwd = work) => oldTranscript(backend, cwd, inst, { home, codexHome: join(home, ".codex") });

describe("S-1599: the last transcript of a CLI", () => {
  it("Claude Code: the session its own status line names, and only that shape", async () => {
    const path = put(join(home, ".claude", "projects", "-work", `${A}.jsonl`), "{}\n");
    put(join(inst, "statusline.json"), JSON.stringify({ transcript_path: path }));
    expect(await find("claude-code")).toEqual({ path, bytes: 3 });
    put(join(inst, "statusline.json"), JSON.stringify({ transcript_path: put(join(home, "secret.json"), "x") }));
    expect(await find("claude-code")).toBeNull();
    // The agent can write that file: a session file elsewhere, or a link out of the folder, isn't named.
    const elsewhere = put(join(home, "private", `${B}.jsonl`), "{}\n"), link = join(home, ".claude", "projects", "-work", `${C}.jsonl`);
    symlinkSync(elsewhere, link);
    for (const p of [elsewhere, link, join(home, ".claude", "projects", "..", "..", "private", `${B}.jsonl`)]) {
      put(join(inst, "statusline.json"), JSON.stringify({ transcript_path: p }));
      expect(await find("claude-code"), p).toBeNull();
    }
    put(join(inst, "statusline.json"), JSON.stringify({ transcript_path: put(join(home, "other", "projects", "-work", `${B}.jsonl`), "{}\n") }));
    expect(await find("claude-code")).toBeNull();
    expect(await oldTranscript("claude-code", work, inst, { home, claudeDirs: [join(home, ".claude"), join(home, "other")] })).toMatchObject({ bytes: 3 });
  });

  it("Codex: the newest rollout of this folder started by the CLI", async () => {
    const roll = (id: string, cwd: string, source: string, age: number) => put(join(home, ".codex", "sessions", "2026", "12", "31", `rollout-2026-12-31T00-00-00-${id}.jsonl`),
      [{ type: "session_meta", payload: { id, cwd, source } }, { type: "event_msg", payload: { type: "user_message", message: "hi" } }].map(r => JSON.stringify(r)).join("\n") + "\n", age);
    const mine = roll(A, work, "cli", 9); roll(B, "/elsewhere", "cli", 1); roll(C, work, "exec", 0);
    expect((await find("codex"))?.path).toBe(mine);
  });

  it("Grok and Antigravity: by folder; an agent's own Antigravity folder first", async () => {
    const grok = put(join(home, ".grok", "sessions", encodeURIComponent(work), A, "updates.jsonl"), "{}\n");
    expect((await find("grok"))?.path).toBe(grok);
    const agy = (root: string, id: string) => {
      put(join(root, "cache", "last_conversations.json"), JSON.stringify({ [work]: id }));
      return put(join(root, "brain", id, ".system_generated", "logs", "transcript.jsonl"), "{}\n");
    };
    const shared = agy(join(home, ".gemini", "antigravity-cli"), A);
    expect((await find("antigravity"))?.path).toBe(shared);
    const own = agy(join(inst, "agy-home"), B);
    expect((await find("antigravity"))?.path).toBe(own);
  });

  it("Muse: the newest log whose head names this folder", async () => {
    const log = (id: string, cwd: string, age: number) => put(join(home, ".local", "share", "muse", "sessions", "2026", "12", "31", id, "session.jsonl"), JSON.stringify({ type: "route_facts", cwd }) + "\n", age);
    log(A, work, 9); const newest = log(B, work, 5); log(C, "/elsewhere", 0);
    expect((await find("muse"))?.path).toBe(newest);
  });

  it("Kiro: the store used last, never a subagent's session, never the classic database", async () => {
    const tui = (id: string, meta: Record<string, unknown>, age: number) => { put(join(home, ".kiro", "sessions", "cli", `${id}.json`), JSON.stringify({ session_id: id, ...meta }), age); return put(join(home, ".kiro", "sessions", "cli", `${id}.jsonl`), "{}\n", age); };
    put(join(home, ".local", "share", "kiro-cli", "data.sqlite3"), "db");
    expect(await find("kiro-cli")).toBeNull();
    const mine = tui(A, { cwd: work }, 9); tui(B, { cwd: work, session_created_reason: "subagent" }, 1); tui(C, { cwd: "/elsewhere" }, 0);
    expect((await find("kiro-cli"))?.path).toBe(mine);
    const v3 = join(home, ".kiro", "sessions", kasBucket(work), "sess_1");
    put(join(v3, "session.json"), JSON.stringify({ lastModifiedAt: new Date().toISOString() }));
    const messages = put(join(v3, "messages.jsonl"), "{}\n", 2);
    expect((await find("kiro-cli"))?.path).toBe(messages);
  });

  it("nothing for OpenCode, an unknown CLI, an empty file or a link", async () => {
    expect([await find("opencode"), await find("opencode2"), await find("other"), await find("codex"), await find("muse")]).toEqual([null, null, null, null, null]);
    const dir = join(home, ".grok", "sessions", encodeURIComponent(work), A); mkdirSync(dir, { recursive: true });
    symlinkSync(put(join(home, "elsewhere.jsonl"), "{}\n"), join(dir, "updates.jsonl"));
    expect(await find("grok")).toBeNull();
  });
});
