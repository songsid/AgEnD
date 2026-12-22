import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { Secret, redact } from "../../src/secret.js";

const VALUE = "ab12-CD34";

test("a Secret gives its value only through reveal()", () => {
  const secret = new Secret(VALUE);
  assert.equal(secret.reveal(), VALUE);
  for (const printed of [String(secret), `${secret}`, "" + secret, JSON.stringify({ secret }), inspect(secret), inspect({ nested: [secret] }, { depth: 5 })]) {
    assert.ok(!printed.includes(VALUE), `leaked in ${JSON.stringify(printed)}`);
    assert.ok(printed.includes("[secret]"));
  }
  assert.deepEqual(Object.keys(secret), []);
});

test("redact removes the value and its URL-encoded form", () => {
  const odd = new Secret("a b/c");
  const text = `failed loading http://127.0.0.1:1/signin#code=${VALUE} and ${encodeURIComponent("a b/c")} and a b/c`;
  const out = redact(text, [new Secret(VALUE), odd]);
  assert.ok(!out.includes(VALUE));
  assert.ok(!out.includes("a b/c"));
  assert.ok(!out.includes("a%20b%2Fc"));
  assert.equal(out.split("[secret]").length - 1, 3);
});

test("redact leaves text alone when the secret is empty or absent", () => {
  assert.equal(redact("nothing here", [new Secret(""), new Secret("zzz")]), "nothing here");
});
