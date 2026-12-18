// FastSpring webhook events -> subscription records -> entitlements.
//
// Events can arrive more than once and in any order. So subscription events
// aren't applied from their payload: each one re-reads the subscription from
// FastSpring and records its state as it is now. paid_through only ever moves
// forward (or is cut short by a refund or chargeback), and the entitlement is
// recomputed from the records each time. The rules themselves (cancellation
// keeps the paid term, full refunds end it) are in billing.ts.
//
//   order.completed               the initial purchase: which subscriptions it
//                                 created, and the portal account (order tag)
//   subscription.*                status, user count, next charge date; an
//                                 active subscription has paid up to it
//   subscription.charge.completed a renewal or proration charge: recorded so a
//                                 later refund knows which kind it refunds
//   return.created                a full refund of a purchase or renewal, or a
//                                 chargeback, ends the term
//   chargeback.created            logged only: FastSpring follows it with a
//                                 CHARGEBACK return, which ends the term

import type { Customer, Env } from '../types';
import {
  countsFor,
  paidTerm,
  refId,
  returnEndsTerm,
  subscriptionFields,
  type FsRef,
  type FsReturn,
  type SubscriptionRecord,
} from './billing';
import { findCustomerByEmail, findCustomerById, getEntitlement, nowSeconds, setEntitlement } from './db';
import { effectiveEntitlement } from './license';
import { applyEntitlementChange } from './entitlement-effects';
import { cancelSubscriptionNow, getAccountEmail, getOrderSubscriptions, getSubscription } from './fastspring';

export type FsEvent = {
  id: string;
  type: string;
  live?: boolean;
  processed?: boolean;
  created?: number;
  data: Record<string, unknown>;
};

type Hint = { tags?: unknown; account?: FsRef; live?: boolean | null };

export async function handleFastSpringEvent(env: Env, ctx: ExecutionContext, event: FsEvent): Promise<void> {
  const d = event.data;
  const live = typeof event.live === 'boolean' ? event.live : typeof d.live === 'boolean' ? d.live : null;

  if (event.type === 'order.completed') {
    const orderId = refId((d.order ?? d.id) as FsRef);
    const items = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]) : [];
    for (const item of items) {
      const subId = refId(item.subscription as FsRef);
      if (!subId) continue;
      if (orderId) await recordOrder(env, orderId, subId, 'purchase', 1);
      const customer = await syncSubscription(env, subId, { tags: d.tags, account: d.account as FsRef, live });
      if (customer) await refreshEntitlement(env, ctx, customer);
    }
  } else if (event.type === 'subscription.charge.completed') {
    const subId = refId(d.subscription as FsRef);
    if (!subId) return;
    const orderId = refId(d.order as FsRef);
    if (orderId && d.status !== 'failed') {
      await recordCharge(env, orderId, subId, typeof d.sequence === 'number' ? d.sequence : null);
    }
    const customer = await syncSubscription(env, subId, { account: d.account as FsRef, live });
    if (customer) await refreshEntitlement(env, ctx, customer);
  } else if (event.type.startsWith('subscription.')) {
    // activated, updated, canceled, uncanceled, deactivated, paused, resumed,
    // charge.failed, payment.overdue, ...: all mean "re-read it".
    const subId = refId((d.subscription ?? d.id) as FsRef);
    if (!subId) return;
    const customer = await syncSubscription(env, subId, { tags: d.tags, account: d.account as FsRef, live });
    if (customer) await refreshEntitlement(env, ctx, customer);
  } else if (event.type === 'return.created') {
    await onReturn(env, ctx, d as unknown as FsReturn);
  } else if (event.type === 'chargeback.created') {
    console.warn('fastspring: chargeback filed against order', refId((d.order ?? d.id) as FsRef), d.reasonDescription);
  }
  // Anything else isn't ours to act on.
}

// Records a subscription's current state. Status, quantity and schedule are
// replaced (they were just read from FastSpring); paid_through only grows.
const UPSERT_SUBSCRIPTION = `
  INSERT INTO fastspring_subscriptions
    (id, customer_id, status, quantity, paid_through, next_billing_at, cancel_at, live, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
  ON CONFLICT(id) DO UPDATE SET
    status          = excluded.status,
    quantity        = excluded.quantity,
    next_billing_at = excluded.next_billing_at,
    cancel_at       = excluded.cancel_at,
    live            = excluded.live,
    paid_through    = CASE WHEN excluded.paid_through IS NULL THEN fastspring_subscriptions.paid_through
                           WHEN fastspring_subscriptions.paid_through IS NULL THEN excluded.paid_through
                           ELSE MAX(excluded.paid_through, fastspring_subscriptions.paid_through) END,
    updated_at      = excluded.updated_at`;

