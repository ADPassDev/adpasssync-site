// POST /api/fastspring/webhook — FastSpring webhooks.
//
// Add a webhook in the FastSpring app (Developer Tools > Webhooks), with a
// URL endpoint pointing here and an HMAC SHA256 secret, which goes in
// FASTSPRING_WEBHOOK_SECRET; see FASTSPRING.md for the events. No session:
// authenticity comes from the X-FS-Signature header alone.
//
// One delivery can carry several events. Each is processed once (by event
// ID, which stays the same across FastSpring's automatic retries). The reply
// is a 202 listing the IDs that are done, one per line, so FastSpring retries
// only the ones that failed.

import { Hono } from 'hono';
import type { Env, Variables } from '../types';
import { verifyFastSpringSignature } from '../lib/fastspring-signature';
import { handleFastSpringEvent, type FsEvent } from '../lib/fastspring-sync';

const fastspring = new Hono<{ Bindings: Env; Variables: Variables }>();

fastspring.post('/webhook', async (c) => {
  // The signature covers the exact bytes FastSpring sent, so verify before parsing.
  const raw = await c.req.text();
  const check = await verifyFastSpringSignature(raw, c.req.header('x-fs-signature'), c.env.FASTSPRING_WEBHOOK_SECRET ?? '');
  if (!check.ok) {
    console.warn('fastspring webhook rejected:', check.reason);
    return c.json({ error: 'invalid_signature' }, 401);
  }

  let body: { events?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  if (!Array.isArray(body?.events)) return c.json({ error: 'invalid_payload' }, 400);

  const done: string[] = [];
  let failed = 0;
  for (const e of body.events as FsEvent[]) {
    if (!e || typeof e.id !== 'string' || !e.id) continue; // can't be acknowledged or retried
    if (typeof e.type !== 'string' || !e.data || typeof e.data !== 'object') {
      done.push(e.id); // malformed: retrying won't fix it
      continue;
    }
    const seen = await c.env.DB.prepare('SELECT 1 FROM fastspring_events WHERE event_id = ?1').bind(e.id).first();
    if (!seen) {
      try {
        await handleFastSpringEvent(c.env, c.executionCtx, e);
      } catch (err) {
        // Not recorded as processed, and left off the reply, so FastSpring
        // retries it. Handlers are idempotent, so a partly applied event is
        // safe to run again.
        console.error('fastspring webhook processing failed', e.type, e.id, err);
        failed++;
        continue;
      }
      await c.env.DB.prepare(
        'INSERT OR IGNORE INTO fastspring_events (event_id, event_type, live, occurred_at) VALUES (?1, ?2, ?3, ?4)',
      )
        .bind(e.id, e.type, e.live === false ? 0 : 1, typeof e.created === 'number' ? e.created : null)
        .run();
    }
    done.push(e.id);
  }
  if (failed > 0 && done.length === 0) return c.json({ error: 'processing_failed' }, 500);
  return c.text(done.join('\n'), 202);
});

export default fastspring;
