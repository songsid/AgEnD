import { afterEach, describe, expect, it } from "vitest";
import { hubPolicySavedText } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { createHubMemberExposureApi } from "../src/hub/member/exposure-api.js";

afterEach(() => setLocale("en"));

describe("M-4353: the owner's saved card says how many questions were waiting for the policy", () => {
  it("names the count in both languages, never claims delivery, and stays as it was with none (Prism P2)", () => {
    setLocale("en");
    expect(hubPolicySavedText(0)).toBe("Sharing policy saved.");
    expect(hubPolicySavedText(1)).toBe("Sharing policy saved. 1 question was waiting for it.");
    expect(hubPolicySavedText(3)).toBe("Sharing policy saved. 3 questions were waiting for it.");
    setLocale("zh-TW");
    expect(hubPolicySavedText(0)).toBe("已儲存分享原則。");
    expect(hubPolicySavedText(2)).toBe("已儲存分享原則。有 2 個問題在等這份原則。");
  });
  it("the save returns the count for this share, and a failing release never fails the saved policy", () => {
    const saved = { level: 1, text: "x", version: 1 };
    const store = { saveSharingPolicy: () => saved } as never;
    const seen: string[] = [];
    const api = createHubMemberExposureApi({ store, agents: () => [], afterCommit: async () => null,
      policySaved: id => { seen.push(id); return 2; } });
    const input = { agent: "atlas", exposureId: "e1", consentId: "c1", expectedVersion: 0, level: 1, text: "x" } as never;
    expect(api.saveSharingPolicy!(input, { platform: "web", id: "p" } as never, () => {})).toEqual({ ...saved, waiting: 2 });
    expect(seen).toEqual(["e1"]);
    const failing = createHubMemberExposureApi({ store, agents: () => [], afterCommit: async () => null,
      policySaved: () => { throw Error("link"); } });
    expect(failing.saveSharingPolicy!(input, { platform: "web", id: "p" } as never, () => {})).toEqual({ ...saved, waiting: 0 });
  });
});
