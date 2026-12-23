# Test PC commands (S-447), version 7: one ssh call per step, Windows PowerShell

Only one folder is made: `%USERPROFILE%\agend3-test`. `<approved commit>` is the commit Fable approved.

- **How a step is sent:** as `powershell -NoProfile -NonInteractive -EncodedCommand <text>`; every step's whole command line is under 8191 characters (cmd.exe's limit). No script file is given to PowerShell, and no policy is changed or bypassed. Nothing is compressed or built from pieces.
- **Step 8 is a small Node program, `short-run.mjs`,** copied to `agend3-test\tmp` and run with the folder's own Node. The command that starts it first compares its SHA-256 with the value of the reviewed file.
- **If a step fails in the middle:** nothing is repaired by hand on the PC. The output goes to the leader, who decides. The default is the clean-up call.
- **The output of every step is kept** by whoever runs the steps, one file per step.
- **Never printed over ssh:** `before.txt`, and `short-start.out`, `short-start.err`, `short-stop.out`, `short-stop.err` (AgEnD's start can print a sign-in code). If step 8 fails, only its own lines go to the leader.
- **A certificate error is a stop.** Node does not use Windows' own certificate store, so `npm ci`, Electron's download or the fetch of Claude Code can fail on a company network where `curl.exe` works. No check is ever switched off: no `strict-ssl=false`, no `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- **The clean-up never goes as a file in the folder:** its own PowerShell would then name the folder in its command line, and the clean-up would refuse because of itself.
- **The port is 19480** (the leader's decision). 19480 and 19481 are both checked, because AgEnD opens the next port for previews.

## Step 0. Look. Writes nothing, prints only yes or no
```powershell
$ErrorActionPreference = 'Stop'
$Port = 19480
$P = $env:USERPROFILE; $F = Join-Path $P 'agend3-test'
function YesNo($v) { if ($v) { 'yes' } else { 'no' } }
function Answers($port) { try { $null = Invoke-WebRequest "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 3; $true } catch { $null -ne $_.Exception.Response } }
"the folder's path has only plain characters: $(YesNo ($F -cmatch '^[A-Za-z]:(\\[A-Za-z0-9 ._-]+)+$'))"
$od = foreach ($n in 'OneDrive', 'OneDriveCommercial', 'OneDriveConsumer') { [Environment]::GetEnvironmentVariable($n, 'Process'); [Environment]::GetEnvironmentVariable($n, 'User') }
$od = @($od | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') } | Sort-Object -Unique)
$in = $false; foreach ($o in $od) { if (($F + '\').StartsWith($o + '\', [StringComparison]::OrdinalIgnoreCase)) { $in = $true } }
"the folder would be inside a OneDrive folder: $(YesNo $in)   (OneDrive folders known here: $($od.Count))"
"the profile folder is a link: $(YesNo ((Get-Item -Force $P).Attributes -band [IO.FileAttributes]::ReparsePoint))"
"the test folder is there already: $(YesNo (Test-Path $F))"
"Chrome is installed: $(YesNo ((Test-Path "$env:ProgramFiles\Google\Chrome\Application\chrome.exe") -or (Test-Path "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe")))"
# AgEnD opens the next port too, for previews: both are asked, as a listening socket and over HTTP.
foreach ($q in $Port, ($Port + 1)) { "port $q has a listener: $(YesNo (Get-NetTCPConnection -LocalPort $q -State Listen -ErrorAction SilentlyContinue))"; "something answers on port $q over HTTP: $(YesNo (Answers $q))" }
# The folder's scripts add to the account's own variables. One for Claude Code (a key or a token) could make it say
# "Signed in." with the person's own key. Only names are listed, at all three levels; no value is touched, no name printed.
$cv = @(foreach ($level in 'Process', 'User', 'Machine') { [Environment]::GetEnvironmentVariables($level).Keys }) -match '^(ANTHROPIC|CLAUDE)'
"a variable for Claude Code is set for this account: $(YesNo $cv.Count)"
"this session has administrator rights: $(YesNo ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
```
Stop and tell the leader on: plain characters no, inside OneDrive yes, profile is a link yes, folder there already yes, a listener or an answer on either port, a variable for Claude Code yes. Chrome no: tell the leader, go on. Administrator rights: reported only.

## The first lines of every later step ("the preamble")
```powershell
$ErrorActionPreference = 'Stop'
$SHA = '<approved commit>'
$Port = 19480
$R = Join-Path $env:USERPROFILE 'agend3-test'
# The four places that are watched. The real temp folder is read here, before TEMP is changed below.
$Places = [ordered]@{ profile = $env:USERPROFILE; appdata = $env:APPDATA; localappdata = $env:LOCALAPPDATA; temp = [IO.Path]::GetTempPath().TrimEnd('\') }
function Names { foreach ($k in $Places.Keys) { Get-ChildItem -Force -Name $Places[$k] | ForEach-Object { "$k`t$_" } } }
# Runs one program. What it writes to its error output does not end the step; its exit code does. The code is set
# to 1 first: a program that is not found sets none, and must not pass for a success.
function Run($what, [scriptblock]$do) { $ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1; & $do; $code = $LASTEXITCODE; $ErrorActionPreference = 'Stop'; if ($code) { throw "$what failed with exit code $code" } }
function YesNo($v) { if ($v) { 'yes' } else { 'no' } }
function Answers($port) { try { $null = Invoke-WebRequest "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 3; $true } catch { $null -ne $_.Exception.Response } }
$env:TEMP = "$R\tmp"; $env:TMP = "$R\tmp"
$env:npm_config_cache = "$R\npm-cache"; $env:npm_config_userconfig = "$R\npmrc"; $env:npm_config_update_notifier = 'false'
$env:electron_config_cache = "$R\electron-cache"
$env:GIT_CONFIG_NOSYSTEM = '1'; $env:GIT_CONFIG_GLOBAL = "$R\gitconfig"; $env:GIT_TERMINAL_PROMPT = '0'
$env:PATH = "$R\node;$R\git\cmd;$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
```

## Step 1. The folder, the lists of names before, and Node 22.24.0
```powershell
New-Item -ItemType Directory $R, "$R\dl", "$R\tmp" | Out-Null          # fails if the folder exists
if ((Get-Item -Force $R).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'the test folder is a link' }
Names | Set-Content -Encoding UTF8 "$R\before.txt"                      # stays on the PC, is never printed
foreach ($k in 'profile', 'appdata', 'localappdata') { if (-not (@(Get-Content -Encoding UTF8 "$R\before.txt") -like "$k`t*")) { throw "before.txt has no names for $k" } }
New-Item -ItemType File "$R\gitconfig", "$R\npmrc" | Out-Null
Run 'the download of Node' { curl.exe -fsSL -o "$R\dl\node.zip" https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip }
if ((Get-FileHash "$R\dl\node.zip" -Algorithm SHA256).Hash -ne '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366') { Remove-Item "$R\dl\node.zip"; throw 'Node: the hash does not match' }
Run 'unpacking Node' { tar.exe -xf "$R\dl\node.zip" -C "$R\dl" }
Move-Item "$R\dl\node-v22.24.0-win-x64" "$R\node"
Run 'node' { node --version }
```

## Step 2. Git, portable (MinGit 2.56.1.2)
```powershell
Run 'the download of MinGit' { curl.exe -fsSL -o "$R\dl\mingit.zip" https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip }
if ((Get-FileHash "$R\dl\mingit.zip" -Algorithm SHA256).Hash -ne 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28') { Remove-Item "$R\dl\mingit.zip"; throw 'MinGit: the hash does not match' }
New-Item -ItemType Directory "$R\git" | Out-Null
Run 'unpacking MinGit' { tar.exe -xf "$R\dl\mingit.zip" -C "$R\git" }
Run 'git' { git --version }
```

## Step 3. The source at the approved commit
```powershell
Run 'git init' { git init -q "$R\src" }
Run 'git config' { git -C "$R\src" config core.autocrlf false }
Run 'git fetch' { git -C "$R\src" -c http.sslBackend=schannel -c credential.helper= fetch -q --depth 1 https://github.com/songsid/AgEnD.git $SHA }
Run 'git checkout' { git -C "$R\src" checkout -q --detach FETCH_HEAD }
$head = Run 'git rev-parse' { git -C "$R\src" rev-parse HEAD }
if ($head -ne $SHA) { throw 'not the approved commit' }
$changes = Run 'git status' { git -C "$R\src" status --porcelain }
if ($changes) { throw 'the checkout has changes' }
"the source is at the approved commit: yes"
```

## Step 4. AgEnD's packages
```powershell
Set-Location "$R\src"; Run 'npm ci for AgEnD' { npm.cmd ci --ignore-scripts }
```

## Step 5. The app's packages
```powershell
Set-Location "$R\src\apps\desktop"; Run 'npm ci for the app' { npm.cmd ci --ignore-scripts }
```

## Step 6. Electron's program
```powershell
Set-Location "$R\src\apps\desktop"; Run 'fetching Electron' { node node_modules\electron\install.js }
```

## Step 7. The folder the user opens (the script builds both and fetches Claude Code by hash)
The agents' browsers are switched on in the folder's settings (the leader's word, after the reviewer approved them for the session at this commit). Each browser still starts Off; the user turns one on or not.
```powershell
Set-Location "$R\src"
$ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 1
$out = node apps\desktop\scripts\make-test-folder.mjs "$R\test" --port $Port --agent-browser on
$code = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
if ($code) { $out | Select-Object -Last 15; throw "the folder script failed with exit code $code" }
$made = $out | Select-Object -Last 1 | ConvertFrom-Json
if ($made.commit -ne $SHA -or (Get-Content "$R\test\commit.txt").Trim() -ne $SHA) { throw 'the folder does not name the approved commit' }
if ($made.port -ne $Port) { throw 'the folder has another port' }
if ($made.agentBrowser -ne 'on') { throw 'the folder does not have the agents'' browsers switched on' }
"commit: the approved one; built here: $($made.builtHere); port: $($made.port); agent browsers: $($made.agentBrowser); Claude Code: $($made.claude), program found: $($made.claudeProgramFound)"
```

## Step 8. The short run, without a window, in one call
`short-run.mjs` is copied to `agend3-test\tmp` first (scp, its own connection, after step 7 has ended). It starts AgEnD from the folder, asks its health, stops it with `fleet stop`, waits 30 s for its end, and checks that the lock is gone and both ports are silent; then Claude Code's status script must end with exit code 1 and say "Not signed in.". It ends only the process it started itself. A lock that names another process is reported and fails the step; the clean-up's `$EndOurProcesses` is there for that case.
```powershell
$T = "$R\test"; $prog = "$R\tmp\short-run.mjs"
if ((Get-FileHash $prog -Algorithm SHA256).Hash -ne '8c3d4ff7c8cfc7d37cb3509773cf7f5b4c5a7809757e84d06150c6732c5266eb') { throw 'short-run.mjs is not the file that was reviewed; nothing was started' }
# The folder's own environment, as its scripts set it. Proven before anything is started: without it, AgEnD would
# use its default home in the real profile and its default port.
Get-Content "$T\env.cmd" | ForEach-Object { if ($_ -match '^set "([^=]+)=(.*)"$') { Set-Item "env:$($Matches[1])" $Matches[2] } }
if ($env:AGEND_HOME -ne "$T\data\agend-home" -or $env:CLAUDE_CONFIG_DIR -ne "$T\data\claude") { throw 'the folder''s environment was not applied; nothing was started' }
$ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 99; & "$T\node\node.exe" $prog $T "$R\src" $Port; $code = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
if ($code) { throw "the short run failed with exit code $code" }
```
The files `short-start.out`, `short-start.err`, `short-stop.out` and `short-stop.err` are never printed.

## Step 9. Look again: only names that are new are printed
For the real temp folder: the count, and a name only if it could be ours.
```powershell
if (-not (Test-Path "$R\before.txt")) { throw 'before.txt is missing: nothing was compared' }
$before = @(Get-Content -Encoding UTF8 "$R\before.txt")
foreach ($k in 'profile', 'appdata', 'localappdata') { if (-not ($before -like "$k`t*")) { throw "before.txt has no names for ${k}: nothing was compared" } }
$new = @(Names | Where-Object { $before -notcontains $_ })
$t = @($new -like "temp`t*"); "new names in the real temp folder: $($t.Count); those that could be ours:"; @($t -match 'agend|claude|electron|npm|node|git|playwright')
$shown = @($new -notlike "temp`t*"); "new names in the other three places: $($shown.Count)"; $shown
```

## The clean-up, one call (today after the rehearsal; tomorrow after the user's session, on the leader's word)
Sent as an encoded command, so it needs no file in the folder it deletes. Its comments are here, not in the text, to keep it under the limit:
- `$AllowWithoutList`: true only when the leader says so for this one call: delete although before.txt is missing or broken
- `$EndOurProcesses`: true only when the leader says so for this one call: end programs whose own file lies in the folder
- The list of names before. Missing or broken: nothing is compared or printed, and nothing is deleted without the word.
- Nothing may still run from the folder. "Own": the program's file lies in the folder. "Naming": only its command line names the folder.
- What is deleted: the count, and the top three levels (not the insides of node_modules, .git and src: the source is the approved commit, so `src` is listed by its name only). Neither can stop the delete if it fails.
- `rd` runs with the error preference lowered, like every program: when a file is in use it writes to its error output, and that must not end the call before the names are compared.
- The names are compared before the stop for "the folder is still there": `rd` has deleted `before.txt` by then, and a later call could not compare any more.
```powershell
$ErrorActionPreference = 'Stop'
$AllowWithoutList = $false
$EndOurProcesses = $false
$R = Join-Path $env:USERPROFILE 'agend3-test'
if ($R -cnotmatch '^[A-Za-z]:(\\[A-Za-z0-9 ._-]+)+$') { throw 'the path is not plain; nothing was deleted' }
if (-not (Test-Path $R)) { 'the folder is not there'; return }
$Places = [ordered]@{ profile = $env:USERPROFILE; appdata = $env:APPDATA; localappdata = $env:LOCALAPPDATA; temp = [IO.Path]::GetTempPath().TrimEnd('\') }
function Names { foreach ($k in $Places.Keys) { Get-ChildItem -Force -Name $Places[$k] | ForEach-Object { "$k`t$_" } } }
function Ours($path) { $path -and $path.StartsWith("$R\", [StringComparison]::OrdinalIgnoreCase) }
function Inside { @(Get-CimInstance Win32_Process | Where-Object { Ours $_.ExecutablePath }) }
Set-Location $env:USERPROFILE
$before = $null
if (Test-Path "$R\before.txt") { $b = @(Get-Content -Encoding UTF8 "$R\before.txt"); if (-not ('profile', 'appdata', 'localappdata' | Where-Object { -not ($b -like "$_`t*") })) { $before = $b } }
if ($null -eq $before -and -not $AllowWithoutList) { throw 'before.txt is missing or broken: nothing was deleted' }
$naming = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf("$R\", [StringComparison]::OrdinalIgnoreCase) -ge 0 -and -not (Ours $_.ExecutablePath) })
$own = @(Inside)
if ($own.Count -and $EndOurProcesses) { $own | ForEach-Object { "ended: $($_.Name) ($($_.ProcessId))"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep 5; $own = @(Inside) }
$own | ForEach-Object { "still running from the folder: $($_.Name) ($($_.ProcessId))" }
$naming | ForEach-Object { "names the folder, left alone: $($_.Name) ($($_.ProcessId))" }
if ($own.Count -or $naming.Count) { throw 'something still runs from the folder or names it; nothing was deleted' }
try { "files: $(@([IO.Directory]::EnumerateFiles("\\?\$R", '*', [IO.SearchOption]::AllDirectories)).Count)" } catch { 'files: not counted' }
function Tree($dir, $depth) { Get-ChildItem -Force $dir | ForEach-Object { $_.FullName.Substring($R.Length + 1); if ($depth -gt 1 -and $_.PSIsContainer -and $_.Name -notin 'node_modules', '.git', 'src') { Tree $_.FullName ($depth - 1) } } }
try { Tree $R 3 } catch { 'list not finished' }
$ErrorActionPreference = 'Continue'; cmd /c rd /s /q "\\?\$R"; $ErrorActionPreference = 'Stop'
$left = Test-Path $R; "the folder is gone: $(if ($left) { 'no' } else { 'yes' })"
if ($null -eq $before) { 'no list from before: nothing was compared or printed' } else {
  $new = @(Names | Where-Object { $before -notcontains $_ }); $t = @($new -like "temp`t*"); $shown = @($new -notlike "temp`t*")
  "new names in the real temp folder: $($t.Count); those that could be ours:"; @($t -match 'agend|claude|electron|npm|node|git|playwright')
  "new names in the other three places: $($shown.Count)"; $shown
}
if ($left) { throw 'the folder is still there' }
```

## Length of each step as one command line (limit 8191)
Step 0: 6154, Step 1: 7102, Step 2: 5766, Step 3: 5966, Step 4: 4566, Step 5: 4606, Step 6: 4630, Step 7: 6738, Step 8: 6906, Step 9: 6050, The clean-up: 7846. Counted with the first lines and a 40-character commit, without what ssh itself adds. Every step is an encoded command.

## `short-run.mjs`
The file is `short-run.mjs` next to this text: 7395 bytes, plain ASCII, SHA-256 `8c3d4ff7c8cfc7d37cb3509773cf7f5b4c5a7809757e84d06150c6732c5266eb`.

Tried on Linux (12-23) with a stand-in for AgEnD's command line and a stand-in status script, on ports 39480 and 39481. After each run no stand-in process was left.
- A normal run: passed, exit code 0 (also run once more on the final bytes).
- The environment is not the folder's: "nothing was started", exit code 1.
- The status script is missing: "nothing was started", exit code 1.
- The second port is taken: "port 39481 is in use before AgEnD starts; nothing was started", exit code 1.
- AgEnD does not come up: reported after two minutes, the process started here is ended by force, exit code 1.
- AgEnD does not stop: reported after 30 s, the process started here is ended by force, the lock is reported as still there, exit code 1.
- `fleet stop` ends with exit code 3: reported, exit code 1.
- The lock names another process: reported, that process is left alone, exit code 1.
- The status script says "Signed in." with exit code 0, or the right sentence with exit code 2: both fail.
- The stand-in printed a made-up sign-in code at its start: it is in `short-start.out` and in none of the program's output.
- Not tried: anything on Windows. There the status script is started through cmd.exe, and ending a process is Windows' own call.

## Tried in Windows PowerShell 5.1 (12-23, before the rule that nothing runs on this host's Windows side; logic of version 5 only)
- A function that returns one process, without `@( )`: the result has no `.Count`, and `if ($own.Count)` is false. With `@( )`: 1, and true. None found: 0, and false.
- A program that is not found, under 'Continue': the step goes on and the exit code keeps its old value (0). Set to 1 first, it stays 1, so `Run` fails the step.
- `Run`: exit code 3 fails with "failed with exit code 3"; exit code 0 passes; a program's output is returned; error output with exit code 0 passes; error output with exit code 2 fails.
- The comparison of names: two new names in temp, of which only `npm-123` is printed; `Mozilla` and `.claude.json` in the other places are printed; nothing new gives 0 and 0.
- The list check: a whole list passes; a list of two lines and an empty list do not.
- The path test: `C:\Users\someone\agend3-test` yes; `R&D` no; `100%` no; a network path no.
- The administrator line parses and answers. The lock's process id is read from good JSON, and is 0 for no file and for broken text.
- A step that throws ends with exit code 1. Its message arrives in the error output inside PowerShell's XML wrapping (the session's input is not a console); no command-line option changed that.
- Not tried there: anything that downloads, starts AgEnD, ends a process or deletes.
