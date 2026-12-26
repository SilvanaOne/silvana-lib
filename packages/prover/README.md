# @silvana-one/prover

Base classes for workers that make o1js proofs in the cloud: `zkCloudWorker` is your worker, and `Cloud` is what the cloud gives to it. To start jobs, or to run a worker on your computer, use [@silvana-one/mina-prover](https://github.com/SilvanaOne/silvana-lib/tree/main/packages/mina-prover).

## Install

```sh
npm install @silvana-one/prover
```

It needs Node 26 or newer. The package itself does not use o1js: install `o1js@3.1.0` for your proofs.

## Usage

Export a function with the name `zkcloudworker` that creates your worker:

```ts
import { Cloud, zkCloudWorker } from "@silvana-one/prover";

export class Worker extends zkCloudWorker {
  constructor(cloud: Cloud) {
    super(cloud);
  }

  // called for the command "execute"
  async execute(transactions: string[]): Promise<string | undefined> {
    if (this.cloud.task !== "count") throw new Error("Unknown task");
    return `${transactions.length} transactions`;
  }
}

export async function zkcloudworker(cloud: Cloud): Promise<zkCloudWorker> {
  return new Worker(cloud);
}
```

| Method of the worker | When the cloud calls it |
| --- | --- |
| `execute(transactions)` | For a job with one step |
| `create(transaction)`, `merge(proof1, proof2)` | For a recursive proof: one proof for each transaction, then the proofs are merged |
| `processTransactions(transactions)` | When new transactions arrive |
| `task()` | For a task that was planned with `cloud.addTask()` |

The object `cloud` has the parameters of the job. It also stores data and files, encrypts, and gives a deployer that pays the fees.

If a job fails, call `cloud.forceWorkerRestart()` only if `isEnvironmentPoisoned(error)` is true. Then the error has damaged the process, for example with a crash of WebAssembly.

## License

Apache-2.0
