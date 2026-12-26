// How a flow is described. The same description gives the plan with the costs and runs the flow.
import { Field, Mina, PublicKey, Transaction } from "o1js";
import type { Chain } from "./chain.js";
import type { Keys } from "./keys.js";

export type Tx = Transaction<false, false>;

export const MINA = 1_000_000_000n;
/** The chain takes it for every new account, and never returns it. */
export const ACCOUNT_FEE = MINA;
/** An amount of MINA or tokens in units, both have 9 decimals. The builders take numbers. */
export const units = (amount: number) => Math.round(amount * 1e9);
export const formatMina = (amount: bigint) => (Number(amount) / 1e9).toFixed(2);

/** The funded account that pays for the flow. The other accounts of a flow are new. */
export const PAYER = "payer";

/** What the steps can read and use. The accounts have names, for example "payer" or "collection". */
export interface FlowContext {
  chain: Chain;
  keys: Keys;
  auctionMinutes: number;
  address(name: string): PublicKey;
  base58(name: string): string;
  /** The id of the token that this contract manages. */
  tokenId(contract: string): Field;
  /** The balance in MINA or in the token of the contract. Zero if there is no account. */
  balance(name: string, contract?: string): bigint;
}

/** The arguments that every transaction of a step needs. */
export interface TxParams {
  sender: PublicKey;
  nonce: number;
  fee: number;
}

/** One transaction. */
export interface Step {
  name: string;
  /** The name of the sender. The steps of one sender go one after another, in the order of the list. */
  sender: string;
  /** The steps of other senders that must be in a block before. */
  after?: string[];
  /** All that leaves the account of the sender besides the fee: deposits, payments and fees for new accounts. */
  pays: bigint;
  /** What the accounts of the flow receive. */
  receives?: Record<string, bigint>;
  /** The new contracts that sign together with the sender. */
  signers?: string[];
  /** The contracts of the flow, by their names in `contracts`, that must be right after this step. */
  deploys?: string[];
  /** The step waits until the last block has this slot. */
  slot?(flow: FlowContext): number;
  build(flow: FlowContext, params: TxParams): Promise<Tx>;
  /** Reads the result from the chain and throws if it is wrong. */
  check(flow: FlowContext): void | Promise<void>;
}

/** A step that returns MINA after a flow has failed. */
export interface CleanupStep extends Omit<Step, "pays" | "after"> {
  /** False if there is nothing to return. */
  needed(flow: FlowContext): boolean | Promise<boolean>;
}

export interface FlowDefinition {
  name: string;
  title: string;
  /** New accounts that take part in the flow. They get MINA from the payer and return the rest. */
  participants: string[];
  /** The names of the new addresses of contracts. */
  addresses: string[];
  /** The accounts of the contracts. `token` is the contract that manages the token of the account. */
  contracts: Record<
    string,
    { contract: string; address: string; token?: string }
  >;
  /** The other accounts that the steps read, for example the token accounts of the participants. */
  tokenAccounts?: { owner: string; token: string }[];
  steps: Step[];
  /** Tried one after another after a failure, before the participants return their MINA. */
  cleanup: CleanupStep[];
  /** The last check, after all the steps. */
  finalCheck?(flow: FlowContext): void;
}

/** A transaction with contracts that have no builder in packages/abi. */
export const transaction = (
  { sender, nonce, fee }: TxParams,
  memo: string,
  body: () => Promise<void>
): Promise<Tx> => Mina.transaction({ sender, nonce, fee, memo }, body);
