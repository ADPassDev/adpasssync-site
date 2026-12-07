// Tests for src/lib/ml-dsa.ts and src/lib/license-file.ts. Run with `npm test`.
//
// The ML-DSA known answers come from an independent implementation
// (Cloudflare's CIRCL 1.6.5, sign/mldsa/mldsa65, in Go), not from the code
// under test: the public key for a fixed seed, and the deterministic
// signature CIRCL makes over a canonical license payload with that key and
// an empty context. RSA signatures are checked with Node's own crypto.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createVerify, generateKeyPairSync } from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
  ML_DSA_PUBLIC_KEY_BYTES,
  ML_DSA_SECRET_KEY_BYTES,
  ML_DSA_SIGNATURE_BYTES,
  importMlDsaPrivateKey,
  importMlDsaPublicKey,
  mlDsaKeyPairFromSeed,
  mlDsaPrivateKeyToPem,
  mlDsaPublicKeyToPem,
  mlDsaSign,
  mlDsaVerify,
} from '../src/lib/ml-dsa.ts';
import { ML_DSA_SIGNATURE_FIELD, mlDsaConfigured, signLicenseFile } from '../src/lib/license-file.ts';
import { canonicalProductLicense, type ProductLicense } from '../src/lib/product-license.ts';

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const pemDer = (pem: string) => Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64');
const toPem = (label: string, der: Uint8Array) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;

// ---------- known answers from CIRCL ----------

const KAT_SEED = Uint8Array.from({ length: 32 }, (_, i) => i);
const KAT_MESSAGE =
  '{"install_id":"4b1e6a52-0c7e-4d1f-9a43-5f0b2f7d9c11","customer_name":"Acme Corp","customer_email":"jane@acme.example","max_users":50,"tier":"free","issued_at":"2026-11-15T20:55:07Z","expires_at":"0001-01-01T00:00:00Z"}';
const KAT_PUBLIC_KEY_SHA256 = 'd666806e11cee19a7c989f7445f90dd419cf4d2d51db8c0fdb4c0f0a542238c9';
const KAT_DETERMINISTIC_SIGNATURE_SHA256 = '9b97d7106a5f1ec85e64c25350fb56209deac7b7313f93c720dcb86a1e3c4861';

const KAT_KEYS = mlDsaKeyPairFromSeed(KAT_SEED);

test('a seed expands to the key pair CIRCL derives from it', () => {
  assert.equal(KAT_KEYS.publicKey.length, ML_DSA_PUBLIC_KEY_BYTES);
  assert.equal(KAT_KEYS.secretKey.length, ML_DSA_SECRET_KEY_BYTES);
  assert.equal(sha256(KAT_KEYS.publicKey), KAT_PUBLIC_KEY_SHA256);
});

test('signing matches CIRCL byte for byte, and a CIRCL signature verifies', () => {
  // Deterministic mode only so the bytes can be compared; licenses are signed hedged.
  const sig = ml_dsa65.sign(new TextEncoder().encode(KAT_MESSAGE), KAT_KEYS.secretKey, { extraEntropy: false });
  assert.equal(sig.length, ML_DSA_SIGNATURE_BYTES);
  assert.equal(sha256(sig), KAT_DETERMINISTIC_SIGNATURE_SHA256);
  // Equal hashes: `sig` is the signature CIRCL made.
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, Buffer.from(sig).toString('base64')), true);
});

// ---------- signatures ----------

test('license signatures are hedged, and verify', () => {
  const a = mlDsaSign(KAT_KEYS.secretKey, KAT_MESSAGE);
  const b = mlDsaSign(KAT_KEYS.secretKey, KAT_MESSAGE);
  assert.notEqual(a, b);
  assert.equal(Buffer.from(a, 'base64').length, ML_DSA_SIGNATURE_BYTES);
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, a), true);
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, b), true);
});

test('verification rejects a changed message, signature or key, and junk', () => {
  const sig = mlDsaSign(KAT_KEYS.secretKey, KAT_MESSAGE);
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE.replace('"max_users":50', '"max_users":5000'), sig), false);

  const flipped = Buffer.from(sig, 'base64');
  flipped[100]! ^= 1;
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, flipped.toString('base64')), false);

  const other = mlDsaKeyPairFromSeed(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
  assert.equal(mlDsaVerify(other.publicKey, KAT_MESSAGE, sig), false);

  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, ''), false);
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, 'not base64!'), false);
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey, KAT_MESSAGE, sig.slice(0, -4)), false);
  assert.equal(mlDsaVerify(KAT_KEYS.publicKey.subarray(1), KAT_MESSAGE, sig), false);
});

// ---------- key encodings ----------

const ML_DSA_65_OID = '0609608648016503040312'; // 2.16.840.1.101.3.4.3.18

