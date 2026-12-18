# M-4782 (agy 1.6.0 audit): the controller m4782-rig.sh runs inside bubblewrap (all namespaces, no network, scratch HOME).
#   A  the fake catalog/OAuth host (as switch-rig.py): start, /model known, /effort, /model unknown; then a launch with a
#      --model the catalog does not list (1.6.0 carries "Failed to resolve model selection … Press Enter to retry or Esc to
#      close"); with DAEMON_PROOF=1, AgEnD's real startup scan on that pane (m4782-scan.mts) and the known-model switch route.
#   B  the gateway mode (AGY_LLM_GATEWAY_URL, OpenAI wire) against a loopback stub: a reply, a busy turn, a tool approval,
#      quota-shaped errors and a 429.
# Every capture goes to /rig/out/<version>/. Nothing outside the rig is read or written.
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import json, ssl, threading, subprocess, time, os, re, shutil

root = Path('/rig'); V = os.environ['RIG_VERSION']; out = root / 'out' / V; out.mkdir(parents=True, exist_ok=True)
home = Path('/home/rig'); base = home / '.gemini/antigravity-cli'
version = subprocess.run(['/rig/bin/agy', '--version'], capture_output=True, text=True, timeout=10)
(out / 'version.txt').write_text(version.stdout + version.stderr)
found = re.search(r'\b(\d+\.\d+\.\d+)\b', version.stdout + version.stderr)
if not found or found.group(1) != V: raise RuntimeError('Binary version does not match capture label')

def fake_home(signed_in: bool):
    if base.exists(): shutil.rmtree(base)
    (base / 'cache').mkdir(parents=True)
    (base / 'settings.json').write_text(json.dumps({'telemetryEnabled': False}))
    (base / 'cache/onboarding.json').write_text(json.dumps({'consumerOnboardingComplete': True, 'enterpriseOnboardingComplete': True, 'onboardingComplete': True}))
    if signed_in:
        token = {'access_token': 'rig-fake-token', 'refresh_token': 'rig-fake-refresh', 'token_type': 'Bearer', 'expiry': '2099-01-01T00:00:00Z', 'auth_method': 'consumer', 'email': 'rig@example.invalid'}
        (base / 'antigravity-oauth-token').write_text(json.dumps({**token, 'token': token}))

models = {k: {'displayName': label, 'model': i + 1} for i, (k, label) in enumerate([('gemini-3.8-flash-low', 'Gemini 3.8 Flash (Low)'), ('gemini-3.8-flash-medium', 'Gemini 3.8 Flash (Medium)'), ('gemini-3.8-flash-high', 'Gemini 3.8 Flash (High)'), ('claude-sonnet-5-5-low', 'Claude Sonnet 5.5 (Low)'), ('claude-sonnet-5-5-high', 'Claude Sonnet 5.5 (High)')])}

class Cloud(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self): self.answer()
    def do_POST(self): self.rfile.read(int(self.headers.get('Content-Length', 0))); self.answer()
    def answer(self):
        with (out / 'paths.jsonl').open('a') as f: f.write(json.dumps({'path': self.path}) + '\n')
        if 'fetchAvailableModels' in self.path and (root / 'catalog-down').exists():
            self.send_response(503); self.send_header('Content-Length', '0'); self.end_headers(); return
        if 'fetchAvailableModels' in self.path: r = {'models': models, 'defaultAgentModelId': 'gemini-3.8-flash-medium', 'agentModelSorts': [{'groups': [{'modelIds': list(models)}]}]}
        elif 'userinfo' in self.path: r = {'email': 'rig@example.invalid', 'verified_email': True, 'name': 'Rig'}
        elif 'loadCodeAssist' in self.path: r = {'cloudaicompanionProject': 'rig-project', 'currentTier': {'id': 'standard-tier', 'name': 'Rig'}}
        else: r = {}
        raw = json.dumps(r).encode(); self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)

def text_of(msg):
    c = msg.get('content')
    if isinstance(c, str): return c
    if isinstance(c, list): return ' '.join(p.get('text', '') for p in c if isinstance(p, dict))
    return ''

