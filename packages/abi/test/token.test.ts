// Every token transaction that the builders create, sent to a chain in memory.
import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  Bool,
  Field,
  Mina,
  Permissions,
  PrivateKey,
  PublicKey,
  TokenId,
  UInt32,
  UInt64,
} from "o1js";
import type { TokenTransactionType } from "@silvana-one/api";
import { BondingCurveParams, FungibleToken } from "@silvana-one/token";
import {
  buildTokenLaunchTransaction,
  buildTokenTransaction,
  getContractInfo,
  getTokenSymbolAndAdmin,
  preMesaContracts,
  tokenBalance,
} from "../src/index.js";
import {
  assertInitialized,
  assertPermissions,
  MISSING_SIGNATURE,
  rejects,
  startLocalChain,
  submit,
} from "../../../test/local-chain.js";
import {
  compileContracts,
  nonceOf,
  units,
  withChangedAccounts,
  withChangedContract,
  withExtraState,
  type OmitEach,
} from "./helpers/builders.js";

const { chain: localChain, accounts } = await startLocalChain();
const [creator, alice, bob, prover, developer] = accounts;
const chain = "mina:local";
const URI = "https://example.com/token";

type LaunchArgs = Parameters<typeof buildTokenLaunchTransaction>[0]["args"];
type TokenArgs = Parameters<typeof buildTokenTransaction>[0]["args"];

const balanceOf = (address: PublicKey, tokenId?: Field) =>
  Number(Mina.getBalance(address, tokenId).toBigInt());

before(() =>
  compileContracts(
    "FungibleToken",
    "FungibleTokenAdmin",
    "AdvancedFungibleToken",
    "FungibleTokenAdvancedAdmin",
    "BondingCurveFungibleToken",
    "FungibleTokenBondingCurveAdmin",
    "FungibleTokenOfferContract",
    "FungibleTokenBidContract"
  )
);

/** What the transaction does. The rest of the account updates has random values. */
const effectsOf = ({ transaction }: Mina.Transaction<false, false>) =>
  transaction.accountUpdates.map(({ body }) =>
    JSON.stringify([
      body.publicKey,
      body.tokenId,
      body.balanceChange,
      body.update.appState,
      body.preconditions.account.balance,
    ])
  );

async function launch(
  admin: OmitEach<LaunchArgs, "sender" | "symbol" | "uri">
) {
  const key = PrivateKey.random();
  const adminKey = PrivateKey.random();
  const address = key.toPublicKey();
  const adminAddress = adminKey.toPublicKey();
  const tokenAddress = address.toBase58();
  const buildLaunch = (args: LaunchArgs) =>
    buildTokenLaunchTransaction({
      chain,
      args,
      provingKey: prover.toBase58(),
      provingFee: units(0.1),
    });
  const { tx, request } = await buildLaunch({
    ...admin,
    symbol: "TEST",
    uri: URI,
    sender: creator.toBase58(),
    nonce: nonceOf(creator),
    tokenAddress,
    adminContractAddress: adminAddress.toBase58(),
  });
  // The prover builds the transaction again
  const rebuilt = await buildLaunch(request);
  assert.deepStrictEqual(effectsOf(rebuilt.tx), effectsOf(tx));
  await submit(tx, [creator.key, key, adminKey]);

  /** Builds and sends a transaction with this token. */
  async function execute(
    sender: Mina.TestPublicKey,
    args: OmitEach<TokenArgs, "sender" | "tokenAddress">,
    signers: PrivateKey[] = []
  ) {
    const build = (args: TokenArgs) =>
      buildTokenTransaction({
        chain,
        args,
        provingKey: prover.toBase58(),
        provingFee: units(0.1),
        developerAddress: developer.toBase58(),
      });
    const result = await build({
      ...args,
      sender: sender.toBase58(),
      nonce: nonceOf(sender),
      tokenAddress,
      developerFee: units(0.2),
    } as TokenArgs);
    // The prover builds the transaction again
    const rebuilt = await build(result.request);
    assert.deepStrictEqual(effectsOf(rebuilt.tx), effectsOf(result.tx));
    await submit(result.tx, [sender.key, ...signers]);
    return result;
  }
  return { address, adminAddress, tokenId: TokenId.derive(address), execute };
}
type Token = Awaited<ReturnType<typeof launch>>;

