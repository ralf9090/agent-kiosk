/**
 * Creem.io Merchant of Record Integration (Checkout API + Raw-Body HMAC-SHA256 Webhooks)
 * Supports $5 Starter, $15 Builder, and $50 Pro prepaid API credit packs.
 */
import crypto from "node:crypto";

export const CREDIT_PACKS = {
  pack_5: {
    code: "pack_5",
    label: "Starter Credits — $5",
    priceUsd: "5.00",
    amountCents: 500,
    creditMicroUsd: 5_000_000,
    envProductVar: "CREEM_PRODUCT_PACK_5",
    approxCalls: "250 standard calls ($0.02) or 5,000 pings ($0.001)",
  },
  pack_15: {
    code: "pack_15",
    label: "Builder Credits — $15",
    priceUsd: "15.00",
    amountCents: 1500,
    creditMicroUsd: 15_000_000,
    envProductVar: "CREEM_PRODUCT_PACK_15",
    approxCalls: "750 standard calls ($0.02) or 150 institutional dossiers ($0.10)",
  },
  pack_50: {
    code: "pack_50",
    label: "Pro Credits — $50",
    priceUsd: "50.00",
    amountCents: 5000,
    creditMicroUsd: 50_000_000,
    envProductVar: "CREEM_PRODUCT_PACK_50",
    approxCalls: "2,500 standard calls ($0.02) or 25,000 LLM gateway calls ($0.002)",
  },
};

export function getCreemConfig() {
  const mode = (process.env.CREEM_MODE || "test").trim().toLowerCase() === "live" ? "live" : "test";
  const apiBase = mode === "live" ? "https://api.creem.io" : "https://test-api.creem.io";
  return {
    mode,
    apiBase,
    apiKey: (process.env.CREEM_API_KEY || "").trim(),
    webhookSecret: (process.env.CREEM_WEBHOOK_SECRET || "").trim(),
    productIds: {
      pack_5: (process.env.CREEM_PRODUCT_PACK_5 || "").trim(),
      pack_15: (process.env.CREEM_PRODUCT_PACK_15 || "").trim(),
      pack_50: (process.env.CREEM_PRODUCT_PACK_50 || "").trim(),
    },
  };
}

export function resolvePackByProductOrCode(productId, packCode, grossAmountCents = null) {
  const cfg = getCreemConfig();
  if (productId) {
    for (const [code, configuredId] of Object.entries(cfg.productIds)) {
      if (configuredId && configuredId === productId) {
        return CREDIT_PACKS[code];
      }
    }
  }
  if (packCode && CREDIT_PACKS[packCode]) {
    const pack = CREDIT_PACKS[packCode];
    // If grossAmountCents is present in webhook, ensure it is not below the pack price (discount-safe tolerance not abused)
    if (grossAmountCents !== null && Number.isFinite(Number(grossAmountCents)) && Number(grossAmountCents) > 0) {
      if (Number(grossAmountCents) >= pack.amountCents) {
        return pack;
      }
    } else {
      return pack;
    }
  }
  if (grossAmountCents !== null && Number.isFinite(Number(grossAmountCents))) {
    const cents = Math.trunc(Number(grossAmountCents));
    for (const pack of Object.values(CREDIT_PACKS)) {
      if (pack.amountCents === cents) return pack;
    }
  }
  return null;
}

/**
 * Create a Creem hosted Checkout session for a logged-in user and whitelisted credit pack.
 */
