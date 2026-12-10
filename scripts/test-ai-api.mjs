import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  api,
  CREDIT_PACKS,
  grantPurchasedCredits,
  isAllowedFalImageUrl,
  isAllowedFalQueueUrl,
  validateImageDataUrl,
} from '../backend/api.mjs';

const encoder = new TextEncoder();

function toBase64Url(bytes) {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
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

async function makeStripeSignature(rawBody, secret) {
  const ts = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(`${ts}.${rawBody}`));
  return `t=${ts},v1=${toHex(sig)}`;
}

function createMockD1() {
  const db = new DatabaseSync(':memory:');
  return {
    _db: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      let bound = [];
      const runner = {
        bind(...args) {
          bound = args;
          return runner;
        },
        async first() {
          const row = stmt.get(...bound);
          return row ?? null;
        },
        async run() {
          const info = stmt.run(...bound);
          return { success: true, meta: info };
        },
        async all() {
          return { results: stmt.all(...bound) };
        },
      };
      return runner;
    },
  };
}

const ORIGIN = 'https://dewatermarknow.com';
const SECRET = 'test-session-secret-not-real';
const FAKE_FAL_KEY = 'fal_test_key_placeholder';
const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const HD_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x08, 0x00,
]);
const SAMPLE_DATA_URL = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString('base64')}`;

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

async function runTests() {
  console.log('Running Credits & Multi-Tier AI backend API test suite...');

  const userACookie = await makeSessionCookie(
    {
      sub: 'google-user-a',
      email: 'alice@example.com',
      name: 'Alice',
      plan: 'free',
      subscription: false,
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    SECRET,
  );
  const userBCookie = await makeSessionCookie(
    {
      sub: 'google-user-b',
      email: 'bob@example.com',
      name: 'Bob',
      plan: 'free',
      subscription: false,
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    SECRET,
  );
  const userCCookie = await makeSessionCookie(
    {
      sub: 'google-user-c',
      email: 'carol@example.com',
      name: 'Carol',
      plan: 'free',
      subscription: false,
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    SECRET,
  );

  // 1. SSRF URL & Data URL validation unit checks
  {
    assert.equal(isAllowedFalQueueUrl('https://queue.fal.run/fal-ai/flux-2/turbo/edit/requests/abc/status'), true);
    assert.equal(isAllowedFalQueueUrl('http://queue.fal.run/fal-ai/flux-pro/requests/abc/status'), false);
    assert.equal(isAllowedFalQueueUrl('https://queue.fal.run.evil.com/abc'), false);
    assert.equal(isAllowedFalQueueUrl('https://169.254.169.254/latest/meta-data'), false);
    assert.equal(isAllowedFalQueueUrl('https://user:pass@queue.fal.run/abc'), false);
    assert.equal(isAllowedFalQueueUrl('https://queue.fal.run:8443/abc'), false);

    assert.equal(isAllowedFalImageUrl('https://v3.fal.media/files/monkey/out.png'), true);
    assert.equal(isAllowedFalImageUrl('https://fal.media/files/out.png'), true);
    assert.equal(isAllowedFalImageUrl('https://cdn.fal.ai/files/out.png'), true);
    assert.equal(isAllowedFalImageUrl('http://v3.fal.media/files/out.png'), false);
    assert.equal(isAllowedFalImageUrl('https://fal.media.evil.com/out.png'), false);
    assert.equal(isAllowedFalImageUrl('https://evil.com/out.png'), false);

    assert.equal(validateImageDataUrl(SAMPLE_DATA_URL).ok, true);
    assert.equal(validateImageDataUrl('https://evil.com/img.png').ok, false);
    assert.equal(validateImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=').ok, false);
    const oversized = `data:image/jpeg;base64,${'A'.repeat(8_400_000)}`;
    const sizeRes = validateImageDataUrl(oversized);
    assert.equal(sizeRes.ok, false);
    assert.equal(sizeRes.status, 413);
    console.log('  [PASS] SSRF allowlist and image Data URI validation');
  }

  // 2. Unconfigured FAL_KEY returns configured:false with tiers & packs, and 503 on submit/upscale
  {
    const env = { SESSION_SECRET: SECRET, DB: createMockD1() };
    const statusRes = await callApi('/api/ai/status', { env });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.deepEqual(statusJson, {
      configured: false,
      signedIn: false,
      balance: 0,
      signupCredits: 3,
      tiers: {
        standard: { credits: 1, model: 'fal-ai/flux-2/turbo/edit' },
        pro_hd: { credits: 3, model: 'fal-ai/flux-pro/kontext', includesHd: true },
        upscale: { credits: 1, model: 'fal-ai/recraft/upscale/crisp' },
      },
      packs: CREDIT_PACKS,
      globalLimited: false,
    });

    const submitRes = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'standard' },
    });
    assert.equal(submitRes.status, 503);
    assert.deepEqual(await submitRes.json(), { error: 'ai_not_configured' });

    const upRes = await callApi('/api/ai/upscale', {
      method: 'POST',
      env,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(upRes.status, 503);
    assert.deepEqual(await upRes.json(), { error: 'ai_not_configured' });
    console.log('  [PASS] Missing FAL_KEY returns configured:false with tiers/packs and 503 on submits');
  }

  // 3. Unauthenticated 401 and cross-origin 403 checks
  {
    const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
    for (const ep of ['/api/ai/remove-watermark', '/api/ai/upscale']) {
      const res401 = await callApi(ep, {
        method: 'POST',
        env,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      });
      assert.equal(res401.status, 401);
      assert.deepEqual(await res401.json(), { error: 'sign_in_required' });

      const res403 = await callApi(ep, {
        method: 'POST',
        env,
        cookie: userACookie,
        origin: 'https://evil.example',
        body: { imageDataUrl: SAMPLE_DATA_URL },
      });
      assert.equal(res403.status, 403);
      assert.deepEqual(await res403.json(), { error: 'invalid_origin' });
    }
    console.log('  [PASS] Unauthenticated 401 and cross-origin 403 checks');
  }

  // 4. New user idempotent signup bonus (3 credits granted once, ledger recorded)
  {
    const db = createMockD1();
    const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: db };
    const s1 = await (await callApi('/api/ai/status', { env, cookie: userACookie })).json();
    assert.equal(s1.configured, true);
    assert.equal(s1.signedIn, true);
    assert.equal(s1.balance, 3);
    assert.equal(s1.signupCredits, 3);
    assert.equal(JSON.stringify(s1).includes(FAKE_FAL_KEY), false);

    // Second call must NOT grant another 3 credits
    const s2 = await (await callApi('/api/ai/status', { env, cookie: userACookie })).json();
    assert.equal(s2.balance, 3);

    const ledgerRows = db._db.prepare('SELECT reason, delta FROM credit_ledger WHERE user_id = ?').all('google-user-a');
    assert.equal(ledgerRows.length, 1);
    assert.equal(ledgerRows[0].reason, 'signup_bonus');
    assert.equal(ledgerRows[0].delta, 3);
    console.log('  [PASS] New user idempotent 3-credit signup bonus & credit_ledger entry');
  }

  const originalFetch = globalThis.fetch;
  try {
    // 5. Standard tier (1 credit): verifies image_urls array payload, poll lifecycle, image proxy, IDOR
    {
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
      let pollStep = 0;

      globalThis.fetch = async (url, init = {}) => {
        const urlStr = String(url);
        const authHeader = new Headers(init.headers).get('Authorization');

        if (urlStr === 'https://queue.fal.run/fal-ai/flux-2/turbo/edit') {
          assert.equal(init.method, 'POST');
          assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
          const sent = JSON.parse(init.body);
          assert.deepEqual(sent.image_urls, [SAMPLE_DATA_URL], 'Standard model must send image_urls array');
          assert.equal(sent.image_url, undefined);
          assert.equal(sent.output_format, 'png');
          assert.ok(sent.prompt.includes('Remove all visible watermarks'));
          return Response.json({
            request_id: 'fal-std-001',
            status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/fal-std-001/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/fal-std-001',
          });
        }
        if (urlStr === 'https://queue.fal.run/fal-ai/flux-2/requests/fal-std-001/status') {
          pollStep += 1;
          if (pollStep === 1) return Response.json({ status: 'IN_QUEUE', queue_position: 1 });
          if (pollStep === 2) return Response.json({ status: 'IN_PROGRESS' });
          return Response.json({ status: 'COMPLETED' });
        }
        if (urlStr === 'https://queue.fal.run/fal-ai/flux-2/requests/fal-std-001') {
          return Response.json({ images: [{ url: 'https://v3.fal.media/files/std-001.png' }] });
        }
        if (urlStr === 'https://v3.fal.media/files/std-001.png') {
          assert.equal(authHeader, null, 'Must never send FAL_KEY to CDN');
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`Unexpected fetch URL: ${urlStr}`);
      };

      const submitRes = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'standard' },
      });
      assert.equal(submitRes.status, 202);
      const sub = await submitRes.json();
      assert.equal(sub.tier, 'standard');
      assert.equal(sub.stage, 'removing');
      assert.equal(sub.creditsCost, 1);
      assert.equal(sub.balance, 2);

      const p1 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p1.status, 'IN_QUEUE');
      assert.equal(p1.queuePosition, 1);

      const p2 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p2.status, 'IN_PROGRESS');

      const p3 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p3.status, 'COMPLETED');
      assert.equal(p3.stage, 'completed');
      assert.equal(p3.imageUrl, `/api/ai/jobs/${sub.jobId}/image`);
      assert.equal(p3.balance, 2);

      const imgRes = await callApi(p3.imageUrl, { env, cookie: userACookie });
      assert.equal(imgRes.status, 200);
      assert.deepEqual(new Uint8Array(await imgRes.arrayBuffer()), TINY_PNG_BYTES);

      // Cross-user IDOR & 404
      assert.equal((await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userBCookie })).status, 403);
      assert.equal((await callApi(`/api/ai/jobs/${sub.jobId}/image`, { env, cookie: userBCookie })).status, 403);
      assert.equal((await callApi('/api/ai/jobs/nonexistent', { env, cookie: userACookie })).status, 404);

      // Insufficient credits 402: User A has 2 credits, Pro HD needs 3
      let calledWhenInsufficient = false;
      globalThis.fetch = async () => {
        calledWhenInsufficient = true;
        throw new Error('Should not hit fal.ai on 402');
      };
      const res402 = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'pro_hd' },
      });
      assert.equal(res402.status, 402);
      assert.deepEqual(await res402.json(), { error: 'insufficient_credits', balance: 2, required: 3 });
      assert.equal(calledWhenInsufficient, false);
      console.log('  [PASS] Standard tier (image_urls array, 1 credit), proxy, IDOR, and 402 insufficient credits');
    }

    // 6. Pro HD tier (3 credits): two-step pipeline (kontext -> recraft upscale crisp)
    {
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
      let step1Poll = 0;
      let step2Poll = 0;

      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        const authHeader = new Headers(init.headers).get('Authorization');

        if (u === 'https://queue.fal.run/fal-ai/flux-pro/kontext') {
          assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
          const sent = JSON.parse(init.body);
          assert.equal(sent.image_url, SAMPLE_DATA_URL);
          assert.equal(sent.output_format, 'png');
          assert.equal(sent.safety_tolerance, '2');
          return Response.json({
            request_id: 'fal-pro-1',
            status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-pro-1/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-pro-1',
          });
        }
        if (u === 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-pro-1/status') {
          step1Poll += 1;
          return Response.json({ status: step1Poll === 1 ? 'IN_PROGRESS' : 'COMPLETED' });
        }
        if (u === 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-pro-1') {
          return Response.json({ images: [{ url: 'https://v3.fal.media/files/pro-step1.png' }] });
        }
        if (u === 'https://queue.fal.run/fal-ai/recraft/upscale/crisp') {
          assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
          const sent = JSON.parse(init.body);
          assert.equal(sent.image_url, 'https://v3.fal.media/files/pro-step1.png');
          return Response.json({
            request_id: 'fal-up-2',
            status_url: 'https://queue.fal.run/fal-ai/recraft/requests/fal-up-2/status',
            response_url: 'https://queue.fal.run/fal-ai/recraft/requests/fal-up-2',
          });
        }
        if (u === 'https://queue.fal.run/fal-ai/recraft/requests/fal-up-2/status') {
          step2Poll += 1;
          return Response.json({ status: step2Poll === 1 ? 'IN_PROGRESS' : 'COMPLETED' });
        }
        if (u === 'https://queue.fal.run/fal-ai/recraft/requests/fal-up-2') {
          // Recraft crisp returns singular { image: { url } }
          return Response.json({ image: { url: 'https://v3.fal.media/files/pro-step2-hd.png' } });
        }
        if (u === 'https://v3.fal.media/files/pro-step2-hd.png') {
          assert.equal(authHeader, null);
          return new Response(HD_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`Unexpected fetch URL in Pro HD test: ${u}`);
      };

      const submitRes = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'pro_hd' },
      });
      assert.equal(submitRes.status, 202);
      const sub = await submitRes.json();
      assert.equal(sub.tier, 'pro_hd');
      assert.equal(sub.stage, 'removing');
      assert.equal(sub.creditsCost, 3);
      assert.equal(sub.balance, 0);

      // Step 1 in progress
      const p1 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p1.status, 'IN_PROGRESS');
      assert.equal(p1.stage, 'removing');

      // Step 1 completes -> auto submits step 2 -> returns ENHANCING_HD / upscaling
      const p2 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p2.status, 'ENHANCING_HD');
      assert.equal(p2.stage, 'upscaling');
      assert.equal(p2.balance, 0);

      // Step 2 in progress
      const p3 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p3.status, 'ENHANCING_HD');
      assert.equal(p3.stage, 'upscaling');

      // Step 2 completes -> returns COMPLETED with HD image
      const p4 = await (await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p4.status, 'COMPLETED');
      assert.equal(p4.stage, 'completed');
      assert.equal(p4.hdFallback, undefined);
      assert.equal(p4.balance, 0);

      const hdImgRes = await callApi(p4.imageUrl, { env, cookie: userACookie });
      assert.equal(hdImgRes.status, 200);
      assert.deepEqual(new Uint8Array(await hdImgRes.arrayBuffer()), HD_PNG_BYTES);
      console.log('  [PASS] Pro HD (3 credits) two-step chaining removing -> upscaling -> completed');
    }

    // 7. Pro HD Step 2 failure graceful degradation + idempotent 1-credit refund (both submit failure & async FAILED)
    {
      const db = createMockD1();
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: db };

      // 7a: Step 2 submit fails -> delivers Step 1 image and refunds 1 credit
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/kontext')) {
          return Response.json({
            request_id: 'fb-1',
            status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fb-1/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fb-1',
          });
        }
        if (u.endsWith('/fb-1/status')) return Response.json({ status: 'COMPLETED' });
        if (u.endsWith('/fb-1')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/fb1-step1.png' }] });
        if (u.endsWith('/upscale/crisp')) return new Response('upscale unavailable', { status: 503 });
        if (u === 'https://v3.fal.media/files/fb1-step1.png') {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`Unexpected URL: ${u}`);
      };

      const subA = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'pro_hd' },
      })).json();
      assert.equal(subA.balance, 0);

      const pollFb1 = await (await callApi(`/api/ai/jobs/${subA.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(pollFb1.status, 'COMPLETED');
      assert.equal(pollFb1.hdFallback, true);
      assert.equal(pollFb1.balance, 1, 'Must refund 1 credit on HD fallback');

      // Polling again must NOT double-refund
      const pollFbAgain = await (await callApi(`/api/ai/jobs/${subA.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(pollFbAgain.hdFallback, true);
      assert.equal(pollFbAgain.balance, 1);

      const fbImg = await callApi(pollFb1.imageUrl, { env, cookie: userACookie });
      assert.equal(fbImg.status, 200);
      assert.deepEqual(new Uint8Array(await fbImg.arrayBuffer()), TINY_PNG_BYTES);

      // 7b: Step 2 submits OK, then async upscale returns FAILED -> degrades to Step 1 and refunds 1 credit
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/kontext')) {
          return Response.json({
            request_id: 'fb-2',
            status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fb-2/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fb-2',
          });
        }
        if (u.endsWith('/fb-2/status')) return Response.json({ status: 'COMPLETED' });
        if (u.endsWith('/fb-2')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/fb2-step1.png' }] });
        if (u.endsWith('/upscale/crisp')) {
          return Response.json({
            request_id: 'fb-up-2',
            status_url: 'https://queue.fal.run/fal-ai/recraft/requests/fb-up-2/status',
            response_url: 'https://queue.fal.run/fal-ai/recraft/requests/fb-up-2',
          });
        }
        if (u.endsWith('/fb-up-2/status')) return Response.json({ status: 'FAILED' });
        if (u === 'https://v3.fal.media/files/fb2-step1.png') {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`Unexpected URL: ${u}`);
      };

      const subB = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userBCookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'pro_hd' },
      })).json();
      assert.equal(subB.balance, 0);

      const step2Start = await (await callApi(`/api/ai/jobs/${subB.jobId}`, { env, cookie: userBCookie })).json();
      assert.equal(step2Start.status, 'ENHANCING_HD');
      assert.equal(step2Start.stage, 'upscaling');

      const step2Fail = await (await callApi(`/api/ai/jobs/${subB.jobId}`, { env, cookie: userBCookie })).json();
      assert.equal(step2Fail.status, 'COMPLETED');
      assert.equal(step2Fail.hdFallback, true);
      assert.equal(step2Fail.balance, 1);

      const refundRows = db._db
        .prepare("SELECT delta FROM credit_ledger WHERE user_id = ? AND reason = 'refund'")
        .all('google-user-b');
      assert.equal(refundRows.length, 1);
      assert.equal(refundRows[0].delta, 1);
      console.log('  [PASS] Pro HD step-2 failure graceful degradation + idempotent 1-credit refund');
    }

    // 8. Standalone HD Upscale (/api/ai/upscale, 1 credit): supports both image.url and images[0].url
    {
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
      let mode = 'singular';
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u === 'https://queue.fal.run/fal-ai/recraft/upscale/crisp') {
          const sent = JSON.parse(init.body);
          assert.equal(sent.image_url, SAMPLE_DATA_URL);
          return Response.json({
            request_id: `up-${mode}`,
            status_url: `https://queue.fal.run/fal-ai/recraft/requests/up-${mode}/status`,
            response_url: `https://queue.fal.run/fal-ai/recraft/requests/up-${mode}`,
          });
        }
        if (u.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
        if (u.endsWith('/up-singular')) return Response.json({ image: { url: 'https://v3.fal.media/files/up-1.png' } });
        if (u.endsWith('/up-array')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/up-2.png' }] });
        if (u.startsWith('https://v3.fal.media/files/up-')) {
          return new Response(HD_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`Unexpected URL: ${u}`);
      };

      const r1 = await callApi('/api/ai/upscale', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      });
      assert.equal(r1.status, 202);
      const j1 = await r1.json();
      assert.equal(j1.tier, 'upscale');
      assert.equal(j1.stage, 'upscaling');
      assert.equal(j1.creditsCost, 1);
      assert.equal(j1.balance, 2);

      const p1 = await (await callApi(`/api/ai/jobs/${j1.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p1.status, 'COMPLETED');
      assert.equal(p1.balance, 2);

      mode = 'array';
      const r2 = await callApi('/api/ai/upscale', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      });
      assert.equal(r2.status, 202);
      const j2 = await r2.json();
      assert.equal(j2.balance, 1);
      const p2 = await (await callApi(`/api/ai/jobs/${j2.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p2.status, 'COMPLETED');
      assert.equal(p2.balance, 1);
      console.log('  [PASS] Standalone HD Upscale (1 credit) with both image.url & images[0].url');
    }

    // 9. Full refund on submit failure & async FAILED (idempotent single refund)
    {
      const db = createMockD1();
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: db };
      globalThis.fetch = async () => new Response('upstream error', { status: 500 });

      const failedSubmit = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'pro_hd' },
      });
      assert.equal(failedSubmit.status, 502);
      const afterFailSubmit = await (await callApi('/api/ai/status', { env, cookie: userACookie })).json();
      assert.equal(afterFailSubmit.balance, 3, 'All 3 credits must be refunded on submit failure');

      // Async FAILED refunds all 3 credits once
      globalThis.fetch = async (url) => {
        if (String(url).endsWith('/kontext')) {
          return Response.json({
            request_id: 'fail-pro-1',
            status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fail-pro-1/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fail-pro-1',
          });
        }
        return Response.json({ status: 'FAILED', error: 'inference error' });
      };
      const subFail = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'pro_hd' },
      })).json();
      assert.equal(subFail.balance, 0);

      const poll1 = await (await callApi(`/api/ai/jobs/${subFail.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(poll1.status, 'FAILED');
      assert.equal(poll1.refunded, true);
      assert.equal(poll1.balance, 3);

      // Re-poll must NOT double-refund
      const poll2 = await (await callApi(`/api/ai/jobs/${subFail.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(poll2.status, 'FAILED');
      assert.equal(poll2.balance, 3);
      console.log('  [PASS] Full credit auto-refund on submit failure & async FAILED (idempotent)');
    }

    // 10. Global daily circuit breaker (429) without deducting user credits
    {
      const env = {
        SESSION_SECRET: SECRET,
        FAL_KEY: FAKE_FAL_KEY,
        AI_GLOBAL_DAILY_LIMIT: '2',
        DB: createMockD1(),
      };
      globalThis.fetch = async () => Response.json({
        request_id: 'global-ok',
        status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/global-ok/status',
        response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/global-ok',
      });
      assert.equal(
        (await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } })).status,
        202,
      );
      assert.equal(
        (await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } })).status,
        202,
      );

      const blocked = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userBCookie,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      });
      assert.equal(blocked.status, 429);
      const blockedJson = await blocked.json();
      assert.equal(blockedJson.error, 'daily_limit_reached');
      assert.equal(blockedJson.globalLimited, true);
      assert.equal(blockedJson.balance, 3, 'User B credits must not be deducted when global circuit breaker trips');
      console.log('  [PASS] Global daily circuit breaker 429 preserves user credit balance');
    }

    // 11. End-to-end SSRF rejection (queue URL, result URL, redirect)
    {
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
      globalThis.fetch = async () => Response.json({
        request_id: 'evil-1',
        status_url: 'https://169.254.169.254/latest/meta-data',
        response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/evil-1',
      });
      const ssrfSub = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      });
      assert.equal(ssrfSub.status, 502);
      assert.equal((await (await callApi('/api/ai/status', { env, cookie: userACookie })).json()).balance, 3);

      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/edit')) {
          return Response.json({
            request_id: 'evil-img',
            status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/evil-img/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/evil-img',
          });
        }
        if (u.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
        if (u.endsWith('/evil-img')) return Response.json({ images: [{ url: 'https://evil.attacker.com/exfil.png' }] });
        throw new Error(`SSRF URL should never be fetched: ${u}`);
      };
      const subEvil = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      })).json();
      const pollEvil = await callApi(`/api/ai/jobs/${subEvil.jobId}`, { env, cookie: userACookie });
      assert.equal(pollEvil.status, 502);
      assert.equal((await pollEvil.json()).error, 'invalid_result_url');
      assert.equal((await (await callApi('/api/ai/status', { env, cookie: userACookie })).json()).balance, 3);

      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/edit')) {
          return Response.json({
            request_id: 'redir-1',
            status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/redir-1/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/redir-1',
          });
        }
        if (u.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
        if (u.endsWith('/redir-1')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/redir.png' }] });
        if (u === 'https://v3.fal.media/files/redir.png') {
          return new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/secret' } });
        }
        throw new Error(`Disallowed redirect target must never be fetched: ${u}`);
      };
      const subRedir = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL },
      })).json();
      await callApi(`/api/ai/jobs/${subRedir.jobId}`, { env, cookie: userACookie });
      const redirImgRes = await callApi(`/api/ai/jobs/${subRedir.jobId}/image`, { env, cookie: userACookie });
      assert.equal(redirImgRes.status, 502);
      assert.equal((await redirImgRes.json()).error, 'invalid_result_url');
      console.log('  [PASS] End-to-end SSRF rejection (queue URL, result URL, and redirect)');
    }

    // 12. Legacy 0002_ai_jobs schema auto-migration fallback in runtime ensureAiTables
    {
      const legacyDb = createMockD1();
      legacyDb._db.exec(`
        CREATE TABLE ai_jobs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          model TEXT NOT NULL,
          fal_request_id TEXT,
          status_url TEXT NOT NULL,
          response_url TEXT NOT NULL,
          result_image_url TEXT,
          status TEXT NOT NULL,
          error TEXT,
          refunded INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: legacyDb };
      globalThis.fetch = async () => Response.json({
        request_id: 'mig-1',
        status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/mig-1/status',
        response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/mig-1',
      });
      const res = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userCCookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, tier: 'standard' },
      });
      assert.equal(res.status, 202);
      console.log('  [PASS] Idempotent runtime migration upgrades legacy 0002 ai_jobs table');
    }

    // 13. Payment credit pack catalog, graceful 503 when disconnected, and idempotent webhook credit grant
    {
      const db = createMockD1();
      const envNoPay = { SESSION_SECRET: SECRET, DB: db };
      const payStatus = await (await callApi('/api/pay/status', { env: envNoPay })).json();
      assert.equal(payStatus.keysBound, false);
      assert.deepEqual(payStatus.packs, CREDIT_PACKS);

      const checkout503 = await callApi('/api/pay/checkout?pack=value', { env: envNoPay });
      assert.equal(checkout503.status, 503);
      const checkoutJson = await checkout503.json();
      assert.equal(checkoutJson.error, 'payments_not_connected');

      // Connected webhook test with valid Stripe signature
      const webhookSecret = 'whsec_test_placeholder_secret';
      const envPay = { SESSION_SECRET: SECRET, STRIPE_WEBHOOK_SECRET: webhookSecret, DB: db };
      const eventBody = JSON.stringify({
        id: 'evt_test_001',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_test_value_001',
            payment_status: 'paid',
            metadata: { user_id: 'google-user-a', pack_id: 'value' },
          },
        },
      });
      const sig = await makeStripeSignature(eventBody, webhookSecret);

      const wh1 = await callApi('/api/pay/webhook', {
        method: 'POST',
        env: envPay,
        origin: null,
        body: eventBody,
        extraHeaders: { 'Stripe-Signature': sig },
      });
      assert.equal(wh1.status, 200);
      const wh1Json = await wh1.json();
      assert.equal(wh1Json.applied, true);
      assert.equal(wh1Json.credits, 150);
      assert.equal(wh1Json.balance, 150);

      // Replay same webhook -> idempotent, balance stays 150
      const wh2 = await callApi('/api/pay/webhook', {
        method: 'POST',
        env: envPay,
        origin: null,
        body: eventBody,
        extraHeaders: { 'Stripe-Signature': sig },
      });
      assert.equal(wh2.status, 200);
      const wh2Json = await wh2.json();
      assert.equal(wh2Json.applied, false);
      assert.equal(wh2Json.balance, 150);

      // Direct helper also adds starter pack idempotently
      const g1 = await grantPurchasedCredits(envPay, {
        userId: 'google-user-a',
        packId: 'starter',
        paymentRefId: 'cs_test_starter_002',
      });
      assert.equal(g1.applied, true);
      assert.equal(g1.balance, 200);
      console.log('  [PASS] Payment credit packs (503 when disconnected + idempotent Stripe webhook crediting)');
    }

    // 14. First-party funnel events endpoint persists into shipsite_events
    {
      const db = createMockD1();
      const envEvents = { SESSION_SECRET: SECRET, DB: db };

      const badMethod = await callApi('/api/_site/events', { method: 'GET', env: envEvents });
      assert.equal(badMethod.status, 405);

      const badEvent = await callApi('/api/_site/events', {
        method: 'POST',
        env: envEvents,
        body: { event: 'INVALID EVENT!', path: '/' },
      });
      assert.equal(badEvent.status, 400);

      for (const payload of [
        { event: 'page_view', path: '/', props: { entrance: true, path: '/' } },
        { event: 'task_start', path: '/', props: { mode: 'local' } },
        { event: 'task_complete', path: '/', props: { mode: 'local', durationMs: 42 } },
        { event: 'export', path: '/', props: { format: 'png', width: 1200, height: 646 } },
        { event: 'upgrade_click', path: '/pricing/', props: { source: 'pricing_page', pack: 'value' } },
      ]) {
        const res = await callApi('/api/_site/events', {
          method: 'POST',
          env: envEvents,
          body: payload,
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.ok, true);
      }

      const rows = (await db.prepare('SELECT event, path, props FROM shipsite_events ORDER BY rowid ASC').all()).results;
      assert.equal(rows.length, 5);
      assert.equal(rows[0].event, 'page_view');
      assert.equal(JSON.parse(rows[0].props).entrance, true);
      assert.equal(rows[4].event, 'upgrade_click');
      assert.equal(rows[4].path, '/pricing/');
      console.log('  [PASS] First-party funnel events persist to shipsite_events and return 200');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('All Credits & Multi-Tier AI backend API tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
