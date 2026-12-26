// Runs the flows: builds, proves, signs and sends their transactions, waits for the blocks and checks the results.
import assert from "node:assert";
import { Field, Mina, PrivateKey, PublicKey, TokenId } from "o1js";
import { AccountId, Chain, Interrupted, sleep } from "./chain.js";
import { checkContract } from "./checks.js";
import { CleanupStep, FlowContext, formatMina, PAYER, Step } from "./flow.js";
import type { FlowRecord, Journal, StepRecord } from "./journal.js";
import type { Keys } from "./keys.js";
import { FlowPlan, returnStep } from "./plan.js";

export interface RunParams {
  chain: Chain;
  keys: Keys;
  journal: Journal;
  plans: FlowPlan[];
  /** The keys of the payers by their addresses. */
  payerKeys: Map<string, PrivateKey>;
  /** No payer spends more than this, together with `spentBefore`. */
  limit: bigint;
  /** What earlier runs have taken from each payer. */
  spentBefore?: Map<string, bigint>;
}

/** Creates the keys of all the new accounts of a flow. */
export function newFlowRecord(plan: FlowPlan, payer: string): FlowRecord {
  const { participants, addresses } = plan.flow;
  const accounts = [...participants, ...addresses].map((name) => {
    const privateKey = PrivateKey.random();
    return [
      name,
      {
        publicKey: privateKey.toPublicKey().toBase58(),
        privateKey: privateKey.toBase58(),
      },
    ];
  });
  return {
    payer,
    status: "running",
    accounts: Object.fromEntries(accounts),
    steps: {},
    checkedContracts: [],
  };
}

/**
 * Runs the flows of the journal that are not finished, or returns their MINA if they have failed.
 * The flows of one payer go one after another, the others at the same time.
 * Throws `Interrupted` if the run can be continued later.
 */
export async function runFlows(params: RunParams): Promise<void> {
  const byPayer = new Map<string, FlowRun[]>();
  for (const plan of params.plans) {
    const run = new FlowRun(params, plan);
    byPayer.set(run.payer, [...(byPayer.get(run.payer) ?? []), run]);
  }
  const results = await Promise.allSettled(
    [...byPayer.values()].map(async (runs) => {
      for (const run of runs) await run.run();
    })
  );
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}

let lastWork: Promise<unknown> = Promise.resolve();

/** o1js can work on one transaction at a time. Only the waiting for blocks goes on in parallel. */
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = lastWork.then(work);
  lastWork = result.catch(() => {});
  return result;
}

const messageOf = (error: any): string => error?.message ?? String(error);

class FlowRun implements FlowContext {
  readonly chain: Chain;
  readonly keys: Keys;
  readonly auctionMinutes: number;
  private readonly record: FlowRecord;
  /** The first error. After it no new step starts. */
  private stopped?: { error: unknown };

  constructor(
    private readonly params: RunParams,
    private readonly plan: FlowPlan
  ) {
    const { chain, keys, journal } = params;
    this.chain = chain;
    this.keys = keys;
    this.auctionMinutes = journal.data.settings.auctionMinutes;
    this.record = journal.data.flows[plan.flow.name];
  }

  get payer(): string {
    return this.record.payer;
  }

  base58(name: string): string {
    if (name === PAYER) return this.payer;
    const account = this.record.accounts[name];
    assert(account, `unknown account ${name}`);
    return account.publicKey;
  }

  address(name: string): PublicKey {
    return PublicKey.fromBase58(this.base58(name));
  }

  tokenId(contract: string): Field {
    return TokenId.derive(this.address(contract));
  }

  balance(name: string, contract?: string): bigint {
    // There `Mina.hasAccount()` is false on devnet, also for accounts that exist
    assert(!Mina.currentTransaction.has(), "balance() inside a transaction");
    const address = this.address(name);
    const tokenId = contract ? this.tokenId(contract) : undefined;
    return Mina.hasAccount(address, tokenId)
      ? Mina.getBalance(address, tokenId).toBigInt()
      : 0n;
  }

