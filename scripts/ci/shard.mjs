/**
 * Shard k of n (1-based): every n-th item from the k-th, in the list's own order. For the lists CI splits into parallel
 * jobs: the UI gate's smokes (M-3332) and the keyboard suite's cases (M-5935). The shards split the list exactly (each
 * item in one, none twice) and need no table to keep up to date; neighbours go to different shards, so slow items added
 * together spread out. A bad "k/n" throws. No imports: keyboard-suite.mjs runs before `npm ci`.
 */
export function shardOf(items, spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec ?? ""));
  const k = m ? Number(m[1]) : NaN, n = m ? Number(m[2]) : NaN;
  if (!Number.isInteger(k) || !Number.isInteger(n) || n < 1 || n > 16 || k < 1 || k > n) throw new Error(`--shard: "${spec}" is not k/n with 1 ≤ k ≤ n ≤ 16`);
  return items.filter((_, i) => i % n === k - 1);
}