/**
 * Reads the subscription from FastSpring and stores its state for its portal
 * account, which it returns (null if none, if it isn't the Professional
 * product, or if it's a test subscription that mustn't grant anything). A
 * failed lookup throws, so FastSpring retries the event.
 */
async function syncSubscription(env: Env, subscriptionId: string, hint: Hint = {}): Promise<Customer | null> {
  const sub = await getSubscription(env, subscriptionId);
  if (!sub) {
    console.error('fastspring: subscription not found', subscriptionId);
    return null;
  }
  const product = refId(sub.product);
  if (product !== env.FASTSPRING_PRODUCT) {
    console.warn('fastspring: subscription for another product; ignored', subscriptionId, product);
    return null;
  }
  const live = typeof sub.live === 'boolean' ? sub.live : (hint.live ?? null);
  const customer = await resolveCustomer(env, [sub.tags, hint.tags], sub.account ?? hint.account, live);
  if (!customer) {
    console.error('fastspring: no portal account for subscription', subscriptionId, refId(sub.account));
    return null;
  }
  const f = subscriptionFields(sub);
  await env.DB.prepare(UPSERT_SUBSCRIPTION)
    .bind(
      subscriptionId,
      customer.id,
      f.status,
      f.quantity,
      f.periodPaidThrough,
      f.next_billing_at,
      f.cancel_at,
      live === false ? 0 : 1,
      nowSeconds(),
    )
    .run();
  return customer;
}

async function recordOrder(env: Env, orderId: string, subscriptionId: string, kind: string, sequence: number | null) {
  // First classification wins, so a retried or replayed event can't change it.
  await env.DB.prepare(
    'INSERT OR IGNORE INTO fastspring_orders (order_id, subscription_id, kind, sequence) VALUES (?1, ?2, ?3, ?4)',
  )
    .bind(orderId, subscriptionId, kind, sequence)
    .run();
}

/**
 * A subscription charge is a renewal when it's the first charge recorded for
 * its billing period (FastSpring's `sequence` counts periods, and the initial
 * purchase is period 1); any further charge in the same period is a
 * proration for added users.
 */
async function recordCharge(env: Env, orderId: string, subscriptionId: string, sequence: number | null) {
  let kind = 'proration';
  if (sequence !== null && sequence > 1) {
    const sibling = await env.DB.prepare(
      'SELECT 1 FROM fastspring_orders WHERE subscription_id = ?1 AND sequence = ?2 AND order_id <> ?3',
    )
      .bind(subscriptionId, sequence, orderId)
      .first();
    if (!sibling) kind = 'renewal';
  }
  await recordOrder(env, orderId, subscriptionId, kind, sequence);
}

type OrderRow = { order_id: string; subscription_id: string; kind: string };

async function onReturn(env: Env, ctx: ExecutionContext, ret: FsReturn): Promise<void> {
  const orderId = ret.original?.id ?? ret.original?.order ?? null;
  if (!orderId) return;
  let rows =
    (
      await env.DB.prepare('SELECT order_id, subscription_id, kind FROM fastspring_orders WHERE order_id = ?1')
        .bind(orderId)
        .all<OrderRow>()
    ).results ?? [];
  if (rows.length === 0) {
    // Not seen yet (FastSpring doesn't promise order). Renewal and proration
    // orders arrive as subscription charges and are always recorded; an
    // order FastSpring can name subscriptions for is an initial purchase.
    const subs = await getOrderSubscriptions(env, orderId);
    if (subs === null || subs.length === 0) {
      // Not a subscription order, as far as FastSpring says: nothing of ours.
      if (subs !== null) return;
      // Unknown order: throw, so FastSpring retries once the order shows up.
      throw new Error(`fastspring: return for unknown order ${orderId}`);
    }
    for (const s of subs) await recordOrder(env, orderId, s, 'purchase', 1);
    rows = subs.map((s) => ({ order_id: orderId, subscription_id: s, kind: 'purchase' }));
  }
  for (const row of rows) {
    const by = returnEndsTerm(ret, row.kind);
    if (by) await endTerm(env, ctx, row.subscription_id, nowSeconds(), by);
  }
}

/**
 * Ends a subscription's paid term at `at` (a full refund or a chargeback)
 * and cancels it in FastSpring so it doesn't renew. If the subscription
 * hasn't been recorded yet, it's recorded from FastSpring first, so the term
 * this ends is never handed out (nor a "license ready" email sent) when a
 * later event re-reads it.
 */
