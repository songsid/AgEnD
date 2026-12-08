// Scripted offline model for both the Messages API (Claude Code) and the Responses API (Codex).
// Plan: read md, png, pdf with the CLI's own hub_file_read tool, then run the returned curl in the CLI's shell, then "DONE".
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const log = process.env.MOCK_LOG, port = Number(process.env.MOCK_PORT), ready = JSON.parse(readFileSync(process.env.READY, "utf8"));
const FILES = (process.env.PLAN_FILES || "md,png,pdf").split(","), TOKEN_NAME = process.env.FILE_TOOL || "hub_file_read";
const w = o => appendFileSync(log, JSON.stringify(o) + "\n");
const summarize = c => typeof c === "string" ? [{ type: "text", head: c.slice(0, 600) }] : (c || []).map(b => b.type === "text" || b.type === "input_text" ? { type: b.type, head: String(b.text).slice(0, 600) }
  : b.type === "image" ? { type: "image", media: b.source?.media_type, bytes: b.source?.data?.length } : b.type === "input_image" ? { type: "input_image", url: String(b.image_url).slice(0, 40), bytes: String(b.image_url).length } : { type: b.type });
const UPLOAD = process.env.PLAN === "upload", ids = [], OPS = [randomUUID(), randomUUID()];
function nextUpload(results, lastText) {
  const id = /\\?"file\\?":\{\\?"id\\?":\\?"([0-9a-f-]{36})/.exec(lastText)?.[1]; if (id && !ids.includes(id)) ids.push(id);
  if (results === 0) return { tool: "file", name: "hub_file_upload", args: { room: ready.roomId, name: "notes.md", base64: Buffer.from("# Notes\nRIGMARK-UPLOAD-INLINE\n").toString("base64"), operationId: OPS[0] } };
  if (results === 1) return { tool: "file", name: "hub_file_upload_begin", args: { room: ready.roomId, name: "big.pdf", size: Number(process.env.BIG_SIZE), operationId: OPS[1] } };
  if (results === 2) { const m = /curl --fail[^"\\]+/.exec(lastText); return m ? { tool: "shell", cmd: m[0].replace("<the file>", "big.pdf") } : { text: "NO-CURL-FOUND" }; }
  if (results === 3) return { tool: "file", name: "hub_room_post", args: { room: ready.roomId, text: "Sharing the notes and the report", files: ids } };
  return { text: "DONE" };
}
// S-360: hand the room to the person's Fleet agent, then wait in the room for its answer.
const HANDOFF = process.env.PLAN === "handoff", HANDOFF_OP = randomUUID();
function nextHandoff(results, lastText) {
  if (results === 0) return { tool: "file", name: "hub_room_handoff", args: { room: ready.roomId, agent: ready.agentId, operationId: HANDOFF_OP,
    brief: "RIGMARK-BRIEF We're choosing the Q3 vendor. Open: the price table is missing. Please collect the three quotes and summarise them here." } };
  const since = /messageId\\?":\\?"([0-9a-f-]{36})/.exec(lastText)?.[1];
  if (results === 1) return since ? { tool: "file", name: "hub_room_read", args: { room: ready.roomId, since, wait: 20 } } : { text: "NO-HANDOFF" };
  return { text: lastText.includes("RIGMARK-AGENT-ANSWER") ? "DONE-SAW-ANSWER" : "DONE-NO-ANSWER" };
}
function next(results, lastText) {
  if (HANDOFF) return nextHandoff(results, lastText);
  if (UPLOAD) return nextUpload(results, lastText);
  if (results < FILES.length) return { tool: "file", args: { room: ready.roomId, file: ready.files[FILES[results]] } };
  if (results === FILES.length) { const m = /curl --fail[^"\\]+/.exec(lastText); return m ? { tool: "shell", cmd: `${m[0]} && sha256sum hub-file-* && ls -l` } : { text: "NO-CURL-FOUND" }; }
  return { text: "DONE" };
}
let n = 0;
createServer((req, res) => {
  let body = ""; req.on("data", c => body += c); req.on("end", () => {
    let j = {}; try { j = JSON.parse(body); } catch {}
    const tools = (j.tools || []).map(t => t.name || t.type);
    if (req.url.startsWith("/v1/messages") && !req.url.includes("count_tokens")) {
      const fileFor = n => tools.find(t => t?.endsWith(n)), file = fileFor(TOKEN_NAME);
      const blocks = (j.messages || []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === "tool_result");
      const last = blocks.at(-1); if (last) w({ api: "messages", step: blocks.length, result: summarize(last.content), isError: last.is_error || false });
      const step = file ? next(blocks.length, last ? JSON.stringify(last.content) : "") : { text: "OK" };
      if (blocks.length === 0 && file) w({ api: "messages", tools: tools.filter(t => /hub|Bash/.test(t)) });
      const id = `msg_${++n}`, ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      ev("message_start", { message: { id, type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      if (step.text) { ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: step.text } }); }
      else { const name = step.tool === "file" ? fileFor(step.name || TOKEN_NAME) : "Bash", input = step.tool === "file" ? step.args : { command: step.cmd, description: "Fetch the file" };
        ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${n}`, name, input: {} } }); ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }); }
      ev("content_block_stop", { index: 0 }); ev("message_delta", { delta: { stop_reason: step.text ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }); ev("message_stop", {});
      return res.end();
    }
    if (req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"input_tokens":10}'); }
    if (req.url.startsWith("/v1/responses")) {
      const ns = (j.tools || []).find(t => t.type === "namespace" && (t.tools || []).some(x => x.name?.endsWith(TOKEN_NAME)));
      const file = ns ? ns.tools.find(x => x.name.endsWith(TOKEN_NAME)).name : tools.find(t => t?.endsWith(TOKEN_NAME)), shell = tools.find(t => t === "exec_command") || tools.find(t => t === "shell");
      const outs = (j.input || []).filter(i => i.type === "function_call_output" || i.type === "custom_tool_call_output");
      const last = outs.at(-1); if (last) w({ api: "responses", step: outs.length, result: summarize(last.output) });
      if (!outs.length) w({ api: "responses", tools });
      const step = file ? next(outs.length, last ? JSON.stringify(last.output) : "") : { text: "OK" };
      const id = `resp_${++n}`, item = step.text ? { type: "message", role: "assistant", id: `m_${id}`, content: [{ type: "output_text", text: step.text }] }
        : { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: step.tool === "file" ? (ns ? (step.name || TOKEN_NAME) : tools.find(t => t?.endsWith(step.name || TOKEN_NAME))) : shell, ...(step.tool === "file" && ns ? { namespace: ns.name } : {}),
            arguments: JSON.stringify(step.tool === "file" ? step.args : shell === "exec_command" ? { cmd: step.cmd } : { command: ["bash", "-lc", step.cmd] }) };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [t, d] of [["response.created", { response: { id } }], ["response.output_item.done", { item }],
        ["response.completed", { response: { id, usage: { input_tokens: 5, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 6 } } }]])
        res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      return res.end();
    }
    res.writeHead(404); res.end("{}");
  });
}).listen(port, "127.0.0.1");
