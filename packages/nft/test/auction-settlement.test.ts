import { before, describe, it } from "node:test";
import assert from "node:assert";
import { Field, PublicKey, UInt64 } from "o1js";
import {
  NFTTransactionContext,
  TransferByProofParams,
  UInt64Option,
} from "../src/index.js";
import {
  assertPermissions,
  assertUnusedState,
  rejects,
  send,
} from "../../../test/local-chain.js";
import {
  alice,
  auctioneer,
  balanceOf,
  compileAuction,
  mina,
  owner,
  startAuction,
  StartedAuction,
  stranger,
} from "./helpers/auction.js";

// how the ledger rejects a call of canTransfer() while `settled`, the state field 7, is false
const NOT_SETTLED = '"Account_app_state_precondition_unsatisfied",7';
const WRONG_SLOT = "Protocol_state_precondition_unsatisfied";

describe("Auction: settlement", () => {
  before(compileAuction);

  describe("sale", () => {
    let started: StartedAuction;

    before(async () => {
      started = await startAuction();
      await started.bid(alice, 100);
    });

    it("should have the permissions", () => {
      const { address } = started.auction;
      assertUnusedState(address, 11);
      assertPermissions(address, {
        access: "proof",
        setVerificationKey: "impossible",
        setPermissions: "impossible",
      });
    });

    it("should return its state", async () => {
      let bidAmount: UInt64 | undefined;
      await started.step(stranger, async () => {
        ({ bidAmount } = await started.auction.getAuctionState());
      });
      assert.strictEqual(bidAmount?.toBigInt(), mina(100));
    });

    it("should reject canTransfer() during the auction", async () => {
      await rejects(started.callCanTransfer(true), NOT_SETTLED);
      await rejects(started.callCanTransfer(false), NOT_SETTLED);
    });

    it("should reject canTransfer() without a transfer after the end", async () => {
      started.finish();
      await rejects(started.callCanTransfer(true), NOT_SETTLED);
    });

    it("should reject payments before the NFT is transferred", async () => {
      const { auction } = started;
      await rejects(
        send(owner, [], () => auction.settlePayment()),
        "Auction not settled"
      );
      await rejects(
        send(auctioneer, [], () => auction.settleAuctioneerPayment()),
        "Auction not settled"
      );
    });

    it("should transfer the NFT to the leading bidder", async () => {
      await started.step(stranger, () => started.auction.settleAuction());
      assert.deepStrictEqual(started.nftOwner(), PublicKey.from(alice));
    });

    it("should pay exactly the sale fee to the auctioneer, once", async () => {
      const { auction, step } = started;
      const balance = balanceOf(auctioneer);
      await step(stranger, () => auction.settleAuctioneerPayment());
      assert.strictEqual(balanceOf(auctioneer), balance + mina(5));
      await rejects(
        send(auctioneer, [], () => auction.settleAuctioneerPayment()),
        "Auctioneer is already paid"
      );
    });

    it("should pay the rest to the owner, once", async () => {
      const { auction, address, step } = started;
      const balance = balanceOf(owner);
      await step(stranger, () => auction.settlePayment());
      assert.strictEqual(balanceOf(owner), balance + mina(95));
      assert.strictEqual(balanceOf(address), 0n);
      await rejects(
        send(owner, [], () => auction.settlePayment()),
        "Owner is already paid"
      );
    });

    it("should not return the deposit or the NFT after the sale", async () => {
      const { auction, callCanTransfer, approveAgain, finishWithdrawPeriod } =
        started;
      finishWithdrawPeriod();
      await rejects(
        send(alice, [], () => auction.withdraw()),
        "NFT already transferred"
      );
      await rejects(callCanTransfer(true), "NFT already transferred");
      await rejects(callCanTransfer(false), "NFT already transferred");
      await approveAgain(alice);
      for (const attempt of [
        () => auction.settleAuction(),
        () => auction.withdrawNFT(),
      ])
        await rejects(send(owner, [], attempt), "NFT already transferred");
    });

    it("should sell an NFT that the owner has only approved", async () => {
      const { auction, step, bid, finish, nftOwner } = await startAuction({
        approve: true,
      });
      await bid(alice, 10);
      assert.deepStrictEqual(nftOwner(), PublicKey.from(owner));
      finish();
      await step(auctioneer, () => auction.settleAuction());
      assert.deepStrictEqual(nftOwner(), PublicKey.from(alice));
    });
  });

  describe("no sale", () => {
    /** The former leading bidder and a stranger try to get or to lock the NFT. */
    const checkNFTisSafe = async (
      started: StartedAuction,
      reasons: { sale: string; withdrawal: string }
    ) => {
      const { auction, address, nft, collection, callCanTransfer, nftOwner } =
        started;
      const before = nftOwner();
      await rejects(callCanTransfer(true), reasons.sale);
      await rejects(callCanTransfer(false), reasons.withdrawal);
      const transfer = (sale: boolean) => {
        const params = new TransferByProofParams({
          address: nft,
          from: address,
          to: sale ? alice : owner,
          price: sale
            ? UInt64Option.fromValue(auction.bidAmount.get())
            : UInt64Option.none(),
          context: new NFTTransactionContext({
            custom: [Field(sale ? 1 : 2), Field(0), Field(0)],
          }),
        });
        return send(alice, [], () => collection.transferByProof(params));
      };
      await rejects(transfer(true), reasons.sale);
      await rejects(transfer(false), reasons.withdrawal);
      assert.deepStrictEqual(nftOwner(), before);
    };

    it("should reject both withdrawals before the end of the withdraw period", async () => {
      const { auction, bid, finish } = await startAuction();
      await bid(alice, 10);
      finish();
      for (const attempt of [
        () => auction.withdraw(),
        () => auction.withdrawNFT(),
      ])
        await rejects(send(alice, [], attempt), WRONG_SLOT);
    });

    it("should return the deposit, and then the NFT", async () => {
      const started = await startAuction();
      const { auction, address, step, bid } = started;
      await bid(alice, 10);
      started.finishWithdrawPeriod();

      const balance = balanceOf(alice);
      await step(stranger, () => auction.withdraw());
      assert.strictEqual(balanceOf(alice), balance + mina(10));
      assert.strictEqual(balanceOf(address), 0n);

      await rejects(
        send(alice, [], () => auction.withdraw()),
        "Deposit is already withdrawn"
      );
      await rejects(
        send(alice, [], () => auction.settleAuction()),
        "Deposit is withdrawn"
      );
      await checkNFTisSafe(started, {
        sale: "Deposit is withdrawn",
        withdrawal: NOT_SETTLED,
      });

      await step(stranger, () => auction.withdrawNFT());
      assert.deepStrictEqual(started.nftOwner(), PublicKey.from(owner));
      await started.approveAgain(owner);
      await rejects(
        send(owner, [], () => auction.withdrawNFT()),
        "NFT already withdrawn"
      );
    });

    it("should return the NFT, and then the deposit", async () => {
      const started = await startAuction();
      const { auction, step, bid } = started;
      await bid(alice, 10);
      started.finishWithdrawPeriod();

      await step(stranger, () => auction.withdrawNFT());
      assert.deepStrictEqual(started.nftOwner(), PublicKey.from(owner));
      await started.approveAgain(owner);
      await rejects(
        send(alice, [], () => auction.settleAuction()),
        "NFT already withdrawn"
      );
      await checkNFTisSafe(started, {
        sale: "NFT already withdrawn",
        withdrawal: "NFT already withdrawn",
      });
      await rejects(
        send(owner, [], () => auction.settlePayment()),
        "NFT not transferred"
      );
      await rejects(
        send(auctioneer, [], () => auction.settleAuctioneerPayment()),
        "NFT not transferred"
      );

      const balance = balanceOf(alice);
      await step(alice, () => auction.withdraw());
      assert(balanceOf(alice) > balance);
      await rejects(
        send(alice, [], () => auction.withdraw()),
        "Deposit is already withdrawn"
      );
    });

    it("should return the NFT when there are no bids", async () => {
      const { auction, step, finishWithdrawPeriod, nftOwner } =
        await startAuction();
      finishWithdrawPeriod();
      await rejects(
        send(stranger, [], () => auction.withdraw()),
        "No bidder"
      );
      await step(owner, () => auction.withdrawNFT());
      assert.deepStrictEqual(nftOwner(), PublicKey.from(owner));
    });
  });

  describe("in a collection that requires the approval of every transfer", () => {
    const APPROVAL_REQUIRED = "Transfer approval is required";

    it("should be settled", async () => {
      const { auction, address, bid, step, finish, nftOwner } =
        await startAuction({ requireTransferApproval: true });
      await bid(alice, 100);
      finish();
      await rejects(
        step(auctioneer, () => auction.settleAuction()),
        APPROVAL_REQUIRED
      );
      await step(auctioneer, () => auction.approvedSettleAuction());
      assert.deepStrictEqual(nftOwner(), PublicKey.from(alice));
      await step(stranger, () => auction.settlePayment());
      await step(stranger, () => auction.settleAuctioneerPayment());
      assert.strictEqual(balanceOf(address), 0n);
    });

    it("should return the NFT and the deposit", async () => {
      const { auction, address, bid, step, finishWithdrawPeriod, nftOwner } =
        await startAuction({ requireTransferApproval: true });
      await bid(alice, 100);
      finishWithdrawPeriod();
      await step(stranger, () => auction.withdraw());
      await rejects(
        step(stranger, () => auction.withdrawNFT()),
        APPROVAL_REQUIRED
      );
      await step(stranger, () => auction.approvedWithdrawNFT());
      assert.deepStrictEqual(nftOwner(), PublicKey.from(owner));
      assert.strictEqual(balanceOf(address), 0n);
    });
  });
});
