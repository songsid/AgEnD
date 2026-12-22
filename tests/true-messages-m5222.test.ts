/**
 * M-5222 (M-5203 M9, M10, M13, M15, M18): messages that promised something the product does not do. Each now says what is
 * true, in both languages; nothing new was built.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { page, type AppPage } from "./helpers/app-harness.js";

let p: AppPage, i18n: any, join: any, joinStrings: any, one: any;
beforeAll(async () => {
  p = page({ storage: { agend_lang: "en" } });
  i18n = await import("/assets/app-i18n.js");
  join = await import("/ui/js/hub-company-join.js");
  joinStrings = await import("/ui/js/hub-company-join-strings.js");
  one = await import("/ui/js/hub-join-one-strings.js");
});
afterAll(() => { p.restore(); });
const src = (f: string) => readFileSync(`src/ui/${f}`, "utf8");

describe("M-5222: true messages", () => {
  it("M13: a refused invitee hears the invitation may have expired; an administrator's own refusals do not say it", () => {
    for (const said of [join.approveError({ code: "denied" }), one.waitingMessage("denied"), one.reasonMessage({ reason: "denied" })])
      expect(said).toContain("If you used an invitation, it may have expired (it works for 10 minutes).");
    expect(joinStrings.joinError("denied")).not.toContain("invitation");
    expect(joinStrings.hj("inviteLead")).toContain("it expires 10 minutes after you create it");
    expect(src("hub-company-join-strings.js")).toContain("建立後 10 分鐘內有效");
  });
  it("M13: the 10 minutes the page names are the invitation's own", () => {
    expect(readFileSync("src/hub/join/service.ts", "utf8")).toContain("createdAt: now, expiresAt: now + 600_000");
  });
  it("M15: the address-change page asks the administrator to tell the owners; it promises no notice", () => {
    const s = src("settings-hub-member-address.js");
    expect(s).toContain("so let their owners know."); expect(s).toContain("請通知它們的擁有者。");
    expect(s).not.toMatch(/owners get a notice|擁有者會收到通知/);
  });
  it("M18: no page sends a person to /login for a CLI that is not signed in; they name AI accounts & keys", () => {
    const fleet = src("panel-fleet.js"), settings = src("settings-strings.js"), chat = src("shared/chat-strings.js");
    for (const line of [...fleet.matchAll(/notSignedIn: "[^"]*"/g), ...settings.matchAll(/backendNotSignedIn: "[^"]*"/g), ...chat.matchAll(/sendFailure_wake_credentials: "[^"]*"/g)].map(m => m[0])) {
      expect(line).not.toContain("/login"); expect(line).toMatch(/AI accounts & keys|AI 帳號與金鑰/);
    }
  });
  it("M18: a paired computer's CLI is never sent to AI accounts & keys, where it may have no row (Codex on Windows)", () => {
    const fleet = src("panel-fleet.js");
    expect(fleet).toContain('cli.authenticated === false ? t("fleet.nativeNotSignedIn")');
    expect([...fleet.matchAll(/nativeNotSignedIn: "([^"]*)"/g)].map(m => m[1])).toEqual(["(not signed in — sign in on that computer)", "（未登入，請在那台電腦上登入）"]);
  });
  it("M9: the held message names the buttons as the page labels them, in both languages", () => {
    const words = src("hub-company-join-strings.js"), held = [...src("hub-join-one-strings.js").matchAll(/E11Held: "([^"]*)"/g)].map(m => m[1]!);
    const labels = ["resume", "stop"].map(k => [...words.matchAll(new RegExp(`\\b${k}: "([^"]*)"`, "g"))].map(m => m[1]!));
    expect(held).toHaveLength(2);
    held.forEach((text, i) => { for (const label of labels) expect(text).toContain(label[i]); });
  });
  it("M10: Effective settings points to fleet.yaml, not to an editor that writes none of these; the partial download is not named fleet.yaml", () => {
    const panel = src("panel-settings.js"), layout = src("settings-layout.js");
    expect(layout).toContain("edit fleet.yaml on the AgEnD computer"); expect(layout).not.toContain("revGoEditor");
    expect(panel).not.toContain("revGoEditor"); expect(panel).not.toContain('a.download = "fleet.yaml"');
  });
  it("the Show thinking hint does not name the Log, which never shows it", () => {
    for (const hint of [...src("settings-layout.js").matchAll(/"revDashboardHint_thinking": "[^"]*"/g)].map(m => m[0])) expect(hint).not.toMatch(/the Log|紀錄分頁/);
    expect(src("panel-log.js")).not.toMatch(/thinking: *"1"/);
  });
});
