CREATE TABLE IF NOT EXISTS credit_wallets (
  user_id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0,
  signup_granted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_created ON credit_ledger (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_reason_ref ON credit_ledger (reason, ref_id) WHERE ref_id IS NOT NULL;

ALTER TABLE ai_jobs ADD COLUMN tier TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE ai_jobs ADD COLUMN credits_cost INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_jobs ADD COLUMN stage TEXT NOT NULL DEFAULT 'removing';
ALTER TABLE ai_jobs ADD COLUMN upscale_request_id TEXT;
ALTER TABLE ai_jobs ADD COLUMN upscale_status_url TEXT;
ALTER TABLE ai_jobs ADD COLUMN upscale_response_url TEXT;
ALTER TABLE ai_jobs ADD COLUMN hd_fallback INTEGER NOT NULL DEFAULT 0;
