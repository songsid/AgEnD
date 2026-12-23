import assert from "node:assert/strict";
import { test } from "node:test";
import { asBrowserReads, isFileUrl, judgeCommand as judge, judgeUrl, MAX_COMMAND_VALUES, mayOpen, namesLocalFile, shapeOf } from "../../src/agent-browser/cdp-filter.js";
import { privateAddressReason } from "../../src/agent-browser/net-guard.js";

test("addresses of this computer, the local network and the reserved ranges are private", () => {
  const priv = ["127.0.0.1", "127.255.255.254", "0.0.0.0", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.255",
    "192.0.0.1", "192.0.2.5", "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fe80::1%eth0", "febf::1", "fc00::1", "fdff:ffff::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a00:1", "0:0:0:0:0:0:0:1"];
  for (const address of priv) assert.notEqual(privateAddressReason(address), null, address);
});

test("public addresses are not, including the ones next to each private range", () => {
  const pub = ["1.1.1.1", "8.8.8.8", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.1", "169.253.255.255", "169.255.0.0",
    "172.15.255.255", "172.32.0.0", "192.0.1.1", "192.0.3.1", "192.167.255.255", "192.169.0.0", "198.17.255.255", "198.20.0.0", "223.255.255.255",
    "2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8", "64:ff9b::808:808", "fec0::1", "2001:db9::1"];
  for (const address of pub) assert.equal(privateAddressReason(address), null, address);
});

test("a name, or anything that is not an address, is never judged public", () => {
  for (const text of ["localhost", "example.org", "127.1", "0x7f.0.0.1", "017700000001", "2130706433", "1.2.3", "1.2.3.4.5", "256.1.1.1", "", ":::", "1::2::3", "[::1]"]) {
    assert.equal(privateAddressReason(text), "not an address", JSON.stringify(text));
  }
});

test("an address named in a command: only web addresses, and none that is written as private", () => {
  for (const url of ["https://example.org/", "http://example.org:8080/a?b#c", "about:blank", "", "https://8.8.8.8/", "http://[2606:4700:4700::1111]/"]) assert.equal(judgeUrl(url).allowed, true, url);
  const refused = ["file:///etc/passwd", "file://localhost/etc/passwd", "FILE:///C:/Users/x", "chrome://settings", "view-source:https://example.org", "data:text/html,<script>1</script>", "javascript:alert(1)", "ftp://example.org/", "not a url",
    "http://localhost/", "http://LOCALHOST:3000/", "http://app.localhost/", "http://printer.local/", "http://db.internal/", "http://127.0.0.1:19280/ui", "http://127.1/", "http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/",
    "http://[::1]:8080/", "http://[::ffff:127.0.0.1]/", "http://10.1.2.3/", "http://192.168.0.1/router", "http://169.254.169.254/latest/meta-data/", "https://user:pw@192.168.1.1/", "http://0.0.0.0:8000/"];
  for (const url of refused) {
    const verdict = judgeUrl(url);
    assert.equal(verdict.allowed, false, url);
    assert.ok((verdict.reason ?? "").length > 10, url);
  }
});

test("the test server's own host and port can be let through, and nothing next to it", () => {
  const options = { allowHostPorts: ["127.0.0.1:41000", "localhost:41000"] };
  assert.equal(judgeUrl("http://127.0.0.1:41000/page", options).allowed, true);
  assert.equal(judgeUrl("http://localhost:41000/", options).allowed, true);
  for (const url of ["http://127.0.0.1:41001/", "http://127.0.0.1/", "http://127.0.0.2:41000/", "http://[::1]:41000/", "file:///x"]) {
    assert.equal(judgeUrl(url, options).allowed, false, url);
  }
  // A public-looking name is not judged by its text, with or without the exception: where it leads is the
  // forward proxy's question, which resolves the name itself.
  assert.equal(judgeUrl("https://127.0.0.1.example.org:41000/", options).allowed, true);
});

