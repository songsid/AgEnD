import os,json,subprocess,time,shlex
from pathlib import Path
R=Path('/home/u');A=R/'audit';W=R/'work';O=R/'out';S='/tmp/muse-m4287.sock'
for p in [A,W,O]:p.mkdir(parents=True,exist_ok=True)
(A/'mockcatalog').write_text('{"data":[{"id":"mock-model"}]}')
(A/'mockmode').write_text('text')
mock=subprocess.Popen(['python3','/harness/mock.py'],stdout=(O/'mock.stderr').open('w'),stderr=subprocess.STDOUT)
H=None
META=['--provider','meta','--base-url','http://127.0.0.1:18800','--model','mock-model'];PROD=['--disable-approval','--trust-workspace']
rows=[]
launch_seq=0
def tm(*args,check=True):
 p=subprocess.run(['tmux','-S',S,'-f','/dev/null',*args],text=True,capture_output=True,timeout=5)
 if check and p.returncode:raise RuntimeError(p.stderr)
 return p.stdout

def pane():return tm('capture-pane','-p','-t','m')
def cap(name):
 s='\n'.join(x.rstrip() for x in pane().splitlines())+'\n'
 if not s.strip():raise RuntimeError('blank capture '+name)
 (O/(name+'.pane.txt')).write_text(s);rows.append(name)
 (O/'captures.json').write_text(json.dumps(rows));return s

def wait(pred,label,timeout=18):
 end=time.monotonic()+timeout
 while time.monotonic()<end:
  s=pane()
  if pred(s):return s
  time.sleep(.1)
 cap('FAILED-'+label);raise RuntimeError('timeout '+label)
def has(s):return wait(lambda x:s in x,s.replace('/','_')[:35])
def keys(*args):tm('send-keys','-t','m',*args)
def paste_only(s):
 tm('set-buffer','--',s);tm('paste-buffer','-p','-d','-t','m')
def paste(s):
 tm('set-buffer','--',s);tm('paste-buffer','-p','-d','-t','m');time.sleep(.12);keys('Enter')
def mode(s,args=None):
 (A/'mockmode').write_text(s)
 if args is not None:(A/'mockargs').write_text(json.dumps(args))
def start(label,args,key=True,width=120,height=36):
 global H,launch_seq
 launch_seq+=1
 tm('kill-session','-t','m',check=False)
 H=R/('h-'+label);H.mkdir(exist_ok=True)
 env={'HOME':str(H),'XDG_CONFIG_HOME':str(H/'.config'),'PATH':'/usr/bin:/bin','TERM':'xterm-256color','LANG':'C.UTF-8','MUSE_UPDATE_INTERVAL_SECONDS':'31536000'}
 if key:env['META_API_KEY']='offline-dummy-key'
 command=shlex.join(['env','-i',*[k+'='+v for k,v in env.items()],'/audit-muse',*args])
 gate='launch-'+str(launch_seq)
 command=shlex.join(['tmux','-S',S,'wait-for',gate])+'; exec '+command
 tm('new-session','-d','-s','m','-x',str(width),'-y',str(height),'-c',str(W),command)
 tm('set-option','-t','m','remain-on-exit','on')
 tm('wait-for','-S',gate)
def idle():return wait(lambda s: 'Muse Code' in s and '\n❯\n' in s and ('mock-model' in s or 'echo' in s) and 'Thinking (' not in s,'idle')
def sid():
 p=H/'.local/share/muse/sessions'
 fs=list(p.glob('*/*/*/*/session.jsonl'))
 if len(fs)!=1:raise RuntimeError('ambiguous session')
 return fs[0].parent.name
