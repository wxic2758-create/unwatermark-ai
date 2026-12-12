import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { api, CREDIT_PACKS } from '../backend/api.mjs';
import { normalizeWaffoPrivateKey } from '../backend/waffo.mjs';

const encoder = new TextEncoder();
const ORIGIN = 'https://dewatermarknow.com';
const SECRET = 'test-session-secret-not-real';
const FAKE_MERCHANT_ID = 'MER_1234567890abcdefghijkl';
const FRIENDS_STORE_ID = 'STO_4umV4O2ODrdvWqwjItwK0H';
const DWN_STORE_ID = 'STO_dwnTestStore0000000001';
const DWN_PROD_STORE_ID = 'STO_dwnProdStore0000000001';
const FAKE_SEEAPI_KEY = 'seeapi_test_placeholder';
const TINY_PNG_BYTES = Uint8Array.from(await sharp({
  create: { width: 512, height: 512, channels: 3, background: '#c6dbd1' },
}).png().toBuffer());
const SAMPLE_DATA_URL = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString('base64')}`;

// Generate ephemeral RSA-2048 keypairs purely for unit test signing/verification
const merchantKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const webhookTestKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const webhookAttackerKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function toBase64Url(bytes) {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function makeSessionCookie(payload, secret) {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return `shipsite_session=${body}.${toBase64Url(sig)}`;
}

function signWaffoWebhook(rawBody, privateKeyPem, timestampMs = Date.now()) {
  const signer = createSign('RSA-SHA256');
  signer.update(`${timestampMs}.${rawBody}`);
  const v1 = signer.sign(privateKeyPem, 'base64');
  return `t=${timestampMs},v1=${v1}`;
}

function createMockD1() {
  const db = new DatabaseSync(':memory:');
  return {
    _db: db,
    prepare(sql) {
      let bound = [];
      const runner = {
        _sql: sql,
        _bound: () => bound,
        bind(...args) {
          bound = args;
          return runner;
        },
        async first() {
          const stmt = db.prepare(sql);
          const row = stmt.get(...bound);
          return row ?? null;
        },
        async run() {
          const stmt = db.prepare(sql);
          const info = stmt.run(...bound);
          return { success: true, meta: info };
        },
        async all() {
          const stmt = db.prepare(sql);
          return { results: stmt.all(...bound) };
        },
      };
      return runner;
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._sql);
          const info = stmt.run(...s._bound());
          results.push({ success: true, meta: info });
        }
        db.exec('COMMIT');
        return results;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function installEventTables(db) {
  for (const name of ['0004_events.sql', '0008_privacy_retention.sql']) {
    db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
}

function assertNoCheckoutAnalytics(db) {
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shipsite_events').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM analytics_event_retention').get().n, 0);
}

async function callApi(
  path,
  { method = 'GET', env, cookie, body, origin = ORIGIN, contentType = 'application/json', extraHeaders = {} } = {},
) {
  const url = new URL(path, ORIGIN);
  const headers = new Headers(extraHeaders);
  if (cookie) headers.set('Cookie', cookie);
  if (method === 'POST') {
    if (origin !== null) headers.set('Origin', origin);
    if (contentType) headers.set('Content-Type', contentType);
  }
  const request = new Request(url.toString(), {
    method,
    headers,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  return api(request, env, url);
}

function createMockWaffoFetch({ mode = 'test', storeId = DWN_STORE_ID } = {}) {
  const calls = [];
  let prodSeq = 0;
  const createdProducts = [];
  const publishedProductIds = [];
  const addedWebhooks = [];
  const checkoutCalls = [];
  let storeCreated = false;

  const handler = async (url, init = {}) => {
    const urlStr = String(url);
    const headers = new Headers(init.headers);
    const bodyText = typeof init.body === 'string' ? init.body : '';
    const json = bodyText ? JSON.parse(bodyText) : {};

    if (!urlStr.startsWith('https://api.waffo.ai/')) {
      throw new Error(`Unexpected external fetch URL: ${urlStr}`);
    }

    // Verify SDK signed the request with X-Merchant-Id, X-Timestamp, X-Signature
    assert.equal(headers.get('X-Merchant-Id'), FAKE_MERCHANT_ID);
    assert.ok(headers.get('X-Timestamp'), 'Missing X-Timestamp');
    assert.ok(headers.get('X-Signature'), 'Missing X-Signature');

    const path = new URL(urlStr).pathname;
    calls.push({ path, body: json });

    if (path === '/v1/actions/verification/scan-prompt') {
      assert.equal(init.redirect, 'manual', 'Workers-compatible no-follow mode');
      assert.ok(json.prompt.includes('Remove all visible watermarks'));
      assert.equal(json.locale, 'en');
      assert.equal(json.semantic, 'enforce');
      return Response.json({
        data: { action: 'allow', reasonCode: 'allowed', matchedCategories: [], requestId: 'prompt-scan-paid', semanticStatus: 'scored' },
      });
    }

    if (path === '/v1/graphql') {
      const q = String(json.query || '');
      if (q.includes('stores')) {
        return Response.json({
          data: {
            stores: [
              // Pre-existing unrelated store that must NEVER be touched
              { id: FRIENDS_STORE_ID, name: 'Friends Advent Calendar', status: 'active' },
              ...(storeCreated ? [{ id: storeId, name: 'DeWatermarkNow', status: 'active' }] : []),
            ],
          },
        });
      }
      if (q.includes('onetimeProducts')) {
        assert.notEqual(json.variables?.storeId, FRIENDS_STORE_ID, 'Must NEVER query Friends Advent Calendar store');
        return Response.json({
          data: { onetimeProducts: createdProducts },
        });
      }
      if (q.includes('storeWebhooks')) {
        assert.notEqual(json.variables?.id, FRIENDS_STORE_ID, 'Must NEVER touch Friends Advent Calendar webhooks');
        return Response.json({
          data: {
            store: {
              id: storeId,
              storeWebhooks: addedWebhooks,
            },
          },
        });
      }
      throw new Error(`Unhandled GraphQL query: ${q}`);
    }

    if (path === '/v1/actions/store/create-store') {
      assert.equal(json.name, 'DeWatermarkNow');
      storeCreated = true;
      return Response.json({
        data: { store: { id: storeId, name: json.name, status: 'active' } },
      });
    }

    if (path === '/v1/actions/onetime-product/create-product') {
      assert.equal(json.storeId, storeId, 'Product must be created in DeWatermarkNow store');
      assert.notEqual(json.storeId, FRIENDS_STORE_ID);
      prodSeq += 1;
      const product = {
        id: `PROD_dwn${mode.padEnd(4, 'X')}00000000000000${prodSeq}`,
        storeId,
        name: json.name,
        status: 'active',
        hasProdVersion: false,
        prices: json.prices,
      };
      createdProducts.push({
        id: product.id,
        name: product.name,
        status: 'active',
        hasProdVersion: false,
        prices: [{ currency: 'USD', priceInfo: { amount: json.prices.USD.amount } }],
      });
      return Response.json({ data: { product } });
    }

    if (path === '/v1/actions/onetime-product/publish-product') {
      publishedProductIds.push(json.id);
      const target = createdProducts.find((p) => p.id === json.id);
      if (target) target.hasProdVersion = true;
      return Response.json({ data: { product: { id: json.id, hasProdVersion: true } } });
    }

    if (path === '/v1/actions/store/add-webhook') {
      assert.equal(json.storeId, storeId);
      assert.equal(json.channel, 'http');
      assert.equal(json.url, 'https://dewatermarknow.com/api/pay/webhook');
      assert.deepEqual(json.events, ['order.completed', 'refund.succeeded']);
      assert.equal(json.testMode, mode === 'test');
      const wh = {
        id: `11111111-2222-3333-4444-55555555555${mode === 'prod' ? '2' : '1'}`,
        storeId,
        channel: 'http',
        url: json.url,
        events: json.events,
        testMode: json.testMode,
      };
      addedWebhooks.push(wh);
      return Response.json({ data: { webhook: wh } });
    }

    if (path === '/v1/actions/auth/issue-session-token') {
      return Response.json({
        data: {
          token: `jwt_tok_${json.buyerIdentity}`,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      });
    }

    if (path === '/v1/actions/checkout/create-session') {
      checkoutCalls.push(json);
      const sessionId = `cs_${crypto.randomUUID()}`;
      return Response.json({
        data: {
          sessionId,
          checkoutUrl: `https://checkout.waffo.ai/store/dewatermarknow/${sessionId}`,
          expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        },
      });
    }

    throw new Error(`Unhandled Waffo endpoint: ${path}`);
  };

  return { handler, calls, createdProducts, publishedProductIds, addedWebhooks, checkoutCalls };
}

