// POST /api/dodo/webhook — Dodo Payments webhooks.
//
// Add a webhook endpoint in the Dodo dashboard (Developer > Webhooks) for
// subscription.*, payment.succeeded, refund.succeeded, dispute.lost and
// dispute.accepted, and put its signing secret (whsec_...) in
// DODO_WEBHOOK_SECRET. No session: authenticity comes from the
// webhook-signature header alone (Standard Webhooks).

import { Hono } from 'hono';
import type { Env, Variables } from '../types';
import { verifyDodoSignature } from '../lib/dodo-signature';
import { handleDodoEvent, type DodoEvent } from '../lib/dodo-sync';

const dodo = new Hono<{ Bindings: Env; Variables: Variables }>();

dodo.post('/webhook', async (c) => {
  // The signature covers the exact bytes Dodo sent, so verify before parsing.
  const raw = await c.req.text();
  const webhookId = c.req.header('webhook-id');
  const check = await verifyDodoSignature(
    raw,
    { id: webhookId, timestamp: c.req.header('webhook-timestamp'), signature: c.req.header('webhook-signature') },
    c.env.DODO_WEBHOOK_SECRET ?? '',
  );
  if (!check.ok || !webhookId) {
    console.warn('dodo webhook rejected:', check.ok ? 'missing webhook-id' : check.reason);
    return c.json({ error: 'invalid_signature' }, 401);
  }

  let event: DodoEvent;
  try {
    event = JSON.parse(raw);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  if (typeof event?.type !== 'string' || !event.data || typeof event.data !== 'object') {
    return c.json({ error: 'invalid_event' }, 400);
  }

  // webhook-id stays the same when Dodo retries a delivery.
  const seen = await c.env.DB.prepare('SELECT 1 FROM dodo_webhook_events WHERE webhook_id = ?1').bind(webhookId).first();
  if (seen) return c.json({ ok: true, duplicate: true });

  try {
    await handleDodoEvent(c.env, c.executionCtx, event);
  } catch (e) {
    // Not recorded as processed, and a non-2xx makes Dodo retry. Handlers
    // are idempotent, so a partly applied event is safe to run again.
    console.error('dodo webhook processing failed', event.type, webhookId, e);
    return c.json({ error: 'processing_failed' }, 500);
  }
  await c.env.DB.prepare(
    'INSERT OR IGNORE INTO dodo_webhook_events (webhook_id, event_type, occurred_at) VALUES (?1, ?2, ?3)',
  )
    .bind(webhookId, event.type, String(event.timestamp ?? ''))
    .run();
  return c.json({ ok: true });
});

export default dodo;
