CREATE TABLE IF NOT EXISTS waffo_store_config (
  mode TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  webhook_id TEXT,
  products_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_orders (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  user_id TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  credits INTEGER NOT NULL,
  amount_usd TEXT NOT NULL,
  waffo_session_id TEXT,
  waffo_order_id TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created ON payment_orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_orders_waffo_order_id ON payment_orders (waffo_order_id);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  store_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_id TEXT NOT NULL,
  payload_json TEXT,
  processed_at TEXT NOT NULL,
  PRIMARY KEY (provider, mode, store_id, event_type, event_id)
);
