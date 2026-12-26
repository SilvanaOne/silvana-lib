// What the test suites share: a chain in memory and a few checks.
import assert from "node:assert";
import {
  AccountUpdate,
  Cache,
  Field,
  Mina,
  Permissions,
  PrivateKey,
  PublicKey,
  SmartContract,
  Transaction,
  VerificationKey,
} from "o1js";
import { checkCircuitsWithoutProofs } from "./check-circuits.js";
import { useLocalIpfs } from "./local-ipfs.js";

/**
 * PROOFS=false runs the contract logic without creating proofs. It takes seconds instead of many minutes.
 * `tx.prove()` then checks the constraints, see `checkCircuits()`.
 */
export const proofsEnabled = process.env.PROOFS !== "false";

const cache = Cache.FileSystem("./cache");

/** Starts a new chain in memory, with IPFS in memory, and returns its funded accounts. */
export async function startLocalChain() {
  useLocalIpfs();
  refuseMinaRequests();
  const chain = await Mina.LocalBlockchain({ proofsEnabled });
  Mina.setActiveInstance(chain);
  return { chain, accounts: chain.testAccounts };
}

/** Without a Mina endpoint `fetchAccount()` calls `fetch("")` and repeats it for 3 seconds. Fail at once. */
function refuseMinaRequests(): void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) =>
    input === ""
      ? new Response(null, { status: 503, statusText: "No Mina endpoint" })
      : originalFetch(input, init);
}

interface Compilable {
  compile(options?: {
    cache?: Cache;
    proofsEnabled?: boolean;
  }): Promise<{ verificationKey: { data: string; hash: Field } }>;
  _verificationKey?: { data: string; hash: Field };
}

/**
 * Compiles a contract or a ZkProgram and returns its verification key.
 * With PROOFS=false nothing is compiled: a contract gets the given key, or a placeholder.
 * Call it after the start of the chain.
 */
export async function compile(
  program: unknown,
  keyWithoutProofs?: VerificationKey
): Promise<VerificationKey> {
  const target = program as Compilable;
  if (proofsEnabled) {
    const { verificationKey } = await target.compile({ cache });
    return new VerificationKey(verificationKey);
  }
  checkCircuitsWithoutProofs();
  const key = keyWithoutProofs ?? (await VerificationKey.dummy());
  const isContract =
    typeof program === "function" && program.prototype instanceof SmartContract;
  if (isContract) target._verificationKey = key;
  else await target.compile({ proofsEnabled: false });
  return key;
}

/**
 * Creates, proves, signs and sends a transaction.
 * Throws if a method, the prover or the ledger rejects it.
 */
export async function send(
  sender: Mina.TestPublicKey,
  signers: PrivateKey[],
  body: () => Promise<void>
): Promise<void> {
  const tx = await Mina.transaction({ sender, fee: 100_000_000 }, body);
  await submit(tx, [sender.key, ...signers]);
}

/** Proves, signs and sends a transaction. Throws if the prover or the ledger rejects it. */
export async function submit(
  tx: Transaction<false, false>,
  signers: PrivateKey[]
): Promise<void> {
  await tx.prove();
  const pending = await tx.sign(signers).safeSend();
  if (pending.status !== "pending")
    throw new Error(`Transaction rejected: ${pending.errors.join("; ")}`);
  await pending.wait();
}

/** The reason why a transaction fails when one of the required signatures is missing. */
export const MISSING_SIGNATURE =
  "permission for this field is 'Signature', but the required authorization was not provided";

/** Passes only if the attempt fails, and for this reason. */
export async function rejects(
  attempt: Promise<unknown>,
  reason: string
): Promise<void> {
  await assert.rejects(attempt, (error: Error) => {
    assert(
      error.message.includes(reason),
      `expected "${reason}", got "${error.message}"`
    );
    return true;
  });
}

/** Pays from the sender for the accounts that the transaction creates. */
export function payForNewAccounts(sender: PublicKey, accounts = 1): void {
  AccountUpdate.fundNewAccount(sender, accounts);
}

/** Checks that `initialize()` has set the whole state: `provedState` is true and the unused fields are zero. */
export function assertInitialized(
  address: PublicKey,
  usedFields: number,
  tokenId?: Field
): void {
  const { zkapp } = Mina.getAccount(address, tokenId);
  assert(zkapp, "not a contract");
  assert.strictEqual(zkapp.provedState.toBoolean(), true, "provedState");
  assertUnusedState(address, usedFields, tokenId);
}

/** Checks that the state fields after the first `usedFields` are zero. */
export function assertUnusedState(
  address: PublicKey,
  usedFields: number,
  tokenId?: Field
): void {
  const { zkapp } = Mina.getAccount(address, tokenId);
  assert(zkapp, "not a contract");
  assert(zkapp.appState.length > usedFields, "no unused state fields");
  assert.deepStrictEqual(
    zkapp.appState.slice(usedFields).map((field) => field.toJSON()),
    zkapp.appState.slice(usedFields).map(() => "0")
  );
}

const permissionKinds = {
  none: Permissions.none(),
  proof: Permissions.proof(),
  signature: Permissions.signature(),
  proofOrSignature: Permissions.proofOrSignature(),
  impossible: Permissions.impossible(),
};
type PermissionKind = keyof typeof permissionKinds;

function permissionNames(
  permissions: Permissions
): Record<string, PermissionKind> {
  const flags = (permission: Permissions["access"]) =>
    [
      permission.constant,
      permission.signatureNecessary,
      permission.signatureSufficient,
    ].join();
  return Object.fromEntries(
    Object.entries(permissions).map(([name, permission]) => {
      const actual = flags("auth" in permission ? permission.auth : permission);
      const kind = Object.entries(permissionKinds).find(
        ([, permission]) => flags(permission) === actual
      );
      assert(kind, `unknown permission ${name}`);
      return [name, kind[0] as PermissionKind];
    })
  );
}

/** Checks all the permissions of a contract: the given ones, and `Permissions.default()` for the rest. */
export function assertPermissions(
  address: PublicKey,
  changed: Partial<Record<keyof Permissions, PermissionKind>>,
  tokenId?: Field
): void {
  assert.deepStrictEqual(
    permissionNames(Mina.getAccount(address, tokenId).permissions),
    { ...permissionNames(Permissions.default()), ...changed }
  );
}