const readToken = (
  tokenAddress: PublicKey,
  txType: TokenTransactionType = "token:transfer"
) => getTokenSymbolAndAdmin({ txType, tokenAddress, chain });

const uriOf = (address: PublicKey, tokenId?: Field) =>
  Mina.getAccount(address, tokenId).zkapp?.zkappUri;

describe("Token with the standard admin", () => {
  let token: Token;
  before(async () => {
    token = await launch({ adminContract: "standard" });
  });

  it("should have the symbol and the URI", () => {
    const { address, adminAddress } = token;
    assert.strictEqual(Mina.getAccount(address).tokenSymbol, "TEST");
    assert.strictEqual(uriOf(address), URI);
    assert.strictEqual(uriOf(adminAddress), URI);
  });

  it("should be minted, transferred and burned", async () => {
    const { execute, tokenId, address } = token;
    const mint = (to: PublicKey, amount: number) =>
      execute(creator, { txType: "token:mint", to: to.toBase58(), amount });
    const fees = [prover, developer].map((key) => balanceOf(key));
    const { adminType, symbol } = await mint(alice, units(1000));
    assert.deepStrictEqual([adminType, symbol], ["standard", "TEST"]);
    assert.deepStrictEqual(
      [prover, developer].map((key) => balanceOf(key)),
      [fees[0] + units(0.1), fees[1] + units(0.2)]
    );
    await mint(creator, units(1500));
    await execute(alice, {
      txType: "token:transfer",
      to: bob.toBase58(),
      amount: units(300),
    });
    await execute(alice, {
      txType: "token:burn",
      from: alice.toBase58(),
      amount: units(200),
    });
    assert.strictEqual(balanceOf(alice, tokenId), units(500));
    assert.strictEqual(balanceOf(bob, tokenId), units(300));
    assert.strictEqual(balanceOf(address, tokenId), units(2300));
  });

  it("should be sold with an offer", async () => {
    const { execute, tokenId } = token;
    const key = PrivateKey.random();
    const offer = key.toPublicKey();
    const offerAddress = offer.toBase58();
    const create = (amount: number, signers: PrivateKey[]) =>
      execute(
        alice,
        { txType: "token:offer:create", offerAddress, amount, price: units(2) },
        signers
      );
    await create(units(100), [key]);
    assertInitialized(offer, 8, tokenId);
    assert.strictEqual(uriOf(offer, tokenId), "Offer for TEST");
    // FungibleToken does not accept token accounts with another `access` permission
    assertPermissions(
      offer,
      {
        setVerificationKey: "impossible",
        setPermissions: "impossible",
      },
      tokenId
    );
    await create(units(20), []); // adds tokens to the same offer
    assert.strictEqual(balanceOf(offer, tokenId), units(120));

    const tokens = balanceOf(bob, tokenId);
    const mina = balanceOf(alice);
    await execute(bob, {
      txType: "token:offer:buy",
      offerAddress,
      amount: units(50),
      price: units(2),
    });
    assert.strictEqual(balanceOf(bob, tokenId), tokens + units(50));
    assert.strictEqual(balanceOf(alice), mina + units(100));

    await execute(alice, {
      txType: "token:offer:whitelist",
      offerAddress,
      whitelist: [{ address: creator.toBase58(), amount: units(1) }],
    });
    const buy = () =>
      execute(bob, {
        txType: "token:offer:buy",
        offerAddress,
        amount: units(1),
        price: units(2),
      });
    await rejects(buy(), "Cannot buy more than whitelisted amount");
    await execute(alice, {
      txType: "token:offer:withdraw",
      offerAddress,
      amount: units(70),
    });
    assert.strictEqual(balanceOf(offer, tokenId), 0);
  });

  it("should be bought with a bid", async () => {
    const { execute, tokenId } = token;
    const key = PrivateKey.random();
    const bid = key.toPublicKey();
    const bidAddress = bid.toBase58();
    const create = (amount: number, signers: PrivateKey[]) =>
      execute(
        alice,
        { txType: "token:bid:create", bidAddress, amount, price: units(2) },
        signers
      );
    await create(units(100), [key]);
    assertInitialized(bid, 8);
    assert.strictEqual(uriOf(bid), "Bid for TEST");
    assertPermissions(bid, {
      access: "proof",
      setVerificationKey: "impossible",
      setPermissions: "impossible",
    });
    assert.strictEqual(balanceOf(bid), units(200)); // for 100 tokens
    await create(units(20), []); // adds MINA to the same bid
    assert.strictEqual(balanceOf(bid), units(240));

    const tokens = balanceOf(alice, tokenId);
    await execute(bob, {
      txType: "token:bid:sell",
      bidAddress,
      amount: units(50),
      price: units(2),
    });
    assert.strictEqual(balanceOf(alice, tokenId), tokens + units(50));
    assert.strictEqual(balanceOf(bid), units(140));

    await execute(alice, {
      txType: "token:bid:whitelist",
      bidAddress,
      whitelist: [{ address: creator.toBase58(), amount: units(1) }],
    });
    const sell = () =>
      execute(bob, {
        txType: "token:bid:sell",
        bidAddress,
        amount: units(1),
        price: units(2),
      });
    await rejects(sell(), "Cannot sell more than whitelisted amount");
    await execute(alice, {
      txType: "token:bid:withdraw",
      bidAddress,
      amount: units(140), // MINA, not tokens
    });
    assert.strictEqual(balanceOf(bid), 0);
  });

  it("should create offers and bids that are open only to the whitelist", async () => {
    const { execute } = token;
    const whitelist = [{ address: creator.toBase58(), amount: units(1) }];
    const amount = units(1);
    const price = units(2);

    const offerKey = PrivateKey.random();
    const offerAddress = offerKey.toPublicKey().toBase58();
    await execute(
      alice,
      { txType: "token:offer:create", offerAddress, amount, price, whitelist },
      [offerKey]
    );
    const buy = (sender: Mina.TestPublicKey) =>
      execute(sender, {
        txType: "token:offer:buy",
        offerAddress,
        amount,
        price,
      });
    await rejects(buy(bob), "Cannot buy more than whitelisted amount");
    await buy(creator);

    // the builder would ignore the whitelist, because the offer exists
    const alreadyExists = "The offer or bid exists already";
    await rejects(
      execute(alice, {
        txType: "token:offer:create",
        offerAddress,
        amount,
        price,
        whitelist,
      }),
      alreadyExists
    );

    const bidKey = PrivateKey.random();
    const bidAddress = bidKey.toPublicKey().toBase58();
    await execute(
      alice,
      { txType: "token:bid:create", bidAddress, amount, price, whitelist },
      [bidKey]
    );
    const sell = (sender: Mina.TestPublicKey) =>
      execute(sender, {
        txType: "token:bid:sell",
        bidAddress,
        amount,
        price,
      });
    await rejects(sell(bob), "Cannot sell more than whitelisted amount");
    await sell(creator);
    await rejects(
      execute(alice, {
        txType: "token:bid:create",
        bidAddress,
        amount,
        price,
        whitelist,
      }),
      alreadyExists
    );
  });

  it("should be traded only for the price that the user accepts", async () => {
    // the owner of an empty offer or bid can change its price at any time
    const { execute } = token;
    const amount = units(1);
    const offerKey = PrivateKey.random();
    const offerAddress = offerKey.toPublicKey().toBase58();
    const offer = (price: number, signers: PrivateKey[] = []) =>
      execute(
        alice,
        { txType: "token:offer:create", offerAddress, amount, price },
        signers
      );
    await offer(units(1), [offerKey]);
    await execute(alice, {
      txType: "token:offer:withdraw",
      offerAddress,
      amount,
    });
    await offer(units(3));
    const buy = (price?: number) =>
      execute(bob, {
        txType: "token:offer:buy",
        offerAddress,
        amount,
        price: price!,
      });
    await rejects(buy(units(1)), "The price of the offer has changed");
    await rejects(buy(undefined), "Price is required");
    await buy(units(3));

    const bidKey = PrivateKey.random();
    const bidAddress = bidKey.toPublicKey().toBase58();
    const bid = (price: number, signers: PrivateKey[] = []) =>
      execute(
        alice,
        { txType: "token:bid:create", bidAddress, amount, price },
        signers
      );
    await bid(units(3), [bidKey]);
    await execute(alice, {
      txType: "token:bid:withdraw",
      bidAddress,
      amount: units(3),
    });
    await bid(units(1));
    const sell = (price: number) =>
      execute(bob, { txType: "token:bid:sell", bidAddress, amount, price });
    await rejects(sell(units(3)), "The price of the bid has changed");
    await sell(units(1));
  });

  it("should not be sold to a bid for another token", async () => {
    const other = await launch({ adminContract: "standard" });
    const amount = units(1);
    const price = units(2);
    const bidKey = PrivateKey.random();
    const bidAddress = bidKey.toPublicKey().toBase58();
    await other.execute(
      alice,
      { txType: "token:bid:create", bidAddress, amount, price },
      [bidKey]
    );
    // the bid would take the other tokens of the seller
    await rejects(
      token.execute(bob, {
        txType: "token:bid:sell",
        bidAddress,
        amount,
        price,
      }),
      "The bid is for another token"
    );
    await rejects(
      token.execute(alice, {
        txType: "token:bid:create",
        bidAddress,
        amount,
        price,
      }),
      "The bid is for another token"
    );
  });

  it("should not build an airdrop as one transaction", () =>
    rejects(
      token.execute(alice, {
        txType: "token:airdrop",
        recipients: [{ address: bob.toBase58(), amount: units(1) }],
      }),
      "Build one token:transfer for each recipient"
    ));

  it("should be described by getContractInfo()", async () => {
    const info = await getContractInfo({ address: token.address, chain });
    assert.deepStrictEqual(
      info.map(({ name }) => name?.value),
      ["FungibleTokenAdmin", "FungibleToken"]
    );
    assert.strictEqual(info[0].adminTokenBalance?.presentation, "1500");
    assert.strictEqual(info[1].totalSupply?.presentation, "2300");
  });

  it("should not be read with a wrong address", async () => {
    const address = token.address.toBase58();
    const wrong = `${address.slice(0, -1)}${address.endsWith("1") ? "2" : "1"}`;
    await rejects(
      getContractInfo({ address: wrong, chain }),
      "Invalid address"
    );
    await rejects(tokenBalance({ address: wrong }), "Invalid address");
    await rejects(
      tokenBalance({ address, tokenAddress: wrong }),
      "Invalid token address"
    );
  });

  it("should not be read, if it was deployed before the Mesa hard fork", async () => {
    const [oldKeyHash] = Object.entries(preMesaContracts).find(
      ([, name]) => name === "FungibleTokenClaimContract"
    )!;
    const { address } = token;
    await rejects(
      withChangedContract(
        localChain,
        address,
        ({ verificationKey }) => {
          verificationKey!.hash = Field(oldKeyHash);
        },
        () => getContractInfo({ address, chain })
      ),
      "FungibleTokenClaimContract was deployed before the Mesa hard fork"
    );
  });

  it("should not be read, if an unused state field is not zero", async () => {
    const { address, adminAddress } = token;
    const readers: (() => Promise<unknown>)[] = [
      () => readToken(address),
      () => getContractInfo({ address, chain }),
    ];
    for (const read of readers) {
      await read();
      await rejects(
        withExtraState(localChain, address, read),
        "FungibleToken is not zero"
      );
      await rejects(
        withExtraState(localChain, adminAddress, read),
        "FungibleTokenAdmin is not zero"
      );
    }
  });
});

