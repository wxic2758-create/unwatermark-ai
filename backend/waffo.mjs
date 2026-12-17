import { settled } from './conversion.mjs';
import {
  WaffoPancake,
  WebhookEventType,
  verifyWebhook,
} from "@waffo/pancake-ts";

export const WAFFO_STORE_NAME = "DeWatermarkNow";
export const WAFFO_DEFAULT_SITE_URL = "https://dewatermarknow.com";
export const WAFFO_WEBHOOK_EVENTS = [
  WebhookEventType.OrderCompleted,
  WebhookEventType.RefundSucceeded,
];

export const WAFFO_PACK_CATALOG = {
  starter: {
    id: "starter",
    name: "Starter",
    credits: 50,
    priceUsd: 4.99,
    amountUsd: "4.99",
    waffoName: "DeWatermarkNow Starter — 50 AI Credits",
    description:
      "50 pay-as-you-go AI credits for DeWatermarkNow watermark removal and HD upscale. Credits never expire.",
  },
  value: {
    id: "value",
    name: "Value",
    credits: 150,
    priceUsd: 9.99,
    amountUsd: "9.99",
    waffoName: "DeWatermarkNow Value — 150 AI Credits",
    description:
      "150 pay-as-you-go AI credits for DeWatermarkNow watermark removal and HD upscale. Credits never expire.",
  },
  pro: {
    id: "pro",
    name: "Pro Pack",
    credits: 500,
    priceUsd: 24.99,
    amountUsd: "24.99",
    waffoName: "DeWatermarkNow Pro Pack — 500 AI Credits",
    description:
      "500 pay-as-you-go AI credits for DeWatermarkNow watermark removal and HD upscale. Credits never expire.",
  },
};

const PACK_IDS = ["starter", "value", "pro"];
const ensuredPaymentDbs = new WeakSet();


export function resolveWaffoMode(env) {
  const raw = typeof env?.WAFFO_MODE === "string" ? env.WAFFO_MODE.trim().toLowerCase() : "";
  return raw === "prod" ? "prod" : "test";
}

export function resolveSiteOrigin(env) {
  const raw = typeof env?.NEXT_PUBLIC_SITE_URL === "string" ? env.NEXT_PUBLIC_SITE_URL.trim() : "";
  if (raw) {
    try {
      const u = new URL(raw);
      return u.origin;
    } catch {
      // Fall through to default
    }
  }
  return WAFFO_DEFAULT_SITE_URL;
}

export function getWaffoMerchantId(env) {
  return typeof env?.WAFFO_MERCHANT_ID === "string" ? env.WAFFO_MERCHANT_ID.trim() : "";
}

export function getWaffoPrivateKeyRaw(env) {
  return typeof env?.WAFFO_PRIVATE_KEY === "string" ? env.WAFFO_PRIVATE_KEY.trim() : "";
}

// Waffo selects the environment by the API signing key, not a request flag.
// Leave the existing moderation and sandbox bindings independent of live checkout.
function checkoutPrivateKey(env) {
  if (resolveWaffoMode(env) === "test") return getWaffoPrivateKeyRaw(env);
  if (env?.SHIPSITE_ENVIRONMENT !== "production" || env.NEXT_PUBLIC_SITE_URL !== WAFFO_DEFAULT_SITE_URL) return "";
  return typeof env.WAFFO_PROD_PRIVATE_KEY === "string" ? env.WAFFO_PROD_PRIVATE_KEY.trim() : "";
}

export function waffoKeysBound(env) {
  return Boolean(getWaffoMerchantId(env) && checkoutPrivateKey(env));
}

/**
 * Normalize WAFFO_PRIVATE_KEY from standard PEM, escaped \n PEM, raw DER base64,
 * or base64-encoded full PEM (e.g. `cat private.pem | base64`).
 */
