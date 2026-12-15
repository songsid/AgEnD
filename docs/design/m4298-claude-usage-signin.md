# M-4298: a usage-only Claude sign-in beside a setup-token

Status: design note for review (leader; Fable for the credential parts). Nothing is built.

## Problem

A Claude profile that runs its agents on a setup-token (`claude setup-token`, managed binding kind `setup-token`)
shows only Session and Weekly in Usage, from its agents' statusline (M-4084). The setup-token's own `/usage` says
"Other limits and usage credits aren't shown for this sign-in", and `api/oauth/usage` is out of its reach. The
per-model weekly limits (Fable today) need a normal Claude sign-in.

## What step 1 proved (12-10, read-only, the user's own scratch sign-in)

- **Same seat, by usage fingerprint.** In the same minute, the normal sign-in's `api/oauth/usage` and the setup-token's
  `/usage` gave the same weekly percentage (59.3 / 59) and the same reset instants (weekly and session, to the minute).
  Identity ids can't be compared: a setup-token's `auth status` has no email, account or organization fields.
- **Fable is in `limits[]`, not in a `seven_day_*` key.** `{kind:"weekly_scoped", scope.model.display_name:"Fable", percent,
  resets_at, is_active}`. The `seven_day_opus`, `seven_day_sonnet` and similar keys are null. The usage reader's existing
  `limits[]` loop (src/usage/providers.ts, `weekly_scoped` → "<name> (weekly)", scope "model") already renders it.
  No parser change is needed.
- The normal sign-in's access token lasts ~8 h. Its refresh token keeps it alive for weeks (`loginExpiresAt` about four
  weeks out).

## Design

### 1. Where the usage sign-in lives

- **A config dir of its own:** `<AGEND_HOME>/credential-profiles/claude-code-usage/<profile>/`, mode 0700. It is a second,
  separate OAuth grant.
  - It is never the profile's runner dir (`credential-profiles/claude-code/<profile>`).
  - It is never in the credential vault: the vault keeps one runner credential per profile, and that stays so.
- **Agents never see it:**
  - The managed launch sets `CLAUDE_CONFIG_DIR` to the runner dir only.
  - Its competing-env check already refuses `CLAUDE_CODE_OAUTH_TOKEN` and the like.
  - The usage folder supports Claude login, status and logout. Only a manual renewal can also run the fixed request in §4.
- The usage reader calls `GET api/oauth/usage`. Automatic checks never send a model request.

### 2. Accounts card

- **Connect:** on a Claude profile whose source is a setup-token, a "Usage sign-in" line offers **Connect**.
  - It runs the existing dashboard sign-in window (`WebBackendLogins`, the same URL + code flow as a profile sign-in).
    The command is `claude auth login --claudeai` with `CLAUDE_CONFIG_DIR` set to the usage dir.
  - Local verified admin only, like the other sign-ins.
- **The line shows:**
  - the plan and seat from `auth status` (no e-mail on the card; the e-mail stays in the admin-only identity field, as
    today);
  - when the sign-in ends (`loginExpiresAt`);
  - **Disconnect**, which runs `claude auth logout` and then removes the usage dir.
- **Same-seat check (M-4575).** The usage reader compares the weekly reset times from the subscription and
  the setup-token agents' statusline. Percentages can lag by several points. Each successful read replaces
  the previous verdict.
  - Both readings must be fresh and show nonzero usage. Missing or passed reset times leave the
    comparison unknown, including when one reading still belongs to the previous cycle.
  - Resets less than one minute apart match. A gap of one to three minutes is inconclusive.
  - A gap of one week (within three minutes) is inconclusive. So is a larger-than-three-minute gap if
    either reading was taken in the first hour of its weekly cycle.
  - Any other gap over three minutes suggests a different account. Usage shows the agents' own numbers and tells
    the administrator how to reconnect or disconnect the usage sign-in.

### 3. Usage panel

- A setup-token profile with a usage sign-in reads `api/oauth/usage` with the usage dir's token: session, weekly,
  per-model (Fable) and extra usage, through the existing API path.
  - It is the same row (`claude:<profile>`). Its hint says the numbers come from the usage sign-in.
- Without a usage sign-in, or while it is signed out, expired or refused, the row stays exactly as today: the statusline
  Session/Weekly from M-4084 and the managed-source hint. A broken usage sign-in never hides the runner's numbers.

### 4. Refresh: never beside a runner

- AgEnD still never calls a token endpoint.
- Claude Code owns the refresh grant. Every check uses `claude auth status --json` with `CLAUDE_CONFIG_DIR` set to the
  usage folder. An exit code of zero or a signed-in status alone does not prove renewal. AgEnD reads the expiry back.
- With Keep connection alive on, AgEnD checks every two minutes and renews within five minutes of expiry.
  A usage read can join or start that check and waits up to four seconds. When status confirms a signed-in account
  but the expiry stays unchanged, the retry delay starts at two minutes and doubles up to one hour.
  Renewal, a manual press or a new sign-in resets the delay. Neither automatic path can send a prompt.
- In AI subscription usage, the refresh button for a Claude setup-token account shows the possible quota cost
  in its tooltip and accessible label. An administrator pressing it also requests the manual renewal below
  when the separate usage sign-in is due. Other accounts and automatic reads only refresh usage.
- In Settings, **Renew now** is available to an administrator when the usage access token is due or expired. The hint explains
  the possible quota use before the person presses it. The press runs the status check first. If that succeeds
  with an unknown expiry, the check ends there. If the same known expiry is past or within five minutes
  and the grant is still present, AgEnD rechecks the session and account, then runs
  one bounded Claude Haiku request asking for OK in the usage folder. Tools, MCP servers and session persistence
  are disabled. AgEnD checks the file again and discards the model output.
- The setup-token and the agents' folders are never used for renewal. Disconnect, code-paste sign-in and manual
  renewal exclude each other for the same profile.

### 5. Expiry and failure

| State | Card | Usage row |
| --- | --- | --- |
| Signed in | plan, ends on <date> | API numbers incl. Fable |
| Access token expired, refresh worked | unchanged | unchanged |
| Within 3 days of `loginExpiresAt` | "Usage sign-in ends on <date>: sign in again" + Connect | API numbers |
| Expired access token, renewal pending | Renew now or Sign in again | statusline fallback |
| Over / refused (401/403, refresh failed) | "Usage sign-in is over: sign in again" + Connect | statusline fallback, as today |
| Different seat (fingerprint) | notice, Disconnect | statusline fallback |

None of these states affects the agents. They run on the setup-token whatever happens to the usage sign-in.

## Out of scope

- Usage sign-ins for profiles that sign in normally: they already read `api/oauth/usage`.
- Codex or other backends.
- Any change to how agents launch or to the credential vault.

## Open points for review

1. **Keep-alive on by default.** Proposed: off, like every other sign-in, with the 3-day notice as the safety net.
2. **Strings:** to the leader once the design is approved (the card line, the hint, the expiry and different-seat
   notices).
