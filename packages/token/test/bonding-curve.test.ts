import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Bool,
  Field,
  Int64,
  Mina,
  Permissions,
  PrivateKey,
  PublicKey,
  UInt32,
  UInt64,
  UInt8,
  VerificationKey,
} from "o1js";
import {
  BondingCurveAdminInitializeProps,
  BondingCurveFungibleToken,
  FungibleTokenBondingCurveAdmin,
  FungibleTokenErrors,
} from "../src/index.js";
import {
  assertInitialized,
  assertPermissions,
  compile,
  rejects,
  send,
  startLocalChain,
  submit,
} from "../../../test/local-chain.js";
import { withForgedWitnesses } from "../../../test/forged-witness.js";
import { balanceOf, units } from "./helpers/token.js";

const { accounts } = await startLocalChain();
const [owner, buyer, attacker, feeMaster, hostileMaster] = accounts;

const MILLION = 1_000_000;
// price of one token, in 1e-9 MINA
const START_PRICE = 10_000;
/** The price grows by the start price with every 100,000 tokens. */
const priceAt = (supply: number) => START_PRICE * (1 + supply / 100_000);

before(async () => {
  await compile(FungibleTokenBondingCurveAdmin);
  await compile(BondingCurveFungibleToken);
});

const createProps = (
  tokenAddress: PublicKey,
  changed: Partial<BondingCurveAdminInitializeProps> = {}
) =>
  new BondingCurveAdminInitializeProps({
    tokenAddress,
    startPrice: UInt64.from(START_PRICE),
    curveK: UInt64.from(START_PRICE),
    feeMaster,
    fee: UInt32.from(1000), // 1%
    launchFee: units(5),
    numberOfNewAccounts: UInt64.from(4),
    ...changed,
  });

async function launch(changed?: Partial<BondingCurveAdminInitializeProps>) {
  const key = PrivateKey.random();
  const curveKey = PrivateKey.random();
  const token = new BondingCurveFungibleToken(key.toPublicKey());
  const curve = new FungibleTokenBondingCurveAdmin(curveKey.toPublicKey());
  await send(owner, [key, curveKey], async () => {
    await curve.deploy({});
    await curve.initialize(createProps(token.address, changed));
    await token.deploy({
      symbol: "CURVE",
      src: "https://example.com/token",
      allowUpdates: false,
    });
    await token.initialize(curve.address, UInt8.from(9), Bool(false));
  });

  /** Builds a transaction for the current state of the curve. */
  const buildMint = (
    sender: Mina.TestPublicKey,
    amount: number,
    price: number,
    minSupply = curve.mintLimit(UInt64.from(price))
  ) =>
    Mina.transaction({ sender, fee: 100_000_000 }, () =>
      curve.mint(sender, units(amount), UInt64.from(price), minSupply)
    );
  const buildRedeem = (
    sender: Mina.TestPublicKey,
    amount: number,
    limits: Partial<ReturnType<typeof curve.redeemLimits>> = {},
    slippage = 0
  ) => {
    const { minReserve, maxSupply } = {
      ...curve.redeemLimits(UInt32.from(slippage)),
      ...limits,
    };
    return Mina.transaction({ sender, fee: 100_000_000 }, () =>
      curve.redeem(units(amount), UInt64.zero, minReserve, maxSupply)
    );
  };
  const mint = async (...params: Parameters<typeof buildMint>) =>
    submit(await buildMint(...params), [params[0].key]);
  const redeem = async (...params: Parameters<typeof buildRedeem>) =>
    submit(await buildRedeem(...params), [params[0].key]);
  return {
    token,
    curve,
    buildMint,
    buildRedeem,
    mint,
    redeem,
    reserve: () => balanceOf(curve.address),
    /** The supply that the curve uses for the price. */
    supply: () => balanceOf(curve.address, curve.deriveTokenId()),
    circulating: () => balanceOf(token.address, token.deriveTokenId()),
  };
}

