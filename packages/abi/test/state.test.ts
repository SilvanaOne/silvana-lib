import { describe, it } from "node:test";
import assert from "node:assert";
import { Field, PrivateKey, PublicKey, SmartContract } from "o1js";
import { BulletinBoard } from "@silvana-one/nft";
import {
  assertContractState,
  contractList,
  contractStateSize,
  tokenVerificationKeys,
} from "../src/index.js";

const contracts = { ...contractList, BulletinBoard } as unknown as Record<
  string,
  new (address: PublicKey) => SmartContract
>;

/** The number of state fields that the class declares with `@state`. */
function declaredStateSize(name: string): number {
  const contract = new contracts[name](PrivateKey.random().toPublicKey());
  const { _: states } = contract as unknown as {
    _: Record<string, { _contract: { stateType: { sizeInFields(): number } } }>;
  };
  return Object.values(states)
    .map(({ _contract }) => _contract.stateType.sizeInFields())
    .reduce((a, b) => a + b);
}

describe("State of the contracts", () => {
  it("should be listed for every contract with a verification key", () => {
    for (const { vk } of Object.values(tokenVerificationKeys))
      for (const name of Object.keys(vk))
        assert(name in contractStateSize, `no state size of ${name}`);
  });

  for (const [name, size] of Object.entries(contractStateSize)) {
    it(`should have ${size} used fields in ${name}`, () => {
      assert.strictEqual(declaredStateSize(name), size);
      const state = [...Array(size).fill(Field(5)), Field(0), Field(0)];
      assertContractState(name, state);
      assert.throws(() => assertContractState(name, [...state, Field(1)]), {
        message: `Unused state field ${size + 2} of ${name} is not zero`,
      });
    });
  }

  it("should be known", () => {
    assert.throws(() => assertContractState("Claim", []), /Unknown contract/);
    assert.throws(() => assertContractState("NFT", undefined), /not found/);
  });
});