try:
 # Server is ready before a CLI can make its first local request.
 import socket
 end=time.monotonic()+5
 while True:
  try:
   with socket.create_connection(('127.0.0.1',18800),timeout=.2):break
  except OSError:
   if time.monotonic()>end:raise
   time.sleep(.05)

 if os.environ.get('AUDIT_PHASE')=='probe':
  mode('text');start('probe',META+PROD);idle();paste('say something');has('mock reply ok');wait(lambda s:'Thinking (' not in s,'probe-done');cap('probe-done')
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='qdeliver':
  # What AgEnD's delivery (paste + Enter) does to an open question, and what the new row does when chosen.
  (A/'mocktool').write_text('request_user_input')
  q={'id':'scope','header':'Scope','question':'Which scope should the audit cover?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}]}
  mode('tool',{'questions':[q]})
  start('qd',META+PROD);idle();paste('ask me');wait(lambda s:'Which scope should the audit cover?' in s and 'to move' in s,'qd');time.sleep(1)
  paste('hello from the fleet');time.sleep(2);cap('question-delivered')
  time.sleep(3);cap('question-delivered-later')
  start('qi',META+PROD);idle();paste('ask me');wait(lambda s:'Which scope should the audit cover?' in s and 'to move' in s,'qi');time.sleep(1)
  for i in range(3):keys('Down');time.sleep(.4)
  keys('Enter');time.sleep(1.5);cap('question-last-row-chosen')
  paste('use the detectors only');time.sleep(3);cap('question-last-row-typed')
  time.sleep(3);cap('question-last-row-after')
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='clarify':
  (A/'mocktool').write_text('request_user_input')
  q={'id':'scope','header':'Scope','question':'Which scope should the audit cover?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}]}
  mode('tool',{'questions':[q]})
  def ask(label):
   start(label,META+PROD);idle();paste('ask me');wait(lambda s:'Which scope should the audit cover?' in s and 'to move' in s,label);time.sleep(1)
  # a: cursor on the instruction row, paste without Enter
  ask('ca')
  for i in range(3):keys('Down');time.sleep(.4)
  cap('clarify-row-cursor');paste_only('words typed on the row');time.sleep(1.5);cap('clarify-row-typed-no-enter')
  # b: Enter opens Clarify; type; Esc
  ask('cb')
  for i in range(3):keys('Down');time.sleep(.4)
  keys('Enter');time.sleep(1);paste_only('first words');time.sleep(1.5);cap('clarify-typed')
  paste_only(' and a much longer instruction that keeps going past the width of the row so that it has to wrap somewhere in the dialog or be clipped');time.sleep(1.5);cap('clarify-typed-long')
  keys('Escape');time.sleep(1.5);cap('clarify-after-esc')
  keys('Escape');time.sleep(1.5);cap('clarify-after-esc2')
  # c: a two-question request: first answered, second shown; then the review page
  q2={'id':'tone','header':'Tone','question':'Which tone should the docs use?','options':[{'label':'Plain'},{'label':'Formal'}]}
  mode('tool',{'questions':[q,q2]})
  start('cc',META+PROD);idle();paste('ask me');wait(lambda s:'Which scope should the audit cover?' in s and 'to move' in s,'cc');time.sleep(1);cap('question-two-first')
  keys('Enter');time.sleep(1.5);cap('question-two-second')
  keys('Enter');time.sleep(1.5);cap('question-two-review')
  keys('Enter');time.sleep(2);cap('question-two-after')
  # d: Tab note on an option
  mode('tool',{'questions':[q]})
  ask('cd');keys('Tab');time.sleep(1);cap('question-note-open');paste_only('a note');time.sleep(1);cap('question-note-typed')
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='q80':
  (A/'mocktool').write_text('request_user_input')
  q={'id':'scope','header':'Scope','question':'Which scope should the audit cover? Pick the one that matches the change you plan to ship this week, since the other one needs a separate review.','options':[{'label':'Detectors only, with fixtures and the classification test that proves them'},{'label':'Detectors and docs'}]}
  mode('tool',{'questions':[q]})
  start('q80',META+PROD,True,80);idle();paste('ask me');wait(lambda s:'Which scope should' in s and 'to move' in s,'q80');time.sleep(1);cap('question-wrapped-80')
  for i in range(3):keys('Down');time.sleep(.4)
  cap('question-wrapped-80-last');paste_only('words typed on the row');time.sleep(1.5);cap('question-wrapped-80-typed')
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='preview':
  (A/'mocktool').write_text('request_user_input')
  q={'id':'look','header':'Look','question':'Which layout should the page use?','options':[{'label':'Two columns','preview':{'format':'markdown','content':'## Two columns\n\nLeft: list. Right: detail.'}},{'label':'One column','preview':{'format':'markdown','content':'## One column\n\nEverything stacked.'}}]}
  mode('tool',{'questions':[q]})
  start('pv',META+PROD);idle();paste('ask me');wait(lambda s:'Which layout should the page use?' in s and 'to move' in s,'pv');time.sleep(1);cap('question-preview')
  q2={'id':'parts','header':'Parts','question':'Which parts should change?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}],'selection':{'mode':'multiple','min_selections':1,'max_selections':2}}
  mode('tool',{'questions':[q2]})
  start('mt',META+PROD);idle();paste('ask me');wait(lambda s:'Which parts should change?' in s and 'to move' in s,'mt');time.sleep(1)
  keys('Enter');time.sleep(1);cap('question-multi-toggled')
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='accept':
  (A/'mocktool').write_text('request_user_input')
  q={'id':'scope','header':'Scope','question':'Which scope should the audit cover?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}]}
  mode('tool',{'questions':[q]})
  res={}
  for label,kind,arg in [('accept-option','option','2'),('accept-text','text','use the detectors only, from the chat'),('accept-none','option','3')]:
   start(label,META+PROD);idle();paste('ask me');wait(lambda s:'Which scope should the audit cover?' in s and 'to move' in s,label);time.sleep(1)
   p=subprocess.run(['/opt/node/bin/node','/w/repo/node_modules/tsx/dist/cli.mjs','/harness/accept.mjs',kind,arg],text=True,capture_output=True,timeout=120,env={'PATH':'/opt/node/bin:/usr/bin:/bin','HOME':'/home/u','TMPDIR':'/tmp'})
   res[label]={'rc':p.returncode,'out':p.stdout.strip()[-1500:],'err':p.stderr.strip()[-1500:]}
   time.sleep(3);cap(label)
  (O/'accept.json').write_text(json.dumps(res,indent=1))
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='r2':
  # #5017 review: a reply quoting a question next to the free composer; a question clipped by a short pane; footers
  # wrapped by narrow panes.
  QUOTE="Request user input Scope \u2014 running (1s)\n\nWhich scope should the audit cover?\n\n\u27e9 1. Detectors only\n  2. Detectors and docs\n  3. None of the above             Optionally, add details in notes (tab).\n  4. Tell Muse what to do instead  Type a direct instruction instead of answering.\n\nEnter to select \u00b7 \u2191/\u2193 to move \u00b7 Tab for an optional note \u00b7 Esc to interrupt"
  FENCE="Here is the dialog:\n\n```\n\u25c7 Request user input Scope \u2014 running (1s)\n\n  Which scope should the audit cover?\n\n  \u27e9 1. Detectors only\n    2. Detectors and docs\n    3. None of the above             Optionally, add details in notes (tab).\n\n  Enter to select \u00b7 \u2191/\u2193 to move \u00b7 Tab for an optional note \u00b7 Esc to interrupt\n```"
  for label,text in [('transcript-quote',QUOTE),('transcript-fence',FENCE)]:
   (A/'mocktext').write_text(text);mode('text')
   start(label,META+PROD);idle();paste('quote it');wait(lambda s:'Enter to select' in s and 'Thinking (' not in s and 'Working (' not in s,label,25);time.sleep(2);cap(label)
  (A/'mocktext').unlink()
  (A/'mocktool').write_text('request_user_input')
  long={'id':'scope','header':'Scope','question':'Which scope should the audit cover? '+'This sentence makes the question long enough to wrap over several rows of a short pane. '*4,'options':[{'label':'Detectors only'},{'label':'Detectors and docs'},{'label':'Docs only'}]}
  mode('tool',{'questions':[long]})
  for h in (16,12):
   start('short'+str(h),META+PROD,True,120,h);idle();paste('ask me');wait(lambda s:'to move' in s,'short'+str(h),25);time.sleep(1);cap('question-short-'+str(h))
  q={'id':'scope','header':'Scope','question':'Which scope should the audit cover?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}]}
  for w in (60,70):
   mode('tool',{'questions':[q]})
   start('narrow'+str(w),META+PROD,True,w);idle();paste('ask me');wait(lambda s:'Which scope' in s and 'to move' in s,'narrow'+str(w),25);time.sleep(1);cap('question-narrow-'+str(w))
  mode('tool',{'questions':[{**q,'selection':{'mode':'multiple','min_selections':1,'max_selections':2}}]})
  start('multi80',META+PROD,True,80);idle();paste('ask me');wait(lambda s:'Which scope' in s and 'Submit' in s,'multi80',25);time.sleep(1);cap('question-multi-80')
  raise SystemExit(0)

 if os.environ.get('AUDIT_PHASE')=='r3':
  # #5017 review round 2: em dashes in the headers, a running row wrapped by a narrow pane, wrapped review hints.
  (A/'mocktool').write_text('request_user_input')
  q1={'id':'scope','header':'Scope — one','question':'Which scope should the audit cover?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}]}
  q2={'id':'tone','header':'Tone — two','question':'Which tone should the docs use?','options':[{'label':'Plain'},{'label':'Formal'}]}
  mode('tool',{'questions':[q1]})
  start('dash',META+PROD);idle();paste('ask me');wait(lambda s:'Which scope' in s and 'to move' in s,'dash',25);time.sleep(1);cap('question-header-dash')
  for w in (50,80):
   mode('tool',{'questions':[q1,q2]})
   start('wrap'+str(w),META+PROD,True,w);idle();paste('ask me');wait(lambda s:'Which scope' in s and 'to move' in s,'wrap'+str(w),25);time.sleep(1);cap('question-two-header-wrap-'+str(w))
   keys('Enter');time.sleep(1.5);keys('Enter');time.sleep(1.5);cap('question-two-review-'+str(w))
  raise SystemExit(0)
 if os.environ.get('AUDIT_PHASE')=='full':
  start('echo',['--provider','echo',*PROD,'--echo-delay-ms','1600'],False);idle();cap('echo-idle')
  paste('hello echo');has('Thinking');cap('echo-busy');has('hello echo');wait(lambda s:'Thinking (' not in s and '◆' in s,'echo-done');cap('echo-done')
  paste('cancel me');has('Thinking');keys('Escape');wait(lambda s:'Thinking (' not in s,'cancel');cap('echo-after-escape');keys('C-u');paste('/quit');has('To continue this session');cap('echo-quit');session=sid()
  start('echo',['--provider','echo',*PROD,'resume',session],False);idle();cap('echo-resumed')

 if os.environ.get('AUDIT_PHASE') in ['full','new']:
  # M-4287: a structured question (request_user_input) under AgEnD's launch flags; 1.4.28 adds a "Tell Muse what to do
  # instead" row. Each Down shows the cursor on the next row; Escape is the dialog's own "Esc to interrupt".
  (A/'mocktool').write_text('request_user_input')
  q={'id':'scope','header':'Scope','question':'Which scope should the audit cover?','options':[{'label':'Detectors only'},{'label':'Detectors and docs'}]}
  mode('tool',{'questions':[q]})
  start('question',META+PROD);idle();paste('ask me');wait(lambda s:'Which scope should the audit cover?' in s and 'to move' in s,'question');time.sleep(1);cap('question-single')
  for i in range(1,5):keys('Down');time.sleep(.5);cap('question-single-down'+str(i))
  keys('Escape');time.sleep(1.5);cap('question-single-after-esc')
  mode('tool',{'questions':[{**q,'id':'parts','header':'Parts','question':'Which parts should change?','selection':{'mode':'multiple','min_selections':1,'max_selections':2}}]})
  start('question-multi',META+PROD);idle();paste('ask me');wait(lambda s:'Which parts should change?' in s and 'to move' in s,'question-multi');time.sleep(1);cap('question-multi')
  (A/'mocktool').unlink()
  # M-4287: "ask-me mode asks before commands that discard work or rewrite remote history" — under AgEnD's flags, does
  # a destructive command now stop at a prompt?
  for label,command in [('reset','git reset --hard HEAD'),('push','git push --force origin main')]:
   mode('tool',{'command':command});start('destructive-'+label,META+PROD);idle();paste('do it')
   wait(lambda s:'Would you like' in s or 'Allow' in s or 'mock reply ok' in s or 'denied' in s.lower(),'destructive-'+label,25);time.sleep(1);cap('prod-destructive-'+label)
  # M-4287: "Ctrl+Enter sends mid-turn" — a plain paste + Enter while a turn runs.
  start('echo-steer',['--provider','echo',*PROD,'--echo-delay-ms','6000'],False);idle()
  paste('first turn');has('Thinking');time.sleep(.5);paste('typed mid-turn');time.sleep(1);cap('echo-busy-enter')
  wait(lambda s:'Thinking (' not in s and 'typed mid-turn' in s,'steer-done',40);time.sleep(1);cap('echo-busy-enter-done')
 if os.environ.get('AUDIT_PHASE')=='new':raise SystemExit(0)
 if os.environ.get('AUDIT_PHASE') in ['full','after-echo']:
  # Fast error paths restore the alternate screen before a dead-pane capture.
  # Keep the exact process output separately, rather than fabricate a pane.
  missinghome=R/'h-missing';missinghome.mkdir(exist_ok=True)
  menv={'HOME':str(missinghome),'PATH':'/usr/bin:/bin','TERM':'xterm-256color','LANG':'C.UTF-8'}
  result=subprocess.run(['/audit-muse','--provider','echo',*PROD,'resume','01a00000-0000-7000-8000-000000000000'],cwd=W,env=menv,capture_output=True,timeout=8)
  (O/'resume-missing.stdout').write_bytes(result.stdout);(O/'resume-missing.stderr').write_bytes(result.stderr)
  (O/'resume-missing.exit').write_text(str(result.returncode))
  version=subprocess.run(['/audit-muse','--version'],env=menv,capture_output=True,timeout=8)
  (O/'version.txt').write_bytes(version.stdout+version.stderr)
  start('trust',META);has('Do you trust this workspace');cap('first-run-trust-dialog')
  start('logged-out',['--trust-workspace'],False);wait(lambda s:'Log in' in s or 'Set an API key' in s,'logged-out');cap('logged-out')
 if os.environ.get('AUDIT_PHASE') not in ['rates','untrusted']:
  mode('text');start('meta',META+PROD);idle();cap('meta-idle');paste('say something');has('mock reply ok');wait(lambda s:'Thinking (' not in s,'meta-done');cap('meta-done')
  mode('tool',{'command':'echo hi','sandbox_permissions':'require_escalated','justification':'audit'})
  start('escalated',META+PROD);idle();paste('do it');wait(lambda s:'denied' in s.lower() or 'not allowed' in s.lower(),'denied');cap('prod-escalation-denied')
  start('approval',META+['--trust-workspace']);idle();paste('do it');wait(lambda s:'Would you like' in s or 'Allow this' in s or 'Approve' in s,'approval');cap('approval-escalated');keys('Escape');wait(lambda s:'Would you like' not in s,'after-esc');cap('approval-escalated-after-esc')
 if os.environ.get('AUDIT_PHASE')!='rates':
  mode('tool',{'command':'ls -la'})
  start('untrusted',META+['--trust-workspace','--approval-mode','untrusted']);idle();paste('do it');wait(lambda s:'Would you like' in s or 'Allow this' in s or 'Approve' in s,'untrusted');cap('approval-untrusted-staged');wait(lambda s:'Would you like to run the following command?' in s,'untrusted-active');cap('approval-untrusted-active');keys('1');has('mock reply ok');cap('approval-untrusted-after-1')
 for width in [int(v) for v in os.environ.get('WIDTHS','120,80').split(',')]:
  mode('429');start('rate-'+str(width),META+PROD,width=width);idle();paste('do it');has('retrying');cap('rate-retrying-'+str(width))
  wait(lambda s:'model failed:' in s,'rate-exhausted',45);cap('rate-exhausted-'+str(width))
  mode('402');start('quota-'+str(width),META+PROD,width=width);idle();paste('do it');has('Usage limit reached');cap('quota-'+str(width))
 (O/'result.json').write_text(json.dumps({'complete':True,'captures':len(rows)}))
finally:
 tm('kill-server',check=False);mock.terminate();mock.wait(timeout=5)
