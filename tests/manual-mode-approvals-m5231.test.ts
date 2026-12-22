/**
 * M-5231 (decision e836a515): an agent in manual mode (`skipPermissions: false`) has its tool and file approvals answered
 * by a person; a launch that skips prompts may approve one request, never "always" or "session"; no delivered message
 * answers an approval. Frames are the CLIs' own; where one is composed by hand the test says so.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { GrokBackend } from "../src/backend/grok.js";
import { OpenCodeBackend } from "../src/backend/opencode.js";
import { MuseBackend } from "../src/backend/muse.js";
import { CodexBackend } from "../src/backend/codex.js";
import { grokPermission, grokPermissionActive, grokPermissionCard, grokPermissionIdentity, grokTrust } from "../src/backend/grok-permission.js";
import { answerRemoteCard, type RemoteCardKey } from "../src/remote-card-answer.js";
import type { RuntimeDialog } from "../src/backend/types.js";

const pane = (name: string) => readFileSync(join(__dirname, "fixtures", `${name}.pane.txt`), "utf8");
const M = "grok-permission-m5231/";
const CARDS = ["grok-1.0.52-audit/1.0.50-120/20-approval", "grok-1.0.52-audit/1.0.52-120/20-approval", "grok-1.0.60-audit/1.0.60-approval/20-approval",
  "grok-1.0.67-audit/1.0.62-approval/20-approval", "grok-1.0.67-audit/1.0.67-approval/20-approval", "grok-1.0.70-audit/1.0.70-approval/20-approval",
  "grok-1.0.77-audit/1.0.77-approval/20-approval", "grok-1.0.88-audit/panes/90-approval", "grok-1.0.89-audit/panes/90-approval",
  `${M}1.0.46-card`, `${M}1.0.70-down-0-card`];
const roots: string[] = [];
const temp = () => { const root = mkdtempSync(join(tmpdir(), "agend-m5231-")); roots.push(root); return root; };
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

type Mode = "skip" | "manual" | "unknown";
const TYPES = { grok: GrokBackend, opencode: OpenCodeBackend, muse: MuseBackend, codex: CodexBackend } as const;
function backend(name: keyof typeof TYPES, mode: Mode): any {
  const root = temp(), b: any = new TYPES[name](root);
  if (mode !== "unknown") b.buildCommand({ instanceName: "w", instanceDir: root, workingDirectory: root, mcpServers: {}, skipPermissions: mode === "manual" ? false : undefined });
  return b;
}
const live = (dialogs: RuntimeDialog[], screen: string) => dialogs.find(d => (d.isActive ? d.isActive(screen) : d.pattern.test(screen)));
const answer = (b: any, screen: string) => { const d = live(b.getRuntimeDialogs(), screen); return d ? (d.holdOnly ? "held" : d.keys.join("+")) : "none"; };

describe("Grok's approval card", () => {
  it.each(CARDS)("%s is read with its own choices, and a person sees them", name => {
    const screen = pane(name), card = grokPermission(screen)!;
    expect(card.focused).toBe(true);
    expect(card.options[card.once]).toBe("Yes, proceed");
    expect(card.options.some(o => o.startsWith("No, reject"))).toBe(true);
    const shown = grokPermissionCard(screen)!;
    expect(shown.options.map(o => o.title)).toEqual(card.options);
    expect(shown).toMatchObject({ cursor: card.cursor, noSkip: true, humanOnly: true, freeText: false });
    expect(shown.question).toMatch(/rm -rf|curl|echo/);
  });

  it.each(CARDS)("%s: manual mode and an unknown launch hold it for a person; no key", name => {
    for (const mode of ["manual", "unknown"] as const) {
      const d = live(backend("grok", mode).getRuntimeDialogs(), pane(name))!;
      expect(d).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, interactionKind: "permission" });
      expect(d.remoteCard!(pane(name))).not.toBeNull();
    }
  });

  it("skip mode approves this one request, on a verified mark, and never 'don't ask again'", () => {
    const b = backend("grok", "skip");
    expect(answer(b, pane(`${M}1.0.46-card`))).toBe("Down");          // preselected: "don't ask again for anything"
    expect(answer(b, pane(`${M}1.0.70-down-0-card`))).toBe("Enter");   // on "Yes, proceed"
    expect(answer(b, pane(`${M}1.0.70-down-1`))).toBe("Up");
    expect(answer(b, pane(`${M}1.0.70-down-2`))).toBe("Up");
    for (const name of CARDS) {
      const card = grokPermission(pane(name))!;
      if (answer(b, pane(name)) === "Enter") expect(card.options[card.cursor]).toBe("Yes, proceed");
    }
  });

  it("without the keyboard (after Esc) it is held in every mode, with no buttons", () => {
    const screen = pane(`${M}1.0.70-unfocused`);
    for (const mode of ["skip", "manual"] as const) expect(answer(backend("grok", mode), screen)).toBe("held");
    expect(grokPermissionCard(screen)).toBeNull();
  });

  it("moving the mark is the same request; another command is another one", () => {
    const first = pane(`${M}1.0.70-down-0-card`), id = grokPermissionIdentity(first);
    expect(id).toMatch(/^grok-permission:/);
    for (const name of ["down-1", "down-2", "unfocused"]) expect(grokPermissionIdentity(pane(`${M}1.0.70-${name}`))).toBe(id);
    expect(grokPermissionIdentity(first.replace("rm -rf /tmp/aud-x", "rm -rf /tmp/other"))).not.toBe(id);
  });

  it("a card it cannot read whole is held, not answered (two marks; composed by hand)", () => {
    const odd = pane(`${M}1.0.70-down-0-card`).replace("3 (○)", "3 (●)");
    expect(grokPermission(odd)).toBeNull();
    expect(grokPermissionActive(odd)).toBe(true);
    for (const mode of ["skip", "manual"] as const) expect(answer(backend("grok", mode), odd)).toBe("held");
  });

  it("an answered card, an idle screen, and a card quoted above the input box are not one", () => {
    const ready = pane(`${M}1.0.70-after-once`), quoted = `${pane(`${M}1.0.70-down-0-card`)}\n${ready}`;
    for (const screen of [ready, pane(`${M}1.0.70-after-reject`), pane("grok-1.0.89-audit/panes/approval-120-ready"), quoted]) {
      expect(grokPermissionActive(screen)).toBe(false);
      expect(answer(backend("grok", "manual"), screen)).toBe("none");
    }
  });

  it("the person's choice is walked to and entered on the marked row (real frames after each Down)", async () => {
    const frames = [pane(`${M}1.0.70-down-0-card`), pane(`${M}1.0.70-down-1`)], keys: RemoteCardKey[] = [];
    let screen = frames[0]!, clock = 0;
    const outcome = await answerRemoteCard({
      locked: fn => fn(), read: async () => screen, paste: async () => false, sleep: async ms => { clock += ms; }, now: () => clock,
      key: async key => { keys.push(key); screen = key === "Down" ? frames[1]! : pane(`${M}1.0.70-after-reject`); return true; },
    }, grokPermissionCard, grokPermissionIdentity(screen)!, { kind: "option", n: 3 });
    expect(keys).toEqual(["Down", "Enter"]);
    expect(outcome).toEqual({ outcome: "answered" });
  });
});

describe("no delivered message answers an approval", () => {
  const PROMPTS: Array<[keyof typeof TYPES, string]> = [["grok", "grok-1.0.89-audit/panes/90-approval"], ["grok", `${M}1.0.46-card`],
    ["grok", `${M}1.0.70-unfocused`], ["opencode", "opencode-1.18.34-permission-bash"], ["opencode", "opencode-1.18.34-permission-always-confirm"]];
  it.each(PROMPTS.flatMap(([name, file]) => (["skip", "manual"] as const).map(mode => [name, file, mode] as const)))("%s %s in %s mode: a quiet screen is still not ready", async (name, file, mode) => {
    const root = temp(), logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } };
    const d: any = new Daemon("w", { working_directory: root, backend: name, skipPermissions: mode === "skip", log_level: "silent" } as never, root, true, backend(name, mode), undefined, logger);
    d.tmux = { getWindowId: () => "@1", capturePane: async () => pane(file), capturePaneWithHistory: async () => pane(file) };
    d.isPaneIdleForDelivery = () => true;                              // the card stopped repainting
    d.needsStartupInputProof = () => false;
    expect(await d.paneReadinessForDelivery("@1")).toBe("dialog");
  });
});

describe("a steer and a second Enter meet the card", () => {
  function rig(screens: { now: string }, idle: boolean) {
    const root = temp(), logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } };
    const d: any = new Daemon("w", { working_directory: root, backend: "grok", skipPermissions: false, log_level: "silent" } as never, root, true, backend("grok", "manual"), undefined, logger);
    const sent: string[] = [];
    d.tmux = { getWindowId: () => "@1", capturePane: async () => screens.now, capturePaneWithHistory: async () => screens.now, isWindowAlive: async () => true,
      pasteBuffer: async (text: string) => { sent.push(`paste:${text}`); return true; }, sendSpecialKey: async (key: string) => { sent.push(key); return true; },
      getLastPasteError: () => null, getLastSendSpecialKeyError: () => null };
    d.controlClient = { isIdle: () => idle, getLastOutputTime: () => Date.now(), waitForIdle: async () => idle, waitUntilIdle: async () => idle, waitForOutput: async () => true, on() {}, off() {} };
    d.isPaneIdleForDelivery = () => idle;
    d.needsStartupInputProof = () => false;
    d.waitForPaneReadyForDelivery = async () => false;                 // the card stays up
    return { d, sent };
  }

  it("/steer into the open card, which repaints all the time (busy), types nothing", async () => {
    for (const file of [`${M}1.0.46-card`, `${M}1.0.70-down-0-card`, "grok-1.0.89-audit/panes/90-approval"]) {
      const { d, sent } = rig({ now: pane(file) }, false);
      expect(await d.deliverMessage("please also check the logs", undefined, { steer: true })).toBe(false);
      expect(sent).toEqual([]);
    }
  });

  it("a recovery or defensive Enter is withheld once the message's own turn has put up the card; on the ready screen it goes", async () => {
    const screens = { now: pane("grok-1.0.89-audit/panes/approval-120-ready") }, { d, sent } = rig(screens, true);
    for (const phase of ["unobserved-defensive-retry", "idle-to-busy-retry", "stranded-input-submit"]) {
      expect(await d.sendDeliveryEnter(phase)).toBe(true);
    }
    expect(sent.splice(0)).toEqual(["Enter", "Enter", "Enter"]);
    screens.now = pane("grok-1.0.89-audit/panes/90-approval");
    for (const phase of ["unobserved-defensive-retry", "idle-to-busy-retry", "stranded-input-submit"]) {
      expect(await d.sendDeliveryEnter(phase)).toBe(false);
    }
    expect(sent).toEqual([]);
  });
});

describe("OpenCode 1", () => {
  const FILES = ["external-directory", "bash", "edit", "read-env", "webfetch"].map(kind => `opencode-1.18.34-permission-${kind}`);
  it.each(FILES)("%s: Allow once in skip mode; a person in manual mode or an unknown launch", file => {
    expect(answer(backend("opencode", "skip"), pane(file))).toBe("Enter");
    for (const mode of ["manual", "unknown"] as const) {
      expect(live(backend("opencode", mode).getRuntimeDialogs(), pane(file))).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, interactionKind: "permission" });
    }
  });
  it("the 'Always allow' page is a person's in manual mode, and cancelled in skip mode", () => {
    const page = pane("opencode-1.18.34-permission-always-confirm");
    expect(answer(backend("opencode", "manual"), page)).toBe("held");
    expect(answer(backend("opencode", "skip"), page)).toBe("Escape");
  });
});

describe("Muse's older tool approval (composed by hand: no captured frame has it)", () => {
  const ask = (first: string) => `Allow this tool?\n  1  ${first}\n  2  Deny`;
  it("allowed in skip mode only, and never when the first option lasts", () => {
    expect(answer(backend("muse", "skip"), ask("Allow"))).toBe("1+Enter");
    for (const mode of ["manual", "unknown"] as const) expect(answer(backend("muse", mode), ask("Allow"))).toBe("held");
    for (const lasting of ["Allow always", "Allow for this session", "Approve all commands"]) expect(answer(backend("muse", "skip"), ask(lasting))).toBe("held");
  });
});

describe("folder trust: one folder is automatic, the home folder is not", () => {
  const trust = (file: string, folder?: string) => { const s = pane(file), at = grokTrust(s)!.directory; return folder ? s.replace(at, folder) : s; };
  const TRUST = ["grok-1.0.89-audit/panes/approval-120-trust", "grok-1.0.60-audit/1.0.60-120/01-trust", "grok-1.0.60-audit/1.0.60-80/01-trust", "grok-1.0.77-audit/1.0.77-approval/01-trust"];
  const startup = (screen: string) => { const d = live(backend("grok", "manual").getStartupDialogs().filter((x: RuntimeDialog) => x.description.includes("trust")), screen); return d ? (d.holdOnly ? "held" : d.keys.join("+")) : "none"; };
  it.each(TRUST)("Grok: %s", file => {
    expect(startup(trust(file))).toBe("y");
    expect(startup(trust(file, homedir()))).toBe("held");
    expect(startup(trust(file, "/"))).toBe("held");
  });
  const codex = (folder: string, root?: string) => ["  Folder access", `  ${folder}`, "",
    ...(root ? ["  Note: You’re in a subdirectory of a Git project. Trusting will apply to the", "  repository root:", `  ${root}`, ""] : []),
    "  Trust this folder?", "› 1. Trust and continue", "  2. Quit", "", "  enter continue · esc quit"].join("\n");
  it("Codex: a repository root is automatic, the home folder as root or folder is held (composed as codex-trust-modal does)", () => {
    const b = backend("codex", "manual"), say = (s: string) => { const d = live(b.getStartupDialogs(), s); return d ? (d.holdOnly ? "held" : d.keys.join("+")) : "none"; };
    expect(say(codex("/srv/repo/pkg"))).toBe("Enter");
    expect(say(codex("/srv/repo/pkg", "/srv/repo"))).toBe("Enter");
    expect(say(codex(join(homedir(), "work"), homedir()))).toBe("held");
    expect(say(codex(homedir()))).toBe("held");
  });
});
