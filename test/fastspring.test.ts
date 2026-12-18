// Tests for src/lib/fastspring-signature.ts and src/lib/billing.ts. Run with
// `npm test`.
//
// Valid signatures come from Node's crypto.createHmac, the way FastSpring's
// own Node example computes them, not from the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyFastSpringSignature } from '../src/lib/fastspring-signature.ts';
import {
  MIN_PAID_USERS,
  billingOpenTo,
  countsFor,
  fastspringConfigured,
  paidTerm,
  parsePaidUsers,
  refId,
  returnEndsTerm,
  subscriptionFields,
  timeField,
  type FsSubscription,
} from '../src/lib/billing.ts';

const SECRET = 'adpasssync-test-webhook-secret';
const BODY = '{"events":[{"id":"evt1","live":false,"processed":false,"type":"subscription.activated","created":1426560444800,"data":{}}]}';

function sign(body: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(body).digest('base64');
}

test('accepts the signature FastSpring computes over the raw body', async () => {
  assert.deepEqual(await verifyFastSpringSignature(BODY, sign(BODY), SECRET), { ok: true });
});

test('rejects a changed body, the wrong secret and a re-serialised body', async () => {
  const sig = sign(BODY);
  assert.equal((await verifyFastSpringSignature(BODY.replace('evt1', 'evt2'), sig, SECRET)).ok, false);
  assert.equal((await verifyFastSpringSignature(BODY, sign(BODY, 'other'), SECRET)).ok, false);
  const reserialised = JSON.stringify(JSON.parse(BODY), null, 1);
  assert.equal((await verifyFastSpringSignature(reserialised, sig, SECRET)).ok, false);
});

test('rejects a missing or malformed signature, and an empty secret', async () => {
  assert.equal((await verifyFastSpringSignature(BODY, null, SECRET)).ok, false);
  assert.equal((await verifyFastSpringSignature(BODY, '', SECRET)).ok, false);
  assert.equal((await verifyFastSpringSignature(BODY, 'not base64!', SECRET)).ok, false);
  assert.equal((await verifyFastSpringSignature(BODY, Buffer.from('short').toString('base64'), SECRET)).ok, false);
  assert.equal((await verifyFastSpringSignature(BODY, sign(BODY, ''), '')).ok, false);
});

test('dates: seconds, milliseconds and ISO 8601 all read as unix seconds', () => {
  assert.equal(timeField({ nextInSeconds: 1926201600 }, 'next'), 1926201600);
  assert.equal(timeField({ next: 1926201600000 }, 'next'), 1926201600);
  assert.equal(timeField({ nextValue: 1926201600000 }, 'next'), 1926201600);
  assert.equal(timeField({ nextChargeDate: '2031-01-15T00:00:00.000Z' }, 'nextChargeDate'), 1926201600);
  assert.equal(timeField({ next: null }, 'next'), null);
  assert.equal(timeField({}, 'next'), null);
});

test('references: an ID string or an expanded object', () => {
  assert.equal(refId('abc'), 'abc');
  assert.equal(refId({ id: 'abc', contact: {} }), 'abc');
  assert.equal(refId({ product: 'adpasssync-professional' }), 'adpasssync-professional');
  assert.equal(refId(null), null);
  assert.equal(refId(''), null);
});

const NEXT = 1926201600; // 2031-01-15
function sub(over: Partial<FsSubscription> & Record<string, unknown>): FsSubscription {
  return { id: 'sub1', active: true, state: 'active', product: 'p', quantity: 120, account: 'acc', next: NEXT * 1000, ...over };
}

test('an active subscription has paid up to its next charge date', () => {
  assert.deepEqual(subscriptionFields(sub({})), {
    status: 'active',
    quantity: 120,
    next_billing_at: NEXT,
    cancel_at: null,
    periodPaidThrough: NEXT,
  });
});

test('a canceled subscription keeps the period it paid for and deactivates at its end', () => {
  const f = subscriptionFields(sub({ state: 'canceled', deactivationDateInSeconds: NEXT }));
  assert.equal(f.cancel_at, NEXT);
  assert.equal(f.periodPaidThrough, NEXT);
  assert.equal(f.next_billing_at, null);
  // Without a deactivation date, the next charge date (which won't happen) is the end.
  assert.equal(subscriptionFields(sub({ state: 'canceled' })).cancel_at, NEXT);
});

test('overdue, trial, paused and deactivated subscriptions extend nothing', () => {
  for (const state of ['overdue', 'trial', 'paused']) {
    assert.equal(subscriptionFields(sub({ state })).periodPaidThrough, null, state);
  }
  const gone = subscriptionFields(sub({ state: 'deactivated', active: false }));
  assert.equal(gone.periodPaidThrough, null);
  assert.equal(gone.cancel_at, null);
  assert.equal(subscriptionFields(sub({ state: 'overdue' })).next_billing_at, NEXT);
});

