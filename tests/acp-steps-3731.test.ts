/**
 * #3731 phase 1, the ACP protocol layer: the step reducer. An ACP CLI's `session/update` stream, translated into events, becomes the same
 * `LogStep` timeline the transcript backends produce (#3648): the user step and AgEnD's `reply` call carry the anchors a transcript's
 * do, thinking is the `thinking` kind, a waiting permission request is a step, a tool AgEnD's policy allowed is marked `auto`, and agy's
 * own notice about a malformed tool call is a line, never something the agent said. Nothing here is wired to an instance yet.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AcpStepStore } from "../src/adapters/acp/steps.js";
import { UpdateTranslator } from "../src/adapters/acp/translate.js";
import { chatStep, type LogStep } from "../src/log-steps.js";
// @ts-expect-error — a JS module of the app, with no types
import { groupSteps, isReplyStep } from "../src/ui/chat-activity-groups.js";

const FIX = join(import.meta.dirname, "fixtures", "acp");
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const store = () => { const d = mkdtempSync(join(tmpdir(), "acp-steps-")); dirs.push(d); let t = 1_000; return new AcpStepStore(d, () => (t += 10)); };

const WIRE = "[agend-human-id:hmsg-1111-aaaa]\nhello\n(message_id: web-m1 | verification_id: v1)";
const replyCall = (rawOutput?: unknown, status: "in_progress" | "completed" = "completed") =>
  ({ kind: "tool" as const, id: "c2", name: "agend_acp__reply", title: "agend_acp__reply", toolKind: "other", status, rawInput: { variant: "UseTool", tool_name: "agend_acp__reply", tool_input: { text: "Hi there" } }, ...(rawOutput !== undefined ? { rawOutput } : {}) });

/** The tool step is not AgEnD's reply: not a message, and no reply anchor. */
const notOwnReply = (s: AcpStepStore, what: string) => {
  const step = s.snapshot(undefined, { thoughts: true }).steps.find(x => x.kind === "tool")!;
  expect(step.cat, what).not.toBe("message");
  expect(step.anchor?.replyText, what).toBeUndefined();
};

