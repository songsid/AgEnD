// M-4400: the workspace owns placement and focus only. HubChats owns the route and the signed-in room list.
// Keep both room pages mounted in key order, including when the visual order changes.
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { isMacLike } from "/assets/hub-shell.js";
import { Dialog } from "/assets/ui-dialog.js";
import { useStore } from "/assets/app-store.js";
import { floatBox, splitSize } from "/assets/pane-geometry.js";
import { createWorkspaceGestures, geometryText } from "/assets/chat-workspace-gestures.js";
import { dockWorkspace, openBeside, twoPaneFits } from "/assets/chat-workspace-model.js";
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

// Only the divider ratio is a device preference. Room identities, membership
// and the choice of a second conversation stay in this signed-in page.
const ratioKey = layout => "agend_hub_divider_v1:" + layout;
function savedRatio(layout) {
  try {
    const value = Number(localStorage.getItem(ratioKey(layout)));
    if (value > 0 && value < 1) return value;
  } catch { /* storage disabled */ }
  return .5;
}

// Both the sidebar and the page use the same document, but have separate
// component trees. Admit only a drag started on a listed, eligible Hub link.
function useRoomGestures(root, state) {
  const live = useRef(state);
  live.current = state;
  const gestures = useMemo(() => createWorkspaceGestures({
    getRoot: () => root.current, focusSelector: ".hub-chat-head",
    controller: {
      current: () => live.current.w,
      stamp: () => live.current.stamp,
      focus: id => live.current.focus(id),
      geometry: change => live.current.geometry(change),
      canDock: (...args) => live.current.canDock(...args),
      dock: (...args) => live.current.dock(...args),
    },
  }), []);
  useLayoutEffect(() => {
    const start = event => {
      const row = event.target.closest?.(".hub-side-rooms a[data-hub-dock]");
      const name = row?.getAttribute("data-hub-dock");
      if (name && live.current.sources.has(name)) gestures.dragStart(name, event);
    };
    document.addEventListener("dragstart", start);
    return () => { document.removeEventListener("dragstart", start); gestures.close(); };
  }, []);
  useLayoutEffect(() => { gestures.recheck(); });
  return gestures;
}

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
  const focus = (id, move = false, expose = move) => {
    if (!w) return;
    const raise = expose && w.layout === "float" && id !== w.floating;
    if (raise || id !== w.focus) setWorkspace({ ...w, focus: id, ...(raise ? { floating: id } : {}) });
    if (move) {
      const pane = root.current?.querySelector(`[data-hub-pane="${id}"]`);
      (pane?.querySelector(".hub-room-composer textarea") || pane)?.focus();
    }
  };
  const swap = () => layout === "float" ? focus(other(w.floating), true) : setWorkspace({ ...w, flipped: !w.flipped });
  const arrange = (next, mode) => {
    if (!fits(mode)) return;
    setWorkspace({ ...next, layout: mode, ratio: savedRatio(mode) });
  };
  const sources = new Set(choices.map(r => r.id));
  if (w) sources.add(primary.id);
  const effective = w && w.layout !== layout ? { ...w, layout } : w;
  const canDock = (name, target, zone) => sources.has(name)
    && (zone !== "center" || w?.[target].route.instance !== name)
    && (!["top", "bottom"].includes(zone) || fits("stack"));
  const dock = (name, target, zone) => {
    if (!canDock(name, target, zone)) return false;
    if (!w && zone === "center") { go(name); return true; }
    const next = w ? dockWorkspace(effective, target, zone, name)
      : openBeside(null, { panel: "chat", instance: primary.id }, name, ["top", "bottom"].includes(zone) ? "stack" : "right");
    if (!next || next === effective || !fits(next.layout)) return false;
    if (!w) next.flipped = ["top", "left"].includes(zone);
    if (next.a.route.instance !== primary.id) go(next.a.route.instance);
    if (zone === "center") setWorkspace(next);
    else arrange(next, next.layout);
    return true;
  };
  // Leave part of the other conversation visible, even after the viewport
  // shrinks. Use the same bounded box to start the next keyboard operation.
  const fitBox = rect => {
    const box = floatBox(size.width, size.height, rect);
    return { ...box, width: Math.min(box.width, Math.max(0, size.width - 160)) };
  };
  const geometry = change => {
    if (!w) return;
    if (change.ratio !== undefined) {
      try { localStorage.setItem(ratioKey(layout), String(change.ratio)); } catch { /* memory only */ }
    }
    setWorkspace({ ...w, layout, ...change });
  };
  const stamp = [primary.id, second?.id, layout, w?.flipped, w?.floating, enabled].join("/");
  const gestures = useRoomGestures(root, { w: layout === "float" ? { ...w, rect: fitBox(w.rect) } : effective,
    focus, stamp, sources, canDock, dock, geometry });
  const movement = useStore(gestures.store);
  const chosen = { ...w, ...movement.transient };
  const split = splitSize(size.width, size.height, layout, chosen.ratio);
  const box = fitBox(chosen.rect);
  useLayoutEffect(() => {
    const el = root.current;
    el.style.setProperty("--ws-first", split.first + "px");
    for (const [key, value] of Object.entries(box)) el.style.setProperty("--ws-float-" + key, value + "px");
  }, [split.first, box.x, box.y, box.width, box.height]);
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
  // M-5895 (style guide rules 1, 12, 13): match Fleet chat-workspace.js icons so Split chat and split controls share the menu's icon column.
  const SPLIT_ICONS = { split: "sidebar", swap: "restart", other: "sidebar", right: "sidebar", stack: "down", float: "external", move: "fullscreen", resize: "fitwidth", center: "sidebar", close: "close" };
  const item = (key, onSelect) => ({ key, label: word(key), icon: SPLIT_ICONS[key], onSelect });
  const control = (key, onSelect) => ({ key, label: geometryText(key), icon: SPLIT_ICONS[key], onSelect });
  const floating = id => layout === "float" && w.floating === id;
  const menu = id => w ? [
    item("swap", swap), item("other", () => focus(other(id), true)),
    ...["right", "stack"].filter(k => k !== layout && fits(k)).map(k => item(k, () => arrange(w, k))),
    ...(floating(id) ? ["move", "resize"].map(k => control(k, () => gestures.keyboard(k, id)))
      : fits("float") ? [control("float", () => arrange({ ...w, floating: id }, "float"))] : []),
    ...(choices.length > 1 ? [control("center", () => setPicker({ room: primary.id, target: id }))] : []),
    item("close", () => close(id)),
  ] : choices.length ? [item("split", pick)] : [];
  const interactive = e => e.target.closest?.("button, a, input, textarea, select, [role=button], [role=menu]");
  const header = (id, room) => !w ? {} : {
    tabIndex: -1, draggable: !floating(id),
    onDragStart: e => { if (interactive(e) || !gestures.dragStart(room.id, e, id)) e.preventDefault(); },
    onDragEnd: gestures.dragEnd,
    onPointerDown: e => { if (floating(id) && !interactive(e)) gestures.floatDown("move", id, e); },
  };
  const pane = (id, room) => html`<section key=${room.id} id=${"hub-pane-" + id} data-pane=${id} data-hub-pane=${id} tabindex="-1"
    aria-label=${w?.focus === id ? word("current") + " · " + rowView(room).title : rowView(room).title}
    class=${"hub-chat-pane" + (w?.focus === id ? " focused" : "") + (floating(id) ? " ws-floating" : "")}
    onPointerDownCapture=${() => focus(id)} onFocusIn=${e => focus(id, false, e.target.matches?.("textarea, input, [contenteditable]"))}>
    ${renderRoom(room, { menu: menu(id), behindFloat: layout === "float" && !floating(id), header: header(id, room), collapse, split: !!w, compact: !!w && (layout === "right" || floating(id)), secondary: id === "b", focused: !w || w.focus === id, close: () => close(id) })}
    ${floating(id) ? html`<button type="button" class="ws-float-resize" aria-label=${geometryText("resize")} title=${geometryText("resize")}
      onPointerDown=${e => gestures.floatDown("resize", id, e)} onClick=${e => { if (!e.detail) gestures.keyboard("resize", id); }}></button>` : null}
  </section>`;
  const flipped = layout !== "float" && w?.flipped;
  return html`<div ref=${root} class=${"hub-chat-pair" + (w ? " paired ws-geometry ws-" + layout + " " + layout + (flipped ? " flipped" : "") : "")}>
    ${pane("a", primary)}
    ${w && layout !== "float" ? html`<div key="sash" class="ws-sash-slot"><div class="ws-sash" role="separator" tabindex="0"
      aria-controls="hub-pane-a hub-pane-b" aria-label=${geometryText("sash")} title=${geometryText("reset")}
      aria-orientation=${layout === "stack" ? "horizontal" : "vertical"} aria-valuemin=${Math.round(split.min)} aria-valuemax=${Math.round(split.max)}
      aria-valuenow=${Math.round(split.first)} onKeyDown=${gestures.sashKey} onPointerDown=${gestures.sashDown} ondblclick=${() => geometry({ ratio: .5 })}></div></div>` : null}
    ${w ? pane("b", second) : null}
    <span class="sr-only" role="status" aria-live="polite">${movement.announcement}</span>
    ${movement.keyboard ? html`<p class="ws-geometry-hint" role="status">${geometryText("help")}</p>` : null}
    ${choosing ? html`<${Dialog} title=${word("choose")} onClose=${() => setPicker(null)} cls="hub-split-picker">
      ${picker.target ? null : html`<div class="seg">${["right","stack"].filter(fits).map(k => html`<button type="button" class=${"seg-item" + (pickLayout === k ? " active" : "")}
        aria-pressed=${pickLayout === k} onClick=${() => setPicker({ ...picker, layout: k })}>${word(k)}</button>`)}</div>`}
      ${choices.filter(r => r.id !== second?.id).map(r => html`<button type="button" class="btn hub-split-choice" data-choice=${r.id} key=${r.id} onClick=${() => {
        setPicker(null);
        if (picker.target) dock(r.id, picker.target, "center");
        else arrange(openBeside(null, { panel: "chat", instance: primary.id }, r.id, pickLayout), pickLayout);
      }}>${rowView(r).title}<small>${rowView(r).line2}</small></button>`)}
    </${Dialog}>` : null}
  </div>`;
}
