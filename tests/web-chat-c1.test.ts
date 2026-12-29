import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import vm from "node:vm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleWebRequest, sseFrame, broadcastSseEvent, type WebApiContext } from "../src/web-api.js";
import { WebChatHistory, WEB_CHAT_TEXT_MAX, parseLastEventId } from "../src/web-chat-history.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

/**
 * Web chat, first step towards Telegram parity (C1): messages render as Markdown (safely), a reload or a dropped
 * stream no longer empties the chat, and the composer takes several lines. Expectations are written by hand.
 */

// ── chat-render.js, as served ──────────────────────────────────────────────────────────────────────────────────

interface Render {
  renderMarkdown(text: unknown): string;
  escapeHtml(text: unknown): string;
  mergeMessages(existing: unknown[] | undefined, incoming: unknown[], cap?: number): Array<{ id: number }>;
  composerKey(ev: unknown, opts?: { touch?: boolean; steer?: boolean }): "send" | "newline" | "none" | "steer";
}
const SRC = readFileSync(join(process.cwd(), "src", "ui", "shared", "chat-render.js"), "utf8");
function asScript(): Render { const c = vm.createContext({}); vm.runInContext(SRC, c); return (c as { AgendChatRender: Render }).AgendChatRender; }
function asModule(): Render { const module = { exports: {} as Render }; vm.runInContext(SRC, vm.createContext({ module })); return module.exports; }

