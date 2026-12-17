import test from 'node:test';
import { strict as assert } from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { checkout, firstUse, settled, project } from '../backend/conversion.mjs';
import { cleanEvent, productionOrigin, consentHeader, consentValue } from '../lib/analytics-policy.mjs';

test('attribution, opt-in, probe, protected financial events and replay', async () => {
  const raw = new DatabaseSync(':memory:');
  raw.exec(readFileSync('migrations/0004_events.sql','utf8'));
  raw.exec("INSERT INTO shipsite_events(id,event,path,created_at) VALUES('old','page_view','/','2026-01-01')");
  raw.exec(readFileSync('migrations/0010_conversion.sql','utf8'));
  raw.exec("CREATE TABLE payment_orders(id,mode,user_id,status,pack_id,created_at);CREATE TABLE waffo_settlements(local_id,mode,charged_cents,refunded_cents);");
  raw.exec("INSERT INTO payment_orders VALUES ('abc','prod','private','paid','value','2020'); INSERT INTO waffo_settlements VALUES('abc','prod',1499,0);");
  const db = {
    prepare(sql) { const q=raw.prepare(sql); let args=[]; return {
      bind(...v){args=v; return this}, run:async()=>q.run(...args), first:async()=>q.get(...args)
    }},
    async batch(q){raw.exec('BEGIN'); try {for(const x of q) await x.run(); raw.exec('COMMIT')}catch(e){raw.exec('ROLLBACK');throw e}}
  };
  const env={DB:db,SHIPSITE_ENVIRONMENT:'production',NEXT_PUBLIC_SITE_URL:productionOrigin};
  const req = headers => new Request(productionOrigin,{headers});
  const h = {[consentHeader]:consentValue};
  const count = () => raw.prepare('SELECT COUNT(*) n FROM shipsite_events WHERE shipsite_project_id=?').get(project).n;
  for(const headers of [{},{...h,DNT:'1'},{...h,'Sec-GPC':'1'}]) await checkout(req(headers),env,'prod','x','value');
  await checkout(req(h),env,'test','x','value');
  assert.equal(count(),0);
  assert.equal(cleanEvent({event:'purchase',path:'/'}),null);
  for(const name of ['paywall_shown','cta_click']) assert.ok(cleanEvent({event:name,path:'/pricing/',props:{pack:'value'}}));
  for(let i=0;i<2;i++)await checkout(req({...h,'x-shipsite-probe':'1'}),env,'prod','abc','value');
  assert.equal(count(),1);
  raw.exec("INSERT INTO shipsite_events(id,event,path,created_at) VALUES('new','purchase','/api/pay/webhook','2026-01-02')");
  await settled(db,'prod','abc','value','new','2026-01-02');
  assert.equal(count(),2);
  for(let i=0;i<2;i++) await firstUse(req(h),env,{credits_cost:2,created_at:'2099'},'private');
  assert.equal(count(),3);
  assert.equal(raw.prepare("SELECT json_extract(props,'$.probe') p FROM shipsite_events WHERE name='purchase'").get().p,1);
  assert.equal(raw.prepare("SELECT shipsite_project_id p FROM shipsite_events WHERE id='old'").get().p,null);
});
