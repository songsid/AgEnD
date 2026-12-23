/**
 * M-5301, from the review of #5778. Codex's and Grok's folder trust is answered for every agent folder, the home folder included
 * (M-5362, the user's decision); a trust screen AgEnD does not know is a person's. Every approval Muse draws as its live prompt is held; the same words in a transcript are not.
 * Captured frames are used where one exists (fixtures/muse-1.5.1/prompts-m5301: network, file, tool and a two-option
 * command prompt). Where the header is swapped for another of the 1.5.1 binary's own, the test says so.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Daemon } from "../src/daemon.js";
import { CodexBackend } from "../src/backend/codex.js";
import { GrokBackend } from "../src/backend/grok.js";
import { MuseBackend, museApprovalRequestIdentity, museAskIdentity } from "../src/backend/muse.js";
import { grokTrust } from "../src/backend/grok-permission.js";
import { createNativePaneBackend } from "../src/backend/native-pane.js";
import type { RuntimeDialog } from "../src/backend/types.js";

const pane = (name: string) => readFileSync(join(__dirname, "fixtures", `${name}.pane.txt`), "utf8");
const roots: string[] = [];
const temp = () => { const root = realpathSync(mkdtempSync(join(tmpdir(), "agend-m5301-"))); roots.push(root); return root; };
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const live = (dialogs: RuntimeDialog[], screen: string) => dialogs.find(d => (d.isActive ? d.isActive(screen) : d.pattern.test(screen)));
const say = (dialogs: RuntimeDialog[], screen: string) => { const d = live(dialogs, screen); return d ? (d.holdOnly ? "held" : d.keys.join("+")) : "none"; };

describe("the trust prompts", () => {
  const codexPane = (folder: string | null, note: string[] = []) => ["  Folder access", ...(folder === null ? [] : [`  ${folder}`]), "", ...note,
    "  Trust this folder?", "› 1. Trust and continue", "  2. Quit", "", "  enter continue · esc quit"].join("\n");
  it.each<[string | null, string | null]>([
    ["C:\\Users\\Ann\\.agend\\workspaces\\a1", null], ["D:\\work", null], ["C:\\Users\\Ann\\repo\\sub", "C:\\Users\\Ann\\repo"],
    ["C:\\Users\\Ann", null], ["c:/users/ann/", null], ["C:\\Users", null], ["D:\\", null],
    ["C:\\Users\\Ann\\repo", "C:\\Users\\Ann"], [null, null], ["/srv/repo", null],
  ])("Codex on a Windows computer: folder %s, repository root %s is trusted by AgEnD", (folder, root) => {
    const b = createNativePaneBackend("codex", () => ({ sessionId: null, contextPercentage: null, statusLineItems: null, resumes: false }));
    const pane = codexPane(folder, root === null ? [] : [NOTE, `  ${root}`, ""]);
    for (const dialogs of [b.getStartupDialogs!(), b.getRuntimeDialogs!()]) {
      expect(live(dialogs, pane)).toMatchObject({ keys: ["Enter"], verifyAfterKeys: true });
      expect(dialogs.find(d => d.holdOnly && d.heldReason && d.pattern.test(pane))!.heldReason!(pane)).toMatchObject({ reason: "Folder permission needs confirmation on this execution machine" });
    }
  });
  const NOTE = "  Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:";
  it("Codex: one folder or one repository is automatic", () => {
    const dialogs = new CodexBackend(temp()).getStartupDialogs();
    expect(say(dialogs, codexPane("/srv/repo"))).toBe("Enter");
    expect(say(dialogs, codexPane("/srv/repo/pkg", [NOTE, "  /srv/repo", ""]))).toBe("Enter");
    expect(say(dialogs, pane("codex-audit-0175/01750/trust"))).toBe("Enter");
  });
  it.each<[string, string | null, string[]]>([
    ["home", homedir(), []], ["above home", dirname(homedir()), []], ["everything", "/", []],
    ["a repository rooted above home", join(homedir(), "work"), [NOTE, `  ${dirname(homedir())}`, ""]],
    ["no folder shown", null, []], ["a folder it cannot read", "…/work", []],
    ["a repository root it cannot read", "/srv/repo/pkg", [NOTE, "  …/repo", ""]], ["a repository root that is missing", "/srv/repo/pkg", [NOTE, ""]],
  ])("Codex: %s is trusted too", (_what, folder, note) => {
    const b = new CodexBackend(temp()), screen = codexPane(folder, note);
    for (const dialogs of [b.getStartupDialogs(), b.getRuntimeDialogs()]) expect(say(dialogs, screen)).toBe("Enter");
  });
  // Captured from the real CLI, with only the folder (and the repository root under it) swapped for the home folder.
  it.each(["codex-0156-trust-wide", "codex-0156-trust-narrow", "codex-0159-untrusted-plain-dir-trust-prompt", "codex-0160-trust-prompt-git",
    "codex-audit-0166/01660/trust", "codex-audit-0171/01710/trust", "codex-audit-0174/01740/trust", "codex-audit-0175/01750/trust", "codex-audit-0178/trust",
  ])("Codex: the home folder on the real screen %s", file => {
    const frame = pane(file), paths = frame.split("\n").filter(row => /^\s{0,2}(?:\/\S+|__(?:FOLDER|ROOT)__)\s*$/.test(row)).map(row => row.trim());
    expect(paths.length).toBeGreaterThan(0);
    const home = paths.reduce((screen, path) => screen.split(path).join(homedir()), frame);
    for (const manual of [false, true]) {
      const root = temp(), b = new CodexBackend(root);
      b.buildCommand({ instanceName: "w", instanceDir: root, workingDirectory: root, mcpServers: {}, skipPermissions: !manual } as never);
      for (const dialogs of [b.getStartupDialogs(), b.getRuntimeDialogs()]) for (const screen of [frame, home]) expect(say(dialogs, screen)).toBe("Enter");
    }
    // Still a person's: the cursor on another option, and an option AgEnD does not know.
    const dialogs = new CodexBackend(temp()).getStartupDialogs();
    expect(say(dialogs, home.replace("› 1. ", "  1. ").replace("  2. ", "› 2. "))).toBe("held");
    expect(say(dialogs, home.replace("1. Trust and continue", "1. Trust everything"))).toBe("held");
  });
  it("Grok: every folder is trusted; a screen with other options is a person's", () => {
    const screen = pane("grok-1.0.89-audit/panes/approval-120-trust"), at = grokTrust(screen)!.directory;
    const dialogs = new GrokBackend(temp()).getStartupDialogs().filter(d => d.description.includes("trust"));
    expect(say(dialogs, screen)).toBe("y");
    for (const folder of [homedir(), dirname(homedir()), "/", "~", "C:\\Users\\Ann"]) expect(say(dialogs, screen.replace(at, folder))).toBe("y");
    expect(say(dialogs, screen.replace("No, quit", "Always trust"))).toBe("held");
  });
});

const ASKS = ["allow this network access", "allow this file access", "allow this tool action", "allow this memory write"];
const FRAMES = ["muse-1.5.1/live/approval-untrusted-active", "muse-1.5.1/live/approval-escalated"];
const swapped = (file: string, ask: string) => { const s = pane(file).replace("Would you like to run the following command?", `Would you like to ${ask}?`); expect(s).toContain(ask); return s; };
const muse = (skip: boolean) => { const root = temp(), b = new MuseBackend(root); b.buildCommand({ instanceName: "w", instanceDir: root, workingDirectory: root, mcpServers: {}, skipPermissions: skip } as never); return b; };

describe("Muse's approvals are held, in every mode, and never answered", () => {
  it.each(ASKS.flatMap(ask => FRAMES.map(file => [ask, file] as const)))("%s (%s, header swapped)", (ask, file) => {
    for (const skip of [true, false]) expect(live(muse(skip).getRuntimeDialogs(), swapped(file, ask))).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, interactionKind: "permission" });
  });
  it.each(["net-fetch", "file-write-protected", "tool-action", "net-shell", "shell-write-protected"].flatMap(name => ["staged", "prompt", "prompt-down"].map(step => `${name}-${step}`)))("the real 1.5.1 frame %s", name => {
    for (const skip of [true, false]) expect(live(muse(skip).getRuntimeDialogs(), pane(`muse-1.5.1/prompts-m5301/${name}`))).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true });
  });
  it("the real network prompt preselects \"don't ask again this session\": what a stray Enter would choose", () => {
    expect(pane("muse-1.5.1/prompts-m5301/net-fetch-prompt")).toMatch(/^⟩ 2\. Yes, don't ask again this session \(p\)/m);
  });
  it("after Esc the real pane is idle and nothing is held", () => {
    for (const name of ["net-fetch", "file-write-protected", "tool-action", "net-shell", "shell-write-protected"]) {
      const b = muse(false), after = pane(`muse-1.5.1/prompts-m5301/${name}-after-esc`);
      expect(say(b.getRuntimeDialogs(), after)).toBe("none");
      expect(b.isPeriodicRedrawIdlePane(after)).toBe(true);
    }
  });
  it("the real two-option command prompt is one request from its first frame on", () => {
    for (const step of ["staged", "prompt", "prompt-down"]) expect(museApprovalRequestIdentity(pane(`muse-1.5.1/prompts-m5301/shell-write-protected-${step}`))).toBe("echo x >> .git/config");
  });
  // Composed: a real frame with rows added under its header (a long memory, a long path), as a pane of any height shows it.
  const REAL = ["net-fetch", "file-write-protected", "tool-action", "net-shell", "shell-write-protected"];
  const frame = (name: string) => name === "memory-write" ? pane("muse-1.5.1/prompts-m5301/file-write-protected-prompt").replace("allow this file access", "allow this memory write") : pane(`muse-1.5.1/prompts-m5301/${name}-prompt`);
  const FILL: Record<string, (i: number) => string> = {
    text: i => `  line ${i} of the request`, "numbered text": i => `  ${1 + i % 9}. step ${i}`, separators: i => i % 5 ? "  text" : "─".repeat(50),
    "a drawn input box": i => ["  text", "─".repeat(50), "❯ ", "─".repeat(50), "  mock-model · high · /home/u/work · Ask me"][i % 5]!,
  };
  const tall = (name: string, rows: number, fill = FILL.text!, wrap = 0, height = 0) => {
    const all = frame(name).trimEnd().split("\n");
    all.splice(all.findIndex(row => row.startsWith("Would you like")) + 1, 0, ...Array.from({ length: rows }, (_, i) => fill(i)));
    all.splice(all.map(row => /^[⟩ ] \d\. /.test(row)).lastIndexOf(true) + 1, 0, ...Array.from({ length: wrap }, (_, i) => `     wrapped ${i}`));
    return all.slice(-height).join("\n") + "\n";
  };
  it.each([...REAL, "memory-write"])("%s: a request of any height is held, its header or its whole menu off the screen included", name => {
    const dialogs = muse(true).getRuntimeDialogs();
    for (const [kind, fill] of Object.entries(FILL)) for (const rows of [0, 5, 15, 19, 30, 80]) for (const wrap of [0, 4, 9]) for (const height of [0, 36, 24, 12]) {
      expect([kind, rows, wrap, height, say(dialogs, tall(name, rows, fill, wrap, height))]).toEqual([kind, rows, wrap, height, "held"]);
    }
  });
  it("two requests whose headers are off the screen are two requests while their text differs", () => {
    const one = tall("file-write-protected", 80, FILL.text, 0, 24), other = tall("file-write-protected", 80, i => `  row ${i} of another`, 0, 24);
    expect(museAskIdentity(one)).not.toBeNull();
    expect(museAskIdentity(one)).not.toBe(museAskIdentity(other));
    expect(museAskIdentity(one)).toBe(museAskIdentity(one.replace("⟩ 1.", "  1.").replace("  2. No", "⟩ 2. No")));
  });
  it("the captured frame before the keys work is held, as the same request as the prompt after it", () => {
    for (const version of ["1.4.24", "1.4.28", "1.5.1/live"]) {
      const staged = pane(`muse-${version}/approval-untrusted-staged`), active = pane(`muse-${version}/approval-untrusted-active`);
      expect(staged).toContain("keys active in a moment");
      expect(say(muse(false).getRuntimeDialogs(), staged)).toBe("held");
      expect(museApprovalRequestIdentity(staged)).toBe("ls -la");
      expect(museApprovalRequestIdentity(active)).toBe("ls -la");
    }
  });
  it("a command approval with options AgEnD has not seen is held, not ignored", () => {
    const odd = pane(FRAMES[0]!).replace("3. Abort the entire command (esc)", "3. Ask me later (l)");
    expect(museApprovalRequestIdentity(odd)).toBeNull();
    expect(say(muse(true).getRuntimeDialogs(), odd)).toBe("held");
  });
  it.each(["Allow", "Allow always", "Approve"])("the older prompt, first option \"%s\": held in both modes (composed: no capture has it)", first => {
    for (const skip of [true, false]) expect(say(muse(skip).getRuntimeDialogs(), `Allow this tool?\n  1  ${first}\n  2  Deny`)).toBe("held");
  });
  it("the identity is the request: the cursor does not change it, another request does", () => {
    const one = swapped(FRAMES[0]!, ASKS[0]!), moved = one.replace("⟩ 1.", "  1.").replace("  2. Always", "⟩ 2. Always");
    expect(moved).not.toBe(one);
    expect(museAskIdentity(moved)).toBe(museAskIdentity(one));
    expect(museAskIdentity(one.replace("$ ls -la", "$ ls -lb"))).not.toBe(museAskIdentity(one));
  });
});

describe("a drawn input box: a prompt on top of it is live, a quoted one is not", () => {
  const RULE = /^─{10,}$/m;
  /** `rows` between the reply and the live, empty box of a real idle frame. */
  const above = (rows: string[]) => { const idle = pane("muse-1.5.1/live/meta-done"), at = idle.search(RULE); return `${idle.slice(0, at)}${rows.join("\n")}\n${idle.slice(at)}`; };
  const PROMPT = ["Would you like to allow this tool action?", "", "  files.write notes.md", "", "⟩ 1. Yes, proceed (y)", "  2. No, and tell Muse Code what to do differently (esc)", "Change approval defaults in /permissions"];
  it("drawn there it is held (composed: Muse's question dialog sits there, its approvals have not been seen there)", () => {
    for (const skip of [true, false]) expect(say(muse(skip).getRuntimeDialogs(), above(PROMPT))).toBe("held");
  });
  it.each<[string, string[]]>([
    ["indented, as Muse draws a reply", PROMPT.map(row => `  ${row}`)],
    ["on the reply's first row", [`◆ ${PROMPT[0]}`, ...PROMPT.slice(1).map(row => `  ${row}`)]],
    ["a plain list", ["  1. Allow the tool in settings", "  2. Restart"]],
    ["one sentence", ["  Earlier: Allow this tool?"]], ["the old rule's words", ["  1 Approve"]],
    ["further up the transcript", [...PROMPT, "", "◆ Done.", "  All three files are saved.", "  Nothing else changed."]],
  ])("%s: not held, nothing pressed, still idle", (_what, rows) => {
    for (const skip of [true, false]) expect(say(muse(skip).getRuntimeDialogs(), above(rows))).toBe("none");
  });
  it("no other captured Muse screen is mistaken for a prompt", () => {
    for (const name of ["echo-idle", "echo-busy", "echo-done", "meta-done", "meta-idle", "prod-destructive-push", "rate-exhausted-80", "quota-80"]) {
      expect(museAskIdentity(pane(`muse-1.5.1/live/${name}`))).toBeNull();
    }
    for (const name of ["transcript-quote", "transcript-fence"]) expect(museAskIdentity(pane(`muse-1.4.28/${name}`))).toBeNull();
  });
});

