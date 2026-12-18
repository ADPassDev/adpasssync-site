// ADPassSync site Worker.
//
// Routing model:
//   /api/*        -> Hono Worker (this file)
//   /downloads/*  -> Hono Worker (R2-backed pre-built bloom filter)
//   /media/*      -> Hono Worker (R2-backed site videos, e.g. on /support/)
//   anything else -> Cloudflare static assets (public/), configured in
//                    wrangler.jsonc. Static assets win the race; the Worker
//                    only sees /api/*, /downloads/* and /media/* due to
//                    `assets.run_worker_first`.

import { Hono } from 'hono';
import type { Env, Variables } from './types';
import { loadSession, requireAdmin, requireAuth } from './lib/auth';
import authRoutes from './routes/auth';
import portalRoutes from './routes/portal';
import adminRoutes from './routes/admin';
import billingRoutes from './routes/billing';
import downloadsRoutes from './routes/downloads';
import mediaRoutes from './routes/media';
import fastspringRoutes from './routes/fastspring';
import contactRoutes from './routes/contact';

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Lightweight health check — useful for uptime probes and to confirm the
// Worker is what's responding (vs. a static 404 from the assets serving).
app.get('/api/health', (c) =>
  c.json({ ok: true, service: 'adpasssync-site', ts: Date.now() }),
);

// Public-key endpoint. Lets the installer (or anyone) fetch the verification
// key for license signatures (the RSA one). Safe to expose — it's a public key.
app.get('/api/public-key', (c) => {
  const key = c.env.LICENSE_PUBLIC_KEY;
  if (!key) return c.json({ error: 'not_configured' }, 503);
  return new Response(key, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-pem-file',
      'Cache-Control': 'public, max-age=300',
    },
  });
});

// The same for the post-quantum half of the signature: the ML-DSA-65 key, as
// SubjectPublicKeyInfo PEM. 503 until LICENSE_MLDSA_* are set, which is also
// when licenses start carrying "signature_ml_dsa_65".
app.get('/api/public-key/ml-dsa-65', (c) => {
  const key = c.env.LICENSE_MLDSA_PUBLIC_KEY;
  if (!key || !c.env.LICENSE_MLDSA_PRIVATE_KEY) return c.json({ error: 'not_configured' }, 503);
  return new Response(key, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-pem-file',
      'Cache-Control': 'public, max-age=300',
    },
  });
});

// Attach session (if any) to every /api request.
app.use('/api/*', loadSession);

// Authentication endpoints (no auth required).
app.route('/api/auth', authRoutes);

// Public contact form on the marketing site (no auth required).
app.route('/api/contact', contactRoutes);

// Public R2-backed downloads for the pre-built bloom filter. No auth — the
// bloom only contains hashes of publicly available HIBP data, and the agents
// fetching it can't authenticate without burning per-install API keys.
app.route('/downloads', downloadsRoutes);

// Public R2-backed site media (the installation walkthrough video on
// /support/). No auth: the pages that embed them are public too.
app.route('/media', mediaRoutes);

// FastSpring webhooks. No session: they're authenticated by their
// X-FS-Signature header.
app.route('/api/fastspring', fastspringRoutes);

// Customer portal — must be signed in.
const portalApp = new Hono<{ Bindings: Env; Variables: Variables }>();
portalApp.use('*', requireAuth);
portalApp.route('/billing', billingRoutes);
portalApp.route('/', portalRoutes);
app.route('/api/portal', portalApp);

// Admin — must be signed in *and* have an admin email.
const adminApp = new Hono<{ Bindings: Env; Variables: Variables }>();
adminApp.use('*', requireAdmin);
adminApp.route('/', adminRoutes);
app.route('/api/admin', adminApp);

// JSON 404 for any unmatched /api, /downloads or /media path. Other paths never
// reach the Worker (assets handle them), but in case run_worker_first changes:
app.notFound((c) => {
  const p = c.req.path;
  if (p.startsWith('/api/') || p.startsWith('/downloads/') || p.startsWith('/media/')) {
    return c.json({ error: 'not_found' }, 404);
  }
  // Fall through to assets.
  return c.env.ASSETS.fetch(c.req.raw);
});

app.onError((err, c) => {
  console.error('unhandled', err);
  return c.json({ error: 'internal_error' }, 500);
});

export default app;
