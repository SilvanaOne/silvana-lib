// A collection with one NFT, two offers and a bid.
import assert from "node:assert";
import { Poseidon, UInt64 } from "o1js";
import { Bid, NFTAddress } from "@silvana-one/nft";
import { OffChainList, Whitelist } from "@silvana-one/storage";
import { NFTBid } from "../contracts.js";
import {
  ACCOUNT_FEE,
  CleanupStep,
  FlowContext,
  FlowDefinition,
  MINA,
  PAYER,
  Step,
  transaction,
} from "../flow.js";
import {
  assertApproved,
  assertOwner,
  collectionContracts,
  launchCollection,
  mintNft,
  nftTransaction,
  transferNft,
} from "./collection.js";

const PRICE = MINA;
const BID_DEPOSIT = 2n * MINA;
const BID_POINTS = UInt64.from(100);

const nftAddress = (flow: FlowContext) =>
  new NFTAddress({
    collection: flow.address("collection"),
    nft: flow.address("nft"),
  });

/** An offer for the price of 1 MINA. */
const offer = (name: string, seller: string, after: string[]): Step => ({
  name: `sell with ${name}`,
  sender: seller,
  after,
  pays: ACCOUNT_FEE,
  signers: [name],
  deploys: [name],
  build: (flow, tx) =>
    nftTransaction(flow, tx, {
      txType: "nft:sell",
      nftSellParams: {
        price: Number(PRICE) / 1e9,
        offerAddress: flow.base58(name),
      },
    }),
  check: (flow) => assertApproved(flow, name),
});

const withdrawBid = {
  name: "withdraw the bid",
  sender: PAYER,
  build(flow, tx) {
    const amount = UInt64.from(flow.balance("bid"));
    return transaction(tx, "smoke test: withdraw bid", () =>
      new NFTBid(flow.address("bid")).withdraw(amount, BID_POINTS)
    );
  },
  check: (flow) => assert.strictEqual(flow.balance("bid"), 0n, "bid balance"),
} satisfies Partial<Step>;

const returnBid: CleanupStep = {
  ...withdrawBid,
  needed: (flow) => flow.balance("bid") > 0n,
};

export const nftFlow: FlowDefinition = {
  name: "nft",
  title: "NFT collection: launch, mint, transfer, offer, buy, bid",
  participants: ["user"],
  addresses: ["collection", "admin", "nft", "offer 1", "offer 2", "bid"],
  contracts: {
    ...collectionContracts("Collection"),
    "offer 1": {
      contract: "NonFungibleTokenOfferContract",
      address: "offer 1",
    },
    "offer 2": {
      contract: "NonFungibleTokenOfferContract",
      address: "offer 2",
    },
    bid: { contract: "NFTBid", address: "bid" },
  },
  steps: [
    launchCollection,
    mintNft("user"),
    {
      name: "bid",
      sender: PAYER,
      pays: ACCOUNT_FEE + BID_DEPOSIT,
      signers: ["bid"],
      deploys: ["bid"],
      async build(flow, tx) {
        const bids = await OffChainList.create({
          list: [
            {
              key: Poseidon.hashPacked(NFTAddress, nftAddress(flow)),
              value: new Bid({
                price: UInt64.from(PRICE),
                points: BID_POINTS,
              }).pack(),
            },
          ],
          name: "bids",
          pin: false,
        });
        // One file has both lists. Only the user can sell.
        const { whitelist } = await Whitelist.create({
          list: [{ address: flow.address("user"), amount: UInt64.from(PRICE) }],
          name: "whitelist",
          json: bids.json,
        });
        const { root, storage } = whitelist.list;
        return transaction(tx, "smoke test: NFT bid", async () => {
          const bid = new NFTBid(flow.address("bid"));
          await bid.deploy();
          await bid.initialize(
            UInt64.from(BID_DEPOSIT),
            BID_POINTS,
            root,
            bids.list.root,
            storage
          );
        });
      },
      check: (flow) =>
        assert.strictEqual(flow.balance("bid"), BID_DEPOSIT, "bid balance"),
    },
    offer("offer 1", "user", ["mint"]),
    {
      // An offer has no method for it: the owner takes back the approval
      name: "withdraw offer 1",
      sender: "user",
      pays: 0n,
      build: (flow, tx) =>
        nftTransaction(flow, tx, {
          txType: "nft:approve",
          nftApproveParams: {},
        }),
      check: (flow) => assertApproved(flow, undefined),
    },
    transferNft({ name: "transfer", from: "user", to: PAYER, after: [] }),
    offer("offer 2", PAYER, ["transfer"]),
    {
      name: "buy",
      sender: "user",
      after: ["sell with offer 2"],
      pays: PRICE,
      receives: { [PAYER]: PRICE },
      build: (flow, tx) =>
        nftTransaction(flow, tx, {
          txType: "nft:buy",
          nftBuyParams: { price: Number(PRICE) / 1e9 },
        }),
      check: (flow) => assertOwner(flow, "user"),
    },
    {
      name: "sell to the bid",
      sender: "user",
      after: ["bid"],
      pays: 0n,
      receives: { user: PRICE },
      build: (flow, tx) =>
        transaction(tx, "smoke test: sell to bid", () =>
          new NFTBid(flow.address("bid")).sell(
            nftAddress(flow),
            UInt64.from(PRICE)
          )
        ),
      check: (flow) => assertOwner(flow, PAYER),
    },
    {
      ...withdrawBid,
      after: ["sell to the bid"],
      pays: 0n,
      receives: { [PAYER]: BID_DEPOSIT - PRICE },
    },
  ],
  cleanup: [returnBid],
};
