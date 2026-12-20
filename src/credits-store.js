/**
 * Agent Kiosk — Atomic Hybrid Credits Ledger & Auth Store
 * Supports Neon PostgreSQL (@neondatabase/serverless Pool with real ACID transactions)
 * and an identical-contract in-memory store strictly for automated tests.
 *
 * All monetary amounts are integer micro-USD (1 USD = 1_000_000 micro_usd),
 * matching x402 PRICING[route].amount 1:1 with zero floating-point drift.
 */
import crypto from "node:crypto";
import { Pool } from "@neondatabase/serverless";

export const MICRO_USD_PER_USD = 1_000_000;
const DEFAULT_HOLD_TTL_SEC = 90;
const MAGIC_LINK_TTL_SEC = 15 * 60; // 15 minutes
const SESSION_TTL_SEC = 14 * 86400; // 14 days
const FALLBACK_PEPPER = crypto.randomBytes(32).toString("hex");

function getPepper() {
  return (
    process.env.CREDITS_KEY_PEPPER ||
    process.env.PASS_SIGNING_SECRET ||
    process.env.API_SECRET_KEY ||
    FALLBACK_PEPPER
  );
}

export function hashSecret(rawValue) {
  return crypto
    .createHmac("sha256", getPepper())
    .update(String(rawValue || ""))
    .digest("hex");
}

export function hashIp(ip) {
  if (!ip) return null;
  return crypto
    .createHash("sha256")
    .update(`${getPepper()}:${String(ip)}`)
    .digest("hex")
    .slice(0, 24);
}

export function formatMicroUsd(microUsd) {
  const raw = Math.trunc(Number(microUsd || 0));
  const abs = Math.abs(raw);
  const sign = raw < 0 ? "-" : "";
  const n = abs / MICRO_USD_PER_USD;
  // Keep 4 decimals whenever there are sub-cent micro-USD digits so $4.9990 never rounds up to $5.00
  const hasSubCent = abs % 10_000 !== 0;
  return `${sign}${n.toFixed(hasSubCent ? 4 : 2)}`;
}

export function normalizeEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) || clean.length > 254) {
    return null;
  }
  return clean;
}

function generateApiKeyMaterial() {
  const prefixHex = crypto.randomBytes(4).toString("hex");
  const secretHex = crypto.randomBytes(20).toString("hex");
  const keyPrefix = `ak_cr_${prefixHex}`;
  const rawKey = `${keyPrefix}_${secretHex}`;
  return { keyPrefix, rawKey, keyHash: hashSecret(rawKey) };
}

function generateOpaqueToken() {
  const raw = crypto.randomBytes(32).toString("base64url");
  return { raw, hash: hashSecret(raw) };
}

/**
 * Real Neon PostgreSQL ACID Store
 */
