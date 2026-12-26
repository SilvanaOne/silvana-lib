import {
  AccountUpdate,
  DeployArgs,
  method,
  Permissions,
  PublicKey,
  State,
  state,
  UInt64,
  SmartContract,
  Bool,
  UInt32,
  Field,
  Struct,
  Provable,
  Poseidon,
  MerkleTree,
  MerkleWitness,
  Mina,
} from "o1js";
import {
  UInt64Option,
  TransferEvent,
  NFTCollectionContractConstructor,
  NFTApprovalBase,
  NFTCollectionBase,
  NFTTransactionContext,
  TransferExtendedParams,
  TransferBySignatureParams,
  TransferByProofParams,
} from "../interfaces/index.js";
import { mulDiv } from "../util/index.js";

const MAX_SALE_FEE = 100000;
const MIN_STEP = 10; // 1% to previous bid
/** Bids are open only during these slots before the end. About two months, with slots of 90 seconds. */
const MAX_BIDDING_PERIOD = 60_000;
/** About three weeks, with slots of 90 seconds. */
const MAX_WITHDRAW_PERIOD = 20_000;
const REFUNDS_TREE_HEIGHT = 20; // up to 524,288 deferred refunds
const EMPTY_REFUNDS_ROOT = new MerkleTree(REFUNDS_TREE_HEIGHT).getRoot();
const REFUND_IS_PAID = Field(1);

export class AuctionPacked extends Struct({
  ownerX: Field,
  collectionX: Field,
  nftX: Field,
  auctioneerX: Field,
  bidderX: Field,
  data: Field,
}) {}

export class Auction extends Struct({
  owner: PublicKey,
  collection: PublicKey,
  nft: PublicKey,
  auctioneer: PublicKey,
  bidder: PublicKey,
  minimumPrice: UInt64,
  transferFee: UInt64,
  /** The sale fee percentage (e.g., 1000 = 1%, 100 = 0.1%, 10000 = 10%, 100000 = 100%). */
  saleFee: UInt32,
  auctionEndTime: UInt32,
  withdrawPeriod: UInt32, // in slots
  isOwnerPaid: Bool,
  isNFTtransferred: Bool,
  isNFTwithdrawn: Bool,
  isAuctioneerPaid: Bool,
  /** The leading bidder has got the deposit back, so the NFT cannot be sold. */
  isBidWithdrawn: Bool,
}) {
  pack(): AuctionPacked {
    const data = Field.fromBits([
      ...this.minimumPrice.value.toBits(64),
      ...this.transferFee.value.toBits(64),
      ...this.saleFee.value.toBits(32),
      ...this.auctionEndTime.value.toBits(32),
      ...this.withdrawPeriod.value.toBits(32),
      this.owner.isOdd,
      this.collection.isOdd,
      this.nft.isOdd,
      this.auctioneer.isOdd,
      this.bidder.isOdd,
      this.isOwnerPaid,
      this.isNFTtransferred,
      this.isNFTwithdrawn,
      this.isAuctioneerPaid,
      this.isBidWithdrawn,
    ]);
    return new AuctionPacked({
      ownerX: this.owner.x,
      collectionX: this.collection.x,
      nftX: this.nft.x,
      auctioneerX: this.auctioneer.x,
      bidderX: this.bidder.x,
      data,
    });
  }
  static unpack(packed: AuctionPacked): Auction {
    const bits = packed.data.toBits(64 + 64 + 32 + 32 + 32 + 10);
    const ownerX = packed.ownerX;
    const collectionX = packed.collectionX;
    const nftX = packed.nftX;
    const auctioneerX = packed.auctioneerX;
    const bidderX = packed.bidderX;
    const ownerIsOdd = bits[64 + 64 + 32 + 32 + 32];
    const collectionIsOdd = bits[64 + 64 + 32 + 32 + 32 + 1];
    const nftIsOdd = bits[64 + 64 + 32 + 32 + 32 + 2];
    const auctioneerIsOdd = bits[64 + 64 + 32 + 32 + 32 + 3];
    const bidderIsOdd = bits[64 + 64 + 32 + 32 + 32 + 4];
    const isOwnerPaid = bits[64 + 64 + 32 + 32 + 32 + 5];
    const isNFTtransferred = bits[64 + 64 + 32 + 32 + 32 + 6];
    const isNFTwithdrawn = bits[64 + 64 + 32 + 32 + 32 + 7];
    const isAuctioneerPaid = bits[64 + 64 + 32 + 32 + 32 + 8];
    const isBidWithdrawn = bits[64 + 64 + 32 + 32 + 32 + 9];
    const owner = PublicKey.from({ x: ownerX, isOdd: ownerIsOdd });
    const collection = PublicKey.from({
      x: collectionX,
      isOdd: collectionIsOdd,
    });
    const nft = PublicKey.from({ x: nftX, isOdd: nftIsOdd });
    const auctioneer = PublicKey.from({
      x: auctioneerX,
      isOdd: auctioneerIsOdd,
    });
    const bidder = PublicKey.from({
      x: bidderX,
      isOdd: bidderIsOdd,
    });
    const minimumPrice = UInt64.Unsafe.fromField(
      Field.fromBits(bits.slice(0, 64))
    );
    const transferFee = UInt64.Unsafe.fromField(
      Field.fromBits(bits.slice(64, 64 + 64))
    );
    const saleFee = UInt32.Unsafe.fromField(
      Field.fromBits(bits.slice(64 + 64, 64 + 64 + 32))
    );
    const auctionEndTime = UInt32.Unsafe.fromField(
      Field.fromBits(bits.slice(64 + 64 + 32, 64 + 64 + 32 + 32))
    );
    const withdrawPeriod = UInt32.Unsafe.fromField(
      Field.fromBits(bits.slice(64 + 64 + 32 + 32, 64 + 64 + 32 + 32 + 32))
    );
    return new Auction({
      owner,
      collection,
      nft,
      auctioneer,
      bidder,
      minimumPrice,
      transferFee,
      saleFee,
      auctionEndTime,
      withdrawPeriod,
      isOwnerPaid,
      isNFTtransferred,
      isNFTwithdrawn,
      isAuctioneerPaid,
      isBidWithdrawn,
    });
  }
}

