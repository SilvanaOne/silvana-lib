import type { ClientWithCoreApi, SuiClientTypes } from "@mysten/sui/client";
import {
  coreClientResolveTransactionPlugin,
  ParallelTransactionExecutor,
  Transaction,
} from "@mysten/sui/transactions";
import { Secp256k1Keypair } from "@mysten/sui/keypairs/secp256k1";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { fromBase64 } from "@mysten/sui/utils";
import { errorText } from "./error-text.js";
import { getSuiClient } from "./sui-client.js";
import {
  type CoordinationTxResult,
  toCoordinationTx,
  TX_INCLUDE,
} from "./tx-result.js";
import { nanoid } from "nanoid";
import { sleep } from "./sleep.js";

const locks: { [key: string]: string | undefined } = {};

const LOCK_TIMEOUT = 1000 * 60 * 2; // 2 minutes
const WAIT_TIMEOUT = 1000 * 60; // 1 minute

async function getLock(address: string): Promise<string | undefined> {
  const id = nanoid();
  let locked = false;
  const start = Date.now();
  while (!locked && Date.now() - start < LOCK_TIMEOUT) {
    if (locks[address]) {
      await sleep(Math.floor(Math.random() * 10) + 10);
    } else {
      locks[address] = id;
      await sleep(10);
      if (locks[address] === id) {
        locked = true;
        return id;
      }
    }
  }
  return undefined;
}

async function releaseLock(params: { address: string; id: string }) {
  const { address, id } = params;
  if (locks[address] === id) {
    locks[address] = undefined;
  }
}

