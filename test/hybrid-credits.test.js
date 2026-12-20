import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.API_SECRET_KEY = "test-admin-secret";
process.env.CREDITS_ALLOW_MEMORY_STORE = "1";
// By default in Faz 1, Creem is DISABLED (CREEM_ENABLED unset, CARD_CHECKOUT_ENABLED unset)
delete process.env.CREEM_ENABLED;
delete process.env.CARD_CHECKOUT_ENABLED;
process.env.CREEM_MODE = "test";
process.env.CREEM_WEBHOOK_SECRET = "whsec_test_hybrid_secret_123456";
process.env.CREEM_PRODUCT_PACK_5 = "prod_pack_5_test";
process.env.CREEM_PRODUCT_PACK_15 = "prod_pack_15_test";
process.env.CREEM_PRODUCT_PACK_50 = "prod_pack_50_test";

const { createMemoryCreditsStore, resetDefaultCreditsStoreForTest } = await import("../src/credits-store.js");
const { GENERAL_B2B_ROUTES, CRYPTO_TRADING_ROUTES, getRouteGroup, isCardCreditAllowedForRoute } = await import("../src/tool-groups.js");
const { handleCreemWebhook } = await import("../src/creem.js");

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
  // 0. Tool Group Separation Integrity (10 General B2B + 16 Crypto Trading = 26 routes, zero overlap)
  assert.equal(GENERAL_B2B_ROUTES.length, 10, "Expected exactly 10 general_b2b routes");
  assert.equal(CRYPTO_TRADING_ROUTES.length, 16, "Expected exactly 16 crypto_trading routes");
  for (const r of GENERAL_B2B_ROUTES) {
    assert.equal(getRouteGroup(r), "general_b2b");
    assert.equal(isCardCreditAllowedForRoute(r), true);
  }
  for (const r of CRYPTO_TRADING_ROUTES) {
    assert.equal(getRouteGroup(r), "crypto_trading");
    assert.equal(isCardCreditAllowedForRoute(r), false);
  }
  // Default-deny for unknown routes
  assert.equal(getRouteGroup("/v1/unknown-future-route"), "crypto_trading");
  assert.equal(isCardCreditAllowedForRoute("/v1/unknown-future-route"), false);
  assert.equal(getRouteGroup("https://adpulsespy.com/v1/social-search"), "general_b2b");
  assert.equal(isCardCreditAllowedForRoute("https://adpulsespy.com/v1/social-search"), true);
  assert.equal(getRouteGroup("https://adpulsespy.com/v1/token-alpha"), "crypto_trading");
  assert.equal(isCardCreditAllowedForRoute("https://adpulsespy.com/v1/token-alpha"), false);

  // Verify GET /mcp toolCatalog reports exact 10 general_b2b + 16 crypto_trading
  const mcpCatalogDoc = await (await fetch(`${base}/mcp`)).json();
  const mcpGeneral = (mcpCatalogDoc.toolCatalog || []).filter((t) => t.toolGroup === "general_b2b" && t.cardCreditsEligible === true);
  const mcpCrypto = (mcpCatalogDoc.toolCatalog || []).filter((t) => t.toolGroup === "crypto_trading" && t.cardCreditsEligible === false);
  assert.equal(mcpGeneral.length, 10, `Expected 10 general_b2b in /mcp toolCatalog, got ${mcpGeneral.length}`);
  assert.equal(mcpCrypto.length, 16, `Expected 16 crypto_trading in /mcp toolCatalog, got ${mcpCrypto.length}`);
  console.log("✅ 0. Tool group separation (10 general_b2b + 16 crypto_trading = 26, default-deny + /mcp catalog) verified");

  // 1. Legal pages + /account dashboard (Creem buttons MUST be absent)
  for (const p of ["/terms", "/privacy", "/refunds", "/account"]) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, `${p} must return 200`);
    const html = await r.text();
    assert.ok(html.includes("Agent Kiosk"), `${p} should include brand`);
    assert.ok(!html.includes("Creem.io"), `${p} must NOT advertise Creem.io`);
  }
  const accountHtml = await (await fetch(`${base}/account`)).text();
  assert.ok(!accountHtml.includes("/api/billing/checkout"), "/account must not wire Creem checkout button");
  assert.ok(accountHtml.includes("Card credit checkout is currently disabled"), "/account must state checkout disabled");
  console.log("✅ 1. Legal pages (/terms, /privacy, /refunds) and /account (Creem buttons removed) verified");

  // 2. Creem endpoints hard-disabled by default (503 checkout, 410 webhook)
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

  const checkoutDisabledRes = await fetch(`${base}/api/billing/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie },
    body: JSON.stringify({ pack_code: "pack_5" }),
  });
  assert.equal(checkoutDisabledRes.status, 503);
  const checkoutDisabledJson = await checkoutDisabledRes.json();
  assert.equal(checkoutDisabledJson.error_code, "card_checkout_disabled");

  const webhookDisabledRes = await fetch(`${base}/api/webhooks/creem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": "0".repeat(64) },
    body: JSON.stringify({ id: "evt_disabled", eventType: "checkout.completed", object: {} }),
  });
  assert.equal(webhookDisabledRes.status, 410);
  const webhookDisabledJson = await webhookDisabledRes.json();
  assert.equal(webhookDisabledJson.error_code, "creem_disabled");
  console.log("✅ 2. Magic Link auth + Creem endpoints disabled by default (503 checkout / 410 webhook) verified");

  // 3. Create ak_cr_ API key & verify HTTP 402 challenge shape (no active Creem CTA, includes tool_group)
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
  assert.equal(emptyJson.tool_group, "general_b2b");
  assert.equal(emptyJson.card_credits_eligible, true);
  assert.equal(emptyJson.card_checkout_enabled, false);
  assert.equal(emptyJson.card_credits, undefined);
  assert.ok(emptyJson.accepts?.length > 0);
  console.log("✅ 3. ak_cr_ key creation + HTTP 402 insufficient_credits metadata verified");

  // 4. Credit funding via store + Webhook handler unit regression (raw HMAC + duplicate guard)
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

  const badSigWh = await handleCreemWebhook(Buffer.from(checkoutPayload, "utf8"), { "creem-signature": "0".repeat(64) }, memStore);
  assert.equal(badSigWh.statusCode, 401);

  const goodSig = signCreem(checkoutPayload);
  const okWh = await handleCreemWebhook(Buffer.from(checkoutPayload, "utf8"), { "creem-signature": goodSig }, memStore);
  assert.equal(okWh.statusCode, 200);
  assert.equal(okWh.body.applied, true);
  assert.equal(okWh.body.balanceMicroUsd, 5_000_000);

  const dupWh = await handleCreemWebhook(Buffer.from(checkoutPayload, "utf8"), { "creem-signature": goodSig }, memStore);
  assert.equal(dupWh.statusCode, 200);
  assert.equal(dupWh.body.duplicate, true);

  const meAfterTopup = await (await fetch(`${base}/api/account/me`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(meAfterTopup.balance_micro_usd, 5_000_000);
  console.log("✅ 4. Credit ledger top-up + HMAC signature & duplicate webhook unit guard verified");

  // 5. HARD SECURITY GATE: ALL 16/16 crypto/trading/swap/arbitrage/partner routes BLOCK funded ak_cr_* with HTTP 403 & $0 deducted
  for (const cryptoRoute of CRYPTO_TRADING_ROUTES) {
    const r = await fetch(`${base}${cryptoRoute}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
      body: JSON.stringify({ query: "ETH", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }),
    });
    assert.equal(r.status, 403, `Expected HTTP 403 for ak_cr_* on crypto route ${cryptoRoute}, got ${r.status}`);
    const body = await r.json();
    assert.equal(body.error_code, "crypto_route_card_credits_prohibited", `Wrong error_code on ${cryptoRoute}`);
    assert.equal(body.tool_group, "crypto_trading", `Wrong tool_group on ${cryptoRoute}`);
  }

  // Also test MCP JSON-RPC tools/call with funded ak_cr_* (both X-API-KEY and Authorization: Bearer) on crypto tools
  for (const authHeader of [
    { "X-API-KEY": apiKey },
    { Authorization: `Bearer ${apiKey}` },
  ]) {
    const mcpBlocked = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeader },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "token_alpha", arguments: { query: "AERO" } },
      }),
    });
    assert.equal(mcpBlocked.status, 403, "MCP tools/call for crypto tool with ak_cr_* MUST return 403 (never fall back to free trial)");
    const mcpBlockedBody = await mcpBlocked.json();
    assert.equal(mcpBlockedBody.error_code, "crypto_route_card_credits_prohibited");
  }

  // Confirm $0.00 deducted after all 16 REST + 2 MCP blocked attempts
  const meAfterBlocked = await (await fetch(`${base}/api/account/me`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(meAfterBlocked.balance_micro_usd, 5_000_000, "Blocked crypto calls must NEVER deduct credits");
  assert.equal(meAfterBlocked.reserved_micro_usd, 0);
  console.log("✅ 5. ALL 16/16 crypto/trading/partner routes + MCP tools/call strictly blocked (HTTP 403, $0 deducted) verified");

  // 6. Successful general_b2b call deducts exact micro-USD ($0.001 = 1000) + Idempotency-Key prevents double charge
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

  // Verify /stats telemetry flags and test-revenue exclusion
  const statsDuringTest = await (await fetch(`${base}/stats`)).json();
  assert.equal(statsDuringTest.creem_enabled, false);
  assert.equal(statsDuringTest.card_checkout_enabled, false);
  assert.equal(statsDuringTest.creem_billing_mode, "disabled");
  assert.equal(statsDuringTest.tool_groups.general_b2b_count, 10);
  assert.equal(statsDuringTest.tool_groups.crypto_trading_count, 16);
  assert.equal(statsDuringTest.traffic_analysis.external_paid_calls, 1);
  assert.equal(statsDuringTest.traffic_analysis.external_revenue_usdc, 0.001);
  assert.ok(statsDuringTest.traffic_analysis.internal_test_calls >= 1);
  console.log("✅ 6. General B2B debit ($0.001), Idempotency-Key replay, /stats tool_groups & test-revenue exclusion verified");

  // 7. Failed API call releases hold -> $0.00 charged
  const failCall = await fetch(`${base}/v1/web-extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ url: "not-a-valid-url" }),
  });
  assert.equal(failCall.status, 400);
  const meAfterFail = await (await fetch(`${base}/api/account/me`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(meAfterFail.balance_micro_usd, 4_999_000);
  assert.equal(meAfterFail.reserved_micro_usd, 0);
  console.log("✅ 7. Failed API call atomic hold release ($0.00 charged) verified");

  // 8. 10 concurrent calls against $0.003 balance -> strictly 3 succeed, 7 return 402, balance = 0
  const raceUser = await memStore.createUserOrFind("race@example.com");
  await memStore.applyCreemTopup({
    eventId: "evt_race_topup",
    payloadSha256: "abc",
    orderId: "ord_race_001",
    userId: raceUser.id,
    packCode: "pack_5",
    grossAmountCents: 1,
    creditMicroUsd: 3_000,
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
  assert.equal(raceRes.filter((r) => r.status === 200).length, 3);
  assert.equal(raceRes.filter((r) => r.status === 402).length, 7);
  const raceSummary = await memStore.getAccountSummary(raceUser.id);
  assert.equal(raceSummary.balance_micro_usd, 0);
  assert.equal(raceSummary.reserved_micro_usd, 0);
  console.log("✅ 8. Concurrency stress test (10 parallel calls on $0.003 -> 3 OK, 7x 402, 0 overdraft) verified");

  // 9. Crash recovery: expired hold auto-released on next check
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
    holdTtlSec: -1,
  });
  assert.equal(stale.status, "reserved");
  const recovered = await memStore.getAccountSummary(raceUser.id);
  assert.equal(recovered.balance_micro_usd, 10_000);
  assert.equal(recovered.reserved_micro_usd, 0);
  console.log("✅ 9. Stale hold crash-recovery auto-release verified");

  // 10. Partial refund clawback + abusive full refund suspension (unit regression on handleCreemWebhook)
  const partialRefundPayload = JSON.stringify({
    id: "evt_refund_partial_001",
    eventType: "refund.created",
    object: { id: "ref_001", order_id: "ord_test_001", refund_amount: 200 },
  });
  const pr = await handleCreemWebhook(Buffer.from(partialRefundPayload, "utf8"), { "creem-signature": signCreem(partialRefundPayload) }, memStore);
  assert.equal(pr.statusCode, 200);
  assert.equal(pr.body.deductedMicroUsd, 2_000_000);
  assert.equal(pr.body.suspended, false);
  assert.equal(pr.body.balanceMicroUsd, 2_999_000);

  const fullRefundPayload = JSON.stringify({
    id: "evt_refund_full_002",
    eventType: "refund.created",
    object: { id: "ref_002", order_id: "ord_test_001", refund_amount: 300 },
  });
  const fr = await handleCreemWebhook(Buffer.from(fullRefundPayload, "utf8"), { "creem-signature": signCreem(fullRefundPayload) }, memStore);
  assert.equal(fr.statusCode, 200);
  assert.equal(fr.body.suspended, true);
  assert.equal(fr.body.deficitMicroUsd, 1_000);

  const blockedAfterRefund = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": apiKey },
    body: JSON.stringify({ message: "should-block" }),
  });
  assert.equal(blockedAfterRefund.status, 403);
  console.log("✅ 10. Partial refund clawback + refund-abuse account suspension (403) verified");

  // 11. Dispute freeze + Admin evidence export + Key revocation (401)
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
  await handleCreemWebhook(Buffer.from(dispTopupPayload, "utf8"), { "creem-signature": signCreem(dispTopupPayload) }, memStore);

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
  const dsp = await handleCreemWebhook(Buffer.from(disputePayload, "utf8"), { "creem-signature": signCreem(disputePayload) }, memStore);
  assert.equal(dsp.statusCode, 200);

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
  console.log("✅ 11. Dispute freeze + verified evidence export + API key revocation (401) verified");

  // 12. Append-only admin test-balance reset (preserves ALL ledger rows, idempotent, requires API_SECRET_KEY)
  const unauthAdj = await fetch(`${base}/api/admin/credit-adjustment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "wrong-secret" },
    body: JSON.stringify({ email: "race@example.com", external_ref: "test-reset:001" }),
  });
  assert.equal(unauthAdj.status, 401);

  const adjRes = await fetch(`${base}/api/admin/credit-adjustment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-admin-secret" },
    body: JSON.stringify({
      email: "race@example.com",
      external_ref: "test-reset:001",
      reason: "Reset Creem test balance without deleting ledger history",
    }),
  });
  assert.equal(adjRes.status, 200);
  const adjData = await adjRes.json();
  assert.equal(adjData.applied, true);
  assert.equal(adjData.previous_balance_micro_usd, 10_000);
  assert.equal(adjData.balance_micro_usd, 0);
  assert.equal(adjData.adjustment_entry.entry_type, "admin_adjustment");
  assert.equal(adjData.adjustment_entry.amount_micro_usd, -10_000);
  assert.ok(adjData.ledger_count >= 6, "All prior ledger rows MUST remain preserved (append-only)");

  // Re-running with same external_ref must be idempotent
  const adjDup = await fetch(`${base}/api/admin/credit-adjustment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-admin-secret" },
    body: JSON.stringify({ email: "race@example.com", external_ref: "test-reset:001" }),
  });
  assert.equal(adjDup.status, 200);
  const adjDupData = await adjDup.json();
  assert.equal(adjDupData.duplicate, true);
  console.log("✅ 12. Append-only admin balance reset (0 rows deleted, idempotent, 401 guarded) verified");

  console.log("\n🎉 ALL 13/13 FAZ 1 ISOLATION, SECURITY & HYBRID CREDITS TESTS PASSED!");
} finally {
  server.close();
}