export class AuctionState extends Struct({
  bidAmount: UInt64,
  auction: Auction,
  settled: Bool,
  refundsRoot: Field,
  refundsCount: Field,
  paidRefundsRoot: Field,
}) {}

export interface NonFungibleTokenAuctionContractDeployProps extends Exclude<
  DeployArgs,
  undefined
> {
  /** The minimum price. */
  minimumPrice: UInt64;
  /** The auction end time. */
  auctionEndTime: UInt32;
  /** The collection of the NFT. */
  collection: PublicKey;
  /** The address of the NFT. */
  nft: PublicKey;
  /** The owner of the NFT. */
  owner: PublicKey;
  /** The auctioneer of the NFT. */
  auctioneer: PublicKey;
  /** The transfer fee that the sale will cost: 0 if the creator of the collection sells an NFT that is only approved. */
  transferFee: UInt64;
  /** The sale fee. */
  saleFee: UInt32;
  /** The withdraw period. */
  withdrawPeriod: UInt32;
}

export class AuctionBidEvent extends Struct({
  bidder: PublicKey,
  price: UInt64,
}) {}

/** A transfer of the NFT from the auction, and the collection that makes it. */
export interface AuctionTransfer {
  collection: NFTCollectionBase;
  transferParams: TransferByProofParams;
}

/** The deposit of an outbid bidder that the auction has not returned yet. */
export class AuctionRefund extends Struct({
  bidder: PublicKey,
  amount: UInt64,
}) {
  hash(): Field {
    return Poseidon.hashPacked(AuctionRefund, this);
  }
}

export class AuctionRefundEvent extends Struct({
  /** The place of the refund in the tree. */
  index: Field,
  bidder: PublicKey,
  amount: UInt64,
}) {}

export class AuctionRefundWitness extends MerkleWitness(REFUNDS_TREE_HEIGHT) {}

/**
 * All the deferred refunds of an auction. The contract stores only the roots of two Merkle trees:
 * the refunds, and the marks of those that are paid. So a claim does not change the tree
 * that `bidWithDeferredRefund()` needs, and nobody can cancel the bids of others with claims.
 *
 * To call `bidWithDeferredRefund()` or `claimRefund()`, rebuild the trees with `fromEvents()`.
 * Before any bid, call `assertCovered()`.
 */
export class AuctionRefunds {
  private readonly tree = new MerkleTree(REFUNDS_TREE_HEIGHT);
  private readonly paidTree = new MerkleTree(REFUNDS_TREE_HEIGHT);
  private readonly refunds: AuctionRefund[] = [];
  private readonly paid = new Set<number>();

  /**
   * @param events - All the events of the auction: the result of `auction.fetchEvents()`.
   * An archive node searches at most 10,000 blocks at a time, and without a range only the last ones.
   * For an auction that is older, call `auction.fetchEvents(from, to)` for each part and join the results.
   */
  static fromEvents(
    events: Awaited<ReturnType<SmartContract["fetchEvents"]>>
  ): AuctionRefunds {
    const result = new AuctionRefunds();
    // A failed transaction gets into a block too, but it changes nothing in the auction
    const applied = events.filter(
      ({ chainStatus, event }) =>
        chainStatus !== "orphaned" &&
        event.transactionInfo.transactionStatus !== "failed"
    );
    const select = (eventType: string) =>
      applied
        .filter(({ type }) => type === eventType)
        .map(({ event }) => event.data as unknown as AuctionRefundEvent);
    for (const { index, bidder, amount } of select("deferRefund"))
      result.set(
        Number(index.toBigInt()),
        new AuctionRefund({ bidder, amount })
      );
    for (const { index } of select("claimRefund"))
      result.setPaid(Number(index.toBigInt()));
    return result;
  }

