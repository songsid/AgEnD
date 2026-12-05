/**
 * Hub UX U3 (spec 1.4, A-L14): one vocabulary. Every string the listed UI modules register is read from the source
 * (tests/helpers/ui-dictionaries.ts — nothing executed, nothing skipped) and checked against the banned terms:
 *   zh: 配對, 連線, 公開, 公司帳號 / 公司目錄 / 公司群組 / 公司連結 / 公司登入 / 公司 email / 公司密碼 / 同仁 / 同事 (M-4040: 組織… / 成員 now), 手動配對碼, 一次性配對碼, 同仁連線連結
 *   EN: pair, exposure, expose, organisation, "Hub admin", "one-time / manual pairing code"
 * Allowed: the legacy path's own name — 配對碼 / "pairing code(s)" (the 1.4 table), network-connection phrases (網路連線,
 * 目錄連線, 服務連線, 測試連線, 重新連線, 連線中斷, 離線), and 配對 / pair inside the pairing-code path's own keys, named below.
 */
import { describe, expect, it } from "vitest";
import { uiDictionaries, type UiString } from "./helpers/ui-dictionaries.js";
import { ALL, MODULES, PAIRING_CODE_KEYS, SHARED, offences } from "./helpers/hub-vocabulary.js";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pairingSummary } from "../src/hub-pairing-summary.js";

