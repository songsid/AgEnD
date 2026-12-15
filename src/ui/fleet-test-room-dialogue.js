// The dashboard renders these conversations outside the sandbox. Props from the scene contain presentation data only.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import "/assets/chat-render.js";
import "/assets/chat-strings.js";
import { drawMarkdown } from "/assets/chat-thread.js";

register("sceneDialogue", {
  en: {
    image: "Image attached", imageType: "Choose a PNG, JPEG, GIF or WebP image.",
    imageWait: "Wait for the character to reply before attaching an image.", imageFailed: "Couldn't send the image. Try again.",
    phone: "Messages with {0}", face: "Conversation with {0}", close: "Close conversation", history: "History",
    closeHistory: "Close history", placeholder: "Write a message…", send: "Send", next: "Next part", reveal: "Show this part",
    me: "You", pending: "Sending", failed: "Send failed", busy: "Still answering another character — try again after that reply", empty: "No messages yet.", loading: "Loading messages…",
    loadFailed: "Could not load messages.", thread: "Message thread", accept: "Accept", later: "Later", story: "Story",
    playStory: "Open story", seen: "Seen · available to replay", reportReady: "A report is available.",
    reportFull: "Read the full report", collect: "Collect report", collected: "Report collected", readOnly: "Read-only conversation.",
    gesture: "(You did “{0}” to {1}.)",
  },
  "zh-TW": {
    image: "已附上圖片", imageType: "請選擇 PNG、JPEG、GIF 或 WebP 圖片。",
    imageWait: "請等角色回覆後再附上圖片。", imageFailed: "無法傳送圖片，請再試一次。",
    phone: "與 {0} 的手機聊天", face: "與 {0} 對話", close: "關閉對話", history: "紀錄",
    closeHistory: "關閉紀錄", placeholder: "輸入訊息…", send: "送出", next: "下一段", reveal: "顯示這一段全文",
    me: "你", pending: "傳送中", failed: "傳送失敗", busy: "對方還在回覆另一個角色，等回完再試", empty: "目前沒有訊息。", loading: "讀取訊息中…",
    loadFailed: "暫時無法讀取訊息。", thread: "訊息串", accept: "答應", later: "改天", story: "故事",
    playStory: "開啟故事", seen: "已看完・可重播", reportReady: "有一份新回報。",
    reportFull: "查看完整回報", collect: "收下回報", collected: "已收下回報", readOnly: "目前只能讀取訊息。",
    gesture: "（你對{1}做了「{0}」）",
  },
});
const label = (key, ...values) => t(`sceneDialogue.${key}`, ...values);

function Picture({ file, remove, disabled }) {
  const img = useRef(null);
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file);
    img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return html`<span class="tr-picture"><img ref=${img} alt=${file.name} />
    <button class="btn btn-sm" type="button" disabled=${disabled} onClick=${remove}
      aria-label=${t("chat.removeFile") + " " + file.name}>×</button></span>`;
}