describe("Token with the advanced admin", () => {
  it("should be minted by the addresses in the whitelist", async () => {
    const { address, execute, tokenId, adminAddress } = await launch({
      adminContract: "advanced",
      canMint: "whitelist",
      whitelist: [{ address: alice.toBase58(), amount: units(100) }],
      totalSupply: units(150),
    });
    const mint = (to: Mina.TestPublicKey, amount: number) =>
      execute(to, { txType: "token:mint", to: to.toBase58(), amount });
    const { adminType } = await mint(alice, units(60));
    assert.strictEqual(adminType, "advanced");
    await rejects(
      mint(bob, units(1)),
      "Cannot mint to non-whitelisted address"
    );
    await execute(creator, {
      txType: "token:admin:whitelist",
      adminAddress: adminAddress.toBase58(),
      whitelist: [{ address: bob.toBase58(), amount: units(100) }],
    });
    await mint(bob, units(90));
    assert.strictEqual(balanceOf(alice, tokenId), units(60));
    assert.strictEqual(balanceOf(bob, tokenId), units(90));
    await rejects(
      withExtraState(localChain, adminAddress, () => readToken(address)),
      "FungibleTokenAdvancedAdmin is not zero"
    );
  });
});

describe("Token with the advanced admin and without a whitelist", () => {
  const advanced = { adminContract: "advanced" } as const;
  const mint = ({ execute }: Token, signers: PrivateKey[] = []) =>
    execute(
      alice,
      { txType: "token:mint", to: alice.toBase58(), amount: units(1) },
      signers
    );

  it("should not be minted by everybody", async () => {
    const token = await launch({ ...advanced, canMint: "whitelist" });
    await rejects(mint(token), "Cannot mint to non-whitelisted address");
  });

  it("should be minted with the signature of the admin, if it is required", async () => {
    const token = await launch({
      ...advanced,
      canMint: "whitelist",
      requireAdminSignatureForMint: true,
    });
    await rejects(mint(token), MISSING_SIGNATURE);
    await mint(token, [creator.key]);
    assert.strictEqual(balanceOf(alice, token.tokenId), units(1));
  });

  it("should not be minted, if the total supply is 0", async () => {
    const token = await launch({
      ...advanced,
      canMint: "anyone",
      totalSupply: 0,
    });
    await rejects(mint(token), "assertLessThanOrEqual");
  });

  it("should have no limit, if the total supply is null", async () => {
    // JSON has no undefined, so a client may send null
    const totalSupply = null as unknown as undefined;
    const token = await launch({ ...advanced, canMint: "anyone", totalSupply });
    await mint(token);
    assert.strictEqual(balanceOf(alice, token.tokenId), units(1));
  });
});

