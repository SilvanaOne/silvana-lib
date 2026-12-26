// An auction of an NFT, with a direct and a deferred refund. packages/abi has no builders for auctions.
import assert from "node:assert";
import { AccountUpdate, Mina, UInt32, UInt64 } from "o1js";
import {
  Auction as AuctionData,
  AuctionRefund,
  AuctionRefunds,
} from "@silvana-one/nft";
import { Auction } from "../contracts.js";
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
  assertOwner,
  collectionContracts,
  launchCollection,
  mintNft,
  transferNft,
} from "./collection.js";

const FIRST_BID = MINA;
const SECOND_BID = 2n * MINA;
const LAST_BID = 3n * MINA;
const SALE_FEE = 10_000n; // 10%
const AUCTIONEER_PAYMENT = (LAST_BID * SALE_FEE) / 100_000n;
const OWNER_PAYMENT = LAST_BID - AUCTIONEER_PAYMENT;
/** Slots, the minimum. If nobody settles the auction, the deposit can be returned after it. */
const WITHDRAW_PERIOD = 2;
/** A bid that is sent later than so many slots before the end can be too late. */
const LAST_SLOTS = 3;

const contract = (flow: FlowContext) => new Auction(flow.address("auction"));
const dataOf = (flow: FlowContext) =>
  AuctionData.unpack(contract(flow).auctionData.get());
const endOf = (flow: FlowContext) =>
  Number(dataOf(flow).auctionEndTime.toBigint());

/** Rebuilds the trees of the refunds from the events, as the bidders have to do. */
async function readRefunds(flow: FlowContext): Promise<AuctionRefunds> {
  const auction = contract(flow);
  const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
  // the archive node can be behind the Mina node
  assert(
    refunds.root.equals(auction.refundsRoot.get()).toBoolean() &&
      refunds.paidRoot.equals(auction.paidRefundsRoot.get()).toBoolean(),
    "The events do not have all the refunds of the auction"
  );
  return refunds;
}

/** Checks the auction as every bidder should do. */
async function checkBeforeBid(flow: FlowContext): Promise<AuctionRefunds> {
  const slotsLeft = endOf(flow) - (await flow.chain.currentSlot());
  if (slotsLeft < LAST_SLOTS)
    throw new Error(
      `The auction ends in ${slotsLeft} slots, too late for a bid. Use a larger --auction-minutes`
    );
  const refunds = await readRefunds(flow);
  refunds.assertCovered(contract(flow));
  return refunds;
}

const assertBid = (flow: FlowContext, bidder: string, amount: bigint) => {
  assert.strictEqual(
    dataOf(flow).bidder.toBase58(),
    flow.base58(bidder),
    "bidder"
  );
  assert.strictEqual(
    contract(flow).bidAmount.get().toBigInt(),
    amount,
    "bid amount"
  );
};

const claimRefund = {
  name: "claim the refund",
  build: async (flow, tx) => {
    const refunds = await readRefunds(flow);
    const [{ index, refund }] = refunds.find(flow.address("bidder 2"));
    return transaction(tx, "smoke test: claim refund", () =>
      contract(flow).claimRefund(
        refund,
        refunds.getWitness(index),
        refunds.getPaidWitness(index)
      )
    );
  },
  check: async (flow) => {
    const refunds = await readRefunds(flow);
    assert.strictEqual(refunds.count, 1, "number of refunds");
    assert.deepStrictEqual(refunds.find(flow.address("bidder 2")), []);
  },
} satisfies Partial<Step>;

const settlePayment = {
  name: "pay the owner",
  build: (flow, tx) =>
    transaction(tx, "smoke test: settle payment", () =>
      contract(flow).settlePayment()
    ),
  check: (flow) => assert(dataOf(flow).isOwnerPaid.toBoolean()),
} satisfies Partial<Step>;

const settleAuctioneerPayment = {
  name: "pay the auctioneer",
  build: (flow, tx) =>
    transaction(tx, "smoke test: auctioneer payment", () =>
      contract(flow).settleAuctioneerPayment()
    ),
  check: (flow) => {
    assert(dataOf(flow).isAuctioneerPaid.toBoolean());
    assert.strictEqual(flow.balance("auction"), 0n, "auction balance");
  },
} satisfies Partial<Step>;

const isDeployed = (flow: FlowContext) =>
  Mina.hasAccount(flow.address("auction"));
const isSold = (flow: FlowContext) =>
  isDeployed(flow) && dataOf(flow).isNFTtransferred.toBoolean();

/** Anyone can send these transactions, so the payer does it. */
const cleanup: CleanupStep[] = [
  {
    ...claimRefund,
    sender: PAYER,
    needed: async (flow) =>
      isDeployed(flow) &&
      (await readRefunds(flow)).find(flow.address("bidder 2")).length > 0,
  },
  {
    ...settlePayment,
    sender: PAYER,
    needed: (flow) => isSold(flow) && !dataOf(flow).isOwnerPaid.toBoolean(),
  },
  {
    ...settleAuctioneerPayment,
    sender: PAYER,
    needed: (flow) =>
      isSold(flow) && !dataOf(flow).isAuctioneerPaid.toBoolean(),
  },
  {
    // The NFT is not sold: the last bidder gets the deposit back after the withdraw period
    name: "withdraw the deposit",
    sender: PAYER,
    needed: (flow) => isDeployed(flow) && flow.balance("auction") > 0n,
    slot: (flow) => endOf(flow) + WITHDRAW_PERIOD,
    build: (flow, tx) =>
      transaction(tx, "smoke test: withdraw deposit", () =>
        contract(flow).withdraw()
      ),
    check: (flow) => assert(dataOf(flow).isBidWithdrawn.toBoolean()),
  },
];

