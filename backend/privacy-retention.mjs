// Prospective 24-hour retention. Tracking rows are created atomically with
// new job/event records, never backfilled. Earlier data is not in scope.
// The service denies new media access at expiry; the hourly scheduled sweep
// removes expired terminal job URL references and analytics rows. Unsettled
// jobs remain intact for authenticated polling/refunds before terminal cleanup.
// This does not assert physical deletion of provider storage or D1 backups.

export const PRIVACY_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_BATCHES = 20;
const BATCH_SIZE = 500;
const ensured = new WeakMap();
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS ai_media_retention (job_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL CHECK(expires_at > 0), purged_at INTEGER)",
  "CREATE INDEX IF NOT EXISTS idx_ai_media_retention_due ON ai_media_retention(expires_at, job_id) WHERE purged_at IS NULL",
  "CREATE TABLE IF NOT EXISTS analytics_event_retention (event_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL CHECK(expires_at > 0))",
  "CREATE INDEX IF NOT EXISTS idx_analytics_event_retention_due ON analytics_event_retention(expires_at, event_id)",
];

function database(env) {
  if (!env?.DB) throw new Error("storage_unavailable");
  return env.DB;
}

function timestamp(value) {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error("invalid_retention_timestamp");
  return ms;
}

function expiresAt(createdAt) {
  const expiration = timestamp(createdAt) + PRIVACY_RETENTION_MS;
  if (!Number.isSafeInteger(expiration)) throw new Error("invalid_retention_timestamp");
  return expiration;
}

function validateId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error("invalid_retention_id");
  return id;
}

export async function ensurePrivacyRetention(env) {
  const db = database(env);
  let ready = ensured.get(db);
  if (!ready) {
    ready = (async () => {
      for (const sql of SCHEMA) await db.prepare(sql).run();
    })();
    ensured.set(db, ready);
  }
  try {
    await ready;
  } catch (error) {
    ensured.delete(db);
    throw error;
  }
}

// Return bound statements for the caller's atomic batch alongside the job
// or analytics insert. Never INSERT OR REPLACE: a replay cannot extend TTL.
export function prepareMediaLifecycleRecord(env, jobId, createdAt) {
  return database(env).prepare(
    "INSERT INTO ai_media_retention(job_id,expires_at,purged_at) VALUES(?,?,NULL)",
  ).bind(validateId(jobId), expiresAt(createdAt));
}

export function prepareAnalyticsRetentionRecord(env, eventId, createdAt) {
  return database(env).prepare(
    "INSERT INTO analytics_event_retention(event_id,expires_at) VALUES(?,?)",
  ).bind(validateId(eventId), expiresAt(createdAt));
}

export async function isMediaExpired(env, jobId, now = Date.now()) {
  await ensurePrivacyRetention(env);
  const row = await database(env).prepare(
    "SELECT expires_at,purged_at FROM ai_media_retention WHERE job_id=?",
  ).bind(validateId(jobId)).first();
  if (!row) return false; // Pre-existing job: prospective policy only.
  if (!Number.isSafeInteger(row.expires_at) || row.expires_at <= 0) throw new Error("invalid_retention_record");
  return row.purged_at != null || row.expires_at <= timestamp(now);
}

// The same ordered candidate set is used by both statements in a single D1
// transaction. It is unaffected by clearing URL fields or removing events.
const DUE_EVENTS = "SELECT event_id FROM analytics_event_retention WHERE expires_at<=? ORDER BY expires_at,event_id LIMIT ?";
const DUE_TERMINAL_MEDIA = "SELECT r.job_id FROM ai_media_retention r JOIN ai_jobs j ON j.id=r.job_id WHERE r.expires_at<=? AND r.purged_at IS NULL AND (j.status='COMPLETED' OR (j.status IN ('FAILED','CANCELLED') AND j.refunded=1)) ORDER BY r.expires_at,r.job_id LIMIT ?";

function changes(result) {
  return Number(result?.meta?.changes ?? 0);
}

export async function runPrivacyRetention(env, now = Date.now()) {
  await ensurePrivacyRetention(env);
  const db = database(env);
  const cutoff = timestamp(now);
  let deletedEvents = 0;
  let purgedMedia = 0;
  // An empty fresh environment may not yet have the caller's runtime
  // tables. Skip the join/delete unless a prospective marker is due.
  const hasDueEvents = await db.prepare("SELECT 1 FROM analytics_event_retention WHERE expires_at<=? LIMIT 1").bind(cutoff).first();
  if (hasDueEvents) {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const [deleted, marker] = await db.batch([
        db.prepare(`DELETE FROM shipsite_events WHERE id IN (${DUE_EVENTS})`).bind(cutoff, BATCH_SIZE),
        db.prepare(`DELETE FROM analytics_event_retention WHERE event_id IN (${DUE_EVENTS})`).bind(cutoff, BATCH_SIZE),
      ]);
      deletedEvents += changes(deleted);
      if (changes(marker) < BATCH_SIZE) break;
    }
  }
  const hasDueMedia = await db.prepare("SELECT 1 FROM ai_media_retention WHERE expires_at<=? AND purged_at IS NULL LIMIT 1").bind(cutoff).first();
  if (hasDueMedia) {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const [, marker] = await db.batch([
        db.prepare(`UPDATE ai_jobs SET result_image_url=NULL,status_url='',response_url='',upscale_status_url=NULL,upscale_response_url=NULL WHERE id IN (${DUE_TERMINAL_MEDIA})`).bind(cutoff, BATCH_SIZE),
        db.prepare(`UPDATE ai_media_retention SET purged_at=? WHERE job_id IN (${DUE_TERMINAL_MEDIA})`).bind(cutoff, cutoff, BATCH_SIZE),
      ]);
      purgedMedia += changes(marker);
      if (changes(marker) < BATCH_SIZE) break;
    }
  }
  // Return only counts; never log job IDs, account IDs, URLs or event payloads.
  return { deletedEvents, purgedMedia };
}
