// The contracts of the smoke test, by the names of the verification key tables.
import {
  AuctionFactory,
  BidFactory,
  Collection,
  NonFungibleTokenContractsFactory,
} from "@silvana-one/nft";
import { contractList } from "@silvana-one/abi";

// The casts: the published types of the contracts have no private fields, so the factories do not accept them
type Factories = Parameters<typeof NonFungibleTokenContractsFactory>[0];
type CollectionContract = ReturnType<
  Parameters<typeof BidFactory>[0]["collectionContract"]
>;

const auction = NonFungibleTokenContractsFactory({
  approvalFactory: AuctionFactory as unknown as Factories["approvalFactory"],
});

/** The same contract as `Collection`, but `transferByProof()` asks an auction and not an offer. */
export const AuctionCollection = auction.Collection;
export const Auction = auction.Approval as unknown as ReturnType<
  typeof AuctionFactory
>;
export const NFTBid = BidFactory({
  collectionContract: () => Collection as unknown as CollectionContract,
});

/** `AuctionCollection`, `Auction` and `NFTBid` are not in the tables, and `packages/abi` has no builders for them. */
export const programs: Record<string, unknown> = {
  ...contractList,
  AuctionCollection,
  Auction,
  NFTBid,
};
