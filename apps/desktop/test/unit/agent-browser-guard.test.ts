import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeCommand, judgeUrl } from "../../src/agent-browser/cdp-filter.js";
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

test("commands that name where the browser goes are judged; commands that do not are passed on", () => {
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
