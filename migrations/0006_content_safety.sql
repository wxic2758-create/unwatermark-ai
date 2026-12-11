-- Durable evidence of automated screening; no uploaded image, prompt text,
-- data URL, or raw provider response is retained in these records.
CREATE TABLE IF NOT EXISTS ai_safety_checks (
  job_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  sha256 TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  provider_request_id TEXT,
  reason_code TEXT NOT NULL,
  categories_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (job_id, stage)
);
CREATE INDEX IF NOT EXISTS idx_ai_safety_checks_user_created
  ON ai_safety_checks (user_id, created_at DESC);

-- Operator-managed restrictions; an automated label alone does not add rows.
CREATE TABLE IF NOT EXISTS ai_safety_restrictions (
  user_id TEXT PRIMARY KEY,
  reason_code TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Keep the external moderation budget bounded even for refunded requests.
CREATE TABLE IF NOT EXISTS ai_safety_daily (
  day_utc TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0
);
