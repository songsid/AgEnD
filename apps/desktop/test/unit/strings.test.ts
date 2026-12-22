import assert from "node:assert/strict";
import { test } from "node:test";
import { stringsFor } from "../../src/strings.js";

test("Traditional Chinese regions get zh-TW, everything else English", () => {
  for (const locale of ["zh-TW", "zh-Hant-TW", "zh-HK", "zh_TW", "zh"]) assert.equal(stringsFor(locale).lang, "zh-TW", locale);
  for (const locale of ["en-US", "en", "ja", "zh-CN", "zh-Hans-CN", "zh-SG", "", "zhx"]) assert.equal(stringsFor(locale).lang, "en", locale);
});

test("both tables have every word, and the zh-TW one follows the product's wording rules", () => {
  const en = stringsFor("en"), zh = stringsFor("zh-TW");
  const flatten = (value: unknown, prefix = ""): Array<[string, string]> => typeof value === "string" ? [[prefix, value]]
    : Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => flatten(inner, prefix ? `${prefix}.${key}` : key));
  const enWords = flatten(en), zhWords = flatten(zh);
  assert.deepEqual(zhWords.map(([key]) => key), enWords.map(([key]) => key));
  assert.ok(zhWords.length >= 20);
  for (const [key, text] of [...enWords, ...zhWords]) assert.ok(text.trim().length > 0, key);
  for (const [key, text] of zhWords) {
    assert.ok(!/[；;]/.test(text), `${key}: no semicolons in zh-TW copy`);
    assert.ok(!/管理者|代碼|艦隊/.test(text), `${key}: glossary`);
  }
});
