// Fleet only. The wire format is ordinary chat text, including when viewed by an older client.
import { register, t } from "/assets/app-i18n.js";

register("review", {
  en: {
    read: "Files here are read-only. Comments go to the agent’s chat so it can make the changes.",
    file: "Comment on this file", line: "Comment on this line",
    incomplete: "This diff is incomplete. You can comment on the whole file.",
    overall: "Anything else about these changes?", pending: "Pending · Only on this device", remove: "Delete comment",
    changed: "The agent changed these files", count: "{0} comments", one: "1 comment", outside: "{0} outside this view",
    send: "Send comments ({0})",
    help: "Only you can see pending comments. When you send them, they go to this agent’s chat as one message. Nothing is sent to GitHub.",
    sent: "Sent to {0}’s chat", view: "View", busy: "{0} will see this when it finishes its current work",
    card: "Review · {0} comments for {1}", single: "Review · 1 comment for {1}", base: "Uncommitted changes",
    all: "Overall", whole: "Whole file", added: "Line {0} (added)", removed: "Old line {0} (removed)", open: "Open in Files & changes",
  },
  "zh-TW": {
    read: "這裡的檔案是唯讀的。留言會送進 Agent 的聊天，由 Agent 修改。",
    file: "對這個檔案留言", line: "對這一行留言", incomplete: "這份差異沒有完整顯示，可以對整個檔案留言。",
    overall: "對整體變更還有什麼要說？", pending: "待送出 · 只存在這台裝置", remove: "刪除留言",
    changed: "Agent 修改了這些檔案", count: "{0} 則留言", one: "1 則留言", outside: "{0} 則不在這個畫面",
    send: "送出留言（{0}）", help: "待送出的留言只有你看得到。按下「送出留言」後，會整理成一則訊息送進這個 Agent 的聊天，不會送到 GitHub。",
    sent: "已送給 {0} 的聊天", view: "查看", busy: "{0} 忙完目前的工作就會看到這則",
    card: "審查 · 給 {1} 的 {0} 則留言", single: "審查 · 給 {1} 的 1 則留言", base: "尚未提交的變更",
    all: "整體變更", whole: "整個檔案", added: "第 {0} 行（新增）", removed: "原第 {0} 行（刪除）", open: "在「檔案與變更」開啟",
  },
});

const closing = "Please address these comments, then reply here when you're done.";
const safeLine = s => String(s).replace(/[\r\n]/g, c => c === "\r" ? "\\r" : "\\n");
export const reviewKey = a => JSON.stringify([a.path, a.side, a.number, a.code]);
export function locationLabel(a) {
  if (!a.path) return t("review.all");
  return a.path + " · " + (a.side ? t("review." + a.side, a.number) : t("review.whole"));
}

export function reviewMessage(instance, branch, notes) {
  const heading = `[Review · comments · ${notes.length} comment${notes.length === 1 ? "" : "s"} · branch ${safeLine(branch || "HEAD")} in ${safeLine(instance)} · base HEAD → working folder + uncommitted]`;
  const items = notes.map(({ path, side, number, code, text }, i) => {
    const line = side === "removed" ? `old line ${number} (removed)` : `line ${number} (added)`;
    const target = path ? safeLine(path) + " · " + (side ? line : "whole file") : "Overall";
    // A source line can itself be a Markdown fence.
    const fence = "`".repeat(Math.max(3, (code?.match(/^`+/)?.[0].length || 0) + 1));
    const quote = side ? fence + "\n" + code + "\n" + fence + "\n" : "";
    return `**${i + 1}. ${target}**\n${quote}${text}`;
  });
  return [heading, ...items, closing].join("\n\n");
}

// Recognize only the complete envelope. Every non-framing character is displayed as literal text.
// Ambiguous pasted headings or malformed quotes fall back to the original chat message.
export function reviewCard(text, name, escape) {
  if (typeof text !== "string" || !text.startsWith("[Review · comments · ") || !text.endsWith("\n\n" + closing)) return "";
  const [head, ...items] = text.slice(0, -closing.length - 2).split(/\n\n(?=\*\*\d+\. )/);
  const match = /^\[Review · comments · (\d+) comments? · branch (.+) · base HEAD → working folder \+ uncommitted\]$/.exec(head);
  const suffix = " in " + name;
  if (!match || !match[2].endsWith(suffix) || !items.length || items.length !== Number(match[1])) return "";
  const notes = [];
  for (const [i, item] of items.entries()) {
    const end = item.indexOf("\n"), prefix = "**" + (i + 1) + ". ";
    if (end < 0 || !item.startsWith(prefix) || !item.slice(0, end).endsWith("**")) return "";
    const label = item.slice(prefix.length, end - 2);
    const target = /^(.+) · (whole file|(?:old )?line (\d+) \((added|removed)\))$/.exec(label);
    if (!target && label !== "Overall") return "";
    let body = item.slice(end + 1), code = "";
    if (target?.[4]) {
      const q = /^(`{3,})\n([^\n]*)\n\1\n/.exec(body);
      if (!q) return "";
      code = "<pre><code>" + escape(q[2]) + "</code></pre>";
      body = body.slice(q[0].length);
    }
    if (!body.trim()) return "";
    const title = locationLabel({ path: target?.[1], number: target?.[3], side: target?.[4] });
    notes.push(`<section><strong>${escape(title)}</strong>${code}<div>${escape(body)}</div></section>`);
  }
  return `<div class="ws-review-card"><strong>${escape(t(items.length === 1 ? "review.single" : "review.card", items.length, name))}</strong>
    <div>${escape(t("review.base"))} · ${escape(match[2].slice(0, -suffix.length))}</div>${notes.join("")}
    <button type="button" class="btn btn-sm" data-act="openReview">${escape(t("review.open"))}</button></div>`;
}
