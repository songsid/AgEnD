/**
 * A phone's Hub page for a test of what is scrolled: a top bar of 52 px, and below it the body, the only frame that may move.
 * `place` is where the target starts in the body, `content` how tall the body's content is; both may change while a test runs.
 */
export function scrollFrame(p: { root: any; document: any }, selector: string, start: { place: number; content: number }) {
  const at = { ...start, view: 792 }, body = p.root.querySelector(".panel-body"), proto = Object.getPrototypeOf(p.document.createElement("section")), plain = proto.getBoundingClientRect;
  let now = 0;
  Object.defineProperty(body, "scrollTop", { configurable: true, get: () => now, set: (to: number) => { now = Math.max(0, Math.min(to, at.content - at.view)); } });
  proto.getBoundingClientRect = function () {
    if (this === body) return { ...plain.call(this), top: 52 };
    return this === p.root.querySelector(selector) ? { ...plain.call(this), top: 52 + at.place - now } : plain.call(this);
  };
  return { at, body, /** How far the target is below the top bar. */ below: () => at.place - now };
}