async function endTerm(
  env: Env,
  ctx: ExecutionContext,
  subscriptionId: string,
  at: number,
  by: 'refund' | 'chargeback',
): Promise<void> {
  const subscriptionRow = () =>
    env.DB.prepare('SELECT * FROM fastspring_subscriptions WHERE id = ?1').bind(subscriptionId).first<SubscriptionRecord>();
  let row = await subscriptionRow();
  if (!row) {
    if (await syncSubscription(env, subscriptionId)) row = await subscriptionRow();
    if (!row) {
      console.error(`fastspring: ${by} for a subscription no portal account has`, subscriptionId);
      return;
    }
  }
  await env.DB.prepare(
    `UPDATE fastspring_subscriptions
        SET refunded_at = COALESCE(refunded_at, ?2), ended_by = COALESCE(ended_by, ?3), updated_at = ?4
      WHERE id = ?1`,
  )
    .bind(row.id, at, by, nowSeconds())
    .run();
  if (row.status !== 'deactivated') {
    try {
      await cancelSubscriptionNow(env, row.id);
    } catch (e) {
      // Already deactivated in FastSpring, or unreachable: the term has ended
      // here either way; a subscription.deactivated event follows a cancel.
      console.error(`fastspring: cancel after ${by} failed`, row.id, e);
    }
  }
  const customer = await findCustomerById(env.DB, row.customer_id);
  if (customer) await refreshEntitlement(env, ctx, customer);
}

/**
 * Sets the customer's entitlement from their FastSpring subscriptions and, if
 * that changed anything, reissues their license and syncs their bloom filter
 * key. Customers with no paid subscription are left alone, so entitlements
 * set by an admin stand. The customer is emailed when they gain or keep a
 * paid term (first payment, renewal, new user count), not when it ends.
 */
async function refreshEntitlement(env: Env, ctx: ExecutionContext, customer: Customer): Promise<void> {
  const subs = await env.DB.prepare(
    'SELECT id, quantity, paid_through, refunded_at FROM fastspring_subscriptions WHERE customer_id = ?1',
  )
    .bind(customer.id)
    .all<Pick<SubscriptionRecord, 'id' | 'quantity' | 'paid_through' | 'refunded_at'>>();
  const term = paidTerm(subs.results ?? []);
  if (!term) return;

  const current = await getEntitlement(env.DB, customer.id);
  if (
    current &&
    current.tier === term.tier &&
    current.max_users === term.max_users &&
    current.expires_at === term.expires_at &&
    current.source === term.source
  ) {
    return;
  }
  const before = effectiveEntitlement(current);
  await setEntitlement(env.DB, customer.id, term);
  const after = effectiveEntitlement(term);
  const notify =
    after.tier !== 'free' &&
    (before.tier === 'free' || after.max_users !== before.max_users || after.expires_at !== before.expires_at);
  await applyEntitlementChange(env, ctx, customer, { notify });
}

function tagCustomerId(tags: unknown): string | null {
  if (tags && typeof tags === 'object') {
    const v = (tags as Record<string, unknown>).customer_id;
    return typeof v === 'string' && v ? v : null;
  }
  return null;
}

/**
 * The portal account a FastSpring subscription belongs to: the customer_id
 * the portal tagged the order with, else the account the portal created or
 * found for checkout, else (for subscriptions sold outside the portal) a
 * portal account with the FastSpring account's email. Null for test orders
 * unless it's test mode and the account is a named tester, so test-card
 * payments grant nothing.
 */
async function resolveCustomer(
  env: Env,
  tagSets: unknown[],
  accountRef: FsRef,
  live: boolean | null,
): Promise<Customer | null> {
  const fsAccountId = refId(accountRef);
  let customer: Customer | null = null;
  for (const tags of tagSets) {
    const id = tagCustomerId(tags);
    if (id) customer = await findCustomerById(env.DB, id);
    if (customer) break;
  }

  if (!customer && fsAccountId) {
    const mapped = await env.DB.prepare('SELECT customer_id FROM fastspring_accounts WHERE fs_account_id = ?1')
      .bind(fsAccountId)
      .first<{ customer_id: string }>();
    if (mapped) customer = await findCustomerById(env.DB, mapped.customer_id);
  }

  if (!customer && fsAccountId) {
    // An expanded account carries its contact; otherwise ask FastSpring.
    const expanded =
      accountRef && typeof accountRef === 'object'
        ? (accountRef.contact as { email?: unknown } | undefined)?.email
        : undefined;
    const email = typeof expanded === 'string' && expanded ? expanded : await getAccountEmail(env, fsAccountId);
    if (email) customer = await findCustomerByEmail(env.DB, email);
  }

  if (customer && !countsFor(env, live, customer.email)) {
    console.warn('fastspring: test order for an account that may not use test mode; ignored', customer.id);
    return null;
  }

  if (customer && fsAccountId) {
    await env.DB.prepare('INSERT OR IGNORE INTO fastspring_accounts (customer_id, fs_account_id) VALUES (?1, ?2)')
      .bind(customer.id, fsAccountId)
      .run();
  }
  return customer;
}