describe("no delivered message answers a Muse approval", () => {
  function rig(screen: string, idle: boolean) {
    const root = temp(), logger: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return this; } };
    const d: any = new Daemon("w", { working_directory: root, backend: "muse", skipPermissions: false, log_level: "silent" } as never, root, true, muse(false), undefined, logger);
    const sent: string[] = [];
    d.tmux = { getWindowId: () => "@1", capturePane: async () => screen, capturePaneWithHistory: async () => screen, isWindowAlive: async () => true,
      pasteBuffer: async (text: string) => { sent.push(`paste:${text}`); return true; }, sendSpecialKey: async (key: string) => { sent.push(key); return true; },
      getLastPasteError: () => null, getLastSendSpecialKeyError: () => null };
    d.controlClient = { isIdle: () => idle, getLastOutputTime: () => Date.now(), waitForIdle: async () => idle, waitUntilIdle: async () => idle, waitForOutput: async () => true, on() {}, off() {} };
    d.isPaneIdleForDelivery = () => idle;
    d.needsStartupInputProof = () => false;
    return { d, sent };
  }
  const SCREENS = [...ASKS.map(ask => [ask, swapped(FRAMES[1]!, ask)] as const), ["the frame before the keys work", pane("muse-1.5.1/live/approval-untrusted-staged")] as const,
    ...["net-fetch-prompt", "net-fetch-staged", "file-write-protected-prompt", "tool-action-prompt", "shell-write-protected-prompt"].map(name => [`real ${name}`, pane(`muse-1.5.1/prompts-m5301/${name}`)] as const),
    // Its header is off the screen, and the cursor is on "don't ask again this session".
    ["a network request 60 rows tall on a 24-row screen", pane("muse-1.5.1/prompts-m5301/net-fetch-prompt").trimEnd().replace("network access?\n", `network access?\n${"  more of the request\n".repeat(60)}`).split("\n").slice(-24).join("\n")] as const];
  it.each(SCREENS)("%s: not ready for a message, and a retry Enter is withheld", async (_what, screen) => {
    const { d, sent } = rig(screen, true);
    expect(await d.paneReadinessForDelivery("@1")).toBe("dialog");
    for (const phase of ["unobserved-defensive-retry", "stranded-input-submit"]) expect(await d.sendDeliveryEnter(phase)).toBe(false);
    expect(sent).toEqual([]);
  });
});
