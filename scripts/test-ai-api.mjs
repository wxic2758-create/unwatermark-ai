import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  api,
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
const SAMPLE_DATA_URL = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString('base64')}`;

async function callApi(path, { method = 'GET', env, cookie, body, origin = ORIGIN, contentType = 'application/json' } = {}) {
  const url = new URL(path, ORIGIN);
  const headers = new Headers();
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
  console.log('Running AI backend API test suite...');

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
  const paidUserCookie = await makeSessionCookie(
    {
      sub: 'google-user-pro',
      email: 'pro@example.com',
      name: 'Pro',
      plan: 'pro',
      subscription: true,
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    SECRET,
  );

  // 1. SSRF URL & Data URL validation unit checks
  {
    assert.equal(isAllowedFalQueueUrl('https://queue.fal.run/fal-ai/flux-pro/requests/abc/status'), true);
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

  // 2. Unconfigured FAL_KEY returns configured:false on status and 503 on submit
  {
    const env = { SESSION_SECRET: SECRET, DB: createMockD1() };
    const statusRes = await callApi('/api/ai/status', { env });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.deepEqual(statusJson, {
      configured: false,
      signedIn: false,
      remaining: 0,
      limit: 3,
      globalLimited: false,
      model: 'fal-ai/flux-pro/kontext',
    });

    const submitRes = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(submitRes.status, 503);
    assert.deepEqual(await submitRes.json(), { error: 'ai_not_configured' });
    console.log('  [PASS] Missing FAL_KEY gracefully returns configured:false and 503');
  }

  // 3. Unauthenticated submit returns 401; bad Origin returns 403
  {
    const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
    const res401 = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(res401.status, 401);
    assert.deepEqual(await res401.json(), { error: 'sign_in_required' });

    const res403 = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env,
      cookie: userACookie,
      origin: 'https://evil.example',
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(res403.status, 403);
    assert.deepEqual(await res403.json(), { error: 'invalid_origin' });
    console.log('  [PASS] Unauthenticated 401 and cross-origin 403 checks');
  }

  // 4. Full happy path: submit -> IN_QUEUE -> IN_PROGRESS -> COMPLETED -> proxy image + IDOR check
  const originalFetch = globalThis.fetch;
  try {
    const env = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
    let pollStep = 0;
    const seenRequests = [];

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const authHeader = new Headers(init.headers).get('Authorization');
      seenRequests.push({ url: urlStr, method: init.method || 'GET', authHeader });

      if (urlStr === 'https://queue.fal.run/fal-ai/flux-pro/kontext') {
        assert.equal(init.method, 'POST');
        assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
        const sent = JSON.parse(init.body);
        assert.equal(sent.image_url, SAMPLE_DATA_URL);
        assert.equal(sent.output_format, 'png');
        assert.equal(sent.safety_tolerance, '2');
        assert.ok(sent.prompt.includes('Remove all visible watermarks'));
        return Response.json({
          request_id: 'fal-req-001',
          status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-req-001/status',
          response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-req-001',
        });
      }

      if (urlStr === 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-req-001/status') {
        assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
        pollStep += 1;
        if (pollStep === 1) return Response.json({ status: 'IN_QUEUE', queue_position: 2 });
        if (pollStep === 2) return Response.json({ status: 'IN_PROGRESS' });
        return Response.json({ status: 'COMPLETED' });
      }

      if (urlStr === 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-req-001') {
        assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
        return Response.json({
          images: [{ url: 'https://v3.fal.media/files/cleaned/result-001.png' }],
        });
      }

      if (urlStr === 'https://v3.fal.media/files/cleaned/result-001.png') {
        assert.equal(authHeader, null, 'Must never send FAL_KEY to CDN');
        return new Response(TINY_PNG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }

      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    };

    const statusBefore = await (await callApi('/api/ai/status', { env, cookie: userACookie })).json();
    assert.equal(statusBefore.configured, true);
    assert.equal(statusBefore.signedIn, true);
    assert.equal(statusBefore.remaining, 3);
    assert.equal(statusBefore.limit, 3);
    assert.equal(JSON.stringify(statusBefore).includes(FAKE_FAL_KEY), false);

    const submitRes = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(submitRes.status, 202);
    const submitted = await submitRes.json();
    assert.ok(submitted.jobId);
    assert.equal(submitted.status, 'IN_QUEUE');
    assert.equal(submitted.remaining, 2);
    assert.equal(submitted.limit, 3);

    // Poll 1: IN_QUEUE
    const p1 = await (await callApi(`/api/ai/jobs/${submitted.jobId}`, { env, cookie: userACookie })).json();
    assert.equal(p1.status, 'IN_QUEUE');
    assert.equal(p1.queuePosition, 2);

    // Poll 2: IN_PROGRESS
    const p2 = await (await callApi(`/api/ai/jobs/${submitted.jobId}`, { env, cookie: userACookie })).json();
    assert.equal(p2.status, 'IN_PROGRESS');

    // Poll 3: COMPLETED
    const p3 = await (await callApi(`/api/ai/jobs/${submitted.jobId}`, { env, cookie: userACookie })).json();
    assert.equal(p3.status, 'COMPLETED');
    assert.equal(p3.imageUrl, `/api/ai/jobs/${submitted.jobId}/image`);

    // Proxy image fetch
    const imgRes = await callApi(p3.imageUrl, { env, cookie: userACookie });
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('Content-Type'), 'image/png');
    assert.equal(imgRes.headers.get('Cache-Control'), 'private, max-age=300');
    const imgBuf = new Uint8Array(await imgRes.arrayBuffer());
    assert.deepEqual(imgBuf, TINY_PNG_BYTES);

    // Cross-user IDOR protection
    const otherJobRes = await callApi(`/api/ai/jobs/${submitted.jobId}`, { env, cookie: userBCookie });
    assert.equal(otherJobRes.status, 403);
    const otherImgRes = await callApi(`/api/ai/jobs/${submitted.jobId}/image`, { env, cookie: userBCookie });
    assert.equal(otherImgRes.status, 403);
    const missingRes = await callApi('/api/ai/jobs/nonexistent-job-id', { env, cookie: userACookie });
    assert.equal(missingRes.status, 404);

    console.log('  [PASS] Full fal.ai submit -> poll -> proxy image & cross-user 403/404 protection');

    // 5. Daily user limit enforcement (429) & paid tier limit
    let seq = 10;
    globalThis.fetch = async (url) => {
      seq += 1;
      assert.equal(String(url), 'https://queue.fal.run/fal-ai/flux-pro/kontext');
      return Response.json({
        request_id: `fal-req-${seq}`,
        status_url: `https://queue.fal.run/fal-ai/flux-pro/requests/fal-req-${seq}/status`,
        response_url: `https://queue.fal.run/fal-ai/flux-pro/requests/fal-req-${seq}`,
      });
    };

    // User A already used 1 of 3 -> 2 more succeed, 4th gets 429
    assert.equal(
      (await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } })).status,
      202,
    );
    const third = await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } });
    assert.equal(third.status, 202);
    assert.equal((await third.json()).remaining, 0);

    let falCalledOnFourth = false;
    globalThis.fetch = async () => {
      falCalledOnFourth = true;
      throw new Error('Should not reach fal.ai when over quota');
    };
    const fourth = await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } });
    assert.equal(fourth.status, 429);
    assert.deepEqual(await fourth.json(), { error: 'daily_limit_reached', remaining: 0, limit: 3 });
    assert.equal(falCalledOnFourth, false);

    const paidStatus = await (await callApi('/api/ai/status', { env, cookie: paidUserCookie })).json();
    assert.equal(paidStatus.limit, 50);
    assert.equal(paidStatus.remaining, 50);
    console.log('  [PASS] User daily limit 429 and paid tier quota');

    // 6. Global daily circuit breaker (429 + user rollback)
    const globalEnv = {
      SESSION_SECRET: SECRET,
      FAL_KEY: FAKE_FAL_KEY,
      AI_GLOBAL_DAILY_LIMIT: '2',
      DB: createMockD1(),
    };
    globalThis.fetch = async () => Response.json({
      request_id: 'fal-global',
      status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-global/status',
      response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-global',
    });
    assert.equal(
      (await callApi('/api/ai/remove-watermark', { method: 'POST', env: globalEnv, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } })).status,
      202,
    );
    assert.equal(
      (await callApi('/api/ai/remove-watermark', { method: 'POST', env: globalEnv, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL } })).status,
      202,
    );
    const blockedGlobal = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env: globalEnv,
      cookie: userBCookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(blockedGlobal.status, 429);
    const blockedJson = await blockedGlobal.json();
    assert.equal(blockedJson.error, 'daily_limit_reached');
    assert.equal(blockedJson.globalLimited, true);
    // Verify User B's own daily count was rolled back to 0
    const userBStatus = await (await callApi('/api/ai/status', { env: globalEnv, cookie: userBCookie })).json();
    assert.equal(userBStatus.globalLimited, true);
    assert.equal(userBStatus.remaining, 3);
    console.log('  [PASS] Global daily circuit breaker 429 with user quota rollback');

    // 7. Auto-refund on submit failure & async fal FAILED (guaranteed single refund)
    const refundEnv = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
    globalThis.fetch = async () => new Response('upstream failure', { status: 500 });
    const failedSubmit = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env: refundEnv,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(failedSubmit.status, 502);
    const afterSubmitFail = await (await callApi('/api/ai/status', { env: refundEnv, cookie: userACookie })).json();
    assert.equal(afterSubmitFail.remaining, 3, 'Quota must be refunded on submit failure');

    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/kontext')) {
        return Response.json({
          request_id: 'fal-fail-job',
          status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-fail-job/status',
          response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/fal-fail-job',
        });
      }
      return Response.json({ status: 'FAILED', error: 'inference error' });
    };
    const subForFail = await (await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env: refundEnv,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    })).json();
    assert.equal(subForFail.remaining, 2);

    const pollFail1 = await (await callApi(`/api/ai/jobs/${subForFail.jobId}`, { env: refundEnv, cookie: userACookie })).json();
    assert.equal(pollFail1.status, 'FAILED');
    assert.equal(pollFail1.refunded, true);
    const afterFail1 = await (await callApi('/api/ai/status', { env: refundEnv, cookie: userACookie })).json();
    assert.equal(afterFail1.remaining, 3, 'Quota must be refunded when job fails');

    // Polling again must NOT double-refund
    const pollFail2 = await (await callApi(`/api/ai/jobs/${subForFail.jobId}`, { env: refundEnv, cookie: userACookie })).json();
    assert.equal(pollFail2.status, 'FAILED');
    assert.equal(pollFail2.refunded, true);
    const afterFail2 = await (await callApi('/api/ai/status', { env: refundEnv, cookie: userACookie })).json();
    assert.equal(afterFail2.remaining, 3, 'Quota must never be double-refunded');
    console.log('  [PASS] Auto-refund on submit error & fal FAILED (idempotent single refund)');

    // 8. End-to-end SSRF rejection on malicious queue URL, result image URL, and redirect
    const ssrfEnv = { SESSION_SECRET: SECRET, FAL_KEY: FAKE_FAL_KEY, DB: createMockD1() };
    globalThis.fetch = async () => Response.json({
      request_id: 'evil-1',
      status_url: 'https://169.254.169.254/latest/meta-data',
      response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/evil-1',
    });
    const ssrfSubmit = await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env: ssrfEnv,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    });
    assert.equal(ssrfSubmit.status, 502);
    assert.equal((await (await callApi('/api/ai/status', { env: ssrfEnv, cookie: userACookie })).json()).remaining, 3);

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/kontext')) {
        return Response.json({
          request_id: 'evil-img-1',
          status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/evil-img-1/status',
          response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/evil-img-1',
        });
      }
      if (u.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
      if (u.endsWith('/evil-img-1')) return Response.json({ images: [{ url: 'https://evil.attacker.com/exfil.png' }] });
      throw new Error(`SSRF URL should never be fetched: ${u}`);
    };
    const subEvilImg = await (await callApi('/api/ai/remove-watermark', {
      method: 'POST',
      env: ssrfEnv,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    })).json();
    const pollEvilImg = await callApi(`/api/ai/jobs/${subEvilImg.jobId}`, { env: ssrfEnv, cookie: userACookie });
    assert.equal(pollEvilImg.status, 502);
    assert.equal((await pollEvilImg.json()).error, 'invalid_result_url');
    assert.equal((await (await callApi('/api/ai/status', { env: ssrfEnv, cookie: userACookie })).json()).remaining, 3);

    // Redirect SSRF on image proxy
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/kontext')) {
        return Response.json({
          request_id: 'redir-1',
          status_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/redir-1/status',
          response_url: 'https://queue.fal.run/fal-ai/flux-pro/requests/redir-1',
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
      env: ssrfEnv,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL },
    })).json();
    await callApi(`/api/ai/jobs/${subRedir.jobId}`, { env: ssrfEnv, cookie: userACookie });
    const redirImgRes = await callApi(`/api/ai/jobs/${subRedir.jobId}/image`, { env: ssrfEnv, cookie: userACookie });
    assert.equal(redirImgRes.status, 502);
    assert.equal((await redirImgRes.json()).error, 'invalid_result_url');
    console.log('  [PASS] End-to-end SSRF rejection (queue URL, result URL, and redirect)');
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('All AI backend API tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
