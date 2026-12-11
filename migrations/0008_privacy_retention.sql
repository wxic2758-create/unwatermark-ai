-- Prospective only: do NOT backfill existing jobs or events. These markers
-- are inserted in the same D1 batch as each new job/event after this release.
CREATE TABLE IF NOT EXISTS ai_media_retention (
  job_id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL CHECK(expires_at > 0),
  purged_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ai_media_retention_due ON ai_media_retention(expires_at, job_id) WHERE purged_at IS NULL;

CREATE TABLE IF NOT EXISTS analytics_event_retention (
  event_id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL CHECK(expires_at > 0)
);
CREATE INDEX IF NOT EXISTS idx_analytics_event_retention_due ON analytics_event_retention(expires_at, event_id);
