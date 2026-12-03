/**
 * M-4051, Prism's review of #4686 (P2 2): the note under Settings → Guests → "Guests may chat" across an upgrade. A tab can
 * hold an older settings-strings.js (Fleet and search import it; the browser hands the same module back to a newer Settings
 * page): a word only the newer copy had would show as its raw key. So the note's words are registered by their one reader,
 * settings-guests.js, and settings-strings.js keeps the older card's words (guestsChat, guestsChatHint).
 *   - The current card with an older dictionary: guestChatNote reads only its own guestsNote.* words, in both languages.
 *   - An older card with the current dictionary: the keys it reads are still there, in both languages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { page, type AppPage } from "./helpers/app-harness.js";

let p: AppPage, i18n: any;
beforeAll(async () => { p = page({ url: "http://127.0.0.1:19280/settings/access" }); i18n = await import("/assets/app-i18n.js"); });
afterAll(() => { i18n.setLang("en", { store: false }); p.restore(); });

const src = (f: string) => readFileSync(join(__dirname, "..", "src", "ui", f), "utf8");
const raw = (s: string) => /^(settings|guestsNote)\.[A-Za-z]+$/.test(s) || /\b(settings|guestsNote)\.[A-Za-z]+\b/.test(s);

describe("M-4051: the guest chat note across an upgrade", () => {
  it("its words live in settings-guests.js only; settings-strings.js never defines them", () => {
    expect([/register\("guestsNote"/.test(src("settings-guests.js")), /guestsChatOn|guestsChatOff|guestsChatNeedsSignIn|guestsNote/.test(src("settings-strings.js"))]).toEqual([true, false]);
    expect(/tn\("guestsChat(On|Off|NeedsSignIn)"\)/.test(src("settings-guests.js")), "the card reads none of them from settings.*").toBe(false);
  });
  it.each(["en", "zh-TW"])("the current card with an older dictionary (%s): every state reads as words, never a raw key", async (lang) => {
    const { guestChatNote } = await import("/ui/js/settings-guests.js");
    i18n.setLang(lang, { store: false });
    try {
      const out: string[] = [];
      for (const chat of [true, false]) for (const enabled of [true, false]) for (const was of [{ chat, enabled }, { chat: !chat, enabled: !enabled }]) {
        const n = guestChatNote({ chat, enabled }, was);
        out.push(n.policy, ...(n.signIn ? [n.signIn] : []));
      }
      expect(out.filter(raw)).toEqual([]);
      expect(out.length).toBeGreaterThan(8);
    } finally { i18n.setLang("en", { store: false }); }
  });
  it.each(["en", "zh-TW"])("an older card with the current dictionary (%s): its guestsChat and guestsChatHint are still there", async (lang) => {
    await import("/ui/js/settings-strings.js");
    i18n.setLang(lang, { store: false });
    try {
      const words = ["settings.guestsChat", "settings.guestsChatHint"].map((k) => i18n.t(k));
      expect(words.filter(raw)).toEqual([]);
    } finally { i18n.setLang("en", { store: false }); }
  });
});
