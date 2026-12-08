// Production CodexBackend.writeConfig + buildCommand for a scratch instance, pointed at the mock provider; prints the
// launch command. Run with AGEND_HOME and CODEX_HOME set to scratch homes (short paths outside /tmp) and the audited
// codex first on PATH. Args: instDir workDir port [resume|fresh] [trust|untrusted] [nudge]. GEN_ASK=1: skipPermissions: false.
//   resume    — production resume plan (exact-cwd thread from the state DB); fresh = skipResume
//   untrusted — skip preTrust, so codex asks its own folder-trust question
//   nudge     — drop AgEnD's hide_rate_limit_model_nudge so the rate-limit picker can paint
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CodexBackend } from "../../../src/backend/codex.js";
const [instDir, workDir, port, resume = "fresh", trust = "trust", nudge = ""] = process.argv.slice(2);
mkdirSync(instDir, { recursive: true }); mkdirSync(workDir, { recursive: true });
// The shared home's config is what writeConfig copies into the instance home: point it at the mock.
const shared = process.env.CODEX_HOME!;
mkdirSync(shared, { recursive: true });
// GEN_KEEP_SHARED=1: keep the shared config as it is (a second launch after a test edited it).
if (process.env.GEN_KEEP_SHARED !== "1") writeFileSync(join(shared, "config.toml"), [
  `model = "mock-model"`, `model_provider = "mock"`,
  `[model_providers.mock]`, `name = "mock"`, `base_url = "http://127.0.0.1:${port}/v1"`,
  `wire_api = "responses"`, `requires_openai_auth = false`, ``,
  // GEN_EXTRA_TOML: more shared config, copied into the instance home like the rest (e.g. a [features] table).
  ...(process.env.GEN_EXTRA_TOML ? [process.env.GEN_EXTRA_TOML, ``] : []),
].join("\n"));
const b = new CodexBackend(instDir);
// GEN_ASK=1: skipPermissions: false — codex asks for approval in a workspace-write sandbox (#2886).
// GEN_MCP=<stub.mjs>: one stdio MCP server, as AgEnD registers its own (M-3653: codex 0.172 defers optional stdio
// servers on a warm catalog; a stub that logs its starts and exits shows when codex launches it).
const mcpServers = process.env.GEN_MCP ? { agend: { command: process.execPath, args: [process.env.GEN_MCP], env: { STUB_MARK: process.env.GEN_MCP_MARK ?? "" } } } : {};
const config = { workingDirectory: workDir, instanceDir: instDir, instanceName: "audit", mcpServers, skipPermissions: process.env.GEN_ASK !== "1", skipResume: resume !== "resume" };
b.writeConfig(config as any);
if (trust === "trust") b.preTrust(workDir);
const home = (b as any).isolatedCodexHome as string;
if (nudge === "nudge") {
  const path = join(home, "config.toml");
  writeFileSync(path, readFileSync(path, "utf8").replace(/^(?:notice\.)?hide_rate_limit_model_nudge = true\n/m, ""));
}
process.stdout.write(b.buildCommand(config as any));
