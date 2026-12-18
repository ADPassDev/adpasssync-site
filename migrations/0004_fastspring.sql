-- 0004: FastSpring replaces Dodo Payments.
--
-- FastSpring is the system of record for payments. The site keeps just
-- enough to turn subscription state into entitlements (and from there
-- license files and full bloom filter keys). Only creates tables, so it is
-- safe to re-run. The dodo_* tables from 0003 (and paddle_* from 0002) are
-- left in place, unused, so no records are lost; drop them once nothing
-- needs them.
--
--   npx wrangler d1 migrations apply adpasssync-db --remote

-- Portal account <-> FastSpring account.
CREATE TABLE IF NOT EXISTS fastspring_accounts (
  customer_id    TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  fs_account_id  TEXT NOT NULL UNIQUE,
  created_at     INTEGER NOT NULL DEFAULT (unixepoch())
);

-- One row per FastSpring subscription, the Professional product only.
CREATE TABLE IF NOT EXISTS fastspring_subscriptions (
  id               TEXT PRIMARY KEY,
  customer_id      TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  status           TEXT NOT NULL,     -- active | overdue | canceled | paused | trial | deactivated
  quantity         INTEGER NOT NULL,  -- active AD users paid for
  paid_through     INTEGER,           -- end of the latest billing period a payment covered
  next_billing_at  INTEGER,
  cancel_at        INTEGER,           -- set when it's canceled and deactivates at period end
  refunded_at      INTEGER,           -- a full refund or chargeback ended the paid term
  ended_by         TEXT,              -- 'refund' or 'chargeback': which one
  live             INTEGER NOT NULL DEFAULT 1,  -- 0 for a test order
  created_at       INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at       INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_fastspring_subscriptions_customer ON fastspring_subscriptions(customer_id);

-- Orders seen, so returns (which name only the original order) can be traced
-- to their subscription and kind of charge.
CREATE TABLE IF NOT EXISTS fastspring_orders (
  order_id         TEXT PRIMARY KEY,
  subscription_id  TEXT NOT NULL,
  kind             TEXT NOT NULL,     -- purchase | renewal | proration
  sequence         INTEGER,           -- the subscription's billing period it paid for
  created_at       INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_fastspring_orders_subscription ON fastspring_orders(subscription_id, sequence);

-- Webhook events already processed. FastSpring's automatic retries keep the
-- event ID.
CREATE TABLE IF NOT EXISTS fastspring_events (
  event_id      TEXT PRIMARY KEY,
  event_type    TEXT NOT NULL,
  live          INTEGER NOT NULL DEFAULT 1,
  occurred_at   INTEGER,              -- the event's `created`, epoch ms
  processed_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