test("with the whole guard: commands that name where the browser goes are judged; commands that do not are passed on", () => {
  const judgeCommand = (method: string, params: unknown): ReturnType<typeof judge> => judge(method, params, {});
  assert.equal(judgeCommand("Page.navigate", { url: "file:///etc/passwd" }).allowed, false);
  assert.equal(judgeCommand("Page.navigate", { url: "http://127.0.0.1:19280/ui" }).allowed, false);
  assert.equal(judgeCommand("Target.createTarget", { url: "http://192.168.1.1/" }).allowed, false);
  assert.equal(judgeCommand("Page.navigate", { url: "https://example.org/" }).allowed, true);
  assert.equal(judgeCommand("Target.createTarget", { url: "about:blank" }).allowed, true);
  assert.equal(judgeCommand("Target.createTarget", {}).allowed, true);
  // A context with its own proxy settings would go around the network guard.
  assert.equal(judgeCommand("Target.createBrowserContext", { proxyServer: "direct://" }).allowed, false);
  assert.equal(judgeCommand("Target.createBrowserContext", { proxyBypassList: "*" }).allowed, false);
  assert.equal(judgeCommand("Target.createBrowserContext", { disposeOnDetach: true }).allowed, true);
  // What a page does names no address in any command: this is the limit of looking at commands, and it is on record.
  for (const [method, params] of [["Runtime.evaluate", { expression: 'location = "http://127.0.0.1:19280/"' }], ["Runtime.evaluate", { expression: 'fetch("http://192.168.1.1/")' }],
    ["Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }], ["Page.reload", {}], ["Browser.getVersion", undefined], ["Page.navigate", null]] as const) {
    assert.equal(judgeCommand(method, params).allowed, true, method);
  }
});

test("always, guard or no guard: a command that names a local file is refused, and nothing else is", () => {
  for (const url of ["file:///etc/passwd", "FILE:///etc/passwd", "file:/etc/passwd", "file://server/share/x", " file:///etc/passwd", "view-source:file:///etc/passwd", "View-Source:view-source:FILE:///x", "file:C:/Users/x/secret.txt"]) {
    assert.equal(isFileUrl(url), true, url);
    for (const method of ["Page.navigate", "Target.createTarget"]) {
      const verdict = judge(method, { url });
      assert.equal(verdict.allowed, false, `${method} ${url}`);
      assert.equal(verdict.reason, "file:// addresses are not opened in the agent browser");
    }
  }
  // Without the guard every web address goes through: services on this computer are what agents are often asked to test.
  for (const url of ["http://127.0.0.1:19280/ui", "http://localhost:3000/", "http://192.168.1.1/", "https://example.org/file:///x", "https://example.org/?next=file:///etc/passwd", "about:blank"]) {
    assert.equal(isFileUrl(url), false, url);
    assert.equal(judge("Page.navigate", { url }).allowed, true, url);
  }
  // Not a file's address, and not on the list of what a page may be opened at either (see the test of that list).
  for (const url of ["data:text/html,hi", "view-source:https://example.org/", "not an address", ""]) {
    assert.equal(isFileUrl(url), false, url);
    assert.equal(judge("Page.navigate", { url }).allowed, false, url);
  }
  assert.equal(judge("Target.createBrowserContext", { proxyServer: "direct://" }).allowed, true);
  assert.equal(judge("Page.navigate", { url: 5 }).allowed, true, "not a text: the browser refuses it itself");
  assert.equal(judge("Runtime.evaluate", { expression: 'location = "file:///etc/passwd"' }).allowed, true, "a page's own navigation names no address in a command: the browser refuses that one itself");
});

test("no command may carry a local file's address, in any parameter that holds an address, at any depth", () => {
  const FILE = "file:///etc/passwd";
  const refused: Array<[string, unknown]> = [
    ["Network.loadNetworkResource", { frameId: "F", url: FILE, options: { disableCache: true, includeCredentials: false } }],
    ["Fetch.continueRequest", { requestId: "R", url: FILE }],
    ["Network.setCookie", { name: "a", value: "b", url: "FILE:///etc/passwd" }],
    ["Network.setBlockedURLs", { urls: ["https://example.org/*", FILE] }],
    ["Page.addCompilationCache", { url: `view-source:${FILE}`, data: "AA==" }],
    ["Some.futureCommand", { target: { documentURL: FILE } }],
    ["Some.futureCommand", { list: [{ inner: [{ baseUrl: FILE }] }] }],
    ["Some.futureCommand", { URL: FILE }],
  ];
  for (const [method, params] of refused) {
    assert.equal(namesLocalFile(params), true, method);
    assert.deepEqual(judge(method, params), { allowed: false, reason: "file:// addresses are not opened in the agent browser" }, method);
    assert.equal(judge(method, params, {}).allowed, false, `${method} with the guard`);
  }
  // Text that is not an address is not looked at: a script may mention a file, and so may a header or a selector.
  const passed: Array<[string, unknown]> = [
    ["Runtime.evaluate", { expression: `fetch("${FILE}")` }],
    ["Page.addScriptToEvaluateOnNewDocument", { source: `location = "${FILE}"` }],
    ["Runtime.callFunctionOn", { functionDeclaration: "function(){}", arguments: [{ value: FILE }] }],
    ["Input.insertText", { text: FILE }],
    ["Network.loadNetworkResource", { frameId: "F", url: "https://example.org/a.map", options: { disableCache: true, includeCredentials: false } }],
    ["Network.setBlockedURLs", { urls: ["*://ads.example/*"] }],
    ["DOM.setFileInputFiles", { files: ["/etc/passwd"], nodeId: 7 }],
    ["Browser.getVersion", undefined], ["Page.reload", {}], ["Page.navigate", null], ["Page.navigate", { url: 5 }],
  ];
  for (const [method, params] of passed) assert.equal(judge(method, params).allowed, true, method);
  // Depth is no reason to refuse: Playwright's own tools nest their arguments deeply (container run 6).
  let deep: unknown = { o: [{ k: "mode", v: "ai" }] };
  for (let i = 0; i < 60; i += 1) deep = { o: [{ k: "next", v: deep }] };
  const snapshotLike = { functionDeclaration: "function(){}", objectId: "1", arguments: [{ value: deep }], returnByValue: true };
  assert.equal(namesLocalFile(snapshotLike), false);
  assert.equal(judge("Runtime.callFunctionOn", snapshotLike).allowed, true);
  assert.ok(shapeOf(snapshotLike).depth > 100);
  assert.deepEqual([shapeOf(undefined), shapeOf("text"), shapeOf({}), shapeOf({ a: 1 }), shapeOf({ a: [{ b: 1 }, "x"] })],
    [{ depth: 0, values: 1 }, { depth: 0, values: 1 }, { depth: 1, values: 1 }, { depth: 1, values: 2 }, { depth: 3, values: 5 }]);
  assert.equal(MAX_COMMAND_VALUES, 200_000);
  // An address is still found however deep it lies, and a nesting no program could call itself through is walked.
  let hidden: unknown = { url: FILE };
  for (let i = 0; i < 50_000; i += 1) hidden = { next: hidden };
  assert.equal(namesLocalFile(hidden), true);
  let harmless: unknown = { url: "https://example.org/" };
  for (let i = 0; i < 50_000; i += 1) harmless = { next: harmless };
  assert.equal(namesLocalFile(harmless), false);
  // A command with more values than can be checked is refused: it cannot be shown to be harmless.
  assert.equal(namesLocalFile({ list: Array.from({ length: 200_001 }, () => 0) }), true);
  assert.equal(namesLocalFile({ list: Array.from({ length: 1000 }, () => 0) }), false);
});

test("an address is read as the browser reads it: the three spellings that opened a file in a real Chromium are refused", () => {
  // Found in review, each shown to open the file through Page.navigate without this: a tab inside "view-source", a
  // line break inside it, and a control character in front of it.
  const found = ["view-\tsource:file:///etc/passwd", "vi\new-source:file:///etc/passwd", "\u0001view-source:file:///etc/passwd"];
  const more = ["VIEW-\tSOURCE:FILE:///etc/passwd", "Vi\r\nEw-SoUrCe:fIlE:///etc/passwd", "\u0001\u001f  View-Source:File:///etc/passwd", "view-source:\tview-\nsource:\rfile:///x", "f\ti\nl\re:///etc/passwd",
    "\tfile:///etc/passwd\n", "view-source: \u0002file:///etc/passwd", "view-source:view-source:view-source:file:///x"];
  for (const url of [...found, ...more]) {
    assert.equal(isFileUrl(url), true, JSON.stringify(url));
    for (const method of ["Page.navigate", "Target.createTarget", "Network.loadNetworkResource", "Some.futureCommand"]) {
      assert.equal(judge(method, { url }).allowed, false, `${method} ${JSON.stringify(url)}`);
      assert.equal(judge(method, { url }, {}).allowed, false, `${method} with the guard ${JSON.stringify(url)}`);
    }
  }
  assert.equal(asBrowserReads("\u0001 ht\ttp://exa\nmple.org/\r "), "http://example.org/");
  // Still not a file: the same oddities around a web address.
  for (const url of ["ht\ttps://example.org/", "\u0001https://example.org/x", "https://example.org/?q=file:///etc/passwd", "https://example.org/view-source:file:///x"]) assert.equal(isFileUrl(url), false, JSON.stringify(url));
});

test("the commands that open a page open only what is on the list: http, https and the empty page", () => {
  const allowed = ["https://example.org/", "http://127.0.0.1:19280/ui", "HTTP://EXAMPLE.ORG", "ht\ttps://example.org/", " https://example.org/ ", "about:blank", "about:blank#x", "ABOUT:BLANK", "\tabout:blank\n"];
  const refused = ["view-source:https://example.org/", "data:text/html,<script>location='file:///etc/passwd'</script>", "blob:https://example.org/1", "javascript:alert(1)", "chrome://settings", "chrome://policy",
    "about:config", "", " \t ", "about:blankx", "filesystem:https://example.org/temporary/x", "ftp://example.org/", "ws://example.org/", "not an address", "//example.org/", "/etc/passwd", "C:\\Users\\x\\secret.txt"];
  for (const url of allowed) {
    assert.equal(mayOpen(url), true, JSON.stringify(url));
    for (const method of ["Page.navigate", "Target.createTarget"]) assert.equal(judge(method, { url }).allowed, true, `${method} ${JSON.stringify(url)}`);
  }
  for (const url of refused) {
    assert.equal(mayOpen(url), false, JSON.stringify(url));
    for (const method of ["Page.navigate", "Target.createTarget"]) {
      assert.deepEqual(judge(method, { url }), { allowed: false, reason: "only http and https addresses are opened in the agent browser" }, `${method} ${JSON.stringify(url)}`);
    }
  }
  // The list is for the commands that open a page. Another command with an address is judged for files only.
  assert.equal(judge("Network.setCookie", { name: "a", value: "b", url: "ftp://example.org/" }).allowed, true);
  assert.equal(judge("Target.createTarget", {}).allowed, true, "no address at all: the browser answers that one itself");
});
