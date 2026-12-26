import { before, describe, it } from "node:test";
import assert from "node:assert";
import { AccountUpdate, Field, Mina, PrivateKey, UInt64 } from "o1js";
import { Whitelist } from "@silvana-one/storage";
import {
  FungibleToken,
  FungibleTokenBidContract,
  FungibleTokenOfferContract,
} from "../src/index.js";
import {
  assertInitialized,
  assertPermissions,
  compile,
  payForNewAccounts,
  rejects,
  send,
  startLocalChain,
} from "../../../test/local-chain.js";
import { withForgedWitnesses } from "../../../test/forged-witness.js";
import { mulDiv } from "../src/div.js";
import { balanceOf, isDeployed, launchToken, units } from "./helpers/token.js";

const { accounts } = await startLocalChain();
const [creator, seller, buyer, attacker, stranger] = accounts;
const PRICE = units(2); // MINA for 1 token
const NOT_FIRST = "Account_proved_state_precondition_unsatisfied";

let token: InstanceType<typeof FungibleToken>;
let tokenId: Field;
/** `buyer` may trade up to 10 tokens, nobody else is in the list. */
let whitelist: Whitelist;

before(async () => {
  await compile(FungibleTokenOfferContract);
  await compile(FungibleTokenBidContract);
  ({ token, tokenId } = await launchToken(creator, [
    { address: seller, amount: 1000 },
    { address: attacker, amount: 10 },
  ]));
  ({ whitelist } = await Whitelist.create({
    list: [{ address: buyer, amount: units(10) }],
  }));
});

describe("Token offer", () => {
  const createOffer = async (offerWhitelist = Whitelist.empty()) => {
    const key = PrivateKey.random();
    const offer = new FungibleTokenOfferContract(key.toPublicKey(), tokenId);
    // deploy() and initialize() are called on two instances, as every builder does
    const deployment = new FungibleTokenOfferContract(offer.address, tokenId);
    await send(seller, [key], async () => {
      payForNewAccounts(seller);
      await deployment.deploy();
      await offer.initialize(
        seller,
        token.address,
        units(100),
        PRICE,
        offerWhitelist
      );
      await token.approveAccountUpdates([deployment.self, offer.self]);
    });
    return offer;
  };

  /** The offer is a token account, so the token contract has to approve its updates. */
  const call = (
    sender: Mina.TestPublicKey,
    offer: FungibleTokenOfferContract,
    method: () => Promise<void>
  ) =>
    send(sender, [], async () => {
      if (!isDeployed(sender, tokenId)) payForNewAccounts(sender);
      await method();
      await token.approveAccountUpdate(offer.self);
    });

  let offer: FungibleTokenOfferContract;
  before(async () => {
    offer = await createOffer();
  });

  it("should set the whole state", () => {
    assertInitialized(offer.address, 8, tokenId);
    // FungibleToken does not accept token accounts with another `access` permission
    assertPermissions(
      offer.address,
      { setVerificationKey: "impossible", setPermissions: "impossible" },
      tokenId
    );
    assert.deepStrictEqual(offer.seller.get().toBase58(), seller.toBase58());
    assert.strictEqual(balanceOf(offer.address, tokenId), 100_000_000_000n);
  });

  it("should reject the second initialize()", async () => {
    // it would make the attacker the seller, who can withdraw the tokens
    await rejects(
      call(attacker, offer, () =>
        offer.initialize(
          attacker,
          token.address,
          units(1),
          PRICE,
          Whitelist.empty()
        )
      ),
      NOT_FIRST
    );
  });

  it("should sell the tokens for the price", async () => {
    const sellerBalance = balanceOf(seller);
    await call(buyer, offer, () => offer.buy(units(30)));
    assert.strictEqual(balanceOf(buyer, tokenId), 30_000_000_000n);
    assert.strictEqual(balanceOf(offer.address, tokenId), 70_000_000_000n);
    assert.strictEqual(balanceOf(seller), sellerBalance + 60_000_000_000n);
  });

  it("should reject a false price", async () => {
    // the prover calculates the price outside of the circuit, and the contract checks it
    const product = PRICE.toBigInt() * units(1).toBigInt();
    const forged: [bigint, string][] = [
      [product, `expected ${product} < 1000000000`],
      [0n, `0 != ${product}`],
    ];
    for (const [remainder, reason] of forged)
      await rejects(
        withForgedWitnesses(
          {
            denominatorBigInt: () => ({
              result: Field(0),
              remainder: Field(remainder),
            }),
          },
          () => call(buyer, offer, () => offer.buy(units(1)))
        ),
        reason
      );
  });

  it("should reject a false price that is not a 64-bit number", async () => {
    // 7 * 10 / 4: the equation is right in the field, but not for integers
    for (const [result, remainder] of [
      [Field(18), Field(-2)],
      [Field(70).div(4), Field(0)],
    ])
      await rejects(
        withForgedWitnesses(
          { denominatorBigInt: () => ({ result, remainder }) },
          async () =>
            mulDiv({
              value: UInt64.from(7),
              multiplier: UInt64.from(10),
              denominator: UInt64.from(4),
            })
        ),
        "rangeCheck64: expected field to fit in 64 bits"
      );
  });

  it("should add tokens only at the same price", async () => {
    await rejects(
      call(seller, offer, () => offer.offer(units(10), units(1))),
      "Bool.assertTrue()"
    );
    await call(seller, offer, () => offer.offer(units(10), PRICE));
    assert.strictEqual(balanceOf(offer.address, tokenId), 80_000_000_000n);
  });

  it("should return the tokens only to the seller", async () => {
    await rejects(
      call(attacker, offer, () => offer.withdraw(units(1))),
      "assertEquals"
    );
    const balance = balanceOf(seller, tokenId);
    await call(seller, offer, () => offer.withdraw(units(80)));
    assert.strictEqual(balanceOf(seller, tokenId), balance + 80_000_000_000n);
    assert.strictEqual(balanceOf(offer.address, tokenId), 0n);
  });

  it("should reject buyers that are not in the whitelist, and larger amounts", async () => {
    const whitelisted = await createOffer(whitelist);
    await rejects(
      call(attacker, whitelisted, () => whitelisted.buy(units(1))),
      "Cannot buy more than whitelisted amount"
    );
    await rejects(
      call(buyer, whitelisted, () => whitelisted.buy(units(11))),
      "assertLessThanOrEqual"
    );
    await call(buyer, whitelisted, () => whitelisted.buy(units(10)));

    await rejects(
      call(attacker, whitelisted, () =>
        whitelisted.updateWhitelist(Whitelist.empty())
      ),
      "assertEquals"
    );
    await call(seller, whitelisted, () =>
      whitelisted.updateWhitelist(Whitelist.empty())
    );
    await call(attacker, whitelisted, () => whitelisted.buy(units(1)));
  });
});

