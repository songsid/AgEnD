import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../src/locale.js";
import { TIPS } from "../src/tips.js";
import { dashboardLines } from "../src/next-steps.js";
import { LOGIN_REFUSED_MESSAGE, CODE_REQUEST_REFUSED_MESSAGE } from "../src/auth-api.js";
import { WEB_TOKEN_INVALID_MESSAGE } from "../src/web-auth.js";

// Copy/data only: no fleet, backend, adapter, account or process is constructed.
const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const webCopy = (text: string) => { expect(text).toContain("/web"); expect(text).not.toContain("/dashboard"); };
afterEach(() => setLocale("en"));

describe("#1655 advertises /web while keeping the old alias", () => {
  it.each(["en", "zh-TW"] as const)("chat sign-in/revoke copy uses /web (%s)", language => {
    setLocale(language);
    for (const key of ["dashboard.public_general", "dashboard.private_local", "dashboard.private_public", "dashboard.menu_failed",
      "dashboard.private_failed", "web.public_login_notice", "dashboard.code_help", "dashboard.revoked_not_durable",
      "web.login_notice", "web.resend_code", "dashboard.disabled"] as const) webCopy(t(key));
    expect(t("slash.web")).not.toContain("/dashboard");
    expect(t("slash.dashboard")).toContain("/web");
    expect(t("slash.dashboard")).toMatch(/Deprecated|已棄用/);
    expect(t("slash.web").length).toBeLessThanOrEqual(100);
    expect(t("slash.dashboard").length).toBeLessThanOrEqual(100);
  });

  it("all four sign-in tips use the advertised name in both languages", () => {
    for (const id of ["tip-051", "tip-134", "tip-224", "tip-302"]) {
      const tip = TIPS.find(tip => tip.id === id)!;
      webCopy(tip.text_en); webCopy(tip.text_zh);
    }
  });

  it("server refusal and first-run messages use /web", () => {
    for (const text of [LOGIN_REFUSED_MESSAGE, CODE_REQUEST_REFUSED_MESSAGE, WEB_TOKEN_INVALID_MESSAGE,
      dashboardLines(19280)[1]]) webCopy(text);
    for (const file of ["src/setup-i18n.ts", "src/cli.ts", "src/fleet-manager.ts"]) {
      const marker = file.endsWith("setup-i18n.ts") ? "or send /web to your bot"
        : file.endsWith("cli.ts") ? "or /web in your chat channel" : "open it with /web or `agend web`";
      expect(source(file)).toContain(marker);
    }
  });

  it("shared View and chat device-code recovery keep /web; the primary sign-in accepts codes", () => {
    let view: Record<string, Record<string, string>> | undefined;
    runInNewContext(source("src/ui/shared/view-strings.js").replace(/^import .*;$/m, ""), {
      register: (_namespace: string, dictionary: typeof view) => { view = dictionary; },
    });
    webCopy(view!.en.saveHint); webCopy(view!["zh-TW"].saveHint);
    // S-118 deliberately leads with the authenticator, while chat device-code recovery keeps the advertised command.
    const signin = source("src/ui/shared/signin.js").match(/const T = (\{[\s\S]*?\n  \});/);
    expect(signin).not.toBeNull();
    const words = runInNewContext(`(${signin![1]})`) as Record<string, Record<string, string>>;
    webCopy(words.en!.refused!); webCopy(words["zh-TW"]!.refused!);
    const page = source("src/ui/signin.html");
    expect(page).toContain("6-digit"); expect(page).toContain("8-character"); expect(page).not.toContain("/dashboard");
  });

  it.each(["README.md", "README.zh-TW.md", "docs/upgrade-2.2.md", "docs/upgrade-2.2.zh-TW.md",
    "docs/web-dashboard.md", "docs/web-dashboard.zh-TW.md", "docs/use-cases.md", "docs/use-cases.zh-TW.md"])("user walkthrough advertises /web: %s", file => {
    webCopy(source(file));
    if (file.includes("web-dashboard")) expect(source(file)).toContain("action: revoke");
  });

  it.each(["docs/SECURITY.md", "docs/SECURITY.zh-TW.md"])("security sign-in/revoke instructions use /web: %s", file => {
    expect(source(file)).toContain("`/web`");
    expect(source(file)).toContain("`/web revoke`");
    expect(source(file)).not.toContain("`/dashboard");
    expect(source(file)).toContain("health/dashboard"); // prose about the listener, not a chat command
  });

  it("the permission table lists /web with its retained alias", () => {
    expect(source("docs/permissions.md")).toContain("`/web` (`/dashboard` alias)");
  });

  it.each(["docs/commands.md", "docs/command-surface.md", "docs/command-surface.zh-TW.md",
    "docs/reference/features.md", "docs/reference/features.zh-TW.md", "docs/reference/cli.md", "docs/reference/cli.zh-TW.md"])("reference table puts /web before its retained alias: %s", file => {
    const rows = source(file).split("\n").filter(line => /^\|/.test(line) && line.includes("`/dashboard`"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatch(/^\| (?:🔒 )?`\/web` \(`\/dashboard`(?: alias| 別名)?\) \|/);
  });
});
