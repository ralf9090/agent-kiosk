/**
 * Agent Kiosk — Explicit Tool Group Classification & Card-Credit Isolation Policy
 *
 * Strictly separates the 26 existing routes into:
 *  - general_b2b (10 routes): general developer, web extraction, security CVE, academic & B2B data tools
 *  - crypto_trading (16 routes): crypto signals, swap calldata, arbitrage, prediction markets & on-chain tools
 *
 * Security policy (default-deny):
 *  - x402 / Base USDC and ak_live_* USDC passes retain access to ALL 26 tools.
 *  - Card-funded credit keys (ak_cr_*) are strictly restricted to general_b2b routes ONLY.
 *    Any call to crypto_trading (or any unclassified route) via ak_cr_* is rejected with HTTP 403
 *    before credit reservation.
 */

export const GENERAL_B2B_ROUTES = Object.freeze([
  "/v1/ping",
  "/v1/chat/completions",
  "/v1/web-extract",
  "/v1/package-audit",
  "/v1/github-intel",
  "/v1/domain-intel",
  "/v1/academic-search",
  "/v1/b2b-company-dossier",
  "/v1/social-search",
  "/v1/maps-leads",
]);

export const CRYPTO_TRADING_ROUTES = Object.freeze([
  "/v1/token-alpha",
  "/v1/token-due-diligence",
  "/v1/defi-swap-quote",
  "/v1/funding-rates",
  "/v1/prediction-arb",
  "/v1/prediction-markets",
  "/v1/defi-yields",
  "/v1/whale-alpha-radar",
  "/v1/wallet-profiler",
  "/v1/security-audit",
  "/v1/compliance-check",
  "/v1/tx-simulate",
  "/v1/macro-radar",
  "/v1/buy-pass",
  "/p/greyridge-swap-gate",
  "/p/greyridge-chain-prices",
]);

const GENERAL_SET = new Set(GENERAL_B2B_ROUTES);
const CRYPTO_SET = new Set(CRYPTO_TRADING_ROUTES);

function normalizeRoutePath(routeOrUrl) {
  const raw = String(routeOrUrl || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) {
    try {
      return new URL(raw).pathname;
    } catch {
      return raw;
    }
  }
  return raw.split("?")[0];
}

export function getRouteGroup(routePath) {
  const clean = normalizeRoutePath(routePath);
  if (GENERAL_SET.has(clean)) return "general_b2b";
  if (CRYPTO_SET.has(clean)) return "crypto_trading";
  return "crypto_trading"; // Default-deny for card credits on unknown/partner routes
}

export function isCardCreditAllowedForRoute(routePath) {
  return GENERAL_SET.has(normalizeRoutePath(routePath));
}