describe("a turn's steps", () => {
  it("the user step carries the ids written into the prompt, though its body is what the person typed", () => {
    const s = store();
    s.beginTurn("1", "hello", undefined, WIRE);
    const user = s.snapshot(undefined, { thoughts: true }).steps[0];
    expect(user.anchor).toEqual({ messageId: "web-m1", humanId: "hmsg-1111-aaaa" });
    expect(user.body).toBe("hello");
  });

  it("the reply call is AgEnD's reply by name and anchor, whatever the CLI calls it, and learns its message id from the result", () => {
    const calls = [
      { name: "agend_acp__reply", title: "agend_acp__reply", toolKind: "other", rawInput: { variant: "UseTool", tool_name: "agend_acp__reply", tool_input: { text: "Hi there" } } },   // grok
      { name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", rawInput: { text: "Hi there" } },                                                 // agy before 1.5.27
      { name: "agend_acp__reply", title: "MCP Tool reply", toolKind: "execute", rawInput: { Arguments: { text: "Hi there" }, ServerName: "agend_acp", ToolName: "reply" } },  // agy 1.5.27 and later
    ];
    for (const ev of calls) {
      const s = store();
      s.beginTurn("1", "hello", undefined, WIRE);
      s.apply({ kind: "tool", id: "c2", ...ev, status: "completed", rawOutput: '{"chatId":"web","messageId":"web-r1"}' });
      const call = s.snapshot(undefined, { thoughts: true }).steps.find(x => x.kind === "tool")!;
      expect(isReplyStep(call)).toBe(true);
      expect(call.anchor).toEqual({ replyText: "Hi there", messageId: "web-r1" });
    }
  });

  it("grok's MCP result nests the reply's message id in output.OkayOutput; it still anchors the call by id", () => {
    const s = store();
    s.beginTurn("1", "hello", undefined, WIRE);
    s.apply({ kind: "tool", id: "c2", name: "agend_acp__reply", title: "agend_acp__reply", toolKind: "other", status: "completed",
      rawInput: { variant: "UseTool", tool_name: "agend_acp__reply", tool_input: { text: "OK", reply_to: "web-m1" } },
      rawOutput: { type: "MCP", tool_name: "reply", server_name: "agend_acp", output: { OkayOutput: "{\"chatId\":\"web\",\"messageId\":\"web-r9\"}" } } });
    const call = s.snapshot(undefined, { thoughts: true }).steps.find(x => x.kind === "tool")!;
    expect(call.anchor).toEqual({ replyText: "OK", messageId: "web-r9" });
  });

  it("another server's reply-looking tool is not taken for AgEnD's, whatever its name starts with", () => {
    const names = [
      "other__reply", "agend__reply", "agendx__reply", "agend_other__reply", "agend-tools__reply", "agend_acpx__reply", "agend_acp_extra__reply",
      "mcp_agend_reply", "mcp_agend_other_reply", "mcp_agendx_reply", "mcp__agend__reply", "mcp__agend_acp__reply",
      "agend_acp__reply_all", "agend_acp__replyx", "Agend_acp__reply", "AGEND_ACP__REPLY", "Run mcp_agend_acp_reply", " agend_acp__reply", "agend_acp__reply ",
    ];
    for (const name of names) {
      const s = store();
      s.beginTurn("1", "hello", undefined, WIRE);
      s.apply({ kind: "tool", id: "c2", name, title: name, toolKind: "other", status: "completed", rawInput: { text: "x" } });
      notOwnReply(s, name);
    }
  });

  it("a display title is never taken for AgEnD's reply: a call with no name, or with another tool's name, is not one", () => {
    const calls = [
      { title: "agend_acp__reply", toolKind: "other", rawInput: { text: "x" } },
      { title: "Run mcp_agend_acp_reply", toolKind: "other", rawInput: { text: "x" } },
      { title: "MCP Tool reply", toolKind: "execute", rawInput: { Arguments: { text: "x" } } },
      { name: "run_command", title: "Run mcp_agend_acp_reply", toolKind: "execute", rawInput: { CommandLine: "mcp_agend_acp_reply" } },
      { name: "search_tool", title: "agend_acp__reply", toolKind: "other", rawInput: { variant: "UseTool", tool_name: "agend_acp__reply", tool_input: { text: "x" } } },
      { name: "call_mcp_tool", title: "MCP Tool reply", toolKind: "execute", rawInput: { Arguments: { text: "x" }, ServerName: "agend_other", ToolName: "reply" } },
    ];
    for (const call of calls) {
      const s = store();
      s.beginTurn("1", "hello", undefined, WIRE);
      s.apply({ kind: "tool", id: "c2", ...call, status: "completed" });
      notOwnReply(s, JSON.stringify(call));
    }
  });

  it("the replies in real recordings are recognised: grok 1.0.92, agy 1.5.24, and agy 1.5.27 to 1.5.32, 1.6.1 to 1.6.3 (call_mcp_tool)", () => {
    const recorded = ["grok-1.0.92-agend-tool.jsonl", "agy-1.5.24-agend-tool-no-permission.jsonl", "agy-1.5.27-agend-tool-no-permission.jsonl",
      "agy-1.5.28-agend-tool-no-permission.jsonl", "agy-1.5.29-agend-tool-no-permission.jsonl",
      "agy-1.5.30-agend-tool-no-permission.jsonl", "agy-1.5.31-agend-tool-no-permission.jsonl", "agy-1.5.32-agend-tool-no-permission.jsonl",
      "agy-1.6.1-agend-tool-no-permission.jsonl", "agy-1.6.2-agend-tool-no-permission.jsonl", "agy-1.6.3-agend-tool-no-permission.jsonl"];
    for (const file of recorded) {
      const s = store(), t = new UpdateTranslator();
      s.beginTurn("1", "hello", undefined, WIRE);
      for (const line of readFileSync(join(FIX, file), "utf8").split("\n").filter(Boolean)) {
        const row = JSON.parse(line);
        if (row.dir === "in" && row.frame?.method === "session/update") for (const e of t.translate(row.frame.params?.update)) s.apply(e);
      }
      const steps = s.snapshot(undefined, { thoughts: true }).steps.filter(x => x.kind === "tool");
      const replies = steps.filter(x => isReplyStep(x));
      expect(replies.length, `${file}: ${steps.map(x => x.tool).join(", ")}`).toBe(1);
      expect(replies[0]!.anchor?.replyText, file).toBe("OK");
    }
  });

  it("thinking, a tool and the reply group above the reply's row by its id; the tool is cut to `standard` like any backend's", () => {
    const s = store();
    s.beginTurn("1", "hello", undefined, WIRE);
    s.apply({ kind: "thought", text: "Let me look." });
    s.apply({ kind: "tool", id: "c1", title: "ls", toolKind: "execute", status: "completed", rawInput: { command: "ls -la /secret" }, rawOutput: "files" });
    s.apply(replyCall('{"chatId":"web","messageId":"web-r1"}'));
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    const steps = s.snapshot(undefined, { thoughts: true }).steps.map(x => chatStep(x, "standard"));
    const rows = [
      { boot: "b", id: 1, role: "user", anchor: "web-m1", text: "hello", ts: new Date(1_000).toISOString() },
      { boot: "b", id: 2, role: "agent", anchor: "web-r1", text: "Hi there", ts: new Date(1_100).toISOString() },
    ];
    const { groups } = groupSteps(rows, steps, { now: 1_200 });
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ rowKey: "b-2", level: "id" });
    expect(groups[0].items.map((x: any) => x.kind)).toEqual(["thinking", "tool"]);
    const tool = groups[0].items.find((x: any) => x.kind === "tool");
    expect(tool.input).toBeUndefined();            // `standard` never sends the arguments or the output
    expect(tool.body).toBeUndefined();
  });

  it("a waiting permission request is a step, with the choices the CLI offered but never an *_always one", () => {
    const s = store();
    s.beginTurn("1", "hello", undefined, WIRE);
    s.apply({ kind: "permission", requestId: "7", tool: { title: "agend__send_to_instance", kind: "other", rawInput: { x: 1 } },
      options: [{ id: "once", name: "allow once", kind: "allow_once" }, { id: "no", name: "reject once", kind: "reject_once" }, { id: "always", name: "always", kind: "allow_always" }] });
    const perm = s.snapshot(undefined, { thoughts: false }).steps.find(x => x.kind === "permission");
    expect(perm).toMatchObject({ status: "running" });
    expect(perm!.options!.map(o => o.kind)).toEqual(["allow_once", "reject_once"]);
  });

  it("a request a person has to answer is a step, and an auto-allowed tool is not mistaken for one", () => {
    const s = store();
    s.beginTurn("1", "hello", undefined, WIRE);
    const opts = [{ id: "once", name: "allow once", kind: "allow_once" as const }, { id: "no", name: "reject once", kind: "reject_once" as const }];
    s.apply({ kind: "tool", id: "w1", title: "write", toolKind: "edit", status: "in_progress" });
    s.noteAuto("w1");
    s.apply({ kind: "permission", requestId: "2", tool: { toolCallId: "b1", title: "Bash rm x", kind: "execute" }, options: opts });
    const steps = s.snapshot(undefined, { thoughts: false }).steps;
    expect(steps.filter(x => x.kind === "permission")).toHaveLength(1);
    expect(steps.find(x => x.kind === "tool")).toMatchObject({ auto: true });
  });

  it("a request AgEnD's policy allowed (skipPermissions) is no step: its tool call carries auto, whichever of the two came first", () => {
    for (const first of ["tool", "permission"] as const) {
      const s = store();
      s.beginTurn("1", "hello", undefined, WIRE);
      const tool = { kind: "tool" as const, id: "w1", title: "write", toolKind: "edit", status: "in_progress" as const, rawInput: { file_path: "a" } };
      if (first === "tool") s.apply(tool);
      s.noteAuto("w1");                                  // what the runner does after answering allow-once
      if (first === "permission") s.apply(tool);
      s.apply({ ...tool, status: "completed" });
      const steps = s.snapshot(undefined, { thoughts: false }).steps;
      expect(steps.filter(x => x.kind === "permission")).toHaveLength(0);
      expect(steps.find(x => x.kind === "tool")).toMatchObject({ status: "done", auto: true });
      // chat's `standard` cut keeps the mark
      expect(chatStep(steps.find(x => x.kind === "tool")!, "standard").auto).toBe(true);
    }
  });

  it("while permissions are skipped the CLI never asks, so every tool call is marked auto — except the plan and AgEnD's reply, which are the agent talking", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-chat-")); dirs.push(d);
    let skipping = true;
    const s = new AcpStepStore(d, () => 1_000, () => skipping);
    s.beginTurn("1", "hello", undefined, WIRE);
    s.apply({ kind: "tool", id: "e1", title: "write", toolKind: "edit", status: "completed", rawInput: { file_path: "a" } });
    s.apply({ kind: "tool", id: "x1", title: "agend__set_display_name", toolKind: "other", status: "completed" });
    s.apply({ ...replyCall('{"chatId":"web","messageId":"web-r1"}') });
    s.apply({ kind: "plan", entries: [{ content: "do it", status: "pending" }] });
    skipping = false;                                   // a settings change is seen by the next tool
    s.apply({ kind: "tool", id: "e2", title: "write", toolKind: "edit", status: "completed", rawInput: { file_path: "b" } });
    const by = Object.fromEntries(s.snapshot(undefined, { thoughts: false }).steps.filter(x => x.kind === "tool").map(x => [x.id, x.auto === true]));
    expect(by).toEqual({ "t-e1": true, "t-x1": true, "t-c2": false, "p-1": false, "t-e2": false });
  });
});

