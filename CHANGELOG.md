# Changelog

All packages `@silvana-one/*` have the same version. `@silvana-one/coordination` has its own [changelog](packages/coordination/CHANGELOG.md).

## 2.0.1

- `@silvana-one/abi`: more tokens can be added to an existing offer, and more MINA to an existing bid. In 2.0.0, `buildTokenTransaction()` returned an empty whitelist in the `request` of `token:offer:create` and `token:bid:create`, and then refused this `request` when the prover built the transaction again: "The offer or bid exists already". An empty whitelist now means the same as none.
- All packages contain the file `LICENSE` now. The license is still Apache-2.0.

## 2.0.0

Mina's hard fork "Mesa" of 2026 changed the proof system and raised the state of an account from 8 to 32 fields. Version 1.x does not work with Mina after the fork. Version 2.0.0 works with o1js 3.1.0, and only with contracts that were deployed after the fork.

- [For all packages](#for-all-packages)
- [Security fixes](#security-fixes)
- What to change: [api](#silvana-oneapi), [mina-utils](#silvana-onemina-utils), [storage](#silvana-onestorage), [token](#silvana-onetoken), [nft](#silvana-onenft), [upgradable](#silvana-oneupgradable), [abi](#silvana-oneabi), [prover](#silvana-oneprover), [mina-prover](#silvana-onemina-prover), [orderbook](#silvana-oneorderbook), [agent and mina-curves](#silvana-oneagent-silvana-onemina-curves)
- [Removed](#removed)

### For all packages

- Node 26 or newer is required.
- The packages that use o1js need exactly version 3.1.0. It is a peer dependency: install it in your app.
- Update all packages `@silvana-one/*` together. Do not mix 1.x and 2.x.
- The verification keys of all contracts are new. Compile your own contracts and programs again, and do not use an old cache folder of `compile()`.
- Zeko and `mina:testnet` are not supported any more. The networks are `mina:mainnet`, `mina:devnet`, `mina:lightnet` and `mina:local`.
- The type declarations are more exact. In 1.x, some types of o1js in them were `any`, for example the state field `paused` of a token. So TypeScript can now find errors in your code that it did not find before.
- If your project creates its own declaration files, TypeScript can ask for a type annotation where you export such a value (error TS2742, or TS2883 in TypeScript 6). Write the type:

```ts
// 2.0.0
import { FungibleToken } from "@silvana-one/token";
import { Bool, PublicKey, State } from "o1js";

const token = new FungibleToken(PublicKey.empty());
export const paused: State<Bool> = token.paused;
```

### Security fixes

The security audit by Veridise covered only the NFT standard of version 1.x. The changes since then, also those in this version, were reviewed only internally.

Tokens:

- Offer and Bid: a stranger could initialize the contract a second time and take all tokens of an offer, or the whole deposit of a bid. Now `initialize()` works only once.
- Advanced admin: with an empty whitelist everybody could mint. Now nobody can, unless `anyoneCanMint` or `requireAdminSignatureForMint` is set.
- Advanced admin: a whitelisted address could mint more than its limit. Also, anyone could use up the limit of another address without minting.
- Bonding curve: a seller could pay a lower fee than the contract asks for. When the tracked supply was zero, anyone could take the rest of the reserve.
- Bonding curve: after many redemptions, anyone could buy tokens for less than the reserve per token, redeem them at once and take MINA from the other holders. Now a mint cannot be cheaper than the reserve per token.
- Bonding curve: the owner could change the admin contract or the code of the token, create tokens without a payment and take the reserve. Or the owner could pause the token, so that nobody could redeem. Now the owner can do none of this.
- Bonding curve: the fee master could stop all redemptions by refusing payments. Now a refused fee stays in the reserve.
- Bonding curve: a mint or a redemption could not be proved if somebody else had used the curve after the user signed.

NFTs:

- Auction: the winner could take the deposit back and still get the NFT.
- Auction: a bidder whose account cannot receive payments could stop all later bids. Now such a deposit stays in the contract, and the bidder can claim it later.
- Auction: a seller could choose an end or a withdraw period so late that a deposit was locked for years. Now both have a limit.
- Collection: a contract that an NFT names as its owner or as its approved address could use the token rights of the collection. `Collection` and `AdvancedCollection` now refuse such a contract.
- Advanced admin: anyone could start an upgrade that the validators had approved. Now the admin must sign it.
- Bid: a stranger could initialize the contract a second time and take the deposit.
- Advanced admin: a whitelisted address could mint an NFT that the creator never approved.

Upgrade authority:

- One validator could pass any vote. The proof of a vote could start with votes that nobody gave.
- The signature of a validator did not include the vote. Whoever made the proof could change a "no" to a "yes".
- Whoever sent the last proof could change the time from which an upgrade is valid.
- A stranger could initialize the contract a second time.
- An old decision of the validators was valid again when they returned to an earlier list of validators.

Transactions of `@silvana-one/abi`:

- `nft:buy` did not check for which NFT the offer is, or its price. A buyer could pay for another NFT, or pay more than expected.
- `token:offer:buy` and `token:bid:sell` did not notice that the owner had changed the price.
- `token:bid:sell` did not check for which token the bid is. A bid for another token could take that token from the seller.
- The builders accepted a bonding curve or a collection whose deployer could change it with a signature. The deployer could take the reserve, or take back an NFT after the sale.

Prover:

- `NftAPI` and `TokenAPI` do not send private keys to the cloud any more. If a request had such a field, version 1.x sent it, and the cloud stored it. Replace such keys.

### @silvana-one/api

- `config()` accepts only the chains `mina:mainnet` and `mina:devnet`. The new parameter `baseUrl` sets another server with the same API.
- With `throwOnError: false`, a network failure is now returned in `error`, and `response` is `undefined`. Before, the function threw an exception. The default of `config()` is still `throwOnError: true`.

```ts
// 1.2.24
import { getTokenInfo } from "@silvana-one/api";

try {
  const { data, error } = await getTokenInfo({
    body: { tokenAddress: "B62..." },
    throwOnError: false,
  });
  if (error) console.error("The server refused the request", error);
  else console.log(data);
} catch (error) {
  console.error("No connection", error);
}
```

```ts
// 2.0.0
import { getTokenInfo } from "@silvana-one/api";

const { data, error, response } = await getTokenInfo({
  body: { tokenAddress: "B62..." },
  throwOnError: false,
});
if (response === undefined) console.error("No connection", error);
else if (error) console.error("The server refused the request", error);
else console.log(data);
```

- `price` is now required for `nft:buy`, `token:offer:buy` and `token:bid:sell`. It is the highest price that the buyer accepts, or the lowest one that the seller accepts. The server does not build the transaction if the price has become worse. For `nft:buy` it is in MINA, like `nftSellParams.price`:

```ts
// 2.0.0
import { buyNft } from "@silvana-one/api";

await buyNft({
  body: {
    txType: "nft:buy",
    sender: "B62...",
    collectionAddress: "B62...",
    nftAddress: "B62...",
    nftBuyParams: { price: 10 },
  },
});
```

- The answers for `token:mint` and `token:redeem` with a bonding curve contain new fields in `request`: `minSupply`, or `minReserve` and `maxSupply`. Send `request` to the prover unchanged.
- `slippage` of `token:redeem` is now 5 by default (0.5%), before 50 (5%). It is always deducted from the payment, also if nothing has changed.
- `auth` in a single request does not replace the API key from `config()` any more. Use `headers`:

```ts
// 1.2.24
import { getTokenInfo } from "@silvana-one/api";

await getTokenInfo({
  body: { tokenAddress: "B62..." },
  auth: () => "another key",
});
```

```ts
// 2.0.0
import { getTokenInfo } from "@silvana-one/api";

await getTokenInfo({
  body: { tokenAddress: "B62..." },
  headers: { "x-api-key": "another key" },
});
```

- The type of a custom `fetch` is now `typeof fetch`. The function still gets one `Request`.
- A response with the status 204 gives `data: null`, before `{}`.
- `networks` has other nodes for devnet and mainnet. Give only one of the Mina nodes to `Mina.Network()`: o1js sends each request to two nodes of a list and takes the fastest answer, even if it is an error.

### @silvana-one/mina-utils

- `initBlockchain()`: `customMinaNodeUrl` and `customMinaArchiveNodeUrl` are now stronger than the environment variables `MINA_NODE_URL` and `MINA_ARCHIVE_NODE_URL`. Before, the environment variables were stronger.
- `initBlockchain()` throws an error if the node belongs to another network than `chain`, on devnet and mainnet. It returns only the Mina node that it uses.
- `DEPLOYERS` is a list of private keys with commas between them. In 1.x this variable never worked.
- `getAccountNonce()` also counts the transactions that wait in the node, with or without an API key of BlockBerry.
- `fetchMinaAccount()` and `accountBalance()` work on a local blockchain without a node.
- `pinJSON()` uses the V3 API of Pinata. The JWT needs the permission to write files. The function `pinJSON()` of `@silvana-one/storage` has the same change.
- New: `atomicFileSystemCache()`, a cache for `compile()` that several processes can use at the same time, and `isLocalBlockchain()`.

### @silvana-one/storage

- `Whitelist.load(name)` has a new parameter: the name that was given to `Whitelist.create()`. By default it is `whitelist`, as before.
- New: `setRemainingStateToZero()` for the `initialize()` method of a contract, and `assertUnusedStateZero()`. They help with the 32 state fields. A contract gets `provedState` only if one method with a proof sets all of the fields.

```ts
// 2.0.0
import { setRemainingStateToZero } from "@silvana-one/storage";
import { Bool, Field, method, SmartContract, State, state } from "o1js";

class Counter extends SmartContract {
  @state(Field) value = State<Field>();

  @method async initialize(value: Field) {
    this.account.provedState.requireEquals(Bool(false));
    this.value.set(value);
    setRemainingStateToZero(this.self); // sets the other 31 fields
  }
}
```

### @silvana-one/token

- `FungibleTokenOfferContract` and `FungibleTokenBidContract`: the whitelist moved from `deploy()` to `initialize()`. Call both in the same transaction.

```ts
// 1.2.24
import {
  FungibleTokenBidContract,
  FungibleTokenOfferContract,
} from "@silvana-one/token";
import { Whitelist } from "@silvana-one/storage";
import { PublicKey, UInt64 } from "o1js";

async function initialize(
  offer: FungibleTokenOfferContract,
  bid: FungibleTokenBidContract,
  seller: PublicKey,
  token: PublicKey,
  amount: UInt64,
  price: UInt64
) {
  const whitelist = Whitelist.empty();

  await offer.deploy({ whitelist });
  await offer.initialize(seller, token, amount, price);

  await bid.deploy({ whitelist });
  await bid.initialize(token, amount, price);
}
```

```ts
// 2.0.0
import {
  FungibleTokenBidContract,
  FungibleTokenOfferContract,
} from "@silvana-one/token";
import { Whitelist } from "@silvana-one/storage";
import { PublicKey, UInt64 } from "o1js";

async function initialize(
  offer: FungibleTokenOfferContract,
  bid: FungibleTokenBidContract,
  seller: PublicKey,
  token: PublicKey,
  amount: UInt64,
  price: UInt64
) {
  const whitelist = Whitelist.empty();

  await offer.deploy();
  await offer.initialize(seller, token, amount, price, whitelist);

  await bid.deploy();
  await bid.initialize(token, amount, price, whitelist);
}
```

- The accounts of a Bid, of the advanced admin and of the bonding curve admin have the permission `access: proof()`. A plain payment to them fails: use the methods of the contract, for example `bid()`. The token contract does not have to approve a Bid.
- `FungibleTokenBondingCurveAdmin`: call `deploy()` and `initialize()` in the same transaction. `deploy()` does not set the state any more. The arguments are the same.
- `FungibleTokenBondingCurveAdmin.initialize()`: `startPrice` and `curveK` must be above zero, and the fee must not be above 10%.
- `FungibleTokenBondingCurveAdmin.mint()` fails if the price is lower than the reserve per token. After redemptions, this can be more than the price of the curve.
- `FungibleTokenBondingCurveAdmin.mint()` and `redeem()` have new arguments. Calculate them before the transaction with `mintLimit()` and `redeemLimits()`:

```ts
// 1.x
await curve.mint(to, amount, price);
await curve.redeem(amount, minPrice, slippage);

// 2.0.0
const minSupply = curve.mintLimit(price);
await curve.mint(to, amount, price, minSupply);

const { minReserve, maxSupply } = curve.redeemLimits(slippage);
await curve.redeem(amount, minPrice, minReserve, maxSupply);
```

- `FungibleTokenBondingCurveAdmin`: the method `updateVerificationKey()` is removed. It could never succeed with the permissions of the contract.
- `FungibleTokenBondingCurveAdmin`: `setAdmin()`, `pause()` and `updateVerificationKey()` of the token fail.
- `AdvancedAdminData.new()`: without `totalSupply`, the supply is not limited. In 1.x it was 0, so nobody could mint.
- `FungibleTokenAdvancedAdmin`: `canMint()` works only when the token contract calls it. To let everybody mint, set `anyoneCanMint`. An empty whitelist is not enough any more.

### @silvana-one/nft

- `BidFactory()`: the whitelist, the bids and the storage moved from `deploy()` to `initialize()`.

```ts
// 1.2.24
import {
  BidFactory,
  Collection,
  type NFTCollectionContractConstructor,
} from "@silvana-one/nft";
import { Storage } from "@silvana-one/storage";
import { Field, PublicKey, UInt64 } from "o1js";

const Bid = BidFactory({
  collectionContract: () =>
    Collection as unknown as NFTCollectionContractConstructor,
});

async function deployBid(address: PublicKey, bids: Field, storage: Storage) {
  const whitelist = Field(0); // anyone can sell
  const amount = UInt64.from(10e9);
  const maxPoints = UInt64.from(100);
  const bid = new Bid(address);
  await bid.deploy({ whitelist, bids, storage });
  await bid.initialize(amount, maxPoints);
}
```

```ts
// 2.0.0
import {
  BidFactory,
  Collection,
  type NFTCollectionContractConstructor,
} from "@silvana-one/nft";
import { Storage } from "@silvana-one/storage";
import { Field, PublicKey, UInt64 } from "o1js";

const Bid = BidFactory({
  collectionContract: () =>
    Collection as unknown as NFTCollectionContractConstructor,
});

async function deployBid(address: PublicKey, bids: Field, storage: Storage) {
  const whitelist = Field(0); // anyone can sell
  const amount = UInt64.from(10e9);
  const maxPoints = UInt64.from(100);
  const bid = new Bid(address);
  await bid.deploy();
  await bid.initialize(amount, maxPoints, whitelist, bids, storage);
}
```

- `AuctionFactory()`: before a bid, check the auction with `AuctionRefunds.assertCovered()`. It throws an error if the auction cannot return all deposits. If `bid()` fails because the previous bidder cannot receive the deposit, use `bidWithDeferredRefund()`. That bidder can get the deposit later with `claimRefund()`.

```ts
// 2.0.0
import {
  AuctionFactory,
  AuctionRefunds,
  Collection,
  type NFTCollectionContractConstructor,
} from "@silvana-one/nft";
import { fetchAccount, PublicKey, UInt64 } from "o1js";

const Auction = AuctionFactory({
  collectionContract: () =>
    Collection as unknown as NFTCollectionContractConstructor,
});

/** Call it inside of Mina.transaction(). */
async function placeBid(
  auctionAddress: PublicKey,
  bidder: PublicKey,
  price: UInt64,
  refunds: AuctionRefunds,
  previousBidderCanReceive: boolean
) {
  const auction = new Auction(auctionAddress);
  if (previousBidderCanReceive) await auction.bid(price, bidder);
  else
    await auction.bidWithDeferredRefund(
      price,
      bidder,
      refunds.getWitness(refunds.count)
    );
}

async function loadRefunds(auctionAddress: PublicKey) {
  await fetchAccount({ publicKey: auctionAddress });
  const auction = new Auction(auctionAddress);
  const refunds = AuctionRefunds.fromEvents(await auction.fetchEvents());
  refunds.assertCovered(auction);
  return refunds;
}
```

- An archive node returns the events of at most 10,000 blocks at once. For an older auction, call `fetchEvents(from, to)` for each part and join the results.
- `AuctionFactory()`, other changes:
  - `settleAuctioneerPayment()` has no parameter any more. It pays the sale fee, once.
  - `withdrawPeriod` must be from 2 to 20,000 slots. Bids are possible only during the last 60,000 slots before the end. The sale fee of the minimum price must not be less than `transferFee`.
  - `approvedSettleAuction()` and `approvedWithdrawNFT()` are for collections that require the approval of every transfer.
  - After `withdraw()`, the NFT cannot be sold in this auction any more. The owner takes it back with `withdrawNFT()`.
  - `Auction` and `AuctionState` have new fields.

```ts
// 1.2.24
import { AuctionFactory } from "@silvana-one/nft";
import { UInt64 } from "o1js";

type Auction = InstanceType<ReturnType<typeof AuctionFactory>>;

async function settle(auction: Auction, saleFee: UInt64) {
  await auction.settleAuctioneerPayment(saleFee);
}
```

```ts
// 2.0.0
import { AuctionFactory } from "@silvana-one/nft";

type Auction = InstanceType<ReturnType<typeof AuctionFactory>>;

async function settle(auction: Auction) {
  await auction.settleAuctioneerPayment();
}
```

- `OfferFactory()`: use the new method `approvedBuy()` in a collection that requires the approval of every transfer.
- `NFTAdvancedAdmin`: `canChangeVerificationKey()` needs the signature of the admin. `deploy()` refuses `isPaused` without `canPause`, and `transferOwnership()` refuses the empty address.
- `CollectionFactory()`: if you call it directly, wrap your admin, owner, approval and update contracts with the new `withoutTokenRights()`. `NonFungibleTokenContractsFactory()` does this for you.
- `NFTGameProgram`: when the winner gets the NFT, the address that the old owner approved is removed.
- The accounts of the Offer, the Bid, the Auction and the Bulletin board have the permission `access: proof()`. A plain payment to them fails. To add MINA to a Bid, call `deposit()`.
- `NFTStateStruct.fromAccount()` expects 32 state fields, and the 24 fields that the NFT does not use must be zero.
- `@silvana-one/token` is not a peer dependency any more.

### @silvana-one/upgradable

- A validator now signs the decision together with the vote. Signatures of 1.x are not valid.

```ts
// 1.2.24
import { ValidatorsDecision } from "@silvana-one/upgradable";
import { PrivateKey, Signature } from "o1js";

function signVote(validator: PrivateKey, decision: ValidatorsDecision) {
  return Signature.create(validator, ValidatorsDecision.toFields(decision));
}
```

```ts
// 2.0.0
import { ValidatorsDecision } from "@silvana-one/upgradable";
import { Bool, PrivateKey, Signature } from "o1js";

function signVote(
  validator: PrivateKey,
  decision: ValidatorsDecision,
  vote: { yes: Bool; no: Bool; abstain: Bool }
) {
  return Signature.create(validator, decision.createVoteMessage(vote));
}
```

- `updateDatabase()` has no parameter `validators` any more:

```ts
// 1.2.24
import {
  ValidatorsState,
  ValidatorsVotingProof,
  VerificationKeyUpgradeAuthority,
} from "@silvana-one/upgradable";
import { VerificationKey } from "o1js";

async function updateDatabase(
  authority: VerificationKeyUpgradeAuthority,
  proof: ValidatorsVotingProof,
  vk: VerificationKey,
  validators: ValidatorsState
) {
  await authority.updateDatabase(proof, vk, validators);
}
```

```ts
// 2.0.0
import {
  ValidatorsVotingProof,
  VerificationKeyUpgradeAuthority,
} from "@silvana-one/upgradable";
import { VerificationKey } from "o1js";

async function updateDatabase(
  authority: VerificationKeyUpgradeAuthority,
  proof: ValidatorsVotingProof,
  vk: VerificationKey
) {
  await authority.updateDatabase(proof, vk);
}
```

- `updateValidatorsList(validators, storage, proof, vk)`: `validators` is the new list. It must be the same as `updateValidatorsList` in the decision that the validators voted for. In 1.x the list could never change.
- `message` of a decision must be the new state field `listNumber` of the contract: how many times the validators have changed their list. Read it before the vote.
- The proof must include all votes from the start: its input is `ValidatorsDecisionState.startVoting(decision)`. More than a half of all validators must vote "yes".
- Call `deploy()` and `initialize()` in the same transaction. The account has the permission `access: proof()`.
- `checkValidatorsDecision()` has no parameter for the validators any more. The functions `assertEquals()` compare all fields and take an error message.
- `VerificationKeyUpgradeAuthorityErrors` is exported.

### @silvana-one/abi

- `buildNftMintTransaction()` and `buildNftCollectionLaunchTransaction()` return the slot in which the mint expires in `request`. If you build the transaction again, for example in a prover, use this `request` and not your own arguments. Otherwise the two transactions are different, and the signature is not valid.

```ts
// 2.0.0
import { buildNftMintTransaction } from "@silvana-one/abi";
import type { NftMintTransactionParams } from "@silvana-one/api";

async function build(args: NftMintTransactionParams) {
  const { tx, request } = await buildNftMintTransaction({
    chain: "mina:devnet",
    args,
  });
  return { tx: tx.toJSON(), request }; // before: args
}
```

- `buildTokenLaunchTransaction()`: `totalSupply: 0` means that nothing can be minted. Before, it meant that the supply is not limited. `decimals: 0` means 0, before 9. Leave a field out to get the default.
- `buildNftTransaction()` with `nft:buy` checks the offer: its verification key, the collection, the NFT and the price. Collections and NFTs with an unknown verification key are refused.
- `buildNftCollectionLaunchTransaction()` throws an error if the `creator` has no account, because transfers with a fee would fail.
- `buildTokenTransaction()` checks a bonding curve before somebody buys the token or bids for it: the permissions, the state, the reserve and the vesting schedules of the curve, of its token contract and of the accounts that count the supply. It cannot see tokens that were created before the token contract was deployed. So offer only tokens that your own service launched, or whose deployment you have checked.
- `buildTokenTransaction()` with `token:airdrop` throws an error. Build one `token:transfer` for each recipient.
- `token:offer:create` and `token:bid:create` throw an error if the offer or bid exists already and `whitelist` is set. Use `token:offer:whitelist` or `token:bid:whitelist`.
- `buildTokenTransaction()` returns the limits `minSupply`, `minReserve` and `maxSupply` of a bonding curve in `request`. Give this `request` to the prover, and not your own arguments. Otherwise the proof can fail when the curve has changed. A server must remove these three fields from a new request of a user: with false limits, only `price` protects the user.
- `developerFee` is now also paid when a bonding curve token is launched, minted or redeemed.
- Whitelists that the builders save now have the name that the contracts look for. In 1.x they had the symbol of the token as the name, so with such a whitelist nobody could mint, buy or sell.
- The transaction type `token:offer:whitelist` works now.
- `getContractInfo()` throws an error for a contract that was deployed before the fork. Together with the builders, it also throws an error if a state field that a contract does not use is not zero.
- `@silvana-one/upgradable` is a new peer dependency. `@silvana-one/mina-utils` is not one any more.
- New: `ACCOUNT_CREATION_FEE`, `contractStateSize`, `assertContractState()` and `preMesaContracts`.

### @silvana-one/prover

- New in `Cloud`: `env`, the environment variables of the agent, and `cacheReadOnly`, which is true if the job must not change the cache folder.
- New: `isEnvironmentPoisoned(error)` tells whether an error has damaged the process. Call `cloud.forceWorkerRestart()` only after such an error.

```ts
// 2.0.0
import { Cloud, isEnvironmentPoisoned } from "@silvana-one/prover";

async function runJob(cloud: Cloud, prove: () => Promise<string>) {
  try {
    return await prove();
  } catch (error) {
    if (isEnvironmentPoisoned(error)) await cloud.forceWorkerRestart();
    throw error;
  }
}
```

### @silvana-one/mina-prover

- `NftAPI` and `TokenAPI` remove private keys from the data for the cloud, see [Security fixes](#security-fixes).
- New: the parameter `apiUrl` of `zkCloudWorkerClient`, `NftAPI` and `TokenAPI` sets another server. It must start with `https://`.
- `LocalCloud` has the new parameter `env`. Its `forceWorkerRestart()` writes a message and does not throw an error any more.

### @silvana-one/orderbook

- The operations for locks are removed, see [Removed](#removed). The other messages and all clients are the same.
- New: `UsdcxRelayService` with its messages. For the USDCx bridge, it reads data from Ethereum and from Circle's xReserve, and sends signed transactions to Ethereum.
- If you use `@connectrpc/connect-node` or `@connectrpc/connect-web`, install version 2.4.2 or newer.

### @silvana-one/agent, @silvana-one/mina-curves

The code has not changed. Only Node 26 is required, and the dependencies are newer.

### Removed

| Package | Removed |
| --- | --- |
| api | `Zeko`, `ZekoAlphaNet`, `MesaTestnet`, `getCurrentZekoSlot()` and `fetchZekoFee()`, and the chains `zeko:testnet`, `zeko:alphanet` and `mina:testnet` |
| nft | `NFTSharesFactory()` with its contracts `NFTSharesAdmin` and `NFTSharesOwner` and their types, `NonFungibleTokenBidContractDeployProps` |
| token | `FungibleTokenClaimContract`, `FungibleTokenClaimContractDeployProps`, `FungibleTokenOfferContractDeployProps` and `FungibleTokenBidContractDeployProps` |
| upgradable | the names `mina:testnet`, `zeko:mainnet` and `zeko:devnet` in `ChainId` |
| abi | the name `FungibleTokenClaimContract` in the list of the contracts and their keys |
| orderbook | `LockHoldingsParams`, `ProcessLockUnlockRequestsParams`, `ResizeLockParams`, `TerminateLockParams`, `VotingAllocation` and `VotingRequest` with their schemas, and the four operations for locks in `TransactionOperation` and in `params` of `PrepareTransactionRequest` |
