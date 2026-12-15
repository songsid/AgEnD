import type { emailKinds } from "./activity.js";

type Kind = typeof emailKinds[number];
type Event = { kind: Kind; who: string; place: string; room_id: string; grant_id: string | null };
const line = (x: string) => x.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, 160);
const escape = (x: string) => x.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
export const defaultSenderName = (name: string) => `${line(name)} (AgEnD Hub)`;

const words = {
  en: {
    intro: "You have unread activity on your Hub.",
    kind: { mention: "Mention", direct: "Direct message", answer: "Answer to your question" },
    open: "Open Hub", unsubscribe: "Turn off emails for", tail: "This is an automatic notice. Please don't reply.",
    test: "Hub email test", testBody: "Your Hub can send email.",
    why: "You're receiving this email because email notifications are on for your account on this Hub.",
    settings: "To change your notifications, open Settings → Email in the Hub.", address: "Hub address",
    digest: (n: number, place: string) => n === 1 ? `Unread activity in ${place}` : `Unread activity in ${n} chats`,
    mention: (who: string, place: string) => `${who} mentioned you in ${place}`,
    direct: (who: string) => `${who} sent you a direct message`,
    answer: (who: string, place: string, direct: boolean) => direct ? `${who} answered your question` : `${who} answered your question in ${place}`,
  },
  "zh-TW": {
    intro: "你的 Hub 有未讀動態。",
    kind: { mention: "提及你", direct: "一對一訊息", answer: "你的問題有回覆" },
    open: "開啟 Hub", unsubscribe: "關閉這類電子郵件通知", tail: "這是自動通知，請勿回覆。",
    test: "Hub 電子郵件測試", testBody: "你的 Hub 可以寄送電子郵件。",
    why: "你在這個 Hub 的電子郵件通知已開啟，因此收到這封信。",
    settings: "如要調整通知，請到 Hub 的「設定」→「電子郵件」。", address: "Hub 位址",
    digest: (n: number, place: string) => n === 1 ? `「${place}」有未讀動態` : `${n} 個聊天有未讀動態`,
    mention: (who: string, place: string) => `${who} 在「${place}」提及你`,
    direct: (who: string) => `${who} 傳送了一對一訊息給你`,
    answer: (who: string, place: string, direct: boolean) => direct ? `${who} 回答了你的問題` : `${who} 在「${place}」回答了你的問題`,
  },
};

// Only room IDs and opaque unsubscribe tokens enter links. No message body is needed.
export function renderNotice(hub: { name: string; webOrigin: string }, lang: keyof typeof words,
  events: readonly Event[], optOut: readonly { kind: Kind; token: string }[]) {
  const copy = words[lang], name = line(hub.name);
  const url = new URL("/ui/hub", hub.webOrigin);
  const rooms = new Set(events.map(e => e.room_id));
  const rows = [...new Map(events.map(e => [JSON.stringify([e.room_id, e.kind, e.who, e.place]), e])).values()];
  const first = rows[0];
  if (first && rooms.size === 1) url.searchParams.set("room", first.room_id);
  const title = !first ? copy.test : rows.length > 1 ? copy.digest(rooms.size, line(first.place))
    : copy[first.kind](line(first.who), line(first.place), first.grant_id !== null);
  const subject = `[${name}] ${title}`;
  const lines = rows.map(e => `${copy.kind[e.kind]} · ${line(e.who)} · ${line(e.place)}`);
  const links = optOut.map(({ kind, token }) => {
    const href = new URL("/hub/email/unsubscribe", url);
    href.hash = token;
    return { label: `${copy.unsubscribe} (${copy.kind[kind]})`, href: href.href };
  });
  const address = `${copy.address}: ${url.origin}`;
  const footer = first ? [copy.why, copy.settings] : [];
  const origin = escape(url.origin);
  const text = [first ? copy.intro : copy.testBody, lines.join("\n"), `${copy.open}: ${url}`,
    [...footer, address].join("\n"), links.map(l => `${l.label}: ${l.href}`).join("\n"), copy.tail].filter(Boolean).join("\n\n");
  const html = `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#f1f5f9;color:#17283c;font:16px/1.55 Arial,sans-serif">
<div style="max-width:560px;margin:auto;background:white;border:1px solid #d5dfe9;border-radius:12px;overflow-wrap:anywhere">
<div style="padding:18px 24px;background:#163450;color:white;border-radius:11px 11px 0 0;font-weight:bold">${escape(name)}</div>
<div style="padding:24px">
<h1 style="font-size:22px;line-height:1.35;margin:0 0 16px">${escape(title)}</h1>
${(rows.length > 1 ? lines : [first ? copy.intro : copy.testBody]).map(l => `<p style="margin:4px 0">${escape(l)}</p>`).join("\n")}
<a style="display:inline-block;margin-top:20px;background:#085ba6;color:white;text-decoration:none;font-weight:bold;padding:11px 22px;border-radius:6px" href="${escape(url.href)}">${copy.open}</a>
</div>
<div style="padding:20px 24px;border-top:1px solid #d5dfe9;color:#465a70;font-size:14px">
${footer.map(l => `<p style="margin:0 0 6px">${escape(l)}</p>`).join("\n")}
<p style="margin:0 0 6px">${escape(copy.address)}: <a href="${origin}">${origin}</a></p>
${links.map(l => `<a style="display:block;color:#085ba6;padding:4px 0" href="${escape(l.href)}">${escape(l.label)}</a>`).join("\n")}
<p style="margin:12px 0 0">${escape(copy.tail)}</p>
</div></div></body></html>`;
  return { subject, text, html };
}
