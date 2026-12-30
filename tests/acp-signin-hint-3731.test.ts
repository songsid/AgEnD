/**
 * #3731: an ACP instance whose CLI is not signed in says where to sign in on THIS host:
 * - Settings → AI accounts & keys (Connect or Reconnect on the default account under the UI product heading) when the dashboard can sign it in;
 * - for Antigravity when the dashboard button is unavailable or probe fails: update agy or sign in on the AgEnD computer with `agy`, never `/login` (chat declines it);
 * - for Grok when the dashboard cannot connect it: chat `/login grok` (supported by LOGIN_FLOWS) or a terminal / `grok login` on the host.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const fleet = (targets: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), "agend-3731-hint-")); dirs.push(dir);
  const fm = new FleetManager(dir);
  vi.spyOn(fm, "backendSignInTargets").mockImplementation(() => { if (targets instanceof Error) throw targets; return targets as never; });
  return fm;
};

describe("FleetManager.signInHint — Antigravity (agy)", () => {
  it.each(["not_signed_in", "usable"] as const)("points to Connect or Reconnect on the default Antigravity account in Settings → AI accounts & keys when state is %s and signIn is true", (state) => {
    const fm = fleet([{ backend: "antigravity", state, signIn: true }]);
    const hint = fm.signInHint("antigravity", "agy");
    expect(hint).toBe("Press Connect or Reconnect on the default Antigravity account in Settings → AI accounts & keys, then restart the instance.");
    expect(hint).not.toContain("next to agy");
    expect(hint).not.toContain("/login");
  });

  it("when signIn is false, the probe fails, the list is empty, or only a named account has signIn: guides to Connect/Reconnect if shown, else update agy or run `agy` on the host — never `/login`", () => {
    const cases: unknown[] = [
      [{ backend: "antigravity", state: "not_signed_in", signIn: false, hostCommand: "agy" }],
      [{ backend: "antigravity", state: "usable", signIn: false }],
      [],
      [{ backend: "antigravity", profile: "work", state: "usable", signIn: true }],
      new Error("probe failed"),
    ];
    for (const targets of cases) {
      const hint = fleet(targets).signInHint("antigravity", "agy");
      expect(hint).toContain("default Antigravity account in Settings → AI accounts & keys");
      expect(hint).toContain("Connect or Reconnect");
      expect(hint).toContain("update agy to 1.5.0 or newer");
      expect(hint).toContain("sign in on the AgEnD computer with `agy`");
      expect(hint).not.toContain("/login");
      expect(hint).not.toContain("next to agy");
    }
  });
});

describe("FleetManager.signInHint — Grok (grok)", () => {
  it.each(["not_signed_in", "usable"] as const)("points to Connect or Reconnect on the default Grok account in Settings → AI accounts & keys when state is %s and signIn is true", (state) => {
    const fm = fleet([{ backend: "grok", state, signIn: true }]);
    const hint = fm.signInHint("grok", "grok");
    expect(hint).toBe("Press Connect or Reconnect on the default Grok account in Settings → AI accounts & keys, then restart the instance.");
  });

  it("when signIn is false, the probe fails, the list is empty, or only a named account has signIn: offers `/login grok` and terminal / host `grok login`", () => {
    const cases: unknown[] = [
      [{ backend: "grok", state: "usable", signIn: false }],
      [],
      [{ backend: "grok", profile: "work", state: "usable", signIn: true }],
      new Error("probe failed"),
    ];
    for (const targets of cases) {
      const hint = fleet(targets).signInHint("grok", "grok");
      expect(hint).toContain("The dashboard cannot connect Grok on the AgEnD computer");
      expect(hint).toContain("`/login grok`");
      expect(hint).toContain("`grok login`");
      expect(hint).not.toContain("Settings → AI accounts & keys");
    }
  });
});