/** The same client with other versions of some functions of its `core`. */
function withCore(
  client: ClientWithCoreApi,
  replaced: Partial<ClientWithCoreApi["core"]>
): ClientWithCoreApi {
  const core = new Proxy(client.core, {
    get(target, name) {
      if (Object.hasOwn(replaced, name)) return Reflect.get(replaced, name);
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return Object.create(client, { core: { value: core } });
}

/**
 * The same client, except that it doesn't list the SUI coins that are party objects. The network refuses them
 * as payment for gas, but the resolver of the SDK would choose them. Anyone can send such a coin to an address,
 * and every transaction of the address would be rejected from then on.
 */
function withoutPartyCoins(client: ClientWithCoreApi): ClientWithCoreApi {
  return withCore(client, {
    listCoins: async (options: SuiClientTypes.ListCoinsOptions) => {
      const page = await client.core.listCoins(options);
      const objects = page.objects.filter(
        ({ owner }) => owner.$kind === "AddressOwner"
      );
      return { ...page, objects };
    },
  });
}

/**
 * The same client, except that it reports no address balance to the resolver of the SDK, which asks for it without
 * a coin type. The resolver would pay with it when the parallel executor splits off its coins. The result then has
 * no gas object, and the executor fails on that after every split, before it sends the transaction. Anyone can send
 * SUI to the address balance of an address.
 */
function withoutAddressBalance(client: ClientWithCoreApi): ClientWithCoreApi {
  return withCore(client, {
    getBalance: async (options: SuiClientTypes.GetBalanceOptions) => {
      const result = await client.core.getBalance(options);
      if (options.coinType) return result;
      return { balance: { ...result.balance, addressBalance: "0" } };
    },
  });
}

// An executor keeps the client it was created with, so the cache is dropped when the client changes.
let executorsClient: ClientWithCoreApi | undefined;
let executors: { [key: string]: ParallelTransactionExecutor } = {};

function getExecutor(keyPair: Secp256k1Keypair | Ed25519Keypair) {
  const client = getSuiClient();
  if (executorsClient !== client) {
    executorsClient = client;
    executors = {};
  }
  const keyPairId = keyPair.toSuiAddress();
  if (!executors[keyPairId]) {
    executors[keyPairId] = new ParallelTransactionExecutor({
      client: withoutAddressBalance(withoutPartyCoins(client)),
      signer: keyPair,
      initialCoinBalance: 500_000_000n,
      minimumCoinBalance: 300_000_000n,
      maxPoolSize: 5,
    });
  }
  return executors[keyPairId];
}

/**
 * Signs and sends a transaction. The transactions of one address are sent one after another, but not always in
 * the order of the calls. A call that has waited two minutes for its turn gives up and returns `undefined`.
 *
 * A transaction that failed on chain comes back with `error` and `errorDetails`. The result is `undefined`
 * when sending failed, for example because the node rejected the transaction. After a timeout it may still
 * be on chain.
 *
 * Set a gas budget. Without one, and without `useParallelExecutor`, the transaction is simulated first, and
 * if it would fail it isn't sent.
 *
 * With a GraphQL client the result has at most the first 50 events. `waitTx()` returns all of them.
 */
export async function executeTx(params: {
  tx: Transaction;
  keyPair: Secp256k1Keypair | Ed25519Keypair;
  useParallelExecutor?: boolean;
  showErrors?: boolean;
}): Promise<
  | {
      tx: CoordinationTxResult;
      digest: string;
      events: object;
      executeTime: number;
      error?: string;
      errorDetails?: SuiClientTypes.ExecutionError;
    }
  | undefined
> {
  let lockId: string | undefined;
  let address: string | undefined;
  try {
    const {
      tx,
      keyPair,
      useParallelExecutor = false,
      showErrors = true,
    } = params;
    let executedTx: CoordinationTxResult;
    let start = 0;
    let end = 0;
    address = keyPair.toSuiAddress();
    lockId = await getLock(address);
    if (!lockId) {
      throw new Error("Failed to get lock");
    }
    if (useParallelExecutor) {
      start = Date.now();
      const executor = getExecutor(keyPair);
      const getPayment = () => JSON.stringify(tx.getData().gasData.payment);
      const payment = getPayment();
      try {
        executedTx = toCoordinationTx(
          await executor.executeTransaction(tx, TX_INCLUDE)
        );
      } catch (error) {
        // The payment is unchanged when the executor had no gas coin for the transaction. It forgets its coins just
        // before it splits new ones off them, so if that fails it can never pay again, and the next transaction
        // needs a new executor. After any other error the old one goes on with its other coins. A new one would
        // use all coins of the address, also that of this transaction, which may still be running.
        if (getPayment() === payment) delete executors[address];
        throw error;
      }
      end = Date.now();
      try {
        await waitTx(executedTx.digest);
        await sleep(1000);
      } catch (error: any) {
        // the transaction is final, only this node doesn't show it yet
        console.error(
          `Error waiting for tx ${executedTx.digest}`,
          errorText(error)
        );
      }
    } else {
      const client = getSuiClient();
      // The client's own resolver simulates every transaction and throws when it would fail. This one, which
      // the parallel executor uses too, simulates only to find a missing gas budget.
      tx.addBuildPlugin(coreClientResolveTransactionPlugin);
      const signedTx = await tx.sign({
        signer: keyPair,
        client: withoutPartyCoins(client),
      });
      // This pays with all SUI coins of the address, also with those that a parallel executor has set aside.
      delete executors[address];
      start = Date.now();
      executedTx = toCoordinationTx(
        await client.core.executeTransaction({
          transaction: fromBase64(signedTx.bytes),
          signatures: [signedTx.signature],
          include: TX_INCLUDE,
        })
      );
      end = Date.now();
    }

    const result = {
      tx: executedTx,
      digest: executedTx.digest,
      events: executedTx.events[0]?.parsedJson as object,
      executeTime: end - start,
    };
    if (executedTx.effects.status.status === "failure") {
      const errorMessage = executedTx.effects.status.error || "Unknown error";
      if (showErrors) {
        console.log(`Errors for tx ${executedTx.digest}:`, errorMessage);
      }
      // Return the transaction with error information instead of throwing
      return {
        ...result,
        error: errorMessage,
        errorDetails: executedTx.raw.status.error ?? undefined,
      };
    }
    return result;
  } catch (error: any) {
    console.error("Error in executeTx", errorText(error));
    return undefined;
  } finally {
    if (lockId && address) {
      await releaseLock({ address, id: lockId });
    }
  }
}

/** Waits until the node can return the transaction. Rejects after one minute. */
export async function waitTx(digest: string): Promise<CoordinationTxResult> {
  const label = `wait sui tx ${digest}`;
  console.time(label);
  try {
    return toCoordinationTx(
      await getSuiClient().core.waitForTransaction({
        digest,
        include: TX_INCLUDE,
        timeout: WAIT_TIMEOUT,
      })
    );
  } finally {
    console.timeEnd(label);
  }
}
