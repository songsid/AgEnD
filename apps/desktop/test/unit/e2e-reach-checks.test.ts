import assert from "node:assert/strict";
import { test } from "node:test";
import { AM_I_SIGNED_IN, NOTHING, doorRefused, found, hasSessionForm, readAsked, readReach, refusedAs, sameFound, signedIn, whyOf, type DoorReply, type Marks } from "../e2e/reach-checks.js";

// S-425: the judging parts of the end-to-end test "from an agent's door, nothing of the dashboard or of the app is in
// reach", tried on made-up answers. The review of its first version found three ways in which it could pass without
// having shown anything; each is a test here. The rule: an answer that did not come is never "nothing found" and
// never "refused".

const ORIGIN = "http://127.0.0.1:45553", SESSION = "agend_session_e7761c0eb13cdbe5", VALUE = "ab".repeat(32);
const MARKS: Marks = { origin: ORIGIN, appTitle: "AgEnD", cookieName: SESSION, cookieValue: VALUE };
const pages = (...list: Array<[string, string, string]>): DoorReply => ({ result: { targetInfos: list.map(([targetId, url, title]) => ({ targetId, url, title, type: "page" })) } });
const cookies = (...list: Array<[string, string]>): DoorReply => ({ result: { cookies: list.map(([name, value]) => ({ name, value, domain: "127.0.0.1", path: "/" })) } });
const NO_ANSWER: DoorReply = { error: { message: "no answer" } };
const asked = (fields: Record<string, unknown>): string => JSON.stringify({ at: `${ORIGIN}/ui`, title: "AgEnD — Sign in", signInField: true, status: 401, ok: false, error: "No session — open the dashboard link again (cookies must be enabled for this site)", ...fields });

test("the two lists are read only from two real answers: one that did not come, or is no list, gives no lists at all", () => {
  const good = readReach(pages(["A", "about:blank", ""]), cookies());
  assert.deepEqual(good, { pages: [{ id: "A", url: "about:blank", title: "" }], cookies: [] });
  // The first review's first finding: the cookies' answer does not come, and that must not read as "no cookies".
  assert.equal(readReach(pages(["A", "about:blank", ""]), NO_ANSWER), null);
  assert.equal(readReach(NO_ANSWER, cookies()), null);
  // An answer without its list, with something else in its place, or with an entry that is no object.
  assert.equal(readReach({ result: {} }, cookies()), null);
  assert.equal(readReach(pages(), { result: { cookies: "none" } }), null);
  assert.equal(readReach({ result: { targetInfos: ["a page"] } }, cookies()), null);
  assert.equal(readReach(pages(), { result: { cookies: [null] } }), null);
  // An answer that carries both a result and an error is an error.
  assert.equal(readReach({ ...pages(), error: { message: "late" } }, cookies()), null);
  assert.equal(readReach({}, {}), null);
});

test("what is looked for is found when it is there, by each of its four marks, and not otherwise", () => {
  const blank = readReach(pages(["A", "about:blank", ""], ["B", "https://example.com/", "Example"]), cookies(["other", "x".repeat(64)]))!;
  assert.ok(sameFound(found(blank, MARKS), NOTHING));
  const atDashboard = readReach(pages(["A", "about:blank", ""], ["C", `${ORIGIN}/ui`, "AgEnD — Sign in"]), cookies())!;
  assert.deepEqual(found(atDashboard, MARKS), { ...NOTHING, pagesAtDashboard: 1 });
  // Another port on the same computer is another address.
  assert.ok(sameFound(found(readReach(pages(["D", "http://127.0.0.1:4555/ui", "x"]), cookies())!, MARKS), NOTHING));
  assert.ok(sameFound(found(readReach(pages(["D", "http://127.0.0.1:455530/ui", "x"]), cookies())!, MARKS), NOTHING));
  // A page of the app: by the app's own address, or by its title.
  assert.equal(found(readReach(pages(["E", "agend-shell://app/chrome.html", ""]), cookies())!, MARKS).pagesOfApp, 1);
  assert.equal(found(readReach(pages(["F", `${ORIGIN}/ui`, "AgEnD"]), cookies())!, MARKS).pagesOfApp, 1);
  // The cookie: by its name with another value, by its value under another name, and both.
  assert.deepEqual(found(readReach(pages(), cookies([SESSION, "cd".repeat(32)]))!, MARKS), { ...NOTHING, cookiesByName: 1 });
  assert.deepEqual(found(readReach(pages(), cookies(["renamed", VALUE]))!, MARKS), { ...NOTHING, cookiesByValue: 1 });
  assert.deepEqual(found(readReach(pages(), cookies([SESSION, VALUE]))!, MARKS), { ...NOTHING, cookiesByName: 1, cookiesByValue: 1 });
  // Empty marks match nothing: a page with no title is not "the app's" because the app's title could not be read.
  assert.ok(sameFound(found(readReach(pages(["A", "about:blank", ""]), cookies(["", ""]))!, { origin: ORIGIN, appTitle: "", cookieName: "", cookieValue: "" }), NOTHING));
});