describe("the exact anchor, not the text, names the reply's row", () => {
  const FIXTURE = JSON.parse(readFileSync(join(FIX, "agy-interject-timeline.json"), "utf8"));
  /** Feeds a recorded timeline to a step store the way the runner will (events as they come; the fleet's answers after the call). */
  function replay(order: "call-first" | "mcp-first" = "call-first", dir?: string) {
    const d = dir ?? mkdtempSync(join(tmpdir(), "acp-anchor-"));
    if (!dir) dirs.push(d);
    let t = 1_000;
    const s = new AcpStepStore(d, () => (t += 10));
    for (const turn of FIXTURE.turns) {
      s.beginTurn(turn.id, turn.text, undefined, turn.wire);
      for (const x of turn.events as any[]) {
        if (x.do === "event") s.apply(x.e);
        else if (x.do === "user") s.addUserMessage(x.text);
        else if (x.do === "mcp") s.anchorReply(x.text, x.fleetAnswer.messageId);
        else if (x.do === "proxy") s.addProxyReply(x.text, x.fleetAnswer.messageId);
      }
    }
    return s;
  }

  it("the text AgEnD sent as a bubble is marked sent; the lone `.` was never one", () => {
    const assistant = replay().snapshot(undefined, { thoughts: true }).steps.filter(x => x.kind === "assistant");
    expect(assistant.map(x => [x.body, x.sent ?? false])).toEqual([["Waiting for the command to finish.", true], [".", false]]);
  });

  it("a restart keeps the ids, the replies' order and the `sent` mark", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-"));
    dirs.push(d);
    const before = replay("call-first", d).snapshot(undefined, { thoughts: true }).steps.filter(x => x.kind !== "thinking");
    const after = new AcpStepStore(d).snapshot(undefined, { thoughts: true }).steps;
    expect(after.map((x: LogStep) => x.id).sort()).toEqual(before.map((x: LogStep) => x.id).sort());   // (a tool that was still running is written when it ends: its place among the others is not the point here)
    expect(after.filter((x: LogStep) => x.kind === "tool" && x.cat === "message").map((x: LogStep) => x.anchor?.messageId)).toEqual(["web-w3", "web-r4a", "web-r4b"]);
    expect(after.filter((x: LogStep) => x.sent).length).toBe(1);
  });

  it("an id that came before the call's own update is on the step as soon as it is announced (not only when the turn ends)", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-")); dirs.push(d);
    const s = new AcpStepStore(d);
    s.beginTurn("T", "go", undefined, "[agend-human-id:hmsg-9999-cccc]\ngo\n(message_id: web-ug | verification_id: v)");
    s.anchorReply("hello", "web-k1");
    s.apply({ kind: "tool", id: "x1", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "hello" } });
    expect(s.snapshot(undefined, { thoughts: true }).steps.find(x => x.cat === "message")?.anchor).toEqual({ replyText: "hello", messageId: "web-k1" });
  });

  it("an id learned after later steps were written does not move the reply step behind them when the file is read back", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-")); dirs.push(d);
    const s = new AcpStepStore(d);
    s.beginTurn("T", "go", undefined, "[agend-human-id:hmsg-9999-cccc]\ngo\n(message_id: web-ug | verification_id: v)");
    s.apply({ kind: "tool", id: "x1", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "hello" } });
    s.apply({ kind: "tool", id: "x2", title: "ls", toolKind: "execute", status: "completed", rawInput: { command: "ls" } });
    s.anchorReply("hello", "web-k1");                                      // the fleet's answer, after the next tool was already written
    const order = (st: AcpStepStore) => st.snapshot(undefined, { thoughts: true }).steps.map(x => x.id);
    expect(order(new AcpStepStore(d))).toEqual(order(s));
  });

  it("two replies that say the same thing each take their own row (what the text alone could not tell apart)", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-")); dirs.push(d);
    let t = 1_000;
    const s = new AcpStepStore(d, () => (t += 10));
    s.beginTurn("T", "go", undefined, "[agend-human-id:hmsg-9999-cccc]\ngo\n(message_id: web-ug | verification_id: v)");
    s.apply({ kind: "thought", text: "one" });
    s.apply({ kind: "tool", id: "x1", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "ok" } });
    s.anchorReply("ok", "web-k1");
    s.apply({ kind: "thought", text: "two" });
    s.apply({ kind: "tool", id: "x2", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "ok" } });
    s.anchorReply("ok", "web-k2");
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    const ids = s.snapshot(undefined, { thoughts: true }).steps.filter(x => x.cat === "message").map(x => x.anchor?.messageId);
    expect(ids).toEqual(["web-k1", "web-k2"]);                                  // the second call is not given the first's id
  });

  it("a reply made between prompts (agy, once a command it left running finished) is matched when its update arrives with the next prompt", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-")); dirs.push(d);
    const s = new AcpStepStore(d);
    s.beginTurn("T1", "go", undefined, "[agend-human-id:hmsg-9999-cccc]\ngo\n(message_id: web-u1 | verification_id: v)");
    s.apply({ kind: "message", text: "Waiting." });
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    s.anchorReply("The command finished: A", "web-late");                    // the fleet's answer: no prompt is running, nothing is announced yet
    s.beginTurn("T2", "and the date?", undefined, "[agend-human-id:hmsg-8888-dddc]\nand the date?\n(message_id: web-u2 | verification_id: v)");
    s.apply({ kind: "tool", id: "x1", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "The command finished: A" } });   // agy's updates, flushed with the new prompt
    s.apply({ kind: "tool", id: "x2", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "Today is the 17th." } });
    s.anchorReply("Today is the 17th.", "web-date");
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    const ids = s.snapshot(undefined, { thoughts: true }).steps.filter(x => x.cat === "message").map(x => [x.anchor?.replyText, x.anchor?.messageId]);
    expect(ids).toEqual([["The command finished: A", "web-late"], ["Today is the 17th.", "web-date"]]);
  });

  it("an id that no step claimed is never given to another turn's reply by order", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-")); dirs.push(d);
    const s = new AcpStepStore(d);
    s.beginTurn("T1", "go", undefined, "[agend-human-id:hmsg-9999-cccc]\ngo\n(message_id: web-u1 | verification_id: v)");
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    s.anchorReply("never announced", "web-stray");
    s.beginTurn("T2", "next", undefined, "[agend-human-id:hmsg-8888-dddc]\nnext\n(message_id: web-u2 | verification_id: v)");
    s.apply({ kind: "tool", id: "x1", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "something else" } });
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    expect(s.snapshot(undefined, { thoughts: true }).steps.filter(x => x.cat === "message").map(x => x.anchor)).toEqual([{ replyText: "something else" }]);
  });

  it("a reply the CLI never announced as a tool call still gets a step of its own when the turn ends", () => {
    const d = mkdtempSync(join(tmpdir(), "acp-anchor-")); dirs.push(d);
    const s = new AcpStepStore(d);
    s.beginTurn("T", "go", undefined, "[agend-human-id:hmsg-9999-cccc]\ngo\n(message_id: web-ug | verification_id: v)");
    s.apply({ kind: "tool", id: "x1", title: "ls", toolKind: "execute", status: "completed", rawInput: { command: "ls" } });
    s.anchorReply("done", "web-k1");
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    const reply = s.snapshot(undefined, { thoughts: true }).steps.filter(x => x.cat === "message");
    expect(reply.map(x => x.anchor)).toEqual([{ replyText: "done", messageId: "web-k1" }]);
    const rows = [{ boot: "b", id: 1, role: "user", anchor: "web-ug", text: "go", ts: new Date(1000).toISOString() }, { boot: "b", id: 2, role: "agent", anchor: "web-k1", text: "done", ts: new Date(1100).toISOString() }];
    const { groups } = groupSteps(rows, s.snapshot(undefined, { thoughts: true }).steps, { now: 9_000_000 });
    expect(groups.map((g: any) => [g.level, g.rowKey])).toEqual([["id", "b-2"]]);
  });
});

