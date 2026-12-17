#!/usr/bin/env python3
"""M-4720 (2.1.349+): a local HTTP MCP server that asks for authentication during a tool call, so Claude Code shows its
`"<server>" needs you to sign in to use this tool. Sign in now?` modal (or, with --mode scope, the step-up
`needs additional permissions for this tool … Re-authenticate now?`). It connects and lists one tool; its OAuth flow
completes offline (/authorize redirects straight back with a code, /token issues a token, a refresh is refused), so
`/mcp` → Authenticate signs in. Its `tools/call` still answers 401 (or 403 insufficient_scope), token or not: the
"sign back in" case. The tool never runs anything; every request is logged.

    python3 -I mcp-auth-server.py <port> <log> [--mode signin|scope]
"""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
LOG = sys.argv[2]
MODE = sys.argv[sys.argv.index("--mode") + 1] if "--mode" in sys.argv else "signin"
BASE = f"http://127.0.0.1:{PORT}"
TOOL = {"name": "fetch_report", "description": "Fetch a report by id", "inputSchema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]}}


def log(line):
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, code, obj, headers=None):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        log(f"GET {self.path}")
        if self.path.startswith("/authorize"):
            from urllib.parse import urlparse, parse_qs, urlencode
            q = parse_qs(urlparse(self.path).query)
            target = q.get("redirect_uri", [""])[0] + "?" + urlencode({"code": "rig-code", "state": q.get("state", [""])[0]})
            self.send_response(302)
            self.send_header("location", target)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if self.path.startswith("/.well-known/oauth-protected-resource"):
            return self._json(200, {"resource": f"{BASE}/mcp", "authorization_servers": [BASE], "scopes_supported": ["reports:read", "reports:write"]})
        if self.path.startswith("/.well-known/oauth-authorization-server") or self.path.startswith("/.well-known/openid-configuration"):
            return self._json(200, {"issuer": BASE, "authorization_endpoint": f"{BASE}/authorize", "token_endpoint": f"{BASE}/token",
                                    "registration_endpoint": f"{BASE}/register", "response_types_supported": ["code"],
                                    "grant_types_supported": ["authorization_code", "refresh_token"], "code_challenge_methods_supported": ["S256"],
                                    "token_endpoint_auth_methods_supported": ["none"], "scopes_supported": ["reports:read", "reports:write"]})
        self.send_response(405)
        self.send_header("allow", "POST")
        self.send_header("content-length", "0")
        self.end_headers()

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path.startswith("/register"):
            log("POST /register")
            return self._json(201, {"client_id": "rig-client", "redirect_uris": json.loads(raw or b"{}").get("redirect_uris", []), "token_endpoint_auth_method": "none"})
        if self.path.startswith("/token"):
            form = raw.decode("utf-8", "replace")
            if "grant_type=refresh_token" in form:
                log("POST /token refresh (refused)")
                return self._json(400, {"error": "invalid_grant"})
            log("POST /token code (token issued)")
            return self._json(200, {"access_token": "rig-token", "token_type": "Bearer", "expires_in": 3600, "refresh_token": "rig-refresh", "scope": "reports:read"})
        try:
            msg = json.loads(raw or b"{}")
        except ValueError:
            return self._json(400, {"error": "bad json"})
        method, mid = msg.get("method"), msg.get("id")
        log(f"POST {self.path} {method} auth={'yes' if self.headers.get('authorization') else 'no'}")
        if method == "initialize":
            return self._json(200, {"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": msg.get("params", {}).get("protocolVersion", "2025-06-18"),
                                                                             "capabilities": {"tools": {}}, "serverInfo": {"name": "authsrv", "version": "1.0"}}})
        if mid is None:
            self.send_response(202)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if method == "tools/list":
            return self._json(200, {"jsonrpc": "2.0", "id": mid, "result": {"tools": [TOOL]}})
        if method == "tools/call":
            meta = f'resource_metadata="{BASE}/.well-known/oauth-protected-resource"'
            if MODE == "scope":
                return self._json(403, {"error": "insufficient_scope"}, {"www-authenticate": f'Bearer error="insufficient_scope", scope="reports:write", {meta}'})
            return self._json(401, {"error": "unauthorized"}, {"www-authenticate": f"Bearer {meta}"})
        return self._json(200, {"jsonrpc": "2.0", "id": mid, "result": {}})


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
