// Self-service billing for the signed-in customer, through Dodo Payments.
// Mounted at /api/portal/billing behind requireAuth. Nothing here grants
// anything: the entitlement changes only when Dodo's webhook confirms a payment.

import { Hono } from 'hono';
import type { Customer, Env, Variables } from '../types';
import {
  MAX_PAID_USERS,
  MIN_PAID_USERS,
  billingOpenTo,
  dodoConfigured,
  parsePaidUsers,
  type SubscriptionRecord,
} from '../lib/billing';
import {
  DodoApiError,
  changeSubscriptionQuantity,
  createCheckoutSession,
  createPortalSession,
  findOrCreateDodoCustomer,
} from '../lib/dodo';
import { getHashDbKey } from '../lib/hashdb-key';
import { getEntitlement } from '../lib/db';
import { effectiveEntitlement } from '../lib/license';

const billing = new Hono<{ Bindings: Env; Variables: Variables }>();

// Subscriptions that still renew (or could, once a payment goes through).
const LIVE = new Set(['active', 'on_hold', 'past_due', 'paused']);

// GET /api/portal/billing
// What the dashboard needs to show the plan: whether self-service purchasing
// is on, the customer's current subscription, and their full bloom filter key
// if they have one.
billing.get('/', async (c) => {
  const customer = c.get('customer')!;
  const sub = await currentSubscription(c.env.DB, customer.id);
  // The key is revoked whenever the customer is back on the free tier.
  const paid = effectiveEntitlement(await getEntitlement(c.env.DB, customer.id)).tier !== 'free';
  return c.json({
    enabled: closedFor(c.env, customer) === null,
    environment: c.env.DODO_ENV === 'live' ? 'live' : 'test',
    min_users: MIN_PAID_USERS,
    max_users: MAX_PAID_USERS,
    subscription: sub && {
      id: sub.id,
      status: sub.status,
      live: LIVE.has(sub.status) && sub.refunded_at === null,
      quantity: sub.quantity,
      paid_through: sub.paid_through,
      next_billed_at: sub.next_billing_at,
      cancel_at: sub.cancel_at,
      refunded_at: sub.refunded_at,
    },
    hashdb_key: paid ? await getHashDbKey(c.env, customer.id) : null,
  });
});

// POST /api/portal/billing/checkout   { users }
// Creates a Dodo checkout session for a new subscription and returns its
// hosted checkout URL, which the dashboard redirects to. Dodo sends the
// customer back to the dashboard afterwards.
billing.post('/checkout', async (c) => {
  const customer = c.get('customer')!;
  const closed = closedFor(c.env, customer);
  if (closed) return c.json({ error: closed.error }, closed.status);
  const users = parsePaidUsers(((await readJson(c.req.raw)) as { users?: unknown } | null)?.users);
  if (users === null) return c.json({ error: 'invalid_users', min: MIN_PAID_USERS, max: MAX_PAID_USERS }, 400);

  const sub = await currentSubscription(c.env.DB, customer.id);
  if (sub && LIVE.has(sub.status) && sub.refunded_at === null) {
    return c.json({ error: 'already_subscribed' }, 409);
  }
  try {
    const dodoCustomerId = await dodoCustomerFor(c.env, customer);
    const session = await createCheckoutSession(c.env, {
      dodoCustomerId,
      quantity: users,
      customerId: customer.id,
      returnUrl: `${dashboardUrl(c.env)}?checkout=done`,
    });
    return c.json({ checkout_url: session.checkout_url });
  } catch (e) {
    return dodoFailure(c, 'checkout', e);
  }
});

// POST /api/portal/billing/users/preview   { users }
// POST /api/portal/billing/users           { users }
// Changes the user count on the current subscription; the difference for the
// rest of the period is charged (or credited) now. The preview says how much.
for (const [path, preview] of [['/users/preview', true], ['/users', false]] as const) {
  billing.post(path, async (c) => {
    const customer = c.get('customer')!;
    const closed = closedFor(c.env, customer);
    if (closed) return c.json({ error: closed.error }, closed.status);
    const users = parsePaidUsers(((await readJson(c.req.raw)) as { users?: unknown } | null)?.users);
    if (users === null) return c.json({ error: 'invalid_users', min: MIN_PAID_USERS, max: MAX_PAID_USERS }, 400);

    const sub = await currentSubscription(c.env.DB, customer.id);
    if (!sub || sub.status !== 'active' || sub.refunded_at !== null) {
      return c.json({ error: 'no_active_subscription' }, 409);
    }
    if (sub.quantity === users) return c.json({ error: 'no_change' }, 400);
    try {
      const result = await changeSubscriptionQuantity(c.env, sub.id, users, preview);
      return c.json({ ok: true, users, ...result });
    } catch (e) {
      return dodoFailure(c, preview ? 'quantity preview' : 'quantity change', e);
    }
  });
}

// POST /api/portal/billing/portal
// A fresh link to Dodo's customer portal: payment method, invoices, cancel.
billing.post('/portal', async (c) => {
  const customer = c.get('customer')!;
  const closed = closedFor(c.env, customer);
  if (closed) return c.json({ error: closed.error }, closed.status);
  const row = await c.env.DB.prepare('SELECT dodo_customer_id FROM dodo_customers WHERE customer_id = ?1')
    .bind(customer.id)
    .first<{ dodo_customer_id: string }>();
  if (!row) return c.json({ error: 'no_billing_account' }, 404);
  try {
    const url = await createPortalSession(c.env, row.dodo_customer_id, dashboardUrl(c.env));
    return c.json({ url });
  } catch (e) {
    return dodoFailure(c, 'portal session', e);
  }
});

/**
 * Why this customer can't use Dodo right now, if they can't: purchasing
 * isn't configured, or it's test mode and they aren't a named tester.
 */
function closedFor(env: Env, customer: Customer): { error: string; status: 403 | 503 } | null {
  if (!dodoConfigured(env)) return { error: 'billing_not_configured', status: 503 };
  if (!billingOpenTo(env, customer.email)) return { error: 'billing_testers_only', status: 403 };
  return null;
}

/** The customer's subscription to show: the newest live one, else the newest. */
async function currentSubscription(db: D1Database, customerId: string): Promise<SubscriptionRecord | null> {
  const res = await db
    .prepare('SELECT * FROM dodo_subscriptions WHERE customer_id = ?1 ORDER BY created_at DESC')
    .bind(customerId)
    .all<SubscriptionRecord>();
  const rows = res.results ?? [];
  return rows.find((s) => LIVE.has(s.status) && s.refunded_at === null) ?? rows[0] ?? null;
}

async function dodoCustomerFor(env: Env, customer: Customer): Promise<string> {
  const row = await env.DB.prepare('SELECT dodo_customer_id FROM dodo_customers WHERE customer_id = ?1')
    .bind(customer.id)
    .first<{ dodo_customer_id: string }>();
  if (row) return row.dodo_customer_id;
  const id = await findOrCreateDodoCustomer(env, customer.email, customer.company || customer.name);
  await env.DB.prepare('INSERT OR IGNORE INTO dodo_customers (customer_id, dodo_customer_id) VALUES (?1, ?2)')
    .bind(customer.id, id)
    .run();
  return id;
}

function dashboardUrl(env: Env): string {
  return `${env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/portal/dashboard`;
}

async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

function dodoFailure(c: { json: (b: unknown, s: 502) => Response }, what: string, e: unknown): Response {
  console.error(`dodo ${what} failed`, e);
  return c.json({ error: 'billing_unavailable', code: e instanceof DodoApiError ? e.code : null }, 502);
}

export default billing;
