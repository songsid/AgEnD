/** Pure validation only. The caller must freshly select the exact body on every call. */
export function createHubHeadDecode(decode: (raw: string, id: string) => number, now: () => number = () => performance.now()) {
  let slot: Readonly<{ raw: string; id: string; revision: number; insertedAt: number }> | undefined;
  let closed = false;
  return {
    revision(raw: string, id: string): number {
      const at = now();
      // Age is non-sliding hygiene, never an authority bound: exact fresh bytes establish freshness.
      if (!closed && slot?.raw === raw && slot.id === id && at >= slot.insertedAt && at - slot.insertedAt < 120_000) return slot.revision;
      slot = undefined; // Neither a failure nor an older success survives a failed replacement.
      const revision = decode(raw, id);
      if (!closed) slot = Object.freeze({ raw, id, revision, insertedAt: at });
      return revision;
    },
    clear(): void { slot = undefined; },
    close(): void { slot = undefined; closed = true; },
  };
}
