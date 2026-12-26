import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";

/**
 * Reads a secret key in the form `suiprivkey1...`.
 *
 * When there is a typo in the key, the error of the SDK can contain the whole key. So this throws an error of its
 * own, without the key and without the SDK's error as its `cause`.
 */
export function toKeyPair(secretKey: string): Ed25519Keypair {
  try {
    return Ed25519Keypair.fromSecretKey(secretKey);
  } catch {
    throw new Error(
      "The secret key is not valid. It has to be an Ed25519 key in the form suiprivkey1..."
    );
  }
}
