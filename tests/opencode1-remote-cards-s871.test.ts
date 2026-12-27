/**
 * S-871 / M-5670: ANSI-styled chat/dashboard buttons for OpenCode 1 held permission dialogs
 * (verified on real OpenCode 1.18.34 and 1.19.6 captures):
 * - Page 1 (`△ Permission required`): Allow once (row 0, horizontal walk) + Reject (Escape);
 *   standing "Allow always" dropped; fails closed at the 15-row silent-clip ceiling (`10-long45`).
 * - Page 2 (`△ Always allow`): Cancel only (Escape -> returns to Page 1); standing "Confirm" stays in terminal.
 * - Manual mode (`skipPermissions: false`) only; `skipPermissions: true` auto-answer stays unchanged.
 * - #6005-class anti-forgery + #6007 clipped Discord/Telegram refusal filtering + admin-only (`webOnly`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCodeBackend } from "../src/backend/opencode.js";
import {
  opencodePermissionBodyCapped,
  readOpencodeAlwaysConfirmCard,
  readOpencodePermissionCard,
} from "../src/backend/opencode-permission.js";
import { FleetManager, remoteCardRequiresAdmin } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { answerRemoteCard, type RemoteCardIo, type RemoteCardKey } from "../src/remote-card-answer.js";

const readFixture = (rel: string) => readFileSync(join(import.meta.dirname, "fixtures", rel), "utf-8");

const dirs: string[] = [];
const fleets: FleetManager[] = [];

afterEach(() => {
  for (const fm of fleets.splice(0)) {
    try { (fm as any).retirePendingNoncePrompts?.(0); } catch { /* noop */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setLocale("en");
});

function makeSimIo(initial: string, onKey: (pane: string, key: RemoteCardKey) => string) {
  let pane = initial;
  let nowMs = 0;
  const keys: RemoteCardKey[] = [];
  const io: RemoteCardIo = {
    locked: fn => fn(),
    read: async () => pane,
    key: async k => {
      keys.push(k);
      pane = onKey(pane, k);
      return true;
    },
    paste: async () => false,
    sleep: async ms => { nowMs += ms; },
    now: () => nowMs,
  };
  return { io, keys };
}

