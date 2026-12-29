// FastSpring API client: the handful of calls the portal makes, with plain
// fetch. Paths and payloads follow FastSpring's API reference
// (developer.fastspring.com/reference). All requests go to
// https://api.fastspring.com with HTTP Basic auth (an API username and
// password from Developer Tools > APIs > API Credentials) and a User-Agent,
// which FastSpring requires. The same credentials serve test and live
// orders: which one an order is depends on the storefront it was placed on.

import type { Env } from '../types';
import { refId, type FsSubscription } from './billing';

export class FastSpringApiError extends Error {
  override name = 'FastSpringApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
  ) {
    super(`FastSpring API ${status} ${code}: ${detail}`);
  }
}

const USER_AGENT = 'adpasssync-site/1.0';

function baseUrl(env: Env): string {
  return (env.FASTSPRING_API_BASE_URL || 'https://api.fastspring.com').replace(/\/+$/, '');
}

async function call<T>(env: Env, method: string, path: string, body?: unknown): Promise<T> {
  if (!env.FASTSPRING_API_USERNAME || !env.FASTSPRING_API_PASSWORD) {
    throw new FastSpringApiError(0, 'not_configured', 'FASTSPRING_API_USERNAME / FASTSPRING_API_PASSWORD are not set');
  }
  const res = await fetch(baseUrl(env) + path, {
    method,
    headers: {
      Authorization: `Basic ${btoa(`${env.FASTSPRING_API_USERNAME}:${env.FASTSPRING_API_PASSWORD}`)}`,
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON error page; reported below.
  }
  if (!res.ok) {
    // A JSON error is FastSpring's own explanation ('api_error'); anything
    // else (an HTML error page, say) is reported as a bare 'http_error'.
    const err = parsed && typeof parsed === 'object' ? (parsed as { error?: unknown; message?: unknown }) : null;
    if (err && (err.error !== undefined || typeof err.message === 'string')) {
      const detail = err.error !== undefined ? errorText(err.error) : String(err.message);
      throw new FastSpringApiError(res.status, 'api_error', detail);
    }
    throw new FastSpringApiError(res.status, 'http_error', text.slice(0, 200));
  }
  return parsed as T;
}

/**
 * FastSpring reports per-item failures inside a 200 response, as
 * `"result": "error"` with an `error` object; turn those into errors. Any
 * other result (a preview's, say) without an `error` counts as success.
 */
function checkResults(what: string, items: { result?: string; error?: unknown }[] | undefined): void {
  const bad = (items ?? []).find(
    (i) => (i.error !== undefined && i.error !== null) || i.result === 'error' || i.result === 'failure',
  );
  if (bad) throw new FastSpringApiError(400, `${what}_failed`, errorText(bad.error ?? bad));
}

/** FastSpring's error as one readable line: its `error` object is { field: message, ... }. */
function errorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const parts = Object.entries(err as Record<string, unknown>).map(([k, v]) =>
      typeof v === 'string' ? `${k}: ${v}` : `${k}: ${JSON.stringify(v)}`,
    );
    if (parts.length) return parts.join('; ');
  }
  return JSON.stringify(err);
}

const seg = encodeURIComponent;

type FsAccount = { id?: string; account?: string; contact?: { email?: string | null } | null };

/**
 * The FastSpring account for this email, created if FastSpring has none.
 * The email filter returns bare account IDs, so each candidate is read back
 * to make sure its email really matches.
 */
