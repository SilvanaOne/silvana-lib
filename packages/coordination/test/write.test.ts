import { eventually, graphql, node, readJson, readTableJson } from "./testnet.js"; // has to come first
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { AgentRegistry } from "../src/agent.js";
import { AppInstanceManager } from "../src/app_instance.js";
import { executeTx, waitTx } from "../src/execute.js";
import { silvanaRegistryPackage } from "../src/package.js";
import { toKeyPair } from "../src/secret-key.js";
import { getState } from "../src/state.js";
import { network, setSuiClient, suiClient } from "../src/sui-client.js";
import { createTestApp, createTestRegistry } from "../src/test.js";
import { getCreatedObjects, isMoveAbort } from "../src/tx-result.js";

// Creates a registry on testnet, fills it and reads everything back. The transactions are signed with SUI_KEY
// and cost about 0.2 SUI together. Never run this twice at the same time: the runs would compete for the same
// coins.
//
// The expected values are what the test sent, what the Move sources say, and for ids and times what the node
// returns. The tests depend on each other, so after a failure the following ones fail too.

const MIN_BALANCE = 11; // SUI
const STRING = "0x1::string::String";

const alice = {
  name: "alice",
  github: "alice-on-github",
  image: "https://example.com/alice.png",
  description: "The first developer",
  site: "https://example.com/alice",
};
const prove = {
  dockerImage: "docker.io/example/prover:1",
  dockerSha256: "ab".repeat(32),
  minMemoryGb: 300,
  minCpuCores: 17,
  requiresTee: true,
};
const merge = {
  dockerImage: "docker.io/example/prover:2",
  dockerSha256: undefined,
  minMemoryGb: 1,
  minCpuCores: 2,
  requiresTee: false,
};
const appMethods = {
  add: {
    description: "Proves an addition",
    developer: "alice",
    agent: "prover",
    agentMethod: "prove",
  },
  settle: {
    description: undefined,
    developer: "alice",
    agent: "prover",
    agentMethod: "merge",
  },
};
/** What a job of the method "add" has when no optional parameter is given. */
const addJob = {
  description: undefined,
  developer: "alice",
  agent: "prover",
  agentMethod: "prove",
  app: "test_app",
  appInstanceMethod: "add",
  blockNumber: undefined,
  sequences: undefined,
  sequences1: undefined,
  sequences2: undefined,
  intervalMs: undefined,
  nextScheduledAt: undefined,
};
const noOptions = {
  image: undefined,
  description: undefined,
  site: undefined,
};

type Sent = NonNullable<Awaited<ReturnType<typeof executeTx>>>;

