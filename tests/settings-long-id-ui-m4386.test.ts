/**
 * Prism #5128 (M-4386):
 *  - P2: Settings → Apply shows the server's sentence for a long ID it cannot keep (it names the ID and the fix), not
 *    the bare code; any other code is said as before.
 *  - P2: the Configuration editor's own YAML reader keeps an unquoted 16+ digit ID as its text (parseInt rounded it) and
 *    reads a flat flow list item by item, so the request it stages carries the digits as written.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { loadYamlKeepingIds } from "../src/yaml-id-safe.js";

const ID = "1234567890123456789", ID2 = "1234567890123456780";
const MESSAGE = `The ID 1234567890123456800 in fleet.channels.discord.access.allowed_users is a number too long to keep exactly.`;

describe("Prism #5128 P2: the Configuration editor reads a value as fleet.yaml's loader does, or refuses the edit", () => {
  let p: AppPage, model: any;
  beforeAll(async () => { p = page({ url: "http://127.0.0.1:19280/settings" }); model = await import("/ui/js/settings-model.js"); });
  afterAll(() => p.restore());

  it("an unquoted block or flow list ID is read as its text, and the staged request carries it", () => {
    const block = model.fromYaml(`channels:\n  - id: main\n    type: discord\n    access:\n      allowed_users:\n        - ${ID}\n        - +${ID2}\n`);
    expect(block.channels[0].access.allowed_users).toEqual([ID, ID2]);
    const fleet = { channels: [{ id: "main", type: "discord", access: { mode: "locked", allowed_users: [ID] } }], defaults: {}, instances: {} };
    const edited = model.fromYaml(`channels:\n  - id: main\n    type: discord\n    access:\n      mode: locked\n      allowed_users: [${ID}, ${ID2}]   # owner\ndefaults: {}\ninstances: {}\n`);
    const requests = model.fullModelRequests(edited, fleet);
    expect(requests.map((r: any) => `${r.method} ${r.url}`)).toEqual(["PUT /api/settings/fleet/channels"]);
    expect(JSON.stringify(requests[0].body)).toContain(`"allowed_users":["${ID}","${ID2}"]`);
  });

  // Prism #5128 (77c8c03f): every value the editor reads is what loadYamlKeepingIds reads from the same text.
  it.each([
    `[${ID},]`, "[ ]", "[]", `["a\\", b", c]`, "['it''s', x]", `[!!int ${ID}, !!int "12", !!str 5]`, "[!!int +12]", "[!!int 0x1F]",
    "[http://x, y]", `["\\u0031234567890123456789"]`, `["\\x31\\t"]`, `"\\U0001F600"`, `+${ID}`, `-${ID}`, "+12", "012", "0o17", "0x1F",
    "-0x1F", "0b101", "1_000", "1e3", ".5", "1.", "True", "NULL", "~", "12abc", "x # comment", `"a\\" # not a comment"`, "!!int +12", "!!str 012",
    `[${ID}, "${ID2}", 'x, y', 42]`,
  ])("%s", (text) => {
    expect(model.fromYaml(`k: ${text}`).k).toEqual((loadYamlKeepingIds(`k: ${text}`) as any).k);
  });

  it.each(["[,]", "[a,,b]", '["open, x]', "'open", "[!foo x]", "[a: b]", "[1, [2]]", "{a: 1}", "&a x", "*a", "2001-12-14", ".inf", ".NaN",
    `"\\q"`, `"\\u00"`, "!!int 1.5"])("%s is refused before anything is staged", (text) => {
    expect(() => model.fromYaml(`k: ${text}`)).toThrow(model.UnsupportedYaml);
  });

  // Prism #5128 (d024be97): whitespace as YAML trims it, and no document read only in part.
  it.each([
    ["a trailing no-break space stays in a flow item", `k: [${ID}\u00a0]\n`],
    ["a trailing no-break space stays in a block item", `k:\n  - ${ID}\u00a0\n`],
    ["a # with no space before it is part of the value", "k:\n  - 123#x\n"],
    ["a # after a space starts a comment", "k:\n  - 123 #x\n"],
  ])("%s, as the loader reads it", (_name, doc) => {
    expect(model.fromYaml(doc)).toEqual(loadYamlKeepingIds(doc));
  });
  it.each([
    ["an indented continuation of a list ID", `k:\n  - ${ID}\n    01\n  - 42\n`],
    ["a line that is not a key", "a: 1\nbogus\n"],
  ])("%s is refused before anything is staged", (_name, doc) => {
    expect(() => model.fromYaml(doc)).toThrow(model.UnsupportedYaml);
  });

  it("a string the reader would read as something else is written in quotes, so the editor's text reads back the same", () => {
    const fleet = { channels: [{ id: "main", type: "discord", access: { mode: "locked", allowed_users: [ID, "+12", "0x1F", "1e3", "True", "2001-12-14", "x"] } }], defaults: {}, instances: {} };
    expect(model.fullModelRequests(model.fromYaml(model.toYaml(model.fleetModel(fleet))), fleet)).toEqual([]);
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
