// What the smoke test does when something goes wrong. Run it with PROOFS=false.
import { describe, it, mock } from "node:test";
import assert from "node:assert";
import { statSync } from "node:fs";
import { Field, Permissions } from "o1js";
import { Chain, Interrupted } from "../chain.js";
import { MINA } from "../flow.js";
import { main } from "../main.js";
import { assertCleaned, prepare, Prepared } from "./helpers.js";

const WRONG_KEY = { hash: "1", data: "wrong" };

type Account = ReturnType<Prepared["ledger"]["getAccount"]>;

/** From now on the account looks changed. */
function disguise(
  { ledger, address }: Prepared,
  name: string,
  change: (account: Account) => void
) {
  const { getAccount } = ledger;
  ledger.getAccount = (publicKey, tokenId) => {
    const account = getAccount(publicKey, tokenId);
    if (account.zkapp && publicKey.equals(address(name)).toBoolean())
      change(account);
    return account;
  };
}

/** Stops the run after this number of transactions, before or after the chain gets the last one. */
function interrupted(
  chain: Chain,
  count: number,
  when: "before" | "after"
): Chain {
  let sent = 0;
  return {
    ...chain,
    async submit(tx) {
      sent++;
      const isLast = sent >= count;
      // nobody catches it, as after the end of the process
      if (isLast && when === "before") return undefined;
      return chain.submit(tx);
    },
    async outcome(transaction) {
      if (sent >= count) throw new Interrupted("no electricity");
      return chain.outcome(transaction);
    },
  };
}

describe("Smoke test", () => {
  describe("interruption", () => {
    // the auction reads the refunds from the chain, and the other flows have parallel steps
    for (const name of ["nft", "token", "auction"])
      for (const when of ["before", "after"] as const)
        it(`should continue the flow ${name}, interrupted ${when} the chain gets each transaction`, async () => {
          const flow = await prepare(name);
          let runs = 0;
          while (flow.record().status === "running") {
            const chain = interrupted(flow.chain, 2, when);
            await flow.run({ chain }).catch((error) => {
              assert(error instanceof Interrupted, error);
            });
            assert(runs++ < 40, "it does not finish");
          }
          const { status, error } = flow.record();
          assert.strictEqual(status, "finished", error);
          assert.strictEqual(flow.paid(), flow.plan.cost);
        });

    it("should continue the cleanup", async () => {
      const flow = await prepare("token");
      // the flow stops while the bid has MINA
      const chain = interrupted(flow.chain, 6, "after");
      await assert.rejects(flow.run({ chain }), Interrupted);
      const wrong = { ...flow.keys, FungibleTokenOfferContract: WRONG_KEY };
      let runs = 0;
      do {
        const chain = interrupted(flow.chain, 2, "after");
        await flow.run({ chain, keys: wrong }).catch((error) => {
          assert(error instanceof Interrupted, error);
        });
        assert(runs++ < 40, "it does not finish");
      } while (flow.record().status !== "cleaned");
      assertCleaned(flow);
    });
  });

  describe("a wrong contract", () => {
    const stops = async (flow: Prepared, reason: string) => {
      await flow.run();
      assert(
        flow.record().error?.includes(reason),
        `expected "${reason}", got "${flow.record().error}"`
      );
      assertCleaned(flow);
    };

    it("should be found by the hash of its key", async () => {
      const flow = await prepare("token");
      await flow.run({
        keys: { ...flow.keys, FungibleTokenAdmin: WRONG_KEY },
      });
      const { error, steps } = flow.record();
      assert(error?.includes("verification key: the hash is"), error);
      // it stops at once, before anything else is deployed
      assert.deepStrictEqual(Object.keys(steps), [
        "fund the new accounts",
        "launch",
        "cleanup: return from user",
      ]);
      assertCleaned(flow);
    });

    it("should be found by an unused state field", async () => {
      const flow = await prepare("nft");
      disguise(flow, "offer 1", ({ zkapp }) => {
        zkapp!.appState[31] = Field(1);
      });
      await stops(flow, "NonFungibleTokenOfferContract");
    });

    it("should be found by its permissions", async () => {
      const flow = await prepare("curve");
      disguise(flow, "admin", ({ permissions }) => {
        permissions.send = Permissions.signature();
      });
      await stops(flow, "FungibleTokenBondingCurveAdmin");
    });

    it("should be found by provedState", async () => {
      const flow = await prepare("token");
      disguise(flow, "bid", ({ zkapp }) => {
        zkapp!.provedState = zkapp!.provedState.not();
      });
      await stops(flow, "provedState");
    });
  });

  describe("MINA", () => {
    it("should not start with too little", async () => {
      const log = mock.method(console, "log", () => {});
      try {
        await assert.rejects(
          main(["--flows", "nft", "--limit", "12"]),
          /would use 12\.10 MINA, the limit is 12\.00/
        );
      } finally {
        log.mock.restore();
      }
    });

    it("should stop at the limit of the account", async () => {
      // the plan is not asked here: the limit must hold without it
      const flow = await prepare("nft", { limit: 9n * MINA });
      await flow.run();
      assert(flow.record().error?.includes("of the limit of 9.00"));
      assertCleaned(flow);
      assert(flow.paid() <= 9n * MINA);
    });

    it("should stop when the balance is not enough", async () => {
      const flow = await prepare("auction", { balance: 12n * MINA });
      await flow.run();
      assert(
        flow.record().error?.includes("and payer has"),
        flow.record().error
      );
      assertCleaned(flow);
    });

    it("should come back from an auction that nobody can settle", async () => {
      const flow = await prepare("auction");
      const { ledger, chain } = flow;
      // The slots pass by between the last bid and its block
      await flow.run({
        chain: {
          ...chain,
          async submit(tx) {
            if (Object.keys(flow.record().steps).length === 8)
              ledger.setGlobalSlot(1000);
            return chain.submit(tx);
          },
        },
      });
      const { error, steps } = flow.record();
      assert(error?.includes("Protocol_state_precondition_unsatisfied"), error);
      assert.strictEqual(steps["cleanup: withdraw the deposit"].status, "done");
      assertCleaned(flow);
    });
  });

  it("should not print any key", async () => {
    const lines: string[] = [];
    const log = mock.method(console, "log", (...values: unknown[]) => {
      lines.push(values.map(String).join(" "));
    });
    let flow: Prepared;
    try {
      flow = await prepare("curve");
      await flow.run();
    } finally {
      log.mock.restore();
    }
    const output = lines.join("\n");
    assert(output.includes("finished"));
    assert(!/EK[1-9A-HJ-NP-Za-km-z]{40}/.test(output), "a private key");
    assert.strictEqual(statSync(flow.file).mode & 0o777, 0o600);
  });
});
