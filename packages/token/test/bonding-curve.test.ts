import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Bool,
  Field,
  Int64,
  Mina,
  PrivateKey,
  PublicKey,
  UInt32,
  UInt64,
  UInt8,
} from "o1js";
import {
  BondingCurveAdminInitializeProps,
  BondingCurveFungibleToken,
  FungibleTokenBondingCurveAdmin,
} from "../src/index.js";
import {
  assertInitialized,
  assertPermissions,
  compile,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { withForgedWitnesses } from "../../../test/forged-witness.js";
import { balanceOf, units } from "./helpers/token.js";

const { accounts } = await startLocalChain();
const [owner, buyer, attacker, feeMaster] = accounts;

const MILLION = 1_000_000;
// price of one token, in 1e-9 MINA
const START_PRICE = 10_000;
/** The price grows by the start price with every 100,000 tokens. */
const priceAt = (supply: number) => START_PRICE * (1 + supply / 100_000);

before(async () => {
  await compile(FungibleTokenBondingCurveAdmin);
  await compile(BondingCurveFungibleToken);
});

const createProps = (tokenAddress: PublicKey) =>
  new BondingCurveAdminInitializeProps({
    tokenAddress,
    startPrice: UInt64.from(START_PRICE),
    curveK: UInt64.from(START_PRICE),
    feeMaster,
    fee: UInt32.from(1000), // 1%
    launchFee: units(5),
    numberOfNewAccounts: UInt64.from(4),
  });

async function launch() {
  const key = PrivateKey.random();
  const curveKey = PrivateKey.random();
  const token = new BondingCurveFungibleToken(key.toPublicKey());
  const curve = new FungibleTokenBondingCurveAdmin(curveKey.toPublicKey());
  await send(owner, [key, curveKey], async () => {
    await curve.deploy({});
    await curve.initialize(createProps(token.address));
    await token.deploy({
      symbol: "CURVE",
      src: "https://example.com/token",
      allowUpdates: false,
    });
    await token.initialize(curve.address, UInt8.from(9), Bool(false));
  });

  const mint = (sender: Mina.TestPublicKey, amount: number, price: number) =>
    send(sender, [], () =>
      curve.mint(sender, units(amount), UInt64.from(price))
    );
  const redeem = (sender: Mina.TestPublicKey, amount: number) =>
    send(sender, [], () =>
      curve.redeem(units(amount), UInt64.zero, UInt32.zero)
    );
  return {
    token,
    curve,
    mint,
    redeem,
    reserve: () => balanceOf(curve.address),
    /** The supply that the curve uses for the price. */
    supply: () => balanceOf(curve.address, curve.deriveTokenId()),
    circulating: () => balanceOf(token.address, token.deriveTokenId()),
  };
}

describe("Bonding curve", () => {
  let launched: Awaited<ReturnType<typeof launch>>;
  before(async () => {
    launched = await launch();
  });

  it("should set the whole state", () => {
    const { curve, token } = launched;
    assertInitialized(curve.address, 8);
    assertPermissions(curve.address, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    assert.strictEqual(curve.owner.get().toBase58(), owner.toBase58());
    assert.strictEqual(curve.token.get().toBase58(), token.address.toBase58());
    assert.strictEqual(curve.insideMint.get().toBoolean(), false);
  });

  it("should reject the second initialize()", async () => {
    const { curve, token } = launched;
    await rejects(
      send(attacker, [], () => curve.initialize(createProps(token.address))),
      // the permissions of the account that tracks the supply are also locked, and are checked first
      "Cannot update field 'permissions' because permission for this field is 'Impossible'"
    );
  });

  it("should let only the owner mint first", async () => {
    const { mint, supply } = launched;
    await rejects(
      mint(buyer, 1000, START_PRICE),
      "Minting is disabled for this token"
    );
    await mint(owner, 10 * MILLION, START_PRICE);
    assert.strictEqual(supply(), units(10 * MILLION).toBigInt());
  });

  it("should sell for the price of the curve", async () => {
    const { mint, reserve, supply, circulating } = launched;
    const price = priceAt(10 * MILLION);
    await rejects(
      mint(buyer, 100_000, price - 100),
      "Account_balance_precondition_unsatisfied"
    );
    const fees = balanceOf(feeMaster);
    await mint(buyer, 100_000, price);
    assert.strictEqual(reserve(), units(100 + 101).toBigInt());
    assert.strictEqual(balanceOf(feeMaster), fees + units(1.01).toBigInt());
    assert.strictEqual(supply(), units(10_100_000).toBigInt());
    assert.strictEqual(circulating(), supply());
  });

  it("should reject a mint that does not pay the curve", async () => {
    const { token, curve } = launched;
    await rejects(
      send(attacker, [], async () => {
        AccountUpdate.fundNewAccount(attacker);
        await token.mint(attacker, units(1));
      }),
      "Account_app_state_precondition_unsatisfied"
    );
    const update = AccountUpdate.default(attacker, token.deriveTokenId());
    await rejects(
      send(attacker, [], async () => {
        await curve.canMint(update);
      }),
      "Account_app_state_precondition_unsatisfied"
    );
  });

  it("should not let anyone change the tracked supply", async () => {
    // a smaller supply would give the attacker a larger share of the reserve
    const { curve, supply } = launched;
    const before = supply();
    await rejects(
      send(attacker, [], async () => {
        const parent = AccountUpdate.create(curve.address);
        const child = AccountUpdate.default(
          curve.address,
          curve.deriveTokenId()
        );
        child.body.mayUseToken = AccountUpdate.MayUseToken.ParentsOwnToken;
        child.balanceChange = Int64.fromUnsigned(units(10 * MILLION)).neg();
        parent.approve(child);
      }),
      "Update_not_permitted_access"
    );
    assert.strictEqual(supply(), before);
  });

  it("should reject a payment without a proof", async () => {
    const { curve } = launched;
    await rejects(
      send(attacker, [], async () => {
        AccountUpdate.createSigned(attacker).send({
          to: curve.address,
          amount: UInt64.from(1),
        });
      }),
      "Update_not_permitted_access"
    );
  });

  it("should reject a redemption that pays a smaller fee", async () => {
    const { redeem, reserve, supply } = launched;
    const payment = (reserve() * units(5 * MILLION).toBigInt()) / supply();
    await rejects(
      withForgedWitnesses({ "Fee calculation failed": () => UInt64.zero }, () =>
        redeem(owner, 5 * MILLION)
      ),
      `expected ${payment * 1000n} <= 0` // 1% of the payment, multiplied by 100,000
    );
  });

  it("should pay a share of the reserve", async () => {
    const { redeem, reserve, supply, circulating } = launched;
    const [reserveBefore, supplyBefore] = [reserve(), supply()];
    const [balance, fees] = [balanceOf(owner), balanceOf(feeMaster)];
    const amount = units(5 * MILLION).toBigInt();
    const payment = (reserveBefore * amount) / supplyBefore;
    const fee = (payment + 99n) / 100n; // 1%, rounded up

    await redeem(owner, 5 * MILLION);
    assert.strictEqual(reserve(), reserveBefore - payment);
    assert.strictEqual(supply(), supplyBefore - amount);
    assert.strictEqual(circulating(), supply());
    assert.strictEqual(balanceOf(feeMaster), fees + fee);
    // the owner also paid the transaction fee of 0.1 MINA
    assert.strictEqual(
      balanceOf(owner),
      balance + payment - fee - units(0.1).toBigInt()
    );
  });

  it("should reject a redemption without tokens", async () => {
    const { redeem } = launched;
    await rejects(redeem(attacker, 200_000), "Overflow");
  });

  it("should pay nothing for zero tokens when all the tokens are burned", async () => {
    const { curve, token, mint, reserve, supply } = await launch();
    await mint(owner, MILLION, START_PRICE);
    await send(owner, [], async () => {
      await token.burn(owner, units(MILLION));
    });
    await send(attacker, [], () => curve.sync());
    assert.strictEqual(supply(), 0n);
    const before = reserve();
    assert.strictEqual(before, units(10).toBigInt());

    // nobody has tokens, but a dishonest prover claims that there are no limits
    await rejects(
      withForgedWitnesses(
        {
          "redeem: supply": () => UInt64.from(1),
          "1000n + slippage": () => Field(0),
          "/ maxSupply.toBigInt()": () => Field(before),
        },
        () =>
          send(attacker, [], () =>
            curve.redeem(UInt64.zero, UInt64.zero, UInt32.zero)
          )
      ),
      "expected 1 <= 0" // the supply and its limit
    );
    assert.strictEqual(reserve(), before);
  });
});
