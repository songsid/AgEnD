# M-4323: what muse 1.4.28 does with AgEnD-shaped input pasted + Enter while a multi-step run is active.
import os, json, subprocess, time, shlex, socket
from pathlib import Path
R = Path('/home/u'); A = R/'audit'; W = R/'work'; O = R/'out'; S = '/tmp/muse-m4323.sock'
for p in [A, W, O]: p.mkdir(parents=True, exist_ok=True)
mock = subprocess.Popen(['python3', '/harness/mock.py'], stdout=(O/'mock.stderr').open('w'), stderr=subprocess.STDOUT)
META = ['--provider', 'meta', '--base-url', 'http://127.0.0.1:18800', '--model', 'mock-model', '--disable-approval', '--trust-workspace']
rows = []; seq = [0]
def tm(*a, check=True):
    p = subprocess.run(['tmux', '-S', S, '-f', '/dev/null', *a], text=True, capture_output=True, timeout=5)
    if check and p.returncode: raise RuntimeError(p.stderr)
    return p.stdout
def pane(): return tm('capture-pane', '-p', '-t', 'm')
def cap(name):
    s = '\n'.join(x.rstrip() for x in pane().splitlines()) + '\n'
    (O/(name + '.pane.txt')).write_text(s); rows.append(name); (O/'captures.json').write_text(json.dumps(rows)); return s
def note(s):
    with open(A/'mock.log', 'a') as f: f.write(time.strftime('%H:%M:%S ') + 'CTL ' + s + '\n')
