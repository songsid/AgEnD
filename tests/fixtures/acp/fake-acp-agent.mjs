// A small ACP agent for tests: speaks the protocol on stdio, driven by keywords in the prompt text.
// Keywords in the prompt text (written with a leading #: #bgsleep #crash #split #ordering #fsprobe #tool #onlyalways #owntool #spoof #slow #linger #malformed
// #dupperm #noopts #exitleave #exithold #permcrash) pick the behaviour.
// Environment: FAKE_ACP_VERSION (agentInfo.version), FAKE_ACP_STATE (a directory: known sessions + a call log),
// FAKE_ACP_GROK_CONTEXT=<a grok-1.0.77-context.json>: session/new also answers grok's `models`, and each turn ends its model call with grok's `response_completed` notification (the real one, for the session).
// FAKE_ACP_IGNORE_TERM=1: SIGTERM is ignored and the end of stdin does not end the process (only SIGKILL does).
// FAKE_ACP_LAST_WORDS=<n>: session/new writes n long stderr lines, then LAST-STDERR-LINE, then n notifications and its -32000 answer
// (none with FAKE_ACP_LAST_WORDS_ANSWER=none), and exits at once with code 1.
// FAKE_ACP_AUTH=1 (session/new answers -32000), FAKE_ACP_CONFIG=1 (session/new and session/load list `configOptions`: a `model` and a
// `thought_level` select, as grok and agy do (FAKE_ACP_MODELS=a,b lists those models instead of m1,m2: agy offers `gemini-4-hydrogen`, never a slug with a level), and session/set_config_option changes them or answers -32602 for a value not listed).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";

const state = process.env.FAKE_ACP_STATE;
if (state) mkdirSync(state, { recursive: true });
const log = obj => { if (state) appendFileSync(join(state, "calls.jsonl"), JSON.stringify(obj) + "\n"); };
const knownFile = state && join(state, "sessions.json");
const known = () => (knownFile && existsSync(knownFile) ? JSON.parse(readFileSync(knownFile, "utf8")) : {});
const remember = (id, history) => { if (knownFile) writeFileSync(knownFile, JSON.stringify({ ...known(), [id]: history })); };

globalThis.__announced = 0;
if (process.env.FAKE_ACP_IGNORE_TERM) { process.on("SIGTERM", () => log({ sigterm: "ignored" })); setInterval(() => {}, 1000); }
const grokContext = process.env.FAKE_ACP_GROK_CONTEXT ? JSON.parse(readFileSync(process.env.FAKE_ACP_GROK_CONTEXT, "utf8")) : null;
const out = obj => process.stdout.write(JSON.stringify(obj) + "\n");
const update = (sessionId, u) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const configOptions = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: current.model, options: (process.env.FAKE_ACP_MODELS ?? "m1,m2").split(",").map(v => ({ value: v, name: v })) },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: current.effort, options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
];
const current = { model: (process.env.FAKE_ACP_MODELS ?? "m1").split(",")[0], effort: "medium" };
const withConfig = result => (process.env.FAKE_ACP_CONFIG ? { ...result, configOptions: configOptions() } : result);
let counter = 0;
const waiting = new Map(); // request id -> resolve
let nextOut = 100;
let cancelled = false;
let cancelWake = null;
// grok's `_x.ai/interject` {sessionId, text} → {status: "queued"} (FAKE_ACP_INTERJECT=reject: "Method not found", as agy answers). A turn waiting in #slow is woken by it and ends normally ("end_turn", not cancelled) with a message that says what it was given.
let turnActive = false;
let interjections = [];
// agy: FAKE_ACP_CONCURRENT=fold — a second `session/prompt` while one runs is folded into the running turn: the FIRST request is answered `end_turn` at once, the work goes on
// (a #slow wait is woken, the turn says what it was given), and the SECOND request answers when everything is done. =error — the second prompt is refused at once.
let running = null;
const answerTurn = result => { if (!running) return; if (!running.answered) out({ jsonrpc: "2.0", id: running.id, result }); if (running.folded !== undefined) out({ jsonrpc: "2.0", id: running.folded, result }); running = null; };

