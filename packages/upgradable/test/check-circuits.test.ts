// What `tx.prove()` notices on a chain without proofs, see `checkCircuits()`.
import { before, describe, it } from "node:test";
import {
  DynamicProof,
  FeatureFlags,
  Field,
  method,
  Mina,
  PrivateKey,
  Provable,
  SmartContract,
  VerificationKey,
  ZkProgram,
} from "o1js";
import {
  compile,
  payForNewAccounts,
  proofsEnabled,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";

const Program = ZkProgram({
  name: "Program",
  publicOutput: Field,
  methods: {
    run: {
      privateInputs: [],
      method: async () => ({ publicOutput: Field(1) }),
    },
  },
});
class ProgramProof extends DynamicProof<undefined, Field> {
  static publicInputType = Program.publicInputType;
  static publicOutputType = Field;
  static maxProofsVerified = 0 as const;
  static featureFlags = FeatureFlags.allMaybe;
}
class NativeProof extends ZkProgram.Proof(Program) {}

class Verifier extends SmartContract {
  @method async verified(proof: ProgramProof, vk: VerificationKey) {
    proof.verify(vk);
  }
  @method async notVerified(proof: ProgramProof) {
    proof.publicOutput.assertEquals(1);
  }
  @method async nativeVerified(proof: NativeProof) {
    proof.verify();
  }
  @method async nativeNotVerified(proof: NativeProof) {
    proof.publicOutput.assertEquals(1);
  }
}

class NeedsValue extends SmartContract {
  @method async run(a: Field) {
    let value: Field | undefined;
    Provable.asProver(() => {
      value = a.toConstant();
    });
    a.assertEquals(value!.add(0));
  }
}

describe("Circuit check", { skip: proofsEnabled }, () => {
  let sender: Mina.TestPublicKey;
  const deploy = async <T extends SmartContract>(
    Contract: new (address: ReturnType<PrivateKey["toPublicKey"]>) => T
  ) => {
    const key = PrivateKey.random();
    const contract = new Contract(key.toPublicKey());
    await send(sender, [key], async () => {
      payForNewAccounts(sender);
      await contract.deploy();
    });
    return contract;
  };

  it("should need a chain without proofs", () =>
    rejects(compile(Verifier), "Start a chain without proofs"));

  describe("on the chain", () => {
    before(async () => {
      ({
        accounts: [sender],
      } = await startLocalChain());
      for (const program of [Program, Verifier, NeedsValue])
        await compile(program);
    });

    it("should notice a proof that the contract does not verify", async () => {
      const verifier = await deploy(Verifier);
      const vk = await VerificationKey.dummy();
      const { proof } = await Program.run();
      const input = ProgramProof.fromProof(proof as any);
      await send(sender, [], () => verifier.verified(input, vk));
      await send(sender, [], () => verifier.nativeVerified(proof));
      for (const call of [
        () => verifier.notVerified(input),
        () => verifier.nativeNotVerified(proof),
      ])
        await rejects(send(sender, [], call), "proof.verify() is not called");
    });

    it("should notice a method that cannot be compiled", async () => {
      const contract = await deploy(NeedsValue);
      await rejects(
        send(sender, [], () => contract.run(Field(5))),
        "Cannot read properties of undefined"
      );
    });
  });
});
