// The command line of the smoke test. See README.md.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Mina, PrivateKey, PublicKey } from "o1js";
import { createIpfsURL, pinJSON } from "@silvana-one/mina-utils";
import { proofsEnabled } from "../../test/local-chain.js";
import { Chain, startDevnet, startLocal } from "./chain.js";
import { ACCOUNT_FEE, formatMina, MINA, units } from "./flow.js";
import { flows } from "./flows/index.js";
import { Journal } from "./journal.js";
import { checkTables, prepareKeys } from "./keys.js";
import { describe, FlowPlan, planFlow } from "./plan.js";
import { newFlowRecord, runFlows } from "./run.js";

const USAGE = `npm run smoke -- [options]

--chain local|devnet     the default is local: a new chain in memory with random keys
--flows a,b              ${Object.keys(flows).join(", ")}. The default is all
--accounts 1..3          how many funded accounts pay, the default is 3
--limit 60               MINA, the most that one account spends, together with earlier runs
--fee 0.1                MINA for one transaction
--auction-minutes 60     the time for the bids
--yes-send-devnet        sends the transactions. Without it, a devnet run prints the plan and stops
--resume <journal>       continues an interrupted devnet run
--cleanup <journal>      returns the MINA of an interrupted devnet run to the payers`;

const MAX_LIMIT = 60;
const JOURNALS = new URL("../../data/mesa/", import.meta.url).pathname;

/** What the tests of the script replace. */
export interface Setup {
  startDevnet(): Promise<Chain>;
  /** The folder of the journals. */
  folder: string;
}

const defaultSetup: Setup = {
  startDevnet() {
    if (!proofsEnabled)
      throw new Error("PROOFS=false works only on the local chain");
    return startDevnet();
  },
  folder: JOURNALS,
};

export async function main(
  args: string[],
  setup: Setup = defaultSetup
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      chain: { type: "string", default: "local" },
      flows: { type: "string" },
      accounts: { type: "string", default: "3" },
      limit: { type: "string", default: String(MAX_LIMIT) },
      fee: { type: "string", default: "0.1" },
      "auction-minutes": { type: "string", default: "60" },
      "yes-send-devnet": { type: "boolean", default: false },
      resume: { type: "string" },
      cleanup: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) return console.log(USAGE);
  const oldJournal = values.resume ?? values.cleanup;
  if (values.resume && values.cleanup)
    throw new Error("Use --resume or --cleanup");
  if (!["local", "devnet"].includes(values.chain))
    throw new Error("--chain must be local or devnet");
  const isDevnet = values.chain === "devnet";
  if (oldJournal && !isDevnet)
    throw new Error(
      "Only a devnet run can be continued, a local chain is only in memory. Add --chain devnet"
    );
  const limit = BigInt(units(number("--limit", values.limit, 1, MAX_LIMIT)));
  const auctionMinutes = number(
    "--auction-minutes",
    values["auction-minutes"],
    1,
    1440
  );
  const send = !isDevnet || values["yes-send-devnet"];

  loadEnvFile();
  const accounts = isDevnet ? readAccounts() : [];
  const chain = isDevnet
    ? await setup.startDevnet()
    : await startLocalWithAccounts(accounts);

  let journal: Journal | undefined;
  let plans: FlowPlan[];
  let payers: string[]; // of the plans, in the same order
  if (oldJournal) {
    journal = Journal.load(oldJournal);
    if (journal.data.chain !== chain.id)
      throw new Error(`The journal is for ${journal.data.chain}`);
    const { openFlows, data } = journal;
    if (openFlows.length === 0)
      return console.log(
        "Nothing to do: all the flows of the journal are closed"
      );
    plans = openFlows.map((name) =>
      planFlow(flows[name], BigInt(data.settings.fee))
    );
    payers = openFlows.map((name) => data.flows[name].payer);
    const verb = values.cleanup ? "Cleaning up" : "Continuing";
    console.log(`${verb}: ${openFlows.join(", ")}`);
  } else {
    const fee = BigInt(units(number("--fee", values.fee, 0.001, 1)));
    plans = select(values.flows).map((flow) => planFlow(flow, fee));
    const count = number("--accounts", values.accounts, 1, 3);
    // the last accounts of the file are the spare ones
    const funded = accounts
      .slice(-count)
      .reverse()
      .map(({ address }) => address);
    payers = distribute(plans, funded);
  }

  const earlier = Journal.list(setup.folder, chain.id).filter(
    ({ file }) => file !== journal?.file
  );
  const spentBefore = new Map(
    payers.map((payer) => [
      payer,
      earlier.reduce((sum, old) => sum + old.spent(payer), 0n),
    ])
  );
  const problems = await printPlan({
    chain,
    plans,
    payers,
    limit,
    spentBefore,
    journal,
    auctionMinutes: journal?.data.settings.auctionMinutes ?? auctionMinutes,
  });
  if (isDevnet) {
    try {
      checkTables();
    } catch (error: any) {
      problems.push(error.message);
    }
    const open = earlier.filter(({ openFlows }) => openFlows.length > 0);
    if (!journal && open.length > 0)
      problems.push(
        `An earlier run is not closed. Use --resume or --cleanup with ${open.map(({ file }) => file).join(", ")}`
      );
    if (!process.env.PINATA_JWT)
      problems.push("PINATA_JWT is not set. Name the env file in ENV_FILE");
  }
  if (problems.length > 0)
    throw new Error(`Nothing was sent.\n- ${problems.join("\n- ")}`);
  if (!send)
    return console.log(
      "\nNothing was sent. Add --yes-send-devnet to send these transactions."
    );

  if (isDevnet) await checkIpfs();
  const contracts = plans.flatMap(({ flow }) =>
    Object.values(flow.contracts).map(({ contract }) => contract)
  );
  const keys = await prepareKeys(contracts, { trustTables: isDevnet });

  journal ??= Journal.create(setup.folder, {
    chain: chain.id,
    createdAt: new Date().toISOString(),
    settings: {
      fee: String(plans[0].fee),
      auctionMinutes,
    },
    payers: Object.fromEntries(
      payers.map((payer) => {
        const balance = String(balanceOf(payer));
        return [payer, { start: balance, balance }];
      })
    ),
    flows: Object.fromEntries(
      plans.map((plan, i) => [plan.flow.name, newFlowRecord(plan, payers[i])])
    ),
  });
  console.log(`\nJournal, it has private keys: ${journal.file}\n`);
  if (values.cleanup) {
    for (const name of journal.openFlows) {
      const flow = journal.data.flows[name];
      flow.error ??= "stopped by --cleanup";
      flow.status = "failed";
    }
    journal.save();
  }

  const command = `npm run smoke -- --chain devnet --yes-send-devnet`;
  try {
    await runFlows({
      chain,
      keys,
      journal,
      plans,
      payerKeys: new Map(accounts.map(({ address, key }) => [address, key])),
      limit,
      spentBefore,
    });
  } catch (error: any) {
    throw new Error(
      `The run was interrupted: ${error?.message ?? error}` +
        (isDevnet
          ? `\nContinue it:  ${command} --resume ${journal.file}\nOr return the MINA:  ${command} --cleanup ${journal.file}`
          : "")
    );
  }
  printSummary(journal);
  if (journal.openFlows.length > 0 && isDevnet)
    console.log(`\nTry again:  ${command} --cleanup ${journal.file}`);
  const failed = Object.values(journal.data.flows).some(
    ({ status }) => status !== "finished"
  );
  if (failed) process.exitCode = 1;
}

