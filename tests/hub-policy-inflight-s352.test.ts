import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";

// S-352 F6: one policy offer post in flight per agent, whatever the attempt key does while it is being posted.

const first = { title: "Discuss the release", example: "Ship on Friday.", withholds: "Internal notes" };
const second = { title: "Confirm dates only", example: "Friday.", withholds: "Test results" };
const args = { levels: [first, second] };

afterEach(() => { vi.restoreAllMocks(); });

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }

/** A FleetManager without its constructor: only the state hubPolicyTool reads, and the post itself is held by the test. */
function rig() {
  setLocale("en");
  const fm = Object.create(FleetManager.prototype) as any;
  const view = { exposureId: "exposure", consentId: "consent", policy: null as { version: number } | null, legacy: false };
  const hold = { holdId: "hold", since: 1, expiresAt: Date.now() + 60_000, exposureId: "exposure", consentId: "consent" };
  fm.hubMemberExposureApi = { sharingPolicy: () => view, sharingPolicyHold: () => hold, saveSharingPolicy: vi.fn(() => ({ passedOn: 0 })) };
  fm.hubAnswerTurns = new Map(); fm.hubPolicyAttempts = new Map(); fm.hubPolicyPosting = new Set();
  fm.hubPolicyCards = new Map(); fm.pendingNonceButtons = new Map(); fm.shuttingDown = false;
  fm.hubContactRestricted = () => false;
  fm.remoteCardPlace = () => ({ adapter: {}, adapterId: "telegram-test", chatId: "guild", threadId: "topic" });
  fm.postNonceButtonPromptOrThrow = vi.fn();
  return { fm, view, post: fm.postNonceButtonPromptOrThrow as ReturnType<typeof vi.fn>, offer: () => fm.hubPolicyTool("agent", "offer", args, () => true) as Promise<unknown> };
}

describe("a Hub policy offer in flight", () => {
  it("refuses a second offer for the agent while the first is posting, even though its policy key moved, and frees the agent when the first settles", async () => {
    const r = rig(), held = deferred<string>();
    r.post.mockReturnValueOnce(held.promise).mockResolvedValue("nonce-after");
    const firstCall = r.offer();
    await vi.waitFor(() => expect(r.post).toHaveBeenCalledTimes(1));
    // The policy version moves during the post: a new attempt key, which the old per-attempt flag did not carry.
    r.view.policy = { version: 1 };
    await expect(r.offer()).rejects.toThrow("A sharing policy offer is being posted");
    expect(r.post).toHaveBeenCalledTimes(1);
    held.resolve("nonce-first");
    // The first offer no longer matches the policy it was made for, so it is refused after its post.
    await expect(firstCall).rejects.toThrow("The Hub share or its policy changed");
    expect(r.fm.hubPolicyPosting.has("agent")).toBe(false);
    await expect(r.offer()).resolves.toMatchObject({ status: "posted" });
    expect(r.post).toHaveBeenCalledTimes(2);
  });
});
