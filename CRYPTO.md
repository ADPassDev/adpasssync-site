# Cryptography and post-quantum status

What this site uses cryptography for, which of it a quantum computer
threatens, what was changed, and what was deliberately left alone.

Two attacks matter. Shor's algorithm breaks RSA and elliptic curves outright,
so every public-key algorithm in use today has to be replaced. Grover's
algorithm only halves the strength of symmetric keys and hash preimages, so
AES-256, SHA-256 and HMAC-SHA256 with long random inputs stay safe.

| Use | Algorithm | Quantum-safe | Status |
| --- | --- | --- | --- |
| License file signature | RSA-2048 PKCS#1 v1.5 / SHA-256 | No | **Now hybrid**: ML-DSA-65 added next to RSA (below) |
| Session cookie, magic-link token | 256-bit random token, stored as SHA-256 | Yes | Unchanged |
| Dodo webhook authentication | HMAC-SHA256 (Standard Webhooks) | Yes | Unchanged; Dodo sets the scheme |
| Full bloom filter key (`adppass_…`) | 128-bit random bearer token | Yes (see exceptions) | Unchanged |
| Download checksums | SHA-256 | Yes | Unchanged |
| HTTPS to visitors | TLS at Cloudflare's edge | Key agreement yes, certificates no | Outside this repo (see exceptions) |
| HTTPS to Resend and Dodo | TLS from Cloudflare | Depends on both ends | Outside this repo |

## Hybrid license signature

A license file can now carry two signatures over the same bytes (the
canonical payload, `canonicalProductLicense`):

```json
{
  "payload": { "install_id": "…", "…": "…" },
  "signature": "<base64 RSASSA-PKCS1-v1_5 / SHA-256>",
  "signature_ml_dsa_65": "<base64 ML-DSA-65, 3309 bytes>"
}
```

ML-DSA-65 is NIST's FIPS 204 signature scheme at security category 3, with an
empty context string and hedged (randomized) signing. RSA stays because
released products verify only RSA, and because a verifier that requires both
is safe while either algorithm holds: ML-DSA and its implementations are
young. The product ignores keys it doesn't know, so current releases load a
hybrid file exactly as before. This was checked against the product's own
`pkg/license` code, and the ML-DSA signature against Cloudflare's CIRCL in Go.

### Turning it on

Until both secrets are set, licenses are RSA-only and nothing changes.

1. Confirm the Worker is on the Workers Paid plan. Measured locally in V8,
   signing costs about 10 ms of CPU per license and about 50 ms the first
   time in a fresh isolate, against Workers Free's 10 ms limit per request.
   Licenses are issued inside the Dodo webhook handler, and a request killed
   for CPU can't be caught there the way an ordinary signing error is.
2. `npm run keys:generate:pq`, then set `LICENSE_MLDSA_PRIVATE_KEY` and
   `LICENSE_MLDSA_PUBLIC_KEY` with `wrangler secret put` as the script prints.
   Set both: with only one, or a pair that doesn't match, issuing a license
   fails (and is logged) rather than hand out a signature the published key
   would reject.
3. Keep `license-mldsa-public.pem` for the product. It is also served at
   `/api/public-key/ml-dsa-65` (503 until the secrets are set).

### What this does not do yet

- **The product doesn't check the new signature.** Until a release embeds the
  ML-DSA public key and requires `signature_ml_dsa_65`, a forged RSA signature
  is still enough, so the practical gain today is that licenses in the field
  are already signed for that release. Go 1.26's standard library has no
  ML-DSA package; CIRCL (`sign/mldsa/mldsa65`) verified these signatures in
  testing. Once the product checks it, it must treat a missing ML-DSA
  signature as invalid, or an attacker simply strips it.
- **Existing licenses aren't re-signed.** A license gets the second signature
  the next time it is issued: on renewal, a seat change or an admin edit.
- **The implementation is pure JavaScript** (`@noble/post-quantum`, pinned to
  an exact version), because Workers' Web Crypto has no ML-DSA. Its authors
  state it has not been independently audited and is not constant-time. The
  RSA signature beside it covers an implementation flaw; move to the native
  implementation when the Workers runtime gets one.

## Exceptions: not changed, and why

- **RSA license signature kept.** Removing it would break every released
  product. Drop it only if the hybrid is ever judged unnecessary.
- **SHA-256 for session and magic-link tokens.** The tokens are 256 random
  bits, so a quantum preimage search still costs about 2^128. Moving to
  SHA-384 would sign everyone out for no gain.
- **128-bit bloom filter keys.** Guessing one means asking the downloads
  Worker, one request per guess. Grover needs the check to run on the
  attacker's own quantum hardware, so it doesn't apply. The key format is
  also the downloads Worker's (product repo).
- **Dodo webhook HMAC-SHA256.** Already quantum-safe, and Dodo defines it.
- **TLS, for visitors and to Resend and Dodo.** Terminated and originated by
  Cloudflare; nothing in this repo selects algorithms. Per Cloudflare's
  documentation the edge negotiates hybrid post-quantum key agreement
  (X25519MLKEM768) with clients that offer it, on every plan, which protects
  recorded traffic against later decryption. It can't be made mandatory, and
  server certificates stay ECDSA/RSA because no public CA issues post-quantum
  ones yet. The zone's own TLS settings (minimum version, TLS 1.3) were not
  reviewed: the API token available for this work could not read them.
- **Email authentication (SPF/DKIM)** is DNS and Resend configuration, and
  DKIM has no post-quantum algorithm.
- **The product's own cryptography**, which the marketing pages describe,
  lives in the product repo. Since ADPassDev/ADPassSync#52 the product seals
  password changes with a hybrid of ML-KEM-768 and RSA-OAEP (AES-256-GCM
  payload) and requires TLS 1.3 with the X25519MLKEM768 key exchange between
  its components, and the homepage says so. Two things to keep in step:
  - The homepage copy must not go live before a release that contains that
    change is the one offered for download. v0.10.0 does not contain it.
  - A deployment installed with an earlier version stays on RSA-OAEP alone
    until its administrator runs `adpf-certgen -mode envelope-pq` (see the
    product's `docs/post-quantum.md`). The copy describes what the current
    version does, not what every existing installation has.

  Still classical in the product: the license check, the reset session from
  the Windows sign-in screen (ECDH P-256), the Ed25519 signature on the bloom
  filter manifest, the mTLS certificates, and Authenticode, which has no
  post-quantum option.