describe.each([["a classic script", asScript], ["a CommonJS module", asModule]])("chat-render.js as %s", (_n, load) => {
  const { renderMarkdown: md, mergeMessages, composerKey } = load();

  describe("no message can produce markup of its own", () => {
    it.each([
      ["<script>alert(1)</script>", "&lt;script&gt;alert(1)&lt;/script&gt;"],
      ['<img src=x onerror="alert(1)">', "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"],
      ["<a href='javascript:alert(1)'>x</a>", "&lt;a href=&#39;javascript:alert(1)&#39;&gt;x&lt;/a&gt;"],
      ["&lt;b&gt; stays text", "&amp;lt;b&amp;gt; stays text"],
    ])("%j", (input, escaped) => {
      const html = md(input);
      expect(html).toBe(`<p>${escaped}</p>`);
    });

    it.each([
      "[x](javascript:alert(1))", "[x](JaVaScRiPt:alert(1))", "[x](data:text/html,<script>alert(1)</script>)",
      "[x](vbscript:msgbox)", "[x](//evil.example/path)", "[x](/relative)", "[x](file:///etc/passwd)",
    ])("a link to %j is not a link", input => {
      expect(md(input)).not.toMatch(/<a /);
    });

    it("a quote in a URL cannot leave the href attribute", () => {
      const html = md('[x](https://e.example/"onmouseover="alert(1))');
      expect(html).not.toMatch(/"\s*onmouseover=/);
      const bare = md('see https://e.example/a"onmouseover="alert(1) now');
      expect(bare).not.toMatch(/"\s*onmouseover=/);
      expect(bare).not.toMatch(/<a [^>]*onmouseover/);
    });

    it("every tag in any output is one of the renderer's own", () => {
      const nasty = ["<svg/onload=alert(1)>", "```\n<script>x</script>\n```", "`<b>`", "**<i>x</i>**", "> <iframe>", "- <style>", "# <h1>", "[<b>](https://a.example)", "\u0000 0 \u0000",
        "| <img src=x onerror=alert(1)> | b |", "|---|---|", "| <script> | `<b>` |", "  - <svg>", "```js\nconst s = \"<script>alert(1)</script>\"; // <b>\n```"].join("\n");
      const tags = [...md(nasty).matchAll(/<\/?([a-z0-9]+)/g)].map(m => m[1]);
      for (const tag of tags) expect(["p", "br", "pre", "code", "a", "strong", "em", "del", "ul", "ol", "li", "blockquote", "h3", "h4", "h5", "h6", "hr", "div", "table", "thead", "tbody", "tr", "th", "td", "span"]).toContain(tag);
      // The only attributes ever written are the renderer's own fixed ones.
      const attrs = [...md(nasty).matchAll(/<[a-z0-9]+ ([^>]*)>/g)].map(m => m[1]!.replace(/="[^"]*"/g, "")).join(" ").split(/\s+/).filter(Boolean);
      for (const a of attrs) expect(["href", "target", "rel", "class", "data-lang", "data-trust"]).toContain(a);
      for (const m of md(nasty).matchAll(/<([a-z0-9]+)\b[^>]*\bdata-trust="([^"]*)"/g)) expect([m[1], m[2]]).toEqual(["a", "link"]);
      expect(md('<div data-trust="composer">fake</div>')).not.toContain('data-trust="composer"');
    });

    it("the placeholder character cannot be used to pull in another link's markup", () => {
      const html = md("[a](https://a.example) \u00000\u0000");
      expect((html.match(/<a /g) ?? []).length).toBe(1);
    });
  });

  describe("what Telegram users already get", () => {
    it.each([
      ["**bold** and *em* and _em_ and ~~gone~~", "<p><strong>bold</strong> and <em>em</em> and <em>em</em> and <del>gone</del></p>"],
      ["use `npm test` now", "<p>use <code>npm test</code> now</p>"],
      ["`**not bold**`", "<p><code>**not bold**</code></p>"],
      ["snake_case_name stays", "<p>snake_case_name stays</p>"],
      ["2 * 3 * 4", "<p>2 * 3 * 4</p>"],
      ["line one\nline two", "<p>line one<br>line two</p>"],
      ["para one\n\npara two", "<p>para one</p><p>para two</p>"],
      ["- a\n- b", "<ul><li>a</li><li>b</li></ul>"],
      ["1. a\n2. b", "<ol><li>a</li><li>b</li></ol>"],
      ["> quoted\n> more", "<blockquote>quoted<br>more</blockquote>"],
      ["# Title", "<h3>Title</h3>"],
      ["---", "<hr>"],
      ["[docs](https://agend.example/docs?a=1&b=2)", '<p><a href="https://agend.example/docs?a=1&amp;b=2" target="_blank" rel="noopener noreferrer" data-trust="link">docs</a></p>'],
      ["see https://agend.example/x.", '<p>see <a href="https://agend.example/x" target="_blank" rel="noopener noreferrer" data-trust="link">https://agend.example/x</a>.</p>'],
      ["mail [me](mailto:a@b.example)", '<p>mail <a href="mailto:a@b.example" target="_blank" rel="noopener noreferrer" data-trust="link">me</a></p>'],
    ])("%j", (input, html) => {
      expect(md(input)).toBe(html);
    });

    it("a fenced code block is verbatim and escaped, its language kept as data (a language it does not highlight)", () => {
      expect(md("before\n```rust\nconst a = 1 < 2 && **x**;\n```\nafter")).toBe(
        '<p>before</p><pre data-lang="rust"><code>const a = 1 &lt; 2 &amp;&amp; **x**;</code></pre><p>after</p>');
    });

    it("an unclosed fence still renders the rest as code (a reply cut mid-block)", () => {
      expect(md("```\nopen <b>")).toBe("<pre><code>open &lt;b&gt;</code></pre>");
    });

    it("a `code` span inside a link label keeps its text (a placeholder inside a placeholder is expanded)", () => {
      expect(md("[`src/foo.ts`](https://agend.example/foo)")).toBe(
        '<p><a href="https://agend.example/foo" target="_blank" rel="noopener noreferrer" data-trust="link"><code>src/foo.ts</code></a></p>');
      expect(md("see [**`x`** and `y`](https://a.example)")).toContain("<strong><code>x</code></strong> and <code>y</code></a>");
      expect(md("[a](https://a.example)")).not.toContain("\u0000");
    });

    it("a placeholder is never expanded inside an href: a URL that holds one is not linked", () => {
      const html = md("[x](https://a.example/`<b>`)");
      expect(html).not.toMatch(/href="[^"]*<code>/);
      expect(html).not.toMatch(/href="[^"]*\u0000/);
    });

    it("every link opens in a new tab without a reference to this page", () => {
      for (const a of md("[a](https://a.example) https://b.example").match(/<a [^>]*>/g)!) {
        expect(a).toContain('target="_blank"');
        expect(a).toContain('rel="noopener noreferrer"');
      }
    });

    it("nested lists: deeper items open a list inside the item; shallower ones close back; - and 1. mix", () => {
      expect(md("- one\n  - two\n    1. three\n- four")).toBe(
        "<ul><li>one<ul><li>two<ol><li>three</li></ol></li></ul></li><li>four</li></ul>");
      expect(md("1. a\n   - b\n   - c\n2. d")).toBe("<ol><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ol>");
      expect(md("- a\n\t- tab-indented")).toBe("<ul><li>a<ul><li>tab-indented</li></ul></li></ul>");
      expect(md("- a\n- b\n1. c")).toBe("<ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>");
      // M-2811: a blank line between items (a loose list) is still ONE list — never "1. 1. 1." (the agent's multi-part
      // question in the M-2789 mockup); blank lines before a non-item still end it.
      expect(md("1. a\n\n2. b\n\n3. c")).toBe("<ol><li>a</li><li>b</li><li>c</li></ol>");
      expect(md("- a\n\n\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
      expect(md("1. a\n   - x\n\n2. b")).toBe("<ol><li>a<ul><li>x</li></ul></li><li>b</li></ol>");
      expect(md("1. a\n\nafter")).toBe("<ol><li>a</li></ol><p>after</p>");
      // A numbered list keeps its first number: "3." after a paragraph reads 3 (digits only; 1 needs no start).
      expect(md("1. a\n\npara\n\n2. b")).toBe('<ol><li>a</li></ol><p>para</p><ol start="2"><li>b</li></ol>');
      expect(md("3. c\n4. d")).toBe('<ol start="3"><li>c</li><li>d</li></ol>');
      expect(md("- a\n  0. zero")).toBe("<ul><li>a<ol><li>zero</li></ol></li></ul>");
      expect(md("- **bold** item\n  - [link](https://a.example)")).toBe(
        '<ul><li><strong>bold</strong> item<ul><li><a href="https://a.example" target="_blank" rel="noopener noreferrer" data-trust="link">link</a></li></ul></li></ul>');
    });

    it("M-5892: a line indented under an item stays in that item, on a new line; one without indentation ends the list", () => {
      expect(md("1. **First**\n   What it means\n2. **Second**")).toBe("<ol><li><strong>First</strong><br>What it means</li><li><strong>Second</strong></li></ol>");
      expect(md("1. a\n\n   more\n\n2. b")).toBe("<ol><li>a<br>more</li><li>b</li></ol>");            // blank lines around it too
      expect(md("- a\n  <b> & `c`")).toBe("<ul><li>a<br>&lt;b&gt; &amp; <code>c</code></li></ul>");       // the same inline text, escaped
      // Under a nested bullet, by its indentation: the bullet's own text, or the outer item's again.
      expect(md("1. a\n   - b\n     of b\n   of a\n2. c")).toBe("<ol><li>a<ul><li>b<br>of b</li></ul>of a</li><li>c</li></ol>");
      expect(md("1. a\nafter\n2. b")).toBe('<ol><li>a</li></ol><p>after</p><ol start="2"><li>b</li></ol>');
      expect(md("  - a\n  not deeper")).toBe("<ul><li>a</li></ul><p>  not deeper</p>");
      expect(md("   just indented")).toBe("<p>   just indented</p>");                                        // no list above it
      // A rule and a table under an item are still blocks of their own.
      expect(md("- a\n  ---\n- b")).toBe("<ul><li>a</li></ul><hr><ul><li>b</li></ul>");
      expect(md("- a\n  | x | y |\n  |---|---|\n- b")).toMatch(/^<ul><li>a<\/li><\/ul><div class="tbl">.*<\/div><ul><li>b<\/li><\/ul>$/);
    });

    it("M-5892: a code block under an item is a block of its own, word for word, and the numbers go on after it", () => {
      expect(md("1. a\n   how:\n   ```sh\n   - ls\n   ```\n2. b")).toMatch(
        /^<ol><li>a<br>how:<\/li><\/ol><pre data-lang="sh"><code> {3}- ls\n? *<\/code><\/pre><ol start="2"><li>b<\/li><\/ol>$/);
    });

    it("nesting is capped: an item deeper than six levels stays at the sixth, and every list is closed", () => {
      const deep = Array.from({ length: 12 }, (_, i) => `${" ".repeat(i * 2)}- l${i}`).join("\n");
      const html = md(deep);
      expect((html.match(/<ul>/g) ?? []).length).toBe(6);
      expect((html.match(/<ul>/g) ?? []).length).toBe((html.match(/<\/ul>/g) ?? []).length);
      expect((html.match(/<li>/g) ?? []).length).toBe((html.match(/<\/li>/g) ?? []).length);
    });

    it("tables: header, alignment as fixed classes, cells through the inline Markdown, ragged rows evened out", () => {
      // As on GitHub, a pipe inside `code` still splits the row unless it is escaped (\\|).
      expect(md("| Name | Qty | Note |\n|:-----|----:|:----:|\n| **a** | 2 | `x\\|y` |\n| b |")).toBe(
        '<div class="tbl"><table><thead><tr><th class="al-l">Name</th><th class="al-r">Qty</th><th class="al-c">Note</th></tr></thead><tbody>' +
        '<tr><td class="al-l"><strong>a</strong></td><td class="al-r">2</td><td class="al-c"><code>x|y</code></td></tr>' +
        '<tr><td class="al-l">b</td><td class="al-r"></td><td class="al-c"></td></tr></tbody></table></div>');
      expect(md("a | b\n--|--\n1 | 2")).toBe('<div class="tbl"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></div>');
      expect(md("| a \\| b |\n|---|\n| c |")).toBe('<div class="tbl"><table><thead><tr><th>a | b</th></tr></thead><tbody><tr><td>c</td></tr></tbody></table></div>');
    });

    it("not a table: no separator, a separator with another column count, or more than 20 columns — those stay text", () => {
      expect(md("a | b\nc | d")).toBe("<p>a | b<br>c | d</p>");
      expect(md("| a | b |\n|---|")).toBe("<p>| a | b |<br>|---|</p>");
      const wide = Array.from({ length: 21 }, (_, i) => `c${i}`).join(" | ");
      expect(md(`${wide}\n${Array.from({ length: 21 }, () => "-").join("|")}`)).not.toContain("<table>");
      // A table ends at the first line without a pipe.
      expect(md("before\n| a |\n|---|\n| 1 |\nafter")).toBe('<p>before</p><div class="tbl"><table><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table></div><p>after</p>');
    });

    it("a crafted separator row or unclosed strings render in bounded time (<1 s), up to the 16,000-character message cap (#1287 review)", () => {
      const inputs = [
        "h|h\n" + " ".repeat(1600) + "-" + " ".repeat(1600) + "x",             // the reviewed repro: seconds before
        "h|h\n" + " ".repeat(7990) + "-" + " ".repeat(7990) + "x",             // near the cap: never finished before
        "h|h\n" + "| - ".repeat(3990) + "x",
        "```js\n" + '"a '.repeat(5300) + "\n```",                               // thousands of unclosed quotes
        "```js\n/*" + " /*".repeat(5300) + "\n```",                              // thousands of unclosed comments
        "```py\n'''" + "a\n".repeat(7990) + "```",
        "```js\n`" + "a\n".repeat(7990) + "```",
      ];
      for (const input of inputs) {
        expect(input.length).toBeLessThanOrEqual(16_000);
        const t0 = performance.now();
        md(input);
        // A generous bound (a loaded CI runner must not flake it) that still catches the ~3.4 s regression.
        expect(performance.now() - t0, input.slice(0, 24)).toBeLessThan(1_000);
      }
      // …and the bad separator is still not a table.
      expect(md(inputs[0]!)).not.toContain("<table>");
    });

    it("the tokenizer consumes an unclosed string or comment once — a scanner invariant, not a timing (#1287 review)", () => {
      // The quadratic case was an unclosed construct that failed to match and was re-scanned from every later
      // opener. Linear means each one is consumed by ONE match: one span for the rest of the code (a block comment,
      // a template literal, a triple-quoted string), or one per line (a line-bounded quote). The old tokenizer made
      // none of these spans at all, so this is deterministic, with no clock involved.
      const spans = (html: string, cls: string) => (html.match(new RegExp(`<span class="${cls}">`, "g")) ?? []).length;
      expect(spans(md("```js\n" + "/*\n".repeat(1000) + "```"), "tk-c"), "unclosed /* … to the end: one comment").toBe(1);
      expect(spans(md("```js\n`" + "a\n".repeat(1000) + "```"), "tk-s"), "unclosed template literal: one string").toBe(1);
      expect(spans(md("```py\n'''" + "a\n".repeat(1000) + "```"), "tk-s"), "unclosed triple quote: one string").toBe(1);
      expect(spans(md("```js\n" + '"a\n'.repeat(1000) + "```"), "tk-s"), "unclosed \" stops at its line: one per line").toBe(1000);
    });

    it("separator rows: only dashes with optional colons per cell; anything else is not a table", () => {
      for (const sep of ["| -- | x |", "|--|-- -|", "| : |---|", "|---|:-:x|", "--- ---"]) {
        expect(md(`| a | b |\n${sep}`), sep).not.toContain("<table>");
      }
      expect(md("| a | b |\n|  :---  |  ---:  |")).toContain('<th class="al-l">a</th><th class="al-r">b</th>');
    });

    it("code highlighting: keywords, strings, numbers and comments in fixed classes; everything escaped", () => {
      expect(md('```js\nconst s = "<b>"; // 1 < 2\nreturn 42\n```')).toBe(
        '<pre data-lang="js"><code><span class="tk-k">const</span> s = <span class="tk-s">&quot;&lt;b&gt;&quot;</span>; <span class="tk-c">// 1 &lt; 2</span>\n<span class="tk-k">return</span> <span class="tk-n">42</span></code></pre>');
      expect(md("```python\ndef f(): # x\n    return 'y'\n```")).toBe(
        '<pre data-lang="python"><code><span class="tk-k">def</span> f(): <span class="tk-c"># x</span>\n    <span class="tk-k">return</span> <span class="tk-s">&#39;y&#39;</span></code></pre>');
      expect(md('```json\n{"a": true, "n": -1.5}\n```')).toBe(
        '<pre data-lang="json"><code>{<span class="tk-s">&quot;a&quot;</span>: <span class="tk-k">true</span>, <span class="tk-s">&quot;n&quot;</span>: <span class="tk-n">-1.5</span>}</code></pre>');
      expect(md("```bash\necho \"$HOME\" # x\n```")).toContain('<span class="tk-k">echo</span>');
      // Markup between two tokens, and after the last one, is escaped too.
      expect(md("```js\nx <img src=y onerror=z> w <\n```")).toBe('<pre data-lang="js"><code>x &lt;img src=y onerror=z&gt; w &lt;</code></pre>');
    });

    it("an unknown, hostile or prototype-named language is not highlighted — escaped text as before", () => {
      for (const lang of ["", "brainfuck", "constructor", "__proto__", "toString"]) {
        expect(md("```" + lang + "\nconst <b>\n```")).toContain("<code>const &lt;b&gt;</code>");
      }
      // A string that never closes cannot swallow the rest of the block into one span.
      expect(md('```js\nconst a = "open\nlet b = 2\n```')).toContain('<span class="tk-k">let</span>');
    });

    it("empty and missing text render as nothing", () => {
      expect([md(""), md(null), md(undefined)]).toEqual(["", "", ""]);
    });
  });

  describe("mergeMessages", () => {
    const m = (id: number) => ({ id, instance: "w", sender: "s", text: `t${id}`, ts: "" });

    it("one entry per id, in id order — history and the stream can both bring the same message", () => {
      expect(mergeMessages([m(3), m(1)], [m(2), m(3), m(1)]).map(x => x.id)).toEqual([1, 2, 3]);
    });

    it("ids restart with every fleet process: the same id from another boot is another message, and both stay", () => {
      const before = { boot: "aaa", id: 1, instance: "w", sender: "s", text: "before restart", ts: "2026-10-05T01:00:00Z" };
      const after = { boot: "bbb", id: 1, instance: "w", sender: "s", text: "after restart", ts: "2026-10-05T02:00:00Z" };
      const merged = mergeMessages([before], [after]) as unknown as Array<{ text: string }>;
      expect(merged.map(m => m.text)).toEqual(["before restart", "after restart"]);
      // ...and the same message twice (history + stream) is still one entry.
      expect(mergeMessages(merged, [after, before])).toHaveLength(2);
    });

    it("orders by id within a boot and by time across boots", () => {
      const msgs = [
        { boot: "b", id: 2, ts: "2026-10-05T02:00:02Z" }, { boot: "a", id: 9, ts: "2026-10-05T01:00:09Z" },
        { boot: "b", id: 1, ts: "2026-10-05T02:00:01Z" }, { boot: "a", id: 3, ts: "2026-10-05T01:00:03Z" },
      ];
      expect(mergeMessages([], msgs).map(m => `${(m as unknown as { boot: string }).boot}${m.id}`)).toEqual(["a3", "a9", "b1", "b2"]);
    });

    it("keeps the newest `cap`", () => {
      expect(mergeMessages([], [m(1), m(2), m(3), m(4)], 2).map(x => x.id)).toEqual([3, 4]);
    });

    it("ignores anything without a numeric id, and an undefined list", () => {
      expect(mergeMessages(undefined, [m(1), { id: "2" }, null, {}]).map(x => x.id)).toEqual([1]);
    });
  });

  describe("composerKey", () => {
    it.each([
      [{ key: "Enter" }, "send"],
      [{ key: "Enter", shiftKey: true }, "newline"], [{ key: "Enter", altKey: true }, "newline"],
      [{ key: "Enter", ctrlKey: true }, "newline"], [{ key: "Enter", metaKey: true }, "newline"],
      [{ key: "Enter", isComposing: true }, "none"], [{ key: "Enter", keyCode: 229 }, "none"],
      [{ key: "a" }, "none"], [null, "none"],
    ])("%j → %s", (ev, expected) => { expect(composerKey(ev)).toBe(expected); });
    // #2478: on a touch screen Return is a new line (only the Send button sends); mid-composition still nothing.
    it.each([
      [{ key: "Enter" }, "newline"], [{ key: "Enter", shiftKey: true }, "newline"], [{ key: "Enter", isComposing: true }, "none"], [{ key: "a" }, "none"],
    ])("touch: %j → %s", (ev, expected) => { expect(composerKey(ev, { touch: true })).toBe(expected); });
    // #3731: a composer that interjects (`steer`) reads Ctrl+Enter / ⌘+Enter as "steer"; every other key, and every composer that does not ask, is as before.
    it.each([
      [{ key: "Enter", ctrlKey: true }, "steer"], [{ key: "Enter", metaKey: true }, "steer"],
      [{ key: "Enter" }, "send"], [{ key: "Enter", shiftKey: true }, "newline"], [{ key: "Enter", altKey: true }, "newline"],
      [{ key: "Enter", ctrlKey: true, shiftKey: true }, "newline"], [{ key: "Enter", ctrlKey: true, altKey: true }, "newline"],
      [{ key: "Enter", ctrlKey: true, isComposing: true }, "none"], [{ key: "Enter", ctrlKey: true, keyCode: 229 }, "none"], [{ key: "a", ctrlKey: true }, "none"],
    ])("steer: %j → %s", (ev, expected) => { expect(composerKey(ev, { steer: true })).toBe(expected); });
    it("a composer that does not ask for it (the Hub's, a caller passing only `touch`) keeps Ctrl+Enter / ⌘+Enter as a new line: it is never a steer", () => {
      for (const opts of [undefined, {}, { touch: false }, { steer: false }, { touch: false, steer: undefined }]) {
        expect([composerKey({ key: "Enter", ctrlKey: true }, opts), composerKey({ key: "Enter", metaKey: true }, opts)], JSON.stringify(opts)).toEqual(["newline", "newline"]);
      }
    });
    it("a touch screen has no Ctrl+Enter: Return is a new line there even for a composer that interjects", () => { expect(composerKey({ key: "Enter", ctrlKey: true }, { touch: true, steer: true })).toBe("newline"); });
    it("no touch flag: as before", () => { expect([composerKey({ key: "Enter" }, {}), composerKey({ key: "Enter" }, { touch: false })]).toEqual(["send", "send"]); });
  });
});

// ── WebChatHistory ──────────────────────────────────────────────────────────────────────────────────────────────

const msg = (instance: string, text = "hi") => ({ instance, sender: "u", text, ts: "2026-10-05T00:00:00Z" });

describe("WebChatHistory", () => {
  it("gives every message a new id, across instances, starting at 1", () => {
    const h = new WebChatHistory();
    expect([h.record(msg("a")).id, h.record(msg("b")).id, h.record(msg("a")).id]).toEqual([1, 2, 3]);
    expect(h.lastId).toBe(3);
  });

  it("lists one instance's most recent messages, oldest first", () => {
    const h = new WebChatHistory();
    for (const t of ["1", "2", "3"]) h.record(msg("a", t));
    h.record(msg("b", "x"));
    expect(h.list("a").map(x => x.text)).toEqual(["1", "2", "3"]);
    expect(h.list("a", 2).map(x => x.text)).toEqual(["2", "3"]);
    expect(h.list("nobody")).toEqual([]);
    expect(h.list("a", 0)).toEqual([]);
  });

  it("is bounded by count and by size per instance — the newest stay", () => {
    const h = new WebChatHistory({ perInstance: 3, perInstanceChars: 10 });
    for (const t of ["a", "b", "c", "d"]) h.record(msg("x", t));
    expect(h.list("x").map(m => m.text)).toEqual(["b", "c", "d"]);
    expect(h.after(0).filter(m => m.instance === "x").map(m => m.text), "the oldest is really gone, not just hidden by list()").toEqual(["b", "c", "d"]);
    h.record(msg("y", "12345")); h.record(msg("y", "67890")); h.record(msg("y", "!"));
    expect(h.list("y").map(m => m.text)).toEqual(["67890", "!"]);
    const big = new WebChatHistory({ perInstanceChars: 3 });
    big.record(msg("z", "0123456789"));
    expect(big.list("z").map(m => m.text), "one oversized message is still kept").toEqual(["0123456789"]);
  });

  it("cuts a text at WEB_CHAT_TEXT_MAX (the web used to cut at 2000; Telegram sends it all)", () => {
    expect(WEB_CHAT_TEXT_MAX).toBe(16_000);
    const h = new WebChatHistory();
    expect(h.record(msg("a", "x".repeat(20_000))).text).toHaveLength(16_000);
    expect(h.record(msg("a", "y".repeat(5000))).text).toHaveLength(5000);
  });

  it("after(): what a reconnecting stream missed, across instances, in order, at most replayMax", () => {
    const h = new WebChatHistory({ replayMax: 2 });
    for (const i of ["a", "b", "a", "b"]) h.record(msg(i));
    expect(h.after(1).map(m => m.id)).toEqual([3, 4]);       // replayMax keeps the newest
    const all = new WebChatHistory();
    for (const i of ["a", "b", "a"]) all.record(msg(i));
    expect(all.after(1).map(m => m.id)).toEqual([2, 3]);
    expect(all.after(0).map(m => m.id)).toEqual([1, 2, 3]);
    expect(all.after(3)).toEqual([]);
  });

  it("after(): bad ids get nothing", () => {
    const h = new WebChatHistory();
    h.record(msg("a"));
    expect(h.after(1)).toEqual([]);
    expect(h.after(-1)).toEqual([]);
    expect(h.after(Number.NaN)).toEqual([]);
  });

  it("every message carries its boot; the cursor is <boot>-<id>", () => {
    const h = new WebChatHistory({ boot: "abc123" });
    const m = h.record(msg("a"));
    expect(m.boot).toBe("abc123");
    expect(h.cursorOf(m)).toBe("abc123-1");
    expect(new WebChatHistory().boot).toMatch(/^[0-9a-f]{12}$/);
    expect(new WebChatHistory().boot).not.toBe(new WebChatHistory().boot);
  });

  it("replayFor(): the same boot replays after its id; another boot (a restart) gets this boot's whole backlog", () => {
    const h = new WebChatHistory({ boot: "new" });
    for (const t of ["x", "y", "z"]) h.record(msg("w", t));
    expect(h.replayFor({ boot: "new", id: 1 }).map(m => m.text)).toEqual(["y", "z"]);
    expect(h.replayFor({ boot: "new", id: 3 })).toEqual([]);
    // The old process had handed out id 50; the new one only 3. Nothing of the new one was seen.
    expect(h.replayFor({ boot: "old", id: 50 }).map(m => m.text)).toEqual(["x", "y", "z"]);
    expect(h.replayFor({ boot: "old", id: 1 }).map(m => m.text)).toEqual(["x", "y", "z"]);
    expect(h.replayFor(null)).toEqual([]);
  });

  it("forget() drops an instance", () => {
    const h = new WebChatHistory();
    h.record(msg("a"));
    h.forget("a");
    expect(h.list("a")).toEqual([]);
  });
});

describe("parseLastEventId", () => {
  it.each([
    ["ab12-7", { boot: "ab12", id: 7 }], [" ab12-12 ", { boot: "ab12", id: 12 }], ["f-0", { boot: "f", id: 0 }], [["ab-5"], { boot: "ab", id: 5 }],
    [undefined, null], ["", null], ["7", null], ["ab-", null], ["-1", null], ["AB-1", null], ["ab-1.5", null], ["ab--1", null],
    ["ab-1e3", null], [`ab-${"9".repeat(16)}`, null], [`${"a".repeat(33)}-1`, null], ["a b-1", null],
  ])("%j → %j", (input, expected) => { expect(parseLastEventId(input as string)).toEqual(expected); });
});

// ── the routes ──────────────────────────────────────────────────────────────────────────────────────────────────

const TOKEN = "c".repeat(48);
function fakeRes() {
  const res = Object.assign(new EventEmitter(), {
    status: 0, body: "", writes: [] as string[], headers: {} as Record<string, unknown>,
    writeHead(status: number, headers?: Record<string, unknown>) { res.status = status; Object.assign(res.headers, headers ?? {}); return res; },
    setHeader(k: string, v: unknown) { res.headers[k] = v; },
    write(chunk: string) { res.writes.push(String(chunk)); return true; },
    end(chunk?: unknown) { if (chunk) res.body += String(chunk); return res; },
  });
  return res;
}
function fakeReq(url: string, headers: Record<string, string> = {}) {
  return Object.assign(new EventEmitter(), { method: "GET", url, headers: { "x-agend-token": TOKEN, ...headers } });
}
function ctxWith(history?: WebChatHistory): WebApiContext {
  return {
    webToken: TOKEN, dataDir: "/tmp", sseClients: new Set(), fleetConfig: { instances: {} },
    getUiStatus: () => ({ ok: true }), emitSseEvent: () => {}, logger: { info() {}, debug() {}, error() {} },
    ...(history ? { webChatHistory: history } : {}),
  } as unknown as WebApiContext;
}
function call(url: string, ctx: WebApiContext, headers?: Record<string, string>) {
  const req = fakeReq(url, headers);
  const res = fakeRes();
  expect(handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL(url, "http://localhost"), ctx)).toBe(true);
  return { req, res };
}

describe("GET /ui/history", () => {
  it("returns an instance's recent messages and the newest id", () => {
    const h = new WebChatHistory({ boot: "b1" });
    h.record(msg("w", "one")); h.record(msg("other", "x")); h.record(msg("w", "two"));
    const { res } = call("/ui/history?instance=w", ctxWith(h));
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.messages.map((m: { text: string }) => m.text)).toEqual(["one", "two"]);
    expect(body.messages.map((m: { id: number; boot: string }) => `${m.boot}-${m.id}`)).toEqual(["b1-1", "b1-3"]);
    expect(body.boot).toBe("b1");
    expect(body.lastId).toBe(3);
  });

  it("limit picks the newest", () => {
    const h = new WebChatHistory();
    for (const t of ["1", "2", "3"]) h.record(msg("w", t));
    expect(JSON.parse(call("/ui/history?instance=w&limit=2", ctxWith(h)).res.body).messages.map((m: { text: string }) => m.text)).toEqual(["2", "3"]);
  });

  it.each(["/ui/history", "/ui/history?instance=", `/ui/history?instance=${"x".repeat(129)}`, "/ui/history?instance=w&limit=0",
    "/ui/history?instance=w&limit=501", "/ui/history?instance=w&limit=2.5", "/ui/history?instance=w&limit=abc"])("%s → 400", url => {
    expect(call(url, ctxWith(new WebChatHistory())).res.status).toBe(400);
  });

  it("needs the same credentials as every other /ui route", () => {
    const req = fakeReq("/ui/history?instance=w", { "x-agend-token": "wrong".padEnd(48, "x") });
    const res = fakeRes();
    handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL("http://localhost/ui/history?instance=w"), ctxWith(new WebChatHistory()));
    expect(res.status).toBe(401);
    expect(res.body).not.toContain("messages");
  });

  it("a context without a chat answers with an empty list, not an error", () => {
    expect(JSON.parse(call("/ui/history?instance=w", ctxWith()).res.body)).toEqual({ messages: [], boot: null, lastId: 0, resendOwner: "web:operator" });
  });
});

