---
name: model-discovery
description: Choose and discover models — when to omit, per-backend defaults, pass-through
roles: [general, worker]
---

## Omit the model unless you have a reason

Precedence: **explicit arg > `fleet.defaults.model` for the same effective backend as `fleet.defaults.backend` (Claude Code when unset) > CLI/account default**

Omitting is the default answer. It inherits the fleet default, or the CLI's own —
which is the account's current best model and stays right as the vendor ships new
ones. A Claude default never supplies a model to a Codex, Grok or Muse agent.
ClassicBot model defaults likewise belong to their declaring backend. A model you pin today is a model someone has to un-pin later.

Pass a model only when: the user named one, the instance needs a *specific*
capability (cheap/fast vs deep reasoning), or the backend needs one to behave
(see kiro below).

## Per-backend default behaviour

| Backend | Omit `model` means | Notes |
|---|---|---|
| kiro-cli | account default | **`model: auto`** lets kiro pick per turn — usually what you want |
| claude-code | account default | ids are aliases: `sonnet`, `opus`, `haiku`, `opusplan`, `default`, `Fable`; `list_models` also offers the account's full ids (with `[1m]` variants) |
| codex | account default | |
| grok | account default | |
| antigravity | account default | |
| muse | account default | `list_models` reads the provider catalog muse caches on disk (no models subcommand) |
| opencode | provider default | ids are **`provider/model`**, as `opencode models` prints them |
| opencode2 | provider default | ids are **`provider/model`**, as `<opencode2> models` prints them |

## Discover real names

**Use the `list_models` tool** — it reads the fleet's probe cache (re-probed when
older than 1 h; never used past 24 h) and falls back to a live probe:

- `list_models({ backend: "kiro-cli" })` → the account catalog
- `list_models({ instance_name: "x" })` → read through **that instance's** config

Check `scope` in the reply. An instance on a custom provider can offer a
different catalog than the account (a Codex instance with `provider: glm` reads
its own catalog), so `scope: "instance"` is authoritative for that instance and
`scope: "global"` is only the account-wide list. `source` tells you `cache` /
`live` / `fallback`.

An empty list is **not** a failure — see pass-through below.

Underlying commands, if you need them by hand:

| Backend | Command |
|---|---|
| kiro-cli | `kiro-cli chat --list-models --format json` |
| grok | `grok models` |
| opencode | `opencode models` |
| opencode2 | `<opencode2> models` (via `list_models({ backend: "opencode2" })`) |
| antigravity | `agy models` |
| codex | `codex debug models` (with its CODEX_HOME set) — refreshes `models_cache.json` when it is older than a few minutes |
| claude-code | fixed alias set (no command) |
| muse | none (no models subcommand) — use `list_models`; it reads muse's on-disk `model-catalog/<provider>__<profile>.json` |

## Setting one on create_instance

- No specific need → **omit `model`**
- Kiro, want per-turn selection → `model: "auto"`
- Custom provider → pass the **full id** and set `backend_options`, e.g.
  `backend: "codex"`, `backend_options: { codex: { provider: "glm" } }`
- opencode → always `provider/model`, never a bare model name

## Two traps

**antigravity: keep the effort suffix.** The suffix is part of the selectable id,
not decoration — the same model at two effort levels is two different ids. Take
the id from `list_models` (e.g. `gemini-3.6-flash-high`), not the display label
the TUI shows. With an `effort` set, AgEnD launches that level's id instead
(`gemini-3.8-flash-medium` + `high` runs `gemini-3.8-flash-high`). A level the model
lacks launches the configured id without it. A name agy does not list does not fail:
agy starts on **another model**, with a warning in its pane.

**Pass-through: AgEnD does not gate model names.** An unknown id is warned about,
then handed to the CLI anyway. So a name missing from `list_models` may still be
valid, and a typo fails *in the CLI at launch*, not at config time — if an
instance won't start after a model change, suspect the name first.

On agy 1.4.7 or later, AgEnD first tries a model/effort change in the running session while idle and verifies a new CLI confirmation. It resolves the same catalog effort variant a restart would launch. Older/unknown running versions, a missing model catalog, picker or unverified result keep restart fallback. The saved Fleet setting survives restart.

Grok 1.0.70 and later can apply a model or effort in the idle session when its own fresh response verifies the target. Older or unknown running versions and unconfirmed/picker results keep the saved target and restart.
