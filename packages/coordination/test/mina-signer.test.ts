import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Client from "mina-signer";
import {
  convertMinaPublicKeyToFields,
  publicKeyToU256,
  signFields,
  u256ToPublicKey,
  verifyFields,
} from "../src/public-key.js";

// Version 1.x of this package used mina-signer 3.1.0. Both versions have to understand each other.

/** The key pair of the test vectors of mina-signer. */
const privateKey = "EKFKgDtU3rcuFTVSEpmpXSkukjmX4cKefYREi6Sdsk7E7wsT7KRw";
const publicKey = "B62qiy32p8kAKnny8ZFwoMhYpBppM1DWVCqAPBYNcXnsAHhnfAAuXgg";

/** Made with mina-signer 3.1.0. */
const recorded = [
  {
    fields: [10n, 20n, 30n, 340817401n, 2091283n, 1n, 0n],
    signature:
      "7mXCCwGcnLWVcA1EPtZBEUfdmExf8t36NetdJJgfJkNXKYXeYgMYDGJL3WTsW22Af7K53UYjBy1e1Yk4CVYa8AwHaMTr7Fem",
  },
  {
    fields: [0n],
    signature:
      "7mX5X2rGmqUmLdMcGhxKTpEiNcZfRqrFE7he2RiDUkb5LgKezUvWnodydozif8Q39ACrqY5N2bybWZnEdTSLodoxv1otbYSf",
  },
  {
    fields: [2n ** 254n - 7n, 123n],
    signature:
      "7mX7fkVNcVqMSJdJJnzrCrw1Y8vnr3ucjGuosRprGEtnjBt2m431hqecuPuQpvU46B3ojhfsboreqxUewB2ukBaZas62Z6AK",
  },
];

describe("mina-signer 4.1.0 and 3.1.0", () => {
  it("verifies the signatures of 3.1.0", () => {
    for (const { fields, signature } of recorded) {
      assert.equal(verifyFields({ publicKey, fields, signature }), true);
    }
  });

  it("makes the same signatures as 3.1.0, which therefore verifies them", () => {
    for (const { fields, signature } of recorded) {
      assert.deepEqual(signFields({ privateKey, fields }), {
        data: fields,
        publicKey,
        signature,
      });
    }
  });

  it("rejects a signature of other fields or of another key", () => {
    const [{ fields, signature }, other] = recorded;
    assert.equal(verifyFields({ publicKey, fields: other.fields, signature }), false);
    const { publicKey: otherKey } = new Client({ network: "testnet" }).genKeys();
    assert.equal(verifyFields({ publicKey: otherKey, fields, signature }), false);
  });

  it("converts a public key like 3.1.0", () => {
    const u256 =
      22536877747820698688010660184495467853785925552441222123266613953322243475471n;
    assert.equal(publicKeyToU256(publicKey), u256);
    assert.equal(u256ToPublicKey(u256), publicKey);
    assert.deepEqual(convertMinaPublicKeyToFields(publicKey), [u256, 0n]);
  });
});
