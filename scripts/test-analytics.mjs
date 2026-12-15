import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { campaignProps, cleanEvent, clientEventAllowed, publicPath, referralSource } from '../lib/analytics-policy.mjs';
import { summarize } from './analytics-summary.mjs';

const config = JSON.parse(readFileSync(new URL('../lib/site-config.json', import.meta.url)));
const selected = { event: 'image_selected', path: '/', props: { workspace: 'single', mode: 'local', source: 'picker', format: 'png' } };
test('batch review only accepts existing on-device workspace events and page views', () => {
  const path='/batch/';
  const props={...selected.props,workspace:'batch'};
  assert.deepEqual(cleanEvent({...selected,path,props}).props,props);
  assert.ok(cleanEvent({event:'page_view',path,props:{entrance:true}}));
  assert.equal(cleanEvent({...selected,path}),null);
  for (const extra of [{mode:'ai_standard'},{fileName:'private.png'},{source:'paste'}]) {
    assert.equal(cleanEvent({...selected,path,props:{...props,...extra}}),null);
  }
});
test('public routes and bounded campaign vocabulary', () => {
  for (const route of config.routes) assert.equal(publicPath(route.path), route.path);
  assert.equal(publicPath('/pricing?code=fixture#label'), '/pricing/');
  for (const path of ['', '#fragment', '/fixture', '//fixture.invalid/', '/api/auth/me']) assert.equal(publicPath(path), null);
  assert.deepEqual(campaignProps('?utm_source=google&utm_medium=cpc&code=label&access_token=label&refresh_token=label&session_token=label&email=label'), {utm_source:'google',utm_medium:'cpc'});
  for (const search of ['?utm_source=label','?utm_medium='+'x'.repeat(100),'?utm_source=google&utm_source=bing']) assert.deepEqual(campaignProps(search),{});
});
test('referrers reduce to a finite public domain or empty', () => {
  assert.equal(referralSource('https://www.google.com/path?code=fixture#label'),'google');
  for (const ref of ['https://user@www.google.com/','http://localhost/','https://192.168.0.1/','https://example.invalid/private','label']) assert.equal(referralSource(ref),'unknown');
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
  assert.deepEqual(view,{event:'page_view',path:'/pricing/',props:{path:'/pricing/',entrance:true},referrer:'unknown'});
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

test('exact HTTPS sources have finite labels and apply only to entry events', () => {
  const hosts = {
    'dewatermarknow.com':'self','www.google.com':'google','bing.com':'bing','duckduckgo.com':'duckduckgo',
    'chatgpt.com':'chatgpt','www.perplexity.ai':'perplexity','claude.ai':'claude','gemini.google.com':'gemini',
    'copilot.microsoft.com':'copilot','copilot.com':'copilot','www.producthunt.com':'producthunt',
    'www.reddit.com':'reddit','news.ycombinator.com':'hacker_news','alternativeto.net':'alternativeto',
  };
  for (const [host,label] of Object.entries(hosts)) {
    assert.equal(referralSource('https://'+host+'/fixture?q=label#fragment'),label);
    assert.equal(cleanEvent({...selected,referrer:label}),null);
  }
  for (const ref of ['http://chatgpt.com','https://chatgpt.com.example.invalid','https://copilot.com:1234',
    'https://user@claude.ai','https://www.google.com/'+'x'.repeat(2048)]) assert.equal(referralSource(ref),'unknown');
  assert.deepEqual(campaignProps('?utm_source=chatgpt.com'),{utm_source:'chatgpt'});
  for (const hint of ['chatgpt.com.evil','chatgpt.com/private','chatgpt.com&utm_source=chatgpt.com']) {
    assert.deepEqual(campaignProps('?utm_source='+hint),{});
  }
  assert.equal(cleanEvent({event:'page_view',path:'/',props:{utm_source:'chatgpt.com'}}),null);
});
test('validated legacy metrics are dropped and contradictory combinations fail closed', () => {
  const check=(event,props)=>cleanEvent({event,path:'/',props});
  for(const [event,props,wanted] of [
    ['task_start',{mode:'local',selectedPixels:10},{mode:'local'}],
    ['task_complete',{mode:'local',durationMs:10},{mode:'local'}],
    ['export',{format:'png',width:200,height:100},{format:'png'}],
  ]) assert.deepEqual(check(event,props).props,wanted);
  for(const [event,props] of [
    ['checkout',{pack:'pro',priceUsd:4.99}],['checkout',{pack:'value',credits:50}],
    ['task_start',{mode:'local',tier:'pro_hd'}],['task_complete',{mode:'ai_standard',workspace:'batch'}],
    ['task_complete',{mode:'ai_standard',hdFallback:true}],['image_selected',{...selected.props,workspace:'batch',source:'paste'}],
    ['export_requested',{workspace:'batch',mode:'local',format:'png'}],['task_start',{mode:'local',selectedPixels:'10'}],
  ]) assert.equal(check(event,props),null);
});
test('repair failure combinations reflect actual preparation and terminal paths',()=>{
  const accepts=(workspace,mode,reason)=>Boolean(cleanEvent({event:'repair_failed',path:'/',props:{workspace,mode,reason}}));
  for(const workspace of ['single','batch']){
    assert.ok(accepts(workspace,'local','local'));
    for(const reason of ['cloud','expired','moderation'])assert.equal(accepts(workspace,'local',reason),false);
  }
  for(const mode of ['ai_standard','ai_pro_hd','ai_upscale']){
    // Client-side preparation can fail before a cloud submission.
    for(const reason of ['local','cloud','expired','moderation']){
      assert.ok(accepts('single',mode,reason));
      assert.equal(accepts('batch',mode,reason),false);
    }
  }
});
test('external allowlist constructs only six independent projections', async () => {
  const { plausibleEvent }=await import('../lib/analytics-external.mjs');
  const base={domain:'dewatermarknow.com',url:'https://dewatermarknow.com/'};
  for(const [event,props,expected] of [
    ['page_view',{utm_source:'claude'},{name:'pageview'}],
    ['image_selected',selected.props,{name:'image_selected',props:{workspace:'single',source:'non_sample'}}],
    ['task_start',{workspace:'single',mode:'ai_standard',tier:'standard'},{name:'task_start',props:{workspace:'single',mode:'cloud'}}],
    ['task_complete',{workspace:'batch',mode:'local'},{name:'task_complete',props:{workspace:'batch',mode:'local'}}],
    ['export_requested',{workspace:'single',mode:'ai_upscale',format:'jpeg'},{name:'export_requested',props:{workspace:'single',format:'jpeg'}}],
    ['checkout',{pack:'starter',priceUsd:4.99,credits:50},{name:'checkout'}],
  ]) {
    const input={event,path:'/',props};
    assert.equal(plausibleEvent(input,false),null);
    assert.deepEqual(plausibleEvent(input,true),{...base,...expected});
  }
  for(const [event,props] of [['repair_failed',{workspace:'single',mode:'ai_standard',reason:'moderation'}],
    ['export',{format:'png'}],['mode_selected',{mode:'local'}],['upgrade_click',{source:'account_menu'}]]) {
    assert.equal(plausibleEvent({event,path:'/',props},true),null);
  }
});
test('short windows have half-open UTC bounds and suppress small cells',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE shipsite_events (event TEXT,props TEXT,created_at TEXT)');
    const insert=db.prepare("INSERT INTO shipsite_events VALUES ('page_view','{}',?)");
    for(const hour of ['00','06','12','18']) for(let i=0;i<5;i++) insert.run('2025-03-01T'+hour+':00:00.000Z');
    insert.run('2025-03-02T00:00:00.000Z');
    for(const h of [6,12,24]){
      const out=summarize(db,h+'h','2025-03-02T00:00:00.000Z','2025-02-01','2025-02-02');
      assert.equal(out.counts[0].event_count,5*h/6);assert.equal(out.fullWindowTotal,null);assert.equal(out.signupRate,null);
    }
  }finally{db.close();}
});
