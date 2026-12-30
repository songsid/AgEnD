/** M-5838 (#6110): the gate's own pages and email. No script, nothing loaded, and no organization, Hub or account name on a page. */
export type GateLang = "en" | "zh-TW";
export type GateNote = "wrong" | "ended" | "later" | "no-email";

const words = {
  en: {
    title: "Confirm this browser", lead: "This is the first visit from this browser. Enter your organization account name, and a code will be sent to your organization email.",
    account: "Organization account name", send: "Send code",
    codeTitle: "Enter the code", codeLead: "If this account exists, a code has been sent to its organization email. The code works for 10 minutes.",
    code: "6-digit code", next: "Continue", again: "Start over",
    help: "No code after a few minutes? Check your junk mail. If your account has no organization email, ask your Hub administrator.",
    wrong: "That code isn't right. Check it and try again.", ended: "That code no longer works. Ask for a new one.",
    later: "Too many codes have been requested. Try again later.", "no-email": "Codes can't be sent because email isn't set up here. Ask your Hub administrator.",
    refusedTitle: "This address can't be used", refused: "Open the address your Hub administrator gave you.",
    subject: (hub: string) => `[${hub}] Your code for a new browser`, mailCode: (code: string) => `Your code is ${code}`,
    mailWhere: (host: string) => `Enter it at ${host}. It works for 10 minutes.`,
    mailIgnore: "If you didn't ask for this code, ignore this email. The code alone doesn't sign anyone in.", mailAuto: "This is an automatic email. Please don't reply.",
    newBrowserSubject: (hub: string) => `[${hub}] A new browser was registered for your account`,
    newBrowserLine1: (hub: string, browser: string, host: string, time: string) => browser
      ? `A new browser was confirmed for your account on ${hub}: ${browser} at ${host} (${time}).`
      : `An unrecognized browser was confirmed for your account on ${hub} at ${host} (${time}).`,
    newBrowserLine2: "This browser can now reach the sign-in page there. It still needs your password to sign in.",
    newBrowserLine3: (hub: string) => `If this wasn't you, open ${hub} → Settings → Registered browsers and remove it, then contact your Hub administrator.`,
  },
  "zh-TW": {
    title: "確認這個瀏覽器", lead: "這是第一次從這個瀏覽器進入。請輸入你的組織帳號名稱，驗證碼會寄到你的組織信箱。",
    account: "組織帳號名稱", send: "寄送驗證碼",
    codeTitle: "輸入驗證碼", codeLead: "如果這個帳號存在，驗證碼已寄到它的組織信箱。驗證碼在 10 分鐘內有效。",
    code: "6 位數驗證碼", next: "繼續", again: "重新開始",
    help: "幾分鐘後還沒收到嗎？請檢查垃圾郵件。如果你的帳號沒有組織信箱，請洽 Hub 管理員。",
    wrong: "驗證碼不正確。請檢查後再試一次。", ended: "這個驗證碼已失效。請重新取得驗證碼。",
    later: "索取驗證碼的次數太多。請稍後再試。", "no-email": "這裡尚未設定電子郵件，無法寄送驗證碼。請洽 Hub 管理員。",
    refusedTitle: "無法使用這個位址", refused: "請開啟 Hub 管理員提供給你的位址。",
    subject: (hub: string) => `[${hub}] 新瀏覽器的驗證碼`, mailCode: (code: string) => `你的驗證碼是 ${code}`,
    mailWhere: (host: string) => `請在 ${host} 輸入。驗證碼在 10 分鐘內有效。`,
    mailIgnore: "如果你沒有索取驗證碼，請忽略這封信。光有驗證碼無法登入。", mailAuto: "這是自動寄出的郵件，請勿回覆。",
    newBrowserSubject: (hub: string) => `[${hub}] 你的帳號登記了新的瀏覽器`,
    newBrowserLine1: (hub: string, browser: string, host: string, time: string) => browser
      ? `你的帳號在 ${hub} 確認了新的瀏覽器：${browser}，位址 ${host}（${time}）。`
      : `你的帳號在 ${hub} 的 ${host} 確認了一個不明的瀏覽器（${time}）。`,
    newBrowserLine2: "這個瀏覽器現在可以開啟該位址的登入頁，但登入仍需要你的密碼。",
    newBrowserLine3: (hub: string) => `如果這不是你本人操作，請開啟 ${hub} → 設定 → 已登記的瀏覽器將它移除，並聯絡你的 Hub 管理員。`,
  },
} as const;

const esc = (x: string) => x.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
/** The first language the browser asks for that the page has. */
export function gateLang(header: unknown): GateLang {
  for (const part of String(header ?? "").slice(0, 200).toLowerCase().split(",")) {
    if (part.trim().startsWith("zh")) return "zh-TW";
    if (part.trim().startsWith("en")) return "en";
  }
  return "en";
}