interface Funded {
  address: string;
  key: PrivateKey;
}

/** The secrets stay in the file. `process.loadEnvFile()` does not replace variables that are already set. */
function loadEnvFile(): void {
  const file = process.env.ENV_FILE;
  if (!file) return;
  try {
    process.loadEnvFile(file);
  } catch {
    throw new Error(`Cannot read the file from ENV_FILE: ${file}`);
  }
}

/** `{ "accounts": [{ "privateKey", "publicKey" }] }` */
function readAccounts(): Funded[] {
  const file = process.env.TEST_KEYS_FILE;
  if (!file) throw new Error("TEST_KEYS_FILE is required for devnet");
  let accounts: { privateKey: string; publicKey: string }[];
  try {
    ({ accounts } = JSON.parse(readFileSync(file, "utf8")));
    if (!Array.isArray(accounts) || accounts.length === 0) throw new Error();
  } catch {
    // the message of JSON.parse() can contain a part of a key
    throw new Error(`TEST_KEYS_FILE has no accounts: ${file}`);
  }
  return accounts.map(({ privateKey, publicKey }, i) => {
    let key: PrivateKey;
    try {
      key = PrivateKey.fromBase58(privateKey);
    } catch {
      throw new Error(`The private key of account ${i + 1} is wrong`);
    }
    if (key.toPublicKey().toBase58() !== publicKey)
      throw new Error(`The keys of account ${i + 1} do not belong together`);
    return { address: publicKey, key };
  });
}

/** Three new accounts with 100 MINA. */
async function startLocalWithAccounts(accounts: Funded[]): Promise<Chain> {
  const { chain, ledger } = await startLocal();
  for (let i = 0; i < 3; i++) {
    const key = PrivateKey.random();
    const address = key.toPublicKey();
    ledger.addAccount(address, String(100n * MINA));
    accounts.push({ address: address.toBase58(), key });
  }
  return chain;
}

function number(name: string, text: string, min: number, max: number): number {
  const value = Number(text);
  if (!(value >= min && value <= max))
    throw new Error(`${name} must be from ${min} to ${max}`);
  return value;
}

