// The room's pure rules, and its manifest against the host's own check. Part of the repository's vitest run;
// alone: npx vitest run examples/test-room
import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildManifest, checkAction, planCasting, readSave, sceneState, writtenLine, playedBy, TALK_RULE, STATE_HINT } from "../src/rules.mjs";
// The host's own manifest check, from this repository's source.
import { parseSceneManifest } from "../../../src/scene-actions.ts";

const content = JSON.parse(readFileSync(new URL("../content.json", import.meta.url), "utf8"));
const members = [{ id: "a1", name: "Agent One", state: "idle" }, { id: "a2", name: "Agent Two", state: "idle" }];
const empty = () => ({ errands: {}, reports: {}, cast: {}, talking: null, lastGesture: "" });

test("the declaration passes the host's own manifest check", () => {
  const parsed = parseSceneManifest(buildManifest(content));
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
});

test("first opening: every character is proposed in turn and the panel is needed", () => {
  const plan = planCasting(content, members, {});
  assert.equal(plan.needsPrompt, true);
  assert.deepEqual(Object.values(plan.cast), ["a1", "a2", "a1", "a2"]);
});

test("saved pairs with agents present open without the panel, NPC stays NPC", () => {
  const saved = { sage: "a1", maple: "a1", pine: null, birch: "a2" };
  const plan = planCasting(content, members, saved);
  assert.equal(plan.needsPrompt, false);
  assert.deepEqual(plan.cast, saved);
  assert.deepEqual(playedBy(content, plan.cast, "a1"), ["sage", "maple"]);
});

test("a saved agent no longer in the room, or a new character, asks again", () => {
  const plan = planCasting(content, [members[0]], { sage: "a1", maple: "a2", pine: null });
  assert.equal(plan.needsPrompt, true);
  assert.deepEqual(plan.missing, ["maple", "birch"]);
});

test("a save is read back safely", () => {
  const save = readSave(content, { version: 1, cast: { sage: "a1", ghost: "a2", maple: 5 },
    errands: { pine: { agent: "a1", place: "post", task: "send a letter", until: 5 }, birch: { place: "nowhere", task: "x", until: 1 } },
    reports: { sage: { agent: "a1", place: "cafe", task: "buy coffee" } } });
  assert.deepEqual(save.cast, { sage: "a1" });
  assert.deepEqual(Object.keys(save.errands), ["pine"]);
  assert.deepEqual(Object.keys(save.reports), ["sage"]);
  assert.deepEqual(readSave(content, { version: 2, cast: { sage: "a1" } }).cast, {});
});

test("an agent may move only the characters it plays", () => {
  const cast = { sage: "a1", maple: "a2", pine: "a1", birch: null };
  const room = empty();
  const ok = checkAction(content, cast, "a1", "errand", { who: "pine", place: "post", task: "send a letter", seconds: 30 }, room);
  assert.equal(ok.ok, true);
  assert.equal(checkAction(content, cast, "a1", "errand", { who: "maple", place: "post", task: "send a letter", seconds: 30 }, room).reason, "not_yours");
  assert.equal(checkAction(content, cast, "a1", "errand", { who: "birch", place: "post", task: "send a letter", seconds: 30 }, room).reason, "not_yours");
  assert.equal(checkAction(content, cast, "a1", "errand", { who: "pine", place: "moon", task: "send a letter", seconds: 30 }, room).reason, "args");
  assert.equal(checkAction(content, cast, "a1", "errand", { who: "pine", place: "post", task: "", seconds: 30 }, room).reason, "args");
  assert.equal(checkAction(content, cast, "a1", "errand", { who: "pine", place: "post", task: "x", seconds: 3 }, room).reason, "args");
  assert.equal(checkAction(content, cast, "a1", "errand", { who: "pine", place: "post", task: "x", seconds: 30, extra: 1 }, room).reason, "args");
  assert.equal(checkAction(content, cast, "a1", "emote", { who: "sage", mood: "happy" }, room).ok, true);
  assert.equal(checkAction(content, cast, "a1", "move", { who: "sage", spot: "sofa" }, room).ok, true);
  assert.equal(checkAction(content, cast, "a1", "fly", undefined, room).reason, "unknown_action");
});

