import { readFileSync, statSync } from "node:fs";
import { BackendAvailabilityStore, hostAvailabilityProbes } from "./backend-availability.js";
import { CLI_IDS, type CliId } from "./cli-registry.js";
import { auditedVersion, versionOf } from "./cli-audited.js";
import { agendDecision, channelMetadata, codexDecision, codexFloor, type ChannelRules } from "./forced-update-table.js";
import { installedChannel } from "./update-check.js";
import { t } from "./locale.js";

type Decision = ReturnType<typeof agendDecision | typeof codexDecision>;

function describe(product: string, decision: Decision, reason: (min: string) => string) {
  const skip = t("compat.preview.skip");
  switch (decision.kind) {
    case "update": return t("compat.preview.update", product, decision.target) + " " + reason(decision.minimum);
    case "outside": return skip + " " + t("compat.preview.outside");
    case "unknown": return skip + " " + t("compat.preview.unknown");
    case "met": return skip + " " + t("compat.preview.met", product, decision.minimum);
    case "short": return skip + " " + t("compat.preview.short", decision.target);
    case "audited": return skip + " " + t("compat.preview.audited", decision.target);
  }
}

export function previewRules(rules: ChannelRules, current: string, claude: string | null, codex: string | null) {
  const first = agendDecision(rules, current, claude);
  const unknown = t("compat.preview.unknown");
  return [
    t("compat.preview.help"),
    `AgEnD ${current} · Claude Code ${claude ?? unknown} · Codex ${codex ?? unknown}`,
    "1. Claude Code · " + describe("AgEnD", first, min => t("compat.claude", claude!, min)),
    "2. Codex · " + (first.kind === "update" ? t("compat.preview.follow") :
      describe("Codex", codexDecision(codexFloor(rules, current), codex, auditedVersion("codex"), false),
        min => t("compat.codex", codex!, min))),
  ];
}

// No daemon, npm lookup, update journal, notification or settings write.
// The file stands in for the selected tag's complete version response.
export async function forcedCheck(file: string, current: string) {
  let raw: string;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error();
    raw = readFileSync(file, "utf8");
  } catch { throw Error(t("compat.preview.read")); }
  let rules: ChannelRules | undefined;
  try { rules = channelMetadata(raw, installedChannel(current)).rules; } catch { /* invalid version */ }
  if (!rules) throw Error(t("compat.preview.invalid"));
  const store = new BackendAvailabilityStore(CLI_IDS, hostAvailabilityProbes);
  const version = async (id: CliId) => versionOf((await store.freshVersion(id).catch(() => null))?.version);
  const claude = await version("claude-code");
  const codex = await version("codex");
  return previewRules(rules, current, claude, codex);
}
