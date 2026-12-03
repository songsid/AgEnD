import { expect, it, vi } from "vitest";
import { h, page, settle } from "./helpers/app-harness.js";
import { createStream } from "/assets/app-stream.js";
import { appStore } from "/assets/app-store.js";
import { RequestContextSettings } from "/ui/js/request-context-control.js";

it.each(["sse", "poll"])("updates the mounted approval switch via %s", async transport => {
  const FrameEvent = Event;
  const tab = page();
  const off = { revision: 1, enabled: false, phase: "off", canChange: true, blockers: [] };
  const on = { ...off, revision: 2, enabled: true, everActivated: true, phase: "on" };
  const settings = vi.fn(async () => Response.json(off));
  const poll = vi.fn(async () => Response.json({ requestContextCutover: on }));
  let source: EventTarget | undefined;
  class FixtureSource extends EventTarget {
    constructor() { super(); source = this; }
    close() {}
  }
  vi.stubGlobal("fetch", settings);
  const stream = createStream({ mode: "full", transport, env: {
    EventSource: FixtureSource, fetch: poll, setTimeout, clearTimeout, setInterval, clearInterval,
  } });
  stream.on("request-context-control", (value: unknown) => appStore.set({ requestContextCutover: value }));
  const checked = () => tab.root.querySelector('input[type="checkbox"]')?.checked;
  try {
    await tab.mount(h(RequestContextSettings, {}));
    await settle();
    expect(checked()).toBe(false);
    stream.start();
    if (transport === "sse") {
      expect(source).toBeDefined();
      source!.dispatchEvent(Object.assign(new FrameEvent("request-context-control"), { data: JSON.stringify(on) }));
    }
    await settle();
    expect(checked()).toBe(true);
    expect(settings).toHaveBeenCalledTimes(1);
    expect(poll).toHaveBeenCalledTimes(transport === "poll" ? 1 : 0);
  } finally {
    stream.close();
    await tab.unmount();
    appStore.set({ requestContextCutover: undefined });
    vi.unstubAllGlobals();
    tab.restore();
  }
});
