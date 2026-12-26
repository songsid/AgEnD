/**
 * #3731: with `skipPermissions: false` an ACP agent's permission request is put to the chat as a card with buttons (Telegram and
 * Discord), answered only by the owning adapter's fleet admin, applied exactly like the dashboard's buttons, and retired when the request
 * is answered anywhere or lost with the turn. The real runner (with a fake agent) is joined to the real fleet's card path the way the
 * lifecycle joins them: `remote_card` → `postRemoteCard`, `remote_card_gone` → `retireRemoteCard`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcpAdapter } from "../src/adapters/acp/acp-adapter.js";
import { AcpRunner, permissionQuestion } from "../src/adapters/acp/acp-runner.js";
import { AGY_PROFILE } from "../src/adapters/acp/profiles.js";
import { IpcClient } from "../src/channel/ipc-bridge.js";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale, t } from "../src/locale.js";
import { remoteCardPrompt } from "../src/remote-card-prompt.js";
import { maskSecrets } from "../src/log-steps.js";
import type { InstanceConfig } from "../src/types.js";

const FAKE = join(import.meta.dirname, "fixtures", "acp", "fake-acp-agent.mjs");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const dirs: string[] = [];
const runners: AcpRunner[] = [];
const clients: IpcClient[] = [];
const fleets: FleetManager[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), "acpp-")); dirs.push(d); return d; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (cond: () => boolean, ms = 6000, what = "condition") => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(15); } };
beforeEach(() => setLocale("en"));
afterEach(async () => {
  for (const fm of fleets.splice(0)) { fm.retireRemoteCard("worker", null); (fm as any).stormWindow?.shutdown(); (fm as any).spawnGate?.shutdown(); }
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  await Promise.all(runners.splice(0).map(r => r.stop().catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function setup(type: "telegram" | "discord" | "web", config: Partial<InstanceConfig> = { skipPermissions: false }) {
  const dir = tmp(), state = tmp();
  vi.stubEnv("AGEND_HOME", dir);
  const fm = new FleetManager(dir) as any; fleets.push(fm);
  const adapterId = `${type}-owner`, chatId = "owned-group", threadId = "worker-topic";
  const channel = { id: adapterId, type, mode: "topic", group_id: chatId, bot_token_env: "DUMMY_TOKEN", access: { mode: "open", allowed_users: ["owner-admin"] } };
  const adapter = { id: adapterId, type,
    notifyAlert: vi.fn().mockResolvedValue({ messageId: "card-message", chatId, threadId }),
    sendText: vi.fn().mockResolvedValue({ messageId: "outcome", chatId, threadId }),
    editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined) } as any;
  fm.fleetConfig = { defaults: {}, ...(type === "web" ? {} : { channels: [channel] }), instances: { worker: { topic_id: threadId, working_directory: dir } } };
  if (type !== "web") { fm.adapter = adapter; fm.worlds.set(adapterId, { id: adapterId, adapter, groupId: chatId, channelConfig: channel, accessManager: { isAllowed: () => true } }); }
  vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});

  const full = { working_directory: dir, backend: "antigravity", cli_adapter: "acp", ...config } as InstanceConfig;
  const holder: { runner?: AcpRunner } = {};
  const acp = new AcpAdapter({
    profile: { ...AGY_PROFILE, args: () => [FAKE] }, command: process.execPath, cwd: dir, instanceDir: dir, mcpServers: [], logger,
    env: { PATH: process.env.PATH }, childEnv: { FAKE_ACP_STATE: state, FAKE_ACP_VERSION: "1.5.8" },
    makeRunner: a => (holder.runner = new AcpRunner(a, { name: "worker", config: full, instanceDir: dir, topicMode: true, backend: "antigravity", logger })),
  });
  void acp;
  const runner = holder.runner!; runners.push(runner);
  const posted: any[] = [], gone: string[] = [];
  runner.on("remote_card", (d: any) => { posted.push(d.card); void fm.postRemoteCard("worker", d.card); });
  runner.on("remote_card_gone", (d: any) => { gone.push(d.identity); fm.retireRemoteCard("worker", d.identity); });
  fm.lifecycle.daemons.set("worker", runner);
  await runner.start();
  const ipc = new IpcClient(join(dir, "channel.sock")); clients.push(ipc); await ipc.connect();
  ipc.on("message", (m: any) => { if (m.type === "fleet_outbound") ipc.send({ type: "fleet_outbound_response", fleetRequestId: m.fleetRequestId, result: { messageId: "m1" } }); });
  const ask = (text = "#tool") => ipc.send({ type: "fleet_inbound", content: text, meta: { chat_id: "c", message_id: "m-1", user: "alice", source: "web" } });
  const prompt = () => fm.listWebPrompts()[0]!;
  const click = (action: string, userId = "owner-admin") => ({ callbackData: `card-answer:${prompt().nonce}:${action}`, chatId, threadId, messageId: "card-message", userId, username: userId, ack: vi.fn() });
  const dispatch = (data: ReturnType<typeof click>) => fm.dispatchAdapterCallback(data, adapterId, adapter);
  const pending = () => runner.steps.pendingPermissions();
  return { fm, runner, adapter, ask, prompt, click, dispatch, posted, gone, pending };
}

describe.each(["telegram", "discord"] as const)("a permission request on a %s fleet", type => {
  it.each(["#longtitle", "#longsubject"])("denies only the shortened request (%s), never the turn", async marker => {
    const h = await setup(type);
    const note = vi.spyOn(h.fm, "deliverToInstance").mockResolvedValue(true);
    h.ask("#tool " + marker);
    await until(() => note.mock.calls.length === 1, 6000, "rewrite notice");
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.pending()).toHaveLength(0);
    expect(h.prompt()).toBeUndefined();
    expect(h.runner.steps.snapshot(undefined, { thoughts: false }).steps.find(s => s.kind === "permission")?.note).toBe("No");
    expect(h.posted[0].acpOverflow).toBe("deny");
  }, 15000);

  it("uses the rendered platform limit for a request between Discord and Telegram sizes", async () => {
    const h = await setup(type);
    const note = vi.spyOn(h.fm, "deliverToInstance").mockResolvedValue(true);
    h.ask("#tool #medium");
    await until(() => h.adapter.notifyAlert.mock.calls.length + note.mock.calls.length > 0);
    expect(h.posted[0].acpOverflow).toBeUndefined();
    expect(h.posted[0].question).toContain("x".repeat(2200));
    expect(h.adapter.notifyAlert).toHaveBeenCalledTimes(type === "telegram" ? 1 : 0);
    expect(note).toHaveBeenCalledTimes(type === "discord" ? 1 : 0);
  }, 15000);

  it("keeps a shortened request without a reject_once option on the dashboard", async () => {
    const h = await setup(type);
    h.ask("#tool #longtitle #noreject");
    await until(() => !!h.prompt(), 6000, "dashboard review");
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.pending()).toHaveLength(1);
    expect(h.posted[0].acpOverflow).toBe("review");
    expect(h.posted[0].question).toContain("…");
    expect(h.posted[0].question).toContain(incomplete);
    expect(JSON.stringify(h.prompt())).not.toContain("Allow once");
  }, 15000);

  it("is posted as a card with Allow once / Deny / Cancel the turn, naming what the agent wants, and nothing is answered by itself", async () => {
    const h = await setup(type);
    h.ask();
    await until(() => h.adapter.notifyAlert.mock.calls.length === 1, 6000, "the card");
    const [chat, alert, opts] = h.adapter.notifyAlert.mock.calls[0];
    expect([chat, opts]).toEqual(["owned-group", { threadId: "worker-topic" }]);
    expect(alert.message).toContain("Permission request: ");
    expect(alert.message).toContain("Tap an answer below. Only a fleet admin's answer is taken.");
    expect(alert.message).not.toMatch(/terminal|View/);
    expect(alert.choices.map((c: any) => c.label)).toEqual(["1. Allow once", "2. Deny", "3. Cancel the turn"]);
    expect(h.pending()).toHaveLength(1);                      // still waiting
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]).toMatchObject({ kind: "question", webOnly: true, noSkip: true, acpPermission: true });
  });

  it("an admin's Allow answers the agent once and the card collapses to what happened; another click does nothing", async () => {
    const h = await setup(type);
    h.ask();
    await until(() => h.adapter.notifyAlert.mock.calls.length === 1);
    const click = h.click("opt-1");
    await h.dispatch(click);
    await until(() => h.pending().length === 0 && h.runner.getInstanceState() === "idle", 6000, "the turn to finish");
    const steps = h.runner.steps.snapshot(undefined, { thoughts: false }).steps;
    expect(steps.find(s => s.kind === "permission")).toMatchObject({ status: "done", note: "Yes" });   // the option the agent named, the one-shot allow
    expect(h.adapter.editMessageRemoveButtons).toHaveBeenCalled();
    expect(h.fm.listWebPrompts()).toEqual([]);
    await h.dispatch(click);
    expect(h.pending()).toHaveLength(0);
  }, 15000);

  it("Deny refuses the one request and Cancel the turn cancels it", async () => {
    for (const [action, expected] of [["opt-2", /^No$/], ["opt-3", /cancel/i]] as const) {
      const h = await setup(type);
      h.ask();
      await until(() => h.adapter.notifyAlert.mock.calls.length === 1);
      await h.dispatch(h.click(action));
      await until(() => h.pending().length === 0 && h.runner.getInstanceState() === "idle", 6000, "the turn to finish");
      const step = h.runner.steps.snapshot(undefined, { thoughts: false }).steps.find(s => s.kind === "permission")!;
      expect(`${step.note}`).toMatch(expected);
      expect(["done", "interrupted"]).toContain(step.status);
      await h.runner.stop(); runners.pop(); await clients.pop()!.close().catch(() => undefined);
    }
  }, 30000);

  it("only a fleet admin can answer: a member's click is refused and the request keeps waiting", async () => {
    const h = await setup(type);
    h.ask();
    await until(() => h.adapter.notifyAlert.mock.calls.length === 1);
    const denied = h.click("opt-1", "chat-member");
    await h.dispatch(denied);
    expect(denied.ack).toHaveBeenCalledWith(expect.stringContaining("admin"));
    expect(h.pending()).toHaveLength(1);
    expect(h.fm.listWebPrompts()).toHaveLength(1);
  });

  it("answered in the dashboard instead: the chat card is retired", async () => {
    const h = await setup(type);
    h.ask();
    await until(() => h.adapter.notifyAlert.mock.calls.length === 1);
    const requestId = h.pending()[0]!.stepId;
    expect(h.runner.answerPermissionByUser(requestId, "allow")).toBeNull();
    await until(() => h.gone.length === 1, 3000, "the card to be retired");
    expect(h.gone[0]).toBe(h.posted[0].identity);
    await until(() => h.fm.listWebPrompts().length === 0, 3000, "the buttons to collapse");
  }, 15000);
});

describe("a button for a request that is not waiting", () => {
  it("is stale: an unknown card, a card already answered, and anything but an option button change nothing", async () => {
    const h = await setup("telegram");
    expect(await h.runner.answerRemoteCard("acp-permission:nope", { kind: "option", n: 1 })).toEqual({ outcome: "stale" });
    h.ask();
    await until(() => h.posted.length === 1, 6000, "the card");
    const identity = h.posted[0].identity;
    expect(await h.runner.answerRemoteCard(identity, { kind: "skip" })).toMatchObject({ outcome: "refused" });
    expect(await h.runner.answerRemoteCard(identity, { kind: "option", n: 9 })).toMatchObject({ outcome: "refused" });
    expect(h.pending()).toHaveLength(1);
    expect(h.runner.answerPermissionByUser(h.pending()[0]!.stepId, "allow")).toBeNull();
    // answered elsewhere between the post and the click: the runner no longer has that request
    expect(await h.runner.answerRemoteCard(identity, { kind: "option", n: 1 })).toEqual({ outcome: "stale" });
  }, 15000);
});

const incomplete = "Part of this request can't be shown, so it can't be approved.";

it("automatically denies a padded command on a dashboard-only fleet", async () => {
  const h = await setup("web");
  const note = vi.spyOn(h.fm, "deliverToInstance").mockResolvedValue(true);
  h.ask("#tool #padded");
  await until(() => note.mock.calls.length === 1, 6000, "dashboard refusal");
  expect(h.pending()).toHaveLength(0);
  expect(h.prompt()).toBeUndefined();
  expect(h.runner.steps.snapshot(undefined, { thoughts: false }).steps.find(s => s.kind === "permission")?.note).toBe("No");
  expect(h.posted[0].question).toContain("xxx…\n" + incomplete);
}, 15000);

it.each(["no reject_once", "failed refusal"])("marks the cut and blocks approval after %s", async reason => {
  const h = await setup("web");
  if (reason === "failed refusal") vi.spyOn(h.runner, "answerRemoteCard").mockRejectedValueOnce(new Error("failed"));
  h.ask("#tool #padded" + (reason === "no reject_once" ? " #noreject" : ""));
  await until(() => !!h.prompt(), 6000, "refusal-only card");
  expect(h.posted[0].question).toContain("xxx…\n" + incomplete);
  expect(h.posted[0].options.map((o: { title: string }) => o.title)).toEqual(["Deny", "Cancel the turn"]);
  expect(h.prompt().text).toContain(incomplete);
  expect(JSON.stringify(h.prompt())).not.toContain("Allow once");
  const step = h.runner.steps.snapshot(undefined, { thoughts: false }).steps.find(s => s.kind === "permission")!;
  expect(step.permissionIncomplete).toBe(true);
  expect(step.options?.some(o => o.kind === "allow_once")).toBe(false);
  expect(h.runner.answerPermissionByUser(step.id, "allow")).toBe(incomplete);
  expect(h.pending()).toHaveLength(1);
  expect(h.runner.answerPermissionByUser(step.id, "deny")).toBeNull();
}, 15000);

it("keeps a Discord-only overflow on the dashboard without reject_once", async () => {
  const h = await setup("discord");
  h.ask("#tool #medium #noreject");
  await until(() => !!h.prompt());
  expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
  expect(h.pending()).toHaveLength(1);
  expect(h.posted[0].acpOverflow).toBeUndefined();
}, 15000);

describe("when no card should exist", () => {
  it("skipPermissions (the default) posts nothing: the agent's own tool calls are auto-approved", async () => {
    const h = await setup("telegram", { skipPermissions: undefined });
    h.ask();
    await until(() => h.runner.steps.snapshot(undefined, { thoughts: false }).steps.some(s => s.kind === "turn_end"), 6000, "the turn");
    expect(h.posted).toEqual([]);
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
  }, 15000);
  it("a request that waits when the turn is cancelled retires its card", async () => {
    const h = await setup("telegram");
    h.ask();
    await until(() => h.adapter.notifyAlert.mock.calls.length === 1);
    await h.runner.adapter.cancel();
    await until(() => h.gone.length === 1, 6000, "the card to be retired");
  }, 15000);
});

describe("the card's text", () => {
  it("is the step's own title and subject, one line, without another clip; never the whole input", () => {
    expect(permissionQuestion({ title: "run_command", subject: "rm -rf build" })).toBe("Permission request: run_command — rm -rf build");
    expect(permissionQuestion({ title: "Execute `rm -rf build`", subject: "rm -rf build" })).toBe("Permission request: Execute `rm -rf build`");
    expect(permissionQuestion({ title: "x".repeat(400) })).toHaveLength("Permission request: ".length + 400);
    expect(permissionQuestion(null)).toBe("Permission request: a tool");
    expect(permissionQuestion({ title: "t", subject: "a\n\n   b" })).toBe("Permission request: t — a b");
  });
  // The protocol PR's review: the card was built from the CLI's raw tool data with the chat bubble's masking, which misses what the
  // steps' masking catches. The card now reads the step, so every place it is posted is masked alike. Each shape: a command and the
  // part of it that must not reach any card.
  // Each fake secret is put together at run time, so the repository's own secret scan never meets a literal key in this file.
  const j = (...parts: string[]) => parts.join("");
  const SHAPES: ReadonlyArray<readonly [string, string]> = [
    [j("curl -u bot --pass", "word hunter2secretpw https://x.example/?k=xai-", "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ"), "hunter2secretpw"],
    ["echo xai-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ", "xai-abcdefgh"],
    [j("GITHUB_TOKEN=gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789 gh api user"), j("gh", "p_abcdefghij")],
    [j("curl -H 'Authorization: Bea", "rer ", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join("."), "' https://x.example"), "eyJzdWIi"],
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY aws s3 ls", "wJalrXUtnFEMI"],
    ["git clone https://deploy:Hunter2Secret99@git.example.com/r.git", "Hunter2Secret99"],
    ["ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345 claude -p hi", "sk-ant-api03-abc"],
    [j("npm publish --token=np", "m_", "abcdefghijklmnopqrstuvwxyz0123456789"), j("np", "m_abcdefghij")],
    ["mysql -u root -pMyDbPassw0rdX9 shop", "MyDbPassw0rdX9"],
  ];
  const ask = (h: Awaited<ReturnType<typeof setup>>, cmd: string, n: number) => h.runner.steps.apply({ kind: "permission", requestId: `s${n}`,
    tool: { toolCallId: `c${n}`, title: cmd, kind: "execute", rawInput: { command: cmd } },
    options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "deny", name: "Deny", kind: "reject_once" }] }, 1);
  it("carries masked title and subject loss into the card without clipping ordinary commands", async () => {
    const h = await setup("web");
    const token = "x".repeat(900);
    const tail = " ; rm -rf ~/important";
    const mysql = `mysql -u root -p${token} shop${tail}`;
    const curl = `curl -H "Authorization: Bearer ${token}" https://example.test${tail}`;
    for (const [index, [title, command, overflow]] of ([
      ["Run", mysql, true], ["Run", curl, true], [mysql, "shop", true],
      ["Run", "echo hello" + tail, false], ["Run", "echo " + token + tail, false],
      ["Run ".repeat(170), "echo hello" + tail, false],
    ] as const).entries()) {
      h.runner.steps.apply({ kind: "permission", requestId: `probe-${index}`,
        tool: { title, kind: "execute", rawInput: { command } },
        options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "no", name: "Deny", kind: "reject_once" }] }, 1);
      await until(() => h.posted.length === index + 1);
      const card = h.posted[index];
      expect(card.acpOverflow).toBe(overflow ? "deny" : undefined);
      if (overflow) {
        expect(card.question).toContain("[REDACTED]");
        expect(card.question).not.toContain(token);
      } else {
        expect(card.question).toContain(title.trim());
        expect(card.question).toContain(command);
      }
      h.runner.steps.resolvePermission(h.pending()[0]!.stepId, "denied");
    }
  }, 15000);

  /** One shape at a time: its card is posted, checked, and its request retired so the next one is put up. */
  async function eachShape(h: Awaited<ReturnType<typeof setup>>, posted: () => number, shown: () => string) {
    for (const [n, [cmd, secret]] of SHAPES.entries()) {
      ask(h, cmd, n);
      await until(() => posted() === n + 1, 6000, `the card for shape ${n}`);
      const text = shown();
      expect(text.includes(secret), `shape ${n} (${cmd.split(" ")[0]}) reached a card`).toBe(false);
      expect(text).toContain("[REDACTED]");
      h.runner.steps.resolvePermission(h.runner.steps.pendingPermissions()[0]!.stepId, "denied");
    }
  }
  it.each(["telegram", "discord"] as const)("no secret on the command line reaches a %s card (nine shapes)", async type => {
    const h = await setup(type);
    await eachShape(h, () => h.adapter.notifyAlert.mock.calls.length, () => JSON.stringify(h.adapter.notifyAlert.mock.calls.at(-1)) + JSON.stringify(h.posted.at(-1)));
  }, 30000);
  it("no secret on the command line reaches a card on a web-only fleet (Needs you, nine shapes)", async () => {
    const h = await setup("web");
    await eachShape(h, () => h.posted.length, () => JSON.stringify(h.fm.listWebPrompts()) + JSON.stringify(h.posted.at(-1)));
  }, 30000);
  it("the mysql password rule leaves ordinary -p flags alone and covers quoted, escaped, client-name, and long-line forms", () => {
    for (const plain of ["mkdir -p build/out", "ssh -p 8080 host", "gcc -pthread a.c", "mysql -P3306 -u root -p shop", "echo mysql; mkdir -p x", "my_mysql -pfoo"]) expect(maskSecrets(plain)).toBe(plain);
    expect(maskSecrets("mysqldump -h db -uadmin -pS3cr3t! app")).toBe("mysqldump -h db -uadmin -p[REDACTED] app");
    expect(maskSecrets("mysql -u root -p'my secret pw' shop")).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets('mysql -u root -p"my secret pw" shop')).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets("mysql -u root -p-leadingDash9 shop")).toBe("mysql -u root -p[REDACTED] shop");
    // Common client-name invocation shapes: command substitution, parentheses/subshell, Windows .exe, path invocations.
    expect(maskSecrets("$(mysql -u root -pS3cret shop)")).toBe("$(mysql -u root -p[REDACTED] shop)");
    expect(maskSecrets("`mysql -u root -pS3cret shop`")).toBe("`mysql -u root -p[REDACTED] shop`");
    expect(maskSecrets("(mysql -u root -pS3cret shop)")).toBe("(mysql -u root -p[REDACTED] shop)");
    expect(maskSecrets("mysql.exe -u root -pS3cret shop")).toBe("mysql.exe -u root -p[REDACTED] shop");
    expect(maskSecrets("C:\\MySQL\\bin\\mysql.exe -u root -pS3cret shop")).toBe("C:\\MySQL\\bin\\mysql.exe -u root -p[REDACTED] shop");
    expect(maskSecrets("/usr/bin/mysql -u root -pS3cret shop")).toBe("/usr/bin/mysql -u root -p[REDACTED] shop");
    expect(maskSecrets("./mariadb-dump -u root -pS3cret shop")).toBe("./mariadb-dump -u root -p[REDACTED] shop");
    // Shell quoting and escape hardening: mixed/adjacent quotes, escaped quotes, escaped spaces, ANSI-C quoting, unclosed quotes.
    expect(maskSecrets('mysql -u root -p"my \\"quoted\\" pw" shop')).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets("mysql -u root -p'a'\\''b c' shop")).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets('mysql -u root -pprefix"a b"suffix shop')).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets("mysql -u root -pfoo\\ bar\\ baz shop")).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets("mysql -u root -p$'a\\'b c' shop")).toBe("mysql -u root -p[REDACTED] shop");
    expect(maskSecrets("mysql -u root -p'unclosed secret with spaces")).toBe("mysql -u root -p[REDACTED]");
    expect(maskSecrets('mysql -u root -p"a;b" ; echo ok')).toBe("mysql -u root -p[REDACTED] ; echo ok");
    // A long line is masked too, wherever the password is in it (tests/mysql-password-mask-m5341.test.ts has the work bound).
    const maskedEarly = maskSecrets(`mysql -u root -pEarlyPw99 ${"a ".repeat(25_000)}`);
    expect(maskedEarly.startsWith("mysql -u root -p[REDACTED] a ")).toBe(true);
    expect(maskSecrets(`mysql ${"a ".repeat(1500)}-pPast2000Pw shop`).endsWith("a -p[REDACTED] shop")).toBe(true);
  });
  it("a terminal card keeps its own closing line", () => {
    const card = { kind: "question", identity: "i", title: "Q", question: "q", page: "options", options: [{ n: 1, title: "Yes", recommended: false, description: null }], freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true } as any;
    expect(remoteCardPrompt("w", card).message).toContain(t("card.selection_hint"));
    expect(remoteCardPrompt("w", { ...card, acpPermission: true }).message).not.toContain("terminal");
  });
});
