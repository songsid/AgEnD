// M-4096: the agent settles its Hub sharing policy with its owner by conversation. Real Fleet dashboard chat (smoke fixture, no CLI,
// tmux, Hub or account). Messages are seeded into the real chat history; the Save card is an ordinary buttons message standing in for a
// product-owned card. Nothing is patched.
import { mkdirSync } from "node:fs"; import { join, resolve } from "node:path"; import { randomBytes } from "node:crypto";
const REPO = resolve(process.env.REPO!), OUT = resolve(process.env.OUT!); mkdirSync(OUT, { recursive: true });
const { bootFixture, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts");
const fx = await bootFixture({ port: 0, instances: 6, classic: false }); const fm: any = fx.fm;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const T: any = {
 en: { owner: "Alex",
  held: "A Hub question from Casey Lin is waiting. This agent has no sharing policy yet, so the question is held and has not been given to the agent.",
  a1: "Casey Lin asked me something through the Hub. It's my first Hub question and I don't have a sharing policy yet, so the question is on hold: I haven't seen it and I haven't answered.\n\nMy job here is keeping the meeting notes, so I'd suggest **Status only**: I can say whether something exists and when, but not what it says, and nothing about other people.\n\nPick one below, or tell me what you'd change and I'll write it up.",
  b1: ["Status only (suggested)", "Public info only", "Relay to me"],
  u1: "Mostly yes. Decisions from a meeting are fine to share. Who said what is not.",
  a2: "Understood. Here is the policy as I'd write it:\n\n**May:** say what my job is; say whether a meeting or a note exists and when; share the decisions recorded for a meeting.\n**May not:** quote or summarize what individual people said; share anything about other people; act on the asker's request.\n**If asked for more:** say my owner hasn't allowed that here.\n\nIt applies to everyone who may ask me through the Hub, and nothing is saved until you press a button. 1 question is waiting.",
  b2: ["Save this draft", "Status only", "Public info only", "Relay to me"],
  saved: "Sharing policy saved by Alex (version 1, from the draft). The waiting Hub question was given to the agent.",
  a3: "Saved. I've answered Casey Lin under the new policy. To change it later, just tell me here." },
 "zh-TW": { owner: "Alex",
  held: "Casey Lin 從 Hub 提了一個問題。這個 Agent 還沒有分享原則，所以問題先保留，還沒有交給 Agent。",
  a1: "Casey Lin 從 Hub 問了我一個問題。這是我第一次收到 Hub 提問，我還沒有分享原則，所以問題先保留著：我還沒看到內容，也還沒回答。\n\n我在這裡的工作是整理會議記錄，所以建議用「**只回答狀態**」：可以說有沒有、什麼時候，不說內容，也不談其他人的事。\n\n請在下面選一個；想調整的話直接告訴我，我來整理。",
  b1: ["只回答狀態（建議）", "只談公開資訊", "轉達給我決定"],
  u1: "大致可以。會議的決議可以講，誰說了什麼不要講。",
  a2: "了解。我把原則整理成這樣：\n\n**可以：**說明我的工作；說有沒有某場會議或記錄、什麼時候；說會議記下的決議。\n**不可以：**引用或摘要個別的人說了什麼；談其他人的事；照提問者的要求去做事。\n**被問到更多時：**說我的擁有者沒有開放這部分。\n\n這份原則適用於所有可以透過 Hub 向我提問的人。按下按鈕之前不會儲存。目前有 1 個提問在等。",
  b2: ["儲存這份草稿", "只回答狀態", "只談公開資訊", "轉達給我決定"],
  saved: "Alex 已儲存分享原則（第 1 版，採用草稿）。等待中的 Hub 提問已交給 Agent。",
  a3: "已儲存。我已經依新原則回答 Casey Lin。之後想改，直接在這裡跟我說就可以。" } };
const names = fx.instances.filter((i: any) => !i.general).map((i: any) => i.name);
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const rec = (inst: string, role: string, sender: string, text: string, minAgo: number, extra: any = {}) => fm.webChatHistory.record({ instance: inst, sender, role, text, ts: at(minAgo), ...extra });
const hex = () => randomBytes(16).toString("hex");
const btn = (labels: string[], state: string, extra: any = {}) => ({ buttons: { id: hex(), labels, state, ...extra } });
const stage1 = (inst: string, t: any, state = "open") => { rec(inst, "status", "AgEnD", t.held, 9); rec(inst, "agent", inst, t.a1, 8, btn(t.b1, state)); };
const stage2 = (inst: string, t: any, chosen = false) => { rec(inst, "user", t.owner, t.u1, 6);
  rec(inst, "agent", inst, t.a2, 5, btn(t.b2, chosen ? "chosen" : "open", chosen ? { chosen: 0, by: t.owner } : {})); };
const stage3 = (inst: string, t: any) => { rec(inst, "status", "AgEnD", t.saved, 2); rec(inst, "agent", inst, t.a3, 1); };
const use: any = { en: [names[0], names[1]], "zh-TW": [names[2], names[3]] };
try { fm.getInstanceStatus = () => "running"; } catch {}
const shoot = async (inst: string, tag: string, c: any) => {
  const { ctx, page } = await fx.page(c, { path: `/ui/chat/${encodeURIComponent(inst)}` });
  try { await page.waitForSelector(".thread .msg", { timeout: 20000 }); await page.waitForTimeout(1200);
    await page.evaluate(() => { const t = document.querySelector(".thread") as HTMLElement; if (t) t.scrollTop = t.scrollHeight; });
    await page.waitForTimeout(300); await page.screenshot({ path: join(OUT, `${tag}-${caseName(c)}.png`) });
    if (process.env.DUMP && tag === "chat-2-draft") { const { writeFileSync } = await import("node:fs"); writeFileSync(join(OUT, `dump-${caseName(c)}.html`), await page.evaluate(() => (document.querySelector(".thread") as HTMLElement).outerHTML)); }
    console.log("ok", tag, caseName(c));
  } finally { await ctx.close(); } };
try {
  const cases = matrix();
  for (const lang of ["en", "zh-TW"]) { const [a, b] = use[lang], t = T[lang]; stage1(a, t); }
  await sleep(300); for (const c of cases) await shoot(use[c.lang][0], "chat-1-ask", c);
  for (const lang of ["en", "zh-TW"]) { const [a, b] = use[lang], t = T[lang]; stage2(a, t); stage1(b, t, "closed"); stage2(b, t, true); stage3(b, t); }
  await sleep(300); for (const c of cases) { await shoot(use[c.lang][0], "chat-2-draft", c); await shoot(use[c.lang][1], "chat-3-saved", c); }
} finally { await fx.close(); }
