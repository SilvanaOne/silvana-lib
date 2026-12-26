// The two chains of the smoke test: Mina.LocalBlockchain and devnet.
import {
  checkZkappTransaction,
  fetchAccount,
  Field,
  Mina,
  PublicKey,
  TokenId,
  Transaction,
} from "o1js";
import { initBlockchain } from "@silvana-one/mina-utils";
import { startLocalChain } from "../../test/local-chain.js";

/** A signed transaction, or one that was sent before. */
export interface Sent {
  hash: string;
  sender: string;
  nonce: number;
}

export type Outcome =
  | { status: "included"; block?: number }
  | { status: "failed"; reason: string; block?: number }
  /** The chain does not know the transaction, and its nonce is still free. */
  | { status: "dropped" };

/** The chain does not answer, or the transaction waits for too long. The run can be continued later. */
export class Interrupted extends Error {}

export interface AccountId {
  address: PublicKey;
  tokenId?: Field;
}

export interface Chain {
  id: "mina:local" | "mina:devnet";
  /** Milliseconds */
  slotTime: number;
  /** How many times a step is tried, if the node or IPFS does not answer. */
  attempts: number;
  /** Reads the accounts, so that `Mina.getAccount()` returns their last state. */
  refresh(accounts: AccountId[]): Promise<void>;
  /** The slot of the last block. */
  currentSlot(): Promise<number>;
  /** Waits until the last block has at least this slot. */
  waitForSlot(slot: number): Promise<void>;
  /** Returns the reason if the chain does not accept the transaction. Such a transaction costs nothing. */
  submit(tx: Transaction<true, true>): Promise<string | undefined>;
  /** Waits until the transaction is in a block. */
  outcome(sent: Sent): Promise<Outcome>;
  /** The pause between two questions to the node, milliseconds. */
  pollTime: number;
  /** How long a wrong result can become right, milliseconds. */
  patience: number;
}

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export type LocalChain = Awaited<ReturnType<typeof startLocalChain>>["chain"];

/** A new chain in memory. With PROOFS=false it works without proofs. */
export async function startLocal(): Promise<{
  chain: Chain;
  ledger: LocalChain;
}> {
  const { chain: ledger } = await startLocalChain();
  const failures = new Map<string, string>();
  const slot = () =>
    Number(ledger.getNetworkState().globalSlotSinceGenesis.toBigint());
  const chain: Chain = {
    id: "mina:local",
    slotTime: 180_000,
    attempts: 1,
    pollTime: 0,
    patience: 0,
    async refresh() {},
    currentSlot: async () => slot(),
    async waitForSlot(target) {
      if (slot() < target) ledger.setGlobalSlot(target);
    },
    async submit(tx) {
      const before = await eventsOf(ledger, tx);
      let pending;
      try {
        pending = await tx.safeSend();
      } catch (error: any) {
        return error?.message ?? String(error); // a wrong signature or proof
      }
      if (pending.status !== "rejected") return;
      // the ledger takes the fee of such a transaction, as devnet does
      failures.set(pending.hash, pending.errors.join("; "));
      // It also keeps the events, but without the mark that an archive node gives them
      for (const { transactionInfo } of await eventsOf(ledger, tx))
        if (!before.some((event) => event.transactionInfo === transactionInfo))
          Object.assign(transactionInfo, { status: "failed" });
    },
    async outcome({ hash, sender, nonce }) {
      const reason = failures.get(hash);
      if (reason) return { status: "failed", reason };
      const account = ledger.getAccount(PublicKey.fromBase58(sender));
      return Number(account.nonce.toBigint()) > nonce
        ? { status: "included" }
        : { status: "dropped" };
    },
  };
  return { chain, ledger };
}

/** All the events of the accounts in the transaction. */
async function eventsOf(ledger: LocalChain, tx: Transaction<true, true>) {
  const accounts = new Map(
    tx.transaction.accountUpdates.map(({ publicKey, tokenId }) => [
      `${publicKey.toBase58()} ${tokenId}`,
      { publicKey, tokenId },
    ])
  );
  const blocks = await Promise.all(
    [...accounts.values()].map(({ publicKey, tokenId }) =>
      ledger.fetchEvents(publicKey, tokenId)
    )
  );
  return blocks.flat().flatMap(({ events }) => events);
}

/** After so many slots without an answer the run stops. It can be continued later. */
const MAX_SLOTS = 20;
/** The search for a transaction covers the last 20 blocks. */
const SEARCHES = 5;

/**
 * Connects to devnet. The endpoints come from MINA_NODE_URL and MINA_ARCHIVE_NODE_URL,
 * else from the table of packages/api. The node must belong to devnet, see `initBlockchain()`.
 */
