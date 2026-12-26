import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Field,
  Mina,
  PrivateKey,
  PublicKey,
  UInt32,
  UInt64,
  VerificationKey,
} from "o1js";
import { Storage } from "@silvana-one/storage";
import {
  ChainId,
  UpgradeDatabaseState,
  ValidatorsDecision,
  ValidatorsDecisionState,
  ValidatorsList,
  ValidatorsState,
  ValidatorsVoting,
  ValidatorsVotingProof,
  VerificationKeyUpgradeAuthority,
  VerificationKeyUpgradeAuthorityErrors as errors,
  VerificationKeyUpgradeData,
} from "../src/index.js";
import {
  assertInitialized,
  assertPermissions,
  compile,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import {
  addVote,
  createDatabase,
  createDecision,
  createValidatorsList,
  runVoting,
  signVote,
  VotingProof,
} from "./voting.js";

const { chain, accounts } = await startLocalChain();
const [admin, attacker, ...validators] = accounts;
const [validator1, validator2, validator3, newValidator] = validators;
const { list, state: validatorsState } = createValidatorsList([
  validator1,
  validator2,
  validator3,
]);
// where the list would be, the contract only emits it in the event
const storage = Storage.fromString("bafkrei" + "a".repeat(52));

const upgradeData = new VerificationKeyUpgradeData({
  address: admin,
  tokenId: Field(1),
  previousVerificationKeyHash: Field(1),
  newVerificationKeyHash: Field(2),
});

describe("Upgrade authority", () => {
  let votingKey: VerificationKey;
  let key: PrivateKey;
  let address: PublicKey;
  let authority: VerificationKeyUpgradeAuthority;

  const deploy = async () => {
    key = PrivateKey.random();
    address = key.toPublicKey();
    authority = new VerificationKeyUpgradeAuthority(address);
    // deploy() and initialize() are called on two instances, as every builder does
    const deployment = new VerificationKeyUpgradeAuthority(address);
    await send(admin, [key], async () => {
      payForNewAccounts(admin);
      await deployment.deploy();
      await authority.initialize(validatorsState, storage, votingKey.hash);
    });
  };

  const updateDatabase = (
    proof: VotingProof,
    sender = admin,
    verificationKey = votingKey
  ) =>
    send(sender, [], () =>
      authority.updateDatabase(
        ValidatorsVotingProof.fromProof(proof),
        verificationKey
      )
    );

  const updateList = (
    newValidators: ValidatorsState,
    proof: VotingProof,
    sender = admin
  ) =>
    send(sender, [], () =>
      authority.updateValidatorsList(
        newValidators,
        storage,
        ValidatorsVotingProof.fromProof(proof),
        votingKey
      )
    );

  const databaseVersion = () =>
    UpgradeDatabaseState.unpack(
      authority.upgradeDatabasePacked.get()
    ).version.toBigint();

  before(async () => {
    votingKey = await compile(ValidatorsVoting);
    await compile(VerificationKeyUpgradeAuthority);
  });

  describe("deploy and initialize", () => {
    before(deploy);

    it("should set the whole state", () => {
      assertInitialized(address, 8);
      assertPermissions(address, {
        access: "proof",
        setVerificationKey: "impossible",
        setPermissions: "impossible",
      });
      assert.deepStrictEqual(
        UpgradeDatabaseState.unpack(authority.upgradeDatabasePacked.get()),
        UpgradeDatabaseState.empty()
      );
      assert.deepStrictEqual(
        authority.validators.get(),
        validatorsState.hash()
      );
    });

    it("should reject the second initialize()", async () => {
      const { state } = createValidatorsList([attacker]);
      await rejects(
        send(attacker, [], () =>
          authority.initialize(state, storage, votingKey.hash)
        ),
        "Account_proved_state_precondition_unsatisfied"
      );
    });

    it("should reject a payment, because it is not authorized by a proof", async () => {
      await rejects(
        send(attacker, [], async () => {
          AccountUpdate.createSigned(attacker).send({
            to: address,
            amount: UInt64.from(1),
          });
        }),
        "Update_not_permitted_access"
      );
    });
  });

  describe("vote for the upgrade database", () => {
    let upgradeDatabase: UpgradeDatabaseState;
    let decision: ValidatorsDecision;

    before(async () => {
      await deploy();
      upgradeDatabase = await createDatabase(
        [[upgradeData.hash(), upgradeData.newVerificationKeyHash]],
        { version: 1 }
      );
      decision = createDecision({
        type: "updateDatabase",
        contractAddress: address,
        validators: validatorsState,
        upgradeDatabase,
      });
    });

    it("should reject a proof that starts from a forged number of votes", async () => {
      const forged = new ValidatorsDecisionState({
        ...ValidatorsDecisionState.startVoting(decision),
        yesVotes: UInt32.from(1000),
      });
      const proof = await addVote({
        state: forged,
        list,
        voted: new ValidatorsList(),
        signedVote: signVote(decision, validator1, "yes"),
      });
      assert.strictEqual(proof.publicOutput.yesVotes.toBigint(), 1001n);
      await rejects(updateDatabase(proof), errors.WrongVotingStart);
    });

    it("should reject a proof that starts from a forged list of the votes", async () => {
      const voted = new ValidatorsList();
      voted.insert(Field(1), Field(1));
      const proof = await addVote({
        state: new ValidatorsDecisionState({
          ...ValidatorsDecisionState.startVoting(decision),
          alreadyVoted: voted.root,
        }),
        list,
        voted,
        signedVote: signVote(decision, validator1, "yes"),
      });
      await rejects(updateDatabase(proof), errors.WrongVotingStart);
    });

    it("should reject a proof of another program", async () => {
      const proof = await runVoting({
        decision,
        list,
        votes: [validator1, validator2].map((validator) =>
          signVote(decision, validator, "yes")
        ),
      });
      const otherKey = new VerificationKey({
        data: votingKey.data,
        hash: votingKey.hash.add(1),
      });
      await rejects(
        updateDatabase(proof, attacker, otherKey),
        errors.WrongVotingVerificationKey
      );
    });

    it("should reject a proof that starts after the first votes", async () => {
      // the last two of three votes, the way an old test did it
      const start = ValidatorsDecisionState.startVoting(decision);
      const voted = new ValidatorsList();
      const votes = [validator1, validator2, validator3].map((validator) =>
        signVote(decision, validator, "yes")
      );
      const proofs: VotingProof[] = [];
      for (const signedVote of votes) {
        const state = proofs.at(-1)?.publicOutput ?? start;
        proofs.push(await addVote({ state, list, voted, signedVote }));
        voted.insert(signedVote.nullifier.key(), Field(1));
      }
      const { proof } = await ValidatorsVoting.merge(
        proofs[1].publicInput,
        proofs[1],
        proofs[2]
      );
      assert.strictEqual(proof.publicOutput.yesVotes.toBigint(), 3n);
      await rejects(updateDatabase(proof), errors.WrongVotingStart);
    });

    it("should not count a vote against the decision as another vote", async () => {
      for (const countAs of ["yes", "abstain"] as const)
        await rejects(
          addVote({
            state: ValidatorsDecisionState.startVoting(decision),
            list,
            voted: new ValidatorsList(),
            signedVote: signVote(decision, validator1, "no"),
            countAs,
          }),
          "Wrong validator signature"
        );
    });

    it("should not count two votes of the same validator", async () => {
      const signedVote = signVote(decision, validator1, "yes");
      await rejects(
        runVoting({ decision, list, votes: [signedVote, signedVote] }),
        "Key already exists"
      );
    });

    it("should not count a vote of somebody who is not in the list", async () => {
      await rejects(
        runVoting({
          decision,
          list,
          votes: [signVote(decision, attacker, "yes")],
        }),
        "Key does not exist in the tree"
      );
    });

    it("should merge only the votes that follow each other", async () => {
      const different = "The states of the vote are different";
      const first = await runVoting({
        decision,
        list,
        votes: [signVote(decision, validator1, "yes")],
      });
      /** The vote of validator2 after the first vote, but with some changes in the state between them. */
      const secondVote = async (
        changes: Partial<ValidatorsDecisionState> = {}
      ) => {
        const voted = new ValidatorsList();
        voted.insert(
          signVote(decision, validator1, "yes").nullifier.key(),
          Field(1)
        );
        const state = new ValidatorsDecisionState({
          ...first.publicOutput,
          ...changes,
        });
        return await addVote({
          state,
          list,
          voted,
          signedVote: signVote(state.decision, validator2, "yes"),
        });
      };
      const start = first.publicInput;
      const second = await secondVote();
      await ValidatorsVoting.merge(start, first, second);

      const changes: Partial<ValidatorsDecision>[] = [
        // an upgrade that becomes valid at another time
        {
          upgradeDatabase: new UpgradeDatabaseState({
            ...upgradeDatabase,
            validFrom: UInt32.from(1),
          }),
        },
        // another list of the validators
        { updateValidatorsList: createValidatorsList([attacker]).state },
      ];
      for (const change of changes) {
        const other = new ValidatorsDecision({ ...decision, ...change });
        // the decision changes after the first vote
        await rejects(
          ValidatorsVoting.merge(
            start,
            first,
            await secondVote({ decision: other })
          ),
          different
        );
        // the merged proof claims to start with another decision
        await rejects(
          ValidatorsVoting.merge(
            ValidatorsDecisionState.startVoting(other),
            first,
            second
          ),
          different
        );
      }

      // the same validator votes again, because the list of the votes is empty again
      const voted = new ValidatorsList();
      const again = await addVote({
        state: new ValidatorsDecisionState({
          ...first.publicOutput,
          alreadyVoted: voted.root,
        }),
        list,
        voted,
        signedVote: signVote(decision, validator1, "yes"),
      });
      await rejects(ValidatorsVoting.merge(start, first, again), different);
    });

    it("should reject a decision without a majority", async () => {
      const yes = signVote(decision, validator1, "yes");
      const others = [
        signVote(decision, validator2, "no"),
        signVote(decision, validator3, "abstain"),
      ];
      // validators who do not vote count too
      for (const votes of [[yes, ...others], [yes]])
        await rejects(
          updateDatabase(await runVoting({ decision, list, votes })),
          errors.NoMajority
        );
    });

    it("should reject a decision that is not for this contract, list, chain or method", async () => {
      const otherList = createValidatorsList([validator1]);
      const wrong: [Partial<Parameters<typeof createDecision>[0]>, string][] = [
        [
          { contractAddress: PrivateKey.random().toPublicKey() },
          errors.WrongContract,
        ],
        [{ validators: otherList.state }, errors.WrongValidators],
        [{ chainId: ChainId["mina:mainnet"] }, errors.WrongChain],
        [{ type: "updateValidatorsList" }, errors.WrongDecisionType],
      ];
      for (const [params, reason] of wrong) {
        const other = createDecision({
          type: "updateDatabase",
          contractAddress: address,
          validators: validatorsState,
          upgradeDatabase,
          ...params,
        });
        const isOtherList = params.validators !== undefined;
        const proof = await runVoting({
          decision: other,
          list: isOtherList ? otherList.list : list,
          votes: [validator1, validator2]
            .slice(0, isOtherList ? 1 : 2)
            .map((validator) => signVote(other, validator, "yes")),
        });
        await rejects(updateDatabase(proof), reason);
      }
    });

    it("should accept a decision of the majority, but only once", async () => {
      const proof = await runVoting({
        decision,
        list,
        votes: [
          signVote(decision, validator1, "yes"),
          signVote(decision, validator2, "no"),
          signVote(decision, validator3, "yes"),
        ],
      });
      assert.strictEqual(databaseVersion(), 0n);
      await updateDatabase(proof);
      assert.strictEqual(databaseVersion(), 1n);
      assertInitialized(address, 8);
      await rejects(updateDatabase(proof), errors.AlreadyUpdated);
    });

    it("should confirm only the upgrades from the database", async () => {
      await send(admin, [], async () => {
        const answer = await authority.verifyUpgradeData(upgradeData);
        answer.isVerified.assertTrue();
      });
      const wrong = new VerificationKeyUpgradeData({
        ...upgradeData,
        newVerificationKeyHash: Field(3),
      });
      await rejects(
        send(admin, [], async () => {
          await authority.verifyUpgradeData(wrong);
        }),
        "Key does not exist in the tree"
      );
    });

    it("should not confirm an upgrade before validFrom", async () => {
      const slot = chain.getNetworkState().globalSlotSinceGenesis;
      const later = createDecision({
        type: "updateDatabase",
        contractAddress: address,
        validators: validatorsState,
        upgradeDatabase: await createDatabase(
          [[upgradeData.hash(), upgradeData.newVerificationKeyHash]],
          { version: 2, validFrom: slot.add(100) }
        ),
      });
      await updateDatabase(
        await runVoting({
          decision: later,
          list,
          votes: [validator1, validator2].map((validator) =>
            signVote(later, validator, "yes")
          ),
        })
      );
      const verify = () =>
        send(admin, [], async () => {
          await authority.verifyUpgradeData(upgradeData);
        });
      await rejects(verify(), "Protocol_state_precondition_unsatisfied");
      chain.setGlobalSlot(slot.add(100));
      await verify();
    });

    it("should reject an expired decision", async () => {
      const slot = chain.getNetworkState().globalSlotSinceGenesis;
      const expired = createDecision({
        type: "updateDatabase",
        contractAddress: address,
        validators: validatorsState,
        upgradeDatabase: await createDatabase([], { version: 3 }),
        expiry: slot.sub(1),
      });
      const proof = await runVoting({
        decision: expired,
        list,
        votes: [validator1, validator2].map((validator) =>
          signVote(expired, validator, "yes")
        ),
      });
      await rejects(
        updateDatabase(proof),
        "Protocol_state_precondition_unsatisfied"
      );
    });
  });

  describe("vote for the validators list", () => {
    const newList = createValidatorsList([validator1, newValidator]);
    let decision: ValidatorsDecision;
    let proof: VotingProof;

    before(async () => {
      await deploy();
      decision = createDecision({
        type: "updateValidatorsList",
        contractAddress: address,
        validators: validatorsState,
        updateValidatorsList: newList.state,
      });
      proof = await runVoting({
        decision,
        list,
        votes: [validator1, validator2].map((validator) =>
          signVote(decision, validator, "yes")
        ),
      });
    });

    it("should reject a list that the validators did not vote for", async () => {
      const { state } = createValidatorsList([attacker]);
      // with a smaller count, one vote would be a majority
      const wrongCount = new ValidatorsState({
        ...newList.state,
        count: UInt32.one,
      });
      for (const other of [state, validatorsState, wrongCount])
        await rejects(
          updateList(other, proof, attacker),
          errors.WrongNewValidators
        );
    });

    it("should change the list", async () => {
      await updateList(newList.state, proof);
      assert.deepStrictEqual(authority.validators.get(), newList.state.hash());
      assertInitialized(address, 8);
    });

    it("should count only the votes of the new validators after that", async () => {
      assert.deepStrictEqual(authority.listNumber.get(), Field(1));
      const vote = async (
        validatorsList: ValidatorsList,
        state: ValidatorsState,
        voters: Mina.TestPublicKey[]
      ) => {
        const next = createDecision({
          type: "updateDatabase",
          listNumber: 1,
          contractAddress: address,
          validators: state,
          upgradeDatabase: await createDatabase([], { version: 1 }),
        });
        return await runVoting({
          decision: next,
          list: validatorsList,
          votes: voters.map((voter) => signVote(next, voter, "yes")),
        });
      };
      await rejects(
        updateDatabase(
          await vote(list, validatorsState, [validator2, validator3])
        ),
        errors.WrongValidators
      );
      // a half is not a majority
      await rejects(
        updateDatabase(await vote(newList.list, newList.state, [newValidator])),
        errors.NoMajority
      );
      await updateDatabase(
        await vote(newList.list, newList.state, [validator1, newValidator])
      );
      assert.strictEqual(databaseVersion(), 1n);
    });

    it("should not accept an old decision again when the earlier list is back", async () => {
      const back = createDecision({
        type: "updateValidatorsList",
        listNumber: 1,
        contractAddress: address,
        validators: newList.state,
        updateValidatorsList: validatorsState,
      });
      const backProof = await runVoting({
        decision: back,
        list: newList.list,
        votes: [validator1, newValidator].map((validator) =>
          signVote(back, validator, "yes")
        ),
      });
      await updateList(validatorsState, backProof);
      assert.deepStrictEqual(
        authority.validators.get(),
        validatorsState.hash()
      );
      await rejects(
        updateList(newList.state, proof, attacker),
        errors.WrongListNumber
      );
      assert.deepStrictEqual(authority.listNumber.get(), Field(2));
    });
  });
});
