/**
 * M-5771: Three-step first-use guide, short first-agent creation dialog, post-answer
 * "What General can do" starter panel, and first_general security guard.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { appStore, applyStatus } from "/assets/app-store.js";
import { setLang } from "/assets/app-i18n.js";
import { startRouter } from "/assets/app-nav.js";
import { canCreateStore, setNewInstanceOpener, shellStore } from "/assets/app-shell.js";
import { deriveSetupGuide, GENERAL_STARTERS } from "/ui/js/setup-guide-model.js";
import { FirstAgentDialog } from "/ui/js/first-agent-dialog.js";
import { SetupFinishCard, useSetupGuideEmpty } from "/ui/js/setup-finish-card.js";
import { handleWebRequest } from "../src/web-api.js";
import { WebSessionStore, csrfTokenFor, tokenEpoch } from "../src/web-session.js";

describe("setup-guide-model (Preact-free, 2.5 / 3.0 shared)", () => {
  it("returns null for none or already-dismissed answered views", () => {
    expect(deriveSetupGuide(null)).toBeNull();
    expect(deriveSetupGuide({ state: "none" })).toBeNull();
    expect(deriveSetupGuide({ state: "answered", agent: "general", dismissed: true })).toBeNull();
  });

  it("derives all four setup states accurately from real host fields", () => {
    const nothing = deriveSetupGuide({
      state: "open", agent: null, isGeneral: false,
      tool: { ready: false, installed: false, backend: "claude-code", label: "Claude Code", canInstall: true, canSignIn: true },
    })!;
    expect(nothing.mode).toBe("steps");
    expect(nothing.doneCount).toBe(0);
    expect(nothing.steps.map((s: any) => s.status)).toEqual(["current", "upcoming", "upcoming"]);
    expect(nothing.steps[0].kind).toBe("install");
    expect(nothing.steps[2].canAsk).toBe(false);

    const toolReady = deriveSetupGuide({
      state: "open", agent: null, isGeneral: false,
      tool: { ready: true, installed: true, backend: "claude-code", label: "Claude Code", canInstall: true, canSignIn: true },
    })!;
    expect(toolReady.doneCount).toBe(1);
    expect(toolReady.steps.map((s: any) => s.status)).toEqual(["done", "current", "upcoming"]);
    expect(toolReady.steps[2].canAsk).toBe(false);

    const needsSignIn = deriveSetupGuide({
      state: "open", agent: "general", isGeneral: true,
      tool: { ready: false, installed: true, backend: "claude-code", label: "Claude Code", canInstall: true, canSignIn: true },
    })!;
    expect(needsSignIn.doneCount).toBe(1);
    expect(needsSignIn.steps.map((s: any) => s.status)).toEqual(["current", "done", "upcoming"]);
    expect(needsSignIn.steps[0].kind).toBe("signin");
    expect(needsSignIn.steps[2].canAsk).toBe(false);

    const readyToAsk = deriveSetupGuide({
      state: "open", agent: "general", isGeneral: true,
      tool: { ready: true, installed: true, backend: "claude-code", label: "Claude Code", canInstall: true, canSignIn: true },
    })!;
    expect(readyToAsk.doneCount).toBe(2);
    expect(readyToAsk.steps.map((s: any) => s.status)).toEqual(["done", "done", "current"]);
    expect(readyToAsk.steps[2].canAsk).toBe(true);
  });

  it("switches to the 5-starter panel after first answer and adapts for non-General or no-channels runtimes", () => {
    const generalDone = deriveSetupGuide({ state: "answered", agent: "general", isGeneral: true, dismissed: false })!;
    expect(generalDone.mode).toBe("answered");
    expect(generalDone.doneCount).toBe(3);
    expect(generalDone.starters.map((s: any) => s.id)).toEqual(GENERAL_STARTERS.map((s: any) => s.id));
    expect(generalDone.starters[0].action).toBe("send");

    const plainDone = deriveSetupGuide({ state: "answered", agent: "agent-1", isGeneral: false, dismissed: false })!;
    expect(plainDone.starters[0].action).toBe("new-agent");

    const winNoWsl = deriveSetupGuide({ state: "answered", agent: "agent-1", isGeneral: false, dismissed: false }, { supportsChatChannels: false })!;
    expect(winNoWsl.starters.map((s: any) => s.id)).not.toContain("channels");
    expect(winNoWsl.starters).toHaveLength(4);
  });
});

describe("SetupFinishCard & FirstAgentDialog UI (M-5771)", () => {
  let p: AppPage;
  let calls: Array<{ method: string; url: string; body?: unknown }>;
  let host: { status: number; body: Record<string, unknown> };
  const realFetch = globalThis.fetch;

  const session = (admin: boolean) => {
    (p.window as any).AgendAuth = { canWrite: async () => admin, sessionEnded: () => false, onSessionEnd: () => () => {} };
  };

  beforeEach(() => {
    canCreateStore.set({ value: false });
    shellStore.set({ dialog: null });
    p = page({});
    startRouter(p.window as any);
    session(true);
    setLang("en");
    calls = [];
    vi.spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never);
    vi.spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never);
    host = { status: 200, body: { state: "open", agent: null, later: false, dismissed: false, isGeneral: false, line: "" } };
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body: parsedBody });
      if (url.startsWith("/ui/backends")) {
        return { ok: true, status: 200, json: async () => ({ defaultBackend: "claude-code", backends: [{ name: "claude-code", installed: true }] }) } as Response;
      }
      if (url === "/ui/instances" && method === "POST") {
        return { ok: true, status: 200, json: async () => ({ name: parsedBody?.topic_name ?? "general" }) } as Response;
      }
      return { ok: host.status < 400, status: host.status, json: async () => host.body } as Response;
    }) as typeof fetch;
  });

  afterEach(async () => {
    await p.unmount();
    globalThis.fetch = realFetch;
    appStore.set({ setup: null, instances: [] });
    shellStore.set({ dialog: null });
    setNewInstanceOpener(null);
    delete p.document.body.dataset.tier;
    delete p.document.body.dataset.publicLink;
    vi.restoreAllMocks();
  });

  it("renders centered 0/3 guide on empty chat and opens FirstAgentDialog on New agent", async () => {
    applyStatus({ instances: [], setup: { agent: null, later: false } });
    host.body = {
      state: "open", agent: null, later: false, dismissed: false, isGeneral: false, line: "There is no agent yet.",
      tool: { ready: false, installed: false, backend: "claude-code", label: "Claude Code", canInstall: true, canSignIn: true },
    };
    await p.mount(h(SetupFinishCard as any, { empty: true }));
    await settle();

    const section = p.root.querySelector(".setup-guide.is-centered");
    expect(section).not.toBeNull();
    expect(p.root.querySelector(".setup-guide-slot")).toBeNull();
    expect(section.textContent).toContain("0 / 3");
    expect(section.textContent).toContain("Install Claude Code");
    expect(p.root.querySelector('.setup-step[data-step="tool"] a').getAttribute("href")).toBe("/settings/accounts");

    const askBtn = p.root.querySelector('.setup-step[data-step="answer"] button');
    expect(askBtn.disabled).toBe(true);

    const newAgentBtn = p.root.querySelector('.setup-step[data-step="agent"] button');
    fire(newAgentBtn, "click");
    await settle();
    expect(shellStore.get().dialog?.Component).toBe(FirstAgentDialog);
  });

  it("wraps in-chat guide in .setup-guide-slot and sends starter prompts when clicked", async () => {
    applyStatus({ instances: [{ name: "general", general_topic: true }], setup: { agent: "general", later: false, answered: true } });
    host.body = { state: "answered", agent: "general", isGeneral: true, dismissed: false, line: "general answered. Setup is complete." };
    const sent: string[] = [];
    await p.mount(h(SetupFinishCard as any, { name: "general", onSendStarter: (text: string) => sent.push(text) }));
    await settle();

    expect(p.root.querySelector(".setup-guide-slot > .card.setup-guide")).not.toBeNull();
    const starters = [...p.root.querySelectorAll(".setup-starter")];
    expect(starters).toHaveLength(5);
    fire(starters[1], "click");
    await settle();
    expect(sent).toEqual(["Help me set up a recurring schedule or reminder."]);
  });

  it("non-General first agent falls back to requestNewInstance for the create_agent starter", async () => {
    applyStatus({ instances: [{ name: "agent-1" }], setup: { agent: "agent-1", later: false, answered: true } });
    host.body = { state: "answered", agent: "agent-1", isGeneral: false, dismissed: false, line: "agent-1 answered. Setup is complete." };
    const opened = vi.fn();
    setNewInstanceOpener(opened);
    const sent: string[] = [];
    await p.mount(h(SetupFinishCard as any, { name: "agent-1", onSendStarter: (text: string) => sent.push(text) }));
    await settle();

    const firstStarter = p.root.querySelector('.setup-starter[data-starter="create_agent"]');
    fire(firstStarter, "click");
    await settle();
    expect(opened).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
  });

  it("useSetupGuideEmpty is true only for local admin with unfinished setup and no agent", async () => {
    let value = false;
    function Probe() { value = useSetupGuideEmpty(); return null; }
    applyStatus({ instances: [], setup: { agent: null, later: false } });
    await p.mount(h(Probe, {}));
    await settle();
    expect(value).toBe(true);

    applyStatus({ instances: [{ name: "general" }], setup: { agent: "general", later: false } });
    await settle();
    expect(value).toBe(false);
  });

  it("FirstAgentDialog prefills general, sends first_general: true, and supports More settings", async () => {
    const onClose = vi.fn();
    const onMore = vi.fn();
    const onCreated = vi.fn();
    await p.mount(h(FirstAgentDialog as any, { onClose, onMoreSettings: onMore, onCreated, defaultBackend: "claude-code", defaultBackendLabel: "Claude Code", isEmptyFleet: true }));
    await settle();

    const inputs = [...p.root.querySelectorAll("input")] as any[];
    expect(inputs[0].value).toBe("general");
    expect(p.root.textContent).toContain("Claude Code · Runs on the AgEnD computer");

    // Clicking More settings closes short dialog and delegates to full wizard.
    const moreBtn = p.root.querySelector(".first-agent-defaults button");
    fire(moreBtn, "click");
    await settle();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onMore).toHaveBeenCalledOnce();

    // Remount and submit the form.
    await p.unmount();
    onClose.mockClear();
    await p.mount(h(FirstAgentDialog as any, { onClose, onMoreSettings: onMore, onCreated, defaultBackend: "claude-code", defaultBackendLabel: "Claude Code", isEmptyFleet: true }));
    await settle();
    const formInputs = [...p.root.querySelectorAll("input")] as any[];
    formInputs[1].value = "Organize my day";
    fire(formInputs[1], "input");
    await settle();
    const createBtn = [...p.root.querySelectorAll(".dlg-actions button")].at(-1);
    fire(createBtn, "click");
    await settle();

    const post = calls.find(c => c.method === "POST" && c.url === "/ui/instances");
    expect(post?.body).toEqual({
      topic_name: "general",
      description: "Organize my day",
      backend: "claude-code",
      first_general: true,
    });
    expect(onCreated).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(p.window.location.pathname).toBe("/ui/chat/general");
  });
});

describe("POST /ui/instances first_general guard (M-5771)", () => {
  const TOKEN = "f".repeat(48);
  const LOCAL = "http://127.0.0.1:19280";

  function postCreate(instances: Record<string, unknown>, payload: Record<string, unknown>) {
    const sessions = new WebSessionStore();
    const s = sessions.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(TOKEN) } as never);
    const handleCreate = vi.fn(async (...callArgs: any[]) => {
      const respond = callArgs[1] as (r: unknown, e?: string) => void;
      respond({ name: "general" });
    });
    const rawBody = JSON.stringify(payload);
    return new Promise<{ status: number; body: any; handleCreate: typeof handleCreate }>((resolve) => {
      const req = Object.assign(new EventEmitter(), {
        method: "POST",
        url: "/ui/instances",
        headers: {
          host: new URL(LOCAL).host,
          cookie: `agend_session=${s.sessionId}`,
          origin: LOCAL,
          "sec-fetch-site": "same-origin",
          "x-agend-csrf": csrfTokenFor(s.sessionId),
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(rawBody)),
        },
        destroy: vi.fn(),
        resume: vi.fn(),
      });
      let status = 0;
      const res = Object.assign(new EventEmitter(), {
        headersSent: false,
        destroyed: false,
        setHeader() {},
        writeHead: (c: number) => { status = c; },
        end: (t = "") => resolve({ status, body: t ? JSON.parse(String(t)) : null, handleCreate }),
      });
      handleWebRequest(req as never, res as never, new URL("/ui/instances", LOCAL), {
        webToken: TOKEN,
        webSessions: sessions,
        fleetConfig: { defaults: { backend: "claude-code" }, instances },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        getUiStatus: () => ({ instances: [] }),
        markStatusDirty: vi.fn(),
        lifecycle: { handleCreate },
      } as never);
      queueMicrotask(() => {
        req.emit("data", Buffer.from(rawBody));
        req.emit("end");
      });
    });
  }

  it("passes trusted firstGeneral=true only when the fleet has zero instances and strips first_general from createArgs", async () => {
    const emptyRes = await postCreate({}, { topic_name: "general", first_general: true });
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.handleCreate).toHaveBeenCalledOnce();
    const [args, , , , , , , , , , firstGeneral] = emptyRes.handleCreate.mock.calls[0]!;
    expect(firstGeneral).toBe(true);
    expect(args).not.toHaveProperty("first_general");

    const nonEmptyRes = await postCreate({ existing: { working_directory: "/tmp/a" } }, { topic_name: "general", first_general: true });
    expect(nonEmptyRes.status).toBe(200);
    expect(nonEmptyRes.handleCreate).toHaveBeenCalledOnce();
    const [args2, , , , , , , , , , firstGeneral2] = nonEmptyRes.handleCreate.mock.calls[0]!;
    expect(firstGeneral2).toBeUndefined();
    expect(args2).not.toHaveProperty("first_general");
  });
});
