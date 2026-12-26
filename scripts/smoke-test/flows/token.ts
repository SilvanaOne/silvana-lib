// Two tokens with the same steps: one with the standard admin, one with the advanced admin and whitelists.
import assert from "node:assert";
import {
  buildTokenLaunchTransaction,
  buildTokenTransaction,
} from "@silvana-one/abi";
import {
  ACCOUNT_FEE,
  CleanupStep,
  FlowContext,
  FlowDefinition,
  MINA,
  PAYER,
  Step,
  Tx,
  TxParams,
  units,
} from "../flow.js";

export type TokenArgs = Parameters<typeof buildTokenTransaction>[0]["args"];
type OmitEach<T, Key extends PropertyKey> = T extends unknown
  ? Omit<T, Key>
  : never;

export const URI = "https://example.com/token.json";
const tokens = (amount: number) => BigInt(units(amount));

const MINTED = 1000;
const TRANSFERRED = 500;
/** The offer and the bid are for 100 tokens, and one half is traded. */
const LISTED = 100;
const TRADED = LISTED / 2;
/** For one token */
const PRICE = 0.01;
const DEPOSIT = (tokens(LISTED) * BigInt(units(PRICE))) / MINA;
const PAYMENT = DEPOSIT / 2n;

/** A transaction with the token of the flow. */
export async function tokenTransaction(
  flow: FlowContext,
  { sender, nonce, fee }: TxParams,
  args: OmitEach<TokenArgs, "sender" | "nonce" | "fee" | "tokenAddress">
): Promise<Tx> {
  const { tx } = await buildTokenTransaction({
    chain: flow.chain.id,
    args: {
      ...args,
      sender: sender.toBase58(),
      nonce,
      fee,
      tokenAddress: flow.base58("token"),
    } as TokenArgs,
  });
  return tx;
}

export const assertTokens = (
  flow: FlowContext,
  owner: string,
  amount: number
) =>
  assert.strictEqual(
    flow.balance(owner, "token"),
    tokens(amount),
    `tokens of ${owner}`
  );

/**
 * One account mints the tokens and offers them, the other one bids for them.
 * With the advanced admin only the minter is in the whitelist of the token,
 * and the offer and the bid are open only to the other side.
 */
