# @silvana-one/api

Client of the MinaTokens API, which builds and proves transactions for tokens and NFTs on Mina. The package also has the types that the other packages use, and a list of Mina networks.

## Install

```sh
npm install @silvana-one/api
```

It needs Node 26 or newer, or a bundler for the browser. It does not need o1js.

## Usage

You need an API key, see https://minatokens.com/api. Do not put it into code for the browser.

```ts
import { config, getTokenInfo } from "@silvana-one/api";

config({
  apiKey: process.env.MINATOKENS_API_KEY!,
  chain: "mina:devnet", // or "mina:mainnet"
});

const { data } = await getTokenInfo({ body: { tokenAddress: "B62..." } });
console.log(data);
```

A transaction has four steps: the API builds it, you sign it, the API proves it, and then it is sent.

```ts
import {
  prove,
  transferTokens,
  waitForProofs,
  waitForTransaction,
} from "@silvana-one/api";

/** Signs the payload, for example in a wallet, and returns the signed data. */
declare function sign(payload: unknown): Promise<string>;

const { data: tx } = await transferTokens({
  body: {
    txType: "token:transfer",
    tokenAddress: "B62...",
    sender: "B62...",
    to: "B62...",
    amount: 1_000_000_000,
  },
});
if (!tx) throw new Error("No transaction");

const { data: job } = await prove({
  body: { tx, signedData: await sign(tx.walletPayload) },
});
if (!job?.jobId) throw new Error("No job");

const hashes = await waitForProofs(job.jobId);
for (const hash of hashes ?? []) {
  if (hash) await waitForTransaction(hash);
}
```

## Errors

After `config()`, the functions throw an error if a request fails. To get the error as a value, set `throwOnError: false`, in `config()` or in one request:

```ts
import { getTokenInfo } from "@silvana-one/api";

const { data, error, response } = await getTokenInfo({
  body: { tokenAddress: "B62..." },
  throwOnError: false,
});
if (response === undefined) console.error("No connection", error);
else if (error) console.error("The server refused the request", error);
else console.log(data);
```

## Networks

`networks`, `Mainnet`, `Devnet`, `Lightnet` and `Local` have the addresses of nodes and explorers. Give only one of the Mina nodes to `Mina.Network()` of o1js, or use `initBlockchain()` of [@silvana-one/mina-utils](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/mina-utils).

## License

Apache-2.0
