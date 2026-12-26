# @silvana-one/nft

NFT standard for Mina. A collection contract manages the NFTs, and an admin contract decides who may mint, change and transfer them. The package also has examples of a marketplace, of metadata and of a ZkProgram that changes an NFT.

- [Flags of NFTs and collections](https://github.com/SilvanaOne/silvana-lib/blob/main/packages/nft/FLAGS.md)
- [Metadata](https://github.com/SilvanaOne/silvana-lib/blob/main/packages/nft/METADATA.md)
- [Roles, risks and best practices](https://github.com/SilvanaOne/silvana-lib/blob/main/packages/nft/BEST_PRACTICES.md)
- [How to run the tests](https://github.com/SilvanaOne/silvana-lib/blob/main/packages/nft/TESTS.md)

The security audit by Veridise covered the NFT standard of version 1.x. The changes since then were reviewed only internally, see the [changelog](https://github.com/SilvanaOne/silvana-lib/blob/main/CHANGELOG.md).

## Install

```sh
npm install @silvana-one/nft @silvana-one/storage @silvana-one/upgradable o1js@3.1.0
```

It needs Node 26 or newer, or a bundler for the browser.

## Contracts

| Folder in `src` | Contents |
| --- | --- |
| `contracts` | The standard: `Collection`, `NFT` and `NFTAdmin` |
| `interfaces` | Types of the contracts that you can write yourself: admin, owner, approval and update contracts |
| `admin` | `NFTAdvancedAdmin`: whitelist for transfers, and upgrades that validators approve |
| `marketplace` | Examples, not a part of the standard: offer, bid, auction and bulletin board |
| `metadata` | Example, not a part of the standard: metadata in a Merkle map |
| `zkprogram-example` | Example, not a part of the standard: `NFTProgram` changes an NFT with a proof |

- **Collection** is a token contract. Each NFT is an account of this token. All changes of an NFT go through the collection, so wallets and marketplaces need only this contract.
- **NFT** stores the name, the metadata root, the IPFS hash, the owner, the approved address, the flags and the hash of the verification key for metadata proofs.
- **NFTAdmin** is the standard admin contract: its admin signs the changes of the collection. Write your own admin contract if you need other rules.

## Create a collection and mint an NFT

This example runs on a local blockchain without proofs:

```ts
import {
  Collection,
  CollectionData,
  fieldFromString,
  MintParams,
  NFTAdmin,
  NFTData,
} from "@silvana-one/nft";
import { Storage } from "@silvana-one/storage";
import { AccountUpdate, Field, Mina, PrivateKey, UInt32, UInt64 } from "o1js";

const chain = await Mina.LocalBlockchain({ proofsEnabled: false });
Mina.setActiveInstance(chain);
const [creator, buyer] = chain.testAccounts;
// With proofs, compile NFT, NFTAdmin and Collection first.

const collectionKey = PrivateKey.random();
const adminKey = PrivateKey.random();
const collection = new Collection(collectionKey.toPublicKey());
const admin = new NFTAdmin(adminKey.toPublicKey());
const tokenId = collection.deriveTokenId();

function mintParams(name: string, key: PrivateKey) {
  return new MintParams({
    name: fieldFromString(name),
    address: key.toPublicKey(),
    tokenId,
    data: NFTData.new({ owner: creator }), // the flags are here
    fee: UInt64.zero,
    metadata: Field(0), // the root of the metadata
    storage: Storage.empty(), // the IPFS hash of the metadata
    metadataVerificationKeyHash: Field(0),
    expiry: UInt32.MAXINT(),
  });
}

const launch = await Mina.transaction(
  { sender: creator, fee: 100_000_000 },
  async () => {
    // the collection, its admin contract, and the master NFT
    AccountUpdate.fundNewAccount(creator, 3);
    await admin.deploy({ admin: creator, uri: "https://example.com/admin" });
    await collection.deploy({
      creator,
      collectionName: fieldFromString("Test"),
      baseURL: fieldFromString("ipfs"),
      admin: admin.address,
      symbol: "NFT",
      url: "https://example.com",
    });
    await collection.initialize(
      mintParams("Test", collectionKey), // the address of the collection
      CollectionData.new({ royaltyFee: 1000, transferFee: 1_000_000_000 })
    );
  }
);
await launch.prove();
await launch.sign([creator.key, collectionKey, adminKey]).send().wait();

const nftKey = PrivateKey.random();
const mint = await Mina.transaction(
  { sender: creator, fee: 100_000_000 },
  async () => {
    // the creator also pays 1 MINA for the new account
    await collection.mintByCreator(mintParams("First", nftKey));
  }
);
await mint.prove();
await mint.sign([creator.key, nftKey]).send().wait();
console.log(Mina.hasAccount(nftKey.toPublicKey(), tokenId)); // true
```

`royaltyFee: 1000` is 1%.

## Methods of the collection

| Methods | Who |
| --- | --- |
| `mintByCreator()`, `mint()` | The creator, or whoever the admin contract allows |
| `transferBySignature()`, `approveAddress()` | The owner of the NFT with a signature |
| `transferByProof()`, `approveAddressByProof()` | A contract that owns the NFT or is approved, for example an offer |
| `adminApprovedTransferBySignature()`, `adminApprovedTransferByProof()` | The same, if the collection has `requireTransferApproval` |
| `update()`, `updateWithOracle()` | Whoever has a proof of the ZkProgram for the metadata, if the admin contract allows the change |
| `pauseNFTBySignature()`, `pauseNFTByProof()`, `resumeNFT()`, `resumeNFTByProof()` | The owner of the NFT |
| `upgradeNFTVerificationKeyBySignature()`, `upgradeNFTVerificationKeyByProof()` | The admin contract, and the owner if the NFT has `requireOwnerAuthorizationToUpgrade` |
| `pause()`, `resume()`, `setName()`, `setBaseURL()`, `setAdmin()`, `setRoyaltyFee()`, `setTransferFee()`, `upgradeVerificationKey()` | The admin contract |
| `limitMinting()` | The creator. After this, nobody can mint. |
| `transferOwnership()`, `acceptOwnership()` | The creator, with the approval of the admin contract, and the new creator |

## Your own contracts

`NonFungibleTokenContractsFactory()` makes a collection that works with your own admin, owner, approval or update contract. `Collection` and `NFTAdmin` come from it with the default contracts. The verification key of the collection does not depend on the contracts that you give it.

If you call `CollectionFactory()` directly, wrap each of these contracts with `withoutTokenRights()`. Otherwise the collection does not check whether they ask for its token rights. See [Contracts called by the collection](https://github.com/SilvanaOne/silvana-lib/blob/main/packages/nft/BEST_PRACTICES.md#contracts-called-by-the-collection).

TypeScript does not accept the classes that a factory returns as `typeof SmartContract` or as our types of constructors. Use `as unknown as`:

```ts
import {
  AuctionFactory,
  Collection,
  type NFTCollectionContractConstructor,
} from "@silvana-one/nft";

const Auction = AuctionFactory({
  collectionContract: () =>
    Collection as unknown as NFTCollectionContractConstructor,
});
```

## Marketplace examples

- **Offer** (`OfferFactory()`): the owner approves the contract, and a buyer pays the price with `buy()`. If the collection requires the approval of every transfer, use `approvedBuy()`.
- **Bid** (`BidFactory()`): the buyer deposits MINA and publishes prices for NFTs. An owner accepts with `sell()`.
- **Auction** (`AuctionFactory()`): the contract holds the deposit of the leading bidder. Before a bid, check the auction with `AuctionRefunds.assertCovered()`. [TESTS.md](https://github.com/SilvanaOne/silvana-lib/blob/main/packages/nft/TESTS.md#auction-example) describes the steps.
- **Bulletin board** (`BulletinBoard`): emits events about collections, offers, bids and sales, so that a website can show them.

[@silvana-one/abi](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/abi) builds the most important transactions for you.

## Number of Rows

Each method of a contract has its own circuit, and a circuit can have at most 65,536 rows. So only the size of the single methods matters, not their sum.

The table shows the largest method of each contract. It is generated together with the verification keys, see [VK.md](https://github.com/SilvanaOne/silvana-lib/blob/main/VK.md).

<!-- rows: this table is generated by scripts/compile.ts, do not edit it by hand -->

| Contract                              | Largest method                 | Rows   | Percentage of the limit |
| ------------------------------------- | ------------------------------ | ------ | ----------------------- |
| BulletinBoard                         | `offer`                        | 1,332  | 2.03%                   |
| NFT                                   | `update`                       | 1,019  | 1.55%                   |
| Collection                            | `adminApprovedTransferByProof` | 5,064  | 7.73%                   |
| NonFungibleTokenOfferContract         | `canTransfer`                  | 2,046  | 3.12%                   |
| NonFungibleTokenAdvancedOfferContract | `canTransfer`                  | 2,046  | 3.12%                   |
| NFTAdmin                              | `transferOwnership`            | 1,288  | 1.97%                   |
| VerificationKeyUpgradeAuthority       | `updateDatabase`               | 1,386  | 2.11%                   |
| NFTAdvancedAdmin                      | `canMint`                      | 2,774  | 4.23%                   |
| AdvancedCollection                    | `adminApprovedTransferByProof` | 5,064  | 7.73%                   |
| FungibleToken                         | `approveBase`                  | 10,407 | 15.88%                  |
| BondingCurveFungibleToken             | `approveBase`                  | 10,407 | 15.88%                  |
| FungibleTokenBondingCurveAdmin        | `mint`                         | 4,986  | 7.61%                   |
| FungibleTokenAdmin                    | `canMint`                      | 2,076  | 3.17%                   |
| AdvancedFungibleToken                 | `approveBase`                  | 10,407 | 15.88%                  |
| FungibleTokenAdvancedAdmin            | `canMint`                      | 4,823  | 7.36%                   |
| FungibleTokenBidContract              | `sell`                         | 2,971  | 4.53%                   |
| FungibleTokenOfferContract            | `buy`                          | 3,277  | 5.00%                   |
| NonFungibleTokenBidContract           | `approvedSell`                 | 3,961  | 6.04%                   |
| NonFungibleTokenAuctionContract       | `bidWithDeferredRefund`        | 2,846  | 4.34%                   |
| NFTProgram                            | `insertMetadata`               | 1,784  | 2.72%                   |

<!-- rows end -->

## Compared with ERC-721

- Same: `transferFrom` and `approve` for one NFT have equivalents, and the owner of an NFT is on chain.
- Different: an owner cannot approve an operator for all NFTs at once. The number of NFTs of an owner is not on chain: use an indexer.
- New: private metadata, changes with a proof, flags for each NFT, royalties in the contract, and an admin contract.

## License

Apache-2.0
