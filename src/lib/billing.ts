// Dodo Payments subscriptions -> what the customer has paid for.
//
// Pricing: 50 active AD users are free and built into the product. Past that,
// customers pay $5 per user per year for every user, the first 50 included,
// so a Dodo subscription's quantity is the license's user count, and the site
// only sells 51 and up (checkouts are created server-side with the quantity).
//
// The paid term is the end of the latest billing period a payment covered:
//   - a cancellation doesn't shorten it; the customer keeps what they paid for
//     until it runs out, and the subscription just doesn't renew;
//   - a full refund of a purchase or renewal, or a lost chargeback, ends it
//     at once;
//   - a failed renewal (on_hold / past_due) doesn't extend it until the
//     payment succeeds.
//
// Pure functions, no imports, so test/dodo.test.ts can load them directly.

export const MIN_PAID_USERS = 51;
export const MAX_PAID_USERS = 100_000;

/** The subset of a Dodo subscription (webhook `data`, or GET /subscriptions/{id}) used here. */
export type DodoSubscription = {
  subscription_id: string;
  // pending | active | on_hold | paused | past_due | cancelled | failed | expired
  status: string;
  product_id: string;
  quantity: number;
  customer: { customer_id: string; email?: string | null; name?: string | null };
  metadata?: Record<string, unknown> | null;
  next_billing_date?: string | null;
  previous_billing_date?: string | null;
  cancel_at_next_billing_date?: boolean | null;
  cancelled_at?: string | null;
  created_at?: string | null;
};

/** The subset of a Dodo payment used here. */
export type DodoPayment = {
  payment_id: string;
  status?: string | null;
  subscription_id?: string | null;
  customer: { customer_id: string; email?: string | null; name?: string | null };
  metadata?: Record<string, unknown> | null;
  charge_type?: string | null; // new | renewal | plan_change | on_demand
  service_periods?: { subscription_id?: string | null; starts_at: string; ends_at: string }[] | null;
  created_at?: string | null;
};

/** What the site keeps per subscription (the dodo_subscriptions table). */
export type SubscriptionRecord = {
  id: string;
  customer_id: string;
  status: string;
  quantity: number;
  paid_through: number | null;
  next_billing_at: number | null;
  cancel_at: number | null;
  refunded_at: number | null;
  ended_by: string | null;
};

/** An entitlement as license.ts / db.ts store it. */
export type PaidTerm = {
  tier: 'professional';
  max_users: number;
  expires_at: number;
  source: string;
};

export function toUnixSeconds(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Self-service purchasing needs the API key, the Professional product and the
 * webhook secret. Without the secret every payment notification is rejected,
 * so a checkout would take money that never becomes a license.
 */
export function dodoConfigured(env: {
  DODO_API_KEY?: string;
  DODO_PRODUCT_ID?: string;
  DODO_WEBHOOK_SECRET?: string;
}): boolean {
  return Boolean(env.DODO_API_KEY && env.DODO_PRODUCT_ID && env.DODO_WEBHOOK_SECRET);
}

/**
 * Whether this account may buy through Dodo. In live mode, everyone. In test
 * mode, only the accounts listed in DODO_TESTERS (comma separated): test mode
 * takes Dodo's published test cards, so on the live site an open test-mode
 * checkout would hand out paid licenses for nothing.
 */
export function billingOpenTo(env: { DODO_ENV?: string; DODO_TESTERS?: string }, email: string): boolean {
  if (env.DODO_ENV === 'live') return true;
  const who = email.trim().toLowerCase();
  if (!who) return false;
  return (env.DODO_TESTERS ?? '').split(',').some((t) => t.trim().toLowerCase() === who);
}

/** Valid number of users to buy: a whole number from 51 to 100,000. */
export function parsePaidUsers(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_PAID_USERS && n <= MAX_PAID_USERS ? n : null;
}

/**
 * The fields of a Dodo subscription the site keeps. `periodPaidThrough` is
 * set only while the subscription is active: Dodo moves a subscription whose
 * renewal payment fails to on_hold (or past_due), so an active subscription's
 * current period, up to its next billing date, has been paid for.
 */
export function subscriptionFields(sub: DodoSubscription) {
  const next = toUnixSeconds(sub.next_billing_date);
  return {
    status: sub.status,
    quantity: Number.isInteger(sub.quantity) ? sub.quantity : 0,
    next_billing_at: next,
    cancel_at: sub.cancel_at_next_billing_date ? next : null,
    periodPaidThrough: sub.status === 'active' ? next : null,
  };
}

/**
 * The end of the period a successful payment covered for this subscription,
 * from the payment's service periods. Null if the payment doesn't say.
 */
export function paymentPaidThrough(payment: DodoPayment, subscriptionId: string): number | null {
  let end: number | null = null;
  for (const p of payment.service_periods ?? []) {
    if (p.subscription_id && p.subscription_id !== subscriptionId) continue;
    const t = toUnixSeconds(p.ends_at);
    if (t !== null && (end === null || t > end)) end = t;
  }
  return end;
}

/**
 * Whether refunding this payment ends the subscription's paid term: a full
 * refund of the purchase or a renewal. Partial refunds, and refunds of a
 * plan change (Dodo refunds the difference when users are removed), leave the
 * term alone.
 */
export function refundEndsTerm(refund: { is_partial?: boolean | null }, chargeType: string | null | undefined): boolean {
  if (refund.is_partial !== false) return false;
  return chargeType === null || chargeType === undefined || chargeType === 'new' || chargeType === 'renewal';
}

/**
 * The paid term a customer's subscriptions give them: the one that runs
 * furthest (normally there is only one). Null if no payment ever completed,
 * in which case Dodo has nothing to say about the customer's entitlement.
 * A refunded subscription's term ends at the refund.
 */
export function paidTerm(
  subs: Pick<SubscriptionRecord, 'id' | 'quantity' | 'paid_through' | 'refunded_at'>[],
): PaidTerm | null {
  let best: PaidTerm | null = null;
  for (const s of subs) {
    if (s.paid_through === null) continue;
    const end = s.refunded_at === null ? s.paid_through : Math.min(s.refunded_at, s.paid_through);
    if (best === null || end > best.expires_at) {
      best = {
        tier: 'professional',
        max_users: Math.max(s.quantity, MIN_PAID_USERS),
        expires_at: end,
        source: `dodo:${s.id}`,
      };
    }
  }
  return best;
}
