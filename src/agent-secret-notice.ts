import { randomUUID } from "node:crypto";
import { readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { AgentSecretStore } from "./agent-secret-store.js";
import { readSecretBytes, secretDirectory, writeSecretBytes } from "./agent-secret-files.js";
import { validSecretName } from "./agent-secrets.js";
import { AGENT_SECRET_FIELD, AGENT_SECRET_FIELD_LIMIT } from "./agent-secret-segments.js";
import { getLocale } from "./locale.js";

const noticeName = z.string().refine(validSecretName);
const notice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("split"), name: noticeName, level: z.enum(["secret", "top_secret"]).optional(), fields: z.array(z.string().regex(AGENT_SECRET_FIELD)).min(1).max(AGENT_SECRET_FIELD_LIMIT) }),
  z.strictObject({ kind: z.literal("test"), name: noticeName, level: z.enum(["secret", "top_secret"]).optional(), state: z.enum(["passed", "failed"]),
    command: z.string().max(200), exit: z.number().int(), at: z.number().int().nonnegative() }),
]);
type Notice = z.infer<typeof notice>;

export function queueAgentSecretNotice(store: AgentSecretStore, event: Notice): void {
  const directory = join(store.directory, ".notices");
  secretDirectory(directory, true);
  writeSecretBytes(join(directory, `${randomUUID()}.json`), Buffer.from(JSON.stringify(notice.parse(event))), false);
}

/** CLI-to-fleet handoff contains metadata only, and stays in the private store until the Fleet reads it. */
export function drainAgentSecretNotices(store: AgentSecretStore, deliver: (text: string) => void): void {
  const directory = join(store.directory, ".notices");
  if (!secretDirectory(dirname(store.directory), false) || !secretDirectory(store.directory, false) || !secretDirectory(directory, false)) return;
  for (const entry of readdirSync(directory)) {
    if (!/^[0-9a-f-]{36}\.json$/u.test(entry)) continue;
    const path = join(directory, entry);
    const encoded = readSecretBytes(path, 4096);
    if (!encoded) continue;
    let parsed;
    try { parsed = notice.safeParse(JSON.parse(encoded.toString("utf8"))); }
    catch { continue; }
    if (!parsed.success) continue;
    const level = parsed.data.level;
    const zh = getLocale() === "zh-TW";
    const label = level === "secret" ? (zh ? "機密" : "Secret") : (zh ? "極機密" : "Top secret");
    deliver(format(store.instance, parsed.data) + (level ? " · " + label : ""));
    unlinkSync(path);
  }
}

function format(agent: string, event: Notice): string {
  const zh = getLocale() === "zh-TW";
  if (event.kind === "split") return zh
    ? `🔒 ${agent} 把「${event.name}」整理成 ${event.fields.length} 個欄位：${event.fields.join("、")}`
    : `🔒 ${agent} split "${event.name}" into ${event.fields.length} fields: ${event.fields.join(", ")}`;
  const time = new Date(event.at).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" });
  const command = event.command.replace(/[\u0000-\u001f\u007f]/gu, " ");
  const pass = event.state === "passed";
  return zh ? `🔒 ${agent} 測試「${event.name}」：${pass ? "✓ 通過" : "✗ 失敗"}（${command}，結束碼 ${event.exit}）· ${time}`
    : `🔒 ${agent} tested "${event.name}": ${pass ? "✓ Passed" : "✗ Failed"} (${command}, exit code ${event.exit}) · ${time}`;
}
