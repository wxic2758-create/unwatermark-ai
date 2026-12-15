-- Each authenticated checkout may settle once, even with concurrent deliveries.
CREATE TABLE IF NOT EXISTS waffo_settlements (
  local_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  order_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  charged_cents INTEGER NOT NULL CHECK (charged_cents > 0),
  refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents BETWEEN 0 AND charged_cents),
  UNIQUE (mode, order_id),
  UNIQUE (mode, payment_id)
);
