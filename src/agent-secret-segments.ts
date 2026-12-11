import { AgentSecretError } from "./agent-secrets.js";

export const AGENT_SECRET_FIELD = /^[a-z][a-z0-9_]{0,31}$/;
export const AGENT_SECRET_FIELD_LIMIT = 12;
export const AGENT_SECRET_EXPECTED_LABEL = /^[\p{L}][\p{L}\p{N} _-]{0,63}$/u;

// Only the fields Cloudflare exports are anchors for glued pastes. Generic words such as "Password"
// can occur inside a credential and are only labels when written explicitly at the start of a line.
const CLOUDFLARE_LABELS = [
  "S3 Access Key ID", "S3 Secret Access Key", "Account ID", "Access Key ID", "Secret Access Key", "API Token",
  "Token value", "Endpoint", "帳戶 ID", "帳號 ID", "存取金鑰 ID", "存取金鑰識別碼", "秘密存取金鑰", "API 權杖", "權杖值", "端點",
];
const PROVIDER_LABELS = [
  ...CLOUDFLARE_LABELS, "Username", "Password", "Access Token", "Refresh Token", "Client ID", "Client Secret",
  "使用者名稱", "密碼", "存取權杖", "重新整理權杖", "用戶端 ID", "用戶端密鑰",
];
const PUBLIC_MARKERS = ["github_pat_", "cfat_", "ghp_", "sk-", "xoxb-", "AKIA"];
const quote = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alternatives = (labels: string[]): string => [...labels].sort((a, b) => b.length - a.length).map(quote).join("|");
const gluedLabel = new RegExp(`(${alternatives(CLOUDFLARE_LABELS)})`, "gu");
const labelAtStart = new RegExp(`^(${alternatives(PROVIDER_LABELS)})(?=[:：\\s]|$)`, "u");

type Segment = { kind: "label"; label: string } | { kind: "value"; text: string };

function values(text: string): Segment[] {
  return text.split(/(?:\t| {2,})+/u).flatMap<Segment>(part => {
    const value = part.trim();
    return value ? [{ kind: "value", text: value }] : [];
  });
}

function segments(raw: string, expects: readonly string[]): Segment[] {
  const expected = new Map(expects.map(label => [label.toLowerCase(), label]));
  const lines = raw.trim().split(/\r\n|[\r\n]/u);
  return lines.flatMap<Segment>((rawLine, lineIndex) => {
    const line = rawLine.trim();
    const glued = [...line.matchAll(gluedLabel)];
    if (glued.length >= 2 && glued[0]?.index === 0 && new Set(glued.map(match => match[0])).size === glued.length) {
      const fields = glued.map<Segment[]>((match, index) => {
        const afterLabel = match.index + match[0].length;
        const text = line.slice(afterLabel, glued[index + 1]?.index).replace(/^\s*[:：]\s*/u, "");
        return [{ kind: "label", label: match[0] }, ...values(text)];
      });
      if (fields.every(field => field.length > 1)) return fields.flat();
    }
    const publicLabel = labelAtStart.exec(line)?.[0];
    if (publicLabel) {
      const field = values(line.slice(publicLabel.length).replace(/^\s*[:：]\s*/u, ""));
      return field.length || lineIndex < lines.length - 1 ? [{ kind: "label", label: publicLabel }, ...field] : values(line);
    }
    const explicit = /^([\p{L}][\p{L}\p{N} _-]{0,63})[:：]\s*/u.exec(line);
    if (!explicit) return values(line);
    const label = expected.get(explicit[1]!.toLowerCase());
    return [...(label ? [{ kind: "label" as const, label }] : values(explicit[1]!)), ...values(line.slice(explicit[0].length))];
  });
}

function characterClass(value: string): string {
  if (/^\d+$/u.test(value)) return "digits";
  if (/^[0-9a-f]+$/iu.test(value)) return "hex";
  if (/^[a-z0-9]+$/iu.test(value)) return "alnum";
  if (/^[a-z0-9+\/]+={0,2}$/iu.test(value)) return "base64";
  if (/^[a-z0-9_-]+={0,2}$/iu.test(value)) return "base64url";
  return /\s/u.test(value) ? "has spaces" : "other";
}

export function inspectAgentSecret(raw: string, expects: readonly string[] = []) {
  return segments(raw, expects).map((segment, index) => {
    const number = index + 1;
    if (segment.kind === "label") return { number, ...segment };
    const marker = PUBLIC_MARKERS.find(prefix => segment.text.startsWith(prefix));
    return { number, kind: "value" as const, length: [...segment.text].length, class: characterClass(segment.text), ...(marker ? { marker } : {}) };
  });
}

/** Only a numbered value can be mapped. A label or an arbitrary expression is never a selector. */
export function splitAgentSecret(raw: string, map: string, expects: readonly string[] = []): Record<string, string> {
  const choices = map.split(",");
  if (choices.length > AGENT_SECRET_FIELD_LIMIT) throw new AgentSecretError("invalid_value");
  const source = segments(raw, expects), seen = new Set<number>();
  const fields: Record<string, string> = Object.create(null);
  for (const choice of choices) {
    const match = /^#([1-9][0-9]{0,3})=([a-z][a-z0-9_]{0,31})$/u.exec(choice);
    if (!match) throw new AgentSecretError("invalid_value");
    const number = Number(match[1]), field = match[2]!, part = source[number - 1];
    if (field === "raw" || !part || part.kind !== "value" || seen.has(number) || Object.hasOwn(fields, field)) throw new AgentSecretError("invalid_value");
    seen.add(number);
    fields[field] = part.text;
  }
  return fields;
}
