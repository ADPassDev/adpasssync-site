// Tests for src/lib/dodo-signature.ts and src/lib/billing.ts. Run with `npm test`.
//
// Valid signatures come from Node's crypto.createHmac and from the Standard
// Webhooks reference test vector, not from the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyDodoSignature } from '../src/lib/dodo-signature.ts';
import {
  MIN_PAID_USERS,
  billingOpenTo,
  dodoConfigured,
  paidTerm,
  parsePaidUsers,
  paymentPaidThrough,
  refundEndsTerm,
  subscriptionFields,
  type DodoPayment,
  type DodoSubscription,
} from '../src/lib/billing.ts';

const KEY = Buffer.from('adpasssync-test-signing-key-0123');
const SECRET = `whsec_${KEY.toString('base64')}`;
const ID = 'msg_2KWPBgLlAfxdpx2AI54pPJ85f4W';
const BODY = '{"business_id":"bus_1","type":"subscription.active","timestamp":"2026-12-05T10:00:00Z","data":{}}';
const TS = 1700000000;

function sign(body: string, ts: number, id = ID, key: Buffer = KEY): string {
  return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
}
function headers(signature: string | null, ts: number | string | null = TS, id: string | null = ID) {
  return { id, timestamp: ts === null ? null : String(ts), signature };
}

test('accepts the Standard Webhooks reference vector', async () => {
  const r = await verifyDodoSignature(
    '{"test": 2432232314}',
    headers('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=', 1614265330, 'msg_p5jXN8AQM9LWM0D4loKWxJek'),
    'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
    1614265330 * 1000,
  );
  assert.deepEqual(r, { ok: true });
});

test('accepts a fresh signature, with or without the whsec_ prefix', async () => {
  assert.deepEqual(await verifyDodoSignature(BODY, headers(sign(BODY, TS)), SECRET, TS * 1000 + 60_000), { ok: true });
  assert.equal((await verifyDodoSignature(BODY, headers(sign(BODY, TS)), KEY.toString('base64'), TS * 1000)).ok, true);
});

test('rejects a changed body, id or timestamp, and the wrong secret', async () => {
  const sig = sign(BODY, TS);
  assert.equal((await verifyDodoSignature(BODY + ' ', headers(sig), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig, TS, 'msg_other'), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig, TS + 1), SECRET, TS * 1000)).ok, false);
  const other = `whsec_${Buffer.from('a-different-signing-key-45678901').toString('base64')}`;
  assert.equal((await verifyDodoSignature(BODY, headers(sig), other, TS * 1000)).ok, false);
});

test('rejects missing or malformed headers and an empty secret', async () => {
  const sig = sign(BODY, TS);
  assert.equal((await verifyDodoSignature(BODY, headers(null), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig, null), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig, TS, null), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig, 'soon'), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig.replace('v1,', 'v2,')), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers('v1,not base64!'), SECRET, TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig), '', TS * 1000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig), 'whsec_', TS * 1000)).ok, false);
});

test('rejects timestamps more than 5 minutes off, either way', async () => {
  const sig = sign(BODY, TS);
  assert.equal((await verifyDodoSignature(BODY, headers(sig), SECRET, TS * 1000 + 301_000)).ok, false);
  assert.equal((await verifyDodoSignature(BODY, headers(sig), SECRET, TS * 1000 - 301_000)).ok, false);
});

test('accepts when any one of several signatures matches (secret rotation)', async () => {
  const stale = sign(BODY, TS, ID, Buffer.from('an-old-signing-key-0000000000000'));
  const header = `${stale} v1a,xyz ${sign(BODY, TS)}`;
  assert.equal((await verifyDodoSignature(BODY, headers(header), SECRET, TS * 1000)).ok, true);
});

function sub(over: Partial<DodoSubscription> = {}): DodoSubscription {
  return {
    subscription_id: 'sub_01',
    status: 'active',
    product_id: 'pdt_pro',
    quantity: 250,
    customer: { customer_id: 'cus_01', email: 'buyer@example.com' },
    next_billing_date: '2027-11-16T10:00:00Z',
    previous_billing_date: '2026-11-16T10:00:00Z',
    cancel_at_next_billing_date: false,
    ...over,
  };
}

test('an active subscription has paid up to its next billing date', () => {
  const f = subscriptionFields(sub());
  assert.equal(f.quantity, 250);
  assert.equal(f.periodPaidThrough, Date.parse('2027-11-16T10:00:00Z') / 1000);
  assert.equal(f.next_billing_at, Date.parse('2027-11-16T10:00:00Z') / 1000);
  assert.equal(f.cancel_at, null);
});

test('an on_hold, pending or cancelled subscription extends nothing; a cancel at period end is recorded', () => {
  for (const status of ['on_hold', 'past_due', 'pending', 'cancelled', 'failed', 'expired']) {
    assert.equal(subscriptionFields(sub({ status })).periodPaidThrough, null, status);
  }
  const f = subscriptionFields(sub({ cancel_at_next_billing_date: true }));
  assert.equal(f.cancel_at, Date.parse('2027-11-16T10:00:00Z') / 1000);
  assert.equal(f.periodPaidThrough, f.cancel_at, 'still paid up to then');
});

function payment(over: Partial<DodoPayment> = {}): DodoPayment {
  return {
    payment_id: 'pay_01',
    subscription_id: 'sub_01',
    customer: { customer_id: 'cus_01' },
    charge_type: 'new',
    service_periods: [{ subscription_id: 'sub_01', starts_at: '2026-11-16T10:00:00Z', ends_at: '2027-11-16T10:00:00Z' }],
    ...over,
  };
}

