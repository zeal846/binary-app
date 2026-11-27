import axios from "axios";

/**
 * Shared outbound-mail helper — the app's mail channel. Everything the
 * terminal operator needs delivered (operator pass codes, subscription
 * requests + subscriber pass codes, block/unblock notices, payment
 * confirmations, BINARY AI dashboard alerts) goes through this single helper
 * so the channel, credentials and payload shape stay consistent.
 *
 * Channels, chosen automatically at send time (all OPTIONAL):
 *
 *  1. RESEND (live transactional email) — used whenever `RESEND_API_KEY` is
 *     configured in the project's Convex env (Keys/API keys tab). Calls the
 *     Resend REST API over plain fetch, no SDK dependency. The from address
 *     comes from `RESEND_FROM` (optional) and defaults to Resend's sandbox
 *     sender `onboarding@resend.dev`, which delivers immediately to the
 *     account owner's inbox; verify a domain in the Resend dashboard and set
 *     `RESEND_FROM` to send to any subscriber. Payment-confirmation images
 *     are attached as base64 attachments.
 *  2. BREVO (formerly Sendinblue) — used when `BREVO_API_KEY` is configured
 *     (and Resend is not). Calls the Brevo SMTP REST API over plain fetch;
 *     the sender comes from `BREVO_SENDER_EMAIL` (optional, defaults to the
 *     configured key's primary sender).
 *  3. The app's secure OTP channel (https://auth.freebuff.app/send_otp — the
 *     same channel the email-OTP provider uses) — the DEFAULT that is used
 *     whenever no provider key is present AND the fallback when a configured
 *     provider fails to function properly, so nothing is ever silently
 *     dropped. The fallback carries a note when an attachment was included
 *     (the OTP channel cannot carry file bytes).
 */
/**
 * The mail channel's API key — read from the deployment environment at call
 * time (`npx convex env set MAIL_API_KEY …`, or the Convex dashboard's
 * Environment Variables tab). It is NEVER committed: without it the fallback
 * OTP channel cannot authenticate, and the `trySend*` helpers report failure
 * instead of pretending the mail went out.
 */
const mailApiKey = () => process.env.MAIL_API_KEY ?? "";

const MAIL_ENDPOINT = "https://auth.freebuff.app/send_otp";
const RESEND_ENDPOINT = "https://api.resend.com/emails";
// Read at call time so a configured sender is picked up live. The default is
// Resend's sandbox sender — recognized by `providerMaySilentlyDrop` as the
// unverified state that triggers the guaranteed OTP co-send.
const RESEND_FROM_DEFAULT = "Binary AI <onboarding@resend.dev>";
const resendFrom = () => process.env.RESEND_FROM ?? RESEND_FROM_DEFAULT;
const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
// Brevo's placeholder sender — the unverified state that triggers the OTP
// co-send until a real sender email is configured.
const BREVO_SENDER_DEFAULT = "binary-ai@binary-ai.app";
const brevoSenderEmail = () =>
  process.env.BREVO_SENDER_EMAIL ??
  process.env.BREVO_FROM_EMAIL ??
  BREVO_SENDER_DEFAULT;

/** An optional file carried by a mail (e.g. payment confirmation image). */
export type MailAttachment = {
  filename: string;
  contentType: string;
  contentBase64: string; // base64 of the file bytes
};

/**
 * Optional SENDER override — when a subscriber submits a request, the mail is
 * sent FROM their own address (`Full Name <email>`) so the operator's inbox
 * reflects the subscriber as the sender (subject lines carry the label; the
 * app's own label never appears as the sender name). The app's fallback
 * channel (OTP) does not support sender overrides and stays as-is.
 */
export type MailFrom = { name?: string; email: string };

/** Send through Resend's REST API (throws on failure — caller decides). */
async function sendViaResend(args: {
  to: string;
  code: string;
  appName: string;
  attachment?: MailAttachment;
  from?: MailFrom;
}): Promise<void> {
  const response = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: args.from
        ? `${args.from.name ?? args.from.email} <${args.from.email}>`
        : resendFrom(),
      to: [args.to],
      subject: args.appName,
      text: [
        args.appName,
        "",
        "Your secure code: " + args.code,
        ...(args.attachment
          ? ["", `Attached: ${args.attachment.filename}`]
          : []),
        "",
        "Use it promptly — it expires shortly.",
      ].join("\n"),
      html: [
        "<div style=\"font-family:ui-sans-serif,system-ui,sans-serif;max-width:420px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px\">",
        `<h2 style="margin:0 0 8px;color:#111">${args.appName}</h2>`,
        '<p style="margin:0 0 16px;color:#6b7280;font-size:14px">Use the secure code below — it expires shortly.</p>',
        `<div style="padding:14px;border-radius:8px;background:#f3f4f6;font-size:26px;font-weight:800;letter-spacing:.3em;text-align:center;color:#111">${args.code}</div>`,
        ...(args.attachment
          ? [
              `<p style="margin:16px 0 0;color:#6b7280;font-size:13px">📎 Attached: <b>${args.attachment.filename}</b> (${args.attachment.contentType})</p>`,
            ]
          : []),
        '<p style="margin:16px 0 0;color:#9ca3af;font-size:12px">BINARY AI · Gold OTC binary terminal</p>',
        "</div>",
      ].join(""),
      ...(args.attachment
        ? {
            // Resend accepts base64 file bytes in the `content` field.
            attachments: [
              { filename: args.attachment.filename, content: args.attachment.contentBase64 },
            ],
          }
        : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(`Resend email failed (${response.status})`);
  }
}