describe("S-871: readOpencodePermissionCard on real OpenCode 1.18.34 & 1.19.6 styled captures", () => {
  const oc118Ext = readFixture("opencode-1.18.34-permission-external-directory.pane.ansi.txt");
  const cur0 = readFixture("opencode-1.19.6-s871/01-normal-cur0.pane.ansi.txt");
  const cur1 = readFixture("opencode-1.19.6-s871/02-normal-cur1.pane.ansi.txt");
  const cur2 = readFixture("opencode-1.19.6-s871/03-normal-cur2.pane.ansi.txt");
  const afterEsc = readFixture("opencode-1.19.6-s871/06-after-always-esc.pane.ansi.txt");
  const wrap300 = readFixture("opencode-1.19.6-s871/08-wrap300.pane.ansi.txt");
  const long45 = readFixture("opencode-1.19.6-s871/10-long45.pane.ansi.txt");
  const extDir = readFixture("opencode-1.19.6-s871/12-ext-dir.pane.ansi.txt");

  it("reads 1.18.34 and 1.19.6 Page 1 captures across cursors 0/1/2, dropping standing 'Allow always'", () => {
    for (const [label, pane, expectedCursor] of [
      ["1.18.34 external_directory", oc118Ext, 0],
      ["1.19.6 cur0", cur0, 0],
      ["1.19.6 cur1 (Allow always focused)", cur1, 1],
      ["1.19.6 cur2 (Reject focused)", cur2, 2],
      ["1.19.6 after Page 2 Escape", afterEsc, 0],
      ["1.19.6 300-char wrapped command", wrap300, 0],
      ["1.19.6 external_directory", extDir, 0],
    ] as const) {
      const card = readOpencodePermissionCard(pane);
      expect(card, label).not.toBeNull();
      expect(card).toMatchObject({
        kind: "question",
        title: "OpenCode",
        approval: true,
        page: "options",
        cursor: expectedCursor,
        freeText: false,
        horizontal: true,
        noSkip: true,
        webOnly: true,
        humanOnly: true,
      });
      expect(remoteCardRequiresAdmin(card!)).toBe(true);
      expect(card!.options).toEqual([
        { n: 1, title: "Allow once", recommended: false, description: null, row: 0 },
        { n: 2, title: "Reject", recommended: false, description: null, submitKey: "Escape" },
      ]);
      expect(card!.options.some(o => /always/i.test(o.title))).toBe(false);
    }

    // Same prompt across cursors 0/1/2 and after Page 2 Escape -> identical identity.
    const id0 = readOpencodePermissionCard(cur0)!.identity;
    expect(readOpencodePermissionCard(cur1)!.identity).toBe(id0);
    expect(readOpencodePermissionCard(cur2)!.identity).toBe(id0);
    expect(readOpencodePermissionCard(afterEsc)!.identity).toBe(id0);

    // 300-char wrapped command is unclipped and preserves all 300 chars in question body.
    expect(opencodePermissionBodyCapped(wrap300)).toBe(false);
    expect(readOpencodePermissionCard(wrap300)!.question).toContain("0123456789");

    // 45-line tall command hits the 15-row silent-clip ceiling -> fails closed (null, text-only hold).
    expect(opencodePermissionBodyCapped(long45)).toBe(true);
    expect(readOpencodePermissionCard(long45)).toBeNull();
  });

  it("walks Left horizontally to Allow once from cursor 0/1/2 and sends Escape directly for Reject", async () => {
    const id = readOpencodePermissionCard(cur0)!.identity;

    // Cursor 0 -> Allow once sends Enter.
    const sim0 = makeSimIo(cur0, (p, k) => (k === "Enter" ? "" : p));
    expect(await answerRemoteCard(sim0.io, readOpencodePermissionCard, id, { kind: "option", n: 1 }))
      .toEqual({ outcome: "answered" });
    expect(sim0.keys).toEqual(["Enter"]);

    // Cursor 1 (Allow always) -> Allow once sends Left then Enter.
    const sim1 = makeSimIo(cur1, (p, k) => (k === "Left" ? cur0 : k === "Enter" ? "" : p));
    expect(await answerRemoteCard(sim1.io, readOpencodePermissionCard, id, { kind: "option", n: 1 }))
      .toEqual({ outcome: "answered" });
    expect(sim1.keys).toEqual(["Left", "Enter"]);

    // Cursor 2 (Reject) -> Allow once sends Left, Left, Enter.
    const sim2 = makeSimIo(cur2, (p, k) => {
      if (k === "Left" && p === cur2) return cur1;
      if (k === "Left" && p === cur1) return cur0;
      if (k === "Enter" && p === cur0) return "";
      return p;
    });
    expect(await answerRemoteCard(sim2.io, readOpencodePermissionCard, id, { kind: "option", n: 1 }))
      .toEqual({ outcome: "answered" });
    expect(sim2.keys).toEqual(["Left", "Left", "Enter"]);

    // Any cursor -> Reject sends Escape directly.
    const simEsc = makeSimIo(cur1, (p, k) => (k === "Escape" ? "" : p));
    expect(await answerRemoteCard(simEsc.io, readOpencodePermissionCard, id, { kind: "option", n: 2 }))
      .toEqual({ outcome: "answered" });
    expect(simEsc.keys).toEqual(["Escape"]);
  });

  it("fails closed on #6005-class anti-forgery attacks (plain text, col-0, duplicate heading, non-SGR, composer below)", () => {
    const plain = readFixture("opencode-1.19.6-s871/01-normal-cur0.pane.txt");
    // 1. Plain unstyled capture (no SGR highlight) -> null.
    expect(readOpencodePermissionCard(plain)).toBeNull();
    // 2. Non-SGR escape sequence -> null.
    expect(readOpencodePermissionCard(`${cur0}\x1b[2J`)).toBeNull();
    // 3. Control character -> null.
    expect(readOpencodePermissionCard(`${cur0}\x07`)).toBeNull();
    // 4. Duplicate heading above -> null.
    expect(readOpencodePermissionCard(`  ┃  △ Permission required\n${cur0}`)).toBeNull();
    // 5. Column-0 row inside body -> null.
    expect(readOpencodePermissionCard(cur0.replace("Patterns", "\nforged-col0"))).toBeNull();
    // 6. Composer row below dialog -> null.
    expect(readOpencodePermissionCard(`${cur0}\n  ctrl+p commands\n`)).toBeNull();
    // 7. Two highlighted pills -> null.
    const twoLit = cur0.replace(
      "\x1b[38;2;128;128;128mAllow always",
      "\x1b[48;2;245;167;66m\x1b[38;2;10;10;10mAllow always",
    );
    expect(readOpencodePermissionCard(twoLit)).toBeNull();
  });
});

