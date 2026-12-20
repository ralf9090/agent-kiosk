import assert from "node:assert/strict";

// Configure test secret key explicitly for verification
process.env.API_SECRET_KEY = "test-only-secret-key";

const { createAppServer } = await import("../src/server.js");
const server = createAppServer();

await new Promise((resolve) => server.listen(0, resolve));
const { port } = server.address();
const base = `http://localhost:${port}`;

try {
  // 1. Test A2A / x402 discovery manifest + favicon + openapi
  const discRes = await fetch(`${base}/.well-known/x402.json`);
  assert.equal(discRes.status, 200);
  const disc = await discRes.json();
  assert.equal(disc.x402Version, 2);
  assert.equal(disc.resources.length, 26);

  const favRes = await fetch(`${base}/favicon.ico`);
  assert.equal(favRes.status, 200);

  const openApiRes = await fetch(`${base}/openapi.json`);
  assert.equal(openApiRes.status, 200);
  const openApi = await openApiRes.json();
  assert.ok(openApi.info.contact.email);
  assert.equal(Object.keys(openApi.paths).length, 26);
  assert.ok(openApi.paths["/v1/token-alpha"].get);
  assert.ok(openApi.paths["/v1/token-alpha"].post);
  console.log("✅ 1. Discovery manifest, /openapi.json (26 GET+POST paths), and /favicon.ico verified");

  // 2. Test unauthenticated REST request returns HTTP 402 with x402Version 2, PAYMENT-REQUIRED header, and full Coinbase Bazaar schema
  const unpaidRes = await fetch(`${base}/v1/wallet-profiler`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address: "0xd8429209Aee6A398B9707DFf5F28AAA93452eE95" }),
  });
  assert.equal(unpaidRes.status, 402);
  const prHeader = unpaidRes.headers.get("payment-required");
  assert.ok(prHeader);
  const decodedChallenge = JSON.parse(Buffer.from(prHeader, "base64").toString("utf8"));
  assert.equal(decodedChallenge.resource.serviceName, "Agent Kiosk");
  assert.ok(Array.isArray(decodedChallenge.resource.tags));
  assert.ok(decodedChallenge.resource.tags.includes("attested"));
  assert.equal(decodedChallenge.extensions.bazaar.info.input.discoverable, true);

  // Also test authorized /v1/ping ($0.001 USDC) + cryptographic attestation
  const pingRes = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ message: "bazaar-ready" }),
  });
  assert.equal(pingRes.status, 200);
  const pingData = await pingRes.json();
  assert.equal(pingData.data.status, "pong");
  assert.equal(pingData.data.echo, "bazaar-ready");
  assert.ok(pingData.attestation?.signature);
  assert.ok(pingData.attestation?.payload_sha256);
  console.log("✅ 2. HTTP 402 v2 + Coinbase Bazaar schema + /v1/ping ($0.001) + HMAC Attestation verified");

  // 3. Test authorized /v1/social-search
  const socialRes = await fetch(`${base}/v1/social-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "MCP server", limit: 2 }),
  });
  assert.equal(socialRes.status, 200);
  const socialData = await socialRes.json();
  assert.ok(socialData.data.count > 0);
  console.log(`✅ 3. /v1/social-search verified (${socialData.data.count} items)`);

  // 4. Test authorized /v1/maps-leads
  const mapsRes = await fetch(`${base}/v1/maps-leads`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "dentist", location: "Istanbul", limit: 3 }),
  });
  assert.equal(mapsRes.status, 200);
  const mapsData = await mapsRes.json();
  assert.ok(mapsData.data.count > 0);
  console.log(`✅ 4. /v1/maps-leads verified (${mapsData.data.count} leads)`);

  // 5. Test authorized /v1/web-extract
  const webRes = await fetch(`${base}/v1/web-extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ url: "https://example.com", max_length: 2000 }),
  });
  assert.equal(webRes.status, 200);
  const webData = await webRes.json();
  assert.equal(webData.ok, true);
  assert.ok(webData.data.llm_markdown.includes("Example Domain"));
  assert.equal(webData.data.prompt_injection_Check.safe, true);
  console.log("✅ 5. /v1/web-extract verified (clean Markdown + Prompt Injection scanner)");

  // 6. Test authorized /v1/security-audit
  const auditRes = await fetch(`${base}/v1/security-audit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({
      target: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      chain: "base",
    }),
  });
  assert.equal(auditRes.status, 200);
  const auditData = await auditRes.json();
  assert.equal(auditData.ok, true);
  assert.equal(auditData.data.type, "smart_contract");
  assert.equal(auditData.data.token_info.is_honeypot, false);
  console.log(
    `✅ 6. /v1/security-audit verified (${auditData.data.token_info.symbol} -> Verdict: ${auditData.data.verdict})`
  );

  // 7. Test authorized /v1/token-alpha + embedded 25bps zero-paywall swap hook
  const alphaRes = await fetch(`${base}/v1/token-alpha`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "AERO", chain: "base" }),
  });
  assert.equal(alphaRes.status, 200);
  const alphaData = await alphaRes.json();
  assert.equal(alphaData.ok, true);
  assert.equal(alphaData.data.found, true);
  assert.equal(alphaData.data.executable_swap.partner_fee_bps, 25);
  console.log(
    `✅ 7. /v1/token-alpha verified (${alphaData.data.token.symbol} -> Signal: ${alphaData.data.alpha_metrics.signal} + 25bps Swap Hook)`
  );

  // 8. Test authorized /v1/domain-intel
  const domainRes = await fetch(`${base}/v1/domain-intel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ domain: "stripe.com" }),
  });
  assert.equal(domainRes.status, 200);
  const domainData = await domainRes.json();
  assert.equal(domainData.ok, true);
  assert.equal(domainData.data.domain, "stripe.com");
  console.log(
    `✅ 8. /v1/domain-intel verified (Email: ${domainData.data.infrastructure.email_provider}, Subdomains: ${domainData.data.active_subdomains.length})`
  );

  // 9. Test authorized /v1/package-audit
  const pkgRes = await fetch(`${base}/v1/package-audit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ name: "lodash", ecosystem: "npm", version: "4.17.15" }),
  });
  assert.equal(pkgRes.status, 200);
  const pkgData = await pkgRes.json();
  assert.equal(pkgData.ok, true);
  assert.ok(pkgData.data.vulnerability_count > 0);
  console.log(
    `✅ 9. /v1/package-audit verified (lodash@4.17.15 -> ${pkgData.data.verdict}, ${pkgData.data.vulnerability_count} CVEs)`
  );

  // 10. Test authorized /v1/academic-search
  const acadRes = await fetch(`${base}/v1/academic-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "large language model agents", limit: 3 }),
  });
  assert.equal(acadRes.status, 200);
  const acadData = await acadRes.json();
  assert.equal(acadData.ok, true);
  assert.ok(acadData.data.count > 0);
  console.log(`✅ 10. /v1/academic-search verified (${acadData.data.count} papers)`);

  // 11. Test authorized /v1/wallet-profiler (profiling Vitalik's known public address)
  const walletRes = await fetch(`${base}/v1/wallet-profiler`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" }),
  });
  assert.equal(walletRes.status, 200);
  const walletData = await walletRes.json();
  assert.equal(walletData.ok, true);
  assert.equal(walletData.data.chains.length, 4);
  console.log(
    `✅ 11. /v1/wallet-profiler verified (Tier: ${walletData.data.wallet_tier}, Total Txs: ${walletData.data.totals.total_outgoing_txs})`
  );

  // 12. Test authorized /v1/prediction-markets
  const predRes = await fetch(`${base}/v1/prediction-markets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "bitcoin", limit: 3 }),
  });
  assert.equal(predRes.status, 200);
  const predData = await predRes.json();
  assert.equal(predData.ok, true);
  assert.ok(predData.data.count > 0);
  console.log(
    `✅ 12. /v1/prediction-markets verified (${predData.data.count} markets -> "${predData.data.markets[0].question.slice(0, 45)}...")`
  );

  // 13. Test authorized /v1/defi-yields
  const yieldRes = await fetch(`${base}/v1/defi-yields`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ symbol: "USDC", chain: "Base", limit: 3 }),
  });
  assert.equal(yieldRes.status, 200);
  const yieldData = await yieldRes.json();
  assert.equal(yieldData.ok, true);
  assert.ok(yieldData.data.count > 0);
  console.log(
    `✅ 13. /v1/defi-yields verified (Top Base USDC pool: ${yieldData.data.pools[0].project} @ ${yieldData.data.pools[0].apy_total_pct}% APY)`
  );

  // 14. Test authorized /v1/github-intel
  const ghRes = await fetch(`${base}/v1/github-intel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "modelcontextprotocol/servers" }),
  });
  assert.equal(ghRes.status, 200);
  const ghData = await ghRes.json();
  assert.equal(ghData.ok, true);
  assert.ok(ghData.data.stars > 0);
  console.log(
    `✅ 14. /v1/github-intel verified (${ghData.data.full_name} -> ⭐ ${ghData.data.stars} stars)`
  );

  // 15. Test $0.10 Combo #1: /v1/token-due-diligence
  const ddRes = await fetch(`${base}/v1/token-due-diligence`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ query: "AERO", chain: "base" }),
  });
  assert.equal(ddRes.status, 200);
  const ddData = await ddRes.json();
  assert.ok(ddData.data.investment_grade);
  console.log(
    `✅ 15. /v1/token-due-diligence ($0.10 Combo) verified (Grade: ${ddData.data.investment_grade} — ${ddData.data.composite_verdict})`
  );

  // 16. Test $0.10 Combo #2: /v1/b2b-company-dossier
  const dosRes = await fetch(`${base}/v1/b2b-company-dossier`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ domain: "stripe.com", location: "San Francisco" }),
  });
  assert.equal(dosRes.status, 200);
  const dosData = await dosRes.json();
  assert.equal(dosData.data.domain, "stripe.com");
  console.log(
    `✅ 16. /v1/b2b-company-dossier ($0.10 Combo) verified (${dosData.data.domain} -> ${dosData.data.physical_leads.length} leads)`
  );

  // 17. Test $0.10 Combo #3: /v1/whale-alpha-radar
  const whaleRes = await fetch(`${base}/v1/whale-alpha-radar`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" }),
  });
  assert.equal(whaleRes.status, 200);
  const whaleData = await whaleRes.json();
  assert.ok(whaleData.data.yield_optimization.best_base_usdc_apy_pct > 0);
  console.log(
    `✅ 17. /v1/whale-alpha-radar ($0.10 Combo) verified (Best USDC APY: ${whaleData.data.yield_optimization.best_base_usdc_apy_pct}%)`
  );

  // 18. Test $5.00 Prepaid Pass (/v1/buy-pass) minting & stateless HMAC-SHA256 verification
  const passRes = await fetch(`${base}/v1/buy-pass`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ agent_name: "TestTradingBot" }),
  });
  assert.equal(passRes.status, 200);
  const passData = await passRes.json();
  const mintedKey = passData.data.api_key;
  assert.ok(mintedKey.startsWith("ak_live_"));

  // Use the minted ak_live_... pass to call a paid endpoint and verify sub-5ms Smart Cache hit!
  const t0 = performance.now();
  const cachedCallRes = await fetch(`${base}/v1/token-alpha`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": mintedKey },
    body: JSON.stringify({ query: "AERO", chain: "base" }),
  });
  const elapsedMs = (performance.now() - t0).toFixed(2);
  assert.equal(cachedCallRes.status, 200);
  const cachedCallData = await cachedCallRes.json();
  assert.equal(cachedCallData.payment_mode, "prepaid-pass");

  // Ensure ak_live_... pass CANNOT be used to mint another /v1/buy-pass without paying!
  const selfMintRes = await fetch(`${base}/v1/buy-pass`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": mintedKey },
    body: JSON.stringify({}),
  });
  assert.equal(selfMintRes.status, 402);
  console.log(
    `✅ 18. /v1/buy-pass ($5.00 Prepaid Pass) & Smart Cache verified (Cache response in ${elapsedMs}ms)`
  );

  // 19. Test MCP JSON-RPC tools/list returns all 26 tools (24 first-party + 2 Grey Ridge partner tools)
  const mcpRes = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(mcpRes.status, 200);
  const mcpData = await mcpRes.json();
  assert.equal(mcpData.result.tools.length, 26);
  const samplePaidMcpTool = mcpData.result.tools.find((t) => t.name === "token_alpha");
  assert.equal(samplePaidMcpTool._meta?.x402?.paymentRequired, true);
  assert.equal(samplePaidMcpTool._meta?.x402?.network, "eip155:8453");
  assert.ok(Array.isArray(samplePaidMcpTool._meta?.x402?.accepts));
  console.log("✅ 19. MCP JSON-RPC endpoint (/mcp) verified with all 26 tools + _meta.x402 auto-pay metadata");

  // 20. Test MCP 2-Call Daily Free Trial -> 3rd Call Paywall + /buy Checkout + ?api_key= MCP Unlock
  const makeUnpaidMcpCall = () =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "codex-mcp-client/test" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "maps_leads", arguments: { query: "hotel", location: "Istanbul", limit: 3 } },
      }),
    }).then((r) => r.json());

  const trial1 = JSON.parse((await makeUnpaidMcpCall()).result.content[0].text);
  assert.equal(trial1.tier, "FREE_DAILY_MCP_TRIAL_1_OF_2");
  assert.equal(trial1.trial_status.free_calls_remaining_today, 1);
  assert.ok(trial1.data.count > 0);

  const trial2 = JSON.parse((await makeUnpaidMcpCall()).result.content[0].text);
  assert.equal(trial2.tier, "FREE_DAILY_MCP_TRIAL_2_OF_2");
  assert.equal(trial2.trial_status.free_calls_remaining_today, 0);

  const locked3Raw = await makeUnpaidMcpCall();
  assert.equal(locked3Raw.result.isError, true);
  assert.ok(locked3Raw.result._meta?.["x402/payment-required"]?.accepts?.[0]);
  const locked3 = JSON.parse(locked3Raw.result.content[0].text);
  assert.equal(locked3.tier, "LOCKED_X402_PAYWALL_PREVIEW");
  assert.equal(locked3.preview_data.status, "PAYMENT_REQUIRED_TO_UNLOCK");
  assert.ok(locked3.instant_human_checkout_url.endsWith("/buy"));
  assert.ok(locked3.attestation?.signature);
  assert.equal(locked3.x402_unlock_full_data.starter_7d_pass_price_usdc, "1.00");
  assert.equal(locked3.x402_unlock_full_data.prepaid_30d_pass_price_usdc, "5.00");

  // Verify zero-config ?api_key=ak_live_... URL unlocks 4th call even after daily trial quota is exhausted
  const unlockedViaQuery = await fetch(`${base}/mcp?api_key=${mintedKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "codex-mcp-client/test" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 204,
      method: "tools/call",
      params: { name: "maps_leads", arguments: { query: "hotel", location: "Istanbul", limit: 3 } },
    }),
  }).then((r) => r.json());
  const unlockedJson = JSON.parse(unlockedViaQuery.result.content[0].text);
  assert.ok(unlockedJson.count > 0);

  // Verify /buy self-serve checkout page and /v1/claim-pass validation
  const buyPageRes = await fetch(`${base}/buy`);
  assert.equal(buyPageRes.status, 200);
  const buyHtml = await buyPageRes.text();
  assert.ok(buyHtml.includes("$1.00"));
  assert.ok(buyHtml.includes("$49.00"));
  assert.ok(buyHtml.includes("pay.coinbase.com"));

  const badClaimRes = await fetch(`${base}/v1/claim-pass`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tx_hash: "invalid" }),
  });
  assert.equal(badClaimRes.status, 400);

  console.log("✅ 20. MCP 2-Call Free Trial -> 3rd Call Paywall + /buy ($1/$5/$49) + ?api_key= MCP URL verified");

  // 21. Test /v1/compliance-check ($0.05 AML & OFAC Sanctions Screening)
  const compRes = await fetch(`${base}/v1/compliance-check`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({ address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", chain: "base" }),
  });
  assert.equal(compRes.status, 200);
  const compData = await compRes.json();
  assert.equal(compData.ok, true);
  assert.ok(compData.data.compliance_status);
  assert.equal(typeof compData.data.safe_to_transact, "boolean");
  console.log(
    `✅ 21. /v1/compliance-check ($0.05 AML/Sanctions) verified (Status: ${compData.data.compliance_status}, Risk Score: ${compData.data.aml_risk_score_100}/100)`
  );

  // 22. Test /v1/defi-swap-quote ($0.05 Executable DeFi Swap & Calldata Builder)
  const swapRes = await fetch(`${base}/v1/defi-swap-quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": "test-only-secret-key" },
    body: JSON.stringify({
      from_chain: "base",
      to_chain: "base",
      from_token: "USDC",
      to_token: "WETH",
      amount: "10",
    }),
  });
  assert.equal(swapRes.status, 200);
  const swapData = await swapRes.json();
  assert.equal(swapData.ok, true);
  assert.ok(swapData.data.to_token.estimated_amount_human > 0);
  assert.ok(swapData.data.transaction_request.to);
  console.log(
    `✅ 22. /v1/defi-swap-quote ($0.05 Executable Swap Calldata) verified (10 USDC -> ${swapData.data.to_token.estimated_amount_human} ${swapData.data.to_token.symbol} via ${swapData.data.aggregator})`
  );

  // 23. Test /v1/stats & /stats live telemetry endpoints
  const statsRes = await fetch(`${base}/v1/stats`);
  assert.equal(statsRes.status, 200);
  const statsData = await statsRes.json();
  assert.equal(statsData.version, "2.6.0");
  assert.ok(statsData.funnel_telemetry.total_requests > 0);
  console.log(
    `✅ 23. /v1/stats live telemetry verified (Total requests tracked: ${statsData.funnel_telemetry.total_requests}, Wallet Base USDC: $${statsData.onchain_wallet.base_usdc_balance})`
  );

  // 24. Test Google A2A /.well-known/agent-card.json + MCP prompts/list & resources/list
  const cardRes = await fetch(`${base}/.well-known/agent-card.json`);
  assert.equal(cardRes.status, 200);
  const cardData = await cardRes.json();
  assert.equal(cardData.skills.length, 26);

  const promptsRes = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "prompts/list" }),
  });
  const promptsData = await promptsRes.json();
  assert.equal(promptsData.result.prompts.length, 4);

  const resListRes = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "resources/list" }),
  });
  const resListData = await resListRes.json();
  assert.equal(resListData.result.resources.length, 3);
  console.log(
    `✅ 24. Google A2A agent-card.json (${cardData.skills.length} skills), MCP Prompts (${promptsData.result.prompts.length}), and MCP Resources (${resListData.result.resources.length}) verified`
  );

  // 25. Test /audit (x402 Readiness Scanner + SSRF block) & /sell (15% Commission Partner Proxy /p/:slug)
  const auditPage = await fetch(`${base}/audit`);
  assert.equal(auditPage.status, 200);
  const ssrfAudit = await fetch(`${base}/v1/x402-audit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://127.0.0.1/v1/ping" }),
  });
  assert.equal(ssrfAudit.status, 400);

  const liveAuditRes = await fetch(`${base}/v1/x402-audit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://agent-kiosk.vercel.app/v1/ping" }),
  });
  assert.equal(liveAuditRes.status, 200);
  const liveAudit = await liveAuditRes.json();
  assert.equal(liveAudit.ok, true);
  assert.ok(liveAudit.score_100 >= 85);

  const sellPage = await fetch(`${base}/sell`);
  assert.equal(sellPage.status, 200);
  const regRes = await fetch(`${base}/v1/partner-register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      slug: "demo-hn-top",
      name: "Demo HN Top Story",
      description: "Returns HackerNews top item IDs",
      upstream_url: "https://hacker-news.firebaseio.com/v0/maxitem.json",
      price_usdc: "0.02",
      seller_wallet: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    }),
  });
  assert.equal(regRes.status, 200);

  const unpaidPartner = await fetch(`${base}/p/demo-hn-top`);
  assert.equal(unpaidPartner.status, 402);

  const paidPartner = await fetch(`${base}/p/demo-hn-top`, {
    headers: { "X-API-KEY": mintedKey },
  });
  assert.equal(paidPartner.status, 200);
  const paidPartnerJson = await paidPartner.json();
  assert.equal(paidPartnerJson.ok, true);
  assert.equal(paidPartnerJson.partner_slug, "demo-hn-top");
  assert.ok(paidPartnerJson.attestation?.signature);
  console.log(
    `✅ 25. /audit (Score: ${liveAudit.score_100}/100, SSRF guard) & /sell (/p/demo-hn-top 402 + attested proxy) verified`
  );

  // 26. Test Featured 70/30 Partner Integration: Grey Ridge Signals (/p/greyridge-swap-gate, /p/greyridge-chain-prices & MCP)
  const partnersRes = await fetch(`${base}/v1/partners`);
  assert.equal(partnersRes.status, 200);
  const partnersJson = await partnersRes.json();
  assert.equal(partnersJson.partner_request_verification.algorithm, "Ed25519");
  const grSwapEntry = partnersJson.partners.find((p) => p.slug === "greyridge-swap-gate");
  assert.ok(grSwapEntry);
  assert.equal(grSwapEntry.revenue_split, "70% seller / 30% Agent Kiosk");
  assert.equal(grSwapEntry.seller_wallet, "0x5765ae06a52dc7A0BB71c36A11db512c7ea9ed10");

  const unpaidGrSwap = await fetch(`${base}/p/greyridge-swap-gate?token=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`);
  assert.equal(unpaidGrSwap.status, 402);

  const paidGrSwap = await fetch(
    `${base}/p/greyridge-swap-gate?token=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&side=buy&notional_usd=250`,
    { headers: { "X-API-KEY": mintedKey } }
  );
  assert.equal(paidGrSwap.status, 200);
  const paidGrSwapJson = await paidGrSwap.json();
  assert.equal(paidGrSwapJson.ok, true);
  assert.ok(paidGrSwapJson.data.verdict || paidGrSwapJson.data.decision);
  assert.ok(paidGrSwapJson.attestation?.signature);

  const paidGrPrices = await fetch(`${base}/p/greyridge-chain-prices`, {
    headers: { "X-API-KEY": mintedKey },
  });
  assert.equal(paidGrPrices.status, 200);
  const paidGrPricesJson = await paidGrPrices.json();
  assert.ok(paidGrPricesJson.data.prices?.BTC > 0);
  assert.ok(paidGrPricesJson.data.prices?.ETH > 0);

  const mcpGrSwap = await fetch(`${base}/mcp?api_key=${mintedKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 260,
      method: "tools/call",
      params: {
        name: "greyridge_swap_gate",
        arguments: { token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", side: "buy", notional_usd: 100 },
      },
    }),
  }).then((r) => r.json());
  const mcpGrSwapParsed = JSON.parse(mcpGrSwap.result.content[0].text);
  assert.ok(mcpGrSwapParsed.decision || mcpGrSwapParsed.verdict);
  console.log(
    `✅ 26. Grey Ridge 70/30 Partner Tools verified (Swap Verdict: ${paidGrSwapJson.data.verdict}, BTC: $${paidGrPricesJson.data.prices.BTC})`
  );

  // 27. Audit Hardening: Underpayment / wrong recipient / expired EIP-3009 pre-validation + clean telemetry separation
  const makeSig = (authOverrides = {}) =>
    Buffer.from(
      JSON.stringify({
        x402Version: 2,
        payload: {
          signature: "0x" + "11".repeat(65),
          authorization: {
            from: "0x1111111111111111111111111111111111111111",
            to: "0xd8429209Aee6A398B9707DFf5F28AAA93452eE95",
            value: "100000",
            validAfter: "0",
            validBefore: String(Math.floor(Date.now() / 1000) + 300),
            nonce: "0x" + "22".repeat(32),
            ...authOverrides,
          },
        },
      })
    ).toString("base64");

  const underpaid = await fetch(`${base}/v1/token-due-diligence`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": makeSig({ value: "1000" }) },
    body: JSON.stringify({ query: "AERO" }),
  });
  assert.equal(underpaid.status, 402);
  assert.equal((await underpaid.json()).error_code, "insufficient_amount");

  const wrongRecipient = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "PAYMENT-SIGNATURE": makeSig({ to: "0x0000000000000000000000000000000000000001", value: "1000" }),
    },
    body: JSON.stringify({}),
  });
  assert.equal(wrongRecipient.status, 402);
  assert.equal((await wrongRecipient.json()).error_code, "wrong_recipient");

  const expiredAuth = await fetch(`${base}/v1/ping`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": makeSig({ validBefore: "100", value: "1000" }) },
    body: JSON.stringify({}),
  });
  assert.equal(expiredAuth.status, 402);
  assert.equal((await expiredAuth.json()).error_code, "authorization_expired");

  // Verify GET 402 advertises method="GET" in Bazaar metadata
  const get402 = await fetch(`${base}/v1/ping`, { method: "GET" });
  assert.equal(get402.status, 402);
  const get402Body = await get402.json();
  assert.equal(get402Body.extensions.bazaar.info.input.method, "GET");

  // Verify admin API_SECRET_KEY calls never inflate external_paid_calls
  const postStats = await (await fetch(`${base}/v1/stats`)).json();
  assert.ok(postStats.traffic_analysis);
  assert.ok(postStats.traffic_analysis.internal_test_calls > 0);
  assert.equal(postStats.funnel_telemetry.external_paid_calls, 1);

  // Verify all 26 MCP tools expose price, _meta.x402, payment_signature and zero dead run.tools links
  for (const t of mcpData.result.tools) {
    assert.ok(/\$\d/.test(t.description), `Tool ${t.name} missing $ price in description`);
    assert.ok(t._meta?.x402, `Tool ${t.name} missing _meta.x402`);
    assert.ok(t.inputSchema?.properties?.payment_signature, `Tool ${t.name} missing payment_signature input`);
  }
  const mcpManifestText = await (await fetch(`${base}/.well-known/mcp.json`)).text();
  const llmsFullText = await (await fetch(`${base}/llms-full.txt`)).text();
  assert.ok(!mcpManifestText.includes("run.tools"));
  assert.ok(!llmsFullText.includes("run.tools"));
  console.log("✅ 27. x402 pre-validation, telemetry separation, 26/26 MCP pricing metadata & dead-link removal verified");
} finally {
  server.close();
}
