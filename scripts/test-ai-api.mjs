import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { runPrivacyRetention, PRIVACY_RETENTION_MS } from '../backend/privacy-retention.mjs';
import { isReviewedFixedPrompt, AI_STANDARD_WATERMARK_PROMPT, AI_PRO_WATERMARK_PROMPT } from '../backend/prompt-policy.mjs';

assert.equal(isReviewedFixedPrompt(AI_STANDARD_WATERMARK_PROMPT), true);
assert.equal(isReviewedFixedPrompt(AI_PRO_WATERMARK_PROMPT), true);
assert.equal(isReviewedFixedPrompt('A new benign but unreviewed editing instruction'), false);
assert.equal(isReviewedFixedPrompt(AI_STANDARD_WATERMARK_PROMPT + ' '), false);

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
        _sql: sql,
        _bound: () => bound,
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
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = statements.map(s => ({ success: true, meta: db.prepare(s._sql).run(...s._bound()) }));
        db.exec('COMMIT');
        return results;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

const ORIGIN = 'https://dewatermarknow.com';
const SECRET = 'test-session-secret-not-real';
const FAKE_FAL_KEY = 'fal_test_key_placeholder';
const FAKE_SEEAPI_KEY = 'seeapi_fixture_key_not_real';
const TINY_PNG_BYTES = Uint8Array.from(await sharp({
  create: { width: 512, height: 512, channels: 3, background: '#bdd6b8' },
}).png().toBuffer());
const HD_PNG_BYTES = Uint8Array.from(await sharp({
  create: { width: 1024, height: 1024, channels: 3, background: '#bdcbd6' },
}).png().toBuffer());
const SAMPLE_DATA_URL = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString('base64')}`;
const HD_DATA_URL = `data:image/png;base64,${Buffer.from(HD_PNG_BYTES).toString('base64')}`;
const safetyFixtures = new WeakMap();
const noLiveFetch = globalThis.fetch;

function makeAiEnv(extra = {}) {
  const fixture = {
    calls: [],
    checks: new Map(),
    verdicts: [],
    promptAction: 'allow',
    promptError: false,
    promptReason: null,
  };
  const env = {
    SESSION_SECRET: SECRET,
    FAL_KEY: FAKE_FAL_KEY,
    SEEAPI_API_KEY: FAKE_SEEAPI_KEY,
    WAFFO_MERCHANT_ID: 'MER_1234567890abcdefghijkl',
    WAFFO_PRIVATE_KEY: 'only-used-with-injected-mock',
    __safetySleep: async () => {},
    __waffoClient: { contentSafety: {
      async scanPrompt(params, opts) {
        fixture.calls.push({ stage: 'prompt', prompt: params.prompt });
        assert.ok(params.prompt.includes('Remove all visible watermarks'));
        assert.equal(params.locale, 'en');
        assert.equal(params.semantic, 'enforce');
        if (fixture.promptError) throw new Error('Waffo unavailable');
        return {
          action: fixture.promptAction,
          reasonCode: fixture.promptReason ?? ({allow:'allowed', block:'restricted_content', review:'review_required'}[fixture.promptAction]),
          matchedCategories: fixture.promptAction === 'block' ? ['adult_nsfw'] : [],
          requestId: `prompt-${fixture.calls.length}`,
          semanticStatus: 'scored',
        };
      },
    } },
    DB: createMockD1(),
    ...extra,
  };
  safetyFixtures.set(env, fixture);
  return env;
}

function seeApiFixtureFetch(fixture, fallback) {
  const base = 'https://api.seeapi.com/v1/inferences';
  return async (url, init = {}) => {
    const u = String(url);
    if (u !== base && !u.startsWith(base + '/')) return fallback(url, init);
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, 'manual', 'Workers-compatible no-follow mode');
    assert.equal(headers.get('Authorization'), `Bearer ${FAKE_SEEAPI_KEY}`);
    if (u === base) {
      assert.equal(init.method, 'POST');
      const sent = JSON.parse(init.body);
      assert.equal(sent.model, 'nsfw-filter-2');
      assert.equal(sent.endpoint, 'image-moderation');
      assert.equal(sent.provider, 'seeapi');
      assert.equal(sent.input.strict_special_care, true);
      assert.equal(sent.input.threshold, 0.5);
      assert.match(sent.input.image_url, /^data:image\/(jpeg|png);base64,/);
      const idempotencyKey = headers.get('Idempotency-Key');
      assert.ok(idempotencyKey, 'Every logical moderation request needs a stable key');
      fixture.calls.push({ stage: 'image', idempotencyKey, image: sent.input.image_url });
      const verdict = fixture.verdicts.shift() ?? 'allow';
      if (verdict === 'unavailable') return new Response('service unavailable', { status: 503 });
      if (verdict === 'redirect') return new Response(null, { status: 302, headers: { Location: 'https://example.invalid/redirect' } });
      const id = `task_${fixture.checks.size + 1}`;
      const result = {
        id, object: 'inference', model: 'nsfw-filter-2',
        endpoint: 'image-moderation', provider: 'seeapi',
        status: 'succeeded', consumed_credits: 0.2, error: null,
        result: { type: 'json', data: {
          flagged: verdict === 'block',
          categories: { nsfw: verdict === 'block' ? ['nudity'] : [], special_care: [] },
        } },
      };
      if (verdict === 'malformed') delete result.result.data.flagged;
      if (verdict === 'special-care') result.result.data.categories.special_care = ['sexual_minors'];
      fixture.checks.set(id, result);
      return Response.json({ ...result, status: 'processing', consumed_credits: 0, result: null }, {
        status: 202, headers: { 'Retry-After': '2', 'Location': `/v1/inferences/${id}` },
      });
    }
    assert.equal(init.method ?? 'GET', 'GET');
    const id = u.slice(base.length + 1);
    assert.ok(fixture.checks.has(id), 'Must poll the exact returned task ID');
    return Response.json(fixture.checks.get(id));
  };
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
  const fixture = safetyFixtures.get(env);
  const originalFetch = globalThis.fetch;
  if (fixture) globalThis.fetch = seeApiFixtureFetch(fixture, originalFetch === noLiveFetch ? async () => { throw new Error('Unexpected external fetch'); } : originalFetch);
  try { return await api(request, env, url); }
  finally { globalThis.fetch = originalFetch; }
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
      body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'standard' },
    });
    assert.equal(submitRes.status, 503);
    assert.deepEqual(await submitRes.json(), { error: 'ai_not_configured' });

    const upRes = await callApi('/api/ai/upscale', {
      method: 'POST',
      env,
      cookie: userACookie,
      body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
    });
    assert.equal(upRes.status, 503);
    assert.deepEqual(await upRes.json(), { error: 'ai_not_configured' });
    console.log('  [PASS] Missing FAL_KEY returns configured:false with tiers/packs and 503 on submits');
  }

  // 3. Unauthenticated 401 and cross-origin 403 checks
  {
    const env = makeAiEnv();
    for (const ep of ['/api/ai/remove-watermark', '/api/ai/upscale']) {
      const res401 = await callApi(ep, {
        method: 'POST',
        env,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
      });
      assert.equal(res401.status, 401);
      assert.deepEqual(await res401.json(), { error: 'sign_in_required' });

      const res403 = await callApi(ep, {
        method: 'POST',
        env,
        cookie: userACookie,
        origin: 'https://evil.example',
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
      });
      assert.equal(res403.status, 403);
      assert.deepEqual(await res403.json(), { error: 'invalid_origin' });
    }
    console.log('  [PASS] Unauthenticated 401 and cross-origin 403 checks');
  }

  // 4. New user idempotent signup bonus (3 credits granted once, ledger recorded)
  {
    const db = createMockD1();
    const env = makeAiEnv({ DB: db });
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
      const env = makeAiEnv();
      let pollStep = 0;
      let stdMediaBytes = TINY_PNG_BYTES;

      globalThis.fetch = async (url, init = {}) => {
        const urlStr = String(url);
        const authHeader = new Headers(init.headers).get('Authorization');

        if (urlStr === 'https://queue.fal.run/fal-ai/flux-2/turbo/edit') {
          assert.equal(init.method, 'POST');
          assert.equal(new Headers(init.headers).get('X-Fal-Store-IO'),'0');
          assert.deepEqual(JSON.parse(new Headers(init.headers).get('X-Fal-Object-Lifecycle-Preference')), { expiration_duration_seconds:86400 });
          assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
          const sent = JSON.parse(init.body);
          assert.deepEqual(sent.image_urls, [SAMPLE_DATA_URL], 'Standard model must send image_urls array');
          assert.equal(sent.image_url, undefined);
          assert.equal(sent.output_format, 'png');
          assert.equal(sent.enable_safety_checker, true);
          assert.ok(sent.prompt.includes('Remove all visible watermarks'));
          const safetyCalls = safetyFixtures.get(env).calls;
          assert.ok(safetyCalls.find(c => c.stage === 'prompt' && c.prompt === sent.prompt), 'Waffo scanned exact generation prompt before vendor call');
          assert.ok(safetyCalls.find(c => c.stage === 'image' && c.image === SAMPLE_DATA_URL), 'Input moderated before vendor call');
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
          return Response.json({ images: [{ url: 'https://v3.fal.media/files/std-001.png' }], has_nsfw_concepts: [false] });
        }
        if (urlStr === 'https://v3.fal.media/files/std-001.png') {
          assert.equal(authHeader, null, 'Must never send FAL_KEY to CDN');
          return new Response(stdMediaBytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`Unexpected fetch URL: ${urlStr}`);
      };

      const submitRes = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'standard' },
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
      const scannedBytes = safetyFixtures.get(env).calls.filter(c => c.stage === 'image').map(c => c.image);
      assert.deepEqual(scannedBytes, [SAMPLE_DATA_URL, SAMPLE_DATA_URL], 'Both input and exact output bytes are checked');
      const logRows = env.DB._db.prepare('SELECT stage,action,sha256,provider,model,provider_request_id FROM ai_safety_checks WHERE job_id=? ORDER BY stage').all(sub.jobId);
      assert.deepEqual(logRows.map(r => [r.stage,r.action,r.provider]), [['input','allow','seeapi'],['output','allow','seeapi'],['prompt','allow','waffo']]);
      for (const log of logRows) {
        assert.match(log.sha256, /^[a-f0-9]{64}$/);
        assert.ok(log.provider_request_id);
      }
      assert.ok(!JSON.stringify(logRows).includes('data:image/'));
      assert.equal(safetyFixtures.get(env).calls.filter(c => c.stage === 'prompt').length, 1);
      // Public safety reports create a durable case but never impose holds or
      // restrictions. Only the operator decision ledger can apply enforcement.
      env.DB._db.exec("CREATE TABLE IF NOT EXISTS shipsite_contact_messages(id TEXT PRIMARY KEY,path TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS contact_limits(visitor TEXT PRIMARY KEY,expires INTEGER NOT NULL,count INTEGER NOT NULL);");
      const oldContact = await callApi('/api/_site/contact', { method:'POST', env, body:{email:'example@example.invalid',message:'General support fixture'} });
      assert.equal(oldContact.status,200);
      assert.equal((await oldContact.json()).caseReference,undefined);
      const invalidTopic = await callApi('/api/_site/contact', { method:'POST', env, body:{email:'example@example.invalid',message:'Fixture',topic:'invalid'} });
      assert.equal(invalidTopic.status,400);
      const report = await callApi('/api/_site/contact', { method:'POST', env, body:{email:'example@example.invalid',message:'Test safe review fixture',topic:'safety_report',jobReference:sub.jobId} });
      assert.equal(report.status,200);
      const caseId=(await report.json()).caseReference;
      assert.match(caseId,/^[a-f0-9-]{36}$/);
      const caseRow=env.DB._db.prepare('SELECT kind,claimed_job_id,state FROM ai_safety_review_cases WHERE id=?').get(caseId);
      assert.deepEqual({...caseRow},{kind:'safety_report',claimed_job_id:sub.jobId,state:'open'});
      assert.equal(env.DB._db.prepare('SELECT count(*) n FROM ai_safety_output_holds').get().n,0);
      assert.equal((await callApi(p3.imageUrl,{env,cookie:userACookie})).status,200,'A report alone cannot block an approved result');
      const insertDecision=env.DB._db.prepare('INSERT INTO ai_safety_review_decisions(id,case_id,job_id,action,reason_code,operator_ref,created_at) VALUES(?,?,?,?,?,?,?)');
      assert.throws(()=>insertDecision.run(crypto.randomUUID(),caseId,sub.jobId,'hold_output','insufficient_evidence','fixture-reviewer',new Date().toISOString()));
      insertDecision.run(crypto.randomUUID(),caseId,sub.jobId,'hold_output','confirmed_policy_violation','fixture-reviewer',new Date().toISOString());
      assert.equal((await callApi(p3.imageUrl,{env,cookie:userACookie})).status,409,'Human hold must withhold previously approved bytes');
      const heldPoll=await (await callApi(`/api/ai/jobs/${sub.jobId}`,{env,cookie:userACookie})).json();
      assert.equal(heldPoll.status,'FAILED');
      assert.equal(heldPoll.error,'content_policy_violation');
      assert.equal(heldPoll.refunded,false,'Later human hold does not silently re-credit completed jobs');
      insertDecision.run(crypto.randomUUID(),caseId,sub.jobId,'release_hold','mistaken_decision','fixture-reviewer',new Date().toISOString());
      assert.equal((await callApi(p3.imageUrl,{env,cookie:userACookie})).status,200,'Release only restores access to previously approved bytes');
      insertDecision.run(crypto.randomUUID(),caseId,sub.jobId,'restrict_account','confirmed_policy_violation','fixture-reviewer',new Date().toISOString());
      const restriction=await callApi('/api/ai/remove-watermark',{method:'POST',env,cookie:userACookie,body:{imageDataUrl:SAMPLE_DATA_URL,rightsConfirmed:true,tier:'standard'}});
      assert.equal(restriction.status,403);
      assert.equal((await restriction.json()).error,'ai_access_restricted');
      insertDecision.run(crypto.randomUUID(),caseId,sub.jobId,'restore_account','mistaken_decision','fixture-reviewer',new Date().toISOString());
      insertDecision.run(crypto.randomUUID(),caseId,null,'close_case','review_completed','fixture-reviewer',new Date().toISOString());
      assert.equal(env.DB._db.prepare('SELECT state FROM ai_safety_review_cases WHERE id=?').get(caseId).state,'closed');
      assert.equal(env.DB._db.prepare('SELECT count(*) n FROM ai_safety_review_decisions WHERE case_id=?').get(caseId).n,5);
      console.log('  [PASS] Public report intake, human decision ledger, holds/release, account restriction and appeal restoration');

      // CDN mutation: inference approved earlier bytes, not arbitrary later bytes served at same URL.
      stdMediaBytes = HD_PNG_BYTES;
      const modifiedResult = await callApi(p3.imageUrl, { env, cookie: userACookie });
      assert.notEqual(modifiedResult.status, 200, 'Previously approved URL cannot authorize changed bytes');
      stdMediaBytes = TINY_PNG_BYTES;
      // Cross-user IDOR & 404
      assert.equal((await callApi(`/api/ai/jobs/${sub.jobId}`, { env, cookie: userBCookie })).status, 403);
      assert.equal((await callApi(`/api/ai/jobs/${sub.jobId}/image`, { env, cookie: userBCookie })).status, 403);
      assert.equal((await callApi('/api/ai/jobs/nonexistent', { env, cookie: userACookie })).status, 404);

      // Insufficient credits 402: User A has 2 credits, Pro HD needs 3
      const priorSafetyCalls = safetyFixtures.get(env).calls.length;
      let calledWhenInsufficient = false;
      globalThis.fetch = async () => {
        calledWhenInsufficient = true;
        throw new Error('Should not hit fal.ai on 402');
      };
      const res402 = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
      });
      assert.equal(res402.status, 402);
      assert.deepEqual(await res402.json(), { error: 'insufficient_credits', balance: 2, required: 3 });
      assert.equal(calledWhenInsufficient, false);
      assert.equal(safetyFixtures.get(env).calls.length, priorSafetyCalls, 'Insufficient credits cannot consume moderation quota');
      // New job marker is written with the job; force expiry against the
      // actual API and verify no additional provider calls or credit changes.
      const sql = env.DB._db;
      const marker = sql.prepare('SELECT expires_at FROM ai_media_retention WHERE job_id=?').get(sub.jobId);
      const createdAt = sql.prepare('SELECT created_at FROM ai_jobs WHERE id=?').get(sub.jobId).created_at;
      assert.equal(marker.expires_at, Date.parse(createdAt)+PRIVACY_RETENTION_MS);
      sql.prepare('UPDATE ai_media_retention SET expires_at=? WHERE job_id=?').run(Date.now()-1,sub.jobId);
      const expiredImg = await callApi(p3.imageUrl,{env,cookie:userACookie});
      assert.equal(expiredImg.status,410);
      assert.equal((await expiredImg.json()).error,'result_expired');
      const expiredPoll = await (await callApi(`/api/ai/jobs/${sub.jobId}`,{env,cookie:userACookie})).json();
      assert.equal(expiredPoll.status,'FAILED');
      assert.equal(expiredPoll.error,'result_expired');
      assert.equal(expiredPoll.refunded,false);
      assert.equal(expiredPoll.balance,2);
      assert.equal(calledWhenInsufficient,false,'Expired completed media must not contact providers');
      await runPrivacyRetention(env);
      assert.equal(sql.prepare('SELECT result_image_url FROM ai_jobs WHERE id=?').get(sub.jobId).result_image_url,null);
      assert.equal(sql.prepare('SELECT COUNT(*) n FROM ai_safety_checks WHERE job_id=?').get(sub.jobId).n,3);
      assert.equal((await callApi(p3.imageUrl,{env,cookie:userACookie})).status,410);

      console.log('  [PASS] Standard tier (image_urls array, 1 credit), proxy, IDOR, and 402 insufficient credits');
      console.log('  [PASS] Completed job expiry prevents delivery without refund, hourly cleanup preserves moderation evidence');
    }

    {
      const env = makeAiEnv();
      let providerCalls = 0;
      globalThis.fetch = async () => {
        providerCalls += 1;
        return Response.json({
          request_id:'expiry-fixture',
          status_url:'https://queue.fal.run/fal-ai/flux-2/requests/expiry-fixture/status',
          response_url:'https://queue.fal.run/fal-ai/flux-2/requests/expiry-fixture',
        });
      };
      const sub = await (await callApi('/api/ai/remove-watermark', {
        method:'POST',env,cookie:userACookie,body:{imageDataUrl:SAMPLE_DATA_URL, rightsConfirmed:true, tier:'standard'},
      })).json();
      assert.equal(sub.balance,2);
      env.DB._db.prepare('UPDATE ai_media_retention SET expires_at=? WHERE job_id=?').run(Date.now()-5,sub.jobId);
      await runPrivacyRetention(env);
      assert.equal(env.DB._db.prepare('SELECT status_url FROM ai_jobs WHERE id=?').get(sub.jobId).status_url.includes('expiry-fixture'),true);
      for (let i=0;i<2;i++) {
        const p = await (await callApi(`/api/ai/jobs/${sub.jobId}`,{env,cookie:userACookie})).json();
        assert.equal(p.status,'FAILED');
        assert.equal(p.error,'result_expired');
        assert.equal(p.refunded,true);
        assert.equal(p.balance,3);
      }
      assert.equal(providerCalls,1,'Expired running job is never polled upstream');
      await runPrivacyRetention(env);
      assert.equal(env.DB._db.prepare('SELECT status_url FROM ai_jobs WHERE id=?').get(sub.jobId).status_url,'');
      assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM credit_ledger WHERE ref_id=? AND reason='refund'").get(sub.jobId).n,1);
      console.log('  [PASS] Expired unfinished jobs restore credits once on authenticated poll, then terminal references can be cleared');
    }

    // 6. Pro HD tier (3 credits): two-step pipeline (kontext -> recraft upscale crisp)
    {
      const env = makeAiEnv();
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
          assert.equal(sent.safety_tolerance, '1');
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
          return Response.json({ images: [{ url: 'https://v3.fal.media/files/pro-step1.png' }], has_nsfw_concepts: [false] });
        }
        if (u === 'https://queue.fal.run/fal-ai/recraft/upscale/crisp') {
          assert.equal(authHeader, `Key ${FAKE_FAL_KEY}`);
          const sent = JSON.parse(init.body);
          assert.equal(sent.image_url, SAMPLE_DATA_URL, 'HD chain must receive exact moderated bytes');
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
        if (u === 'https://v3.fal.media/files/pro-step1.png') {
          assert.equal(authHeader, null);
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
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
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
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
      assert.deepEqual(safetyFixtures.get(env).calls.filter(c => c.stage === 'image').map(c => c.image),
        [SAMPLE_DATA_URL, SAMPLE_DATA_URL, HD_DATA_URL], 'Moderate input, intermediate, and final HD output');
      console.log('  [PASS] Pro HD (3 credits) two-step chaining removing -> upscaling -> completed');
    }

    // 7. Pro HD Step 2 failure graceful degradation + idempotent 1-credit refund (both submit failure & async FAILED)
    {
      const db = createMockD1();
      const env = makeAiEnv({ DB: db });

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
        if (u.endsWith('/fb-1')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/fb1-step1.png' }], has_nsfw_concepts: [false] });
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
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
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
        if (u.endsWith('/fb-2')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/fb2-step1.png' }], has_nsfw_concepts: [false] });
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
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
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
      const env = makeAiEnv();
      let mode = 'singular';
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u === 'https://queue.fal.run/fal-ai/recraft/upscale/crisp') {
          const sent = JSON.parse(init.body);
          assert.equal(sent.image_url, SAMPLE_DATA_URL);
          assert.equal(sent.enable_safety_checker,true);
          return Response.json({
            request_id: `up-${mode}`,
            status_url: `https://queue.fal.run/fal-ai/recraft/requests/up-${mode}/status`,
            response_url: `https://queue.fal.run/fal-ai/recraft/requests/up-${mode}`,
          });
        }
        if (u.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
        if (u.endsWith('/up-singular')) return Response.json({ image: { url: 'https://v3.fal.media/files/up-1.png' } });
        if (u.endsWith('/up-array')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/up-2.png' }] });
        if (u.endsWith('/up-bad')) return Response.json({ image: { url: 'https://v3.fal.media/files/up-invalid.png' } });
        if (u.endsWith('/up-invalid.png')) return new Response('<html>Not an image</html>', { headers: { 'Content-Type': 'application/octet-stream' } });
        if (u.startsWith('https://v3.fal.media/files/up-')) {
          return new Response(HD_PNG_BYTES, { status: 200, headers: { 'Content-Type': mode === 'array' ? 'application/octet-stream' : 'image/png' } });
        }
        throw new Error(`Unexpected URL: ${u}`);
      };

      const r1 = await callApi('/api/ai/upscale', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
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
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
      });
      assert.equal(r2.status, 202);
      const j2 = await r2.json();
      assert.equal(j2.balance, 1);
      const p2 = await (await callApi(`/api/ai/jobs/${j2.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(p2.status, 'COMPLETED');
      assert.equal(p2.balance, 1);
      const imageProxy = await callApi(`/api/ai/jobs/${j2.jobId}/image`, { env, cookie: userACookie });
      assert.equal(imageProxy.status, 200);
      assert.equal(imageProxy.headers.get('Content-Type'), 'image/png');
      assert.deepEqual(new Uint8Array(await imageProxy.arrayBuffer()), new Uint8Array(HD_PNG_BYTES));

      mode = 'bad';
      const invalidJob = await (await callApi('/api/ai/upscale', {
        method: 'POST', env, cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
      })).json();
      const invalidResult = await (await callApi(`/api/ai/jobs/${invalidJob.jobId}`, { env, cookie: userACookie })).json();
      assert.equal(invalidResult.status, 'FAILED');
      assert.equal(invalidResult.error, 'safety_unavailable');
      assert.equal(invalidResult.balance, 1);
      assert.equal(invalidResult.imageUrl, undefined);
      const diagnostic = env.DB._db.prepare("SELECT action,reason_code FROM ai_safety_checks WHERE job_id=? AND stage='output'").get(invalidJob.jobId);
      assert.deepEqual({ ...diagnostic }, { action: 'unavailable', reason_code: 'output_invalid_signature' });
      const blockedProxy = await callApi(`/api/ai/jobs/${invalidJob.jobId}/image`, { env, cookie: userACookie });
      assert.notEqual(blockedProxy.status, 200);
      const promptRows = env.DB._db.prepare("SELECT action,reason_code,provider FROM ai_safety_checks WHERE stage='prompt'").all();
      assert.equal(promptRows.length, 3);
      assert.ok(promptRows.every(r => r.action === 'not_applicable' && r.reason_code === 'no_prompt' && r.provider === 'none'));
      assert.equal(safetyFixtures.get(env).calls.filter(c => c.stage === 'prompt').length, 0);
      console.log('  [PASS] Standalone HD Upscale (1 credit) with both image.url & images[0].url');
    }

    // 8b. CDN MIME aliases may describe the same PNG/JPEG bytes, never a
    // different image format. Every accepted output is still cleared by
    // SeeAPI, linked to its exact digest, and served with canonical MIME.
    {
      const flat = { create: { width: 512, height: 512, channels: 3, background: '#dbd4c0' } };
      const jpeg = Uint8Array.from(await sharp(flat).jpeg().toBuffer());
      const webp = Uint8Array.from(await sharp(flat).webp().toBuffer());
      const gif = Uint8Array.from(await sharp(flat).gif().toBuffer());
      const cases = [
        { type: 'Image/X-Png; charset=binary', bytes: HD_PNG_BYTES, mime: 'image/png' },
        { type: 'application/x-png', bytes: HD_PNG_BYTES, mime: 'image/png' },
        { type: 'image/pjpeg', bytes: jpeg, mime: 'image/jpeg' },
        { type: 'image/x-jpeg', bytes: jpeg, mime: 'image/jpeg' },
        { type: 'image/x-jpg', bytes: jpeg, mime: 'image/jpeg' },
        { type: 'application/x-jpeg', bytes: jpeg, mime: 'image/jpeg' },
        { type: 'application/x-octet-stream', bytes: HD_PNG_BYTES, mime: 'image/png' },
        { type: 'image/x-png', bytes: jpeg, reason: 'output_invalid_signature' },
        { type: 'image/pjpeg', bytes: HD_PNG_BYTES, reason: 'output_invalid_signature' },
        { type: 'image/x-png', bytes: webp, reason: 'output_invalid_signature' },
        { type: 'application/x-octet-stream', bytes: gif, reason: 'output_invalid_signature' },
        { type: 'image/webp', bytes: webp, reason: 'output_declared_webp' },
        { type: 'image/gif', bytes: gif, reason: 'output_declared_gif' },
        { type: 'image/svg+xml', bytes: '<svg xmlns="http://www.w3.org/2000/svg"/>', reason: 'output_declared_svg' },
        { type: 'image/avif', bytes: HD_PNG_BYTES, reason: 'output_declared_avif' },
        { type: 'image/heic', bytes: HD_PNG_BYTES, reason: 'output_declared_heif' },
        { type: 'image/example-provider-value', bytes: HD_PNG_BYTES, reason: 'output_declared_other_image' },
        { type: 'text/html', bytes: HD_PNG_BYTES, reason: 'output_declared_html' },
        { type: 'application/json', bytes: HD_PNG_BYTES, reason: 'output_declared_json' },
        { type: 'application/example-provider-value; private=opaque', bytes: HD_PNG_BYTES, reason: 'output_declared_other_mime' },
        // A PNG signature alone does not satisfy the static PNG parser.
        { type: 'image/x-png', bytes: HD_PNG_BYTES.slice(0, 33), reason: 'unsupported_image', error: 'unsupported_safety_image' },
        // A declared/streamed oversized body and a partial HTTP response
        // remain unacceptable regardless of its Content-Type.
        { type: 'image/x-png', bytes: HD_PNG_BYTES, length: '16777217', reason: 'output_size_limit' },
        { type: 'image/x-png', bytes: () => new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(8 * 1024 * 1024));
            controller.enqueue(new Uint8Array(8 * 1024 * 1024));
            controller.enqueue(new Uint8Array(1));
            controller.close();
          },
        }), reason: 'output_size_limit' },
        { type: 'image/x-png', bytes: HD_PNG_BYTES, status: 206, reason: 'output_http_failed' },
      ];

      for (const [i, example] of cases.entries()) {
        const env = makeAiEnv();
        const requestId = `mime-${i}`;
        const queue = `https://queue.fal.run/fal-ai/recraft/requests/${requestId}`;
        const output = `https://v3.fal.media/files/${requestId}.png`;
        globalThis.fetch = async (url, init = {}) => {
          const u = String(url);
          if (u === 'https://queue.fal.run/fal-ai/recraft/upscale/crisp') return Response.json({
            request_id: requestId,
            status_url: `${queue}/status`,
            response_url: queue,
          });
          if (u === `${queue}/status`) return Response.json({ status: 'COMPLETED' });
          if (u === queue) return Response.json({ image: { url: output } });
          if (u === output) {
            assert.equal(init.redirect, 'manual');
            assert.equal(init.method, 'GET');
            const headers = { 'Content-Type': example.type };
            if (example.length) headers['Content-Length'] = example.length;
            return new Response(typeof example.bytes === 'function' ? example.bytes() : example.bytes, {
              status: example.status ?? 200, headers,
            });
          }
          throw new Error(`Unexpected fixture URL: ${u}`);
        };
        const submittedRes = await callApi('/api/ai/upscale', {
          method: 'POST', env, cookie: userACookie,
          body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
        });
        assert.equal(submittedRes.status, 202, example.type);
        const submitted = await submittedRes.json();
        assert.equal(submitted.balance, 2);
        const job = await (await callApi(`/api/ai/jobs/${submitted.jobId}`, { env, cookie: userACookie })).json();
        const screenCalls = safetyFixtures.get(env).calls.filter(call => call.stage === 'image');
        const row = env.DB._db.prepare(
          "SELECT action,reason_code,sha256 FROM ai_safety_checks WHERE job_id=? AND stage='output'",
        ).get(submitted.jobId);
        const proxy = await callApi(`/api/ai/jobs/${submitted.jobId}/image`, { env, cookie: userACookie });
        if (example.mime) {
          assert.equal(job.status, 'COMPLETED', example.type);
          assert.equal(job.balance, 2);
          assert.equal(row.action, 'allow');
          assert.equal(screenCalls.length, 2);
          assert.equal(screenCalls[1].image, `data:${example.mime};base64,${Buffer.from(example.bytes).toString('base64')}`);
          const digest = Buffer.from(await crypto.subtle.digest('SHA-256', example.bytes)).toString('hex');
          assert.equal(row.sha256, digest);
          assert.equal(proxy.status, 200);
          assert.equal(proxy.headers.get('Content-Type'), example.mime);
          assert.equal(proxy.headers.get('X-Content-Type-Options'), 'nosniff');
          assert.equal(proxy.headers.get('Cache-Control'), 'private, no-store');
          assert.deepEqual(new Uint8Array(await proxy.arrayBuffer()), example.bytes);
        } else {
          assert.equal(job.status, 'FAILED', example.type);
          assert.equal(job.balance, 3, 'The failed output must restore the deducted credit');
          assert.equal(job.error, example.error ?? 'safety_unavailable');
          assert.equal(job.imageUrl, undefined);
          assert.equal(row.action, 'unavailable');
          assert.equal(row.reason_code, example.reason, example.type);
          assert.equal(screenCalls.length, 1, 'Unsupported/malformed output must not be sent to SeeAPI');
          assert.notEqual(proxy.status, 200);
        }
      }
      console.log('  [PASS] CDN MIME aliases, exact screened/delivered bytes, unsupported formats, safe diagnostic labels and bounded reads');
    }

    // 9. Full refund on submit failure & async FAILED (idempotent single refund)
    {
      const db = createMockD1();
      const env = makeAiEnv({ DB: db });
      globalThis.fetch = async () => new Response('upstream error', { status: 500 });

      const failedSubmit = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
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
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'pro_hd' },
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
      const env = makeAiEnv({ AI_GLOBAL_DAILY_LIMIT: '2' });
      globalThis.fetch = async () => Response.json({
        request_id: 'global-ok',
        status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/global-ok/status',
        response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/global-ok',
      });
      assert.equal(
        (await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true } })).status,
        202,
      );
      assert.equal(
        (await callApi('/api/ai/remove-watermark', { method: 'POST', env, cookie: userACookie, body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true } })).status,
        202,
      );

      const blocked = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userBCookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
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
      const env = makeAiEnv();
      globalThis.fetch = async () => Response.json({
        request_id: 'evil-1',
        status_url: 'https://169.254.169.254/latest/meta-data',
        response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/evil-1',
      });
      const ssrfSub = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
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
        if (u.endsWith('/evil-img')) return Response.json({ images: [{ url: 'https://evil.attacker.com/exfil.png' }], has_nsfw_concepts: [false] });
        throw new Error(`SSRF URL should never be fetched: ${u}`);
      };
      const subEvil = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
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
        if (u.endsWith('/redir-1')) return Response.json({ images: [{ url: 'https://v3.fal.media/files/redir.png' }], has_nsfw_concepts: [false] });
        if (u === 'https://v3.fal.media/files/redir.png') {
          return new Response(null, { status: 302, headers: { Location: 'https://169.254.169.254/secret' } });
        }
        throw new Error(`Disallowed redirect target must never be fetched: ${u}`);
      };
      const subRedir = await (await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userACookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
      })).json();
      const redirPoll = await callApi(`/api/ai/jobs/${subRedir.jobId}`, { env, cookie: userACookie });
      const redirPollJson = await redirPoll.json();
      assert.equal(redirPollJson.status, 'FAILED');
      assert.equal(redirPollJson.imageUrl, undefined);
      const redirImgRes = await callApi(`/api/ai/jobs/${subRedir.jobId}/image`, { env, cookie: userACookie });
      assert.notEqual(redirImgRes.status, 200);
      console.log('  [PASS] End-to-end SSRF rejection (queue URL, result URL, and redirect)');
    }

    // 11b. Mandatory confirmations, provider configuration and fail-closed input moderation
    {
      globalThis.fetch = async () => { throw new Error('Fal generation must never run on a blocked request'); };

      for (const [ep, tier] of [['/api/ai/remove-watermark', 'standard'], ['/api/ai/upscale', null]]) {
        const missingCfg = makeAiEnv({ SEEAPI_API_KEY: undefined });
        const missingStatus = await (await callApi('/api/ai/status', { env: missingCfg, cookie: userACookie })).json();
        assert.equal(missingStatus.configured, false);
        const noSafetyKey = await callApi(ep, {
          method: 'POST', env: missingCfg, cookie: userACookie,
          body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, ...(tier ? { tier } : {}) },
        });
        assert.equal(noSafetyKey.status, 503);
        const env = makeAiEnv();
        const fixture = safetyFixtures.get(env);
        for (const body of [
          { imageDataUrl: SAMPLE_DATA_URL, ...(tier ? { tier } : {}) },
          { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: false, ...(tier ? { tier } : {}) },
          { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, prompt: 'unexpected caller instruction', ...(tier ? { tier } : {}) },
        ]) {
          const r = await callApi(ep, { method: 'POST', env, cookie: userACookie, body });
          assert.ok(r.status >= 400 && r.status < 500);
          assert.equal(fixture.calls.length, 0, 'Invalid request must not call moderation providers');
        }
      }

      for (const [verdict, expectedStatus, error] of [
        ['block', 422, 'content_policy_violation'],
        ['special-care', 422, 'content_policy_violation'],
        ['malformed', 503, 'safety_unavailable'],
        ['unavailable', 503, 'safety_unavailable'],
        ['redirect', 503, 'safety_unavailable'],
      ]) {
        const env = makeAiEnv();
        const fixture = safetyFixtures.get(env);
        fixture.verdicts.push(verdict);
        const r = await callApi('/api/ai/upscale', {
          method: 'POST', env, cookie: userACookie,
          body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true },
        });
        assert.equal(r.status, expectedStatus, verdict);
        assert.equal((await r.json()).error, error);
        assert.equal((await (await callApi('/api/ai/status', { env, cookie: userACookie })).json()).balance, 3);
        assert.equal(fixture.calls.filter(c => c.stage === 'prompt').length, 0);
        assert.equal(fixture.calls.filter(c => c.stage === 'image').length, 1);
        assert.equal(env.DB._db.prepare('SELECT count(*) n FROM ai_jobs').get().n, 0);
        if (verdict === 'unavailable' || verdict === 'redirect') {
          const row = env.DB._db.prepare("SELECT action, reason_code FROM ai_safety_checks WHERE stage='input'").get();
          assert.deepEqual({ ...row }, { action: 'unavailable', reason_code: verdict === 'redirect' ? 'seeapi_http_302' : 'seeapi_http_503' });
        }
      }

      // Both explicit Waffo decisions and missing Waffo response are non-allow.
      for (const [action, outage, expected, reasonCode] of [['block', false, 422], ['review', false, 422], ['allow', true, 503], ['review', false, 503, 'service_degraded']]) {
        const env = makeAiEnv();
        const fixture = safetyFixtures.get(env);
        fixture.promptAction = action;
        fixture.promptError = outage;
        fixture.promptReason = reasonCode;
        const r = await callApi('/api/ai/remove-watermark', {
          method:'POST', env, cookie:userACookie,
          body:{imageDataUrl:SAMPLE_DATA_URL, rightsConfirmed:true, tier:'standard'},
        });
        assert.equal(r.status, expected, action);
        assert.equal((await r.json()).error, expected === 503 ? 'safety_unavailable' : 'content_policy_violation');
        assert.equal((await (await callApi('/api/ai/status', { env, cookie: userACookie })).json()).balance, 3);
        assert.equal(fixture.calls.filter(c => c.stage === 'prompt').length, 1);
        assert.equal(env.DB._db.prepare('SELECT count(*) n FROM ai_jobs').get().n, 0);
        if (outage || reasonCode === 'service_degraded') {
          const row = env.DB._db.prepare("SELECT action, reason_code FROM ai_safety_checks WHERE stage='prompt'").get();
          assert.deepEqual({ ...row }, {
            action: 'unavailable', reason_code: outage ? 'waffo_sdk_response_error' : 'waffo_service_degraded',
          });
        }
      }
      // An operator-applied restriction stops AI before provider use or debit.
      const restrictedEnv = makeAiEnv();
      const restrictedFixture = safetyFixtures.get(restrictedEnv);
      await callApi('/api/ai/status', {env:restrictedEnv,cookie:userACookie});
      // Ensure the safety schema is initialized by a failed pre-generation check.
      restrictedFixture.verdicts.push('block');
      await callApi('/api/ai/upscale',{env:restrictedEnv,cookie:userACookie,method:'POST',
        body:{imageDataUrl:SAMPLE_DATA_URL,rightsConfirmed:true}});
      restrictedEnv.DB._db.prepare('INSERT INTO ai_safety_restrictions(user_id, reason_code, created_at) VALUES (?, ?, ?)')
        .run('google-user-a','operator_reviewed_violation',new Date().toISOString());
      const priorCalls = restrictedFixture.calls.length;
      const blockedAccount = await callApi('/api/ai/upscale',{env:restrictedEnv,cookie:userACookie,method:'POST',
        body:{imageDataUrl:SAMPLE_DATA_URL,rightsConfirmed:true}});
      assert.equal(blockedAccount.status,403);
      assert.equal((await blockedAccount.json()).error,'ai_access_restricted');
      assert.equal(restrictedFixture.calls.length,priorCalls);
      assert.equal((await (await callApi('/api/ai/status',{env:restrictedEnv,cookie:userACookie})).json()).balance,3);
      // A refunded/blocked attempt still costs moderation quota. A separate
      // budget stops another attempt before any provider request or net debit.
      const budgetEnv = makeAiEnv({AI_SAFETY_DAILY_LIMIT: "1"});
      const budgetFixture = safetyFixtures.get(budgetEnv);
      budgetFixture.verdicts.push('block');
      const budgetBody = {imageDataUrl:SAMPLE_DATA_URL,rightsConfirmed:true};
      const firstBudget = await callApi('/api/ai/upscale',{env:budgetEnv,cookie:userACookie,method:'POST',body:budgetBody});
      assert.equal(firstBudget.status,422);
      const budgetCalls = budgetFixture.calls.length;
      const capped = await callApi('/api/ai/upscale',{env:budgetEnv,cookie:userACookie,method:'POST',body:budgetBody});
      assert.equal(capped.status,429);
      assert.equal((await capped.json()).error,'safety_capacity_reached');
      assert.equal(budgetFixture.calls.length,budgetCalls);
      const budgetStatus = await (await callApi('/api/ai/status',{env:budgetEnv,cookie:userACookie})).json();
      assert.equal(budgetStatus.balance,3);
      assert.equal(budgetStatus.globalLimited,true);
      console.log('  [PASS] Cloud rights confirmation, prompt restrictions, missing key & moderation fail closed before generation');
    }

    // 11c. Output moderation blocks all unsafe outputs; Pro HD never chains blocked intermediate
    {
      for (const [tier, rejectAt, finalError, method] of [
        ['standard', 'output', 'content_policy_violation'],
        ['upscale', 'output', 'content_policy_violation'],
        ['pro_hd', 'intermediate', 'content_policy_violation'],
        ['pro_hd', 'hd-output', 'content_policy_violation'],
        ['standard', 'output', 'safety_unavailable'],
        ['standard', 'output', 'content_policy_violation', 'fal-flag'],
        ['pro_hd', 'intermediate', 'content_policy_violation', 'fal-flag'],
        ['pro_hd', 'hd-output', 'content_policy_violation', 'fal-flag'],
        ['pro_hd', 'hd-output', 'content_policy_violation', 'fal-422'],
      ]) {
        const env = makeAiEnv();
        const fixture = safetyFixtures.get(env);
        const reject = finalError === 'safety_unavailable' ? 'unavailable' : 'block';
        fixture.verdicts.push('allow', ...(rejectAt === 'hd-output' ? ['allow'] : []), ...(method ? [] : [reject]));
        let hdSubmits = 0;
        globalThis.fetch = async (url, init = {}) => {
          const u = String(url);
          const base = 'https://queue.fal.run/fal-ai/mock/requests/';
          const primary = (id) => Response.json({request_id:id,status_url:`${base}${id}/status`,response_url:`${base}${id}`});
          if (u.endsWith('/edit') || u.endsWith('/kontext')) return primary('initial');
          if (u.endsWith('/upscale/crisp')) {
            if (tier === 'pro_hd') {
              hdSubmits++;
              assert.equal(JSON.parse(init.body).image_url, SAMPLE_DATA_URL);
              return primary('hd');
            }
            return primary('initial');
          }
          if (u.endsWith('/status')) return Response.json({ status: 'COMPLETED' });
          if (u.endsWith('/initial')) return tier === 'upscale'
            ? Response.json({image:{url:'https://v3.fal.media/files/mod-first.png'}})
            : Response.json({images:[{url:'https://v3.fal.media/files/mod-first.png'}],has_nsfw_concepts:[method === 'fal-flag' && rejectAt !== 'hd-output']});
          if (u.endsWith('/hd')) {
            if (method === 'fal-422') return Response.json({ detail: [{ type:'content_policy_violation' }] }, { status: 422 });
            return Response.json({image:{url:'https://v3.fal.media/files/mod-hd.png'},has_nsfw_concepts:[method === 'fal-flag']});
          }
          if (u.endsWith('/mod-first.png')) return new Response(TINY_PNG_BYTES,{headers:{'Content-Type':'image/png'}});
          if (u.endsWith('/mod-hd.png')) return new Response(HD_PNG_BYTES,{headers:{'Content-Type':'image/png'}});
          throw new Error(`Unexpected mocked URL: ${u}`);
        };
        const submitted = await callApi(tier === 'upscale' ? '/api/ai/upscale' : '/api/ai/remove-watermark', {
          method:'POST', env, cookie:userACookie,
          body:{imageDataUrl:SAMPLE_DATA_URL, rightsConfirmed:true, ...(tier !== 'upscale' ? {tier} : {})},
        });
        assert.equal(submitted.status,202);
        const job = await submitted.json();
        let result = await (await callApi(`/api/ai/jobs/${job.jobId}`, {env,cookie:userACookie})).json();
        if (rejectAt === 'hd-output') {
          assert.equal(result.status,'ENHANCING_HD');
          result = await (await callApi(`/api/ai/jobs/${job.jobId}`, {env,cookie:userACookie})).json();
          assert.equal(hdSubmits,1);
        } else if (tier === 'pro_hd') {
          assert.equal(hdSubmits,0, 'Blocked intermediate cannot be sent to HD');
        }
        assert.equal(result.status,'FAILED', `${tier} ${rejectAt}`);
        assert.equal(result.error,finalError);
        assert.equal(result.imageUrl,undefined);
        assert.equal(result.refunded,true);
        assert.equal((await (await callApi('/api/ai/status',{env,cookie:userACookie})).json()).balance,3);
        const replay = await (await callApi(`/api/ai/jobs/${job.jobId}`,{env,cookie:userACookie})).json();
        assert.equal(replay.status,'FAILED');
        assert.equal(replay.imageUrl,undefined);
        const proxy = await callApi(`/api/ai/jobs/${job.jobId}/image`,{env,cookie:userACookie});
        assert.notEqual(proxy.status,200);
        assert.equal((await (await callApi('/api/ai/status',{env,cookie:userACookie})).json()).balance,3);
        const refunds=env.DB._db.prepare("SELECT delta FROM credit_ledger WHERE reason='refund'").all();
        assert.equal(refunds.length,1);
        assert.equal(refunds[0].delta,tier==='pro_hd'?3:1);
        if (method) assert.equal(fixture.calls.filter(c=>c.stage==='image').length, rejectAt==='hd-output'?2:1,
          'A provider policy veto must stop before sending flagged output to independent moderation');
      }
      console.log('  [PASS] Unsafe standard/upscale/intermediate/HD output and unavailable safety provider fail closed and refund exactly once');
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
      const env = makeAiEnv({ DB: legacyDb });
      globalThis.fetch = async () => Response.json({
        request_id: 'mig-1',
        status_url: 'https://queue.fal.run/fal-ai/flux-2/requests/mig-1/status',
        response_url: 'https://queue.fal.run/fal-ai/flux-2/requests/mig-1',
      });
      const res = await callApi('/api/ai/remove-watermark', {
        method: 'POST',
        env,
        cookie: userCCookie,
        body: { imageDataUrl: SAMPLE_DATA_URL, rightsConfirmed: true, tier: 'standard' },
      });
      assert.equal(res.status, 202);
      const old = await res.json();
      legacyDb._db.prepare("UPDATE ai_jobs SET status='COMPLETED',stage='completed',result_image_url=? WHERE id=?")
        .run('https://v3.fal.media/files/unreviewed-old.png',old.jobId);
      const oldStatus = await (await callApi(`/api/ai/jobs/${old.jobId}`,{env,cookie:userCCookie})).json();
      assert.equal(oldStatus.imageUrl,undefined,'Historical job without output verdict cannot be served');
      const legacyProxy = await callApi(`/api/ai/jobs/${old.jobId}/image`,{env,cookie:userCCookie});
      assert.notEqual(legacyProxy.status,200);
      console.log('  [PASS] Idempotent runtime migration upgrades legacy 0002 ai_jobs table and legacy unreviewed output stays blocked');
    }

    // 13. Payment credit pack catalog, graceful 503 when disconnected, and idempotent credit grant helper
    {
      const db = createMockD1();
      const envNoPay = { SESSION_SECRET: SECRET, DB: db };
      const payStatus = await (await callApi('/api/pay/status', { env: envNoPay })).json();
      assert.equal(payStatus.keysBound, false);
      assert.equal(payStatus.provider, 'waffo');
      assert.equal(payStatus.mode, 'test');
      assert.deepEqual(payStatus.packs, CREDIT_PACKS);

      const checkout503 = await callApi('/api/pay/checkout', {
        method: 'POST',
        env: envNoPay,
        cookie: userACookie,
        body: { packId: 'value' },
      });
      assert.equal(checkout503.status, 503);
      const checkoutJson = await checkout503.json();
      assert.equal(checkoutJson.error, 'payments_not_connected');

      // Direct helper adds value + starter packs idempotently
      const g0 = await grantPurchasedCredits(envNoPay, {
        userId: 'google-user-a',
        packId: 'value',
        paymentRefId: 'pay_test_value_001',
      });
      assert.equal(g0.applied, true);
      assert.equal(g0.credits, 150);
      assert.equal(g0.balance, 150);

      const g0Dup = await grantPurchasedCredits(envNoPay, {
        userId: 'google-user-a',
        packId: 'value',
        paymentRefId: 'pay_test_value_001',
      });
      assert.equal(g0Dup.applied, false);
      assert.equal(g0Dup.balance, 150);

      const g1 = await grantPurchasedCredits(envNoPay, {
        userId: 'google-user-a',
        packId: 'starter',
        paymentRefId: 'pay_test_starter_002',
      });
      assert.equal(g1.applied, true);
      assert.equal(g1.balance, 200);
      console.log('  [PASS] Payment credit packs (503 when disconnected + idempotent credit grant helper)');
    }

    // Exercise the real Worker router with a local-only database and synthetic events.
    {
      const worker = (await import('../worker.mjs')).default;
      const db = createMockD1();
      const env = { DB: db, NEXT_PUBLIC_SITE_URL: ORIGIN, SHIPSITE_ENVIRONMENT: 'production' };
      const send = (method, overrides={}, bindings=env, origin=ORIGIN) => worker.fetch(
        new Request(origin + '/api/_site/events', {
          method, headers: { Origin: origin, 'Content-Type':'application/json','X-Analytics-Consent':'allow-v1', ...overrides },
          ...(method === 'POST' ? {body:JSON.stringify({event:'task_complete',path:'/',props:{mode:'local',durationMs:24}})} : {}),
        }), bindings);
      for(const [headers,bindings,origin] of [
        [{'X-Analytics-Consent':''},env,ORIGIN],[{'X-Analytics-Consent':'deny-v1'},env,ORIGIN],
        [{'Sec-GPC':'1'},env,ORIGIN],[{DNT:'1'},env,ORIGIN],[{}, {...env,SHIPSITE_ENVIRONMENT:'preview'},ORIGIN],
        [{}, {...env,NEXT_PUBLIC_SITE_URL:'https://fixture.invalid'},ORIGIN],[{},env,'https://fixture.invalid'],
      ]) {
        assert.equal((await send('HEAD',headers,bindings,origin)).headers.get('X-Analytics-Consent'),null);
        assert.equal((await send('POST',headers,bindings,origin)).status,403);
      }
      assert.equal((await send('HEAD')).headers.get('X-Analytics-Consent'),'allow-v1');
      const normal=await send('POST');
      assert.equal(normal.status,200);assert.equal(normal.headers.get('X-Analytics-Plausible'),null);
      const opened=await send('POST',{}, {...env,ANALYTICS_PLAUSIBLE_ENABLED:'true'});
      assert.equal(opened.headers.get('X-Analytics-Plausible'),'enabled-v1');
      const aggregate=db._db.prepare("SELECT COUNT(*) n FROM shipsite_events WHERE props=? AND referrer=''").get('{"mode":"local"}');
      assert.equal(aggregate.n,2);assert.equal(db._db.prepare('SELECT COUNT(*) n FROM shipsite_events').get().n,2);
      console.log('  [PASS] Worker route applies deployment, consent and HTTP signals before storage; external test switch is explicit');
    }

    // 14. First-party funnel events endpoint persists into shipsite_events
    {
      const db = createMockD1();
      const envEvents = { SHIPSITE_ENVIRONMENT: 'production', NEXT_PUBLIC_SITE_URL: ORIGIN, DB: db };
      const consentHeaders = { 'X-Analytics-Consent': 'allow-v1' };

      const badMethod = await callApi('/api/_site/events', { method: 'GET', env: envEvents });
      assert.equal(badMethod.status, 405);

      const badEvent = await callApi('/api/_site/events', {
        method: 'POST',
        env: envEvents, extraHeaders: consentHeaders,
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
          env: envEvents, extraHeaders: consentHeaders,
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
      const markers = db._db.prepare('SELECT COUNT(*) n FROM analytics_event_retention').get();
      assert.equal(markers.n,5);
      db._db.prepare("INSERT INTO shipsite_events (id,event,path,props,referrer,created_at) VALUES('historic','page_view','/','{}','',?)").run(new Date(10000).toISOString());
      await runPrivacyRetention(envEvents,Date.now()+PRIVACY_RETENTION_MS+100);
      assert.equal(db._db.prepare('SELECT COUNT(*) n FROM shipsite_events').get().n,1);
      assert.equal(db._db.prepare('SELECT id FROM shipsite_events').get().id,'historic');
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