describe("S-871: readOpencodeAlwaysConfirmCard (Page 2 '△ Always allow' — Cancel-only via Escape)", () => {
  const alwaysCur0 = readFixture("opencode-1.19.6-s871/04-always-cur0.pane.ansi.txt");
  const alwaysCur1 = readFixture("opencode-1.19.6-s871/05-always-cur1.pane.ansi.txt");
  const page1 = readFixture("opencode-1.19.6-s871/01-normal-cur0.pane.ansi.txt");

  it("reads real 1.19.6 Always-allow page at both cursors, offering ONLY Cancel (Escape) — never Confirm", async () => {
    const c0 = readOpencodeAlwaysConfirmCard(alwaysCur0)!;
    const c1 = readOpencodeAlwaysConfirmCard(alwaysCur1)!;
    expect(c0).not.toBeNull();
    expect(c1).not.toBeNull();
    expect(c0).toMatchObject({
      kind: "question",
      title: "OpenCode",
      approval: true,
      page: "options",
      cursor: null,
      freeText: false,
      noSkip: true,
      webOnly: true,
      humanOnly: true,
    });
    expect(remoteCardRequiresAdmin(c0)).toBe(true);
    // Standing "Confirm" is NEVER offered in chat; only Cancel (Escape -> returns to Page 1).
    expect(c0.options).toEqual([
      { n: 1, title: "Cancel", recommended: true, description: null, submitKey: "Escape" },
    ]);
    expect(c0.identity).toBe(c1.identity);
    expect(c0.question).toContain("△ Always allow");
    expect(c0.question).toContain("/tmp/*");

    // Answering Cancel from either cursor sends Escape directly and returns to Page 1.
    for (const start of [alwaysCur0, alwaysCur1]) {
      const sim = makeSimIo(start, (p, k) => (k === "Escape" ? page1 : p));
      expect(await answerRemoteCard(sim.io, readOpencodeAlwaysConfirmCard, c0.identity, { kind: "option", n: 1 }))
        .toEqual({ outcome: "answered" });
      expect(sim.keys).toEqual(["Escape"]);
    }

    // Page 1 is never misread as Page 2, and vice versa.
    expect(readOpencodeAlwaysConfirmCard(page1)).toBeNull();
    expect(readOpencodePermissionCard(alwaysCur0)).toBeNull();
  });
});

describe("S-871: OpenCodeBackend dialog wiring (manual mode gets styled cards; skipPermissions stays auto-answer)", () => {
  it("attaches remoteCardStyled ONLY when skipPermissions is false", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-oc1-mode-"));
    dirs.push(dir);
    const b = new OpenCodeBackend(dir);

    // Default / manual mode before buildCommand (skipsPermissions=false): holdOnly + remoteCardStyled.
    const heldDialogs = b.getRuntimeDialogs();
    expect(heldDialogs).toHaveLength(2);
    expect(heldDialogs[0]).toMatchObject({ holdOnly: true, humanOnly: true, remoteCardStyled: readOpencodePermissionCard });
    expect(heldDialogs[1]).toMatchObject({ holdOnly: true, humanOnly: true, remoteCardStyled: readOpencodeAlwaysConfirmCard });

    // Explicit manual mode (`skipPermissions: false`): same holdOnly + remoteCardStyled.
    b.buildCommand({ workingDirectory: dir, instanceDir: dir, instanceName: "oc1", mcpServers: {}, skipPermissions: false } as any);
    expect(b.getRuntimeDialogs().map(d => d.remoteCardStyled)).toEqual([readOpencodePermissionCard, readOpencodeAlwaysConfirmCard]);

    // Auto-approve mode (`skipPermissions: true`): Enter / Escape auto-answer unchanged, zero remoteCardStyled.
    b.buildCommand({ workingDirectory: dir, instanceDir: dir, instanceName: "oc1", mcpServers: {}, skipPermissions: true } as any);
    const autoDialogs = b.getRuntimeDialogs();
    expect(autoDialogs.map(d => d.keys)).toEqual([["Enter"], ["Escape"]]);
    expect(autoDialogs.every(d => !d.holdOnly && d.remoteCardStyled === undefined)).toBe(true);
  });
});

