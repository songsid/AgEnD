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

test("a message is measured whole before it is put together: its last piece does not slip past the limit", async () => {
  const limited = (): { pipe: CdpPipe; fromBrowser: PassThrough; got: string[]; closed: () => number } => {
    const toBrowser = new PassThrough(), fromBrowser = new PassThrough();
    const pipe = new CdpPipe(toBrowser, fromBrowser, 8);          // the limit, scaled down to eight bytes
    const got: string[] = [];
    let closes = 0;
    pipe.onMessage = message => got.push(message);
    pipe.onClose = () => { closes += 1; };
    return { pipe, fromBrowser, got, closed: () => closes };
  };
  // Eight bytes, then a ninth with the NUL that ends the message: nine bytes must not be delivered.
  const split = limited();
  split.fromBrowser.write(Buffer.from("12345678"));
  await tick();
  assert.equal(split.pipe.closed, false, "exactly the limit, not yet ended, is still allowed");
  split.fromBrowser.write(Buffer.from("9\0"));
  await tick();
  assert.deepEqual([split.got, split.pipe.closed, split.closed()], [[], true, 1]);
  // The same in one piece.
  const whole = limited();
  whole.fromBrowser.write(Buffer.from("123456789\0"));
  await tick();
  assert.deepEqual([whole.got, whole.pipe.closed], [[], true]);
  // Exactly the limit is a message like any other, in one piece or in two; and the next one is measured from nothing.
  const fits = limited();
  fits.fromBrowser.write(Buffer.from("12345678\0abcd"));
  await tick();
  fits.fromBrowser.write(Buffer.from("efgh\0"));
  await tick();
  assert.deepEqual([fits.got, fits.pipe.closed], [["12345678", "abcdefgh"], false]);
});
