// Dodo Payments webhook events -> subscription records -> entitlements.
//
// Events can arrive more than once and in any order, and Dodo's subscription
// object carries no updated-at time to order them by. So subscription events
// aren't applied from their payload: each one re-reads the subscription from
// Dodo and records its state as it is now. paid_through only ever moves
// forward (or is cut short by a refund or lost dispute), and the entitlement
// is recomputed from the records each time. The rules themselves
// (cancellation keeps the paid term, full refunds end it) are in billing.ts.
//
//   subscription.*     status, user count, renewal date; an active
//                      subscription has paid up to its next billing date
//   payment.succeeded  the period the payment covered (its service periods)
//   refund.succeeded   a full refund of a purchase or renewal ends the term
//   dispute.lost,
//   dispute.accepted   a chargeback the customer won ends the term

import type { Customer, Env } from '../types';
import {
  billingOpenTo,
  paymentPaidThrough,
  paidTerm,
  refundEndsTerm,
  subscriptionFields,
  toUnixSeconds,
  type DodoPayment,
  type SubscriptionRecord,
} from './billing';
import { findCustomerByEmail, findCustomerById, getEntitlement, nowSeconds, setEntitlement } from './db';
import { effectiveEntitlement } from './license';
import { applyEntitlementChange } from './entitlement-effects';
import { cancelSubscriptionNow, getDodoPayment, getDodoSubscription } from './dodo';

export type DodoEvent = {
  business_id?: string;
  type: string;
  timestamp?: string;
  data: Record<string, unknown>;
};

type DodoRefund = { refund_id: string; payment_id: string; is_partial?: boolean | null; created_at?: string | null };
type DodoDispute = { dispute_id: string; payment_id: string };

export async function handleDodoEvent(env: Env, ctx: ExecutionContext, event: DodoEvent): Promise<void> {
  const d = event.data;
  if (event.type.startsWith('subscription.')) {
    if (typeof d.subscription_id !== 'string') return;
    const customer = await syncSubscription(env, d.subscription_id);
    if (customer) await refreshEntitlement(env, ctx, customer);
  } else if (event.type === 'payment.succeeded') {
    await onPaymentSucceeded(env, ctx, d as unknown as DodoPayment);
  } else if (event.type === 'refund.succeeded') {
    const refund = d as unknown as DodoRefund;
    if (typeof refund.payment_id !== 'string') return;
    const payment = await paymentRecord(env, refund.payment_id);
    if (!payment?.subscription_id || !refundEndsTerm(refund, payment.charge_type)) return;
    await endTerm(env, ctx, payment.subscription_id, toUnixSeconds(refund.created_at) ?? nowSeconds(), 'refund');
  } else if (event.type === 'dispute.lost' || event.type === 'dispute.accepted') {
    const dispute = d as unknown as DodoDispute;
    if (typeof dispute.payment_id !== 'string') return;
    const payment = await paymentRecord(env, dispute.payment_id);
    if (!payment?.subscription_id) return;
    await endTerm(env, ctx, payment.subscription_id, nowSeconds(), 'chargeback');
  }
  // Anything else isn't ours to act on.
}

// Records a subscription's current state. Status, quantity and schedule are
// replaced (they were just read from Dodo); paid_through only grows.
const UPSERT_SUBSCRIPTION = `
  INSERT INTO dodo_subscriptions
    (id, customer_id, status, quantity, paid_through, next_billing_at, cancel_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
  ON CONFLICT(id) DO UPDATE SET
    status          = excluded.status,
    quantity        = excluded.quantity,
    next_billing_at = excluded.next_billing_at,
    cancel_at       = excluded.cancel_at,
    paid_through    = CASE WHEN excluded.paid_through IS NULL THEN dodo_subscriptions.paid_through
                           WHEN dodo_subscriptions.paid_through IS NULL THEN excluded.paid_through
                           ELSE MAX(excluded.paid_through, dodo_subscriptions.paid_through) END,
    updated_at      = excluded.updated_at`;

