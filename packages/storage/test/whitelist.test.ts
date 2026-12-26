import { describe, it } from "node:test";
import assert from "node:assert";
import { PrivateKey, UInt64 } from "o1js";
import { Whitelist } from "../src/index.js";
import { useLocalIpfs } from "../../../test/local-ipfs.js";

useLocalIpfs();
const newAddress = () => PrivateKey.random().toPublicKey();

describe("Whitelist", () => {
  const alice = newAddress();
  const list = [{ address: alice, amount: 5 }];

  it("should be read by the contracts after it is saved", async () => {
    const { whitelist } = await Whitelist.create({ list });
    const amount = await whitelist.getWhitelistedAmount(alice);
    assert.deepStrictEqual(
      [amount.isSome.toBoolean(), amount.value.toBigInt()],
      [true, 5n]
    );
    const stranger = await whitelist.getWhitelistedAmount(newAddress());
    assert.strictEqual(stranger.isSome.toBoolean(), false);
    assert.strictEqual((await whitelist.load()).isSome.toBoolean(), true);
  });

  it("should allow everybody any amount, if there is no list", async () => {
    const amount = await Whitelist.empty().getWhitelistedAmount(alice);
    assert.deepStrictEqual(
      [amount.isSome.toBoolean(), amount.value.toBigInt()],
      [true, UInt64.MAXINT().toBigInt()]
    );
  });

  it("should name the missing list, if it was saved with another name", async () => {
    const { whitelist } = await Whitelist.create({ list, name: "TEST" });
    const message = {
      message: 'The file has no IndexedMerkleMap with the name "whitelist"',
    };
    await assert.rejects(whitelist.getWhitelistedAmount(alice), message);
    await assert.rejects(whitelist.load(), message);
    assert.strictEqual((await whitelist.load("TEST")).isSome.toBoolean(), true);
  });
});
