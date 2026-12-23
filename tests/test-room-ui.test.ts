/**
 * The Test Room on the page (src/ui/fleet-test-room.js), its wiring in the Fleet view, the settings switch and the
 * preview frame:
 * - parseSceneMessage: a scene's message is checked (v 1, a known type, exactly its fields, bounded); anything else is
 *   dropped.
 * - gestureGate: an in-scene interaction counts only on the person's own activation, once per activation, while the
 *   page is visible and focused.
 * - stateSender / rateLimiter: the scene's state is sent at most twice a second, the latest value wins; allowances.
 * - the helpers: m:ss, the agents who may join, a pack set's members (shared first, each pinned), error texts, and the
 *   dialogue's rows (host lines and chips after the message they follow).
 * - visibility: never on a guest page, a share link or ?safe=1.
 * - wiring (source text): the canvas's mode and its hides, the scene settings switch beside office packs, the preview's
 *   one mountScene (the only sandbox writer stays mountPreview), the talk's optional `scene` body field, the stylesheet.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
// @ts-expect-error — a JS module of the app, with no types
import * as R from "../src/ui/fleet-test-room.js";
// @ts-expect-error — a JS module of the app, with no types
import { characterThread, gestureOf, pageEnd, SceneDockedDialogue } from "../src/ui/fleet-test-room-dialogue.js";
// @ts-expect-error — a JS module of the app, with no types
import * as TK from "../src/ui/fleet-office-talk.js";
// @ts-expect-error — a JS module of the app, with no types
import * as SM from "../src/ui/settings-model.js";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("parseSceneMessage: the scene's messages, checked", () => {
  it("keeps each protocol message in its checked shape", () => {
    expect(R.parseSceneMessage({ v: 1, type: "state", data: { mood: "happy" } })).toEqual({ type: "state", data: { mood: "happy" } });
    expect(R.parseSceneMessage({ v: 1, type: "activity.done", agent: "atlas" })).toEqual({ type: "activity.done", agent: "atlas" });
    expect(R.parseSceneMessage({ v: 1, type: "interact", agent: "atlas", id: "pat" })).toEqual({ type: "interact", agent: "atlas", id: "pat" });
    expect(R.parseSceneMessage({ v: 1, type: "asset.get", req: "r1", name: "fox.png" })).toEqual({ type: "asset.get", req: "r1", name: "fox.png" });
    expect(R.parseSceneMessage({ v: 1, type: "talk.open", agent: "atlas" })).toEqual({ type: "talk.open", agent: "atlas" });
    expect(R.parseSceneMessage({ v: 1, type: "error", message: "x".repeat(400) })?.message.length).toBe(300);
  });
  it("drops the wrong version, an unknown type, extra fields, and malformed fields", () => {
    const bad: unknown[] = [
      null, "state", [], { type: "state", data: {} }, { v: 2, type: "state", data: {} },
      { v: 1, type: "send", agent: "atlas", text: "hi" },
      { v: 1, type: "activity.done", agent: "atlas", extra: 1 },
      { v: 1, type: "interact", agent: "atlas", id: "Pat!" },
      { v: 1, type: "interact", agent: "atlas", id: "pat", ch: "x" },
      { v: 1, type: "state", data: [1, 2] },
      { v: 1, type: "state", data: { big: "x".repeat(5000) } },
      { v: 1, type: "asset.get", req: 5, name: "a.png" },
      { v: 1, type: "talk.open", agent: "" },
      { v: 1, type: "error", message: 3 },
    ];
    for (const d of bad) expect(R.parseSceneMessage(d)).toBeNull();
  });
  it("refuses a state with a cycle (it cannot be sized)", () => {
    const data: Record<string, unknown> = {};
    data.self = data;
    expect(R.parseSceneMessage({ v: 1, type: "state", data })).toBeNull();
  });
});

describe("gestureGate: one interaction per real activation", () => {
  const env = (o: { active?: boolean; visible?: boolean; focus?: boolean }) => ({
    navigator: { userActivation: { isActive: o.active ?? true } },
    document: { visibilityState: o.visible === false ? "hidden" : "visible", hasFocus: () => o.focus !== false },
  });
  it("accepts a click, drops the rest of that activation, and takes the next one after it has ended", () => {
    const e: any = env({});
    const g = R.gestureGate(e);
    expect(g.offer()).toBe(true);
    expect(g.offer()).toBe(false);
    e.navigator.userActivation.isActive = false;
    g.poll();
    e.navigator.userActivation.isActive = true;
    expect(g.offer()).toBe(true);
  });
  it("without an activation, a hidden page, or an unfocused page, nothing is accepted", () => {
    expect(R.gestureGate(env({ active: false })).offer()).toBe(false);
    expect(R.gestureGate(env({ visible: false })).offer()).toBe(false);
    expect(R.gestureGate(env({ focus: false })).offer()).toBe(false);
  });
  it("an activation seen ended (at an offer) also lets the next one through", () => {
    const e: any = env({});
    const g = R.gestureGate(e);
    expect(g.offer()).toBe(true);
    e.navigator.userActivation.isActive = false;
    expect(g.offer()).toBe(false);
    e.navigator.userActivation.isActive = true;
    expect(g.offer()).toBe(true);
  });
});

describe("stateSender and rateLimiter", () => {
  it("sends at most one state per gap; the latest value wins", () => {
    let clock = 0;
    const sent: unknown[] = [];
    const timers: Array<{ at: number; fn: () => void }> = [];
    const s = R.stateSender({
      send: (d: unknown) => sent.push(d), gapMs: 500, now: () => clock,
      later: (fn: () => void, ms: number) => { timers.push({ at: clock + ms, fn }); return timers.length; },
      cancel: () => undefined,
    });
    s.offer({ n: 1 });
    expect(timers[0].at).toBe(0);
    s.offer({ n: 2 });
    s.offer({ n: 3 });
    clock = 0; timers[0].fn();
    expect(sent).toEqual([{ n: 3 }]);
    clock = 100; s.offer({ n: 4 });
    expect(timers[1].at).toBe(500);
    clock = 500; timers[1].fn();
    expect(sent).toEqual([{ n: 3 }, { n: 4 }]);
  });
  it("a rate limiter allows max calls in any window", () => {
    let t = 0;
    const allow = R.rateLimiter(2, 1000, () => t);
    expect([allow(), allow(), allow()]).toEqual([true, true, false]);
    t = 1000;
    expect(allow()).toBe(true);
  });
});

describe("helpers", () => {
  it("formats seconds as m:ss", () => {
    expect(R.formatRemaining(0)).toBe("0:00");
    expect(R.formatRemaining(65.9)).toBe("1:05");
    expect(R.formatRemaining(-4)).toBe("0:00");
  });
  it("lists only the agents the server named, with their display names", () => {
    expect(R.agentsOf([{ name: "atlas", display_name: "Atlas" }, { name: "pip" }, { display_name: "no name" }, "x", { name: "" }]))
      .toEqual([{ name: "atlas", display: "Atlas" }, { name: "pip", display: "pip" }]);
    expect(R.agentsOf(undefined)).toEqual([]);
  });
  it("a pack set: the shared pack first, each character pack once, every member pinned at its sha; no shared pack, no set", () => {
    const shared = { id: "class", sha: "a".repeat(8) };
    const kids = [{ id: "mika", sha: "b" }, { id: "class", sha: "a" }, { id: "mika", sha: "b" }, { id: "yona", sha: "c" }];
    expect(R.packSetMembers(shared, kids)).toEqual([
      { pack: "class", sha: "aaaaaaaa" }, { pack: "mika", sha: "b" }, { pack: "yona", sha: "c" },
    ]);
    expect(R.packSetMembers(null, kids)).toBeNull();
  });
  it("an error: the server's code in words, else its message, else the status", () => {
    expect(R.errorTextOf({ error: "scene_manifest" }, 400)).toBe("The manifest does not match the format.");
    expect(R.errorTextOf({ error: "boot" }, 409)).toBe("The preview service restarted. Reload this page.");
    expect(R.errorTextOf({ message: "Set id taken" }, 400)).toBe("Set id taken");
    expect(R.errorTextOf({}, 500)).toBe("Could not do that (500).");
    expect(R.errorTextOf({}, 413)).toBe("That file is too large.");
  });
  it("the dialogue's rows: a host line or a chip sits after the message it follows, a new one at the end", () => {
    const msgs = [{ key: "m1", role: "user", text: "hi" }, { key: "m2", role: "agent", text: "hello" }];
    const log = [
      { agent: "atlas", kind: "read", text: "state", anchor: "m1" },
      { agent: "atlas", kind: "line", text: "Pat", anchor: "m2" },
      { agent: "atlas", kind: "line", text: "later", anchor: null },
      { agent: "pip", kind: "line", text: "other", anchor: "m1" },
    ];
    const rows = R.transcriptRows("atlas", msgs, log).map((r: any) => (r.kind === "msg" ? r.m.key : `${r.it.kind}:${r.it.text}`));
    expect(rows).toEqual(["m1", "read:state", "m2", "line:Pat", "line:later"]);
  });
  it("an interaction's row is the person's localized line, never the message written for the agent", () => {
    const agentLine = '(In the Test Room, the person did "摸頭" to you.)';
    const msgs = [
      { key: "m1", role: "user", text: "hi", messageId: "w-1" },
      { key: "m2", role: "user", text: agentLine, messageId: "w-2" },
      { key: "m3", role: "agent", text: "嗯？", messageId: "w-3" },
    ];
    const line = { agent: "mina", kind: "line", text: "（你對米娜做了「摸頭」）", of: "w-2", anchor: "m1" };
    const rows = R.transcriptRows("mina", msgs, [line]);
    const shown = rows.map((r: any) => (r.kind === "msg" ? r.m.text : r.it.text));
    expect(shown).toEqual(["hi", "（你對米娜做了「摸頭」）", "嗯？"]);
    expect(shown).not.toContain(agentLine);
    // Before the message's own copy arrives, the line waits at its anchor; nothing of the agent's sentence shows.
    expect(R.transcriptRows("mina", msgs.slice(0, 1), [line]).map((r: any) => (r.kind === "msg" ? r.m.text : r.it.text))).toEqual(["hi", "（你對米娜做了「摸頭」）"]);
  });
  it("after a reload, a gesture's message from the history is still drawn as the narration", () => {
    const agentLine = '(In the Test Room, the person did "摸頭" to you.)';
    const msgs = [
      { key: "m1", role: "user", text: agentLine, messageId: "w-1" },
      { key: "m2", role: "agent", text: "嗯？", messageId: "w-2" },
    ];
    const narrate = (g: string) => `（你對米娜做了「${g}」）`;
    const shown = R.transcriptRows("mina", msgs, [], narrate).map((r: any) => (r.kind === "msg" ? r.m.text : r.it.text));
    expect(shown).toEqual(["（你對米娜做了「摸頭」）", "嗯？"]);
    // The agent's own words are never taken for a gesture, and the same sentence typed in a longer message stays as typed.
    const other = [{ key: "a", role: "agent", text: agentLine }, { key: "b", role: "user", text: `${agentLine} ok` }];
    expect(R.transcriptRows("mina", other, [], narrate).map((r: any) => r.kind)).toEqual(["msg", "msg"]);
  });
  it("is offered only on the dashboard: not with a share path, and it is a function either way", () => {
    expect(typeof R.testRoomShown()).toBe("boolean");
    const had = (globalThis as any).location;
    try {
      (globalThis as any).location = { pathname: "/o/abc123" };
      expect(R.testRoomShown()).toBe(false);
      (globalThis as any).location = { pathname: "/ui/fleet/org" };
      expect(R.testRoomShown()).toBe(true);
    } finally {
      (globalThis as any).location = had;
    }
  });
});

describe("agent signals and re-pinning (#4567)", () => {
  const room = new Set(["atlas", "bo"]);
  it("signalOf: traffic between two in the room, heard/answered of one in the room; names and times only", () => {
    expect(R.signalOf({ type: "heard", agent: "atlas", at: 5, n: 1, text: "x" }, room)).toEqual({ type: "heard", agent: "atlas", at: 5 });
    expect(R.signalOf({ type: "answered", agent: "bo", at: 6 }, room)).toEqual({ type: "answered", agent: "bo", at: 6 });
    expect(R.signalOf({ type: "traffic", from: "atlas", to: "bo", kind: "task", state: "delivered", at: 7, id: "x" }, room))
      .toEqual({ type: "traffic", from: "atlas", to: "bo", kind: "task", state: "delivered", at: 7 });
    for (const bad of [
      { type: "heard", agent: "stranger", at: 1 }, { type: "heard", agent: "atlas" }, { type: "heard", agent: "atlas", at: "1" },
      { type: "traffic", from: "atlas", to: "stranger", kind: "send", state: "queued", at: 1 },
      { type: "traffic", from: "atlas", to: "bo", kind: "Hello world", state: "queued", at: 1 }, { type: "act", agent: "atlas", at: 1 }, null,
    ]) expect(R.signalOf(bad, room)).toBeNull();
  });
  it("repinSummary: names the changed members with both versions, says a deleted one stays, and confirms exactly the versions shown", () => {
    const s = R.repinSummary({ changed: [{ pack: "mina", name: "Mina", from: "aaaaaaaaaaaaaaaa", to: "bbbbbbbbbbbbbbbb" }], deleted: ["bo"] });
    expect(s.canRepin).toBe(true);
    expect(s.confirm).toEqual([{ pack: "mina", sha: "bbbbbbbbbbbbbbbb" }]);
    expect(s.lines.join(" ")).toContain("Mina (aaaaaaaaaaaa → bbbbbbbbbbbb)");
    expect(s.lines.join(" ")).toContain("bo");
    const none = R.repinSummary({ changed: [], deleted: ["bo"] });
    expect(none.canRepin).toBe(false);
    expect(none.confirm).toEqual([]);
    expect(R.repinSummary({ changed: "x" })).toBeNull();
  });
  it("the strings: the switch and the re-pin action, in English and Traditional Chinese", () => {
    const text = src("src/ui/fleet-test-room.js");
    for (const k of ["signals:", "signalsHint:", "repin:", "repinTitle:", "repinChanged:", "repinDeleted:", "repinNothing:", "repinDone:", "err_confirm:"]) {
      expect(text.split(`${k} "`).length - 1, k).toBe(2);   // one English, one Traditional Chinese
    }
    expect(text).toContain('signals: "Agent signals"');
    expect(text).toContain('repin: "改用目前的版本"');
  });
});

describe("the view's module", () => {
  it("exports the view and the helpers the page and the tests use", () => {
    expect(typeof R.TestRoomView).toBe("function");
    expect(typeof R.createRun).toBe("function");
    expect(R.testRoomName()).toBe("Test Room");
  });
  it("a run mounts its frame and stops cleanly: the frame is removed and the stop is reported", () => {
    const events: any[] = [];
    let removed = false;
    const frame: any = { contentWindow: {}, remove: () => { removed = true; } };
    const run = R.createRun({
      scene: { id: "s1", name: "Demo", html: "<p>x</p>", manifest: { interactions: [] }, persists: false },
      members: [{ id: "atlas", name: "Atlas", state: "idle" }],
      preview: { mountScene: () => frame }, fetch: async () => { throw new Error("no network in a unit test"); },
      mount: () => undefined, emit: (e: any) => events.push(e), gate: { offer: () => false, poll: () => undefined },
    });
    expect(events[0]).toEqual({ type: "status", status: "starting", note: "" });
    run.stop();
    expect(removed).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "status", status: "stopped" });
  });
});

describe("wiring", () => {
  it("the Fleet canvas: a Test Room mode next to Office, hidden on guest pages, shares and ?safe=1, not in the list or the Live bar", () => {
    const c = src("src/ui/fleet-canvas.js");
    expect(c).toContain('const modeOk = (m) => MODES.includes(m) || (m === "testroom" && testRoomShown());');
    expect(c).toContain('${testRoom ? modeBtn("testroom") : null}');
    expect(c).toContain('mode === "testroom" ? html`<${TestRoomView} org=${org} app=${app} />`');
    expect(c).toContain('const testRoom = testRoomShown();');
    expect(c).toContain('mode !== "list" && mode !== "testroom"');
  });
  it("the scene settings switch follows office packs: DASHBOARD_FEATURES, OFF_UNLESS_ON, scene_access beside office_pack_access", () => {
    expect(SM.DASHBOARD_FEATURES).toContain("scene");
    expect(SM.OFF_UNLESS_ON).toContain("scene");
    expect(SM.SEPARATE_FEATURE_KEYS.scene).toBe("scene_access");
    expect(SM.dashboardDefault({}, "scene")).toBe(false);
    expect(SM.dashboardDefault({ dashboard: { scene: true } }, "scene")).toBe(true);
    expect(SM.dashboardDefault({ scene_access: true }, "scene")).toBe(true);
    expect(SM.dashboardPatchValue({ scene: "on" })).not.toHaveProperty("scene");
    expect(src("src/ui/agent-details-settings.js")).toContain('"office_pack_access", "scene_access"');
    expect(src("src/ui/settings-model.js")).toContain("scene_access: separateChoice(form.dashboard.scene)");
    expect(src("src/ui/settings-model.js")).toContain("scene_access: separateChoice(dashboardForm(inst).scene)");
  });
  it("the strings: the feature and its short name, in English and Traditional Chinese", () => {
    expect(src("src/ui/settings-strings.js")).toMatch(/dashboard_scene: "Test Room: act in the person's own scene \(scene_actions, scene_act\)"/);
    expect(src("src/ui/settings-strings.js")).toMatch(/dashboard_scene: "測試間：/);
    expect(src("src/ui/settings-shared-strings.js")).toContain('dashboardShort_scene: "Test Room"');
    expect(src("src/ui/settings-shared-strings.js")).toContain('dashboardShort_scene: "測試間"');
  });
  it("the preview: mountScene uses mountPreview's sandbox; mountPreview stays the only writer of sandbox", () => {
    const p = src("src/ui/shared/preview.js");
    expect(p).toContain("function mountScene(doc)");
    expect(p).toContain('f.src = cfg.previewOrigin + "/scene";');
    expect(p.match(/setAttribute\("sandbox"/g)?.length).toBe(1);
    expect(p).toContain("mountScene: mountScene");
  });
  it("the talk's send takes an optional `scene` field and sends the body as before without it", async () => {
    const bodies: any[] = [];
    const f = async (url: string, o: any) => { bodies.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ sent: true }) }; };
    const talk = TK.createTalk({ fetch: f, rid: () => "c1" });
    await talk.send("atlas", "hi");
    await talk.send("atlas", "again", { scene: { session: "s-123" } });
    expect(bodies[0]).toEqual({ instance: "atlas", message: "hi", clientId: "c1" });
    expect(bodies[1]).toEqual({ scene: { session: "s-123" }, instance: "atlas", message: "again", clientId: "c1" });
  });
  it("the stylesheet is registered once in the public asset list", () => {
    const a = src("src/auth-api.ts");
    expect(a.match(/"test-room\.css": \{/g)?.length).toBe(1);
    expect(src("src/ui/shared/test-room.css")).toContain(".tr-page");
  });
});

describe("the page renders (the view mounted in the app harness, the API answered by a stub)", () => {
  let p: AppPage;
  const realFetch = globalThis.fetch;
  beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" }); });
  afterAll(async () => { await p.unmount(); p.restore(); (globalThis as any).fetch = realFetch; });
  it("the scene list, the upload form, the pack-set panel and the dialogue; the agents who may join are named", async () => {
    const answers: Record<string, unknown> = {
      "/ui/scenes": { scenes: [{ id: "a1b2c3d4e5f6", name: "Demo room", bytes: 10, sha256: "f".repeat(64), updatedAt: 1, actions: false, packSet: null, manifest: { actions: [], state: [], interactions: [] }, persists: false }],
        limits: {}, packSets: [], agents: [{ name: "atlas", display_name: "Atlas" }], preview: { origin: "https://p.example", bootId: "b".repeat(32) } },
      "/ui/office-skins": { packs: [{ id: "class", name: "Class", sha: "a".repeat(8) }] },
      "/ui/office-pack-sets": { sets: [{ id: "old", name: "Old set", members: [], ok: false, problem: "Member \"mina\" is at version b, not a." },
        { id: "fine", name: "Fine set", members: [], ok: true }] },
    };
    (globalThis as any).fetch = async (url: string) => ({ ok: true, status: 200, json: async () => answers[url] ?? {} });
    const app = { ready: true, instances: [{ name: "atlas", state: "idle" }], needs: [], awaiting: {} };
    await p.mount(h(R.TestRoomView, { org: { instances: { atlas: {} } }, app }));
    await settle(30);
    expect(p.root.textContent).toContain("Demo room");
    fire(p.root.querySelector(".tr-scene"), "click");
    await settle(30);
    const text = p.root.textContent;
    expect(text).toContain("Atlas");
    expect(text).toContain("Who is in the room");
    expect(text).toContain("Pack sets");
    expect(text).toContain("Dialogue");
    expect(text).toContain("Upload a scene");
    // #4567: the scene's Agent signals switch beside Scene actions, off; "Use the current versions" only on the set that is not ok
    const signals = [...p.root.querySelectorAll(".tr-settings label.check")].find((l: any) => l.textContent.includes("Agent signals")) as any;
    expect(signals?.querySelector("input")?.checked).toBe(false);
    expect([...p.root.querySelectorAll(".tr-set-list li")].map((li: any) => li.textContent.includes("Use the current versions"))).toEqual([true, false]);
    expect(text).not.toContain("undefined");
  });
});

describe("a run, end to end over the protocol (fake frame, fake server, real MessageChannel)", () => {
  it("ready → session → handoff (html and one port) → init; events forwarded; the scene's checked messages answered; the end", async () => {
    const g = globalThis as any;
    const listeners: Array<(e: any) => void> = [];
    const saved = { add: g.addEventListener, remove: g.removeEventListener, fetch: g.fetch };
    g.addEventListener = (type: string, fn: (e: any) => void) => { if (type === "message") listeners.push(fn); };
    g.removeEventListener = (type: string, fn: (e: any) => void) => { const i = listeners.indexOf(fn); if (type === "message" && i >= 0) listeners.splice(i, 1); };
    const calls: Array<{ url: string; method: string; body: any }> = [];
    const seen: any[] = [];
    let polls = 0;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    g.fetch = async (url: string, o: any = {}) => {
      const method = o.method || "GET";
      calls.push({ url, method, body: o.body ? JSON.parse(o.body) : undefined });
      const reply = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });
      if (url === "/ui/scene-sessions") return reply({ session: "sess-abcdefgh", scene: {}, saved: { mood: "happy" } });
      if (url.includes("/events?")) {
        polls++;
        if (polls === 1) return reply({ events: [
          { n: 1, type: "act", agent: "atlas", action: "follow", args: {}, label: "Follow me", activity: { action: "follow", remaining_s: 600 } },
          { n: 2, type: "read", agent: "atlas", text: "the envelope" },
          { n: 3, type: "act", agent: "stranger", action: "follow" },
          { n: 4, type: "heard", agent: "atlas", at: 1000, text: "never forwarded" },
          { n: 5, type: "heard", agent: "stranger", at: 1001 },
          { n: 6, type: "traffic", from: "atlas", to: "stranger", kind: "send", state: "queued", at: 1002 },
        ], next: 6 });
        await wait(400);            // the session stays open while the scene talks; then the server says it ended
        return reply({ error: "session_ended" }, 410);
      }
      return reply({ ok: true });
    };
    let scenePort: any = null, handoff: any = null;
    const frame: any = { removed: false, remove() { this.removed = true; } };
    frame.contentWindow = {
      postMessage(msg: any, _origin: string, transfer: any[]) {
        if (msg.type !== "scene") return;
        handoff = msg;
        scenePort = transfer[0];
      },
    };
    const run = R.createRun({
      scene: { id: "scene-1", name: "Demo", html: "<p>demo</p>", manifest: { interactions: [{ id: "pat", label: "Pat" }] }, persists: false },
      members: [{ id: "atlas", name: "Atlas", state: "idle" }],
      preview: { mountScene: () => frame }, fetch: g.fetch,
      mount: () => undefined, emit: (e: any) => seen.push(e), gate: { offer: () => true, poll: () => undefined },
    });
    try {
      for (const fn of [...listeners]) fn({ source: frame.contentWindow, origin: "null", data: { v: 1, type: "ready", ch: null, boot: "boot-1" } });
      await wait(60);
      expect(calls[0]).toMatchObject({ url: "/ui/scene-sessions", method: "POST", body: { scene: "scene-1", boot: "boot-1", members: ["atlas"] } });
      expect(handoff).toMatchObject({ v: 1, type: "scene", html: "<p>demo</p>" });
      expect(handoff.ch).toMatch(/^[0-9a-f]{32}$/);
      // the scene's side of the port: what the host sends it arrives here
      const fromHost: any[] = [];
      scenePort.onmessage = (e: any) => fromHost.push(e.data);
      await wait(60);
      expect(seen.some((e) => e.type === "status" && e.status === "running")).toBe(true);
      expect(seen.find((e) => e.type === "activity")).toMatchObject({ agent: "atlas", action: "follow", label: "Follow me", remaining: 600 });
      expect(seen.find((e) => e.type === "read")).toEqual({ type: "read", agent: "atlas", text: "the envelope" });
      expect(seen.filter((e) => e.type === "activity")).toHaveLength(1);
      // scene → host: a state (sent), an activity done (answered), a message outside the protocol (dropped)
      scenePort.postMessage({ v: 1, type: "state", data: { mood: "sulky" } });
      scenePort.postMessage({ v: 1, type: "activity.done", agent: "atlas" });
      scenePort.postMessage({ v: 1, type: "bogus" });
      await wait(80);
      expect(calls.find((c) => c.url.endsWith("/state"))?.body).toEqual({ data: { mood: "sulky" } });
      expect(calls.find((c) => c.url.endsWith("/activity"))?.body).toEqual({ agent: "atlas", end: "done" });
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(3);
      // host → scene: init first (the members and the saved state), then the act; never the label or the activity
      expect(fromHost[0]).toEqual({ v: 1, type: "init", scene: { id: "scene-1", name: "Demo" },
        manifest: { interactions: [{ id: "pat", label: "Pat" }] }, saved: { mood: "happy" },
        members: [{ id: "atlas", name: "Atlas", state: "idle" }] });
      expect(fromHost.find((m) => m.type === "act")).toEqual({ v: 1, type: "act", agent: "atlas", action: "follow", args: {} });
      // agent signals: the room's agent only, names and the time (the stray text and the stranger's go nowhere)
      expect(fromHost.filter((m) => m.type === "heard" || m.type === "traffic")).toEqual([{ v: 1, type: "heard", agent: "atlas", at: 1000 }]);
      // the end: the server says the session is gone, the frame goes, and nothing is closed (a 410 needs no close)
      await wait(500);
      expect(seen.at(-1)).toMatchObject({ type: "status", status: "ended" });
      expect(frame.removed).toBe(true);
      expect(calls.some((c) => c.url.endsWith("/close"))).toBe(false);
    } finally {
      run.stop();
      g.addEventListener = saved.add; g.removeEventListener = saved.remove; g.fetch = saved.fetch;
    }
  });
});

describe("optional startup and live changes", () => {
  it("sends startup fields, only admitted members, membership changes and visibility changes", async () => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener, document: g.document };
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    g.document = doc;
    const fromHost: any[] = [];
    let port: MessagePort | undefined;
    const contentWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      port!.onmessage = ({ data }) => fromHost.push(data);
    } };
    const agent = { id: "atlas", name: "Atlas", state: "idle" };
    const stranger = { id: "other", name: "Other", state: "idle" };
    const pack = { id: "shared", files: ["one.webp"] };
    const completePolls: Array<(body: unknown) => void> = [];
    const run = R.createRun({
      scene: { id: "scene-1", name: "Demo", html: "<p>Demo</p>", manifest: {},
        features: { startupContext: true, startupSave: true, memberUpdates: true, visibilityUpdates: true } },
      members: [agent, stranger],
      preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: async (url: string) => {
        if (url.startsWith("/ui/scene-sessions/") && url.includes("/events?")) return new Promise(resolve =>
          completePolls.push(body => resolve({ ok: true, json: async () => body })));
        return { ok: true, json: async () => ({ session: "sess-abcdefgh", members: ["atlas"], roster: [agent, stranger], saved: { mood: "calm" }, pack }) };
      },
      mount() {}, emit() {}, gate: { offer: () => true, poll() {} },
    });
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null",
        data: { v: 1, type: "ready", ch: null, boot: "boot-1" } }));
      await expect.poll(() => fromHost[0]).toMatchObject({
        type: "init", mode: "live", visible: true, pack, caps: ["members", "state", "env"],
        save: { mood: "calm" }, saved: { mood: "calm" }, members: [agent],
      });
      for (const roster of [[{ ...agent, state: "working" }, stranger], [{ ...agent, state: "working" }, stranger], [stranger]]) {
        await expect.poll(() => completePolls.length).toBe(1);
        completePolls.shift()!({ roster, events: [] });
      }
      await expect.poll(() => fromHost.at(-1)?.type).toBe("members");
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(() => fromHost.slice(1)).toEqual([
        { v: 1, type: "state", id: "atlas", state: "working" },
        { v: 1, type: "members", members: [] },
        { v: 1, type: "env", visible: false },
      ]);
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});

describe("opt-in scene message compatibility", () => {
  it("accepts the ID request and face hint without relaxing other shapes", () => {
    const d = { v: 1, type: "talk.open", id: "atlas", req: "open-1",
      dock: { mode: "face", left: 0, top: .4, width: 1, height: .3 } };
    expect(R.parseSceneMessage(d)).toBeNull();
    const enabled = { talkOpenId: true };
    expect(R.parseSceneMessage(d, enabled)).toEqual({ type: "talk.open", agent: "atlas", compatibility: true, req: "open-1" });
    expect(R.parseSceneMessage({ ...d, agent: "other" }, enabled)).toBeNull();
    expect(R.parseSceneMessage({ ...d, dock: { ...d.dock, height: Infinity } }, enabled)).toBeNull();
    expect(R.parseSceneMessage({ ...d, dock: { ...d.dock, mode: "phone" } }, enabled)).toBeNull();
    expect(R.parseSceneMessage({ v: 1, type: "scene.action", id: "atlas" }, enabled)).toBeNull();
    expect(R.parseSceneMessage({ v: 1, type: "talk.open", agent: "atlas" }, enabled)).toEqual({ type: "talk.open", agent: "atlas" });
  });

  it("maps scoped action events and picture responses and checks who may open dialogue", async () => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const win = new EventTarget();
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    const fromHost: any[] = [], emitted: any[] = [];
    let port: MessagePort | undefined;
    let sent = false;
    let gesture = false;
    let time = 1_000;
    const contentWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      port!.onmessage = ({ data }) => fromHost.push(data);
    } };
    const request = (url: string) => {
      if (url === "/ui/scene-sessions") return Promise.resolve({ ok: true, json: async () =>
        ({ session: "sess-abcdefgh", scene: { actions: true }, members: ["atlas"] }) });
      if (url.includes("/events?") && !sent) {
        sent = true;
        return Promise.resolve({ ok: true, json: async () => ({ next: 4, events: [
          { type: "act", agent: "atlas", action: "stay", args: {} },
          { type: "act", agent: "atlas", action: "emote", args: { kind: "wave" } },
          { type: "act", agent: "atlas", action: "errand", args: { where: "hall", duration: 30 } },
          { type: "act", agent: "stranger", action: "stay" },
        ] }) });
      }
      if (url.includes("/asset?")) return Promise.resolve({ ok: url.endsWith("diagram.png"),
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
      if (url.endsWith("/close")) return Promise.resolve({ ok: true });
      return new Promise(() => {});
    };
    const run = R.createRun({
      scene: { id: "example", name: "Demo", html: "<p>Demo</p>", manifest: {},
        features: { talkOpenId: true, actionMessage: true, assetBytes: true } },
      members: [{ id: "atlas", name: "Atlas", state: "idle" }],
      preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: request, mount() {}, emit: (event: unknown) => emitted.push(event),
      gate: { offer: () => gesture, poll() {} }, now: () => time,
    });
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null",
        data: { v: 1, type: "ready", ch: null, boot: "boot-1" } }));
      await expect.poll(() => fromHost.length).toBe(4);
      expect(fromHost[0].caps).toEqual(["talk.open", "asset.get", "scene.actions"]);
      expect(fromHost[0]).not.toHaveProperty("mode");
      const actions = fromHost.slice(1);
      expect(actions.map(({ type, id, action, arg }) => ({ type, id, action, arg }))).toEqual([
        { type: "scene.action", id: "atlas", action: "stay", arg: undefined },
        { type: "scene.action", id: "atlas", action: "emote", arg: "wave" },
        { type: "scene.action", id: "atlas", action: "errand", arg: { where: "hall", duration: 30 } },
      ]);
      expect(new Set(actions.map(v => v.request)).size).toBe(3);
      for (const action of actions) expect(action.request).toMatch(/^[0-9a-f-]{36}$/);
      port!.postMessage({ v: 1, type: "asset.get", name: "diagram.png", req: "image-1" });
      port!.postMessage({ v: 1, type: "asset.get", name: "unknown.png", req: "image-2" });
      port!.postMessage({ v: 1, type: "talk.open", id: "atlas", req: "open-1" });
      await expect.poll(() => fromHost.find(m => m.req === "open-1")).toMatchObject({ ok: false, reason: "gesture" });
      gesture = true;
      port!.postMessage({ v: 1, type: "talk.open", id: "stranger", req: "open-2" });
      port!.postMessage({ v: 1, type: "talk.open", id: "atlas", req: "open-3" });
      await expect.poll(() => fromHost.find(m => m.req === "open-3")).toMatchObject({ ok: true, id: "atlas" });
      port!.postMessage({ v: 1, type: "talk.open", id: "atlas", req: "open-4" });
      await expect.poll(() => fromHost.find(m => m.req === "open-4")).toMatchObject({ ok: false, reason: "rate" });
      time += 1_001;
      expect(fromHost.find(m => m.req === "open-2")).toMatchObject({ ok: false, id: null, reason: "unknown" });
      expect(emitted.filter(e => e.type === "talk.open")).toEqual([{ type: "talk.open", agent: "atlas" }]);
      const found = fromHost.find(m => m.req === "image-1");
      expect(found).toMatchObject({ name: "diagram.png", type: "asset" });
      expect(Array.from(new Uint8Array(found.bytes))).toEqual([1, 2, 3]);
      expect(fromHost.find(m => m.req === "image-2")).toEqual({
        v: 1, type: "asset", name: "unknown.png", req: "image-2", bytes: null, missing: "unavailable",
      });
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});

describe("compatibility switches can be enabled independently", () => {
  const switches = [undefined, "startupContext", "startupSave", "memberUpdates", "visibilityUpdates",
    "talkOpenId", "assetBytes", "actionMessage"] as const;
  it.each(switches.map(flag => ({ flag, label: flag ?? "all off" })))("$label only", async ({ flag }) => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener, document: g.document };
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    g.document = doc;
    const inbox: any[] = [];
    let port: MessagePort | undefined;
    let answerPoll: (value: unknown) => void;
    const atlas = { id: "atlas", name: "Atlas", state: "idle" };
    const contentWindow = { postMessage(_message: unknown, _origin: string, [channel]: MessagePort[]) {
      port = channel;
      channel.onmessage = ({ data }) => inbox.push(data);
    } };
    const run = R.createRun({
      scene: { id: "sample", name: "Example", html: "<p>Example</p>", manifest: {},
        features: flag ? { [flag]: true } : {} },
      members: [atlas],
      preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: async (url: string) => {
        if (url.includes("/events?")) return new Promise(resolve => {
          answerPoll = payload => resolve({ ok: true, json: async () => payload });
        });
        if (url.includes("/asset?")) {
          const size = 4 * 1024 ** 2 + (url.endsWith("oversize.png") ? 1 : 0);
          return { ok: true, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => new ArrayBuffer(size) };
        }
        return { ok: true, json: async () => ({
          session: "sess-abcdefgh", scene: { actions: true }, members: ["atlas"], roster: [atlas],
          saved: { points: 2 }, pack: { id: "sample", files: [] },
        }) };
      },
      mount() {}, emit() {}, gate: { offer: () => true, poll() {} },
    });
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null",
        data: { v: 1, type: "ready", ch: null, boot: "boot-1" } }));
      await expect.poll(() => inbox[0]?.type).toBe("init");
      const init = inbox[0];
      if (flag === "startupContext") expect(init).toMatchObject({ mode: "live", visible: true, pack: { id: "sample" } });
      else for (const key of ["mode", "visible", "pack"]) expect(init).not.toHaveProperty(key);
      if (flag === "startupSave") expect(init).toHaveProperty("save", { points: 2 });
      else expect(init).not.toHaveProperty("save");
      expect(init.saved).toEqual({ points: 2 });
      const capability = flag === "memberUpdates" ? ["members", "state"] : flag === "visibilityUpdates" ? ["env"] :
        flag === "talkOpenId" ? ["talk.open"] : flag === "assetBytes" ? ["asset.get"] : flag === "actionMessage" ? ["scene.actions"] : [];
      expect(init.caps ?? []).toEqual(capability);
      answerPoll!({ next: 1, roster: [{ ...atlas, state: "working" }], events: [
        { type: "act", agent: "atlas", action: "wave", args: {} },
      ] });
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      port!.postMessage({ v: 1, type: "talk.open", id: "atlas", req: "talk" });
      for (const name of ["within.png", "oversize.png"]) port!.postMessage({ v: 1, type: "asset.get", name, req: name });
      await expect.poll(() => inbox.some(msg => msg.req === "oversize.png")).toBe(true);
      const mode = flag === "actionMessage" ? "scene.action" : "act";
      expect(inbox.find(msg => msg.type === mode)?.action).toBe("wave");
      expect(inbox.filter(msg => ["act", "scene.action"].includes(msg.type))).toHaveLength(1);
      expect(inbox.filter(msg => ["state", "members"].includes(msg.type))).toEqual(flag === "memberUpdates"
        ? [{ v: 1, type: "state", id: "atlas", state: "working" }] : []);
      expect(inbox.filter(msg => msg.type === "env").map(msg => msg.visible)).toEqual(flag === "visibilityUpdates" ? [true, false] : []);
      expect(inbox.find(msg => msg.req === "talk")?.ok).toBe(flag === "talkOpenId" ? true : undefined);
      const within = inbox.find(msg => msg.req === "within.png");
      const oversize = inbox.find(msg => msg.req === "oversize.png");
      if (flag === "assetBytes") {
        expect(within.bytes.byteLength).toBe(4 * 1024 ** 2);
        expect(oversize).toMatchObject({ bytes: null, missing: "unavailable" });
      } else {
        expect(within).toMatchObject({ ok: true, mime: "image/png" });
        expect(within.data.byteLength).toBe(4 * 1024 ** 2);
        expect(oversize).toMatchObject({ ok: false, error: "unavailable" });
      }
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});


describe("private save bridge", () => {
  it.each([0, 256 * 1024])("limit %i leaves legacy behavior alone or passes save and saved", async saveBytes => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const win = new EventTarget();
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    const received: any[] = [];
    const writes: unknown[] = [];
    let port: MessagePort | undefined;
    const contentWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      scenePort.onmessage = ({ data }) => received.push(data);
    } };
    const run = R.createRun({
      scene: { id: "example", name: "Example", html: "", manifest: {} },
      members: [],
      preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: async (url: string, options: { body?: string } = {}) => {
        if (url.includes("/events?")) return new Promise(() => {});
        if (url.endsWith("/save")) {
          writes.push(JSON.parse(options.body!));
          return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ session: "example-session", saved: { mood: "calm" },
          ...(saveBytes ? { scene: { saveBytes }, save: { progress: [2, 3] } } : {}) }) };
      },
      mount() {}, emit() {}, gate: { offer: () => true, poll() {} },
    });
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null",
        data: { v: 1, type: "ready", ch: null, boot: "boot-1" } }));
      await expect.poll(() => received[0]?.type).toBe("init");
      if (saveBytes) expect(received[0]).toMatchObject({ save: { progress: [2, 3] }, saved: { mood: "calm" }, caps: ["save"] });
      else expect(received[0]).toEqual({ v: 1, type: "init", scene: { id: "example", name: "Example" }, members: [],
        manifest: {}, saved: { mood: "calm" } });
      port!.postMessage({ v: 1, type: "save", data: { progress: [4] }, req: "write-1" });
      port!.postMessage({ v: 1, type: "save", data: { text: "桌".repeat(90_000) }, req: "oversize" });
      if (saveBytes) {
        await expect.poll(() => received.find(message => message.req === "write-1")).toEqual({ v: 1, type: "saved", req: "write-1", ok: true });
        await expect.poll(() => received.find(message => message.req === "oversize")).toEqual({ v: 1, type: "saved", req: "oversize", ok: false });
        expect(writes).toEqual([{ data: { progress: [4] } }]);
      } else {
        await settle(30);
        expect(received).toHaveLength(1);
        expect(writes).toHaveLength(0);
      }
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});

describe("opt-in scene events and larger state", () => {
  it("parses declared events only with their flag and exact fields", () => {
    const event = { v: 1, type: "scene.event", id: "atlas", event: "ready", period: "game/2026-12-07", value: "card" };
    expect(R.parseSceneMessage(event)).toBeNull();
    expect(R.parseSceneMessage(event, { actionReceipt: true })).toBeNull();
    expect(R.parseSceneMessage({ ...event, text: "new turn" }, { sceneEvents: true })).toBeNull();
    expect(R.parseSceneMessage(event, { sceneEvents: true })).toMatchObject({ id: "atlas", event: "ready", value: "card" });
  });

  it("checks the configured state limit using bytes", () => {
    const message = { v: 1, type: "state", data: { text: "語".repeat(2000) } };
    expect(R.parseSceneMessage(message, {}, false, 4000)).toBeNull();
    expect(R.parseSceneMessage(message, {}, false, 7000)).toMatchObject({ type: "state" });
  });
});

describe("scene dialogue compatibility messages", () => {
  const face = { mode: "face", left: .2, top: .7, width: .49, height: .2 };
  const phone = { mode: "phone", left: .4, top: .1, width: .4, height: .8, speaker: "Participant", canWrite: true,
    card: { key: "invite", kind: "invitation", title: "Invitation", lines: ["Meet me"], accept: true, reply: "" },
    report: { key: "work-10", ref: "turn.1", pending: true, unread: true } };

  it("accepts only a pack filename for the face font on open and re-anchor", () => {
    for (const type of ["talk.open", "talk.anchor"]) {
      const read = (fontFile: unknown) => R.parseSceneMessage({ v: 1, type, id: "atlas",
        dock: { ...face, style: { fontFile, font: "serif" } } }, { talkDock: true, talkAnchor: true });
      expect(read("fonts/Title_2.woff2").dock.style.fontFile).toBe("fonts/Title_2.woff2");
      for (const bad of ["", "url(a)", "https://a/f.woff2", "data:font/woff2,x", "f.ttf", "../f.woff2",
        "a//f.woff2", "x".repeat(201) + ".woff2", null, 12]) expect(read(bad)?.dock ?? null).toBeNull();
    }
  });

  it("accepts bounded face styles on open and anchor only, with no styles added by default", () => {
    const style = { color: "#302219", font: "serif", maxSize: 18, background: "#fff", edge: "#abc", radius: 0, primary: "#351", inputInset: .15 };
    const read = (dock: object, type = "talk.open") => R.parseSceneMessage({ v: 1, type, id: "atlas", dock },
      { talkDock: true, talkAnchor: true, talkPhone: true });
    expect(read(face).dock).toEqual(face);
    for (const type of ["talk.open", "talk.anchor"]) expect(read({ ...face, style }, type).dock.style).toEqual(style);
    expect(read({ ...phone, style }).invalidDock).toBe(true);
    for (const bad of [{ font: "url(https://example.org)" }, { color: "transparent" }, { background: "var(--x)" },
      { primary: "#0000" }, { radius: -1 }, { inputInset: .8 }, { maxSize: Infinity }, { maxSize: 1 }, { position: "fixed" }, []]) {
      expect(read({ ...face, style: bad }).invalidDock).toBe(true);
      expect(read({ ...face, style: bad }, "talk.anchor")).toBeNull();
    }
  });

  it("bounds face control alpha, states, line height and edge width on both commands", () => {
    const read = (style: object, type: string) => R.parseSceneMessage({ v: 1, type, id: "atlas", dock: { ...face, style } },
      { talkDock: true, talkAnchor: true });
    const valid = { background: "#fff4", edge: "#01234540", primary: "#ABCd", hover: "#fdc", marker: "#aaBBcc88",
      disabled: { background: "#eeea", color: "#020204ff" }, historyBackground: "#0008", leading: 1.2, edgeWidth: 0 };
    for (const type of ["talk.open", "talk.anchor"]) {
      for (const style of [valid, { leading: 2, edgeWidth: 3 }, { disabled: { color: "#fff" } }, { disabled: { background: "#abc4" } }])
        expect(read(style, type).dock.style).toEqual(style);
      for (const style of [
        ...["background", "edge", "primary", "hover", "marker", "historyBackground"].flatMap(key =>
          ["#fff3", "#ffffff3F", "#fff00", "url(x)", 3].map(value => ({ [key]: value }))),
        { color: "#fffa" }, { disabled: "#333" }, { disabled: null }, { disabled: [] }, { disabled: {} },
        { disabled: { background: "#eee", opacity: 1 } }, { disabled: { color: "#0000" } }, { disabled: { background: "red" } },
        { leading: 1.19 }, { leading: 2.01 }, { leading: "1.5" }, { leading: NaN }, { edgeWidth: -1 }, { edgeWidth: 3.1 }, { edgeWidth: "2" }
      ]) {
        if (type === "talk.open") expect(read(style, type).invalidDock).toBe(true);
        else expect(read(style, type)).toBeNull();
      }
    }
  });

  it("keeps the old receipt shape and gates each new command", () => {
    const open = { v: 1, type: "talk.open", id: "atlas", req: "r1", dock: face };
    expect(R.parseSceneMessage(open)).toBeNull();
    expect(R.parseSceneMessage(open, { talkOpenId: true })).toEqual({ type: "talk.open", agent: "atlas", compatibility: true, req: "r1" });
    expect(R.parseSceneMessage(open, { talkDock: true })).toMatchObject({ dock: face, invalidDock: false });
    expect(R.parseSceneMessage({ ...open, dock: phone }, { talkPhone: true })).toMatchObject({
      dock: { mode: "phone", canWrite: true, card: { key: "invite", canDefer: true }, report: { key: "work-10", pending: true } }
    });
    expect(R.parseSceneMessage({ ...open, dock: phone }, { talkResult: true })).toMatchObject({ dock: null, invalidDock: true });
    const anchor = { v: 1, type: "talk.anchor", id: "atlas", dock: face };
    const close = { v: 1, type: "talk.close", id: "atlas" };
    expect(R.parseSceneMessage(anchor, { talkDock: true })).toBeNull();
    expect(R.parseSceneMessage(anchor, { talkDock: true, talkAnchor: true })).toMatchObject({ agent: "atlas", dock: face });
    expect(R.parseSceneMessage(close, { talkAnchor: true })).toBeNull();
    expect(R.parseSceneMessage(close, { talkClose: true })).toEqual({ type: "talk.close", agent: "atlas" });
    expect(R.parseSceneMessage({ ...close, message: "Injected" }, { talkClose: true })).toBeNull();
    expect(R.parseSceneMessage({ ...close, type: "talk.phone-action" }, { talkPhoneActions: true })).toBeNull();
  });

  it("uses neutral decisions and retains legacy labels as presentation", () => {
    const open = (reply: string) => R.parseSceneMessage({ v:1, type:"talk.open", id:"atlas",
      dock:{ ...phone, card:{ ...phone.card, reply, canDefer:true } } }, { talkPhone:true });
    expect(open("accept").dock.card).toMatchObject({ reply:"accept", replyText:"", canDefer:true });
    expect(open("later").dock.card).toMatchObject({ reply:"later", replyText:"", canDefer:true });
    expect(open("See you there").dock.card).toMatchObject({ reply:null, replyText:"See you there" });
  });

  it("rejects offscreen or nonfinite geometry and drops invalid avatar/card fields", () => {
    for (const dock of [{ ...face, left: .9 }, { ...face, height: NaN }, { ...face, top: 0 }, { ...face, text: "hello" }]) {
      expect(R.parseSceneMessage({ v:1, type:"talk.open", id:"atlas", dock }, { talkDock: true })).toMatchObject({ invalidDock: true });
    }
    expect(R.parseSceneMessage({ v: 1, type: "talk.open", id: "atlas", dock: {
      ...phone, avatar: { name:"../../unowned.png", x:0,y:0,width:10,height:10,atlasWidth:20,atlasHeight:20 },
      card: { ...phone.card, key: "no / valid" },
    } }, { talkPhone: true })).toMatchObject({ dock: { avatar: null, card: null } });
  });
});

describe("plain dialogue compatibility", () => {
  it("keeps a second draft while a send is pending, and restores a failed draft", async () => {
    let draft = "First";
    let pending = false;
    let finish!: (ok: boolean) => void;
    const messages: string[] = [];
    const begin = () => {
      if (pending) return null;
      pending = true;
      return () => { pending = false; };
    };
    const submit = () => R.sendPlainSceneDraft({
      talk: { send(_agent: string, text: string) {
        messages.push(text);
        return new Promise<boolean>(resolve => { finish = resolve; });
      } },
      agent: "atlas", draft, session: "session", begin,
      setDraft: (value: string | ((previous: string) => string)) => {
        draft = typeof value === "function" ? value(draft) : value;
      },
    });
    const first = submit();
    expect(draft).toBe("");
    draft = "Second";
    await expect(submit()).resolves.toBe(false);
    expect(draft).toBe("Second");
    finish(true);
    await expect(first).resolves.toBe(true);
    const second = submit();
    finish(false);
    await expect(second).resolves.toBe(false);
    expect(draft).toBe("Second");
    expect(messages).toEqual(["First", "Second"]);
  });

  it("packs whole phrases, keeping punctuation and closing quotes on the preceding page", () => {
    const pages = (text: string, limit: number) => {
      const result = [], chars = Array.from(text);
      let start = 0;
      while (start < chars.length) {
        const end = pageEnd(chars, start, (line: string) => Array.from(line).length <= limit);
        expect(end).toBeGreaterThan(start);
        result.push(chars.slice(start, end).join(""));
        start = end;
      }
      expect(result.join("")).toBe(text);
      return result;
    };
    expect(pages("甲，乙。丙丁，戊己。", 6)).toEqual(["甲，乙。", "丙丁，戊己。"]);
    expect(pages("Yes,no,maybe!", 8)).toEqual(["Yes,no,", "maybe!"]);
    expect(pages("「好了！」接下來。", 6)).toEqual(["「好了！」", "接下來。"]);
    expect(pages("a,12345678.", 5)).toEqual(["a,", "12345", "678."]);
    expect(pages("甲乙丙丁戊。己庚辛壬癸。", 5)).toEqual(["甲乙丙丁", "戊。", "己庚辛壬", "癸。"]);
    expect(pages("甲乙丙丁。』己庚辛壬癸。", 5)).toEqual(["甲乙丙", "丁。』", "己庚辛壬", "癸。"]);
    expect(pages("甲。", 1)).toEqual(["甲", "。"]);
    expect(pages("0.1234", 4)).toEqual(["0.12", "34"]);
    expect(pages("中🙂", 0)).toEqual(["中", "🙂"]);
  });

  it("fits more than one sentence and always advances", () => {
    const words = Array.from("先等等，還有下一句。再試一次。");
    expect(pageEnd(words, 0, () => true)).toBe(words.length);
    expect(pageEnd(words, 0, (line: string) => line.length <= 7)).toBe(4);
    expect(pageEnd(words, 4, () => false)).toBe(5);
  });

  it.each([
    ["all off", {}, false],
    ["legacy id only", { talkOpenId: true }, false],
    ["receipt only", { talkResult: true }, true],
    ["dock only", { talkDock: true }, true],
    ["phone only", { talkPhone: true }, true],
    ["anchor only", { talkAnchor: true }, false],
    ["close only", { talkClose: true }, false],
    ["phases only", { dialoguePhases: true }, true],
    ["phone actions only", { talkPhoneActions: true }, false],
    ["phases and close", { talkResult: true, dialoguePhases: true, talkClose: true }, true],
  ] as const)("keeps the legacy open path and uses the server roster in %s mode", async (label, features, enhanced) => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const win = new EventTarget();
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    const messages: any[] = [], events: any[] = [], requests: string[] = [];
    const atlas = { id:"atlas", name:"Atlas", state:"idle" };
    const other = { id:"other", name:"Other", state:"idle" };
    const revoked = { id:"revoked", name:"Revoked", state:"idle" };
    let port!: MessagePort;
    let gesture = false;
    let gestureCalls = 0;
    let currentTime = 10_000;
    const frameWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      port.onmessage = ({ data }) => messages.push(data);
    } };
    const run = R.createRun({
      scene: { id:"example", name:"Example", html:"", manifest:{}, features },
      members: [atlas, other, revoked],
      preview: { mountScene: () => ({ contentWindow:frameWindow, remove() {} }) },
      fetch: async (url: string, options: { body?: string } = {}) => {
        if (url.includes("/events?")) return new Promise(() => {});
        if (url.endsWith("/dialogue")) {
          requests.push(JSON.parse(options.body!).agent);
          return { ok:true, json: async () => ({ ok:true }) };
        }
        return { ok:true, json: async () => ({ session:"example-session", members:["atlas","other"], roster:[{ ...atlas, name:"Server Atlas" },other] }) };
      },
      mount() {}, emit(e: unknown) { events.push(e); }, now: () => currentTime,
      gate: { offer() { gestureCalls++; return gesture; }, poll() {} },
    });
    const post = (fields: Record<string, unknown>) => port.postMessage({ v:1, type:"talk.open", ...fields });
    const response = (req: string) => messages.find(message => message.req === req);
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source:frameWindow, origin:"null",
        data: { v:1, type:"ready", ch:null, boot:"boot-1" } }));
      await expect.poll(() => messages[0]?.type).toBe("init");
      const caps = [...(enhanced || "talkOpenId" in features ? ["talk.open"] : []),
        ...("talkAnchor" in features ? ["talk.anchor"] : []),
        ...("talkPhone" in features ? ["talk.phone"] : [])];
      expect(messages[0]).toEqual({
        v:1, type:"init", scene:{ id:"example", name:"Example" }, manifest:{}, saved:null,
        members: enhanced ? [{ ...atlas, name:"Server Atlas" }, other] : "talkOpenId" in features ? [atlas, other] : [atlas, other, revoked],
        ...("talkPhone" in features ? { mode:"live" } : {}),
        ...(caps.length ? { caps } : {}),
      });
      if (enhanced) {
        gesture = true;
        post({ id:"revoked", req:"revoked" });
        if ("talkResult" in features) await expect.poll(() => response("revoked")).toMatchObject({ ok:false, reason:"unknown" });
        post({ id:"atlas", req:"first" });
        await expect.poll(() => events.at(-1)?.dialogue).toMatchObject({ agent:"atlas" });
        if ("talkResult" in features) await expect.poll(() => response("first")).toMatchObject({ ok:true, reason:"opened" });
        currentTime += 1050;
        post({ id:"other", req:"switch" });
        await expect.poll(() => events.at(-1)?.dialogue).toMatchObject({ agent:"other" });
        if ("talkResult" in features) await expect.poll(() => response("switch")).toMatchObject({ ok:true, reason:"opened" });
        expect(requests).toEqual(["atlas", "other"]);
        if (label === "phases and close") {
          port.postMessage({ v:1, type:"talk.close", id:"other" });
          await expect.poll(() => messages.filter(m => m.type === "dialogue").map(m => [m.id, m.phase])).toEqual([
            ["atlas","open"], ["atlas","closed"], ["other","open"], ["other","closed"],
          ]);
        }
        currentTime += 1050;
      }
      gesture = false;
      const before = gestureCalls;
      const n = events.length;
      post({ agent:"atlas" });
      await expect.poll(() => events.slice(n).find(e => e.type === "talk.open")).toEqual({ type:"talk.open", agent:"atlas" });
      expect(gestureCalls).toBe(before);
      expect(requests).toEqual(enhanced ? ["atlas","other"] : []);
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});

describe("docked dialogue bridge", () => {
  it.each([true, false])("dashboard Run uses the fresh Office set selection with both suite flags off (selected=%s)", async selected => {
    const NativeEvent = Event;
    const p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" });
    const g = globalThis as any;
    const restore = { fetch: g.fetch, AgendPreview: g.AgendPreview, FontFace: g.FontFace,
      addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const requests: string[] = [];
    const scene = { id: "a1b2c3d4e5f6", name: "Room", sha256: "f".repeat(64), bytes: 10, updatedAt: 1,
      features: { talkDock: true, talkAnchor: true, assetCatalog: false, multiPack: false }, manifest: { actions: [], state: [], interactions: [] } };
    const dock = { mode: "face", left: .2, top: .7, width: .49, height: .2, style: { fontFile: "title.woff2" } };
    let port: MessagePort | undefined;
    try {
      // Node builds MessageEvent lazily from the global Event constructor.
      g.Event = NativeEvent;
      g.navigator.userActivation = { isActive: true };
      Object.assign(p.document, { visibilityState: "visible", hasFocus: () => true });
      const win = new EventTarget();
      g.addEventListener = win.addEventListener.bind(win);
      g.removeEventListener = win.removeEventListener.bind(win);
      g.FontFace = class { async load() { return this; } };
      (p.document as any).fonts = Object.assign(new Set(), { addEventListener() {}, removeEventListener() {} });
      g.AgendPreview = { availability: () => ({ ok: true }), mountScene(doc: Document) {
        const frame = doc.createElement("iframe");
        const target = { postMessage(_msg: unknown, _origin: string, [channel]: MessagePort[]) {
          port = channel;
          channel.onmessage = ({ data }) => {
            if (data.type === "init") channel.postMessage({ v: 1, type: "talk.open", id: "atlas", dock });
          };
        } };
        Object.defineProperty(frame, "contentWindow", { value: target });
        queueMicrotask(() => win.dispatchEvent(Object.assign(new NativeEvent("message"), { source: target, origin: "null", data: { v: 1, type: "ready", ch: null, boot: "boot-1" } })));
        return frame;
      } };
      const answers: Record<string, unknown> = {
        "/ui/scene-sessions/example-session/dialogue": { ok: true },
        "/ui/scenes": { scenes: [{ ...scene, packSet: selected ? null : "stale" }], agents: [{ name: "atlas" }] },
        ["/ui/scenes/" + scene.id]: { ...scene, html: "", packSet: selected ? "example" : null },
        "/ui/scene-sessions": { ok: true, scene, session: "example-session", members: ["atlas"], roster: [{ id: "atlas", name: "Atlas", state: "idle" }] },
      };
      g.fetch = async (url: string) => {
        if (url.includes("/events?")) return new Promise(() => {});
        if (url.includes("/asset?")) {
          requests.push(url);
          return new Response("wOF2", { headers: { "Content-Type": "font/woff2" } });
        }
        return { ok: true, json: async () => answers[url] ?? {} };
      };
      const app = { ready: true, instances: [{ name: "atlas", state: "idle" }], needs: [], awaiting: {} };
      await p.mount(h(R.TestRoomView, { org: { instances: { atlas: {} } }, app }));
      await expect.poll(() => p.root.querySelectorAll(".tr-scene").length).toBe(1);
      fire(p.root.querySelector(".tr-scene"), "click"); await settle();
      fire(p.root.querySelector(".tr-people input"), "change"); await settle();
      fire(p.root.querySelector(".tr-actions .btn-primary"), "click");
      await expect.poll(() => !!p.root.querySelector(".tr-face-tools")).toBe(true);
      await settle();
      expect(requests).toEqual(selected ? [`/ui/scenes/${scene.id}/asset?name=title.woff2&kind=font`] : []);
    } finally {
      port?.close();
      await p.unmount(); p.restore(); Object.assign(g, restore);
    }
  });

  it.each(["assetCatalog", "multiPack", "packSet"])("reads the active face's same-origin font and refuses stale results (%s)", async source => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const win = new EventTarget();
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    const atlas = { id: "atlas", name: "Atlas", state: "idle" };
    const fontFile = "fonts/Title.woff2";
    const dock = { mode: "face", left: .2, top: .7, width: .49, height: .2, style: { fontFile } };
    let port: MessagePort | undefined, view: any;
    const contentWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      scenePort.onmessage = ({ data }) => {
        if (data.type === "init") scenePort.postMessage({ v: 1, type: "talk.open", id: "atlas", dock });
      };
    } };
    const requests: unknown[] = [];
    let result = new Response("wOF2", { headers: { "Content-Type": "font/woff2" } });
    const run = R.createRun({
      scene: { id: "example", sha256: "pin", name: "Example", html: "", manifest: {},
        packSet: source === "packSet" ? "example" : null,
        features: { talkDock: true, talkAnchor: true, multiPack: source === "multiPack", assetCatalog: source === "assetCatalog" } },
      members: [atlas], preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: async (url: string, options: RequestInit) => {
        if (url.includes("/events?")) return new Promise(() => {});
        if (url.includes("/asset?")) { requests.push([url, options]); return result; }
        return { ok: true, json: async () => ({ ok: true, scene: { sha256: "pin" }, session: "example-session", members: ["atlas"], roster: [atlas] }) };
      },
      mount() {}, emit(e: any) { if (e.type === "dialogue.view") view = e.dialogue; }, gate: { offer: () => true, poll() {} },
    });
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null",
        data: { v: 1, type: "ready", ch: null, boot: "boot-1" } }));
      await expect.poll(() => view?.agent).toBe("atlas");
      const token = view.token;
      expect(await run.dialogueFont(token + 1, fontFile)).toBeNull();
      expect(await run.dialogueFont(token, "other.woff2")).toBeNull();
      expect(requests).toEqual([]);
      expect((await run.dialogueFont(token, fontFile)).byteLength).toBe(4);
      expect(requests).toMatchObject([[`/ui/scenes/example/asset?name=fonts%2FTitle.woff2${source === "packSet" ? "" : "&v=pin"}&kind=font`,
        { credentials: "same-origin", mode: "same-origin", redirect: "error" }]]);
      result = new Response("wOF2", { headers: { "Content-Type": "image/png" } });
      expect(await run.dialogueFont(token, fontFile)).toBeNull();
      result = new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers: { "Content-Type": "font/woff2" } });
      expect(await run.dialogueFont(token, fontFile)).toBeNull();
      result = new Response("wOF2", { headers: { "Content-Type": "font/woff2" } });
      const late = run.dialogueFont(token, fontFile);
      run.closeDialogue(token);
      expect(await late).toBeNull();
    } finally { run.stop(); port?.close(); Object.assign(g, restore); }
  });

  it("fences open, anchor, action, send and close to the authorized active contact", async () => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const win = new EventTarget();
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    const received: any[] = [], emitted: any[] = [], admitted: unknown[] = [];
    const atlas = { id: "atlas", name: "Atlas", state: "idle" }, other = { id: "other", name: "Other", state: "idle" };
    let port: MessagePort | undefined;
    const contentWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      scenePort.onmessage = ({ data }) => received.push(data);
    } };
    let userActivated = false;
    const run = R.createRun({
      scene: { id: "example", name: "Example", html: "", manifest: {}, features: {
        talkDock: true, talkPhone: true, talkAnchor: true, talkClose: true, dialoguePhases: true, talkResult: true, talkPhoneActions: true,
      } },
      members: [atlas, other],
      preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: async (url: string, options: { body?: string } = {}) => {
        if (url.includes("/events?")) return new Promise(() => {});
        if (url.endsWith("/dialogue")) {
          admitted.push(JSON.parse(options.body!));
          return { ok: true, json: async () => ({ ok: true }) };
        }
        return { ok: true, json: async () => ({ session: "example-session", members: ["atlas", "other"], roster:[atlas, other] }) };
      },
      mount() {}, emit(e: unknown) { emitted.push(e); }, gate: { offer: () => userActivated, poll() {} },
    });
    const phone = { mode:"phone", top:.1, left:.37, width:.4, height:.84, canWrite:true,
      card:{ key:"daily-card", kind:"task", title:"Request", lines:["One request."], accept:true, reply:"" },
      report:{ key:"work-10", ref:"message.10", pending:true, unread:true } };
    const post = (type: string, fields: Record<string, unknown>) => port!.postMessage({ v:1, type, ...fields });
    const phases = () => received.filter(m => m.type === "dialogue").map(m => m.phase);
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null",
        data: { v:1, type:"ready", ch:null, boot:"boot-1" } }));
      await expect.poll(() => received[0]?.type).toBe("init");
      expect(received[0].caps).toEqual(["talk.open", "talk.anchor", "talk.phone"]);
      post("talk.open", { id:"atlas", dock:phone, req:"without-gesture" });
      await expect.poll(() => received.find(m => m.req === "without-gesture")).toMatchObject({ ok:false, reason:"gesture" });
      expect(admitted).toEqual([]);
      userActivated = true;
      post("talk.open", { id:"atlas", dock:phone, req:"open" });
      await expect.poll(() => received.find(m => m.req === "open")).toMatchObject({ ok:true, reason:"opened" });
      expect(admitted).toEqual([{ agent:"atlas", mode:"phone" }]);
      const view = emitted.find(e => e.type === "dialogue.view").dialogue;
      post("talk.open", { id:"other", dock:phone, req:"second" });
      await expect.poll(() => received.find(m => m.req === "second")).toMatchObject({ ok:false, reason:"busy" });
      post("talk.anchor", { id:"other", dock:{ ...phone, left:.27 } });
      post("talk.anchor", { id:"atlas", dock:{ ...phone, left:.31 } });
      await expect.poll(() => emitted.at(-1).dialogue.dock.left).toBe(.31);
      run.phoneAction(view.token, "accept", "daily-card", false);
      run.phoneAction(view.token, "accept", "other-card", true);
      run.phoneAction(view.token, "accept", "daily-card", true);
      run.phoneAction(view.token, "collect-report", "work-11", true);
      run.phoneAction(view.token, "collect-report", "work-10", true);
      await expect.poll(() => received.filter(m => m.type === "talk.phone-action")).toEqual([
        { v:1, type:"talk.phone-action", id:"atlas", action:"accept", key:"daily-card" },
        { v:1, type:"talk.phone-action", id:"atlas", action:"collect-report", key:"work-10" },
      ]);
      const failed = run.beginDialogueSend(view.token);
      failed(false);
      expect(phases()).toEqual(["open"]);
      const sent = run.beginDialogueSend(view.token);
      expect(run.beginDialogueSend(view.token)).toBeNull();
      post("talk.close", { id:"other" });
      await settle(20);
      expect(emitted.at(-1).dialogue.agent).toBe("atlas");
      run.closeDialogue(view.token);
      expect(phases()).toEqual(["open"]);
      sent(true);
      await expect.poll(phases).toEqual(["open","sent","closed"]);
      expect(run.beginDialogueSend(view.token)).toBeNull();
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});

describe("a conversation with one of an agent's characters (talkCharacter, off by default)", () => {
  const phone = { mode: "phone", left: .4, top: .1, width: .4, height: .8, canWrite: true };

  it("a talk.open may name a character only with the switch on, as an id", () => {
    const open = { v: 1, type: "talk.open", id: "atlas", req: "r1", dock: phone, character: "clerk" };
    expect(R.parseSceneMessage(open, { talkPhone: true })).toBeNull();
    expect(R.parseSceneMessage(open, { talkOpenId: true })).toBeNull();
    expect(R.parseSceneMessage(open, { talkPhone: true, talkCharacter: true })).toMatchObject({ agent: "atlas", character: "clerk", dock: { mode: "phone" } });
    for (const character of ["Clerk", "a b", 3, "", "x".repeat(41)]) {
      expect(R.parseSceneMessage({ ...open, character }, { talkPhone: true, talkCharacter: true })).toBeNull();
    }
    const { character: _none, ...plain } = open;
    expect(R.parseSceneMessage(plain, { talkPhone: true, talkCharacter: true })).not.toHaveProperty("character");
  });

  it("a thread is split by character only for a dialogue opened with the switch on", () => {
    const thread = { loaded: true, loading: false, error: false, msgs: [
      { key: "1", role: "user", text: "hi" }, { key: "2", role: "user", text: "bread?", character: "clerk" },
      { key: "3", role: "agent", text: "coins", character: "clerk" }, { key: "4", role: "agent", text: "halt", character: "guard" },
    ] };
    expect(characterThread(thread, null)).toBe(thread);
    expect(characterThread(thread, { agent: "atlas", name: "Atlas" })).toBe(thread);
    expect(characterThread(thread, { byCharacter: true, character: "clerk" }).msgs.map((m: { key: string }) => m.key)).toEqual(["2", "3"]);
    expect(characterThread(thread, { byCharacter: true, character: null }).msgs.map((m: { key: string }) => m.key)).toEqual(["1"]);
  });

  it("the talk keeps a row's character, its own pending send's too, and sends it in the scene field", async () => {
    const bodies: any[] = [];
    const f = async (url: string, o: any) => {
      if (url.startsWith("/ui/history")) return { ok: true, json: async () => ({ messages: [{ boot: "b", id: 1, role: "agent", text: "coins", ts: "t", character: "clerk" }] }) };
      bodies.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ sent: true }) };
    };
    const talk = TK.createTalk({ fetch: f, rid: () => "c1" });
    await talk.open("atlas");
    expect(talk.thread("atlas").msgs[0]).toMatchObject({ text: "coins", character: "clerk" });
    await talk.send("atlas", "bread?", R.sceneSendOf("s-1", "clerk"));
    await talk.send("atlas", "hi", R.sceneSendOf("s-1", null));
    expect(bodies).toEqual([
      { scene: { session: "s-1", character: "clerk" }, instance: "atlas", message: "bread?", clientId: "c1" },
      { scene: { session: "s-1" }, instance: "atlas", message: "hi", clientId: "c1" },
    ]);
    expect(talk.thread("atlas").msgs.slice(1).map((m: any) => m.character ?? null)).toEqual(["clerk", null]);
    talk.take({ instance: "atlas", boot: "b", id: 9, role: "agent", text: "halt", ts: "t", character: "guard" });
    expect(talk.recent("atlas")).toMatchObject({ text: "halt", character: "guard" });
  });

  it("a gesture's line is shown only in the conversation with the character it was to", () => {
    const msgs = [{ key: "a", role: "user", text: "bread?", character: "clerk" }];
    const log = [{ kind: "line", agent: "atlas", text: "pat clerk", of: "m-c", character: "clerk" },
      { kind: "line", agent: "atlas", text: "pat guard", of: "m-g", character: "guard" },
      { kind: "line", agent: "atlas", text: "pat atlas", of: "m-a" }, { kind: "read", agent: "atlas", text: "page" }];
    const shown = (dialogue: unknown) => R.transcriptRows("atlas", msgs, log, undefined, dialogue).map((r: any) => r.kind === "msg" ? r.m.text : r.it.text);
    expect(shown(null)).toEqual(["bread?", "pat clerk", "pat guard", "pat atlas", "page"]);   // switch off: as before
    expect(shown({ byCharacter: true, character: "clerk" })).toEqual(["bread?", "pat clerk", "page"]);
    expect(shown({ byCharacter: true, character: null })).toEqual(["bread?", "pat atlas", "page"]);
  });

  it("a send refused because the agent is still answering another character says so", async () => {
    const f = async (url: string) => url.startsWith("/ui/history") ? { ok: true, json: async () => ({ messages: [] }) }
      : { ok: false, status: 409, json: async () => ({ error: "character_busy" }) };
    const talk = TK.createTalk({ fetch: f, rid: () => "c1" });
    await talk.open("atlas");
    expect(await talk.send("atlas", "halt", R.sceneSendOf("s-1", "guard"))).toBe(false);
    expect(talk.thread("atlas").msgs.at(-1)).toMatchObject({ text: "halt", failed: true, reason: "character_busy", character: "guard" });
    expect(R.errorTextOf({ error: "character_busy" }, 409)).toBe("Still answering another character. Try again when that reply is done.");
    expect(R.errorTextOf({ error: "character" }, 400)).toBe("The scene does not have that character.");
  });

  it("the plain composer sends its dialogue's character", async () => {
    const sent: unknown[] = [];
    await R.sendPlainSceneDraft({ talk: { send: async (...a: unknown[]) => { sent.push(a); return true; } }, agent: "atlas", draft: "hi ",
      session: "s-1", setDraft() {}, begin: () => () => {}, character: "clerk" });
    expect(sent).toEqual([["atlas", "hi", { scene: { session: "s-1", character: "clerk" } }]]);
  });

  for (const on of [false, true]) it(`the bridge ${on ? "opens a declared character's dialogue and names it" : "with the switch off ignores a character, as before"}`, async () => {
    const g = globalThis as any;
    const restore = { addEventListener: g.addEventListener, removeEventListener: g.removeEventListener };
    const win = new EventTarget();
    g.addEventListener = win.addEventListener.bind(win);
    g.removeEventListener = win.removeEventListener.bind(win);
    const received: any[] = [], emitted: any[] = [], admitted: unknown[] = [], gestures: any[] = [];
    const atlas = { id: "atlas", name: "Atlas", state: "idle" };
    let polled = false;
    let port: MessagePort | undefined;
    const contentWindow = { postMessage(_msg: unknown, _origin: string, [scenePort]: MessagePort[]) {
      port = scenePort;
      scenePort.onmessage = ({ data }) => received.push(data);
    } };
    const run = R.createRun({
      scene: { id: "example", name: "Example", html: "", manifest: { characters: [{ id: "clerk", label: "Shop clerk" }, { id: "guard", label: "Gate guard" }], interactions: [{ id: "pat", label: "Pat" }] },
        features: { talkPhone: true, dialoguePhases: true, talkResult: true, ...(on ? { talkCharacter: true } : {}) } },
      members: [atlas],
      preview: { mountScene: () => ({ contentWindow, remove() {} }) },
      fetch: async (url: string, options: { body?: string } = {}) => {
        if (url.includes("/events?")) {
          if (polled) return new Promise(() => {});
          polled = true;   // a gesture's line names a character the manifest declares; any other is dropped
          return { ok: true, json: async () => ({ next: 3, roster: [atlas], events: [
            { type: "line", agent: "atlas", gesture: "Pat", messageId: "m1", character: "guard" },
            { type: "line", agent: "atlas", gesture: "Pat", messageId: "m2", character: "thief" },
            { type: "line", agent: "atlas", gesture: "Pat", messageId: "m3" },
          ] }) };
        }
        if (url === "/ui/send") { gestures.push(JSON.parse(options.body!).scene); return { ok: true, json: async () => ({ sent: true }) }; }
        if (url.endsWith("/dialogue")) { admitted.push(JSON.parse(options.body!)); return { ok: true, json: async () => ({ ok: true }) }; }
        return { ok: true, json: async () => ({ session: "example-session", members: ["atlas"], roster: [atlas] }) };
      },
      mount() {}, emit(e: unknown) { emitted.push(e); }, gate: { offer: () => true, poll() {} },
    });
    const post = (fields: Record<string, unknown>) => port!.postMessage({ v: 1, type: "talk.open", id: "atlas", dock: phone, ...fields });
    const views = () => emitted.filter(e => e.type === "dialogue.view").map(e => e.dialogue);
    try {
      win.dispatchEvent(Object.assign(new Event("message"), { source: contentWindow, origin: "null", data: { v: 1, type: "ready", ch: null, boot: "boot-1" } }));
      await expect.poll(() => received[0]?.type).toBe("init");
      post({ character: "thief", req: "unknown" });
      post({ character: "clerk", req: "clerk" });
      if (!on) {
        await settle(30);
        expect([received.filter(m => m.type === "talk.result"), admitted, views()]).toEqual([[], [], []]);
        post({ req: "plain" });
        await expect.poll(() => received.find(m => m.req === "plain")).toMatchObject({ ok: true, reason: "opened" });
        expect(admitted).toEqual([{ agent: "atlas", mode: "phone" }]);
        expect(views().at(-1)).toEqual({ agent: "atlas", name: "Atlas", dock: expect.any(Object), token: expect.any(Number) });
        return;
      }
      await expect.poll(() => received.find(m => m.req === "clerk")).toMatchObject({ ok: true, reason: "opened" });
      await expect.poll(() => emitted.filter(e => e.type === "line").length).toBe(3);
      expect(emitted.filter(e => e.type === "line").map(e => [e.messageId, e.character ?? null, e.characterName ?? null]))
        .toEqual([["m1", "guard", "Gate guard"], ["m2", null, null], ["m3", null, null]]);
      // A gesture while the clerk's dialogue is open is to the clerk.
      port!.postMessage({ v: 1, type: "interact", agent: "atlas", id: "pat" });
      await expect.poll(() => gestures.length).toBe(1);
      expect(gestures[0]).toEqual({ session: "example-session", interaction: "pat", character: "clerk" });
      expect(received.find(m => m.req === "unknown")).toMatchObject({ ok: false, reason: "character" });
      expect(admitted).toEqual([{ agent: "atlas", mode: "phone", character: "clerk" }]);
      const view = views().at(-1);
      expect(view).toMatchObject({ agent: "atlas", name: "Shop clerk", character: "clerk", byCharacter: true });
      expect(received.filter(m => m.type === "dialogue")).toEqual([{ v: 1, type: "dialogue", id: "atlas", phase: "open", character: "clerk" }]);
      post({ character: "clerk", req: "again" });
      await expect.poll(() => received.find(m => m.req === "again")).toMatchObject({ ok: true, reason: "open" });
      // Another character of the same agent is another conversation: the dock must close first, as for another agent.
      post({ character: "guard", req: "guard" });
      await expect.poll(() => received.find(m => m.req === "guard")).toMatchObject({ ok: false, reason: "busy" });
      run.closeDialogue(view.token);
      await settle(1_050);   // one new dialogue a second
      post({ req: "none" });
      await expect.poll(() => received.find(m => m.req === "none")).toMatchObject({ ok: true, reason: "opened" });
      expect(views().at(-1)).toMatchObject({ name: "Atlas", character: null, byCharacter: true });
      port!.postMessage({ v: 1, type: "interact", agent: "atlas", id: "pat" });
      await expect.poll(() => gestures.length).toBe(2);
      expect(gestures[1]).toEqual({ session: "example-session", interaction: "pat" });
    } finally {
      run.stop();
      port?.close();
      Object.assign(g, restore);
    }
  });
});

describe("a character's conversation, rendered (talkCharacter)", () => {
  let p: AppPage;
  const g = globalThis as any;
  const saved = { getComputedStyle: g.getComputedStyle, matchMedia: g.matchMedia };
  beforeAll(() => {
    p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" });
    g.getComputedStyle = () => ({ fontSize: "16px", lineHeight: "20px" });
    g.matchMedia = () => ({ matches: true });   // reduced motion: a face reply is shown whole at once
  });
  afterAll(async () => { await p.unmount(); p.restore(); Object.assign(g, saved); });
  const thread = { loaded: true, loading: false, error: false, msgs: [
    { key: "1", role: "user", text: "hi there" }, { key: "2", role: "user", text: "bread?", character: "clerk" },
    { key: "3", role: "agent", text: "two coins", character: "clerk" }, { key: "4", role: "agent", text: "halt!", character: "guard" },
  ] };
  const talk = { thread: () => thread, open: async () => {}, subscribe: () => () => {}, recent: () => null };
  const members = [{ id: "atlas", name: "Atlas" }];
  const log = [{ kind: "line", agent: "atlas", text: "(pat to Gate guard)", character: "guard" }];
  const dialogueOf = (dialogue: unknown) => p.mount(h(R.Dialogue, { members, focus: "atlas", setFocus() {}, talk, log, canWrite: true,
    dialogue }));

  it("the plain dialogue: everything with the switch off; with it on, one character's conversation under that character's name", async () => {
    await dialogueOf(null);
    let text = p.root.querySelector(".tr-log").textContent;
    for (const said of ["hi there", "bread?", "two coins", "halt!", "(pat to Gate guard)"]) expect(text).toContain(said);
    await dialogueOf({ agent: "atlas", name: "Shop clerk", byCharacter: true, character: "clerk" });
    text = p.root.querySelector(".tr-log").textContent;
    expect(text).toContain("bread?"); expect(text).toContain("two coins"); expect(text).toContain("Shop clerk");
    for (const other of ["hi there", "halt!", "(pat to Gate guard)"]) expect(text).not.toContain(other);
    await dialogueOf({ agent: "atlas", name: "Atlas", byCharacter: true, character: null });
    text = p.root.querySelector(".tr-log").textContent;
    expect(text).toContain("hi there");
    for (const other of ["bread?", "two coins", "halt!", "(pat to Gate guard)"]) expect(text).not.toContain(other);
  });

  const png = () => new File(["pixels"], "art.png", { type: "image/png" });
  it("an image-only message stays in its character's history after reload", async () => {
    const bodies: unknown[] = [];
    const live = TK.createTalk({ fetch: async (path: string, init: RequestInit) => {
      if (path === "/ui/send") bodies.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ sent: true }) };
    } });
    expect(await live.send("atlas", "", R.sceneSendOf("s", "clerk", ["picture"]))).toBe(true);
    expect(bodies[0]).toMatchObject({ message: "", scene: { session: "s", character: "clerk" }, attachments: ["picture"] });
    expect(live.thread("atlas").msgs[0].hasImage).toBe(true);
    const history = TK.createTalk({ fetch: async () => ({ ok: true, json: async () => ({ messages: [
      { role: "user", boot: "b", id: 1, character: "clerk", text: "", attachments: [{ kind: "photo" }] },
    ] }) }) });
    await history.open("atlas");
    for (const character of ["clerk", "guard"]) {
      await p.mount(h(R.Dialogue, { members, focus: "atlas", talk: history, log, canWrite: true,
        dialogue: { byCharacter: true, character } }));
      expect(p.root.querySelector(".tr-log").textContent.includes("Image attached")).toBe(character === "clerk");
    }
  });

  it.each(["upload", "empty", "edited", "agent", "session", "token"])("isolates a plain image caption across a switch during %s", async timing => {
    const original = g.fetch, sent: unknown[] = [];
    let upload!: () => void, refuse!: () => void;
    const delayed = { ...talk, send(...args: unknown[]) {
      sent.push(args);
      return new Promise<boolean>(resolve => { refuse = () => resolve(false); });
    } };
    const mount = (other: boolean) => p.mount(h(R.Dialogue, {
      members, focus: other && timing === "agent" ? "bob" : "atlas", talk: delayed, log, canWrite: true,
      session: other && timing === "session" ? "other" : "first",
      dialogue: timing === "agent" ? null : { token: other && timing === "token" ? 2 : 1, byCharacter: true,
        character: other && timing !== "session" && timing !== "token" ? "guard" : "clerk" },
    }));
    const edit = async (value: string) => {
      const field = p.root.querySelector("textarea");
      field.value = value;
      fire(field, "input");
      await settle();
    };
    g.fetch = () => new Promise(resolve => {
      upload = () => resolve({ ok: true, json: async () => ({ kind: "photo", id: "picture" }) });
    });
    try {
      await mount(false);
      await edit("clerk caption");
      fire(p.root.querySelector("textarea"), "paste", { clipboardData: { files: [png()] } });
      await settle();
      fire(p.root.querySelector(".tr-compose"), "submit");
      await settle();
      if (timing !== "upload") {
        upload(); await settle();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject(["atlas", "clerk caption", { attachments: ["picture"] }]);
      }
      await mount(true);
      expect(p.root.querySelector("textarea").value).toBe("");
      expect(p.root.querySelector(".tr-picture")).toBeNull();
      if (timing === "edited") await edit("guard caption");
      if (timing === "upload") upload(); else refuse();
      await settle();
      expect(sent).toHaveLength(timing === "upload" ? 0 : 1);
      expect(p.root.querySelector("textarea").value).toBe(timing === "edited" ? "guard caption" : "");
    } finally { g.fetch = original; }
  });

  it.each(["face", "plain"])("uses raw working even when Needs you wins in %s, including during upload", async kind => {
    const original = g.fetch, sent: unknown[] = [];
    let finish!: () => void, uploads = 0;
    const submit = async (...args: unknown[]) => { sent.push(args); return true; };
    const mount = (state: string) => {
      const props = { exec: { atlas: state }, talk: { ...talk, send: submit }, onSend: submit, onClose() {},
        dialogue: { agent: "atlas", name: "Clerk", token: 42, dock: { mode: "face", left: .2, top: .7, width: .49, height: .2 } } };
      return p.mount(kind === "face" ? h(SceneDockedDialogue, props) : h(R.Dialogue, { ...props,
        members: [{ id: "atlas", name: "Atlas", state: "needs" }], focus: "atlas", log, canWrite: true, session: "s" }));
    };
    const drop = async () => {
      fire(p.root.querySelector("textarea"), "drop", { dataTransfer: { files: [png()] } });
      await settle();
    };
    g.fetch = () => new Promise(resolve => {
      uploads++;
      finish = () => resolve({ ok: true, json: async () => ({ kind: "photo", id: "picture" }) });
    });
    try {
      await mount("working"); await drop();
      expect(p.root.querySelector(".tr-picture")).toBeNull();
      expect(uploads).toBe(0);
      await mount("idle"); await drop();
      expect(p.root.querySelector(".tr-picture")).toBeTruthy();
      fire(p.root.querySelector(".tr-compose"), "submit", { isTrusted: true });
      await settle();
      await mount("working");
      finish(); await settle();
      expect(sent).toEqual([]);
      await mount("idle");
      fire(p.root.querySelector(".tr-compose"), "submit", { isTrusted: true });
      await settle();
      finish(); await settle();
      expect(sent).toHaveLength(1);
    } finally { g.fetch = original; }
  });

  it("face drop previews locally, removal cancels, and image-only paste sends upload ids once", async () => {
    const original = g.fetch, sent: unknown[] = [], uploads: unknown[] = [];
    g.fetch = async (path: string, init: RequestInit) => {
      uploads.push([path, init.body]);
      return { ok: true, json: async () => ({ id: "photo1", kind: "photo" }) };
    };
    try {
      await p.mount(h(SceneDockedDialogue, { talk, onSend: async (...args: unknown[]) => { sent.push(args); return true; }, onClose() {},
        dialogue: { agent: "atlas", name: "Clerk", token: 10, dock: { mode: "face", left: .2, top: .7, width: .49, height: .2 } } }));
      const image = png();
      fire(p.root.querySelector(".tr-dock-face"), "drop", { dataTransfer: { files: [image] } });
      await settle();
      expect(p.root.querySelector(".tr-picture img")).toBeTruthy();
      fire(p.root.querySelector(".tr-picture button"), "click");
      await settle();
      expect(p.root.querySelector(".tr-picture")).toBeNull();
      fire(p.root.querySelector("textarea"), "paste", { clipboardData: { files: [image] } });
      await settle();
      expect(uploads).toEqual([]);
      fire(p.root.querySelector(".tr-compose"), "submit", { isTrusted: true });
      await settle();
      expect(uploads).toEqual([["/ui/upload?instance=atlas", image]]);
      expect(sent).toEqual([["", ["photo1"]]]);
      expect(p.root.querySelector(".tr-picture")).toBeNull();
    } finally { g.fetch = original; }
  });

  it("plain composer refuses busy and unsupported drops, checks file limits and discards a late upload on switch", async () => {
    const sent: unknown[] = [];
    const mount = (scope: number, state = "idle", supported = true) => p.mount(h(R.Dialogue, {
      members: [{ id: "atlas", name: "Atlas", state }], focus: "atlas", setFocus() {}, talk: { ...talk, send: (ids: unknown) => sent.push(ids) }, log, session: String(scope), exec: { atlas: state }, supported,
      canWrite: true,
    }));
    const drop = async (...files: unknown[]) => {
      fire(p.root.querySelector(".tr-dialogue"), "drop", { dataTransfer: { files } });
      await settle();
    };
    await mount(1, "working");
    await drop(png());
    expect(p.root.querySelector(".tr-pictures").textContent).toContain("Wait for the character");
    await mount(1, "idle", false);
    await drop(png());
    expect(p.root.querySelector(".tr-picture")).toBeNull();
    await mount(1);
    await drop(new File(["text"], "text.txt", { type: "text/plain" }));
    expect(p.root.querySelector(".tr-pictures").textContent).toContain("PNG");
    await drop({ type: "image/png", size: 51 * 1024 * 1024 });
    expect(p.root.querySelector(".tr-picture")).toBeNull();
    await drop(...Array.from({ length: 101 }, png));
    expect(p.root.querySelectorAll(".tr-picture")).toHaveLength(100);
    const original = g.fetch;
    let finish!: (value: unknown) => void;
    g.fetch = () => new Promise(resolve => { finish = resolve; });
    try {
      fire(p.root.querySelector(".tr-compose"), "submit");
      await settle();
      await mount(2);
      finish({ ok: true, json: async () => ({ kind: "photo", id: "late" }) });
      await settle();
      expect(sent).toEqual([]);
      expect(p.root.querySelector(".tr-picture")).toBeNull();
    } finally { g.fetch = original; }
  });

  it.each(["focus", "upload", "unread"])("delayed pack font preserves a read page and reflows unread text (%s)", async mode => {
    await p.unmount();
    const before = { fetch: g.fetch, FontFace: g.FontFace }, fonts = g.document.fonts;
    let decode!: () => void, finish!: () => void, latest: any;
    const sent: unknown[] = [], listeners = new Set<(agent: string) => void>();
    const live = { ...talk, recent: () => latest, subscribe: (fn: (agent: string) => void) => { listeners.add(fn); return () => listeners.delete(fn); } };
    const say = async (n: number) => { latest = { text: "W".repeat(n) }; for (const fn of listeners) fn("atlas"); await settle(30); };
    g.document.fonts = Object.assign(new Set(), { addEventListener() {}, removeEventListener() {} });
    g.FontFace = class { load() { return new Promise(resolve => { decode = () => resolve(this); }); } };
    g.fetch = () => new Promise(resolve => {
      finish = () => resolve({ ok: true, json: async () => ({ id: "photo", kind: "photo" }) });
    });
    try {
      const mount = (fontFile: string) => p.mount(h(SceneDockedDialogue, { talk: live, readFont: async () => fontFile === "missing.woff2" ? null : new ArrayBuffer(10),
        onSend: async (...args: unknown[]) => { sent.push(args); return true; }, onClose() {},
        dialogue: { agent: "atlas", name: "Clerk", token: 1, dock: { mode: "face", left: .2, top: .7, width: .4, height: .25,
          style: { font: "monospace", fontFile } } } }));
      await mount("title.woff2");
      const box = p.root.querySelector(".tr-dock-face"), field = p.root.querySelector("textarea");
      const ruler = p.root.querySelector(".tr-face-measure");
      p.root.querySelector(".tr-face-page").getBoundingClientRect = () => ({ height: 100 });
      ruler.getBoundingClientRect = () => ({ height: ruler.textContent.length <= (box.style["--tr-face-font"] === "monospace" ? 54 : 32) ? 90 : 120 });
      const length = () => p.root.querySelector(".tr-face-advance .tr-face-line").textContent.length;
      await say(mode === "unread" ? 300 : 45);
      expect(length()).toBe(mode === "unread" ? 54 : 45);
      if (mode === "focus") field.focus();
      if (mode === "upload") {
        fire(field, "paste", { clipboardData: { files: [png()] } });
        await settle();
        fire(p.root.querySelector(".tr-compose"), "submit", { isTrusted: true });
        await settle();
      }
      decode(); await settle(30);
      if (mode === "upload") {
        finish(); await settle();
        expect(sent).toEqual([["", ["photo"]]]);
      }
      if (mode === "focus") {
        expect(field.disabled).toBeFalsy();
        expect(g.document.activeElement === field).toBe(true);
      }
      if (mode !== "unread") {
        expect(length()).toBe(45);
        await say(300);
      }
      expect(length()).toBe(32);
      await mount("missing.woff2");
      await settle(30);
      expect(length()).toBe(54);
      expect(g.document.fonts.size).toBe(0);
    } finally { await p.unmount(); Object.assign(g, before); g.document.fonts = fonts; }
  });

  it("registers a decoded font only for its live face, removes it and ignores late loads", async () => {
    const before = g.FontFace, fonts = g.document.fonts;
    const faces = new Set();
    const decoders: (() => void)[] = [];
    g.document.fonts = faces;
    g.FontFace = class {
      constructor(readonly family: string, readonly source: ArrayBuffer) {}
      load() { return new Promise(resolve => decoders.push(() => resolve(this))); }
    };
    const mount = (fontFile?: string) => p.mount(h(SceneDockedDialogue, { talk,
      readFont: async () => new ArrayBuffer(10),
      dialogue: { agent: "atlas", name: "Clerk", token: 1, dock: { mode: "face", left: .2, top: .7, width: .49, height: .2,
        style: { font: "serif", fontFile } } } }));
    try {
      await mount("first.woff2");
      const family = () => p.root.querySelector(".tr-dock-face").style["--tr-face-font"];
      expect(family()).toBe("serif");
      await mount("second.woff2");
      decoders[0]!(); await settle();
      expect(faces.size).toBe(0);
      decoders[1]!(); await settle();
      expect(faces.size).toBe(1);
      expect(family()).toMatch(/^AgendSceneFont[0-9]+, serif$/);
      await mount();
      expect(faces.size).toBe(0);
      expect(family()).toBe("serif");
    } finally { g.FontFace = before; g.document.fonts = fonts; }
  });

  it("removes overrides when a face dock is re-anchored without a style", async () => {
    const mount = (style?: object, left = .015) => p.mount(h(SceneDockedDialogue, { talk, onSend: async () => true, onClose() {},
      dialogue: { agent: "atlas", name: "Shop clerk", token: 1, dock: { mode: "face", left, top: .90, width: .26, height: .10, style } } }));
    await mount({ color: "#234", radius: 0, inputInset: .25, maxSize: 16, edgeWidth: 0, hover: "#fff9",
      marker: "#ff0", historyBackground: "#453a", disabled: { background: "#123", color: "#aaa" } });
    const box = p.root.querySelector(".tr-dock-face");
    expect(box.style["--tr-face-color"]).toBe("#234");
    expect(box.style["--tr-face-radius"]).toBe("0px");
    expect(box.style["--tr-face-inputInset"]).toBe("25%");
    expect(box.style["--tr-face-maxSize"]).toBe("16px");
    expect(box.style["--tr-face-space"]).toBe("98.5cqw");
    const extra = { edgeWidth: "0px", hover: "#fff9", marker: "#ff0", historyBackground: "#453a", disabledBackground: "#123", disabledColor: "#aaa" };
    for (const [key, value] of Object.entries(extra)) expect(box.style["--tr-face-" + key]).toBe(value);
    await mount({ disabled: { color: "#333" } });
    expect(box.style["--tr-face-disabledBackground"]).toBeUndefined();
    expect(box.style["--tr-face-disabledColor"]).toBe("#333");
    await mount(undefined, .74);
    for (const key of Object.keys(extra)) expect(box.style["--tr-face-" + key]).toBeUndefined();
    expect(box.style["--tr-face-space"]).toBe("26cqw");
    expect(p.root.querySelector(".tr-dock-face") === box).toBe(true);
    expect(box.style["--tr-face-color"]).toBeUndefined();
    expect(box.style["--tr-face-inputInset"]).toBeUndefined();
  });

  it("caps automatic leading on the live page and remeasures on anchor changes", async () => {
    let latest: any = null;
    const listeners = new Set<(agent: string) => void>();
    const live = { ...talk, recent: () => latest, subscribe: (fn: (agent: string) => void) => { listeners.add(fn); return () => listeners.delete(fn); } };
    const mount = (style?: object) => p.mount(h(SceneDockedDialogue, { talk: live, onSend: async () => true, onClose() {},
      dialogue: { agent: "atlas", name: "Atlas", token: 1, dock: { mode: "face", left: .2, top: .7, width: .49, height: .2, style } } }));
    await p.unmount();
    await mount({ leading: 1.25 });
    const area = p.root.querySelector(".tr-face-page");
    area.getBoundingClientRect = () => ({ height: 50 });
    latest = { text: "One line." };
    for (const fn of listeners) fn("atlas");
    await settle(30);
    expect(area.style["--tr-leading"]).toBe("20px");
    await mount({ leading: 1.9 });
    expect(area.style["--tr-leading"]).toBe("25px");
    await mount({ leading: 1.25 });
    await mount();
    expect(area.style["--tr-leading"]).toBe("25px");
  });

  it("a face dialogue shows a live reply only from its own character's conversation", async () => {
    let latest: any = null;
    const subscribers = new Set<(agent: string) => void>();
    const live = { ...talk, recent: () => latest, subscribe: (fn: (agent: string) => void) => { subscribers.add(fn); return () => subscribers.delete(fn); } };
    const say = async (reply: unknown) => { latest = reply; for (const fn of subscribers) fn("atlas"); await settle(30); };
    await p.unmount();
    await p.mount(h(SceneDockedDialogue, { talk: live, onSend: async () => true, onClose() {},
      dialogue: { agent: "atlas", name: "Shop clerk", byCharacter: true, character: "clerk", token: 1,
        dock: { mode: "face", left: .2, top: .7, width: .49, height: .2 } } }));
    p.root.querySelector(".tr-face-page").getBoundingClientRect = () => ({ height: 72 });
    await say({ key: "g", role: "agent", text: "Halt, who goes there?", character: "guard" });
    expect(p.root.textContent).not.toContain("Halt, who goes there?");
    await say({ key: "c", role: "agent", text: "Fresh bread today.", character: "clerk" });
    expect(p.root.textContent).toContain("Fresh bread today.");
  });
});

describe("the phone dock draws an agent's message as the chat does (Markdown, escaped first)", () => {
  let p: AppPage;
  beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" }); });
  afterAll(async () => { await p.unmount(); p.restore(); });
  const phone = { mode: "phone", left: .4, top: .1, width: .4, height: .8, canWrite: true };
  const mountPhone = async (msgs: unknown[], dock: Record<string, unknown> = {}) => {
    const thread = { loaded: true, loading: false, error: false, msgs };
    const talk = { thread: () => thread, open: async () => {}, subscribe: () => () => {}, recent: () => null };
    await p.mount(h(SceneDockedDialogue, { talk, onSend: async () => true, onClose() {}, canAct: true,
      dialogue: { agent: "atlas", name: "Atlas", token: 1, dock: { ...phone, ...dock } } }));
    await settle(30);
    return [...p.root.querySelectorAll(".tr-phone-bubble, .tr-phone-note")];
  };

  it("bold, a list and inline code are drawn; HTML in the text stays text", async () => {
    const [, said] = await mountPhone([
      { key: "1", role: "user", text: "hello" },
      { key: "2", role: "agent", text: "**Ready** with `npm test`\n\n- first\n- second\n\n<img src=x onerror=alert(1)> <script>alert(1)</script>" },
    ]);
    const md = said.querySelector(".tr-md .md");
    expect(md).not.toBeNull();
    expect(md.querySelector("strong").textContent).toBe("Ready");
    expect(md.querySelector("code").textContent).toBe("npm test");
    expect(md.querySelectorAll("li").map((li: any) => li.textContent.trim())).toEqual(["first", "second"]);
    expect(md.querySelector("img")).toBeNull();
    expect(md.querySelector("script")).toBeNull();
    expect(md.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(md.textContent).toContain("<script>alert(1)</script>");
    expect(md.textContent).not.toContain("**");
  });

  it("the person's own message, the scene's offer lines and a report's summary stay plain text", async () => {
    const bubbles = await mountPhone([{ key: "1", role: "user", text: "**mine** <b>bold?</b>" }],
      { card: { key: "offer", lines: ["**an offer**"], accept: false }, });
    expect(bubbles.map((b: any) => b.querySelector(".tr-md"))).toEqual([null, null]);
    expect(bubbles[0].textContent).toContain("**mine** <b>bold?</b>");
    expect(bubbles[1].textContent).toContain("**an offer**");
  });

  it("a gesture's sentence for the agent is shown as the narration, as in the dialogue, never in English as written", async () => {
    const told = '(In the Test Room, the person did "Pat" to you.)';
    const bubbles = await mountPhone([
      { key: "1", role: "user", text: told }, { key: "2", role: "agent", text: "Thanks!" },
      { key: "3", role: "user", text: "(In the Test Room, the person did \"Pat\" to you.) and more" },
    ], { speaker: "Clerk" });
    expect(bubbles).toHaveLength(3);
    expect(bubbles[0].textContent.trim()).toBe("(You did “Pat” to Clerk.)");
    expect(bubbles[2].textContent).toContain("and more");   // only the exact sentence is narration
    for (const b of bubbles.slice(0, 2)) expect(b.textContent).not.toContain("In the Test Room");
    expect(bubbles[0].className).toBe("tr-phone-note");
    expect(bubbles[1].textContent).toContain("Thanks!");
    expect(bubbles[1].querySelector(".tr-phone-speaker")).not.toBeNull();   // the agent's reply after it names its speaker
    // The face box's history shows the same narration.
    await p.mount(h(SceneDockedDialogue, { talk: { thread: () => ({ loaded: true, loading: false, error: false, msgs: [{ key: "1", role: "user", text: told }] }),
      open: async () => {}, subscribe: () => () => {}, recent: () => null }, onSend: async () => true, onClose() {},
      dialogue: { agent: "atlas", name: "Clerk", token: 2, dock: { mode: "face", left: .2, top: .7, width: .49, height: .2 } } }));
    await settle(30);
    fire(p.root.querySelector(".tr-face-tools button"), "click");
    await settle(30);
    const note = p.root.querySelector(".tr-dock-history li");
    expect(note.textContent.trim()).toBe("(You did “Pat” to Clerk.)");
    expect(p.root.textContent).not.toContain(told);
    expect(gestureOf({ role: "agent", text: told })).toBeNull();
    expect(gestureOf({ role: "user", text: told })).toBe("Pat");
  });

  it("the stylesheet keeps a drawn message inside the box: its own white space, wrapped code, a wide bubble for code and tables", () => {
    const css = src("src/ui/shared/test-room.css");
    for (const rule of [".tr-md { white-space: normal; min-width: 0; }", ".tr-md .msg { font-size: inherit; line-height: inherit; }",
      ".tr-md .codeblock pre { white-space: pre-wrap; overflow-wrap: anywhere; }",
      ".tr-phone-bubble:has(.tr-md pre, .tr-md table) { justify-self: stretch; }"]) expect(css).toContain(rule);
    // This module writes no markup itself: chat-thread.js drawMarkdown does (web-csp-1268).
    const dialogue = src("src/ui/fleet-test-room-dialogue.js");
    expect(dialogue).toContain('import { drawMarkdown } from "/assets/chat-thread.js";');
    expect(dialogue).not.toMatch(/innerHTML|dangerouslySetInnerHTML/);
  });
});

describe("the stage on a phone held sideways (fitStage, test-room.css)", () => {
  // A stand-in page: the scrolling area under the header (overflow auto) holds the stage; nothing else scrolls.
  const setup = (touch: boolean) => {
    const props = new Map<string, string>(), scrolled: unknown[] = [], listeners = new Set<() => void>();
    let observed: (() => void) | null = null, disconnected = false;
    const scroller: any = { clientHeight: 286, parentElement: null };
    const card: any = { parentElement: scroller };
    const holder: any = { parentElement: card, scrollIntoView: (o: unknown) => scrolled.push(o),
      style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) } };
    const win: any = {
      getComputedStyle: (el: unknown) => ({ overflowY: el === scroller ? "auto" : "visible" }),
      matchMedia: (q: string) => ({ matches: touch && q === R.SHORT_TOUCH }),
      ResizeObserver: class { constructor(cb: () => void) { observed = cb; } observe() {} disconnect() { disconnected = true; } },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    return { props, scrolled, listeners, scroller, holder, win, resize: () => observed?.(), disconnected: () => disconnected };
  };

  it("keeps --tr-fit at what the scrolling area shows, and brings the stage under the header only on a phone held sideways", () => {
    const phone = setup(true);
    const undo = R.fitStage(phone.holder, phone.win);
    expect(phone.props.get("--tr-fit")).toBe("286px");
    expect(phone.scrolled).toEqual([{ block: "start" }]);
    expect(phone.listeners.size).toBe(0);   // the scrolling area is observed; the window is not
    phone.scroller.clientHeight = 250.6;   // the browser's own bars came back
    phone.resize();
    expect(phone.props.get("--tr-fit")).toBe("250px");
    undo();
    expect([phone.props.has("--tr-fit"), phone.disconnected()]).toEqual([false, true]);

    // No scrolling area: the window's height, kept on its resizes.
    const bare = setup(true);
    bare.holder.parentElement = null;
    Object.assign(bare.win, { innerHeight: 390, visualViewport: { height: 371.5 } });
    const undoBare = R.fitStage(bare.holder, bare.win);
    expect([bare.props.get("--tr-fit"), bare.listeners.size]).toEqual(["371px", 1]);
    bare.win.visualViewport.height = 300;
    for (const fn of bare.listeners) fn();
    expect(bare.props.get("--tr-fit")).toBe("300px");
    undoBare();
    expect(bare.listeners.size).toBe(0);

    const desk = setup(false);
    R.fitStage(desk.holder, desk.win);
    expect(desk.props.get("--tr-fit")).toBe("286px");   // set, but the stylesheet uses it only on a phone held sideways
    expect(desk.scrolled).toEqual([]);
    expect(R.fitStage(null)).toBeTypeOf("function");
  });

  it("the stylesheet caps the stage with it only on a phone held sideways; the desktop and upright sizes stay", () => {
    const css = src("src/ui/shared/test-room.css");
    // The Focus view (test-room-views.test.ts) sizes its running stage by the same height; every other use is the phone's.
    const uses = [...css.matchAll(/var\(--tr-fit/g)].map(m => m.index!)
      .filter(i => !css.slice(css.lastIndexOf("\n", i), i).startsWith("\n.tr-view-focus "));
    expect(uses).toHaveLength(1);
    const query = css.lastIndexOf("@media", uses[0]);
    expect(css.slice(query, css.indexOf("{", query)).trim()).toBe(`@media ${R.SHORT_TOUCH}`);
    expect(css).toContain(".tr-frame .scene-frame { max-height: var(--tr-fit, none); }");
    expect(css).toContain(".scene-frame { display: block; width: 100%; height: min(70vh, 560px);");
    expect(css).toContain(".scene-frame { height: min(60vh, 420px); }");
    // Measured from the start of a run (Focus sizes the busy stage by it), and undone when the run ends.
    expect(src("src/ui/fleet-test-room.js")).toContain('const staged = status.kind === "starting" || status.kind === "running";');
    expect(src("src/ui/fleet-test-room.js")).toContain("useEffect(() => (staged ? fitStage(holder.current) : undefined), [staged]);");
  });
});