/**
 * Reads the subscription from Dodo and stores its state for its portal
 * account, which it returns (null if none, or if it isn't the Professional
 * product). `paidThrough` is the end of a period a payment just covered. A
 * failed lookup throws, so Dodo retries the event.
 */
async function syncSubscription(
  env: Env,
  subscriptionId: string,
  extra: { paidThrough?: number | null; metadata?: Record<string, unknown> | null } = {},
): Promise<Customer | null> {
  const sub = await getDodoSubscription(env, subscriptionId);
  if (!sub) {
    console.error('dodo: subscription not found', subscriptionId);
    return null;
  }
  if (sub.product_id !== env.DODO_PRODUCT_ID) {
    console.warn('dodo: subscription for another product; ignored', subscriptionId, sub.product_id);
    return null;
  }
  const customer = await resolveCustomer(env, sub.metadata ?? extra.metadata, sub.customer);
  if (!customer) {
    console.error('dodo: no portal account for subscription', subscriptionId, sub.customer?.customer_id);
    return null;
  }
  const f = subscriptionFields(sub);
  const candidates = [f.periodPaidThrough, extra.paidThrough ?? null].filter((t): t is number => t !== null);
  const paidThrough = candidates.length ? Math.max(...candidates) : null;
  await env.DB.prepare(UPSERT_SUBSCRIPTION)
    .bind(sub.subscription_id, customer.id, f.status, f.quantity, paidThrough, f.next_billing_at, f.cancel_at, nowSeconds())
    .run();
  return customer;
}

// A successful payment for a subscription covers its service period. The
// subscription is re-read too, for its user count and status.
async function onPaymentSucceeded(env: Env, ctx: ExecutionContext, payment: DodoPayment): Promise<void> {
  if (typeof payment.payment_id !== 'string' || !payment.subscription_id) return;
  await recordPayment(env, payment);
  const customer = await syncSubscription(env, payment.subscription_id, {
    paidThrough: paymentPaidThrough(payment, payment.subscription_id),
    metadata: payment.metadata,
  });
  if (customer) await refreshEntitlement(env, ctx, customer);
}

type PaymentRecord = { payment_id: string; subscription_id: string | null; charge_type: string | null };

