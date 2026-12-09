/**
 * M-4294: a Settings change's outcome is shown in words in the Fleet's language — its own outcome message, else its
 * state's — never the raw state code (a security Notice once read 「結果：applied」).
 */
import { afterEach, describe, expect, it } from "vitest";
const { settingsOutcomeText } = await import("../src/settings-confirmation.js");
const { setLocale, t } = await import("../src/locale.js") as any;
afterEach(() => setLocale("en"));

const STATES = ["pending", "applying", "applied", "rejected", "expired", "stale", "failed"] as const;

describe("M-4294: outcome words", () => {
  it("its own outcome message wins", () => {
    expect(settingsOutcomeText({ state: "applied", outcome: { message: "Change withdrawn." } })).toBe("Change withdrawn.");
  });
  it("without one, every state reads as words in EN and zh-TW, never its code", () => {
    const want: Record<string, Record<string, string>> = {
      en: { pending: "Waiting for confirmation.", applying: "Settings change is applying.", applied: "Change applied.", rejected: "Change rejected.",
        expired: "Confirmation expired. Review and apply again.", stale: "Settings changed since this request. Review and apply again.",
        failed: "Change could not be applied. Review the configuration and try again." },
      "zh-TW": { pending: "等待確認。", applying: "設定變更正在套用。", applied: "變更已套用。", rejected: "變更已被拒絕。",
        expired: "確認已過期。請重新檢查後再套用。", stale: "提出請求後設定已被修改。請重新檢查後再套用。", failed: "變更無法套用。請檢查設定後再試一次。" },
    };
    for (const lang of ["en", "zh-TW"]) {
      setLocale(lang);
      for (const state of STATES) {
        const text = settingsOutcomeText({ state });
        expect([lang, state, text]).toEqual([lang, state, want[lang]![state]]);
        expect(text).not.toBe(state);
      }
    }
  });
  it("the remote-change Notice fills its outcome from it (zh-TW: no raw code)", () => {
    setLocale("zh-TW");
    const text = t("settings_confirm.remote_notice", "Alex", t("settings_confirm.remote_kind_secret"), "x", settingsOutcomeText({ state: "applied" }));
    expect(text).toContain("結果：變更已套用。");
    expect(text).not.toMatch(/結果：[a-z]/);
  });
});
