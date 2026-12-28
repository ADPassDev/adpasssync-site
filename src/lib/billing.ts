// FastSpring subscriptions -> what the customer has paid for.
//
// Pricing: 50 active AD users are free and built into the product. Past that,
// customers pay $5 per user per year for every user, the first 50 included,
// so a FastSpring subscription's quantity is the license's user count, and
// the site only sells 51 and up (checkout sessions are created server-side
// with the quantity).
//
// The paid term is the end of the latest billing period a payment covered:
//   - a cancellation doesn't shorten it; the customer keeps what they paid for
//     until it runs out, and the subscription just doesn't renew;
//   - a full refund of the purchase or a renewal, or a chargeback, ends it at
//     once;
//   - a failed renewal (overdue) doesn't extend it until the payment succeeds.
//
// Pure functions, no imports, so test/fastspring.test.ts can load them directly.

export const MIN_PAID_USERS = 51;
export const MAX_PAID_USERS = 100_000;

/** A FastSpring reference: an ID string, or (with webhook expansion on) an object carrying it. */
export type FsRef = string | { id?: string | null; [k: string]: unknown } | null | undefined;

/**
 * The subset of a FastSpring subscription (webhook `data`, or
 * GET /subscriptions/{id}) used here. Dates come in several forms
 * (`next` in ms, `nextInSeconds`, `nextChargeDate` as ISO 8601); see timeField.
 */
export type FsSubscription = {
  id?: string | null;
  subscription?: string | null;
  active?: boolean | null;
  // active | trial | overdue | canceled | paused | deactivated
  state?: string | null;
  live?: boolean | null;
  product?: FsRef;
  quantity?: number | null;
  account?: FsRef;
  tags?: Record<string, unknown> | string | null;
  [k: string]: unknown;
};

/** The subset of a return.created event used here. */
export type FsReturn = {
  return?: string | null;
  type?: string | null; // RETURN | CHARGEBACK
  refundSourceComponent?: string | null; // refund | subscription_plan_change | dispute
  original?: { id?: string | null; order?: string | null } | null;
  items?: { refundType?: string | null }[] | null;
  live?: boolean | null;
};

/** What the site keeps per subscription (the fastspring_subscriptions table). */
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

/** The ID in a FastSpring reference, whether it's a string or an expanded object. */
export function refId(ref: FsRef): string | null {
  if (typeof ref === 'string') return ref || null;
  if (ref && typeof ref === 'object') {
    for (const k of ['id', 'subscription', 'account', 'order', 'product', 'path']) {
      const v = ref[k];
      if (typeof v === 'string' && v) return v;
    }
  }
  return null;
}

/**
 * A FastSpring date field as unix seconds. FastSpring sends each date several
 * ways (`next` and `nextValue` in ms, `nextInSeconds`, and sometimes an ISO
 * 8601 string such as `nextChargeDate`); take whichever is present.
 */
export function timeField(obj: Record<string, unknown>, name: string): number | null {
  const secs = obj[`${name}InSeconds`];
  if (typeof secs === 'number' && Number.isFinite(secs)) return Math.floor(secs);
  for (const key of [`${name}Value`, name]) {
    const v = obj[key];
    // Epoch ms has 13 digits these days; anything below 1e11 is seconds.
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.floor(v > 1e11 ? v / 1000 : v);
    if (typeof v === 'string' && v) {
      if (/^\d+$/.test(v)) {
        const n = Number(v);
        return Math.floor(n > 1e11 ? n / 1000 : n);
      }
      const t = toUnixSeconds(v);
      if (t !== null) return t;
    }
  }
  return null;
}

/**
 * Self-service purchasing needs API credentials, the product, the storefront
 * and the webhook secret. Without the secret every payment notification is
 * rejected, so a checkout would take money that never becomes a license.
 */
export function fastspringConfigured(env: {
  FASTSPRING_API_USERNAME?: string;
  FASTSPRING_API_PASSWORD?: string;
  FASTSPRING_PRODUCT?: string;
  FASTSPRING_STOREFRONT?: string;
  FASTSPRING_WEBHOOK_SECRET?: string;
}): boolean {
  return Boolean(
    env.FASTSPRING_API_USERNAME &&
      env.FASTSPRING_API_PASSWORD &&
      env.FASTSPRING_PRODUCT &&
      env.FASTSPRING_STOREFRONT &&
      env.FASTSPRING_WEBHOOK_SECRET,
  );
}

