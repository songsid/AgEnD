/**
 * M-4177 (Prism on #4849): the composer's row changes at a breakpoint (app.css `--composer-line`: 38 px under a mouse, the 44 px
 * tap target on a phone or touch screen; the text's padding follows), but a typed draft's height is written on the box
 * (fitComposerHeight) and was kept when nothing was typed: crossing 899 px left a two-line Hub draft 6 px short (or tall).
 * The box is fitted again when one of COMPOSER_ROW_MEDIA changes — never while an IME composes (M-3206: nothing is written
 * to the box then); the composition's end fits it instead.
 *
 * The real Hub room page over the rooms fixture; matchMedia is a fake whose change the test fires, and the box's measured
 * height is set as the browser would report it for each row (two lines: 2 × 24 + 2 × 7 = 62 on a desk, + 2 × 10 = 68 on a phone).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, composer: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 300) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(!!fn()).toBe(true); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  composer = await import("/assets/chat-composer.js");
  pg.restore();
});
const realES = g.EventSource, realFetch = g.fetch;
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; g.fetch = realFetch; });

/** A matchMedia whose lists the test switches: `set(true)` puts every composer-row query on the touch side and fires change. */
function fakeMedia() {
  const lists = new Map<string, { matches: boolean; media: string; on: Set<() => void>; addEventListener: any; removeEventListener: any }>();
  const mm = (q: string) => {
    if (!lists.has(q)) { const l: any = { matches: false, media: q, on: new Set() }; l.addEventListener = (_: string, f: () => void) => l.on.add(f); l.removeEventListener = (_: string, f: () => void) => l.on.delete(f); lists.set(q, l); }
    return lists.get(q)!;
  };
  const set = (touch: boolean) => { for (const q of composer.COMPOSER_ROW_MEDIA) { const l = mm(q); if (l.matches === touch) continue; l.matches = touch; for (const f of [...l.on]) f(); } };
  const listening = () => composer.COMPOSER_ROW_MEDIA.map((q: string) => mm(q).on.size);
  return { mm, set, listening };
}

async function roomPage(media: ReturnType<typeof fakeMedia>) {
  const fx = createHubRoomsFixture();
  g.fetch = (url: string, init?: any) => fx.fetch(url, init);
  g.EventSource = fx.EventSource;
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-rd", storage: { agend_tour_done: "1" } });
  g.matchMedia = media.mm; if (pg.window) (pg.window as any).matchMedia = media.mm;
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang("en", { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  await until(() => pg.root.querySelector(".hub-room-page .hub-room-composer"));
  const box = pg.root.querySelector(".hub-room-page #msgIn") as any;
  return { pg, box };
}
const DRAFT = "Sample report is ready\nand the second line";
const type = async (box: any, text: string) => { box.value = text; box.selectionStart = text.length; fire(box, "input"); await settle(5); };

describe("M-4177: a typed draft is fitted again when the composer's row changes at a breakpoint", () => {
  it("a two-line Hub draft: 62 px on a desk, 68 px once the row is the touch one, 62 px back again", async () => {
    const media = fakeMedia();
    const { box } = await roomPage(media);
    expect(media.listening().every((n: number) => n >= 1), "the box listens to every composer-row query (the shell's drawer to one of them too)").toBe(true);
    box.scrollHeight = 62; box.clientHeight = 38;
    await type(box, DRAFT);
    expect(box.style.height).toBe("62px");
    box.scrollHeight = 68;                         // the phone row: 10 px padding each side
    media.set(true); await settle(5);
    expect(box.style.height, "fitted to the new row, the draft unchanged").toBe("68px");
    expect(box.value).toBe(DRAFT);
    box.scrollHeight = 62;
    media.set(false); await settle(5);
    expect(box.style.height).toBe("62px");
  });

  it("IME: a breakpoint crossed while composing writes nothing to the box; the composition's end fits it (here, to a shorter row)", async () => {
    const media = fakeMedia();
    const { box } = await roomPage(media);
    media.set(true); await settle(5);              // a phone or touch row first
    box.scrollHeight = 68; box.clientHeight = 38;
    await type(box, DRAFT);
    expect(box.style.height).toBe("68px");
    box.clientHeight = 68;                         // the box is that tall now, as the browser reports it
    fire(box, "compositionstart", { data: "" });
    box.value = DRAFT + "ㄅ"; fire(box, "input", { isComposing: true, inputType: "insertCompositionText", data: "ㄅ" }); await settle(5);
    box.scrollHeight = 62;                         // the desk row: the draft needs 6 px less
    media.set(false); await settle(5);
    expect(box.style.height, "composing: untouched").toBe("68px");
    box.value = DRAFT + "寶";
    fire(box, "compositionend", { data: "寶" }); await settle(5);
    // Adding text only ever grows the box (M-3206); the row's change is what shrinks it, measured at the composition's end.
    expect([box.value, box.style.height]).toEqual([DRAFT + "寶", "62px"]);
  });

  it("an empty box stays one line (no height of its own) across the breakpoint", async () => {
    const media = fakeMedia();
    const { box } = await roomPage(media);
    box.scrollHeight = 44; box.clientHeight = 38;
    media.set(true); await settle(5);
    expect(box.style.height === "" || box.style.height === "auto").toBe(true);
  });
});
