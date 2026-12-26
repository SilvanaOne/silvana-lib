import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Bool,
  method,
  Mina,
  PrivateKey,
  PublicKey,
  SmartContract,
  UInt64,
  UInt8,
} from "o1js";
import { Whitelist } from "@silvana-one/storage";
import {
  AdvancedAdminData,
  AdvancedFungibleToken,
  FungibleTokenAdvancedAdmin,
} from "../src/index.js";
import {
  assertPermissions,
  assertUnusedState,
  compile,
  MISSING_SIGNATURE,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { balanceOf, isDeployed, units } from "./helpers/token.js";

const { accounts } = await startLocalChain();
const [creator, alice, bob, stranger, relayKey] = accounts;

/** Another contract that calls canMint() without minting. */
class Relay extends SmartContract {
  @method async useAllowance(admin: PublicKey, update: AccountUpdate) {
    await new FungibleTokenAdvancedAdmin(admin).canMint(update);
  }
}

/** `alice` may mint up to 100 tokens, nobody else is in the list. */
let whitelist: Whitelist;

before(async () => {
  await compile(FungibleTokenAdvancedAdmin);
  await compile(AdvancedFungibleToken);
  await compile(Relay);
  ({ whitelist } = await Whitelist.create({
    list: [{ address: alice, amount: units(100) }],
  }));
});

async function launch(
  params: {
    whitelist?: Whitelist;
    totalSupply?: UInt64;
    anyoneCanMint?: boolean;
    requireAdminSignatureForMint?: boolean;
  } = {}
) {
  const key = PrivateKey.random();
  const adminKey = PrivateKey.random();
  const token = new AdvancedFungibleToken(key.toPublicKey());
  const admin = new FungibleTokenAdvancedAdmin(adminKey.toPublicKey());
  const tokenId = token.deriveTokenId();
  const adminTokenId = admin.deriveTokenId();
  await send(creator, [key, adminKey], async () => {
    payForNewAccounts(creator, 4);
    await admin.deploy({
      adminPublicKey: creator,
      tokenContract: token.address,
      whitelist: params.whitelist ?? Whitelist.empty(),
      totalSupply: params.totalSupply ?? UInt64.MAXINT(),
      requireAdminSignatureForMint: Bool(
        params.requireAdminSignatureForMint ?? false
      ),
      anyoneCanMint: Bool(params.anyoneCanMint ?? false),
    });
    // the account that tracks the total supply
    admin.approve(AccountUpdate.create(admin.address, adminTokenId));
    await token.deploy({
      symbol: "ADV",
      src: "https://example.com/token",
      allowUpdates: false,
    });
    await token.initialize(admin.address, UInt8.from(9), Bool(false));
  });

  const mint = (
    to: Mina.TestPublicKey,
    amount: number,
    signers: PrivateKey[] = []
  ) =>
    send(to, signers, async () => {
      // the token account, and the account that tracks the minted amount
      const newAccounts = [
        !isDeployed(to, tokenId),
        params.whitelist !== undefined && !isDeployed(to, adminTokenId),
      ].filter(Boolean).length;
      if (newAccounts > 0) payForNewAccounts(to, newAccounts);
      await token.mint(to, units(amount));
    });
  /** How much of the allowance is used up. */
  const minted = (address: PublicKey) =>
    isDeployed(address, adminTokenId) ? balanceOf(address, adminTokenId) : 0n;
  return { token, tokenId, admin, adminTokenId, mint, minted };
}

describe("Advanced token admin", () => {
  let launched: Awaited<ReturnType<typeof launch>>;
  before(async () => {
    launched = await launch({ whitelist });
  });

  it("should have an unlimited supply by default", () => {
    assert.deepStrictEqual(
      AdvancedAdminData.new().totalSupply,
      UInt64.MAXINT()
    );
    assert.strictEqual(
      AdvancedAdminData.new({ totalSupply: 5 }).totalSupply.toBigInt(),
      5n
    );
  });

  it("should have the permissions and use 8 state fields", () => {
    const { address } = launched.admin;
    assertUnusedState(address, 8);
    assertPermissions(address, {
      access: "proof",
      setVerificationKey: "proof",
      setPermissions: "impossible",
    });
  });

  it("should not let everybody mint with an empty whitelist", async () => {
    const notAllowed = "Cannot mint to non-whitelisted address";
    const { mint } = await launch();
    await rejects(mint(stranger, 1), notAllowed);
    await rejects(mint(stranger, 1, [creator.key]), notAllowed);

    // then only the admin allows a mint
    const withAdmin = await launch({ requireAdminSignatureForMint: true });
    await rejects(withAdmin.mint(alice, 1), MISSING_SIGNATURE);
    await withAdmin.mint(alice, 1, [creator.key]);

    const forAll = await launch({ anyoneCanMint: true });
    await forAll.mint(stranger, 1);
    assert.strictEqual(
      balanceOf(stranger, forAll.tokenId),
      units(1).toBigInt()
    );
  });

  it("should mint only the allowed amount", async () => {
    const { mint, minted, tokenId } = launched;
    await rejects(mint(bob, 1), "Cannot mint to non-whitelisted address");
    await rejects(mint(alice, 101), "assertLessThanOrEqual");
    await mint(alice, 60);
    assert.strictEqual(balanceOf(alice, tokenId), units(60).toBigInt());
    assert.strictEqual(minted(alice), units(60).toBigInt());
    await rejects(mint(alice, 41), "Account_balance_precondition_unsatisfied");
  });

  describe("canMint() without a mint", () => {
    /** The update that the token contract would create to mint 40 tokens for alice. */
    const createMintUpdate = () => {
      const update = AccountUpdate.default(alice, launched.tokenId);
      update.balance.addInPlace(units(40));
      return update;
    };
    const checkAllowance = () =>
      assert.strictEqual(launched.minted(alice), units(60).toBigInt());

    it("should be rejected when anyone calls it", async () => {
      const update = createMintUpdate();
      await rejects(
        send(stranger, [], async () => {
          await launched.admin.canMint(update);
        }),
        "Top-level account update can not use or pass on token permissions"
      );
      checkAllowance();
    });

    it("should be rejected when another contract calls it", async () => {
      const relay = new Relay(relayKey);
      await send(relayKey, [], async () => {
        await relay.deploy();
      });
      const update = createMintUpdate();
      await rejects(
        send(stranger, [], () =>
          relay.useAllowance(launched.admin.address, update)
        ),
        "Token_owner_not_caller"
      );
      checkAllowance();
    });

    it("should be rejected when the token contract only approves it", async () => {
      const { token, admin } = launched;
      const update = createMintUpdate();
      await rejects(
        send(stranger, [], async () => {
          await admin.canMint(update);
          await token.approveAccountUpdate(admin.self);
        }),
        "Can't transfer to/from the circulation account"
      );
      checkAllowance();
    });
  });

  it("should not let anyone reset the amount that they minted", async () => {
    const { admin, adminTokenId, mint, minted } = launched;
    await rejects(
      send(alice, [], async () => {
        const parent = AccountUpdate.create(admin.address);
        const child = AccountUpdate.createSigned(alice, adminTokenId);
        child.body.mayUseToken = AccountUpdate.MayUseToken.ParentsOwnToken;
        child.balance.subInPlace(units(60));
        parent.approve(child);
      }),
      "Update_not_permitted_access"
    );
    assert.strictEqual(minted(alice), units(60).toBigInt());
    await mint(alice, 40);
    await rejects(mint(alice, 1), "Account_balance_precondition_unsatisfied");
  });

  it("should let only the admin change the whitelist", async () => {
    const { admin } = launched;
    const attempt = (sender: Mina.TestPublicKey) =>
      send(sender, [], () => admin.updateWhitelist(whitelist));
    await rejects(attempt(stranger), "assertEquals");
    await attempt(creator);
  });

  it("should keep the total supply", async () => {
    const { mint, tokenId } = await launch({
      anyoneCanMint: true,
      totalSupply: units(100),
    });
    await rejects(mint(alice, 101), "assertLessThanOrEqual");
    await mint(alice, 60);
    await rejects(mint(bob, 41), "Account_balance_precondition_unsatisfied");
    await mint(bob, 40);
    assert.strictEqual(balanceOf(bob, tokenId), units(40).toBigInt());
  });

  it("should require the signature of the admin, if it is set so", async () => {
    const { mint, tokenId } = await launch({
      whitelist,
      requireAdminSignatureForMint: true,
    });
    await rejects(mint(alice, 10), MISSING_SIGNATURE);
    await mint(alice, 10, [creator.key]);
    assert.strictEqual(balanceOf(alice, tokenId), units(10).toBigInt());
  });
});