// The sign-in page's own colours and shapes (tokens.css, hub-signin.css), written out: this page loads no files, and the two are one path.
const CSS = `:root{color-scheme:light dark;--bg:#fff;--card:#f4f4f4;--edge:#e5e5e5;--ink:#0d0d0d;--soft:#4d4d4d;--line:#858585;--go:#0d0d0d;--on:#fff;--focus:#0a62c2;--bad:#c4222b}
@media(prefers-color-scheme:dark){:root{--bg:#212121;--card:#2f2f2f;--edge:#3d3d3d;--ink:#ececec;--soft:#cfcfcf;--line:#7a7a7a;--go:#ececec;--on:#0d0d0d;--focus:#7ab7ff;--bad:#ff8a80}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--ink);font:15px/1.6 Inter,"PingFang TC","Noto Sans TC","Noto Sans CJK TC","Microsoft JhengHei",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--edge);border-radius:16px;padding:28px 24px}h1{font-size:22px;line-height:28px;font-weight:600;margin:0 0 6px;text-wrap:balance}p{margin:0 0 18px;color:var(--soft);text-wrap:pretty}main>p:last-child{margin-bottom:0}
label{display:block;font-size:14px;font-weight:500;color:var(--soft);margin-bottom:6px}input{width:100%;min-height:46px;padding:11px 12px;font:inherit;font-size:16px;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px}
button{width:100%;min-height:46px;margin-top:14px;font:inherit;font-weight:600;border:0;border-radius:999px;background:var(--go);color:var(--on);cursor:pointer}button.plain{margin-top:8px;background:transparent;color:var(--ink);border:1px solid var(--line)}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}.err{color:var(--bad)}.help{margin-top:18px;font-size:14px}`;

function page(lang: GateLang, title: string, body: string): string {
  return `<!doctype html><html lang="${lang === "en" ? "en" : "zh-Hant-TW"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
}
const note = (lang: GateLang, which?: GateNote) => which ? `<p class="err" role="alert" id="note">${esc(words[lang][which])}</p>` : "";
const back = (to: string) => `<input type="hidden" name="to" value="${esc(to)}">`;

export function askPage(lang: GateLang, to: string, which?: GateNote): string {
  const w = words[lang];
  if (which === "no-email") return page(lang, w.title, note(lang, which));
  return page(lang, w.title, `<p>${esc(w.lead)}</p>${note(lang, which)}<form method="post" action="/hub/device">${back(to)}
<label for="login">${esc(w.account)}</label><input id="login" name="login" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="256" required autofocus${which ? ' aria-describedby="note"' : ""}><button>${esc(w.send)}</button></form>`);
}
export function codePage(lang: GateLang, to: string, which?: GateNote): string {
  const w = words[lang];
  return page(lang, w.codeTitle, `<p>${esc(w.codeLead)}</p>${note(lang, which)}<form method="post" action="/hub/device/code">${back(to)}
<label for="code">${esc(w.code)}</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="16" required autofocus${which ? ' aria-describedby="note"' : ""}><button>${esc(w.next)}</button></form>
<form method="post" action="/hub/device/again">${back(to)}<button class="plain">${esc(w.again)}</button></form><p class="help">${esc(w.help)}</p>`);
}
/** Seen from the internet: it names no address. The owner gets the detail. */
export const refusedPage = (lang: GateLang) => page(lang, words[lang].refusedTitle, `<p>${esc(words[lang].refused)}</p>`);

export function codeMail(lang: GateLang, input: { hub: string; host: string; code: string }): { subject: string; text: string; html: string } {
  const w = words[lang], lines = [w.mailCode(input.code), w.mailWhere(input.host), w.mailIgnore, w.mailAuto];
  return { subject: w.subject(input.hub), text: lines.join("\n\n"),
    html: `<!doctype html><html lang="${lang === "en" ? "en" : "zh-Hant-TW"}"><meta charset="utf-8"><body style="font-family:'Segoe UI','Microsoft JhengHei',Arial,sans-serif;font-size:16px;line-height:1.5">${lines.map((x, i) => `<p${i ? "" : ' style="font-size:20px;font-weight:600"'}>${esc(x)}</p>`).join("")}</body></html>` };
}

/** M-5856: security notice emailed to the account owner when a new browser is registered (no links, matching codeMail). */
export function newBrowserMail(lang: GateLang, input: { hub: string; host: string; browser: string; time: string }): { subject: string; text: string; html: string } {
  const w = words[lang];
  const lines = [w.newBrowserLine1(input.hub, input.browser, input.host, input.time), w.newBrowserLine2, w.newBrowserLine3(input.hub), w.mailAuto];
  return {
    subject: w.newBrowserSubject(input.hub),
    text: lines.join("\n\n"),
    html: `<!doctype html><html lang="${lang === "en" ? "en" : "zh-Hant-TW"}"><meta charset="utf-8"><body style="font-family:'Segoe UI','Microsoft JhengHei',Arial,sans-serif;font-size:16px;line-height:1.5">${lines.map(x => `<p>${esc(x)}</p>`).join("")}</body></html>`,
  };
}