/** Send through Brevo's SMTP REST API (throws on failure — caller decides). */
async function sendViaBrevo(args: {
  to: string;
  code: string;
  appName: string;
  attachment?: MailAttachment;
  from?: MailFrom;
}): Promise<void> {
  const response = await fetch(BREVO_ENDPOINT, {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY ?? "",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender: args.from
        ? { email: args.from.email, name: args.from.name ?? "Binary AI" }
        : { email: brevoSenderEmail(), name: "Binary AI" },
      to: [{ email: args.to }],
      subject: args.appName,
      textContent: [
        args.appName,
        "",
        "Your secure code: " + args.code,
        ...(args.attachment
          ? ["", `Attached: ${args.attachment.filename}`]
          : []),
        "",
        "Use it promptly — it expires shortly.",
      ].join("\n"),
      htmlContent: [
        "<div style=\"font-family:ui-sans-serif,system-ui,sans-serif;max-width:420px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px\">",
        `<h2 style="margin:0 0 8px;color:#111">${args.appName}</h2>`,
        '<p style="margin:0 0 16px;color:#6b7280;font-size:14px">Use the secure code below — it expires shortly.</p>',
        `<div style="padding:14px;border-radius:8px;background:#f3f4f6;font-size:26px;font-weight:800;letter-spacing:.3em;text-align:center;color:#111">${args.code}</div>`,
        ...(args.attachment
          ? [
              `<p style="margin:16px 0 0;color:#6b7280;font-size:13px">📎 Attached: <b>${args.attachment.filename}</b> (${args.attachment.contentType})</p>`,
            ]
          : []),
        '<p style="margin:16px 0 0;color:#9ca3af;font-size:12px">BINARY AI · Gold OTC binary terminal</p>',
        "</div>",
      ].join(""),
      ...(args.attachment
        ? {
            // Brevo accepts base64 file bytes in the `content` field.
            attachment: [
              {
                name: args.attachment.filename,
                content: args.attachment.contentBase64,
              },
            ],
          }
        : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(`Brevo email failed (${response.status})`);
  }
}

/** The app's secure OTP channel — the DEFAULT that always works out of the box. */
async function sendViaOtpChannel(args: {
  to: string;
  code: string;
  appName: string;
  attachment?: MailAttachment;
}): Promise<void> {
  // The OTP channel carries code text only — flag any attachment so the
  // recipient is never surprised a file was logged but could not be delivered.
  await axios.post(
    MAIL_ENDPOINT,
    {
      to: args.to,
      otp: args.code,
      appName: args.attachment
        ? `${args.appName} [attachment: ${args.attachment.filename}]`
        : args.appName,
    },
    {
      headers: {
        "x-api-key": mailApiKey(),
      },
      timeout: 10_000,
    },
  );
}

/**
 * A configured provider is trusted to deliver ONLY when its sender is a
 * real, verified identity. Resend's sandbox (no `RESEND_FROM` — the default
 * `onboarding@resend.dev`) and Brevo's placeholder sender accept every
 * request with HTTP 200 while silently dropping mail to anyone but the
 * account owner / verified inbox. In that state the app's own OTP channel is
 * CO-SENT as the guaranteed leg, so a provider "success" can never lose
 * operator mail.
 */
function providerMaySilentlyDrop(): boolean {
  const resendSandbox =
    !!process.env.RESEND_API_KEY && !process.env.RESEND_FROM;
  const brevoPlaceholder =
    !!process.env.BREVO_API_KEY &&
    !process.env.BREVO_SENDER_EMAIL &&
    !process.env.BREVO_FROM_EMAIL;
  return resendSandbox || brevoPlaceholder;
}

/**
 * Send a code/notification email. Provider priority: RESEND → BREVO → the
 * app's secure OTP channel (the default). When a configured provider exists
 * but fails to function properly, the default channel takes over so mail is
 * never silently dropped. When a configured provider is still on its
 * UNVERIFIED default sender (Resend sandbox / Brevo placeholder — see
 * `providerMaySilentlyDrop`), the default channel is CO-SENT alongside it:
 * the provider may accept with HTTP 200 yet never deliver, so the OTP
 * channel guarantees the message lands. Only throws when every leg fails.
 */
export async function sendCodeEmail(args: {
  to: string;
  code: string;
  appName: string;
  attachment?: MailAttachment;
  from?: MailFrom;
}): Promise<void> {
  const providers: (() => Promise<void>)[] = [];
  if (process.env.RESEND_API_KEY) providers.push(() => sendViaResend(args));
  if (process.env.BREVO_API_KEY) providers.push(() => sendViaBrevo(args));
  let providerOk = false;
  for (const provider of providers) {
    try {
      await provider();
      providerOk = true;
      break;
    } catch {
      // Provider failed — fall through to the next channel (default last).
    }
  }
  if (!providerOk || providerMaySilentlyDrop()) {
    await sendViaOtpChannel(args);
  }
}

/** Send a code/notification email but never throw — returns delivery status. */
export async function trySendCodeEmail(args: {
  to: string;
  code: string;
  appName: string;
  attachment?: MailAttachment;
  from?: MailFrom;
}): Promise<boolean> {
  try {
    await sendCodeEmail(args);
    return true;
  } catch {
    return false;
  }
}

/** Send a free-text email through Resend's REST API (throws on failure). */
async function sendTextViaResend(args: {
  to: string;
  subject: string;
  text: string;
  from?: MailFrom;
}): Promise<void> {
  const response = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: args.from
        ? `${args.from.name ?? args.from.email} <${args.from.email}>`
        : resendFrom(),
      to: [args.to],
      subject: args.subject,
      text: args.text,
      html: `<div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px"><h2 style="margin:0 0 8px;color:#111">${args.subject}</h2><pre style="white-space:pre-wrap;margin:0;color:#374151;font-size:14px">${args.text}</pre><p style="margin:16px 0 0;color:#9ca3af;font-size:12px">BINARY AI · Gold OTC binary terminal</p></div>`,
    }),
  });
  if (!response.ok) {
    throw new Error(`Resend email failed (${response.status})`);
  }
}