export function createPostgresCreditsStore(connectionString) {
  const pool = new Pool({ connectionString });

  async function withTx(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {}
      throw err;
    } finally {
      client.release();
    }
  }

  async function ensureUserTx(client, email, creemCustomerId = null) {
    const norm = normalizeEmail(email);
    if (!norm) throw new Error("Invalid email address.");

    const existing = await client.query(
      `SELECT id, email, status, creem_customer_id FROM users WHERE email = $1 FOR UPDATE`,
      [norm]
    );
    let user;
    if (existing.rows.length > 0) {
      user = existing.rows[0];
      if (creemCustomerId && !user.creem_customer_id) {
        await client.query(
          `UPDATE users SET creem_customer_id = $2, updated_at = NOW() WHERE id = $1`,
          [user.id, creemCustomerId]
        );
        user.creem_customer_id = creemCustomerId;
      }
    } else {
      const ins = await client.query(
        `INSERT INTO users (email, creem_customer_id) VALUES ($1, $2)
         RETURNING id, email, status, creem_customer_id`,
        [norm, creemCustomerId]
      );
      user = ins.rows[0];
    }

    await client.query(
      `INSERT INTO credit_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [user.id]
    );
    return user;
  }

  async function reapExpiredHoldsTx(client, userId) {
    const expired = await client.query(
      `UPDATE credit_holds
       SET status = 'released', finalized_at = NOW(), idempotency_key = NULL
       WHERE user_id = $1 AND status = 'held' AND expires_at < NOW()
       RETURNING cost_micro_usd`,
      [userId]
    );
    if (expired.rows.length === 0) return 0;
    const totalRelease = expired.rows.reduce((acc, r) => acc + Number(r.cost_micro_usd), 0);
    if (totalRelease > 0) {
      await client.query(
        `UPDATE credit_accounts
         SET balance_micro_usd = balance_micro_usd + $2,
             reserved_micro_usd = GREATEST(0, reserved_micro_usd - $2),
             updated_at = NOW()
         WHERE user_id = $1`,
        [userId, totalRelease]
      );
    }
    return totalRelease;
  }

  return {
    backend: "postgres",

    async close() {
      await pool.end();
    },

    async createUserOrFind(email) {
      return withTx((c) => ensureUserTx(c, email));
    },

    async createMagicLink(email, ip = null) {
      return withTx(async (c) => {
        const user = await ensureUserTx(c, email);
        const { raw, hash } = generateOpaqueToken();
        const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_SEC * 1000);
        await c.query(
          `INSERT INTO magic_links (token_hash, user_id, expires_at, ip_hash)
           VALUES ($1, $2, $3, $4)`,
          [hash, user.id, expiresAt.toISOString(), hashIp(ip)]
        );
        return { user, rawToken: raw, expiresAt: expiresAt.toISOString() };
      });
    },

    async verifyMagicLink(rawToken) {
      if (!rawToken) return null;
      const tokenHash = hashSecret(rawToken);
      return withTx(async (c) => {
        const ml = await c.query(
          `UPDATE magic_links
           SET consumed_at = NOW()
           WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
           RETURNING user_id`,
          [tokenHash]
        );
        if (ml.rows.length === 0) return null;
        const userId = ml.rows[0].user_id;
        await c.query(
          `UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()), updated_at = NOW()
           WHERE id = $1`,
          [userId]
        );
        const sess = generateOpaqueToken();
        const sessExp = new Date(Date.now() + SESSION_TTL_SEC * 1000);
        await c.query(
          `INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
          [sess.hash, userId, sessExp.toISOString()]
        );
        const u = await c.query(`SELECT id, email, status FROM users WHERE id = $1`, [userId]);
        return { user: u.rows[0], sessionToken: sess.raw, expiresAt: sessExp.toISOString() };
      });
    },

    async verifySession(sessionToken) {
      if (!sessionToken) return null;
      const hash = hashSecret(sessionToken);
      const res = await pool.query(
        `SELECT u.id, u.email, u.status, u.creem_customer_id
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()`,
        [hash]
      );
      return res.rows[0] || null;
    },

    async revokeSession(sessionToken) {
      if (!sessionToken) return;
      await pool.query(`UPDATE auth_sessions SET revoked_at = NOW() WHERE token_hash = $1`, [
        hashSecret(sessionToken),
      ]);
    },

    async createApiKey(userId, name = "Default Key") {
      const safeName = String(name || "Default Key").trim().slice(0, 64) || "Default Key";
      const { keyPrefix, rawKey, keyHash } = generateApiKeyMaterial();
      const res = await pool.query(
        `INSERT INTO api_keys (user_id, name, key_prefix, key_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, key_prefix, rate_limit_rpm, created_at`,
        [userId, safeName, keyPrefix, keyHash]
      );
      return { ...res.rows[0], api_key: rawKey };
    },

    async revokeApiKey(userId, keyId) {
      const res = await pool.query(
        `UPDATE api_keys SET revoked_at = NOW()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [keyId, userId]
      );
      return res.rows.length > 0;
    },

    async verifyCreditApiKey(rawKey) {
      if (!rawKey || !rawKey.startsWith("ak_cr_")) return null;
      const keyHash = hashSecret(rawKey);
      const res = await pool.query(
        `SELECT k.id AS api_key_id, k.user_id, k.key_prefix, k.rate_limit_rpm,
                u.email, u.status AS account_status
         FROM api_keys k
         JOIN users u ON u.id = k.user_id
         WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
        [keyHash]
      );
      if (res.rows.length === 0) return null;
      pool.query(`UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`, [res.rows[0].api_key_id]).catch(() => {});
      return res.rows[0];
    },

    async reserveCredit({
      userId,
      apiKeyId = null,
      route,
      costMicroUsd,
      idempotencyKey = null,
      holdTtlSec = DEFAULT_HOLD_TTL_SEC,
    }) {
      const cost = Math.max(0, Math.trunc(Number(costMicroUsd || 0)));
      const cleanIdem = idempotencyKey ? String(idempotencyKey).trim().slice(0, 128) : null;

      return withTx(async (c) => {
        const uRes = await c.query(
          `SELECT status FROM users WHERE id = $1 FOR UPDATE`,
          [userId]
        );
        if (uRes.rows.length === 0) return { status: "not_found" };
        if (uRes.rows[0].status !== "active") {
          return { status: "account_blocked", accountStatus: uRes.rows[0].status };
        }

        // Crash recovery: release any stale holds for this user before checking balance
        await reapExpiredHoldsTx(c, userId);

        // Idempotency check
        if (cleanIdem) {
          const prev = await c.query(
            `SELECT id, status, response_cache, cost_micro_usd
             FROM credit_holds
             WHERE user_id = $1 AND idempotency_key = $2
             FOR UPDATE`,
            [userId, cleanIdem]
          );
          if (prev.rows.length > 0) {
            const row = prev.rows[0];
            if (row.status === "captured") {
              const acc = await c.query(
                `SELECT balance_micro_usd FROM credit_accounts WHERE user_id = $1`,
                [userId]
              );
              return {
                status: "replay",
                holdId: row.id,
                costMicroUsd: Number(row.cost_micro_usd),
                responseCache: row.response_cache,
                balanceMicroUsd: Number(acc.rows[0]?.balance_micro_usd || 0),
              };
            }
            if (row.status === "held") {
              return { status: "in_flight", holdId: row.id };
            }
            // Previous attempt was released (failed) — clear its key so retry proceeds cleanly
            await c.query(`UPDATE credit_holds SET idempotency_key = NULL WHERE id = $1`, [row.id]);
          }
        }

        const upd = await c.query(
          `UPDATE credit_accounts
           SET balance_micro_usd = balance_micro_usd - $2,
               reserved_micro_usd = reserved_micro_usd + $2,
               updated_at = NOW()
           WHERE user_id = $1 AND balance_micro_usd >= $2
           RETURNING balance_micro_usd, reserved_micro_usd`,
          [userId, cost]
        );

        if (upd.rows.length === 0) {
          const bal = await c.query(
            `SELECT balance_micro_usd, reserved_micro_usd FROM credit_accounts WHERE user_id = $1`,
            [userId]
          );
          return {
            status: "insufficient_credits",
            balanceMicroUsd: Number(bal.rows[0]?.balance_micro_usd || 0),
            reservedMicroUsd: Number(bal.rows[0]?.reserved_micro_usd || 0),
            requiredMicroUsd: cost,
          };
        }

        const expiresAt = new Date(Date.now() + holdTtlSec * 1000).toISOString();
        const hold = await c.query(
          `INSERT INTO credit_holds (user_id, api_key_id, route, cost_micro_usd, idempotency_key, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [userId, apiKeyId, route, cost, cleanIdem, expiresAt]
        );

        return {
          status: "reserved",
          holdId: hold.rows[0].id,
          costMicroUsd: cost,
          balanceMicroUsd: Number(upd.rows[0].balance_micro_usd),
        };
      });
    },

    async commitHold({ holdId, responseCache = null, requestMeta = null }) {
      return withTx(async (c) => {
        const h = await c.query(
          `UPDATE credit_holds
           SET status = 'captured', response_cache = $2, finalized_at = NOW()
           WHERE id = $1 AND status = 'held'
           RETURNING id, user_id, route, cost_micro_usd`,
          [holdId, responseCache ? JSON.stringify(responseCache) : null]
        );
        if (h.rows.length === 0) return { committed: false };
        const row = h.rows[0];
        const cost = Number(row.cost_micro_usd);

        const acc = await c.query(
          `UPDATE credit_accounts
           SET reserved_micro_usd = GREATEST(0, reserved_micro_usd - $2),
               lifetime_spent_micro_usd = lifetime_spent_micro_usd + $2,
               updated_at = NOW()
           WHERE user_id = $1
           RETURNING balance_micro_usd`,
          [row.user_id, cost]
        );
        const balAfter = Number(acc.rows[0]?.balance_micro_usd || 0);

        await c.query(
          `INSERT INTO credit_ledger (user_id, entry_type, amount_micro_usd, balance_after_micro_usd, route, hold_id, request_meta)
           VALUES ($1, 'usage_debit', $2, $3, $4, $5, $6)
           ON CONFLICT (hold_id) DO NOTHING`,
          [row.user_id, -cost, balAfter, row.route, row.id, requestMeta ? JSON.stringify(requestMeta) : null]
        );

        return { committed: true, chargedMicroUsd: cost, balanceMicroUsd: balAfter };
      });
    },

    async releaseHold({ holdId }) {
      return withTx(async (c) => {
        const h = await c.query(
          `UPDATE credit_holds
           SET status = 'released', finalized_at = NOW(), idempotency_key = NULL
           WHERE id = $1 AND status = 'held'
           RETURNING user_id, cost_micro_usd`,
          [holdId]
        );
        if (h.rows.length === 0) return { released: false };
        const cost = Number(h.rows[0].cost_micro_usd);
        const acc = await c.query(
          `UPDATE credit_accounts
           SET balance_micro_usd = balance_micro_usd + $2,
               reserved_micro_usd = GREATEST(0, reserved_micro_usd - $2),
               updated_at = NOW()
           WHERE user_id = $1
           RETURNING balance_micro_usd`,
          [h.rows[0].user_id, cost]
        );
        return { released: true, refundedMicroUsd: cost, balanceMicroUsd: Number(acc.rows[0]?.balance_micro_usd || 0) };
      });
    },

    async applyCreemTopup({
      eventId,
      payloadSha256,
      orderId,
      checkoutId = null,
      userId = null,
      email = null,
      creemCustomerId = null,
      packCode,
      grossAmountCents,
      creditMicroUsd,
    }) {
      return withTx(async (c) => {
        const ev = await c.query(
          `INSERT INTO webhook_events (provider_event_id, event_type, payload_sha256)
           VALUES ($1, 'checkout.completed', $2)
           ON CONFLICT (provider_event_id) DO NOTHING
           RETURNING provider_event_id`,
          [eventId, payloadSha256]
        );
        if (ev.rows.length === 0) return { applied: false, duplicate: true };

        let resolvedUserId = userId;
        if (resolvedUserId) {
          const chk = await c.query(`SELECT id FROM users WHERE id = $1`, [resolvedUserId]);
          if (chk.rows.length === 0) resolvedUserId = null;
        }
        if (!resolvedUserId && email) {
          const u = await ensureUserTx(c, email, creemCustomerId);
          resolvedUserId = u.id;
        }
        if (!resolvedUserId) {
          throw new Error("Cannot attribute Creem checkout: missing valid userId and email.");
        }
        if (creemCustomerId) {
          await c.query(
            `UPDATE users SET creem_customer_id = COALESCE(creem_customer_id, $2), updated_at = NOW() WHERE id = $1`,
            [resolvedUserId, creemCustomerId]
          );
        }

        const ord = await c.query(
          `INSERT INTO creem_orders (creem_order_id, creem_checkout_id, user_id, pack_code, gross_amount_cents, credited_micro_usd, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'paid')
           ON CONFLICT (creem_order_id) DO NOTHING
           RETURNING creem_order_id`,
          [orderId, checkoutId, resolvedUserId, packCode, grossAmountCents, creditMicroUsd]
        );
        if (ord.rows.length === 0) return { applied: false, duplicate: true };

        await c.query(
          `INSERT INTO credit_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
          [resolvedUserId]
        );

        const acc = await c.query(
          `UPDATE credit_accounts
           SET balance_micro_usd = balance_micro_usd + $2,
               lifetime_purchased_micro_usd = lifetime_purchased_micro_usd + $2,
               updated_at = NOW()
           WHERE user_id = $1
           RETURNING balance_micro_usd`,
          [resolvedUserId, creditMicroUsd]
        );
        const balAfter = Number(acc.rows[0].balance_micro_usd);

        await c.query(
          `INSERT INTO credit_ledger (user_id, entry_type, amount_micro_usd, balance_after_micro_usd, external_ref, request_meta)
           VALUES ($1, 'topup', $2, $3, $4, $5)`,
          [
            resolvedUserId,
            creditMicroUsd,
            balAfter,
            `creem:order:${orderId}`,
            JSON.stringify({ packCode, checkoutId, grossAmountCents }),
          ]
        );

        return { applied: true, duplicate: false, userId: resolvedUserId, balanceMicroUsd: balAfter };
      });
    },

    async applyCreemRefund({ eventId, payloadSha256, refundId, orderId, refundMicroUsd }) {
      return withTx(async (c) => {
        const ev = await c.query(
          `INSERT INTO webhook_events (provider_event_id, event_type, payload_sha256)
           VALUES ($1, 'refund.created', $2)
           ON CONFLICT (provider_event_id) DO NOTHING
           RETURNING provider_event_id`,
          [eventId, payloadSha256]
        );
        if (ev.rows.length === 0) return { applied: false, duplicate: true };

        const oRes = await c.query(
          `SELECT creem_order_id, user_id, credited_micro_usd, refunded_micro_usd
           FROM creem_orders WHERE creem_order_id = $1 FOR UPDATE`,
          [orderId]
        );
        if (oRes.rows.length === 0) return { applied: false, orderNotFound: true };
        const ord = oRes.rows[0];
        const remainingOrderCredit = Math.max(0, Number(ord.credited_micro_usd) - Number(ord.refunded_micro_usd));
        const targetClawback = Math.min(remainingOrderCredit, Math.max(0, Math.trunc(Number(refundMicroUsd || remainingOrderCredit))));

        await reapExpiredHoldsTx(c, ord.user_id);

        const accRes = await c.query(
          `SELECT balance_micro_usd, deficit_micro_usd FROM credit_accounts WHERE user_id = $1 FOR UPDATE`,
          [ord.user_id]
        );
        const curBal = Number(accRes.rows[0]?.balance_micro_usd || 0);
        const deducted = Math.min(curBal, targetClawback);
        const deficitAdd = targetClawback - deducted;
        const newBal = curBal - deducted;

        await c.query(
          `UPDATE credit_accounts
           SET balance_micro_usd = $2,
               deficit_micro_usd = deficit_micro_usd + $3,
               updated_at = NOW()
           WHERE user_id = $1`,
          [ord.user_id, newBal, deficitAdd]
        );

        const newRefundedTotal = Number(ord.refunded_micro_usd) + targetClawback;
        const newOrderStatus = newRefundedTotal >= Number(ord.credited_micro_usd) ? "refunded" : "partially_refunded";
        await c.query(
          `UPDATE creem_orders SET refunded_micro_usd = $2, status = $3, updated_at = NOW() WHERE creem_order_id = $1`,
          [orderId, newRefundedTotal, newOrderStatus]
        );

        if (deficitAdd > 0) {
          await c.query(
            `UPDATE users SET status = 'suspended_refund_abuse', updated_at = NOW() WHERE id = $1`,
            [ord.user_id]
          );
        }

        await c.query(
          `INSERT INTO credit_ledger (user_id, entry_type, amount_micro_usd, balance_after_micro_usd, external_ref, request_meta)
           VALUES ($1, 'refund_clawback', $2, $3, $4, $5)
           ON CONFLICT (external_ref) DO NOTHING`,
          [
            ord.user_id,
            -deducted,
            newBal,
            `creem:refund:${refundId || eventId}`,
            JSON.stringify({ orderId, targetClawback, deducted, deficitAdd }),
          ]
        );

        return {
          applied: true,
          userId: ord.user_id,
          deductedMicroUsd: deducted,
          deficitMicroUsd: deficitAdd,
          suspended: deficitAdd > 0,
          balanceMicroUsd: newBal,
        };
      });
    },

    async freezeAccountOnDispute({ eventId, payloadSha256, disputeId, orderId }) {
      return withTx(async (c) => {
        const ev = await c.query(
          `INSERT INTO webhook_events (provider_event_id, event_type, payload_sha256)
           VALUES ($1, 'dispute.created', $2)
           ON CONFLICT (provider_event_id) DO NOTHING
           RETURNING provider_event_id`,
          [eventId, payloadSha256]
        );
        if (ev.rows.length === 0) return { applied: false, duplicate: true };

        const oRes = await c.query(
          `UPDATE creem_orders SET status = 'disputed', updated_at = NOW()
           WHERE creem_order_id = $1
           RETURNING user_id`,
          [orderId]
        );
        if (oRes.rows.length === 0) return { applied: false, orderNotFound: true };
        const userId = oRes.rows[0].user_id;

        await c.query(
          `UPDATE users SET status = 'frozen_dispute', updated_at = NOW() WHERE id = $1`,
          [userId]
        );
        const balRes = await c.query(`SELECT balance_micro_usd FROM credit_accounts WHERE user_id = $1`, [userId]);
        const bal = Number(balRes.rows[0]?.balance_micro_usd || 0);

        await c.query(
          `INSERT INTO credit_ledger (user_id, entry_type, amount_micro_usd, balance_after_micro_usd, external_ref, request_meta)
           VALUES ($1, 'dispute_freeze', 0, $2, $3, $4)
           ON CONFLICT (external_ref) DO NOTHING`,
          [userId, bal, `creem:dispute:${disputeId || eventId}`, JSON.stringify({ orderId, disputeId })]
        );
        return { applied: true, userId, frozen: true };
      });
    },

    async resetBalanceAppendOnly({ email, externalRef, reason = "admin_test_balance_reset", metadata = {} }) {
      const normalizedEmail = String(email || "").trim().toLowerCase();
      const cleanRef = String(externalRef || "").trim();
      if (!normalizedEmail || !cleanRef) {
        throw new Error("email and externalRef are required");
      }
      return withTx(async (c) => {
        const uRes = await c.query(`SELECT id, email, status FROM users WHERE email = $1`, [normalizedEmail]);
        if (uRes.rows.length === 0) return { applied: false, userNotFound: true };
        const user = uRes.rows[0];

        const existingRef = await c.query(
          `SELECT id, entry_type, amount_micro_usd, balance_after_micro_usd, external_ref FROM credit_ledger WHERE external_ref = $1`,
          [cleanRef]
        );
        if (existingRef.rows.length > 0) {
          const cur = await c.query(`SELECT balance_micro_usd, reserved_micro_usd FROM credit_accounts WHERE user_id = $1`, [user.id]);
          const cnt = await c.query(`SELECT COUNT(*)::int AS ledger_count FROM credit_ledger WHERE user_id = $1`, [user.id]);
          return {
            applied: false,
            duplicate: true,
            user_id: user.id,
            email: user.email,
            balance_micro_usd: Number(cur.rows[0]?.balance_micro_usd || 0),
            reserved_micro_usd: Number(cur.rows[0]?.reserved_micro_usd || 0),
            ledger_count: cnt.rows[0]?.ledger_count || 0,
            adjustment_entry: existingRef.rows[0],
          };
        }

        await reapExpiredHoldsTx(c, user.id);

        const accRes = await c.query(
          `SELECT balance_micro_usd, reserved_micro_usd FROM credit_accounts WHERE user_id = $1 FOR UPDATE`,
          [user.id]
        );
        const prevBalance = Number(accRes.rows[0]?.balance_micro_usd || 0);
        const prevReserved = Number(accRes.rows[0]?.reserved_micro_usd || 0);

        await c.query(
          `UPDATE credit_accounts SET balance_micro_usd = 0, reserved_micro_usd = 0, updated_at = NOW() WHERE user_id = $1`,
          [user.id]
        );

        const delta = -prevBalance;
        const ins = await c.query(
          `INSERT INTO credit_ledger (user_id, entry_type, amount_micro_usd, balance_after_micro_usd, external_ref, request_meta)
           VALUES ($1, 'admin_adjustment', $2, 0, $3, $4)
           RETURNING id, entry_type, amount_micro_usd, balance_after_micro_usd, external_ref, created_at`,
          [user.id, delta, cleanRef, JSON.stringify({ reason, prev_balance_micro_usd: prevBalance, prev_reserved_micro_usd: prevReserved, ...metadata })]
        );

        const ledgerRes = await c.query(
          `SELECT id, entry_type, route, amount_micro_usd, balance_after_micro_usd, external_ref, created_at
           FROM credit_ledger WHERE user_id = $1 ORDER BY id ASC`,
          [user.id]
        );
        return {
          applied: true,
          user_id: user.id,
          email: user.email,
          previous_balance_micro_usd: prevBalance,
          balance_micro_usd: 0,
          reserved_micro_usd: 0,
          adjustment_entry: ins.rows[0],
          ledger_count: ledgerRes.rows.length,
          ledger_rows: ledgerRes.rows,
        };
      });
    },

    async getAccountSummary(userId) {
      await withTx((c) => reapExpiredHoldsTx(c, userId));
      const [uRes, accRes, keysRes, ledgerRes, ordersRes] = await Promise.all([
        pool.query(`SELECT id, email, status, created_at FROM users WHERE id = $1`, [userId]),
        pool.query(
          `SELECT balance_micro_usd, reserved_micro_usd, deficit_micro_usd, lifetime_purchased_micro_usd, lifetime_spent_micro_usd
           FROM credit_accounts WHERE user_id = $1`,
          [userId]
        ),
        pool.query(
          `SELECT id, name, key_prefix, rate_limit_rpm, last_used_at, created_at
           FROM api_keys WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
          [userId]
        ),
        pool.query(
          `SELECT id, entry_type, amount_micro_usd, balance_after_micro_usd, route, external_ref, created_at
           FROM credit_ledger WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
          [userId]
        ),
        pool.query(
          `SELECT creem_order_id, pack_code, gross_amount_cents, credited_micro_usd, refunded_micro_usd, status, created_at
           FROM creem_orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [userId]
        ),
      ]);
      if (uRes.rows.length === 0) return null;
      const acc = accRes.rows[0] || {
        balance_micro_usd: 0,
        reserved_micro_usd: 0,
        deficit_micro_usd: 0,
        lifetime_purchased_micro_usd: 0,
        lifetime_spent_micro_usd: 0,
      };
      return {
        user: uRes.rows[0],
        balance_micro_usd: Number(acc.balance_micro_usd),
        balance_usd: formatMicroUsd(acc.balance_micro_usd),
        reserved_micro_usd: Number(acc.reserved_micro_usd),
        deficit_micro_usd: Number(acc.deficit_micro_usd),
        lifetime_purchased_usd: formatMicroUsd(acc.lifetime_purchased_micro_usd),
        lifetime_spent_usd: formatMicroUsd(acc.lifetime_spent_micro_usd),
        api_keys: keysRes.rows,
        recent_ledger: ledgerRes.rows,
        orders: ordersRes.rows,
      };
    },

    async exportDisputeEvidence(userId) {
      const [uRes, ordersRes, usageRes] = await Promise.all([
        pool.query(`SELECT id, email, status, email_verified_at, created_at FROM users WHERE id = $1`, [userId]),
        pool.query(`SELECT * FROM creem_orders WHERE user_id = $1 ORDER BY created_at DESC`, [userId]),
        pool.query(
          `SELECT id, route, amount_micro_usd, balance_after_micro_usd, request_meta, created_at
           FROM credit_ledger WHERE user_id = $1 AND entry_type = 'usage_debit'
           ORDER BY created_at DESC LIMIT 200`,
          [userId]
        ),
      ]);
      return {
        exported_at_utc: new Date().toISOString(),
        user: uRes.rows[0] || null,
        orders: ordersRes.rows,
        verified_api_usage: usageRes.rows,
      };
    },
  };
}

/**
 * In-Memory Reference Store (identical contract, strictly for unit/integration tests)
 */
export function createMemoryCreditsStore() {
  const users = new Map(); // id -> user
  const usersByEmail = new Map();
  const magicLinks = new Map(); // hash -> rec
  const sessions = new Map(); // hash -> rec
  const accounts = new Map(); // userId -> acc
  const apiKeys = new Map(); // id -> rec
  const apiKeysByHash = new Map();
  const holds = new Map(); // id -> rec
  const ledger = [];
  const ledgerByHold = new Set();
  const ledgerByExtRef = new Set();
  const orders = new Map(); // orderId -> rec
  const webhookEvents = new Set();

  function ensureUser(email, creemCustomerId = null) {
    const norm = normalizeEmail(email);
    if (!norm) throw new Error("Invalid email address.");
    let u = usersByEmail.get(norm);
    if (!u) {
      u = {
        id: crypto.randomUUID(),
        email: norm,
        email_verified_at: null,
        creem_customer_id: creemCustomerId,
        status: "active",
        created_at: new Date().toISOString(),
      };
      users.set(u.id, u);
      usersByEmail.set(norm, u);
      accounts.set(u.id, {
        balance_micro_usd: 0,
        reserved_micro_usd: 0,
        deficit_micro_usd: 0,
        lifetime_purchased_micro_usd: 0,
        lifetime_spent_micro_usd: 0,
      });
    } else if (creemCustomerId && !u.creem_customer_id) {
      u.creem_customer_id = creemCustomerId;
    }
    return u;
  }

  function reapExpired(userId) {
    const now = Date.now();
    const acc = accounts.get(userId);
    if (!acc) return 0;
    let releasedTotal = 0;
    for (const h of holds.values()) {
      if (h.user_id === userId && h.status === "held" && h.expires_at_ms < now) {
        h.status = "released";
        h.finalized_at = new Date().toISOString();
        h.idempotency_key = null;
        releasedTotal += h.cost_micro_usd;
      }
    }
    if (releasedTotal > 0) {
      acc.balance_micro_usd += releasedTotal;
      acc.reserved_micro_usd = Math.max(0, acc.reserved_micro_usd - releasedTotal);
    }
    return releasedTotal;
  }

  return {
    backend: "memory",
    async close() {},

    async createUserOrFind(email) {
      return ensureUser(email);
    },

    async createMagicLink(email, ip = null) {
      const user = ensureUser(email);
      const { raw, hash } = generateOpaqueToken();
      const expMs = Date.now() + MAGIC_LINK_TTL_SEC * 1000;
      magicLinks.set(hash, {
        token_hash: hash,
        user_id: user.id,
        expires_at_ms: expMs,
        consumed_at: null,
        ip_hash: hashIp(ip),
      });
      return { user, rawToken: raw, expiresAt: new Date(expMs).toISOString() };
    },

    async verifyMagicLink(rawToken) {
      if (!rawToken) return null;
      const rec = magicLinks.get(hashSecret(rawToken));
      if (!rec || rec.consumed_at || rec.expires_at_ms <= Date.now()) return null;
      rec.consumed_at = new Date().toISOString();
      const user = users.get(rec.user_id);
      if (!user.email_verified_at) user.email_verified_at = new Date().toISOString();
      const sess = generateOpaqueToken();
      const expMs = Date.now() + SESSION_TTL_SEC * 1000;
      sessions.set(sess.hash, { user_id: user.id, expires_at_ms: expMs, revoked_at: null });
      return { user, sessionToken: sess.raw, expiresAt: new Date(expMs).toISOString() };
    },

    async verifySession(sessionToken) {
      if (!sessionToken) return null;
      const rec = sessions.get(hashSecret(sessionToken));
      if (!rec || rec.revoked_at || rec.expires_at_ms <= Date.now()) return null;
      return users.get(rec.user_id) || null;
    },

    async revokeSession(sessionToken) {
      if (!sessionToken) return;
      const rec = sessions.get(hashSecret(sessionToken));
      if (rec) rec.revoked_at = new Date().toISOString();
    },

    async createApiKey(userId, name = "Default Key") {
      const safeName = String(name || "Default Key").trim().slice(0, 64) || "Default Key";
      const { keyPrefix, rawKey, keyHash } = generateApiKeyMaterial();
      const rec = {
        id: crypto.randomUUID(),
        user_id: userId,
        name: safeName,
        key_prefix: keyPrefix,
        key_hash: keyHash,
        rate_limit_rpm: 60,
        last_used_at: null,
        revoked_at: null,
        created_at: new Date().toISOString(),
      };
      apiKeys.set(rec.id, rec);
      apiKeysByHash.set(keyHash, rec);
      return {
        id: rec.id,
        name: rec.name,
        key_prefix: rec.key_prefix,
        rate_limit_rpm: rec.rate_limit_rpm,
        created_at: rec.created_at,
        api_key: rawKey,
      };
    },

    async revokeApiKey(userId, keyId) {
      const rec = apiKeys.get(keyId);
      if (!rec || rec.user_id !== userId || rec.revoked_at) return false;
      rec.revoked_at = new Date().toISOString();
      return true;
    },

    async verifyCreditApiKey(rawKey) {
      if (!rawKey || !rawKey.startsWith("ak_cr_")) return null;
      const rec = apiKeysByHash.get(hashSecret(rawKey));
      if (!rec || rec.revoked_at) return null;
      const u = users.get(rec.user_id);
      if (!u) return null;
      rec.last_used_at = new Date().toISOString();
      return {
        api_key_id: rec.id,
        user_id: rec.user_id,
        key_prefix: rec.key_prefix,
        rate_limit_rpm: rec.rate_limit_rpm,
        email: u.email,
        account_status: u.status,
      };
    },

    async reserveCredit({
      userId,
      apiKeyId = null,
      route,
      costMicroUsd,
      idempotencyKey = null,
      holdTtlSec = DEFAULT_HOLD_TTL_SEC,
    }) {
      const u = users.get(userId);
      if (!u) return { status: "not_found" };
      if (u.status !== "active") return { status: "account_blocked", accountStatus: u.status };

      reapExpired(userId);

      const cleanIdem = idempotencyKey ? String(idempotencyKey).trim().slice(0, 128) : null;
      const acc = accounts.get(userId);

      if (cleanIdem) {
        for (const h of holds.values()) {
          if (h.user_id === userId && h.idempotency_key === cleanIdem) {
            if (h.status === "captured") {
              return {
                status: "replay",
                holdId: h.id,
                costMicroUsd: h.cost_micro_usd,
                responseCache: h.response_cache,
                balanceMicroUsd: acc.balance_micro_usd,
              };
            }
            if (h.status === "held") {
              return { status: "in_flight", holdId: h.id };
            }
            h.idempotency_key = null;
          }
        }
      }

      const cost = Math.max(0, Math.trunc(Number(costMicroUsd || 0)));
      if (acc.balance_micro_usd < cost) {
        return {
          status: "insufficient_credits",
          balanceMicroUsd: acc.balance_micro_usd,
          reservedMicroUsd: acc.reserved_micro_usd,
          requiredMicroUsd: cost,
        };
      }

      acc.balance_micro_usd -= cost;
      acc.reserved_micro_usd += cost;
      const id = crypto.randomUUID();
      holds.set(id, {
        id,
        user_id: userId,
        api_key_id: apiKeyId,
        route,
        cost_micro_usd: cost,
        idempotency_key: cleanIdem,
        status: "held",
        response_cache: null,
        expires_at_ms: Date.now() + holdTtlSec * 1000,
        created_at: new Date().toISOString(),
        finalized_at: null,
      });

      return {
        status: "reserved",
        holdId: id,
        costMicroUsd: cost,
        balanceMicroUsd: acc.balance_micro_usd,
      };
    },

    async commitHold({ holdId, responseCache = null, requestMeta = null }) {
      const h = holds.get(holdId);
      if (!h || h.status !== "held") return { committed: false };
      h.status = "captured";
      h.response_cache = responseCache;
      h.finalized_at = new Date().toISOString();
      const acc = accounts.get(h.user_id);
      acc.reserved_micro_usd = Math.max(0, acc.reserved_micro_usd - h.cost_micro_usd);
      acc.lifetime_spent_micro_usd += h.cost_micro_usd;
      if (!ledgerByHold.has(h.id)) {
        ledgerByHold.add(h.id);
        ledger.push({
          id: ledger.length + 1,
          user_id: h.user_id,
          entry_type: "usage_debit",
          amount_micro_usd: -h.cost_micro_usd,
          balance_after_micro_usd: acc.balance_micro_usd,
          route: h.route,
          hold_id: h.id,
          external_ref: null,
          request_meta: requestMeta,
          created_at: new Date().toISOString(),
        });
      }
      return { committed: true, chargedMicroUsd: h.cost_micro_usd, balanceMicroUsd: acc.balance_micro_usd };
    },

    async releaseHold({ holdId }) {
      const h = holds.get(holdId);
      if (!h || h.status !== "held") return { released: false };
      h.status = "released";
      h.finalized_at = new Date().toISOString();
      h.idempotency_key = null;
      const acc = accounts.get(h.user_id);
      acc.balance_micro_usd += h.cost_micro_usd;
      acc.reserved_micro_usd = Math.max(0, acc.reserved_micro_usd - h.cost_micro_usd);
      return { released: true, refundedMicroUsd: h.cost_micro_usd, balanceMicroUsd: acc.balance_micro_usd };
    },

    async applyCreemTopup({
      eventId,
      orderId,
      checkoutId = null,
      userId = null,
      email = null,
      creemCustomerId = null,
      packCode,
      grossAmountCents,
      creditMicroUsd,
    }) {
      if (webhookEvents.has(eventId) || orders.has(orderId)) {
        return { applied: false, duplicate: true };
      }
      webhookEvents.add(eventId);
      let resolvedUser = userId ? users.get(userId) : null;
      if (!resolvedUser && email) resolvedUser = ensureUser(email, creemCustomerId);
      if (!resolvedUser) throw new Error("Cannot attribute Creem checkout: missing userId and email.");
      if (creemCustomerId && !resolvedUser.creem_customer_id) {
        resolvedUser.creem_customer_id = creemCustomerId;
      }

      orders.set(orderId, {
        creem_order_id: orderId,
        creem_checkout_id: checkoutId,
        user_id: resolvedUser.id,
        pack_code: packCode,
        gross_amount_cents: grossAmountCents,
        credited_micro_usd: creditMicroUsd,
        refunded_micro_usd: 0,
        status: "paid",
        created_at: new Date().toISOString(),
      });
      const acc = accounts.get(resolvedUser.id);
      acc.balance_micro_usd += creditMicroUsd;
      acc.lifetime_purchased_micro_usd += creditMicroUsd;
      const extRef = `creem:order:${orderId}`;
      if (!ledgerByExtRef.has(extRef)) {
        ledgerByExtRef.add(extRef);
        ledger.push({
          id: ledger.length + 1,
          user_id: resolvedUser.id,
          entry_type: "topup",
          amount_micro_usd: creditMicroUsd,
          balance_after_micro_usd: acc.balance_micro_usd,
          route: null,
          hold_id: null,
          external_ref: extRef,
          request_meta: { packCode, checkoutId, grossAmountCents },
          created_at: new Date().toISOString(),
        });
      }
      return { applied: true, duplicate: false, userId: resolvedUser.id, balanceMicroUsd: acc.balance_micro_usd };
    },

    async applyCreemRefund({ eventId, refundId, orderId, refundMicroUsd }) {
      if (webhookEvents.has(eventId)) return { applied: false, duplicate: true };
      webhookEvents.add(eventId);
      const ord = orders.get(orderId);
      if (!ord) return { applied: false, orderNotFound: true };
      const remaining = Math.max(0, ord.credited_micro_usd - ord.refunded_micro_usd);
      const target = Math.min(remaining, Math.max(0, Math.trunc(Number(refundMicroUsd ?? remaining))));
      reapExpired(ord.user_id);
      const acc = accounts.get(ord.user_id);
      const deducted = Math.min(acc.balance_micro_usd, target);
      const deficitAdd = target - deducted;
      acc.balance_micro_usd -= deducted;
      acc.deficit_micro_usd += deficitAdd;
      ord.refunded_micro_usd += target;
      ord.status = ord.refunded_micro_usd >= ord.credited_micro_usd ? "refunded" : "partially_refunded";
      if (deficitAdd > 0) {
        users.get(ord.user_id).status = "suspended_refund_abuse";
      }
      const extRef = `creem:refund:${refundId || eventId}`;
      if (!ledgerByExtRef.has(extRef)) {
        ledgerByExtRef.add(extRef);
        ledger.push({
          id: ledger.length + 1,
          user_id: ord.user_id,
          entry_type: "refund_clawback",
          amount_micro_usd: -deducted,
          balance_after_micro_usd: acc.balance_micro_usd,
          route: null,
          hold_id: null,
          external_ref: extRef,
          request_meta: { orderId, target, deducted, deficitAdd },
          created_at: new Date().toISOString(),
        });
      }
      return {
        applied: true,
        userId: ord.user_id,
        deductedMicroUsd: deducted,
        deficitMicroUsd: deficitAdd,
        suspended: deficitAdd > 0,
        balanceMicroUsd: acc.balance_micro_usd,
      };
    },

    async freezeAccountOnDispute({ eventId, disputeId, orderId }) {
      if (webhookEvents.has(eventId)) return { applied: false, duplicate: true };
      webhookEvents.add(eventId);
      const ord = orders.get(orderId);
      if (!ord) return { applied: false, orderNotFound: true };
      ord.status = "disputed";
      users.get(ord.user_id).status = "frozen_dispute";
      const acc = accounts.get(ord.user_id);
      const extRef = `creem:dispute:${disputeId || eventId}`;
      if (!ledgerByExtRef.has(extRef)) {
        ledgerByExtRef.add(extRef);
        ledger.push({
          id: ledger.length + 1,
          user_id: ord.user_id,
          entry_type: "dispute_freeze",
          amount_micro_usd: 0,
          balance_after_micro_usd: acc.balance_micro_usd,
          route: null,
          hold_id: null,
          external_ref: extRef,
          request_meta: { orderId, disputeId },
          created_at: new Date().toISOString(),
        });
      }
      return { applied: true, userId: ord.user_id, frozen: true };
    },

    async resetBalanceAppendOnly({ email, externalRef, reason = "admin_test_balance_reset", metadata = {} }) {
      const normalizedEmail = String(email || "").trim().toLowerCase();
      const cleanRef = String(externalRef || "").trim();
      if (!normalizedEmail || !cleanRef) throw new Error("email and externalRef are required");
      const u = usersByEmail.get(normalizedEmail);
      if (!u) return { applied: false, userNotFound: true };
      const uid = u.id;
      const acc = accounts.get(uid);
      if (ledgerByExtRef.has(cleanRef)) {
        const existing = ledger.find((l) => l.external_ref === cleanRef) || null;
        return {
          applied: false,
          duplicate: true,
          user_id: uid,
          email: u.email,
          balance_micro_usd: acc.balance_micro_usd,
          reserved_micro_usd: acc.reserved_micro_usd,
          ledger_count: ledger.filter((l) => l.user_id === uid).length,
          adjustment_entry: existing,
        };
      }
      reapExpired(uid);
      const prevBalance = acc.balance_micro_usd;
      acc.balance_micro_usd = 0;
      acc.reserved_micro_usd = 0;
      ledgerByExtRef.add(cleanRef);
      const entry = {
        id: ledger.length + 1,
        user_id: uid,
        entry_type: "admin_adjustment",
        amount_micro_usd: -prevBalance,
        balance_after_micro_usd: 0,
        route: null,
        hold_id: null,
        external_ref: cleanRef,
        request_meta: { reason, prev_balance_micro_usd: prevBalance, ...metadata },
        created_at: new Date().toISOString(),
      };
      ledger.push(entry);
      const userLedger = ledger.filter((l) => l.user_id === uid);
      return {
        applied: true,
        user_id: uid,
        email: u.email,
        previous_balance_micro_usd: prevBalance,
        balance_micro_usd: 0,
        reserved_micro_usd: 0,
        adjustment_entry: entry,
        ledger_count: userLedger.length,
        ledger_rows: userLedger,
      };
    },

    async getAccountSummary(userId) {
      const u = users.get(userId);
      if (!u) return null;
      reapExpired(userId);
      const acc = accounts.get(userId);
      return {
        user: u,
        balance_micro_usd: acc.balance_micro_usd,
        balance_usd: formatMicroUsd(acc.balance_micro_usd),
        reserved_micro_usd: acc.reserved_micro_usd,
        deficit_micro_usd: acc.deficit_micro_usd,
        lifetime_purchased_usd: formatMicroUsd(acc.lifetime_purchased_micro_usd),
        lifetime_spent_usd: formatMicroUsd(acc.lifetime_spent_micro_usd),
        api_keys: [...apiKeys.values()].filter((k) => k.user_id === userId && !k.revoked_at),
        recent_ledger: ledger.filter((l) => l.user_id === userId).slice(-30).reverse(),
        orders: [...orders.values()].filter((o) => o.user_id === userId).reverse(),
      };
    },

    async exportDisputeEvidence(userId) {
      return {
        exported_at_utc: new Date().toISOString(),
        user: users.get(userId) || null,
        orders: [...orders.values()].filter((o) => o.user_id === userId),
        verified_api_usage: ledger
          .filter((l) => l.user_id === userId && l.entry_type === "usage_debit")
          .slice(-200)
          .reverse(),
      };
    },
  };
}

let cachedDefaultStore = null;

export function getDefaultCreditsStore() {
  if (cachedDefaultStore) return cachedDefaultStore;
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (dbUrl) {
    cachedDefaultStore = createPostgresCreditsStore(dbUrl);
    return cachedDefaultStore;
  }
  if (process.env.CREDITS_ALLOW_MEMORY_STORE === "1") {
    cachedDefaultStore = createMemoryCreditsStore();
    return cachedDefaultStore;
  }
  return null;
}

export function resetDefaultCreditsStoreForTest(customStore = null) {
  cachedDefaultStore = customStore;
}