describe("Token bid", () => {
  const createBid = async (bidWhitelist = Whitelist.empty()) => {
    const key = PrivateKey.random();
    const bid = new FungibleTokenBidContract(key.toPublicKey());
    const deployment = new FungibleTokenBidContract(bid.address);
    await send(buyer, [key], async () => {
      payForNewAccounts(buyer);
      await deployment.deploy();
      await bid.initialize(token.address, units(100), PRICE, bidWhitelist);
    });
    return bid;
  };
  const call = (sender: Mina.TestPublicKey, method: () => Promise<void>) =>
    send(sender, [], async () => {
      if (!isDeployed(buyer, tokenId)) payForNewAccounts(sender);
      await method();
    });

  let bid: FungibleTokenBidContract;
  before(async () => {
    bid = await createBid();
  });

  it("should set the whole state and hold the deposit", () => {
    assertInitialized(bid.address, 8);
    assertPermissions(bid.address, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    assert.deepStrictEqual(bid.buyer.get().toBase58(), buyer.toBase58());
    assert.strictEqual(balanceOf(bid.address), 200_000_000_000n);
  });

  it("should reject the second initialize()", async () => {
    // it would make the attacker the buyer, who can withdraw the deposit
    await rejects(
      call(attacker, () =>
        bid.initialize(token.address, units(1), PRICE, Whitelist.empty())
      ),
      NOT_FIRST
    );
  });

  it("should buy the tokens for the price", async () => {
    const tokens = balanceOf(buyer, tokenId);
    const balance = balanceOf(seller);
    await call(seller, () => bid.sell(units(30)));
    assert.strictEqual(balanceOf(buyer, tokenId), tokens + 30_000_000_000n);
    assert.strictEqual(balanceOf(bid.address), 140_000_000_000n);
    // the seller also paid the transaction fee of 0.1 MINA
    assert.strictEqual(balanceOf(seller), balance + 59_900_000_000n);
  });

  it("should add a deposit", async () => {
    await call(buyer, () => bid.bid(units(10), PRICE));
    assert.strictEqual(balanceOf(bid.address), 160_000_000_000n);
  });

  it("should reject a payment without a proof", async () => {
    await rejects(
      send(stranger, [], async () => {
        AccountUpdate.createSigned(stranger).send({
          to: bid.address,
          amount: UInt64.from(1),
        });
      }),
      "Update_not_permitted_access"
    );
  });

  it("should return the deposit only to the buyer", async () => {
    await rejects(
      call(attacker, () => bid.withdraw(units(1))),
      "assertEquals"
    );
    const balance = balanceOf(buyer);
    await call(buyer, () => bid.withdraw(units(160)));
    assert.strictEqual(balanceOf(buyer), balance + 159_900_000_000n);
    assert.strictEqual(balanceOf(bid.address), 0n);
  });

  it("should reject sellers that are not in the whitelist, and larger amounts", async () => {
    const { whitelist: sellers } = await Whitelist.create({
      list: [{ address: seller, amount: units(10) }],
    });
    const whitelisted = await createBid(sellers);
    await rejects(
      call(attacker, () => whitelisted.sell(units(1))),
      "Cannot sell more than whitelisted amount"
    );
    await rejects(
      call(seller, () => whitelisted.sell(units(11))),
      "assertLessThanOrEqual"
    );
    await call(seller, () => whitelisted.sell(units(10)));
    await rejects(
      call(attacker, () => whitelisted.updateWhitelist(Whitelist.empty())),
      "assertEquals"
    );
    await call(buyer, () => whitelisted.updateWhitelist(Whitelist.empty()));
    await call(attacker, () => whitelisted.sell(units(1)));
  });
});
