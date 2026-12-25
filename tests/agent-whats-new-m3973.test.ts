/**
 * M-3973: agents were not told what changed for them in 2.4.0-beta.28–35 — General told a person that list_instances
 * could not show an agent's account (it can since beta.32) without trying the tool. Each change is a topic line naming
 * its skill (the agent what's-new rule), and the skill states every fact the line points at. Whitespace is collapsed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_WHATS_NEW, type WhatsNewEntry } from "../src/agent-whats-new.js";

const read = (p: string) => readFileSync(p, "utf8").replace(/\s+/g, " ");
const skill = (name: string) => read(`src/general-knowledge/skills/${name}/SKILL.md`);
const entry = (id: string): WhatsNewEntry => {
  const e = AGENT_WHATS_NEW.find(x => x.id === id);
  expect(e, id).toBeTruthy();
  return e!;
};
const IDS = ["2.4-instance-profile", "2.4-update-chat-card", "2.4-hub-question-turn", "2.4-task-comment-threads"];

describe("M-3973: beta.28–35 agent-facing changes are topic lines", () => {
  it("each is new in the next beta, short, and names the skill to load", () => {
    const named: Record<string, string> = {
      "2.4-instance-profile": "`credential-profiles` skill",
      "2.4-update-chat-card": "`web-dashboard` skill's Updating AgEnD section",
      "2.4-hub-question-turn": "`hub` skill",
      "2.4-task-comment-threads": "`task-board` skill",
    };
    for (const id of IDS) {
      const e = entry(id);
      expect(e.since, id).toBe("2.4.0-beta.36");
      expect(e.text, id).toContain(named[id]);
      expect(e.text.length, id).toBeLessThan(500);
    }
    expect(new Set(AGENT_WHATS_NEW.map(e => e.id)).size).toBe(AGENT_WHATS_NEW.length);
  });

  it("who is told: the profile line to agents with the instance tools, the update line to General, the task line to task users", () => {
    expect(entry("2.4-instance-profile").tools).toEqual(["list_instances", "describe_instance"]);
    expect(entry("2.4-update-chat-card").audience).toEqual(["general"]);
    expect(entry("2.4-hub-question-turn").audience).toBeUndefined();   // any agent may be shared
    expect(entry("2.4-task-comment-threads").tools).toEqual(["task"]);
  });
});

describe("M-3973: the skills state what the lines point at", () => {
  it("credential profiles: both tools return credential_profile, and list_instances filters by it", () => {
    const facts = ["`list_instances` and `describe_instance` return `credential_profile`", "`list_instances({ credential_profile: \"work\" })` lists"];
    const profiles = skill("credential-profiles");
    for (const f of facts) expect(profiles, f).toContain(f);
    const concepts = skill("concepts");
    for (const f of ["`list_instances` and `describe_instance` return `credential_profile`", "`list_instances({ credential_profile })` filters by the exact value (`\"default\"` = the shared login)"]) expect(concepts, f).toContain(f);
    const e = entry("2.4-instance-profile").text;
    for (const f of ["`credential_profile`", "`list_instances({ credential_profile })`", "`default`"]) expect(e).toContain(f);
  });

  it("updates: /update shows the card with Update now; a wait names whom it waits for with Update now and Cancel; /update now is at once", () => {
    const updating = skill("web-dashboard");
    for (const f of [
      "the card is a message with **Update now / Update when idle / Tonight / Not now**",
      "a wait or a set time: **Update now / Cancel**, naming who it waits for. Update now asks once.",
      "**`/update now`** in a chat (fleet admin) updates at once",
    ]) expect(updating, f).toContain(f);
    const e = entry("2.4-update-chat-card").text;
    for (const f of ["Update now", "Update when idle", "Tonight", "Not now", "Cancel", "`/update now` updates at once"]) expect(e).toContain(f);
  });

  it("Hub: a question waits for the agent's next idle turn, and the reminder is the product's own sentence", () => {
    const hub = skill("hub-share-agents");
    const route = readFileSync("src/hub-reply-route.ts", "utf8");
    expect(route).toContain("You have not replied to this Hub question.");
    for (const f of [
      "reaches you only when you are idle, as a turn of its own; while you are busy it waits for your next turn",
      "one reminder says \"You have not replied to this Hub question\", with its `correlation_id` and the question's beginning",
      "answer it with `report_result` to `agend-hub`, the whole answer in `summary`. Your `reply` tool does not reach that asker.",
    ]) expect(hub, f).toContain(f);
    const e = entry("2.4-hub-question-turn").text;
    for (const f of ["as a turn of its own", "`report_result` to `agend-hub`", "`reply` does not reach the asker", "`correlation_id`"]) expect(e).toContain(f);
  });

  it("task cards: reply_to a comment, edit_comment your own, and wrap up a main task that finished by itself", () => {
    const board = skill("task-board");
    for (const f of [
      "`reply_to: \"c12\"`",
      "**Fix a comment of your own** with `edit_comment`",
      "Wrap it up then, in one `update`: `check` the definition-of-done items that are met",
      "The board sends its owner a wrap-up `[Task board]` notice",
    ]) expect(board, f).toContain(f);
    const e = entry("2.4-task-comment-threads").text;
    for (const f of ["`reply_to: \"c12\"`", "`edit_comment`", "`check`", "`result`"]) expect(e).toContain(f);
  });
});
