/** One terminal's bounded target-side tail. Sequence starts at one. A cursor
 * belongs to the exact pairing/agent/session, across connection generations. */
export type TerminalEvent =
  | { kind: "output"; sequence: number; text: string }
  | { kind: "gap"; sequence: number; first: number };
type Status = "starting" | "live" | "stopping" | "ended" | "lost" | "unknown";
export type TerminalPage = TerminalEvent | { kind: Status };

export interface TerminalCursor {
  machineId: string;
  agentId: string;
  sessionId: string;
  generation: number;
  /** Host rechecks the authorized conversation and exact binding. */
  current(): boolean;
  /** Last durable sequence for this stream. */
  cursor(): number;
  /** Atomically append a gap or output and advance only from expected. */
  append(expected: number, event: TerminalEvent): boolean;
}

const count = 256;
const width = 1024; // Even fully escaped controls fit in one 8 KiB frame.
export class LinuxTerminalTail {
  private readonly ring: string[] = [];
  private end = 0;

  push(text: string) {
    for (let offset = 0; offset < text.length;) {
      let next = Math.min(offset + width, text.length);
      if (next < text.length && /[\ud800-\udbff]/.test(text[next - 1])) next--;
      this.ring[this.end++ % count] = text.slice(offset, next);
      offset = next;
    }
  }

  read(after: number, status: Status): TerminalPage {
    if (!Number.isSafeInteger(after) || after < 0 || after > this.end) throw Error("invalid-cursor");
    if (after === this.end) return { kind: status };
    if (after < this.end - count) return { kind: "gap", first: after + 1, sequence: this.end - count };
    return { kind: "output", sequence: after + 1, text: this.ring[after % count] };
  }
}

/** Rebuild only the closed response shape before giving anything to history. */
export function terminalPage(value: unknown, after: number): TerminalPage {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    const { kind, sequence, text, first } = row;
    const size = Object.keys(row).length;
    if (size === 3 && typeof sequence === "number" && Number.isSafeInteger(sequence)) {
      if (kind === "output" && sequence === after + 1 && typeof text === "string" && text && text.length <= width)
        return { kind, sequence, text };
      if (kind === "gap" && first === after + 1 && sequence >= first) return { kind, first, sequence };
    }
    if (size === 1 && (kind === "starting" || kind === "live" || kind === "stopping" ||
        kind === "ended" || kind === "lost" || kind === "unknown")) return { kind };
  }
  throw Error("invalid-terminal-page");
}
