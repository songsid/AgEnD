/**
 * M-4143: a Hub room's photo whose first load fails loads once more a moment later (the Hub answered 429 while the
 * post's own burst was being served, and an <img> never retries: the just-sent image stayed broken until a reload).
 * Once only, only a Hub room file's inline picture; a Fleet chat picture and an emoji keep what they did.
 * Also: the directory admission says when it refuses, and which bound (never who).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fire, installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { createHubDirectoryAdmission, DIRECTORY_PER_PERSON, DIRECTORY_TOTAL } from "../src/hub/directory/admission.js";
import { HubGroupReadOverload } from "../src/hub/group-policy/store.js";

const ROOM = "7cceac64-0c0b-4739-b2e6-fa0b65ae3617", FILE = "3f7102ad-ca75-42f7-bf85-6d46f4a3aa40";
const HUB_SRC = `/hub/v1/rooms/${ROOM}/files/${FILE}/inline`;

describe("M-4143 a Hub photo that did not load", () => {
  let panel: any, appStore: any, current: AppPage | null = null;
  beforeAll(async () => {
    // @ts-expect-error — a JS module of the app, with no types
    await import("../src/ui/chat-render.js");
    // @ts-expect-error — a JS module of the app, with no types
    await import("../src/ui/preview.js");
    const dom = installDom({ storage: { agend_tour_done: "1" } });
    // @ts-expect-error — a JS module of the app, with no types
    panel = await import("../src/ui/panel-chat.js");
    ({ appStore } = await import("/assets/app-store.js"));
    panel.boot({ stream: { on() {} }, boot: null, deps: { fetch: () => new Promise(() => {}) } });
    appStore.set({ ready: true, instances: [{ name: "w", status: "running" }] });
    dom.restore();
  });
  afterEach(async () => { vi.useRealTimers(); await current?.unmount(); current?.restore(); current = null; });
  const photo = (url: string, id: string) => ({ id, name: "image.png", size: 10, mime: "image/png", kind: "photo", url });

  async function drawn(attachments: unknown[]) {
    panel.store.state.msgs.w = [{ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "", attachments, ts: "2026-01-01T00:00:01Z" }];
    current = page({ storage: { agend_tour_done: "1" } });
    await current.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "w1" }));
    await settle();
    return [...current.root.querySelectorAll(".msg .att-img img")] as any[];
  }

  it("loads once more after a moment; a second failure is left as it is", async () => {
    const [img] = await drawn([photo(HUB_SRC, "a".repeat(32))]);
    expect(img?.getAttribute("src")).toBe(HUB_SRC);
    const set = vi.spyOn(img, "setAttribute"), removed = vi.spyOn(img, "removeAttribute");
    vi.useFakeTimers();
    fire(img, "error", { bubbles: false });                         // as a browser's: it does not bubble
    vi.advanceTimersByTime(1400);
    expect(set).not.toHaveBeenCalledWith("src", HUB_SRC);           // not at once: the burst is still being answered
    vi.advanceTimersByTime(200);
    expect([removed.mock.calls, set.mock.calls.filter(([k]) => k === "src")]).toEqual([[["src"]], [["src", HUB_SRC]]]);
    expect(img.getAttribute("src")).toBe(HUB_SRC);
    fire(img, "error", { bubbles: false });                         // still broken: no second try
    vi.advanceTimersByTime(5000);
    expect(set.mock.calls.filter(([k]) => k === "src")).toHaveLength(1);
  });

  it("a Fleet chat picture is not retried", async () => {
    const [img] = await drawn([photo("", "b".repeat(32))]);
    expect(img?.getAttribute("src")).toBe(`/ui/file/${"b".repeat(32)}`);
    const set = vi.spyOn(img, "setAttribute");
    vi.useFakeTimers();
    fire(img, "error", { bubbles: false });
    vi.advanceTimersByTime(5000);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("M-4143 the directory admission says when it refuses", () => {
  const key = (i: number) => ({ realm: "corp", objectId: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111` });
  it("a person's reads full → 'person'; the Hub's → 'total'; the refusal itself is unchanged", async () => {
    const seen: string[] = [], release: (() => void)[] = [];
    const reads = createHubDirectoryAdmission(() => true, (scope) => seen.push(scope));
    const hold = (k: ReturnType<typeof key>) => reads.withDirectoryRead(k, () => new Promise<void>((y) => release.push(y)));
    const pending = Array.from({ length: DIRECTORY_PER_PERSON }, () => hold(key(0)));
    await expect(reads.withDirectoryRead(key(0), async () => 1)).rejects.toBeInstanceOf(HubGroupReadOverload);
    for (let i = 1; pending.length < DIRECTORY_TOTAL; i++) pending.push(hold(key(i)));
    await expect(reads.withDirectoryRead(key(999), async () => 1)).rejects.toBeInstanceOf(HubGroupReadOverload);
    expect(seen).toEqual(["person", "total"]);
    release.forEach((y) => y()); await Promise.allSettled(pending);
  });
  it("a listener that throws changes nothing", async () => {
    const release: (() => void)[] = [];
    const reads = createHubDirectoryAdmission(() => true, () => { throw new Error("log down"); });
    const pending = Array.from({ length: DIRECTORY_PER_PERSON }, () => reads.withDirectoryRead(key(0), () => new Promise<void>((y) => release.push(y))));
    await expect(reads.withDirectoryRead(key(0), async () => 1)).rejects.toBeInstanceOf(HubGroupReadOverload);
    release.forEach((y) => y()); await Promise.allSettled(pending);
    await expect(reads.withDirectoryRead(key(0), async () => 2)).resolves.toBe(2);
  });
});
