// Dodo Payments webhook signature check (the Standard Webhooks scheme).
//
//   webhook-id:        msg_2KWPBgLlAfxdpx2AI54pPJ85f4W
//   webhook-timestamp: 1674087231                 (unix seconds)
//   webhook-signature: v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4= v1,...
//
// Each v1 value is the base64 HMAC-SHA256 of `${id}.${timestamp}.${rawBody}`,
// keyed with the endpoint's signing secret: strip its "whsec_" prefix and
// base64-decode the rest. Any one of the space-separated signatures may match,
// so a secret rotation doesn't drop deliveries. Always check the raw body:
// parsing and re-serialising the JSON changes the bytes.
//
// Kept free of imports so the tests can load it directly.

/** Standard Webhooks' default tolerance, either way, for the timestamp. */
export const MAX_SIGNATURE_AGE_SECONDS = 5 * 60;

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

export type WebhookHeaders = {
  id: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
};

export async function verifyDodoSignature(
  rawBody: string,
  headers: WebhookHeaders,
  secret: string,
  nowMs = Date.now(),
): Promise<SignatureCheck> {
  const key = decodeSecret(secret);
  if (!key) return { ok: false, reason: 'no usable webhook secret configured' };
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return { ok: false, reason: 'missing webhook-id, webhook-timestamp or webhook-signature' };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'malformed webhook-timestamp' };
  if (Math.abs(nowMs - Number(timestamp) * 1000) > MAX_SIGNATURE_AGE_SECONDS * 1000) {
    return { ok: false, reason: 'signature timestamp too old or in the future' };
  }

  const candidates: Uint8Array[] = [];
  for (const part of signature.split(' ')) {
    const comma = part.indexOf(',');
    if (comma < 0 || part.slice(0, comma) !== 'v1') continue;
    const sig = fromBase64(part.slice(comma + 1));
    if (sig && sig.length === 32) candidates.push(sig);
  }
  if (candidates.length === 0) return { ok: false, reason: 'no v1 signature in webhook-signature' };

  const expected = await hmacSha256(key, `${id}.${timestamp}.${rawBody}`);
  let match = false;
  for (const c of candidates) match = constantTimeEqual(c, expected) || match;
  return match ? { ok: true } : { ok: false, reason: 'signature mismatch' };
}

function decodeSecret(secret: string): Uint8Array | null {
  const s = secret.trim();
  if (!s) return null;
  const decoded = fromBase64(s.startsWith('whsec_') ? s.slice('whsec_'.length) : s);
  return decoded && decoded.length > 0 ? decoded : null;
}

function fromBase64(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacSha256(key: Uint8Array, message: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(message)));
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
