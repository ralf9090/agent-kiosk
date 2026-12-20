/**
 * Magic Link Mailer via Mailjet Send API v3.1 ($0 Free Forever: 6,000 emails/month, 200/day, Gmail signup OK, no card)
 * Optional fallback: SMTP2GO REST API if SMTP2GO_API_KEY is set.
 * Zero npm dependencies (uses Node built-in fetch).
 */

function parseSender(rawFrom) {
  const clean = String(rawFrom || "Agent Kiosk <noreply@adpulsespy.com>").trim();
  const m = clean.match(/^(.+?)\s*<([^>]+)>$/);
  if (m) return { name: m[1].trim().replace(/^["']|["']$/g, ""), email: m[2].trim() };
  return { name: "Agent Kiosk", email: clean };
}

export async function sendMagicLinkEmail({ to, verifyUrl, expiresMinutes = 15, fetchImpl = fetch }) {
  const mjKey = (process.env.MAILJET_API_KEY || "").trim();
  const mjSecret = (process.env.MAILJET_SECRET_KEY || "").trim();
  const smtp2goKey = (process.env.SMTP2GO_API_KEY || "").trim();
  const fromRaw = (process.env.MAIL_FROM || "Agent Kiosk <noreply@adpulsespy.com>").trim();
  const sender = parseSender(fromRaw);

  const htmlBody = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#111827;">
      <h2 style="margin-top:0;">Sign in to Agent Kiosk</h2>
      <p>Click the button below to access your API credit balance, create API keys (<code>ak_cr_...</code>), or top up credits via Creem:</p>
      <p style="margin:24px 0;">
        <a href="${verifyUrl}" style="background:#0f62fe;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">
          Sign in to Agent Kiosk
        </a>
      </p>
      <p style="font-size:13px;color:#6b7280;">This one-time link expires in ${expiresMinutes} minutes. If you did not request it, you can safely ignore this email.</p>
    </div>
  `;
  const textBody = `Sign in to Agent Kiosk (expires in ${expiresMinutes} minutes):\n\n${verifyUrl}\n`;

  // Primary: Mailjet Send API v3.1 ($0 free forever: 6,000 emails/month)
  if (mjKey && mjSecret) {
    const auth = Buffer.from(`${mjKey}:${mjSecret}`).toString("base64");
    const res = await fetchImpl("https://api.mailjet.com/v3.1/send", {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        Messages: [
          {
            From: { Email: sender.email, Name: sender.name },
            To: [{ Email: to }],
            Subject: "Your Agent Kiosk sign-in link",
            TextPart: textBody,
            HTMLPart: htmlBody,
          },
        ],
      }),
      signal: AbortSignal.timeout(10000),
    });

    const data = await res.json().catch(() => ({}));
    const msgStatus = data?.Messages?.[0]?.Status;
    if (!res.ok || (msgStatus && msgStatus !== "success")) {
      const errDetail = data?.ErrorMessage || data?.Messages?.[0]?.Errors?.[0]?.ErrorMessage || `HTTP ${res.status}`;
      throw new Error(`Mailjet API error: ${errDetail}`);
    }

    return {
      sent: true,
      provider: "mailjet",
      messageId: String(data?.Messages?.[0]?.To?.[0]?.MessageID || ""),
    };
  }

  // Optional fallback: SMTP2GO REST API
  if (smtp2goKey) {
    const res = await fetchImpl("https://api.smtp2go.com/v3/email/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Smtp2go-Api-Key": smtp2goKey,
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: fromRaw,
        to: [to],
        subject: "Your Agent Kiosk sign-in link",
        text_body: textBody,
        html_body: htmlBody,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data?.data?.failed && Number(data.data.failed) > 0)) {
      const msg = data?.data?.error || data?.data?.failures?.[0]?.error || `HTTP ${res.status}`;
      throw new Error(`SMTP2GO API error: ${msg}`);
    }

    return {
      sent: true,
      provider: "smtp2go",
      messageId: data?.data?.email_id || data?.request_id || null,
    };
  }

  const allowPreview = process.env.MAGIC_LINK_DEV_PREVIEW === "1" || process.env.NODE_ENV === "test";
  return {
    sent: false,
    provider: "unconfigured",
    previewUrl: allowPreview ? verifyUrl : null,
    warning: "MAILJET_API_KEY / MAILJET_SECRET_KEY is not configured.",
  };
}
