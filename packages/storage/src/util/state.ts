import { AccountUpdate, Field } from "o1js";

// A Mina account has more state fields than our contracts use, and the unused ones must stay zero.
// Update if Mina's zkApp state size changes again: o1js takes the size into the verification key,
// so a contract compiled earlier does not know about fields that were added later.

/**
 * Sets every state field that the account update does not set yet to zero.
 *
 * Call it at the end of `initialize()`, after setting the contract's own fields.
 * An update that sets all the state fields by proof makes `provedState` true,
 * so that `initialize()` cannot be called again.
 *
 * @param update - The account update of the contract.
 */
export function setRemainingStateToZero(update: AccountUpdate): void {
  for (const field of update.body.update.appState) {
    if (!field.isSome.toBoolean()) AccountUpdate.setValue(field, Field(0));
  }
}

/**
 * Throws if a state field that the contract does not use is not zero.
 * Everything that decodes the state of an account should call it. It does not create constraints.
 *
 * @param appState - The state of the account.
 * @param usedFields - The number of state fields that the contract uses.
 * @param name - The name of the contract, for the error message.
 */
export function assertUnusedStateZero(
  appState: Field[],
  usedFields: number,
  name: string
): void {
  if (appState.length < usedFields) {
    throw new Error(
      `The state of ${name} should have at least ${usedFields} fields, but it has ${appState.length}`
    );
  }
  const index = appState
    .slice(usedFields)
    .findIndex((field) => field.toBigInt() !== 0n);
  if (index !== -1) {
    throw new Error(
      `Unused state field ${usedFields + index} of ${name} is not zero`
    );
  }
}
