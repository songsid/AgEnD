import { AgentSecretError } from "./agent-secrets.js";

function forms(value: string): string[] {
  if ([...value].length < 8) return [];
  const bytes = Buffer.from(value);
  const hex = bytes.toString("hex");
  const url = encodeURIComponent(value);
  const strict = url.replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const form = new URLSearchParams({ v: value }).toString().slice(2);
  const base = bytes.toString("base64");
  // An enclosing credential or JSON object can shift the start by one or two bytes.
  // Keep every six-bit group determined entirely by the value, omitting shared edge bits.
  const embedded = [0, 1, 2].flatMap(offset => {
    const padded = Buffer.concat([Buffer.alloc(offset), bytes]);
    const core = padded.toString("base64").slice(Math.ceil(offset * 8 / 6), Math.floor(padded.length * 8 / 6));
    return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
  });
  return [value, hex, hex.toUpperCase(), base, base.replace(/=+$/, ""), bytes.toString("base64url"), ...embedded,
    ...[url, strict, form].flatMap(s => [s, s.replace(/%[0-9A-F]{2}/g, p => p.toLowerCase())])];
}

/** One per agent session. Closing a turn removes permission, never this mask.
 * Bind a delivery before buffering, redact at publication, then discard its closure. */
export class HubSecretMask {
  #byRecord = new Map<string, Set<string>>();

  remember(record: string, values: readonly string[]): void {
    // Replacing a value doesn't remove the protection of previous uses in this session.
    const set = this.#byRecord.get(record) ?? new Set<string>();
    for (const value of values) for (const form of forms(value)) set.add(form);
    this.#byRecord.set(record, set);
  }

  deleted(record: string): void { this.#byRecord.delete(record); }
  restart(): void { this.#byRecord.clear(); }

  delivery() {
    const retained = [...this.#byRecord.values()];
    const redact = (text: string) => {
      // Include uses after enqueue as well as records since deleted. Match against the
      // original text so a replacement can't hide a longer overlapping match.
      const patterns = new Set<string>();
      for (const set of [...retained, ...this.#byRecord.values()]) for (const form of set) patterns.add(form);
      const covered = new Uint8Array(text.length);
      for (const pattern of patterns) {
        let last = 0;
        for (let at = text.indexOf(pattern); at !== -1; at = text.indexOf(pattern, at + 1)) {
          covered.fill(1, Math.max(last, at), at + pattern.length);
          last = at + pattern.length;
        }
      }
      let result = "", offset = 0;
      for (let start = covered.indexOf(1); start !== -1; start = covered.indexOf(1, offset)) {
        result += text.slice(offset, start) + "«…»";
        const end = covered.indexOf(0, start);
        offset = end === -1 ? text.length : end;
      }
      return result + text.slice(offset);
    };
    return {
      redact,
      // Only bounded, complete UTF-8 payloads can be safely rewritten. No partial sends.
      attachment: (name: string, chunks: readonly Buffer[], plainText: boolean) => {
        const bytes = Buffer.concat(chunks);
        if (!retained.length && !this.#byRecord.size) return { name, bytes };
        if (!plainText || bytes.includes(0)) throw new AgentSecretError("refused");
        const text = bytes.toString("utf8");
        if (!Buffer.from(text).equals(bytes)) throw new AgentSecretError("refused");
        return { name: redact(name), bytes: Buffer.from(redact(text)) };
      },
    };
  }
}
