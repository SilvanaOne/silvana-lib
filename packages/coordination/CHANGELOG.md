# Changelog

## 2.0.0

Sui's public nodes no longer answer JSON-RPC, so version 1.x doesn't work with them any more. Version 2.0 uses gRPC and `@mysten/sui` 3.x. All exports are still there with the same parameters, but some results have another form.

### What to change

|  | 1.x | 2.0 |
| --- | --- | --- |
| Node | 22 or newer | 26 or newer |
| `@mysten/sui` | 1.x, installed with this package | `^3.2.0` as a peer dependency. Add it to your app and move your own code to it: [guide for the clients](https://sdk.mystenlabs.com/sui/migrations/sui-2.0/json-rpc-migration), [guide for 3.0](https://sdk.mystenlabs.com/sui/migrations/sui-3.0). |
| `suiClient` | `SuiClient`, JSON-RPC | `SuiGrpcClient`. Its methods have other parameters and results, and some have other names. |
| `SUI_TESTNET_URL`, `SUI_DEVNET_URL`, `SUI_MAINNET_URL` and the same with `NEXT_PUBLIC_` | URL of a JSON-RPC node | Base URL of a node that serves gRPC-web, for example `https://fullnode.testnet.sui.io:443`. With a node that only has JSON-RPC every request fails. |
| Default nodes | suiscan | Sui's public nodes |
| Default contracts on testnet | the package named `@silvana/agent`, which is an old version | `0x6bae7fdb076da8fb64bc6c43244dbd6fe65db9500fed935b8305c27d2225c4f0`. Other networks still use the name. The getters can't read registries of the old version (`registry::AgentRegistry`) any more. `fetchSuiDynamicField()` still can. |
| Package names like `@silvana/agent` in your own transactions | This package registered a plugin that resolved them in every transaction. | The plugin is gone. The clients of `@mysten/sui` 3.x resolve names on testnet and mainnet themselves. |
| Results of `executeTx()` (in `tx`) and `waitTx()` | `SuiTransactionBlockResponse` | `CoordinationTxResult`, which has [nearly the same form](#transaction-results). |
| Text of a failed transaction, in `error` and `effects.status.error` | `MoveAbort(MoveLocation { ... }, 0) in command 0` | `MoveAbort in 1st command, abort code: 0, in '0x...::dynamic_field::add' (instruction 15)`. Don't compare the text. Call `isMoveAbort()` with the new `errorDetails`. |
| `fetchSuiObject()` | `{ data: { content: { fields } } }`, or `{ error }` | The object of the SDK with its fields in `json`, or `undefined` when it doesn't exist. |
| `fetchSuiDynamicField()` | `fields` of the entry | `json` of the entry. It reads only entries of an `ObjectTable` whose key is a `String`, an `address` or an integer. For anything else use `getSuiClient().core`, which has `getDynamicField()` for a `Table` and `getDynamicObjectField()` for an `ObjectTable`. |
| `fetchSuiDynamicFieldsList()` | the first page | All entries. They have no `version`, `digest`, `bcsName` and `bcsEncoding` any more. `name.bcs` is new. `name.value` is `undefined` unless the key is a `String`, an `address` or an integer. |
| `buildUpgradeTx()` | chose the gas coins and a budget of 0.3 SUI, which is less than an upgrade needs today | Leaves both to the SDK, which simulates the upgrade when you build or sign it. An upgrade needs more than 1 SUI. |
| `JobManager` |  | Deprecated, use `AppInstanceManager`. The contract doesn't let transactions call the functions that it uses. |

### Transaction results

`CoordinationTxResult` has `digest`, `effects.status`, `events`, `objectChanges` and `balanceChanges` in the same places as before, with these differences:

- `errors` now has the message of a transaction that failed on chain. In 1.x it wasn't set then, so a check like `if (result.errors)` did nothing. Now it takes effect.
- `timestampMs` and `checkpoint` of `waitTx()` are in `raw`. `raw.timestampMs` is a number, not a string. Both can be `null`.
- `events`: `parsedJson` has [another form](#json-of-events-and-objects). `id`, `timestampMs` and `bcsEncoding` are gone.
- `objectChanges`: a `published` package has no `modules`. The versions in `owner` are strings, not numbers. An object that was taken out of another object is now listed, as `mutated` without a `previousVersion`. The order can be different.
- `balanceChanges` lists only what addresses got or paid, and `owner` is always `{ AddressOwner }`, also for a coin that is a party object. Coins that belong to an object or are shared aren't listed any more.
- `effects` has only `status`. Everything else is in `raw` in the form of the SDK, for example `raw.effects.gasUsed`.
- The input of the transaction is not included. To read it, call `getSuiClient().core.getTransaction({ digest, include: { transaction: true } })`.

### JSON of events and objects

The objects that `fetchSuiObject()` and `fetchSuiDynamicField()` return have this form:

| Move type | 1.x | 2.0 |
| --- | --- | --- |
| `vector<u8>` | `[1, 2, 3]` | `"AQID"`, a base64 string. `fromBase64()` from `@mysten/sui/utils` returns the bytes. |
| nested struct | `{ type, fields: { ... } }` | `{ ... }` |
| `UID` | `{ id: "0x..." }` | `"0x..."` |
| `Table`, `ObjectTable` | `{ type, fields: { id: { id: "0x..." }, size: "2" } }` | `{ id: "0x...", size: "2" }` |
| `VecMap` | `fields.contents[].fields.key` and `.value` | `contents[].key` and `.value` |
| `VecSet` | `fields.contents[]` | `contents[]` |
| enum | `{ variant: "Failed", fields: { pos0: "text" } }` | `{ "@variant": "Failed", pos0: "text" }` |

In events only `vector<u8>` and enums have changed, because nested structs had no `type` and `fields` there before. This applies to `parsedJson`, and to `events` in the result of `executeTx()`.

`u64` and larger integers are still strings, and an empty `Option` is still `null`.

The types in `events[].type`, `objectChanges[].objectType` and the entries of `fetchSuiDynamicFieldsList()` are written as before, for example `0x2::sui::SUI`. Only the `objectType` of an entry of a `Table` (`type: "DynamicField"`) is different: 1.x wrote all 64 digits of the addresses there. In the `type` of an object from `fetchSuiObject()` every address has all 64 digits.

### Fixed

These change what the functions return or do:

- `getAppJob()`: `jobId` is the number of the job instead of `NaN`, and `status.error` is the message of a failed job instead of `Unknown error`.
- `getApp()`: `instances` has the app instances. It was always empty.
- `getState()`: the elements are ordered by their index instead of at random.
- `getDeveloper()`: finds developers who have no GitHub name. They came back as `undefined`.
- `getAgent()`: the values of `methods` and `defaultMethod` are filled. They were `undefined`, `NaN` or `false`.
- `getAppInstance()`: `metadata` and `kv` also have the entries with an empty value. For the id of something else it logs an error and returns `undefined`, not an object without values.
- `getState()` and `agents` of `getDeveloper()` are complete. They ended after the first page.
- `createAppJob()` works with the published contract again. It passed 6 of 12 arguments, so every transaction failed. It also printed the data of the job.
- `executeTx()`: a transaction with `useParallelExecutor` works again after one without it, and it is returned even if waiting for it fails. The first one with `useParallelExecutor` no longer overlaps with other transactions of the same address. When splitting coins for gas fails once, for example because the network is down, only that transaction fails and not all later ones too.
- The error about a wrong secret key doesn't contain the key any more. This applies to `getSuiAddress()`, `signMessage()`, `silvanaFaucetReturnKey()`, `createTestRegistry()` and `createTestApp()`.
- `createTestApp()` works when the app exists already.
- `getIPFSUrl()` and `readFromIPFS()` accept `PINATA_GATEWAY_URL` with or without `https://`, and the URL for the default gateway is valid. The variables are read on every call instead of when the package is loaded.
- `saveToIPFS()` and `readFromIPFS()` don't write the Pinata keys to the log any more. This happened with a gateway URL or a JWT that isn't valid.
- `buildMovePackage()` passes the path to `sui` as it is, without a shell. A path with spaces works, and a command in it isn't run. `~` and variables in it aren't replaced any more.
- `buildMovePackage()` works with version 1.63.3 and newer of the `sui` command, which has no option `--ignore-chain` any more. It doesn't work with older versions.
- `getDockerImageDetails()` also reads names like `docker.io/alice/prover:latest` and `nginx`. It returned `undefined` for them.
- An empty `SILVANA_REGISTRY_PACKAGE` or `SILVANA_REGISTRY_ADDRESS` counts as not set. An empty line in `.env` replaced the default package with nothing.
- The package loads in browsers that have no `process` object.
- The CommonJS build no longer requires itself.

### Added

- `setSuiClient()` makes the package use another client, for example one for GraphQL. `getSuiClient()` returns the client in use.
- `isMoveAbort()`, `getCreatedObjects()`, `toCoordinationTx()` and `TX_INCLUDE` for working with transaction results.
- `errorDetails` in the result of `executeTx()`.
- `createAppJob()` has the optional parameters `blockNumber`, `sequences1`, `sequences2`, `intervalMs`, `nextScheduledAt` and `settlementChain`.
- `Job` has the optional fields `blockNumber`, `sequences1`, `sequences2`, `intervalMs` and `nextScheduledAt`.
- `suiBalance()` accepts the balance of `@mysten/sui` 3.x and the old one. `getSuiBalance()` also counts the address balance, not only coins.

### Other changes

- `executeTx()` pays for gas from the address balance if that covers the gas budget and the transaction doesn't use `tx.gas`. With `useParallelExecutor` it always uses coins, also when it splits off coins for gas.
- `executeTx()` doesn't use SUI coins that are party objects to pay for gas, because the network refuses them.
- `getDeveloper()` logs the error and returns `undefined` when the list of agents can't be read. It rejected then.
- The public nodes leave out the JSON of an object with very many values, for example 30,000 numbers. `fetchSuiDynamicField()` treats this like a request that failed. So do `getAppInstance()`, `getAppJob()`, `getAppPendingJobs()` and `getState()` when the object is the app instance.
- `createTestRegistry()` and `createTestApp()` use the package in `silvanaRegistryPackage`. They read `SILVANA_REGISTRY_PACKAGE` on every call before. Now it has to be set before the package is loaded.
- `createTestApp()` rejects an app name other than `test_app`. The contract always uses this one. With another name the call failed, or the app instance belonged to another app than the one in the result.
- `mina-signer` 4.1. Signatures are the same as before.
- The types suggest other chain names for agents: `mina:testnet`, `zeko:testnet` and `zeko:alphanet` are gone, and `ethereum:seplolia` is now `ethereum:sepolia`. Every other string is still allowed.