function select(names?: string) {
  if (names === undefined) return Object.values(flows);
  return [...new Set(names.split(","))].map((name) => {
    if (!flows[name])
      throw new Error(
        `Unknown flow "${name}". There are: ${Object.keys(flows).join(", ")}`
      );
    return flows[name];
  });
}

/** Gives every flow to the account that is free first. The longest flows come first. */
function distribute(plans: FlowPlan[], accounts: string[]): string[] {
  plans.sort((a, b) => b.levels - a.levels);
  const busy = accounts.map(() => 0);
  return plans.map(({ levels }) => {
    const index = busy.indexOf(Math.min(...busy));
    busy[index] += levels;
    return accounts[index];
  });
}

const balanceOf = (address: string): bigint => {
  const publicKey = PublicKey.fromBase58(address);
  return Mina.hasAccount(publicKey)
    ? Mina.getBalance(publicKey).toBigInt()
    : 0n;
};

/** Returns the reasons why the run cannot start. */
async function printPlan(params: {
  chain: Chain;
  plans: FlowPlan[];
  payers: string[];
  limit: bigint;
  spentBefore: Map<string, bigint>;
  journal?: Journal;
  auctionMinutes: number;
}): Promise<string[]> {
  const { chain, plans, payers, limit, spentBefore, journal } = params;
  const problems: string[] = [];
  const accounts = [...new Set(payers)];
  await chain.refresh(
    accounts.map((address) => ({ address: PublicKey.fromBase58(address) }))
  );
  const slotMinutes = chain.slotTime / 60_000;
  console.log(
    `Smoke test on ${chain.id}. A slot takes ${slotMinutes} min. Every new account costs ${formatMina(ACCOUNT_FEE)} MINA.\n`
  );
  for (const plan of plans) console.log(describe(plan) + "\n");

  let longest = 0;
  for (const address of accounts) {
    const own = plans.filter((_, i) => payers[i] === address);
    let cost = 0n;
    let need = 0n;
    for (const plan of own) {
      if (cost + plan.need > need) need = cost + plan.need;
      cost += plan.cost;
    }
    longest = Math.max(
      longest,
      own.reduce((sum, { levels }) => sum + levels, 0)
    );
    const balance = balanceOf(address);
    const before =
      (spentBefore.get(address) ?? 0n) + (journal?.spent(address) ?? 0n);
    console.log(
      `${address} pays for ${own.map(({ flow }) => flow.name).join(", ")}: ` +
        `has ${formatMina(balance)} MINA, needs ${formatMina(need)}, spends ${formatMina(cost)}` +
        (before > 0n ? `, has spent ${formatMina(before)} before` : "")
    );
    if (journal) continue; // the runner checks the rest before every transaction
    if (balance < need)
      problems.push(
        `${address} has ${formatMina(balance)} MINA and needs ${formatMina(need)}`
      );
    if (before + need > limit)
      problems.push(
        `${address} would use ${formatMina(before + need)} MINA, the limit is ${formatMina(limit)}`
      );
  }
  if (chain.id === "mina:devnet") {
    const auction = plans.some(({ flow }) => flow.name === "auction");
    const [from, to] = [1, 3].map((slots) =>
      Math.round(longest * slots * slotMinutes)
    );
    console.log(
      `\nTime: about ${from} to ${to} minutes for ${longest} transactions one after another` +
        (auction
          ? `, and the auction is open for ${params.auctionMinutes} minutes`
          : "") +
        `. The compilation of the contracts and the proofs come on top.`
    );
  }
  return problems;
}

/** Uploads a small file and reads it again, before any MINA is spent. */
async function checkIpfs(): Promise<void> {
  const data = { smokeTest: new Date().toISOString() };
  const cid = await pinJSON({ data, name: "smoke-test.json" });
  if (!cid)
    throw new Error("The upload to Pinata has failed. Nothing was sent.");
  const response = await fetch(createIpfsURL({ hash: cid }), {
    signal: AbortSignal.timeout(60_000),
  });
  const read = response.ok ? await response.json() : undefined;
  if (read?.smokeTest !== data.smokeTest)
    throw new Error(
      `Cannot read the uploaded file ${cid}, HTTP status ${response.status}. Nothing was sent.`
    );
  console.log(`IPFS works: ${cid}`);
}

function printSummary({ data, file }: Journal): void {
  console.log(`\nResult${proofsEnabled ? "" : ", without proofs"}:`);
  for (const [name, flow] of Object.entries(data.flows)) {
    const count = Object.keys(flow.steps).length;
    const reason = flow.error ? `: ${flow.error}` : "";
    console.log(
      `  ${name}: ${flow.status}, ${count} transactions, ${flow.checkedContracts.length} contracts checked${reason}`
    );
  }
  for (const [address, { start, balance }] of Object.entries(data.payers))
    console.log(
      `  ${address} has paid ${formatMina(BigInt(start) - BigInt(balance))} MINA`
    );
  console.log(`  ${file}`);
}
