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

type LocalChain = Awaited<ReturnType<typeof Mina.LocalBlockchain>>;
type Account = ReturnType<typeof Mina.getAccount>;
type Zkapp = NonNullable<Account["zkapp"]>;

/** Runs the body while the contract looks changed. */
export const withChangedContract = <T>(
  chain: LocalChain,
  address: PublicKey,
  change: (zkapp: Zkapp, account: Account) => void,
  body: () => Promise<T>
): Promise<T> =>
  withChangedAccounts(
    chain,
    address,
    (account) => {
      if (account.zkapp) change(account.zkapp, account);
    },
    body
  );

/** Runs the body while the accounts of this address look changed, also its token accounts. */
export async function withChangedAccounts<T>(
  chain: LocalChain,
  address: PublicKey,
  change: (account: Account) => void,
  body: () => Promise<T>
): Promise<T> {
  const { getAccount } = chain;
  chain.getAccount = (publicKey, tokenId) => {
    const account = getAccount(publicKey, tokenId);
    if (publicKey.equals(address).toBoolean()) change(account);
    return account;
  };
  try {
    return await body();
  } finally {
    chain.getAccount = getAccount;
  }
}

/** Runs the body while the last state field of the contract looks non-zero. */
export const withExtraState = <T>(
  chain: LocalChain,
  address: PublicKey,
  body: () => Promise<T>
): Promise<T> =>
  withChangedContract(
    chain,
    address,
    ({ appState }) => {
      appState[appState.length - 1] = Field(1);
    },
    body
  );
