/**
 * Magic Link Mailer via Brevo Transactional Email API ($0 Free Tier: 300 emails/day, ~9,000/month)
 * Optional fallback: Mailgun HTTP API if MAILGUN_API_KEY + MAILGUN_DOMAIN are set.
 * Zero npm dependencies (uses Node built-in fetch).
 */

function parseSender(rawFrom) {
  const clean = String(rawFrom || "Agent Kiosk <noreply@adpulsespy.com>").trim();
  const m = clean.match(/^(.+?)\s*<([^>]+)>$/);
  if (m) return { name: m[1].trim().replace(/^["']|["']$/g, ""), email: m[2].trim() };
  return { name: "Agent Kiosk", email: clean };
}

export async function sendMagicLinkEmail({ to, verifyUrl, expiresMinutes = 15, fetchImpl = fetch }) {
  const brevoKey = (process.env.BREVO_API_KEY || "").trim();
  const mailgunKey = (process.env.MAILGUN_API_KEY || "").trim();
  const mailgunDomain = (process.env.MAILGUN_DOMAIN || "").trim();
  const fromRaw = (process.env.MAIL_FROM || "Agent Kiosk <noreply@adpulsespy.com>").trim();
  const sender = parseSender(fromRaw);

  const html = `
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
  const textContent = `Sign in to Agent Kiosk (expires in ${expiresMinutes} minutes):\n\n${verifyUrl}\n`;

  // Primary: Brevo ($0 free tier: 300 emails/day)
  if (brevoKey) {
    const res = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": brevoKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender,
        to: [{ email: to }],
        subject: "Your Agent Kiosk sign-in link",
        htmlContent: html,
        textContent,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Brevo API error (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    }

    const data = await res.json().catch(() => ({}));
    return { sent: true, provider: "brevo", messageId: data?.messageId || null };
  }

  // Secondary optional fallback: Mailgun HTTP API
  if (mailgunKey && mailgunDomain) {
    const base = (process.env.MAILGUN_API_BASE || "https://api.mailgun.net").replace(/\/+$/, "");
    const form = new URLSearchParams({
      from: fromRaw,
      to,
      subject: "Your Agent Kiosk sign-in link",
      text: textContent,
      html,
    });
    const auth = Buffer.from(`api:${mailgunKey}`).toString("base64");
    const res = await fetchImpl(`${base}/v3/${mailgunDomain}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Mailgun API error (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    }

    const data = await res.json().catch(() => ({}));
    return { sent: true, provider: "mailgun", messageId: data?.id || null };
  }

  const allowPreview = process.env.MAGIC_LINK_DEV_PREVIEW === "1" || process.env.NODE_ENV === "test";
  return {
    sent: false,
    provider: "unconfigured",
    previewUrl: allowPreview ? verifyUrl : null,
    warning: "BREVO_API_KEY is not configured.",
  };
}
