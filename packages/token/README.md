# @silvana-one/token

Fungible token contract for Mina, with several admin contracts, offers and bids.

## Install

```sh
npm install @silvana-one/token @silvana-one/storage o1js@3.1.0
```

It needs Node 26 or newer, or a bundler for the browser.

## Contracts

| Contract | What it does |
| --- | --- |
| `FungibleToken` | The token. It is the [token contract of the Mina Foundation](https://github.com/MinaFoundation/mina-fungible-token), together with `FungibleTokenAdmin`. |
| `FungibleTokenAdmin` | The admin signs every mint and every change. |
| `FungibleTokenAdvancedAdmin` | Mint with a whitelist, a limit of the supply, or the signature of the admin. Its token is `AdvancedFungibleToken`. |
| `FungibleTokenBondingCurveAdmin` | Sells and buys back the token for a price that depends on the supply. Its token is `BondingCurveFungibleToken`. |
| `FungibleTokenOfferContract` | Sells tokens for a price in MINA, also only to a whitelist. |
| `FungibleTokenBidContract` | Buys tokens for a price in MINA, also only from a whitelist. |

`FungibleTokenContract(adminContract)` makes a token for an admin contract of your own.

## Create and mint a token

This example runs on a local blockchain without proofs:

```ts
import { FungibleToken, FungibleTokenAdmin } from "@silvana-one/token";
import { AccountUpdate, Bool, Mina, PrivateKey, UInt64, UInt8 } from "o1js";

const chain = await Mina.LocalBlockchain({ proofsEnabled: false });
Mina.setActiveInstance(chain);
const [creator, holder] = chain.testAccounts;
// With proofs, compile both contracts first:
// await FungibleTokenAdmin.compile(); await FungibleToken.compile();

const tokenKey = PrivateKey.random();
const adminKey = PrivateKey.random();
const token = new FungibleToken(tokenKey.toPublicKey());
const admin = new FungibleTokenAdmin(adminKey.toPublicKey());

const launch = await Mina.transaction(
  { sender: creator, fee: 100_000_000 },
  async () => {
    // the token, its admin contract, and the account that counts the supply
    AccountUpdate.fundNewAccount(creator, 3);
    await admin.deploy({ adminPublicKey: creator });
    await token.deploy({
      symbol: "TEST",
      src: "https://example.com/token",
      allowUpdates: true,
    });
    await token.initialize(admin.address, UInt8.from(9), Bool(false));
  }
);
await launch.prove();
await launch.sign([creator.key, tokenKey, adminKey]).send().wait();

const mint = await Mina.transaction(
  { sender: creator, fee: 100_000_000 },
  async () => {
    AccountUpdate.fundNewAccount(creator);
    await token.mint(holder, UInt64.from(5_000_000_000));
  }
);
await mint.prove();
await mint.sign([creator.key]).send().wait();

const balance = Mina.getBalance(holder, token.deriveTokenId());
console.log(balance.toString()); // 5000000000
```

`transfer(from, to, amount)` and `burn(from, amount)` work in the same way. Every new account of a token costs 1 MINA: add `AccountUpdate.fundNewAccount(sender)`.

## Rules

- Call `deploy()` and `initialize()` of a contract in the same transaction.
- An offer is an account of the token. So the token contract must approve every transaction with it: call `token.approveAccountUpdate(offer.self)` after a method of the offer. A bid does not need this.
- Do not trust the events of an offer. Its `access` permission is `none`, so anybody can add false events, for example a purchase that never happened. Read the balance of the offer instead.
- `price` of an offer or a bid is the price of 10^9 units of the token, in nanomina. For a token with 9 decimals, this is the price of one token.
- Bonding curve: a mint costs the same for every token, also for a large amount. The price rises only after the mint. It is at least the reserve per token. Call `mintLimit()` and `redeemLimits()` before the transaction for the arguments of `mint()` and `redeem()`. The owner cannot change the admin contract, pause the token or change its code. If the fee master does not accept payments, the fee stays in the reserve. The prover decides this, so somebody who holds most of the tokens and uses changed code can avoid a part of the fee. The other holders lose nothing. Use `redeem()` and not `burn()`. If somebody has burned tokens, call `sync()` at once, otherwise a stranger can take a part of their MINA. After the launch, mint a large amount first: with very few tokens, a single payment can raise the price of the curve a lot.
- `FungibleTokenAdvancedAdmin`: with an empty whitelist nobody can mint, unless `anyoneCanMint` or `requireAdminSignatureForMint` is set. The admin can change the code of this contract at any time with a signature, so the holders have to trust the admin.

[@silvana-one/abi](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/abi) builds these transactions for you.

## License

Apache-2.0