  async run(): Promise<void> {
    if (this.record.status === "running") {
      try {
        await this.runSteps();
        await this.finish();
        return;
      } catch (error) {
        if (error instanceof Interrupted) throw error;
        this.log(`FAILED: ${messageOf(error)}`);
        this.record.status = "failed";
        this.record.error = messageOf(error);
        this.save();
      }
    }
    if (this.record.status === "failed") await this.cleanup();
  }

  private async runSteps(): Promise<void> {
    if (this.record.startBalance === undefined) {
      await exclusive(() => this.refresh());
      this.record.startBalance = String(this.balance(PAYER));
      this.save();
    }
    const running = new Map<string, Promise<void>>();
    for (const step of this.plan.steps) {
      const before = step.after.map((name) => running.get(name));
      const run = Promise.all(before).then(async () => {
        if (this.stopped) throw this.stopped.error;
        try {
          await this.runStep(step, step.name);
        } catch (error) {
          this.stopped ??= { error };
          throw error;
        }
      });
      running.set(step.name, run);
    }
    // the steps of other senders can still wait for their blocks
    await Promise.allSettled(running.values());
    if (this.stopped) throw this.stopped.error;
  }

  /** The checks after the last step. */
  private async finish(): Promise<void> {
    const { flow, cost } = this.plan;
    await this.eventually(async () => {
      this.record.checkedContracts = [];
      for (const name of Object.keys(flow.contracts)) {
        this.checkContract(name);
        this.record.checkedContracts.push(name);
      }
      flow.finalCheck?.(this);
      // It shows that every payment, refund and fee has arrived where it should
      const paid = BigInt(this.record.startBalance!) - this.balance(PAYER);
      if (paid !== cost)
        throw new Error(
          `The flow has cost ${formatMina(paid)} MINA instead of ${formatMina(cost)}`
        );
    });
    this.record.status = "finished";
    this.save();
    this.log(
      `finished, cost ${formatMina(cost)} MINA, checked: ${this.record.checkedContracts.join(", ")}`
    );
  }

  /** Runs the step, or continues with the transaction that was sent before. */
  private async runStep(step: Step, key: string): Promise<void> {
    const { steps } = this.record;
    if (steps[key]?.status === "done") return;
    const start = Date.now();
    let refusal: string | undefined;
    for (let attempt = 1; ; attempt++) {
      if (steps[key]?.status !== "sent") {
        if (step.slot) await this.waitForSlot(step);
        refusal = await exclusive(() => this.send(step, key));
      }
      const { hash } = steps[key];
      // A node can also refuse a transaction because it already has it, so ask in any case
      if ((await this.settle(key)) === "included") break;
      if (refusal && attempt >= this.chain.attempts)
        throw new Error(
          `${step.name}: the chain does not accept the transaction: ${refusal}`
        );
      const problem = `${step.name}: the chain ${refusal ? "does not accept" : "has lost"} ${hash}`;
      if (attempt >= 3) throw new Interrupted(problem);
      this.log(`${problem}, sending it again. ${refusal ?? ""}`);
    }
    await this.eventually(async () => {
      for (const name of step.deploys ?? []) this.checkContract(name);
      await step.check(this);
    }).catch((error) => {
      if (error instanceof Interrupted) throw error;
      throw new Error(`${step.name}, wrong result: ${messageOf(error)}`);
    });
    const record = steps[key];
    record.status = "done";
    this.save();
    const block = record.block ? ` in block ${record.block}` : "";
    const seconds = Math.round((Date.now() - start) / 1000);
    this.log(`${step.name}: ${record.hash}${block}, ${seconds} s`);
  }

  /** Waits for the transaction of a step that was sent. Throws if it has failed. */
  private async settle(key: string): Promise<"included" | "dropped"> {
    const { steps } = this.record;
    const outcome = await this.chain.outcome(steps[key]);
    if (outcome.status === "dropped") {
      delete steps[key];
      this.save();
      return "dropped";
    }
    steps[key].block = outcome.block;
    if (outcome.status === "failed") {
      steps[key].status = "failed";
      steps[key].reason = outcome.reason;
      this.save();
      throw new Error(
        `${key}: the transaction ${steps[key].hash} has failed: ${outcome.reason}`
      );
    }
    return "included";
  }

