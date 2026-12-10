# Offline stand-in for muse's Meta provider (Responses-style SSE), M-4323.
# Main-agent requests: while the request carries fewer than STEPS tool outputs, answer with a bash `sleep N` call,
# so one run spans many model steps; then a text reply. Every main request logs which marker tokens (Q\w+) its
# user input carries, so a queued message can be placed in a step of the same run or in a new run.
import json, time, os, re
from http.server import BaseHTTPRequestHandler, HTTPServer
LOG = "/home/u/audit/mock.log"
N = [0]
def log(s):
    with open(LOG, "a") as f: f.write(time.strftime("%H:%M:%S ") + s + "\n")
def cfg(name, default):
    try: return open("/home/u/audit/" + name).read().strip() or default
    except Exception: return default
def texts(item):
    c = item.get("content")
    if isinstance(c, str): return [c]
    if isinstance(c, list): return [p.get("text", "") for p in c if isinstance(p, dict)]
    return []
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    def log_message(self, fmt, *a): pass
    def do_GET(self):
        if "models" in self.path:
            body = b'{"data":[{"id":"mock-model"}]}'
            self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("connection", "close"); self.end_headers(); self.wfile.write(body); return
        self.send_response(404); self.send_header("connection", "close"); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n) if n else b""
        try: req = json.loads(raw)
        except Exception: req = {}
        inner = [x.get("name") for t in req.get("tools", []) for x in (t.get("tools") or [])] if isinstance(req, dict) else []
        main = "bash" in inner
        items = req.get("input", []) if isinstance(req, dict) else []
        outputs = sum(1 for x in items if isinstance(x, dict) and x.get("type") == "function_call_output")
        users = [t for x in items if isinstance(x, dict) and x.get("role") == "user" for t in texts(x)]
        markers = sorted(set(m for t in users for m in re.findall(r"Q[A-Z][A-Za-z0-9]+", t)))
        tip = any("picking one optional feature tip" in t for t in users)
        N[0] += 1
        if main and not tip:
            log(f"MAIN#{N[0]} outputs={outputs} users={len(users)} markers={markers}")
            open(f"/home/u/audit/main-{N[0]:03d}.json", "w").write(json.dumps(req))
        self.send_response(200); self.send_header("content-type", "text/event-stream"); self.send_header("connection", "close"); self.end_headers()
        rid = f"resp_{N[0]}"
        seq = [0]
        def ev(t, d):
            d["type"] = t; d["sequence_number"] = seq[0]; seq[0] += 1
            self.wfile.write(f"event: {t}\ndata: {json.dumps(d)}\n\n".encode()); self.wfile.flush()
        ev("response.created", {"response": {"id": rid, "object": "response", "status": "in_progress", "model": "mock-model", "output": []}})
        steps = int(cfg("steps", "0")); sleep = cfg("sleep", "5")
        if main and not tip and outputs < steps:
            cid = f"call_{N[0]}"
            args = json.dumps({"command": f"sleep {sleep}"})
            item = {"type": "function_call", "id": f"fc_{N[0]}", "call_id": cid, "name": "bash", "namespace": "muse", "arguments": args, "status": "completed"}
            ev("response.output_item.added", {"output_index": 0, "item": {**item, "arguments": ""}})
            ev("response.function_call_arguments.delta", {"item_id": item["id"], "output_index": 0, "delta": args})
            ev("response.function_call_arguments.done", {"item_id": item["id"], "output_index": 0, "arguments": args})
            ev("response.output_item.done", {"output_index": 0, "item": item})
            out = [item]
        else:
            text = cfg("tipid", "tip-none") if tip else f"mock reply {N[0]} (markers {' '.join(markers) or '-'})"
            msg = {"type": "message", "id": f"msg_{N[0]}", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": text, "annotations": []}]}
            ev("response.output_item.added", {"output_index": 0, "item": {**msg, "content": [], "status": "in_progress"}})
            ev("response.content_part.added", {"item_id": msg["id"], "output_index": 0, "content_index": 0, "part": {"type": "output_text", "text": "", "annotations": []}})
            ev("response.output_text.delta", {"item_id": msg["id"], "output_index": 0, "content_index": 0, "delta": text})
            ev("response.output_text.done", {"item_id": msg["id"], "output_index": 0, "content_index": 0, "text": text})
            ev("response.content_part.done", {"item_id": msg["id"], "output_index": 0, "content_index": 0, "part": msg["content"][0]})
            ev("response.output_item.done", {"output_index": 0, "item": msg})
            out = [msg]
        ev("response.completed", {"response": {"id": rid, "object": "response", "status": "completed", "model": "mock-model", "output": out, "usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}}})
HTTPServer(("127.0.0.1", 18800), H).serve_forever()
