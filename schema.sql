-- ADPassSync customer portal schema (D1 / SQLite)
-- Apply with: wrangler d1 execute adpasssync-db --local  --file=./schema.sql
--             wrangler d1 execute adpasssync-db --remote --file=./schema.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS customers (
  id           TEXT PRIMARY KEY,                          -- uuid v4
  email        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name         TEXT,
  company      TEXT,
  install_id   TEXT UNIQUE,                               -- the product's Install ID, registered by the customer (one per account)
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at   INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_customers_install_id ON customers(install_id);

-- Magic-link tokens (single-use, short TTL).
CREATE TABLE IF NOT EXISTS magic_links (
  token        TEXT PRIMARY KEY,                          -- random 32-byte hex
  email        TEXT NOT NULL COLLATE NOCASE,
  expires_at   INTEGER NOT NULL,
  consumed_at  INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_magic_links_email ON magic_links(email);

-- Long-lived browser sessions (cookie-bound).
CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT PRIMARY KEY,                          -- uuid v4
  customer_id  TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  token        TEXT NOT NULL UNIQUE,                      -- random 32-byte hex stored opaquely
  expires_at   INTEGER NOT NULL,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
  user_agent   TEXT,
  ip_address   TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_customer_id ON sessions(customer_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at  ON sessions(expires_at);

-- What each customer is licensed for, independent of installation. No row =
-- free tier (50 AD users, built into the product). Set when a purchase is
-- marked paid, or by an admin.
CREATE TABLE IF NOT EXISTS entitlements (
  customer_id  TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  tier         TEXT NOT NULL CHECK (tier IN ('free','professional','enterprise')),
  max_users    INTEGER NOT NULL,                          -- total AD users; 0 = unlimited (paid only)
  expires_at   INTEGER,                                   -- NULL = no expiry
  source       TEXT,                                      -- purchase:<id>, admin:<email>, migrated:<license id>
  updated_at   INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Issued license files, in the product's format (pkg/license LicenseFile),
-- bound to the customer's registered install_id. The newest unrevoked row is
-- the customer's current license; issuing a new one revokes the others.
CREATE TABLE IF NOT EXISTS licenses (
  id            TEXT PRIMARY KEY,                         -- uuid v4
  customer_id   TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  install_id    TEXT NOT NULL,                            -- denormalized from customers.install_id
  tier          TEXT NOT NULL CHECK (tier IN ('free','professional','enterprise')),
  max_users     INTEGER NOT NULL,                         -- 50 for free; arbitrary for paid
  issued_at     INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at    INTEGER,                                  -- NULL = perpetual (free tier)
  license_json  TEXT NOT NULL,                            -- signed JSON envelope
  downloaded_at INTEGER,
  revoked_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_licenses_customer_id ON licenses(customer_id);
CREATE INDEX IF NOT EXISTS idx_licenses_install_id  ON licenses(install_id);

-- Audit log of installer downloads.
CREATE TABLE IF NOT EXISTS downloads (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id   TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  license_id    TEXT REFERENCES licenses(id) ON DELETE SET NULL,
  downloaded_at INTEGER NOT NULL DEFAULT (unixepoch()),
  ip_address    TEXT,
  user_agent    TEXT,
  version       TEXT
);

CREATE INDEX IF NOT EXISTS idx_downloads_customer_id ON downloads(customer_id);

-- Purchase intents recorded before payment integration is wired up.
CREATE TABLE IF NOT EXISTS purchases (
  id           TEXT PRIMARY KEY,                          -- uuid v4
  customer_id  TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  tier         TEXT NOT NULL,
  seats        INTEGER NOT NULL,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'pending'            -- pending|paid|cancelled
                CHECK (status IN ('pending','paid','cancelled')),
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at   INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS idx_purchases_customer_id ON purchases(customer_id);

-- FastSpring (see migrations/0004_fastspring.sql for what each table holds).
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

-- Each paid customer's key for the full bloom filter. The key itself lives in
-- the adpasssync-downloads Worker's D1 (adpasssync-licenses), which checks it
-- on /downloads/paid/*; this records which key is whose.
CREATE TABLE IF NOT EXISTS hashdb_keys (
  customer_id  TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  key          TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch())
);
