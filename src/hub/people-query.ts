/**
 * M-3975: what a people search accepts. One to 64 characters with no control characters, and at least two unless the
 * text holds a CJK character: in Chinese, Japanese or Korean a surname alone is one character, and the user's complaint
 * was that a surname alone found nobody.
 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export function validPeopleQuery(q: unknown): q is string {
  if (typeof q !== "string") return false;
  const t = q.trim();
  return t.length >= 1 && q.length <= 64 && !/[\u0000-\u001f\u007f]/.test(q) && (t.length >= 2 || CJK.test(t));
}
