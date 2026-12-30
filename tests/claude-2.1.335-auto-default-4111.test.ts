/**
 * M-4111 (from web-claude's M-4110 rig): Claude Code 2.1.335 makes Auto mode the default.
 *   1. An agent that asks before acting (skipPermissions: false) was launched with no permission mode, so 2.1.335 started
 *      it in Auto mode, with no nudge and no setting. It is now launched with `--permission-mode default` (manual mode).
 *   2. Auto mode's classifier-billing notice ("We're changing auto mode to no longer charge for classifier requests …",
 *      Enter to continue · Esc to cancel) sat on screen unseen. It is held for a person, with Continue / Cancel buttons.
 * Fixtures: web-claude's verbatim 2.1.335 capture at 120×36 from a real fleet (the visible rows), and M-4111's own rig
 * capture (AgEnD's Daemon on the real 2.1.335 after Shift+Tab into Auto mode; scripts/manual/claude-version-audit/
 * permission-mode-default.sh reproduces it). The direct-API and desktop variants are edits of the first, with the wording
 * read from the 2.1.335 binary.
 */
import { useIsolatedClaudeProfileHome } from "./helpers/claude-profile-home.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ClaudeCodeBackend, claudeAutoModeGatewayActive, claudeClassifierBillingActive, claudeClassifierBillingCard } from "../src/backend/claude-code.js";
import { answerRemoteCard, type RemoteCardIo } from "../src/remote-card-answer.js";

const gateway = readFileSync(join(__dirname, "fixtures", "claude-2.1.335-classifier-billing-gateway.pane.txt"), "utf8");
const rig = readFileSync(join(__dirname, "fixtures", "claude-2.1.335-classifier-billing-rig.pane.txt"), "utf8");
/** A direct-API session (no gateway host): the same screen without the host sentence. Wording from the 2.1.335 binary. */
const direct = gateway
  .replace("  However, this session isn't eligible because your requests go through 127.0.0.1:18300, which isn't compatible with\n  this update.\n",
    "  However, this session isn't eligible.\n")
  .replace("  To fix it and access the new version of auto mode, ask your gateway to implement:\n  https://code.claude.com/docs/en/auto-mode-classifier-billing\n",
    "  If this keeps happening, contact support or your company's admin:\n  https://code.claude.com/docs/en/auto-mode-classifier-billing\n");
/** A desktop-managed gateway's title (the paragraphs differ too; the title is what is read). */
const desktop = gateway.replace("  We're changing auto mode to no longer charge for classifier requests in Claude Code.",
  "  Auto mode switched to its built-in safety check for this session");
/** After Enter or Esc: the dialog gone, the composer back. */
const AFTER = gateway.slice(0, gateway.indexOf("────")) + "─".repeat(120) + "\n❯ \n" + "─".repeat(120) + "\n  ⏵⏵ auto mode on (shift+tab to cycle)\n";

const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4111-nonexistent");
type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; blocksDelivery?: boolean; inputBlocked?: boolean; remoteCard?: (p: string) => unknown; description: string };
const matches = (d: Entry, p: string) => { d.pattern.lastIndex = 0; return d.isActive ? d.isActive(p) : d.pattern.test(p); };
const first = (table: Entry[], p: string) => table.find(d => matches(d, p)) ?? null;
const runtime = () => backend.getRuntimeDialogs!() as Entry[];
// M-4112: the launch mode reads the person's Claude settings; none here (a missing folder and config dir), so `default`.
const cfg = (extra: Record<string, unknown> = {}) => ({ instanceName: "t", workingDirectory: "/tmp/agend-test-cc4111-no-cwd", mcpServers: {}, instructions: undefined, ...extra }) as any;
useIsolatedClaudeProfileHome();

