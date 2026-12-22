/**
 * The Chrome DevTools Protocol over the two pipes of `--remote-debugging-pipe`.
 *
 * A browser started with that switch reads protocol messages on file descriptor 3 and writes them on 4. It opens no
 * port at all: whoever holds these two pipes is the one and only way in, and that is the helper process that
 * started the browser. Messages are JSON, each followed by a NUL byte.
 */
import type { Readable, Writable } from "node:stream";

/** The largest single message accepted from the browser. Screenshots and page snapshots are a few megabytes. */
export const MAX_MESSAGE_BYTES = 256 * 1024 * 1024;

export class CdpPipe {
  readonly #toBrowser: Writable;
  readonly #fromBrowser: Readable;
  #pending: Buffer[] = [];
  #pendingBytes = 0;
  #closed = false;
  #onMessage: (message: string) => void = () => { /* nobody listens yet */ };
  #onClose: () => void = () => { /* nobody listens yet */ };

  constructor(toBrowser: Writable, fromBrowser: Readable) {
    this.#toBrowser = toBrowser;
    this.#fromBrowser = fromBrowser;
    fromBrowser.on("data", (chunk: Buffer) => this.#take(chunk));
    fromBrowser.once("close", () => this.close());
    fromBrowser.once("error", () => this.close());
    toBrowser.once("error", () => this.close());
  }

  /** One listener: a pipe has one reader. Messages that arrive before it is set are dropped, as nobody asked for them. */
  set onMessage(listener: (message: string) => void) {
    this.#onMessage = listener;
  }

  set onClose(listener: () => void) {
    this.#onClose = listener;
  }

  get closed(): boolean {
    return this.#closed;
  }

  send(message: string): void {
    if (this.#closed) return;
    // A NUL inside a message would end it early and start a second, made-up one. JSON never needs a raw NUL.
    if (message.includes("\0")) throw new Error("a protocol message cannot contain a NUL byte");
    this.#toBrowser.write(`${message}\0`);
  }

  #take(chunk: Buffer): void {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(0, start);
      if (end === -1) break;
      const piece = chunk.subarray(start, end);
      const whole = this.#pending.length === 0 ? piece : Buffer.concat([...this.#pending, piece]);
      this.#pending = [];
      this.#pendingBytes = 0;
      start = end + 1;
      // Decoded per message, never per chunk: a chunk may end in the middle of a character.
      if (whole.length > 0) this.#onMessage(whole.toString("utf-8"));
      if (this.#closed) return;
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      this.#pending.push(rest);
      this.#pendingBytes += rest.length;
      if (this.#pendingBytes > MAX_MESSAGE_BYTES) this.close();
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#pending = [];
    this.#toBrowser.destroy();
    this.#fromBrowser.destroy();
    this.#onClose();
  }
}