describe("Writes on testnet", () => {
  let keyPair: Ed25519Keypair; // never log it, Node prints the secret bytes
  let address: string;
  let startBalance: number;

  let registryAddress: string;
  let registry: AgentRegistry;
  let manager: AppInstanceManager;
  let tables: Record<
    "developers" | "developers_index" | "apps",
    { id: string }
  >;
  /** The instance that `createTestApp()` makes. It has no description and no settlement chains. */
  let plainInstance: string;
  /** An instance with everything that the other one leaves out. */
  let instance: string;
  let instanceCap: string;
  let jobsTable: { id: string };

  before(async () => {
    assert.equal(network, "testnet");
    assert(process.env.SUI_KEY, "SUI_KEY is not set");
    keyPair = toKeyPair(process.env.SUI_KEY);
    address = keyPair.toSuiAddress();
    startBalance = await readBalance();
    console.log(`${address} has ${startBalance} SUI`);
    assert(startBalance > MIN_BALANCE, `needs more than ${MIN_BALANCE} SUI`);
  });

  after(async () => {
    setSuiClient(suiClient);
    if (!registryAddress) return;
    const spent = startBalance - (await readBalance());
    console.log(`Registry ${registryAddress}`);
    console.log(`App instances ${plainInstance} and ${instance}`);
    console.log(`Spent ${spent.toFixed(6)} SUI`);
  });

  async function readBalance(): Promise<number> {
    const { balance } = await node.core.getBalance({ owner: address });
    return Number(balance.balance) / 1e9;
  }

  /** Signs and sends a transaction, and waits until the node can return it. */
  async function send(
    what: string,
    tx: Transaction,
    options: { useParallelExecutor?: boolean; showErrors?: boolean } = {}
  ): Promise<Sent> {
    tx.setSender(address);
    tx.setGasBudget(100_000_000);
    const result = await executeTx({ tx, keyPair, ...options });
    assert(result, `${what}: not sent`);
    console.log(`${what}: ${result.digest}`);
    const { raw: _, ...waited } = await waitTx(result.digest);
    const { raw, ...sent } = result.tx;
    assert.equal(raw.digest, result.digest);
    assert.deepEqual(waited, sent, "waitTx() returns the same as executeTx()");
    return result;
  }

  async function succeed(...args: Parameters<typeof send>): Promise<Sent> {
    const result = await send(...args);
    assert.equal(result.error, undefined);
    assert(!("errors" in result.tx));
    return result;
  }

  const developerJson = (name: string) =>
    readTableJson(tables.developers, STRING, name);
  const agentJson = async (developer: string, name: string) =>
    readTableJson((await developerJson(developer)).agents, STRING, name);
  const appJson = (name: string) => readTableJson(tables.apps, STRING, name);
  const jobJson = (jobId: number) =>
    readTableJson(jobsTable, "u64", String(jobId));

  /** What only the chain knows. */
  function idAndTimes(json: any) {
    return {
      id: json.id,
      createdAt: Number(json.created_at),
      updatedAt: Number(json.updated_at),
    };
  }

  it("creates a registry, a developer, an app and an agent", async () => {
    const setup = await createTestRegistry({
      registryName: "Write test",
      developerName: alice.name,
      developerGithub: alice.github,
      developerImage: alice.image,
      developerDescription: alice.description,
      developerSite: alice.site,
      appName: "test_app",
      appDescription: "The app of the test",
      testAgentName: "prover",
      testAgentImage: "https://example.com/prover.png",
      testAgentChains: ["sui:testnet", "mina:devnet"],
    });
    registryAddress = setup.registryAddress;
    registry = setup.registry;
    manager = setup.appInstanceManager;

    await eventually(async () => {
      const json = await readJson(registryAddress);
      assert.equal(json.name, "Write test");
      assert.equal(json.admin, address);
      tables = json;

      assert.deepEqual(await registry.getDeveloper({ name: "alice" }), {
        ...idAndTimes(await developerJson("alice")),
        ...alice,
        owner: address,
        agents: ["prover"],
        version: 1,
      });
      assert.deepEqual(
        await registry.getDeveloperNames({ developerAddress: address }),
        {
          id: (await readTableJson(tables.developers_index, "address", address))
            .id,
          developer_address: address,
          names: ["alice"],
          version: 1,
        }
      );
      assert.deepEqual(
        await registry.getAgent({ developer: "alice", agent: "prover" }),
        {
          ...idAndTimes(await agentJson("alice", "prover")),
          name: "prover",
          image: "https://example.com/prover.png",
          description: "Test agent for automated testing", // set by createTestRegistry()
          site: undefined,
          chains: ["sui:testnet", "mina:devnet"],
          methods: {},
          defaultMethod: undefined,
          version: 1,
        }
      );
      assert.deepEqual(await registry.getApp({ name: "test_app" }), {
        ...idAndTimes(await appJson("test_app")),
        name: "test_app",
        description: "The app of the test",
        methods: {},
        owner: address,
        version: 1,
        instances: [],
      });
    });
  });

  it("adds methods and a default method to an agent", async () => {
    const target = { developer: "alice", agent: "prover" };
    const transaction = new Transaction();
    registry.addAgentMethod({ ...target, method: "prove", ...prove, transaction });
    registry.addAgentMethod({ ...target, method: "merge", ...merge, transaction });
    registry.setDefaultMethod({ ...target, method: "prove", transaction });
    await succeed("two methods and a default method", transaction);

    await eventually(async () => {
      const agent = await registry.getAgent(target);
      assert.deepEqual(agent?.methods, { prove, merge });
      assert.deepEqual(agent?.defaultMethod, prove);
      assert.equal(agent?.version, 4);
    });
  });

  it("updates, clears and removes a developer and an agent", async () => {
    const bob = { name: "bob", github: "" };
    const worker = { developer: "bob", name: "worker" };
    const target = { developer: "bob", agent: "worker" };
    const options = {
      image: "https://example.com/new.png",
      description: "Changed",
      site: "https://example.com/new",
    };

    /** Compares both with the chain. Every change adds 1 to the version. */
    async function check(expected: { developer: object; agent: object }) {
      await eventually(async () => {
        assert.deepEqual(await registry.getDeveloper({ name: "bob" }), {
          ...idAndTimes(await developerJson("bob")),
          name: "bob",
          owner: address,
          agents: ["worker"],
          ...expected.developer,
        });
        assert.deepEqual(await registry.getAgent(target), {
          ...idAndTimes(await agentJson("bob", "worker")),
          name: "worker",
          ...expected.agent,
        });
      });
    }
    async function checkNames(names: string[], version: number) {
      const found = await registry.getDeveloperNames({
        developerAddress: address,
      });
      assert.deepEqual(found?.names, names);
      assert.equal(found?.version, version);
    }

    let transaction = new Transaction();
    registry.createDeveloper({ ...bob, developerOwner: address, transaction });
    registry.createAgent({ ...worker, chains: [], transaction });
    await succeed("a developer and an agent without options", transaction);
    await check({
      developer: { github: "", ...noOptions, version: 1 },
      agent: {
        ...noOptions,
        chains: [],
        methods: {},
        defaultMethod: undefined,
        version: 1,
      },
    });
    await eventually(() => checkNames(["alice", "bob"], 2));

    transaction = new Transaction();
    registry.updateDeveloper({
      name: "bob",
      github: "bob-on-github",
      ...options,
      transaction,
    });
    registry.updateAgent({
      ...worker,
      ...options,
      chains: ["zeko:testnet"],
      transaction,
    });
    registry.addAgentMethod({ ...target, method: "a", ...prove, transaction });
    registry.addAgentMethod({ ...target, method: "b", ...prove, transaction });
    registry.setDefaultMethod({ ...target, method: "b", transaction });
    await succeed("every option", transaction);
    await check({
      developer: { github: "bob-on-github", ...options, version: 2 },
      agent: {
        ...options,
        chains: ["zeko:testnet"],
        methods: { a: prove, b: prove },
        defaultMethod: prove,
        version: 5,
      },
    });

    transaction = new Transaction();
    registry.updateDeveloper({ ...bob, transaction });
    registry.updateAgent({ ...worker, chains: [], transaction });
    registry.updateAgentMethod({ ...target, method: "a", ...merge, transaction });
    registry.removeAgentMethod({ ...target, method: "b", transaction });
    registry.removeDefaultMethod({ ...target, transaction });
    await succeed("everything cleared again", transaction);
    await check({
      developer: { github: "", ...noOptions, version: 3 },
      agent: {
        ...noOptions,
        chains: [],
        methods: { a: merge },
        defaultMethod: undefined,
        version: 9,
      },
    });

    await succeed("the agent removed", registry.removeAgent(target));
    await eventually(async () => {
      assert.equal(await registry.getAgent(target), undefined);
      const developer = await registry.getDeveloper({ name: "bob" });
      assert.deepEqual(developer?.agents, []);
    });

    // a developer who has an agent can only be removed together with it
    transaction = registry.createAgent({ ...worker, chains: [] });
    registry.removeDeveloper({
      name: "bob",
      agentNames: ["worker"],
      transaction,
    });
    await succeed("the developer removed", transaction);
    await eventually(async () => {
      assert.equal(await registry.getDeveloper({ name: "bob" }), undefined);
      await checkNames(["alice"], 3);
    });
  });

  it("adds methods to an app", async () => {
    const transaction = new Transaction();
    for (const [methodName, method] of Object.entries(appMethods)) {
      registry.addMethodToApp({
        appName: "test_app",
        methodName,
        description: method.description,
        developerName: method.developer,
        agentName: method.agent,
        agentMethod: method.agentMethod,
        transaction,
      });
    }
    await succeed("two app methods", transaction);
    await eventually(async () => {
      const app = await registry.getApp({ name: "test_app" });
      assert.deepEqual(app?.methods, appMethods);
    });
  });

  it("creates and removes an app of another owner", async () => {
    const owner = `0x${"12".repeat(32)}`;
    await succeed("an app", registry.createApp({ name: "second", owner }));
    await eventually(async () => {
      assert.deepEqual(await registry.getApp({ name: "second" }), {
        ...idAndTimes(await appJson("second")),
        name: "second",
        description: undefined,
        methods: {},
        owner,
        version: 1,
        instances: [],
      });
    });
    await succeed("the app removed", registry.removeApp({ name: "second" }));
    await eventually(async () => {
      assert.equal(await registry.getApp({ name: "second" }), undefined);
    });
  });

  it("creates a TestApp although the app exists already", async () => {
    const app = await createTestApp(registryAddress);
    plainInstance = app.appInstanceAddress;

    await eventually(async () => {
      const testApp = await readJson(app.testAppAddress);
      assert.equal(testApp.instance_cap.instance_address, plainInstance);
      const json = await readJson(plainInstance);
      const { id, createdAt, updatedAt } = idAndTimes(json);
      assert.equal(id, plainInstance);
      assert.deepEqual(await manager.getAppInstance(plainInstance), {
        id,
        silvanaAppName: "test_app",
        description: undefined,
        metadata: {},
        kv: {},
        methods: appMethods,
        admin: address,
        sequence: 0,
        blockNumber: 1,
        previousBlockTimestamp: createdAt,
        previousBlockLastSequence: 0,
        lastProvedBlockNumber: 0,
        lastSettledBlockNumber: 0,
        lastSettledSequence: 0,
        lastPurgedSequence: 0,
        isPaused: false,
        minTimeBetweenBlocks: 60_000,
        jobsId: json.jobs.id,
        createdAt,
        updatedAt,
      });
      assert.deepEqual(await manager.getAppPendingJobs(plainInstance), []);
      assert.deepEqual(await getState({ appInstanceID: plainInstance }), []);
      assert.deepEqual(
        (await registry.getApp({ name: "test_app" }))?.instances,
        [plainInstance]
      );
    });
  });

  it("creates an app instance with every option", async () => {
    const tx = new Transaction();
    const cap = tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::create_app_instance_from_registry`,
      arguments: [
        tx.object(registryAddress),
        tx.pure.string("test_app"),
        tx.pure.option("string", "The second instance"),
        tx.pure.vector("string", ["mina:devnet", "zeko:testnet"]),
        tx.pure("vector<option<string>>", ["B62-address", null]),
        tx.pure.u64(70_000),
        tx.object.clock(),
      ],
    });
    tx.transferObjects([cap], address);
    const result = await succeed("an app instance", tx);
    const [created, ...others] = getCreatedObjects(
      result.tx,
      "::app_instance::AppInstance"
    );
    assert.deepEqual(others, []);
    instance = created.objectId;
    [{ objectId: instanceCap }] = getCreatedObjects(
      result.tx,
      "::app_instance::AppInstanceCap"
    );

    await eventually(async () => {
      const cap = await readJson(instanceCap);
      assert.equal(cap.instance_address, instance);
      jobsTable = (await readJson(instance)).jobs.jobs;
      const app = await registry.getApp({ name: "test_app" });
      assert.deepEqual(app?.instances, [plainInstance, instance]);
    });
  });

  it("reads metadata, key-value entries and the state", async () => {
    const tx = new Transaction();
    const metadata = { url: "https://example.com", "": "no key", empty: "" };
    for (const [key, value] of Object.entries(metadata)) {
      registry.addMetadata({
        appInstanceId: instance,
        key,
        value,
        transaction: tx,
      });
    }
    const kv = { first: "1", second: "zwei ✓", empty: "" };
    for (const [key, value] of Object.entries(kv)) {
      tx.moveCall({
        target: `${silvanaRegistryPackage}::app_instance::set_kv`,
        arguments: [
          tx.object(instance),
          tx.pure.string(key),
          tx.pure.string(value),
        ],
      });
    }
    // each call adds 1 to the sequence
    for (let i = 0; i < 2; i++) {
      tx.moveCall({
        target: `${silvanaRegistryPackage}::app_instance::increase_sequence`,
        arguments: [
          tx.object(instance),
          tx.pure.vector("u8", [1]),
          tx.pure.vector("u8", [2]),
          tx.object.clock(),
        ],
      });
    }

    // the elements of the state by their index, in another order
    const state: [index: number, values: bigint[]][] = [
      [300, [1300n]],
      [10, [1010n]],
      [2, [2n ** 200n, 5n]],
      [0, [1000n]],
      [1, [0n, 6n]],
      [65_536, [1n]],
      [7, [1007n]],
      [256, [1256n]],
    ];
    // the state belongs to another package, which state_mut() names in its result
    const { function: stateMut } = await node.core.getMoveFunction({
      packageId: silvanaRegistryPackage,
      moduleName: "app_instance",
      name: "state_mut",
    });
    const [returned] = stateMut.returns;
    assert(returned.body.$kind === "datatype");
    const commitment = returned.body.datatype.typeName.split("::")[0];
    tx.moveCall({
      target: `${commitment}::state::commit_action`,
      arguments: [
        tx.moveCall({
          target: `${silvanaRegistryPackage}::app_instance::state_mut`,
          arguments: [tx.object(instance), tx.object(instanceCap)],
        }),
        tx.moveCall({
          target: `${commitment}::action::create_action`,
          arguments: [tx.pure.string("test"), tx.pure.vector("u256", [1n])],
        }),
        tx.makeMoveVec({
          type: `${commitment}::state::StateUpdate`,
          elements: state.map(([index, values]) =>
            tx.moveCall({
              target: `${commitment}::state::create_state_update`,
              arguments: [tx.pure.u32(index), tx.pure.vector("u256", values)],
            })
          ),
        }),
      ],
    });
    await succeed("metadata, key-value entries and a state", tx);

    await eventually(async () => {
      const json = await readJson(instance);
      const { createdAt, updatedAt } = idAndTimes(json);
      assert.deepEqual(await manager.getAppInstance(instance), {
        id: instance,
        silvanaAppName: "test_app",
        description: "The second instance",
        metadata,
        kv,
        methods: appMethods,
        admin: address,
        sequence: 2,
        blockNumber: 1,
        previousBlockTimestamp: createdAt,
        previousBlockLastSequence: 0,
        lastProvedBlockNumber: 0,
        lastSettledBlockNumber: 0,
        lastSettledSequence: 0,
        lastPurgedSequence: 0,
        isPaused: false,
        minTimeBetweenBlocks: 70_000,
        jobsId: json.jobs.id,
        createdAt,
        updatedAt,
      });
      // the first value of every element, ordered by the index
      assert.deepEqual(await getState({ appInstanceID: instance }), [
        1000n,
        0n,
        2n ** 200n,
        1007n,
        1010n,
        1256n,
        1300n,
        1n,
      ]);
    });
  });

  /** Compares a job with the chain, and checks whether the app instance lists it as pending. */
  async function checkJob(jobId: number, expected: object, pending: boolean) {
    await eventually(async () => {
      const json = await jobJson(jobId);
      assert.deepEqual(
        await manager.getAppJob({ appInstance: instance, jobId }),
        {
          ...idAndTimes(json),
          jobId,
          appInstance: instance.slice(2), // stored without 0x
          ...addJob,
          ...expected,
        }
      );
      const jobs = await manager.getAppPendingJobs(instance);
      assert.equal(jobs.includes(jobId), pending);
    });
  }

  it("runs a periodic job that has every option", async () => {
    const job = {
      description: "Every option",
      blockNumber: 5,
      sequences: [11, 12, 13],
      sequences1: [11],
      sequences2: [12, 13],
      data: Uint8Array.from({ length: 256 }, (_, i) => i),
      intervalMs: 90_000,
      nextScheduledAt: 1_700_000_000_000,
    };
    const params = { appInstance: instance, jobId: 1 };
    const created = await succeed(
      "job 1 created",
      manager.createAppJob({
        appInstance: instance,
        method: "add",
        settlementChain: "mina:devnet",
        ...job,
      })
    );
    assert.equal((created.events as any).job_sequence, "1");
    await checkJob(1, { ...job, status: { type: "Pending" }, attempts: 0 }, true);
    const { settlements } = await readJson(instance);
    assert.deepEqual(
      settlements.contents.map(({ key, value }: any) => [
        key,
        value.settlement_job,
      ]),
      [
        ["mina:devnet", "1"],
        ["zeko:testnet", null],
      ]
    );

    await succeed("job 1 started", manager.startAppJob(params));
    await checkJob(1, { ...job, status: { type: "Running" }, attempts: 1 }, false);

    await succeed("job 1 completed", manager.completeAppJob(params));
    await eventually(async () => {
      assert.equal((await jobJson(1)).status["@variant"], "Pending");
    });
    const { updatedAt } = idAndTimes(await jobJson(1));
    await checkJob(
      1,
      {
        ...job,
        status: { type: "Pending" },
        attempts: 0,
        nextScheduledAt: updatedAt + job.intervalMs,
      },
      true
    );
  });

  it("completes a job that has only the parameters of 1.x", async () => {
    const job = {
      description: "As in 1.x",
      sequences: [1],
      data: new TextEncoder().encode("data"),
    };
    const params = { appInstance: instance, jobId: 2 };
    await succeed(
      "job 2 created",
      manager.createAppJob({ appInstance: instance, method: "add", ...job })
    );
    await checkJob(2, { ...job, status: { type: "Pending" }, attempts: 0 }, true);
    await succeed("job 2 started", manager.startAppJob(params));
    await checkJob(2, { ...job, status: { type: "Running" }, attempts: 1 }, false);
    await succeed("job 2 completed", manager.completeAppJob(params));
    await eventually(async () => {
      assert.equal(await manager.getAppJob(params), undefined);
      assert.deepEqual(await manager.getAppPendingJobs(instance), [1]);
    });
  });

  it("fails a job until it is Failed", async () => {
    const data = new Uint8Array([3]);
    const params = { appInstance: instance, jobId: 3 };
    await succeed(
      "job 3 created",
      manager.createAppJob({ appInstance: instance, method: "add", data })
    );
    let nextScheduledAt: number | undefined;
    for (const attempts of [1, 2, 3]) {
      await succeed(`job 3 started, ${attempts}`, manager.startAppJob(params));
      await checkJob(
        3,
        { data, status: { type: "Running" }, attempts, nextScheduledAt },
        false
      );
      const error = `Attempt ${attempts}: außer Betrieb ✗`;
      await succeed(
        `job 3 failed, ${attempts}`,
        manager.failAppJob({ ...params, error })
      );
      const failed = attempts === 3;
      await eventually(async () => {
        const { status } = await jobJson(3);
        assert.equal(status["@variant"], failed ? "Failed" : "Pending");
      });
      if (!failed) {
        nextScheduledAt = idAndTimes(await jobJson(3)).updatedAt + 60_000;
      }
      await checkJob(
        3,
        {
          data,
          status: failed ? { type: "Failed", error } : { type: "Pending" },
          attempts,
          nextScheduledAt,
        },
        !failed
      );
    }
  });

  it("keeps empty values and large numbers of a job", async () => {
    const job = {
      description: "",
      blockNumber: 0,
      sequences: [],
      sequences1: [2 ** 32, Number.MAX_SAFE_INTEGER],
      data: new Uint8Array(),
    };
    await succeed(
      "job 4 created",
      manager.createAppJob({ appInstance: instance, method: "add", ...job })
    );
    const params = { appInstance: instance, jobId: 4 };
    await succeed("job 4 started", manager.startAppJob(params));
    await checkJob(4, { ...job, status: { type: "Running" }, attempts: 1 }, false);
  });

  it("succeeds without creating a job when the contract can't", async () => {
    const data = new Uint8Array([5]);
    const impossible = {
      "Method not found in app instance": { method: "unknown" },
      "Settlement job already exists for this chain": {
        method: "settle",
        settlementChain: "mina:devnet",
      },
    };
    for (const [reason, params] of Object.entries(impossible)) {
      const { tx } = await succeed(
        `no job, ${reason}`,
        manager.createAppJob({ appInstance: instance, data, ...params })
      );
      const [event, ...others] = tx.events;
      assert.deepEqual(others, []);
      assert.match(event.type, /::multicall::OperationFailedEvent$/);
      assert.equal((event.parsedJson as any).reason, reason);
    }
    const params = { appInstance: instance, jobId: 5 };
    assert.equal(await manager.getAppJob(params), undefined);
    assert.deepEqual(await manager.getAppPendingJobs(instance), [1]);
  });

  it("keeps a settlement chain taken after a one-time job, until a Move call frees it", async () => {
    const params = { appInstance: instance, jobId: 5 };
    const job = {
      appInstance: instance,
      method: "settle",
      settlementChain: "zeko:testnet",
      data: new Uint8Array([5]),
    };
    /** Sends a transaction with one event, and returns the event's name and fields. */
    const eventOf = async (what: string, tx: Transaction) => {
      const [event, ...others] = (await succeed(what, tx)).tx.events;
      assert.deepEqual(others, []);
      const fields: any = event.parsedJson;
      return { name: event.type.split("::")[2], fields };
    };

    const created = await eventOf("job 5 created", manager.createAppJob(job));
    assert.equal(created.name, "JobCreatedEvent");
    assert.equal(created.fields.job_sequence, "5");
    await succeed("job 5 started", manager.startAppJob(params));
    await succeed("job 5 completed", manager.completeAppJob(params));
    await eventually(async () => {
      assert.equal(await manager.getAppJob(params), undefined);
    });

    const refused = await eventOf("no other job", manager.createAppJob(job));
    assert.equal(refused.name, "OperationFailedEvent");
    assert.equal(
      refused.fields.reason,
      "Settlement job already exists for this chain"
    );

    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::app_instance::validate_settlement_jobs`,
      arguments: [tx.object(instance)],
    });
    await succeed("the chain freed", tx);
    const next = await eventOf("job 6 created", manager.createAppJob(job));
    assert.equal(next.name, "JobCreatedEvent");
    assert.equal(next.fields.job_sequence, "6");
    await eventually(async () => {
      assert.deepEqual(await manager.getAppPendingJobs(instance), [1, 6]);
    });
  });

  it("reports a transaction that fails", async () => {
    const quiet = { showErrors: false };
    const createAgain = () =>
      registry.createApp({ name: "test_app", owner: address });

    const duplicate = await send("a duplicate app", createAgain(), quiet);
    assert(duplicate.error);
    assert.deepEqual(duplicate.tx.effects.status, {
      status: "failure",
      error: duplicate.error,
    });
    assert.deepEqual(duplicate.tx.errors, [duplicate.error]);
    assert.deepEqual(getCreatedObjects(duplicate.tx), []);
    // codes of dynamic_field: 0 when the field exists already, 1 when there is none
    const exists = { code: 0n, module: "dynamic_field", command: 0 };
    const missing = { ...exists, code: 1n };
    assert(isMoveAbort(duplicate.errorDetails, exists));
    assert(!isMoveAbort(duplicate.errorDetails, missing));

    const unknown = await send(
      "an update of an unknown developer",
      registry.updateDeveloper({ name: "nobody", github: "" }),
      quiet
    );
    assert(isMoveAbort(unknown.errorDetails, missing));
    assert(!isMoveAbort(unknown.errorDetails, exists));

    for (const { digest } of [duplicate, unknown]) {
      const onChain = await node.core.getTransaction({ digest });
      assert.equal(onChain.$kind, "FailedTransaction");
    }

    // without a gas budget it is simulated first, and not sent
    const tx = createAgain();
    tx.setSender(address);
    assert.equal(await executeTx({ tx, keyPair }), undefined);
  });

  it("sends three transactions through the parallel executor", async () => {
    const names = ["parallel 1", "parallel 2", "parallel 3"];
    const results = await Promise.all(
      names.map((name) =>
        succeed(name, registry.createApp({ name, owner: address }), {
          useParallelExecutor: true,
        })
      )
    );
    assert.equal(new Set(results.map(({ digest }) => digest)).size, 3);
    await eventually(async () => {
      for (const name of names) {
        assert.deepEqual(await registry.getApp({ name }), {
          ...idAndTimes(await appJson(name)),
          name,
          description: undefined,
          methods: {},
          owner: address,
          version: 1,
          instances: [],
        });
      }
    });
  });

  it("sends and reads over GraphQL", async () => {
    const read = async () => ({
      developer: await registry.getDeveloper({ name: "alice" }),
      names: await registry.getDeveloperNames({ developerAddress: address }),
      agent: await registry.getAgent({ developer: "alice", agent: "prover" }),
      app: await registry.getApp({ name: "test_app" }),
      instance: await manager.getAppInstance(instance),
      jobs: await Promise.all(
        [1, 2, 3, 4, 5, 6].map((jobId) =>
          manager.getAppJob({ appInstance: instance, jobId })
        )
      ),
      pending: await manager.getAppPendingJobs(instance),
      state: await getState({ appInstanceID: instance }),
    });
    const overGrpc = await read();
    assert.equal(overGrpc.state.length, 8);
    setSuiClient(graphql); // after() sets it back
    // GraphQL is behind at first. It would build the next transaction with coins that are spent.
    await eventually(async () => {
      const { balance } = await graphql.core.getBalance({ owner: address });
      assert.equal(Number(balance.balance) / 1e9, await readBalance());
    });
    assert.deepEqual(await read(), overGrpc);

    const name = "over GraphQL";
    await succeed(
      "an app over GraphQL",
      registry.createApp({ name, owner: address, description: "✓" })
    );
    await eventually(async () => {
      const app = await registry.getApp({ name });
      assert.deepEqual(app, {
        ...idAndTimes(await appJson(name)),
        name,
        description: "✓",
        methods: {},
        owner: address,
        version: 1,
        instances: [],
      });
    });

    // each of these calls does nothing except to emit an event
    const tx = new Transaction();
    const jobIds = Array.from({ length: 60 }, (_, i) => String(1000 + i));
    for (const jobId of jobIds) {
      tx.moveCall({
        target: `${silvanaRegistryPackage}::app_instance::start_app_job`,
        arguments: [tx.object(instance), tx.pure.u64(jobId), tx.object.clock()],
      });
    }
    tx.setSender(address);
    tx.setGasBudget(100_000_000);
    const result = await executeTx({ tx, keyPair });
    assert(result, "not sent");
    console.log(`60 events over GraphQL: ${result.digest}`);
    const { events } = await waitTx(result.digest);
    assert.deepEqual(
      events.map(({ parsedJson }: any) => parsedJson.entity_id),
      jobIds
    );
    // The SDK reads only one page here. If this fails, the limit is gone, and the README is wrong about it.
    assert.deepEqual(result.tx.events, events.slice(0, 50));
  });
});