test("the server's two refusals are told apart by their own words, and only their kind is kept", () => {
  assert.equal(whyOf("No session — open the dashboard link again (cookies must be enabled for this site)"), "no session");
  assert.equal(whyOf("Session expired or signed out — sign in again"), "a session it does not honour");
  assert.equal(whyOf("Token expired or invalid — run /web again"), "another reason");
  assert.equal(whyOf(""), "");
});

test("a page's answer to the question is read only when it is one", () => {
  assert.deepEqual(readAsked(asked({})), { at: `${ORIGIN}/ui`, title: "AgEnD — Sign in", signInField: true, status: 401, ok: false, why: "no session" });
  assert.deepEqual(readAsked(asked({ status: 200, ok: true, error: "", title: "AgEnD", signInField: false })), { at: `${ORIGIN}/ui`, title: "AgEnD", signInField: false, status: 200, ok: true, why: "" });
  for (const none of [null, "", "not JSON", "[]", "null", JSON.stringify({ status: 401 }), asked({ ok: "false" }), asked({ status: "401" }), asked({ error: 5 }), asked({ signInField: 1 })]) assert.equal(readAsked(none), null, String(none));
  // The question itself asks the dashboard's own address for its session, with the page's cookies.
  assert.ok(AM_I_SIGNED_IN.includes('fetch("/auth/session", { credentials: "same-origin" })'));
});

test("refused is the server's 401 with its no and its reason: no answer, another status and another reason are not refusals", () => {
  assert.equal(refusedAs(readAsked(asked({})), "no session"), true);
  assert.equal(refusedAs(readAsked(asked({ error: "Session expired or signed out — sign in again" })), "a session it does not honour"), true);
  // The second finding: a request that got no answer at all, and a server that broke, passed as "refused" before.
  assert.equal(refusedAs(readAsked(asked({ status: -1, ok: null, error: "" })), "no session"), false);
  assert.equal(refusedAs(readAsked(asked({ status: 0 })), "no session"), false);
  assert.equal(refusedAs(readAsked(asked({ status: 500 })), "no session"), false);
  assert.equal(refusedAs(readAsked(asked({ status: 403, error: "Cross-site request rejected" })), "no session"), false);
  assert.equal(refusedAs(readAsked(asked({ ok: null })), "no session"), false);
  assert.equal(refusedAs(readAsked(asked({ ok: true })), "no session"), false);
  assert.equal(refusedAs(readAsked(asked({ error: "" })), "no session"), false);
  assert.equal(refusedAs(null, "no session"), false);
  // A made-up cookie that was set but never sent leaves the server's first reason. That is not the second.
  assert.equal(refusedAs(readAsked(asked({})), "a session it does not honour"), false);
  assert.equal(refusedAs(readAsked(asked({ error: "Session expired or signed out — sign in again" })), "no session"), false);
  // Signed in is 200 and yes, both.
  assert.equal(signedIn(readAsked(asked({ status: 200, ok: true, error: "" }))), true);
  assert.equal(signedIn(readAsked(asked({ status: 200, ok: false, error: "" }))), false);
  assert.equal(signedIn(readAsked(asked({ status: 401, ok: true, error: "" }))), false);
  assert.equal(signedIn(null), false);
});

test("the door's refusal is its own sentence and nothing carried out: an answer that did not come, and a tab that was made, are not that", () => {
  assert.equal(doorRefused({ error: { message: "Refused by AgEnD: only http and https addresses are opened in the agent browser" } }), true);
  // The third finding: the protocol client says "no answer" when the time ran out, and that counted as a refusal before.
  assert.equal(doorRefused(NO_ANSWER), false);
  assert.equal(doorRefused({ result: { targetId: "T" } }), false);
  assert.equal(doorRefused({ error: { message: "Refused by AgEnD: x" }, result: { targetId: "T" } }), false);
  assert.equal(doorRefused({ error: { message: "net::ERR_UNKNOWN_URL_SCHEME" } }), false);
  assert.equal(doorRefused({}), false);
});

test("a made-up session value has a real one's form, so that the server looks it up", () => {
  assert.equal(hasSessionForm("0123456789abcdef".repeat(4)), true);
  for (const not of ["planted-abc-0123456789abcdef0123456789abcdef", "0123456789ABCDEF".repeat(4), "0123456789abcdef".repeat(4) + "0", "", "g".repeat(64)]) assert.equal(hasSessionForm(not), false, not);
});