class Gateway(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def do_GET(self):
        with (out / 'gateway.jsonl').open('a') as f: f.write(json.dumps({'get': self.path}) + '\n')
        raw = json.dumps({'object': 'list', 'data': [{'id': 'rig-model', 'object': 'model'}]}).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        msgs = body.get('messages', []); last = msgs[-1] if msgs else {}
        # agy appends its own <USER_SETTINGS_CHANGE> notice as a user message: the prompt is the newest user message that is not one.
        person = next((m for m in reversed(msgs) if m.get('role') == 'user' and 'USER_SETTINGS_CHANGE' not in text_of(m)), {})
        said = text_of(person) if last.get('role') == 'user' else ''; tools = [t.get('function', t) for t in body.get('tools', [])]
        with (out / 'gateway.jsonl').open('a') as f: f.write(json.dumps({'path': self.path, 'role': last.get('role'), 'said': said[-120:], 'tools': [t.get('name') for t in tools][:40]}) + '\n')
        if re.search(r'\b(QUOTA|THIRD|RATE)\b', said):
            word = re.search(r'\b(QUOTA|THIRD|RATE)\b', said).group(1)
            msg = {'QUOTA': 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 12h3m4s.', 'THIRD': 'third-party quota reached', 'RATE': 'rate limit exceeded on rig-model.'}[word]
            raw = json.dumps({'error': {'code': 429, 'message': msg, 'status': 'RESOURCE_EXHAUSTED' if word != 'RATE' else 'UNAVAILABLE'}}).encode()
            self.send_response(429); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw); return
        # The stream has no length: close the connection at its end, or the client waits for more (run 1 hung "Generating...").
        self.close_connection = True
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.send_header('Cache-Control', 'no-cache'); self.send_header('Connection', 'close'); self.end_headers()
        def chunk(delta, finish=None):
            data = json.dumps({'id': 'rig', 'object': 'chat.completion.chunk', 'created': int(time.time()), 'model': 'rig-model', 'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]})
            self.wfile.write(f'data: {data}\n\n'.encode()); self.wfile.flush()
        if 'TOOL' in said and tools:
            pick = next((t for t in tools if re.search(r'run|shell|command|exec|bash', t.get('name', ''), re.I)), tools[0])
            props = (pick.get('parameters') or {}).get('properties') or {}
            args = {k: ('echo AUDIT-M4782' if (v or {}).get('type', 'string') == 'string' else False) for k, v in props.items() if k in ((pick.get('parameters') or {}).get('required') or [])}
            with (out / 'gateway.jsonl').open('a') as f: f.write(json.dumps({'tool_call': pick.get('name'), 'args': args}) + '\n')
            chunk({'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'call_rig1', 'type': 'function', 'function': {'name': pick.get('name'), 'arguments': json.dumps(args)}}]})
            chunk({}, 'tool_calls')
        else:
            words = ('working on it ' * 6).split() if 'SLOW' in said else ['ok', 'from', 'the', 'rig']
            chunk({'role': 'assistant', 'content': ''})
            for w in words:
                chunk({'content': w + ' '}); time.sleep(1.5 if 'SLOW' in said else 0.05)
            chunk({}, 'stop')
        self.wfile.write(b'data: [DONE]\n\n'); self.wfile.flush()

cloud = ThreadingHTTPServer(('127.0.0.1', 443), Cloud); ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain('/rig/cert/cert.pem', '/rig/cert/key.pem')
cloud.socket = ctx.wrap_socket(cloud.socket, server_side=True); threading.Thread(target=cloud.serve_forever, daemon=True).start()
gw = ThreadingHTTPServer(('127.0.0.1', 18782), Gateway); threading.Thread(target=gw.serve_forever, daemon=True).start()

SOCK = 'agy4782'
def tm(*a): return subprocess.run(['/usr/bin/tmux', '-L', SOCK, *a], capture_output=True, text=True, timeout=5)
def cap(name, s='rig'):
    p = tm('capture-pane', '-p', '-t', s).stdout; (out / f'{name}.txt').write_text('\n'.join(l.rstrip() for l in p.split('\n'))); return p
def paste(text, s='rig'): tm('set-buffer', '-b', 'rig', text); tm('paste-buffer', '-p', '-d', '-b', 'rig', '-t', s)
def start(cmd, env='', s='rig'):
    tm('kill-session', '-t', s); tm('new-session', '-d', '-s', s, '-x', '140', '-y', '42', '-c', '/work', f'{env} /rig/bin/agy {cmd}'); tm('set-option', '-t', s, 'remain-on-exit', 'on')
def until_ready(name, s='rig', n=40):
    p = ''
    for i in range(n):
        time.sleep(.5); p = cap(name, s)
        if 'trust the contents' in p.lower(): tm('send-keys', '-t', s, 'Enter')
        if '> Auto mode:' in p or '? for shortcuts' in p: break
    return p

try:
    # ── A: the catalog host ────────────────────────────────────────────────
    fake_home(True)
    start('--model gemini-3.8-flash-medium'); p = until_ready('A1-ready'); print(p[-1500:], flush=True)
    for i, cmd in enumerate(['/model claude-sonnet-5-5-high', '/effort low', '/model definitely-unknown']):
        paste(cmd); tm('send-keys', '-t', 'rig', 'Enter'); time.sleep(2.5); cap(f'A2-switch-{i}')
    if os.environ.get('DAEMON_PROOF') == '1':
        ah = root / 'agend'; (ah / 'cli-env').mkdir(parents=True, exist_ok=True); (root / 'inst').mkdir(exist_ok=True)
        (ah / 'cli-env/antigravity.json').write_text(json.dumps({'probedAt': int(time.time() * 1000), 'models': [{'id': k, 'label': v['displayName']} for k, v in models.items()]}))
        env = {**os.environ, 'AGEND_HOME': str(ah), 'AGEND_TMUX_BIN': '/usr/bin/tmux', 'SOCK': SOCK, 'SESSION': 'rig', 'INST': '/rig/inst', 'WORKDIR': '/work'}
        proof = subprocess.run(['/rig/bin/node', '/repo/node_modules/tsx/dist/cli.mjs', '/repo/scripts/manual/agy-version-audit/daemon-switch.mts', json.dumps({'model': 'gemini-3.8-flash-high', 'effort': None})], env=env, capture_output=True, text=True, timeout=180)
        (out / 'A2-daemon-switch.log').write_text(proof.stdout + proof.stderr)
    # A3: a launch with a model the catalog does not list.
    start('--model definitely-unknown-model')
    for i in range(16): time.sleep(.5); cap(f'A3-unknown-launch-{i:02d}')
    if os.environ.get('DAEMON_PROOF') == '1':
        scan = subprocess.run(['/rig/bin/node', '/repo/node_modules/tsx/dist/cli.mjs', '/repo/scripts/manual/agy-version-audit/m4782-scan.mts'], env={**env, 'SESSION': 'rig'}, capture_output=True, text=True, timeout=120)
        (out / 'A3-daemon-scan.log').write_text(scan.stdout + scan.stderr)
    cap('A3-after-scan'); tm('send-keys', '-t', 'rig', 'Escape'); time.sleep(2); cap('A3-after-escape')
    # A4: the catalog request fails while a --model launch resolves it (1.6.0: "Failed to resolve model selection %q.
    # Current override: %s (not in catalog)" / "Press Enter to retry or Esc to close."): a known id and an unknown one.
    (root / 'catalog-down').write_text('1')
    for tag, model in [('known', 'claude-sonnet-5-5-high'), ('unknown', 'definitely-unknown-model')]:
        start(f'--model {model}')
        for i in range(12): time.sleep(.5); cap(f'A4-catalog-down-{tag}-{i:02d}')
        if os.environ.get('DAEMON_PROOF') == '1':
            scan = subprocess.run(['/rig/bin/node', '/repo/node_modules/tsx/dist/cli.mjs', '/repo/scripts/manual/agy-version-audit/m4782-scan.mts'], env={**env, 'SESSION': 'rig'}, capture_output=True, text=True, timeout=120)
            (out / f'A4-catalog-down-{tag}-scan.log').write_text(scan.stdout + scan.stderr)
        cap(f'A4-catalog-down-{tag}-after-scan'); tm('send-keys', '-t', 'rig', 'Escape'); time.sleep(2); cap(f'A4-catalog-down-{tag}-after-escape')
    (root / 'catalog-down').unlink()
    # ── B: the gateway mode ────────────────────────────────────────────────
    fake_home(False)
    genv = 'AGY_LLM_GATEWAY_URL=http://127.0.0.1:18782 AGY_LLM_GATEWAY_MODELS=rig-model AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai'
    start('', genv); p = until_ready('B0-ready'); print(p[-1500:], flush=True)
    paste('hello from the audit'); tm('send-keys', '-t', 'rig', 'Enter'); time.sleep(4); cap('B1-reply')
    paste('SLOW turn please'); tm('send-keys', '-t', 'rig', 'Enter'); time.sleep(3); cap('B2-busy'); time.sleep(10); cap('B2-done')
    paste('TOOL please run it'); tm('send-keys', '-t', 'rig', 'Enter'); time.sleep(5); cap('B3-tool'); time.sleep(3); cap('B3-tool-later')
    tm('send-keys', '-t', 'rig', 'Escape'); time.sleep(2); cap('B3-tool-escaped')
    for word in ['QUOTA', 'THIRD', 'RATE']:
        start('', genv, s=word.lower()); until_ready(f'B4-{word}-ready', s=word.lower())
        paste(f'{word} now', s=word.lower()); tm('send-keys', '-t', word.lower(), 'Enter'); time.sleep(5); cap(f'B4-{word}', s=word.lower()); time.sleep(12); cap(f'B4-{word}-later', s=word.lower())
finally:
    tm('kill-server'); cloud.shutdown(); gw.shutdown()
