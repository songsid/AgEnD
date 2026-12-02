import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Who is shown the masked e-mail and the plan is `tier === "admin"` on any listener (src/windows-cli-api.ts accountIdentityVisible; M-3278:
 * the public link's admin session too), not "on the machine that runs
 * AgEnD", and not the "local administrator" of the Windows Runtime computer (who creates profiles). The docs are a security statement, so
 * they must not claim a narrower (or different) audience than the code.
 */
const read = (p: string) => readFileSync(p, "utf8");
const paragraph = (text: string, marker: string) => {
  const start = text.indexOf(marker);
  expect(start, `${marker} is missing`).toBeGreaterThanOrEqual(0);
  const end = text.indexOf("\n", start);
  return text.slice(start, end < 0 ? undefined : end);
};
const WRONG = [/machine that runs AgEnD/i, /executing AgEnD/i, /執行 AgEnD 的那台/, /local administrator/i, /本機管理員/];
// The 2.4.0 section of a changelog: where the entries live once their fragments are assembled.
const release240 = (changelog: string): string => {
  const text = read(changelog);
  const at = text.indexOf("## [2.4.0]");
  expect(at, `${changelog} has a 2.4.0 section`).toBeGreaterThanOrEqual(0);
  return text.slice(at, text.indexOf("\n## [", at + 1));
};
// One entry, selected inside 2.4.0 only; its marker must occur exactly once there.
const entry = (changelog: string, marker: string): string => {
  const section = release240(changelog);
  expect(section.split(marker).length - 1, `${marker} occurs once in 2.4.0`).toBe(1);
  return paragraph(section, marker);
};

describe("the account-identity audience in the docs", () => {
  it("says a fleet admin on the directly reached dashboard, and who is left out, in English", () => {
    const text = paragraph(read("docs/remote-runtime.md"), "**Only a fleet admin's session sees these details**");   // M-3278: over the public link too
    expect(text).toContain("(web-dashboard.md#the-three-ways-in-compared)");
    for (const word of ["this machine", "a LAN", "a tailnet", "your own proxy", "temporary public link", "named tunnel", "M-3278", "guest or read-only", "header token"]) expect(text, word).toContain(word);
    for (const wrong of WRONG) expect(text, String(wrong)).not.toMatch(wrong);
  });
  it("says the same in zh-TW", () => {
    const text = paragraph(read("docs/remote-runtime.zh-TW.md"), "**只有 fleet 管理員的 session 看得到這些詳細資訊**");
    expect(text).toContain("(web-dashboard.zh-TW.md#三種連線方式比較)");
    for (const word of ["這台電腦", "區網", "tailnet", "自己的 proxy", "臨時公開連結", "named tunnel", "M-3278", "guest", "唯讀", "CLI header token"]) expect(text, word).toContain(word);
    for (const wrong of WRONG) expect(text, String(wrong)).not.toMatch(wrong);
  });
  it("links to headings that exist", () => {
    expect(read("docs/web-dashboard.md")).toMatch(/^## The three ways in, compared$/m);
    expect(read("docs/web-dashboard.zh-TW.md")).toMatch(/^## 三種連線方式比較$/m);
  });
  it("keeps the wrong wording out of the changelog fragments and the code the audience is decided in", () => {
    // Before the 2.4.0 assembly each entry is its fragment file; after it, the same line of the 2.4.0 section of the matching changelog.
    const ENTRIES: [string, string, string][] = [
      ["changes/3190-account-identity-followups.md", "docs/CHANGELOG.md", "**The Runtime page's account list (credential "],
      ["changes/3190-account-identity-followups.zh-TW.md", "docs/CHANGELOG.zh-TW.md", "**Runtime 頁的帳號清單（credential"],
      ["changes/3190-account-identity-full-email.md", "docs/CHANGELOG.md", "**Settings → Accounts (and the Runtime page"],
      ["changes/3190-account-identity-full-email.zh-TW.md", "docs/CHANGELOG.zh-TW.md", "**設定 → 帳號（以及 Runtime 頁與"],
    ];
    for (const [file, changelog, marker] of ENTRIES) for (const wrong of WRONG) expect(file.startsWith("changes/") && !existsSync(file) ? entry(changelog, marker) : read(file), `${file} ${wrong}`).not.toMatch(wrong);
    const gate = paragraph(read("src/windows-cli-api.ts"), " * Who may be shown WHICH account");
    expect(gate).not.toMatch(/local administrator/i);
  });
  it("matches what the code decides (M-3278: an admin session on any listener)", () => {
    expect(read("src/windows-cli-api.ts")).toContain('return v.kind === "allow" && v.via === "session" && v.session.tier === "admin";');
    expect(read("src/windows-cli-api.ts")).not.toContain('v.session.surface === "local"');
  });
});
