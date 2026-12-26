// The journal of a run: every step, and the keys of all the accounts that the run creates.
// It is written before a transaction is sent, so that an interrupted run can be continued or cleaned up.
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The amounts are in nanomina, as strings. */
export interface StepRecord {
  /** The address of the sender. */
  sender: string;
  nonce: number;
  hash: string;
  /** "sent": it may be in a block or not. "done": it is in a block and its result is checked. */
  status: "sent" | "failed" | "done";
  sentAt: string;
  block?: number;
  reason?: string;
}

export interface FlowRecord {
  /** The address of the funded account that pays. Its key is not in the journal. */
  payer: string;
  /**
   * "failed": the flow has stopped, and MINA can still be in its accounts.
   * "cleaned": the flow has stopped, and the MINA is back.
   */
  status: "running" | "finished" | "failed" | "cleaned";
  error?: string;
  /** The balance of the payer before the first transaction. */
  startBalance?: string;
  /** The accounts that the flow creates. */
  accounts: Record<string, { publicKey: string; privateKey: string }>;
  steps: Record<string, StepRecord>;
  checkedContracts: string[];
}

export interface JournalData {
  chain: string;
  createdAt: string;
  settings: { fee: string; auctionMinutes: number };
  /** What the run has taken from each payer so far: its balance at the start and the last known one. */
  payers: Record<string, { start: string; balance: string }>;
  flows: Record<string, FlowRecord>;
}

export class Journal {
  private constructor(
    readonly file: string,
    readonly data: JournalData
  ) {}

  static create(folder: string, data: JournalData): Journal {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const time = data.createdAt.replace(/[:.]/g, "-");
    const name = `smoke-${data.chain.replace("mina:", "")}-${time}.json`;
    const journal = new Journal(resolve(folder, name), data);
    journal.save();
    return journal;
  }

  static load(file: string): Journal {
    let data: JournalData;
    try {
      data = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // the message of JSON.parse() can contain a part of the file, and the file has keys
      throw new Error(`Cannot read the journal ${file}`);
    }
    if (!data.flows || !data.payers)
      throw new Error(`${file} is not a journal of the smoke test`);
    return new Journal(resolve(file), data);
  }

  /** All the journals of the chain in the folder. */
  static list(folder: string, chain: string): Journal[] {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return [];
    }
    const prefix = `smoke-${chain.replace("mina:", "")}-`;
    return names
      .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
      .map((name) => Journal.load(join(folder, name)));
  }

  /** Replaces the file at once, so that an interruption leaves the old or the new one. */
  save(): void {
    const temporary = `${this.file}.tmp`;
    const file = openSync(temporary, "w", 0o600);
    writeSync(file, JSON.stringify(this.data, null, 2) + "\n");
    fsyncSync(file);
    closeSync(file);
    renameSync(temporary, this.file);
  }

  get folder(): string {
    return dirname(this.file);
  }

  /** The flows that can still have MINA in their accounts. */
  get openFlows(): string[] {
    return Object.entries(this.data.flows)
      .filter(([, { status }]) => status === "running" || status === "failed")
      .map(([name]) => name);
  }

  /** What the run has taken from the account and not returned. */
  spent(payer: string): bigint {
    const record = this.data.payers[payer];
    return record ? BigInt(record.start) - BigInt(record.balance) : 0n;
  }

  /** The first nonce that this run has not used for the account. */
  nextNonce(address: string): number {
    const used = Object.values(this.data.flows)
      .flatMap(({ steps }) => Object.values(steps))
      .filter(({ sender, status }) => sender === address && status !== "sent")
      .map(({ nonce }) => nonce + 1);
    return Math.max(0, ...used);
  }
}