function tokenFlow(params: {
  name: string;
  title: string;
  advanced: boolean;
  minter: string;
  buyer: string;
}): FlowDefinition {
  const { name, title, advanced, minter, buyer } = params;
  const whitelist = (flow: FlowContext, account: string, amount: number) =>
    advanced
      ? [{ address: flow.base58(account), amount: units(amount) }]
      : undefined;

  const launch: Step = {
    name: "launch",
    sender: PAYER,
    // the token, the admin contract and the account with the total supply. The advanced admin has one more.
    pays: (advanced ? 4n : 3n) * ACCOUNT_FEE,
    signers: ["token", "admin"],
    deploys: ["token", "admin"],
    async build(flow, { sender, nonce, fee }) {
      const { tx } = await buildTokenLaunchTransaction({
        chain: flow.chain.id,
        args: {
          ...(advanced
            ? {
                adminContract: "advanced",
                canMint: "whitelist",
                whitelist: whitelist(flow, minter, MINTED),
                totalSupply: units(MINTED),
              }
            : { adminContract: "standard" }),
          symbol: "SMOKE",
          uri: URI,
          sender: sender.toBase58(),
          nonce,
          fee,
          tokenAddress: flow.base58("token"),
          adminContractAddress: flow.base58("admin"),
        },
      });
      return tx;
    },
    check: (flow) => assertTokens(flow, "token", 0),
  };

  const withdrawOffer = {
    name: "withdraw the offer",
    sender: minter,
    build: (flow, tx) =>
      tokenTransaction(flow, tx, {
        txType: "token:offer:withdraw",
        offerAddress: flow.base58("offer"),
        amount: units(LISTED - TRADED),
      }),
    check: (flow) => {
      assertTokens(flow, "offer", 0);
      assertTokens(flow, minter, MINTED - TRANSFERRED - LISTED);
    },
  } satisfies Partial<Step>;

  const withdrawBid = {
    name: "withdraw the bid",
    sender: buyer,
    build: (flow, tx) =>
      tokenTransaction(flow, tx, {
        txType: "token:bid:withdraw",
        bidAddress: flow.base58("bid"),
        amount: Number(flow.balance("bid")), // MINA, not tokens
      }),
    check: (flow) => assert.strictEqual(flow.balance("bid"), 0n, "bid balance"),
  } satisfies Partial<Step>;
  const returnBid: CleanupStep = {
    ...withdrawBid,
    needed: (flow) => flow.balance("bid") > 0n,
  };

  return {
    name,
    title,
    participants: ["user"],
    addresses: ["token", "admin", "offer", "bid"],
    contracts: {
      token: {
        contract: advanced ? "AdvancedFungibleToken" : "FungibleToken",
        address: "token",
      },
      admin: {
        contract: advanced
          ? "FungibleTokenAdvancedAdmin"
          : "FungibleTokenAdmin",
        address: "admin",
      },
      offer: {
        contract: "FungibleTokenOfferContract",
        address: "offer",
        token: "token",
      },
      bid: { contract: "FungibleTokenBidContract", address: "bid" },
    },
    tokenAccounts: [
      { owner: "token", token: "token" }, // the total supply
      { owner: minter, token: "token" },
      { owner: buyer, token: "token" },
      ...(advanced ? [{ owner: minter, token: "admin" }] : []),
    ],
    steps: [
      launch,
      {
        name: "mint",
        sender: minter,
        after: ["launch"],
        // the account of the minter, and for the advanced admin the account that counts the mints
        pays: (advanced ? 2n : 1n) * ACCOUNT_FEE,
        build: (flow, tx) =>
          tokenTransaction(flow, tx, {
            txType: "token:mint",
            to: flow.base58(minter),
            amount: units(MINTED),
          }),
        check: (flow) => {
          assertTokens(flow, minter, MINTED);
          assertTokens(flow, "token", MINTED);
        },
      },
      {
        name: "transfer",
        sender: minter,
        pays: ACCOUNT_FEE,
        build: (flow, tx) =>
          tokenTransaction(flow, tx, {
            txType: "token:transfer",
            to: flow.base58(buyer),
            amount: units(TRANSFERRED),
          }),
        check: (flow) => {
          assertTokens(flow, buyer, TRANSFERRED);
          assertTokens(flow, minter, MINTED - TRANSFERRED);
        },
      },
      {
        name: "offer",
        sender: minter,
        pays: ACCOUNT_FEE,
        signers: ["offer"],
        deploys: ["offer"],
        build: (flow, tx) =>
          tokenTransaction(flow, tx, {
            txType: "token:offer:create",
            offerAddress: flow.base58("offer"),
            amount: units(LISTED),
            price: units(PRICE),
            whitelist: whitelist(flow, buyer, LISTED),
          }),
        check: (flow) => assertTokens(flow, "offer", LISTED),
      },
      {
        name: "bid",
        sender: buyer,
        after: ["launch"],
        pays: ACCOUNT_FEE + DEPOSIT,
        signers: ["bid"],
        deploys: ["bid"],
        build: (flow, tx) =>
          tokenTransaction(flow, tx, {
            txType: "token:bid:create",
            bidAddress: flow.base58("bid"),
            amount: units(LISTED),
            price: units(PRICE),
            whitelist: whitelist(flow, minter, LISTED),
          }),
        check: (flow) =>
          assert.strictEqual(flow.balance("bid"), DEPOSIT, "bid balance"),
      },
      {
        name: "buy from the offer",
        sender: buyer,
        after: ["offer"],
        pays: PAYMENT,
        receives: { [minter]: PAYMENT },
        build: (flow, tx) =>
          tokenTransaction(flow, tx, {
            txType: "token:offer:buy",
            offerAddress: flow.base58("offer"),
            amount: units(TRADED),
            price: units(PRICE),
          }),
        check: (flow) => assertTokens(flow, "offer", LISTED - TRADED),
      },
      {
        name: "sell to the bid",
        sender: minter,
        after: ["bid"],
        pays: 0n,
        receives: { [minter]: PAYMENT },
        build: (flow, tx) =>
          tokenTransaction(flow, tx, {
            txType: "token:bid:sell",
            bidAddress: flow.base58("bid"),
            amount: units(TRADED),
            price: units(PRICE),
          }),
        check: (flow) =>
          assert.strictEqual(
            flow.balance("bid"),
            DEPOSIT - PAYMENT,
            "bid balance"
          ),
      },
      {
        ...withdrawOffer,
        after: ["buy from the offer"],
        pays: 0n,
      },
      {
        ...withdrawBid,
        after: ["sell to the bid"],
        pays: 0n,
        receives: { [buyer]: DEPOSIT - PAYMENT },
      },
    ],
    cleanup: [returnBid],
    finalCheck(flow) {
      assertTokens(flow, buyer, TRANSFERRED + 2 * TRADED);
      assertTokens(flow, minter, MINTED - TRANSFERRED - 2 * TRADED);
      assertTokens(flow, "token", MINTED);
    },
  };
}

export const standardTokenFlow = tokenFlow({
  name: "token",
  title:
    "Token with the standard admin: launch, mint, transfer, offer and bid (create, trade, withdraw)",
  advanced: false,
  minter: PAYER, // only the admin can mint
  buyer: "user",
});

export const advancedTokenFlow = tokenFlow({
  name: "advanced",
  title: "Token with the advanced admin: the same, with whitelists",
  advanced: true,
  minter: "user",
  buyer: PAYER,
});