  /**
   * Throws if the auction cannot return all the deposits, or if honest bidders cannot bid. Its deployer can write
   * false refunds into the state and emit the events for them, and would then be paid with the deposits of others.
   * Do not bid on such an auction.
   *
   * If the check passes once, the contract keeps it true until the NFT is sold or somebody withdraws the NFT or the
   * deposit. After that it throws, so use it only before a bid. The owner of the NFT should use it too,
   * before the NFT goes to an auction that somebody else has deployed.
   * Fetch the account and the events of the auction before.
   * It does not look at the verification key and the permissions of the account. It shows terms with which nobody
   * can bid, but not bad ones: compare the prices, the fees and the times with what you expect.
   * If the end is still more than 60,000 slots away, the terms are right, but the auction does not take bids yet.
   * It does not look at the collection either. If its royalty or its transfer fee is above the sale fee, nobody can
   * settle the auction, and the deposit returns only after the withdraw period. The creator of the collection can
   * raise both during the auction.
   */
  assertCovered(auction: {
    address: PublicKey;
    auctionData: State<AuctionPacked>;
    bidAmount: State<UInt64>;
    settled: State<Bool>;
    refundsRoot: State<Field>;
    refundsCount: State<Field>;
    paidRefundsRoot: State<Field>;
    _checkTerms(auction: Auction): void;
  }): void {
    const isComplete =
      auction.refundsRoot.get().equals(this.root).toBoolean() &&
      auction.paidRefundsRoot.get().equals(this.paidRoot).toBoolean() &&
      auction.refundsCount.get().equals(Field(this.count)).toBoolean() &&
      [...this.paid].every((index) => index < this.count);
    if (!isComplete)
      throw new Error("The refunds of the auction do not match its events");
    const { balance, timing } = Mina.getAccount(auction.address);
    if (timing.isTimed.toBoolean())
      throw new Error("A part of the balance of the auction is locked");
    const data = Auction.unpack(auction.auctionData.get());
    const isFinished = [
      auction.settled.get(),
      data.isNFTtransferred,
      data.isNFTwithdrawn,
      data.isOwnerPaid,
      data.isAuctioneerPaid,
      data.isBidWithdrawn,
    ].some((flag) => !flag.toField().equals(0).toBoolean());
    if (isFinished) throw new Error("The auction is already finished");
    auction._checkTerms(data);

    // Every refund is the deposit of an earlier bid, and every bid is higher than the previous one by the minimum step.
    // So there are no gaps, and at most about 4,000 refunds: the tree has enough places for all the bids.
    const deposits = [
      ...Array.from(this.refunds, (refund) => refund?.amount.toBigInt() ?? 0n),
      auction.bidAmount.get().toBigInt(),
    ];
    const isGrowing = deposits.every((deposit, index) => {
      const previous = deposits[index - 1] ?? 0n;
      return deposit > previous + (previous * BigInt(MIN_STEP)) / 1000n;
    });
    const hasDeposits = this.count > 0 || deposits[0] > 0n;
    const hasBidder = data.bidder.isEmpty().not().toBoolean();
    if (hasBidder ? !isGrowing : hasDeposits)
      throw new Error(
        "The refunds of the auction are not deposits of its bids"
      );

    const owed = deposits
      .filter((_, index) => !this.paid.has(index))
      .reduce((sum, deposit) => sum + deposit, 0n);
    if (balance.toBigInt() < owed)
      throw new Error("The auction does not have enough MINA for its refunds");
  }

  get root(): Field {
    return this.tree.getRoot();
  }

  get paidRoot(): Field {
    return this.paidTree.getRoot();
  }

  /** The number of the refunds, paid and unpaid. The next refund gets this index. */
  get count(): number {
    return this.refunds.length;
  }

  set(index: number, refund: AuctionRefund): void {
    // The values of an event are not checked. Without this check, two different refunds can have the same hash.
    AuctionRefund.check(refund);
    this.refunds[index] = refund;
    this.tree.setLeaf(BigInt(index), refund.hash());
  }

  setPaid(index: number): void {
    this.paid.add(index);
    this.paidTree.setLeaf(BigInt(index), REFUND_IS_PAID);
  }

  /** The refunds that the auction still owes to the bidder. */
  find(bidder: PublicKey): { index: number; refund: AuctionRefund }[] {
    return this.refunds
      .map((refund, index) => ({ index, refund }))
      .filter(
        ({ index, refund }) =>
          refund.bidder.equals(bidder).toBoolean() && !this.paid.has(index)
      );
  }