/** Send a free-text email through Brevo's SMTP REST API (throws on failure). */
async function sendTextViaBrevo(args: {
  to: string;
  subject: string;
  text: string;
  from?: MailFrom;
}): Promise<void> {
  const response = await fetch(BREVO_ENDPOINT, {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY ?? "",
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender: args.from
        ? { email: args.from.email, name: args.from.name ?? "Binary AI" }
        : { email: brevoSenderEmail(), name: "Binary AI" },
      to: [{ email: args.to }],
      subject: args.subject,
      textContent: args.text,
      htmlContent: `<div style="font-family:ui-sans-serif,system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px"><h2 style="margin:0 0 8px;color:#111">${args.subject}</h2><pre style="white-space:pre-wrap;margin:0;color:#374151;font-size:14px">${args.text}</pre><p style="margin:16px 0 0;color:#9ca3af;font-size:12px">BINARY AI · Gold OTC binary terminal</p></div>`,
    }),
  });
  if (!response.ok) {
    throw new Error(`Brevo email failed (${response.status})`);
  }
}

/** Send a free-text email through the app's secure OTP channel (the default). */
async function sendTextViaOtpChannel(args: {
  to: string;
  subject: string;
  text: string;
}): Promise<void> {
  // The OTP channel carries a code-style message; the subject rides as the
  // appName and the FULL message body rides in the `body` field (the relay
  // accepts it), so the operator reads the real content even on this channel
  // — never just a "MESSAGE_RECEIVED" stub. The backend mailbox (audit log)
  // keeps the full record either way.
  await axios.post(
    MAIL_ENDPOINT,
    {
      to: args.to,
      otp: "MESSAGE_RECEIVED",
      appName: args.subject,
      body: args.text.slice(0, 4000),
    },
    {
      headers: {
        "x-api-key": mailApiKey(),
      },
      timeout: 10_000,
    },
  );
}

/**
 * Send a free-text notification email (no code) — used for the "Other
 * issues" subscribe flow, where the operator must read the subscriber's
 * actual message, and for the BINARY AI dashboard alerts (trade outcome
 * report, market session update, market score). Provider priority: RESEND →
 * BREVO → the app's secure OTP channel (the default). A configured provider
 * that fails to function properly falls back to the default channel, so mail
 * is never silently dropped. When a configured provider is still on its
 * UNVERIFIED default sender, the default channel is CO-SENT alongside it (see
 * `providerMaySilentlyDrop`) so a silent provider drop can never lose the
 * message. Throws only when every leg fails.
 */
export async function sendTextEmail(args: {
  to: string;
  subject: string;
  text: string;
  from?: MailFrom;
}): Promise<void> {
  const providers: (() => Promise<void>)[] = [];
  if (process.env.RESEND_API_KEY) providers.push(() => sendTextViaResend(args));
  if (process.env.BREVO_API_KEY) providers.push(() => sendTextViaBrevo(args));
  let providerOk = false;
  for (const provider of providers) {
    try {
      await provider();
      providerOk = true;
      break;
    } catch {
      // Provider failed — fall through to the next channel (default last).
    }
  }
  if (!providerOk || providerMaySilentlyDrop()) {
    await sendTextViaOtpChannel(args);
  }
}

/** Send a text notification email but never throw — returns delivery status. */
export async function trySendTextEmail(args: {
  to: string;
  subject: string;
  text: string;
  from?: MailFrom;
}): Promise<boolean> {
  try {
    await sendTextEmail(args);
    return true;
  } catch {
    return false;
  }
}
