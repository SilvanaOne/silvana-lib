# @silvana-one/mina-utils

Helpers for o1js: networks, accounts, nonces, sending transactions, IPFS.

## Install

```sh
npm install @silvana-one/mina-utils @silvana-one/api o1js@3.1.0
```

It needs Node 26 or newer, or a bundler for the browser.

## Networks

Call `initBlockchain()` once, before you use o1js:

```ts
import { accountBalanceMina, initBlockchain } from "@silvana-one/mina-utils";

const { keys } = await initBlockchain({
  chain: "mina:local", // or "mina:devnet", "mina:mainnet", "mina:lightnet"
  deployersNumber: 2,
  proofsEnabled: false, // only for the local blockchain
});
console.log(await accountBalanceMina(keys[0]));
```

- The nodes come from the parameters `customMinaNodeUrl` and `customMinaArchiveNodeUrl`. If they are not set, they come from the environment variables `MINA_NODE_URL` and `MINA_ARCHIVE_NODE_URL`, or from the list in `@silvana-one/api`.
- On devnet and mainnet, the function throws an error if the node belongs to another network.
- `keys` are test accounts on the local blockchain and on lightnet. On devnet and mainnet they come from the environment variable `DEPLOYERS`: private keys with commas between them.
- One process can use only one network.

## Transactions

```ts
import {
  fetchMinaAccount,
  getAccountNonce,
  initBlockchain,
  sendTx,
} from "@silvana-one/mina-utils";
import { AccountUpdate, Mina } from "o1js";

const { keys } = await initBlockchain({
  chain: "mina:local",
  deployersNumber: 2,
});
const [sender, receiver] = keys;

await fetchMinaAccount({ publicKey: sender });
const nonce = await getAccountNonce({ account: sender.toBase58() });
const tx = await Mina.transaction(
  { sender, fee: 100_000_000, nonce },
  async () => {
    const update = AccountUpdate.createSigned(sender);
    update.send({ to: receiver, amount: 1_000_000_000 });
  }
);
await tx.prove();

// waits until the transaction is in a block
const sent = await sendTx({ tx: tx.sign([sender.key]), description: "payment" });
if (sent?.status !== "included") throw new Error("The transaction failed");
```

`getAccountNonce()` also counts the transactions that wait in the node. `createTransactionPayloads()` and `parseTransactionPayloads()` convert a transaction for a wallet or a prover, and back.

## Cache for `compile()`

`atomicFileSystemCache()` is a cache that several processes can use at the same time. It works only in Node.

```ts
import { atomicFileSystemCache } from "@silvana-one/mina-utils";
import { Field, method, SmartContract, State, state } from "o1js";

class Example extends SmartContract {
  @state(Field) value = State<Field>();

  @method async setValue(value: Field) {
    this.value.set(value);
  }
}

await Example.compile({ cache: atomicFileSystemCache("./cache/o1js-3.1.0") });
```

Use a new folder for each version of o1js.

## Environment variables

| Variable | What it is |
| --- | --- |
| `MINA_NODE_URL`, `MINA_ARCHIVE_NODE_URL` | Nodes for `initBlockchain()` |
| `DEPLOYERS` | Private keys for `initBlockchain()`, with commas between them. Only for a server. |
| `PINATA_JWT` | JWT of [Pinata](https://pinata.cloud) with the permission to write files, for `pinJSON()`. Only for a server. |
| `PINATA_IPFS_GATEWAY`, `PINATA_GATEWAY_TOKEN` | IPFS gateway for `createIpfsURL()` |

The variables for the nodes also work with the prefix `NEXT_PUBLIC_`.

## License

Apache-2.0