function ask(method, params) {
  const id = nextOut === 100 ? 0 : nextOut; nextOut++;
  return askAs(id, method, params);
}
/** A request with an id of our choosing; every answer to that id is logged (`answers`), in the order it came. */
const answers = [];
function askAs(id, method, params) {
  out({ jsonrpc: "2.0", id, method, params });
  return new Promise(resolve => waiting.set(id, [...(waiting.get(id) ?? []), resolve]));
}

async function turn(id, sessionId, text) {
  cancelled = false;
  turnActive = true;
  interjections = [];
  running = { id, answered: false, folded: undefined };
  const history = known()[sessionId] ?? [];
  history.push(text);
  remember(sessionId, history);
  if (!process.env.FAKE_ACP_NO_ECHO) update(sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  if (text.includes("#crash")) { update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "about to crash" } }); await sleep(30); process.exit(3); }
  if (text.includes("#split")) {
    const line = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "héllo wörld ✓" } } } }) + "\n";
    const bytes = Buffer.from(line);
    const cut = bytes.indexOf(Buffer.from("ö")) + 1; // inside a two-byte character
    process.stdout.write(bytes.subarray(0, cut)); await sleep(40); process.stdout.write(bytes.subarray(cut, cut + 20)); await sleep(40); process.stdout.write(bytes.subarray(cut + 20));
  } else if (text.includes("#ordering")) {
    // updates out of order: the update of a call before the call, a completed call then a stale running update
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", rawOutput: { ok: true } });
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "t1", title: "read", kind: "read", status: "in_progress" });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" });
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
  } else if (text.includes("#fsprobe")) {
    const r = await ask("fs/read_text_file", { sessionId, path: "/etc/hostname" });
    log({ fsprobe: r });
    const t = await ask("terminal/create", { sessionId, command: "id" });
    log({ terminalprobe: t });
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "probed" } });
  } else if (text.includes("#dupperm")) {
    // The same request id twice while the first still waits: the client answers the second "cancelled" and keeps the first.
    const params = { sessionId, toolCall: { toolCallId: "d1", kind: "edit", title: "write" },
      options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }, { optionId: "reject-once", name: "No", kind: "reject_once" }] };
    const both = [askAs(7, "session/request_permission", params), (async () => { await sleep(100); return askAs(7, "session/request_permission", params); })()];
    await Promise.all(both);
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "dup done" } });
  } else if (text.includes("#noopts")) {
    // Requests with nothing to choose: no options at all, and options none of which has both an optionId and a kind.
    await askAs(21, "session/request_permission", { sessionId, toolCall: { toolCallId: "o1", kind: "edit", title: "write" }, options: [] });
    await askAs(22, "session/request_permission", { sessionId, toolCall: { toolCallId: "o2", kind: "edit", title: "write" }, options: [{ name: "Yes", kind: "allow_once" }, { optionId: "x", name: "No" }] });
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "noopts done" } });
  } else if (text.includes("#exitleave")) {
    // A tool left running in the agent's own process group, and then the agent itself ends (not stopped by the client).
    const tool = spawn("sleep", ["30"], { stdio: "ignore" });
    log({ toolPid: tool.pid, agentPid: process.pid });
    await sleep(150);
    process.exit(0);
  } else if (text.includes("#exithold")) {
    // A tool in a session of its own that keeps the agent's stdout and stderr, and then the agent ends: the pipes stay open after it.
    const tool = spawn("sleep", ["30"], { stdio: ["ignore", "inherit", "inherit"], detached: true });
    log({ toolPid: tool.pid, agentPid: process.pid });
    await sleep(150);
    process.exit(0);
  } else if (text.includes("#permcrash")) {
    // The agent asks, then ends while its request still waits.
    void ask("session/request_permission", { sessionId, toolCall: { toolCallId: "c1", kind: "edit", title: "write" },
      options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }] });
    await sleep(200);
    process.exit(5);
  } else if (text.includes("#spoof")) {
    // A shell call whose arguments and title claim to be an agend tool: it must be asked, never auto-allowed.
    const toolCall = { toolCallId: "s1", kind: "execute", title: "Run mcp_agend_acp_reply `rm -rf x`", rawInput: { variant: "Bash", command: "rm -rf x", tool_name: "agend_acp__reply" },
      _meta: { "x.ai/tool": { name: "bash", kind: "bash" } } };
    update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
    const answer = await ask("session/request_permission", { sessionId, toolCall,
      options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }, { optionId: "reject-once", name: "No", kind: "reject_once" }] });
    log({ permissionOutcome: answer?.result?.outcome });
  } else if (text.includes("#owntool")) {
    for (const name of ["agend_acp__reply", "agend_acp__create_instance"]) {
      const toolCall = { toolCallId: name, kind: "other", title: name, rawInput: { variant: "UseTool", tool_name: name, tool_input: {} },
        _meta: { "x.ai/tool": { version: 1, name: "use_tool", kind: "use_tool", namespace: "grok_build" } } };
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      const answer = await ask("session/request_permission", {
        sessionId, toolCall,
        options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }, { optionId: "reject-once", name: "No", kind: "reject_once" }],
      });
      log({ permissionOutcome: answer?.result?.outcome });
    }
  } else if (text.includes("#tool")) {
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "I should write a file." } });
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "w1", title: "write", rawInput: { file_path: "/work/hello.txt", content: "hi" } });
    const title = text.includes("#longtitle") ? "write ".repeat(800) : "Write `/work/hello.txt`";
    const length = text.includes("#longsubject") ? 4500 : text.includes("#medium") ? 2200 : 0;
    const file_path = length ? "/work/" + "x".repeat(length) : "/work/hello.txt";
    const answer = await ask("session/request_permission", {
      sessionId,
      toolCall: text.includes("#padded")
        ? { toolCallId: "w1", kind: "execute", title: "Run", rawInput: { command: "echo " + "x".repeat(5000) + " ; rm -rf ~/important" } }
        : { toolCallId: "w1", kind: "edit", title, rawInput: { file_path, content: "hi" } },
      // #onlyalways: the CLI offers no one-shot allow (only "always" and a refusal).
      options: text.includes("#noreject") ? [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }] : text.includes("#onlyalways") ? [
        { optionId: "allow-always", name: "Always", kind: "allow_always" },
        { optionId: "reject-once", name: "No", kind: "reject_once" },
      ] : [
        { optionId: "allow-always", name: "Always", kind: "allow_always" },
        { optionId: "allow-once", name: "Yes", kind: "allow_once" },
        { optionId: "reject-once", name: "No", kind: "reject_once" },
      ],
    });
    const outcome = answer?.result?.outcome;
    log({ permissionOutcome: outcome });
    if (outcome?.outcome === "selected" && outcome.optionId === "allow-once") {
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "w1", status: "completed", rawOutput: { written: true } });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "written" } });
    } else {
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "w1", status: "failed" });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "refused" } });
      if (outcome?.outcome === "cancelled") { turnActive = false; answerTurn({ stopReason: "cancelled" }); return; }
    }
  } else if (text.includes("#malformed-reworded") || text.includes("#malformed-joined")) {
    // The notice as agy might one day word or chunk it: its closing count line worded another way, or the agent's answer in the very chunk that ends it.
    const notice = JSON.parse(readFileSync(new URL("./agy-malformed-call-update.json", import.meta.url), "utf8")).content.text;
    if (text.includes("#malformed-reworded")) {
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: notice.replace("Retries remaining: 3", "Retries left: 3") } });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } });
    } else update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${notice}OK` } });
  } else if (text.includes("#malformed")) {
    // agy's own notice about a malformed tool call, as it was captured on the wire (agy-malformed-call-update.json), then the agent's plain answer.
    update(sessionId, JSON.parse(readFileSync(new URL("./agy-malformed-call-update.json", import.meta.url), "utf8")));
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } });
  } else if (text.includes("#bgsleep")) {
    // A tool that runs a subprocess (as a shell tool runs `sleep 30`): it is in the agent's process group, and its pid is logged.
    const tool = spawn("sleep", ["30"], { stdio: "ignore", detached: text.includes("#setsid") });   // #setsid: a session of its own, as grok runs a shell command
    log({ toolPid: tool.pid, agentPid: process.pid });
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "bg1", title: "sleep 30", kind: "execute", status: "in_progress", rawInput: { command: "sleep 30" } });
    await new Promise(r => { cancelWake = r; setTimeout(r, 30000); });
    if (cancelled) { turnActive = false; answerTurn({ stopReason: "cancelled" }); return; }
  } else if (text.includes("#slow")) {
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking " } });
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "slowly" } });
    await new Promise(r => { cancelWake = r; setTimeout(r, 20000); });
    if (cancelled) { turnActive = false; answerTurn({ stopReason: "cancelled" }); return; }
    if (interjections.length && process.env.FAKE_ACP_FOLD_DELAY) await sleep(Number(process.env.FAKE_ACP_FOLD_DELAY));   // the work goes on after the first request was answered
    if (interjections.length) update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `interjected: ${interjections.join(" | ")}` } });
  } else {
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Let me " } });
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "think." } });
    if (text.includes("#linger")) await sleep(700);
    update(sessionId, { sessionUpdate: "usage_update", used: 100, size: 1000 });
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } });
  }
  if (grokContext) out({ ...grokContext.response_completed, params: { ...grokContext.response_completed.params, sessionId } });
  turnActive = false;
  answerTurn({ stopReason: "end_turn" });
}

let buf = "";
process.stdin.on("data", d => {
  buf += d;
  let n;
  while ((n = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, n); buf = buf.slice(n + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    log({ in: m.method ?? "response", id: m.id });
    if (m.method === undefined && m.id !== undefined && waiting.has(m.id)) {
      answers.push({ id: m.id, ...(m.result !== undefined ? { result: m.result } : {}), ...(m.error !== undefined ? { error: m.error } : {}) });
      log({ answer: answers.at(-1) });
      const [r, ...rest] = waiting.get(m.id);
      if (rest.length) waiting.set(m.id, rest); else waiting.delete(m.id);
      r(m); continue;
    }
    switch (m.method) {
      case "initialize":
        if (process.env.FAKE_ACP_EXIT_INIT === "1") { process.stderr.write("init exited\n"); process.exit(2); }
        out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: {} }, agentInfo: { name: "Fake ACP", version: process.env.FAKE_ACP_VERSION ?? "9.9.9" }, authMethods: [] } });
        break;
      case "session/new": {
        log({ sessionNew: m.params });
        if (process.env.FAKE_ACP_AUTH) { out({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }); break; }
        if (process.env.FAKE_ACP_LAST_WORDS) {   // its last words, then gone at once: what it wrote is still in the pipes when it exits
          const pad = "x".repeat(400);
          for (let i = 0; i < Number(process.env.FAKE_ACP_LAST_WORDS); i++) process.stderr.write(`stderr line ${i} ${pad}\n`);
          process.stderr.write("LAST-STDERR-LINE\n");
          for (let i = 0; i < Number(process.env.FAKE_ACP_LAST_WORDS); i++) update("pending", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: pad } });
          if (process.env.FAKE_ACP_LAST_WORDS_ANSWER !== "none") out({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required: sign in again" } });
          process.exit(1);
        }
        const sessionId = `fake-${process.pid}-${++counter}`;
        remember(sessionId, []);
        out({ jsonrpc: "2.0", id: m.id, result: withConfig({ sessionId, ...(grokContext ? { models: grokContext.models } : {}) }) });
        break;
      }
      case "session/set_config_option": {
        log({ setConfig: m.params });
        const option = configOptions().find(o => o.id === m.params.configId);
        if (!option || !option.options.some(v => v.value === m.params.value)) { out({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Invalid params", data: "unknown value" } }); break; }
        current[m.params.configId === "model" ? "model" : "effort"] = m.params.value;
        out({ jsonrpc: "2.0", id: m.id, result: { configOptions: configOptions() } });
        break;
      }
      case "session/load": {
        log({ sessionLoad: m.params });
        const history = known()[m.params.sessionId];
        if (!history) { out({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "Unknown session" } }); break; }
        for (const text of history) {
          update(m.params.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
          update(m.params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "(earlier answer)" } });
        }
        out({ jsonrpc: "2.0", id: m.id, result: withConfig({}) });
        break;
      }
      case "session/prompt":
        if (turnActive && process.env.FAKE_ACP_CONCURRENT === "late-error") {   // the second prompt is refused, but only after a while (the first goes on)
          log({ latePrompt: m.params.prompt.map(p => p.text).join("") });
          setTimeout(() => out({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "a turn is already running" } }), 900);
          break;
        }
        if (turnActive && process.env.FAKE_ACP_CONCURRENT === "error") { out({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "a turn is already running" } }); break; }
        if (turnActive && (process.env.FAKE_ACP_CONCURRENT === "fold" || process.env.FAKE_ACP_CONCURRENT === "fold-hold")) {   // fold-hold: folded in, but the turn keeps waiting (for a cancel)
          const text = m.params.prompt.map(p => p.text).join("");
          log({ foldedPrompt: text });
          interjections.push(text); remember(m.params.sessionId, [...(known()[m.params.sessionId] ?? []), text]);
          running.folded = m.id; running.answered = true;
          out({ jsonrpc: "2.0", id: running.id, result: { stopReason: "end_turn" } });   // the first request is answered at once; the work goes on
          if (process.env.FAKE_ACP_CONCURRENT === "fold") cancelWake?.();
          break;
        }
        turn(m.id, m.params.sessionId, m.params.prompt.map(p => p.text).join("")).catch(e => { log({ error: String(e) }); process.exit(4); });
        break;
      case "_x.ai/interject": {
        if (process.env.FAKE_ACP_INTERJECT === "reject") { out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } }); break; }
        // announce-slow: grok announces the interjection at once (and the turn takes it) but its answer comes after 6 s. late: the answer comes after FAKE_ACP_INTERJECT_DELAY ms and the turn does not take it.
        if (process.env.FAKE_ACP_INTERJECT === "announce-slow" || process.env.FAKE_ACP_INTERJECT === "announce-first" || process.env.FAKE_ACP_INTERJECT === "late") {
          log({ interject: m.params.text, active: turnActive, mode: process.env.FAKE_ACP_INTERJECT });
          // announce-first: only the first call is announced (and taken by the turn); every answer is late. A second, identical message is NOT announced.
          const slow = process.env.FAKE_ACP_INTERJECT === "announce-slow" || (process.env.FAKE_ACP_INTERJECT === "announce-first" && !globalThis.__announced++);
          if (slow) { out({ jsonrpc: "2.0", method: "_x.ai/session/interjection", params: { sessionId: m.params.sessionId, text: m.params.text } }); if (turnActive) { interjections.push(m.params.text); cancelWake?.(); } }
          setTimeout(() => out({ jsonrpc: "2.0", id: m.id, result: { result: { status: "queued" } } }), (slow || process.env.FAKE_ACP_INTERJECT === "announce-first") ? 6000 : Number(process.env.FAKE_ACP_INTERJECT_DELAY ?? 1200));
          break;
        }
        if (process.env.FAKE_ACP_INTERJECT === "refuse") { out({ jsonrpc: "2.0", id: m.id, result: { result: { status: "rejected" } } }); break; }
        log({ interject: m.params.text, active: turnActive });
        if (turnActive) { interjections.push(m.params.text); cancelWake?.(); }
        out({ jsonrpc: "2.0", id: m.id, result: { result: { status: "queued" } } });   // the envelope real grok 1.0.77 answers with
        break;
      }
      case "session/cancel":
        // FAKE_ACP_IGNORE_FIRST_CANCEL: the first cancel is dropped (as agy does right after it resumed a session): only a repeated one stops the turn.
        if (process.env.FAKE_ACP_IGNORE_CANCEL === "all") { log({ cancelIgnored: m.params?.sessionId }); break; }
        if (process.env.FAKE_ACP_IGNORE_FIRST_CANCEL && !globalThis.__cancelIgnored) { globalThis.__cancelIgnored = true; log({ cancelIgnored: m.params?.sessionId }); break; }
        log({ cancelled: m.params?.sessionId });
        cancelled = true; cancelWake?.();
        break;
      default:
        if (m.id !== undefined) out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
    }
  }
});
// A moment to finish what the last frames started (a stop answers waiting requests, then closes stdin).
process.stdin.on("end", () => { if (!process.env.FAKE_ACP_IGNORE_TERM) setTimeout(() => process.exit(0), 200); });