test('keys are written as RFC 9881 SubjectPublicKeyInfo and seed-form PKCS#8', () => {
  const spki = pemDer(mlDsaPublicKeyToPem(KAT_KEYS.publicKey));
  assert.equal(spki.length, 22 + ML_DSA_PUBLIC_KEY_BYTES);
  assert.equal(spki.subarray(0, 22).toString('hex'), `308207b2300b${ML_DSA_65_OID}038207a100`);
  assert.deepEqual(new Uint8Array(spki.subarray(22)), KAT_KEYS.publicKey);

  const pkcs8 = pemDer(mlDsaPrivateKeyToPem(KAT_SEED));
  assert.equal(pkcs8.toString('hex'), `3034020100300b${ML_DSA_65_OID}04228020${Buffer.from(KAT_SEED).toString('hex')}`);

  assert.match(mlDsaPublicKeyToPem(KAT_KEYS.publicKey), /^-----BEGIN PUBLIC KEY-----\n(?:[A-Za-z0-9+/=]{1,64}\n)+-----END PUBLIC KEY-----\n$/);
  assert.match(mlDsaPrivateKeyToPem(KAT_SEED), /^-----BEGIN PRIVATE KEY-----\n(?:[A-Za-z0-9+/=]{1,64}\n)+-----END PRIVATE KEY-----\n$/);
});

test('keys read back, also after a dotenv round trip', () => {
  const priv = mlDsaPrivateKeyToPem(KAT_SEED);
  const pub = mlDsaPublicKeyToPem(KAT_KEYS.publicKey);
  assert.deepEqual(importMlDsaPrivateKey(priv), KAT_KEYS);
  assert.deepEqual(importMlDsaPublicKey(pub), KAT_KEYS.publicKey);
  // .dev.vars one-liners carry literal \n escapes.
  assert.deepEqual(importMlDsaPrivateKey(priv.replace(/\n/g, '\\n')), KAT_KEYS);
  assert.deepEqual(importMlDsaPublicKey(pub.replace(/\n/g, '\\n')), KAT_KEYS.publicKey);
});

/** PKCS#8 as `openssl genpkey -algorithm ML-DSA-65` writes it: seed and expanded key. */
function pkcs8Both(seed: Uint8Array, expanded: Uint8Array): Uint8Array {
  return Buffer.concat([
    Buffer.from(`30820ffe020100300b${ML_DSA_65_OID}04820fea30820fe60420`, 'hex'),
    seed,
    Buffer.from('04820fc0', 'hex'),
    expanded,
  ]);
}

test('the seed-and-expanded-key form reads, if the two agree', () => {
  assert.deepEqual(importMlDsaPrivateKey(toPem('PRIVATE KEY', pkcs8Both(KAT_SEED, KAT_KEYS.secretKey))), KAT_KEYS);

  const wrong = KAT_KEYS.secretKey.slice();
  wrong[200]! ^= 1;
  assert.throws(
    () => importMlDsaPrivateKey(toPem('PRIVATE KEY', pkcs8Both(KAT_SEED, wrong))),
    /LICENSE_MLDSA_PRIVATE_KEY.*do not match/,
  );
});

test('other keys are refused, naming the secret', () => {
  const rsa = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  assert.throws(() => importMlDsaPrivateKey(rsa.privateKey), /LICENSE_MLDSA_PRIVATE_KEY is not/);
  assert.throws(() => importMlDsaPublicKey(rsa.publicKey), /LICENSE_MLDSA_PUBLIC_KEY is not/);
  assert.throws(() => importMlDsaPrivateKey(''), /LICENSE_MLDSA_PRIVATE_KEY is not/);
  assert.throws(() => importMlDsaPublicKey('-----BEGIN PUBLIC KEY-----\n-----END PUBLIC KEY-----'), /LICENSE_MLDSA_PUBLIC_KEY is not/);

  // Expanded key only (no seed): 04 82 0f c4 { 04 82 0f c0 { key } }.
  const expandedOnly = Buffer.concat([
    Buffer.from(`30820fd8020100300b${ML_DSA_65_OID}04820fc404820fc0`, 'hex'),
    KAT_KEYS.secretKey,
  ]);
  assert.throws(() => importMlDsaPrivateKey(toPem('PRIVATE KEY', expandedOnly)), /seed form/);

  // ML-DSA-87's OID (…3.19) on an otherwise well-formed seed key.
  const mlDsa87 = pemDer(mlDsaPrivateKeyToPem(KAT_SEED));
  mlDsa87[17] = 0x13;
  assert.throws(() => importMlDsaPrivateKey(toPem('PRIVATE KEY', mlDsa87)), /LICENSE_MLDSA_PRIVATE_KEY is not/);

  assert.throws(() => mlDsaKeyPairFromSeed(new Uint8Array(31)), /32 bytes/);
  assert.throws(() => mlDsaPublicKeyToPem(new Uint8Array(1951)), /1952 bytes/);
});