export async function startDevnet(): Promise<Chain> {
  const { network } = await initBlockchain({ chain: "mina:devnet" });
  const [url] = network.mina;

  async function query<T>(text: string): Promise<T> {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: text }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`HTTP status ${response.status}`);
    const { data, errors } = (await response.json()) as {
      data?: T;
      errors?: { message: string }[];
    };
    if (!data)
      throw new Error(errors?.map(({ message }) => message).join("; "));
    return data;
  }

  const { daemonStatus } = await query<{
    daemonStatus: { consensusConfiguration: { slotDuration: string } };
  }>("{ daemonStatus { consensusConfiguration { slotDuration } } }");
  const slotTime = Number(daemonStatus.consensusConfiguration.slotDuration);
  if (!(slotTime > 0)) throw new Error("The Mina node has no slot duration");
  const pollTime = Math.min(20_000, slotTime / 9);

  /** Repeats the question until there is an answer. */
  async function ask<T>(
    what: string,
    question: () => Promise<T | undefined>
  ): Promise<T> {
    const end = Date.now() + MAX_SLOTS * slotTime;
    let problem: string | undefined;
    do {
      try {
        const answer = await question();
        if (answer !== undefined) return answer;
        problem = undefined;
      } catch (error: any) {
        if (problem === undefined)
          console.log(`${what}: ${error?.message ?? error}. Trying again.`);
        problem = error?.message ?? String(error);
      }
      await sleep(pollTime);
    } while (Date.now() < end);
    throw new Interrupted(
      `${what}: no answer after ${MAX_SLOTS} slots${problem ? `, ${problem}` : ""}`
    );
  }

  const readSlot = async () => {
    const { bestChain } = await query<{
      bestChain: {
        protocolState: { consensusState: { slotSinceGenesis: string } };
      }[];
    }>(
      "{ bestChain(maxLength: 1) { protocolState { consensusState { slotSinceGenesis } } } }"
    );
    return Number(bestChain[0].protocolState.consensusState.slotSinceGenesis);
  };

  return {
    id: "mina:devnet",
    slotTime,
    attempts: 3,
    pollTime,
    patience: 3 * slotTime,

    async refresh(accounts) {
      // a few at a time, public nodes limit the number of requests
      for (let i = 0; i < accounts.length; i += 4)
        await Promise.all(
          accounts.slice(i, i + 4).map(({ address, tokenId }) =>
            ask(`Account ${address.toBase58()}`, async () => {
              const { error } = await fetchAccount(
                { publicKey: address, tokenId: tokenId ?? TokenId.default },
                undefined,
                { timeout: 30_000 }
              );
              if (error && error.statusCode !== 404)
                throw new Error(error.statusText);
              return true;
            })
          )
        );
    },

    currentSlot: () => ask("Current slot", readSlot),

    async waitForSlot(slot) {
      // this wait can be longer than the wait for one answer
      while ((await ask("Current slot", readSlot)) < slot)
        await sleep(pollTime);
    },

    async submit(tx) {
      const { errors } = await tx.safeSend();
      if (errors.length === 0) return;
      // Without an answer nobody knows whether the node has the transaction. `outcome()` finds out.
      if (!/"statusCode":(408|429|5\d\d)/.test(errors.join()))
        return errors.join("; ");
      console.log("The node did not confirm that it has the transaction");
    },

    async outcome({ hash, sender, nonce }) {
      let misses = 0;
      const state = await ask(`Transaction ${hash}`, async () => {
        const { account } = await query<{
          account: { nonce: string; inferredNonce: string } | null;
        }>(`{ account(publicKey: "${sender}") { nonce inferredNonce } }`);
        if (!account) throw new Error(`no account ${sender}`);
        if (Number(account.nonce) > nonce) return "used";
        // the inferred nonce counts the transactions that wait for a block
        misses = Number(account.inferredNonce) > nonce ? 0 : misses + 1;
        return misses >= 3 ? "free" : undefined;
      });
      if (state === "free") return { status: "dropped" };
      for (let i = 0; i < SEARCHES; i++) {
        const { success, failureReason, blockHeight } = await ask(
          `Transaction ${hash}`,
          () => checkZkappTransaction(hash)
        );
        const block = blockHeight;
        if (success) return { status: "included", block };
        if (failureReason)
          return {
            status: "failed",
            reason: JSON.stringify(failureReason),
            block,
          };
        await sleep(pollTime);
      }
      // It is in an older block, or another transaction has used the nonce. The check of the step shows it.
      return { status: "included" };
    },
  };
}
