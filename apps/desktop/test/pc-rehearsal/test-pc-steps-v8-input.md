# Test PC commands (S-602), addition to version 8: the session's shell is PowerShell

Step 8a of version 8 showed that the ssh session's shell on the test PC is PowerShell, not cmd.exe. Step 8b of version 8 is written for cmd.exe and is **not sent**. This text replaces it. Everything else of version 8 stands as approved: steps 0 to 7 (done), 8c, 9, the clean-up, and the program `s602-run.mjs` with its SHA-256.

**The open question:** a PowerShell now always stands between the session's input and the program. Does it hand an input that stays open to the program it starts, read it itself, or wait for its end? That is found out first, with a harmless line, before anybody is asked to sign in.

## Step I1. Copy the input test. Starts nothing
`stdin-test.mjs` is copied to `agend3-test\tmp` (scp, its own connection). It prints "waiting", reads one line, says only whether that line was the word `PING`, and ends; it never prints a line it read.

## Step I2. The input test, in the two shapes step 8b could have
Each run is its own ssh call, without a terminal. **Its input is a pipe of the sender's own.** The leader's pipe and the person are not part of this step. Each shape gets three runs:

- **Run 1, a line arrives.** The input stays open for 35 seconds: after 3 seconds the line `PING`, after 15 seconds the line `SECOND-LINE-FOR-NOBODY`, then nothing until it closes.
- **Run 2, the input ends early.** The input closes after 3 seconds, and no line is ever written.
- **Run 3, the session is cut.** The input stays open and no line is written; the sender ends its own ssh call after 6 seconds, as a dropped connection would. Ten seconds later step I3 looks at what still runs.

A shape passes only if all of these hold:
1. **Run 1:** "waiting" is printed and then "the first line was PING": the line reached the program while the input was still open.
2. **Run 1:** the exit code that comes back is 0, and the call took under 15 seconds: the session ended with the program, before the second line was even sent.
3. **Run 1:** nothing in the output or the error output holds `SECOND-LINE`: no shell ran or printed the second line.
4. **Run 2:** "the input ended before a line came" is printed, the call ends within a few seconds of the input's end, and the exit code that comes back is not 0: a program's failure comes through.
5. **Run 3:** step I3 then finds no program running from the folder.

If run 1 takes 35 seconds or more, a shell kept the session open until the input ended. That fails point 2; it is reported with the output, and it is the security reviewer's to judge.

**Shape A: an encoded PowerShell command that starts Node,** as every other step is sent.
```powershell
$ErrorActionPreference = 'Stop'
$R = Join-Path $env:USERPROFILE 'agend3-test'; $prog = "$R\tmp\stdin-test.mjs"
if ((Get-FileHash $prog -Algorithm SHA256).Hash -ne '<sha256 of stdin-test.mjs>') { throw 'stdin-test.mjs is not the file that was reviewed; nothing was started' }
$ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 99; & "$R\test\node\node.exe" $prog; $code = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
"the program ended with exit code $code"
if ($code) { throw "the program failed with exit code $code" }
```

**Shape B: cmd.exe started from the session's PowerShell,** one plain line. After `--%` PowerShell passes the rest on as it stands; `/s` makes cmd.exe take the text between the outer quotation marks as its command. No `|` is in it, because that sign would end what `--%` does.
```cmd
cmd --% /d /s /c "certutil -hashfile "%USERPROFILE%\agend3-test\tmp\stdin-test.mjs" SHA256 < NUL > "%USERPROFILE%\agend3-test\tmp\input-test-hash.txt" && findstr /x /i /c:"<sha256 of stdin-test.mjs>" "%USERPROFILE%\agend3-test\tmp\input-test-hash.txt" > NUL && "%USERPROFILE%\agend3-test\test\node\node.exe" "%USERPROFILE%\agend3-test\tmp\stdin-test.mjs""
```

