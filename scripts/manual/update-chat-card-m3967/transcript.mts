/**
 * M-3967 evidence, chat side: `/update` and the update card in Discord and Telegram, from the REAL FleetManager and the
 * REAL Telegram adapter (its sendMessage / editMessageText payloads, over a fake transport: no bot, no network). Discord's
 * buttons are the real adapter's `buttonRows()` for the same choices. Owned web fixture; nothing installs (the card's
 * Update now start is stubbed to record a run); synthetic names only. In en and zh-TW:
 *   General's daily card (4 buttons) · a typed /update posts the card where it was typed · 立即更新 asks once naming who
 *   works · its Cancel (the card comes back) · a non-admin's press (told privately) · 閒置時更新 → the wait's card (who it
 *   waits for; 立即更新 / 取消) · 立即更新 → its question → Update now (the card's start) · a Discord slash /update.
 *   PW_DIR=<playwright-core> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/update-chat-card-m3967/transcript.mts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootFixture } from "../smoke-fixture/index.mts";

const OUT = process.env.OUT!, REPO = process.env.REPO!;
mkdirSync(OUT, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const { setLocale } = await import(REPO + "/src/locale.ts");
const { TelegramAdapter } = await import(REPO + "/src/channel/adapters/telegram.ts");
const { buttonRows } = await import(REPO + "/src/channel/adapters/discord.ts");
const lines: string[] = [`# M-3967: /update and the update card in chat — what Telegram and Discord are sent`, ``,
  `Source \`${receipt.sourceHead}\` (src clean: ${receipt.dirty.length === 0}). Real FleetManager; the real Telegram adapter over a fake transport (its exact API payloads); Discord's buttons from the real \`buttonRows()\`.`, ``];

for (const lang of ["en", "zh-TW"] as const) {
  setLocale(lang);
  const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
    { name: "general", general: true, backend: "claude-code", displayName: "General", status: "running" },
    { name: "dev", backend: "claude-code", displayName: "Example helper", status: "running" },
    { name: "writer", backend: "codex", displayName: "Sample writer", status: "running" },
    { name: "tester", backend: "codex", displayName: "Demo tester", status: "running" },
  ] });
  const fm: any = fx.fm;
  const log: string[] = [];
  const say = (s: string) => { log.push(s); };
  // The real Telegram adapter; its API calls go to this transport (the same transformers as production).
  const tg: any = new TelegramAdapter({ id: "tg", botToken: ["123456789", "fixture"].join(":"), accessManager: {} as never, inboxDir: mkdtempSync(join(tmpdir(), "m3967-tg-")) });
  let seq = 100;
  const sent: any[] = [];
  const keyboard = (m: any) => (m?.inline_keyboard ?? []).map((row: any[]) => row.map((b) => `[${b.text}]`).join(" ")).join(" / ");
  const transport = async (method: string, p: any): Promise<any> => {
    if (method === "sendMessage") { sent.push(p); say(`**Telegram sendMessage** (chat ${p.chat_id}${p.message_thread_id ? `, topic ${p.message_thread_id}` : ""}) — ${JSON.stringify(p.text)}\n  buttons: ${keyboard(p.reply_markup) || "(none)"}`); return { ok: true, result: { message_id: ++seq } }; }
    if (method === "editMessageText") { say(`**Telegram editMessageText** ${p.message_id} — ${JSON.stringify(p.text)}  buttons: ${keyboard(p.reply_markup) || "(none)"}`); return { ok: true, result: true }; }
    if (method === "editMessageReplyMarkup") { say(`**Telegram editMessageReplyMarkup** ${p.message_id} — buttons: ${keyboard(p.reply_markup) || "(none)"}`); return { ok: true, result: true }; }
    throw new Error(`unstubbed ${method}`);
  };
  const api = tg.getBot().api;
  const call = api.config.installedTransformers().reduce((prev: any, f: any) => (m: any, p: any, s: any) => f(prev, m, p, s), transport);
  api.config.use((_prev: any, m: any, p: any, s: any) => call(m, p, s));
  try {
    fm.webOnlyPromptPlace = () => null;
    fm.findGeneralInstance = () => "general";
    fm.getInstanceAdapterId = () => "tg";
    fm.getAdapterForInstance = () => tg;
    fm.getGroupIdForInstance = () => "-1001234567890";
    fm.fleetConfig.instances.general.topic_id = 7;
    fm.adapters.set("tg", tg);
    fm.hasFleetAdmins = () => true;
    fm.isFleetAdmin = (u: string) => u === "1";
    fm.fleetAdminGate = (u: string) => (u === "1" ? "ok" : "denied");
    fm.hubUpdateIdle = () => false;                                                     // agents at work: a wait waits
    fm.getInstanceExecutionState = (n: string) => (n === "general" ? "idle" : "working");
    fm.launchInstalledUpdate = async () => { throw new Error("must not launch"); };
    const starts: string[] = [];
    const cur = fm.runningAgendVersion(), next = cur.replace(/(\d+)$/, (n: string) => String(Number(n) + 1));
    fm.startWebUpdate = async (by: string) => { starts.push(by); fm.ensureUpdateCard().beginRun(next); return { ok: true }; };   // records a run; installs nothing
    fm.updatePreflight = { class: "self", checkedAt: Date.now(), pressHere: true, checks: [{ id: "P3", ok: true }] };
    fm.refreshUpdatePreflight = async () => {};                                        // this checkout's own machine check would say "a source checkout"
    fm.lookUpUpdateTarget = async () => ({ target: next, fromChannel: true });
    fm.refreshUpdateOffer = async () => {};                                            // the check itself: the daily one below
    const live = (prefix: string) => [...fm.pendingNonceButtons.entries()].filter(([, e]: any) => e.prefix === prefix).map(([k, e]: any) => ({ nonce: k, e })).at(-1);
    const press = async (prefix: string, action: string, label: string, userId = "1") => {
      const l = live(prefix)!;
      say(`_press [${label}] by ${userId === "1" ? "a fleet admin" : "someone who is not a fleet admin"}_`);
      const ack = (t?: string) => t && say(`**private reply (callback answer)** — ${JSON.stringify(t)}`);
      await fm.dispatchAdapterCallback({ callbackData: `${prefix}${l.nonce}:${action}`, userId, username: userId === "1" ? "Example owner" : "someone", chatId: l.e.chatId, threadId: l.e.threadId, messageId: l.e.messageId, ack }, "tg", tg);
      await new Promise(r => setTimeout(r, 50));
    };
    const W = (en: string, zh: string) => (lang === "en" ? en : zh);
    say(`## ${lang}`, );
    say(`### General's card (the daily check)`);
    await fm.checkForUpdates(); await new Promise(r => setTimeout(r, 50));
    check(`${lang}: General's card has the four buttons`, keyboard(sent.at(-1)?.reply_markup) === W("[Update now] [Update when idle] [Tonight] [Not now]", "[立即更新] [閒置時更新] [今晚] [先不要]"), sent.at(-1));
    say(`### A fleet admin types /update in another topic`);
    await fm.topicCommands.handleGeneralCommand({ text: "/update", chatId: "-1001234567890", threadId: "42", messageId: "u1", userId: "1", adapterId: "tg", username: "Example owner", timestamp: new Date() });
    await new Promise(r => setTimeout(r, 50));
    check(`${lang}: /update posts the card where it was typed`, sent.at(-1)?.message_thread_id === 42 && keyboard(sent.at(-1)?.reply_markup).includes(W("[Update now]", "[立即更新]")), sent.at(-1));
    check(`${lang}: General's card says it was posted again`, log.some((l) => l.includes(W("posted again where /update was typed", "重新貼出"))), log.slice(-3));
    say(`### 立即更新 asks once`);
    await press("update-card:", "when-idle", W("Update when idle", "閒置時更新"), "9");
    check(`${lang}: a non-admin is told privately; nothing changes`, fm.updateOfferView().state === "offered" && log.some((l) => l.startsWith("**private reply")), log.slice(-2));
    await press("update-card:", "now", W("Update now", "立即更新"));
    check(`${lang}: the question names who works`, String(sent.at(-1)?.text).includes("Example helper") && keyboard(sent.at(-1)?.reply_markup) === W("[Update now] [Cancel]", "[立即更新] [取消]"), sent.at(-1));
    await press("update-now:", "keep", W("Cancel", "取消"));
    check(`${lang}: Cancel: nothing starts; the card comes back where it was`, starts.length === 0 && sent.at(-1)?.message_thread_id === 42 && keyboard(sent.at(-1)?.reply_markup).includes(W("[Update when idle]", "[閒置時更新]")), sent.at(-1));
    say(`### 閒置時更新, then 立即更新 from the wait`);
    await press("update-card:", "when-idle", W("Update when idle", "閒置時更新"));
    check(`${lang}: the wait's card names who it waits for, with Update now / Cancel`, fm.updateOfferView().state === "waiting-idle" && String(sent.at(-1)?.text).includes(W("Waiting for: Example helper, Sample writer and 1 more", "正在等：Example helper、Sample writer，另有 1 個")) && keyboard(sent.at(-1)?.reply_markup) === W("[Update now] [Cancel]", "[立即更新] [取消]"), sent.at(-1));
    await press("update-card:", "now", W("Update now", "立即更新"));
    await press("update-now:", "go", W("Update now", "立即更新"));
    check(`${lang}: Update now starts the card's update (once), answered by the admin`, starts.length === 1 && fm.updateOfferView().state === "updating", { starts, v: fm.updateOfferView() });
    fm.ensureUpdateCard().settleRunning({ state: "failed", cause: "other", rolledBack: false });          // back to an offer for the slash below
    fm.ensureUpdateCard().noteOffer({ version: next, channel: "beta", installable: true });
    say(`### Discord: a fleet admin's slash /update (its public reply carries the card)`);
    let discord: any = null;
    const discordAdapter = { id: "discord-main", editMessage: async () => {}, editMessageRemoveButtons: async (_c: string, m: string, text: string) => { say(`**Discord edit, buttons removed** ${m} — ${JSON.stringify(text)}`); } };
    fm.adapters.set("discord-main", discordAdapter);
    await fm.handleUpdateSlash({ command: "update", channelId: "900000000000000001", userId: "1", respond: async (text: string) => { say(`**Discord reply (words)** — ${JSON.stringify(text)}`); return "d0"; },
      respondButtons: async (text: string, choices: any[]) => { discord = { content: text, components: buttonRows(choices).map((r: any) => r.toJSON()) }; say(`**Discord reply** — ${JSON.stringify(text)}\n  components: ${JSON.stringify(discord.components.map((r: any) => r.components.map((c: any) => c.label)))}`); return "d1"; } }, "discord-main");
    check(`${lang}: Discord's reply carries the card's buttons in one row`, discord?.components?.length === 1 && discord.components[0].components.map((c: any) => c.label).join("|") === W("Update now|Update when idle|Tonight|Not now", "立即更新|閒置時更新|今晚|先不要"), discord);
    writeFileSync(join(OUT, `discord-${lang}.json`), JSON.stringify(discord, null, 2) + "\n");
    writeFileSync(join(OUT, `telegram-${lang}.json`), JSON.stringify(sent, null, 2) + "\n");
  } finally { try { fm.updateCard?.close(); } catch { /* closed */ } await fx.close(); }
  lines.push(...log, ``);
}
lines.push(`Checks: ${receipt.checks.filter((c: any) => c.ok).length}/${receipt.checks.length}.`);
writeFileSync(join(OUT, "transcript.md"), lines.join("\n") + "\n");
const failed = receipt.checks.filter((x: any) => !x.ok).length;
receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
writeFileSync(join(OUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(`checks ${receipt.summary}`);
process.exitCode = failed ? 1 : 0;
