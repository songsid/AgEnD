import { expect, it } from "vitest";
import { tForLocale } from "../src/locale.js";

it.each(["en", "zh-TW"] as const)("%s: contact refusals keep decisions on the request", locale => {
  for (const key of ["contact.refusedEarlier", "contact.refusedUnknown"] as const) {
    const text = tForLocale(locale, key);
    expect(text).toContain(locale === "en" ? "Do not resend" : "請勿重送");
    expect(text).toContain("held_requests: true");
    expect(text).toContain("Fleet ›");
    expect(text).not.toMatch(/Clear retained origin|清除保留/);
  }
  expect(tForLocale(locale, "contactProposal.err_invalid-grant-origin")).toContain("Fleet ›");
});
