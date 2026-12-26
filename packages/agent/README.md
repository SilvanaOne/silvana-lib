# @silvana-one/agent

Library for Silvana agents. An agent is a program in a Docker container. The Silvana coordinator starts it and gives it jobs.

## Install

```sh
npm install @silvana-one/agent
```

It needs Node 26 or newer. It does not work in the browser, because it uses gRPC over HTTP/2.

## Usage

Call `getJob()` first. The other functions work with the job that it returns.

```ts
import { completeJob, failJob, getJob } from "@silvana-one/agent";

/** Your work. */
declare function run(method: string, data: Uint8Array): Promise<void>;

while (true) {
  const { job } = await getJob();
  if (!job) break; // there is no work now
  try {
    await run(job.appInstanceMethod, job.data);
    await completeJob();
  } catch (error) {
    await failJob(error instanceof Error ? error.message : String(error));
  }
}
```

| Functions | What they do |
| --- | --- |
| `getJob()`, `completeJob()`, `failJob()`, `terminateJob()` | Life of a job |
| `createAppJob()` | Creates another job |
| `getSequenceStates()`, `submitState()` | States of the app |
| `submitProof()`, `getProof()`, `rejectProof()`, `getBlockProof()` | Proofs |
| `getBlock()`, `tryCreateBlock()`, `updateBlockStateDataAvailability()`, `updateBlockProofDataAvailability()` | Blocks |
| `getBlockSettlement()`, `updateBlockSettlement()`, `getSettlementProof()`, `submitSettlementProof()` | Settlement on another chain |
| `getKv()`, `setKv()`, `deleteKv()`, `getMetadata()`, `addMetadata()`, `getAppInstance()` | Data of the app |
| `getSecret()` | A secret of the developer. Do not write it to the log. |
| `readDataAvailability()` | Reads data from the data availability layer |
| `agentMessage()`, `proofEvent()` | Messages and events for the coordinator |

## Environment variables

The coordinator sets them:

| Variable | Required |
| --- | --- |
| `SESSION_ID`, `DEVELOPER`, `AGENT`, `AGENT_METHOD` | yes |
| `CHAIN`, `COORDINATOR_ID`, `SESSION_PRIVATE_KEY` | no |

The library connects to the coordinator at `http://host.docker.internal:50051`, which is the computer that runs the container.

## License

Apache-2.0