test('a payment covers the end of its service period for that subscription', () => {
  assert.equal(paymentPaidThrough(payment(), 'sub_01'), Date.parse('2027-11-16T10:00:00Z') / 1000);
  assert.equal(paymentPaidThrough(payment({ service_periods: null }), 'sub_01'), null);
  assert.equal(paymentPaidThrough(payment(), 'sub_other'), null);
  const p = payment({
    service_periods: [
      { subscription_id: 'sub_01', starts_at: '2026-11-16T10:00:00Z', ends_at: '2027-11-16T10:00:00Z' },
      { subscription_id: 'sub_01', starts_at: '2027-11-16T10:00:00Z', ends_at: '2028-11-16T10:00:00Z' },
    ],
  });
  assert.equal(paymentPaidThrough(p, 'sub_01'), Date.parse('2028-11-16T10:00:00Z') / 1000);
});

test('only a full refund of a purchase or renewal ends the term', () => {
  assert.equal(refundEndsTerm({ is_partial: false }, 'new'), true);
  assert.equal(refundEndsTerm({ is_partial: false }, 'renewal'), true);
  assert.equal(refundEndsTerm({ is_partial: false }, null), true, 'unknown charge type: assume the purchase');
  assert.equal(refundEndsTerm({ is_partial: true }, 'new'), false, 'partial refund');
  assert.equal(refundEndsTerm({ is_partial: false }, 'plan_change'), false, 'credit for fewer users');
  assert.equal(refundEndsTerm({}, 'new'), false, 'not known to be a full refund');
});

test('paid term: none until a payment completes', () => {
  assert.equal(paidTerm([]), null);
  assert.equal(paidTerm([{ id: 'sub_01', quantity: 250, paid_through: null, refunded_at: null }]), null);
});

test('paid term: runs to the paid-through date; cancelling does not shorten it', () => {
  assert.deepEqual(paidTerm([{ id: 'sub_01', quantity: 250, paid_through: 2000, refunded_at: null }]), {
    tier: 'professional',
    max_users: 250,
    expires_at: 2000,
    source: 'dodo:sub_01',
  });
});

test('paid term: a refund ends it at the refund', () => {
  assert.equal(paidTerm([{ id: 'sub_01', quantity: 250, paid_through: 2000, refunded_at: 1500 }])!.expires_at, 1500);
});

test('paid term: the subscription that runs furthest wins; never below 51 users', () => {
  const t = paidTerm([
    { id: 'sub_old', quantity: 400, paid_through: 1000, refunded_at: null },
    { id: 'sub_new', quantity: 10, paid_through: 3000, refunded_at: null },
  ]);
  assert.deepEqual(t, { tier: 'professional', max_users: MIN_PAID_USERS, expires_at: 3000, source: 'dodo:sub_new' });
});

test('users to buy: whole numbers from 51 to 100,000', () => {
  assert.equal(parsePaidUsers(51), 51);
  assert.equal(parsePaidUsers('250'), 250);
  for (const bad of [50, 0, -1, 51.5, 100001, '', 'abc', null, undefined]) {
    assert.equal(parsePaidUsers(bad), null, String(bad));
  }
});

test('live billing is open to everyone', () => {
  assert.equal(billingOpenTo({ DODO_ENV: 'live' }, 'anyone@example.com'), true);
  assert.equal(billingOpenTo({ DODO_ENV: 'live', DODO_TESTERS: 'tester@example.com' }, 'anyone@example.com'), true);
});

test('test-mode billing is only for the named testers', () => {
  const env = { DODO_ENV: 'test', DODO_TESTERS: ' Tester@Example.com , second@example.com,' };
  assert.equal(billingOpenTo(env, 'tester@example.com'), true, 'case and spaces ignored');
  assert.equal(billingOpenTo(env, 'SECOND@example.com'), true);
  assert.equal(billingOpenTo(env, 'outsider@example.com'), false);
  assert.equal(billingOpenTo(env, ''), false, 'an empty entry matches nobody');
  assert.equal(billingOpenTo(env, 'tester@example.com.evil.test'), false, 'whole addresses only');
});

test('test mode with no testers, or an unknown mode, is closed', () => {
  assert.equal(billingOpenTo({ DODO_ENV: 'test' }, 'tester@example.com'), false);
  assert.equal(billingOpenTo({ DODO_ENV: 'test', DODO_TESTERS: '' }, 'tester@example.com'), false);
  assert.equal(billingOpenTo({ DODO_ENV: 'Live', DODO_TESTERS: '' }, 'tester@example.com'), false);
  assert.equal(billingOpenTo({}, 'tester@example.com'), false);
});

test('purchasing stays off until every Dodo setting is present, the webhook secret included', () => {
  const full = { DODO_API_KEY: 'dodo_test_x', DODO_PRODUCT_ID: 'pdt_x', DODO_WEBHOOK_SECRET: 'whsec_eA==' };
  assert.equal(dodoConfigured(full), true);
  for (const name of ['DODO_API_KEY', 'DODO_PRODUCT_ID', 'DODO_WEBHOOK_SECRET']) {
    assert.equal(dodoConfigured({ ...full, [name]: '' }), false, `${name} empty`);
    assert.equal(dodoConfigured({ ...full, [name]: undefined }), false, `${name} missing`);
  }
});