describe("1. an agent that asks before acting starts in manual mode", () => {
  it("holds the additional folder before the cursor appears and never sends a key or resumes", () => {
    const agent = new ClaudeCodeBackend("/tmp/agend-test-cc4111-reference");
    const command = agent.buildCommand(cfg({ skipPermissions: false, conversionReference: "/tmp/reference",
      resumeSessionId: "12345678-1234-1234-1234-123456789abc" }));
    expect(command).not.toMatch(/--resume|--continue/);
    const pane = readFileSync(join(__dirname, "fixtures", "claude-2.1.358-add-dir-early.pane.txt"), "utf8");
    for (const dialogs of [agent.getStartupDialogs(), agent.getRuntimeDialogs()]) {
      const matches = dialogs.filter(d => d.isActive ? d.isActive(pane) : d.pattern.test(pane));
      expect(matches[0]).toMatchObject({ keys: [], holdOnly: true, inputBlocked: true, humanOnly: true, blocksDelivery: true });
      expect(matches.flatMap(d => d.keys)).toEqual([]);
    }
  });

  it("quotes the additional folder as one argument and never adds it under bypass", () => {
    const backend = new ClaudeCodeBackend("/tmp/agend-test-cc4111-reference");
    const conversionReference = "/tmp/owner's project";
    const command = backend.buildCommand(cfg({ skipPermissions: false, skipResume: true, conversionReference }));
    expect(command).toContain(" --add-dir '/tmp/owner'\\''s project'");
    expect(command).not.toContain("--continue");
    expect(backend.buildCommand(cfg({ skipPermissions: true, conversionReference }))).not.toContain("--add-dir");
    expect(backend.buildCommand(cfg({ skipPermissions: false }))).not.toContain("--add-dir");
  });
  it("skipPermissions: false → --permission-mode default (the CLI's name for manual mode), no bypass", () => {
    const command = new ClaudeCodeBackend("/tmp/agend-test-cc4111-a").buildCommand(cfg({ skipPermissions: false }));
    expect(command).toMatch(/ --permission-mode default(?: |$)/);
    expect(command).not.toContain("--dangerously-skip-permissions");
    expect(command.match(/--permission-mode/g)).toHaveLength(1);
  });

  it("the default (skipPermissions unset or true) is unchanged: bypass, and no --permission-mode", () => {
    for (const extra of [{}, { skipPermissions: true }]) {
      const command = new ClaudeCodeBackend("/tmp/agend-test-cc4111-b").buildCommand(cfg(extra));
      expect(command).toContain("--dangerously-skip-permissions");
      expect(command).not.toContain("--permission-mode");
    }
  });

  it("a managed (credential-spec) launch passes the same argument to the CLI", () => {
    for (const [extra, want] of [[{ skipPermissions: false }, true], [{}, false]] as const) {
      const b = new ClaudeCodeBackend("/tmp/agend-test-cc4111-c");
      let seen: string[] = [];
      const binding = { home: "/tmp/agend-test-cc4111-home", profile: "spare", id: "c1", revision: 1, kind: "api-key" };
      (b as any).managedLaunch = { binding, command: (args: string[]) => { seen = args; return "managed"; } };
      expect(b.buildCommand(cfg({ ...extra, managedClaudeCredential: binding, backendOptions: { credential_profile: "spare" } }))).toBe("managed");
      const at = seen.indexOf("--permission-mode");
      if (want) { expect(seen[at + 1]).toBe("default"); expect(seen).not.toContain("--dangerously-skip-permissions"); }
      else { expect(at).toBe(-1); expect(seen).toContain("--dangerously-skip-permissions"); }
    }
  });
});

