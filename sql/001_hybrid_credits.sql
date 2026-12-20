-- Agent Kiosk Hybrid Payment Schema (Neon PostgreSQL)
-- Preserves x402/USDC (1e-6 micro-USD precision) alongside Creem.io prepaid API credits.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  email_verified_at TIMESTAMPTZ,
  creem_customer_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'frozen_dispute', 'suspended_refund_abuse')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS magic_links (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  ip_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS credit_accounts (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance_micro_usd BIGINT NOT NULL DEFAULT 0 CHECK (balance_micro_usd >= 0),
  reserved_micro_usd BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micro_usd >= 0),
  deficit_micro_usd BIGINT NOT NULL DEFAULT 0 CHECK (deficit_micro_usd >= 0),
  lifetime_purchased_micro_usd BIGINT NOT NULL DEFAULT 0,
  lifetime_spent_micro_usd BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Default Key',
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  rate_limit_rpm INT NOT NULL DEFAULT 60,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS credit_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  api_key_id UUID REFERENCES api_keys(id) ON DELETE SET NULL,
  route TEXT NOT NULL,
  cost_micro_usd BIGINT NOT NULL CHECK (cost_micro_usd >= 0),
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'held'
    CHECK (status IN ('held', 'captured', 'released')),
  response_cache JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalized_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_holds_idem
  ON credit_holds(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_credit_holds_expiring
  ON credit_holds(user_id, expires_at)
  WHERE status = 'held';

CREATE TABLE IF NOT EXISTS credit_ledger (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_type TEXT NOT NULL
    CHECK (entry_type IN ('topup', 'usage_debit', 'refund_clawback', 'dispute_freeze', 'admin_adjustment')),
  amount_micro_usd BIGINT NOT NULL,
  balance_after_micro_usd BIGINT NOT NULL,
  route TEXT,
  hold_id UUID UNIQUE REFERENCES credit_holds(id) ON DELETE SET NULL,
  external_ref TEXT UNIQUE,
  request_meta JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_time ON credit_ledger(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS creem_orders (
  creem_order_id TEXT PRIMARY KEY,
  creem_checkout_id TEXT UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_code TEXT NOT NULL,
  gross_amount_cents INT NOT NULL,
  credited_micro_usd BIGINT NOT NULL,
  refunded_micro_usd BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'paid'
    CHECK (status IN ('paid', 'partially_refunded', 'refunded', 'disputed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider_event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
