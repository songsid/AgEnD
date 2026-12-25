# M-5538: the controller m5538-rig.sh runs inside bubblewrap (all namespaces, no network, scratch HOME). The real agy, in its
# gateway mode against a loopback stub that asks for real background commands and subagents, so agy lists them under its
# input box; then one message through AgEnD's delivery code from before the change, and one through this branch's.
# Every capture goes to /rig/out/<version>/. Nothing outside the rig is read or written.
from pathlib import Path
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import json, threading, subprocess, time, os, re

root = Path('/rig'); V = os.environ['RIG_VERSION']; out = root / 'out' / V; out.mkdir(parents=True, exist_ok=True)
base = Path('/home/rig/.gemini/antigravity-cli'); SOCK = 'agy5538'; lock = threading.Lock(); T0 = time.time()
version = subprocess.run(['/rig/bin/agy', '--version'], capture_output=True, text=True, timeout=10).stdout
if V not in version: raise RuntimeError('Binary version does not match capture label')
def log(o):
    with lock, (out / 'gateway.jsonl').open('a') as f: f.write(json.dumps({'t': round(time.time() - T0, 1), **o}) + '\n')
def text_of(m):
    c = m.get('content')
    return c if isinstance(c, str) else ' '.join(p.get('text', '') for p in c if isinstance(p, dict)) if isinstance(c, list) else ''

def args_for(params, given):
    """The tool's own schema decides the shape; `given` holds the values it may ask for."""
    props = (params or {}).get('properties') or {}; need = (params or {}).get('required') or []; got = {}
    for k, v in props.items():
        t = (v or {}).get('type', 'string'); t = t[0] if isinstance(t, list) else t; t = str(t).lower()
        if k in given: got[k] = [args_for(v.get('items'), g) for g in given[k]] if t == 'array' else int(given[k]) if t in ('integer', 'number') else str(given[k])
        elif k in need: got[k] = (v.get('enum') or [{'string': 'rig', 'boolean': False, 'integer': 1, 'number': 1, 'array': [], 'object': {}}.get(t, 'rig')])[0] if v.get('enum') else {'string': 'rig', 'boolean': False, 'integer': 1, 'number': 1, 'array': [], 'object': {}}.get(t, 'rig')
    return got
SUBS = [('Reader', 'check: the docs'), ('Reader', 'check: the examples'), ('Reader', 'check: the tests')]
def wanted(said):
    calls = []
    for n in range(2 if 'MANY' in said else 1): calls.append(('run_command', {'CommandLine': f'sleep 90{n} && echo rig-{n}', 'Cwd': '/work', 'WaitMsBeforeAsync': 500, 'toolSummary': 'Waiting'}))
    if 'SUBS' in said:
        subs = [{'TypeName': 'research', 'Role': b, 'Prompt': f'SUBWAIT {i} {b}'} for i, (a, b) in enumerate(SUBS[:3 if 'MANY' in said else 1])]
        calls.append(('invoke_subagent', {'Subagents': subs, **subs[0]}))
    return calls

