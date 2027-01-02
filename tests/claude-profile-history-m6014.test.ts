import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { emptyRecord } from "../src/claude-conversation.js";
import { claudeProfileSpans, recordClaudeProfile } from "../src/claude-profile-history.js";

let dir: string;
const id = randomUUID();
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "claude-history-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function confirmed(account: string | null, session = id) {
  const own = { account, id: session, folder: "-work" };
  const launch = { ...own, launch: randomUUID(), began: false };
  return { ...emptyRecord(), next: "resume" as const, own, launch };
}

it("keeps three private spans across A → B → A, independent of another session and repeated checkpoints", () => {
  const a = confirmed("a"), b = confirmed("b"), back = confirmed("a"), other = confirmed(null, randomUUID());
  for (const [i, r] of [a, a, confirmed("a"), b, other, back].entries()) expect(recordClaudeProfile(dir, r, r.launch, i)).toBe(true);
  expect(claudeProfileSpans(dir, id).map(({ profile, from, to }) => [profile, from, to])).toEqual([["a", 0, 3], ["b", 3, 5], ["a", 5, null]]);
  expect(claudeProfileSpans(dir, other.own.id)).toMatchObject([{ profile: null }]);
  expect(statSync(join(dir, "claude-profile-history", id + ".json")).mode & 0o777).toBe(0o600);
});

it("ignores failed resumes, old launch status, a new session and an unconfirmed clear", () => {
  const a = confirmed("a"), b = confirmed("b");
  expect(recordClaudeProfile(dir, b, null)).toBe(false);
  expect(recordClaudeProfile(dir, b, a.launch)).toBe(false);
  expect(recordClaudeProfile(dir, b, { ...b.launch, id: randomUUID() })).toBe(false);
  expect(recordClaudeProfile(dir, { ...b, own: a.own }, b.launch)).toBe(false);
  expect(recordClaudeProfile(dir, { ...b, launch: { ...b.launch, switched: true } }, b.launch)).toBe(false);
  expect(existsSync(join(dir, "claude-profile-history"))).toBe(false);
});

it("leaves corrupt state and redirected directories untouched", () => {
  const a = confirmed("a"), root = join(dir, "claude-profile-history");
  symlinkSync(dir, root, "dir");
  expect(recordClaudeProfile(dir, a, a.launch)).toBe(false);
  rmSync(root);
  expect(recordClaudeProfile(dir, a, a.launch)).toBe(true);
  const file = join(root, id + ".json");
  writeFileSync(file, "broken");
  expect(recordClaudeProfile(dir, a, a.launch)).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("broken");
});