// ---------- license files ----------

const RSA = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const RSA_KEYS = { rsaPrivateKey: RSA.privateKey, rsaPublicKey: RSA.publicKey };
const ML_DSA_KEYS = {
  mlDsaPrivateKey: mlDsaPrivateKeyToPem(KAT_SEED),
  mlDsaPublicKey: mlDsaPublicKeyToPem(KAT_KEYS.publicKey),
};

const PAYLOAD: ProductLicense = {
  install_id: '4b1e6a52-0c7e-4d1f-9a43-5f0b2f7d9c11',
  customer_name: '<Zoë & Sons> "東京"',
  customer_email: 'ops@acme.example',
  max_users: 250,
  tier: 'paid',
  issued_at: '2026-11-15T20:55:07Z',
  expires_at: '2027-11-15T20:55:07Z',
};

function rsaVerifies(message: string, signatureBase64: string): boolean {
  return createVerify('RSA-SHA256').update(message, 'utf8').verify(RSA.publicKey, signatureBase64, 'base64');
}

test('without ML-DSA keys the license file is the RSA-only one, unchanged', async () => {
  for (const keys of [RSA_KEYS, { ...RSA_KEYS, mlDsaPrivateKey: '', mlDsaPublicKey: ' ' }]) {
    assert.equal(mlDsaConfigured(keys), false);
    const text = await signLicenseFile(PAYLOAD, keys);
    const file = JSON.parse(text);
    assert.deepEqual(Object.keys(file), ['payload', 'signature']);
    assert.deepEqual(file.payload, PAYLOAD);
    assert.equal(rsaVerifies(canonicalProductLicense(PAYLOAD), file.signature), true);
    assert.equal(text, JSON.stringify({ payload: PAYLOAD, signature: file.signature }, null, 2) + '\n');
  }
});

test('with ML-DSA keys the license file carries both signatures over the same bytes', async () => {
  const keys = { ...RSA_KEYS, ...ML_DSA_KEYS };
  assert.equal(mlDsaConfigured(keys), true);
  const text = await signLicenseFile(PAYLOAD, keys);
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file), ['payload', 'signature', ML_DSA_SIGNATURE_FIELD]);
  assert.equal(ML_DSA_SIGNATURE_FIELD, 'signature_ml_dsa_65');
  assert.deepEqual(file.payload, PAYLOAD);

  const message = canonicalProductLicense(PAYLOAD);
  assert.equal(rsaVerifies(message, file.signature), true);
  // Checked with the library directly rather than through mlDsaVerify.
  assert.equal(
    ml_dsa65.verify(Buffer.from(file[ML_DSA_SIGNATURE_FIELD], 'base64'), new TextEncoder().encode(message), KAT_KEYS.publicKey),
    true,
  );

  // What a release that predates the second signature loads is unchanged.
  const { [ML_DSA_SIGNATURE_FIELD]: _, ...classic } = file;
  assert.deepEqual(Object.keys(classic), ['payload', 'signature']);
});

test('a license file never has an "alg" key', async () => {
  // migrations/0001 treats any license_json containing "alg" as the retired
  // format and revokes it. A value can't smuggle one in: quotes are escaped.
  const text = await signLicenseFile(
    { ...PAYLOAD, customer_name: 'The "alg" Company', customer_email: '"alg"@acme.example' },
    { ...RSA_KEYS, ...ML_DSA_KEYS },
  );
  assert.equal(text.includes('"alg"'), false);
});

test('half an ML-DSA key pair, or a mismatched one, stops issuance', async () => {
  await assert.rejects(
    signLicenseFile(PAYLOAD, { ...RSA_KEYS, mlDsaPrivateKey: ML_DSA_KEYS.mlDsaPrivateKey }),
    /must be set together/,
  );
  await assert.rejects(
    signLicenseFile(PAYLOAD, { ...RSA_KEYS, mlDsaPublicKey: ML_DSA_KEYS.mlDsaPublicKey }),
    /must be set together/,
  );
  const other = mlDsaKeyPairFromSeed(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
  await assert.rejects(
    signLicenseFile(PAYLOAD, { ...RSA_KEYS, ...ML_DSA_KEYS, mlDsaPublicKey: mlDsaPublicKeyToPem(other.publicKey) }),
    /LICENSE_MLDSA_PUBLIC_KEY does not match LICENSE_MLDSA_PRIVATE_KEY/,
  );
});

test('a mismatched RSA pair still stops issuance', async () => {
  const other = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  await assert.rejects(
    signLicenseFile(PAYLOAD, { ...RSA_KEYS, rsaPublicKey: other.publicKey, ...ML_DSA_KEYS }),
    /LICENSE_PUBLIC_KEY does not match LICENSE_PRIVATE_KEY/,
  );
});
