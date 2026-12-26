# Running Tests for NFT Standard

## Installation

```
git clone https://github.com/SilvanaOne/silvana-lib
cd silvana-lib
npm i
npm run build
```

## Setup environment

The tests need Node 26 or later.

Tests on the local network and on lightnet need no keys: they create their own accounts and use an in-memory replacement for IPFS.

Tests on devnet need a Pinata key and funded accounts:

```sh
mkdir -p data/mesa
cp -n packages/nft/.env.example data/mesa/secrets.env
```

Fill in the values. The `data` folder is ignored by git. To use a file in another place, set `ENV_FILE` to its absolute path.

`TEST_KEYS_FILE` is the absolute path of a JSON file with funded devnet accounts:

```json
{ "accounts": [{ "privateKey": "EK...", "publicKey": "B62..." }] }
```

The auction tests use 16 accounts, the contract tests 12, the zkprogram tests 7, the mint and bulletin board tests 2.

100 MINA on every account are enough for all the runs of `npm run nft:devnet`. A run that breaks off can leave up to 30 MINA of an account in its contracts. On the local network and on lightnet the tests fill up the accounts themselves.

## Running tests

Run the tests from the root folder of the repo.

### Local network

One suite:

```sh
npm run nft:local:contract
```

All suites with all combinations of their options:

```sh
npm run nft:local
```

A failed run does not stop the others. The failed ones are listed at the end.

The first run compiles all contracts and needs the most memory. If it runs out of memory, start it again: the compiled keys are in the cache by then.

To check only the logic of the contracts, turn the proofs off. A suite then takes a few minutes:

```sh
PROOFS=false npm run nft:local:contract
```

### Some of the combinations

`contract`, `auction` and `zkprogram` run with every combination of their options. From the `packages/nft` folder:

```sh
npm run local:contract:matrix
```

| Variable       | Meaning                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| `RERUN=6`      | run only combination 6: 1-6 for `auction`, 1-4 for `contract`, 1-2 for `zkprogram`                        |
| `JOBS=2`       | run two combinations at the same time, not on devnet; with proofs on, each one needs several GB of memory |
| `PROOFS=false` | skip the proofs, local network only                                                                       |

### Lightnet network

```sh
zk lightnet start
npm run nft:lightnet
```

### Devnet network

```sh
npm run nft:devnet
```

It takes about a day. The combinations run one by one, because they use the same accounts. If the devnet node is unstable, some of them can fail. They are listed at the end. Run each of them again with its number, from the `packages/nft` folder:

```sh
RERUN=6 npm run devnet:auction:matrix
```

`mint` and `bb` have no combinations. Run them again with `npm run devnet:mint` and `npm run devnet:bb`.

### Test coverage

Test coverage results:

https://docs.minanft.io/coverage/

| **Contract**   | **Test Statements Coverage** |
| -------------- | ---------------------------- |
| NFT            | 100%                         |
| Collection     | 99.65%                       |
| Standard Admin | 100%                         |
| Advanced Admin | 98.33%                       |
| Auction        | 100%                         |
| Offer          | 100%                         |
| Bid            | 98.97%                       |

To rerun:

```sh
npm run nft:coverage
```

It takes few hours to rerun

## Examples

### Auction example

In legal terms, an auction has several stages, and each of them is a separate transaction:

- A binding agreement to sell the NFT for at least the minimum price, until the end of the auction
- A binding agreement to buy the NFT for the price of the bid
- The sale to the highest bidder, together with the transfer of the NFT
- The payment to the seller
- The payment of the commission to the auctioneer

#### The steps

1. The collection and its admin contract are deployed, and an NFT is minted and transferred to its first owner.
2. The owner deploys the Auction contract and approves it to transfer the NFT. The minimum price is 10 MINA.
3. Bidder 1 bids 15 MINA. The contract holds the deposit.
4. Bidder 2 bids 18 MINA. The same transaction returns 15 MINA to bidder 1. If bidder 1 can't receive payments, the bid is made with `bidWithDeferredRefund()`, and `claimRefund()` pays bidder 1 later.
5. After the end of the auction, `settleAuction()` transfers the NFT to bidder 2.
6. `settlePayment()` pays the price without the commission to the owner.
7. `settleAuctioneerPayment()` pays the commission to the auctioneer.

Anyone can send the transactions of steps 5-7, so a bot can do it.

#### When the NFT cannot be sold

The transfer can be impossible, for example because the admin contract does not allow it. After the end of the auction and the withdraw period, `withdraw()` returns the deposit to the highest bidder, and `withdrawNFT()` returns the NFT to the owner. Once the deposit is returned, the NFT cannot be sold in this auction. So settle the auction before the withdraw period is over.

#### Limits

- The withdraw period is at most 20,000 slots.
- Bids are possible only during the last 60,000 slots before the end of the auction, so a deposit is never locked for longer than both periods together.
- The commission of the auctioneer must cover the transfer fee of the collection.

### Game example

The game is a simple game of guessing the 7 numbers that represent the hex number of the colors encoded in the phrase "Richard Of York Gave Battle In Vain"

The player can update the metadata of his NFT to put the number of colors he guessed right. The first ANY player to guess all 7 colors wins the game and can claim the NFT.

#### The steps

1. Default contract factory is used:

```typescript
const { Collection } = NonFungibleTokenContractsFactory({
  adminContract: NFTAdmin,
  updateFactory: () => ColorGame,
});
```

2. Contracts are compiled
3. Collection and NFT admin are deployed
4. NFT is minted by the creator of the Collection, setting

- the owner to first player
- canChangeMetadata to true
- canChangeStorage to true
- canChangeOwnerByProof to true
- canTransfer to true

5. First player is playing the game, guessing 4 colors right
6. The NFT is updated by the first player to put the number of colors he guessed right and the highest color - indigo by creating a proof with Zkprogram updating the NFT metadata. During the update, the proof public output is checked against the game contract state to ensure that the score, owner and the highest color are updated correctly.
7. The second player is playing the game, guessing 7 colors right
8. The NFT is updated by the second player (who is the winner and NOT owner of the NFT) to put the number of colors he guessed right and the highest color - violet by creating a proof with Zkprogram updating the NFT metadata. During the update, the proof public output is checked against the game contract state to ensure that the score, owner and the highest color are updated correctly. This update includes the transfer of the NFT to the second player.
