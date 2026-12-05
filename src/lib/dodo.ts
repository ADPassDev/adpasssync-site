// Dodo Payments API client: the handful of calls the portal makes, with plain
// fetch. Paths and payloads follow Dodo's API reference
// (docs.dodopayments.com/api-reference). Requests and responses are
// snake_case JSON, authenticated with `Authorization: Bearer <API key>`.
// Test-mode keys only work against test.dodopayments.com, live keys against
// live.dodopayments.com.

import type { Env } from '../types';
import type { DodoPayment, DodoSubscription } from './billing';

export class DodoApiError extends Error {
  override name = 'DodoApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string,
  ) {
    super(`Dodo API ${status} ${code}: ${detail}`);
  }
}

function baseUrl(env: Env): string {
  if (env.DODO_API_BASE_URL) return env.DODO_API_BASE_URL.replace(/\/+$/, '');
  return env.DODO_ENV === 'live' ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';
}

async function call<T>(env: Env, method: string, path: string, body?: unknown): Promise<T> {
  if (!env.DODO_API_KEY) throw new DodoApiError(0, 'not_configured', 'DODO_API_KEY is not set');
  const res = await fetch(baseUrl(env) + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.DODO_API_KEY}`,
      'Content-Type': 'application/json',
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
    const err = (parsed ?? {}) as { code?: string; message?: string };
    throw new DodoApiError(res.status, err.code ?? 'http_error', err.message ?? text.slice(0, 200));
  }
  return parsed as T;
}

const seg = encodeURIComponent;

export type DodoCustomer = { customer_id: string; email: string; name?: string | null };

export async function getDodoCustomer(env: Env, dodoCustomerId: string): Promise<DodoCustomer> {
  return call<DodoCustomer>(env, 'GET', `/customers/${seg(dodoCustomerId)}`);
}

/** The Dodo customer for this email, created if Dodo has none. */
export async function findOrCreateDodoCustomer(env: Env, email: string, name: string | null): Promise<string> {
  const want = email.trim().toLowerCase();
  const list = await call<{ items?: DodoCustomer[] }>(env, 'GET', `/customers?email=${seg(email)}&page_size=100`);
  // The filter isn't documented as an exact match, so check it here.
  const existing = list?.items?.find((c) => c.email?.trim().toLowerCase() === want);
  if (existing) return existing.customer_id;
  const created = await call<DodoCustomer>(env, 'POST', '/customers', { email, name: name || email });
  return created.customer_id;
}

/**
 * A hosted checkout for `quantity` users of the Professional product, opened
 * by redirecting to checkout_url. Creating it here, not in the browser, means
 * the product, quantity and account it credits can't be changed client-side.
 */
export async function createCheckoutSession(
  env: Env,
  args: { dodoCustomerId: string; quantity: number; customerId: string; returnUrl: string },
): Promise<{ session_id: string; checkout_url: string }> {
  const res = await call<{ session_id: string; checkout_url: string | null }>(env, 'POST', '/checkouts', {
    product_cart: [{ product_id: env.DODO_PRODUCT_ID, quantity: args.quantity }],
    customer: { customer_id: args.dodoCustomerId },
    metadata: { customer_id: args.customerId },
    return_url: args.returnUrl,
  });
  if (!res?.checkout_url) throw new DodoApiError(502, 'no_checkout_url', 'checkout session has no checkout_url');
  return { session_id: res.session_id, checkout_url: res.checkout_url };
}

type ChangePlanPreview = {
  immediate_charge?: { summary?: { total_amount?: number | null; currency?: string | null } | null } | null;
};

/**
 * Changes the subscription's user count, charging or refunding the prorated
 * difference for the rest of the period straight away. With `preview`,
 * changes nothing and returns what would be charged now.
 */
export async function changeSubscriptionQuantity(
  env: Env,
  subscriptionId: string,
  quantity: number,
  preview: boolean,
): Promise<{ charge_now: string | null; currency_code: string | null }> {
  const body = {
    product_id: env.DODO_PRODUCT_ID,
    quantity,
    proration_billing_mode: 'prorated_immediately',
  };
  const path = `/subscriptions/${seg(subscriptionId)}/change-plan${preview ? '/preview' : ''}`;
  if (!preview) {
    await call(env, 'POST', path, body);
    return { charge_now: null, currency_code: null };
  }
  const data = await call<ChangePlanPreview>(env, 'POST', path, body);
  const summary = data?.immediate_charge?.summary;
  return {
    charge_now: typeof summary?.total_amount === 'number' ? String(summary.total_amount) : null,
    currency_code: summary?.currency ?? null,
  };
}

/** The subscription as Dodo has it now; null if this Dodo account has no such subscription. */
export async function getDodoSubscription(env: Env, subscriptionId: string): Promise<DodoSubscription | null> {
  try {
    return await call<DodoSubscription>(env, 'GET', `/subscriptions/${seg(subscriptionId)}`);
  } catch (e) {
    if (e instanceof DodoApiError && e.status === 404) return null;
    throw e;
  }
}

/** The payment as Dodo has it now; null if this Dodo account has no such payment. */
export async function getDodoPayment(env: Env, paymentId: string): Promise<DodoPayment | null> {
  try {
    return await call<DodoPayment>(env, 'GET', `/payments/${seg(paymentId)}`);
  } catch (e) {
    if (e instanceof DodoApiError && e.status === 404) return null;
    throw e;
  }
}

/** Cancels now, not at the end of the period (used when a refund or lost dispute ends the term). */
export async function cancelSubscriptionNow(env: Env, subscriptionId: string): Promise<void> {
  // Only the status: Dodo refuses some status changes combined with other fields.
  await call(env, 'PATCH', `/subscriptions/${seg(subscriptionId)}`, { status: 'cancelled' });
}

/**
 * An authenticated link to Dodo's customer portal (payment method, invoices,
 * cancellation). Short-lived: create one per click, never cache.
 */
export async function createPortalSession(env: Env, dodoCustomerId: string, returnUrl: string): Promise<string> {
  const data = await call<{ link: string }>(
    env,
    'POST',
    `/customers/${seg(dodoCustomerId)}/customer-portal/session?return_url=${seg(returnUrl)}`,
  );
  return data.link;
}
