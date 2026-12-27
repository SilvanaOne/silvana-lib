# Smoke test

It sends real transactions with all the main contracts, waits for the blocks and reads the results from the chain. Run it on the local chain at any time, and on devnet before a release.

| Flow       | What it does                                                                                        | Transactions | Costs, MINA |
| ---------- | --------------------------------------------------------------------------------------------------- | -----------: | ----------: |
| `nft`      | launches a collection, mints, transfers, offers and sells an NFT, withdraws an offer, uses a bid    |           12 |         9.2 |
| `token`    | launches a token with the standard admin, mints, transfers, creates an offer and a bid, trades      |           11 |         9.1 |
| `advanced` | the same with the advanced admin, whitelists for the mint, the offer and the bid                    |           11 |        11.1 |
| `curve`    | launches a token with a bonding curve, mints and redeems                                            |            3 |         5.3 |
| `auction`  | starts an auction, bids, outbids with a direct and with a deferred refund, claims, settles and pays |           14 |         8.4 |

The costs are for a fee of 0.1 MINA. They are the fees and 1 MINA for every new account. All the other MINA comes back to the paying account at the end.

The script uses the native backend of o1js, because WASM has a limit of 4 GB of memory, and all the contracts together need more. `O1JS_BACKEND=wasm` changes this, for example for one flow.

The transactions come from the builders of `packages/abi`. There are no builders for auctions and for NFT bids, so these steps call the contracts.

## Local chain

```sh
PROOFS=false npm run smoke                    # all flows without proofs, some minutes
npm run smoke -- --flows nft                  # one flow with proofs
```

Every run has a new chain in memory and random keys. With proofs, the first run compiles the contracts and is slow. The compiled keys are in the folder `cache` after that.

## Devnet

1. Update the key tables after the last change of a contract: run `npm run build` and `npm run compile:devnet`, see `VK.md`. The script compiles the contracts again and stops before the first transaction if a table has another key.
2. Write the funded accounts to a JSON file in a gitignored folder: `{ "accounts": [{ "privateKey": "EK...", "publicKey": "B62..." }] }`. The script uses the last three of the list, the last one first. It never prints a private key.
3. Prepare an env file with `PINATA_JWT`, `PINATA_IPFS_GATEWAY` and `PINATA_GATEWAY_TOKEN`, see `packages/nft/.env.example`. `TEST_KEYS_FILE` can be in the same file.
4. Look at the plan. This command sends nothing. It prints the steps, the costs, the balances and the time, or the reasons why the run cannot start:

   ```sh
   ENV_FILE=/path/to/secrets.env TEST_KEYS_FILE=/path/to/accounts.json \
     npm run smoke -- --chain devnet
   ```

5. Send the transactions:

   ```sh
   ENV_FILE=/path/to/secrets.env TEST_KEYS_FILE=/path/to/accounts.json \
     npm run smoke -- --chain devnet --yes-send-devnet
   ```

The Mina node comes from `MINA_NODE_URL` and the archive node from `MINA_ARCHIVE_NODE_URL`. Without them the script uses the nodes from the table in `packages/api`.

Do not use the paying accounts for anything else during the run.

Flows with different paying accounts run at the same time. Flows with the same paying account wait for each other. The proofs are always made one after another.

## Options

| Option                | Default | Meaning                                                              |
| --------------------- | ------- | -------------------------------------------------------------------- |
| `--chain`             | `local` | `local` or `devnet`                                                  |
| `--flows`             | all     | for example `nft,curve`                                              |
| `--accounts`          | 3       | how many funded accounts pay, 1 to 3                                 |
| `--limit`             | 60      | the most MINA that one account can spend, 60 is the maximum          |
| `--fee`               | 0.1     | MINA for one transaction                                             |
| `--auction-minutes`   | 60      | the time for the bids. All the bids must be in blocks before the end |
| `--yes-send-devnet`   |         | sends the transactions on devnet                                     |
| `--resume <journal>`  |         | continues an interrupted devnet run                                  |
| `--cleanup <journal>` |         | does not continue an interrupted devnet run, but returns the MINA    |

## The limit

The script knows the need of every flow before the first transaction and does not start if an account has too little MINA or if the limit is too low. It checks the balance and the limit again before every transaction. The earlier runs of the account count too: their numbers are in the journals in `data/mesa`.

## The journal

Every run writes `data/mesa/smoke-<chain>-<time>.json`: the steps with their transactions and blocks, the addresses, and the private keys of all the accounts that the run creates. Only you can read the file, and git ignores the folder. The keys are in the file before any transaction is sent.

- If a flow fails, the script writes the reason and returns the MINA to the paying account. The other flows go on.
- If the process or the node stops, use `--resume` or `--cleanup` with the journal. The script finds out what has happened to the last transactions. It does not send any of them twice.
- A new devnet run does not start while an earlier one is open. If devnet was reset and nothing can be returned, move the old journal to another folder.
- An auction can return the last deposit only after its end, so a cleanup can wait for it.

Do not delete a journal with open flows: it has the only copy of the keys.

## Checks

After every step the script reads the result from the chain. After every flow it checks all the contracts:

- the hash and the data of the verification key: on devnet they must be the same as in `packages/abi/src/vk` and as the compiled ones. `Auction` and `NFTBid` are not in the tables, so only the compiled keys are used for them
- all the permissions
- 32 state fields, and zero in all the unused ones
- `provedState`
- the balance of the paying account: it must have paid exactly the planned costs, so every payment and refund has arrived

The expected values are in `checks.ts`. The flows are in the folder `flows`.

## Tests

```sh
npm run smoke:test
```

They test what happens after an interruption, with too little MINA, with a wrong key and with a wrong state. The devnet run is tested with a fake node on this computer, so nothing goes to devnet.
