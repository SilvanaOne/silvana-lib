import { readFileSync } from "node:fs";
import { PrivateKey } from "o1js";

export interface TestAccount {
  privateKey: string;
  publicKey: string;
}

/** The suites use up to 12 accounts besides the ones the local chain provides. */
const NUMBER_OF_ACCOUNTS = 25;

/**
 * Accounts for the tests.
 * - `mina:local` and `mina:lightnet`: new random keys for every run. The tests top them up themselves.
 * - other chains: funded accounts from the JSON file named in TEST_KEYS_FILE.
 *   Keep that file in a gitignored folder. Format: `{ "accounts": [{ "privateKey", "publicKey" }] }`.
 */
function loadTestAccounts(): TestAccount[] {
  const chain = process.env.CHAIN ?? "mina:local";
  if (chain === "mina:local" || chain === "mina:lightnet") {
    return Array.from({ length: NUMBER_OF_ACCOUNTS }, () => {
      const privateKey = PrivateKey.random();
      return {
        privateKey: privateKey.toBase58(),
        publicKey: privateKey.toPublicKey().toBase58(),
      };
    });
  }
  const file = process.env.TEST_KEYS_FILE;
  if (!file) throw new Error(`TEST_KEYS_FILE is required for ${chain}`);
  const { accounts } = JSON.parse(readFileSync(file, "utf8")) as {
    accounts: TestAccount[];
  };
  if (!Array.isArray(accounts) || accounts.length === 0)
    throw new Error("TEST_KEYS_FILE has no accounts");
  return accounts.map(({ privateKey, publicKey }) => ({
    privateKey,
    publicKey,
  }));
}

export const TEST_ACCOUNTS = loadTestAccounts();