/**
 * Whether this account may buy. In live mode, everyone. In test mode, only
 * the accounts listed in FASTSPRING_TESTERS (comma separated): test orders
 * take FastSpring's published test cards, so on the live site an open
 * test-mode checkout would hand out paid licenses for nothing.
 */
export function billingOpenTo(env: { FASTSPRING_ENV?: string; FASTSPRING_TESTERS?: string }, email: string): boolean {
  if (env.FASTSPRING_ENV === 'live') return true;
  const who = email.trim().toLowerCase();
  if (!who) return false;
  return (env.FASTSPRING_TESTERS ?? '').split(',').some((t) => t.trim().toLowerCase() === who);
}

/**
 * Whether an event or subscription may grant anything to this account. Live
 * (real-money) ones always may. Test ones only in test mode and only for
 * named testers: in live mode a test order is never a reason to license.
 */
export function countsFor(
  env: { FASTSPRING_ENV?: string; FASTSPRING_TESTERS?: string },
  live: boolean | null | undefined,
  email: string,
): boolean {
  if (live === true) return true;
  if (env.FASTSPRING_ENV === 'live') return false;
  return billingOpenTo(env, email);
}

/** Valid number of users to buy: a whole number from 51 to 100,000. */
export function parsePaidUsers(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_PAID_USERS && n <= MAX_PAID_USERS ? n : null;
}

/**
 * The fields of a FastSpring subscription the site keeps. `periodPaidThrough`
 * is set only while the current period has been paid for:
 *   - active: FastSpring moves a subscription whose renewal fails to
 *     overdue, so an active one has paid up to its next charge date;
 *   - canceled (and still active): it won't renew, and deactivates at the
 *     end of the period it has paid for.
 * Overdue, trial, paused and deactivated subscriptions extend nothing.
 */
export function subscriptionFields(sub: FsSubscription) {
  const s = sub as Record<string, unknown>;
  const state = typeof sub.state === 'string' ? sub.state : sub.active ? 'active' : 'deactivated';
  const next = timeField(s, 'next') ?? timeField(s, 'nextChargeDate');
  const canceled = state === 'canceled' && sub.active !== false;
  const cancelAt = canceled ? (timeField(s, 'deactivationDate') ?? timeField(s, 'end') ?? next) : null;
  let periodPaidThrough: number | null = null;
  if (state === 'active' && sub.active !== false) periodPaidThrough = next;
  else if (canceled) periodPaidThrough = cancelAt;
  return {
    status: state,
    quantity: Number.isInteger(sub.quantity) ? (sub.quantity as number) : 0,
    next_billing_at: state === 'active' || state === 'overdue' ? next : null,
    cancel_at: cancelAt,
    periodPaidThrough,
  };
}

/**
 * Whether a return (refund) ends the subscription's paid term.
 *   - A CHARGEBACK always does.
 *   - A RETURN does when it fully refunds the initial purchase or a renewal.
 *     Partial refunds, refunds FastSpring makes when the user count goes
 *     down (subscription_plan_change), and refunds of a proration charge
 *     (users added mid-year) leave the term alone.
 * `orderKind` is how the site recorded the refunded order:
 * 'purchase' | 'renewal' | 'proration'.
 */
export function returnEndsTerm(ret: FsReturn, orderKind: string | null | undefined): 'refund' | 'chargeback' | null {
  if ((ret.type ?? '').toUpperCase() === 'CHARGEBACK') return 'chargeback';
  if (ret.refundSourceComponent === 'subscription_plan_change') return null;
  if (orderKind !== 'purchase' && orderKind !== 'renewal') return null;
  const items = ret.items ?? [];
  if (items.length === 0) return null;
  return items.every((i) => (i.refundType ?? '').toLowerCase() === 'full refund') ? 'refund' : null;
}

/**
 * The paid term a customer's subscriptions give them: the one that runs
 * furthest (normally there is only one). Null if no payment ever completed,
 * in which case FastSpring has nothing to say about the customer's
 * entitlement. A refunded subscription's term ends at the refund.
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
        source: `fastspring:${s.id}`,
      };
    }
  }
  return best;
}