const UPDATE = JSON.parse(readFileSync(join(FIX, "agy-malformed-call-update.json"), "utf8"));
const NOTICE: string = UPDATE.content.text;

describe("the translator tells agy's notice about a malformed tool call from what the agent said", () => {
  it("the captured update is a notice, with its words whole; the update itself carries no marker (only its words tell it apart)", () => {
    expect(Object.keys(UPDATE).sort()).toEqual(["content", "sessionUpdate"]);
    expect(new UpdateTranslator().translate(UPDATE)).toEqual([{ kind: "notice", code: "malformed_call", text: NOTICE }]);
  });

  it("ordinary text is a message — also text that merely mentions the words, or starts with a warning sign", () => {
    const t = new UpdateTranslator();
    const msg = (text: string) => t.translate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    for (const text of ["OK", "⚠ the build is red", "I saw: Your previous response contained an improperly formatted function call — odd.", "A function call was improperly formatted"]) {
      expect(msg(text), text).toEqual([{ kind: "message", text }]);
    }
  });

  it("a notice that arrives in pieces stays one notice until it ends, and the text after it is a message again", () => {
    const t = new UpdateTranslator();
    const chunk = (text: string) => t.translate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    const cut = NOTICE.indexOf("Please retry");
    expect([chunk(NOTICE.slice(0, cut)), chunk(NOTICE.slice(cut))]).toEqual([
      [{ kind: "notice", code: "malformed_call", text: NOTICE.slice(0, cut) }],
      [{ kind: "notice", code: "malformed_call", text: NOTICE.slice(cut), more: true }],
    ]);
    expect(chunk("Done.")).toEqual([{ kind: "message", text: "Done." }]);
  });

  it("an unfinished notice ends with any other kind of update", () => {
    const t = new UpdateTranslator();
    t.translate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: NOTICE.slice(0, 120) } });
    t.translate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } });
    expect(t.translate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Plain." } })).toEqual([{ kind: "message", text: "Plain." }]);
  });
});