async function recordPayment(env: Env, payment: DodoPayment): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO dodo_payments (payment_id, subscription_id, charge_type) VALUES (?1, ?2, ?3)
     ON CONFLICT(payment_id) DO UPDATE SET
       subscription_id = COALESCE(excluded.subscription_id, dodo_payments.subscription_id),
       charge_type     = COALESCE(excluded.charge_type, dodo_payments.charge_type)`,
  )
    .bind(payment.payment_id, payment.subscription_id ?? null, payment.charge_type ?? null)
    .run();
}

/**
 * Which subscription a payment was for, and what kind of charge it was. Refunds
 * and disputes name only the payment, and can arrive before it, so a payment
 * not seen yet is read from Dodo (a failed lookup throws: Dodo retries).
 */
async function paymentRecord(env: Env, paymentId: string): Promise<PaymentRecord | null> {
  const row = await env.DB.prepare('SELECT payment_id, subscription_id, charge_type FROM dodo_payments WHERE payment_id = ?1')
    .bind(paymentId)
    .first<PaymentRecord>();
  if (row?.subscription_id) return row;
  const payment = await getDodoPayment(env, paymentId);
  if (!payment) {
    console.error('dodo: refund or dispute for an unknown payment', paymentId);
    return null;
  }
  await recordPayment(env, payment);
  return { payment_id: paymentId, subscription_id: payment.subscription_id ?? null, charge_type: payment.charge_type ?? null };
}

/**
 * Ends a subscription's paid term at `at` (a full refund or a lost dispute)
 * and cancels it in Dodo so it doesn't renew. If the subscription hasn't been
 * recorded yet (Dodo doesn't promise order), it's recorded from Dodo first, so
 * the term this ends is never handed out (nor a "license ready" email sent)
 * when the payment's notification turns up later.
 */
async function endTerm(
  env: Env,
  ctx: ExecutionContext,
  subscriptionId: string,
  at: number,
  by: 'refund' | 'chargeback',
): Promise<void> {
  const subscriptionRow = () =>
    env.DB.prepare('SELECT * FROM dodo_subscriptions WHERE id = ?1').bind(subscriptionId).first<SubscriptionRecord>();
  let row = await subscriptionRow();
  if (!row) {
    if (await syncSubscription(env, subscriptionId)) row = await subscriptionRow();
    if (!row) {
      console.error(`dodo: ${by} for a subscription no portal account has`, subscriptionId);
      return;
    }
  }
  await env.DB.prepare(
    `UPDATE dodo_subscriptions
        SET refunded_at = COALESCE(refunded_at, ?2), ended_by = COALESCE(ended_by, ?3), updated_at = ?4
      WHERE id = ?1`,
  )
    .bind(row.id, at, by, nowSeconds())
    .run();
  if (row.status !== 'cancelled' && row.status !== 'expired') {
    try {
      await cancelSubscriptionNow(env, row.id);
    } catch (e) {
      // Already cancelled in Dodo, or unreachable: the term has ended here
      // either way; a subscription.cancelled event follows a successful cancel.
      console.error(`dodo: cancel after ${by} failed`, row.id, e);
    }
  }
  const customer = await findCustomerById(env.DB, row.customer_id);
  if (customer) await refreshEntitlement(env, ctx, customer);
}

/**
 * Sets the customer's entitlement from their Dodo subscriptions and, if that
 * changed anything, reissues their license and syncs their bloom filter key.
 * Customers with no paid Dodo subscription are left alone, so entitlements
 * set by an admin stand. The customer is emailed when they gain or keep a
 * paid term (first payment, renewal, new user count), not when it ends.
 */
async function refreshEntitlement(env: Env, ctx: ExecutionContext, customer: Customer): Promise<void> {
  const subs = await env.DB.prepare(
    'SELECT id, quantity, paid_through, refunded_at FROM dodo_subscriptions WHERE customer_id = ?1',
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

/**
 * The portal account a Dodo object belongs to: the customer_id the portal put
 * in the checkout's metadata, else a previously seen Dodo customer, else (for
 * subscriptions set up in Dodo directly) an account with the Dodo customer's
 * email. Null in test mode for anyone who isn't a named tester, so their
 * test-card payments grant nothing.
 */
async function resolveCustomer(
  env: Env,
  metadata: Record<string, unknown> | null | undefined,
  dodoCustomer: { customer_id: string; email?: string | null } | null | undefined,
): Promise<Customer | null> {
  const dodoCustomerId = dodoCustomer?.customer_id ?? null;
  let customer: Customer | null = null;
  const fromData = metadata?.customer_id;
  if (typeof fromData === 'string') customer = await findCustomerById(env.DB, fromData);

  if (!customer && dodoCustomerId) {
    const mapped = await env.DB.prepare('SELECT customer_id FROM dodo_customers WHERE dodo_customer_id = ?1')
      .bind(dodoCustomerId)
      .first<{ customer_id: string }>();
    if (mapped) customer = await findCustomerById(env.DB, mapped.customer_id);
  }

  if (!customer && dodoCustomer?.email) customer = await findCustomerByEmail(env.DB, dodoCustomer.email);

  // Test-mode payments use public test cards: they count only for named testers.
  if (customer && !billingOpenTo(env, customer.email)) {
    console.warn('dodo: test-mode event for an account that is not a tester; ignored', customer.id);
    return null;
  }

  if (customer && dodoCustomerId) {
    await env.DB.prepare('INSERT OR IGNORE INTO dodo_customers (customer_id, dodo_customer_id) VALUES (?1, ?2)')
      .bind(customer.id, dodoCustomerId)
      .run();
  }
  return customer;
}
