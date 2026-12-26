# Verification keys

A verification key belongs to one contract, one network and one version of o1js. `scripts/compile.ts` compiles all contracts and writes these files. Do not edit them by hand:

| File                                               | Content                                            |
| -------------------------------------------------- | -------------------------------------------------- |
| `packages/nft/src/vk.ts`                           | the key of the NFT contract for devnet and mainnet |
| `packages/abi/src/vk/devnet.ts`                    | the keys of all contracts for devnet               |
| `packages/abi/src/vk/mainnet.ts`                   | the keys of all contracts for mainnet              |
| `packages/nft/README.md`, section "Number of Rows" | the largest method of each contract                |

Each file with keys contains the version of o1js that made them.

`packages/abi/src/vk/pre-mesa.ts` is not generated. It lists the hashes of the contracts from before the Mesa hard fork, so that they can be recognised.

## Generate the keys

Do this after every change of a contract and after every update of o1js. Run in the root folder of the repo:

```sh
npm install
npm run build
npm run compile:devnet
npm run compile:mainnet
```

`npm run compile` runs both. The order of the two networks does not matter. Then run the fast test and commit the changed files:

```sh
npm run test:keys
```

The script does these steps:

1. It compares the `dist` folders of the packages with their sources, and builds a package again if they differ.
2. It compiles the NFT contract for devnet and mainnet, writes `packages/nft/src/vk.ts` and builds the package `nft` again.
3. It compiles all contracts of the network, each one in a new process.
4. It checks the keys and writes the table of the network. The run for devnet also writes the table of the rows. The numbers do not include the code that o1js adds to a method for checking the proofs in its arguments.

The NFT comes first, because the circuit of the Collection contains the hash of the NFT key. The script stops if the build of the package `nft` has another NFT key, or if the circuit of the Collection does not contain the new hash. So a Collection key never belongs to an old NFT key.

## When the script stops

The script ends with exit code 1 and does not write the table of the network, if

- a method has 65,536 rows or more;
- contracts that must share a key have different keys: Collection and AdvancedCollection, the two NFT offer contracts, the three FungibleToken contracts and the official one, FungibleTokenAdmin and the official one;
- a token key is not the known key of the official contract, see below;
- a key for mainnet is the same as a key for devnet;
- a key is in `pre-mesa.ts`.

If it stops after step 2, `packages/nft/src/vk.ts` can already be new. Find the reason and run the script again. `npm run test:keys` fails until all files fit together.

## Check the keys

| Command                                | What it does                                                              |
| -------------------------------------- | ------------------------------------------------------------------------- |
| `npm run test:keys`                    | compares the files with each other in a few seconds, without compiling    |
| `npm run compile:check`                | compiles all contracts for both networks and fails if a file is different |
| `npm run compile:devnet -- --check`    | the same for one network                                                  |
| `npm run compile:compare`              | compiles with the native backend and with WASM and compares the keys      |
| `npm run compile:mainnet -- --compare` | the same for one network                                                  |

These commands change no file of the repo. They need a current build, so run `npm run build` first.

Add `--only` to check or compare some of the contracts:

```sh
npm run compile:devnet -- --check --only FungibleToken,OfficialFungibleToken
npm run compile:devnet -- --compare --only NFT,Collection
```

## Backends

o1js has a native backend and a WASM backend, and both must make the same keys. The script uses the native one, because it is faster and needs less memory. For a computer without native code of o1js, use WASM:

```sh
O1JS_BACKEND=wasm npm run compile:devnet
```

o1js itself uses WASM if `O1JS_BACKEND` is missing or has a wrong value. The script looks at the code that is really loaded and stops if it is the wrong backend.

`--compare` starts each backend with an empty cache folder. With a common folder the second backend would only read the keys of the first one.

## Cache and memory

The keys are saved in `cache/keys/o1js-<version>/<network>-<backend>`, which git ignores. If a run was interrupted, the next one continues with the keys that are already there. You can delete `cache/keys` at any time.

Only one run at a time can work in this folder. A second one stops with a message.

Every contract is compiled in its own process, so one run is enough. A process that takes longer than 60 minutes is stopped.

## Update o1js

The keys of the standard token must be the keys of the official contracts, [mina-fungible-token](https://github.com/MinaFoundation/mina-fungible-token) v1.1.0. `scripts/FungibleToken.ts` and `scripts/FungibleTokenAdmin.ts` are copies of them. In addition `scripts/keys/rules.ts` lists the hashes of the official keys for each version of o1js, which were determined without this repo. With a version that is not in the list the script stops.

To add a version:

1. Create an empty project outside of this repo and install the new version of o1js.
2. Copy `FungibleToken.ts` and `FungibleTokenAdmin.ts` from the tag v1.1.0 of the official repository.
3. Compile both contracts for each network. Set the network before that: `Mina.setActiveInstance(Mina.Network({ networkId: "devnet", mina: [] }))`, and the same with `"mainnet"` in a new process.
4. Add the four hashes to `officialHashes` in `scripts/keys/rules.ts`.

Then generate all keys again, and compare the native backend with WASM.
