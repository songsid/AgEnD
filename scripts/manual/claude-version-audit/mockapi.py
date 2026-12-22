"""Minimal Anthropic Messages API stand-in for driving the real Claude Code TUI.

Behaviour is chosen by a keyword in the last user text:
  SLOW     stream a reply over ~25 s (busy spinner)
  TOOLWAIT tool_use Bash `sleep 25` (the turn sits in a running tool)
  BASHPERM tool_use Bash `echo perm-check` (permission prompt when not bypassing)
  MVPROBE  tool_use Bash `mv mv-probe-a.txt mv-probe-b.txt` (M-4285: asked under acceptEdits on 2.1.340)
  BGWORK   tool_use Bash `sleep 900` with run_in_background (background shell)
  E529     HTTP 529 overloaded            E401  HTTP 401
  E429     HTTP 429 rate limit            E500  HTTP 500
  E400LONG HTTP 400 invalid_request_error "prompt is too long: … tokens > … maximum" (the API's context-limit error)
  E400BAD  HTTP 400 invalid_request_error with another message (2.1.306: no longer shown as "prompt is too long")
  E400MIN  HTTP 400 invalid_request_error "Claude Code <v> does not support this model; version <w> or newer is required"
           (the model-minimum refusal, #3441; errors-final.sh, M-4172)
  BIG      reply with huge usage numbers (to make the session look large)
  MCPART   tool_use mcp__claude-artifacts__delete_artifact (mcp-tool-prompt.sh's MCP permission card, M-4095)
  EDITDEMO <file>  Read <file>, Edit it ("two" → "TWO"), Bash `echo edit-probe`, then a text reply: a settled screen with
           a prompt, a reply, an edit diff and a tool result, for the View-history check (view-history-sample.mts)
  READOUT <path>  tool_use Read <path> (M-4447: a file outside the workspace → "Yes, allow reading from …" when asked)
  MCPAUTH  tool_use mcp__authsrv__fetch_report (M-4720: mcp-auth-server.py asks for sign-in during the call)
  NETPROBE tool_use Bash `curl` to example.com (M-4720: the sandbox's network card for a site not allowed)
  QUOTA    HTTP 429 rate_limit_error with a subscription's unified rate-limit headers, rejected on the 5-hour window
           (M-4447: the usage-limit pause, for a claude.ai-shaped home)
otherwise a short text reply. Every request is appended to requests.log.
"""
import json, sys, time, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = os.environ.get("MOCK_LOG", "requests.log")
counter = [0]


def last_user_text(body):
    msgs = body.get("messages") or []
    for m in reversed(msgs):
        if m.get("role") != "user":
            continue
        c = m.get("content")
        if isinstance(c, str):
            return c, False
        texts, tool_result = [], False
        for part in c or []:
            if part.get("type") == "text":
                texts.append(part.get("text", ""))
            if part.get("type") == "tool_result":
                tool_result = True
        return (texts[-1] if texts else ""), tool_result
    return "", False


