# @silvana-one/mina-prover

Client of the cloud prover for Mina, https://docs.zkcloudworker.com. It starts jobs and waits for their results. It can also run a worker on your computer.

## Install

```sh
npm install @silvana-one/mina-prover @silvana-one/api @silvana-one/mina-utils @silvana-one/prover o1js@3.1.0
```

It needs Node 26 or newer.

## Start a job

With the JWT `"local"`, the client runs the worker in the same process. This is good for tests. With a real JWT, it runs the worker in the cloud, on devnet or mainnet.

```ts
import { zkCloudWorkerClient } from "@silvana-one/mina-prover";
import { Cloud, zkCloudWorker } from "@silvana-one/prover";

class Worker extends zkCloudWorker {
  async execute(transactions: string[]): Promise<string | undefined> {
    return `${transactions.length} transactions`;
  }
}

const client = new zkCloudWorkerClient({
  jwt: "local",
  zkcloudworker: async (cloud: Cloud) => new Worker(cloud),
  chain: "mina:local",
});

const job = await client.execute({
  developer: "example",
  repo: "example-worker",
  task: "count",
  transactions: ["first", "second"],
});
if (!job.success || !job.jobId) throw new Error(job.error);

const { result } = await client.waitForJobResult({ jobId: job.jobId });
console.log(result.result); // 2 transactions
```

- `recursiveProof()` makes one proof for each transaction and merges them.
- `jobResult()` returns the state of a job, `waitForJobResult()` waits for the result.
- `sendTransactions()` sends transactions to the worker.
- `apiUrl` must start with `https://`, because the requests contain the JWT.
- Never put the JWT into code for the browser.

A local worker takes the account that pays the fees from the environment variables `DEPLOYER_PRIVATE_KEY` and `DEPLOYER_PUBLIC_KEY`.

## Tokens and NFTs

`TokenAPI` and `NftAPI` prove and send transactions that `@silvana-one/api` or `@silvana-one/abi` built. Private keys in a transaction are removed before it is sent.

```ts
import type { TokenTransaction } from "@silvana-one/api";
import { TokenAPI } from "@silvana-one/mina-prover";

export async function prove(tx: TokenTransaction) {
  const api = new TokenAPI({
    jwt: process.env.ZKCLOUDWORKER_JWT!,
    chain: "mina:devnet",
  });
  const jobId = await api.proveTransaction(tx);
  if (!jobId) throw new Error("The job did not start");
  return await api.waitForJobResults({ jobId });
}
```

## License

Apache-2.0
