// A dishonest prover for the tests of the contracts.
import { Provable } from "o1js";

/**
 * Runs a transaction with other values of some witnesses, as a dishonest prover can do.
 * The constraints of the contract stay the same, so only they can reject these values.
 *
 * @param forged - A text from the code that computes the honest value, and the value to use instead.
 * @param body - Sends the transaction.
 */
export async function withForgedWitnesses<T>(
  forged: Record<string, () => unknown>,
  body: () => Promise<T>
): Promise<T> {
  const { witness, witnessAsync } = Provable;
  const unused = new Set(Object.keys(forged));
  const find = (compute: () => unknown) => {
    const code = compute.toString();
    const text = Object.keys(forged).find((text) => code.includes(text));
    if (text === undefined) return undefined;
    unused.delete(text);
    return forged[text];
  };
  Provable.witness = ((type: any, compute: any) =>
    witness(type, (find(compute) ?? compute) as any)) as typeof witness;
  Provable.witnessAsync = ((type: any, compute: any) => {
    const value = find(compute);
    return witnessAsync(type, value ? async () => value() as any : compute);
  }) as typeof witnessAsync;

  const [result] = await Promise.allSettled([body()]);
  Object.assign(Provable, { witness, witnessAsync });
  if (unused.size > 0)
    throw new Error(`Nothing to forge: ${[...unused].join(", ")}`);
  if (result.status === "rejected") throw result.reason;
  return result.value;
}
