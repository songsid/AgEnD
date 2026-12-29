import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/ui/shared/app.css", "utf8");
const panel = readFileSync("src/ui/panel-chat.js", "utf8");

it("keeps context actions and saved replies together above the input, wrapping within the pane", () => {
  expect(panel).toMatch(/class="composer-shortcuts" data-composer-focus inert=\$\{early\}>\s*<\$\{QuickActions\}[^>]+>\s*<\$\{QuickReplies\}[^>]+>\s*\$\{status\?\.\([^\n]+\)\}\s*<\/div>\s*<div class="composer-box"/);
  expect(css).toContain(".composer-shortcuts { display: contents;");
  expect(css).toMatch(/\.composer-shortcuts:has\(> \.qr\) \{ display: flex; flex-wrap: wrap; align-items: center; column-gap: var\(--s-2\); \}/);
  expect(css).toContain(".composer-shortcuts:has(> .qr) > .quick-actions { margin-bottom: 0;");
  expect(css).toContain(".composer-shortcuts > .qr { flex: 0 1 max-content; max-width: 100%;");
  expect(css).toContain(".composer-shortcuts > .qr:has(.qr-edit, .qr-menu, .qr-hint) { flex-basis: 100%;");
});

it("reclaims only idle status space with replies and reserves the phone actions’ tap height", () => {
  // M-5473: the idle strip still takes no space beside replies; the state now stands in their row, so nothing grows when it comes.
  const bar = readFileSync("src/ui/shared/chat-work-bar.css", "utf8"); expect(bar).toContain(".composer-shortcuts:has(> .qr) > .work-line > .work-bar.idle { display: none; }"); expect(css).not.toContain(".work-bar.idle");
  expect(css).toContain(".composer-shortcuts:has(> .qr) > .quick-actions.qa-line { min-height: var(--tap); }");
});

it("keeps one scrolling row of non-shrinking chips even in a narrow desktop pane", () => {
  expect(css).toContain(".qr-list { overflow-x: auto;");
  expect(css).toContain(".qr button { flex: none;");
  expect(css).toContain(".composer-shortcuts .qr-list { flex-wrap: nowrap; }");
  expect(css).not.toMatch(/\.qr-list\s*\{[^}]*flex-wrap:\s*wrap\b/);
  expect(css).toMatch(/\.qr \.qr-chip \{[^}]*white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
});

it("gives the scrolling strip its own line on phones", () => {
  expect(css).toContain("@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px) {\n  .composer-shortcuts > .qr { flex-basis: 100%; }");
});