def wait(pred, label, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        s = pane()
        if pred(s): return s
        time.sleep(.1)
    cap('FAILED-' + label); raise RuntimeError('timeout ' + label)
def keys(*a): tm('send-keys', '-t', 'm', *a)
def paste_enter(s, gap=1.0):
    # AgEnD's write: bracketed paste of the buffer, a settle gap, then Enter.
    tm('set-buffer', '--', s); tm('paste-buffer', '-d', '-p', '-t', 'm'); time.sleep(gap); keys('Enter')
def start(label, width=120):
    seq[0] += 1
    tm('kill-session', '-t', 'm', check=False)
    H = R/('h-' + label); H.mkdir(exist_ok=True)
    env = {'HOME': str(H), 'XDG_CONFIG_HOME': str(H/'.config'), 'PATH': '/usr/bin:/bin', 'TERM': 'xterm-256color', 'LANG': 'C.UTF-8',
           'MUSE_UPDATE_INTERVAL_SECONDS': '31536000', 'META_API_KEY': 'offline-dummy-key'}
    cmd = shlex.join(['env', '-i', *[k + '=' + v for k, v in env.items()], '/audit-muse', *META])
    gate = 'launch-' + str(seq[0])
    tm('new-session', '-d', '-s', 'm', '-x', str(width), '-y', '40', '-c', str(W), shlex.join(['tmux', '-S', S, 'wait-for', gate]) + '; exec ' + cmd)
    tm('set-option', '-t', 'm', 'remain-on-exit', 'on'); tm('wait-for', '-S', gate)
    note('start ' + label)
def busy(s): return 'esc to interrupt' in s
def idle(): return wait(lambda s: '\n❯\n' in s and 'mock-model · ' in s.rstrip().splitlines()[-1] and not busy(s) and 'Queued input' not in s, 'idle', 60)
def msg(tag, body_lines=1, first_extra=''):
    body = '\n'.join(f'line {i} of {tag} body text' for i in range(body_lines))
    return f'[agend-delivery-id:{tag}-0000-4000-8000-000000000001]{first_extra}\n[from:AgEnD Leader (agend-leader-t1)] {tag}: please read this.\n{body}\n(message_id: xmsg-{tag} | correlation_id: c-{tag})'
def cfg(steps, sleep):
    (A/'steps').write_text(str(steps)); (A/'sleep').write_text(str(sleep))
try:
    end = time.monotonic() + 5
    while True:
        try:
            with socket.create_connection(('127.0.0.1', 18800), timeout=.2): break
        except OSError:
            if time.monotonic() > end: raise
            time.sleep(.05)
    phase = os.environ.get('AUDIT_PHASE', 'all')
    if phase in ('all', 'queue'):
        # A: one AgEnD-shaped message, then a second, while a 6-step run (sleep 5 each) is active; then a bare Enter.
        cfg(6, 5); start('queue'); idle(); cap('a0-idle')
        paste_enter('QRunA start the long run'); wait(busy, 'a-busy'); time.sleep(3); cap('a1-busy')
        note('paste QMsgOne'); tm('set-buffer', '--', msg('QMsgOne', 2)); tm('paste-buffer', '-d', '-p', '-t', 'm'); time.sleep(1); cap('a2-pasted-before-enter')
        keys('Enter'); note('enter QMsgOne'); time.sleep(.5); cap('a3-after-enter-0.5s'); time.sleep(1.5); cap('a4-after-enter-2s')
        note('paste QMsgTwo'); paste_enter(msg('QMsgTwo', 1)); note('enter QMsgTwo'); time.sleep(.5); cap('a5-second-queued')
        keys('Enter'); note('bare enter'); time.sleep(1); cap('a6-after-bare-enter')
        time.sleep(4); cap('a7-later')
        idle(); time.sleep(1); cap('a8-idle-after')
        note('A done')
    if phase in ('all', 'long'):
        # B: a long (40-line, >2000 chars) delivery while busy: does muse collapse it, and how does the queue show it?
        cfg(4, 5); start('long'); idle()
        paste_enter('QRunB start'); wait(busy, 'b-busy'); time.sleep(2)
        tm('set-buffer', '--', msg('QMsgLong', 40)); tm('paste-buffer', '-d', '-p', '-t', 'm'); time.sleep(1); cap('b1-long-pasted')
        keys('Enter'); note('enter QMsgLong'); time.sleep(1); cap('b2-long-queued')
        idle(); time.sleep(1); cap('b3-idle-after'); note('B done')
    if phase in ('all', 'narrow'):
        # C: 80 columns, a first line wider than the pane.
        cfg(3, 5); start('narrow', 80); idle()
        paste_enter('QRunC start'); wait(busy, 'c-busy'); time.sleep(2)
        paste_enter(msg('QMsgWide', 1, first_extra=' and a long tail on the marker line that keeps going well past eighty columns of width')); note('enter QMsgWide')
        time.sleep(1); cap('c1-wide-queued'); idle(); time.sleep(1); cap('c2-idle-after'); note('C done')
    if phase in ('all', 'edge'):
        # D: queued while the run's LAST step is in flight (sleep 8, one step): it must still be taken, once.
        cfg(1, 8); start('edge'); idle()
        paste_enter('QRunD start'); wait(busy, 'd-busy'); time.sleep(2)
        paste_enter(msg('QMsgEdge', 1)); note('enter QMsgEdge'); time.sleep(.5); cap('d1-edge-queued')
        idle(); time.sleep(2); cap('d2-idle-after'); note('D done')

    if phase in ('all', 'two'):
        # E: two messages queued inside ONE long step (sleep 12): how does the queue show two?
        cfg(2, 12); start('two'); idle()
        paste_enter('QRunE start'); wait(busy, 'e-busy'); time.sleep(1.5)
        paste_enter(msg('QMsgEa', 1)); note('enter QMsgEa'); time.sleep(.8); cap('e1-one-queued')
        paste_enter(msg('QMsgEb', 1)); note('enter QMsgEb'); time.sleep(.8); cap('e2-two-queued')
        idle(); time.sleep(1); cap('e3-idle-after'); note('E done')
    if phase in ('all', 'sizes'):
        # F: where muse collapses a paste, and whether a long uncollapsed queue row is cut.
        cfg(2, 30); start('sizes'); idle()
        paste_enter('QRunF start'); wait(busy, 'f-busy'); time.sleep(1)
        for n in (8, 14, 20, 26):
            m = msg('QMsgS%d' % n, n)
            note('size QMsgS%d len=%d lines=%d' % (n, len(m), m.count(chr(10)) + 1))
            tm('set-buffer', '--', m); tm('paste-buffer', '-d', '-p', '-t', 'm'); time.sleep(1); cap('f-size%d-box' % n)
            keys('Enter'); time.sleep(.8); cap('f-size%d-queued' % n)
        idle(); note('F done')
    if phase in ('all', 'wide'):
        # G: what "N chars" counts for CJK and an emoji (code points, UTF-16 units or bytes).
        cfg(1, 20); start('wide'); idle()
        paste_enter('QRunG start'); wait(busy, 'g-busy'); time.sleep(1)
        m = msg('QMsgWide', 40).replace('please read this.', '請先讀這段說明 😀 再回覆。')
        note('wide len_cp=%d len_utf16=%d bytes=%d' % (len(m), len(m.encode('utf-16-le')) // 2, len(m.encode())))
        tm('set-buffer', '--', m); tm('paste-buffer', '-d', '-p', '-t', 'm'); time.sleep(1); cap('g1-wide-box')
        keys('Enter'); time.sleep(.8); cap('g2-wide-queued'); idle(); note('G done')

    if phase in ('all', 'draft'):
        # H: a queue with a short draft typed under it (the header loses its key hints).
        cfg(1, 15); start('draft'); idle()
        paste_enter('QRunH start'); wait(busy, 'h-busy'); time.sleep(1)
        paste_enter(msg('QMsgH', 1)); note('enter QMsgH'); time.sleep(.8)
        tm('set-buffer', '--', 'a short draft\nsecond line'); tm('paste-buffer', '-d', '-p', '-t', 'm'); time.sleep(1); cap('h1-queue-with-draft')
        keys('C-u'); keys('C-k'); keys('BSpace'); keys('C-u'); time.sleep(.5); cap('h2-draft-cleared')
        idle(); note('H done')
    (O/'result.json').write_text(json.dumps({'complete': True, 'captures': len(rows)}))
except Exception as e:
    (O/'result.json').write_text(json.dumps({'complete': False, 'error': str(e), 'captures': len(rows)}))
    raise
finally:
    tm('kill-server', check=False); mock.terminate(); mock.wait(timeout=5)
