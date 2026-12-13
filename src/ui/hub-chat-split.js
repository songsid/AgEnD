// M-4400: the workspace owns placement and focus only. HubChats owns the route and the signed-in room list.
// Keep both room pages mounted in key order, including when the visual order changes.
import { html, useEffect, useLayoutEffect, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { isMacLike } from "/assets/app-shell.js";
import { Dialog } from "/assets/ui-dialog.js";
import { openBeside, twoPaneFits } from "/assets/chat-workspace-model.js";
import { rowView } from "./hub-room-list.js";

register("hubSplit", {
  en: { split: "Split chat", choose: "Choose another room or chat", right: "Side by side", stack: "Top and bottom",
    swap: "Swap positions", other: "Focus the other pane", close: "Close this pane", current: "Focused pane" },
  "zh-TW": { split: "分割對話", choose: "選擇另一個房間或對話", right: "左右排列", stack: "上下排列",
    swap: "交換位置", other: "切換到另一窗格", close: "收起此格", current: "目前窗格" },
});
const word = key => t("hubSplit." + key);
const eligible = r => !r.legacy && !r.hiddenFromList && !r.archived && /^[A-Za-z0-9-]{1,64}$/.test(r.id);
const other = id => id === "a" ? "b" : "a";

export function HubChatSplit({ primary, rooms, enabled, go, renderRoom }) {
  const root = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0, viewport: 0 });
  const [workspace, setWorkspace] = useState(null);
  const [picker, setPicker] = useState(null);
  useLayoutEffect(() => {
    const el = root.current;
    const measure = () => setSize({ width: el.clientWidth || window.innerWidth, height: el.clientHeight || window.innerHeight, viewport: window.innerWidth });
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  const fits = layout => enabled && twoPaneFits(size.viewport, size.width, size.height, layout);
  const choices = fits("right") && eligible(primary) ? rooms.filter(r => r.id !== primary.id && eligible(r)) : [];
  const second = workspace?.a.route.instance === primary.id && choices.find(r => r.id === workspace.b.route.instance);
  const w = second ? workspace : null;
  // The departing pane reads this at unmount. Only a passive collapse retains
  // its file draft, not a close, navigation or loss of room access.
  const collapse = useRef(null);
  collapse.current = enabled && workspace?.a.route.instance === primary.id && !fits("right")
    && rooms.some(r => r.id === workspace.b.route.instance && eligible(r)) ? workspace.b.route.instance : null;
  const choosing = picker && picker.room === primary.id && choices.length > 0;
  // A navigation, loss of access or phone width ends this split. A short desktop can still show two columns.
  useLayoutEffect(() => {
    if (workspace && !w) setWorkspace(null);
    if (picker && !choosing) setPicker(null);
  }, [workspace, w, picker, choosing]);
  const layout = w && fits(w.layout) ? w.layout : "right";
  const pickLayout = picker && fits(picker.layout) ? picker.layout : "right";
  const pick = () => setPicker({ room: primary.id, layout: "right" });
  const focus = (id, move = false) => {
    if (!w) return;
    if (id !== w.focus) setWorkspace({ ...w, focus: id });
    if (move) {
      const pane = root.current?.querySelector(`[data-hub-pane="${id}"]`);
      (pane?.querySelector(".hub-room-composer textarea") || pane)?.focus();
    }
  };
  const swap = () => setWorkspace({ ...w, flipped: !w.flipped });
  const close = id => {
    if (id === "a") go(second.id);
    else { setWorkspace(null); root.current?.querySelector(".hub-room-composer textarea")?.focus(); }
  };
  useEffect(() => {
    if (!choices.length) return;
    const key = e => {
      if (e.defaultPrevented || e.isComposing || e.getModifierState?.("AltGraph") || document.querySelector("dialog[open], .menu-list, .pop")
        || (e.key !== "\\" && !(e.shiftKey && e.code === "Backslash"))) return;
      const mac = isMacLike();
      const split = mac ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && !e.metaKey && !e.altKey;
      const cycle = mac ? e.ctrlKey && e.metaKey && !e.altKey : e.ctrlKey && e.altKey && !e.metaKey;
      if (split && !e.shiftKey && !w) { e.preventDefault(); pick(); }
      if (cycle && w) { e.preventDefault(); if (e.shiftKey) swap(); else focus(other(w.focus), true); }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [w, primary.id, choices.length]);
  const item = (key, onSelect) => ({ key, label: word(key), onSelect });
  const menu = id => w ? [
    item("swap", swap), item("other", () => focus(other(id), true)),
    ...["right", "stack"].filter(k => k !== layout && fits(k)).map(k => item(k, () => setWorkspace({ ...w, layout: k }))),
    item("close", () => close(id)),
  ] : choices.length ? [item("split", pick)] : [];
  const pane = (id, room) => html`<section key=${room.id} data-hub-pane=${id} tabindex="-1"
    aria-label=${w?.focus === id ? word("current") + " · " + rowView(room).title : rowView(room).title} class=${"hub-chat-pane" + (w?.focus === id ? " focused" : "")}
    onPointerDownCapture=${() => focus(id)} onFocusIn=${() => focus(id)}>
    ${renderRoom(room, { menu: menu(id), collapse, split: !!w, compact: !!w && layout === "right", secondary: id === "b", focused: !w || w.focus === id, close: () => close(id) })}
  </section>`;
  return html`<div ref=${root} class=${"hub-chat-pair" + (w ? " paired " + layout + (w.flipped ? " flipped" : "") : "")}>
    ${pane("a", primary)}${w ? pane("b", second) : null}
    ${choosing ? html`<${Dialog} title=${word("choose")} onClose=${() => setPicker(null)} cls="hub-split-picker">
      <div class="seg">${["right","stack"].filter(fits).map(k => html`<button type="button" class=${"seg-item" + (pickLayout === k ? " active" : "")}
        aria-pressed=${pickLayout === k} onClick=${() => setPicker({ ...picker, layout: k })}>${word(k)}</button>`)}</div>
      ${choices.map(r => html`<button type="button" class="btn hub-split-choice" data-choice=${r.id} key=${r.id} onClick=${() => {
        setPicker(null);
        setWorkspace(openBeside(null, { panel: "chat", instance: primary.id }, r.id, pickLayout));
      }}>${rowView(r).title}<small>${rowView(r).line2}</small></button>`)}
    </${Dialog}>` : null}
  </div>`;
}