describe("a notice cannot swallow what the agent says next", () => {
  const msg = (t: UpdateTranslator, text: string) => t.translate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const kinds = (events: Array<{ kind: string }>) => events.map((e) => e.kind);
  it("its closing count worded another way: agy's closing request still ends it, and the answer after it is said", () => {
    const t = new UpdateTranslator();
    const reworded = NOTICE.replace("Retries remaining: 3", "Retries left: 3");
    expect(kinds(msg(t, reworded))).toEqual(["notice"]);
    expect(msg(t, "OK")).toEqual([{ kind: "message", text: "OK" }]);
  });

  it("the answer in the very chunk that ends it: the notice up to its end, then the answer as a message", () => {
    const t = new UpdateTranslator();
    const events = msg(t, `${NOTICE}The command printed A.`);
    expect(events).toEqual([{ kind: "notice", code: "malformed_call", text: NOTICE }, { kind: "message", text: "The command printed A." }]);
    expect(msg(t, "More.")).toEqual([{ kind: "message", text: "More." }]);                     // and the notice is closed
  });

  it("a lone `Retries …` line after a chunk that ended at the request is the notice's; the text after that is said", () => {
    const t = new UpdateTranslator();
    const cut = NOTICE.indexOf("Retries remaining");
    expect(kinds(msg(t, NOTICE.slice(0, cut)))).toEqual(["notice"]);
    expect(msg(t, NOTICE.slice(cut))).toEqual([{ kind: "notice", code: "malformed_call", text: NOTICE.slice(cut), more: true }]);
    expect(msg(t, "Done.")).toEqual([{ kind: "message", text: "Done." }]);
    // …but a line that is not one is said, not taken
    const u = new UpdateTranslator();
    msg(u, NOTICE.slice(0, cut));
    expect(msg(u, "The answer.")).toEqual([{ kind: "message", text: "The answer." }]);
  });

  it("an ending that never comes: it takes at most 20 chunks, and after that what follows is said", () => {
    const t = new UpdateTranslator();
    msg(t, "Your previous response contained an improperly formatted function call: Malformed function call: ");
    const out = Array.from({ length: 30 }, (_, i) => kinds(msg(t, `piece ${i}\n`))[0]);
    expect(out.filter((k) => k === "notice")).toHaveLength(19);                                    // the opening chunk and these 19: 20
    expect(out.slice(19)).toEqual(Array(11).fill("message"));
  });

  it("…or 4000 characters", () => {
    const t = new UpdateTranslator();
    msg(t, "Your previous response contained an improperly formatted function call: " + "x".repeat(3000));
    expect(kinds(msg(t, "y".repeat(900)))).toEqual(["notice"]);                                    // 3.9K so far
    expect(msg(t, "z".repeat(900))).toEqual([{ kind: "message", text: "z".repeat(900) }]);          // would pass 4K: said
    expect(msg(t, "after")).toEqual([{ kind: "message", text: "after" }]);
  });

  it("the next prompt (reset) ends a notice that never ended", () => {
    const t = new UpdateTranslator();
    msg(t, NOTICE.slice(0, 200));
    t.reset();
    expect(msg(t, "The next turn's answer.")).toEqual([{ kind: "message", text: "The next turn's answer." }]);
  });

  it("a lone `Retries …` line is nothing special when no notice came before it", () => {
    const t = new UpdateTranslator();
    expect(msg(t, "Retries remaining: 3")).toEqual([{ kind: "message", text: "Retries remaining: 3" }]);
  });
});