## Step I3. Look: what runs from the folder. Starts nothing, ends nothing
Sent after run 3 of each shape, with nothing on its input.
```powershell
$ErrorActionPreference = 'Stop'
$R = Join-Path $env:USERPROFILE 'agend3-test'
$own = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$R\", [StringComparison]::OrdinalIgnoreCase) })
"programs running from the folder: $($own.Count)"
$own | ForEach-Object { "$($_.Name) ($($_.ProcessId))" }
```
A program that is still there is left alone and reported; it ends by itself within 60 seconds, and the look is sent once more after that.

**Which shape step 8b then uses:** shape A if it passes all four. Otherwise shape B if it passes all four. If neither passes, step 8b is not sent, and the person does not sign in.

## Step 8b, shape A. The run through an encoded PowerShell command
Sent only if shape A passed step I2. Its input is the leader's pipe; nothing else is ever written to it than the line `GO` and one sign-in code per attempt.
```powershell
$ErrorActionPreference = 'Stop'
$Port = 19480
$R = Join-Path $env:USERPROFILE 'agend3-test'; $T = "$R\test"; $prog = "$R\tmp\s602-run.mjs"
if ((Get-FileHash $prog -Algorithm SHA256).Hash -ne '<sha256 of s602-run.mjs>') { throw 's602-run.mjs is not the file that was reviewed; nothing was started' }
Get-Content "$T\env.cmd" | ForEach-Object { if ($_ -match '^set "([^=]+)=(.*)"$') { Set-Item "env:$($Matches[1])" $Matches[2] } }
if ($env:AGEND_HOME -ne "$T\data\agend-home" -or $env:CLAUDE_CONFIG_DIR -ne "$T\data\claude") { throw 'the folder''s environment was not applied; nothing was started' }
$ErrorActionPreference = 'Continue'; $global:LASTEXITCODE = 99; & "$T\node\node.exe" $prog $T "$R\src" $Port; $code = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
if ($code) { throw "the run failed with exit code $code" }
```

## Step 8b, shape B. The run through cmd.exe
Sent only if shape A did not pass step I2 and shape B did. The same input.
```cmd
cmd --% /d /s /c "certutil -hashfile "%USERPROFILE%\agend3-test\tmp\s602-run.mjs" SHA256 < NUL > "%USERPROFILE%\agend3-test\tmp\s602-hash.txt" && findstr /x /i /c:"<sha256 of s602-run.mjs>" "%USERPROFILE%\agend3-test\tmp\s602-hash.txt" > NUL && call "%USERPROFILE%\agend3-test\test\env.cmd" && "%USERPROFILE%\agend3-test\test\node\node.exe" "%USERPROFILE%\agend3-test\tmp\s602-run.mjs" "%USERPROFILE%\agend3-test\test" "%USERPROFILE%\agend3-test\src" 19480"
```

**In both shapes** the program is the approved `s602-run.mjs`, unchanged, and it does what version 8 says under step 8b, a to h. If the file is not the reviewed one, nothing is started. After step 8b, step 8c is sent as before, then step 9 and the clean-up.

## Length of each new step as one command line (limit 8191)
Step I2 shape A: 1574, Step I2 shape B: 393, Step I3: 966, Step 8b, shape A: 2354, Step 8b, shape B: 497. The shape A lines and step I3 are encoded commands; the shape B lines are plain lines for the session's PowerShell, which hands them to cmd.exe.

## `stdin-test.mjs`
The file is `stdin-test.mjs` next to this text: 1066 bytes, plain ASCII, SHA-256 `90fdcf84152ecd97b35d73161365f827cff488e0e661863e8ab3a4a1eddfddf2`. It has not been run anywhere. Exit code 0 only when the first line is the word `PING`; 1 when the input ends first or no line comes within 60 seconds.

## What is not known before step I2
- Whether Windows PowerShell 5.1 passes an input that stays open on to a program it starts. That is what the step asks.
- Whether the session's own PowerShell stays until the input ends, after the program has ended. If it does, it holds the input but has no command to run from it; whatever it reads then is the harmless second line in the test, and in the run nothing more is written after the code.
- In shape B: whether the quotation marks reach cmd.exe as written. If they do not, the line fails before anything is started.
