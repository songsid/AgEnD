/**
 * S-1555: selecting text in a dialog's field and releasing the mouse outside the dialog closed it and lost the input: the
 * browser sends that click to the <dialog> itself. Only a press that begins and ends on the dark area closes a dialog.
 * The events are the ones a browser fires: pointerdown where the press began, pointerup where it ended, and the click on
 * the nearest element both share.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let p: AppPage;
beforeEach(() => { p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); });
afterEach(async () => { await p.unmount(); p.restore(); });

/** A mouse press on `from`, released on `to`; `between` runs while the button is down. */
async function drag(from: any, to: any, between: () => unknown = () => {}) {
  fire(from, "pointerdown", { isPrimary: true, button: 0 }); await between(); fire(to, "pointerup", { isPrimary: true, button: 0 });
  let shared = from; while (shared && !shared.contains(to)) shared = shared.parentNode;
  fire(shared, "click", { button: 0 }); await settle(3);
}

/** Every dialog of the app that closes on its dark area: how to open it, and something inside it to press on. */
const dialogs: Record<string, (onClose: () => void) => Promise<{ dialog: any; inside: any; redraw?: () => Promise<void> }>> = {
  "Send a secret": async onClose => {
    const m = await import("/ui/js/agent-secrets.js" as string), draw = () => p.mount(h(m.SecretDialog, { instance: "atlas", onClose: () => onClose() }));
    await draw(); await settle(4); const dialog = p.root.querySelector("dialog.dlg"); return { dialog, inside: dialog.querySelector("input"), redraw: async () => { await draw(); await settle(3); } };
  },
  "the shared dialog": async onClose => {
    const m = await import("/assets/ui-dialog.js" as string), draw = () => p.mount(h(m.Dialog, { title: "Agent", onClose: () => onClose() }, h("input", { id: "f" })));
    await draw(); await settle(4); const dialog = p.root.querySelector("dialog.dlg"); return { dialog, inside: dialog.querySelector("#f"), redraw: async () => { await draw(); await settle(3); } };
  },
  "search": async onClose => {
    const m = await import("/ui/js/search-dialog.js" as string), draw = () => p.mount(h(m.SearchDialog, { preset: {}, onClose: () => onClose() }));
    await draw(); await settle(4); const dialog = p.root.querySelector("dialog.search-dlg"); return { dialog, inside: dialog.querySelector("input"), redraw: async () => { await draw(); await settle(3); } };
  },
  "the Hub's search": async onClose => {
    const m = await import("/ui/js/hub-room-search.js" as string), draw = () => p.mount(h(m.RoomSearch, { client: {}, rooms: [], openRoom() {}, openHit() {}, onClose: () => onClose() }));
    await draw(); await settle(4); const dialog = p.root.querySelector("dialog.hub-search-dlg"); return { dialog, inside: dialog.querySelector("input"), redraw: async () => { await draw(); await settle(3); } };
  },
  "the picture viewer": async onClose => {
    const m = await import("/assets/image-lightbox.js" as string), a = p.document.createElement("a"); a.setAttribute("href", "/ui/file/0123456789abcdef0123456789abcdef"); p.document.body.append(a);
    await p.mount(h(m.LightboxHost, {})); expect(m.openLightbox([a], a)).toBe(true); await settle(6);
    const off = m.lightboxStore.subscribe(() => { if (!m.lightboxStore.get().open) { off(); onClose(); } });
    const dialog = p.document.querySelector("dialog.lb")!; return { dialog, inside: dialog.querySelector("button") };
  },
};

describe.each(Object.keys(dialogs))("%s", name => {
  it("stays open when a press that began inside ends on the dark area, also when it redraws meanwhile", async () => {
    const onClose = vi.fn(), d = await dialogs[name]!(onClose);
    await drag(d.inside, d.dialog); expect(onClose).not.toHaveBeenCalled();
    if (d.redraw) { await drag(d.inside, d.dialog, d.redraw); expect(onClose).not.toHaveBeenCalled(); }
  });
  it("stays open when a press on the dark area ends inside", async () => {
    const onClose = vi.fn(), d = await dialogs[name]!(onClose);
    await drag(d.dialog, d.inside); expect(onClose).not.toHaveBeenCalled();
  });
  it("closes, once, on a press that begins and ends on the dark area, also right after a drag that didn't", async () => {
    const onClose = vi.fn(), d = await dialogs[name]!(onClose);
    await drag(d.inside, d.dialog); await drag(d.dialog, d.dialog, d.redraw); expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it("what was typed is still there after the drag: the name, and the value, which closing wipes", async () => {
  const onClose = vi.fn(), d = await dialogs["Send a secret"]!(onClose), fields = () => [...p.root.querySelectorAll("dialog.dlg input, dialog.dlg textarea")].filter((x: any) => !["radio", "checkbox"].includes(x.getAttribute("type"))) as any[];
  const typed = ["EXAMPLE_NAME", "made-up value"]; expect(fields()).toHaveLength(2);
  for (const [i, words] of typed.entries()) { fields()[i].value = words; fire(fields()[i], "input"); await settle(3); }
  for (const field of fields()) await drag(field, d.dialog);
  expect(fields().map(f => f.value)).toEqual(typed); expect(onClose).not.toHaveBeenCalled();
});

it("a busy dialog stays open on its dark area; a click with no press seen closes, as before; a second finger changes nothing", async () => {
  const m = await import("/assets/ui-dialog.js" as string), onClose = vi.fn();
  await p.mount(h(m.Dialog, { title: "Agent", busy: true, onClose })); await settle(4); let dialog: any = p.root.querySelector("dialog.dlg");
  await drag(dialog, dialog); expect(onClose).not.toHaveBeenCalled();
  await p.mount(h(m.Dialog, { title: "Agent", onClose }, h("input", { id: "f" }))); await settle(4); dialog = p.root.querySelector("dialog.dlg");
  await drag(dialog.querySelector("#f"), dialog, () => { fire(dialog, "pointerdown", { isPrimary: false }); }); expect(onClose).not.toHaveBeenCalled();
  fire(dialog, "click"); expect(onClose).toHaveBeenCalledTimes(1);
});

it("every dialog leaves this to backdrop-press.js: none compares a click's target with its own <dialog>", () => {
  const ui = join(import.meta.dirname, "..", "src", "ui"), own: string[] = [];
  for (const f of readdirSync(ui, { recursive: true }) as string[]) if (/\.js$/.test(f) && !/backdrop-press\.js$|vendor/.test(f)) {
    const s = readFileSync(join(ui, f), "utf8");
    if (/showModal\(/.test(s) && /\b(?:e|ev|event)\.target\s*===?\s*(?:d|dlg|dialog|ref\.current|sheet\.current|(?:e|ev|event)\.currentTarget)\b|\.currentTarget\s*===?\s*(?:e|ev|event)\.target\b/.test(s)) own.push(f);
  }
  expect(own).toEqual([]);
});
