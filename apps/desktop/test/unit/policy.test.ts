import assert from "node:assert/strict";
import { test } from "node:test";
import { ALLOWED_PERMISSIONS, REFUSED_SWITCHES, classifyUrl, findRefusedSwitches, isSigninUrl, permissionAllowed } from "../../src/policy.cjs";

const ORIGIN = "http://127.0.0.1:29411";

test("only the dashboard's exact origin is the dashboard", () => {
  for (const url of [`${ORIGIN}/ui`, `${ORIGIN}/`, `${ORIGIN}/signin?next=%2Fui#x`, `${ORIGIN}`]) assert.equal(classifyUrl(url, ORIGIN), "dashboard", url);
  const lookalikes = [
    "http://127.0.0.1:29412/ui",                 // another port: the preview listener, or another fleet
    "http://localhost:29411/ui",                 // another name for the same place is another cookie jar
    "https://127.0.0.1:29411/ui",
    "http://127.0.0.1.evil.example:29411/ui",
    "http://evil.example/127.0.0.1:29411/ui",
    "https://example.org/",
  ];
  for (const url of lookalikes) assert.equal(classifyUrl(url, ORIGIN), "external", url);
});

test("addresses with credentials, and everything that is not web or mail, are blocked", () => {
  const blocked = [
    "http://127.0.0.1:29411@evil.example/ui", "http://user:pw@127.0.0.1:29411/ui", "https://a:b@example.org/",
    "file:///etc/passwd", "javascript:alert(1)", "data:text/html,<p>x", "blob:http://127.0.0.1:29411/abc",
    "agend-shell://app/chrome.html", "chrome://settings", "about:blank", "ftp://example.org/", "not a url", "",
  ];
  for (const url of blocked) assert.equal(classifyUrl(url, ORIGIN), "blocked", url);
  assert.equal(classifyUrl("mailto:someone@example.org", ORIGIN), "external");
});

test("the sign-in page, and any dashboard address that carries a code, is recognised", () => {
  assert.equal(isSigninUrl(`${ORIGIN}/signin`, ORIGIN), true);
  assert.equal(isSigninUrl(`${ORIGIN}/signin#code=ABCD-EFGH`, ORIGIN), true);
  assert.equal(isSigninUrl(`${ORIGIN}/ui#code=ABCD-EFGH`, ORIGIN), true);
  assert.equal(isSigninUrl(`${ORIGIN}/ui`, ORIGIN), false);
  assert.equal(isSigninUrl(`${ORIGIN}/ui/chat/general`, ORIGIN), false);
  assert.equal(isSigninUrl("https://example.org/signin", ORIGIN), false);
});

test("every refused switch is found, in each spelling Chromium and Node accept", () => {
  let checked = 0;
  for (const name of REFUSED_SWITCHES) {
    for (const arg of [`--${name}`, `--${name}=9222`, `--${name.toUpperCase()}=x`, `-${name}`]) {
      assert.deepEqual(findRefusedSwitches(["/app", arg], undefined), [name], arg);
      checked += 1;
    }
    assert.deepEqual(findRefusedSwitches(["/app"], `--max-old-space-size=4096 --${name}=0`), [name], `NODE_OPTIONS ${name}`);
  }
  assert.ok(checked >= 40);
  assert.ok(REFUSED_SWITCHES.includes("remote-debugging-port") && REFUSED_SWITCHES.includes("inspect") && REFUSED_SWITCHES.includes("no-sandbox"));
});

test("ordinary arguments are not refused, and a bare -- hides nothing", () => {
  assert.deepEqual(findRefusedSwitches(["/app", "--enable-features=X", "--lang=zh-TW", "inspect", "--inspector", "--remote-debugging-portal"], "--max-old-space-size=4096"), []);
  assert.deepEqual(findRefusedSwitches(["/app", "--", "--remote-debugging-port=1", "--inspect-brk"], undefined), ["inspect-brk", "remote-debugging-port"]);
});

test("a page gets a permission only if it is on the list and the page is the dashboard", () => {
  assert.deepEqual([...ALLOWED_PERMISSIONS], ["clipboard-sanitized-write"]);
  assert.equal(permissionAllowed("clipboard-sanitized-write", `${ORIGIN}/ui`, ORIGIN), true);
  assert.equal(permissionAllowed("clipboard-sanitized-write", ORIGIN, ORIGIN), true);
  assert.equal(permissionAllowed("clipboard-sanitized-write", "http://127.0.0.1:29412/frame", ORIGIN), false);
  for (const permission of ["media", "geolocation", "notifications", "clipboard-read", "display-capture", "midi", "openExternal", "fullscreen", "unknown"]) {
    assert.equal(permissionAllowed(permission, `${ORIGIN}/ui`, ORIGIN), false, permission);
  }
});
