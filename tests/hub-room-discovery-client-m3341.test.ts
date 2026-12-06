import { expect, it, vi } from "vitest";
// @ts-expect-error browser module
import { createHubWebClient } from "../src/ui/hub-client.js";
const response = (status: number, body: unknown) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => body });
function fixture() {
  let csrf = "scope-one", feature = true, reply = async () => response(200, { candidates: [], findable: false });
  const fetch = vi.fn(async (path: string, input: any = {}) => path === "/hub/v1/session" ? response(200, { signedIn: input.method !== "DELETE", csrf, features: feature ? ["room-agent-discovery-v1"] : [] }) : reply());
  return { c: createHubWebClient({ fetchImpl: fetch }), fetch, legacy: () => { feature = false; }, retire: () => { csrf = "scope-two"; }, answer: (fn: typeof reply) => { reply = fn; } };
}
it("requests discovery only for a supported session's agent picker, not person pickers or older Hubs", async () => {
  const f = fixture(); await f.c.session(); await f.c.roomCandidates("Example", "agent");
  expect(f.fetch.mock.calls.at(-1)?.[0]).toContain("discovery=1");
  await f.c.roomCandidates("Example", "person"); expect(f.fetch.mock.calls.at(-1)?.[0]).not.toContain("discovery=");
  f.legacy(); await f.c.session(); await f.c.roomCandidates("Example", "agent");
  expect(f.fetch.mock.calls.at(-1)?.[0]).not.toContain("discovery=");
});
