// The devnet run with a fake node on this computer. Run it with PROOFS=false.
// Every command is a new process, as in the real use. Nothing goes to devnet.
import { after, before, describe, it } from "node:test";
import assert from "node:assert";
import { ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PrivateKey } from "o1js";
import { Journal } from "../journal.js";

const LOADER = ["--loader=ts-node/esm", "--enable-source-maps"];
const file = (name: string) => new URL(name, import.meta.url).pathname;

/** A node with new accounts, and a new folder for the journals. */
async function startNode(balance = 100) {
  const folder = mkdtempSync(join(tmpdir(), "smoke-devnet-"));
  const keysFile = join(folder, "accounts.json");
  const accounts = Array.from({ length: 5 }, () => {
    const privateKey = PrivateKey.random();
    return {
      privateKey: privateKey.toBase58(),
      publicKey: privateKey.toPublicKey().toBase58(),
    };
  });
  writeFileSync(keysFile, JSON.stringify({ accounts }), { mode: 0o600 });
  const env = {
    ...process.env,
    // it is set for the tests, and a child process would report to them
    NODE_TEST_CONTEXT: undefined,
    TEST_KEYS_FILE: keysFile,
    BALANCE: String(balance),
    JOURNALS: folder,
    ENV_FILE: undefined,
  };
  const node = spawn(process.execPath, [...LOADER, file("fake-node.ts")], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [url] = (await once(
    createInterface({ input: node.stdout! }),
    "line"
  )) as [string];

  /** Runs the command. `onLine` can stop it. */
  async function run(
    args: string[],
    {
      variables = {},
      onLine,
    }: {
      variables?: Record<string, string>;
      onLine?: (line: string, child: ChildProcess) => void;
    } = {}
  ) {
    const child = spawn(
      process.execPath,
      [...LOADER, file("devnet-cli.ts"), "--chain", "devnet", ...args],
      {
        env: { ...env, FAKE_NODE: url, ...variables },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let output = "";
    for (const stream of [child.stdout!, child.stderr!])
      createInterface({ input: stream }).on("line", (line) => {
        output += line + "\n";
        onLine?.(line, child);
      });
    const [code] = await once(child, "close");
    assert(!/EK[1-9A-HJ-NP-Za-km-z]{40}/.test(output), "a private key");
    return { code: code as number | null, output };
  }

  const journals = () =>
    readdirSync(folder)
      .filter((name) => name.startsWith("smoke-devnet-"))
      .sort()
      .map((name) => Journal.load(join(folder, name)));
  const commands = async () =>
    (await (await fetch(`${url}/commands`)).json()) as {
      hash: string;
      failures: string[] | null;
    }[];
  return {
    accounts,
    run,
    journals,
    commands,
    /** The node loses the next transactions. */
    drop: (count: number) => fetch(`${url}/drop/${count}`),
    /** The next block comes much later. */
    skipSlots: (count: number) => fetch(`${url}/slots/${count}`),
    stop: () => node.kill(),
  };
}
type Node = Awaited<ReturnType<typeof startNode>>;

const SEND = "--yes-send-devnet";

describe("Smoke test on devnet", () => {
  let node: Node;
  before(async () => {
    node = await startNode();
  });
  after(() => node.stop());

  const nothingSent = async (node: Node) => {
    assert.deepStrictEqual(await node.commands(), []);
    assert.deepStrictEqual(node.journals(), []);
  };

  it("should only print the plan without the option", async () => {
    const { code, output } = await node.run([]);
    assert.strictEqual(code, 0, output);
    assert(output.includes("Nothing was sent. Add --yes-send-devnet"), output);
    // the last accounts of the file pay
    const paying = node.accounts.map(({ publicKey }) =>
      output.includes(`${publicKey} pays for`)
    );
    assert.deepStrictEqual(paying, [false, false, true, true, true]);
    await nothingSent(node);
  });

  it("should not start with old key tables", async () => {
    const { code, output } = await node.run([SEND], {
      variables: { OLD_TABLES: "1" },
    });
    assert.strictEqual(code, 1);
    assert(output.includes("is for o1js 1.0.0"), output);
    await nothingSent(node);
  });

  it("should not start with too little MINA", async () => {
    const poor = await startNode(9);
    try {
      const { code, output } = await poor.run([SEND, "--flows", "nft"]);
      assert.strictEqual(code, 1);
      assert(output.includes("has 9.00 MINA and needs 12.10"), output);
      await nothingSent(poor);
    } finally {
      poor.stop();
    }
  });

  it("should run two flows at the same time, also if the node loses a transaction", async () => {
    let isDropped = false;
    const { code, output } = await node.run(
      [SEND, "--flows", "token,auction", "--auction-minutes", "2"],
      {
        onLine: (line) => {
          if (isDropped || !line.includes("[token] mint: sent")) return;
          isDropped = true;
          void node.drop(1);
        },
      }
    );
    assert.strictEqual(code, 0, output);
    assert(output.includes("the chain has lost"), output);
    const [journal] = node.journals();
    assert.deepStrictEqual(journal.openFlows, []);
    const sent = Object.values(journal.data.flows).flatMap(({ steps }) =>
      Object.values(steps)
    );
    assert(sent.every(({ status, block }) => status === "done" && block));
    const commands = await node.commands();
    assert.deepStrictEqual(
      commands.map(({ hash }) => hash).sort(),
      sent.map(({ hash }) => hash).sort()
    );
    assert(commands.every(({ failures }) => failures === null));
  });

  it("should return the MINA after a transaction has failed", async () => {
    let isLate = false;
    const { code, output } = await node.run(
      [SEND, "--flows", "auction", "--auction-minutes", "2"],
      {
        onLine: (line) => {
          // the bid gets into a block after the end of the auction
          if (isLate || !line.includes("deferred refund: sent")) return;
          isLate = true;
          void node.skipSlots(1000);
        },
      }
    );
    assert.strictEqual(code, 1, output);
    const { auction } = node.journals().at(-1)!.data.flows;
    const failed = auction.steps["outbid with a deferred refund"];
    assert.strictEqual(failed.status, "failed", output);
    assert(
      failed.reason?.includes("Protocol_state_precondition_unsatisfied"),
      failed.reason
    );
    assert.strictEqual(auction.status, "cleaned", output);
    assert.strictEqual(
      auction.steps["cleanup: withdraw the deposit"].status,
      "done"
    );
    const command = (await node.commands()).find(
      ({ hash }) => hash === failed.hash
    );
    assert(command?.failures);
  });

  /** Kills the process after so many transactions. */
  const killAfter = (count: number) => {
    let sent = 0;
    return (line: string, child: ChildProcess) => {
      if (line.includes(": sent ") && ++sent === count) child.kill("SIGKILL");
    };
  };

  it("should continue after the process was killed", async () => {
    const start = await node.run([SEND, "--flows", "nft"], {
      onLine: killAfter(3),
    });
    assert.strictEqual(start.code, null, start.output);
    const journal = () => node.journals().at(-1)!;
    assert.deepStrictEqual(journal().openFlows, ["nft"]);

    // a new run could spend more than the limit
    const other = await node.run([SEND, "--flows", "curve"]);
    assert.strictEqual(other.code, 1);
    assert(other.output.includes("An earlier run is not closed"), other.output);

    const resume = [SEND, "--resume", journal().file];
    const second = await node.run(resume, { onLine: killAfter(4) });
    assert.strictEqual(second.code, null, second.output);
    const third = await node.run(resume);
    assert.strictEqual(third.code, 0, third.output);
    assert.deepStrictEqual(journal().openFlows, []);
    assert.strictEqual(journal().data.flows.nft.status, "finished");
  });

  it("should return the MINA after the process was killed", async () => {
    // both the offer and the bid exist then
    const start = await node.run([SEND, "--flows", "token"], {
      onLine: killAfter(6),
    });
    assert.strictEqual(start.code, null, start.output);
    const { file } = node.journals().at(-1)!;
    const { output } = await node.run([SEND, "--cleanup", file]);
    const { token } = node.journals().at(-1)!.data.flows;
    assert.strictEqual(token.status, "cleaned", output);
    assert.strictEqual(
      token.steps["cleanup: withdraw the bid"].status,
      "done",
      output
    );
  });
});