describe("S-871 + #6007: Clipped OpenCode 1 approval cards in Discord & Telegram chat offer Reject only + admin-only", () => {
  const cur0 = readFixture("opencode-1.19.6-s871/01-normal-cur0.pane.ansi.txt");

  it.each(["discord", "telegram"] as const)("%s: clipped Page 1 offers Reject only, refuses hidden Allow once and non-admin clicks", async type => {
    setLocale("en");
    const dir = mkdtempSync(join(tmpdir(), `agend-oc1-clip-${type}-`));
    dirs.push(dir);
    vi.stubEnv("AGEND_HOME", dir);
    const fm = new FleetManager(dir);
    fleets.push(fm);

    const adapterId = `${type}-owner`;
    const chatId = "owned-group";
    const threadId = "worker-topic";
    const channel = {
      id: adapterId, type, mode: "topic", group_id: chatId, bot_token_env: "DUMMY_TOKEN",
      access: { mode: "open", allowed_users: ["owner-admin"] },
    };
    const adapter = {
      id: adapterId, type,
      notifyAlert: vi.fn().mockResolvedValue({ messageId: "card-message", chatId, threadId }),
      sendText: vi.fn().mockResolvedValue({ messageId: "outcome", chatId, threadId }),
      editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined),
    } as any;
    fm.fleetConfig = {
      defaults: {},
      channels: [channel],
      instances: { worker: { topic_id: threadId, working_directory: dir } },
    } as any;
    fm.adapter = adapter;
    fm.worlds.set(adapterId, {
      id: adapterId, adapter, groupId: chatId, channelConfig: channel,
      accessManager: { isAllowed: () => true },
    } as any);
    vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});

    const answer = vi.fn().mockResolvedValue({ outcome: "answered" });
    fm.lifecycle.daemons.set("worker", { answerRemoteCard: answer, repostRemoteCard: vi.fn() } as any);

    const baseCard = readOpencodePermissionCard(cur0)!;
    const marker = "hidden-middle-command";
    const clippedCard = {
      ...baseCard,
      question: `${baseCard.question}\n$ echo ${"segment ".repeat(500)}${marker}${" tail".repeat(650)}`,
    };

    await fm.postRemoteCard("worker", clippedCard);

    const web = fm.listWebPrompts()[0]!;
    expect(web.text).toContain(marker);
    expect(web.actions.map(a => a.id)).toEqual(["opt-1", "opt-2"]);

    expect(adapter.notifyAlert.mock.calls[0]![1]).toMatchObject({
      clippedApproval: true,
      choices: [{ id: `card-answer:${web.nonce}:opt-2`, label: "2. Reject" }],
    });

    // Non-admin clicking Reject is refused (webOnly -> requiresAdmin).
    await (fm as any).dispatchAdapterCallback({
      callbackData: `card-answer:${web.nonce}:opt-2`,
      chatId, threadId, messageId: "card-message",
      userId: "non-admin-user", username: "non-admin", ack: vi.fn(),
    }, adapterId, adapter);
    expect(answer).not.toHaveBeenCalled();

    // Admin clicking hidden Allow once (opt-1) in chat is refused without consuming the prompt.
    await (fm as any).dispatchAdapterCallback({
      callbackData: `card-answer:${web.nonce}:opt-1`,
      chatId, threadId, messageId: "card-message",
      userId: "owner-admin", username: "owner-admin", ack: vi.fn(),
    }, adapterId, adapter);
    expect(answer).not.toHaveBeenCalled();
    expect(fm.listWebPrompts()).toHaveLength(1);
  });
});