describe("in the timeline the notice is a line, not something said", () => {
  const WIRE = "[agend-human-id:hmsg-1111-aaaa]\ngo\n(message_id: web-m1 | verification_id: v)";
  function replay(parts: Array<Record<string, unknown>>) {
    const d = mkdtempSync(join(tmpdir(), "acp-malformed-")); dirs.push(d);
    let n = 1_000;
    const s = new AcpStepStore(d, () => (n += 10));
    s.beginTurn("T", "sleep 20; echo A", undefined, WIRE);
    for (const e of parts) s.apply(e as never);
    return s;
  }
  const events = [
    { kind: "tool", id: "c1", title: "sleep 20; echo A", toolKind: "execute", status: "completed", rawInput: { command: "sleep 20; echo A" }, rawOutput: "A" },
    ...new UpdateTranslator().translate(UPDATE),
    { kind: "tool", id: "c2", name: "mcp_agend_acp_reply", title: "Run mcp_agend_acp_reply", toolKind: "other", status: "completed", rawInput: { text: "指令執行完成，輸出為：`A`" } },
  ];
  it("the notice is one state line named `malformed_call` with the CLI's words as its body; there is no assistant step", () => {
    const s = replay(events as never);
    const steps = s.snapshot(undefined, { thoughts: true }).steps;
    expect(steps.filter((x) => x.kind === "assistant")).toEqual([]);
    const notice = steps.filter((x) => x.kind === "state");
    expect(notice).toHaveLength(1);
    expect(notice[0]).toMatchObject({ note: "malformed_call", status: "done" });
    expect(notice[0]!.body).toContain("Retries remaining: 3");
  });

  it("ordinary text that begins alike stays what the agent said (a step of its own, not a notice)", () => {
    const s = replay([{ kind: "message", text: "Your previous response contained an improperly formatted function call? No — that was fine." }]);
    expect(s.snapshot(undefined, { thoughts: true }).steps.map((x) => x.kind)).toEqual(["user", "assistant"]);
  });

  it("the notice survives a restart as the same line", () => {
    const s = replay(events as never);
    const again = new AcpStepStore((s as unknown as { dir: string }).dir);
    expect(again.snapshot(undefined, { thoughts: true }).steps.filter((x) => x.kind === "state").map((x) => x.note)).toEqual(["malformed_call"]);
  });
});

