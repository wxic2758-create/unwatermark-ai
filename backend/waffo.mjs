import {
  TaxCategory,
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
const inflightCatalogs = new Map();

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

export function waffoKeysBound(env) {
  return Boolean(getWaffoMerchantId(env) && getWaffoPrivateKeyRaw(env));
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
  const privateKey = normalizeWaffoPrivateKey(getWaffoPrivateKeyRaw(env));
  if (!merchantId || !privateKey) {
    throw new Error("waffo_not_configured");
  }
  const config = { merchantId, privateKey };
  const baseUrl = typeof env?.WAFFO_BASE_URL === "string" ? env.WAFFO_BASE_URL.trim() : "";
  if (baseUrl) config.baseUrl = baseUrl;
  return new WaffoPancake(config);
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

function hasAllPackProducts(products) {
  return PACK_IDS.every((id) => typeof products?.[id] === "string" && products[id].length > 0);
}

function hasRequiredWebhookEvents(events) {
  if (!Array.isArray(events)) return false;
  const set = new Set(events.map((e) => String(e)));
  return WAFFO_WEBHOOK_EVENTS.every((req) => set.has(req));
}

async function ensureWaffoCatalogInner(env, client, mode) {
  await ensurePaymentTables(env);

  const overrideStoreId =
    typeof env?.WAFFO_STORE_ID === "string" ? env.WAFFO_STORE_ID.trim() : "";
  const siteOrigin = resolveSiteOrigin(env);
  const webhookUrl = `${siteOrigin}/api/pay/webhook`;
  const testMode = mode === "test";

  const cached = await env.DB.prepare(
    "SELECT store_id, webhook_id, products_json FROM waffo_store_config WHERE mode = ?",
  ).bind(mode).first();

  const cachedStoreId = typeof cached?.store_id === "string" ? cached.store_id.trim() : "";
  const cachedWebhookId = typeof cached?.webhook_id === "string" ? cached.webhook_id.trim() : "";
  const cachedProducts = parseProductsJson(cached?.products_json);

  // Fast path: everything already initialized & cached in D1 for this mode
  if (
    cachedStoreId
    && (!overrideStoreId || cachedStoreId === overrideStoreId)
    && cachedWebhookId
    && hasAllPackProducts(cachedProducts)
  ) {
    return {
      mode,
      storeId: cachedStoreId,
      webhookId: cachedWebhookId,
      products: cachedProducts,
      cached: true,
    };
  }

  // 1. Resolve or create dedicated DeWatermarkNow store (never touch other stores)
  let storeId = overrideStoreId || cachedStoreId;
  if (!storeId) {
    const storesRes = await client.graphql.query({
      query: "query { stores { id name status } }",
    });
    const stores = Array.isArray(storesRes?.data?.stores) ? storesRes.data.stores : [];
    const existing = stores.find(
      (s) =>
        s
        && typeof s.id === "string"
        && String(s.status || "").toLowerCase() !== "deleted"
        && String(s.name || "").trim().toLowerCase() === WAFFO_STORE_NAME.toLowerCase(),
    );
    if (existing) {
      storeId = existing.id;
    } else {
      const created = await client.stores.create(
        { name: WAFFO_STORE_NAME },
        { idempotencyKey: `dwn-store-${mode}-v1` },
      );
      storeId = created.store.id;
    }
  }

  // 2. Resolve or create the 3 one-time credit pack products in this store
  const products = cachedStoreId === storeId ? { ...cachedProducts } : {};
  let remoteProducts = null;

  if (!hasAllPackProducts(products) || mode === "prod") {
    try {
      const prodRes = await client.graphql.query({
        query: `query ($storeId: String!) {
          onetimeProducts(storeId: $storeId, filter: { status: { eq: "active" } }) {
            id
            name
            status
            hasProdVersion
            prices {
              currency
              priceInfo {
                amount
              }
            }
          }
        }`,
        variables: { storeId },
      });
      remoteProducts = Array.isArray(prodRes?.data?.onetimeProducts)
        ? prodRes.data.onetimeProducts
        : [];
    } catch {
      remoteProducts = [];
    }
  }

  for (const packId of PACK_IDS) {
    const spec = WAFFO_PACK_CATALOG[packId];
    let existingRemote = null;

    if (products[packId] && Array.isArray(remoteProducts)) {
      existingRemote = remoteProducts.find((p) => p?.id === products[packId]) || null;
    }

    if (!products[packId] && Array.isArray(remoteProducts)) {
      existingRemote = remoteProducts.find(
        (p) =>
          p
          && typeof p.id === "string"
          && String(p.name || "").trim().toLowerCase() === spec.waffoName.toLowerCase(),
      ) || null;
      if (existingRemote) {
        products[packId] = existingRemote.id;
      }
    }

    if (!products[packId]) {
      const created = await client.onetimeProducts.create(
        {
          storeId,
          name: spec.waffoName,
          description: spec.description,
          prices: {
            USD: {
              amount: spec.amountUsd,
              taxCategory: TaxCategory.DigitalGoods,
            },
          },
          successUrl: `${siteOrigin}/?payment=success&pack=${packId}`,
          metadata: {
            packId,
            credits: String(spec.credits),
          },
        },
        { idempotencyKey: `dwn-prod-${storeId}-${mode}-${packId}-v1` },
      );
      products[packId] = created.product.id;
      existingRemote = { id: created.product.id, hasProdVersion: false };
    }

    // In prod mode, ensure the product is published to production
    if (mode === "prod" && existingRemote && !existingRemote.hasProdVersion) {
      await client.onetimeProducts.publish({ id: products[packId] });
    }
  }

  // 3. Resolve or register HTTP webhook endpoint for this store & mode
  let webhookId = cachedStoreId === storeId ? cachedWebhookId : "";
  if (!webhookId) {
    try {
      const whRes = await client.graphql.query({
        query: `query ($id: String!) {
          store(id: $id) {
            id
            storeWebhooks {
              id
              channel
              url
              events
              testMode
            }
          }
        }`,
        variables: { id: storeId },
      });
      const webhooks = Array.isArray(whRes?.data?.store?.storeWebhooks)
        ? whRes.data.store.storeWebhooks
        : [];
      const existingWh = webhooks.find(
        (w) =>
          w
          && typeof w.id === "string"
          && String(w.channel || "").toLowerCase() === "http"
          && String(w.url || "").trim() === webhookUrl
          && Boolean(w.testMode) === testMode,
      );
      if (existingWh) {
        webhookId = existingWh.id;
        if (!hasRequiredWebhookEvents(existingWh.events)) {
          const mergedEvents = Array.from(
            new Set([...(Array.isArray(existingWh.events) ? existingWh.events : []), ...WAFFO_WEBHOOK_EVENTS]),
          );
          await client.webhooks.update({ id: webhookId, events: mergedEvents });
        }
      }
    } catch {
      // Proceed to add webhook if GraphQL lookup is unavailable
    }
  }

  if (!webhookId) {
    const added = await client.webhooks.add(
      {
        storeId,
        channel: "http",
        url: webhookUrl,
        events: [...WAFFO_WEBHOOK_EVENTS],
        testMode,
      },
      { idempotencyKey: `dwn-wh-${storeId}-${mode}-v1` },
    );
    webhookId = added.webhook.id;
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO waffo_store_config (mode, store_id, webhook_id, products_json, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(mode) DO UPDATE SET store_id = excluded.store_id, webhook_id = excluded.webhook_id, products_json = excluded.products_json, updated_at = excluded.updated_at",
  ).bind(mode, storeId, webhookId, JSON.stringify(products), nowIso).run();

  return {
    mode,
    storeId,
    webhookId,
    products,
    cached: false,
  };
}

export async function ensureWaffoCatalog(env, client, mode) {
  const key = `${mode}:${getWaffoMerchantId(env)}:${env?.WAFFO_STORE_ID || ""}`;
  let inflight = inflightCatalogs.get(key);
  if (!inflight) {
    inflight = ensureWaffoCatalogInner(env, client, mode).finally(() => {
      inflightCatalogs.delete(key);
    });
    inflightCatalogs.set(key, inflight);
  }
  return inflight;
}

function resolveWebhookPublicKeyOverride(env, mode) {
  const specific =
    mode === "prod"
      ? env?.WAFFO_WEBHOOK_PROD_PUBLIC_KEY
      : env?.WAFFO_WEBHOOK_TEST_PUBLIC_KEY;
  if (typeof specific === "string" && specific.trim()) return specific.trim();
  if (typeof env?.WAFFO_WEBHOOK_PUBLIC_KEY === "string" && env.WAFFO_WEBHOOK_PUBLIC_KEY.trim()) {
    return env.WAFFO_WEBHOOK_PUBLIC_KEY.trim();
  }
  return null;
}

export function verifyWaffoWebhookRequest(rawBody, signatureHeader, env, mode) {
  const options = { environment: mode };
  const customKey = resolveWebhookPublicKeyOverride(env, mode);
  if (customKey) {
    options.publicKey = customKey;
  }
  return verifyWebhook(rawBody, signatureHeader, options);
}

export async function resolveExpectedStoreId(env, mode) {
  const explicit = typeof env?.WAFFO_STORE_ID === "string" ? env.WAFFO_STORE_ID.trim() : "";
  if (explicit) return explicit;
  await ensurePaymentTables(env);
  const row = await env.DB.prepare(
    "SELECT store_id FROM waffo_store_config WHERE mode = ?",
  ).bind(mode).first();
  if (typeof row?.store_id === "string" && row.store_id.trim()) {
    return row.store_id.trim();
  }
  if (waffoKeysBound(env)) {
    const client = createWaffoClient(env);
    const catalog = await ensureWaffoCatalog(env, client, mode);
    return catalog.storeId;
  }
  return "";
}

function isUniqueConstraintError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return msg.includes("unique") || msg.includes("constraint") || msg.includes("primary key");
}

function matchPackByAmount(amountStr, currency) {
  if (String(currency || "").toUpperCase() !== "USD") return null;
  const num = Number.parseFloat(String(amountStr ?? ""));
  if (!Number.isFinite(num) || num <= 0) return null;
  for (const packId of PACK_IDS) {
    const spec = WAFFO_PACK_CATALOG[packId];
    if (Math.abs(spec.priceUsd - num) < 0.005) {
      return spec;
    }
  }
  return null;
}

async function findLocalOrderForEvent(env, mode, data) {
  const extId =
    typeof data?.orderMerchantExternalId === "string" && data.orderMerchantExternalId.trim()
      ? data.orderMerchantExternalId.trim()
      : "";
  const metaOrderId =
    typeof data?.orderMetadata?.orderId === "string" && data.orderMetadata.orderId.trim()
      ? data.orderMetadata.orderId.trim()
      : typeof data?.metadata?.orderId === "string" && data.metadata.orderId.trim()
        ? data.metadata.orderId.trim()
        : "";
  const waffoOrderId =
    typeof data?.orderId === "string" && data.orderId.trim() ? data.orderId.trim() : "";

  for (const candidateId of [extId, metaOrderId]) {
    if (!candidateId) continue;
    const row = await env.DB.prepare(
      "SELECT * FROM payment_orders WHERE id = ? AND mode = ?",
    ).bind(candidateId, mode).first();
    if (row) return row;
  }

  if (waffoOrderId) {
    const row = await env.DB.prepare(
      "SELECT * FROM payment_orders WHERE waffo_order_id = ? AND mode = ?",
    ).bind(waffoOrderId, mode).first();
    if (row) return row;
  }

  return null;
}

async function hasWebhookEventBeenProcessed(env, mode, storeId, eventType, eventId) {
  const existing = await env.DB.prepare(
    "SELECT 1 AS found FROM payment_webhook_events WHERE provider = 'waffo' AND mode = ? AND store_id = ? AND event_type = ? AND event_id = ?",
  ).bind(mode, storeId, eventType, eventId).first();
  return Boolean(existing);
}

/**
 * Process a verified Waffo webhook event atomically and idempotently.
 */
export async function handleWaffoWebhookEvent(env, mode, event, rawBody) {
  const eventType = typeof event?.eventType === "string" ? event.eventType : "";
  const eventId = typeof event?.eventId === "string" ? event.eventId.trim() : "";
  const storeId = typeof event?.storeId === "string" ? event.storeId.trim() : "";
  const eventMode = typeof event?.mode === "string" ? event.mode.trim().toLowerCase() : "";

  if (!eventType || !eventId || !storeId || !eventMode) {
    return { ok: false, status: 400, error: "invalid_webhook_event" };
  }
  if (eventMode !== mode) {
    return { ok: false, status: 400, error: "mode_mismatch" };
  }

  const expectedStoreId = await resolveExpectedStoreId(env, mode);
  if (!expectedStoreId || storeId !== expectedStoreId) {
    return { ok: false, status: 400, error: "store_mismatch" };
  }

  const nowIso = new Date().toISOString();
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  const payloadSnapshot =
    typeof rawBody === "string" && rawBody.length <= 32768
      ? rawBody
      : JSON.stringify(event).slice(0, 32768);

  // Fast duplicate check (still enforced atomically by PRIMARY KEY inside D1 batch)
  if (await hasWebhookEventBeenProcessed(env, mode, storeId, eventType, eventId)) {
    return { ok: true, duplicate: true };
  }

  // --- 1. order.completed -> credit wallet atomically ---
  if (eventType === WebhookEventType.OrderCompleted) {
    const localOrder = await findLocalOrderForEvent(env, mode, data);

    // Secondary guard: if this local order was already marked paid by a prior event, do not double-credit
    if (localOrder && localOrder.status === "paid") {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO payment_webhook_events (provider, mode, store_id, event_type, event_id, payload_json, processed_at) VALUES ('waffo', ?, ?, ?, ?, ?, ?)",
      ).bind(mode, storeId, eventType, eventId, payloadSnapshot, nowIso).run();
      return { ok: true, duplicate: true };
    }

    const meta =
      data?.orderMetadata && typeof data.orderMetadata === "object"
        ? data.orderMetadata
        : data?.metadata && typeof data.metadata === "object"
          ? data.metadata
          : {};
    const productMeta =
      data?.productMetadata && typeof data.productMetadata === "object"
        ? data.productMetadata
        : {};

    let userId = localOrder?.user_id || "";
    let packId = localOrder?.pack_id || "";
    let credits = localOrder ? Number(localOrder.credits || 0) : 0;
    let amountUsd = localOrder?.amount_usd || "";

    if (!userId) {
      userId = String(
        meta.userId
        || data?.merchantProvidedBuyerIdentity
        || data?.buyerIdentity
        || "",
      ).trim();
    }

    if (!packId || credits <= 0) {
      const candidatePackId = String(meta.packId || productMeta.packId || "").trim();
      const packByMeta = candidatePackId ? WAFFO_PACK_CATALOG[candidatePackId] : null;
      const packByAmt = matchPackByAmount(
        data?.listPrice?.total ?? data?.chargedAmount ?? data?.amount,
        data?.currency,
      );
      const matched = packByMeta || packByAmt;
      if (matched) {
        packId = matched.id;
        credits = matched.credits;
        amountUsd = amountUsd || matched.amountUsd;
      }
    }

    if (!userId || !Number.isFinite(credits) || credits <= 0) {
      return { ok: false, status: 400, error: "unmatched_order" };
    }

    const waffoOrderId = typeof data?.orderId === "string" && data.orderId.trim() ? data.orderId.trim() : null;
    const orderRecordId = localOrder?.id || (waffoOrderId ? `waffo_${waffoOrderId}` : `waffo_${eventId}`);
    const resolvedAmount =
      amountUsd
      || String(data?.chargedAmount ?? data?.listPrice?.total ?? data?.amount ?? "0.00");

    const purchaseProps = JSON.stringify({
      provider: "waffo",
      mode,
      packId: packId || "custom",
      credits,
      amountUsd: resolvedAmount,
      orderId: orderRecordId,
      waffoOrderId,
      eventId,
    });

    const stmts = [
      env.DB.prepare(
        "INSERT INTO payment_webhook_events (provider, mode, store_id, event_type, event_id, payload_json, processed_at) VALUES ('waffo', ?, ?, ?, ?, ?, ?)",
      ).bind(mode, storeId, eventType, eventId, payloadSnapshot, nowIso),
      env.DB.prepare(
        "INSERT OR IGNORE INTO credit_wallets (user_id, balance, signup_granted, updated_at) VALUES (?, 0, 0, ?)",
      ).bind(userId, nowIso),
      env.DB.prepare(
        "UPDATE credit_wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ?",
      ).bind(credits, nowIso, userId),
      env.DB.prepare(
        "INSERT INTO credit_ledger (id, user_id, delta, reason, ref_id, created_at) VALUES (?, ?, ?, 'purchase', ?, ?)",
      ).bind(crypto.randomUUID(), userId, credits, eventId, nowIso),
      localOrder
        ? env.DB.prepare(
            "UPDATE payment_orders SET status = 'paid', waffo_order_id = COALESCE(?, waffo_order_id), updated_at = ? WHERE id = ?",
          ).bind(waffoOrderId, nowIso, localOrder.id)
        : env.DB.prepare(
            "INSERT OR IGNORE INTO payment_orders (id, provider, mode, user_id, pack_id, credits, amount_usd, waffo_session_id, waffo_order_id, status, created_at, updated_at) VALUES (?, 'waffo', ?, ?, ?, ?, ?, NULL, ?, 'paid', ?, ?)",
          ).bind(
            orderRecordId,
            mode,
            userId,
            packId || "custom",
            credits,
            resolvedAmount,
            waffoOrderId,
            nowIso,
            nowIso,
          ),
      env.DB.prepare(
        "INSERT INTO shipsite_events (id, event, path, props, referrer, created_at) VALUES (?, 'purchase', '/api/pay/webhook', ?, '', ?)",
      ).bind(crypto.randomUUID(), purchaseProps, nowIso),
    ];

    try {
      await env.DB.batch(stmts);
      return { ok: true, duplicate: false, userId, credits, orderId: orderRecordId };
    } catch (err) {
      if (isUniqueConstraintError(err) || (await hasWebhookEventBeenProcessed(env, mode, storeId, eventType, eventId))) {
        return { ok: true, duplicate: true };
      }
      throw err;
    }
  }

  // --- 2. refund.succeeded -> idempotent clawback (balance clamped >= 0) ---
  if (eventType === WebhookEventType.RefundSucceeded) {
    const localOrder = await findLocalOrderForEvent(env, mode, data);

    if (!localOrder) {
      try {
        await env.DB.prepare(
          "INSERT INTO payment_webhook_events (provider, mode, store_id, event_type, event_id, payload_json, processed_at) VALUES ('waffo', ?, ?, ?, ?, ?, ?)",
        ).bind(mode, storeId, eventType, eventId, payloadSnapshot, nowIso).run();
        return { ok: true, duplicate: false, ignored: true };
      } catch (err) {
        if (isUniqueConstraintError(err) || (await hasWebhookEventBeenProcessed(env, mode, storeId, eventType, eventId))) {
          return { ok: true, duplicate: true };
        }
        throw err;
      }
    }

    const userId = localOrder.user_id;
    let creditsToClawback = Math.max(0, Number(localOrder.credits || 0));

    // Support partial refunds proportionally if refundedAmount < order amount
    const orderAmtNum = Number.parseFloat(String(localOrder.amount_usd || ""));
    const refundedAmtNum = Number.parseFloat(String(data?.refundedAmount ?? data?.amount ?? ""));
    if (
      Number.isFinite(orderAmtNum)
      && orderAmtNum > 0
      && Number.isFinite(refundedAmtNum)
      && refundedAmtNum > 0
      && refundedAmtNum < orderAmtNum
    ) {
      creditsToClawback = Math.min(
        creditsToClawback,
        Math.max(0, Math.round(creditsToClawback * (refundedAmtNum / orderAmtNum))),
      );
    }

    const refundProps = JSON.stringify({
      provider: "waffo",
      mode,
      packId: localOrder.pack_id,
      requestedClawback: creditsToClawback,
      orderId: localOrder.id,
      waffoOrderId: data?.orderId || localOrder.waffo_order_id || null,
      eventId,
    });

    const stmts = [
      env.DB.prepare(
        "INSERT INTO payment_webhook_events (provider, mode, store_id, event_type, event_id, payload_json, processed_at) VALUES ('waffo', ?, ?, ?, ?, ?, ?)",
      ).bind(mode, storeId, eventType, eventId, payloadSnapshot, nowIso),
      env.DB.prepare(
        "INSERT OR IGNORE INTO credit_wallets (user_id, balance, signup_granted, updated_at) VALUES (?, 0, 0, ?)",
      ).bind(userId, nowIso),
      env.DB.prepare(
        "INSERT INTO credit_ledger (id, user_id, delta, reason, ref_id, created_at) SELECT ?, ?, -MIN(balance, ?), 'refund_clawback', ?, ? FROM credit_wallets WHERE user_id = ?",
      ).bind(crypto.randomUUID(), userId, creditsToClawback, eventId, nowIso, userId),
      env.DB.prepare(
        "UPDATE credit_wallets SET balance = MAX(0, balance - ?), updated_at = ? WHERE user_id = ?",
      ).bind(creditsToClawback, nowIso, userId),
      env.DB.prepare(
        "UPDATE payment_orders SET status = 'refunded', updated_at = ? WHERE id = ?",
      ).bind(nowIso, localOrder.id),
      env.DB.prepare(
        "INSERT INTO shipsite_events (id, event, path, props, referrer, created_at) VALUES (?, 'refund', '/api/pay/webhook', ?, '', ?)",
      ).bind(crypto.randomUUID(), refundProps, nowIso),
    ];

    try {
      await env.DB.batch(stmts);
      return { ok: true, duplicate: false, userId, orderId: localOrder.id };
    } catch (err) {
      if (isUniqueConstraintError(err) || (await hasWebhookEventBeenProcessed(env, mode, storeId, eventType, eventId))) {
        return { ok: true, duplicate: true };
      }
      throw err;
    }
  }

  // --- Other signed event types: record idempotently and acknowledge ---
  try {
    await env.DB.prepare(
      "INSERT INTO payment_webhook_events (provider, mode, store_id, event_type, event_id, payload_json, processed_at) VALUES ('waffo', ?, ?, ?, ?, ?, ?)",
    ).bind(mode, storeId, eventType, eventId, payloadSnapshot, nowIso).run();
    return { ok: true, duplicate: false, ignored: true };
  } catch (err) {
    if (isUniqueConstraintError(err) || (await hasWebhookEventBeenProcessed(env, mode, storeId, eventType, eventId))) {
      return { ok: true, duplicate: true };
    }
    throw err;
  }
}