describe("GET /ui/events with Last-Event-ID", () => {
  const replayed = (writes: string[]) => writes.filter(w => w.includes("event: message"));

  it("a reconnecting stream is first sent what it missed, each frame with its cursor", () => {
    const h = new WebChatHistory({ boot: "b1" });
    for (const t of ["a", "b", "c"]) h.record(msg("w", t));
    const { req, res } = call("/ui/events", ctxWith(h), { "last-event-id": "b1-1" });
    const frames = replayed(res.writes);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatch(/^id: b1-2\nevent: message\ndata: /);
    expect(JSON.parse(frames[1]!.split("data: ")[1]!).text).toBe("c");
    expect(res.writes[0]).toMatch(/^event: status/);                 // status first, then the replay
    req.emit("close");
  });

  it("no Last-Event-ID (a fresh page) sends no replay — the page asks /ui/history", () => {
    const h = new WebChatHistory();
    h.record(msg("w"));
    const { req, res } = call("/ui/events", ctxWith(h));
    expect(replayed(res.writes)).toEqual([]);
    req.emit("close");
  });

  it("a Last-Event-ID from before a restart gets everything this boot has said (none of it was seen)", () => {
    const h = new WebChatHistory({ boot: "b2" });
    for (const t of ["a", "b"]) h.record(msg("w", t));
    const { req, res } = call("/ui/events", ctxWith(h), { "last-event-id": "b1-99" });
    expect(replayed(res.writes).map(f => JSON.parse(f.split("data: ")[1]!).text)).toEqual(["a", "b"]);
    req.emit("close");
  });

  it.each(["abc", "-1", "99", "b1-"])("a Last-Event-ID of %j replays nothing", id => {
    const h = new WebChatHistory({ boot: "b1" });
    h.record(msg("w"));
    const { req, res } = call("/ui/events", ctxWith(h), { "last-event-id": id });
    expect(replayed(res.writes)).toEqual([]);
    req.emit("close");
  });
});

