import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { campaignProps, cleanEvent, clientEventAllowed, publicPath, referrerDomain } from '../lib/analytics-policy.mjs';
import { summarize } from './analytics-summary.mjs';

const config = JSON.parse(readFileSync(new URL('../lib/site-config.json', import.meta.url)));
const selected = { event: 'image_selected', path: '/', props: { workspace: 'single', mode: 'local', source: 'picker', format: 'png' } };
test('public routes and bounded campaign vocabulary', () => {
  for (const route of config.routes) assert.equal(publicPath(route.path), route.path);
  assert.equal(publicPath('/pricing?code=fixture#label'), '/pricing/');
  for (const path of ['', '#fragment', '/fixture', '//fixture.invalid/', '/api/auth/me']) assert.equal(publicPath(path), null);
  assert.deepEqual(campaignProps('?utm_source=google&utm_medium=cpc&code=label&access_token=label&refresh_token=label&session_token=label&email=label'), {utm_source:'google',utm_medium:'cpc'});
  for (const search of ['?utm_source=label','?utm_medium='+'x'.repeat(100),'?utm_source=google&utm_source=bing']) assert.deepEqual(campaignProps(search),{});
});
test('referrers reduce to a finite public domain or empty', () => {
  assert.equal(referrerDomain('https://www.google.com/path?code=fixture#label'),'www.google.com');
  for (const ref of ['https://user@www.google.com/','http://localhost/','https://192.168.0.1/','https://example.invalid/private','label']) assert.equal(referrerDomain(ref),'');
});
test('server-only vocabulary is absent from public validator', () => {
  for (const name of ['purchase','refund','checkout_started','login_complete','signup','unknown']) assert.equal(clientEventAllowed(name), false);
});
test('unknown or malformed fields fail closed before storage or mirroring', () => {
  for (const key of ['photo','filename','mask','token','unknown']) {
    assert.equal(cleanEvent({...selected, props:{...selected.props,[key]:'fixture'}}),null);
    assert.equal(cleanEvent({...selected,[key]:'fixture'}),null);
  }
  for (const value of [true, [], {}, 'x'.repeat(4096)]) assert.equal(cleanEvent({...selected,props:{...selected.props,format:value}}),null);
  assert.equal(cleanEvent({...selected, props: {}}), null);
  const view=cleanEvent({event:'page_view',path:'/pricing?code=test',props:{path:'/pricing/#marker',entrance:true}});
  assert.deepEqual(view,{event:'page_view',path:'/pricing/',props:{path:'/pricing/',entrance:true},referrer:''});
});
test('four new event contracts', () => {
  for(const [event,props] of [[selected.event,selected.props],['mode_selected',{mode:'ai_pro_hd'}],
    ['repair_failed',{workspace:'single',mode:'ai_standard',reason:'moderation'}],
    ['export_requested',{workspace:'single',mode:'local',format:'jpeg'}]]) {
    assert.deepEqual(cleanEvent({event,path:'/',props}),{event,path:'/',props,referrer:''});
  }
});
test('aggregate suppresses small cells, rejects mixed and incomplete periods, exposes no rows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE shipsite_events (event TEXT, props TEXT, created_at TEXT)');
    const insert=db.prepare('INSERT INTO shipsite_events VALUES (?,?,?)');
    for(let i=0;i<6;i++) insert.run(selected.event,JSON.stringify(selected.props),'2025-02-06T12:00:00.000Z');
    insert.run('page_view','{}','2025-02-05T00:00:00.000Z');
    const report=summarize(db,7,'2025-02-08','2025-01-01','2025-01-02');
    assert.equal(report.counts.length,1);
    assert.deepEqual({...report.counts[0]},{event:'image_selected',workspace:'single',category:'non_sample',mode:'local',event_count:6});
    assert.equal(report.confirmedPurchases,null);
    assert.throws(()=>summarize(db,28,'2025-02-08','2025-01-30','2025-02-01'));
    assert.throws(()=>summarize(db,7,'2099-02-08','2025-01-01','2025-01-02'));
  } finally { db.close(); }
});
