import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { CdpPipe } from "../../src/agent-browser/pipe.js";

function pipes(): { pipe: CdpPipe; toBrowser: PassThrough; fromBrowser: PassThrough; got: string[] } {
  const toBrowser = new PassThrough(), fromBrowser = new PassThrough();
  const pipe = new CdpPipe(toBrowser, fromBrowser);
  const got: string[] = [];
  pipe.onMessage = message => got.push(message);
  return { pipe, toBrowser, fromBrowser, got };
}
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

test("each message to the browser ends with one NUL byte", async () => {
  const { pipe, toBrowser } = pipes();
  pipe.send('{"id":1,"method":"Browser.getVersion"}');
  pipe.send('{"id":2}');
  await tick();
  assert.equal((toBrowser.read() as Buffer).toString("latin1"), '{"id":1,"method":"Browser.getVersion"}\0{"id":2}\0');
});

test("a message with a NUL inside is refused: it would become two", () => {
  const { pipe } = pipes();
  assert.throws(() => pipe.send('{"id":1}\0{"id":2,"method":"Browser.close"}'), /NUL/);
});

test("messages from the browser are split at NUL bytes, however the bytes arrive", async () => {
  const { fromBrowser, got } = pipes();
  const text = `{"a":"讀取"}\0{"b":2}\0{"c":"tail`;
  const bytes = Buffer.from(text, "utf-8");
  // One byte at a time: every boundary falls somewhere, including inside a three-byte character.
  for (const byte of bytes) fromBrowser.write(Buffer.from([byte]));
  await tick();
  assert.deepEqual(got, ['{"a":"讀取"}', '{"b":2}']);
  fromBrowser.write(Buffer.from('"}\0\0{"d":4}\0'));
  await tick();
  assert.deepEqual(got, ['{"a":"讀取"}', '{"b":2}', '{"c":"tail"}', '{"d":4}']);     // an empty message between two NULs is nothing
});

test("when either side of the pipe ends, the pipe is closed once and says so", async () => {
  const { pipe, fromBrowser, toBrowser } = pipes();
  let closes = 0;
  pipe.onClose = () => { closes += 1; };
  fromBrowser.destroy();
  await tick();
  assert.equal(pipe.closed, true);
  pipe.close();
  pipe.send('{"id":3}');            // after the end: dropped, no error
  assert.equal(closes, 1);
  assert.equal(toBrowser.destroyed, true);
});
