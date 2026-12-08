// Signs a license payload and writes the license file customers download:
//
//   {
//     "payload": { ...ProductLicense... },
//     "signature": "<base64 RSASSA-PKCS1-v1_5 / SHA-256>",
//     "signature_ml_dsa_65": "<base64 ML-DSA-65>"
//   }
//
// It is a hybrid signature: two independent signatures over the same bytes
// (canonicalProductLicense), one classical and one post-quantum. A verifier
// that requires both is safe while either algorithm holds, so a quantum
// computer that breaks RSA can't forge a license, and neither can a flaw
// found in ML-DSA or in its young implementations.
//
// The product ignores keys it doesn't know (Go's encoding/json for the
// services, a search for "payload" in the DC filter), so releases that only
// know "signature" keep loading these files unchanged.
//
// "signature_ml_dsa_65" is written only when the ML-DSA key pair is
// configured; without it the file is the RSA-only one. A later algorithm gets
// a key of its own named the same way. Never add a key called "alg":
// migrations/0001 recognises the retired pre-product format by it.
//
// Imports carry extensions so the tests can load this module directly.

import { canonicalProductLicense, type ProductLicense } from './product-license.ts';
import { importRsaPrivateKey, importRsaPublicKey, rsaSign, rsaVerify } from './crypto.ts';
import {
  importMlDsaPrivateKey,
  importMlDsaPublicKey,
  mlDsaPublicKeysEqual,
  mlDsaSign,
  mlDsaVerify,
} from './ml-dsa.ts';

export const ML_DSA_SIGNATURE_FIELD = 'signature_ml_dsa_65';

export type LicenseSigningKeys = {
  /** LICENSE_PRIVATE_KEY and LICENSE_PUBLIC_KEY. */
  rsaPrivateKey: string;
  rsaPublicKey: string;
  /** LICENSE_MLDSA_PRIVATE_KEY and LICENSE_MLDSA_PUBLIC_KEY: both or neither. */
  mlDsaPrivateKey?: string | undefined;
  mlDsaPublicKey?: string | undefined;
};

/** Whether licenses get the post-quantum signature as well. */
export function mlDsaConfigured(keys: Pick<LicenseSigningKeys, 'mlDsaPrivateKey' | 'mlDsaPublicKey'>): boolean {
  return Boolean(keys.mlDsaPrivateKey?.trim() && keys.mlDsaPublicKey?.trim());
}

/**
 * The license file for `payload`, signed with every configured key. Refuses
 * to produce a file whose signatures the published public keys would reject.
 */
export async function signLicenseFile(payload: ProductLicense, keys: LicenseSigningKeys): Promise<string> {
  const message = canonicalProductLicense(payload);

  const signature = await rsaSign(await importRsaPrivateKey(keys.rsaPrivateKey), message);
  // The product embeds the key this site serves at /api/public-key
  // (LICENSE_PUBLIC_KEY). Never hand out a license that key would reject.
  if (!(await rsaVerify(await importRsaPublicKey(keys.rsaPublicKey), message, signature))) {
    throw new Error(
      'LICENSE_PUBLIC_KEY does not match LICENSE_PRIVATE_KEY; refusing to issue a license the product would reject',
    );
  }

  const file: Record<string, unknown> = { payload, signature };

  if (mlDsaConfigured(keys)) {
    const pair = importMlDsaPrivateKey(keys.mlDsaPrivateKey!);
    // Same rule for the key served at /api/public-key/ml-dsa-65.
    const published = importMlDsaPublicKey(keys.mlDsaPublicKey!);
    if (!mlDsaPublicKeysEqual(pair.publicKey, published)) {
      throw new Error(
        'LICENSE_MLDSA_PUBLIC_KEY does not match LICENSE_MLDSA_PRIVATE_KEY; refusing to issue a license the product would reject',
      );
    }
    const pqSignature = mlDsaSign(pair.secretKey, message);
    if (!mlDsaVerify(published, message, pqSignature)) {
      throw new Error('the ML-DSA signature just made does not verify; refusing to issue the license');
    }
    file[ML_DSA_SIGNATURE_FIELD] = pqSignature;
  } else if (keys.mlDsaPrivateKey?.trim() || keys.mlDsaPublicKey?.trim()) {
    throw new Error(
      'LICENSE_MLDSA_PRIVATE_KEY and LICENSE_MLDSA_PUBLIC_KEY must be set together (or neither, for RSA-only licenses)',
    );
  }

  return JSON.stringify(file, null, 2) + '\n';
}