// Each conversation owns its local files. Invalidate a pending upload before it can send after a switch.
export function useSceneImages(agent, scope, disabled, working, supported = true) {
  const [files, setFiles] = useState([]), [error, setError] = useState(""), [pending, setPending] = useState(false);
  const current = useRef(null);
  useLayoutEffect(() => {
    current.current = { sending: false };
    setFiles([]); setError(""); setPending(false);
    return () => { current.current = null; };
  }, [agent, scope]);
  const refusal = !supported ? t("chat.runtimeNoAttachments") : disabled || working ? label("imageWait") : "";
  const guard = useRef("");
  guard.current = refusal;
  const add = event => {
    const list = event.clipboardData || event.dataTransfer;
    if (!list?.files?.length) return;
    event.preventDefault();
    if (refusal || current.current.sending) { setError(refusal || label("imageWait")); return; }
    const images = [...list.files].filter(file => /^image\/(png|jpeg|gif|webp)$/i.test(file.type));
    const render = globalThis.AgendChatRender;
    const { kept, rejected } = render.checkFiles(files, images);
    const why = rejected.length && render.fileRejection(rejected[0].reason);
    setError(why ? t(why.key, ...why.values) : images.length !== list.files.length ? label("imageType") : "");
    setFiles(kept);
  };
  const send = async submit => {
    const ticket = current.current;
    if (!ticket || ticket.sending) return false;
    if (!files.length) return submit([]);
    if (refusal) { setError(refusal); return false; }
    ticket.sending = true;
    setPending(true); setError("");
    try {
      const ids = [];
      for (const file of files) {
        if (ticket !== current.current || guard.current) throw new Error();
        const r = await fetch("/ui/upload?instance=" + encodeURIComponent(agent), {
          method: "POST", credentials: "same-origin", body: file,
          headers: { "Content-Type": file.type, "X-Agend-Filename": encodeURIComponent(file.name || "image") },
        });
        const entry = await r.json();
        if (!r.ok || entry.kind !== "photo" || !entry.id) throw new Error();
        ids.push(entry.id);
      }
      if (ticket !== current.current || guard.current || !await submit(ids)) throw new Error();
      if (ticket === current.current) setFiles([]);
      return true;
    } catch {
      if (ticket === current.current) setError(guard.current || label("imageFailed"));
      return false;
    } finally {
      ticket.sending = false;
      if (ticket === current.current) setPending(false);
    }
  };
  const tray = files.length || error ? html`<div class="tr-pictures">
    ${files.map((file, i) => html`<${Picture} file=${file} disabled=${pending} remove=${() => {
      setFiles(items => items.filter((_, n) => n !== i)); setError("");
    }} />`)}
    ${error && html`<small role="alert">${error}</small>`}
  </div>` : null;
  return { add, send, tray, pending, attached: files.length > 0, over: e => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); } };
}

function DockComposer({ disabled, input, onSend, images }) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const send = async event => {
    event.preventDefault();
    const text = draft.trim();
    if (!event.isTrusted || (!text && !images?.attached) || disabled || sending.current) return;
    sending.current = true;
    setPending(true);
    try { if (await (images ? images.send(ids => onSend(text, ids)) : onSend(text))) setDraft(""); }
    finally { sending.current = false; setPending(false); }
  };
  const key = event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) void send(event);
  };
  return html`<form class="tr-compose tr-dock-compose" onSubmit=${send}>
    <textarea class="tr-input" ref=${input} rows="1" value=${draft} onPaste=${images?.add} disabled=${disabled || pending}
      aria-label=${label("placeholder")} placeholder=${label("placeholder")} onInput=${event => setDraft(event.currentTarget.value)} onKeyDown=${key}></textarea>
    <button class="btn btn-sm btn-primary" type="submit" disabled=${disabled || pending || (!draft.trim() && !images?.attached)}>${label("send")}</button>
  </form>`;
}

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const segment = value => graphemes ? Array.from(graphemes.segment(value), item => item.segment) : Array.from(value);

export function pageEnd(chars, start, fits) {
  // Find the longest fitting prefix first, then keep the last complete phrase in it.
  // Exponential probing bounds the work for a long reply in a small box.
  let low = start, high = start + 1;
  const fitsTo = end => fits(chars.slice(start, end).join(""));
  while (high < chars.length && fitsTo(high)) {
    low = high;
    high = start + (high - start) * 2;
  }
  high = Math.min(high, chars.length);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fitsTo(middle)) low = middle;
    else high = middle - 1;
  }
  if (low === chars.length) return low;
  for (let i = low - 1; i >= start; i--) {
    if (!/[。！？!?…，、,；;：:.]/u.test(chars[i])) continue;
    if (/[.,]/.test(chars[i]) && /[0-9]/.test(chars[i - 1]) && /[0-9]/.test(chars[i + 1])) continue;
    let end = i + 1;
    while (end <= low && /[。！？!?….」』”’）)]/u.test(chars[end] || "")) end++;
    if (end > low) { while (i > start && /[。！？!?….]/u.test(chars[i - 1])) i--; }
    if (end <= low) return end;
  }
  // An oversized phrase may end just beyond the hard break. Keep its last
  // grapheme with the terminator and any closing quotes on the following page.
  const tail = /[。！？!?…，、,；;：:.」』”’）)]/u;
  if (tail.test(chars[low])) {
    let cut = low;
    while (cut > start && tail.test(chars[cut - 1])) cut--;
    if (cut > start + 1 && fits(chars.slice(cut - 1, low + 1).join(""))) return cut - 1;
  }
  return Math.max(start + 1, low);
}

