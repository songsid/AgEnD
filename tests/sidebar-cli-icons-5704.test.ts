import { expect, it, vi } from "vitest";
import { h, page, settle } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

it("Look stages each list icon independently, discards, saves and follows host changes (#5704)", async () => {
  const p = page({ storage: { agend_lang: "en", agend_prefs_synced: "1" } });
  const items = [
    { name: "alpha", display_name: "Alpha", backend: "codex", status: "running" },
    { name: "beta", display_name: "Beta", backend: "claude-code", status: "running" },
  ];
  const values: Record<string, unknown> = { "nav.density": "detailed" };
  let rev = 1;
  p.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev, values }));
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, options: any = {}) => {
    if (path === "/ui/owner-css/state") return { ok: true, json: async () => ({ assets: [], versions: [], limits: {} }) };
    if (path === "/ui/prefs" && options.body) {
      const patch = JSON.parse(options.body).set;
      writes.push(patch);
      Object.assign(values, patch);
      rev++;
    }
    return { ok: true, status: 200, json: async () => path === "/ui/prefs" ? { rev, values: { ...values } } : {} };
  });
  const prefs = await import("/assets/app-prefs.js");
  const nav = await import("/assets/instance-nav.js");
  const { AppearanceSection } = await import("/ui/js/settings-appearance.js");
  const release = prefs.holdPrefs();
  try {
    await p.mount(h("div", {}, h(AppearanceSection, {}),
      h(nav.InstanceNav, { route: { panel: "chat", instance: "alpha" }, items }),
      h("div", { id: "outside" }, h(nav.InstanceAvatar, { it: items[0], cli: true }))));
    await settle(6);
    const toggle = (place: string) => p.root.querySelector("#look-cli-" + place) as any;
    const change = async (place: string, checked: boolean) => {
      const el = toggle(place);
      el.checked = checked;
      fire(el, "change");
      await settle(4);
    };
    const count = (selector: string) => p.root.querySelectorAll(".inst-nav " + selector).length;
    expect([toggle("avatar").checked, toggle("compact").checked]).toEqual([true, false]);   // M-5731: never touched, the compact list has none
    for (const place of ["avatar", "compact"]) {
      expect(toggle(place).closest("label.s-look-toggle-line")).toBeTruthy();
    }
    expect(count(".av-cli")).toBe(2);
    await change("avatar", false);
    expect(count(".av-cli")).toBe(0);
    expect(count(".av")).toBe(2);
    expect(p.root.querySelector("#outside .av-cli")).toBeTruthy();
    nav.setSidebarDensity("compact"); await settle();
    expect(count(".inst-cli")).toBe(0);
    await change("compact", true);
    expect(count(".inst-cli")).toBe(2);
    expect(count(".inst-name")).toBe(2);
    expect(writes).toEqual([]);
    prefs.discardHeldPrefs(); await settle(4);
    expect(count(".av-cli")).toBe(2);
    expect(toggle("compact").checked).toBe(false);
    await change("compact", true);
    expect(count(".av-cli")).toBe(2);
    await prefs.savePrefsHeld();
    expect(writes).toEqual([{ "nav.compactCli": true }]);
    values["nav.density"] = "compact"; rev++;
    await prefs.refresh(); await settle(4);
    expect(count(".inst-cli"), "saved on: stays on").toBe(2);
    for (const [stored, shown] of [[false, 0], [true, 2], [undefined, 0]] as const) {   // off (saved before M-5731), on, never touched
      if (stored === undefined) delete values["nav.compactCli"]; else values["nav.compactCli"] = stored;
      rev++; await prefs.refresh(); await settle(4);
      expect([stored, count(".inst-cli"), toggle("compact").checked]).toEqual([stored, shown, shown === 2]);
    }
    await change("avatar", false);
    await prefs.savePrefsHeld();
    expect(writes.at(-1)).toEqual({ "nav.avatarCli": false });
  } finally {
    release(); await p.unmount(); p.restore(); vi.unstubAllGlobals();
  }
});
