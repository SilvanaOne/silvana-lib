# @silvana-one/coordination

TypeScript client for the [Silvana coordination contracts](https://github.com/SilvanaOne/silvana/tree/main/move/coordination) on [Sui](https://sui.io). Use it to register developers, agents and apps, to create jobs for the agents, and to read all of this back from the chain.

| On chain | What it is |
| --- | --- |
| Registry | Lists developers and apps by name. You can create your own. |
| Developer | Publishes agents. Belongs to a Sui address. |
| Agent | A program that does the work, for example proving. Each of its methods names a Docker image and the memory and CPUs it needs. |
| App | Its methods say which agent method does the work. |
| App instance | A running copy of an app with its own state, metadata and jobs. It gets a copy of the app's methods when it is created. |
| Job | One piece of work: a method of an app instance and the data for it. A Silvana coordinator picks it up and runs the agent. |

The [add example](https://github.com/SilvanaOne/silvana/tree/main/examples/add) is a complete app. If you come from version 1.x, read the [changelog](./CHANGELOG.md) first.

## Install

```sh
npm install @silvana-one/coordination @mysten/sui
```

- Node 26 or newer, or a bundler for the browser.
- `@mysten/sui` `^3.2.0` is a peer dependency. Import `Transaction` and the key pair classes from it.
- Both `import` and `require()` work.

## Read from the chain

Reading needs no key. The package uses Sui testnet unless you [configure](#configuration) another network.

```ts
import {
  AgentRegistry,
  AppInstanceManager,
  getState,
} from "@silvana-one/coordination";

// a registry on testnet
const testRegistry =
  "0x7f9be4eb9aa2b84d09a95cd6337232b4fff4b6a66eb323f66701ec22723661f8";

const testApps = new AgentRegistry({ registry: testRegistry });
const app = await testApps.getApp({ name: "add_app" });
if (!app) throw new Error("No such app");
console.log(app.methods);

const testInstances = new AppInstanceManager({ registry: testRegistry });
const [testInstance] = app.instances;
console.log(await testInstances.getAppInstance(testInstance));
console.log(await testInstances.getAppPendingJobs(testInstance));
console.log(await getState({ appInstanceID: testInstance }));
```

The getters return `undefined` when something doesn't exist, and also [when the request fails](#when-a-request-fails). `getState()` returns the first value of each state element, ordered by the index of the elements. It rejects when an element has no value.

## Send transactions

The functions that change something only build a `Transaction` of `@mysten/sui`. `executeTx()` signs and sends it, and `waitTx()` waits until the node knows it. The examples below use this helper:

```ts
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { executeTx, waitTx } from "@silvana-one/coordination";

const keyPair = Ed25519Keypair.fromSecretKey(process.env.SUI_KEY!);
const address = keyPair.toSuiAddress();

async function send(tx: Transaction) {
  tx.setSender(address);
  tx.setGasBudget(100_000_000); // 0.1 SUI
  const result = await executeTx({ tx, keyPair });
  if (!result) throw new Error("The transaction could not be sent");
  const sent = await waitTx(result.digest);
  if (result.error) throw new Error(result.error);
  return sent;
}
```

- **Don't log an error of `fromSecretKey()`.** When there is a typo in the key, the error can contain the whole key. The functions of this package that read a key throw an error without it.
- **Set the sender and a gas budget.** Without a sender nothing is sent. Without a budget the transaction is simulated first, and it isn't sent if it would fail.
- **`undefined` means that sending failed**, for example because the node rejected the transaction. The reason is logged. After a timeout the transaction may still be on chain.
- **A transaction that failed on chain** comes back with `error` and `errorDetails`. To find out what happened, use `isMoveAbort()` and not the text of `error`. For example, `isMoveAbort(result.errorDetails, { module: "dynamic_field", code: 0 })` is true when you add an app or a developer whose name is taken.
- **Call `waitTx()` after every transaction, also after a failed one.** Otherwise the next one can be built with coins that are already spent. It rejects after one minute.
- **Reads can lag.** A public node is really several machines. A read right after `waitTx()` can reach one that is a moment behind, so repeat it if you need the new value.
- The transactions of one address are sent one after another, even if you call `executeTx()` several times at once. The order can differ from that of the calls, so `await` a transaction before you send one that depends on it. A call that has waited two minutes for its turn gives up and returns `undefined`, so send large numbers in smaller groups.
- Two processes that use the same key still compete for its coins.
- `useParallelExecutor: true` sends with the SDK's `ParallelTransactionExecutor`. It first splits off five coins of 0.5 SUI to pay for gas, so the account needs more than 2.5 SUI in coins. SUI in its address balance doesn't count. `executeTx()` then also waits until the node knows the transaction.

`result.tx` has `digest`, `effects.status`, `events`, `objectChanges` and `balanceChanges`. The unmodified result of the SDK is in `result.tx.raw`, and `result.events` is only the `parsedJson` of the first event. In `parsedJson`, `u64` and larger integers are strings, and `vector<u8>` is a base64 string.

### Create a registry, an agent and an app

Most functions of `AgentRegistry` take an optional `transaction`, so that several calls go into one transaction.

```ts
import { AgentRegistry, getCreatedObjects } from "@silvana-one/coordination";

const created = await send(
  AgentRegistry.createAgentRegistry({ name: "My registry" })
);
const [{ objectId: registryId }] = getCreatedObjects(
  created,
  "::registry::SilvanaRegistry"
);

const registry = new AgentRegistry({ registry: registryId });
const transaction = new Transaction();
registry.createDeveloper({
  name: "alice",
  developerOwner: address,
  github: "alice",
  transaction,
});
registry.createAgent({
  developer: "alice",
  name: "prover",
  chains: ["mina:devnet"],
  transaction,
});
registry.addAgentMethod({
  developer: "alice",
  agent: "prover",
  method: "prove",
  dockerImage: "docker.io/alice/prover:latest",
  minMemoryGb: 4,
  minCpuCores: 2,
  requiresTee: false,
  transaction,
});
registry.createApp({ name: "my_app", owner: address, transaction });
registry.addMethodToApp({
  appName: "my_app",
  methodName: "add",
  developerName: "alice",
  agentName: "prover",
  agentMethod: "prove",
  transaction,
});
await send(transaction);
```

Anyone can register as a developer or add an app of their own. Only the registry's admin, the address that created it, can do this for somebody else. `getDeveloperNames()` then returns the name for the admin, not for the owner of the developer.

### Create an app instance

Normally the Move code of your app creates the instance and keeps its `AppInstanceCap`. To try things out, you can call the registry yourself:

```ts
import { silvanaRegistryPackage } from "@silvana-one/coordination";

const tx = new Transaction();
const cap = tx.moveCall({
  target: `${silvanaRegistryPackage}::registry::create_app_instance_from_registry`,
  arguments: [
    tx.object(registryId),
    tx.pure.string("my_app"),
    tx.pure.option("string", null), // description
    tx.pure.vector("string", []), // chains to settle on
    tx.pure("vector<option<string>>", []), // the contract address on each chain
    tx.pure.u64(60_000), // the shortest time between two blocks in ms
    tx.object.clock(),
  ],
});
tx.transferObjects([cap], address);
const [{ objectId: appInstance }] = getCreatedObjects(
  await send(tx),
  "::app_instance::AppInstance"
);
```

## Jobs

**A job transaction can succeed without doing anything.** When the contract can't create, start, complete or fail a job, it doesn't abort. The transaction goes through and `error` is not set. The only sign is an `OperationFailedEvent` with the reason, so always look for it:

```ts
import { AppInstanceManager } from "@silvana-one/coordination";

const manager = new AppInstanceManager({ registry: registryId });
const { events } = await send(
  manager.createAppJob({
    appInstance,
    method: "add",
    data: new Uint8Array([1, 2, 3]),
  })
);

const failed = events.find(({ type }) =>
  type.endsWith("::multicall::OperationFailedEvent")
);
if (failed) {
  const { reason } = failed.parsedJson as { reason: string };
  throw new Error(`No job was created: ${reason}`);
}

const jobCreated = events.find(({ type }) =>
  type.endsWith("::jobs::JobCreatedEvent")
);
const { job_sequence } = jobCreated!.parsedJson as { job_sequence: string };
const jobId = Number(job_sequence);
console.log(await manager.getAppJob({ appInstance, jobId }));
```

| Function | Possible reasons |
| --- | --- |
| `createAppJob()` | `Method not found in app instance`, `Settlement chain not found`, `Settlement job already exists for this chain`, `Interval must be >= 60000 ms` |
| `startAppJob()` | `job_not_found`, `wrong_status` (it isn't `Pending`), `not_due_yet` |
| `completeAppJob()` and `failAppJob()` | `job_not_found`, `wrong_status, should be running` |

Normally the coordinator starts a job and reports how it ended. These functions do the same:

- `startAppJob()` changes the status from `Pending` to `Running` and counts the attempt.
- `completeAppJob()` deletes the job. `getAppJob()` then returns `undefined`.
- `failAppJob()` makes the job `Pending` again. After the third failed attempt its status is `Failed`, and `status.error` is the message of that attempt.

A job with `intervalMs` is periodic. It isn't deleted and never becomes `Failed`, but is `Pending` again for the next run. Set `nextScheduledAt` too: without it, every transaction that starts the job aborts.

`settlementChain` makes a job the settlement job of one of the chains of the app instance. Use it for a periodic job. A one-time job keeps its place after it is completed, and no other settlement job can be created for the chain until somebody calls the Move function `app_instance::validate_settlement_jobs`. If the job is `Failed`, `app_instance::terminate_app_job` removes it and frees the chain.

## Configuration

The package reads these environment variables. An empty value counts as not set.

| Variable | What it sets | Default |
| --- | --- | --- |
| `NEXT_PUBLIC_SUI_CHAIN` or `SUI_CHAIN` | The network: `testnet`, `mainnet`, `devnet` or `localnet`. With any other value the package fails to load. | `testnet` |
| `SUI_TESTNET_URL`, `SUI_MAINNET_URL`, `SUI_DEVNET_URL` | The base URL of a node of that network. It has to serve gRPC-web; JSON-RPC is not enough. | Sui's public nodes, for example `https://fullnode.testnet.sui.io:443`. For localnet always `http://127.0.0.1:9000`. |
| `SILVANA_REGISTRY_PACKAGE` | The package id of the Silvana contracts. | On testnet the package that Silvana has published. Set it yourself on every other network: the default there is a name that nobody has registered. |
| `SILVANA_REGISTRY_ADDRESS` | The value of the export `silvanaRegistryAddress`. You still have to pass the registry to `AgentRegistry`. |  |
| `APP_INSTANCE_ID` | The app instance that `getState()` reads when you don't pass one. |  |
| `SUI_KEY` | The secret key for `createTestRegistry()` and `createTestApp()`. |  |
| `PINATA_JWT`, `PINATA_GATEWAY_URL`, `PINATA_GATEWAY_API_KEY` | Access to Pinata. `saveToIPFS()` and `readFromIPFS()` need all three. `getIPFSUrl()` puts the gateway key into the URL if there is one. | For `getIPFSUrl()` the gateway `https://gateway.pinata.cloud` |
| `NEXT_PUBLIC_WALRUS_DAEMON` or `WALRUS_DAEMON` | `local` for a Walrus daemon on your computer. | `testnet` |
| `SILVANA_FAUCET_ENDPOINT` | The URL of the Silvana faucet. The faucet functions need it. |  |

- The variables for the node, the package and the registry also work with the prefix `NEXT_PUBLIC_`, which Next.js needs for code in the browser. If both are set, the one without the prefix counts. For the network and Walrus the one with the prefix counts.
- The network, node, package, registry and Walrus are read once, when the package is loaded. Set them before that, for example with `node --env-file=.env`. The others are read on every call.

### Use another Sui client

`setSuiClient()` makes the whole package use a client of your own. This can be any client of `@mysten/sui` 3.x, for example one that sends an API key:

```ts
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { setSuiClient } from "@silvana-one/coordination";

setSuiClient(
  new SuiGrpcClient({
    network: "testnet",
    baseUrl: "https://fullnode.testnet.sui.io:443",
    meta: { "x-api-key": "my key" },
  })
);
```

Or one that uses GraphQL:

```ts
import { SuiGraphQLClient } from "@mysten/sui/graphql";
import { setSuiClient } from "@silvana-one/coordination";

setSuiClient(
  new SuiGraphQLClient({
    network: "testnet",
    url: "https://graphql.testnet.sui.io/graphql",
  })
);
```

- The client has to be for the network in `SUI_CHAIN`, because the default package depends on that.
- `getSuiClient()` returns the client in use. Its `core` has everything that this package doesn't wrap, for example `getSuiClient().core.getTransaction()`. The export `suiClient` is always the default client.
- `import` and `require()` load two separate copies of the package. Each has its own client, and its transactions don't wait for those of the other copy. Use only one of the two in a process.
- The public nodes keep transactions for about two weeks. GraphQL also has older ones.
- With GraphQL, `executeTx()` returns at most the first 50 events of a transaction. `waitTx()` returns all of them.
- GraphQL is a little behind the nodes. If you switch to it right after a transaction, wait before you send the next one.

## When a request fails

| Function | When the object doesn't exist | When the request fails |
| --- | --- | --- |
| `getDeveloper()`, `getDeveloperNames()`, `getAgent()`, `getApp()`, `getAppInstance()`, `getAppJob()`, `fetchSuiDynamicField()` | returns `undefined` | logs the error and returns `undefined` |
| `getAppPendingJobs()` | returns `[]` | logs the error and returns `[]` |
| `getSuiBalance()` | returns `0` | logs the error and returns `0` |
| `fetchSuiObject()` | returns `undefined` | rejects |
| `fetchSuiDynamicFieldsList()` | returns an empty list | rejects |
| `getState()` | rejects | rejects |

So `undefined` from a getter doesn't prove that something is missing. If you have to know, read the object by its id with `fetchSuiObject()`.

The public nodes leave out the JSON of an object with very many values, for example 30,000 numbers. `fetchSuiObject()` then returns the object with `json: null`. `fetchSuiDynamicField()` treats this like a failed request. So do `getAppInstance()`, `getAppJob()`, `getAppPendingJobs()` and `getState()` when the object is the app instance.

## In the browser

The package loads without a `process` object, and the public nodes accept requests from web pages. Tell your bundler that `child_process` is external, for example with `--external:child_process` in esbuild. Only `buildMovePackage()` uses it, and that function works only in Node.

## What is in the package

| Area | Exports |
| --- | --- |
| Registry | `AgentRegistry`, also with `getDockerImageDetails()` for the digest of an image on Docker Hub |
| App instances and jobs | `AppInstanceManager`, `getState()` |
| Transactions | `executeTx()`, `waitTx()`, `getCreatedObjects()`, `isMoveAbort()`. For transactions that you send with the SDK yourself: `TX_INCLUDE` and `toCoordinationTx()` |
| Sui client | `getSuiClient()`, `setSuiClient()`, `suiClient`, `network`, `silvanaRegistryPackage`, `silvanaRegistryAddress` |
| Other objects on chain | `fetchSuiObject()`, `fetchSuiDynamicField()`, `fetchSuiDynamicFieldsList()` |
| Sui accounts | `getSuiAddress()`, `getSuiBalance()`, `suiBalance()`, `generateEd25519()`, `signMessage()`, `verifyWithAddress()` |
| Mina keys and signatures | `signFields()`, `verifyFields()`, `publicKeyToU256()`, `u256ToPublicKey()`, `u256ToFields()`, `convertMinaPublicKey()`, `convertMinaPublicKeyToFields()`, `convertFieldsToPublicKey()`, `convertMinaSignatureFromBase58()`, `convertMinaSignatureToBase58()` |
| Move packages | `buildMovePackage()`, which runs the `sui` command (version 1.63.3 or newer), `buildPublishTx()`, `buildUpgradeTx()`, `publishToMVR()`, `publishCodeToMVR()` |
| IPFS and Walrus | `saveToIPFS()`, `readFromIPFS()`, `getIPFSUrl()`, `saveToWalrus()`, `readFromWalrus()`, `getWalrusUrl()`, `walrusDaemon` |
| Silvana faucet | `silvanaFaucet()`, `silvanaFaucetGetKey()`, `silvanaFaucetPingKey()`, `silvanaFaucetReturnKey()` |
| For tests | `createTestRegistry()`, `createTestApp()`, `sleep()` |
| Deprecated | `JobManager`: the contract doesn't let transactions call its functions. Use `AppInstanceManager`. |

Don't log the results of `createTestRegistry()` and `createTestApp()`. They contain the key pair, and Node prints its secret key. `createTestApp()` works only with the app `test_app`, because the contract always uses that name.

## Development

```sh
npm run build
npm test            # offline
npm run test:read   # reads from testnet
npm run test:write  # sends transactions on testnet
```

`test:write` needs `SUI_KEY` in `.env` and an account with more than 11 SUI on testnet, of which it spends about 0.2. Don't run it twice at the same time with the same key.