describe("a step's `tool` is a name, never the CLI's display text", () => {
  // Built from pieces, as tests/log-steps-1218 does, so the secret scan never sees a key shape in the source.
  const TOKEN = "sk-ant-" + "api03-" + "Q7vX2mLp9RtY4wZ8".repeat(3);
  const QUERY = "q" + "=needle" + "Kx7Pw2";
  const CMD = `curl -H "Authorization: Bearer ${TOKEN}" https://api.example.test/v1/items?${QUERY}`;
  const ARGS = ["-H", "Authorization", "Bearer", "https://", "api.example.test", QUERY];
  const opts = [{ id: "a", name: "Allow", kind: "allow_once" as const }, { id: "r", name: "Reject", kind: "reject_once" as const }];

  /** A shell tool and a permission request whose titles are the command line, run, answered and ended; then read back from disk. */
  function run(name?: string) {
    const d = mkdtempSync(join(tmpdir(), "acp-steps-")); dirs.push(d);
    let t = 1_000;
    const s = new AcpStepStore(d, () => (t += 10));
    s.beginTurn("1", "go", undefined, WIRE);
    s.apply({ kind: "tool", id: "c9", title: CMD, toolKind: "execute", status: "in_progress", ...(name ? { name } : {}), rawInput: { command: CMD } });
    s.apply({ kind: "tool", id: "c9", title: CMD, toolKind: "execute", status: "completed", ...(name ? { name } : {}), rawInput: { command: CMD }, rawOutput: "ok" });
    s.apply({ kind: "permission", requestId: "n5", tool: { toolCallId: "c10", title: CMD, kind: "execute", rawInput: { command: CMD }, ...(name ? { name } : {}) }, options: opts });
    const permission = s.snapshot(undefined, { thoughts: false }).steps.find(x => x.kind === "permission")!;
    const live = s.snapshot(undefined, { thoughts: false }).steps;
    s.resolvePermission(permission.id, "Allow");
    s.apply({ kind: "turn_end", stopReason: "end_turn" });
    const settled = s.snapshot(undefined, { thoughts: false }).steps;
    const disk = readFileSync(join(d, "acp-steps.jsonl"), "utf8");
    const reread = new AcpStepStore(d).snapshot(undefined, { thoughts: false }).steps;
    return { live, settled, disk, reread };
  }
  const of = (steps: LogStep[], kind: string) => steps.find(x => x.kind === kind)!;

  it("a shell command with a token as its title: neither the token nor any argument is in the snapshot, the standard chat step, the file, or what is read back", () => {
    const { live, settled, disk, reread } = run();
    expect([of(live, "tool").tool, of(live, "permission").tool]).toEqual(["command", "command"]);
    const places: Record<string, string> = {
      snapshot: JSON.stringify([...live, ...settled]),
      chat: JSON.stringify([...live, ...settled].map(x => chatStep(x, "standard"))),
      disk,
      reread: JSON.stringify(reread),
    };
    for (const [where, text] of Object.entries(places)) expect(text, where).not.toContain(TOKEN.slice(10));
    for (const step of [...live, ...settled, ...reread, ...[...live, ...settled].map(x => chatStep(x, "standard"))]) {
      if (step.kind !== "tool" && step.kind !== "permission") continue;
      for (const a of ARGS) expect(step.tool ?? "", `${step.kind} tool`).not.toContain(a);
    }
    expect(disk).toContain('"kind":"permission"');                          // the permission step was written, and read back
    expect(of(reread, "permission").tool).toBe("command");
  });

  it("the display text stays in the Log, masked: the tool step's subject and the permission step's body", () => {
    const { live } = run();
    expect(of(live, "tool").subject).toMatch(/^curl -H "Authorization: \[REDACTED\]/);
    expect(of(live, "permission").body).toMatch(/^curl -H "Authorization: \[REDACTED\]/);
    expect(chatStep(of(live, "tool"), "standard").subject).toBe("curl");   // and the chat keeps only the program, as for every backend
  });

  it("the CLI's own tool name is used when it gives one; a name that is not one word, or that masking changes, gives the kind's label", () => {
    expect(of(run("run_terminal_command").live, "tool").tool).toBe("run_terminal_command");
    for (const bad of [CMD, TOKEN, `run ${TOKEN}`, "x".repeat(200), "", "line\nbreak"]) {
      const { live, disk } = run(bad);
      expect([of(live, "tool").tool, of(live, "permission").tool], JSON.stringify(bad.slice(0, 20))).toEqual(["command", "command"]);
      expect(disk).not.toContain(TOKEN.slice(10));
    }
  });

  it("a permission request is named the same way: the recorded requests of grok and agy give the tool the CLI named, not its title", () => {
    const named = (file: string) => {
      const s = store();
      s.beginTurn("1", "go", undefined, WIRE);
      const p = JSON.parse(readFileSync(join(FIX, file), "utf8")).params as { toolCall: unknown; options: { optionId: string; name: string; kind: string }[] };
      s.apply({ kind: "permission", requestId: "1", tool: p.toolCall, options: p.options.map(o => ({ id: o.optionId, name: o.name, kind: o.kind })) });
      return s.snapshot(undefined, { thoughts: false }).steps.find(x => x.kind === "permission")!.tool;
    };
    expect(named("grok-1.0.92-agend-tool-permission.json")).toBe("agend_acp__reply");               // `use_tool`: the MCP tool it names
    expect(named("agy-1.5.9-agend-acp-tool-permission.json")).toBe("mcp_agend_acp_list_decisions");  // its title is "Run mcp_agend_acp_list_decisions"
    expect(of(run("run_terminal_command").live, "permission").tool).toBe("run_terminal_command");
  });

  it("each kind's label when the CLI names nothing, and AgEnD's reply and the plan keep their names", () => {
    const s = store();
    s.beginTurn("1", "go", undefined, WIRE);
    const kinds = ["read", "edit", "delete", "move", "search", "execute", "fetch", "think", "switch_mode", "other", "something_new"];
    kinds.forEach((k, i) => s.apply({ kind: "tool", id: `k${i}`, title: `title ${i}`, toolKind: k, status: "completed" }));
    s.apply(replyCall('{"chatId":"web","messageId":"web-r1"}'));
    s.apply({ kind: "plan", entries: [{ content: "do it", status: "pending" }] });
    const tools = s.snapshot(undefined, { thoughts: false }).steps.filter(x => x.kind === "tool").map(x => x.tool);
    expect(tools).toEqual(["read", "edit", "delete", "move", "search", "command", "fetch", "think", "switch_mode", "tool", "tool", "mcp__agend__reply", "plan"]);
  });

  it("the names the real CLIs send, through the translator: grok's _meta name (and the MCP tool of use_tool), agy's name (and call_mcp_tool's server and tool)", () => {
    const steps = (updates: Record<string, unknown>[]) => {
      const s = store(); const t = new UpdateTranslator();
      s.beginTurn("1", "go", undefined, WIRE);
      for (const u of updates) for (const e of t.translate(u)) s.apply(e);
      return s.snapshot(undefined, { thoughts: false }).steps.filter(x => x.kind === "tool").map(x => x.tool);
    };
    const grok = (name: string, extra: Record<string, unknown> = {}) => ({ sessionUpdate: "tool_call", toolCallId: name, title: CMD, kind: "execute", _meta: { "x.ai/tool": { name, kind: "execute" } }, ...extra });
    expect(steps([grok("run_terminal_command"), grok("write"), grok("search_tool"), grok("use_tool", { rawInput: { variant: "UseTool", tool_name: "github__create_issue" } })]))
      .toEqual(["run_terminal_command", "write", "search_tool", "github__create_issue"]);
    // A later update that does not repeat the MCP tool's name keeps the one seen before.
    expect(steps([grok("use_tool", { rawInput: { tool_name: "github__create_issue" } }), { sessionUpdate: "tool_call_update", toolCallId: "use_tool", status: "completed", _meta: { "x.ai/tool": { name: "use_tool" } } }]))
      .toEqual(["github__create_issue"]);
    const agy = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ sessionUpdate: "tool_call", toolCallId: id, name, title: CMD, kind: "execute", ...extra });
    expect(steps([agy("a1", "run_command"), agy("a2", "write_file"), agy("a3", "call_mcp_tool", { args: { ServerName: "github", ToolName: "create_issue" } }), agy("a4", "call_mcp_tool")]))
      .toEqual(["run_command", "write_file", "github__create_issue", "command"]);
  });
});