export async function createCreemCheckout({ userId, email, packCode, successUrl, fetchImpl = fetch }) {
  const pack = CREDIT_PACKS[packCode];
  if (!pack) {
    throw new Error(`Invalid pack_code '${packCode}'. Expected one of: ${Object.keys(CREDIT_PACKS).join(", ")}`);
  }
  const cfg = getCreemConfig();
  const productId = cfg.productIds[packCode];
  if (!cfg.apiKey || !productId) {
    throw new Error(
      `Creem checkout is not fully configured (${!cfg.apiKey ? "CREEM_API_KEY" : pack.envProductVar} missing).`
    );
  }

  const requestId = `ak_${packCode}_${crypto.randomBytes(8).toString("hex")}`;
  const body = {
    product_id: productId,
    request_id: requestId,
    units: 1,
    success_url: successUrl,
    customer: { email },
    metadata: {
      user_id: String(userId),
      pack_code: pack.code,
      credit_micro_usd: String(pack.creditMicroUsd),
      service: "agent-kiosk",
    },
  };

  const res = await fetchImpl(`${cfg.apiBase}/v1/checkouts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": cfg.apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });

  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }

  if (!res.ok || !data?.checkout_url) {
    throw new Error(data?.message || data?.error || `Creem checkout error (HTTP ${res.status})`);
  }

  return {
    checkout_id: data.id,
    checkout_url: data.checkout_url,
    request_id: requestId,
    pack_code: pack.code,
    amount_usd: pack.priceUsd,
    mode: cfg.mode,
  };
}

/**
 * Verify Creem webhook signature (raw body bytes, hex HMAC-SHA256, constant-time compare).
 */
export function verifyCreemSignature(rawBody, signatureHeader, secret = getCreemConfig().webhookSecret) {
  if (!secret || !signatureHeader || rawBody === undefined || rawBody === null) {
    return false;
  }
  const provided = String(signatureHeader).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(provided)) return false;

  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const expected = crypto.createHmac("sha256", secret).update(buf).digest("hex");

  const a = Buffer.from(provided, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Process verified Creem webhook events idempotently against the ACID credits store.
 */
export async function handleCreemWebhook(rawBodyBuf, headers, store, secretOverride = null) {
  const secret = secretOverride ?? getCreemConfig().webhookSecret;
  if (!secret) {
    return { statusCode: 503, body: { ok: false, error: "Creem webhook secret not configured." } };
  }
  if (!store) {
    return { statusCode: 503, body: { ok: false, error: "Credits database not configured." } };
  }

  const sig =
    headers["creem-signature"] ||
    headers["Creem-Signature"] ||
    headers["x-creem-signature"] ||
    "";

  if (!verifyCreemSignature(rawBodyBuf, sig, secret)) {
    return { statusCode: 401, body: { ok: false, error: "Invalid creem-signature." } };
  }

  const rawBuf = Buffer.isBuffer(rawBodyBuf) ? rawBodyBuf : Buffer.from(String(rawBodyBuf), "utf8");
  const payloadSha256 = crypto.createHash("sha256").update(rawBuf).digest("hex");

  let payload;
  try {
    payload = JSON.parse(rawBuf.toString("utf8"));
  } catch {
    return { statusCode: 400, body: { ok: false, error: "Malformed JSON webhook body." } };
  }

  const eventId = String(payload?.id || "").trim();
  const eventType = String(payload?.eventType || payload?.type || "").trim();
  const obj = payload?.object || {};

  if (!eventId || !eventType) {
    return { statusCode: 400, body: { ok: false, error: "Missing event id or eventType." } };
  }

  if (eventType === "checkout.completed") {
    const order = obj.order || {};
    const product = obj.product || {};
    const customer = obj.customer || {};
    const metadata = obj.metadata || order.metadata || {};

    const orderId = String(order.id || obj.order_id || obj.id || "").trim();
    const checkoutId = String(obj.id || "").trim() || null;
    const productId = String(product.id || order.product || obj.product_id || "").trim() || null;
    const grossCents = Number(order.amount ?? product.price ?? obj.amount ?? 0);
    const pack = resolvePackByProductOrCode(productId, metadata.pack_code, grossCents);

    if (!pack) {
      return {
        statusCode: 200,
        body: { ok: true, ignored: true, reason: "Unrecognized product or pack_code." },
      };
    }

    const result = await store.applyCreemTopup({
      eventId,
      payloadSha256,
      orderId,
      checkoutId,
      userId: metadata.user_id || null,
      email: customer.email || obj.customer_email || null,
      creemCustomerId: customer.id || null,
      packCode: pack.code,
      grossAmountCents: grossCents || pack.amountCents,
      creditMicroUsd: pack.creditMicroUsd,
    });

    return { statusCode: 200, body: { ok: true, eventType, ...result } };
  }

  if (eventType === "refund.created") {
    const refundId = String(obj.id || eventId).trim();
    const orderId = String(obj.order?.id || obj.order_id || obj.transaction?.order || "").trim();
    // Creem refund_amount is in minor units (cents): 1 cent = 10_000 micro_usd
    const refundCents = obj.refund_amount ?? obj.amount ?? null;
    const refundMicroUsd =
      refundCents !== null && Number.isFinite(Number(refundCents))
        ? Math.trunc(Number(refundCents)) * 10_000
        : null;

    if (!orderId) {
      return { statusCode: 200, body: { ok: true, ignored: true, reason: "Missing order_id on refund." } };
    }

    const result = await store.applyCreemRefund({
      eventId,
      payloadSha256,
      refundId,
      orderId,
      refundMicroUsd,
    });
    return { statusCode: 200, body: { ok: true, eventType, ...result } };
  }

  if (eventType === "dispute.created") {
    const disputeId = String(obj.id || eventId).trim();
    const orderId = String(obj.order?.id || obj.order_id || obj.transaction?.order || "").trim();
    if (!orderId) {
      return { statusCode: 200, body: { ok: true, ignored: true, reason: "Missing order_id on dispute." } };
    }

    const result = await store.freezeAccountOnDispute({
      eventId,
      payloadSha256,
      disputeId,
      orderId,
    });
    return { statusCode: 200, body: { ok: true, eventType, ...result } };
  }

  return { statusCode: 200, body: { ok: true, ignored: true, eventType } };
}
