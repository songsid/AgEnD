// Scripted offline Messages API for the M-4269 walk: asks for each Bash command in CMDS in turn, logs every tool_result.
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
const log = process.env.MOCK_LOG, port = Number(process.env.MOCK_PORT), CMDS = JSON.parse(process.env.CMDS);
const w = o => appendFileSync(log, JSON.stringify(o) + "\n");
let n = 0;
createServer((req, res) => {
  let body = ""; req.on("data", c => body += c); req.on("end", () => {
    let j = {}; try { j = JSON.parse(body); } catch {}
    if (req.url.includes("count_tokens")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"input_tokens":10}'); }
    if (req.url.startsWith("/v1/responses")) { // Codex: the same steps through its shell tool
      const tools = (j.tools || []).map(t => t.name || t.type), shell = tools.find(t => t === "exec_command") || tools.find(t => t === "shell");
      const outs = (j.input || []).filter(i => i.type === "function_call_output" || i.type === "custom_tool_call_output"), last = outs.at(-1);
      if (last) w({ step: outs.length, command: CMDS[outs.length - 1], result: typeof last.output === "string" ? last.output : JSON.stringify(last.output) });
      const cmd = shell ? CMDS[outs.length] : undefined, id = `resp_${++n}`;
      const item = cmd === undefined ? { type: "message", role: "assistant", id: `m_${id}`, content: [{ type: "output_text", text: "DONE" }] }
        : { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: shell, arguments: JSON.stringify(shell === "exec_command" ? { cmd } : { command: ["bash", "-lc", cmd] }) };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [t, d] of [["response.created", { response: { id } }], ["response.output_item.done", { item }],
        ["response.completed", { response: { id, usage: { input_tokens: 5, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 6 } } }]])
        res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      return res.end();
    }
    if (!req.url.startsWith("/v1/messages")) { res.writeHead(404); return res.end("{}"); }
    const hasBash = (j.tools || []).some(t => t.name === "Bash");
    const results = (j.messages || []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === "tool_result");
    const last = results.at(-1);
    if (last) w({ step: results.length, command: CMDS[results.length - 1], isError: last.is_error || false,
      result: typeof last.content === "string" ? last.content : (last.content || []).map(b => b.text).join("") });
    const cmd = hasBash ? CMDS[results.length] : undefined;
    const id = `msg_${++n}`, ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    ev("message_start", { message: { id, type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    if (cmd === undefined) { ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "DONE" } }); }
    else { ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${n}`, name: "Bash", input: {} } });
      ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: cmd, description: "rig step" }) } }); }
    ev("content_block_stop", { index: 0 }); ev("message_delta", { delta: { stop_reason: cmd === undefined ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }); ev("message_stop", {});
    res.end();
  });
}).listen(port, "127.0.0.1");
