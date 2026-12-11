import { AgentSecretError } from "./agent-secrets.js";

export const AGENT_SECRET_FIELD = /^[a-z][a-z0-9_]{0,31}$/;
export const AGENT_SECRET_FIELD_LIMIT = 12;
export const AGENT_SECRET_EXPECTED_LABEL = /^[\p{L}][\p{L}\p{N} _-]{0,63}$/u;

const PROVIDER_LABELS = [
  "S3 Access Key ID", "S3 Secret Access Key", "Account ID", "Access Key ID", "Secret Access Key", "API Token",
  "Token value", "Endpoint", "Username", "Password", "Access Token", "Refresh Token", "Client ID", "Client Secret",
  "帳戶 ID", "帳號 ID", "存取金鑰 ID", "秘密存取金鑰", "API 權杖", "權杖值", "端點",
  "使用者名稱", "密碼", "存取權杖", "重新整理權杖", "用戶端 ID", "用戶端密鑰",
];
const PUBLIC_MARKERS = ["github_pat_", "cfat_", "ghp_", "sk-", "xoxb-", "AKIA"];
const quote = (text: string): string => text.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
const canonicalLabels = new Map(PROVIDER_LABELS.map(label => [label.toLowerCase(), label]));
const providerLabel = new RegExp(`(${[...PROVIDER_LABELS].sort((a, b) => b.length - a.length).map(quote).join("|")})`, "giu");

type Segment = { kind: "label"; label: string } | { kind: "value"; text: string };
function segments(raw: string, expects: readonly string[]): Segment[] {
  const expected = new Map(expects.map(label => [label.toLowerCase(), label]));
  return raw.split(providerLabel).flatMap<Segment>((piece, index) => {
    if (index % 2 === 1) return [{ kind: "label", label: canonicalLabels.get(piece.toLowerCase())! }];
    return piece.replace(/^\s*:\s*/, "")
      .split(/(?:\r\n|[\r\n\t]| {2,})+/)
      .flatMap<Segment>(line => {
        const parts = line.split(/^([\p{L}][\p{L}\p{N} _-]{0,63}):\s*/u);
        // Caller-supplied anchors match complete, explicit labels. Only built-in public labels split glued text.
        return parts.flatMap<Segment>((part, position) => {
          const text = part.trim();
          if (!text) return [];
          const label = position === 1 ? expected.get(text.toLowerCase()) : undefined;
          return [label ? { kind: "label", label } : { kind: "value", text }];
        });
      });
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
