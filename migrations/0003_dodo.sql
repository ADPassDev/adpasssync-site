-- 0003: Dodo Payments replaces Paddle Billing.
--
-- Dodo is the system of record for payments. The site keeps just enough to
-- turn subscription state into entitlements (and from there license files
-- and full bloom filter keys). Only creates tables, so it is safe to re-run.
-- The paddle_* tables from 0002 are left in place, unused, so no records are
-- lost; drop them once nothing needs them.
--
--   npx wrangler d1 migrations apply adpasssync-db --remote

-- Portal account <-> Dodo customer (cus_...).
CREATE TABLE IF NOT EXISTS dodo_customers (
  customer_id       TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  dodo_customer_id  TEXT NOT NULL UNIQUE,
  created_at        INTEGER NOT NULL DEFAULT (unixepoch())
);

-- One row per Dodo subscription (sub_...), the Professional product only.
CREATE TABLE IF NOT EXISTS dodo_subscriptions (
  id               TEXT PRIMARY KEY,
  customer_id      TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  status           TEXT NOT NULL,     -- pending | active | on_hold | past_due | paused | cancelled | failed | expired
  quantity         INTEGER NOT NULL,  -- active AD users paid for
  paid_through     INTEGER,           -- end of the latest billing period a payment covered
  next_billing_at  INTEGER,
  cancel_at        INTEGER,           -- set when it's cancelled at its next billing date
  refunded_at      INTEGER,           -- a full refund or lost dispute ended the paid term
  ended_by         TEXT,              -- 'refund' or 'chargeback': which one
  created_at       INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at       INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_dodo_subscriptions_customer ON dodo_subscriptions(customer_id);

-- Payments seen, so refunds and disputes (which name only the payment) can be
-- traced to their subscription and kind of charge.
CREATE TABLE IF NOT EXISTS dodo_payments (
  payment_id       TEXT PRIMARY KEY,
  subscription_id  TEXT,
  charge_type      TEXT,              -- new | renewal | plan_change | on_demand
  created_at       INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Webhook deliveries already processed. webhook-id stays the same when Dodo
-- retries a delivery.
CREATE TABLE IF NOT EXISTS dodo_webhook_events (
  webhook_id    TEXT PRIMARY KEY,
  event_type    TEXT NOT NULL,
  occurred_at   TEXT NOT NULL,
  processed_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