// The sentence web-api.ts writes for the agent when the person makes a gesture in a scene. The person never reads it:
// the dialogue, the phone and the history show the same narration in the page's language instead.
const AGENT_GESTURE = /^\(In the Test Room, the person did "([^"\n]{1,80})" to you\.\)$/;
/** The gesture a person's message tells the agent about (its label), or null for anything else. */
export const gestureOf = message => message?.role === "user" && typeof message.text === "string" ? AGENT_GESTURE.exec(message.text)?.[1] ?? null : null;

/**
 * An agent's message as the chat draws it: the chat's own Markdown renderer (escaped first, no raw HTML), written by
 * chat-thread.js drawMarkdown, so this file writes no markup itself (web-csp-1268).
 */
function AgentText({ text }) {
  const box = useRef(null);
  useLayoutEffect(() => { if (box.current) drawMarkdown(box.current, text); }, [text]);
  return html`<div class="tr-md" ref=${box}></div>`;
}

/** A message's line. `rich`: an agent's own message (from the thread), drawn as Markdown; anything else stays plain text. */
function messageLine(message, rich = false) {
  if (rich && message.role === "agent") return html`<${AgentText} text=${message.text} />`;
  return html`<span>${message.text}${message.hasImage ? html` <small>${label("image")}</small>` : null}${message.pending ? html` <small>(${label("pending")})</small>` :
    message.failed ? html` <small>(${label(message.reason === "character_busy" ? "busy" : "failed")})</small>` : null}</span>`;
}

