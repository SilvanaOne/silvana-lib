import { AccountUpdate, PublicKey, SmartContract } from "o1js";

export { withoutTokenRights };

/**
 * Returns the same contract class for a caller that owns a token, such as the collection.
 * Every call through it also proves that the called contract got no right to use the token of the caller.
 *
 * o1js checks the address, the token id, the proof and the arguments of a called contract, but not this right.
 * The called contract sets it itself, and with it the contract could create accounts with the token of the caller.
 */
function withoutTokenRights<
  T extends new (address: PublicKey) => SmartContract,
>(Contract: T): T {
  const { _methods = [] } = Contract as unknown as typeof SmartContract;
  const methods = new Set<unknown>(_methods.map((m) => m.methodName));
  return new Proxy(Contract, {
    construct: (target, args) =>
      new Proxy(Reflect.construct(target, args), {
        get(contract, name) {
          const value = Reflect.get(contract, name, contract);
          return methods.has(name) ? checkedCall(contract, value) : value;
        },
      }),
  });
}

function checkedCall(
  contract: SmartContract,
  method: (...args: unknown[]) => Promise<unknown>
) {
  return (...args: unknown[]) => {
    // o1js hands the account update of the called contract only to this function
    const { witness } = AccountUpdate;
    let isChecked = false;
    AccountUpdate.witness = async (type, compute) => {
      isChecked = true;
      // The contract may call other contracts with its own token
      AccountUpdate.witness = witness;
      const called = await witness(type, compute);
      AccountUpdate.MayUseToken.isNo(called.accountUpdate).assertTrue(
        "The called contract may not use the token of the caller"
      );
      return called;
    };
    let result: Promise<unknown>;
    try {
      // o1js calls the function before it waits for anything, so nothing else can get the replaced one
      result = method.apply(contract, args);
    } finally {
      AccountUpdate.witness = witness;
    }
    if (!isChecked) {
      result.catch(() => {});
      throw new Error(
        "The token rights of the called contract are not checked"
      );
    }
    return result;
  };
}
