import { expect, it } from "vitest";
import { renderNotice } from "../src/hub/email/notice.js";

const hub = { name: "Studio Hub", webOrigin: "https://hub.example.test" };
const mention = { kind: "mention", who: "Sam", place: "Art", room_id: "art", grant_id: null } as const;
const direct = { kind: "direct", who: "Atlas", place: "Atlas", room_id: "dm", grant_id: "grant" } as const;
const answer = { ...mention, kind: "answer" } as const;

for (const lang of ["en", "zh-TW"] as const) {
  for (const [label, events] of Object.entries({
    mention: [mention], direct: [direct], answer: [answer], directAnswer: [{ ...direct, kind: "answer" as const }],
    oneRoom: [mention, answer], digest: [direct, mention, answer], test: [],
  })) {
    it(`renders ${label} in ${lang}`, () => {
      const links = events.map(({ kind }) => ({ kind, token: "fixture-" + kind }));
      const notice = renderNotice(hub, lang, events, links);
      expect(notice).toMatchSnapshot();
      const target = hub.webOrigin + "/ui/hub" + (label === "digest" || !events.length ? "" : "?room=" + events[0]!.room_id);
      expect(notice.text).toContain(target);
      expect(notice.html).toContain(`href="${target}"`);
      expect(notice.html).toContain(`<a href="${hub.webOrigin}">${hub.webOrigin}</a>`);
      expect(notice.html).not.toMatch(/<(?:img|style|script|link|iframe)|url\(/i);
    });
  }
}

it("escapes all headings and details and confines every link to the configured origin", () => {
  const attack = '"><img src=x> & <a href="https://elsewhere.test">\r\n';
  const { html, subject } = renderNotice({ ...hub, name: attack }, "en",
    [{ ...mention, who: attack, place: attack, room_id: "//elsewhere.test" }], [{ kind: "mention", token: "test" }]);
  expect(subject).not.toMatch(/[\r\n]/);
  expect(html).toContain("&quot;&gt;&lt;img src=x&gt; &amp;");
  expect(html).not.toContain("<img");
  expect([...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(m => new URL(m[1]!).origin)).toEqual([hub.webOrigin, hub.webOrigin, hub.webOrigin]);
});

it("escapes both member names and room titles in a multi-chat digest", () => {
  const markup = '<a href="https://elsewhere.test">open</a>';
  const { html } = renderNotice(hub, "en", [{ ...mention, who: markup }, { ...answer, place: markup, room_id: "other" }], []);
  const escaped = "&lt;a href=&quot;https://elsewhere.test&quot;&gt;open&lt;/a&gt;";
  expect(html).toContain(`Mention · ${escaped} · Art`);
  expect(html).toContain(`Answer to your question · Sam · ${escaped}`);
  expect(html).not.toContain(markup);
});

it("flattens and bounds each digest field independently in both alternatives", () => {
  const who = "A\n" + "x".repeat(198), place = "B\r" + "y".repeat(198);
  const { html, text } = renderNotice(hub, "en", [{ ...mention, who, place }, direct], []);
  const row = `Mention · A ${"x".repeat(158)} · B ${"y".repeat(158)}`;
  expect(text.split("\n")).toContain(row);
  expect(html).toContain(`>${row}</p>`);
});

it("removes bidi controls from subjects and both bodies", () => {
  const event = { ...mention, who: "Al\u202Eex", place: "Game\u2066Art" };
  for (const events of [[event], [event, direct]]) {
    const { subject, text, html } = renderNotice(hub, "en", events, []);
    for (const part of [subject, text, html]) expect(part).not.toMatch(/[\u202e\u2066]/);
  }
});
