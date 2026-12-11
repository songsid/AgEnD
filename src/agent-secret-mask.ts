import { Transform, type TransformCallback } from "node:stream";

export interface AgentSecretMaskValue {
  readonly reference: string;
  readonly value: string;
}

/** Match bytes so UTF-8 characters and values split across arbitrary pipe chunks still match. */
export function agentSecretMask(values: readonly AgentSecretMaskValue[]): Transform {
  const patterns = values
    .filter(({ value }) => [...value].length >= 8)
    .map(({ reference, value }) => ({ needle: Buffer.from(value), replacement: Buffer.from(`«${reference}»`) }))
    .sort((a, b) => b.needle.length - a.needle.length);
  const keep = Math.max(0, (patterns[0]?.needle.length ?? 1) - 1);
  let pending = Buffer.alloc(0);

  function drain(output: Transform, final: boolean): void {
    const end = final ? pending.length : pending.length - keep;
    let offset = 0;
    while (offset < end) {
      let first = end;
      let match: (typeof patterns)[number] | undefined;
      for (const pattern of patterns) {
        const next = pending.indexOf(pattern.needle, offset);
        if (next >= 0 && next < first) {
          first = next;
          match = pattern;
        }
      }
      if (first > offset) output.push(pending.subarray(offset, first));
      if (!match) {
        offset = first;
        break;
      }
      output.push(match.replacement);
      offset = first + match.needle.length;
    }
    pending = Buffer.from(pending.subarray(offset));
  }

  return new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
      pending = Buffer.concat([pending, chunk]);
      drain(this, false);
      done();
    },
    flush(done: TransformCallback) {
      drain(this, true);
      done();
    },
  });
}
