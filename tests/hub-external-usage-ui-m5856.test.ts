/** M-5856: Administration → This Hub → External addresses usage monitoring panel (EN + zh-TW, cap form, spikes, old-tab safety). */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let ui: any, words: any;
const pages: AppPage[] = [];
const NOW = Date.UTC(2026, 11, 29, 16, 0);

beforeAll(async () => {
  const p = page();
  ui = await import("/ui/js/hub-external-usage.js" as string);
  words = await import("/assets/app-i18n.js" as string);
  p.restore();
});

afterEach(async () => {
  for (const p of pages.splice(0).reverse()) { await p.unmount(); p.restore(); }
  vi.restoreAllMocks();
});

const SAMPLE = {
  ok: true,
  generatedAt: NOW,
  capPerHour: 60,
  codesSent1h: 12,
  externalSendsPaused: false,
  pausedUntil: null,
  canEditCap: true,
  activeSpikes: [],
  addresses: [
    {
      origin: "https://hub.example.org",
      gated: true,
      last1h: { codesSent: 12, codesVerified: 9, codesFailed: 2, unknownNames: 4, rateLimited: 1, newBrowsers: 9, signIns: 14 },
      last24h: { codesSent: 31, codesVerified: 27, codesFailed: 5, unknownNames: 11, rateLimited: 3, newBrowsers: 24, signIns: 58 },
      topNetworks1h: [{ network: "203.0.113.0/24", count: 18 }, { network: "2001:db8:1:2::/64", count: 6 }],
      topNetworks24h: [{ network: "203.0.113.0/24", count: 55 }, { network: "198.51.100.0/24", count: 21 }],
      activeSpikes: [],
    },
  ],
};

async function mount(answer: any, language = "en", saveResult?: any) {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: language } });
  pages.push(p);
  words.setLang(language, { store: false });
  const client = {
    externalUsage: vi.fn(async () => answer),
    saveExternalCodeCap: vi.fn(async (_scope: string, capPerHour: number) => saveResult ?? { ...answer, capPerHour }),
  };
  await p.mount(h(ui.HubExternalUsage, { client, scope: "csrf-1" }));
  await settle(10);
  return { p, client, text: () => p.root.textContent ?? "" };
}

it("renders 1h and 24h counts, top /24 and /64 networks, and cap meter in English", async () => {
  const f = await mount(SAMPLE, "en");
  expect(f.client.externalUsage).toHaveBeenCalledWith("csrf-1");
  const text = f.text();
  for (const needle of [
    "External address activity", "hub.example.org", "Email verification on",
    "External verification codes sent in the last hour: 12 / 60",
    "Codes sent", "Verified", "Failed", "Unknown names", "Rate-limited", "New browsers", "Sign-ins",
    "203.0.113.0/24", "2001:db8:1:2::/64", "198.51.100.0/24",
  ]) expect(text, needle).toContain(needle);
  expect(text).not.toContain("hubExternalUsage.");
});

it("renders Traditional Chinese cleanly with zero raw keys", async () => {
  const f = await mount(SAMPLE, "zh-TW");
  const text = f.text();
  for (const needle of [
    "外部位址使用狀況", "已開啟電子郵件驗證", "過去 1 小時已寄出的外部驗證碼：12 / 60",
    "寄出的驗證碼", "驗證成功", "失敗", "查無此帳號", "被限速", "新登記的瀏覽器", "登入次數",
    "主要來源網段（過去 1 小時）", "203.0.113.0/24",
  ]) expect(text, needle).toContain(needle);
  expect(text).not.toContain("/24 或 /64");
  expect(text).not.toContain("hubExternalUsage.");
});

it("shows active spike alerts without duplicating the pause line when the Hub-wide cap is hit", async () => {
  const paused = {
    ...SAMPLE,
    codesSent1h: 60,
    externalSendsPaused: true,
    pausedUntil: NOW + 25 * 60_000,
    activeSpikes: [
      { origin: "", kind: "cap_hit", count1h: 60, threshold: 60, capPerHour: 60, at: NOW },
      { origin: "https://hub.example.org", kind: "unknown_names", count1h: 24, threshold: 20, at: NOW },
      { origin: "https://hub.example.org", kind: "rate_limited", count1h: 12, threshold: 10, at: NOW },
    ],
  };
  const f = await mount(paused, "en");
  const alert = f.p.root.querySelector(".hub-ext-alert");
  expect(alert).not.toBeNull();
  expect(alert!.className).toContain("lbar");
  expect(alert!.textContent).toContain("Hub-wide limit reached (60/hour): external code emails are paused. If this is expected, raise the limit below.");
  expect(alert!.textContent).not.toContain("External verification-code emails are paused until");
  expect(alert!.textContent).toContain("hub.example.org: 24 requests named no account in the last hour.");
  expect(alert!.textContent).toContain("consider a rate-limit rule at your tunnel or proxy.");
  expect(f.p.root.querySelector(".u-fill.crit")).not.toBeNull();
});

it("omits all-zero rows and shows No external activity yet when every counter is zero", async () => {
  const zero = { codesSent: 0, codesVerified: 0, codesFailed: 0, unknownNames: 0, rateLimited: 0, newBrowsers: 0, signIns: 0 };
  const sparse = {
    ...SAMPLE,
    addresses: [
      { origin: "https://portal.example.org", gated: false, last1h: { ...zero, signIns: 3 }, last24h: { ...zero, signIns: 9 }, topNetworks1h: [], topNetworks24h: [], activeSpikes: [] },
      { origin: "https://idle.example.org", gated: true, last1h: zero, last24h: zero, topNetworks1h: [], topNetworks24h: [], activeSpikes: [] },
    ],
  };
  const f = await mount(sparse, "en");
  const portal = f.p.root.querySelector('[data-origin="https://portal.example.org"]')!;
  expect(portal.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(portal.textContent).toContain("Sign-ins");
  expect(portal.textContent).not.toContain("Codes sent");
  const idle = f.p.root.querySelector('[data-origin="https://idle.example.org"]')!;
  expect(idle.querySelector("table")).toBeNull();
  expect(idle.textContent).toContain("No external activity yet");
});

it("validates and saves the Hub-wide hourly cap", async () => {
  const f = await mount(SAMPLE, "en");
  const input = f.p.root.querySelector("#hub-ext-cap-input") as any;
  const form = f.p.root.querySelector(".hub-ext-cap-form") as any;
  input.value = "120";
  fire(input, "input");
  await settle(10);
  fire(form, "submit");
  await settle(10);
  expect(f.client.saveExternalCodeCap).toHaveBeenCalledWith("csrf-1", 120);
  expect(f.text()).toContain("Limit saved (120/hour).");
});

it("handles empty and failed states cleanly and keeps styles in shared app.css", async () => {
  expect((await mount({ ...SAMPLE, addresses: [] })).text()).toContain("No external address is configured.");
  expect((await mount({ ok: false, status: 503 })).text()).toContain("Couldn't load external-address usage.");
  const css = readFileSync(new URL("../src/ui/shared/app.css", import.meta.url), "utf8");
  expect(css).toContain(".hub-ext-table");
  expect(css).toContain(".hub-ext-cap-form");
});
