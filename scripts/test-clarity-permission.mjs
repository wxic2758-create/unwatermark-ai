import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.mjs';

const url = 'https://dewatermarknow.com/api/clarity-permission';

async function check(headers, expected, env = 'production', address = url) {
  const req = new Request(address, { method: 'HEAD', headers });
  const res = await worker.fetch(req, { SHIPSITE_ENVIRONMENT: env });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('X-Clarity-Allowed'), expected ? '1' : null);
  assert.match(res.headers.get('Cache-Control'), /no-store/);
  assert.equal(res.headers.get('Set-Cookie'), null);
  assert.equal(res.body, null);
}

test('Clarity preflight is restricted to the production site', async () => {
  await check({}, true);
  await check({}, false, 'preview');
  await check({}, false, 'production', 'https://preview.example.org/api/clarity-permission');
});

test('privacy headers and authenticated sessions override local preferences', async () => {
  await check({ 'Sec-GPC': '1' }, false);
  await check({ DNT: '1' }, false);
  await check({ Cookie: 'other=yes; shipsite_session=demo' }, false);
  await check({ Cookie: 'shipsite_session_hint=1' }, false);
});

test('only eligible regions permit a cookieless first visit by default', async () => {
  for (const [country, expected] of [['US','default'],['DE','consent'],['GB','consent'],['CH','consent'],[undefined,'consent']]) {
    const request = Object.assign(new Request(url,{method:'HEAD'}),{cf:{country}});
    const response = await worker.fetch(request,{SHIPSITE_ENVIRONMENT:'production'});
    assert.equal(response.headers.get('X-Clarity-Region'),expected);
  }
});