export async function findOrCreateAccount(
  env: Env,
  args: { email: string; name: string | null; company: string | null },
): Promise<string> {
  const want = args.email.trim().toLowerCase();
  const list = await call<{ accounts?: (string | FsAccount)[] }>(env, 'GET', `/accounts?email=${seg(args.email)}`);
  for (const a of (list?.accounts ?? []).slice(0, 5)) {
    const id = typeof a === 'string' ? a : (a.id ?? a.account);
    if (!id) continue;
    const full = await call<FsAccount>(env, 'GET', `/accounts/${seg(id)}`);
    if (full?.contact?.email?.trim().toLowerCase() === want) return id;
  }

  // FastSpring requires a first and last name on the account. The buyer can
  // correct them at checkout; they don't affect the license.
  const words = (args.name ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words[0] ?? args.email.split('@')[0] ?? 'Customer';
  const last = words.length > 1 ? words.slice(1).join(' ') : (args.company?.trim() || 'Customer');
  const created = await call<FsAccount & { result?: string; error?: unknown }>(env, 'POST', '/accounts', {
    contact: { first, last, email: args.email, ...(args.company ? { company: args.company } : {}) },
  });
  checkResults('account_create', [created]);
  const id = created?.account ?? created?.id;
  if (!id) throw new FastSpringApiError(502, 'no_account_id', 'account create returned no ID');
  return id;
}

/** The email on a FastSpring account; null if there's no such account. */
export async function getAccountEmail(env: Env, accountId: string): Promise<string | null> {
  try {
    const a = await call<FsAccount>(env, 'GET', `/accounts/${seg(accountId)}`);
    return a?.contact?.email?.trim() || null;
  } catch (e) {
    if (e instanceof FastSpringApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * A checkout session for `quantity` users of the Professional product, opened
 * by sending the buyer to its URL on the storefront. Creating it here, not in
 * the browser, means the product, quantity and account it credits can't be
 * changed client-side. The portal account's ID goes on the order as a tag.
 */
export async function createCheckoutSession(
  env: Env,
  args: { accountId: string; quantity: number; customerId: string },
): Promise<{ session_id: string; checkout_url: string }> {
  const res = await call<{ id?: string }>(env, 'POST', '/sessions', {
    account: args.accountId,
    items: [{ product: env.FASTSPRING_PRODUCT, quantity: args.quantity }],
    tags: { customer_id: args.customerId },
  });
  if (!res?.id) throw new FastSpringApiError(502, 'no_session_id', 'session create returned no ID');
  return { session_id: res.id, checkout_url: `${storefrontUrl(env)}/session/${seg(res.id)}` };
}

/** The storefront's base URL, e.g. https://adpasssync.test.onfastspring.com. */
export function storefrontUrl(env: Env): string {
  const s = env.FASTSPRING_STOREFRONT.trim().replace(/\/+$/, '');
  return /^https:\/\//i.test(s) ? s : `https://${s}`;
}

type SubscriptionUpdateResponse = {
  subscriptions?: {
    subscription?: string;
    result?: string;
    error?: unknown;
    currency?: string | null;
    proration?: { chargeAmount?: number | string | null; currency?: string | null } | null;
  }[];
};

type EstimateResponse = {
  isProratable?: boolean | null;
  prorationStatus?: string | null;
  currency?: string | null;
  amountDue?: { totalAmountDue?: number | string | null; currency?: string | null } | null;
};

/**
 * Changes the subscription's user count, prorated for the rest of the
 * period. With `preview`, changes nothing and returns what would be charged
 * (in major units, e.g. dollars).
 *
 * The preview uses FastSpring's estimate endpoint, which also says whether
 * the change can be prorated at all, and if not, why (its prorationStatus,
 * e.g. no default payment method): that reason is thrown as 'not_proratable'
 * so the customer sees it before trying the change.
 */
export async function changeSubscriptionQuantity(
  env: Env,
  subscriptionId: string,
  quantity: number,
  preview: boolean,
): Promise<{ charge_now: string | null; currency_code: string | null }> {
  if (preview) {
    const est = await call<EstimateResponse>(env, 'POST', '/subscriptions/estimate', {
      subscription: subscriptionId,
      product: env.FASTSPRING_PRODUCT,
      quantity,
      prorate: true,
    });
    if (est?.isProratable === false) {
      throw new FastSpringApiError(400, 'not_proratable', est.prorationStatus || 'not eligible for proration');
    }
    const amount = est?.amountDue?.totalAmountDue;
    const n = typeof amount === 'string' ? Number(amount) : amount;
    return {
      charge_now: typeof n === 'number' && Number.isFinite(n) ? String(n) : null,
      currency_code: est?.amountDue?.currency ?? est?.currency ?? null,
    };
  }
  const res = await call<SubscriptionUpdateResponse>(env, 'POST', '/subscriptions', {
    subscriptions: [{ subscription: subscriptionId, product: env.FASTSPRING_PRODUCT, quantity, prorate: true }],
  });
  checkResults('subscription_update', res?.subscriptions);
  return { charge_now: null, currency_code: null };
}

/** The subscription as FastSpring has it now; null if there's no such subscription. */
export async function getSubscription(env: Env, subscriptionId: string): Promise<FsSubscription | null> {
  try {
    const res = await call<FsSubscription & { subscriptions?: FsSubscription[] }>(
      env,
      'GET',
      `/subscriptions/${seg(subscriptionId)}`,
    );
    // A single ID returns the subscription itself; be lenient about a list.
    const sub = Array.isArray(res?.subscriptions) ? res.subscriptions[0] : res;
    if (!sub || (sub as { result?: string }).result === 'error') return null;
    return sub;
  } catch (e) {
    if (e instanceof FastSpringApiError && e.status === 404) return null;
    throw e;
  }
}

/** The subscription IDs an order paid for (initial purchases name them on their items). */
export async function getOrderSubscriptions(env: Env, orderId: string): Promise<string[] | null> {
  try {
    const res = await call<{ items?: { subscription?: unknown }[]; orders?: { items?: { subscription?: unknown }[] }[] }>(
      env,
      'GET',
      `/orders/${seg(orderId)}`,
    );
    const order = Array.isArray(res?.orders) ? res.orders[0] : res;
    return (order?.items ?? [])
      .map((i) => refId(i.subscription as never))
      .filter((s): s is string => s !== null);
  } catch (e) {
    if (e instanceof FastSpringApiError && e.status === 404) return null;
    throw e;
  }
}

/** Cancels now, not at the end of the period (used when a refund or chargeback ends the term). */
export async function cancelSubscriptionNow(env: Env, subscriptionId: string): Promise<void> {
  const res = await call<SubscriptionUpdateResponse>(
    env,
    'DELETE',
    `/subscriptions/${seg(subscriptionId)}?billingPeriod=0`,
  );
  checkResults('subscription_cancel', res?.subscriptions);
}

/**
 * An authenticated link to the buyer's FastSpring account page (payment
 * method, invoices, cancellation), opened on its Subscriptions tab.
 * Short-lived: create one per click, never cache.
 */
export async function createAccountManagementUrl(env: Env, accountId: string): Promise<string> {
  const res = await call<{ accounts?: { url?: string; result?: string; error?: unknown }[] }>(
    env,
    'GET',
    `/accounts/${seg(accountId)}/authenticate?sessionExpireMinutes=30`,
  );
  checkResults('account_authenticate', res?.accounts);
  const url = res?.accounts?.[0]?.url;
  if (!url) throw new FastSpringApiError(502, 'no_url', 'authenticate returned no URL');
  return `${url}#/subscriptions`;
}
