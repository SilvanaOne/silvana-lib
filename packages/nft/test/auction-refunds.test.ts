import { before, describe, it } from "node:test";
import assert from "node:assert";
import {
  AccountUpdate,
  Bool,
  Field,
  Mina,
  Permissions,
  Poseidon,
  PublicKey,
  UInt32,
  UInt64,
} from "o1js";
import {
  Auction,
  AuctionRefund,
  AuctionRefundEvent,
  AuctionRefunds,
} from "../src/index.js";
import { rejects, send, submit } from "../../../test/local-chain.js";
import {
  alice,
  auctioneer,
  balanceOf,
  bob,
  carol,
  compileAuction,
  hostile,
  mina,
  owner,
  startAuction,
  StartedAuction,
  stranger,
} from "./helpers/auction.js";

/** With `receive: impossible()` nobody can pay to this account, so nobody can return its deposit. */
const setReceivePermission = (
  account: Mina.TestPublicKey,
  receive: Permissions["receive"]
) =>
  send(account, [], async () => {
    AccountUpdate.createSigned(account).account.permissions.set({
      ...Permissions.initial(),
      receive,
    });
  });

describe("Auction: bids and refunds", () => {
  before(compileAuction);

  describe("bids", () => {
    it("should return the deposit of the previous bidder at once", async () => {
      const { address, bid } = await startAuction();
      await bid(alice, 10);
      const balance = balanceOf(alice);
      await bid(bob, 20);
      assert.strictEqual(balanceOf(alice), balance + mina(10));
      assert.strictEqual(balanceOf(address), mina(20));
    });

    it("should reject a bid for the empty address", async () => {
      const { auction } = await startAuction();
      await rejects(
        send(alice, [], async () => {
          await auction.bid(UInt64.from(mina(10)), PublicKey.empty());
        }),
        "Bidder is empty"
      );
    });

    it("should not be blocked by a bidder that cannot receive payments", async () => {
      const { address, refunds, bid, bidWithDeferredRefund, claimRefund } =
        await startAuction();
      await bid(hostile, 10);
      await setReceivePermission(hostile, Permissions.impossible());
      await rejects(bid(bob, 20), "Update_not_permitted_balance");

      await bidWithDeferredRefund(bob, 20);
      assert.strictEqual(balanceOf(address), mina(30));
      assert.strictEqual(refunds.find(hostile).length, 1);

      // the next bid returns the deposit directly again
      const balance = balanceOf(bob);
      await bid(carol, 30);
      assert.strictEqual(balanceOf(bob), balance + mina(20));

      await rejects(
        claimRefund(stranger, hostile),
        "Update_not_permitted_balance"
      );
      await setReceivePermission(hostile, Permissions.none());
      const hostileBalance = balanceOf(hostile);
      await claimRefund(stranger, hostile);
      assert.strictEqual(balanceOf(hostile), hostileBalance + mina(10));
      assert.strictEqual(balanceOf(address), mina(30));
    });
  });

  describe("deferred refunds", () => {
    let started: StartedAuction;

    before(async () => {
      started = await startAuction();
      await started.bid(alice, 10);
      await started.bidWithDeferredRefund(bob, 20);
      await started.bidWithDeferredRefund(alice, 30);
      await started.bidWithDeferredRefund(carol, 40);
    });

    it("should keep all the deposits", () => {
      const { refunds } = started;
      assert.strictEqual(refunds.count, 3);
      assert.deepStrictEqual(
        refunds.find(alice).map(({ index }) => index),
        [0, 2]
      );
      assert.strictEqual(balanceOf(started.address), mina(10 + 20 + 30 + 40));
    });

    it("should be rebuilt from the events", async () => {
      const { auction, refunds } = started;
      const events = await auction.fetchEvents();
      const rebuilt = AuctionRefunds.fromEvents(events);
      rebuilt.assertCovered(auction);
      const { root, paidRoot } = rebuilt;
      assert.deepStrictEqual(root, auction.refundsRoot.get());

      // events that did not change the state of the auction
      const { index, refund } = refunds.find(bob)[0];
      const claim = {
        ...events[0],
        type: "claimRefund",
        event: {
          ...events[0].event,
          data: { index: Field(index), ...refund } as any,
        },
      };
      const failed = {
        ...claim,
        event: {
          ...claim.event,
          transactionInfo: {
            ...claim.event.transactionInfo,
            transactionStatus: "failed",
          },
        },
      };
      const orphaned = { ...claim, chainStatus: "orphaned" };
      const paidRootWith = (event: typeof claim) =>
        AuctionRefunds.fromEvents([...events, event]).paidRoot;
      assert.deepStrictEqual(paidRootWith(failed), paidRoot);
      assert.deepStrictEqual(paidRootWith(orphaned), paidRoot);
      assert.notDeepStrictEqual(paidRootWith(claim), paidRoot);
    });

    it("should reject a refund with another amount or bidder", async () => {
      const { refunds } = started;
      const witness = refunds.getWitness(1);
      const paidWitness = refunds.getPaidWitness(1);
      for (const refund of [
        { bidder: bob, amount: UInt64.from(mina(21)) },
        { bidder: stranger, amount: UInt64.from(mina(20)) },
      ])
        await rejects(
          send(stranger, [], () =>
            started.auction.claimRefund(
              new AuctionRefund(refund),
              witness,
              paidWitness
            )
          ),
          "Refund not found"
        );
    });

    it("should reject the deposit of the leading bidder", async () => {
      const { refunds } = started;
      await rejects(
        send(carol, [], () =>
          started.auction.claimRefund(
            new AuctionRefund({
              bidder: carol,
              amount: UInt64.from(mina(40)),
            }),
            refunds.getWitness(refunds.count),
            refunds.getPaidWitness(refunds.count)
          )
        ),
        "Refund not found"
      );
    });

    it("should reject a wrong place in the tree", async () => {
      const { refunds } = started;
      const bidAt = (index: number, tree = refunds) =>
        send(stranger, [], async () => {
          await started.auction.bidWithDeferredRefund(
            UInt64.from(mina(50)),
            stranger,
            tree.getWitness(index)
          );
        });
      // it would overwrite the refund of bob
      await rejects(bidAt(1), "Wrong index of the refund");
      await rejects(bidAt(refunds.count + 1), "Wrong index of the refund");
      await rejects(
        bidAt(refunds.count, new AuctionRefunds()),
        "Wrong tree of the refunds"
      );
    });

    it("should pay every refund once", async () => {
      const { refunds } = started;
      const [{ index, refund }] = refunds.find(bob);
      const claimWith = (paidWitness: ReturnType<typeof refunds.getWitness>) =>
        send(bob, [], () =>
          started.auction.claimRefund(
            refund,
            refunds.getWitness(index),
            paidWitness
          )
        );
      // the mark of another refund
      await rejects(
        claimWith(refunds.getPaidWitness(2)),
        "Wrong index of the refund"
      );
      const oldWitness = refunds.getPaidWitness(index);
      const balance = balanceOf(bob);
      await started.claimRefund(stranger, bob);
      assert.strictEqual(balanceOf(bob), balance + mina(20));
      assert.deepStrictEqual(refunds.find(bob), []);
      for (const witness of [oldWitness, refunds.getPaidWitness(index)])
        await rejects(claimWith(witness), "Refund is already paid");
      refunds.assertCovered(started.auction);
    });

    it("should not cancel the bids of others with a claim", async () => {
      const { auction, address, refunds, bid, bidWithDeferredRefund } =
        await startAuction();
      await bid(hostile, 10);
      await bidWithDeferredRefund(hostile, 20);
      const [{ index, refund }] = refunds.find(hostile);
      const nextBid = await Mina.transaction(
        { sender: bob, fee: 100_000_000 },
        async () => {
          await auction.bidWithDeferredRefund(
            UInt64.from(mina(30)),
            bob,
            refunds.getWitness(refunds.count)
          );
        }
      );
      await send(hostile, [], () =>
        auction.claimRefund(
          refund,
          refunds.getWitness(index),
          refunds.getPaidWitness(index)
        )
      );
      await submit(nextBid, [bob.key]);
      assert.strictEqual(balanceOf(address), mina(20 + 30));
    });

    it("should pay the refunds after the sale too", async () => {
      const { auction, address, step, claimRefund, finish } = started;
      finish();
      await claimRefund(alice, alice);
      await step(auctioneer, () => auction.settleAuction());
      await step(stranger, () => auction.settlePayment());
      // the auction owes nothing else now
      await step(stranger, () => auction.settleAuctioneerPayment());
      await claimRefund(alice, alice);
      assert.strictEqual(balanceOf(address), 0n);
    });

    it("should pay the refunds after the deposit is withdrawn too", async () => {
      const { auction, address, ...started } = await startAuction();
      await started.bid(alice, 10);
      await started.bidWithDeferredRefund(bob, 20);
      started.finishWithdrawPeriod();
      await started.step(stranger, () => auction.withdraw());
      await started.claimRefund(stranger, alice);
      assert.strictEqual(balanceOf(address), 0n);
    });

    it("should reject the first bid with a deferred refund", async () => {
      const { bidWithDeferredRefund } = await startAuction();
      await rejects(bidWithDeferredRefund(alice, 10), "No previous bidder");
    });
  });

  describe("false state of a dishonest deployer", () => {
    const createFalseRefunds = (amount = mina(10)) => {
      const refund = new AuctionRefund({
        bidder: hostile,
        amount: UInt64.from(amount),
      });
      const tree = new AuctionRefunds();
      tree.set(0, refund);
      return { refund, tree };
    };

    const firstBidIsRejected = async (
      falseState: Parameters<typeof startAuction>[0] & {},
      reason: string
    ) => {
      const { auction } = await startAuction(falseState);
      await rejects(
        send(alice, [], async () => {
          await auction.bid(UInt64.from(mina(10)), alice);
        }),
        reason
      );
    };

    it("should reject the first bid when the refunds are not empty", async () => {
      const { tree } = createFalseRefunds();
      tree.setPaid(0);
      await firstBidIsRejected(
        { falseState: ({ refundsRoot }) => refundsRoot.set(tree.root) },
        '"Account_app_state_precondition_unsatisfied",8'
      );
      await firstBidIsRejected(
        { falseState: ({ refundsCount }) => refundsCount.set(Field(2 ** 19)) },
        '"Account_app_state_precondition_unsatisfied",9'
      );
      await firstBidIsRejected(
        {
          falseState: ({ paidRefundsRoot }) =>
            paidRefundsRoot.set(tree.paidRoot),
        },
        '"Account_app_state_precondition_unsatisfied",10'
      );
    });

    /** The contract rejects the first bid, and the owner of the NFT can see it before. */
    const termsAreRejected = async (
      changed: Partial<Auction>,
      reason: string
    ) => {
      const { auction } = await startAuction({
        falseState: (_, data) => {
          Object.assign(data, changed);
        },
      });
      const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
      assert.throws(() => refunds.assertCovered(auction), new RegExp(reason));
      await rejects(
        send(alice, [], async () => {
          await auction.bid(UInt64.from(mina(10)), alice);
        }),
        reason
      );
    };

    it("should reject bids when the deposits could never be returned", async () => {
      const saleFee = UInt32.from(100_001);
      await termsAreRejected({ saleFee }, "Sale fee is too high");
      const withdrawPeriod = UInt32.MAXINT();
      await termsAreRejected({ withdrawPeriod }, "rangeCheck32");
      await rejects(startAuction({ withdrawPeriod }), "rangeCheck32");
    });

    it("should not lock a deposit for a long time", async () => {
      const withdrawPeriod = UInt32.from(20_001);
      const reason = "Withdraw period is too long";
      await termsAreRejected({ withdrawPeriod }, reason);
      await rejects(startAuction({ withdrawPeriod }), reason);
      // bids are open during the last 60,000 slots
      await firstBidIsRejected(
        {
          falseState: (_, data) => {
            data.auctionEndTime = data.auctionEndTime.add(60_000);
          },
        },
        "Protocol_state_precondition_unsatisfied"
      );
    });

    it("should reject terms with which the NFT could not be sold", async () => {
      const expected: [Partial<Auction>, string][] = [
        // the leading bidder could withdraw in the last slot of the auction, or in the first slot after it
        [{ withdrawPeriod: UInt32.zero }, "Withdraw period is too short"],
        [{ withdrawPeriod: UInt32.one }, "Withdraw period is too short"],
        // the minimum price is 1 MINA and the sale fee is 5%
        [
          { transferFee: UInt64.from(mina(1) / 20n + 1n) },
          "Sale fee of the minimum price is less than the transfer fee",
        ],
      ];
      for (const [terms, reason] of expected)
        await termsAreRejected(terms, reason);
      await rejects(
        startAuction({ withdrawPeriod: UInt32.one }),
        "Withdraw period is too short"
      );
    });

    it("should not pay a false refund from the deposit of the leading bidder", async () => {
      // the whole deposit, and the smallest part of it
      for (const amount of [mina(10), 1n]) {
        const { refund, tree } = createFalseRefunds(amount);
        const { auction, address } = await startAuction({
          falseState: ({ refundsRoot, refundsCount }, data) => {
            refundsRoot.set(tree.root);
            refundsCount.set(Field(1));
            data.bidder = hostile;
          },
        });
        // the bidder can see it: the events do not lead to this tree
        const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
        assert.throws(() => refunds.assertCovered(auction), {
          message: "The refunds of the auction do not match its events",
        });
        await send(alice, [], async () => {
          await auction.bid(UInt64.from(mina(10)), alice);
        });
        assert.strictEqual(balanceOf(address), mina(10));
        await rejects(
          send(hostile, [], () =>
            auction.claimRefund(
              refund,
              tree.getWitness(0),
              tree.getPaidWitness(0)
            )
          ),
          "balance"
        );
      }
    });

    type FalseRefunds = [index: number, refund: AuctionRefund][];
    /** The state and the events contain refunds that nobody has paid for. */
    const startWithFalseRefunds = async (
      refunds: FalseRefunds,
      announced: FalseRefunds = refunds
    ) => {
      const tree = new AuctionRefunds();
      for (const [index, refund] of refunds) tree.set(index, refund);
      const { auction } = await startAuction({
        falseState: (deployment, data) => {
          deployment.refundsRoot.set(tree.root);
          deployment.refundsCount.set(Field(tree.count));
          data.bidder = hostile;
          for (const [index, refund] of announced)
            deployment.emitEvent(
              "deferRefund",
              new AuctionRefundEvent({ index: Field(index), ...refund })
            );
        },
      });
      const check = async () =>
        AuctionRefunds.fromEvents(await auction.fetchEvents()).assertCovered(
          auction
        );
      return { auction, check };
    };
    const falseRefund = (amount: bigint) => createFalseRefunds(amount).refund;
    const WRONG_EVENTS = "The refunds of the auction do not match its events";
    const NOT_DEPOSITS =
      "The refunds of the auction are not deposits of its bids";

    it("should show false refunds, even if the deployer emits their events", async () => {
      const { auction, check } = await startWithFalseRefunds([
        [0, falseRefund(mina(10))],
      ]);
      await rejects(check(), NOT_DEPOSITS);
      // a real bid that is high enough does not hide it
      await send(hostile, [], async () => {
        await auction.bid(UInt64.from(mina(11)), hostile);
      });
      await rejects(
        check(),
        "The auction does not have enough MINA for its refunds"
      );
    });

    it("should show an event with a smaller amount than the false refund", async () => {
      const refund = falseRefund(mina(10));
      const { check } = await startWithFalseRefunds(
        [[0, refund]],
        [[0, falseRefund(0n)]]
      );
      await rejects(check(), WRONG_EVENTS);

      // The hash of a refund contains isOdd * 2^64 + amount. With an isOdd that is not a boolean,
      // an event with the amount 0 has the hash of the false refund.
      const isOdd = hostile.isOdd
        .toField()
        .add(refund.amount.value.div(Field(2n ** 64n)));
      const forged = {
        bidder: { x: hostile.x, isOdd: Bool.Unsafe.fromField(isOdd) },
        amount: UInt64.zero,
      } as unknown as AuctionRefund;
      assert.deepStrictEqual(
        Poseidon.hashPacked(AuctionRefund, forged),
        refund.hash()
      );
      const { check: checkForged } = await startWithFalseRefunds(
        [[0, refund]],
        [[0, forged]]
      );
      await rejects(checkForged(), "assertBool");
    });

    it("should show refunds that cannot come from bids", async () => {
      // They would cost the deployer nothing, but could fill the tree, so that no deposit can be deferred any more,
      // or be used to cancel the claims of others.
      const wrong: FalseRefunds[] = [
        [[0, falseRefund(0n)]],
        [[2 ** 19 - 1, falseRefund(1n)]],
        [
          [0, falseRefund(1000n)],
          [1, falseRefund(1010n)], // the next bid is at least 1011
        ],
      ];
      for (const refunds of wrong) {
        const { auction, check } = await startWithFalseRefunds(refunds);
        await send(hostile, [], async () => {
          await auction.bid(UInt64.from(mina(1)), hostile);
        });
        await rejects(check(), NOT_DEPOSITS);
      }
    });

    it("should show a state without events", async () => {
      const paid = new AuctionRefunds();
      paid.setPaid(0);
      const falseStates: NonNullable<
        Parameters<typeof startAuction>[0]
      >["falseState"][] = [
        ({ paidRefundsRoot }) => paidRefundsRoot.set(paid.paidRoot),
        ({ refundsCount }) => refundsCount.set(Field(2 ** 19)),
      ];
      for (const falseState of falseStates) {
        const { auction } = await startAuction({
          falseState: (deployment, data) => {
            falseState!(deployment, data);
            data.bidder = hostile;
          },
        });
        const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
        assert.throws(() => refunds.assertCovered(auction), {
          message: WRONG_EVENTS,
        });
      }
    });

    it("should show a leading deposit without a bidder, and a bidder without a deposit", async () => {
      const { refund, tree } = createFalseRefunds(0n);
      const falseStates: NonNullable<
        Parameters<typeof startAuction>[0]
      >["falseState"][] = [
        // bid() returns the deposit to nobody, so only a bidder that takes it can bid
        ({ bidAmount }) => bidAmount.set(UInt64.from(1)),
        // the next deferred refund would be 0, and the check would fail for good
        (_, data) => {
          data.bidder = hostile;
        },
        // the first bid would always fail
        (deployment) => {
          deployment.refundsRoot.set(tree.root);
          deployment.refundsCount.set(Field(1));
          deployment.emitEvent(
            "deferRefund",
            new AuctionRefundEvent({ index: Field(0), ...refund })
          );
        },
      ];
      for (const falseState of falseStates) {
        const { auction } = await startAuction({ falseState });
        const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
        assert.throws(() => refunds.assertCovered(auction), {
          message: NOT_DEPOSITS,
        });
      }
    });

    it("should show an auction that is finished before the first bid", async () => {
      // the hostile leading bidder would get the NFT, because nobody else can bid
      const falseStates: NonNullable<
        Parameters<typeof startAuction>[0]
      >["falseState"][] = [
        ({ settled }) => settled.set(Bool(true)),
        ({ settled }) => settled.set(Bool.Unsafe.fromField(Field(2))),
      ];
      for (const flag of [
        "isOwnerPaid",
        "isAuctioneerPaid",
        "isNFTtransferred",
        "isNFTwithdrawn",
        "isBidWithdrawn",
      ] as const)
        falseStates.push((_, data) => {
          data[flag] = Bool(true);
        });
      for (const falseState of falseStates) {
        const { auction } = await startAuction({ falseState });
        const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
        assert.throws(() => refunds.assertCovered(auction), {
          message: "The auction is already finished",
        });
      }
    });

    it("should not sell the NFT to a false bidder without a deposit", async () => {
      // no real key has x = 0, but this is not PublicKey.empty()
      const nobody = PublicKey.from({ x: Field(0), isOdd: Bool(true) });
      const { auction, finish } = await startAuction({
        falseState: (_, data) => {
          data.minimumPrice = UInt64.zero;
          data.bidder = nobody;
        },
      });
      finish();
      await rejects(
        send(stranger, [], () => auction.settleAuction()),
        "No bidder"
      );
    });

    it("should show a balance that is locked", async () => {
      const { refund, tree } = createFalseRefunds();
      // the deployer pays for the false refund, but the auction can never pay out the last 10 MINA
      const { auction, address, finishWithdrawPeriod } = await startAuction({
        falseState: (deployment, data) => {
          deployment.refundsRoot.set(tree.root);
          deployment.refundsCount.set(Field(1));
          data.bidder = hostile;
          deployment.emitEvent(
            "deferRefund",
            new AuctionRefundEvent({ index: Field(0), ...refund })
          );
          deployment.balance.addInPlace(refund.amount);
          AccountUpdate.createSigned(owner).balance.subInPlace(refund.amount);
          deployment.account.timing.set({
            initialMinimumBalance: refund.amount,
            cliffTime: UInt32.MAXINT(),
            cliffAmount: UInt64.zero,
            vestingPeriod: UInt32.one,
            vestingIncrement: UInt64.zero,
          });
        },
      });
      assert.strictEqual(balanceOf(address), mina(10));
      const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
      assert.throws(() => refunds.assertCovered(auction), {
        message: "A part of the balance of the auction is locked",
      });

      // what would happen: the deployer gets the MINA back, and the deposit of the bidder stays locked
      await send(alice, [], async () => {
        await auction.bid(UInt64.from(mina(10)), alice);
      });
      await send(hostile, [], () =>
        auction.claimRefund(refund, tree.getWitness(0), tree.getPaidWitness(0))
      );
      finishWithdrawPeriod();
      await rejects(
        send(alice, [], () => auction.withdraw()),
        "Source_minimum_balance_violation"
      );
    });

    it("should show a refund that is marked as paid before it exists", async () => {
      const { refund } = createFalseRefunds();
      const marked = new AuctionRefunds();
      marked.setPaid(1);
      const { auction } = await startAuction({
        falseState: (deployment, data) => {
          deployment.paidRefundsRoot.set(marked.paidRoot);
          data.bidder = hostile;
          deployment.emitEvent(
            "claimRefund",
            new AuctionRefundEvent({ index: Field(1), ...refund })
          );
        },
      });
      const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
      assert.deepStrictEqual(refunds.paidRoot, auction.paidRefundsRoot.get());
      assert.throws(() => refunds.assertCovered(auction), {
        message: "The refunds of the auction do not match its events",
      });
    });

    it("should reject bids when the state says that somebody is already paid", async () => {
      for (const flag of [
        "isOwnerPaid",
        "isAuctioneerPaid",
        "isNFTtransferred",
        "isNFTwithdrawn",
        "isBidWithdrawn",
      ] as const) {
        const { auction } = await startAuction({
          falseState: (_, data) => {
            data[flag] = Bool(true);
          },
        });
        await rejects(
          send(alice, [], async () => {
            await auction.bid(UInt64.from(mina(10)), alice);
          }),
          "Auction already finished"
        );
      }
    });
  });
});
