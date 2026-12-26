import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientWithCoreApi, SuiClientTypes } from "@mysten/sui/client";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { fromBase58, toBase58 } from "@mysten/sui/utils";
import { executeTx, waitTx } from "../src/execute.js";
import { sleep } from "../src/sleep.js";
import { setSuiClient, suiClient } from "../src/sui-client.js";
import { isMoveAbort, TX_INCLUDE } from "../src/tx-result.js";

const abort: SuiClientTypes.ExecutionError = {
  $kind: "MoveAbort",
  message: "MoveAbort in 1st command, abort code: 0",
  command: 0,
  MoveAbort: { abortCode: "0", location: { module: "dynamic_field" } },
};

let count = 0;
const nextDigest = () => {
  const bytes = new Uint8Array(32);
  new DataView(bytes.buffer).setUint32(0, ++count);
  return toBase58(bytes);
};

/** The entry that stands for the address balance in a payment. The SDK ends its digest with these bytes. */
const isAddressBalance = ({ digest }: { digest: string }) =>
  fromBase58(digest)
    .slice(12)
    .every((byte) => byte === 0xac);

/** A client that answers without a network. It counts the transactions of the tests, not those of the SDK. */
function fakeClient(owner: string) {
  const state = {
    /** the error that transactions fail with on chain */
    error: undefined as SuiClientTypes.ExecutionError | undefined,
    /** the error that the node rejects transactions with */
    rejection: undefined as Error | undefined,
    /** whether the owner has a coin that is a party object */
    hasPartyCoin: false,
    /** the SUI that the owner has without coins, in MIST */
    addressBalance: "0",
    include: undefined as SuiClientTypes.TransactionInclude | undefined,
    sent: 0,
    /** each time the parallel executor split off coins to pay for gas: how many */
    splits: [] as number[],
    /** the error that this fails with */
    splitError: undefined as Error | undefined,
    simulated: 0,
    running: 0,
    maxRunning: 0,
  };

  // the SUI coins of the owner, each with the digest of its current version
  const coins = new Map<string, string>();
  const addCoin = () => {
    const id = `0x${(++count).toString(16).padStart(64, "0")}`;
    coins.set(id, nextDigest());
    return id;
  };
  addCoin();
  const read = (objectId: string) => ({
    objectId,
    version: "1",
    digest: coins.get(objectId),
    owner: { $kind: "AddressOwner", AddressOwner: owner },
  });
  /** A coin that belongs to the owner as a party object. The network doesn't take it as payment. */
  const partyCoin = {
    objectId: `0x${"9a".repeat(32)}`,
    version: "1",
    digest: nextDigest(),
    owner: {
      $kind: "ConsensusAddressOwner",
      ConsensusAddressOwner: { startVersion: "1", owner },
    },
  };

  const result = (writtenCoins: string[] = [], paidByCoin = true) => {
    const { error } = state;
    const status: SuiClientTypes.ExecutionStatus = error
      ? { success: false, error }
      : { success: true, error: null };
    const changedObjects = writtenCoins.map((objectId) => ({
      objectId,
      inputState: "Exists",
      inputVersion: "1",
      outputState: "ObjectWrite",
      outputVersion: "1",
      outputDigest: coins.get(objectId),
      outputOwner: { $kind: "AddressOwner", AddressOwner: owner },
      idOperation: "None",
    }));
    const digest = nextDigest();
    const transaction = {
      digest,
      sender: owner,
      status,
      balanceChanges: [],
      events: ["1", "2"].map((value) => ({
        packageId: "0x1",
        module: "m",
        sender: owner,
        eventType: "0x1::m::E",
        bcs: new Uint8Array(),
        json: { value },
      })),
      objectTypes: {},
      effects: {
        status,
        transactionDigest: digest,
        lamportVersion: "1",
        gasUsed: { computationCost: "1", storageCost: "0", storageRebate: "0" },
        gasObject: paidByCoin ? changedObjects[0] : null,
        changedObjects,
      },
    };
    return error
      ? { $kind: "FailedTransaction", FailedTransaction: transaction }
      : { $kind: "Transaction", Transaction: transaction };
  };

  const core = {
    getObjects: async ({ objectIds }: { objectIds: string[] }) => ({
      objects: objectIds.map((id) =>
        coins.has(id) ? read(id) : new Error("not found")
      ),
    }),
    getCurrentSystemState: async () => ({
      systemState: {
        epoch: "1",
        referenceGasPrice: "1000",
        epochStartTimestampMs: String(Date.now()),
        parameters: { epochDurationMs: "86400000" },
      },
    }),
    getChainIdentifier: async () => ({ chainIdentifier: nextDigest() }),
    getBalance: async () => ({
      balance: { addressBalance: state.addressBalance },
    }),
    listCoins: async () => ({
      objects: [
        ...(state.hasPartyCoin ? [partyCoin] : []),
        ...[...coins.keys()].map(read),
      ],
    }),
    simulateTransaction: async () => {
      state.simulated++;
      return result();
    },
    executeTransaction: async (
      options: SuiClientTypes.ExecuteTransactionOptions
    ) => {
      const { commands, gasData } = Transaction.from(
        options.transaction
      ).getData();
      const newCoins = commands[0].SplitCoins!.amounts.length;
      // the tests split one coin, the parallel executor splits several for its own use
      if (newCoins === 1) {
        if (state.rejection) throw state.rejection;
        state.sent++;
        state.include = options.include;
        state.maxRunning = Math.max(state.maxRunning, ++state.running);
        await sleep(100);
        state.running--;
      } else {
        state.splits.push(newCoins);
        if (state.splitError) throw state.splitError;
      }
      // the result has no gas object when the address balance pays
      const payment = gasData.payment!.filter((ref) => !isAddressBalance(ref));
      const paidByCoin = payment.length === gasData.payment!.length;
      if (payment.some((ref) => ref.objectId === partyCoin.objectId)) {
        throw new Error("Gas object is not an owned object");
      }
      if (payment.some((ref) => coins.get(ref.objectId) !== ref.digest)) {
        throw new Error("a coin of the payment was spent before");
      }
      // the coins that pay are merged into the first one
      payment.forEach((ref) => coins.delete(ref.objectId));
      coins.set(payment[0].objectId, nextDigest());
      const written = [
        payment[0].objectId,
        ...Array.from({ length: newCoins }, addCoin),
      ];
      return result(written, paidByCoin);
    },
    waitForTransaction: async () => result(),
    // like the resolver of the gRPC client, which simulates every transaction
    resolveTransactionPlugin:
      () =>
      async (_data: unknown, _options: unknown, next: () => Promise<void>) => {
        state.simulated++;
        if (state.error) throw new Error("the transaction would fail");
        await next();
      },
  };
  return { client: { core } as unknown as ClientWithCoreApi, state };
}

