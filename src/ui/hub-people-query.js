// M-3975: what a people search sends (the Hub checks the same rule, src/hub/people-query.ts): 1–64 characters, and two
// or more unless the text holds a CJK character, because a Chinese, Japanese or Korean surname alone is one character.
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export function searchablePeopleQuery(q) {
  if (typeof q !== "string") return false;
  const t = q.trim();
  return t.length >= 1 && t.length <= 64 && !/[\u0000-\u001f\u007f]/.test(t) && (t.length >= 2 || CJK.test(t));
}
