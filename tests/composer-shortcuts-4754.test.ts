import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/ui/shared/app.css", "utf8");
const panel = readFileSync("src/ui/panel-chat.js", "utf8");

it("keeps context actions and saved replies together above the input, wrapping within the pane", () => {
  expect(panel).toMatch(/class="composer-shortcuts" data-composer-focus>\s*<\$\{QuickActions\}[^>]+>\s*<\$\{QuickReplies\}[^>]+>\s*<\/div>\s*<div class="composer-box"/);
  expect(css).toContain(".composer-shortcuts { display: contents;");
  expect(css).toMatch(/\.composer-shortcuts:has\(> \.qr\) \{ display: flex; flex-wrap: wrap; align-items: center; column-gap: var\(--s-2\); \}/);
  expect(css).toContain(".composer-shortcuts:has(> .qr) > .quick-actions { margin-bottom: 0;");
  expect(css).toContain(".composer-shortcuts > .qr { flex: 0 1 max-content; max-width: 100%;");
  expect(css).toContain(".composer-shortcuts > .qr:has(.qr-edit, .qr-menu) { flex-basis: 100%;");
});

it("reclaims only idle status space with replies and reserves the phone actions’ tap height", () => {
  expect(css).toContain(".composer-hit:has(.composer-shortcuts > .qr) > .work-bar.idle { display: none; }");
  expect(css).toContain(".composer-shortcuts:has(> .qr) > .quick-actions.qa-line { min-height: var(--tap); }");
});

it("wraps whole chips inside a narrow desktop pane instead of scrolling the row", () => {
  expect(css).toContain(".composer-shortcuts .qr-list { flex-wrap: wrap; overflow: visible; }");
  expect(css).toContain(".composer-shortcuts .qr-chip, .composer-shortcuts .qr-team { max-width: 100%; overflow: hidden; text-overflow: ellipsis;");
  expect(css).toContain(".composer-shortcuts .qr-line { align-items: flex-start;");
});
