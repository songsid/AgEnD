import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let HubEmailAdmin: (props: { client: unknown; scope: string }) => unknown;
let setLang: (locale: "en" | "zh-TW", options: { store: boolean }) => void;
let mounted: AppPage | undefined;
beforeAll(async () => {
  const setup = page();
  try {
    ({ HubEmailAdmin } = await import("/ui/js/hub-email.js"));
    ({ setLang } = await import("/assets/app-i18n.js"));
  } finally {
    setup.restore();
  }
});
afterEach(async () => {
  await mounted?.unmount();
  mounted?.restore();
  mounted = undefined;
  setLang("en", { store: false });
});

const settings = { ok: true, enabled: true, host: "smtp.example.test", port: 25, security: "starttls", user: "", sender: "hub@example.test" };
const lastSentAt = Date.UTC(2026, 6, 8, 12);
const badAt = Date.UTC(2026, 6, 8, 13);

it.each([
  { lang: "en", record: "Email activity", sent: "Sent in the last 7 days", button: "Send test email", failure: "The SMTP server didn’t accept the email." },
  { lang: "zh-TW", record: "電子郵件寄送紀錄", sent: "最近 7 天寄送數量", button: "寄送測試郵件", failure: "SMTP 伺服器未接受郵件。" },
] as const)("shows the localized delivery summary and refreshes it after a test ($lang)", async ({ lang, record, sent, button, failure }) => {
  const p = mounted = page({ url: "https://hub.example.test/ui/hub/admin" });
  setLang(lang, { store: false });
  const emailAdmin = vi.fn()
    .mockResolvedValueOnce({ ...settings, activity: { lastSentAt: null, lastFailure: null, sentLast7Days: { mention: 1, direct: 2, answer: 3, test: 0 } } })
    .mockResolvedValueOnce({ ...settings, activity: { lastSentAt, lastFailure: { reason: "relay", at: badAt }, sentLast7Days: { mention: 1, direct: 2, answer: 3, test: 3 } } });
  const testEmailAdmin = vi.fn(async () => ({ ok: true }));
  await p.mount(h(HubEmailAdmin, { client: { emailAdmin, testEmailAdmin }, scope: "session" }));
  await settle(20);
  expect(p.root.querySelector("h4").textContent).toBe(record);
  expect(p.root.querySelector("h5").textContent).toBe(sent);
  const counts = () => Array.from(p.root.querySelectorAll("dl")[1].querySelectorAll("dd"), (node: HTMLElement) => node.textContent);
  expect(counts()).toEqual(["1", "2", "3", "0"]);
  expect(p.root.querySelectorAll("time")).toHaveLength(0);
  const send = [...p.root.querySelectorAll("button")].find(b => b.textContent === button);
  expect(send).toBeDefined();
  fire(send, "click");
  await settle(20);
  expect(testEmailAdmin).toHaveBeenCalledExactlyOnceWith("session");
  expect(emailAdmin).toHaveBeenCalledTimes(2);
  expect(counts()).toEqual(["1", "2", "3", "3"]);
  expect(p.root.textContent).toContain(failure);
  expect(Array.from(p.root.querySelectorAll("time"), (node: HTMLElement) => node.getAttribute("datetime")))
    .toEqual([new Date(lastSentAt).toISOString(), new Date(badAt).toISOString()]);
});

it("loads SMTP settings from a retained server response without the activity field", async () => {
  const p = mounted = page();
  await p.mount(h(HubEmailAdmin, { client: { emailAdmin: async () => settings }, scope: "session" }));
  await settle(20);
  expect(p.root.querySelector("#hub-email-host").value).toBe("smtp.example.test");
  expect(p.root.querySelector("#hub-email-activity-title")).toBeNull();
});

it.each(["en", "zh-TW"] as const)("shows and saves the Hub notification language in %s", async locale => {
  const p = mounted = page();
  setLang(locale, { store: false });
  const emailAdmin = async () => ({ ...settings, language: "en", senderName: "", defaultSenderName: "Studio (AgEnD Hub)" });
  const saveEmailAdmin = vi.fn(async (_scope, value) => ({ ...value, ok: true }));
  await p.mount(h(HubEmailAdmin, { client: { emailAdmin, saveEmailAdmin }, scope: "session" }));
  await settle(20);
  const name = p.root.querySelector("#hub-email-senderName");
  expect(p.root.textContent).toContain(locale === "en" ? "Sender display name" : "寄件者顯示名稱");
  expect(name.getAttribute("placeholder")).toBe("Studio (AgEnD Hub)");
  name.value = " Studio Notices ";
  fire(name, "input");
  await settle(20);
  const select = p.root.querySelector("#hub-email-language");
  expect(select?.value).toBe("en");
  expect(select.querySelectorAll("option")).toHaveLength(3);
  expect(select.textContent).toContain(locale === "en" ? "Always Traditional Chinese" : "一律使用繁體中文");
  select.value = "zh-TW";
  fire(select, "change");
  await settle(20);
  fire(p.root.querySelector("form"), "submit");
  await settle(20);
  const { ok, ...config } = settings;
  expect(saveEmailAdmin).toHaveBeenCalledWith("session", { ...config, language: "zh-TW", senderName: "Studio Notices" });
});
