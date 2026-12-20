/**
 * Creem.io-compliant Legal Pages (/terms, /privacy, /refunds)
 * and Developer Credit Account Dashboard (/account)
 */
import { CREDIT_PACKS } from "./creem.js";

function getSupportEmail() {
  return (process.env.SUPPORT_EMAIL || "support@adpulsespy.com").trim();
}

function pageShell({ title, description, bodyHtml, baseUrl }) {
  const supportEmail = getSupportEmail();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} — Agent Kiosk</title>
  <meta name="description" content="${description}" />
  <style>
    :root { --bg:#0b0f17; --card:#121826; --border:#243047; --text:#e5ecf6; --muted:#93a4bd; --accent:#3b82f6; --ok:#22c55e; --warn:#f59e0b; --err:#ef4444; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,sans-serif; background:var(--bg); color:var(--text); line-height:1.65; }
    header { border-bottom:1px solid var(--border); background:#0f1522; }
    .nav { max-width:960px; margin:0 auto; padding:14px 20px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; }
    .brand { color:#fff; font-weight:700; text-decoration:none; font-size:1.05rem; }
    .links a { color:var(--muted); text-decoration:none; margin-left:16px; font-size:0.9rem; }
    .links a:hover { color:#fff; }
    main { max-width:960px; margin:0 auto; padding:32px 20px 64px; }
    h1 { font-size:1.85rem; margin:0 0 10px; }
    h2 { font-size:1.25rem; margin:28px 0 10px; border-bottom:1px solid var(--border); padding-bottom:6px; }
    .muted { color:var(--muted); }
    .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:20px; margin:16px 0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:16px; margin:16px 0; }
    button, .btn { background:var(--accent); color:#fff; border:none; border-radius:8px; padding:10px 16px; font-weight:600; cursor:pointer; text-decoration:none; display:inline-block; font-size:0.92rem; }
    button:hover, .btn:hover { opacity:0.92; }
    button.secondary, .btn.secondary { background:transparent; border:1px solid var(--border); color:var(--text); }
    button.danger { background:transparent; border:1px solid var(--err); color:#fca5a5; padding:6px 10px; font-size:0.82rem; }
    input[type="email"], input[type="text"] { width:100%; max-width:360px; padding:10px 12px; border-radius:8px; border:1px solid var(--border); background:#0b0f17; color:#fff; font-size:0.95rem; }
    code, pre { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
    pre { background:#070a10; border:1px solid var(--border); padding:14px; border-radius:8px; overflow-x:auto; font-size:0.84rem; }
    table { width:100%; border-collapse:collapse; font-size:0.88rem; }
    th, td { border-bottom:1px solid var(--border); padding:9px 8px; text-align:left; }
    th { color:var(--muted); font-weight:600; }
    .pill { display:inline-block; font-size:0.75rem; padding:2px 8px; border-radius:999px; border:1px solid var(--border); color:var(--muted); }
    .ok { color:var(--ok); }
    .err { color:#fca5a5; }
    footer { border-top:1px solid var(--border); padding:24px 20px; text-align:center; color:var(--muted); font-size:0.85rem; }
    footer a { color:var(--muted); margin:0 8px; text-decoration:none; }
  </style>
</head>
<body>
  <header>
    <nav class="nav">
      <a class="brand" href="${baseUrl}/">Agent Kiosk</a>
      <div class="links">
        <a href="${baseUrl}/account">Account &amp; Credits</a>
        <a href="${baseUrl}/buy">Pricing</a>
        <a href="${baseUrl}/terms">Terms</a>
        <a href="${baseUrl}/privacy">Privacy</a>
        <a href="${baseUrl}/refunds">Refunds</a>
      </div>
    </nav>
  </header>
  <main>${bodyHtml}</main>
  <footer>
    Agent Kiosk — Developer Data &amp; MCP Intelligence API · Support: <a href="mailto:${supportEmail}">${supportEmail}</a> ·
    <a href="${baseUrl}/terms">Terms</a> · <a href="${baseUrl}/privacy">Privacy</a> · <a href="${baseUrl}/refunds">Refund Policy</a>
  </footer>
</body>
</html>`;
}

export function renderTermsHtml(baseUrl) {
  const supportEmail = getSupportEmail();
  return pageShell({
    title: "Terms of Service",
    description: "Terms of Service for Agent Kiosk Developer API and prepaid API credit packs.",
    baseUrl,
    bodyHtml: `
      <h1>Terms of Service</h1>
      <p class="muted">Last updated: December 20, 2026</p>
      <div class="card">
        <h2>1. Nature of the Service</h2>
        <p>Agent Kiosk provides read-only developer data, web extraction, security auditing, research, and market intelligence APIs (REST and Model Context Protocol / MCP) designed for software engineers and AI agents. <strong>Agent Kiosk is strictly a developer data and software tooling API.</strong> We do not operate a brokerage, cryptocurrency exchange, wallet custody service, escrow, or marketplace, and no API response constitutes financial, legal, or investment advice.</p>

        <h2>2. Hybrid Payment Options &amp; Pricing</h2>
        <p>Every one of our 26 API endpoints is transparently priced between <strong>$0.001 and $0.10 per successful call</strong>. You may pay either:</p>
        <ul>
          <li><strong>Card / Prepaid API Credits (via Creem.io):</strong> Purchase prepaid credit packs ($5, $15, or $50 USD). Creem.io acts as our Merchant of Record and handles payment processing, global sales tax/VAT, and invoicing. Credits are deducted from your balance <em>only when an API call returns HTTP 200</em>; failed upstream calls are automatically released at $0.00 cost.</li>
          <li><strong>Pay-per-call x402 (Base USDC):</strong> Direct per-request settlement via the open x402 protocol without creating an account.</li>
        </ul>

        <h2>3. API Credits, Expiration &amp; Acceptable Use</h2>
        <ul>
          <li>Prepaid API credits are non-transferable, have no cash redemption value outside our Refund Policy, and do not expire while your account remains active and in good standing.</li>
          <li>You are responsible for keeping your API keys (<code>ak_cr_...</code>) confidential. You may revoke keys immediately from your <a href="${baseUrl}/account">Account Dashboard</a>.</li>
          <li>Prohibited uses include abuse of rate limits, automated denial-of-service attacks, scraping content in violation of applicable law, or attempting to bypass billing controls. Accounts involved in chargebacks or refund abuse are automatically suspended.</li>
        </ul>

        <h2>4. Support &amp; Contact</h2>
        <p>For billing, technical support, or compliance inquiries, contact <a href="mailto:${supportEmail}">${supportEmail}</a>.</p>
      </div>
    `,
  });
}

export function renderPrivacyHtml(baseUrl) {
  const supportEmail = getSupportEmail();
  return pageShell({
    title: "Privacy Policy",
    description: "Privacy Policy for Agent Kiosk developer accounts, API keys, and payment webhooks.",
    baseUrl,
    bodyHtml: `
      <h1>Privacy Policy</h1>
      <p class="muted">Last updated: December 20, 2026</p>
      <div class="card">
        <h2>1. Data We Collect</h2>
        <ul>
          <li><strong>Account data:</strong> Your email address for passwordless Magic Link authentication and account notices.</li>
          <li><strong>Billing records:</strong> Order IDs, credit pack codes, and transaction status sent by our Merchant of Record, <strong>Creem.io</strong>. We never see or store your credit card number.</li>
          <li><strong>API usage ledger:</strong> Timestamp, API route called, micro-USD amount deducted, cryptographic response attestation hash, and a one-way salted SHA-256 hash of request IP for abuse prevention and dispute evidence.</li>
          <li><strong>API keys:</strong> Stored exclusively as salted HMAC-SHA256 hashes; plaintext keys are displayed once at creation and never persisted.</li>
        </ul>

        <h2>2. Subprocessors</h2>
        <ul>
          <li><strong>Vercel:</strong> Serverless API hosting.</li>
          <li><strong>Neon:</strong> Managed PostgreSQL database storing accounts and credit ledgers.</li>
          <li><strong>Creem.io:</strong> Merchant of Record for card checkout, tax compliance, and invoicing.</li>
          <li><strong>Mailjet:</strong> Transactional email delivery for Magic Link sign-in.</li>
        </ul>

        <h2>3. Data Deletion &amp; Contact</h2>
        <p>To request account export or deletion (subject to legally required billing retention), email <a href="mailto:${supportEmail}">${supportEmail}</a>.</p>
      </div>
    `,
  });
}

export function renderRefundsHtml(baseUrl) {
  const supportEmail = getSupportEmail();
  return pageShell({
    title: "Refund & Dispute Policy",
    description: "Refund Policy for Agent Kiosk prepaid API credit packs purchased via Creem.io.",
    baseUrl,
    bodyHtml: `
      <h1>Refund &amp; Dispute Policy</h1>
      <p class="muted">Last updated: December 20, 2026</p>
      <div class="card">
        <h2>1. 14-Day Unused Credit Refund Guarantee</h2>
        <p>If you purchase an Agent Kiosk prepaid API credit pack ($5, $15, or $50) through Creem.io and are not satisfied, you may request a refund within <strong>14 calendar days</strong> of purchase:</p>
        <ul>
          <li><strong>Unused balance (0 calls made):</strong> 100% full refund.</li>
          <li><strong>Partially used balance:</strong> Pro-rata refund for the remaining unused credit balance on that order.</li>
          <li><strong>Failed API calls:</strong> You are never billed for server errors or upstream failures — reserved holds are automatically returned to your balance immediately.</li>
        </ul>

        <h2>2. How to Request a Refund</h2>
        <p>Email <a href="mailto:${supportEmail}">${supportEmail}</a> with your account email and Creem order ID. Approved refunds are processed back to your original payment method via Creem.io within 5–10 business days, and the refunded credit amount is automatically deducted from your API balance.</p>

        <h2>3. Chargebacks &amp; Disputes</h2>
        <p>Please contact us before opening a bank chargeback — we resolve valid refund requests quickly. If a chargeback/dispute is filed, the associated API account and keys are automatically frozen while verified API usage logs are submitted to Creem.io.</p>
      </div>
    `,
  });
}

export function renderAccountHtml(baseUrl) {
  const packsJson = JSON.stringify(Object.values(CREDIT_PACKS));
  return pageShell({
    title: "Account & API Credits",
    description: "Manage your Agent Kiosk API credit balance, generate ak_cr_ API keys, and top up with card via Creem.",
    baseUrl,
    bodyHtml: `
      <h1>Agent Kiosk — API Credits &amp; Keys</h1>
      <p class="muted">Pay-per-call with card credits (via Creem.io) or keep using permissionless x402/USDC. Same $0.001–$0.10 pricing across all 26 endpoints; charged only on HTTP 200 success.</p>

      <div id="auth-box" class="card">
        <h2>Sign in with Magic Link</h2>
        <p class="muted">Enter your email to receive a one-time sign-in link (no password required).</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <input id="email-input" type="email" placeholder="you@company.com" />
          <button id="send-link-btn">Send Magic Link</button>
        </div>
        <p id="auth-msg" class="muted" style="margin-top:12px;"></p>
      </div>

      <div id="dash-box" style="display:none;">
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
            <div>
              <span class="pill" id="acct-status">active</span>
              <h2 style="margin:6px 0 4px;border:none;padding:0;" id="acct-email"></h2>
              <div class="muted">Available Balance: <strong style="color:#fff;font-size:1.35rem;" id="acct-bal">$0.00</strong> · Spent: <span id="acct-spent">$0.00</span></div>
            </div>
            <button id="logout-btn" class="secondary">Sign out</button>
          </div>
        </div>

        <h2>Top Up API Credits (Card / Apple Pay / Google Pay via Creem)</h2>
        <div class="grid" id="packs-grid"></div>
        <p id="checkout-msg" class="muted"></p>

        <div class="card">
          <h2>API Keys (<code>ak_cr_...</code>)</h2>
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:14px;">
            <input id="key-name" type="text" placeholder="Key label (e.g. production-agent)" />
            <button id="create-key-btn">Create API Key</button>
          </div>
          <div id="new-key-box" style="display:none;" class="card">
            <strong class="ok">Copy your API key now — it will not be shown again:</strong>
            <pre id="new-key-val"></pre>
            <p class="muted" style="margin:6px 0 0;">Use with header <code>X-API-KEY: ak_cr_...</code> or MCP URL <code>${baseUrl}/mcp?api_key=ak_cr_...</code></p>
          </div>
          <table>
            <thead><tr><th>Name</th><th>Prefix</th><th>Created</th><th>Last Used</th><th></th></tr></thead>
            <tbody id="keys-tbody"></tbody>
          </table>
        </div>

        <div class="card">
          <h2>Recent Credit Ledger</h2>
          <table>
            <thead><tr><th>Time (UTC)</th><th>Type</th><th>Route / Ref</th><th>Amount</th><th>Balance After</th></tr></thead>
            <tbody id="ledger-tbody"></tbody>
          </table>
        </div>
      </div>

      <script>
        const PACKS = ${packsJson};
        const $ = (id) => document.getElementById(id);

        function renderPacks() {
          $("packs-grid").innerHTML = PACKS.map((p) =>
            '<div class="card" style="margin:0;">' +
              '<div class="pill">One-time top-up</div>' +
              '<h3 style="margin:8px 0 4px;">' + p.label + '</h3>' +
              '<p class="muted" style="font-size:0.86rem;min-height:42px;">' + p.approxCalls + '</p>' +
              '<button data-pack="' + p.code + '">Buy $' + p.priceUsd + ' Credits</button>' +
            '</div>'
          ).join("");
          $("packs-grid").querySelectorAll("button[data-pack]").forEach((btn) => {
            btn.addEventListener("click", async () => {
              $("checkout-msg").textContent = "Creating Creem checkout session...";
              const res = await fetch("/api/billing/checkout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ pack_code: btn.dataset.pack }),
              });
              const data = await res.json();
              if (res.ok && data.checkout_url) {
                window.location.href = data.checkout_url;
              } else {
                $("checkout-msg").textContent = data.error || "Checkout unavailable.";
              }
            });
          });
        }

        async function loadAccount() {
          const res = await fetch("/api/account/me");
          if (!res.ok) {
            $("auth-box").style.display = "block";
            $("dash-box").style.display = "none";
            return;
          }
          const d = await res.json();
          $("auth-box").style.display = "none";
          $("dash-box").style.display = "block";
          $("acct-email").textContent = d.user.email;
          $("acct-status").textContent = d.user.status;
          $("acct-bal").textContent = "$" + d.balance_usd;
          $("acct-spent").textContent = "$" + d.lifetime_spent_usd;

          $("keys-tbody").innerHTML = (d.api_keys || []).length
            ? d.api_keys.map((k) =>
                '<tr><td>' + k.name + '</td><td><code>' + k.key_prefix + '_...</code></td><td>' +
                String(k.created_at || "").slice(0, 10) + '</td><td>' +
                (k.last_used_at ? String(k.last_used_at).slice(0, 16) : "Never") +
                '</td><td><button class="danger" data-revoke="' + k.id + '">Revoke</button></td></tr>'
              ).join("")
            : '<tr><td colspan="5" class="muted">No active API keys yet.</td></tr>';

          $("keys-tbody").querySelectorAll("button[data-revoke]").forEach((btn) => {
            btn.addEventListener("click", async () => {
              await fetch("/api/account/keys/" + btn.dataset.revoke, { method: "DELETE" });
              loadAccount();
            });
          });

          $("ledger-tbody").innerHTML = (d.recent_ledger || []).length
            ? d.recent_ledger.map((l) => {
                const rawAmt = Number(l.amount_micro_usd);
                const sign = rawAmt > 0 ? "+" : rawAmt < 0 ? "-" : "";
                const amt = (Math.abs(rawAmt) / 1e6).toFixed(4);
                const bal = (Number(l.balance_after_micro_usd) / 1e6).toFixed(4);
                return '<tr><td>' + String(l.created_at || "").slice(0, 19).replace("T", " ") + '</td><td>' +
                  l.entry_type + '</td><td><code>' + (l.route || l.external_ref || "-") + '</code></td><td>' +
                  sign + "$" + amt + '</td><td>$' + bal + '</td></tr>';
              }).join("")
            : '<tr><td colspan="5" class="muted">No credit activity yet.</td></tr>';
        }

        $("send-link-btn").addEventListener("click", async () => {
          const email = $("email-input").value.trim();
          $("auth-msg").textContent = "Sending magic link...";
          const res = await fetch("/api/auth/magic-link", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          const d = await res.json();
          if (res.ok) {
            $("auth-msg").innerHTML = d.preview_url
              ? 'Dev preview link: <a href="' + d.preview_url + '" style="color:#60a5fa;">Click to sign in</a>'
              : "Check your inbox for your one-time sign-in link (valid 15 min).";
          } else {
            $("auth-msg").textContent = d.error || "Could not send link.";
          }
        });

        $("create-key-btn").addEventListener("click", async () => {
          const name = $("key-name").value.trim() || "Default Key";
          const res = await fetch("/api/account/keys", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
          });
          const d = await res.json();
          if (res.ok && d.api_key) {
            $("new-key-box").style.display = "block";
            $("new-key-val").textContent = d.api_key;
            $("key-name").value = "";
            loadAccount();
          }
        });

        $("logout-btn").addEventListener("click", async () => {
          await fetch("/api/auth/logout", { method: "POST" });
          loadAccount();
        });

        renderPacks();
        loadAccount();
      </script>
    `,
  });
}
