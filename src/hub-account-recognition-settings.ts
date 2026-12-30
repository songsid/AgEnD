/** M-5947: pure Settings policy: importing this while Hub membership is off mounts no Hub code. */
/** The Settings request: `binding` goes with turning it on only. */
export function parseHubAccountRecognition(input: unknown): { enabled: boolean; binding?: string } {
  const v = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {}, keys = Object.keys(v);
  if (v.enabled === false && keys.length === 1) return { enabled: false };
  if (v.enabled === true && keys.length === 2 && typeof v.binding === "string" && /^[0-9a-f]{64}$/.test(v.binding)) return { enabled: true, binding: v.binding };
  throw Error("invalid_hub_account_recognition");
}
