import { register, t } from "/assets/app-i18n.js";

register("hubEmail", {
  en: {
    save: "Save",
    title: "Email", personal: "Email notifications", enabled: "Send email notifications", host: "SMTP server",
    port: "Port", security: "Connection security", starttls: "STARTTLS if offered (default)", required: "Require STARTTLS",
    tls: "TLS from the start", none: "None", user: "Username (optional)", password: "Password",
    savedPassword: "Leave blank to keep the saved password", sender: "Sender address", test: "Send test email",
    testHint: "The test uses the saved settings and your directory email address.",
    skipped: "Skipped without a directory address: {0}", saved: "Saved.", sent: "Test email sent.",
    failed: "Couldn’t save these settings. Check the values and try again.", unavailable: "Couldn’t load email settings.",
    sendFailed: "Couldn’t send the test email.", failure: "Hub email delivery failed",
    reason_connection: "Couldn’t connect to the SMTP server.", reason_tls: "Couldn’t establish a secure SMTP connection.",
    reason_authentication: "The SMTP server rejected the sign-in.", reason_directory: "The Hub couldn’t reach the organization directory.",
    reason_sender: "The SMTP server rejected the sender.", reason_recipient: "The SMTP server rejected the recipient.",
    reason_relay: "The SMTP server didn’t accept the email.", "reason_no-address": "Your organization account has no email address.",
    mention: "Mentions", direct: "One-to-one messages", answer: "Answers to my questions",
    hint: "The Hub emails you about activity that is still unread after 15 minutes. It sends at most one email every 30 minutes.",
    privacy: "Emails say who and where and link to the Hub. They don’t include message text.",
  },
  "zh-TW": {
    save: "儲存",
    title: "電子郵件", personal: "電子郵件通知", enabled: "寄送電子郵件通知", host: "SMTP 伺服器",
    port: "連接埠", security: "SMTP 安全性", starttls: "支援時使用 STARTTLS（預設）", required: "必須使用 STARTTLS",
    tls: "從一開始就使用 TLS", none: "無", user: "使用者名稱（選填）", password: "密碼",
    savedPassword: "留空可保留已儲存的密碼", sender: "寄件者地址", test: "寄送測試郵件",
    testHint: "測試會使用已儲存的設定，寄到組織目錄中你的電子郵件地址。",
    skipped: "因組織目錄沒有郵件地址而略過的通知：{0}", saved: "已儲存。", sent: "已寄出測試郵件。",
    failed: "無法儲存設定。請檢查欄位後再試一次。", unavailable: "無法載入電子郵件設定。",
    sendFailed: "無法寄送測試郵件。", failure: "Hub 電子郵件寄送失敗",
    reason_connection: "無法連接 SMTP 伺服器。", reason_tls: "無法透過安全方式連接 SMTP 伺服器。",
    reason_authentication: "SMTP 伺服器拒絕登入。", reason_directory: "Hub 無法連接組織目錄。",
    reason_sender: "SMTP 伺服器拒絕寄件者。", reason_recipient: "SMTP 伺服器拒絕收件者。",
    reason_relay: "SMTP 伺服器未接受郵件。", "reason_no-address": "你的組織帳號沒有電子郵件地址。",
    mention: "有人提及我", direct: "一對一訊息", answer: "我的問題有回覆",
    hint: "動態超過 15 分鐘仍未讀時，Hub 會寄送電子郵件，每 30 分鐘最多寄一封。",
    privacy: "郵件只顯示發送者、對話和 Hub 連結，不包含訊息內容。",
  },
});
export const he = (key, ...args) => t(`hubEmail.${key}`, ...args);
export const emailOffered = s => s?.features?.includes("email-notifications-v1") === true;
