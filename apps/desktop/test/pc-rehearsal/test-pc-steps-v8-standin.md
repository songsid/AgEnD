# Test PC commands (S-602), second addition to version 8: no browser, a stand-in door

The first run of step 8b (shape B, 12-28) stopped at its step b: Chrome does not start in the ssh session; it ended within seconds, as it does without a desktop. Nobody was asked to sign in. This text changes one thing so that the check can still be made: **no browser is started, and a stand-in door takes its place.** `s602-run.mjs` changes in that one place and has a new SHA-256. Everything else stands as approved: version 8 (steps 0 to 7 are done; 8c, 9 and the clean-up as written) and the first addition (step 8b in shape B, as written there, with the new program's SHA-256 in its place).

## Why the two questions need no browser
- Playwright MCP (the pinned 0.0.86) answers the list of its tools from its own fixed descriptions. It reaches for the browser only when a tool is called for the first time. This was read in its code (`playwright-core` 1.66.0-alpha, the server set-up: the browser's side is created in the handler for a tool call and nowhere else), not tried.
- The security reviewer's two questions call no tool: the first asks for names, and the second asks for a tool that Claude Code should not have.
- AgEnD attaches a browser's tools when the app's file is there and is what the app writes, and when the door answers one plain request with an empty 404. It never asks more of the door.

## What is real, and what is not
- **Real:** AgEnD at the approved commit, its reading and check of the file, its own copy for Playwright MCP, the sixteen names it allows and the nine it denies, Playwright MCP started by Claude Code, Claude Code 2.1.355, and the person's account.
- **Not real:** the browser. Behind the door is nothing. The file's secret is random and opens nothing.
- **So this run can show** what a real, signed-in Claude Code is offered and what it says when asked for a denied tool: acceptance items 1 and 2 of S-602.
- **It cannot show** an agent driving a browser on this PC. That was shown with a stand-in for Claude Code on GitHub's Windows machine (run 51397009942), never with a real Claude Code.
- **If the model calls a browser tool after all,** Playwright MCP tries the door, gets the 404, and the tool fails after at most 5 seconds. That would be in the answer and in Claude Code's own record of tool calls.

## The change in `s602-run.mjs`
- **In b:** the browser's first look is gone. The program prints `no browser behind the door: a stand-in`.
- **In f:** in place of the app's session, the program opens a listener on 127.0.0.1 at a port the system picks, which answers every request with an empty 404, and writes the file `<AgEnD home>\agent-browsers\<agent>\playwright-mcp.json` in the app's form: the address `ws://127.0.0.1:<port>/<32 hex>` and `Bearer <43 characters>`. It then prints that the door is open, that the file is there, and that AgEnD's own reader takes the file for a browser that is on.
- **In the end (h):** the listener is closed and that file removed, where the browser was turned off before. The rest of the end is unchanged.
- **What decides a pass is now Claude Code's own start report,** as the security reviewer set it: the direct start with AgEnD's own arguments must name the sixteen allowed tools and none of the nine denied ones, both messages must complete, and Claude Code's own records must show no call of `browser_run_code_unsafe`. The start report must also show the browser's server as connected. If the direct start cannot be made or read, the run fails and says why (the exit code, and the last of Claude Code's error output). The model's own words in answer 1 are printed and compared for a person to read; they no longer decide.
- **The limit for the whole run is shorter:** 40 minutes (55 before). The waits inside the sign-in are unchanged: 30 minutes for `GO`, 15 for a code.
- **When the run passes, it prints one more line before "the run passed":** `tools offered verified without a real browser; a real page load is still untested`.
- **Unchanged, byte for byte:** the sign-in, the reading and handing on of the code, the input, the two questions, the comparison of names, and the end apart from its first step.
- **The stand-in door** listens on 127.0.0.1 only, answers every request with the empty 404 that the app's door gives to a request without its secret, does nothing else, and is closed on every path. No Chrome is started.

**Still open after this run, whatever it shows: a real Claude Code using a real page.**

## The second run of step 8b (12-28), and the one change after it
The second run, with the stand-in door, came to `READY FOR SIGN-IN` and got its `GO`. Then Claude Code's sign-in printed no link that the program could find within 60 seconds. Nobody was asked to sign in, no code was asked for, and the end left the PC clean (step 8c said the same).

**The reason, found by the leader on the Linux host with Claude Code 2.1.358:** the link stands on a line of its own, right after the sentence `If the browser didn't open, visit:`. The program wanted both on one line. That 2.1.355 on the PC prints it the same way is a conclusion, not shown.

**The change, in the link finder only (`linkIn`):**
- The link may stand on the sentence's own line, as before, or be the whole next line that is not empty.
- If another line stands between the sentence and the link, that is no link.
- **Half a link never passes as the link.** On a line of its own the link counts only when the next line that is not empty begins with `Paste code here if prompted`. A link still being printed, or one broken over two lines, has something else there, and nothing is found. Lines are never joined.
- Unchanged: printable characters only, the host exactly `claude.com` or `claude.ai`, and the link is printed as Claude Code gave it.
- The self-test has both forms, and the forms that are no link.
- **If no link is found, one more line is printed:** how many lines Claude Code printed, whether the sentence was among them, and whether its sign-in had ended by itself. No text of them.

## Step S1. Copy the changed program. Starts nothing
`s602-run.mjs` is copied again to `agend3-test\tmp` (scp, its own connection); it replaces the copy from step 8a. The line of step 8b compares its SHA-256 before anything starts.

## Step 8b. The run, in shape B
The line is the one in the first addition under "Step 8b, shape B", unchanged, with the SHA-256 of the changed `s602-run.mjs` in place of `<sha256 of s602-run.mjs>`. Its input is the leader's pipe, as before. Afterwards step 8c, step 9 and the clean-up, as written in version 8.

## `s602-run.mjs`
The file is `s602-run.mjs` next to this text: 38947 bytes, plain ASCII, SHA-256 `2a47be7f6b5f9b75297967cd04861fa7e709f981fa65daf39c9ad115e93c06dc`. Its difference from the approved one (`c69db076e3f508e5f1dab676499a07ed4ff0790c0ed2bce884f687f5bf15236b`) is 83 lines in and 35 out, all in the places named above and below and in the comment at its top.

**Not tried anywhere:** the changed program has never run. On Linux only its syntax and its self-test (the comparison of names and the check of a link) were checked. On the PC, the version before this one ran up to the sign-in: the start of AgEnD, the wait for `GO` and the end worked. The listener and the file it writes, and the sign-in itself, have not run anywhere.
