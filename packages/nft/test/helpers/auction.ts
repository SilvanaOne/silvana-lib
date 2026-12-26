// An auction on the local chain, for the auction suites.
import assert from "node:assert";
import { Bool, Field, Mina, PrivateKey, PublicKey, UInt32, UInt64 } from "o1js";
import {
  Auction,
  AuctionFactory,
  AuctionRefund,
  AuctionRefunds,
  NFT,
  NFTAdmin,
  NFTData,
  NFTTransactionContext,
  NonFungibleTokenContractsFactory,
  TransferBySignatureParams,
  TransferExtendedParams,
  UInt64Option,
} from "../../src/index.js";
import {
  payForNewAccounts,
  send,
  startLocalChain,
} from "../../../../test/local-chain.js";
import {
  compileCollection,
  createCollection,
  TestCollection,
} from "./collection.js";

const MAX_FEE = 100_000; // 100%
const SALE_FEE = 5_000; // 5%
const WITHDRAW_PERIOD = 10; // slots

const { Collection, Approval } = NonFungibleTokenContractsFactory({
  approvalFactory: AuctionFactory,
});
const NonFungibleTokenAuctionContract = Approval as unknown as ReturnType<
  typeof AuctionFactory
>;
type AuctionContract = InstanceType<typeof NonFungibleTokenAuctionContract>;

const { chain, accounts } = await startLocalChain();
const [creator, owner, auctioneer, alice, bob, carol, stranger, hostile] =
  accounts;
export { owner, auctioneer, alice, bob, carol, stranger, hostile };

export const mina = (amount: number) => BigInt(amount) * 1_000_000_000n;
export const balanceOf = (address: PublicKey) =>
  Mina.getBalance(address).toBigInt();

type Nfts = TestCollection<InstanceType<typeof Collection>>;
let collections: { usual?: Nfts; approving?: Nfts } = {};

export const compileAuction = () =>
  compileCollection(NFTAdmin, Collection, NonFungibleTokenAuctionContract);