test("cancel brings back this agent's errand only", () => {
  const cast = { sage: "a1", maple: "a2", pine: "a1", birch: null };
  const room = { ...empty(), errands: { maple: { agent: "a2", place: "post", task: "x", until: 0 } } };
  assert.equal(checkAction(content, cast, "a1", "cancel_errand", undefined, room).reason, "no_errand");
  assert.deepEqual(checkAction(content, cast, "a2", "cancel_errand", undefined, room).effect, { kind: "return", who: "maple" });
  assert.equal(checkAction(content, cast, "a2", "errand", { who: "maple", place: "post", task: "y", seconds: 10 }, room).reason, "busy");
});

test("the scene state names who is talked to and who plays whom", () => {
  const room = { ...empty(), cast: { sage: "a1", maple: "a1", pine: null, birch: "a2" }, talking: { who: "maple", mode: "phone", agent: "a1" },
    lastGesture: "Pat: Maple (maple)", errands: { sage: { agent: "a1", place: "post", task: "send a letter", until: 20_000 } },
    reports: { birch: { agent: "a2", place: "cafe", task: "buy coffee" } } };
  const state = sceneState(content, members, room, 10_000);
  assert.equal(state.talking_to, "Maple (maple)");
  assert.equal(state.talking_mode, "phone");
  assert.ok(state.cast.includes("Maple (maple) → Agent One"));
  assert.ok(state.cast.includes("Pine (pine) → NPC (no agent)"));
  assert.ok(state.errands[0].includes("10 s left"));
  assert.ok(state.errands[1].includes("waiting for your report"));
  const declared = buildManifest(content).state;
  assert.deepEqual(Object.keys(state).sort(), Object.keys(declared).sort());
  for (const value of [state.talking_to, state.last_gesture]) assert.ok(value.length <= 160);
  for (const list of [state.cast, state.roles, state.errands]) assert.ok(list.length <= 16);
});

test("written lines exist for every pat and gift", () => {
  for (const person of content.characters) {
    assert.ok(writtenLine(person, "pat", null, 0));
    for (const item of Object.keys(content.gifts)) assert.ok(person.gift[item], `${person.id} ${item}`);
  }
});

test("what an agent reads (action and interaction labels, the scene state's text) names no state field", () => {
  const manifest = buildManifest(content);
  const fields = Object.keys(manifest.state);
  const room = { ...empty(), cast: { sage: "a1", maple: "a1", pine: "a2", birch: null },
    talking: { who: "maple", mode: "phone", agent: "a1" }, lastGesture: "Pat: Maple (maple), who said the written line \"Mm\"",
    errands: { sage: { agent: "a1", place: "post", task: "send a letter", until: 9000 } },
    reports: { pine: { agent: "a2", place: "cafe", task: "buy coffee" } } };
  const texts = [...manifest.actions.map((a) => a.label), ...manifest.interactions.map((i) => i.label),
    ...Object.values(sceneState(content, members, room, 0)).flat()];
  assert.ok(texts.length > 15);
  for (const text of texts) {
    for (const field of fields) assert.ok(!text.toLowerCase().includes(field.toLowerCase()), `"${text}" names ${field}`);
    assert.doesNotMatch(text, /[a-z]+_[a-z]+/, `"${text}" has a field-like word`);
  }
});

test("the talking rule and the hint about the state are said once, ahead of the characters", () => {
  const roles = sceneState(content, members, { ...empty(), cast: {} }, 0).roles;
  for (const rule of [TALK_RULE, STATE_HINT]) {
    assert.equal(roles.filter((r) => r === rule).length, 1);
    assert.ok(rule.length <= 160);
  }
  assert.deepEqual(roles.slice(0, 2), [TALK_RULE, STATE_HINT]);
  // Unable to read the state, stay in character: said once, inside the hint.
  const fallback = "If you cannot read it, react in character; never mention the system";
  assert.ok(STATE_HINT.includes(fallback));
  assert.equal(roles.join("\n").split(fallback).length - 1, 1);
  assert.equal(roles.length, content.characters.length + 2);
});

test("interaction labels are the player's words only: no note for the agent", () => {
  const labels = buildManifest(content).interactions.map((i) => i.label);
  assert.deepEqual(labels, ["Pat on the head", "Give a gift", "Ask for the errand report"]);
  for (const text of labels) assert.doesNotMatch(text, /state|[()]|\bsee\b|written|agent/i);
});