test('returns: a chargeback always ends the term', () => {
  assert.equal(returnEndsTerm({ type: 'CHARGEBACK', items: [{ refundType: 'Partial Refund' }] }, 'proration'), 'chargeback');
  assert.equal(returnEndsTerm({ type: 'chargeback' }, null), 'chargeback');
});

test('returns: only a full refund of the purchase or a renewal ends the term', () => {
  const full = { type: 'RETURN', refundSourceComponent: 'refund', items: [{ refundType: 'Full Refund' }] };
  assert.equal(returnEndsTerm(full, 'purchase'), 'refund');
  assert.equal(returnEndsTerm(full, 'renewal'), 'refund');
  assert.equal(returnEndsTerm(full, 'proration'), null);
  assert.equal(returnEndsTerm(full, null), null);
  assert.equal(returnEndsTerm({ ...full, items: [{ refundType: 'Partial Refund' }] }, 'purchase'), null);
  assert.equal(returnEndsTerm({ ...full, items: [{ refundType: 'Full Refund' }, { refundType: 'Partial Refund' }] }, 'purchase'), null);
  assert.equal(returnEndsTerm({ ...full, items: [] }, 'purchase'), null);
  assert.equal(returnEndsTerm({ ...full, refundSourceComponent: 'subscription_plan_change' }, 'purchase'), null);
});

test('paid term: none until a payment completes', () => {
  assert.equal(paidTerm([]), null);
  assert.equal(paidTerm([{ id: 's', quantity: 100, paid_through: null, refunded_at: null }]), null);
});

test('paid term: runs to the paid-through date, from the FastSpring subscription', () => {
  assert.deepEqual(paidTerm([{ id: 's', quantity: 100, paid_through: NEXT, refunded_at: null }]), {
    tier: 'professional',
    max_users: 100,
    expires_at: NEXT,
    source: 'fastspring:s',
  });
});

test('paid term: a refund ends it at the refund; the furthest wins; never below 51 users', () => {
  assert.equal(paidTerm([{ id: 's', quantity: 100, paid_through: NEXT, refunded_at: 1000 }])!.expires_at, 1000);
  const t = paidTerm([
    { id: 'a', quantity: 10, paid_through: NEXT + 5, refunded_at: null },
    { id: 'b', quantity: 500, paid_through: NEXT, refunded_at: null },
  ])!;
  assert.equal(t.source, 'fastspring:a');
  assert.equal(t.max_users, MIN_PAID_USERS);
});

test('users to buy: whole numbers from 51 to 100,000', () => {
  assert.equal(parsePaidUsers(51), 51);
  assert.equal(parsePaidUsers('100'), 100);
  assert.equal(parsePaidUsers(100_000), 100_000);
  for (const bad of [50, 100_001, 51.5, '', ' ', 'abc', null, undefined, -1]) assert.equal(parsePaidUsers(bad), null, String(bad));
});

test('live billing is open to everyone; test billing only to named testers', () => {
  assert.equal(billingOpenTo({ FASTSPRING_ENV: 'live' }, 'a@b.c'), true);
  const env = { FASTSPRING_ENV: 'test', FASTSPRING_TESTERS: ' Tester@Example.com , other@example.com' };
  assert.equal(billingOpenTo(env, 'tester@example.com'), true);
  assert.equal(billingOpenTo(env, 'stranger@example.com'), false);
  assert.equal(billingOpenTo({ FASTSPRING_ENV: 'test' }, 'tester@example.com'), false);
  assert.equal(billingOpenTo({ FASTSPRING_ENV: 'test', FASTSPRING_TESTERS: '' }, ''), false);
});

test('test orders never grant anything in live mode, and only to testers in test mode', () => {
  const live = { FASTSPRING_ENV: 'live' };
  const testing = { FASTSPRING_ENV: 'test', FASTSPRING_TESTERS: 'tester@example.com' };
  assert.equal(countsFor(live, true, 'a@b.c'), true);
  assert.equal(countsFor(live, false, 'a@b.c'), false);
  assert.equal(countsFor(live, null, 'a@b.c'), false);
  assert.equal(countsFor(testing, false, 'tester@example.com'), true);
  assert.equal(countsFor(testing, false, 'stranger@example.com'), false);
  // Real money counts whatever the mode.
  assert.equal(countsFor(testing, true, 'stranger@example.com'), true);
});

test('purchasing stays off until every FastSpring setting is present, the webhook secret included', () => {
  const all = {
    FASTSPRING_API_USERNAME: 'u',
    FASTSPRING_API_PASSWORD: 'p',
    FASTSPRING_PRODUCT: 'adpasssync-professional',
    FASTSPRING_STOREFRONT: 'adargus.test.onfastspring.com/adpasssync',
    FASTSPRING_WEBHOOK_SECRET: 's',
  };
  assert.equal(fastspringConfigured(all), true);
  for (const k of Object.keys(all)) {
    assert.equal(fastspringConfigured({ ...all, [k]: '' }), false, k);
  }
});
