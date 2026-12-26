// The methods that no other suite calls. `send()` checks that each of them can be proved.
import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  Bool,
  PrivateKey,
  PublicKey,
  UInt32,
  UInt64,
  UInt8,
  VerificationKey,
} from "o1js";
import { Whitelist } from "@silvana-one/storage";
import {
  AdvancedFungibleToken,
  BondingCurveAdminInitializeProps,
  BondingCurveFungibleToken,
  FungibleToken,
  FungibleTokenAdmin,
  FungibleTokenAdvancedAdmin,
  FungibleTokenBondingCurveAdmin,
  FungibleTokenErrors,
} from "../src/index.js";
import {
  compile,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { units } from "./helpers/token.js";

const { accounts } = await startLocalChain();
const [owner, stranger] = accounts;

/** Every admin contract with its token contract, and how to deploy the admin. */
const variants = [
  {
    name: "standard admin",
    ownerControlsToken: true,
    Admin: FungibleTokenAdmin,
    Token: FungibleToken,
    canUpgradeAdmin: false,
    newAccounts: 3,
    deployAdmin: (address: PublicKey) =>
      new FungibleTokenAdmin(address).deploy({ adminPublicKey: owner }),
  },
  {
    name: "advanced admin",
    ownerControlsToken: true,
    Admin: FungibleTokenAdvancedAdmin,
    Token: AdvancedFungibleToken,
    canUpgradeAdmin: true,
    newAccounts: 3,
    deployAdmin: (address: PublicKey, token: PublicKey) =>
      new FungibleTokenAdvancedAdmin(address).deploy({
        adminPublicKey: owner,
        tokenContract: token,
        whitelist: Whitelist.empty(),
        totalSupply: UInt64.MAXINT(),
        requireAdminSignatureForMint: Bool(true),
        anyoneCanMint: Bool(false),
      }),
  },
  {
    name: "bonding curve admin",
    ownerControlsToken: false, // the holders of the tokens have to be sure that they can redeem them
    Admin: FungibleTokenBondingCurveAdmin,
    Token: BondingCurveFungibleToken,
    canUpgradeAdmin: false,
    newAccounts: 0, // initialize() pays for them
    deployAdmin: async (address: PublicKey, token: PublicKey) => {
      const curve = new FungibleTokenBondingCurveAdmin(address);
      await curve.deploy({});
      await curve.initialize(
        new BondingCurveAdminInitializeProps({
          tokenAddress: token,
          startPrice: UInt64.from(10_000),
          curveK: UInt64.from(10_000),
          feeMaster: owner,
          fee: UInt32.from(1000),
          launchFee: units(5),
          numberOfNewAccounts: UInt64.from(4),
        })
      );
    },
  },
];

for (const variant of variants)
  describe(`Fungible token with the ${variant.name}`, () => {
    const { Admin, Token, canUpgradeAdmin, newAccounts, deployAdmin } = variant;
    /** Passes if the owner may do it, or if the contract refuses it for this reason. */
    const byOwner = async (attempt: Promise<void>, reason: string) => {
      if (variant.ownerControlsToken) await attempt;
      else await rejects(attempt, reason);
    };
    const key = PrivateKey.random();
    const adminKey = PrivateKey.random();
    const token = new Token(key.toPublicKey());
    const admin = new Admin(adminKey.toPublicKey());
    // the same keys as before, so that the next tests can prove the calls
    let adminVk: VerificationKey;
    let tokenVk: VerificationKey;

    before(async () => {
      adminVk = await compile(Admin);
      tokenVk = await compile(Token);
      await send(owner, [key, adminKey], async () => {
        if (newAccounts > 0) payForNewAccounts(owner, newAccounts);
        await deployAdmin(admin.address, token.address);
        await token.deploy({
          symbol: "TEST",
          src: "https://example.com/token",
          allowUpdates: true,
        });
        await token.initialize(admin.address, UInt8.from(9), Bool(false));
      });
    });

    it("should return the decimals", async () => {
      let decimals: UInt8 | undefined;
      await send(stranger, [], async () => {
        decimals = await token.getDecimals();
      });
      assert.strictEqual(decimals?.toNumber(), 9);
    });

    it("should pause and resume", async () => {
      await byOwner(
        send(owner, [], () => token.pause()),
        FungibleTokenErrors.noPermissionToPause
      );
      assert.strictEqual(
        token.paused.get().toBoolean(),
        variant.ownerControlsToken
      );
      await send(owner, [], () => token.resume());
      assert.strictEqual(token.paused.get().toBoolean(), false);
    });

    it("should set the verification key of the token", () =>
      byOwner(
        send(owner, [], () => token.updateVerificationKey(tokenVk)),
        FungibleTokenErrors.noPermissionToChangeAdmin
      ));

    it("should set the verification key of the admin contract, if it is allowed", async () => {
      // the bonding curve has no method for it
      if (!("updateVerificationKey" in admin)) return;
      const update = send(owner, [], () =>
        admin.updateVerificationKey(adminVk)
      );
      if (canUpgradeAdmin) await update;
      else
        await rejects(
          update,
          "Cannot update field 'verificationKey' because permission for this field is 'Impossible'"
        );
    });

    it("should change the admin contract", async () => {
      await byOwner(
        send(owner, [], () => token.setAdmin(stranger)),
        FungibleTokenErrors.noPermissionToChangeAdmin
      );
      const expected = variant.ownerControlsToken ? stranger : admin.address;
      assert.strictEqual(token.admin.get().toBase58(), expected.toBase58());
    });
  });
