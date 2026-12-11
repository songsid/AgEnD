// The room's people: the official AgEnD office's built-in pixel figure, ported unchanged in look.
// Source: AgEnD src/ui/fleet-office-skin.js drawCharacter, src/ui/fleet-office-model.js nameHash/frameAt (MIT License,
// Copyright (c) 2026 AgEnD contributors). Only the idle, working, paused, needs and walk poses are kept; a figure stands
// (legs drawn) because the room has no desk cells in front of it.

const SKIN_TONES = ["#f2c9a0", "#e5b48a", "#c98e62", "#9a6440"];
const HAIR = ["#3b2a20", "#6b4423", "#c48a3a", "#1f1f24", "#7a4f8f", "#b9b9c2", "#a8452f"];
const FRAMES = { working: 4, idle: 4, paused: 3, needs: 2, walk: 2 };
const FPS = 4;
const P = 3;
const CX = 44, TOP = 14;

export const figureBox = { width: 88, height: 66 };

export const nameHash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const frameAt = (ms, frames, fps) => (frames > 1 && ms > 0 ? Math.floor((ms / 1000) * fps) % frames : 0);
const px = (ctx, x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
const art = (ctx, d, c, r, w, h, color, dy = 0) => px(ctx, d.x + CX - 5 * P + c * P, d.y + TOP + dy + r * P, w * P, h * P, color);

/** Draws one figure whose box's top-left is (d.x, d.y); look: { seed, coat, pose, dim }. */
export function drawFigure(ctx, d, look, ms) {
  const h = nameHash(look.seed), skin = SKIN_TONES[h % SKIN_TONES.length], hair = HAIR[(h >>> 3) % HAIR.length];
  const coat = look.coat, shirt = "#f4f1ea", eye = "#1d1d22";
  const pose = FRAMES[look.pose] ? look.pose : "idle";
  const f = frameAt(ms, FRAMES[pose], FPS);
  ctx.save();
  if (look.dim) ctx.globalAlpha = 0.35;
  const head = (dy, closed) => {
    art(ctx, d, 2, 0, 6, 2, hair, dy); art(ctx, d, 2, 2, 6, 4, skin, dy); art(ctx, d, 2, 2, 1, 2, hair, dy); art(ctx, d, 7, 2, 1, 2, hair, dy);
    if (closed) { art(ctx, d, 3, 4, 1, 0.34, eye, dy); art(ctx, d, 6, 4, 1, 0.34, eye, dy); }
    else { art(ctx, d, 3, 3, 1, 1, eye, dy); art(ctx, d, 6, 3, 1, 1, eye, dy); }
    art(ctx, d, 2.6, 4.6, 0.7, 0.5, "rgba(255, 120, 120, 0.45)", dy); art(ctx, d, 6.7, 4.6, 0.7, 0.5, "rgba(255, 120, 120, 0.45)", dy);
  };
  const body = (dy) => { art(ctx, d, 1, 6, 8, 5, coat, dy); art(ctx, d, 4, 6, 2, 2, shirt, dy); };
  if (pose === "working") {
    head(0, false); body(0);
    art(ctx, d, 0, 8, 1, 3, coat); art(ctx, d, 9, 8, 1, 3, coat);
    art(ctx, d, 1, f % 2 ? 10.4 : 11, 2, 0.8, skin); art(ctx, d, 7, f % 2 ? 11 : 10.4, 2, 0.8, skin);
  } else if (pose === "idle") {
    head(0, false); body(0);
    const up = f >= 2;
    art(ctx, d, 0, 8, 1, 3, coat);
    if (up) { art(ctx, d, 7, 6, 2, 2, coat); art(ctx, d, 6, 4.7, 2, 1.6, "#ffffff"); art(ctx, d, 6, 4.7, 2, 0.4, "#8a5a30"); }
    else {
      art(ctx, d, 9, 8, 1, 2, coat); art(ctx, d, 8.6, 9.6, 2, 1.8, "#ffffff"); art(ctx, d, 8.6, 9.6, 2, 0.4, "#8a5a30");
      art(ctx, d, 9 + (f % 2) * 0.7, 7.6 - f * 0.5, 0.5, 0.8, "rgba(220, 220, 230, 0.7)");
    }
  } else if (pose === "paused") {
    body(3); art(ctx, d, 1, 9.2, 8, 1.5, coat); head(4, true);
    ctx.fillStyle = "#cfcfcf";
    ctx.font = "700 11px system-ui, sans-serif";
    const zs = ms > 0 ? f + 1 : 3;
    for (let i = 0; i < zs; i++) ctx.fillText(i ? "z" : "Z", d.x + CX + 12 + i * 7, d.y + TOP + 6 - i * 6);
  } else if (pose === "needs") {
    head(0, false); body(0);
    art(ctx, d, 0, 8, 1, 3, coat); art(ctx, d, 9, 2 + f, 1, 6 - f, coat); art(ctx, d, 9 - f * 0.4, 1 + f, 1.4, 1.2, skin);
    const on = ms <= 0 || f === 0;
    if (on) { ctx.fillStyle = "#e3b341"; ctx.globalAlpha *= 0.25; ctx.beginPath(); ctx.arc(d.x + CX, d.y + 6, 9, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = look.dim ? 0.35 : 1; }
    px(ctx, d.x + CX - 4, d.y + 2, 8, 7, on ? "#e3b341" : "rgba(227, 179, 65, 0.35)"); px(ctx, d.x + CX - 3, d.y + 9, 6, 2, "#6b6f76");
  } else {
    const up = f ? -1 : 0;
    head(up, false); body(up); art(ctx, d, 0, 7 + f * 0.5, 1, 3, coat, up); art(ctx, d, 9, 7.5 - f * 0.5, 1, 3, coat, up);
  }
  if (pose !== "paused") {
    const step = pose === "walk" ? f : 0, legs = "#3a3f4b";
    art(ctx, d, 2.5, 11, 2, step ? 1.6 : 2, legs); art(ctx, d, 5.5, 11, 2, step ? 2 : 1.6, legs);
  }
  ctx.restore();
}
