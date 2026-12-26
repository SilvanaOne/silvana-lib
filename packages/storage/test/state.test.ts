import { describe, it } from "node:test";
import assert from "node:assert";
import { AccountUpdate, Field, PrivateKey } from "o1js";
import {
  assertUnusedStateZero,
  setRemainingStateToZero,
} from "../src/index.js";

const createUpdate = () =>
  AccountUpdate.default(PrivateKey.random().toPublicKey());

describe("Unused state fields", () => {
  it("should be set to zero together with the fields of the contract", () => {
    const update = createUpdate();
    const { appState } = update.body.update;
    AccountUpdate.setValue(appState[0], Field(5));
    AccountUpdate.setValue(appState[2], Field(7));
    setRemainingStateToZero(update);
    assert(appState.every(({ isSome }) => isSome.toBoolean()));
    assert.deepStrictEqual(
      appState.map(({ value }) => value.toBigInt()),
      appState.map((_, i) => (i === 0 ? 5n : i === 2 ? 7n : 0n))
    );
  });

  it("should be checked in the state of an account", () => {
    const check = (state: number[]) =>
      assertUnusedStateZero(state.map(Field), 2, "Test");
    check([1, 2]); // an account from before the Mesa fork can have no unused fields
    check([1, 2, 0, 0]);
    assert.throws(() => check([1, 2, 0, 3]), {
      message: "Unused state field 3 of Test is not zero",
    });
    assert.throws(() => check([1]), /should have at least 2 fields/);
  });
});
