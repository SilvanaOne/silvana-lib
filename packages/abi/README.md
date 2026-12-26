# @silvana-one/abi

Builds transactions for the contracts of [@silvana-one/token](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/token) and [@silvana-one/nft](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/nft). The package also has the verification keys of these contracts, and reads information about contracts from the blockchain.

## Install

```sh
npm install @silvana-one/abi @silvana-one/api @silvana-one/nft @silvana-one/storage @silvana-one/token @silvana-one/upgradable o1js@3.1.0
```

It needs Node 26 or newer, or a bundler for the browser.

## Usage

This example builds a transfer of a token. It does not compile a contract and does not make a proof.

```ts
import { buildTokenTransaction, fetchMinaAccount } from "@silvana-one/abi";
import { Devnet } from "@silvana-one/api";
import { Mina } from "o1js";

Mina.setActiveInstance(
  Mina.Network({ mina: Devnet.mina[0], archive: Devnet.archive[0] })
);

const sender = "B62...";
const account = await fetchMinaAccount({ publicKey: sender });
if (!account) throw new Error("The sender has no account");

const { tx, symbol } = await buildTokenTransaction({
  chain: "mina:devnet",
  args: {
    txType: "token:transfer",
    tokenAddress: "B62...",
    sender,
    to: "B62...",
    amount: 1_000_000_000,
    nonce: Number(account.nonce.toBigint()),
  },
});
console.log(symbol, tx.toPretty());
```

Then compile the contracts, call `tx.prove()`, sign and send the transaction.

| Function | What it does |
| --- | --- |
| `buildTokenLaunchTransaction()` | Creates a token with its admin contract |
| `buildTokenTransaction()` | Mint, transfer, burn, airdrop, offers, bids, whitelists, and the bonding curve |
| `buildNftCollectionLaunchTransaction()` | Creates a collection with its admin contract |
| `buildNftMintTransaction()`, `buildNftTransaction()` | Mints an NFT; transfers, approves, sells or buys it |
| `getContractInfo()` | Tells which contract has the address, and reads its state |
| `tokenBalance()` | Reads the balance of a token |

- `tokenVerificationKeys` has the verification keys for devnet and mainnet. `contractList` has the contracts with the same names.
- The functions do not support contracts that were deployed before the hard fork of 2026.
- The builders throw an error if a state field that the contract does not use is not zero.

## License

Apache-2.0
