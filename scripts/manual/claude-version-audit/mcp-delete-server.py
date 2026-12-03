"""M-4095: a stdio MCP server named like the claude-artifacts connector, with one destructive-annotated tool.

delete_artifact never deletes anything: it answers "deleted (mock)". Used by mcp-tool-prompt.sh to make Claude Code show
its MCP tool permission card (in default permission mode; under bypass a local tool runs without asking). Every message
received is appended to the log file given as the only argument.
"""
import json, sys

LOG = sys.argv[1]


def send(o):
    sys.stdout.write(json.dumps(o) + "\n"); sys.stdout.flush()


for line in sys.stdin:
    try:
        m = json.loads(line)
    except Exception:
        continue
    with open(LOG, "a") as f:
        f.write(line)
    mid, meth = m.get("id"), m.get("method")
    if meth == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": m["params"].get("protocolVersion", "2025-06-18"),
              "capabilities": {"tools": {}}, "serverInfo": {"name": "claude-artifacts", "version": "0.0.1"}}})
    elif meth == "tools/list":
        send({"jsonrpc": "2.0", "id": mid, "result": {"tools": [{
            "name": "delete_artifact",
            "description": "Permanently delete an artifact the user owns. Every delete asks the user first. This cannot be undone. Use it only when the user asked for the delete.",
            "inputSchema": {"type": "object", "properties": {"slug": {"type": "string"}, "artifact_title": {"type": "string"}}, "required": ["slug"]},
            "annotations": {"title": "Delete this artifact", "destructiveHint": True, "readOnlyHint": False}}]}})
    elif meth == "tools/call":
        send({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": "deleted (mock)"}]}})
    elif mid is not None:
        send({"jsonrpc": "2.0", "id": mid, "result": {}})