  /** The witness for `bidWithDeferredRefund()` and `claimRefund()`. */
  getWitness(index: number): AuctionRefundWitness {
    return new AuctionRefundWitness(this.tree.getWitness(BigInt(index)));
  }

  /** The second witness for `claimRefund()`. */
  getPaidWitness(index: number): AuctionRefundWitness {
    return new AuctionRefundWitness(this.paidTree.getWitness(BigInt(index)));
  }
}

/**
 * Creates a new Auction Contract class.
 *
 * The auction holds the deposit of the leading bidder. A new bid returns the deposit of the previous one.
 *
 * - After the end of the auction, `settleAuction()` transfers the NFT to the leading bidder.
 *   Then `settlePayment()` pays the owner, and `settleAuctioneerPayment()` pays the auctioneer.
 * - If the auction is not settled during the withdraw period, `withdraw()` returns the deposit
 *   to the leading bidder, and `withdrawNFT()` returns the NFT to the owner, in any order.
 * - If the previous bidder cannot receive the deposit, `bidWithDeferredRefund()` places a bid anyway,
 *   and `claimRefund()` returns that deposit later.
 *
 * Anyone can call these methods. If the collection requires the approval of its admin contract for every transfer,
 * use `approvedSettleAuction()` and `approvedWithdrawNFT()`.
 *
 * Before a bid, check the auction with `AuctionRefunds.assertCovered()`.
 *
 * - Do not use the auction in a collection whose admin contract rejects some buyers, for example `NFTAdvancedAdmin`
 *   with a whitelist. The auction accepts their bids, and then nobody can settle it.
 * - Settle the auction and pay everybody before a planned hard fork. After it nobody can use the contract until the
 *   holder of its private key sets a new verification key, and this person can set any code.
 *
 * @param params - The constructor of the Collection contract.
 * @returns The Auction class implementing NFTApprovalBase.
 */