class Gateway(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def do_GET(self):
        raw = json.dumps({'object': 'list', 'data': [{'id': 'rig-model', 'object': 'model'}]}).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}'); msgs = body.get('messages', []); last = msgs[-1] if msgs else {}
        tools = {f.get('name'): f for f in (t.get('function', t) for t in body.get('tools', []))}
        person = next((m for m in reversed(msgs) if m.get('role') == 'user' and 'USER_SETTINGS_CHANGE' not in text_of(m)), {}); said = text_of(person)
        if not (out / 'tools.json').exists(): (out / 'tools.json').write_text(json.dumps({k: (v.get('parameters') or {}) for k, v in tools.items()}, indent=1))
        sub = 'SUBWAIT' in ' '.join(text_of(m) for m in msgs if m.get('role') == 'user') and 'PANEL' not in said
        log({'role': last.get('role'), 'said': said[-200:], 'sub': sub, 'last': text_of(last)[-200:]})
        self.close_connection = True
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.send_header('Connection', 'close'); self.end_headers()
        def chunk(delta, finish=None):
            self.wfile.write(('data: ' + json.dumps({'id': 'rig', 'object': 'chat.completion.chunk', 'created': int(time.time()), 'model': 'rig-model', 'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]}) + '\n\n').encode()); self.wfile.flush()
        try:
            if sub:
                chunk({'role': 'assistant', 'content': ''})
                for i in range(200): chunk({'content': 'reading '}); time.sleep(1.5)
                chunk({}, 'stop')
            elif 'PANEL' in said and last.get('role') != 'tool' and last is person:
                calls = [(n, args_for(tools[n].get('parameters'), g)) for n, g in wanted(said) if n in tools]; log({'calls': calls, 'missing': [n for n, _ in wanted(said) if n not in tools]})
                chunk({'role': 'assistant', 'tool_calls': [{'index': i, 'id': f'call_{int(time.time())}_{i}', 'type': 'function', 'function': {'name': n, 'arguments': json.dumps(a)}} for i, (n, a) in enumerate(calls)]}); chunk({}, 'tool_calls')
            else:
                chunk({'role': 'assistant', 'content': 'ok from the rig'}); chunk({}, 'stop')
            self.wfile.write(b'data: [DONE]\n\n'); self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError): pass
gw = ThreadingHTTPServer(('127.0.0.1', 18782), Gateway); gw.daemon_threads = True; threading.Thread(target=gw.serve_forever, daemon=True).start()

def tm(*a): return subprocess.run(['/usr/bin/tmux', '-L', SOCK, *a], capture_output=True, text=True, timeout=5)
def cap(name, s):
    p = tm('capture-pane', '-p', '-t', s).stdout; (out / f'{name}.pane.txt').write_text('\n'.join(l.rstrip() for l in p.split('\n'))); return p
def say(text, s): tm('set-buffer', '-b', 'rig', text); tm('paste-buffer', '-p', '-d', '-b', 'rig', '-t', s); time.sleep(.4); tm('send-keys', '-t', s, 'Enter')
def wait(name, s, ok, n=60):
    p = ''
    for _ in range(n):
        time.sleep(.5); p = cap(name, s)
        if 'trust the contents' in p.lower(): tm('send-keys', '-t', s, 'Enter')
        if ok(p): return p
    return p
ah = root / 'agend'; ah.mkdir(exist_ok=True); results = []
def deliver(tag, s, src):
    inst = root / 'inst' / tag; inst.mkdir(parents=True, exist_ok=True); text = f'[from:rig] DELIVER-{tag}'
    env = {**os.environ, 'AGEND_HOME': str(ah), 'AGEND_TMUX_BIN': '/usr/bin/tmux', 'SOCK': SOCK, 'SESSION': s, 'INST': str(inst), 'WORKDIR': '/work', 'SRC': f'{src}/src', 'TEXT': text}
    r = subprocess.run(['/rig/bin/node', '/repo/node_modules/tsx/dist/cli.mjs', '/repo/scripts/manual/agy-version-audit/m5538-deliver.mts'], env=env, capture_output=True, text=True, timeout=90)
    (out / f'{tag}.log').write_text(r.stdout + r.stderr); cap(f'{tag}-after', s); time.sleep(2)
    seen = text in (out / 'gateway.jsonl').read_text() if (out / 'gateway.jsonl').exists() else False
    line = next((l for l in r.stdout.split('\n') if l.startswith('{')), None); results.append({'tag': tag, 'model got it': seen, **(json.loads(line) if line else {'error': (r.stderr or r.stdout)[-400:]})})

(base / 'cache').mkdir(parents=True, exist_ok=True)
(base / 'settings.json').write_text(json.dumps({'telemetryEnabled': False}))
(base / 'cache/onboarding.json').write_text(json.dumps({'consumerOnboardingComplete': True, 'enterpriseOnboardingComplete': True, 'onboardingComplete': True}))
ENV = 'AGY_LLM_GATEWAY_URL=http://127.0.0.1:18782 AGY_LLM_GATEWAY_MODELS=rig-model AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai'
CASES = [('command', 'PANEL please', lambda p: 'running' in p and 'ok from the rig' in p), ('subs', 'PANEL SUBS please', lambda p: ' · ' in p and 'ok from the rig' in p), ('many', 'PANEL SUBS MANY please', lambda p: 'more\n' in p and 'ok from the rig' in p)]
def case(tag, prompt, ok):
    tm('new-session', '-d', '-s', tag, '-x', '120', '-y', '36', '-c', '/work', f'{ENV} /rig/bin/agy --dangerously-skip-permissions')
    wait(f'{tag}-0-ready', tag, lambda p: '? for shortcuts' in p or '> Auto mode:' in p or '\n>\n' in p)
    say(prompt, tag); wait(f'{tag}-1-panel', tag, ok); time.sleep(3); cap(f'{tag}-2-panel', tag)
    deliver(f'{tag}-old', tag, '/old'); deliver(f'{tag}-new', tag, '/repo'); cap(f'{tag}-3-end', tag)
try:
    ts = [threading.Thread(target=case, args=c) for c in CASES]; [t.start() for t in ts]; [t.join(230) for t in ts]
finally:
    (out / 'results.json').write_text(json.dumps(results, indent=1)); print(json.dumps(results, indent=1), flush=True); tm('kill-server'); gw.shutdown()
