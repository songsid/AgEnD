import type { Transporter } from "nodemailer";

export interface HubSmtpSettings {
  host: string;
  port: number;
  security: "starttls" | "required" | "tls" | "none";
  user: string;
  sender: string;
  senderName?: string;
}
export interface HubEmailMessage { to: string; subject: string; text: string; html?: string; listUnsubscribe?: string }
export type HubEmailFailure = "authentication" | "connection" | "directory" | "sender" | "recipient" | "tls" | "relay";

export function emailFailure(error: unknown): HubEmailFailure {
  const { code, command } = (error && typeof error === "object" ? error : {}) as { code?: string; command?: string };
  if (code === "EAUTH") return "authentication";
  if (code === "ETLS" || code === "ESOCKET" && command === "STARTTLS") return "tls";
  if (code === "ECONNECTION" || code === "ETIMEDOUT" || code === "EDNS" || code === "ESOCKET") return "connection";
  if (command === "MAIL FROM") return "sender";
  if (command === "RCPT TO") return "recipient";
  return "relay";
}

export async function sendHubEmail(settings: HubSmtpSettings, password: string, message: HubEmailMessage): Promise<void> {
  const { default: nodemailer } = await import("nodemailer");
  const transport: Transporter = nodemailer.createTransport({
    host: settings.host, port: settings.port, secure: settings.security === "tls",
    ignoreTLS: settings.security === "none", requireTLS: settings.security === "required" || (settings.security === "starttls" && !!settings.user),
    ...(settings.user ? { auth: { user: settings.user, pass: password } } : {}),
    connectionTimeout: 8_000, greetingTimeout: 8_000, socketTimeout: 9_000, dnsTimeout: 5_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  try {
    const { listUnsubscribe, ...mail } = message;
    await transport.sendMail({ ...mail, from: { name: settings.senderName ?? "", address: settings.sender },
      ...(listUnsubscribe ? { headers: {
        "List-Unsubscribe": `<${listUnsubscribe}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      } } : {}),
    });
  } finally {
    transport.close();
  }
}
