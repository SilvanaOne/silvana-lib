// Checks the constraints of the contracts without creating proofs.
import { Mina, Provable } from "o1js";

// o1js does not export what its prover uses
const internal = (path: string): Promise<any> =>
  import(new URL(path, import.meta.resolve("o1js")).href);
const { zkAppProver, ZkappPublicInput } = await internal(
  "lib/mina/v1/account-update.js"
);
const { memoizationContext } = await internal("lib/provable/provable.js");
const { extractProofs } = await internal("lib/proof-system/proof.js");
const { ZkProgramContext } = await internal(
  "lib/proof-system/zkprogram-context.js"
);
const bindings = await internal("bindings.js");

type Transaction = Awaited<ReturnType<typeof Mina.transaction>>;

/**
 * Runs the circuit of every contract call in the transaction with the same values as the prover.
 * Throws if a constraint is not satisfied, so that nobody could create the proof.
 * It does not see everything: only a real proof checks the custom gates, for example the range checks.
 * It also cannot notice a circuit that differs between the compilation and the proof,
 * for example a constraint with a value from `Provable.asProver()`.
 */
export async function checkCircuits({ transaction }: Transaction) {
  for (const [index, accountUpdate] of transaction.accountUpdates.entries()) {
    const lazyProof = accountUpdate.lazyAuthorization;
    if (lazyProof?.kind !== "lazy-proof") continue;
    const { ZkappClass, methodName, memoized, blindingValue } = lazyProof;
    const method = ZkappClass._methods!.find(
      (method) => method.methodName === methodName
    )!;
    // The compiler runs the methods without values, and fails if the code needs them
    await ZkappClass.analyzeMethods();
    const { publicKey, tokenId } = accountUpdate;
    const args = [publicKey, tokenId, ...lazyProof.args];
    await zkAppProver.run(
      args,
      { transaction, accountUpdate, index },
      async () => {
        const id = memoizationContext.enter({
          memoized,
          currentIndex: 0,
          blindingValue,
        });
        const programId = ZkProgramContext.enter();
        try {
          const finish = bindings.Snarky.run.enterGenerateWitness();
          const publicInput = Provable.witness(ZkappPublicInput, () =>
            accountUpdate.toPublicInput(transaction)
          );
          const [address, token, ...values] = args.map((arg, i) =>
            Provable.witness(method.args[i] as any, () => arg)
          );
          for (const proof of extractProofs(values)) proof.declare();
          const contract: any = new ZkappClass(address, token);
          await contract[methodName](publicInput, ...values);
          for (const { proofInstance } of ZkProgramContext.getDeclaredProofs())
            if (proofInstance.shouldVerify.isConstant())
              proofInstance.shouldVerify.assertTrue(
                "proof.verify() is not called"
              );
          finish();
        } catch (error: any) {
          error.message = `${ZkappClass.name}.${methodName}() cannot be proved: ${error.message}`;
          throw error;
        } finally {
          ZkProgramContext.leave(programId);
          memoizationContext.leave(id);
        }
      }
    );
  }
}

const checkedChains = new WeakSet<object>();

/** From now on `tx.prove()` checks the circuits, if the active chain works without proofs. */
export function checkCircuitsWithoutProofs(): void {
  const chain = Mina.activeInstance;
  if (chain.proofsEnabled)
    throw new Error("Start a chain without proofs before compile()");
  if (checkedChains.has(chain)) return;
  checkedChains.add(chain);
  const { transaction } = chain;
  chain.transaction = (sender, f) => {
    const promise = transaction.call(chain, sender, f);
    // This handler is the first one, so it runs before the code that waits for the transaction
    promise.then(
      (tx) => {
        const { prove } = tx;
        tx.prove = async () => {
          await checkCircuits(tx);
          return prove.call(tx);
        };
      },
      () => {} // the caller gets the error
    );
    return promise;
  };
}