describe("the other strings the CLI supplies are labels too: one line, masked, bounded", () => {
  const TOKEN = "sk-ant-" + "api03-" + "Zz9Yy8Xx7Ww6Vv5U".repeat(3);

  it("a permission option's name", () => {
    const s = store();
    s.beginTurn("1", "go", undefined, WIRE);
    s.apply({ kind: "permission", requestId: "n1", tool: { title: "write", kind: "edit" },
      options: [{ id: "a", name: `Allow\n${TOKEN}`, kind: "allow_once" }, { id: "r", name: "x".repeat(300), kind: "reject_once" }, { id: `e ${TOKEN}`, name: "", kind: "reject_once" }] });
    const options = s.snapshot(undefined, { thoughts: false }).steps.find(x => x.kind === "permission")!.options!;
    expect(options.map(o => o.name)).toEqual(["Allow [REDACTED]", "x".repeat(80), "reject_once"]);
    expect(options.map(o => o.id)).toEqual(["a", "r", expect.stringMatching(/^h[0-9a-f]{16}$/)]);   // an option id that is not a plain id is a digest on the step
    expect(s.pendingPermissions()[0]!.options.map(o => o.id)).toEqual(["a", "r", `e ${TOKEN}`]); // the answer still names the CLI's own id
  });

  it("the answer recorded on a permission step", () => {
    const s = store();
    s.beginTurn("1", "go", undefined, WIRE);
    s.apply({ kind: "permission", requestId: "n1", tool: { title: "write", kind: "edit" }, options: [{ id: "a", name: "Allow", kind: "allow_once" }] });
    const id = s.snapshot(undefined, { thoughts: false }).steps.find(x => x.kind === "permission")!.id;
    s.resolvePermission(id, `Allow\n${TOKEN}`);
    expect(s.snapshot(undefined, { thoughts: false }).steps.find(x => x.id === id)!.note).toBe("Allow [REDACTED]");
  });

  it("a stop reason", () => {
    const s = store();
    s.beginTurn("1", "go", undefined, WIRE);
    s.apply({ kind: "turn_end", stopReason: `refusal ${TOKEN} ${"y".repeat(100)}` });
    const note = s.snapshot(undefined, { thoughts: false }).steps.find(x => x.kind === "turn_end")!.note!;
    expect(note).toBe("refusal [REDACTED] " + "y".repeat(21));             // masked first, then cut to 40
    expect(note).not.toContain("api03");
    s.apply({ kind: "turn_end", stopReason: "max_tokens" });
    expect(s.snapshot(undefined, { thoughts: false }).steps.filter(x => x.kind === "turn_end").at(-1)!.note).toBe("max_tokens");
  });

  it("the ids the CLI chose, as part of a step id: a plain id is kept; any other becomes a digest, still the same for the same id", () => {
    const s = store();
    s.beginTurn("1", "go", undefined, WIRE);
    s.apply({ kind: "tool", id: "call_7898557508174431032", title: "sleep 8", toolKind: "execute", status: "in_progress" });
    const odd = `id ${TOKEN}\n`;
    s.noteAuto(odd);                                                     // the policy's answer may come before the call's own update
    s.apply({ kind: "tool", id: odd, title: "write", toolKind: "edit", status: "in_progress" });
    s.apply({ kind: "tool", id: odd, title: "write", toolKind: "edit", status: "completed" });
    s.apply({ kind: "permission", requestId: `s${TOKEN}`, tool: { title: "write", kind: "edit" }, options: [{ id: "a", name: "Allow", kind: "allow_once" }] });
    const steps = s.snapshot(undefined, { thoughts: false }).steps;
    expect(steps.some(x => x.id === "t-call_7898557508174431032")).toBe(true);
    const oddSteps = steps.filter(x => x.kind === "tool" && x.id !== "t-call_7898557508174431032");
    expect(oddSteps).toHaveLength(1);                                    // both updates of the odd id reached one step
    expect(oddSteps[0]).toMatchObject({ id: expect.stringMatching(/^t-h[0-9a-f]{16}$/), status: "done", auto: true });
    expect(JSON.stringify(steps)).not.toContain(TOKEN.slice(10));
    expect(steps.find(x => x.kind === "permission")!.id).toMatch(/^perm-h[0-9a-f]{16}-1-\d+$/);
  });
});
