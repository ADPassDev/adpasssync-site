// Generate the ML-DSA-65 keypair for the post-quantum half of the license
// signature (see CRYPTO.md). The RSA pair from generate-keys.ts stays as it is.
//
//   npm run keys:generate:pq
//
// Writes two files in the working directory, and refuses to overwrite them:
//   license-mldsa-private.pem  (PKCS#8, seed form)
//   license-mldsa-public.pem   (SubjectPublicKeyInfo)
//
// Pipe each file straight into `wrangler secret put`, as with the RSA pair.
// Keep license-mldsa-public.pem: it is what the product embeds.

import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mlDsaKeyPairFromSeed, mlDsaPrivateKeyToPem, mlDsaPublicKeyToPem } from '../src/lib/ml-dsa.ts';

const seed = new Uint8Array(randomBytes(32));
const { publicKey } = mlDsaKeyPairFromSeed(seed);

const privPath = resolve(process.cwd(), 'license-mldsa-private.pem');
const pubPath = resolve(process.cwd(), 'license-mldsa-public.pem');

// 'wx': fail rather than replace a key that licenses may already be signed with.
writeFileSync(privPath, mlDsaPrivateKeyToPem(seed), { mode: 0o600, flag: 'wx' });
writeFileSync(pubPath, mlDsaPublicKeyToPem(publicKey), { mode: 0o644, flag: 'wx' });

process.stderr.write(
  `\nWrote:\n  ${privPath}\n  ${pubPath}\n\n` +
    `Set the secrets without copy-pasting (both, or licenses stop being issued):\n\n` +
    `  PowerShell:\n` +
    `    Get-Content license-mldsa-private.pem -Raw | npx wrangler secret put LICENSE_MLDSA_PRIVATE_KEY\n` +
    `    Get-Content license-mldsa-public.pem  -Raw | npx wrangler secret put LICENSE_MLDSA_PUBLIC_KEY\n\n` +
    `  bash / zsh:\n` +
    `    npx wrangler secret put LICENSE_MLDSA_PRIVATE_KEY < license-mldsa-private.pem\n` +
    `    npx wrangler secret put LICENSE_MLDSA_PUBLIC_KEY  < license-mldsa-public.pem\n\n` +
    `Then delete license-mldsa-private.pem. The public key stays available at\n` +
    `/api/public-key/ml-dsa-65.\n`,
);
