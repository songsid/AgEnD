/**
 * Prism #5128 (M-4386):
 *  - P2: Settings → Apply shows the server's sentence for a long ID it cannot keep (it names the ID and the fix), not
 *    the bare code; any other code is said as before.
 *  - P2: the Configuration editor's own YAML reader keeps an unquoted 16+ digit ID as its text (parseInt rounded it) and
 *    reads a flat flow list item by item, so the request it stages carries the digits as written.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

const ID = "1234567890123456789", ID2 = "1234567890123456780";
const MESSAGE = `The ID 1234567890123456800 in fleet.channels.discord.access.allowed_users is a number too long to keep exactly.`;

describe("Prism #5128 P2: the Configuration editor keeps long IDs as written", () => {
  let p: AppPage;
  beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/settings" }); });
  afterAll(() => p.restore());

  it("an unquoted block or flow list ID is read as its text, and the staged request carries it", async () => {
    const model = await import("/ui/js/settings-model.js");
    const block = model.fromYaml(`channels:\n  - id: main\n    type: discord\n    access:\n      allowed_users:\n        - ${ID}\n        - +${ID2}\n`);
    expect(block.channels[0].access.allowed_users).toEqual([ID, ID2]);
    const flow = model.fromYaml(`channels:\n  - id: main\n    type: discord\n    access:\n      allowed_users: [${ID}, "${ID2}", 'x, y', 42]   # owner\n`);
    expect(flow.channels[0].access.allowed_users).toEqual([ID, ID2, "x, y", 42]);
    expect(model.fromYaml("a: [[1], 2]").a).toBe("[[1], 2]");              // a nested flow is not a list this reader parses
  });

  // Prism #5128 (80734f8a): the editor reads a flat flow list as YAML does, or leaves the text for validation to refuse.
  it.each([
    [`[${ID},]`, [ID]],                                   // a trailing comma ends the list
    ["[ ]", []], ["[]", []],                              // whitespace only: empty
    [`["a\\", b", c]`, ['a", b', "c"]],                 // an escaped quote stays inside its item
    ["['it''s', x]", ["it's", "x"]],
    [`[!!int ${ID}, !!int "12", !!str 5]`, [ID, 12, "5"]],
    ["[http://x, y]", ["http://x", "y"]],
    // Not read: an empty item, an open quote, another tag, a non-decimal !!int, a flow mapping — the text is staged and
    // the settings validation refuses it (an ID list must be a list).
    ["[,]", "[,]"], ["[a,,b]", "[a,,b]"], ['["open, x]', '["open, x]'], ["[!foo x]", "[!foo x]"], ["[!!int 0x1F]", "[!!int 0x1F]"], ["[a: b]", "[a: b]"],
  ])("%s", async (text, expected) => {
    const model = await import("/ui/js/settings-model.js");
    expect(model.fromYaml(`k: ${text}`).k).toEqual(expected);
    const fleet = { channels: [{ id: "main", type: "discord", access: { mode: "locked", allowed_users: [ID] } }], defaults: {}, instances: {} };
    const edited = model.fromYaml(`channels:\n  - id: main\n    type: discord\n    access:\n      mode: locked\n      allowed_users: [${ID}, ${ID2}]\ndefaults: {}\ninstances: {}\n`);
    const requests = model.fullModelRequests(edited, fleet);
    expect(requests.map((r: any) => `${r.method} ${r.url}`)).toEqual(["PUT /api/settings/fleet/channels"]);
    expect(JSON.stringify(requests[0].body)).toContain(`"allowed_users":["${ID}","${ID2}"]`);
  });
});

describe("Prism #5128 P2: Apply says the server's long-ID sentence", () => {
  let p: AppPage;
  let runner: any, settings: any, tr: (k: string, ...a: unknown[]) => string;
  const tn = (k: string, ...a: unknown[]) => tr(`settings.${k}`, ...a);
  let answer: { status: number; body: unknown } = { status: 400, body: {} };

  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/settings" });
    (globalThis as any).fetch = async (path: string, init: { method?: string } = {}) => {
      if (init.method === "PUT" && path === "/api/settings/fleet/channels") return { ok: false, status: answer.status, json: async () => answer.body };
      return { ok: false, status: 404, json: async () => null };
    };
    ({ t: tr } = await import("/assets/app-i18n.js"));
    runner = await import("/ui/js/settings-apply.js");
    settings = await import("/ui/js/panel-settings.js");
  });
  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  beforeEach(async () => { runner.resetOperation(); await p.unmount(); });
  afterEach(async () => { runner.resetOperation(); await p.unmount(); });

  async function applyRefused(body: unknown) {
    answer = { status: 400, body };
    await p.mount(h(settings.SettingsPanel, { route: { panel: "settings", section: "general" }, navKey: "settings:general|1|en" }));
    runner.startOperation([{ label: "PUT fleet/channels", request: { method: "PUT", url: "/api/settings/fleet/channels", body: "[]" } }]);
    await vi.waitFor(() => expect(runner.operationActive()).toBe(false));
    await settle();
    return p.root.querySelector(".s-op") as any;
  }

  it("the failed row and the card's note are the server's sentence", async () => {
    const card = await applyRefused({ error: "unsupported_sensitive_identity", message: MESSAGE });
    expect(card.querySelector(".s-step .note").textContent).toBe(MESSAGE);
    expect(card.textContent).toContain(tn("applyStepFailed", MESSAGE));
    expect(card.textContent).not.toContain("unsupported_sensitive_identity");
  });

  it("the bare code (no sentence), or a sentence on another code, is said as before", async () => {
    let card = await applyRefused({ error: "unsupported_sensitive_identity" });
    expect(card.querySelector(".s-step .note").textContent).toBe(settings.applyErrorText("unsupported_sensitive_identity"));
    await p.unmount(); runner.resetOperation();
    card = await applyRefused({ error: "unsupported_sensitive_effect", message: "anything" });
    expect(card.querySelector(".s-step .note").textContent).toBe(tn("applyError_unsupported_sensitive_effect"));
  });
});
