// The checks of `tx.prove()` cover only contracts. This runs the circuits of the voting program.
import { before, describe, it } from "node:test";
import assert from "node:assert";
import { Bool, Field, Mina, PrivateKey, Proof, Provable } from "o1js";
import {
  ValidatorsDecisionState,
  ValidatorsList,
  ValidatorsVoting,
} from "../src/index.js";
import {
  compile,
  rejects,
  startLocalChain,
} from "../../../test/local-chain.js";
import {
  addVote,
  createDecision,
  createValidatorsList,
  signVote,
  type Vote,
} from "./voting.js";

type Method = keyof typeof ValidatorsVoting.rawMethods;

const { accounts } = await startLocalChain();
const [validator, other, stranger] = accounts;

/** Runs the circuit with the values as variables, and throws if a constraint is not satisfied. */
async function runCircuit(
  name: Method,
  state: ValidatorsDecisionState,
  ...args: unknown[]
): Promise<ValidatorsDecisionState> {
  let output: ValidatorsDecisionState | undefined;
  await Provable.runAndCheck(async () => {
    const types = ValidatorsVoting.privateInputTypes[name];
    const input = Provable.witness(ValidatorsDecisionState, () => state);
    const values = args.map((arg, i) =>
      Provable.witness(types[i] as any, () => arg)
    );
    const method: any = ValidatorsVoting.rawMethods[name];
    const { publicOutput } = await method(input, ...values);
    // o1js accepts a program that does not verify its proofs
    for (const value of values)
      if (value instanceof Proof)
        value.shouldVerify.assertTrue("proof.verify() is not called");
    Provable.asProver(() => {
      output = new ValidatorsDecisionState(
        Provable.toConstant(ValidatorsDecisionState, publicOutput)
      );
    });
  });
  return output!;
}

describe("Circuits of the voting program", () => {
  const { list, state: validators } = createValidatorsList([validator, other]);
  const decision = createDecision({
    type: "updateDatabase",
    contractAddress: PrivateKey.random().toPublicKey(),
    validators,
  });
  const start = ValidatorsDecisionState.startVoting(decision);
  const vote = (
    signer: Mina.TestPublicKey,
    signed: Vote,
    flags = [signed === "yes", signed === "no", signed === "abstain"]
  ) => {
    const { nullifier, signature } = signVote(decision, signer, signed);
    return runCircuit(
      "vote",
      start,
      decision,
      nullifier,
      list.clone(),
      new ValidatorsList(),
      ...flags.map(Bool),
      signature
    );
  };

  before(() => compile(ValidatorsVoting));

  it("should fit into one proof", async () => {
    const methods = await ValidatorsVoting.analyzeMethods();
    for (const [name, { rows }] of Object.entries(methods))
      assert(rows > 0 && rows < 2 ** 16, `${name}: ${rows} rows`);
  });

  it("should start the vote", async () => {
    ValidatorsDecisionState.assertEquals(
      await runCircuit("startVoting", start, decision),
      start
    );
    const wrong = new ValidatorsDecisionState({
      ...start,
      alreadyVoted: Field(1),
    });
    await rejects(
      runCircuit("startVoting", wrong, decision),
      "The states of the vote are different"
    );
  });

  it("should count every kind of vote", async () => {
    for (const kind of ["yes", "no", "abstain"] as const) {
      const state = await vote(validator, kind);
      assert.deepStrictEqual(
        [state.yesVotes, state.noVotes, state.abstainVotes].map(Number),
        ["yes", "no", "abstain"].map((name) => Number(name === kind))
      );
    }
  });

  it("should reject wrong votes", async () => {
    await rejects(vote(stranger, "yes"), "Key does not exist in the tree");
    await rejects(
      vote(validator, "yes", [false, true, false]),
      "Wrong validator signature"
    );
    for (const flags of [
      [true, true, false],
      [false, false, false],
    ])
      await rejects(vote(validator, "yes", flags), "Constraint unsatisfied");
  });

  it("should merge two proofs", async () => {
    const { proof: first } = await ValidatorsVoting.startVoting(
      start,
      decision
    );
    const second = await addVote({
      state: start,
      list,
      voted: new ValidatorsList(),
      signedVote: signVote(decision, validator, "yes"),
    });
    ValidatorsDecisionState.assertEquals(
      await runCircuit("merge", start, first, second),
      second.publicOutput
    );
    await rejects(
      runCircuit("merge", start, second, first),
      "The states of the vote are different"
    );
  });
});
