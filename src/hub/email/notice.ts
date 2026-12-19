import type { emailKinds } from "./activity.js";

type Kind = typeof emailKinds[number];
type Event = { kind: Kind; who: string; place: string; room_id: string; grant_id: string | null };
export const line = (x: string, limit = 160) => x.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, limit);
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
  const font = "font-family:'Segoe UI','Microsoft JhengHei',Arial,sans-serif";
  const table = 'role="presentation" border="0" cellspacing="0" cellpadding="0"';
  const footerStyle = `${font};font-size:14px;line-height:22px;color:#465a70;background-color:#f5f8fb`;
  const bodyLines = rows.length > 1 ? lines : [first ? copy.intro : copy.testBody];
  const target = escape(url.href);
  // Word uses the width attribute and VML shape. Other clients can shrink the table
  // and get a regular link. Both buttons share the same escaped destination.
  const html = `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(subject)}</title></head>
<body style="margin:0;padding:0;background-color:#f1f5f9">
<table ${table} width="100%" bgcolor="#f1f5f9" style="width:100%;table-layout:fixed;background-color:#f1f5f9">
<tr><td align="center" style="padding:24px 12px">
<table ${table} align="center" width="600" bgcolor="#ffffff" style="width:600px;max-width:100%;table-layout:fixed;background-color:#ffffff;border:1px solid #d5dfe9;border-radius:12px;overflow-wrap:anywhere">
<tr><td align="left" bgcolor="#163450" style="${font};font-size:16px;line-height:24px;padding:18px 24px;background-color:#163450;color:#ffffff;border-radius:11px 11px 0 0;font-weight:bold">${escape(name)}</td></tr>
<tr><td align="left" style="${font};color:#17283c;padding:24px 24px 12px">
<h1 style="${font};font-size:22px;line-height:30px;margin:0">${escape(title)}</h1>
</td></tr>
${bodyLines.map(l => `<tr><td align="left" style="${font};font-size:16px;line-height:24px;color:#17283c;padding:4px 24px 0">${escape(l)}</td></tr>`).join("\n")}
<tr><td align="left" style="${font};padding:20px 24px 24px">
<!--[if mso]>
<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${target}" style="height:46px;v-text-anchor:middle;width:148px" arcsize="20%" stroke="f" fillcolor="#085ba6">
<w:anchorlock/><center style="${font};font-size:16px;font-weight:bold;color:#ffffff">${copy.open}</center>
</v:roundrect>
<![endif]-->
<!--[if !mso]><!-->
<table ${table}><tr><td align="center" bgcolor="#085ba6" style="${font};background-color:#085ba6;border-radius:6px;padding:11px 22px">
<a href="${target}" style="${font};font-size:16px;line-height:24px;color:#ffffff;text-decoration:none;font-weight:bold">${copy.open}</a>
</td></tr></table>
<!--<![endif]-->
</td></tr>
<tr><td align="left" bgcolor="#f5f8fb" style="${footerStyle};padding:20px 24px;border-top:1px solid #d5dfe9;border-radius:0 0 11px 11px">
<table ${table} width="100%" style="width:100%;table-layout:fixed">
${footer.map(l => `<tr><td bgcolor="#f5f8fb" style="${footerStyle};padding:0 0 6px">${escape(l)}</td></tr>`).join("\n")}
<tr><td bgcolor="#f5f8fb" style="${footerStyle};padding:0 0 6px">${escape(copy.address)}: <a href="${origin}">${origin}</a></td></tr>
${links.map(l => `<tr><td bgcolor="#f5f8fb" style="${footerStyle};padding:4px 0"><a style="color:#085ba6" href="${escape(l.href)}">${escape(l.label)}</a></td></tr>`).join("\n")}
<tr><td bgcolor="#f5f8fb" style="${footerStyle};padding:12px 0 0">${escape(copy.tail)}</td></tr>
</table>
</td></tr></table>
</td></tr></table>
</body></html>`;
  return { subject, text, html };
}
