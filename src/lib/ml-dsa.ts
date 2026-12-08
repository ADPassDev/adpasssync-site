// ML-DSA-65 (FIPS 204) signatures: the post-quantum half of a license's
// hybrid signature (see license-file.ts and CRYPTO.md).
//
// Workers' Web Crypto has no ML-DSA, so this uses @noble/post-quantum, a
// pure-JavaScript implementation. test/ml-dsa.test.ts pins it against vectors
// from an independent implementation (Cloudflare's CIRCL, in Go), which is
// also what a Go verifier in the product would be checked against.
//
// Keys are the standard encodings of RFC 9881, so OpenSSL 3.5+ and other
// tooling can read them:
//
//   public   SubjectPublicKeyInfo PEM ("PUBLIC KEY"), 1952-byte key
//   private  PKCS#8 PEM ("PRIVATE KEY") holding the 32-byte seed, either
//            alone (what `npm run keys:generate:pq` writes) or with the
//            expanded key beside it (what `openssl genpkey` writes)
//
// Signatures are over the message bytes with an empty context string, hedged
// (randomized) as FIPS 204 recommends, and base64-encoded: 3309 bytes, 4412
// characters.

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
// With extensions, so the tests can load this module directly.
import { base64ToBytes, bytesToBase64, pemBodyToBytes } from './crypto.ts';

export const ML_DSA_PARAMETER_SET = 'ML-DSA-65';

export const ML_DSA_SEED_BYTES = 32;
export const ML_DSA_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_SECRET_KEY_BYTES = 4032;
export const ML_DSA_SIGNATURE_BYTES = 3309;

export type MlDsaKeyPair = {
  publicKey: Uint8Array;
  /** The expanded signing key, derived from the seed. */
  secretKey: Uint8Array;
};

// DER framing. Every length is fixed by the parameter set, so the encodings
// are constant prefixes followed by the key bytes.
//
// AlgorithmIdentifier { id-ml-dsa-65 (2.16.840.1.101.3.4.3.18) }, no parameters.
const ALGORITHM_ID = [0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12];
// SEQUENCE { AlgorithmIdentifier, BIT STRING (0 unused bits) { key } }
const SPKI_PREFIX = Uint8Array.from([0x30, 0x82, 0x07, 0xb2, ...ALGORITHM_ID, 0x03, 0x82, 0x07, 0xa1, 0x00]);
// SEQUENCE { INTEGER 0, AlgorithmIdentifier, OCTET STRING { [0] seed } }
const PKCS8_SEED_PREFIX = Uint8Array.from([0x30, 0x34, 0x02, 0x01, 0x00, ...ALGORITHM_ID, 0x04, 0x22, 0x80, 0x20]);
// SEQUENCE { INTEGER 0, AlgorithmIdentifier,
//            OCTET STRING { SEQUENCE { OCTET STRING seed, OCTET STRING expandedKey } } }
const PKCS8_BOTH_PREFIX = Uint8Array.from([
  0x30, 0x82, 0x0f, 0xfe, 0x02, 0x01, 0x00, ...ALGORITHM_ID,
  0x04, 0x82, 0x0f, 0xea, 0x30, 0x82, 0x0f, 0xe6, 0x04, 0x20,
]);
const PKCS8_BOTH_EXPANDED_HEADER = Uint8Array.from([0x04, 0x82, 0x0f, 0xc0]);