describe("Token without decimals", () => {
  it("should have 0 decimals, and 9 if they are not set", async () => {
    for (const [args, expected] of [
      [{ decimals: 0 }, 0],
      [{}, 9],
    ] as const) {
      const { address } = await launch({ adminContract: "standard", ...args });
      const { decimals } = new FungibleToken(address);
      assert.strictEqual(decimals.get().toNumber(), expected);
    }
  });
});

describe("Token with a bonding curve", () => {
  it("should be used only if its deployer cannot take the reserve", async () => {
    const { address, adminAddress, execute } = await launch({
      adminContract: "bondingCurve",
    });
    const mint = (amount: number, price: number) =>
      execute(creator, {
        txType: "token:mint",
        to: creator.toBase58(),
        amount,
        price,
      });
    await mint(units(100_000), 10_000);
    const { adminType } = await readToken(address, "token:mint");
    assert.strictEqual(adminType, "bondingCurve");

    type Change = Parameters<typeof withChangedContract>[2];
    type Account = Parameters<Change>[1];
    const params = (changed: {
      startPrice?: UInt64;
      curveK?: UInt64;
      fee?: UInt32;
      mintingIsAllowed?: Bool;
    }) =>
      new BondingCurveParams({
        startPrice: UInt64.from(10_000),
        curveK: UInt64.from(10_000),
        fee: UInt32.from(1000),
        mintingIsAllowed: Bool(true),
        ...changed,
      }).pack();
    const wrongState = "The bonding curve has a wrong state";
    const permissionChanges: Change[] = [
      ...(["access", "editState", "setPermissions"] as const).map(
        (name): Change =>
          (_, { permissions }) => {
            permissions[name] = Permissions.proofOrSignature();
          }
      ),
      (_, { permissions }) => {
        permissions.setVerificationKey =
          Permissions.VerificationKey.signature();
      },
    ];
    const cases: [string, Change][] = [
      ...permissionChanges.map((change): [string, Change] => [
        "The bonding curve has wrong permissions",
        change,
      ]),
      // anybody could change the code with a method that is not protected
      [
        "The bonding curve has wrong permissions",
        (_, { permissions }) => {
          permissions.setVerificationKey =
            Permissions.VerificationKey.proofDuringCurrentVersion();
        },
      ],
      // nobody could redeem
      ...[Permissions.impossible(), Permissions.signature()].map(
        (send): [string, Change] => [
          "The bonding curve has wrong permissions",
          (_, { permissions }) => {
            permissions.send = send;
          },
        ]
      ),
      // nobody could redeem before the first mint
      [
        "The bonding curve is not open",
        ({ appState }) => {
          appState[6] = params({ mintingIsAllowed: Bool(false) });
        },
      ],
      ...(["startPrice", "curveK"] as const).map((name): [string, Change] => [
        "The bonding curve has a wrong price",
        ({ appState }) => {
          appState[6] = params({ [name]: UInt64.zero });
        },
      ]),
      [
        "A part of the bonding curve is locked",
        (_, { timing }) => {
          timing.isTimed = Bool(true);
        },
      ],
      [
        "The bonding curve belongs to another token",
        ({ appState }) => {
          appState[2] = alice.x;
        },
      ],
      [
        wrongState,
        (zkapp) => {
          zkapp.provedState = Bool(false);
        },
      ],
      [
        wrongState,
        ({ appState }) => {
          appState[7] = Field(1); // insideMint: somebody could mint once without a payment
        },
      ],
      [
        "The fee of the bonding curve is above 10%",
        ({ appState }) => {
          appState[6] = params({ fee: UInt32.from(10_001) });
        },
      ],
      [
        "Some tokens of the bonding curve were not paid",
        ({ appState }) => {
          appState[6] = params({ startPrice: UInt64.from(20_000) });
        },
      ],
    ];
    for (const [reason, change] of cases)
      await rejects(
        withChangedContract(localChain, adminAddress, change, () =>
          readToken(address, "token:mint")
        ),
        reason
      );
    // with these changes of the two accounts that count the supply, nobody could redeem
    const supplyChanges: [string, (account: Account) => void][] = [
      [
        "A part of the bonding curve is locked",
        ({ timing }) => {
          timing.isTimed = Bool(true);
        },
      ],
      [
        "The supply of the bonding curve has wrong permissions",
        ({ permissions }) => {
          permissions.send = Permissions.impossible();
        },
      ],
      [
        "The supply of the bonding curve has wrong permissions",
        ({ permissions }) => {
          permissions.setPermissions = Permissions.signature();
        },
      ],
    ];
    for (const contract of [adminAddress, address])
      for (const [reason, change] of supplyChanges)
        await rejects(
          withChangedAccounts(
            localChain,
            contract,
            (account) => {
              if (!account.tokenId.equals(TokenId.default).toBoolean())
                change(account);
            },
            () => readToken(address, "token:mint")
          ),
          reason
        );
    // the deployer could give the token another admin contract
    for (const change of permissionChanges)
      for (const txType of [
        "token:mint",
        "token:offer:buy",
        "token:bid:create",
      ] as const)
        await rejects(
          withChangedContract(localChain, address, change, () =>
            readToken(address, txType)
          ),
          "The token contract has wrong permissions"
        );
    // but the holders can still leave
    await withChangedContract(localChain, address, permissionChanges[0], () =>
      execute(creator, {
        txType: "token:redeem",
        amount: units(50_000),
        price: 1,
      })
    );
  });

  it("should be built again by the prover, when the curve has changed", async () => {
    const { address, execute } = await launch({
      adminContract: "bondingCurve",
    });
    const mint = (to: Mina.TestPublicKey, amount: number, price: number) =>
      execute(to, { txType: "token:mint", to: to.toBase58(), amount, price });
    await mint(creator, units(1_000_000), 10_000);
    const base = { tokenAddress: address.toBase58(), amount: units(100_000) };
    for (const [sender, args] of [
      [bob, { txType: "token:mint", to: bob.toBase58(), price: 200_000 }],
      [creator, { txType: "token:redeem", price: 1, slippage: 300 }],
    ] as const) {
      const build = (args: TokenArgs) => buildTokenTransaction({ chain, args });
      const { tx, request } = await build({
        ...base,
        ...args,
        sender: sender.toBase58(),
        nonce: nonceOf(sender),
      } as TokenArgs);
      await mint(alice, units(10_000), 150_000);
      const rebuilt = await build(
        JSON.parse(JSON.stringify(request)) as TokenArgs
      );
      const preconditionsOf = ({ transaction }: typeof tx) =>
        transaction.accountUpdates.map(({ body }) =>
          JSON.stringify([
            body.preconditions.account.balance,
            body.balanceChange,
          ])
        );
      assert.deepStrictEqual(preconditionsOf(rebuilt.tx), preconditionsOf(tx));
      const limit = sender === bob ? "minSupply" : "minReserve";
      for (const value of ["", "-1", "0x10"])
        await rejects(
          build({ ...request, [limit]: value } as TokenArgs),
          "The limit of the bonding curve is not a number"
        );
      await submit(rebuilt.tx, [sender.key]);
    }
  });

  it("should not be sold for less than the reserve per token", async () => {
    const { execute } = await launch({ adminContract: "bondingCurve" });
    const mint = (to: Mina.TestPublicKey, amount: number, price: number) =>
      execute(to, { txType: "token:mint", to: to.toBase58(), amount, price });
    await mint(creator, units(1_000_000), 10_000);
    await mint(bob, units(1_000_000), 110_000);
    await execute(creator, {
      txType: "token:redeem",
      amount: units(1_000_000),
      price: 10_000,
      slippage: 0,
    });
    await execute(bob, {
      txType: "token:redeem",
      amount: units(900_000),
      price: 10_000,
      slippage: 0,
    });
    // 6 MINA for the last 100,000 tokens, and the price of the curve is 0.00002 MINA
    await rejects(
      mint(alice, units(1_000), 20_000),
      "The reserve per token of the bonding curve is 60001. The price must be higher, for example 60602"
    );
    await mint(alice, units(1_000), 60_001);
  });

  it("should be minted and redeemed", async () => {
    const { address, execute, tokenId, adminAddress } = await launch({
      adminContract: "bondingCurve",
    });
    assertInitialized(adminAddress, 8);
    assert.strictEqual(uriOf(adminAddress), URI);
    const mint = (to: Mina.TestPublicKey, amount: number, price: number) =>
      execute(to, { txType: "token:mint", to: to.toBase58(), amount, price });
    // the first tokens cost 0.00001 MINA each, and the price doubles after 100,000 tokens
    const { adminType } = await mint(creator, units(100_000), 10_000);
    assert.strictEqual(adminType, "bondingCurve");
    await mint(bob, units(100_000), 20_000);
    assert.strictEqual(balanceOf(adminAddress), units(1 + 2));
    await execute(bob, {
      txType: "token:redeem",
      amount: units(50_000),
      price: 10_000,
      slippage: 50,
    });
    assert.strictEqual(balanceOf(bob, tokenId), units(50_000));
    // With a slippage of 5%, the seller gets a share of 95% of the reserve, and the supply counts as 105%:
    // 2.85 MINA * 50,000 / 210,000
    assert.strictEqual(balanceOf(adminAddress), units(3) - 678_571_428);
    // by default the slippage is 0.5%, and the developer gets a fee for every transaction
    const [reserve, supply] = [units(3) - 678_571_428, 150_000];
    const fees = balanceOf(developer);
    await execute(bob, {
      txType: "token:redeem",
      amount: units(50_000),
      price: 10_000,
    });
    const payment = (reserve * 0.995 * 50_000) / (supply * 1.005);
    const difference = balanceOf(adminAddress) - (reserve - payment);
    assert(Math.abs(difference) <= 1, `difference ${difference}`);
    assert.strictEqual(balanceOf(developer), fees + units(0.2));
    await rejects(
      withExtraState(localChain, adminAddress, () => readToken(address)),
      "FungibleTokenBondingCurveAdmin is not zero"
    );
  });
});