function FaceDialogue({ talk, dialogue, family, messages, input, onSend, onClose, working, supported }) {
  const [replies, setReplies] = useState([]), [offset, setOffset] = useState(0);
  const [end, setEnd] = useState(0), [shown, setShown] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const panel = useRef(null), probe = useRef(null), history = useRef(null), opener = useRef(null);
  const read = useRef(null);
  const reply = replies[0];
  const declared = dialogue.dock.style;
  // Once the composer is available, a late font must not move the last words
  // onto a new page and interrupt a draft or upload. Use it on the next reply.
  const defer = reply && read.current?.reply === reply && read.current.file === declared?.fontFile && !read.current.family;
  const activeFamily = defer ? null : family;
  const style = useMemo(() => {
    if (!activeFamily) return declared;
    return { ...declared, font: declared.font ? activeFamily + ", " + declared.font : activeFamily };
  }, [declared, activeFamily]);
  // Apply only protocol-checked values, before measuring text on open or re-anchor.
  useLayoutEffect(() => {
    const box = panel.current.parentNode;
    const values = { ...style, disabledBackground: style?.disabled?.background, disabledColor: style?.disabled?.color };
    for (const key of ["color", "font", "background", "edge", "primary", "radius", "maxSize", "inputInset",
      "hover", "marker", "historyBackground", "edgeWidth", "disabledBackground", "disabledColor"]) {
      const value = values[key];
      const prop = "--tr-face-" + key;
      if (value === undefined) box.style.removeProperty(prop);
      else box.style.setProperty(prop, key === "inputInset" ? value * 100 + "%" :
        typeof value === "number" ? value + "px" : value);
    }
  }, [style]);
  const chars = useMemo(() => reply ? segment(reply.text.replace(/\s+/gu, " ").trim()) : [], [reply]);
  useEffect(() => {
    let last = talk.recent(dialogue.agent);
    return talk.subscribe(agent => {
      const next = agent === dialogue.agent && talk.recent(agent);
      if (!next || next === last) return;
      // talkCharacter: a reply in another of the agent's characters' conversations is not this one's.
      if (dialogue.byCharacter && (next.character || "") !== (dialogue.character || "")) return;
      last = next;
      if (!next.text.trim()) return;
      if (read.current) {
        setEnd(0); setShown(0); setOffset(0);
        setReplies([next]);
      } else setReplies(items => [...items, next]);
    });
  }, [talk, dialogue.agent]);
  useLayoutEffect(() => {
    const ruler = probe.current, area = panel.current;
    if (!ruler || !area || !chars.length) return;
    const measure = () => {
      const height = area.getBoundingClientRect().height;
      if (!height) return;
      const size = parseFloat(getComputedStyle(ruler).fontSize);
      const lines = Math.max(1, Math.floor(height / (size * 1.2)));
      const lineHeight = Math.min(size * (style?.leading ?? 2), height / lines);
      area.style.setProperty("--tr-leading", Math.floor(lineHeight * 64) / 64 + "px");
      setEnd(pageEnd(chars, offset, text => {
        ruler.textContent = text.trim();
        return ruler.getBoundingClientRect().height <= height + 0.01;
      }));
    };
    measure();
    document.fonts?.addEventListener("loadingdone", measure);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(area);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
      window.removeEventListener("resize", measure);
    };
  }, [chars, offset, style]);

  const complete = end > offset && shown >= end;
  const ready = !reply || (complete && end === chars.length && replies.length === 1);
  const images = useSceneImages(dialogue.agent, dialogue.token, !ready || historyOpen, working, supported);
  useLayoutEffect(() => {
    const box = panel.current.parentNode;
    box.addEventListener("dragover", images.over);
    box.addEventListener("drop", images.add);
    return () => {
      box.removeEventListener("dragover", images.over);
      box.removeEventListener("drop", images.add);
    };
  }, [images]);
  read.current = reply && ready ? { reply, file: declared?.fontFile, family: activeFamily } : null;
  useEffect(() => {
    if (historyOpen || end <= offset || complete) return;
    if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setShown(end); return; }
    const started = performance.now(), from = Math.max(shown, offset);
    const timer = setInterval(() => {
      const next = Math.min(end, from + Math.floor((performance.now() - started) / 26));
      setShown(current => Math.max(current, next));
      if (next === end) clearInterval(timer);
    }, 26);
    return () => clearInterval(timer);
  }, [reply, offset, end, complete, historyOpen]);

  useLayoutEffect(() => {
    if (!historyOpen || !history.current) return;
    const dialog = history.current;
    dialog.showModal();
    const log = dialog.querySelector("ol");
    log.scrollTop = log.scrollHeight;
  }, [historyOpen]);

  const advance = () => {
    if (ready) { input.current?.focus(); return; }
    if (end <= offset) return;
    if (!complete) { setShown(end); return; }
    if (end < chars.length) {
      let start = end;
      while (chars[start] === " ") start++;
      setEnd(0); setShown(start); setOffset(start);
    } else {
      setEnd(0); setShown(0); setOffset(0); setReplies(items => items.slice(1));
    }
  };
  return html`
    <div class="tr-face-tools">
      <button ref=${opener} class="btn btn-sm" type="button" onClick=${() => setHistoryOpen(true)}>${label("history")}</button>
      <button class="btn btn-sm" type="button" aria-label=${label("close")} onClick=${onClose}>×</button>
    </div>
    <div class="tr-face-page" ref=${panel}>
      <span class="tr-face-line tr-face-measure" ref=${probe} aria-hidden="true"></span>
      <button class="tr-face-advance" type="button" onClick=${advance}
        aria-label=${label(ready ? "placeholder" : complete ? "next" : "reveal")}>
        <span class="tr-face-line" aria-hidden="true">${chars.slice(offset, Math.min(end, shown)).join("").trimStart()}</span>
        ${!ready && complete ? html`<span class="tr-face-next" aria-hidden="true">▼</span>` : null}
      </button>
      <span class="sr-only" aria-live="polite">${chars.slice(offset, end).join("").trim()}</span>
    </div>
    ${images.tray}
    <${DockComposer} images=${images} disabled=${!ready} input=${input} onSend=${onSend} />
    ${historyOpen ? html`<dialog class="tr-dock-history" ref=${history} aria-label=${label("history")} onClose=${() => {
      setHistoryOpen(false); opener.current?.focus();
    }}>
      <header><strong>${label("history")}</strong><button type="button" class="btn btn-sm" autofocus
        aria-label=${label("closeHistory")} onClick=${() => history.current?.close()}>×</button></header>
      <ol>${messages.length ? messages.map(message => gestureOf(message)
        ? html`<li key=${message.key} class="tr-dock-note">${label("gesture", gestureOf(message), dialogue.name)}</li>`
        : html`<li key=${message.key}>
        <strong>${message.role === "user" ? label("me") : dialogue.name}</strong> ${messageLine(message, true)}
      </li>`) : html`<li>${label("empty")}</li>`}</ol>
    </dialog>` : null}
  `;
}

