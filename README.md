# Silvana library

TypeScript packages for zkApps on the [Mina](https://minaprotocol.com) blockchain, and clients for Silvana services on other networks.

| Package | What it is for |
| --- | --- |
| [@silvana-one/nft](packages/nft) | NFT standard for Mina: collection, NFT and admin contracts, marketplace examples |
| [@silvana-one/token](packages/token) | Fungible token contract with several admin contracts, offers and bids |
| [@silvana-one/upgradable](packages/upgradable) | Contract that lets validators vote on new versions of other contracts |
| [@silvana-one/storage](packages/storage) | IPFS references, whitelists and Merkle maps for contracts |
| [@silvana-one/abi](packages/abi) | Builds transactions for the token and NFT contracts, and has their verification keys |
| [@silvana-one/api](packages/api) | Client of the MinaTokens API |
| [@silvana-one/mina-utils](packages/mina-utils) | Helpers for o1js: networks, accounts, nonces, sending transactions |
| [@silvana-one/mina-curves](packages/mina-curves) | Mina signatures and the Poseidon hash without o1js |
| [@silvana-one/prover](packages/prover) | Base classes for workers that make proofs in the cloud |
| [@silvana-one/mina-prover](packages/mina-prover) | Client of the cloud prover, and a local replacement for tests |
| [@silvana-one/coordination](packages/coordination) | Client of the Silvana coordination contracts on Sui |
| [@silvana-one/agent](packages/agent) | Library for Silvana agents that run in a container |
| [@silvana-one/orderbook](packages/orderbook) | Client of the Silvana orderbook |

All packages have the same version. If you use version 1.x, read the [changelog](CHANGELOG.md) first: 1.x does not work with Mina after the hard fork of 2026.

## Requirements

- Node 26 or newer.
- o1js 3.1.0, exactly this version, for the packages that use it. It is a peer dependency.
- TypeScript 5.9 or 6 is tested. Set `"skipLibCheck": true` in your `tsconfig.json`, because the type declarations of o1js have errors.

The packages work with `import` and with `require()`. Most of them also work in the browser with a bundler: the README of each package says it.

## Install

```sh
npm install @silvana-one/nft @silvana-one/storage @silvana-one/upgradable o1js@3.1.0
```

Install all packages `@silvana-one/*` in the same version.

## Build and test

```sh
git clone https://github.com/SilvanaOne/silvana-lib
cd silvana-lib
npm install
npm run build
```

The tests of a package use the build of the other packages. Build a package again after you change its `src`:

```sh
npm run build -w @silvana-one/token
```

Run one test on a local blockchain, without proofs:

```sh
cd packages/token
CHAIN=mina:local PROOFS=false npm run test test/offer-bid.test.ts
```

[TESTS.md](packages/nft/TESTS.md) describes the longer tests of the NFT contracts, also on devnet. [VK.md](VK.md) describes how the verification keys are made.

## Release

1. `npm run version 2.0.0` sets the version in all packages.
2. `npm install` updates `package-lock.json`.
3. `npm run build` and `npm run check:packages`. The second command packs all packages, installs them in an empty project and checks that they work there. It publishes nothing.
4. Commit the changes.
5. `npm run release` builds the packages and publishes them. If it stops, run it again: it skips the packages that are already published.

`npm run test:release` tests the release script without publishing.

## License

[Apache-2.0](LICENSE)
