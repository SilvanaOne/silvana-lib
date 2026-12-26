# @silvana-one/storage

Off-chain data for contracts on Mina: IPFS references, whitelists and indexed Merkle maps. The package also has helpers for the state of a contract.

## Install

```sh
npm install @silvana-one/storage o1js@3.1.0
```

It needs Node 26 or newer, or a bundler for the browser.

## Storage

`Storage` keeps an IPFS hash in two fields of the state:

```ts
import { createIpfsURL, Storage } from "@silvana-one/storage";

const hash = "bafkreiabcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst";
const storage = Storage.fromString(hash);
console.log(createIpfsURL({ hash: storage.toString() }));
```

## Whitelist

A whitelist has addresses and the largest amount for each of them. The list is a file on IPFS, the contract stores only its root.

```ts
import { Whitelist } from "@silvana-one/storage";
import { PrivateKey } from "o1js";

const address = PrivateKey.random().toPublicKey();
const { whitelist, json } = await Whitelist.create({
  list: [{ address, amount: 10_000_000_000 }],
  pin: false, // true by default: uploads the list with Pinata
});
console.log(whitelist.toString(), json);
```

In a contract, `whitelist.getWhitelistedAmount(address)` returns the amount as an option. An empty whitelist (`Whitelist.empty()`) returns the largest possible amount for every address. So check `whitelist.isSome()` if an empty list must not allow everybody.

## Merkle maps

- `serializeIndexedMap()` and `deserializeIndexedMerkleMap()` convert an `IndexedMerkleMap` of o1js to JSON and back.
- `saveIndexedMerkleMap()` and `loadIndexedMerkleMap()` do the same with a file on IPFS.

## State of a contract

A Mina account has 32 state fields. `initialize()` can run only once if it checks `provedState` and sets all 32 fields. `setRemainingStateToZero()` sets those that your contract does not use:

```ts
import { setRemainingStateToZero } from "@silvana-one/storage";
import { Bool, Field, method, SmartContract, State, state } from "o1js";

class Counter extends SmartContract {
  @state(Field) value = State<Field>();

  @method async initialize(value: Field) {
    this.account.provedState.requireEquals(Bool(false));
    this.value.set(value);
    setRemainingStateToZero(this.self);
  }
}
```

Off-chain, `assertUnusedStateZero()` checks that the other fields are zero.

## Environment variables

| Variable | What it is |
| --- | --- |
| `PINATA_JWT` | JWT of [Pinata](https://pinata.cloud) with the permission to write files. `pinJSON()` needs it if you do not pass `auth`. Do not use it in the browser. |
| `PINATA_IPFS_GATEWAY` | URL of the IPFS gateway, for example `https://example.mypinata.cloud/ipfs/` |
| `PINATA_GATEWAY_TOKEN` | Token of the gateway |

All of them also work with the prefixes `NEXT_PUBLIC_` and `REACT_APP_`.

## License

Apache-2.0
