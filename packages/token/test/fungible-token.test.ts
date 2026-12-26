import { before, describe, it } from "node:test";
import assert from "node:assert";
import { AccountUpdate, Bool, Permissions, PrivateKey, UInt8 } from "o1js";
import {
  assertPermissions,
  assertUnusedState,
  MISSING_SIGNATURE,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { balanceOf, launchToken, units } from "./helpers/token.js";

const { accounts } = await startLocalChain();
const [creator, alice, stranger] = accounts;

describe("Fungible token with the standard admin", () => {
  let launched: Awaited<ReturnType<typeof launchToken>>;
  before(async () => {
    launched = await launchToken(creator, [{ address: alice, amount: 100 }]);
  });

  it("should have the permissions and use 4 and 2 state fields", () => {
    const { token, admin } = launched;
    assertUnusedState(token.address, 4);
    assertUnusedState(admin.address, 2);
    assertPermissions(token.address, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    // the same as in the contract of the Mina Foundation
    assertPermissions(admin.address, {
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
  });

  it("should reject the second initialize()", async () => {
    // `provedState` is false, because initialize() does not set all the fields.
    // The permissions of the circulation account protect the token instead.
    const { token, key, admin } = launched;
    await rejects(
      send(creator, [key], () =>
        token.initialize(admin.address, UInt8.from(2), Bool(false))
      ),
      "Cannot update field 'permissions' because permission for this field is 'Impossible'"
    );
    assert.strictEqual(token.decimals.get().toNumber(), 9);
  });

  it("should let only the admin mint", async () => {
    const { token } = launched;
    await rejects(
      send(stranger, [], async () => {
        payForNewAccounts(stranger);
        await token.mint(stranger, units(1));
      }),
      MISSING_SIGNATURE // of the admin
    );
  });

  it("should transfer and burn", async () => {
    const { token, tokenId } = launched;
    await send(alice, [], async () => {
      payForNewAccounts(alice);
      await token.transfer(alice, stranger, units(30));
    });
    await send(alice, [], async () => {
      await token.burn(alice, units(20));
    });
    assert.strictEqual(balanceOf(alice, tokenId), units(50).toBigInt());
    assert.strictEqual(balanceOf(stranger, tokenId), units(30).toBigInt());
    assert.strictEqual(balanceOf(token.address, tokenId), units(80).toBigInt());
  });

  it("should not let a token account change its access permission", async () => {
    // this is why FungibleTokenOfferContract keeps `access: none`
    const { token, tokenId } = launched;
    const key = PrivateKey.random();
    await rejects(
      send(stranger, [key], async () => {
        payForNewAccounts(stranger);
        const update = AccountUpdate.createSigned(key.toPublicKey(), tokenId);
        update.account.permissions.set({
          ...Permissions.default(),
          access: Permissions.proof(),
        });
        await token.approveAccountUpdate(update);
      }),
      "Can't change permissions for access or receive on token accounts"
    );
  });
});
