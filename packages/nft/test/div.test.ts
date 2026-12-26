import { describe, it } from "node:test";
import assert from "node:assert";
import { Field, UInt64 } from "o1js";
import { mulDiv } from "../src/index.js";
import { withForgedWitnesses } from "../../../test/forged-witness.js";
import { rejects } from "../../../test/local-chain.js";

const NUMBER_OF_ITERATIONS = 10000;
const max = UInt64.MAXINT().toBigInt();

const randomUInt64 = () => {
  const randomBytes = new Uint8Array(8);
  crypto.getRandomValues(randomBytes);
  const randomBigInt = BigInt(
    "0x" +
      Array.from(randomBytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
  );
  if (randomBigInt > max) {
    throw new Error("Random number is greater than max");
  }
  return UInt64.from(randomBigInt);
};

describe("Test mulDiv", async () => {
  it("should use mulDiv", async () => {
    for (let i = 0; i < NUMBER_OF_ITERATIONS; i++) {
      const value = randomUInt64();
      const multiplier = randomUInt64();
      const denominator = randomUInt64();

      const product = value.toBigInt() * multiplier.toBigInt();
      const expectedValue = product / denominator.toBigInt();
      const expectedRemainder = product % denominator.toBigInt();
      const message = `${value} * ${multiplier} / ${denominator}`;
      if (expectedValue > max) {
        assert.throws(
          () => mulDiv({ value, multiplier, denominator }),
          message
        );
        continue;
      }
      const { result, remainder } = mulDiv({ value, multiplier, denominator });
      assert.strictEqual(result.toBigInt(), expectedValue, message);
      assert.strictEqual(remainder.toBigInt(), expectedRemainder, message);
    }
  });

  it("should reject a false result of a dishonest prover", async () => {
    // 7 * 10 / 4 = 17, remainder 2
    const divide = async () =>
      mulDiv({
        value: UInt64.from(7),
        multiplier: UInt64.from(10),
        denominator: UInt64.from(4),
      });
    const notUInt64 = "rangeCheck64: expected field to fit in 64 bits";
    for (const [result, remainder, reason] of [
      [16, 6, "expected 6 < 4"],
      [0, 0, "0 != 70"],
      [18, 2, "74 != 70"],
      // the equation is right in the field, but not for integers
      [18, -2, notUInt64],
      [Field(70).div(4), 0, notUInt64],
    ] as const)
      await rejects(
        withForgedWitnesses(
          {
            denominatorBigInt: () => ({
              result: Field(result),
              remainder: Field(remainder),
            }),
          },
          divide
        ),
        reason
      );
  });

  it("should reject a division by zero", async () => {
    assert.throws(
      () =>
        mulDiv({
          value: UInt64.one,
          multiplier: UInt64.one,
          denominator: UInt64.zero,
        }),
      /division by zero/
    );
  });
});
