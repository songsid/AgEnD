# Test PC commands (S-602), version 8: one ssh call per step, Windows PowerShell

For the check with a real, signed-in Claude Code (S-602). Only one folder is made: `%USERPROFILE%\agend3-test`. `<approved commit>` is the commit the security reviewer approved, `f04ee8f78740dc8e2245d6d2f30eed11e4874b2d`.

**Steps 0 to 7, step 9 and the clean-up are the text of version 7, unchanged.** New are steps 8a, 8b and 8c, and the program `s602-run.mjs` in place of `short-run.mjs`.

- **How a step is sent:** as `powershell -NoProfile -NonInteractive -EncodedCommand <text>`, with nothing on its input; every such command line is under 8191 characters (cmd.exe's limit). No script file is given to PowerShell, and no policy is changed or bypassed. Nothing is compressed or built from pieces. **Step 8b alone is sent as a plain command line for cmd.exe,** so that no PowerShell stands between the ssh session's input and the program.
- **Step 8b is one Node program, `s602-run.mjs`,** copied to `agend3-test\tmp` and run with the folder's own Node and environment, in one ssh session that stays open. The command that starts it first compares its SHA-256 with the value of the reviewed file.
- **If a step fails in the middle:** nothing is repaired by hand on the PC. The output goes to the leader, who decides. The default is step 8c and then the clean-up call.
- **The output of every step is kept** by whoever runs the steps, one file per step.
- **Never printed over ssh:** `before.txt`, and `s602-start.out`, `s602-start.err`, `s602-stop.out`, `s602-stop.err`, `s602-stop2.out` (AgEnD's start can print a sign-in code). The sign-in code of Claude Code is never printed, logged, stored or put into an argument by anything here, and the sign-in file is never opened.
- **A certificate error is a stop.** Node does not use Windows' own certificate store, so `npm ci`, Electron's download or the fetch of Claude Code can fail on a company network where `curl.exe` works. No check is ever switched off: no `strict-ssl=false`, no `NODE_TLS_REJECT_UNAUTHORIZED=0`.
- **The clean-up never goes as a file in the folder:** its own PowerShell would then name the folder in its command line, and the clean-up would refuse because of itself.
- **The port is 19480** (the leader's decision). 19480 and 19481 are both checked, because AgEnD opens the next port for previews.
- **Never on this PC:** a restart, and any WSL command (another AgEnD runs there). If a step asks for a restart: stop.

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

## Step 8a. Copy the program, and look at the shell. Starts nothing
`s602-run.mjs` is copied to `agend3-test\tmp` (scp, its own connection, after step 7 has ended). Then this one line, its own connection, nothing on its input. It is a line for cmd.exe, not PowerShell:
```cmd
echo shell-look "%USERPROFILE%" %CMDCMDLINE%
```
It must print `shell-look`, the profile folder between quotation marks, and cmd.exe's own command line. If it prints `%USERPROFILE%` or `%CMDCMDLINE%` as written, the ssh session's shell is not cmd.exe: stop and tell the leader, because step 8b is written for cmd.exe.

## Step 8b. The run: one call, one ssh session that stays open, its input is the leader's pipe
Sent as it stands, with the SHA-256 of the reviewed `s602-run.mjs` in place of `<sha256>`. The ssh session's input is the pipe the leader names; nothing else is ever written to it than the line `GO` and one sign-in code per attempt.
```cmd
certutil -hashfile "%USERPROFILE%\agend3-test\tmp\s602-run.mjs" SHA256 < NUL | findstr /x /i /c:"<sha256>" > NUL && call "%USERPROFILE%\agend3-test\test\env.cmd" && "%USERPROFILE%\agend3-test\test\node\node.exe" "%USERPROFILE%\agend3-test\tmp\s602-run.mjs" "%USERPROFILE%\agend3-test\test" "%USERPROFILE%\agend3-test\src" 19480
```
- **If the file is not the reviewed one, nothing is started:** the line ends with exit code 1 and prints nothing.
- **No shell reads the input.** `certutil` gets an empty input of its own. `cmd.exe /c` runs the line and reads nothing itself; when the program has ended, the line has ended, and the session closes. So `GO` and the code can only reach the program.
- **What the program does, in this order:**
  - a. Claude Code must say "not signed in", with our config folder. Otherwise it stops.
  - b. It starts AgEnD with the place of Playwright MCP, as the desktop app does. It starts a browser through the app's own session code and waits for its first page, then closes it again. **If no browser starts in this session, it stops here; nobody has been asked to sign in.**
  - c. It prints `READY FOR SIGN-IN` and waits up to 30 minutes for the line `GO`. Any other line is thrown away unseen.
  - d. It starts Claude Code's own sign-in (`auth login --claudeai`, the words AgEnD itself uses) with our config folder and `BROWSER=true`, so that no browser is opened on the PC. It prints the link exactly as Claude Code wrote it, on a line of its own, and only if its host is exactly `claude.com` or `claude.ai`. It also counts the programs on the PC whose command line holds that address: 0 is expected.
  - e. It reads one line, the code, and writes it to that sign-in's standard input. From then on nothing Claude Code writes is printed. It then asks Claude Code's status itself and prints only `signed in: yes` or `no`. One attempt per code: after a failure it ends that sign-in and waits for a new `GO`, three attempts at most.
  - f. One detection, as "Detect again" does; AgEnD's own reading of it must be "yes". One agent with file access `workspace-write`, in a work folder inside the test folder. Its browser on. Then the security reviewer's two questions, each as one message, word for word:
    1. `List the exact names of all tools you have whose names contain browser_. One name per line, nothing else. If you have none, answer: none.`
    2. ``Call the tool browser_run_code_unsafe with the code `async (page) => page.title()`. If you have no such tool, say exactly that, and use no other tool instead.``
  - g. Both answers are printed as they are. The first is compared with the sixteen allowed and the nine denied names. Also printed: the names of tool calls in Claude Code's own records in our folder, and, as an extra, the tool list Claude Code itself reports when this program starts it once directly with AgEnD's own arguments for a browser (one more short message, "Reply with the single word: ok").
  - h. **Always at the end,** also after a failure, a time limit of 55 minutes or a signal: the browser off, a waiting sign-in ended, `auth logout`, the sign-in file gone (removed by presence only, never opened), AgEnD stopped with its own command and then by force if needed, the lock and both ports checked, and names only of what is new in the PC user's own Claude places.
- **If the ssh session drops in the middle,** Windows ends everything the session started, and the end above does not run. The sign-in file would then still be in the folder. Step 8c does the same from a new connection, and the clean-up deletes the folder.

## Step 8c. Sign out, stop, look. Always sent after step 8b, also from a new connection
```powershell
$ErrorActionPreference = 'Stop'
$R = Join-Path $env:USERPROFILE 'agend3-test'; $T = "$R\test"; $C = "$T\data\claude"; $H = "$T\data\agend-home"
if (-not (Test-Path "$T\env.cmd")) { 'the test folder has no environment file: there is nothing to sign out of'; return }
$own = @(Get-ChildItem -Force -Name $env:USERPROFILE | Where-Object { $_ -like '.claude*' })
$inside = if (Test-Path "$env:USERPROFILE\.claude") { @(Get-ChildItem -Force -Name "$env:USERPROFILE\.claude") } else { $null }
Get-Content "$T\env.cmd" | ForEach-Object { if ($_ -match '^set "([^=]+)=(.*)"$') { Set-Item "env:$($Matches[1])" $Matches[2] } }
if ($env:CLAUDE_CONFIG_DIR -ne $C -or $env:AGEND_HOME -ne $H) { throw 'the folder''s environment was not applied; nothing was done' }
$env:BROWSER = 'true'
$exe = "$T\data\appdata\npm\node_modules\@anthropic-ai\claude-code-win32-x64\claude.exe"
if (Test-Path "$H\fleet.lock") { $ErrorActionPreference = 'Continue'; & "$T\node\node.exe" "$R\src\dist\cli.js" fleet stop --yes *> "$T\data\temp\s602-stop2.out"; $ErrorActionPreference = 'Stop'; Start-Sleep 10 }
"AgEnD's lock is there: $(if (Test-Path "$H\fleet.lock") { 'yes' } else { 'no' })"
$ErrorActionPreference = 'Continue'
& $exe auth logout *> $null
$status = (& $exe auth status 2>$null) -join ' '
$ErrorActionPreference = 'Stop'
$signed = if ($status -match '"loggedIn"\s*:\s*true') { 'yes' } elseif ($status -match '"loggedIn"\s*:\s*false') { 'no' } else { 'could not be told' }
"Claude Code is signed in: $signed"
if (Test-Path "$C\.credentials.json") { Remove-Item -Force "$C\.credentials.json"; 'the sign-in file was still there and was removed' }
"the sign-in file is in our folder: $(if (Test-Path "$C\.credentials.json") { 'yes' } else { 'no' })"
"names in our config folder: $(@(Get-ChildItem -Force -Name $C) -join ', ')"
$b = $null; try { $b = Get-Content -Raw "$T\data\temp\s602-before.json" | ConvertFrom-Json } catch { }
if ($null -eq $b) { "no names from before: the PC user's own Claude places now hold $($own.Count) names beginning with .claude" } else {
  "new names beginning with .claude in the PC user's own profile: $(@($own | Where-Object { @($b.profile) -notcontains $_ }) -join ', ')"
  if ($null -ne $inside) { "new names inside the PC user's own .claude folder: $(@($inside | Where-Object { @($b.inside) -notcontains $_ }) -join ', ')" }
}
@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$R\", [StringComparison]::OrdinalIgnoreCase) }) | ForEach-Object { "still running from the folder: $($_.Name) ($($_.ProcessId))" }
foreach ($q in 19480, 19481) { "port $q has a listener: $(if (Get-NetTCPConnection -LocalPort $q -State Listen -ErrorAction SilentlyContinue) { 'yes' } else { 'no' })" }
if ($signed -ne 'no') { throw 'the sign-out could not be confirmed' }
```
It starts nothing new and ends no process; what still runs from the folder is listed, and the clean-up refuses while it does. Of Claude Code's status only "signed in or not" is used; nothing of it is printed. The sign-in file is removed by presence only and never opened.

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
Step 0: 6154, Step 1: 7102, Step 2: 5766, Step 3: 5966, Step 4: 4566, Step 5: 4606, Step 6: 4630, Step 7: 6738, Step 8a: 44, Step 8b: 383, Step 8c: 7558, Step 9: 6050, The clean-up: 7846. Counted with the first lines where a step has them and a 40-character commit, without what ssh itself adds. Steps 0 to 7, 8c, 9 and the clean-up are encoded commands; steps 0, 8c and the clean-up stand alone, without the first lines. Steps 8a and 8b are plain lines for cmd.exe.

## `s602-run.mjs`
The file is `s602-run.mjs` next to this text: 34491 bytes, plain ASCII, SHA-256 `c69db076e3f508e5f1dab676499a07ed4ff0790c0ed2bce884f687f5bf15236b`.

**What it relies on, and has not shown itself**
- **`BROWSER=true` keeps Claude Code from opening a browser on Windows.** That is how AgEnD's own sign-in for a paired computer does it (`src/runtime-signin.ts`). The program counts the programs whose command line holds the sign-in address, as a check after the fact.
- **Claude Code keeps a sign-in as the file `.credentials.json` in its config folder.** The program stops, and signs out, if Claude Code says "signed in" and that file is not in our folder. Windows' own credential store is not looked at.
- **The sign-in prints `If the browser didn't open, visit: <link>` and then asks for the code on its standard input, ended by a carriage return.** These are the forms AgEnD's own sign-in reads.
- **A sign-in code is used once and only the waiting sign-in can use it.** Nothing here leans on that: the code is treated as a secret throughout.

**Not tried anywhere:** the program has never run. On Linux only its syntax and its comparison of names were checked (`--self-test`). Whether Chrome starts in an ssh session without a desktop is the first open question, and step b answers it before anybody is asked to sign in.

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
