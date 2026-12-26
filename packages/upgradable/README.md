# @silvana-one/upgradable

`VerificationKeyUpgradeAuthority` is a contract on Mina that approves new versions of other contracts. Validators vote on the new verification keys. A contract can ask the authority whether its new key is approved. `NFTAdvancedAdmin` of [@silvana-one/nft](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/nft) does this.

## Install

```sh
npm install @silvana-one/upgradable @silvana-one/storage o1js@3.1.0
```

It needs Node 26 or newer, or a bundler for the browser.

## What the contract stores

| State | What it is |
| --- | --- |
| `validators` | Hash of the list of validators, of its size and of the chain |
| `verificationKeyHash` | Hash of the verification key of `ValidatorsVoting`, the program that counts the votes |
| `upgradeDatabasePacked` | Root and IPFS hash of the list with the approved upgrades, its version, the slot from which it is valid, and the address of the next authority |
| `listNumber` | How many times the validators have changed their list |

The lists are files on IPFS.

## Methods

- `deploy()` and `initialize(validators, storage, verificationKeyHash)`: call both in the same transaction. `initialize()` works only once.
- `verifyUpgradeData(data)`: other contracts call it. It fails if the validators did not approve the upgrade.
- `updateDatabase(proof, vk)`: replaces the list of the approved upgrades. The version of the new list must be higher. All entries of one contract must lead to its newest key, because anyone can use an entry that is still in the list.
- `updateValidatorsList(validators, storage, proof, vk)`: replaces the validators. `validators` must be the list that they voted for. They do not vote for `storage`, so check the file against the root of the list.

The contract emits the events `validatorsList` and `updateDatabase`.

## How the validators vote

1. Make a `ValidatorsDecision`. Its `message` must be the current `listNumber` of the contract. After a change of the list, all earlier decisions are refused. An approved decision that nobody has sent stays valid until it expires. To cancel all of them, let the validators replace the list with the same list: this also raises `listNumber`. The decision also has the type of the decision, the address of the contract, the chain, the current validators, the new data and the slot in which the decision expires.
2. Every validator makes a nullifier, so that nobody can vote twice, and signs the decision together with the vote:

```ts
import { ValidatorsDecision } from "@silvana-one/upgradable";
import { Bool, Nullifier, PrivateKey, Signature } from "o1js";

function vote(validator: PrivateKey, decision: ValidatorsDecision) {
  const nullifier = Nullifier.fromJSON(
    decision.createJsonNullifier({ network: "testnet", privateKey: validator })
  );
  const yes = Bool(true);
  const no = Bool(false);
  const abstain = Bool(false);
  const signature = Signature.create(
    validator,
    decision.createVoteMessage({ yes, no, abstain })
  );
  return { nullifier, yes, no, abstain, signature };
}
```

3. `ValidatorsVoting` counts the votes. `startVoting()` makes the first proof, `vote()` makes a proof for each vote, and `merge()` joins two proofs. The input of the last proof must be the state before the first vote: `ValidatorsDecisionState.startVoting(decision)`.
4. Send the last proof with `updateDatabase()` or `updateValidatorsList()`. Convert it with `ValidatorsVotingProof.fromProof(proof)`. More than a half of all validators must vote "yes".

[The tests](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/upgradable/test) have a complete example.

## A contract that can be upgraded

It implements the type `UpgradableContract`. In the method that sets the new key, it calls the authority:

```ts
import {
  VerificationKeyUpgradeAuthority,
  VerificationKeyUpgradeData,
} from "@silvana-one/upgradable";
import {
  Field,
  method,
  Mina,
  Permissions,
  Provable,
  PublicKey,
  SmartContract,
  State,
  state,
  VerificationKey,
  type DeployArgs,
} from "o1js";

class MyContract extends SmartContract {
  @state(PublicKey) upgradeAuthority = State<PublicKey>();

  async deploy(args: DeployArgs & { upgradeAuthority: PublicKey }) {
    await super.deploy(args);
    this.upgradeAuthority.set(args.upgradeAuthority);
    this.account.permissions.set({
      ...Permissions.default(),
      setVerificationKey:
        Permissions.VerificationKey.proofDuringCurrentVersion(),
      setPermissions: Permissions.impossible(),
    });
  }

  @method async upgradeVerificationKey(vk: VerificationKey) {
    const authority = new VerificationKeyUpgradeAuthority(
      this.upgradeAuthority.getAndRequireEquals()
    );
    // Mina has no precondition for the key, so this value is not proved
    const previousVerificationKeyHash = Provable.witness(Field, () => {
      const hash = Mina.getAccount(this.address).zkapp?.verificationKey?.hash;
      if (!hash) throw new Error("Fetch the account of the contract first");
      return hash;
    });
    const answer = await authority.verifyUpgradeData(
      new VerificationKeyUpgradeData({
        address: this.address,
        tokenId: this.tokenId,
        previousVerificationKeyHash,
        newVerificationKeyHash: vk.hash,
      })
    );
    answer.isVerified.assertTrue();
    this.account.verificationKey.set(vk);
  }
}
```

The answer also has `nextUpgradeAuthority`. If it is set, store this address: the next upgrade needs the new authority. `NFTAdvancedAdmin` shows how.

## License

Apache-2.0
