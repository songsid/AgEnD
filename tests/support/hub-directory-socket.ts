import { EventEmitter } from "node:events";

/** Inert TLS seam. A password bind waits for physical close after LDAP unbind. */
export class DirectoryTestSocket extends EventEmitter {
  readonly authorized = true;
  readonly encrypted = true;
  destroyed = false;
  closed = false;

  destroy() {
    if (!this.destroyed) {
      this.destroyed = true;
      queueMicrotask(() => {
        this.closed = true;
        this.emit("close");
      });
    }
    return this;
  }
}
