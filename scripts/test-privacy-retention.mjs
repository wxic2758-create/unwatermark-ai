import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { parse } from 'smol-toml';
import {
  PRIVACY_RETENTION_MS,
  ensurePrivacyRetention,
  prepareMediaLifecycleRecord,
  prepareAnalyticsRetentionRecord,
  isMediaExpired,
  runPrivacyRetention,
} from '../backend/privacy-retention.mjs';

// Entirely local, in-memory SQLite fixture. No Cloudflare or provider calls.
function createMockD1() {
  const db = new DatabaseSync(':memory:');
  const DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      const runner = {
        bind(...values) { args = values; return runner; },
        async run() { return { success: true, meta: stmt.run(...args) }; },
        async first() { return stmt.get(...args) ?? null; },
      };
      return runner;
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, env: { DB } };
}

const createdAt = Date.parse('2026-12-11T02:00:00Z');
const cutoff = createdAt + PRIVACY_RETENTION_MS;
const iso = (ms) => new Date(ms).toISOString();
const fixtureUrl = 'https://fixture.invalid/synthetic-image';

function createTables(db) {
  for (const migration of ['0002_ai_jobs.sql','0003_credits.sql','0004_events.sql','0006_content_safety.sql']) {
    db.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
  }
  // These columns are ensured at runtime by ensureAiTables(); the legacy
  // initial migration intentionally predates multi-stage HD support.
  const columns = new Set(db.prepare('PRAGMA table_info(ai_jobs)').all().map(r=>r.name));
  for (const [name,def] of [
    ['tier',"TEXT NOT NULL DEFAULT 'standard'"], ['credits_cost','INTEGER NOT NULL DEFAULT 1'],
    ['stage',"TEXT NOT NULL DEFAULT 'removing'"], ['upscale_request_id','TEXT'],
    ['upscale_status_url','TEXT'], ['upscale_response_url','TEXT'],
    ['hd_fallback','INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE ai_jobs ADD COLUMN ${name} ${def}`);
  }
}

function jobInsert(env, id, at, status='COMPLETED', refunded=0) {
  return env.DB.prepare(`INSERT INTO ai_jobs(id,user_id,model,tier,credits_cost,stage,fal_request_id,status_url,response_url,upscale_request_id,upscale_status_url,upscale_response_url,result_image_url,hd_fallback,status,error,refunded,created_at,updated_at)
    VALUES(?, 'fixture-account','fixture-model','pro_hd',3,'fixture-stage','fixture-request',?,?, 'fixture-upscale-request',?,?,?,0,?,'fixture-code',?,?,?)`)
    .bind(id,fixtureUrl,fixtureUrl,fixtureUrl,fixtureUrl,fixtureUrl,status,refunded,iso(at),iso(at));
}

function eventInsert(env,id,at,event='page_view') {
  return env.DB.prepare("INSERT INTO shipsite_events(id,event,path,props,referrer,created_at) VALUES(?,?, '/', '{}','',?)")
    .bind(id,event,iso(at));
}

async function newJob(env, id, at, status, refunded) {
  return env.DB.batch([jobInsert(env,id,at,status,refunded),prepareMediaLifecycleRecord(env,id,iso(at))]);
}

async function newEvent(env, id, at, event) {
  return env.DB.batch([eventInsert(env,id,at,event),prepareAnalyticsRetentionRecord(env,id,iso(at))]);
}

test('runtime and migration schema are compatible and migration does not backfill',async()=>{
  const {db,env}=createMockD1();
  try {
    createTables(db);
    await jobInsert(env,'legacy-job',createdAt-100000).run();
    await eventInsert(env,'legacy-event',createdAt-100000).run();
    db.exec(readFileSync(new URL('../migrations/0008_privacy_retention.sql',import.meta.url),'utf8'));
    await ensurePrivacyRetention(env);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_media_retention').get().n,0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM analytics_event_retention').get().n,0);
    assert.equal(await isMediaExpired(env,'legacy-job',cutoff),false);
    assert.deepEqual(await runPrivacyRetention(env,cutoff),{deletedEvents:0,purgedMedia:0});
    assert.equal(db.prepare('SELECT result_image_url FROM ai_jobs WHERE id=?').get('legacy-job').result_image_url,fixtureUrl);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM shipsite_events').get().n,1);
  } finally { db.close(); }
});

test('exact 24h expiry, fail closed, and batch marker failure rolls back insertion',async()=>{
  const {db,env}=createMockD1();
  try {
    createTables(db);
    await ensurePrivacyRetention(env);
    await newJob(env,'current-job',createdAt);
    assert.equal(await isMediaExpired(env,'current-job',cutoff-1),false);
    assert.equal(await isMediaExpired(env,'current-job',cutoff),true);
    assert.equal(await isMediaExpired(env,'historic-untracked',cutoff),false);
    assert.throws(()=>prepareMediaLifecycleRecord(env,'bad-id','invalid-date'),/invalid_retention_timestamp/);
    assert.throws(()=>prepareAnalyticsRetentionRecord(env,'contains space',createdAt),/invalid_retention_id/);
    await assert.rejects(env.DB.batch([
      eventInsert(env,'orphan-event',createdAt),
      prepareMediaLifecycleRecord(env,'current-job',cutoff),
    ]));
    assert.equal(db.prepare('SELECT COUNT(*) n FROM shipsite_events').get().n,0);
    assert.equal(db.prepare('SELECT expires_at FROM ai_media_retention WHERE job_id=?').get('current-job').expires_at,cutoff);
    await assert.rejects(isMediaExpired({DB:{prepare(){throw new Error('unavailable');}}},'current-job',cutoff));
  } finally { db.close(); }
});

