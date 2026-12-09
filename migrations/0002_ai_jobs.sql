CREATE TABLE IF NOT EXISTS ai_usage_daily (
  user_id TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day_utc)
);

CREATE TABLE IF NOT EXISTS ai_usage_global (
  day_utc TEXT PRIMARY KEY,
  used_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_jobs (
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

CREATE INDEX IF NOT EXISTS idx_ai_jobs_user_created ON ai_jobs (user_id, created_at DESC);