function Avatar({ name, bitmap }) {
  const box = useRef(null);
  useLayoutEffect(() => {
    if (bitmap && box.current) box.current.getContext("2d")?.drawImage(bitmap, 0, 0, 56, 56);
  }, [bitmap]);
  return bitmap ? html`<canvas class="tr-phone-avatar" aria-hidden="true" ref=${box} width="56" height="56"></canvas>` :
    html`<span class="tr-phone-avatar" aria-hidden="true">${Array.from(name)[0]}</span>`;
}

function PhoneDialogue({ dialogue, thread, input, onClose, onSend, onAction, readPicture, canAct, sceneCloses }) {
  const { dock, name } = dialogue;
  const speaker = dock.speaker || name;
  const [bitmap, setBitmap] = useState(null);
  const list = useRef(null), knownHistory = useRef(null);
  const crop = dock.avatar, imageKey = crop ? JSON.stringify(crop) : "";
  useEffect(() => {
    let cancelled = false, decoded;
    setBitmap(null);
    if (!crop || typeof createImageBitmap !== "function") return;
    void (async () => {
      const blob = await readPicture(crop.name);
      if (!blob || cancelled) return;
      decoded = await createImageBitmap(blob, crop.x, crop.y, crop.width, crop.height, { resizeWidth: 56, resizeHeight: 56 });
      if (cancelled) decoded.close();
      else setBitmap(decoded);
    })().catch(() => {});
    return () => { cancelled = true; decoded?.close(); };
  }, [imageKey]);
  const report = dock.report, card = dock.card;
  const reply = card?.reply ? label(card.reply) : card?.replyText;
  const ref = report?.ref;
  const match = ref && thread.msgs.find(entry => entry.role === "agent" && (entry.messageId === ref || entry.key === ref));
  const original = match ? match.text.trim() : "";
  const opening = original.match(/^[^。！？!?]+[。！？!?]?/u)?.[0] ?? original;
  const excerpt = segment(opening.replace(/\s+/gu, " "));
  const summary = original ? excerpt.slice(0, 82).join("") + (excerpt.length > 82 ? "…" : "") : label("reportReady");
  const history = match ? thread.msgs.filter(entry => entry !== match) : thread.msgs;
  if (thread.loaded && !knownHistory.current) knownHistory.current = new Set(history.map(entry => entry.key));
  const firstNew = knownHistory.current ? history.findIndex(entry => !knownHistory.current.has(entry.key)) : -1;
  const split = firstNew < 0 ? history.length : firstNew;

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [history.length, history.at(-1)?.key, card?.key, reply, card?.accept, card?.bond, card?.notice, report?.key, report?.pending, thread.loaded]);

  // `rich`: a message of the thread (the agent's own words, drawn as Markdown); the scene's offer lines and the report's
  // summary are plain text.
  const bubble = (message, i, group, rich = false) => {
    const gesture = rich ? gestureOf(message) : null;
    if (gesture) return html`<li key=${message.key} class="tr-phone-note">${label("gesture", gesture, speaker)}</li>`;
    const mine = message.role === "user";
    return html`<li key=${message.key} class=${mine ? "tr-phone-bubble me" : "tr-phone-bubble"}>
      ${!mine && group[i - 1]?.role !== message.role ? html`<div class="tr-phone-speaker"><${Avatar} name=${speaker} bitmap=${bitmap} /><strong>${speaker}</strong></div>` : null}
      <div class="tr-phone-text">${messageLine(message, rich)}</div>
      ${message.fullText ? html`<details><summary>${label("reportFull")}</summary>${messageLine({ role: "agent", text: message.fullText }, true)}</details>` : null}
    </li>`;
  };
  const action = (name, key) => event => onAction(name, key, event.isTrusted);
  const offer = card?.lines.map((text, i) => ({ key: `${card.key}:${i}`, role: "agent", text }));
  return html`
    ${!sceneCloses ? html`<header class="tr-phone-head"><strong>${speaker}</strong>
      <button type="button" class="btn btn-sm" aria-label=${label("close")} onClick=${onClose}>×</button>
    </header>` : null}
    <ol ref=${list} class="tr-phone-thread" aria-label=${label("thread")} tabindex="0">
      ${thread.loading && !history.length ? html`<li>${label("loading")}</li>` : null}
      ${thread.error ? html`<li>${label("loadFailed")}</li>` : null}
      ${history.slice(0, split).map((message, i, group) => bubble(message, i, group, true))}
      ${card ? html`
        ${offer.map(bubble)}
        ${card.appointment ? html`<li class="tr-phone-note">${card.appointment}</li>` : null}
        ${card.accept && canAct ? html`<li class="tr-phone-buttons">
          <button type="button" class="btn btn-sm" onClick=${action("accept", card.key)}>${label("accept")}</button>
          ${card.canDefer ? html`<button type="button" class="btn btn-sm" onClick=${action("later", card.key)}>${label("later")}</button>` : null}
        </li>` : null}
        ${reply ? bubble({ role: "user", text: reply, key: `reply:${card.key}` }, 0, []) : null}
        ${card.bond ? html`<li class="tr-phone-note tr-phone-story"><span>${label("story")}</span><strong>${card.bond}</strong>
          <button type="button" class="btn btn-sm" disabled=${card.finished || !canAct} onClick=${action("story", card.key)}>
            ${label(card.finished ? "seen" : "playStory")}</button>
        </li>` : null}
        ${card.notice ? html`<li class="tr-phone-note" role="status">${card.notice}</li>` : null}
      ` : null}
      ${history.slice(split).map((message, i, group) => bubble(message, i, group, true))}
      ${report ? html`
        ${bubble({ role: "agent", text: summary, key: report.key, fullText: original !== summary ? original : "" }, 0, [])}
        <li class="tr-phone-note">${report.pending
          ? canAct ? html`<button type="button" class="btn btn-sm" onClick=${action("collect-report", report.key)}>${label("collect")}</button>` : null
          : label("collected")}</li>
      ` : null}
      ${!dock.canWrite ? html`<li class="tr-phone-note">${label("readOnly")}</li>` : null}
    </ol>
    <${DockComposer} disabled=${!dock.canWrite} input=${input} onSend=${onSend} />
  `;
}

