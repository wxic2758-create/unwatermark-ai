-- Keep legacy event, created_at and retention records. Only new rows have attribution.
ALTER TABLE shipsite_events ADD COLUMN name TEXT;
ALTER TABLE shipsite_events ADD COLUMN occurred_at TEXT;
ALTER TABLE shipsite_events ADD COLUMN sid TEXT NOT NULL DEFAULT '';
ALTER TABLE shipsite_events ADD COLUMN shipsite_project_id TEXT;
CREATE INDEX IF NOT EXISTS idx_conversion_project_time ON shipsite_events(shipsite_project_id,occurred_at);