describe("U3: one vocabulary across the Hub and Fleet Hub strings (A-L14)", () => {
  it.each(ALL)("%s: every value is read, no banned term outside the pairing-code path (the spec's modules: more than zero keys)", (file) => {
    const d = uiDictionaries(file);
    expect(d.unread).toEqual([]);
    if (MODULES.includes(file)) expect(d.strings.length).toBeGreaterThan(0);
    const bad = d.strings.flatMap((s) => offences(s).map((o) => `${s.ns}.${s.key} [${s.lang}] "${o}": ${s.text}`));
    expect(bad).toEqual([]);
  });
  it.each(SHARED)("$file: its Hub keys (the Settings confirmation of a Hub change, the access overview's Hub row) — none skipped, no banned term", ({ file, hub }) => {
    const d = uiDictionaries(file);
    expect(d.unread).toEqual([]);
    const mine = d.strings.filter(hub);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.flatMap((s) => offences(s).map((o) => `${s.ns}.${s.key} [${s.lang}] "${o}": ${s.text}`))).toEqual([]);
  });
  it("the server's own English copy of those confirmation lines (hub-pairing-summary.ts) follows the same words", () => {
    const hub = { hubId: "h1", memberOrigin: "https://a.test", webOrigin: "https://w.test", fingerprint: { kind: "hub-key", digest: "f".repeat(64) } };
    const lines = [
      ...pairingSummary("connect", { address: "https://a.test", code: "abcdef012345" }, { state: "unpaired" } as never).summary.map((t) => ["hub.pairing.summary.connect", t]),
      ...pairingSummary("disconnect", { hubId: "h1", binding: "b".repeat(64) }, { state: "paired", hub, link: "online" } as never, { hubId: "h1", binding: "b".repeat(64) }).summary.map((t) => ["hub.pairing.summary.disconnect", t]),
    ];
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.flatMap(([key, t]) => offences({ file: "src/hub-pairing-summary.ts", ns: "pendingSummary", lang: "en", key, text: t }).map((o) => `${o}: ${t}`))).toEqual([]);
  });
  it("#3700 r1: a dictionary the reader cannot read is reported, never skipped — each shape", () => {
    const dir = mkdtempSync(join(tmpdir(), "u3-dict-")), f = join(dir, "x.js");
    try {
      writeFileSync(f, [
        'const NS = "n", words = {}, extra = {}, name = "x";',
        'register(NS, { en: { a: "fine" } });',                       // a namespace that is not a literal
        'register("n2", words);',                                     // a dictionary that is not an object literal
        'register("n3", { ...extra, en: { a: "fine" } });',           // a spread language entry
        'register("n4", { en: { a: name, ...extra, b: `x${name}` } });', // an identifier, a spread, a template with a value
      ].join("\n"));
      const d = uiDictionaries(f);
      expect(d.unread).toEqual([
        `${f}: register() with a namespace that is not a literal string`,
        `${f}: n2: register() with a dictionary that is not an object literal`,
        `${f}: n3: a language entry that is not an object`,
        `${f}: n4.en.a`, `${f}: n4.en.?`, `${f}: n4.en.b`,
      ]);
      expect(d.strings.map((s) => `${s.ns}.${s.lang}.${s.key}`)).toEqual(["n3.en.a"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("#4677 review: the Hub setup text (agend hub init, src/hub/init/text.ts) uses the same words — no banned term in either language", () => {
    const src = readFileSync("src/hub/init/text.ts", "utf8"), cut = src.indexOf("const zhTW");
    expect(cut).toBeGreaterThan(0);
    const literals = (part: string) => [...part.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
    const bad = [["en", src.slice(0, cut)], ["zh-TW", src.slice(cut)]].flatMap(([lang, part]) => literals(part!)
      .filter((text) => /company|colleague|organisation|公司|同仁|同事/i.test(text))
      .flatMap((text) => offences({ file: "src/hub/init/text.ts", ns: "hubInit", lang: lang!, key: "text", text }).filter((o) => !/^(pair|配對|連線|公開)$/i.test(o)).map((o) => `[${lang}] "${o}": ${text.slice(0, 80)}`)));
    expect(bad).toEqual([]);
    expect(literals(src.slice(cut)).some((t) => t.includes("成員的瀏覽器"))).toBe(true);           // the control reads the file it names
  });
  it("the allow-list names only keys that exist (no stale entry hides nothing)", () => {
    const keys = new Set([...ALL, ...SHARED.map((x) => x.file)].flatMap((f) => uiDictionaries(f).strings.map((s) => `${s.ns}.${s.key}`)));
    expect([...PAIRING_CODE_KEYS].filter((k) => !keys.has(k))).toEqual([]);
  });
  it("A-L14: the gate fires when a banned term is put back — each class once", () => {
    const s = (lang: string, text: string, key = "anything"): UiString => ({ file: "x", ns: "hub", lang, key, text });
    expect(offences(s("zh-TW", "我的公開 Agent"))).toEqual(["公開"]);
    expect(offences(s("zh-TW", "請使用公司帳號登入。"))).toEqual(["公司帳號"]);
    expect(offences(s("zh-TW", "請使用組織帳號登入。"))).toEqual([]);                         // M-4040: the user's word
    expect(offences(s("en", "Sign in with company account"))).toEqual(["company account"]);
    expect(offences(s("en", "Let colleagues join"))).toEqual(["colleagues"]);
    // #4677 review P3: every company phrase M-4040 replaced, each once, and its organization form passes.
    for (const [old, now] of [["公司目錄中的任何人", "組織目錄中的任何人"], ["一個公司群組", "一個組織群組"], ["複製公司連結", "複製組織連結"], ["公司登入名稱", "組織登入名稱"],
      ["可以用公司 email 登入", "可以用組織 email 登入"], ["不會要求公司密碼", "不會要求組織密碼"], ["請同事授權給你", "請成員授權給你"]]) {
      expect(offences(s("zh-TW", old)), old).toHaveLength(1); expect(offences(s("zh-TW", now)), now).toEqual([]);
    }
    for (const [old, now] of [["Anyone in the company directory", "Anyone in the organization directory"], ["Search the company directories", "Search the organization directories"],
      ["One company group", "One organization group"], ["Copy company link", "Copy organization link"], ["Company sign-in name", "Organization sign-in name"],
      ["Use your company email", "Use your organization email"], ["your company password", "your organization password"], ["company accounts", "organization accounts"]]) {
      expect(offences(s("en", old)), old).toHaveLength(1); expect(offences(s("en", now)), now).toEqual([]);
    }
    expect(offences(s("zh-TW", "已配對的 Fleet"))).toEqual(["配對"]);
    expect(offences(s("zh-TW", "連線到 Hub"))).toEqual(["連線"]);
    expect(offences(s("zh-TW", "請輸入手動配對碼"))).toEqual(["手動配對碼"]);
    expect(offences(s("zh-TW", "複製同仁連線連結"))).toEqual(["同仁連線連結"]);
    expect(offences(s("zh-TW", "例外邀請"))).toEqual(["例外邀請"]);                                       // M-2957
    expect(offences(s("en", "Invitation exceptions"))).toEqual(["Invitation exceptions"]);
    expect(offences(s("en", "as an individual Fleet-connection exception"))).toEqual(["connection exception"]);
    expect(offences(s("en", "My exposures"))).toEqual(["exposures"]);
    expect(offences(s("en", "Use your organisation account."))).toEqual(["organisation"]);
    expect(offences(s("en", "Contact your Hub admin."))).toEqual(["Hub admin"]);
    expect(offences(s("en", "Pair a Fleet"))).toEqual(["pair"]);
    expect(offences(s("en", "One-time pairing code"))).toEqual(["One-time pairing code"]);
    // …and lets through what the table keeps
    expect(offences(s("zh-TW", "請輸入配對碼。暫時離線會自動重新連線。目錄連線失敗。公開連結上沒有。"))).toEqual([]);
    expect(offences(s("en", "Ask them for a pairing code. Contact your Hub administrator."))).toEqual([]);
    expect(offences(s("en", "Individual invitations"))).toEqual([]); expect(offences(s("zh-TW", "個別邀請"))).toEqual([]);
    expect(offences(s("en", "Pairing requests for you", "pairingsTitle"))).toEqual([]);             // the code path's own key
    // hub-rooms-ux.md §1: extra bans on room modules only (each new term once)
    const room = (lang: string, text: string, key = "anything"): UiString => ({ file: "src/ui/hub-room-strings.js", ns: "hubRoom", lang, key, text });
    expect(offences(room("zh-TW", "加入這個群組"))).toEqual(["群組"]);
    expect(offences(room("zh-TW", "頻道"))).toEqual(["頻道"]);
    expect(offences(room("zh-TW", "聊天室"))).toEqual(["聊天室"]);
    expect(offences(room("zh-TW", "機器人"))).toEqual(["機器人"]);
    expect(offences(room("en", "Ask the bot"))).toEqual(["bot"]);
    expect(offences(room("zh-TW", "加入人、團隊或 AD 群組：輸入名稱搜尋"))).toEqual([]);
    expect(offences(s("zh-TW", "這個聊天室的紀錄只有你看得到。"))).toEqual([]);                       // 1:1 Hub chat keeps 聊天室
  });
});