/**
 * talkCharacter: the part of an agent's thread that is this dialogue's character's conversation (messages recorded with
 * that character; with none, those recorded with no character). Without the switch, the whole thread, as before.
 */
export function characterThread(thread, dialogue) {
  if (!dialogue?.byCharacter) return thread;
  const want = dialogue.character || "";
  return { ...thread, msgs: thread.msgs.filter(m => (m.character || "") === want) };
}

let fontSerial = 0;

// Only the host chooses a family identifier. The scene supplies neither CSS nor a font URL.
function useSceneFont(token, file, readFont) {
  const [loaded, setLoaded] = useState(null);
  useLayoutEffect(() => {
    setLoaded(null);
    if (!file || !readFont || !document.fonts || typeof FontFace !== "function") return;
    const controller = new AbortController();
    const { signal } = controller;
    let registered;
    async function load() {
      const bytes = await readFont(file, signal);
      if (!bytes || signal.aborted) return;
      const family = "AgendSceneFont" + ++fontSerial;
      const face = await new FontFace(family, bytes).load();
      if (signal.aborted) return;
      document.fonts.add(face);
      registered = face;
      setLoaded({ token, file, family });
    }
    void load().catch(() => {}); // Keep the generic fallback on rejection, cancellation or missing assets.
    return () => {
      controller.abort();
      if (registered) document.fonts.delete(registered);
    };
  }, [token, file]);
  return loaded && loaded.token === token && loaded.file === file ? loaded.family : null;
}