/** The prover claims that the fee master refuses payments, or that he accepts them. */
const claimRefusal = (isRefused: boolean, trade: () => Promise<void>) =>
  withForgedWitnesses({ "acceptsPayments(": () => Bool(!isRefused) }, trade);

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

  it("should not sell for less than the reserve per token", async () => {
    // After redemptions the price of the curve can be lower than the share of each token.
    // Then mint() and redeem() in one transaction would take MINA from the other holders.
    const { curve, mint, redeem, reserve, supply } = await launch();
    await mint(owner, 2 * MILLION, START_PRICE);
    await mint(buyer, 2 * MILLION, priceAt(2 * MILLION));
    await redeem(owner, 2 * MILLION);
    await redeem(buyer, 1.5 * MILLION);
    const curvePrice = priceAt(MILLION / 2);
    const share = Number((reserve() * 1_000_000_000n) / supply()) + 1;
    assert(share > 1.5 * curvePrice, `the share is only ${share}`);

    const amount = 2 * MILLION;
    await rejects(
      mint(attacker, amount, curvePrice),
      "Account_balance_precondition_unsatisfied"
    );
    // a dishonest buyer can choose the limits, but they must be true on the chain
    for (const minSupply of [units(MILLION), UInt64.zero])
      await rejects(
        mint(attacker, amount, curvePrice, minSupply),
        "Account_balance_precondition_unsatisfied"
      );
    await rejects(
      withForgedWitnesses(
        { "const limit = (price": () => UInt64.from(reserve()) },
        () => mint(attacker, amount, curvePrice)
      ),
      "The price is lower than the reserve per token"
    );

    const [balance, before] = [balanceOf(attacker), reserve()];
    await mint(attacker, amount, share);
    await redeem(attacker, amount);
    assert(balanceOf(attacker) < balance);
    assert(reserve() >= before);
    assert.strictEqual(supply(), units(MILLION / 2).toBigInt());
    assert.strictEqual(curve.insideMint.get().toBoolean(), false);
  });

  it("should accept a mint and a redemption in any order", async () => {
    const { buildMint, mint, redeem, supply } = await launch();
    await mint(owner, 2 * MILLION, START_PRICE);
    await mint(buyer, 2 * MILLION, priceAt(2 * MILLION));
    // proved before the redemption, and included after it
    const tx = await buildMint(attacker, 1000, priceAt(4 * MILLION));
    await tx.prove();
    await redeem(owner, MILLION);
    await (await tx.sign([attacker.key]).send()).wait();
    assert.strictEqual(supply(), units(3 * MILLION + 1000).toBigInt());
  });

  it("should be proved later, when the curve has changed", async () => {
    // the user signs the transaction, and then a server makes the proof
    const { buildMint, buildRedeem, mint, redeem, supply } = await launch();
    await mint(owner, 2 * MILLION, START_PRICE);
    const price = priceAt(3 * MILLION); // more than the current price
    const purchase = await buildMint(buyer, 1000, price);
    const sale = await buildRedeem(owner, MILLION, {}, 50);
    await mint(attacker, 100_000, priceAt(2 * MILLION));
    await redeem(attacker, 50_000);
    // a cheap transaction of a stranger must not stop the others
    await claimRefusal(true, () => mint(attacker, 0, price));
    await submit(purchase, [buyer.key]);
    await submit(sale, [owner.key]);
    assert.strictEqual(supply(), units(MILLION + 51_000).toBigInt());
  });

  it("should reject a redemption with false limits", async () => {
    const { redeem, reserve, supply, mint } = await launch();
    await mint(owner, 2 * MILLION, START_PRICE);
    for (const limits of [
      { minReserve: UInt64.from(reserve() + 1n) },
      { maxSupply: UInt64.from(supply() - 1n) },
    ])
      await rejects(
        redeem(owner, MILLION, limits),
        "Account_balance_precondition_unsatisfied"
      );
    await rejects(
      withForgedWitnesses(
        { "/ maxSupply.toBigInt()": () => Field(reserve()) },
        () => redeem(owner, MILLION, { maxSupply: UInt64.zero })
      ),
      "There are no tokens"
    );
  });

  it("should sell for a price above 2 MINA per token", async () => {
    const { mint, supply } = await launch();
    await mint(owner, 1, START_PRICE);
    await mint(buyer, 1, 2_100_000_000);
    assert.strictEqual(supply(), units(2).toBigInt());
  });

  it("should not let the owner stop the redemptions or mint without a payment", async () => {
    const { token } = launched;
    await rejects(
      send(owner, [], () => token.setAdmin(owner)),
      FungibleTokenErrors.noPermissionToChangeAdmin
    );
    await rejects(
      send(owner, [], () => token.pause()),
      FungibleTokenErrors.noPermissionToPause
    );
    await rejects(
      send(owner, [], async () =>
        token.updateVerificationKey(await VerificationKey.dummy())
      ),
      FungibleTokenErrors.noPermissionToChangeAdmin
    );
  });

  it("should reject terms with which redeem() cannot pay", async () => {
    for (const [changed, reason] of [
      [{ startPrice: UInt64.zero }, "The start price is zero"],
      [{ curveK: UInt64.zero }, "The slope of the curve is zero"],
      [{ fee: UInt32.from(10_001) }, "The fee is above 10%"],
    ] as const) {
      const key = PrivateKey.random();
      const curve = new FungibleTokenBondingCurveAdmin(key.toPublicKey());
      await rejects(
        send(owner, [key], async () => {
          await curve.deploy({});
          await curve.initialize(createProps(buyer, changed));
        }),
        reason
      );
    }
  });

  it("should leave the fee in the reserve, if the fee master does not accept it", async () => {
    const { mint, redeem, reserve, supply } = await launch({
      feeMaster: hostileMaster,
    });
    const fee = units(0.1).toBigInt(); // the lowest fee, more than 1%
    const buy = () => mint(owner, 100_000, priceAt(5 * MILLION));
    const sell = () => redeem(owner, MILLION / 2);
    await mint(owner, 2 * MILLION, START_PRICE);

    // the seller pays the fee also with a false claim, and the other holders lose nothing
    const [before, supplyBefore] = [reserve(), supply()];
    const amount = units(MILLION / 2).toBigInt();
    const payment = (before * amount) / supplyBefore;
    const balance = balanceOf(owner);
    await claimRefusal(true, sell);
    assert.strictEqual(
      balanceOf(owner),
      balance + payment - fee - units(0.1).toBigInt()
    );
    assert.strictEqual(reserve(), before - payment + fee);
    assert.strictEqual(reserve() * supplyBefore > before * supply(), true);

    const setPermissions = (changed: Partial<Permissions>) =>
      send(buyer, [hostileMaster.key], async () => {
        const update = AccountUpdate.createSigned(hostileMaster);
        update.account.permissions.set({
          ...Permissions.default(),
          ...changed,
        });
      });
    const fees = balanceOf(hostileMaster);
    for (const [permission, reason] of [
      ["receive", "Update_not_permitted_balance"],
      ["access", "Update_not_permitted_access"],
    ]) {
      await setPermissions({ [permission]: Permissions.signature() });
      for (const trade of [sell, buy]) {
        await rejects(claimRefusal(false, trade), reason);
        await trade();
      }
    }
    assert.strictEqual(balanceOf(hostileMaster), fees);
  });

  it("should reject a redemption without tokens", async () => {
    const { redeem } = launched;
    await rejects(redeem(attacker, 200_000), "Overflow");
  });

  it("should pay nothing for zero tokens when all the tokens are burned", async () => {
    const { curve, token, mint, redeem, reserve, supply } = await launch();
    await mint(owner, MILLION, START_PRICE);
    await send(owner, [], async () => {
      await token.burn(owner, units(MILLION));
    });
    await send(attacker, [], () => curve.sync());
    assert.strictEqual(supply(), 0n);
    const before = reserve();
    assert.strictEqual(before, units(10).toBigInt());

    // nobody has tokens, but a dishonest prover wants the whole reserve
    await rejects(
      withForgedWitnesses(
        { "/ maxSupply.toBigInt()": () => Field(before) },
        () => redeem(attacker, 0, { maxSupply: UInt64.from(1) })
      ),
      `expected ${before} <= 0`
    );
    assert.strictEqual(reserve(), before);
  });
});
