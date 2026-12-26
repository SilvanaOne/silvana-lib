// Runs flows on a local chain that the tests can disturb.
import assert from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Mina, PrivateKey, PublicKey } from "o1js";
import { Chain, startLocal } from "../chain.js";
import { MINA } from "../flow.js";
import { flows } from "../flows/index.js";
import { Journal } from "../journal.js";
import { Keys, prepareKeys } from "../keys.js";
import { planFlow } from "../plan.js";
import { newFlowRecord, runFlows } from "../run.js";

const FEE = MINA / 10n;

/** A flow on a new local chain. */
export async function prepare(
  name: string,
  { balance = 100n * MINA, limit = 60n * MINA } = {}
) {
  const { chain, ledger } = await startLocal();
  const key = PrivateKey.random();
  const payer = key.toPublicKey();
  ledger.addAccount(payer, String(balance));
  const plan = planFlow(flows[name], FEE);
  const contracts = Object.values(plan.flow.contracts);
  const keys = await prepareKeys(
    contracts.map(({ contract }) => contract),
    { trustTables: false }
  );
  const { file } = Journal.create(mkdtempSync(join(tmpdir(), "smoke-")), {
    chain: chain.id,
    createdAt: new Date().toISOString(),
    settings: { fee: String(FEE), auctionMinutes: 60 },
    payers: {
      [payer.toBase58()]: { start: String(balance), balance: String(balance) },
    },
    flows: { [name]: newFlowRecord(plan, payer.toBase58()) },
  });
  const read = () => Journal.load(file);
  const { accounts } = read().data.flows[name];

  return {
    chain,
    ledger,
    keys,
    plan,
    file,
    accounts,
    /** The record of the flow in the file. */
    record: () => read().data.flows[name],
    address: (account: string) =>
      PublicKey.fromBase58(accounts[account].publicKey),
    /** What the payer has paid so far. */
    paid: () => balance - Mina.getBalance(payer).toBigInt(),
    /** Every call knows only the file, as after a new start of the script. */
    run: (changes: { chain?: Chain; keys?: Keys } = {}) =>
      runFlows({
        chain,
        keys,
        journal: read(),
        plans: [plan],
        payerKeys: new Map([[payer.toBase58(), key]]),
        limit,
        ...changes,
      }),
  };
}

export type Prepared = Awaited<ReturnType<typeof prepare>>;

/** The flow has stopped, and no account of the journal has MINA. */
export function assertCleaned({ record, accounts }: Prepared): void {
  assert.strictEqual(record().status, "cleaned");
  for (const [name, { publicKey }] of Object.entries(accounts)) {
    const address = PublicKey.fromBase58(publicKey);
    if (Mina.hasAccount(address))
      assert.strictEqual(Mina.getBalance(address).toBigInt(), 0n, name);
  }
}
