// FastSpring webhook signature check.
//
//   X-FS-Signature: base64(HMAC-SHA256(secret, rawBody))
//
// The secret is the "HMAC SHA256 Secret" set on the webhook's URL endpoint
// (Developer Tools > Webhooks), used as UTF-8 text. Always check the raw
// body: parsing and re-serialising the JSON changes the bytes.
//
// FastSpring signs no timestamp, so a captured delivery could be replayed.
// That's harmless here: each event ID is processed once, and every handler
// re-reads the subscription from FastSpring's API instead of trusting the
// payload, so a replay can only re-apply the current state.
//
// Kept free of imports so the tests can load it directly.

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

export async function verifyFastSpringSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string,
): Promise<SignatureCheck> {
  if (!secret) return { ok: false, reason: 'no webhook secret configured' };
  if (!signature) return { ok: false, reason: 'missing X-FS-Signature' };
  const sig = fromBase64(signature.trim());
  if (!sig || sig.length !== 32) return { ok: false, reason: 'malformed X-FS-Signature' };
  const expected = await hmacSha256(new TextEncoder().encode(secret), rawBody);
  return constantTimeEqual(sig, expected) ? { ok: true } : { ok: false, reason: 'signature mismatch' };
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
