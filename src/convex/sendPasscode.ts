import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import type { SubmitResult } from "./subscriptionSend";
import { trySendCodeEmail } from "./lib/email";
import { sendWhatsAppMessage } from "./lib/whatsapp";
import { arrayBufferToBase64, normalizeEmail } from "./lib/passcodes";

/** Explicit handler return type — keeps the api-graph inference acyclic. */
type SendPasscodeResult = {
  ok: boolean;
  /** null — no code exists until the operator confirms the payment. */
  passCode: string | null;
  delivered: boolean;
  permitCode: string | null;
};

/**
 * "Send a passcode" submit path (ACTION — lives in its own file, and calls
 * the shared persistence through `internal.subscriptionSend` internal
 * mutations, so the generated api graph stays acyclic). The subscriber's
 * payment-confirmation image was uploaded to Convex storage via
 * `generateUploadUrl`; this action reads the file bytes and emails the
 * terminal operator a notification with the file attached INLINE together
 * with the request details. NO pass code is generated and NO subscriber row
 * is created here: the backend stores only the payment-confirmation file
 * (plus the pending mailbox row). Once the operator confirms the receipt in
 * the backend, `confirmPayment` generates the unique pass code and emails it
 * directly to the subscriber's email.
 */
export const submitSendPasscode = action({
  args: {
    fullName: v.string(),
    email: v.string(),
    location: v.string(),
    message: v.string(),
    attachmentStorageId: v.id("_storage"),
    attachmentName: v.optional(v.string()),
    attachmentType: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<SendPasscodeResult> => {
    // Validate + persist via the shared internal mutation (throws on bad
    // input, so no mailbox row is ever created for an invalid request).
    const res = await ctx.runMutation(
      internal.subscriptionSend._submitSubscription,
      {
        fullName: args.fullName,
        email: args.email,
        location: args.location,
        subject: "Send a passcode",
        message: args.message,
        attachmentStorageId: args.attachmentStorageId,
        attachmentName: args.attachmentName,
        attachmentType: args.attachmentType,
      },
    ) as SubmitResult;

    // Deliver the payment confirmation (inline attachment) + the request
    // details to EVERY terminal operator default email simultaneously (the
    // subscriber's own address is the SENDER, so the inbox reflects them —
    // only the app logo appears above the message). WhatsApp chat link gets
    // the same notice best-effort.
    let delivered = false;
    if (res.operatorEmail !== null && res.mailboxId !== null) {
      try {
        const blob = await ctx.storage.get(args.attachmentStorageId);
        if (blob !== null) {
          const buffer = await blob.arrayBuffer();
          const subjectLine = `Pass code request + payment confirmation — ${args.fullName.trim()} (${normalizeEmail(args.email)})`;
          const from = {
            name: args.fullName.trim(),
            email: normalizeEmail(args.email),
          };
          const targets = await ctx.runQuery(internal.operator._operatorEmails, {});
          const emails =
            targets.emails.length > 0 ? targets.emails : [res.operatorEmail];
          delivered = true;
          for (const to of emails) {
            try {
              const ok = await trySendCodeEmail({
                to,
                code: "PAYMENT_RECEIVED",
                appName: subjectLine,
                from,
                attachment: {
                  filename: args.attachmentName?.trim() || "payment-confirmation",
                  contentType:
                    args.attachmentType?.trim() || blob.type || "application/octet-stream",
                  contentBase64: arrayBufferToBase64(buffer),
                },
              });
              if (!ok) delivered = false;
            } catch {
              delivered = false;
            }
          }
          await sendWhatsAppMessage(
            `📩 ${subjectLine}\n\nName: ${args.fullName.trim()}\nEmail: ${normalizeEmail(args.email)}\nLocation: ${args.location.trim()}\nMessage: ${args.message.trim()}\n[Payment confirmation attached]`,
          );
        }
      } catch {
        delivered = false;
      }
      await ctx.runMutation(
        internal.subscriptionSend._markSubscriptionDelivered,
        {
          mailboxId: res.mailboxId,
          delivered,
        },
      );
    }

    return { ok: true, passCode: res.passCode, delivered, permitCode: res.permitCode };
  },
});