export const auctionFlow: FlowDefinition = {
  name: "auction",
  title: "NFT auction: start, bid, outbid, refund, settle",
  participants: ["bidder 1", "bidder 2"],
  addresses: ["collection", "admin", "nft", "auction"],
  contracts: {
    ...collectionContracts("AuctionCollection"),
    auction: { contract: "Auction", address: "auction" },
  },
  steps: [
    launchCollection,
    mintNft(PAYER),
    {
      // The payer owns the NFT. Anyone can deploy the auction, so the payer can mint at the same time.
      name: "start the auction",
      sender: "bidder 1",
      after: ["launch"],
      pays: ACCOUNT_FEE,
      signers: ["auction"],
      deploys: ["auction"],
      async build(flow, tx) {
        const slots = Math.ceil(
          (flow.auctionMinutes * 60_000) / flow.chain.slotTime
        );
        const end = (await flow.chain.currentSlot()) + slots;
        return transaction(tx, "smoke test: auction", async () => {
          const auction = new Auction(flow.address("auction"));
          AccountUpdate.fundNewAccount(tx.sender);
          await auction.deploy({
            minimumPrice: UInt64.from(FIRST_BID),
            auctionEndTime: UInt32.from(end),
            collection: flow.address("collection"),
            nft: flow.address("nft"),
            owner: flow.address(PAYER),
            auctioneer: flow.address("bidder 2"),
            transferFee: UInt64.zero,
            saleFee: UInt32.from(SALE_FEE),
            withdrawPeriod: UInt32.from(WITHDRAW_PERIOD),
          });
        });
      },
      check: async (flow) =>
        (await readRefunds(flow)).assertCovered(contract(flow)),
    },
    transferNft({
      name: "give the NFT to the auction",
      from: PAYER,
      to: "auction",
      after: ["start the auction"],
    }),
    {
      name: "first bid",
      sender: "bidder 1",
      pays: FIRST_BID,
      async build(flow, tx) {
        await checkBeforeBid(flow);
        return transaction(tx, "smoke test: first bid", async () => {
          await contract(flow).bid(UInt64.from(FIRST_BID), tx.sender);
        });
      },
      check: (flow) => {
        assertBid(flow, "bidder 1", FIRST_BID);
        assert.strictEqual(flow.balance("auction"), FIRST_BID);
      },
    },
    {
      // bid() returns the deposit of the first bidder in the same transaction
      name: "outbid with a direct refund",
      sender: "bidder 2",
      after: ["first bid"],
      pays: SECOND_BID,
      receives: { "bidder 1": FIRST_BID },
      async build(flow, tx) {
        await checkBeforeBid(flow);
        return transaction(tx, "smoke test: outbid", async () => {
          await contract(flow).bid(UInt64.from(SECOND_BID), tx.sender);
        });
      },
      check: (flow) => {
        assertBid(flow, "bidder 2", SECOND_BID);
        assert.strictEqual(flow.balance("auction"), SECOND_BID);
      },
    },
    {
      // the auction keeps the deposit of the second bidder
      name: "outbid with a deferred refund",
      sender: "bidder 1",
      after: ["outbid with a direct refund"],
      pays: LAST_BID,
      async build(flow, tx) {
        const refunds = await checkBeforeBid(flow);
        const witness = refunds.getWitness(refunds.count);
        return transaction(tx, "smoke test: deferred refund", async () => {
          await contract(flow).bidWithDeferredRefund(
            UInt64.from(LAST_BID),
            tx.sender,
            witness
          );
        });
      },
      check: async (flow) => {
        assertBid(flow, "bidder 1", LAST_BID);
        assert.strictEqual(flow.balance("auction"), SECOND_BID + LAST_BID);
        const [{ refund }] = (await readRefunds(flow)).find(
          flow.address("bidder 2")
        );
        const expected = new AuctionRefund({
          bidder: flow.address("bidder 2"),
          amount: UInt64.from(SECOND_BID),
        });
        assert.deepStrictEqual(refund.hash(), expected.hash());
      },
    },
    {
      ...claimRefund,
      sender: "bidder 2",
      after: ["outbid with a deferred refund"],
      pays: 0n,
      receives: { "bidder 2": SECOND_BID },
    },
    {
      name: "settle the auction",
      sender: "bidder 1",
      after: ["claim the refund", "give the NFT to the auction"],
      pays: 0n,
      slot: (flow) => endOf(flow) + 1,
      build: (flow, tx) =>
        transaction(tx, "smoke test: settle auction", () =>
          contract(flow).settleAuction()
        ),
      check: (flow) => assertOwner(flow, "bidder 1"),
    },
    {
      ...settlePayment,
      sender: PAYER,
      after: ["settle the auction"],
      pays: 0n,
      receives: { [PAYER]: OWNER_PAYMENT },
    },
    {
      ...settleAuctioneerPayment,
      sender: "bidder 2",
      after: ["pay the owner"],
      pays: 0n,
      receives: { "bidder 2": AUCTIONEER_PAYMENT },
    },
  ],
  cleanup,
};