async function runTests() {
  console.log('Running Waffo Pancake payment integration test suite...');

  const userACookie = await makeSessionCookie(
    {
      sub: 'google-user-alice',
      email: 'alice@example.com',
      name: 'Alice',
      plan: 'free',
      subscription: false,
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    SECRET,
  );

  // 1. Private key format normalization (PEM, escaped \n, base64-encoded PEM, raw DER base64)
  {
    const pem = merchantKeys.privateKey.trim();
    const escaped = pem.replace(/\n/g, '\\n');
    const b64Pem = Buffer.from(pem, 'utf-8').toString('base64');
    const rawDerB64 = pem
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '');

    assert.equal(normalizeWaffoPrivateKey(pem), pem);
    assert.equal(normalizeWaffoPrivateKey(escaped), pem);
    assert.equal(normalizeWaffoPrivateKey(b64Pem), pem);
    assert.equal(normalizeWaffoPrivateKey(rawDerB64), rawDerB64);
    console.log('  [PASS] WAFFO_PRIVATE_KEY normalization (PEM / escaped \\n / base64 PEM / raw base64)');
  }

  // 2. GET /api/pay/status (disconnected, test mode, prod mode, zero secret leakage)
  {
    const db = createMockD1();
    const rOff = await callApi('/api/pay/status', { env: { SESSION_SECRET: SECRET, DB: db } });
    assert.equal(rOff.status, 200);
    assert.deepEqual(await rOff.json(), {
      keysBound: false,
      provider: 'waffo',
      mode: 'test',
      packs: CREDIT_PACKS,
    });

    const envTest = {
      SESSION_SECRET: SECRET,
      WAFFO_MERCHANT_ID: FAKE_MERCHANT_ID,
      WAFFO_PRIVATE_KEY: merchantKeys.privateKey,
      WAFFO_MODE: 'test',
      DB: db,
    };
    const rTest = await callApi('/api/pay/status', { env: envTest });
    assert.equal(rTest.status, 200);
    const bodyTest = await rTest.json();
    assert.deepEqual(bodyTest, {
      keysBound: true,
      provider: 'waffo',
      mode: 'test',
      packs: CREDIT_PACKS,
    });
    const serialized = JSON.stringify(bodyTest);
    assert.equal(serialized.includes(FAKE_MERCHANT_ID), false);
    assert.equal(serialized.includes('PRIVATE KEY'), false);

    const rProd = await callApi('/api/pay/status', { env: { ...envTest, WAFFO_MODE: 'prod' } });
    assert.equal((await rProd.json()).mode, 'prod');
    console.log('  [PASS] GET /api/pay/status returns keysBound/provider/mode/packs with zero secret leakage');
  }

  // 3. POST /api/pay/checkout auth (401), CSRF (403), and pack validation (400)
  {
    const env = {
      SESSION_SECRET: SECRET,
      WAFFO_MERCHANT_ID: FAKE_MERCHANT_ID,
      WAFFO_PRIVATE_KEY: merchantKeys.privateKey,
      WAFFO_MODE: 'test',
      DB: createMockD1(),
    };

    const r401 = await callApi('/api/pay/checkout', {
      method: 'POST',
      env,
      body: { packId: 'starter' },
    });
    assert.equal(r401.status, 401);
    assert.deepEqual(await r401.json(), {
      error: 'sign_in_required',
      loginUrl: '/api/auth/google/start?returnTo=%2Fpricing%2F',
    });

    const r403 = await callApi('/api/pay/checkout', {
      method: 'POST',
      env,
      cookie: userACookie,
      origin: 'https://evil.example',
      body: { packId: 'starter' },
    });
    assert.equal(r403.status, 403);
    assert.deepEqual(await r403.json(), { error: 'invalid_origin' });

    const r400 = await callApi('/api/pay/checkout', {
      method: 'POST',
      env,
      cookie: userACookie,
      body: { packId: 'enterprise_invalid' },
    });
    assert.equal(r400.status, 400);
    assert.deepEqual(await r400.json(), { error: 'invalid_pack' });
    console.log('  [PASS] POST /api/pay/checkout enforces 401 auth, 403 CSRF, and 400 pack validation');
  }

  const originalFetch = globalThis.fetch;
  try {
    // 4. Full checkout lifecycle + D1 catalog caching + store isolation + webhook crediting + idempotency + rejection + refund clawback
    {
      const db = createMockD1();
      const mockWaffo = createMockWaffoFetch({ mode: 'test', storeId: DWN_STORE_ID });
      globalThis.fetch = mockWaffo.handler;

      const env = {
        SESSION_SECRET: SECRET,
        WAFFO_MERCHANT_ID: FAKE_MERCHANT_ID,
        WAFFO_PRIVATE_KEY: merchantKeys.privateKey.replace(/\n/g, '\\n'), // escaped \n format
        WAFFO_MODE: 'test',
        WAFFO_WEBHOOK_TEST_PUBLIC_KEY: webhookTestKeys.publicKey,
        FAL_KEY: 'fal_test_placeholder',
        SEEAPI_API_KEY: FAKE_SEEAPI_KEY,
        __safetySleep: async () => {},
        DB: db,
      };

      // 4a. First checkout initializes DeWatermarkNow store (never touches Friends Advent Calendar), 3 products, and webhook
      const coRes1 = await callApi('/api/pay/checkout', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { packId: 'value' },
      });
      assert.equal(coRes1.status, 200);
      const co1 = await coRes1.json();
      assert.ok(co1.checkoutUrl.startsWith('https://checkout.waffo.ai/store/dewatermarknow/cs_'));
      assert.ok(co1.checkoutUrl.includes('#token=jwt_tok_google-user-alice'));
      assert.ok(co1.sessionId.startsWith('cs_'));
      assert.ok(co1.orderId.startsWith('dwn_'));
      assert.equal(co1.mode, 'test');

      // Verify store config cached in D1
      const cfgRow = db._db.prepare('SELECT * FROM waffo_store_config WHERE mode = ?').get('test');
      assert.equal(cfgRow.store_id, DWN_STORE_ID);
      assert.notEqual(cfgRow.store_id, FRIENDS_STORE_ID);
      assert.ok(cfgRow.webhook_id);
      const products = JSON.parse(cfgRow.products_json);
      assert.equal(Object.keys(products).length, 3);
      assert.equal(mockWaffo.createdProducts.length, 3);
      assert.equal(mockWaffo.addedWebhooks.length, 1);

      // A first checkout stores order and session references without initializing analytics.
      const orderRow = db._db.prepare('SELECT * FROM payment_orders WHERE id = ?').get(co1.orderId);
      assert.equal(orderRow.user_id, 'google-user-alice');
      assert.equal(orderRow.pack_id, 'value');
      assert.equal(orderRow.credits, 150);
      assert.equal(orderRow.amount_usd, '9.99');
      assert.equal(orderRow.waffo_session_id, co1.sessionId);
      assert.equal(orderRow.status, 'pending');

      assert.equal(db._db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('shipsite_events', 'analytics_event_retention')").get().n, 0);

      // 4b. Second checkout uses D1 cache (0 extra store/product/webhook calls)
      installEventTables(db._db);
      const callsBefore = mockWaffo.calls.length;
      const coRes2 = await callApi('/api/pay/checkout', {
        method: 'POST',
        env,
        cookie: userACookie,
        extraHeaders: { 'Sec-GPC': '1', DNT: '1' },
        body: { packId: 'starter' },
      });
      assert.equal(coRes2.status, 200);
      const co2 = await coRes2.json();
      assert.equal(db._db.prepare('SELECT waffo_session_id FROM payment_orders WHERE id = ?').get(co2.orderId).waffo_session_id, co2.sessionId);
      assertNoCheckoutAnalytics(db._db);
      const newCalls = mockWaffo.calls.slice(callsBefore).map((c) => c.path);
      assert.deepEqual(newCalls.sort(), [
        '/v1/actions/auth/issue-session-token',
        '/v1/actions/checkout/create-session',
      ]);
      console.log('  [PASS] Authenticated checkout creates isolated DeWatermarkNow catalog, caches in D1, and records payment_orders');

      // 4c. Valid order.completed webhook (even when buyer changes email on checkout form!)
      const completedPayload = JSON.stringify({
        id: 'evt_waffo_001',
        timestamp: new Date().toISOString(),
        eventType: 'order.completed',
        eventId: 'PAY_test_order_001',
        storeId: DWN_STORE_ID,
        mode: 'test',
        data: {
          orderId: 'ORD_waffo_001',
          buyerEmail: 'different-email-on-form@example.com',
          merchantProvidedBuyerIdentity: 'google-user-alice',
          orderMerchantExternalId: co1.orderId,
          orderMetadata: { orderId: co1.orderId, userId: 'google-user-alice', packId: 'value', credits: '150' },
          currency: 'USD',
          chargedAmount: '9.99',
          amount: '9.99',
          taxAmount: '0.00',
          productName: 'DeWatermarkNow Value — 150 AI Credits',
        },
      });
      const validSig = signWaffoWebhook(completedPayload, webhookTestKeys.privateKey);

      const whOk = await callApi('/api/pay/webhook', {
        method: 'POST',
        env,
        origin: null,
        body: completedPayload,
        extraHeaders: { 'X-Waffo-Signature': validSig },
      });
      assert.equal(whOk.status, 200);
      assert.deepEqual(await whOk.json(), { message: 'success' });

      const walletAfter = db._db.prepare('SELECT balance FROM credit_wallets WHERE user_id = ?').get('google-user-alice');
      assert.equal(walletAfter.balance, 150);
      const paidOrder = db._db.prepare('SELECT status, waffo_order_id FROM payment_orders WHERE id = ?').get(co1.orderId);
      assert.equal(paidOrder.status, 'paid');
      assert.equal(paidOrder.waffo_order_id, 'ORD_waffo_001');
      const ledgerPurchase = db._db.prepare("SELECT delta, ref_id FROM credit_ledger WHERE user_id = ? AND reason = 'purchase'").all('google-user-alice');
      assert.equal(ledgerPurchase.length, 1);
      assert.equal(ledgerPurchase[0].delta, 150);
      assert.equal(ledgerPurchase[0].ref_id, 'PAY_test_order_001');
      const purchaseEvents = db._db.prepare("SELECT * FROM shipsite_events WHERE event = 'purchase'").all();
      assert.equal(purchaseEvents.length, 1);

      // 4d. Duplicate webhook replay (on both /api/pay/webhook and /api/webhooks/waffo) -> strictly idempotent
      for (const path of ['/api/pay/webhook', '/api/webhooks/waffo']) {
        const whDup = await callApi(path, {
          method: 'POST',
          env,
          origin: null,
          body: completedPayload,
          extraHeaders: { 'x-waffo-signature': validSig },
        });
        assert.equal(whDup.status, 200);
        assert.deepEqual(await whDup.json(), { message: 'success', duplicate: true });
      }
      assert.equal(
        db._db.prepare('SELECT balance FROM credit_wallets WHERE user_id = ?').get('google-user-alice').balance,
        150,
        'Duplicate webhook must never add credits twice',
      );
      console.log('  [PASS] Valid order.completed credits wallet atomically & duplicate replays on both routes are strictly idempotent');

      // 4e. Forged signature, tampered body, missing header, expired timestamp -> 400
      const forgedSig = signWaffoWebhook(completedPayload, webhookAttackerKeys.privateKey);
      assert.equal(
        (await callApi('/api/pay/webhook', {
          method: 'POST',
          env,
          origin: null,
          body: completedPayload,
          extraHeaders: { 'X-Waffo-Signature': forgedSig },
        })).status,
        400,
      );

      assert.equal(
        (await callApi('/api/pay/webhook', {
          method: 'POST',
          env,
          origin: null,
          body: `${completedPayload} `,
          extraHeaders: { 'X-Waffo-Signature': validSig },
        })).status,
        400,
      );

      assert.equal(
        (await callApi('/api/pay/webhook', {
          method: 'POST',
          env,
          origin: null,
          body: completedPayload,
        })).status,
        400,
      );

      const expiredSig = signWaffoWebhook(completedPayload, webhookTestKeys.privateKey, Date.now() - 60 * 60 * 1000);
      assert.equal(
        (await callApi('/api/pay/webhook', {
          method: 'POST',
          env,
          origin: null,
          body: completedPayload,
          extraHeaders: { 'X-Waffo-Signature': expiredSig },
        })).status,
        400,
      );

      // 4f. Cross-store rejection (valid signature, wrong storeId = Friends Advent Calendar) -> 400
      const wrongStorePayload = JSON.stringify({
        id: 'evt_wrong_store',
        timestamp: new Date().toISOString(),
        eventType: 'order.completed',
        eventId: 'PAY_wrong_store_001',
        storeId: FRIENDS_STORE_ID,
        mode: 'test',
        data: { orderId: 'ORD_friends_1', orderMerchantExternalId: co2.orderId, currency: 'USD', amount: '4.99', taxAmount: '0', productName: 'Other' },
      });
      const wrongStoreRes = await callApi('/api/pay/webhook', {
        method: 'POST',
        env,
        origin: null,
        body: wrongStorePayload,
        extraHeaders: { 'X-Waffo-Signature': signWaffoWebhook(wrongStorePayload, webhookTestKeys.privateKey) },
      });
      assert.equal(wrongStoreRes.status, 400);
      assert.deepEqual(await wrongStoreRes.json(), { error: 'store_mismatch' });

      // 4g. Cross-environment rejection (valid signature, mode='prod' while Worker is mode='test') -> 400
      const wrongModePayload = JSON.stringify({
        id: 'evt_wrong_mode',
        timestamp: new Date().toISOString(),
        eventType: 'order.completed',
        eventId: 'PAY_wrong_mode_001',
        storeId: DWN_STORE_ID,
        mode: 'prod',
        data: { orderId: 'ORD_prod_1', orderMerchantExternalId: co2.orderId, currency: 'USD', amount: '4.99', taxAmount: '0', productName: 'Starter' },
      });
      const wrongModeRes = await callApi('/api/pay/webhook', {
        method: 'POST',
        env,
        origin: null,
        body: wrongModePayload,
        extraHeaders: { 'X-Waffo-Signature': signWaffoWebhook(wrongModePayload, webhookTestKeys.privateKey) },
      });
      assert.equal(wrongModeRes.status, 400);
      assert.deepEqual(await wrongModeRes.json(), { error: 'mode_mismatch' });
      assert.equal(
        db._db.prepare('SELECT balance FROM credit_wallets WHERE user_id = ?').get('google-user-alice').balance,
        150,
      );
      console.log('  [PASS] Rejects forged signature, tampered body, expired timestamp, cross-store, and cross-mode webhooks with 400');

      // 4h. Refund clawback (user spends 120 credits leaving 30 -> full refund of 150 claws back 30, balance clamped at 0)
      db._db.prepare('UPDATE credit_wallets SET balance = 30 WHERE user_id = ?').run('google-user-alice');
      const refundPayload = JSON.stringify({
        id: 'evt_refund_001',
        timestamp: new Date().toISOString(),
        eventType: 'refund.succeeded',
        eventId: 'REF_test_001',
        storeId: DWN_STORE_ID,
        mode: 'test',
        data: {
          orderId: 'ORD_waffo_001',
          orderMerchantExternalId: co1.orderId,
          buyerEmail: 'alice@example.com',
          currency: 'USD',
          refundedAmount: '9.99',
          amount: '9.99',
          taxAmount: '0.00',
          productName: 'DeWatermarkNow Value — 150 AI Credits',
        },
      });
      const refundSig = signWaffoWebhook(refundPayload, webhookTestKeys.privateKey);
      const refRes1 = await callApi('/api/pay/webhook', {
        method: 'POST',
        env,
        origin: null,
        body: refundPayload,
        extraHeaders: { 'X-Waffo-Signature': refundSig },
      });
      assert.equal(refRes1.status, 200);
      assert.deepEqual(await refRes1.json(), { message: 'success' });
      assert.equal(
        db._db.prepare('SELECT balance FROM credit_wallets WHERE user_id = ?').get('google-user-alice').balance,
        0,
        'Balance must clamp at 0 and never go negative',
      );
      assert.equal(
        db._db.prepare('SELECT status FROM payment_orders WHERE id = ?').get(co1.orderId).status,
        'refunded',
      );
      const clawbackRow = db._db.prepare("SELECT delta, ref_id FROM credit_ledger WHERE user_id = ? AND reason = 'refund_clawback'").get('google-user-alice');
      assert.equal(clawbackRow.delta, -30);
      assert.equal(clawbackRow.ref_id, 'REF_test_001');

      // Replay refund -> idempotent
      const refRes2 = await callApi('/api/pay/webhook', {
        method: 'POST',
        env,
        origin: null,
        body: refundPayload,
        extraHeaders: { 'X-Waffo-Signature': refundSig },
      });
      assert.equal(refRes2.status, 200);
      assert.deepEqual(await refRes2.json(), { message: 'success', duplicate: true });
      assert.deepEqual(db._db.prepare('SELECT event FROM shipsite_events ORDER BY event').all().map(r => r.event), ['purchase', 'refund']);
      assert.equal(db._db.prepare('SELECT COUNT(*) n FROM analytics_event_retention').get().n, 0);
      console.log('  [PASS] Refund webhook claws back unused credits idempotently with floor at 0');

      // 4i. Insufficient credits (balance=0) -> 402 -> purchase Starter (50 credits) -> AI Pro HD (3 credits) succeeds with 202
      db._db.prepare('UPDATE credit_wallets SET signup_granted = 1, balance = 0 WHERE user_id = ?').run('google-user-alice');
      const res402 = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
      });
      assert.equal(res402.status, 402);
      assert.deepEqual(await res402.json(), { error: 'insufficient_credits', balance: 0, required: 3 });

      const starterComplete = JSON.stringify({
        id: 'evt_starter_002',
        timestamp: new Date().toISOString(),
        eventType: 'order.completed',
        eventId: 'PAY_starter_002',
        storeId: DWN_STORE_ID,
        mode: 'test',
        data: {
          orderId: 'ORD_starter_002',
          orderMerchantExternalId: co2.orderId,
          buyerEmail: 'alice@example.com',
          currency: 'USD',
          chargedAmount: '4.99',
          amount: '4.99',
          taxAmount: '0.00',
          productName: 'DeWatermarkNow Starter — 50 AI Credits',
        },
      });
      const whStarter = await callApi('/api/webhooks/waffo', {
        method: 'POST',
        env,
        origin: null,
        body: starterComplete,
        extraHeaders: { 'X-Waffo-Signature': signWaffoWebhook(starterComplete, webhookTestKeys.privateKey) },
      });
      assert.equal(whStarter.status, 200);

      // Now AI Pro HD call succeeds (balance 50 -> 47)
      const safetyCalls = [];
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u === 'https://api.seeapi.com/v1/inferences') {
          assert.equal(init.method, 'POST');
          const headers = new Headers(init.headers);
          assert.equal(headers.get('Authorization'), `Bearer ${FAKE_SEEAPI_KEY}`);
          assert.ok(headers.get('Idempotency-Key'));
          const sent = JSON.parse(init.body);
          assert.equal(sent.model, 'nsfw-filter-2');
          assert.equal(sent.endpoint, 'image-moderation');
          assert.equal(sent.provider, 'seeapi');
          assert.equal(sent.input.image_url, SAMPLE_DATA_URL);
          assert.equal(sent.input.strict_special_care, true);
          safetyCalls.push('submit');
          return Response.json({
            id: 'task_payment_test', object: 'inference', model: 'nsfw-filter-2',
            endpoint: 'image-moderation', provider: 'seeapi', status: 'processing',
            consumed_credits: 0, result: null, error: null,
          }, { status: 202, headers: {'Retry-After': '2'} });
        }
        if (u === 'https://api.seeapi.com/v1/inferences/task_payment_test') {
          assert.equal(init.method ?? 'GET', 'GET');
          safetyCalls.push('allow');
          return Response.json({
            id: 'task_payment_test', object: 'inference', model: 'nsfw-filter-2',
            endpoint: 'image-moderation', provider: 'seeapi', status: 'succeeded', error: null,
            consumed_credits: 0.2,
            result: {type:'json',data:{flagged:false,categories:{nsfw:[],special_care:[]}}},
          });
        }
        if (u.includes('queue.fal.run')) {
          assert.deepEqual(safetyCalls, ['submit','allow']);
          assert.ok(mockWaffo.calls.some(x => x.path === '/v1/actions/verification/scan-prompt'));

          return Response.json({
            request_id: 'fal-after-pay-1',
            status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-after-pay-1/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-after-pay-1',
          });
        }
        return mockWaffo.handler(url, init);
      };
      const aiAfterPay = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
      });
      assert.equal(aiAfterPay.status, 202);
      const aiAfterJson = await aiAfterPay.json();
      assert.equal(aiAfterJson.balance, 47);
      console.log('  [PASS] Insufficient credits 402 -> Waffo webhook top-up -> AI Pro HD succeeds (50 -> 47 credits)');
    }

    // 5. Prod mode auto-publishes one-time products and registers non-test webhook
    {
      const db = createMockD1();
      const mockProd = createMockWaffoFetch({ mode: 'prod', storeId: DWN_PROD_STORE_ID });
      globalThis.fetch = mockProd.handler;
      installEventTables(db._db);

      const envProd = {
        SESSION_SECRET: SECRET,
        WAFFO_MERCHANT_ID: FAKE_MERCHANT_ID,
        WAFFO_PRIVATE_KEY: merchantKeys.privateKey,
        WAFFO_MODE: 'prod',
        DB: db,
      };

      const res = await callApi('/api/pay/checkout', {
        method: 'POST',
        env: envProd,
        cookie: userACookie,
        extraHeaders: { 'X-Analytics-Consent': 'allow-v1' },
        body: { packId: 'pro' },
      });
      assert.equal(res.status, 200);
      assertNoCheckoutAnalytics(db._db);
      console.log('  [PASS] Checkout never writes checkout_started or a retention marker, even with analytics consent');
      assert.equal(mockProd.publishedProductIds.length, 3, 'Prod mode must publish all 3 credit pack products');
      assert.equal(mockProd.addedWebhooks.length, 1);
      assert.equal(mockProd.addedWebhooks[0].testMode, false);
      console.log('  [PASS] Prod mode auto-publishes all 3 products and registers production webhook');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('All Waffo Pancake payment tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