export function normalizeWaffoPrivateKey(raw) {
  if (typeof raw !== "string") return "";
  let cleaned = raw.trim();
  if (!cleaned) return "";

  // Strip surrounding quotes if accidentally copied with quotes
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"'))
    || (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  // Convert literal escaped \n into actual newlines
  if (cleaned.includes("\\n")) {
    cleaned = cleaned.replace(/\\n/g, "\n");
  }
  cleaned = cleaned.replace(/\r\n/g, "\n").trim();

  // If no PEM header is present, check if it's a base64-encoded PEM document
  if (!cleaned.includes("-----BEGIN ")) {
    const compact = cleaned.replace(/\s+/g, "");
    if (/^[A-Za-z0-9+/]+=*$/.test(compact)) {
      try {
        const decoded = atob(compact);
        if (decoded.includes("-----BEGIN ")) {
          return decoded.replace(/\r\n/g, "\n").trim();
        }
      } catch {
        // Leave as raw DER base64 for @waffo/pancake-ts to wrap as PKCS#8
      }
    }
  }

  return cleaned;
}

export function createWaffoClient(env) {
  if (env?.__waffoClient) return env.__waffoClient;
  const merchantId = getWaffoMerchantId(env);
  const privateKey = normalizeWaffoPrivateKey(checkoutPrivateKey(env));
  if (!merchantId || !privateKey) {
    throw new Error("waffo_not_configured");
  }
  return new WaffoPancake({
    merchantId,
    privateKey,
    fetch: (url, init) => fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(20000) }),
  });
}

