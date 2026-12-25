import { describe, it } from "node:test";
import assert from "node:assert";
import { UInt64 } from "o1js";
import { mulDiv } from "../src/index.js";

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
