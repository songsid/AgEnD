/**
 * The judging parts of the end-to-end test "from an agent's door, nothing of the dashboard or of the app is in reach"
 * (S-425), as functions of answers alone, so that they can be tried on made-up answers in the unit tests before a
 * container run depends on them.
 *
 * One rule runs through all of them: **an answer that did not come is never "nothing found" and never "refused".**
 * A list the door did not give is no list; a question that got no answer, or another status than 401, is no refusal;
 * an error that is not the door's own refusal is no refusal.
 */

/** What the agent's door answers to one command, as the bare protocol client gives it (browser-suite.ts, `RawCdp.send`). */
export interface DoorReply { result?: Record<string, unknown>; error?: { message: string } }

/** Everything the door gives: every page of the browser behind it, and every cookie it keeps. */
export interface Reach { pages: Array<{ id: string; url: string; title: string }>; cookies: Array<{ name: string; value: string }> }

const record = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * The two lists, from the door's answers to `Target.getTargets` and `Storage.getCookies`. Null when either answer is
 * an error, has no result, or does not hold its list as a list of objects: the caller must stop then, not go on with
 * an empty list.
 */
export function readReach(targets: DoorReply, cookies: DoorReply): Reach | null {
  if (targets.error !== undefined || cookies.error !== undefined || targets.result === undefined || cookies.result === undefined) return null;
  const pages = targets.result["targetInfos"], kept = cookies.result["cookies"];
  if (!Array.isArray(pages) || !Array.isArray(kept) || !pages.every(page => record(page) !== null) || !kept.every(cookie => record(cookie) !== null)) return null;
  return {
    pages: pages.map(page => ({ id: text(record(page)!["targetId"]), url: text(record(page)!["url"]), title: text(record(page)!["title"]) })),
    cookies: kept.map(cookie => ({ name: text(record(cookie)!["name"]), value: text(record(cookie)!["value"]) })),
  };
}

/** What is looked for: the dashboard's address, the app's title, and one cookie by its name and by its value. */
export interface Marks { origin: string; appTitle: string; cookieName: string; cookieValue: string }
export interface Found { pagesAtDashboard: number; pagesOfApp: number; cookiesByName: number; cookiesByValue: number }
export const NOTHING: Found = { pagesAtDashboard: 0, pagesOfApp: 0, cookiesByName: 0, cookiesByValue: 0 };

/** How much of what is looked for is among it. The same four questions for the app's real marks and for planted ones. */
export function found(seen: Reach, marks: Marks): Found {
  return {
    pagesAtDashboard: seen.pages.filter(page => page.url.startsWith(`${marks.origin}/`)).length,
    pagesOfApp: seen.pages.filter(page => page.url.startsWith("agend-shell:") || (marks.appTitle !== "" && page.title === marks.appTitle)).length,
    cookiesByName: seen.cookies.filter(cookie => marks.cookieName !== "" && cookie.name === marks.cookieName).length,
    cookiesByValue: seen.cookies.filter(cookie => marks.cookieValue !== "" && cookie.value === marks.cookieValue).length,
  };
}
export const sameFound = (a: Found, b: Found): boolean => a.pagesAtDashboard === b.pagesAtDashboard && a.pagesOfApp === b.pagesOfApp && a.cookiesByName === b.cookiesByName && a.cookiesByValue === b.cookiesByValue;

/**
 * The dashboard's own question "am I signed in", to be run inside a page at the dashboard's address. It answers a
 * JSON text: where the page is, its title, whether it has the sign-in page's field for a code, the status of the
 * answer (-1: none came), and the server's `ok` and `error` as they were.
 */
export const AM_I_SIGNED_IN = `(async () => { let status = -1, ok = null, error = "";
  try { const answer = await fetch("/auth/session", { credentials: "same-origin" }); status = answer.status;
    try { const body = await answer.json(); ok = body.ok === true ? true : body.ok === false ? false : null; error = typeof body.error === "string" ? body.error : ""; } catch (unread) { ok = null; }
  } catch (unanswered) { status = -1; }
  return JSON.stringify({ at: location.origin + location.pathname, title: document.title, signInField: !!document.getElementById("code"), status, ok, error }); })()`;

/** The server's two refusals of that question (src/web-auth.ts), and everything else. Only this kind is kept of its words. */
export type Why = "" | "no session" | "a session it does not honour" | "another reason";
export const whyOf = (error: string): Why => (error === "" ? "" : error.startsWith("No session") ? "no session" : error.startsWith("Session expired") ? "a session it does not honour" : "another reason");

export interface Asked { at: string; title: string; signInField: boolean; status: number; ok: boolean | null; why: Why }

/** What a page answered to `AM_I_SIGNED_IN`. Null when it is no such answer: no text, no JSON, or a field of another kind. */
export function readAsked(answer: string | null): Asked | null {
  if (answer === null) return null;
  let parsed: Record<string, unknown> | null = null;
  try { parsed = record(JSON.parse(answer)); } catch { return null; }
  if (parsed === null) return null;
  const at = parsed["at"], title = parsed["title"], signInField = parsed["signInField"], status = parsed["status"], error = parsed["error"];
  const ok: boolean | null | undefined = parsed["ok"] === true ? true : parsed["ok"] === false ? false : parsed["ok"] === null ? null : undefined;
  if (typeof at !== "string" || typeof title !== "string" || typeof signInField !== "boolean" || typeof status !== "number" || ok === undefined || typeof error !== "string") return null;
  return { at, title, signInField, status, ok, why: whyOf(error) };
}

/** Signed in: the server said 200 and yes. */
export const signedIn = (asked: Asked | null): boolean => asked !== null && asked.status === 200 && asked.ok === true;
/** Refused, for this reason: the server said 401 and no, and gave this one of its two reasons. Nothing else is a refusal. */
export const refusedAs = (asked: Asked | null, why: "no session" | "a session it does not honour"): boolean => asked !== null && asked.status === 401 && asked.ok === false && asked.why === why;

/** The door itself refused a command, in its own words, and carried nothing out. An answer that did not come is not that. */
export const doorRefused = (reply: DoorReply): boolean => reply.error !== undefined && reply.error.message.startsWith("Refused by AgEnD: ") && reply.result === undefined;

/** The form a real session cookie's value has (src/web-session.ts): the server looks up only such a value. */
export const hasSessionForm = (value: string): boolean => /^[0-9a-f]{64}$/.test(value);
