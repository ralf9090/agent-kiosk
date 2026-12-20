import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.API_SECRET_KEY = "test-admin-secret";
process.env.CREDITS_ALLOW_MEMORY_STORE = "1";
process.env.CREEM_MODE = "test";
process.env.CREEM_WEBHOOK_SECRET = "whsec_test_hybrid_secret_123456";
process.env.CREEM_PRODUCT_PACK_5 = "prod_pack_5_test";
process.env.CREEM_PRODUCT_PACK_15 = "prod_pack_15_test";
process.env.CREEM_PRODUCT_PACK_50 = "prod_pack_50_test";

const { createMemoryCreditsStore, resetDefaultCreditsStoreForTest } = await import("../src/credits-store.js");
const memStore = createMemoryCreditsStore();
resetDefaultCreditsStoreForTest(memStore);

const { createAppServer } = await import("../src/server.js");
const server = createAppServer();
await new Promise((resolve) => server.listen(0, resolve));
const { port } = server.address();
const base = `http://localhost:${port}`;

function signCreem(rawStr) {
  return crypto.createHmac("sha256", process.env.CREEM_WEBHOOK_SECRET).update(Buffer.from(rawStr, "utf8")).digest("hex");
}

try {
  // 1. Creem-compliant legal pages + /account
  for (const p of ["/terms", "/privacy", "/refunds", "/account"]) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, `${p} must return 200`);
    const html = await r.text();
    assert.ok(html.includes("Agent Kiosk"), `${p} should include brand`);
  }
  console.log("✅ 1. Legal pages (/terms, /privacy, /refunds) and /account dashboard verified");

  // 2. Passwordless Magic Link sign-in + single-use token enforcement
  const mlRes = await fetch(`${base}/api/auth/magic-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "dev@example.com" }),
  });
  assert.equal(mlRes.status, 200);
  const mlBody = await mlRes.json();
  assert.ok(mlBody.preview_url, "Test mode must return preview_url");

  const verRes = await fetch(`${mlBody.preview_url}&format=json`);
  assert.equal(verRes.status, 200);
  const verData = await verRes.json();
  assert.equal(verData.user.email, "dev@example.com");
  const sessionCookie = verRes.headers.get("set-cookie").split(";")[0];
  assert.ok(sessionCookie.startsWith("ak_session="));

  // Replay of same magic link must fail with 401
  const mlReplay = await fetch(`${mlBody.preview_url}&format=json`);
  assert.equal(mlReplay.status, 401);
  console.log("✅ 2. Magic Link auth + HttpOnly session + single-use token verified");

  // 3. Create ak_cr_ API key & verify insufficient credits -> HTTP 402 with x402 + card_credits
  const keyRes = await fetch(`${base}/api/account/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie },
    body: JSON.stringify({ name: "ci-key" }),
  });
  assert.equal(keyRes.status, 201);
  const keyData = await keyRes.json();
  assert.ok(keyData.api_key.startsWith("ak_cr_"));
  const apiKey = keyData.api_key;

  const emptyCall = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ message: "hi" }),
  });
  assert.equal(emptyCall.status, 402);
  const emptyJson = await emptyCall.json();
  assert.equal(emptyJson.error_code, "insufficient_credits");
  assert.ok(emptyJson.card_credits && emptyJson.accepts?.length > 0);
  console.log("✅ 3. ak_cr_ API key creation + HTTP 402 insufficient_credits hybrid fallback verified");

  // 4. Creem Webhook: invalid signature -> 401; valid checkout.completed -> +$5.00; duplicate -> ignored
  const checkoutPayload = JSON.stringify({
    id: "evt_checkout_001",
    eventType: "checkout.completed",
    created_at: Date.now(),
    object: {
      id: "ch_test_001",
      order: { id: "ord_test_001", amount: 500, product: "prod_pack_5_test" },
      product: { id: "prod_pack_5_test", price: 500 },
      customer: { id: "cus_test_001", email: "dev@example.com" },
      metadata: { user_id: verData.user.id, pack_code: "pack_5" },
    },
  });

  const badSigRes = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": "0".repeat(64) },
    body: checkoutPayload,
  });
  assert.equal(badSigRes.status, 401);

  const goodSig = signCreem(checkoutPayload);
  const okWh = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": goodSig },
    body: checkoutPayload,
  });
  assert.equal(okWh.status, 200);
  const okWhData = await okWh.json();
  assert.equal(okWhData.applied, true);
  assert.equal(okWhData.balanceMicroUsd, 5_000_000);

  // Duplicate webhook retry must NOT double-credit
  const dupWh = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": goodSig },
    body: checkoutPayload,
  });
  assert.equal(dupWh.status, 200);
  const dupWhData = await dupWh.json();
  assert.equal(dupWhData.duplicate, true);

  const meAfterTopup = await (await fetch(`${base}/api/account/me`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(meAfterTopup.balance_micro_usd, 5_000_000);
  console.log("✅ 4. Creem raw-body HMAC webhook + $5.00 credit top-up + duplicate retry protection verified");

  // 5. Successful call deducts exact micro-USD ($0.001 = 1000) + Idempotency-Key prevents double charge
  const ping1 = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": apiKey,
      "Idempotency-Key": "idem-ping-001",
    },
    body: JSON.stringify({ message: "hybrid-ok" }),
  });
  assert.equal(ping1.status, 200);
  assert.equal(ping1.headers.get("x-credits-charged-usd"), "0.0010");
  const ping1Json = await ping1.json();
  assert.equal(ping1Json.payment_mode, "creem-credits");
  assert.equal(ping1Json.data.echo, "hybrid-ok");

  // Retry with SAME Idempotency-Key -> cached replay, $0.00 charged
  const ping1Replay = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": apiKey,
      "Idempotency-Key": "idem-ping-001",
    },
    body: JSON.stringify({ message: "hybrid-ok" }),
  });
  assert.equal(ping1Replay.status, 200);
  assert.equal(ping1Replay.headers.get("x-idempotent-replay"), "true");
  assert.equal(ping1Replay.headers.get("x-credits-charged-usd"), "0.0000");

  const meAfterPing = await (await fetch(`${base}/api/account/me`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(meAfterPing.balance_micro_usd, 4_999_000);
  assert.equal(meAfterPing.balance_usd, "4.9990");

  // Verify CREEM_MODE=test calls are NEVER counted as real external revenue in /stats
  const statsDuringTest = await (await fetch(`${base}/stats`)).json();
  assert.equal(statsDuringTest.creem_billing_mode, "test");
  assert.equal(statsDuringTest.traffic_analysis.external_paid_calls, 1); // unchanged from baseline seed (0 test calls leaked)
  assert.equal(statsDuringTest.traffic_analysis.external_revenue_usdc, 0.001);
  assert.ok(statsDuringTest.traffic_analysis.internal_test_calls >= 1);
  console.log("✅ 5. Exact micro-USD debit ($0.001), $4.9990 formatting, Idempotency-Key replay & test-revenue exclusion verified");

  // 6. Failed API call releases hold -> $0.00 charged
  const failCall = await fetch(`${base}/v1/web-extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ url: "not-a-valid-url" }),
  });
  assert.equal(failCall.status, 400);
  const meAfterFail = await (await fetch(`${base}/api/account/me`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(meAfterFail.balance_micro_usd, 4_999_000);
  assert.equal(meAfterFail.reserved_micro_usd, 0);
  console.log("✅ 6. Failed API call atomic hold release ($0.00 charged) verified");

  // 7. 10 concurrent calls against $0.003 balance -> strictly 3 succeed, 7 return 402, balance = 0
  const raceUser = await memStore.createUserOrFind("race@example.com");
  await memStore.applyCreemTopup({
    eventId: "evt_race_topup",
    payloadSha256: "abc",
    orderId: "ord_race_001",
    userId: raceUser.id,
    packCode: "pack_5",
    grossAmountCents: 1,
    creditMicroUsd: 3_000, // exactly 3 x /v1/ping
  });
  const raceKey = (await memStore.createApiKey(raceUser.id, "race-key")).api_key;
  const raceRes = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      fetch(`${base}/v1/ping`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-KEY": raceKey },
        body: JSON.stringify({ message: `r-${i}` }),
      })
    )
  );
  const okCount = raceRes.filter((r) => r.status === 200).length;
  const payCount = raceRes.filter((r) => r.status === 402).length;
  assert.equal(okCount, 3);
  assert.equal(payCount, 7);
  const raceSummary = await memStore.getAccountSummary(raceUser.id);
  assert.equal(raceSummary.balance_micro_usd, 0);
  assert.equal(raceSummary.reserved_micro_usd, 0);
  console.log("✅ 7. Concurrency stress test (10 parallel calls on $0.003 -> 3 OK, 7x 402, 0 overdraft) verified");

  // 8. Crash recovery: expired hold auto-released on next check
  await memStore.applyCreemTopup({
    eventId: "evt_exp_topup",
    payloadSha256: "def",
    orderId: "ord_exp_001",
    userId: raceUser.id,
    packCode: "pack_5",
    grossAmountCents: 1,
    creditMicroUsd: 10_000,
  });
  const stale = await memStore.reserveCredit({
    userId: raceUser.id,
    route: "/v1/web-extract",
    costMicroUsd: 10_000,
    holdTtlSec: -1, // already expired
  });
  assert.equal(stale.status, "reserved");
  const recovered = await memStore.getAccountSummary(raceUser.id);
  assert.equal(recovered.balance_micro_usd, 10_000);
  assert.equal(recovered.reserved_micro_usd, 0);
  console.log("✅ 8. Stale hold crash-recovery auto-release verified");

  // 9. Partial refund ($2.00) clawback + abusive full refund (> remaining balance) -> suspended_refund_abuse
  const partialRefundPayload = JSON.stringify({
    id: "evt_refund_partial_001",
    eventType: "refund.created",
    object: { id: "ref_001", order_id: "ord_test_001", refund_amount: 200 },
  });
  const prRes = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": signCreem(partialRefundPayload) },
    body: partialRefundPayload,
  });
  assert.equal(prRes.status, 200);
  const prData = await prRes.json();
  assert.equal(prData.deductedMicroUsd, 2_000_000);
  assert.equal(prData.suspended, false);
  assert.equal(prData.balanceMicroUsd, 2_999_000);

  // Remaining $3.00 refund while only $2.999 left -> $0.001 deficit -> suspended_refund_abuse -> 403
  const fullRefundPayload = JSON.stringify({
    id: "evt_refund_full_002",
    eventType: "refund.created",
    object: { id: "ref_002", order_id: "ord_test_001", refund_amount: 300 },
  });
  const frRes = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": signCreem(fullRefundPayload) },
    body: fullRefundPayload,
  });
  assert.equal(frRes.status, 200);
  const frData = await frRes.json();
  assert.equal(frData.suspended, true);
  assert.equal(frData.deficitMicroUsd, 1_000);

  const blockedAfterRefund = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ message: "should-block" }),
  });
  assert.equal(blockedAfterRefund.status, 403);
  console.log("✅ 9. Partial refund clawback + refund-abuse account suspension (403) verified");

  // 10. Dispute / chargeback freezes account immediately + Admin evidence export works
  const dispUser = await memStore.createUserOrFind("dispute@example.com");
  const dispKey = (await memStore.createApiKey(dispUser.id, "disp-key")).api_key;
  const dispTopupPayload = JSON.stringify({
    id: "evt_disp_topup",
    eventType: "checkout.completed",
    object: {
      id: "ch_disp_1",
      order: { id: "ord_disp_001", amount: 500, product: "prod_pack_5_test" },
      customer: { id: "cus_disp_1", email: "dispute@example.com" },
      metadata: { user_id: dispUser.id, pack_code: "pack_5" },
    },
  });
  await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": signCreem(dispTopupPayload) },
    body: dispTopupPayload,
  });
  const dispCall = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": dispKey },
    body: JSON.stringify({ message: "evidence-proof" }),
  });
  assert.equal(dispCall.status, 200);

  const disputePayload = JSON.stringify({
    id: "evt_dispute_001",
    eventType: "dispute.created",
    object: { id: "dsp_001", order_id: "ord_disp_001" },
  });
  const dspRes = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": signCreem(disputePayload) },
    body: disputePayload,
  });
  assert.equal(dspRes.status, 200);

  const blockedAfterDispute = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": dispKey },
    body: JSON.stringify({ message: "frozen" }),
  });
  assert.equal(blockedAfterDispute.status, 403);

  const evRes = await fetch(`${base}/api/admin/dispute-evidence?user_id=${dispUser.id}`, {
    headers: { "X-API-KEY": "test-admin-secret" },
  });
  assert.equal(evRes.status, 200);
  const evData = await evRes.json();
  assert.equal(evData.evidence.user.status, "frozen_dispute");
  assert.equal(evData.evidence.verified_api_usage.length, 1);
  assert.ok(evData.evidence.verified_api_usage[0].request_meta.payload_sha256);
  console.log("✅ 10. Dispute/chargeback instant freeze + verified usage evidence export verified");

  // 11. Key revocation -> immediate 401
  const revRes = await fetch(`${base}/api/account/keys/${keyData.id}`, {
    method: "DELETE",
    headers: { Cookie: sessionCookie },
  });
  assert.equal(revRes.status, 200);
  const afterRev = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ message: "revoked" }),
  });
  assert.equal(afterRev.status, 401);
  console.log("✅ 11. API key revocation (401) verified");

  console.log("\n🎉 ALL 11/11 HYBRID CREDITS & CREEM WEBHOOK TESTS PASSED!");
} finally {
  server.close();
}
