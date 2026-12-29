/** M-5838 (#6110): the gate's own pages and email. No script, nothing loaded, and no company, Hub or account name on a page. */
export type GateLang = "en" | "zh-TW";
export type GateNote = "wrong" | "ended" | "later" | "no-email";

const words = {
  en: {
    title: "Confirm this browser", lead: "This is the first visit from this browser. Enter your company account name, and a code will be sent to your company email.",
    account: "Company account name", send: "Send code",
    codeTitle: "Enter the code", codeLead: "If this account exists, a code has been sent to its company email. The code works for 10 minutes.",
    code: "6-digit code", next: "Continue", again: "Start over",
    help: "No code after a few minutes? Check your junk mail. Your account may have no company email, so ask your Hub administrator.",
    wrong: "That code isn't right. Check it and try again.", ended: "That code no longer works. Ask for a new one.",
    later: "Too many codes have been requested. Try again later.", "no-email": "Codes can't be sent because email isn't set up here. Ask your Hub administrator.",
    refusedTitle: "This address can't be used", refused: "Open the address your Hub administrator gave you.",
    subject: (hub: string) => `[${hub}] Your code for a new browser`, mailCode: (code: string) => `Your code is ${code}`,
    mailWhere: (host: string) => `Enter it at ${host}. It works for 10 minutes.`,
    mailIgnore: "If you didn't ask for this code, ignore this email. The code alone doesn't sign anyone in.", mailAuto: "This is an automatic email. Please don't reply.",
  },
  "zh-TW": {
    title: "確認這個瀏覽器", lead: "這是第一次從這個瀏覽器進入。請輸入你的公司帳號名稱，驗證碼會寄到你的公司信箱。",
    account: "公司帳號名稱", send: "寄送驗證碼",
    codeTitle: "輸入驗證碼", codeLead: "如果這個帳號存在，驗證碼已寄到它的公司信箱。驗證碼在 10 分鐘內有效。",
    code: "6 位數驗證碼", next: "繼續", again: "重新開始",
    help: "幾分鐘後還沒收到嗎？請檢查垃圾郵件。你的帳號可能沒有公司信箱，請洽 Hub 管理員。",
    wrong: "驗證碼不正確。請檢查後再試一次。", ended: "這個驗證碼已失效。請重新取得驗證碼。",
    later: "索取驗證碼的次數太多。請稍後再試。", "no-email": "這裡尚未設定電子郵件，無法寄送驗證碼。請洽 Hub 管理員。",
    refusedTitle: "無法使用這個位址", refused: "請開啟 Hub 管理員提供給你的位址。",
    subject: (hub: string) => `[${hub}] 新瀏覽器的驗證碼`, mailCode: (code: string) => `你的驗證碼是 ${code}`,
    mailWhere: (host: string) => `請在 ${host} 輸入。驗證碼在 10 分鐘內有效。`,
    mailIgnore: "如果你沒有索取驗證碼，請忽略這封信。只有驗證碼無法登入。", mailAuto: "這是自動寄出的郵件，請勿回覆。",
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

const CSS = `:root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--ink:#1d1d1f;--soft:#5f6368;--line:#8a8f98;--go:#0b57d0;--on:#fff;--bad:#b3261e}
@media(prefers-color-scheme:dark){:root{--bg:#161618;--card:#222225;--ink:#f2f2f4;--soft:#b0b3b8;--line:#7d828a;--go:#a8c7fa;--on:#10233f;--bad:#f2b8b5}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,"Segoe UI","Microsoft JhengHei","PingFang TC",sans-serif}
main{width:100%;max-width:400px;background:var(--card);border-radius:14px;padding:28px 24px}h1{font-size:22px;line-height:1.3;margin:0 0 8px}p{margin:0 0 16px;color:var(--soft)}
label{display:block;font-weight:600;margin-bottom:6px}input{width:100%;min-height:46px;padding:10px 12px;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:9px}
button{width:100%;min-height:46px;margin-top:14px;font:inherit;font-weight:600;border:0;border-radius:9px;background:var(--go);color:var(--on);cursor:pointer}button.plain{background:transparent;color:var(--go)}
:focus-visible{outline:3px solid var(--go);outline-offset:2px}.err{color:var(--bad);font-weight:600}.help{margin:18px 0 0;font-size:14px}`;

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
