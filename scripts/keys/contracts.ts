import type { ChainVerificationKeysList } from "../../packages/abi/src/vk/types.js";

export type Contract = {
  /** The name in the tables of the keys. */
  name: string;
  /** The module that exports the contract. */
  from: string;
  /** The name of the export, if it is not the same. */
  exportName?: string;
  /** The export is a function that creates the contract for a collection. */
  isFactory?: boolean;
  /**
   * - `official`: the original source of a contract, its key is only compared and not written to the tables.
   * - `rows`: has no key in the tables, only its rows are counted.
   */
  type: ChainVerificationKeysList["vk"][string]["type"] | "official" | "rows";
};

const nft = "@silvana-one/nft";
const token = "@silvana-one/token";
const upgradable = "@silvana-one/upgradable";

/**
 * All contracts, in the order of the tables. Keep the order: some of them share a key, and `getContractInfo()`
 * returns the first name that it finds for a key.
 */
export const contracts: Contract[] = [
  { name: "BulletinBoard", from: nft, type: "user" },
  { name: "NFT", from: nft, type: "nft" },
  { name: "Collection", from: nft, type: "collection" },
  {
    name: "NonFungibleTokenOfferContract",
    from: nft,
    exportName: "Offer",
    type: "user",
  },
  {
    name: "NonFungibleTokenAdvancedOfferContract",
    from: nft,
    exportName: "AdvancedOffer",
    type: "user",
  },
  { name: "NFTAdmin", from: nft, type: "admin" },
  {
    name: "VerificationKeyUpgradeAuthority",
    from: upgradable,
    type: "upgrade",
  },
  { name: "NFTAdvancedAdmin", from: nft, type: "admin" },
  { name: "AdvancedCollection", from: nft, type: "collection" },
  { name: "FungibleToken", from: token, type: "token" },
  { name: "BondingCurveFungibleToken", from: token, type: "token" },
  { name: "FungibleTokenBondingCurveAdmin", from: token, type: "admin" },
  { name: "FungibleTokenAdmin", from: token, type: "admin" },
  { name: "AdvancedFungibleToken", from: token, type: "token" },
  { name: "FungibleTokenAdvancedAdmin", from: token, type: "admin" },
  { name: "FungibleTokenBidContract", from: token, type: "user" },
  { name: "FungibleTokenOfferContract", from: token, type: "user" },
  {
    name: "OfficialFungibleToken",
    from: "../FungibleToken.js",
    exportName: "FungibleToken",
    type: "official",
  },
  {
    name: "OfficialFungibleTokenAdmin",
    from: "../FungibleTokenAdmin.js",
    exportName: "FungibleTokenAdmin",
    type: "official",
  },
  {
    name: "NonFungibleTokenBidContract",
    from: nft,
    exportName: "BidFactory",
    isFactory: true,
    type: "rows",
  },
  {
    name: "NonFungibleTokenAuctionContract",
    from: nft,
    exportName: "AuctionFactory",
    isFactory: true,
    type: "rows",
  },
  { name: "NFTProgram", from: nft, type: "rows" },
];

/** True if the key of the contract belongs into the tables. */
export const isPublished = ({ type }: Contract) =>
  type !== "official" && type !== "rows";