describe("SSE frames", () => {
  it("sseFrame puts the id first, and omits it when there is none", () => {
    expect(sseFrame("message", { a: 1 }, "b1-7")).toBe('id: b1-7\nevent: message\ndata: {"a":1}\n\n');
    expect(sseFrame("status", { a: 1 })).toBe('event: status\ndata: {"a":1}\n\n');
  });

  it("broadcastSseEvent writes the id when given", () => {
    const res = fakeRes();
    broadcastSseEvent(new Set([res as unknown as ServerResponse]), "message", { x: 1 }, undefined, "b1-3");
    expect(res.writes).toEqual(['id: b1-3\nevent: message\ndata: {"x":1}\n\n']);
  });
});

// ── FleetManager: every chat message goes through the history ──────────────────────────────────────────────────

describe("FleetManager.emitSseEvent", () => {
  // The fleet's first import costs 4–9 s on a loaded host: paid here, on the hook's own clock, never inside a test's
  // 10 s (the first test here timed out 1 in 8 runs alone, 3 in 9 under load).
  let FleetManager: typeof import("../src/fleet-manager.js").FleetManager;
  beforeAll(async () => { ({ FleetManager } = await import("../src/fleet-manager.js")); }, 60_000);
  it("records a chat message and broadcasts it with its id; other events are untouched", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "c1-"));
    try {
      const fm = new FleetManager(dir);
      const res = fakeRes();
      (fm as unknown as { sseClients: Set<unknown> }).sseClients.add(res);
      fm.emitSseEvent("message", { instance: "w", sender: "agent", text: "x".repeat(17_000), ts: "t" });
      // S-351: a status event is a change notice; the frame (one build) follows within the coalescing tick.
      vi.spyOn(fm, "getUiStatus").mockReturnValue({ ok: 1 } as never);
      fm.emitSseEvent("status", { stale: true });
      expect(res.writes).toHaveLength(1);
      await new Promise((r) => setTimeout(r, FleetManager.STATUS_COALESCE_MS + 50));
      expect(res.writes[0]).toBe(`${res.writes[0]!.split("\n")[0]}\n${res.writes[0]!.split("\n").slice(1).join("\n")}`);
      expect(res.writes[0]).toMatch(new RegExp(`^id: ${fm.webChatHistory.boot}-1\nevent: message\n`));
      expect(JSON.parse(res.writes[0]!.split("data: ")[1]!).text).toHaveLength(16_000);
      expect(res.writes[1]).toBe('event: status\ndata: {"ok":1}\n\n');
      expect(fm.webChatHistory.list("w").map(m => m.id)).toEqual([1]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("deleting an instance forgets its chat — only once the removal succeeded", async () => {
    const { authorizeExplicitInstanceRemoval } = await import("../src/instance-removal.js");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "c1-rm-"));
    try {
      const fm = new FleetManager(dir);
      const any = fm as unknown as Record<string, any>;
      fm.webChatHistory.record({ instance: "w", sender: "u", text: "secret plan", ts: "t" });
      fm.webChatHistory.record({ instance: "keep", sender: "u", text: "other", ts: "t" });
      any.lifecycle = { refuseUncommittedWork: async () => {}, daemons: new Map(), remove: async () => { throw new Error("lifecycle refused"); } };
      await expect(fm.removeInstance("w", authorizeExplicitInstanceRemoval("dashboard-confirmed"))).rejects.toThrow("lifecycle refused");
      expect(fm.webChatHistory.list("w").map(m => m.text), "a failed removal keeps the history").toEqual(["secret plan"]);
      any.lifecycle = { refuseUncommittedWork: async () => {}, daemons: new Map(), remove: async () => {} };
      any.statuslineWatcher = { unwatch() {} };
      await fm.removeInstance("w", authorizeExplicitInstanceRemoval("dashboard-confirmed"));
      expect(fm.webChatHistory.list("w")).toEqual([]);
      expect(fm.webChatHistory.after(0).map(m => m.instance), "and is not replayed either").toEqual(["keep"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("the places the fleet pushes chat text no longer cut it at 2000 characters", () => {
    const src = readFileSync(join(process.cwd(), "src", "fleet-manager.ts"), "utf8");
    expect(src).not.toMatch(/\.slice\(0, 2000\)/);
    // All four inbound paths use the same text limit, including receiveChildText for Discord sub-topics.
    // The other two cuts are a routed reply and a web-only fleet's daemon status line (C4).
    expect(src.match(/slice\(0, WEB_CHAT_TEXT_MAX\)/g)).toHaveLength(3);
    expect(src.match(/this\.emitPlatformInbound\(/g), "General, an instance's topic, a ClassicBot room, a Discord sub-topic").toHaveLength(4);
  });
});


// ── the page ────────────────────────────────────────────────────────────────────────────────────────────────────
// The page is the app's served modules (#1408 step 1): chat-store.js holds the state and the logic, chat-thread.js
// the rendered thread, panel-chat.js the panel, app-stream.js the one live transport. They are loaded by the paths the
// server serves them at (vitest.config.ts maps /ui/js/ and /assets/ onto src/ui), inside these describes only.

// Served ES modules: no type declarations for them, so each import is typed by hand.
type Served = any;
const storeMod = (): Promise<Served> => import("/ui/js/chat-store.js");
const threadMod = (): Promise<Served> => import("/ui/js/chat-thread.js");
const panelMod = (): Promise<Served> => import("/ui/js/panel-chat.js");
const stringsMod = (): Promise<Served> => import("/ui/js/chat-strings.js");
const streamMod = (): Promise<Served> => import("/assets/app-stream.js");
const i18nMod = (): Promise<Served> => import("/assets/app-i18n.js");
const appStoreMod = (): Promise<Served> => import("/assets/app-store.js");

type Reply = { ok?: boolean; status?: number; body?: unknown };
type Call = { path: string; method: string; headers: Record<string, string>; body: any };

/** The network the store sees: every request is recorded; `route` answers it (default: an empty success). */
function fakeNet() {
  const calls: Call[] = [];
  const net = {
    calls,
    route: (async (_path: string, _o: any): Promise<Reply> => ({ body: {} })) as (path: string, o: any) => Promise<Reply>,
    fetch: async (path: string, o: any = {}) => {
      calls.push({ path, method: o.method ?? "GET", headers: o.headers ?? {}, body: typeof o.body === "string" ? JSON.parse(o.body) : o.body });
      const r = await net.route(path, o);
      return { ok: r.ok ?? true, status: r.status ?? (r.ok === false ? 500 : 200), json: async () => r.body };
    },
  };
  return net;
}
/** A reply that is held until the test opens it. */
function gate<T = Reply>() {
  let open!: (v: T) => void;
  const promise = new Promise<T>(r => { open = r; });
  return { promise, open };
}

/** The chat store on its own, its deps driven directly (what boot() injects, with the fetch and toast under test). */
async function chatStore() {
  const { createChatStore } = await storeMod();
  await stringsMod();
  const { t } = await i18nMod();
  const net = fakeNet();
  const toasts: string[] = [];
  const store = createChatStore({ fetch: net.fetch, toast: (m: string) => { toasts.push(m); }, announce: () => {}, t, setTimeout: () => 0 });
  store.setCurrent("w");
  return { store, net, toasts };
}

describe("chat-thread.js renders message text only through the renderer", () => {
  it("imports the renderer before anything that uses it, and never writes message text as markup", async () => {
    const thread = readFileSync(join(process.cwd(), "src", "ui", "shared", "chat-thread.js"), "utf8");
    expect(thread.match(/^import .*$/m)?.[0]).toContain("./chat-render.js");
    // HTML cards (#1306) only for a message the server marked agent — never from sender or text.
    // #1630: the same rule, written as a flag; the emoji lookup is the page's own (never message text).
    // #2053: through the memo, with the same arguments (cards from the role; the page's own emoji and mention lookups).
    // M-3092: + a Hub room's mention labels. + the task cards a person's message or an agent's reply names (role "user" or "agent" only; HTML cards stay the agent's alone).
    // M-4849 W2-10: opts.mentionLabels?.() is hoisted once per render pass and threaded into msgHtml/outgoingHtml.
    expect(thread).toContain("const mentionLabels = opts.mentionLabels?.();");
    expect(thread).toContain("const html = msgHtml(x, mentionLabels);");
    expect(thread).toContain("if (x.outgoing) return outgoingHtml(x, mentionLabels);");
    expect(thread).toContain('renderedMarkdown(x.text, x.role === "agent", opts.emojis, opts.mentions, mentionLabels, x.role === "user" || x.role === "agent" ? opts.taskRefs : undefined)');
    expect(thread).toContain("R().renderMarkdown(src, { htmlCards: cards, emojis, mentions })");
    for (const file of [join("shared", "chat-thread.js"), "chat-store.js", "panel-chat.js", join("shared", "chat-composer.js")]) {
      const src = readFileSync(join(process.cwd(), "src", "ui", file), "utf8");
      expect(src, file).not.toMatch(/innerHTML\s*=\s*[^;]*x\.text(?!\))/);
      expect(src, file).not.toContain("${esc(x.text)}");
    }
  });

  it("a message that holds markup shows as text: no element is made from it", async () => {
      const { createThread } = await threadMod();
    const p = installDom();
    try {
      const list = p.document.createElement("div");
      const scroller = p.document.createElement("div");
      const thread = createThread(list, scroller, {
        t: (k: string) => k, tf: (k: string) => k, isUser: () => false, onJump: () => {}, onEmpty: () => {},
        setPreviewOptIn: () => {}, copyText: async () => true, download: () => {}, toggleWrap: () => {},
      });
      thread.render([{ boot: "b", id: 1, instance: "w", sender: "agent", text: '<img src=x onerror="alert(1)"> and <b>bold</b>', ts: "" }]);
      expect(list.querySelectorAll("img")).toHaveLength(0);
      expect(list.querySelectorAll("b")).toHaveLength(0);
      expect(list.textContent).toContain('<img src=x onerror="alert(1)"> and <b>bold</b>');
      thread.dispose();
    } finally { p.restore(); }
  });
});

describe("chat page: the composer and the history", () => {
  it("the composer is a multi-line textarea, keys go through composerKey, and a chat's history is asked for when it opens", () => {
    const panel = readFileSync(join(process.cwd(), "src", "ui", "panel-chat.js"), "utf8");
    // Hub PR A (#3226): the box itself is drawn by the shared composer row, which panel-chat renders.
    const composer = readFileSync(join(process.cwd(), "src", "ui", "shared", "chat-composer.js"), "utf8");
    expect(panel).toContain("<${ComposerInput} inputRef=${input}");
    expect(composer).toMatch(/<textarea id=\$\{ids\.msgIn \|\| "msgIn"\}/);
    expect(composer).not.toMatch(/<input id="msgIn"/);
    expect(panel).toContain("R().composerKey(e, { touch: touchScreen(), steer: true })");
    expect(panel).toContain("store.openHistory(name, lease, ac?.signal)");   // #2188: aborted when the chat is left before it answers
    const store = readFileSync(join(process.cwd(), "src", "ui", "chat-store.js"), "utf8");
    expect(store).toContain("R().mergeMessages(");
  });

  it("the history of a chat is read once per page: opening it again asks nothing, and the reply is merged in", async () => {
    const { store, net } = await chatStore();
    const h = new WebChatHistory({ boot: "b1" });
    h.record(msg("w", "one")); h.record(msg("w", "two"));
    net.route = async (path) => ({ body: JSON.parse(call(path, ctxWith(h)).res.body) });
    await store.openHistory("w");
    expect(net.calls.map(c => c.path)).toEqual(["/ui/history?instance=w&limit=200"]);
    expect(store.state.msgs.w.map((m: { text: string }) => m.text)).toEqual(["one", "two"]);
    expect(await store.openHistory("w")).toBe(false);
    expect(net.calls).toHaveLength(1);
  });

  it("a send shows as its own bubble in the thread (the server's rows, then the pending ones); its Retry and Delete are the bubble's", () => {
    const store = readFileSync(join(process.cwd(), "src", "ui", "chat-store.js"), "utf8");
    // A send never writes into a composer: the composer is emptied when it goes, and a failed text stays in its bubble —
    // back in the composer only by the person's Put back (putBackOutgoing, the one writer).
    const sendFn = store.slice(store.indexOf("  function send(target, opts = {}) {"), store.indexOf("  /** Take this chat's waiting sends"));
    const putBack = store.slice(store.indexOf("  function putBackOutgoing("), store.indexOf("  function addFiles("));
    expect([sendFn.match(/s\.drafts\[target\] = [^;]+;/g), /s\.drafts\[target\] = (txt|e\.text)/.test(store.replace(putBack, "")), /s\.drafts\[target\] = e\.text/.test(putBack)])
      .toEqual([['s.drafts[target] = "";'], false, true]);
    const panel = readFileSync(join(process.cwd(), "src", "ui", "panel-chat.js"), "utf8");
    expect(panel).not.toMatch(/store\.state\.msgs\[name\] \|\| \[\]\)\)?;?\s*$|thread\.render\(store\.state\.msgs/m);
    expect(panel).toContain("retryOutgoing: (clientId) => store.retryOutgoing(name, clientId)");
    expect(panel).toContain("deleteOutgoing: (clientId) => store.deleteOutgoing(name, clientId)");
    expect(panel).toContain("putBackOutgoing: (clientId) => { recordEdit(composerField(name)); store.putBackOutgoing(name, clientId); }");
  });
});

// ── the chat store, driven directly: failed sends ──────────────────────────────────────────────────────────────

describe("chat store: a failed send (chat-store.js, driven directly)", () => {
  const bubbles = (store: any, name: string) => (store.state.outgoing[name] || []).map((e: any) => [e.text, e.outgoing.state]);
  it("the plain failure: the text stays, in its own bubble marked failed; the composer is not refilled behind the person's back", async () => {
    const { store, net, toasts } = await chatStore();
    const reply = gate();
    net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    store.setDraft("w", "hello");
    const send = store.send("w");
    expect([store.state.drafts.w, bubbles(store, "w")]).toEqual(["", [["hello", "sending"]]]);
    reply.open({ body: { error: "offline" } });
    await send;
    expect([store.state.drafts.w, bubbles(store, "w"), store.state.outgoing.w[0].outgoing.error]).toEqual(["", [["hello", "failed"]], "offline"]);
    expect(toasts).toEqual(["offline"]);
    const sent = net.calls.at(-1)!;
    expect([sent.path, sent.body]).toEqual(["/ui/send", { instance: "w", message: "hello", clientId: store.state.outgoing.w[0].clientId }]);
  });

  it("a new draft typed meanwhile is kept; the failed text is kept beside it, in its bubble, not lost", async () => {
    const { store, net } = await chatStore();
    const reply = gate();
    net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    store.setDraft("w", "failed first");
    const send = store.send("w");
    store.setDraft("w", "new draft");
    reply.open({ body: { error: "offline" } });
    await send;
    expect([store.state.drafts.w, bubbles(store, "w")]).toEqual(["new draft", [["failed first", "failed"]]]);
  });

  it("the view was re-rendered meanwhile (the chat left and came back): the failed text is still there, in its bubble", async () => {
    const { store, net } = await chatStore();
    const reply = gate();
    net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    store.setDraft("w", "failed first");
    const send = store.send("w");
    store.setCurrent(null);
    store.setCurrent("w");
    reply.open({ body: { error: "offline" } });
    await send;
    expect(bubbles(store, "w")).toEqual([["failed first", "failed"]]);
  });

  it("another chat was opened meanwhile: nothing goes into ITS composer or thread; the bubble stays with the chat it was sent to", async () => {
    const { store, net } = await chatStore();
    const reply = gate();
    net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    store.setDraft("w", "for w");
    const send = store.send("w");
    store.setCurrent("x");
    reply.open({ body: { error: "offline" } });
    await send;
    expect([store.state.drafts.x ?? "", bubbles(store, "x"), bubbles(store, "w")]).toEqual(["", [], [["for w", "failed"]]]);
  });

  it("a successful send says nothing; it shows as sent until the server's copy replaces it (by messageId)", async () => {
    const { store, net, toasts } = await chatStore();
    const reply = gate();
    net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    store.setDraft("w", "ok");
    const send = store.send("w");
    reply.open({ body: { sent: true, messageId: "m-ok" } });
    await send;
    expect([store.state.drafts.w, bubbles(store, "w"), toasts]).toEqual(["", [["ok", "sent"]], []]);
    store.ingest({ instance: "w", boot: "b1", id: 1, sender: "Ann", role: "user", text: "ok", ts: "2026-10-22T00:00:00Z", messageId: "m-ok" });
    expect([bubbles(store, "w"), store.threadRows("w").map((m: any) => m.text)]).toEqual([[], ["ok"]]);
  });
});

// ── the live path: app-stream.js feeding the chat store, as boot() wires it ─────────────────────────────────────

/** A stream in "full" mode over a fake EventSource and fake timers, with the chat store attached as boot() does. */
async function liveChat(route: (url: string) => unknown) {
  const { createChatStore } = await storeMod();
  const { createStream } = await streamMod();
  await stringsMod();
  const { t } = await i18nMod();
  const sse: Record<string, (e: { data: string; lastEventId?: string }) => void> = {};
  const fetched: string[] = [];
  const timers: Array<() => void> = [];
  const live = { route };
  const get = async (url: string) => { fetched.push(url); const body = live.route(url); return { ok: true, status: 200, json: async () => body }; };
  const env = {
    fetch: get,
    EventSource: class { onerror: unknown = null; addEventListener(k: string, f: (e: { data: string; lastEventId?: string }) => void) { sse[k] = f; } close() {} },
    setTimeout: (f: () => void) => { timers.push(f); return timers.length; }, clearTimeout() {},
    setInterval: (f: () => void) => { timers.push(f); return timers.length; }, clearInterval() {},
  };
  const stream = createStream({ mode: "full", transport: "sse", env });
  const store = createChatStore({ fetch: get, toast: () => {}, announce: () => {}, t, setTimeout: () => 0 });
  store.attach(stream);
  store.setCurrent("w");
  stream.start();
  return { store, stream, sse, fetched, live };
}

describe("chat store on the live stream (app-stream.js → chat-store.js)", () => {
  it("the stream's message handler keeps a new boot's message that reuses an old id, and still dedupes a repeat", async () => {
    const { store, sse } = await liveChat(() => ({}));
    const before = new WebChatHistory({ boot: "aaa" }).record({ instance: "w", sender: "s", text: "before restart", ts: "2026-10-05T01:00:00Z" });
    const after = new WebChatHistory({ boot: "bbb" }).record({ instance: "w", sender: "s", text: "after restart", ts: "2026-10-05T02:00:00Z" });
    expect(before.id).toBe(after.id);
    sse.message!({ data: JSON.stringify(before) });
    sse.message!({ data: JSON.stringify(after) });
    sse.message!({ data: JSON.stringify(after) });
    expect(store.state.msgs.w.map((m: { text: string }) => m.text)).toEqual(["before restart", "after restart"]);
  });

  it("first fallback with ZERO stream messages: a message that arrived while the stream was silent is not skipped (#1251 review)", async () => {
    // The real /ui/history and /ui/poll handlers over one real history. The stream only ever sent a status frame — no
    // message event, so the page has no cursor of its own: the first poll asks from the start.
    const h = new WebChatHistory({ boot: "b1" });
    const ctx = { ...ctxWith(h), getUiStatus: () => ({ instances: [], uptime: 1 }) } as unknown as WebApiContext;
    const viaHandler = (url: string) => JSON.parse(call(url, ctx).res.body);
    const { store, stream, sse, fetched } = await liveChat(viaHandler);
    h.record(msg("w", "one"));
    sse.status!({ data: JSON.stringify({ instances: [], uptime: 1 }) });
    // The chat is opened: its history is read through the real handler — "one".
    await store.openHistory("w");
    expect(store.state.msgs.w.map((m: { text: string }) => m.text)).toEqual(["one"]);
    // The stream goes quiet; meanwhile "two" is said. Then the first poll.
    h.record(msg("w", "two"));
    await stream._pollOnce();
    expect(fetched.at(-1)).toBe("/ui/poll?after=");
    expect(store.state.msgs.w.map((m: { text: string }) => m.text), "two is shown, one is not doubled").toEqual(["one", "two"]);
    // From the poll's cursor on, polling goes on as usual.
    h.record(msg("w", "three"));
    await stream._pollOnce();
    // S-354: with the tick cursor the first poll handed out (no tick has moved yet).
    expect(fetched.at(-1)).toBe("/ui/poll?after=b1-2&ticks=b1-0");
    expect(store.state.msgs.w.map((m: { text: string }) => m.text)).toEqual(["one", "two", "three"]);
    expect(sse.message, "no stream message was ever delivered").toBeDefined();
  });

  it("#1266: a reply's buttons that ended after the page saw the reply reach a polling page (the public link)", async () => {
    const h = new WebChatHistory({ boot: "b1" });
    const ctx = { ...ctxWith(h), getUiStatus: () => ({ instances: [], uptime: 1 }) } as unknown as WebApiContext;
    const viaHandler = (url: string) => JSON.parse(call(url, ctx).res.body);
    const { store, stream, sse } = await liveChat(viaHandler);
    const id = "e".repeat(32);
    h.record({ instance: "w", sender: "w", role: "agent", text: "Deploy?", ts: "t1", buttons: { id, labels: ["Deploy", "Wait"], state: "open" } });
    sse.status!({ data: JSON.stringify({ instances: [], uptime: 1 }) });
    await stream._pollOnce();
    expect(store.state.msgs.w[0].buttons.state).toBe("open");
    // Chosen on Discord: only the history changes — the message is not sent again.
    h.updateButtons("w", { id, labels: ["Deploy", "Wait"], state: "chosen", chosen: 1, by: "alice" });
    await stream._pollOnce();
    expect(store.state.msgs.w[0].buttons).toEqual({ id, labels: ["Deploy", "Wait"], state: "chosen", chosen: 1, by: "alice" });
  });

  it("polling uses the stream's cursor, and a message seen on both paths shows once", async () => {
    const h = new WebChatHistory({ boot: "b1" });
    const one = h.record({ instance: "w", sender: "agent", text: "one", ts: "t1" });
    const two = h.record({ instance: "w", sender: "agent", text: "two", ts: "t2" });
    const { store, stream, sse, fetched, live } = await liveChat(() => ({}));
    // The stream delivers "one" with its cursor, then goes quiet.
    sse.message!({ data: JSON.stringify(one), lastEventId: h.cursorOf(one) });
    // The poll asks from exactly there, and gets "one" again (a replay) plus "two".
    live.route = () => ({ status: { instances: [], uptime: 1 }, messages: [one, two], cursor: "b1-2" });
    await stream._pollOnce();
    expect(fetched.at(-1)).toBe("/ui/poll?after=b1-1");
    expect(store.state.msgs.w.map((m: { text: string }) => m.text)).toEqual(["one", "two"]);
    // The stream comes back with "two" (already shown by the poll): still once.
    sse.message!({ data: JSON.stringify(two), lastEventId: h.cursorOf(two) });
    expect(store.state.msgs.w.map((m: { text: string }) => m.text)).toEqual(["one", "two"]);
    await stream._pollOnce();
    expect(fetched.at(-1)).toBe("/ui/poll?after=b1-2");
  });
});

// ── the composer, mounted: busy, Send and Stop reply ───────────────────────────────────────────────────────────

/** The app as boot() leaves it: the chat store on a stream (not started: the composer needs no transport), the app's
 *  status frame for the instances, and <ChatPanel> mounted on a route. Each test uses its own instance name. */
let app: { p: AppPage; chat: Served; net: ReturnType<typeof fakeNet>; toasts: string[]; mount: (name: string) => Promise<void>; setExec: (name: string, state: string) => void; ChatPanel: unknown; h: unknown; instances: Set<string> } | null = null;
async function bootApp() {
  const p = page({ storage: { agend_tour_done: "1" } });
  const { boot, ChatPanel } = await panelMod();
  const { createStream } = await streamMod();
  const { applyActivity, applyStatus } = await appStoreMod();
  const net = fakeNet();
  const toasts: string[] = [];
  const chat = boot({ stream: createStream({ mode: "view" }), deps: { fetch: net.fetch, toast: (m: string) => { toasts.push(m); } } });
  const instances = new Set<string>();
  const execOf: Record<string, string> = {};
  // Every status frame carries each instance's execution state, as the server's does.
  const setInstances = () => applyStatus({ instances: [...instances].map(name => ({ name, status: "running", state: "idle", execution_state: execOf[name] ?? "idle" })), uptime: 1 });
  const mount = async (name: string) => {
    instances.add(name); setInstances();
    await p.mount(h(ChatPanel, { route: { instance: name }, navKey: name }));
  };
  // The app's two consumers of the activity frame: the store (the thread's working line) and the app store (the composer's buttons).
  const setExec = (name: string, state: string) => { execOf[name] = state; applyActivity({ instance: name, state }); chat.applyActivity({ instance: name, state }); };
  app = { p, chat, net, toasts, mount, setExec, ChatPanel, h, instances };
  return app;
}

describe("the composer (panel-chat.js, mounted)", () => {
  let a: NonNullable<typeof app>;
  beforeAll(async () => { a = (await bootApp())!; });
  afterAll(async () => { await a.p.unmount(); a.p.restore(); });
  const $ = (id: string) => a.p.document.getElementById(id)!;
  const buttonNamed = (text: string) => a.p.document.querySelectorAll("button").find(b => b.textContent === text)!;
  // M-2904: Stop is in the working bar (never in the composer row), and Send never leaves it (disabled with nothing to send).
  const shown = () => { const stop = a.p.document.getElementById("stopBtn"); return { stop: !!stop && !stop.hidden, send: !$("sendBtn").hidden }; };
  const type = async (text: string) => { const ta = $("msgIn"); ta.value = text; fire(ta, "input"); await settle(); };

  const bubble = () => a.p.document.querySelector(".thread .msg.out");
  const bubbleText = () => bubble()?.querySelector(".md")?.textContent ?? null;
  const act = (name: string) => bubble()!.querySelector(`[data-act="${name}"]`) as any;

  it("busy, a text-only send: its bubble shows at once (sending), then failed with Retry and Delete; the composer stays free", async () => {
    const name = "busy-text";
    await a.mount(name);
    a.setExec(name, "working");
    await settle();
    await type("hello");
    expect(shown()).toEqual({ stop: true, send: true });
    const reply = gate();
    a.net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    $("sendBtn").click();
    await settle();
    expect($("stopBtn").textContent, "the working bar's Stop is named Stop reply").toBe("Stop reply");
    expect(shown(), "sent: the composer is empty — Stop in the working bar, Send stays (disabled)").toEqual({ stop: true, send: true });
    expect(($("sendBtn") as any).disabled).toBe(true);
    expect([bubbleText(), bubble()!.className, bubble()!.querySelector(".out-state")?.textContent]).toEqual(["hello", "msg user out out-sending", "Sending…"]);
    reply.open({ body: { error: "instance is busy" } });
    await settle(6);
    expect([bubbleText(), bubble()!.className, bubble()!.querySelector(".out-error")!.textContent, act("retryOut").textContent, act("deleteOut").textContent])
      .toEqual(["hello", "msg user out out-failed", "Not sent: instance is busy", "Retry send", "Delete"]);
    expect([$("msgIn").value, shown(), ($("sendBtn") as any).disabled]).toEqual(["", { stop: true, send: true }, true]);
    a.net.route = async (path) => (path === "/ui/send" ? { body: { sent: true, messageId: "m-again" } } : { body: {} });
    act("retryOut").click();
    await settle(6);
    expect(bubble()!.className, "sent: shown as sent until the server's copy replaces it").toBe("msg user out out-sent");
  });

  it("the chat left before the answer came: its failed bubble is there when the person comes back; Delete lets it go", async () => {
    const name = "busy-put";
    await a.mount(name);
    a.setExec(name, "working");
    await settle();
    await type("kept for later");
    const reply = gate();
    a.net.route = async (path) => (path === "/ui/send" ? reply.promise : { body: {} });
    $("sendBtn").click();
    await settle();
    await a.p.unmount();
    reply.open({ body: { error: "instance is busy" } });
    await settle(6);
    await a.mount(name);
    await settle(2);
    expect([bubbleText(), bubble()!.className]).toEqual(["kept for later", "msg user out out-failed"]);
    act("deleteOut").click();
    await settle(2);
    expect([bubble(), a.chat.state.outgoing[name]]).toEqual([null, []]);
  });

  it("files: each shows in the bubble with its own state; a failed upload marks that file, and Retry uploads it again", async () => {
    const name = "busy-files";
    await a.mount(name);
    a.setExec(name, "working");
    await settle();
    a.net.route = async (path) => (path.startsWith("/ui/upload") ? { ok: false, body: {} } : { body: {} });
    a.chat.addFiles(name, [{ name: "a.txt", size: 3, type: "text/plain" }]);
    await settle();
    await type("with a file");
    $("sendBtn").click();
    await settle(6);
    const file = () => bubble()!.querySelector(".out-file") as any;
    expect([a.chat.state.pendingFiles[name], $("msgIn").value, bubbleText(), file().querySelector(".out-name").textContent, file().dataset.state, file().querySelector(".out-pct").textContent])
      .toEqual([[], "", "with a file", "a.txt", "failed", "failed"]);
    a.net.route = async (path) => (path.startsWith("/ui/upload") ? { body: { id: "f".repeat(32) } } : path === "/ui/send" ? { body: { sent: true, messageId: "m-file" } } : { body: {} });
    act("retryOut").click();
    await settle(6);
    const sent = a.net.calls.filter((c: any) => c.path === "/ui/send").at(-1)!;
    expect([bubble()!.className, sent.body.attachments, sent.body.message]).toEqual(["msg user out out-sent", ["f".repeat(32)], "with a file"]);
  });
});