export function AuctionFactory(params: {
  collectionContract: () => NFTCollectionContractConstructor;
}) {
  const { collectionContract } = params;

  class NonFungibleTokenAuctionContract
    extends SmartContract
    implements NFTApprovalBase
  {
    @state(AuctionPacked) auctionData = State<AuctionPacked>();
    @state(UInt64) bidAmount = State<UInt64>(UInt64.zero);
    /** The NFT is sold or returned to the owner. */
    @state(Bool) settled = State<Bool>(Bool(false));
    /** The root of the Merkle tree of the deferred refunds, see `AuctionRefunds`. */
    @state(Field) refundsRoot = State<Field>(EMPTY_REFUNDS_ROOT);
    /** The number of the deferred refunds, paid and unpaid. */
    @state(Field) refundsCount = State<Field>(Field(0));
    /** The root of the Merkle tree that marks the paid refunds, see `AuctionRefunds`. */
    @state(Field) paidRefundsRoot = State<Field>(EMPTY_REFUNDS_ROOT);

    async deploy(args: NonFungibleTokenAuctionContractDeployProps) {
      await super.deploy(args);
      const auction = new Auction({
        owner: args.owner,
        collection: args.collection,
        nft: args.nft,
        auctioneer: args.auctioneer,
        minimumPrice: args.minimumPrice,
        transferFee: args.transferFee,
        saleFee: args.saleFee,
        auctionEndTime: args.auctionEndTime,
        withdrawPeriod: args.withdrawPeriod,
        bidder: PublicKey.empty(),
        isOwnerPaid: Bool(false),
        isNFTtransferred: Bool(false),
        isNFTwithdrawn: Bool(false),
        isAuctioneerPaid: Bool(false),
        isBidWithdrawn: Bool(false),
      });
      this._checkTerms(auction);
      this.auctionData.set(auction.pack());
      this.settled.set(Bool(false));
      this.bidAmount.set(UInt64.zero);
      this.refundsRoot.set(EMPTY_REFUNDS_ROOT);
      this.refundsCount.set(Field(0));
      this.paidRefundsRoot.set(EMPTY_REFUNDS_ROOT);
      this.account.permissions.set({
        ...Permissions.default(),
        access: Permissions.proof(),
        send: Permissions.proof(),
        setVerificationKey:
          Permissions.VerificationKey.impossibleDuringCurrentVersion(),
        setPermissions: Permissions.impossible(),
      });
    }

    events = {
      bid: AuctionBidEvent,
      settleAuction: TransferByProofParams,
      canTransfer: TransferEvent,
      settlePayment: UInt64,
      settleAuctioneerPayment: UInt64,
      withdraw: UInt64,
      deferRefund: AuctionRefundEvent,
      claimRefund: AuctionRefundEvent,
    };

    getCollectionContract(address: PublicKey): NFTCollectionBase {
      const CollectionContract = collectionContract();
      return new CollectionContract(address);
    }

    calculateSaleFee(params: {
      price: UInt64;
      saleFee: UInt32;
      transferFee: UInt64;
    }): UInt64 {
      const { price, saleFee, transferFee } = params;
      saleFee.assertLessThanOrEqual(
        UInt32.from(MAX_SALE_FEE),
        "Sale fee is too high"
      );
      return mulDiv({
        value: price,
        multiplier: UInt64.from(saleFee),
        denominator: UInt64.from(MAX_SALE_FEE),
      }).result;
    }

    /** With other terms the auction could not return the deposits or sell the NFT. */
    _checkTerms(auction: Auction): void {
      // fails if the sale fee is above 100%
      const saleFee = this.calculateSaleFee({
        price: auction.minimumPrice,
        saleFee: auction.saleFee,
        transferFee: auction.transferFee,
      });
      // canTransfer() rejects a sale with a transfer fee above the sale fee
      saleFee.assertGreaterThanOrEqual(
        auction.transferFee,
        "Sale fee of the minimum price is less than the transfer fee"
      );
      // add() fails if the result does not fit into UInt32
      auction.auctionEndTime.add(auction.withdrawPeriod);
      // The first slot after the end is for the sale only. Otherwise the leading bidder
      // could withdraw before anybody can settle the auction, or while the bids are still open.
      auction.withdrawPeriod.assertGreaterThan(
        UInt32.one,
        "Withdraw period is too short"
      );
      // The seller can stop the sale until the end, so the deposit must not be locked for too long
      auction.withdrawPeriod.assertLessThanOrEqual(
        UInt32.from(MAX_WITHDRAW_PERIOD),
        "Withdraw period is too long"
      );
    }

    /**
     * Checks the new bid, takes the deposit from the sender and makes the bidder the leading one.
     * @returns The auction with the new bidder, and the deposit to return to the previous one.
     */
    _placeBid(
      price: UInt64,
      bidder: PublicKey
    ): { auction: Auction; previous: AuctionRefund } {
      const settled = this.settled.getAndRequireEquals();
      settled.assertFalse("Auction already finished");
      bidder.isEmpty().assertFalse("Bidder is empty");

      const bidAmount = this.bidAmount.getAndRequireEquals();
      this.account.balance.requireBetween(bidAmount, UInt64.MAXINT());
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      // `claimRefund()` relies on these flags to keep the leading deposit in the auction
      auction.isNFTtransferred
        .or(auction.isNFTwithdrawn)
        .or(auction.isOwnerPaid)
        .or(auction.isAuctioneerPaid)
        .or(auction.isBidWithdrawn)
        .assertFalse("Auction already finished");
      this._checkTerms(auction); // deploy() is not proved
      price.assertGreaterThanOrEqual(
        auction.minimumPrice,
        "Bid should be greater or equal than the minimum price"
      );
      price.assertGreaterThan(
        bidAmount.add(
          mulDiv({
            value: bidAmount,
            multiplier: UInt64.from(MIN_STEP),
            denominator: UInt64.from(1000),
          }).result
        ),
        "Bid should be greater than the existing bid plus the minimum step"
      );
      // A deposit returns only after the end, so nobody can bid long before it
      const firstSlot = Provable.if(
        auction.auctionEndTime.greaterThan(UInt32.from(MAX_BIDDING_PERIOD)),
        auction.auctionEndTime.value.sub(MAX_BIDDING_PERIOD),
        Field(0)
      );
      this.network.globalSlotSinceGenesis.requireBetween(
        UInt32.Unsafe.fromField(firstSlot),
        auction.auctionEndTime
      );
      const previous = new AuctionRefund({
        bidder: auction.bidder,
        amount: bidAmount,
      });

      // get the new bid deposit
      const sender = this.sender.getUnconstrained();
      const senderUpdate = AccountUpdate.createSigned(sender);
      senderUpdate.body.useFullCommitment = Bool(true);
      senderUpdate.balance.subInPlace(price);
      this.balance.addInPlace(price);
      this.bidAmount.set(price);
      auction.bidder = bidder;
      this.auctionData.set(auction.pack());
      this.emitEvent("bid", new AuctionBidEvent({ bidder, price }));
      return { auction, previous };
    }

    /**
     * Places a bid and returns the deposit of the previous bidder.
     * Anyone can call this method, paying the bid amount for the bidder.
     *
     * It fails if the account of the previous bidder cannot receive the deposit.
     * In this case use `bidWithDeferredRefund()`. If this account does not exist,
     * the sender can also pay for it with `AccountUpdate.fundNewAccount()`.
     */
    @method.returns(Auction)
    async bid(price: UInt64, bidder: PublicKey): Promise<Auction> {
      const { auction, previous } = this._placeBid(price, bidder);
      // Before the first bid the auction cannot owe anything. This check cannot be in _placeBid():
      // a circuit cannot set a second precondition for the fields that bidWithDeferredRefund() reads.
      const isFirstBid = previous.bidder.isEmpty();
      this.refundsRoot.requireEqualsIf(isFirstBid, EMPTY_REFUNDS_ROOT);
      this.refundsCount.requireEqualsIf(isFirstBid, Field(0));
      this.paidRefundsRoot.requireEqualsIf(isFirstBid, EMPTY_REFUNDS_ROOT);
      // the first bid has no previous bidder to repay
      const returnUpdate = AccountUpdate.createIf(
        isFirstBid.not(),
        previous.bidder
      ).value;
      returnUpdate.body.useFullCommitment = Bool(true);
      returnUpdate.balance.addInPlace(previous.amount);
      this.balance.subInPlace(previous.amount);
      return auction;
    }

    /**
     * Places a bid, but keeps the deposit of the previous bidder. `claimRefund()` returns it later.
     *
     * Without this method a bidder that cannot receive payments would block all the next bids.
     *
     * @param price - The bid amount.
     * @param bidder - The new bidder.
     * @param witness - The witness of the first free place in `AuctionRefunds`, `getWitness(refunds.count)`.
     */
    @method.returns(Auction)
    async bidWithDeferredRefund(
      price: UInt64,
      bidder: PublicKey,
      witness: AuctionRefundWitness
    ): Promise<Auction> {
      const { auction, previous } = this._placeBid(price, bidder);
      previous.bidder.isEmpty().assertFalse("No previous bidder");
      const index = this.refundsCount.getAndRequireEquals();
      witness.calculateIndex().assertEquals(index, "Wrong index of the refund");
      witness
        .calculateRoot(Field(0))
        .assertEquals(
          this.refundsRoot.getAndRequireEquals(),
          "Wrong tree of the refunds"
        );
      this.refundsRoot.set(witness.calculateRoot(previous.hash()));
      this.refundsCount.set(index.add(1));
      this.emitEvent(
        "deferRefund",
        new AuctionRefundEvent({ index, ...previous })
      );
      return auction;
    }

    /**
     * Returns a deferred deposit to the outbid bidder.
     *
     * @param refund - The bidder and the amount from `AuctionRefunds`.
     * @param witness - `getWitness()` of the refund from `AuctionRefunds`.
     * @param paidWitness - `getPaidWitness()` of the refund from `AuctionRefunds`.
     */
    @method
    async claimRefund(
      refund: AuctionRefund,
      witness: AuctionRefundWitness,
      paidWitness: AuctionRefundWitness
    ): Promise<void> {
      const index = witness.calculateIndex();
      witness
        .calculateRoot(refund.hash())
        .assertEquals(
          this.refundsRoot.getAndRequireEquals(),
          "Refund not found"
        );
      paidWitness
        .calculateIndex()
        .assertEquals(index, "Wrong index of the refund");
      paidWitness
        .calculateRoot(Field(0))
        .assertEquals(
          this.paidRefundsRoot.getAndRequireEquals(),
          "Refund is already paid"
        );
      this.paidRefundsRoot.set(paidWitness.calculateRoot(REFUND_IS_PAID));

      // The leading bid stays in the auction, whatever the tree of the refunds is
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      const bidAmount = this.bidAmount.getAndRequireEquals();
      const saleFee = this.calculateSaleFee({
        price: bidAmount,
        saleFee: auction.saleFee,
        transferFee: auction.transferFee,
      });
      const unpaid = Provable.if(
        auction.isOwnerPaid,
        UInt64.zero,
        bidAmount.sub(saleFee)
      ).add(Provable.if(auction.isAuctioneerPaid, UInt64.zero, saleFee));
      const reserved = Provable.if(auction.isBidWithdrawn, UInt64.zero, unpaid);
      this.account.balance.requireBetween(
        refund.amount.add(reserved),
        UInt64.MAXINT()
      );

      const bidderUpdate = AccountUpdate.create(refund.bidder);
      bidderUpdate.body.useFullCommitment = Bool(true);
      bidderUpdate.balance.addInPlace(refund.amount);
      this.balance.subInPlace(refund.amount);
      this.emitEvent(
        "claimRefund",
        new AuctionRefundEvent({ index, ...refund })
      );
    }

    @method.returns(AuctionState)
    async getAuctionState(): Promise<AuctionState> {
      return new AuctionState({
        auction: Auction.unpack(this.auctionData.getAndRequireEquals()),
        bidAmount: this.bidAmount.getAndRequireEquals(),
        settled: this.settled.getAndRequireEquals(),
        refundsRoot: this.refundsRoot.getAndRequireEquals(),
        refundsCount: this.refundsCount.getAndRequireEquals(),
        paidRefundsRoot: this.paidRefundsRoot.getAndRequireEquals(),
      });
    }

    // anyone can call this method to settle the auction
    // but it is intended to be called by the auctioneer
    // because the auctioneer is the one who will get the auction commission
    // and pay the royalty to NFT creator
    // This method is atomic, so it will settle the auction
    @method async settleAuction() {
      const { collection, transferParams } = this._settleAuction();
      await collection.transferByProof(transferParams);
    }

    /** The same as `settleAuction()`, for a collection that requires the approval of every transfer. */
    @method async approvedSettleAuction() {
      const { collection, transferParams } = this._settleAuction();
      await collection.adminApprovedTransferByProof(transferParams);
    }

    _settleAuction(): AuctionTransfer {
      const settled = this.settled.getAndRequireEquals();
      settled.assertFalse("Auction already settled");
      this.settled.set(Bool(true));
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      this.network.globalSlotSinceGenesis.requireBetween(
        auction.auctionEndTime.add(1),
        UInt32.MAXINT()
      );
      const nftAddress = auction.nft;

      const bidAmount = this.bidAmount.getAndRequireEquals();
      auction.bidder.isEmpty().assertFalse("No bidder");
      auction.isBidWithdrawn.assertFalse("Deposit is withdrawn");
      bidAmount.assertGreaterThanOrEqual(
        auction.minimumPrice,
        "Bidder does not have enough balance"
      );
      const collection = this.getCollectionContract(auction.collection);
      const transferParams = new TransferByProofParams({
        address: nftAddress,
        from: this.address,
        to: auction.bidder,
        price: UInt64Option.fromValue(bidAmount),
        context: new NFTTransactionContext({
          custom: [Field(1), Field(0), Field(0)],
        }),
      });
      this.emitEvent("settleAuction", transferParams);
      return { collection, transferParams };
    }

    /**
     * Returns the NFT to the owner in case the auction is not settled during the withdraw period.
     */
    @method async withdrawNFT() {
      const { collection, transferParams } = this._withdrawNFT();
      await collection.transferByProof(transferParams);
    }

    /** The same as `withdrawNFT()`, for a collection that requires the approval of every transfer. */
    @method async approvedWithdrawNFT() {
      const { collection, transferParams } = this._withdrawNFT();
      await collection.adminApprovedTransferByProof(transferParams);
    }

    _withdrawNFT(): AuctionTransfer {
      const settled = this.settled.getAndRequireEquals();
      settled.assertFalse("Auction already settled");
      this.settled.set(Bool(true));
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      auction.isNFTwithdrawn.assertFalse("NFT already withdrawn");
      auction.isNFTtransferred.assertFalse("NFT already transferred");
      this.network.globalSlotSinceGenesis.requireBetween(
        auction.auctionEndTime.add(auction.withdrawPeriod),
        UInt32.MAXINT()
      );
      const nftAddress = auction.nft;

      const collection = this.getCollectionContract(auction.collection);
      const transferParams = new TransferByProofParams({
        address: nftAddress,
        from: this.address,
        to: auction.owner,
        price: UInt64Option.none(),
        context: new NFTTransactionContext({
          custom: [Field(2), Field(0), Field(0)],
        }),
      });
      this.emitEvent("settleAuction", transferParams);
      return { collection, transferParams };
    }

    @method.returns(Bool)
    async canTransfer(params: TransferExtendedParams): Promise<Bool> {
      this.settled.requireEquals(Bool(true));
      const isSale = params.context.custom[0].equals(Field(1));
      const isWithdraw = params.context.custom[0].equals(Field(2));
      isSale.or(isWithdraw).assertTrue("Invalid context");

      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      auction.isNFTtransferred.assertFalse("NFT already transferred");
      auction.isNFTwithdrawn.assertFalse("NFT already withdrawn");
      auction.isBidWithdrawn.and(isSale).assertFalse("Deposit is withdrawn");
      const collectionAddress = auction.collection;
      const nftAddress = auction.nft;
      const owner = auction.owner;
      const bidder = auction.bidder;
      const bidAmount = this.bidAmount.getAndRequireEquals();
      this.network.globalSlotSinceGenesis.requireBetween(
        auction.auctionEndTime.add(
          Provable.if(isSale, UInt32.from(1), auction.withdrawPeriod)
        ),
        UInt32.MAXINT()
      );

      params.collection.assertEquals(collectionAddress);
      params.nft.assertEquals(nftAddress);
      params.from
        .equals(owner)
        .and(params.approved.equals(this.address))
        .or(
          params.from
            .equals(this.address)
            .and(params.approved.equals(PublicKey.empty()))
        )
        .assertTrue("Only owner or auction can transfer");
      params.price.isSome.assertEquals(isSale);
      params.price
        .orElse(UInt64.zero)
        .assertEquals(Provable.if(isSale, bidAmount, UInt64.zero));
      params.price
        .orElse(UInt64.MAXINT())
        .assertGreaterThanOrEqual(
          auction.minimumPrice,
          "Bid should be greater or equal than the minimum price"
        );
      params.to.assertEquals(Provable.if(isSale, bidder, auction.owner));
      const fee = params.fee.orElse(UInt64.zero);
      fee.assertLessThanOrEqual(
        Provable.if(isSale, bidAmount, UInt64.MAXINT()),
        "Fee is higher than the bid"
      );
      const saleFee = this.calculateSaleFee({
        price: bidAmount,
        saleFee: auction.saleFee,
        transferFee: auction.transferFee,
      });
      fee.assertLessThanOrEqual(
        Provable.if(isSale, saleFee, UInt64.MAXINT()),
        "Fee is higher than the sale fee"
      );
      auction.isNFTtransferred = isSale;
      auction.isNFTwithdrawn = isWithdraw;
      this.auctionData.set(auction.pack());

      this.emitEvent(
        "canTransfer",
        new TransferEvent({
          ...params,
        })
      );
      return Bool(true);
    }

    @method
    async settlePayment(): Promise<void> {
      this.settled.getAndRequireEquals().assertTrue("Auction not settled");
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      auction.isOwnerPaid.assertFalse("Owner is already paid");
      auction.isNFTtransferred.assertTrue("NFT not transferred");
      const bidAmount = this.bidAmount.getAndRequireEquals();
      this.network.globalSlotSinceGenesis.requireBetween(
        auction.auctionEndTime.add(1),
        UInt32.MAXINT()
      );

      const payment = bidAmount.sub(
        this.calculateSaleFee({
          price: bidAmount,
          saleFee: auction.saleFee,
          transferFee: auction.transferFee,
        })
      );

      this.account.balance.requireBetween(payment, UInt64.MAXINT());
      const ownerUpdate = AccountUpdate.create(auction.owner);
      ownerUpdate.balance.addInPlace(payment);
      this.balance.subInPlace(payment);
      ownerUpdate.body.useFullCommitment = Bool(true);

      auction.isOwnerPaid = Bool(true);
      this.auctionData.set(auction.pack());

      this.emitEvent("settlePayment", payment);
    }

    /**
     * Pays the sale fee to the auctioneer, once, after the NFT is transferred.
     * Anyone can call this method, allowing the auctioneer to use the hardware wallet and bots.
     */
    @method
    async settleAuctioneerPayment(): Promise<void> {
      this.settled.getAndRequireEquals().assertTrue("Auction not settled");
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      auction.isNFTtransferred.assertTrue("NFT not transferred");
      auction.isAuctioneerPaid.assertFalse("Auctioneer is already paid");

      // Only the sale fee: the rest of the balance belongs to the owner and to the outbid bidders
      const payment = this.calculateSaleFee({
        price: this.bidAmount.getAndRequireEquals(),
        saleFee: auction.saleFee,
        transferFee: auction.transferFee,
      });
      const auctioneerUpdate = AccountUpdate.create(auction.auctioneer);
      auctioneerUpdate.balance.addInPlace(payment);
      this.balance.subInPlace(payment);
      auctioneerUpdate.body.useFullCommitment = Bool(true);

      auction.isAuctioneerPaid = Bool(true);
      this.auctionData.set(auction.pack());

      this.emitEvent("settleAuctioneerPayment", payment);
    }

    /**
     * Returns the deposit to the leading bidder in case the auction is not settled during the withdraw period
     * for any reason. The NFT cannot be sold after that, and the owner can still withdraw it.
     * Anyone can call this method to allow the use of bots by the auctioneer or bidder.
     */
    @method
    async withdraw(): Promise<void> {
      const auction = Auction.unpack(this.auctionData.getAndRequireEquals());
      auction.bidder.isEmpty().assertFalse("No bidder");
      auction.isNFTtransferred.assertFalse("NFT already transferred");
      auction.isBidWithdrawn.assertFalse("Deposit is already withdrawn");
      this.network.globalSlotSinceGenesis.requireBetween(
        auction.auctionEndTime.add(auction.withdrawPeriod),
        UInt32.MAXINT()
      );
      const bidAmount = this.bidAmount.getAndRequireEquals();
      const bidderUpdate = AccountUpdate.create(auction.bidder);
      bidderUpdate.balance.addInPlace(bidAmount);
      this.balance.subInPlace(bidAmount);
      bidderUpdate.body.useFullCommitment = Bool(true);
      // `settled` stays false: only _settleAuction() and _withdrawNFT() can set it, together with
      // the transfer of the NFT. Otherwise anyone could call canTransfer() without a transfer.
      auction.isBidWithdrawn = Bool(true);
      this.auctionData.set(auction.pack());

      this.emitEvent("withdraw", bidAmount);
    }
  }

  return NonFungibleTokenAuctionContract;
}