function startsWith(bytes: Uint8Array, prefix: Uint8Array, at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[at + i] !== prefix[i]) return false;
  return true;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function pem(label: string, der: Uint8Array): string {
  const lines = bytesToBase64(der).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/** The key pair a 32-byte seed expands to (FIPS 204 ML-DSA.KeyGen_internal). */
export function mlDsaKeyPairFromSeed(seed: Uint8Array): MlDsaKeyPair {
  if (seed.length !== ML_DSA_SEED_BYTES) {
    throw new Error(`an ${ML_DSA_PARAMETER_SET} seed is ${ML_DSA_SEED_BYTES} bytes, not ${seed.length}`);
  }
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return { publicKey, secretKey };
}

/** PKCS#8 PEM holding just the seed. */
export function mlDsaPrivateKeyToPem(seed: Uint8Array): string {
  if (seed.length !== ML_DSA_SEED_BYTES) {
    throw new Error(`an ${ML_DSA_PARAMETER_SET} seed is ${ML_DSA_SEED_BYTES} bytes, not ${seed.length}`);
  }
  return pem('PRIVATE KEY', concat(PKCS8_SEED_PREFIX, seed));
}

/** SubjectPublicKeyInfo PEM. */
export function mlDsaPublicKeyToPem(publicKey: Uint8Array): string {
  if (publicKey.length !== ML_DSA_PUBLIC_KEY_BYTES) {
    throw new Error(
      `an ${ML_DSA_PARAMETER_SET} public key is ${ML_DSA_PUBLIC_KEY_BYTES} bytes, not ${publicKey.length}`,
    );
  }
  return pem('PUBLIC KEY', concat(SPKI_PREFIX, publicKey));
}

// Expanding the seed costs about as much CPU as verifying a signature, and
// the secret doesn't change within an isolate: keep the last one.
let lastPrivateKey: { pem: string; keys: MlDsaKeyPair } | null = null;

export function importMlDsaPrivateKey(pemText: string): MlDsaKeyPair {
  if (lastPrivateKey?.pem === pemText) return lastPrivateKey.keys;
  const fail = (why: string) =>
    new Error(`LICENSE_MLDSA_PRIVATE_KEY is not a PEM-encoded PKCS#8 ${ML_DSA_PARAMETER_SET} private key: ${why}`);

  let der: Uint8Array;
  try {
    der = pemBodyToBytes(pemText);
  } catch (e) {
    throw fail((e as Error).message);
  }

  let keys: MlDsaKeyPair;
  if (der.length === PKCS8_SEED_PREFIX.length + ML_DSA_SEED_BYTES && startsWith(der, PKCS8_SEED_PREFIX)) {
    keys = mlDsaKeyPairFromSeed(der.subarray(PKCS8_SEED_PREFIX.length));
  } else if (
    der.length ===
      PKCS8_BOTH_PREFIX.length + ML_DSA_SEED_BYTES + PKCS8_BOTH_EXPANDED_HEADER.length + ML_DSA_SECRET_KEY_BYTES &&
    startsWith(der, PKCS8_BOTH_PREFIX) &&
    startsWith(der, PKCS8_BOTH_EXPANDED_HEADER, PKCS8_BOTH_PREFIX.length + ML_DSA_SEED_BYTES)
  ) {
    const seedEnd = PKCS8_BOTH_PREFIX.length + ML_DSA_SEED_BYTES;
    keys = mlDsaKeyPairFromSeed(der.subarray(PKCS8_BOTH_PREFIX.length, seedEnd));
    // RFC 9881: when both are present they have to agree.
    if (!bytesEqual(keys.secretKey, der.subarray(seedEnd + PKCS8_BOTH_EXPANDED_HEADER.length))) {
      throw fail('its seed and its expanded key do not match');
    }
  } else {
    throw fail(
      'expected the seed form or the seed-and-expanded-key form. A key stored without its seed ' +
        '(expanded key only) is not supported; `npm run keys:generate:pq` writes the seed form',
    );
  }
  lastPrivateKey = { pem: pemText, keys };
  return keys;
}

export function importMlDsaPublicKey(pemText: string): Uint8Array {
  const fail = (why: string) =>
    new Error(
      `LICENSE_MLDSA_PUBLIC_KEY is not a PEM-encoded SubjectPublicKeyInfo ${ML_DSA_PARAMETER_SET} public key: ${why}`,
    );
  let der: Uint8Array;
  try {
    der = pemBodyToBytes(pemText);
  } catch (e) {
    throw fail((e as Error).message);
  }
  if (der.length !== SPKI_PREFIX.length + ML_DSA_PUBLIC_KEY_BYTES || !startsWith(der, SPKI_PREFIX)) {
    throw fail('wrong algorithm or length');
  }
  return der.slice(SPKI_PREFIX.length);
}

/** Whether two public keys are the same key. */
export function mlDsaPublicKeysEqual(a: Uint8Array, b: Uint8Array): boolean {
  return bytesEqual(a, b);
}

/** Hedged ML-DSA-65 signature over the UTF-8 bytes of `message`, base64-encoded. */
export function mlDsaSign(secretKey: Uint8Array, message: string): string {
  return bytesToBase64(ml_dsa65.sign(new TextEncoder().encode(message), secretKey));
}

export function mlDsaVerify(publicKey: Uint8Array, message: string, signatureBase64: string): boolean {
  let signature: Uint8Array;
  try {
    signature = base64ToBytes(signatureBase64);
  } catch {
    return false;
  }
  if (signature.length !== ML_DSA_SIGNATURE_BYTES || publicKey.length !== ML_DSA_PUBLIC_KEY_BYTES) return false;
  try {
    return ml_dsa65.verify(signature, new TextEncoder().encode(message), publicKey);
  } catch {
    return false;
  }
}