test('hourly cleanup acts only on expired prospective terminal job URLs and event rows',async()=>{
  const {db,env}=createMockD1();
  try {
    createTables(db);
    await ensurePrivacyRetention(env);
    await jobInsert(env,'legacy-job',createdAt-1).run();
    await eventInsert(env,'legacy-event',createdAt-1).run();
    await newJob(env,'completed',createdAt,'COMPLETED');
    await newJob(env,'failed-refunded',createdAt,'FAILED',1);
    await newJob(env,'cancelled-refunded',createdAt,'CANCELLED',1);
    await newJob(env,'failed-unrefunded',createdAt,'FAILED',0);
    await newJob(env,'running',createdAt,'IN_PROGRESS',0);
    await newJob(env,'fresh',createdAt+1,'COMPLETED');
    await newEvent(env,'expired-general',createdAt,'page_view');
    await newEvent(env,'expired-checkout',createdAt,'checkout_started');
    await newEvent(env,'fresh-checkout',createdAt+1,'checkout_started');
    // Audit and payment records remain diagnostic evidence; no media or event
    // retention operation may delete or rewrite them.
    db.prepare("INSERT INTO credit_ledger(id,user_id,delta,reason,ref_id,created_at) VALUES('ledger-fixture','fixture-account',3,'refund','failed-refunded',?)").run(iso(createdAt));
    db.prepare("INSERT INTO ai_safety_checks(job_id,stage,user_id,action,provider,model,reason_code,created_at,updated_at) VALUES('completed','output','fixture-account','allow','fixture-provider','fixture-model','allowed',?,?)").run(iso(createdAt),iso(createdAt));
    assert.deepEqual(await runPrivacyRetention(env,cutoff-1),{deletedEvents:0,purgedMedia:0});
    assert.deepEqual(await runPrivacyRetention(env,cutoff),{deletedEvents:2,purgedMedia:3});
    const row=id=>db.prepare('SELECT * FROM ai_jobs WHERE id=?').get(id);
    for (const id of ['completed','failed-refunded','cancelled-refunded']) {
      const job=row(id);
      assert.equal(job.result_image_url,null);
      assert.equal(job.status_url,'');
      assert.equal(job.response_url,'');
      assert.equal(job.upscale_status_url,null);
      assert.equal(job.upscale_response_url,null);
      assert.equal(job.fal_request_id,'fixture-request');
      assert.equal(job.upscale_request_id,'fixture-upscale-request');
      assert.equal(job.error,'fixture-code');
      assert.equal(job.updated_at,iso(createdAt));
      assert.equal(db.prepare('SELECT purged_at FROM ai_media_retention WHERE job_id=?').get(id).purged_at,cutoff);
      assert.equal(await isMediaExpired(env,id,cutoff),true);
    }
    assert.equal(row('completed').status,'COMPLETED');
    assert.equal(row('failed-refunded').refunded,1);
    for (const id of ['legacy-job','failed-unrefunded','running','fresh']) assert.equal(row(id).result_image_url,fixtureUrl);
    assert.deepEqual(db.prepare('SELECT id FROM shipsite_events ORDER BY id').all().map(r=>r.id),['fresh-checkout','legacy-event']);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM analytics_event_retention').get().n,1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_safety_checks').get().n,1);
    assert.equal(db.prepare('SELECT delta FROM credit_ledger WHERE id=?').get('ledger-fixture').delta,3);
    assert.deepEqual(await runPrivacyRetention(env,cutoff),{deletedEvents:0,purgedMedia:0});
    db.prepare("UPDATE ai_jobs SET status='FAILED',refunded=1 WHERE id IN ('running','failed-unrefunded')").run();
    assert.deepEqual(await runPrivacyRetention(env,cutoff+1),{deletedEvents:1,purgedMedia:3});
    assert.equal(row('running').result_image_url,null);
    assert.equal(row('failed-unrefunded').result_image_url,null);
    assert.equal(row('legacy-job').result_image_url,fixtureUrl);
  } finally { db.close(); }
});

test('bounded multiple batches preserve exact candidate sets and fresh rows',async()=>{
  const {db,env}=createMockD1();
  try {
    createTables(db);
    await ensurePrivacyRetention(env);
    for (let i=0;i<503;i++) {
      await newJob(env,`job-${i}`,createdAt);
      await newEvent(env,`event-${i}`,createdAt);
    }
    await newJob(env,'job-fresh',createdAt+1);
    await newEvent(env,'event-fresh',createdAt+1);
    assert.deepEqual(await runPrivacyRetention(env,cutoff),{deletedEvents:503,purgedMedia:503});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_jobs WHERE result_image_url IS NOT NULL').get().n,1);
    assert.deepEqual(db.prepare('SELECT id FROM shipsite_events').all().map(r=>r.id),['event-fresh']);
  } finally { db.close(); }
});

test('fresh databases without job/event tables are safe and both environments run hourly',async()=>{
  const {db,env}=createMockD1();
  try {
    assert.deepEqual(await runPrivacyRetention(env,cutoff),{deletedEvents:0,purgedMedia:0});
    const config=parse(readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8'));
    assert.deepEqual(config.env.preview.triggers.crons,['0 * * * *']);
    assert.deepEqual(config.env.production.triggers.crons,['0 * * * *']);
  } finally { db.close(); }
});