describe("2. the classifier-billing notice: held for a person, answered from the card", () => {
  it("is recognised on the live screen and its variants, and is not the M-4101 gateway screen", () => {
    for (const p of [gateway, rig, direct, desktop]) {
      expect(claudeClassifierBillingActive(p)).toBe(true);
      expect(claudeAutoModeGatewayActive(p)).toBe(false);
    }
    expect(direct).not.toBe(gateway); expect(desktop).not.toBe(gateway);
  });

  it("the runtime monitor holds it: no key, deliveries and input blocked, a card for a person", () => {
    for (const p of [gateway, rig, direct, desktop]) {
      const entry = first(runtime(), p);
      expect(entry).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true });
      expect(entry!.description).toMatch(/classifier-billing notice — waiting for a person, never auto-answered/);
      expect(entry!.remoteCard!(p)).not.toBeNull();
      // A native pane's screen check tests the pattern before isActive (native-pane-lifecycle.ts).
      entry!.pattern.lastIndex = 0;
      expect(entry!.pattern.test(p)).toBe(true);
    }
  });

  it("the card: the screen's words, Continue (Enter) and Cancel (Esc), for a signed-in person only", () => {
    const card = claudeClassifierBillingCard(gateway)!;
    expect(card).toMatchObject({ kind: "question", title: "Claude Code", page: "options", freeText: false, cursor: null, noSkip: true, webOnly: true, humanOnly: true });
    expect(card.options).toEqual([
      { n: 1, title: "Continue", recommended: false, description: null, submitKey: "Enter" },
      { n: 2, title: "Cancel", recommended: false, description: null, submitKey: "Escape" },
    ]);
    expect(card.question.split("\n")).toEqual([
      "We're changing auto mode to no longer charge for classifier requests in Claude Code.",
      "However, this session isn't eligible because your requests go through 127.0.0.1:18300, which isn't compatible with this update.",
      "Auto mode works for now, and its classifier requests are billed as before. An upcoming release removes this fallback. In sessions like this one, each checked action will then be asked about or denied.",
      "To fix it and access the new version of auto mode, ask your gateway to implement: https://code.claude.com/docs/en/auto-mode-classifier-billing",
    ]);
    // The rig's capture (trailing blank rows, another gateway port) reads the same way.
    expect(claudeClassifierBillingCard(rig)!.question).toBe(card.question.replace("127.0.0.1:18300", "127.0.0.1:18336"));
    expect(claudeClassifierBillingCard(rig)!.options).toEqual(card.options);
    expect(claudeClassifierBillingCard(direct)!.question).toContain("However, this session isn't eligible.\n");
    expect(claudeClassifierBillingCard(direct)!.identity).not.toBe(card.identity);
    expect(claudeClassifierBillingCard(desktop)!.question.split("\n")[0]).toBe("Auto mode switched to its built-in safety check for this session");
  });

  it("only the live dialog: a quote with the composer below it, a missing or other footer, or the title off its rule is not one", () => {
    const quoted = gateway + "\n" + "─".repeat(120) + "\n❯ \n" + "─".repeat(120) + "\n";
    expect(claudeClassifierBillingActive(quoted)).toBe(false);
    expect(claudeClassifierBillingCard(quoted)).toBeNull();
    expect(first(runtime(), quoted)?.description ?? "").not.toMatch(/classifier-billing/);
    const otherFooter = gateway.replace("Enter to continue · Esc to cancel", "Enter to confirm · Esc to cancel");
    expect(claudeClassifierBillingActive(otherFooter)).toBe(true);      // still held (never answered)…
    expect(claudeClassifierBillingCard(otherFooter)).toBeNull();        // …but no buttons for keys it does not show
    const noRule = gateway.replace(/^─{120}\n(?=  We're changing)/m, "\n");
    expect(noRule).not.toBe(gateway);
    expect(claudeClassifierBillingActive(noRule)).toBe(false);
    const escaped = gateway.replace("  Auto mode works for now,", "  Auto mode works \x1b[1mfor now,");
    expect(escaped).not.toBe(gateway);
    expect(claudeClassifierBillingActive(escaped)).toBe(true);      // held…
    expect(claudeClassifierBillingCard(escaped)).toBeNull();        // …but a control sequence in its words gives no card
    // The title is near the bottom: more than 30 rows below it (with no composer) is not this dialog's screen.
    const tall = gateway.replace("  Enter to continue · Esc to cancel", Array.from({ length: 30 }, (_, i) => `  row ${i}`).join("\n") + "\n  Enter to continue · Esc to cancel");
    expect(claudeClassifierBillingActive(tall)).toBe(false);
    const fits = gateway.replace("  Enter to continue · Esc to cancel", Array.from({ length: 10 }, (_, i) => `  row ${i}`).join("\n") + "\n  Enter to continue · Esc to cancel");
    expect(claudeClassifierBillingActive(fits)).toBe(true);
    expect(claudeClassifierBillingCard(gateway + "\n".repeat(3))).not.toBeNull();   // trailing blank rows
  });

  describe("each button is one key, sent only while the card on screen is the one shown", () => {
    function screen(start = gateway) {
      let shown = start, ticks = 0;
      const keys: string[] = [];
      const io: RemoteCardIo = {
        locked: fn => fn(), read: async () => shown, sleep: async () => {}, now: () => ticks += 100, paste: async () => false,
        key: async key => { keys.push(key); if (key === "Enter" || key === "Escape") shown = AFTER; return true; },
      };
      return { io, keys, set: (p: string) => { shown = p; } };
    }
    const identity = claudeClassifierBillingCard(gateway)!.identity;

    it("Continue → Enter; Cancel → Escape; no cursor walk", async () => {
      const a = screen();
      expect(await answerRemoteCard(a.io, claudeClassifierBillingCard, identity, { kind: "option", n: 1 })).toEqual({ outcome: "answered" });
      expect(a.keys).toEqual(["Enter"]);
      const b = screen();
      expect(await answerRemoteCard(b.io, claudeClassifierBillingCard, identity, { kind: "option", n: 2 })).toEqual({ outcome: "answered" });
      expect(b.keys).toEqual(["Escape"]);
    });

    it("no other answer: no skip, no typed text, no option 3; and a different screen gets no key", async () => {
      const s = screen();
      expect(await answerRemoteCard(s.io, claudeClassifierBillingCard, identity, { kind: "skip" })).toMatchObject({ outcome: "refused" });
      expect(await answerRemoteCard(s.io, claudeClassifierBillingCard, identity, { kind: "text", text: "y" })).toMatchObject({ outcome: "refused" });
      expect(await answerRemoteCard(s.io, claudeClassifierBillingCard, identity, { kind: "option", n: 3 })).toMatchObject({ outcome: "refused" });
      s.set(direct);   // another card (another identity) now on screen
      expect(await answerRemoteCard(s.io, claudeClassifierBillingCard, identity, { kind: "option", n: 1 })).toEqual({ outcome: "stale" });
      expect(s.keys).toEqual([]);
    });

    it("a key that did not close the card is reported, not taken for an answer", async () => {
      const s = screen();
      s.io.key = async key => { s.keys.push(key); return true; };   // the screen stays
      expect(await answerRemoteCard(s.io, claudeClassifierBillingCard, identity, { kind: "option", n: 2 })).toEqual({ outcome: "stopped", step: "the card did not close" });
      expect(s.keys).toEqual(["Escape"]);
    });
  });
});