/** Ends every wait at once. */
function skipWaits() {
  const { setTimeout } = globalThis;
  mock.method(globalThis, "setTimeout", (callback: () => void) =>
    setTimeout(callback)
  );
}

describe("executeTx and waitTx", () => {
  const keyPair = new Ed25519Keypair();
  const address = keyPair.toSuiAddress();
  let { client, state } = fakeClient(address);
  let log: ReturnType<typeof mock.method>;
  let errors: ReturnType<typeof mock.method>;

  const transaction = ({ budget = true } = {}) => {
    const tx = new Transaction();
    tx.setSender(address);
    if (budget) tx.setGasBudget(10_000_000);
    tx.transferObjects([tx.splitCoins(tx.gas, [1])], address);
    return tx;
  };
  const executeParallel = (tx = transaction()) =>
    executeTx({ tx, keyPair, useParallelExecutor: true });

  beforeEach(() => {
    ({ client, state } = fakeClient(address));
    setSuiClient(client);
    log = mock.method(console, "log", () => {});
    errors = mock.method(console, "error", () => {});
    mock.method(console, "timeEnd", () => {});
  });
  afterEach(() => {
    setSuiClient(suiClient);
    mock.restoreAll();
  });

  it("returns a successful transaction", async () => {
    const result = await executeTx({ tx: transaction(), keyPair });
    assert(result);
    assert.equal(result.digest, result.tx.digest);
    assert.equal(result.tx.events.length, 2);
    assert.deepEqual(result.events, { value: "1" }, "the first event");
    assert.equal(result.tx.effects.status.status, "success");
    assert(!("error" in result) && !("errorDetails" in result));
    assert.deepEqual(state.include, TX_INCLUDE);
  });

  it("returns a transaction that failed on chain together with the error", async () => {
    state.error = abort;
    const result = await executeTx({ tx: transaction(), keyPair });
    assert(result, "a transaction with a gas budget is sent without a simulation");
    assert.equal(state.simulated, 0);
    assert.equal(state.sent, 1);
    assert.equal(result.error, abort.message);
    assert.deepEqual(result.tx.errors, [abort.message]);
    assert(isMoveAbort(result.errorDetails, { code: 0n, module: "dynamic_field" }));
  });

  it("logs why a transaction failed on chain, unless showErrors is false", async () => {
    state.error = abort;
    await executeTx({ tx: transaction(), keyPair, showErrors: false });
    assert.equal(log.mock.callCount(), 0);
    const result = await executeTx({ tx: transaction(), keyPair });
    assert.deepEqual(
      log.mock.calls.map((call) => call.arguments),
      [[`Errors for tx ${result?.digest}:`, abort.message]]
    );
    assert.equal(errors.mock.callCount(), 0);
  });

  it("logs a reason when the node answers with an HTTP status only", async () => {
    // for example because of a wrong URL, the message of the SDK's error is empty then
    mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
    setSuiClient(suiClient);
    assert.equal(await executeTx({ tx: transaction(), keyPair }), undefined);
    assert.deepEqual(
      errors.mock.calls.map((call) => call.arguments),
      [["Error in executeTx", "NOT_FOUND"]]
    );
  });

  it("doesn't send a transaction without a budget that would fail", async () => {
    state.error = abort;
    const tx = transaction({ budget: false });
    assert.equal(await executeTx({ tx, keyPair }), undefined);
    assert.equal(state.simulated, 1);
    assert.equal(state.sent, 0);
  });

  it("returns undefined when the node rejects a transaction, and goes on with the next one", async () => {
    state.rejection = new Error("rejected");
    assert.equal(await executeTx({ tx: transaction(), keyPair }), undefined);
    state.rejection = undefined;
    assert(await executeTx({ tx: transaction(), keyPair }), "the lock was released");
  });

  it("sends the transactions of one address one after another", async () => {
    const results = await Promise.all(
      [false, false, true, true].map((useParallelExecutor) =>
        executeTx({ tx: transaction(), keyPair, useParallelExecutor })
      )
    );
    assert(results.every(Boolean));
    assert.equal(state.sent, 4);
    assert.equal(state.maxRunning, 1);
  });

  it("gives up after it has waited two minutes for its turn", async () => {
    const execute = client.core.executeTransaction;
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    client.core.executeTransaction = async (options) => {
      await answered;
      return execute(options);
    };
    const first = executeTx({ tx: transaction(), keyPair });
    await sleep(50);

    const { now } = Date;
    let passed = 0;
    mock.method(Date, "now", () => now() + passed);
    const second = executeTx({ tx: transaction(), keyPair });
    await sleep(50);
    assert.equal(errors.mock.callCount(), 0, "it waits");
    passed = 2 * 60 * 1000;
    assert.equal(await second, undefined);
    assert.equal(errors.mock.calls[0].arguments[1], "Failed to get lock");

    answer();
    assert(await first);
    assert.equal(state.sent, 1);
  });

  it("sends parallel transactions after a serial one that spent all coins", async () => {
    for (const useParallelExecutor of [true, false, true]) {
      assert(
        await executeTx({ tx: transaction(), keyPair, useParallelExecutor })
      );
    }
  });

  it("sends parallel transactions again after splitting coins for gas failed once", async () => {
    skipWaits();
    // a transaction that uses tx.gas doesn't give its coin back, so each one takes one of the five coins
    for (let i = 0; i < 4; i++) assert(await executeParallel());
    const tx = transaction();
    state.rejection = new Error("rejected");
    assert.equal(await executeParallel(tx), undefined);
    state.rejection = undefined;
    assert.deepEqual(state.splits, [5]);

    // there is no coin left, and the transaction still has the one of the first attempt
    state.splitError = new Error("no connection");
    assert.equal(await executeParallel(tx), undefined);
    state.splitError = undefined;
    assert(await executeParallel(tx));
    for (let i = 0; i < 5; i++) assert(await executeParallel());
    assert.deepEqual(state.splits, [5, 5, 5, 5]);
  });

  it("splits off five coins for gas, also after the gas price couldn't be read", async () => {
    skipWaits();
    const read = client.core.getCurrentSystemState;
    client.core.getCurrentSystemState = async () => {
      throw new Error("no connection");
    };
    for (let i = 0; i < 3; i++) {
      assert.equal(await executeParallel(), undefined);
    }
    client.core.getCurrentSystemState = read;
    assert(await executeParallel());
    assert.deepEqual(state.splits, [5]);
  });

  it("goes on with the other coins after the node rejected a parallel transaction", async () => {
    // it could still be running, and nothing else may use its coin until it is final
    skipWaits();
    state.rejection = new Error("rejected");
    assert.equal(await executeParallel(), undefined);
    state.rejection = undefined;
    assert(await executeParallel());
    assert.deepEqual(state.splits, [5]);
  });

  it("waits until the node knows a parallel transaction", async () => {
    skipWaits();
    const wait = mock.method(client.core, "waitForTransaction");
    const result = await executeParallel();
    assert(result);
    const last = wait.mock.calls.at(-1)!;
    assert.equal(last.arguments[0].digest, result.digest);
  });

  for (const useParallelExecutor of [false, true]) {
    const kind = useParallelExecutor ? "parallel" : "serial";
    it(`doesn't pay for a ${kind} transaction with a coin that is a party object`, async () => {
      // anyone can send such a coin to an address
      state.hasPartyCoin = true;
      const tx = transaction();
      assert(await executeTx({ tx, keyPair, useParallelExecutor }));
    });
  }

  it("sends parallel transactions of an address that also has an address balance", async () => {
    // anyone can send SUI to an address balance
    state.addressBalance = "1000000000";
    for (let i = 0; i < 3; i++) assert(await executeParallel());
    assert.equal(state.sent, 3);
    assert.deepEqual(state.splits, [5]);
  });

  it("uses a new client for parallel transactions too", async () => {
    assert(await executeParallel());
    const other = fakeClient(address);
    setSuiClient(other.client);
    assert(await executeParallel());
    assert.equal(state.sent, 1);
    assert.equal(other.state.sent, 1);
  });

  it("returns the result of a parallel transaction that can't be read back", async () => {
    mock.method(client.core, "waitForTransaction", async () => {
      throw Object.assign(new Error(), { code: "UNAVAILABLE" });
    });
    // the executor itself waits for the transaction that prepares its coins, so that has to work first
    mock.method(client.core, "waitForTransaction", async () => ({}), { times: 1 });
    const result = await executeParallel();
    assert.equal(result?.tx.effects.status.status, "success");
    assert.deepEqual(
      errors.mock.calls.map((call) => call.arguments),
      [[`Error waiting for tx ${result.digest}`, "UNAVAILABLE"]]
    );
  });

  it("has waitTx return the same form", async () => {
    state.error = abort;
    const result = await waitTx("digest");
    assert.deepEqual(result.errors, [abort.message]);
    assert.equal(result.events[0].type, "0x1::m::E");
  });
});