  /** Returns the reason if the chain does not accept the transaction. */
  private async send(step: Step, key: string): Promise<string | undefined> {
    if (this.stopped) throw this.stopped.error;
    const { tx, nonce } = await this.build(step);
    const sender = this.base58(step.sender);
    tx.sign([
      this.privateKey(step.sender),
      ...(step.signers ?? []).map((name) => this.privateKey(name)),
    ]);
    const hash = await Mina.Transaction.hash(JSON.parse(tx.toJSON()));
    const record: StepRecord = {
      sender,
      nonce,
      hash,
      status: "sent",
      sentAt: new Date().toISOString(),
    };
    // Before the transaction, so that no key and no transaction can be lost
    this.record.steps[key] = record;
    this.save();
    const refusal = await this.chain.submit(tx);
    if (!refusal) this.log(`${step.name}: sent ${hash}`);
    return refusal;
  }

  /** Builds and proves the transaction, and checks that it does not cost too much. */
  private async build(step: Step) {
    const { attempts } = this.chain;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.refresh();
        const sender = this.address(step.sender);
        const nonce = Number(Mina.getAccount(sender).nonce.toBigint());
        const fee = Number(this.plan.fee);
        const built = await step.build(this, { sender, nonce, fee });
        this.checkCosts(step, built.toJSON());
        return { tx: await built.prove(), nonce };
      } catch (error) {
        const isFinal =
          error instanceof Interrupted || error instanceof CostError;
        if (isFinal || attempt >= attempts) {
          if (error instanceof Error)
            error.message = `${step.name}: ${error.message}`;
          throw error;
        }
        // the node or IPFS may not have answered
        this.log(`${step.name}: ${messageOf(error)}. Trying again.`);
        await sleep(this.chain.pollTime);
      }
    }
  }

  private checkCosts(step: Step, json: string): void {
    const { fee } = this.plan;
    const { limit, spentBefore, journal } = this.params;
    const pays = paidBy(this.base58(step.sender), json);
    const isReturn = step.name === returnStep(step.sender).name;
    if (!isReturn && pays !== step.pays)
      throw new CostError(
        `it costs ${formatMina(pays)} MINA instead of ${formatMina(step.pays)}`
      );
    const balance = this.balance(step.sender);
    if (balance < pays + fee)
      throw new CostError(
        `it needs ${formatMina(pays + fee)} MINA, and ${step.sender} has ${formatMina(balance)}`
      );
    if (step.sender !== PAYER) return;
    const spent =
      (spentBefore?.get(this.payer) ?? 0n) + journal.spent(this.payer);
    if (spent + pays + fee > limit)
      throw new CostError(
        `it needs ${formatMina(pays + fee)} MINA, ${formatMina(spent)} of the limit of ${formatMina(limit)} are already used`
      );
  }

  /** Returns what it can to the payer after the flow has failed. */
  private async cleanup(): Promise<void> {
    this.log("returning the MINA to the payer");
    this.stopped = undefined;
    for (const key of Object.keys(this.record.steps))
      if (this.record.steps[key].status === "sent") {
        try {
          if ((await this.settle(key)) === "included")
            this.record.steps[key].status = "done";
        } catch (error) {
          if (error instanceof Interrupted) throw error;
        }
        this.save();
      }

    const { participants, cleanup } = this.plan.flow;
    const steps: CleanupStep[] = [
      ...cleanup,
      ...participants.map((name) => ({
        ...returnStep(name),
        needed: () => this.balance(name) > this.plan.fee,
      })),
    ];
    let isComplete = true;
    for (const step of steps) {
      const key = `cleanup: ${step.name}`;
      try {
        const isNeeded = await exclusive(async () => {
          await this.refresh();
          return step.needed(this);
        });
        if (!isNeeded) continue;
        delete this.record.steps[key];
        await this.runStep({ ...step, pays: 0n }, key);
      } catch (error) {
        if (error instanceof Interrupted) throw error;
        isComplete = false;
        this.log(`cannot ${step.name}: ${messageOf(error)}`);
      }
    }
    await exclusive(() => this.refresh());
    if (!isComplete) {
      this.log("some MINA is still in the accounts of the journal");
      return;
    }
    this.record.status = "cleaned";
    this.save();
    const start = this.record.startBalance ?? String(this.balance(PAYER));
    this.log(
      `cleaned up, it has cost ${formatMina(BigInt(start) - this.balance(PAYER))} MINA`
    );
  }

  private checkContract(name: string): void {
    const { contract, address, token } = this.plan.flow.contracts[name];
    checkContract(
      contract,
      this.keys,
      this.address(address),
      token ? this.tokenId(token) : undefined
    );
  }

  private async waitForSlot(step: Step): Promise<void> {
    const slot = await exclusive(async () => {
      await this.refresh();
      return step.slot!(this);
    });
    const slots = slot - (await this.chain.currentSlot());
    if (slots > 0) {
      const minutes = Math.ceil((slots * this.chain.slotTime) / 60_000);
      this.log(`${step.name}: waiting for the slot ${slot}, ${minutes} min`);
    }
    await this.chain.waitForSlot(slot);
  }

  /** Repeats the check: on devnet the node, and even more the archive node, can be late. */
  private async eventually(check: () => Promise<void>): Promise<void> {
    const end = Date.now() + this.chain.patience;
    for (;;) {
      try {
        return await exclusive(async () => {
          await this.refresh();
          await check();
        });
      } catch (error) {
        if (error instanceof Interrupted || Date.now() >= end) throw error;
        await sleep(this.chain.pollTime);
      }
    }
  }

  /** Reads all the accounts of the flow, and the balance of the payer into the journal. */
  private async refresh(): Promise<void> {
    const { participants, contracts, tokenAccounts = [] } = this.plan.flow;
    const accounts: AccountId[] = [
      ...[PAYER, ...participants].map((name) => ({
        address: this.address(name),
      })),
      ...Object.values(contracts).map(({ address, token }) => ({
        address: this.address(address),
        tokenId: token ? this.tokenId(token) : undefined,
      })),
      ...tokenAccounts.map(({ owner, token }) => ({
        address: this.address(owner),
        tokenId: this.tokenId(token),
      })),
    ];
    const { journal } = this.params;
    for (let attempt = 1; ; attempt++) {
      await this.chain.refresh(accounts);
      // One address can have several nodes behind it, and one of them can be late
      const isLate = [PAYER, ...participants].some((name) => {
        const address = this.address(name);
        const nonce = Mina.hasAccount(address)
          ? Number(Mina.getAccount(address).nonce.toBigint())
          : 0;
        return nonce < journal.nextNonce(this.base58(name));
      });
      if (!isLate) break;
      if (attempt >= 30)
        throw new Interrupted("The Mina node does not know the last blocks");
      await sleep(this.chain.pollTime);
    }
    journal.data.payers[this.payer].balance = String(this.balance(PAYER));
    this.save();
  }

  private privateKey(name: string): PrivateKey {
    if (name !== PAYER)
      return PrivateKey.fromBase58(this.record.accounts[name].privateKey);
    const key = this.params.payerKeys.get(this.payer);
    if (!key) throw new Error(`There is no key for the payer ${this.payer}`);
    return key;
  }

  private save(): void {
    this.params.journal.save();
  }

  private log(message: string): void {
    const time = new Date().toLocaleTimeString("en-GB");
    console.log(`${time} [${this.plan.flow.name}] ${message}`);
  }
}

/** The transaction does not fit into the plan or the limit. */
class CostError extends Error {}

/** What the transaction takes from the account besides the fee. */
function paidBy(address: string, json: string): bigint {
  const { accountUpdates } = JSON.parse(json) as {
    accountUpdates: {
      body: {
        publicKey: string;
        tokenId: string;
        balanceChange: { magnitude: string; sgn: string };
      };
    }[];
  };
  const mina = TokenId.toBase58(TokenId.default);
  return accountUpdates
    .map(({ body }) => body)
    .filter(
      ({ publicKey, tokenId, balanceChange }) =>
        publicKey === address &&
        tokenId === mina &&
        balanceChange.sgn === "Negative"
    )
    .reduce(
      (sum, { balanceChange }) => sum + BigInt(balanceChange.magnitude),
      0n
    );
}