/** Mints an NFT and puts it up for auction. */
export async function startAuction(
  options: {
    /** The owner keeps the NFT and only approves the auction. */
    approve?: boolean;
    /** The collection requires the approval of its admin contract for every transfer. */
    requireTransferApproval?: boolean;
    withdrawPeriod?: UInt32;
    /** Changes the state in the deploy transaction, as a dishonest deployer can do. */
    falseState?: (auction: AuctionContract, data: Auction) => void;
  } = {}
) {
  const nfts = await (options.requireTransferApproval
    ? (collections.approving ??= await createCollection({
        Collection,
        creator,
        data: { requireTransferApproval: true },
      }))
    : (collections.usual ??= await createCollection({ Collection, creator })));
  const nft = await nfts.mint({ owner });
  const key = PrivateKey.random();
  const address = key.toPublicKey();
  const auction = new NonFungibleTokenAuctionContract(address);
  const end = chain.getNetworkState().globalSlotSinceGenesis.add(100);
  const params = {
    minimumPrice: UInt64.from(mina(1)),
    auctionEndTime: end,
    collection: nfts.collection.address,
    nft,
    owner,
    auctioneer,
    transferFee: UInt64.zero,
    saleFee: UInt32.from(SALE_FEE),
    withdrawPeriod: options.withdrawPeriod ?? UInt32.from(WITHDRAW_PERIOD),
  };

  await send(owner, [key], async () => {
    payForNewAccounts(owner);
    const deployment = new NonFungibleTokenAuctionContract(address);
    await deployment.deploy(params);
    if (options.falseState) {
      const data = new Auction({
        ...params,
        bidder: PublicKey.empty(),
        isOwnerPaid: Bool(false),
        isNFTtransferred: Bool(false),
        isNFTwithdrawn: Bool(false),
        isAuctioneerPaid: Bool(false),
        isBidWithdrawn: Bool(false),
      });
      options.falseState(deployment, data);
      deployment.auctionData.set(data.pack());
    }
  });
  await send(owner, [], async () => {
    const { collection } = nfts;
    const transferParams = new TransferBySignatureParams({
      address: nft,
      to: address,
      price: UInt64Option.none(),
      context: new NFTTransactionContext({
        custom: [Field(0), Field(0), Field(0)],
      }),
    });
    if (options.approve) await collection.approveAddress(nft, address);
    else if (options.requireTransferApproval)
      await collection.adminApprovedTransferBySignature(transferParams);
    else await collection.transferBySignature(transferParams);
  });

  const data = () => Auction.unpack(auction.auctionData.get());
  // The local chain keeps the events of rejected transactions too, without any mark.
  // So most tests keep this tree up to date themselves.
  const refunds = new AuctionRefunds();

  /** The auction must hold exactly what it owes. */
  const checkBalance = () => {
    const { isNFTtransferred, isBidWithdrawn, isOwnerPaid, isAuctioneerPaid } =
      data();
    const bid = auction.bidAmount.get().toBigInt();
    const saleFee = (bid * BigInt(SALE_FEE)) / BigInt(MAX_FEE);
    let owed = 0n;
    if (isNFTtransferred.toBoolean()) {
      if (!isOwnerPaid.toBoolean()) owed += bid - saleFee;
      if (!isAuctioneerPaid.toBoolean()) owed += saleFee;
    } else if (!isBidWithdrawn.toBoolean()) owed += bid;

    assert.deepStrictEqual(refunds.root, auction.refundsRoot.get());
    assert.deepStrictEqual(refunds.paidRoot, auction.paidRefundsRoot.get());
    assert.deepStrictEqual(Field(refunds.count), auction.refundsCount.get());
    for (const account of accounts)
      for (const { refund } of refunds.find(account))
        owed += refund.amount.toBigInt();
    assert.strictEqual(balanceOf(address), owed, "balance of the auction");
  };

  /** Sends a transaction and checks the balance after it. */
  const step = async (
    sender: Mina.TestPublicKey,
    body: () => Promise<unknown>,
    updateRefunds?: () => void
  ) => {
    await send(sender, [], async () => {
      await body();
    });
    updateRefunds?.();
    checkBalance();
  };

  const bid = (bidder: Mina.TestPublicKey, amount: number) =>
    step(bidder, () => auction.bid(UInt64.from(mina(amount)), bidder));

  const bidWithDeferredRefund = async (
    bidder: Mina.TestPublicKey,
    amount: number
  ) => {
    const index = refunds.count;
    const refund = new AuctionRefund({
      bidder: data().bidder,
      amount: auction.bidAmount.get(),
    });
    const witness = refunds.getWitness(index);
    await step(
      bidder,
      () =>
        auction.bidWithDeferredRefund(
          UInt64.from(mina(amount)),
          bidder,
          witness
        ),
      () => refunds.set(index, refund)
    );
  };

  const claimRefund = async (sender: Mina.TestPublicKey, bidder: PublicKey) => {
    const [{ index, refund }] = refunds.find(bidder);
    const witness = refunds.getWitness(index);
    const paidWitness = refunds.getPaidWitness(index);
    await step(
      sender,
      () => auction.claimRefund(refund, witness, paidWitness),
      () => refunds.setPaid(index)
    );
  };

  /** A call of canTransfer() that is not part of any transfer. */
  const callCanTransfer = async (sale: boolean) => {
    const params = new TransferExtendedParams({
      from: address,
      to: sale ? data().bidder : owner,
      collection: nfts.collection.address,
      nft,
      fee: UInt64Option.none(),
      price: sale
        ? UInt64Option.fromValue(auction.bidAmount.get())
        : UInt64Option.none(),
      transferByOwner: Bool(true),
      approved: PublicKey.empty(),
      context: new NFTTransactionContext({
        custom: [Field(sale ? 1 : 2), Field(0), Field(0)],
      }),
    });
    await send(stranger, [], async () => {
      await auction.canTransfer(params);
    });
  };

  /** Lets the auction transfer the NFT again, so that only the rules of the auction can stop it. */
  const approveAgain = (nftOwner: Mina.TestPublicKey) =>
    send(nftOwner, [], () => nfts.collection.approveAddress(nft, address));

  return {
    auction,
    address,
    nft,
    collection: nfts.collection,
    data,
    refunds,
    step,
    bid,
    bidWithDeferredRefund,
    claimRefund,
    callCanTransfer,
    approveAgain,
    nftOwner: () =>
      NFTData.unpack(new NFT(nft, nfts.tokenId).packedData.get()).owner,
    finish: () => chain.setGlobalSlot(end.add(1)),
    finishWithdrawPeriod: () => chain.setGlobalSlot(end.add(WITHDRAW_PERIOD)),
  };
}

export type StartedAuction = Awaited<ReturnType<typeof startAuction>>;