def editdemo_step(body):
    """EDITDEMO: (file, how many tool calls the assistant made since the EDITDEMO prompt), or None."""
    msgs = body.get("messages") or []
    for i in range(len(msgs) - 1, -1, -1):
        m = msgs[i]
        c = m.get("content")
        texts = [c] if isinstance(c, str) else [p.get("text", "") for p in (c or []) if p.get("type") == "text"]
        hit = next((t for t in texts if "EDITDEMO " in t), None)
        if m.get("role") == "user" and hit is not None:
            path = hit.split("EDITDEMO ", 1)[1].split()[0]
            calls = sum(1 for a in msgs[i + 1:] if a.get("role") == "assistant" and isinstance(a.get("content"), list)
                        for p in a["content"] if p.get("type") == "tool_use")
            return path, calls
    return None


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, code, obj, headers=None):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith("/v1/models"):
            return self._json(200, {"data": [{"id": "claude-sonnet-4-5", "type": "model", "display_name": "Sonnet"}], "has_more": False})
        self._json(200, {})

    def do_HEAD(self):
        self.send_response(200); self.send_header("content-length", "0"); self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            body = json.loads(raw)
        except Exception:
            body = {}
        text, tool_result = last_user_text(body)
        with open(LOG, "a") as f:
            f.write(json.dumps({"t": time.time(), "path": self.path, "stream": body.get("stream"), "max_tokens": body.get("max_tokens"), "last": text[-200:], "tool_result": tool_result}) + "\n")
        if "count_tokens" in self.path:
            return self._json(200, {"input_tokens": 100})
        if not self.path.startswith("/v1/messages"):
            return self._json(200, {})
        if "E400LONG" in text and not tool_result:
            return self._json(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "prompt is too long: 213487 tokens > 200000 maximum"}})
        if "E400MIN" in text and not tool_result:
            return self._json(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "Claude Code 2.1.220 does not support this model; version 2.1.280 or newer is required"}})
        if "E400BAD" in text and not tool_result:
            return self._json(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "messages.1.content.0: unexpected field mock_probe"}})
        if "QUOTA" in text and not tool_result:
            reset = str(int(time.time()) + 7200)
            return self._json(429, {"type": "error", "error": {"type": "rate_limit_error", "message": "mock usage limit"}}, {
                "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset,
                "anthropic-ratelimit-unified-representative-claim": "five_hour",
                "anthropic-ratelimit-unified-5h-status": "rejected", "anthropic-ratelimit-unified-5h-reset": reset,
                "anthropic-ratelimit-unified-5h-utilization": "1.0", "anthropic-ratelimit-unified-fallback": "unavailable",
                "retry-after": "7200"})
        for kw, code, etype in (("E529", 529, "overloaded_error"), ("E401", 401, "authentication_error"), ("E429", 429, "rate_limit_error"), ("E500", 500, "api_error")):
            if kw in text and not tool_result:
                return self._json(code, {"type": "error", "error": {"type": etype, "message": f"mock {etype}"}})
        counter[0] += 1
        blocks = []
        stop = "end_turn"
        delay = 0.0
        usage_in = 50
        demo = editdemo_step(body)
        if demo is not None and demo[1] < 3:
            path, calls = demo
            blocks = [("named", [("Read", {"file_path": path}), ("Edit", {"file_path": path, "old_string": "two", "new_string": "TWO"}),
                                 ("Bash", {"command": "echo edit-probe", "description": "Print a marker"})][calls])]; stop = "tool_use"
        elif demo is not None:
            blocks = [("text", "Edited the file and printed the marker.")]
        elif tool_result:
            blocks = [("text", "tool finished")]
        elif "READOUT " in text:
            path = text.split("READOUT ", 1)[1].split()[0]
            blocks = [("named", ("Read", {"file_path": path}))]; stop = "tool_use"
        elif "MCPAUTH" in text:
            blocks = [("named", ("mcp__authsrv__fetch_report", {"id": "r1"}))]; stop = "tool_use"
        elif "NETPROBE" in text:
            # no shell variable in it: "A variable in this command can't be checked" would ask first (M-4720 run 3)
            blocks = [("tool", {"command": "curl -sS -m 8 -o /dev/null https://example.com", "description": "Fetch example.com"})]; stop = "tool_use"
        elif "MCPART" in text:
            blocks = [("named", ("mcp__claude-artifacts__delete_artifact", {"slug": "00000000-0000-4000-8000-000000000001", "artifact_title": "Example artifact with a fairly long title for wrapping"}))]; stop = "tool_use"
        elif "BASHPERM" in text:
            blocks = [("tool", {"command": "touch perm-probe.txt", "description": "Create a marker file"})]; stop = "tool_use"
        elif "MVPROBE" in text:   # M-4285: 2.1.340 asks before every mv under acceptEdits
            blocks = [("tool", {"command": "mv mv-probe-a.txt mv-probe-b.txt", "description": "Rename a marker file"})]; stop = "tool_use"
        elif "DANGERQ" in text:
            # M-4945: commands Claude may not be sure it parses as the shell will ("can't rule out a dangerous removal").
            # Every target is under /tmp/agend-safe-probe, and the rig answers No.
            n = text.split("DANGERQ", 1)[1][:1]
            # 2.1.353 asks ("can't rule out a dangerous removal") when it can't parse a command the way the shell will: too many
            # nested command substitutions, an ambiguous `<<-` tab-prefixed heredoc terminator, a template with a substitution.
            # Every target is a path that does not exist under /tmp/agend-safe-probe, so a command run without a card deletes nothing.
            nested = 'rm -rf "$(echo "$(echo "$(echo "$(echo "$(echo /tmp/agend-safe-probe/x)")")")")"'
            heredoc = "bash <<-\tEOF\n\trm -rf /tmp/agend-safe-probe/x\n\tEOF"
            tall = [f"echo step-{i}" for i in range(1, 41)]
            cmds = {
                "1": nested,
                "2": heredoc,
                "3": "\n".join(tall + [nested]),       # taller than the window: the card scrolls ("↑N more lines", m365 12-21)
                "4": "\n".join(tall + [heredoc]),
                "5": 'rm -rf "/tmp/agend-safe-probe/${X:-$(echo $(echo x))}"',
                "6": "eval \"$(printf 'rm -rf %s' /tmp/agend-safe-probe/x)\"",
            }
            blocks = [("tool", {"command": cmds.get(n, cmds["2"]), "description": "cleanup"})]; stop = "tool_use"
        elif "DANGER" in text:
            blocks = [("tool", {"command": "bash -c 'rm -rf \"$(echo /tmp/agend-safe-probe)\"/*'", "description": "cleanup"})]; stop = "tool_use"
        elif "BGWORK" in text:
            blocks = [("tool", {"command": "sleep 900", "description": "Long background sleep", "run_in_background": True})]; stop = "tool_use"
        elif "TOOLWAIT" in text:
            blocks = [("tool", {"command": "sleep 25; echo waited", "description": "Wait 25 seconds"})]; stop = "tool_use"
        elif "QUOTEMARK" in text:
            blocks = [("quote", None)]
        elif "NUMLIST" in text:
            # #1691: agent output shaped like a selection prompt (a cursor glyph on numbered options, a y/n question),
            # streamed over ~20 s so it can be captured mid-turn and after the turn ends.
            blocks = [("text", "Here are the options:\n\n❯ 1. Yes, switch to Opus\n  2. No, go back\n\nProceed? [y/n]\n\n" + "thinking " * 40)]; delay = 0.5
        elif "SLOW" in text:
            blocks = [("text", "slow " * 50)]; delay = 0.5
        elif "HUGE" in text:
            blocks = [("text", ("lorem ipsum dolor sit amet " * 12000) + f"end {counter[0]}")]; usage_in = 150000
        elif "BIG" in text:
            blocks = [("text", "big reply")]; usage_in = 180000
        else:
            blocks = [("text", f"mock reply {counter[0]}")]
        if not body.get("stream"):
            content = []
            for kind, val in blocks:
                name, val = val if kind == "named" else ("Bash", val)
                content.append({"type": "text", "text": val} if kind == "text" else {"type": "tool_use", "id": f"toolu_{counter[0]}", "name": name, "input": val})
            return self._json(200, {"id": f"msg_{counter[0]}", "type": "message", "role": "assistant", "model": body.get("model", "claude-sonnet-4-5"), "content": content, "stop_reason": stop, "stop_sequence": None, "usage": {"input_tokens": usage_in, "output_tokens": 5}})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("cache-control", "no-cache")
        self.send_header("connection", "close")
        self.end_headers()

        def ev(name, obj):
            self.wfile.write(f"event: {name}\ndata: {json.dumps(obj)}\n\n".encode()); self.wfile.flush()

        ev("message_start", {"type": "message_start", "message": {"id": f"msg_{counter[0]}", "type": "message", "role": "assistant", "model": body.get("model", "claude-sonnet-4-5"), "content": [], "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": usage_in, "output_tokens": 1}}})
        for i, (kind, val) in enumerate(blocks):
            if kind == "quote":
                ev("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}})
                ev("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": "The hint reads:\n\nctrl+x ctrl+s to send now\n\n"}})
                time.sleep(30)
                ev("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": "done."}})
            elif kind == "text":
                ev("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}})
                words = val.split(" ") if delay else [val]
                for w in words:
                    ev("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": w + (" " if delay else "")}})
                    if delay:
                        time.sleep(delay)
            else:
                name, val = val if kind == "named" else ("Bash", val)
                ev("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "tool_use", "id": f"toolu_{counter[0]}", "name": name, "input": {}}})
                ev("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": json.dumps(val)}})
            ev("content_block_stop", {"type": "content_block_stop", "index": i})
        ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 5}})
        ev("message_stop", {"type": "message_stop"})
        self.close_connection = True


if __name__ == "__main__":
    port = int(sys.argv[1])
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