export async function ensurePaymentTables(env) {
  if (!env?.DB) throw new Error("db_unavailable");
  if (ensuredPaymentDbs.has(env.DB)) return;

  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS waffo_store_config (mode TEXT PRIMARY KEY, store_id TEXT NOT NULL, webhook_id TEXT, products_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS payment_orders (id TEXT PRIMARY KEY, provider TEXT NOT NULL, mode TEXT NOT NULL, user_id TEXT NOT NULL, pack_id TEXT NOT NULL, credits INTEGER NOT NULL, amount_usd TEXT NOT NULL, waffo_session_id TEXT, waffo_order_id TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created ON payment_orders (user_id, created_at DESC)",
  ).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_payment_orders_waffo_order_id ON payment_orders (waffo_order_id)",
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS payment_webhook_events (provider TEXT NOT NULL, mode TEXT NOT NULL, store_id TEXT NOT NULL, event_type TEXT NOT NULL, event_id TEXT NOT NULL, payload_json TEXT, processed_at TEXT NOT NULL, PRIMARY KEY (provider, mode, store_id, event_type, event_id))",
  ).run();

  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS waffo_settlements (
  local_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  order_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  charged_cents INTEGER NOT NULL CHECK (charged_cents > 0),
  refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents BETWEEN 0 AND charged_cents),
  UNIQUE (mode, order_id),
  UNIQUE (mode, payment_id)
);`).run();

  ensuredPaymentDbs.add(env.DB);
}

function parseProductsJson(raw) {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = {};
    for (const id of PACK_IDS) {
      if (typeof parsed[id] === "string" && parsed[id].trim()) {
        out[id] = parsed[id].trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

// Checkout can only use the catalog reviewed in the merchant dashboard.
// Never create stores, products or webhooks on a customer request.
export async function ensureWaffoCatalog(env, mode) {
  await ensurePaymentTables(env);
  const row = await env.DB.prepare(
    "SELECT store_id, webhook_id, products_json FROM waffo_store_config WHERE mode = ?",
  ).bind(mode).first();
  const products = parseProductsJson(row?.products_json);
  const ids = PACK_IDS.map(id => products[id]);
  if (!row?.store_id || !row.webhook_id || !ids.every(Boolean) || new Set(ids).size !== PACK_IDS.length
    || (env.WAFFO_STORE_ID && row.store_id !== env.WAFFO_STORE_ID)) {
    throw new Error("invalid_payment_catalog");
  }
  if (mode === "prod") {
    const source = JSON.stringify([row.store_id, ...ids, row.webhook_id]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (fingerprint !== env.WAFFO_LIVE_CATALOG_SHA256) throw new Error("unverified_payment_catalog");
  }
  return { mode, storeId: row.store_id, products };
}

export function verifyWaffoWebhookRequest(rawBody, signatureHeader, env, mode) {
  const publicKey = mode === "prod" ? env.WAFFO_WEBHOOK_PROD_PUBLIC_KEY : env.WAFFO_WEBHOOK_TEST_PUBLIC_KEY;
  return verifyWebhook(rawBody, signatureHeader, { environment: mode, ...(publicKey && { publicKey }) });
}

function cents(value) {
  if (typeof value !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function validCharge(data, pack) {
  const amount = cents(data.chargedAmount);
  const expected = cents(pack.amountUsd);
  const price = data.listPrice;
  if (!amount || amount !== cents(price?.total)) return false;
  if (price.discountAmount !== undefined && cents(price.discountAmount) !== 0) return false;
  if (price.listTotal !== undefined && cents(price.listTotal) !== amount) return false;
  // Accept inclusive tax or the exact base price plus the stated tax.
  const subtotal = cents(price.subtotal);
  const tax = cents(price.taxAmount);
  return subtotal !== null && tax !== null && subtotal + tax === amount
    && (amount === expected || subtotal === expected);
}

const invalid = (error, status = 400) => ({ ok: false, error, status });
const duplicate = { ok: true, duplicate: true };

export async function handleWaffoWebhookEvent(env, mode, event) {
  const { eventType, eventId, storeId, data } = event || {};
  if (![eventType, eventId, storeId, event?.mode].every(v => typeof v === "string" && v.trim())) {
    return invalid("invalid_webhook_event");
  }
  if (event.mode !== mode) return invalid("mode_mismatch");
  const catalog = await ensureWaffoCatalog(env, mode);
  if (catalog.storeId !== storeId) return invalid("store_mismatch");
  if (!WAFFO_WEBHOOK_EVENTS.includes(eventType)) return { ok: true, ignored: true };

  const db = env.DB;
  const seen = () => db.prepare(
    "SELECT 1 FROM payment_webhook_events WHERE provider = 'waffo' AND mode = ? AND store_id = ? AND event_type = ? AND event_id = ?",
  ).bind(mode, storeId, eventType, eventId).first();
  if (await seen()) return duplicate;

  const orderId = data?.orderMerchantExternalId;
  if (typeof orderId !== "string" || !orderId || typeof data?.orderId !== "string" || !data.orderId) {
    return invalid("unmatched_order");
  }
  const order = await db.prepare(
    "SELECT * FROM payment_orders WHERE id = ? AND provider = 'waffo' AND mode = ?",
  ).bind(orderId, mode).first();
  if (!order || !Object.hasOwn(WAFFO_PACK_CATALOG, order.pack_id)) return invalid("unmatched_order");
  const purchase = eventType === WebhookEventType.OrderCompleted;
  const userId = order.user_id;
  const pack = WAFFO_PACK_CATALOG[order.pack_id];
  const meta = data.orderMetadata;
  const product = data.productMetadata;
  if (!userId || order.amount_usd !== pack.amountUsd || order.credits !== pack.credits
    || data.currency !== "USD"
    || ((purchase || data.merchantProvidedBuyerIdentity != null) && data.merchantProvidedBuyerIdentity !== userId)
    || ((purchase || meta?.orderId != null) && meta?.orderId !== orderId)
    || ((purchase || meta?.userId != null) && meta?.userId !== userId)
    || ((purchase || meta?.packId != null) && meta?.packId !== pack.id)
    || ((purchase || meta?.credits != null) && meta?.credits !== String(pack.credits))
    || (product?.packId !== undefined && product.packId !== pack.id)
    || (product?.credits !== undefined && product.credits !== String(pack.credits))
    || (data.productId !== undefined && data.productId !== catalog.products[pack.id])
    || (purchase && data.productName !== pack.waffoName && product?.packId !== pack.id)
    || (order.waffo_order_id && order.waffo_order_id !== data.orderId)) {
    return invalid("order_mismatch");
  }
  const now = new Date().toISOString();
  const props = JSON.stringify({
    provider: "waffo", mode, orderId, eventId, packId: pack.id, waffoOrderId: data.orderId,
    ...(purchase ? { credits: pack.credits, amountUsd: pack.amountUsd } : { refundedAmount: data.refundedAmount }),
  });
  // Store only reconciliation fields. Never persist a raw event with billing details.
  const batch = [db.prepare(
    "INSERT INTO payment_webhook_events (provider,mode,store_id,event_type,event_id,payload_json,processed_at) VALUES ('waffo',?,?,?,?,?,?)",
  ).bind(mode, storeId, eventType, eventId, props, now)];
  if (purchase) {
    if (data.orderStatus !== "completed" || data.paymentStatus !== "succeeded" || data.paymentId !== eventId
      || !validCharge(data, pack)) return invalid("payment_mismatch");
    if (["paid", "partially_refunded", "refunded"].includes(order.status)) return duplicate;
    if (order.status !== "pending" || !order.waffo_session_id) return invalid("checkout_not_ready", 409);
    batch.push(
      db.prepare("INSERT INTO waffo_settlements (local_id, mode, order_id, payment_id, charged_cents) VALUES (?,?,?,?,?)")
        .bind(orderId, mode, data.orderId, eventId, cents(data.chargedAmount)),
      db.prepare("INSERT OR IGNORE INTO credit_wallets (user_id,balance,signup_granted,updated_at) VALUES (?,0,0,?)")
        .bind(userId, now),
      db.prepare("UPDATE credit_wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ?")
        .bind(pack.credits, now, userId),
      db.prepare("INSERT INTO credit_ledger (id,user_id,delta,reason,ref_id,created_at) VALUES (?,?,?,'purchase',?,?)")
        .bind(crypto.randomUUID(), userId, pack.credits, eventId, now),
      db.prepare("UPDATE payment_orders SET status = 'paid', waffo_order_id = ?, updated_at = ? WHERE id = ?")
        .bind(data.orderId, now, orderId),
    );
  } else {
    const refund = cents(data.refundedAmount);
    if (data.refundStatus !== "succeeded" || !refund || !data.paymentId) return invalid("refund_mismatch");
    const paid = await db.prepare("SELECT * FROM waffo_settlements WHERE local_id = ? AND mode = ?").bind(orderId, mode).first();
    // An out-of-order refund must be retried after its purchase, never acknowledged and lost.
    if (!paid) return invalid("awaiting_payment", 503);
    if (paid.order_id !== data.orderId || paid.payment_id !== data.paymentId
      || (data.originalChargedAmount !== undefined && cents(data.originalChargedAmount) !== paid.charged_cents)
      || paid.refunded_cents + refund > paid.charged_cents) return invalid("refund_mismatch");
    // In the same D1 transaction, clamp to the wallet and round cumulative refunds only once.
    // The table CHECK protects against concurrent refunds exceeding the original charge.
    batch.push(
      db.prepare("UPDATE waffo_settlements SET refunded_cents = refunded_cents + ? WHERE local_id = ?")
        .bind(refund, orderId),
      db.prepare(`INSERT INTO credit_ledger (id,user_id,delta,reason,ref_id,created_at)
        SELECT ?, user_id, -MIN(balance,
          ROUND(1.0 * ? * refunded_cents / charged_cents) -
          ROUND(1.0 * ? * (refunded_cents - ?) / charged_cents)
        ), 'refund_clawback', ?, ? FROM credit_wallets CROSS JOIN waffo_settlements
        WHERE user_id = ? AND local_id = ?`)
        .bind(crypto.randomUUID(), pack.credits, pack.credits, refund, eventId, now, userId, orderId),
      db.prepare(`UPDATE credit_wallets SET balance = balance + (
        SELECT delta FROM credit_ledger WHERE reason = 'refund_clawback' AND ref_id = ?
      ), updated_at = ? WHERE user_id = ?`).bind(eventId, now, userId),
      db.prepare(`UPDATE payment_orders SET status = (
        SELECT CASE WHEN refunded_cents = charged_cents THEN 'refunded' ELSE 'partially_refunded' END
        FROM waffo_settlements WHERE local_id = ?
      ), updated_at = ? WHERE id = ?`).bind(orderId, now, orderId),
    );
  }
  const analyticsId = 'evt_' + crypto.randomUUID().replaceAll('-', '').slice(-16);
  batch.push(db.prepare(
    "INSERT INTO shipsite_events (id,event,path,props,referrer,created_at) VALUES (?,?,'/api/pay/webhook',?,'',?)",
  ).bind(analyticsId, purchase ? "purchase" : "refund", props, now));
  try {
    await db.batch(batch);
  } catch (error) {
    if (await seen()) return duplicate;
    if (purchase && await db.prepare("SELECT 1 FROM waffo_settlements WHERE local_id = ? AND order_id = ? AND mode = ?")
      .bind(orderId, data.orderId, mode).first()) return duplicate;
    throw error;
  }
  if (purchase) await settled(db,mode,orderId,pack.id,analyticsId,now);
  return { ok: true, duplicate: false };
}
