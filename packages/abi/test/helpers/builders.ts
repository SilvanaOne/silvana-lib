import assert from "node:assert";
import { Field, Mina, PublicKey, VerificationKey } from "o1js";
import { contractList, tokenVerificationKeys } from "../../src/index.js";
import { compile } from "../../../../test/local-chain.js";

/** An amount of tokens or MINA, both have 9 decimals. The builders take numbers. */
export const units = (amount: number) => Math.round(amount * 1_000_000_000);

export const nonceOf = (address: PublicKey) =>
  Number(Mina.getAccount(address).nonce.toBigint());

/** `Omit` for each member of a union. */
export type OmitEach<T, Key extends PropertyKey> = T extends unknown
  ? Omit<T, Key>
  : never;

/**
 * Compiles the contracts. The builders deploy them with the keys from the tables, so these keys must be up to date.
 * With PROOFS=false the contracts get the keys from the tables.
 */
export async function compileContracts(...names: string[]): Promise<void> {
  const { vk } = tokenVerificationKeys.devnet;
  for (const name of names) {
    const { data, hash } = vk[name];
    const key = await compile(
      contractList[name],
      new VerificationKey({ data, hash: Field(hash) })
    );
    assert.strictEqual(key.hash.toJSON(), hash, `outdated key of ${name}`);
  }
}

/** Runs the body while the last state field of the account looks non-zero. */
export async function withExtraState<T>(
  chain: Awaited<ReturnType<typeof Mina.LocalBlockchain>>,
  address: PublicKey,
  body: () => Promise<T>
): Promise<T> {
  const { getAccount } = chain;
  chain.getAccount = (publicKey, tokenId) => {
    const account = getAccount(publicKey, tokenId);
    if (account.zkapp && publicKey.equals(address).toBoolean())
      account.zkapp.appState[account.zkapp.appState.length - 1] = Field(1);
    return account;
  };
  try {
    return await body();
  } finally {
    chain.getAccount = getAccount;
  }
}
