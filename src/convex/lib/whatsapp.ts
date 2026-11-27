/**
 * WhatsApp delivery channel — the real, optional leg of the operator
 * notification pipeline (alongside the operator emails + Telegram).
 *
 * Binary brokers expose no public messaging API and wa.me links cannot
 * receive programmatic messages, so delivery goes through the Meta WhatsApp
 * Cloud API when the operator has configured the env keys:
 *
 *   WHATSAPP_TOKEN     — a WhatsApp Business Account access token
 *   WHATSAPP_PHONE_ID  — the business phone number ID (sender)
 *   WHATSAPP_TO        — the destination number in E.164 format (operator)
 *
 * When the keys are not configured the channel reports `false` honestly (the
 * same pattern as the Telegram channel) — the operator's inboxes always get
 * the mail, and the operator console shows the real channel status.
 */
export async function sendWhatsAppMessage(text: string): Promise<boolean> {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_ID;
  const to = process.env.WHATSAPP_TO;
  if (!token || !phoneNumberId || !to) return false;
  try {
    const res = await fetch(
      `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "text",
          text: { body: text.slice(0, 4000) },
        }),
      },
    );
    if (!res.ok) throw new Error(`WhatsApp HTTP ${res.status}`);
    return true;
  } catch {
    return false;
  }
}
