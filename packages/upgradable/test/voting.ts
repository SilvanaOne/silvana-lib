import {
  Bool,
  Field,
  Nullifier,
  Poseidon,
  Proof,
  PublicKey,
  Signature,
  UInt32,
} from "o1js";
import type { Mina } from "o1js";
import { pinJSON, serializeIndexedMap, Storage } from "@silvana-one/storage";
import {
  ChainId,
  PublicKeyOption,
  UpgradeAuthorityDatabase,
  UpgradeDatabaseState,
  ValidatorDecisionType,
  ValidatorsDecision,
  ValidatorsDecisionState,
  ValidatorsList,
  ValidatorsState,
  ValidatorsVoting,
} from "../src/index.js";

export type Vote = "yes" | "no" | "abstain";
export type VotingProof = Proof<
  ValidatorsDecisionState,
  ValidatorsDecisionState
>;

/** The list of the validators who may vote, and its state in the contract. */
export function createValidatorsList(validators: PublicKey[]) {
  const list = new ValidatorsList();
  for (const validator of validators)
    list.set(Poseidon.hashPacked(PublicKey, validator), Field(1));
  const state = new ValidatorsState({
    chainId: ChainId["mina:devnet"],
    root: list.root,
    count: UInt32.from(validators.length),
  });
  return { list, state };
}

/** A database with some approved upgrades: hash of the upgrade data -> hash of the new verification key. */
export async function createDatabase(
  entries: [Field, Field][],
  params: { version: number; validFrom?: UInt32 }
): Promise<UpgradeDatabaseState> {
  const database = new UpgradeAuthorityDatabase();
  for (const [key, value] of entries) database.set(key, value);
  const hash = await pinJSON({
    data: { "indexed-map": { map: serializeIndexedMap(database) } },
    name: "upgrade-authority-database",
  });
  if (!hash) throw new Error("The database is not pinned");
  return new UpgradeDatabaseState({
    root: database.root,
    storage: Storage.fromString(hash),
    nextUpgradeAuthority: PublicKeyOption.none(),
    version: UInt32.from(params.version),
    validFrom: params.validFrom ?? UInt32.zero,
  });
}

export function createDecision(params: {
  type: keyof typeof ValidatorDecisionType;
  /** How many times the validators have changed their list. */
  listNumber?: number;
  contractAddress: PublicKey;
  validators: ValidatorsState;
  upgradeDatabase?: UpgradeDatabaseState;
  updateValidatorsList?: ValidatorsState;
  expiry?: UInt32;
  chainId?: Field;
}): ValidatorsDecision {
  return new ValidatorsDecision({
    message: Field(params.listNumber ?? 0),
    decisionType: ValidatorDecisionType[params.type],
    contractAddress: params.contractAddress,
    chainId: params.chainId ?? ChainId["mina:devnet"],
    validators: params.validators,
    upgradeDatabase: params.upgradeDatabase ?? UpgradeDatabaseState.empty(),
    updateValidatorsList:
      params.updateValidatorsList ?? ValidatorsState.empty(),
    expiry: params.expiry ?? UInt32.MAXINT(),
  });
}

const flags = (vote: Vote) => ({
  yes: Bool(vote === "yes"),
  no: Bool(vote === "no"),
  abstain: Bool(vote === "abstain"),
});

/** What a validator gives to whoever builds the proof: the nullifier and the signed vote. */
export function signVote(
  decision: ValidatorsDecision,
  validator: Mina.TestPublicKey,
  vote: Vote
) {
  return {
    vote,
    nullifier: Nullifier.fromJSON(
      decision.createJsonNullifier({
        network: "testnet",
        privateKey: validator.key,
      })
    ),
    signature: Signature.create(
      validator.key,
      decision.createVoteMessage(flags(vote))
    ),
  };
}
export type SignedVote = ReturnType<typeof signVote>;

/** Adds one signed vote to the state. `countAs` is for a dishonest prover. */
export async function addVote(params: {
  state: ValidatorsDecisionState;
  list: ValidatorsList;
  voted: ValidatorsList;
  signedVote: SignedVote;
  countAs?: Vote;
  /** The compiled program, if it is not the one from the sources of this package. */
  program?: typeof ValidatorsVoting;
}): Promise<VotingProof> {
  const { state, list, voted, signedVote, program = ValidatorsVoting } = params;
  const { yes, no, abstain } = flags(params.countAs ?? signedVote.vote);
  const { proof } = await program.vote(
    state,
    state.decision,
    signedVote.nullifier,
    list.clone(),
    voted.clone(),
    yes,
    no,
    abstain,
    signedVote.signature
  );
  return proof;
}

/** The whole vote: starts it, adds the votes one by one, and merges all the proofs from the first one. */
export async function runVoting(params: {
  decision: ValidatorsDecision;
  list: ValidatorsList;
  votes: SignedVote[];
  /** The compiled program, if it is not the one from the sources of this package. */
  program?: typeof ValidatorsVoting;
}): Promise<VotingProof> {
  const { decision, list, votes, program = ValidatorsVoting } = params;
  const start = ValidatorsDecisionState.startVoting(decision);
  let { proof }: { proof: VotingProof } = await program.startVoting(
    start,
    decision
  );
  const voted = new ValidatorsList();
  for (const signedVote of votes) {
    const next = await addVote({
      state: proof.publicOutput,
      list,
      voted,
      signedVote,
      program,
    });
    voted.insert(signedVote.nullifier.key(), Field(1));
    proof = (await program.merge(start, proof, next)).proof;
  }
  return proof;
}