export function SceneDockedDialogue({ dialogue, talk, exec, supported, readFont, readPicture, canAct, sceneCloses, onSend, onClose, onAction }) {
  const box = useRef(null), input = useRef(null), [, render] = useState(0);
  const { agent, dock } = dialogue;
  const family = useSceneFont(dialogue.token, dock.style?.fontFile, readFont);
  const styleKeys = Object.keys(dock.style ?? {});
  if (family && !dock.style.font) styleKeys.push("font");
  useEffect(() => {
    const off = talk.subscribe(id => { if (id === agent) render(i => i + 1); });
    void talk.open(agent);
    return off;
  }, [talk, agent]);
  useLayoutEffect(() => {
    if (!box.current) return;
    // Width remaining from the declared left edge, relative to the stage rather than the dock.
    if (dock.mode === "face") box.current.style.setProperty("--tr-face-space", (1 - dock.left) * 100 + "cqw");
    for (const field of ["left", "top", "width", "height"]) box.current.style.setProperty(`--tr-dock-${field}`, `${dock[field] * 100}%`);
  }, [dock.mode, dock.left, dock.top, dock.width, dock.height]);
  const phone = dock.mode === "phone", thread = characterThread(talk.thread(agent), dialogue);
  const onKey = event => {
    if (event.key === "Escape" && !event.target.closest("dialog")) { event.preventDefault(); onClose(); }
  };
  return html`<section class=${`tr-docked-dialogue tr-dock-${dock.mode}`} data-face-style=${dock.style ? styleKeys.join(" ") : null}
    data-face-disabled=${dock.style?.disabled ? Object.keys(dock.style.disabled).join(" ") : null} ref=${box} role="dialog"
    aria-label=${label(phone ? "phone" : "face", dialogue.name)} onKeyDown=${onKey}>
    ${phone
      ? html`<${PhoneDialogue} dialogue=${dialogue} thread=${thread} input=${input} onClose=${onClose}
          onSend=${onSend} onAction=${onAction} readPicture=${readPicture} canAct=${canAct} sceneCloses=${sceneCloses} />`
      : html`<${FaceDialogue} working=${exec?.[agent] === "working"} supported=${supported} talk=${talk} dialogue=${dialogue} family=${family} messages=${thread.msgs} input=${input}
          onClose=${onClose} onSend=${onSend} />`}
  </section>`;
}
