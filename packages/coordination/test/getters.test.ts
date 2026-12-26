import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { AgentRegistry } from "../src/agent.js";
import { AppInstanceManager } from "../src/app_instance.js";
import { getSuiBalance, suiBalance } from "../src/balance.js";
import { StateElementBcs } from "../src/bcs.js";
import {
  fetchSuiDynamicField,
  fetchSuiDynamicFieldsList,
  fetchSuiObject,
} from "../src/fetch.js";
import { JobManager } from "../src/job.js";
import { getState } from "../src/state.js";
import { getSuiClient, setSuiClient, suiClient } from "../src/sui-client.js";
import * as expected from "./expected.js";
import { fields, fixtureClient, recordedObjects } from "./fixtures.js";

// The getters, on the objects that a run of the write test left on testnet. They have the values that the write
// test sends, so what is written out here comes from there.

const [registryObject] = recordedObjects("SilvanaRegistry");
const [plainInstance, instance] = recordedObjects("AppInstance");
const REGISTRY = registryObject.objectId;
const INSTANCE = instance.objectId;
const STRING = "0x1::string::String";
const MISSING = `0x${"ef".repeat(32)}`;

const registry = new AgentRegistry({ registry: REGISTRY });
const manager = new AppInstanceManager({ registry: REGISTRY });

/** The struct `Jobs` as an object of its own. On chain it is always inside an app instance. */
const jobsObject = {
  objectId: instance.json.jobs.id,
  type: instance.type.replace("app_instance::AppInstance", "jobs::Jobs"),
  json: { ...instance.json.jobs, max_attempts: 5 },
};

/** The recorded fields of an object by its name or job id. */
const recordedJson = (struct: string, key: string) =>
  recordedObjects(struct).find(
    ({ json }) => key === (json.name ?? json.job_sequence)
  )!.json;

let errors: ReturnType<typeof mock.method>;

beforeEach(() => {
  setSuiClient(fixtureClient());
  errors = mock.method(console, "error", () => {});
});
afterEach(() => {
  setSuiClient(suiClient);
  mock.restoreAll();
});

describe("Getters", () => {
  // none of these tests may log an error
  afterEach(() => assert.deepEqual(errors.mock.calls, []));

  it("getDeveloper", async () => {
    const developer = await registry.getDeveloper({ name: "alice" });
    assert.deepEqual(
      developer,
      expected.developer(recordedJson("Developer", "alice"), ["prover"])
    );
    assert.equal(developer?.site, "https://example.com/alice");
  });

  it("getDeveloper without a GitHub name and options", async () => {
    // the write test removes the developer "bob", so his object takes the place of the other one here
    const [alice] = recordedObjects("Developer").filter(
      ({ json }) => json.name === "alice"
    );
    const [bob] = recordedObjects("Developer").filter(
      ({ json }) => json.name === "bob" && json.github === ""
    );
    setSuiClient(fixtureClient([{ ...bob, objectId: alice.objectId }]));
    assert.deepEqual(
      await registry.getDeveloper({ name: "alice" }),
      expected.developer(bob.json, []) // the table with his agents isn't recorded
    );
  });

  it("getDeveloperNames", async () => {
    const [{ json }] = recordedObjects("DeveloperNames");
    const names = await registry.getDeveloperNames({
      developerAddress: registryObject.json.admin,
    });
    assert.deepEqual(names, expected.developerNames(json));
    assert.deepEqual(names?.names, ["alice"]);
  });

  it("getAgent", async () => {
    const agent = await registry.getAgent({
      developer: "alice",
      agent: "prover",
    });
    assert.deepEqual(agent, expected.agent(recordedJson("Agent", "prover")));
    const prove = {
      dockerImage: "docker.io/example/prover:1",
      dockerSha256: "ab".repeat(32),
      minMemoryGb: 300,
      minCpuCores: 17,
      requiresTee: true,
    };
    assert.deepEqual(agent?.defaultMethod, prove);
    assert.deepEqual(agent?.methods.prove, prove);
    assert.deepEqual(agent?.methods.merge, {
      dockerImage: "docker.io/example/prover:2",
      dockerSha256: undefined,
      minMemoryGb: 1,
      minCpuCores: 2,
      requiresTee: false,
    });
  });

  it("getApp", async () => {
    const app = await registry.getApp({ name: "test_app" });
    assert.deepEqual(app, expected.app(recordedJson("SilvanaApp", "test_app")));
    assert.deepEqual(app?.instances, [plainInstance.objectId, INSTANCE]);

    const name = "parallel 2"; // without options, methods and instances
    assert.deepEqual(
      await registry.getApp({ name }),
      expected.app(recordedJson("SilvanaApp", name))
    );
  });

  it("getAppInstance", async () => {
    for (const { objectId, json } of [plainInstance, instance]) {
      assert.deepEqual(
        await manager.getAppInstance(objectId),
        expected.appInstance(json)
      );
    }
    const { kv, metadata } = (await manager.getAppInstance(INSTANCE))!;
    assert.deepEqual(kv, { first: "1", second: "zwei ✓", empty: "" });
    assert.deepEqual(metadata, {
      url: "https://example.com",
      "": "no key",
      empty: "",
    });
  });

  it("getAppInstance with another value in every field", async () => {
    // most counters are 0 in the recorded objects, which would hide a mix-up
    const json = {
      ...instance.json,
      sequence: "11",
      block_number: "12",
      previous_block_timestamp: "13",
      previous_block_last_sequence: "14",
      last_proved_block_number: "15",
      last_settled_block_number: "16",
      last_settled_sequence: "17",
      last_purged_sequence: "18",
      isPaused: true,
      min_time_between_blocks: "19",
      created_at: "20",
      updated_at: "21",
    };
    setSuiClient(fixtureClient([{ ...instance, json }]));
    const { id, silvanaAppName, description, metadata, kv, methods, admin, jobsId, ...rest } =
      (await manager.getAppInstance(INSTANCE))!;
    assert.deepEqual(rest, {
      sequence: 11,
      blockNumber: 12,
      previousBlockTimestamp: 13,
      previousBlockLastSequence: 14,
      lastProvedBlockNumber: 15,
      lastSettledBlockNumber: 16,
      lastSettledSequence: 17,
      lastPurgedSequence: 18,
      isPaused: true,
      minTimeBetweenBlocks: 19,
      createdAt: 20,
      updatedAt: 21,
    });
  });

  it("getAppJob", async () => {
    const read = (jobId: number) =>
      manager.getAppJob({ appInstance: INSTANCE, jobId });
    for (const jobId of [1, 3, 4]) {
      const job = await read(jobId);
      assert.deepEqual(job, expected.job(recordedJson("Job", String(jobId))));
      assert.equal(job?.jobId, jobId);
      assert.equal(job.data.buffer.byteLength, job.data.length);
    }
    const [periodic, failed, running] = [await read(1), await read(3), await read(4)];
    assert.deepEqual(periodic?.status, { type: "Pending" });
    assert.deepEqual(periodic.data, Uint8Array.from({ length: 256 }, (_, i) => i));
    assert.deepEqual(periodic.sequences, [11, 12, 13]);
    assert.equal(periodic.intervalMs, 90_000);
    assert.deepEqual(failed?.status, {
      type: "Failed",
      error: "Attempt 3: außer Betrieb ✗",
    });
    assert.deepEqual(running?.status, { type: "Running" });
    assert.deepEqual(running.sequences, []);
    assert.deepEqual(running.sequences1, [2 ** 32, Number.MAX_SAFE_INTEGER]);
    assert.equal(running.sequences2, undefined);
  });

  it("getAppPendingJobs", async () => {
    assert.deepEqual(await manager.getAppPendingJobs(INSTANCE), [1]);
    assert.deepEqual(await manager.getAppPendingJobs(plainInstance.objectId), []);
  });

  it("getState, ordered by the index", async () => {
    // the node lists the elements by a hash, here those with the indexes 2, 1, 256, 300, 7, 65536, 10 and 0
    const listed = fields[instance.json.state.state.id].map(
      ({ childId }) =>
        recordedObjects("StateElement").find((o) => o.objectId === childId)!.json
          .state[0]
    );
    const large = 2n ** 200n;
    assert.deepEqual(listed, [large, 0, 1256, 1300, 1007, 1, 1010, 1000].map(String));

    const ordered = [1000n, 0n, large, 1007n, 1010n, 1256n, 1300n, 1n];
    assert.deepEqual(await getState({ appInstanceID: INSTANCE }), ordered);
    assert.deepEqual(
      await getState({ appInstanceID: plainInstance.objectId }),
      []
    );

    process.env.APP_INSTANCE_ID = INSTANCE;
    try {
      assert.deepEqual(await getState(), ordered);
    } finally {
      delete process.env.APP_INSTANCE_ID;
    }
    await assert.rejects(getState(), { message: "APP_INSTANCE_ID is not set" });
  });

  it("fetchSuiObject", async () => {
    const object = await fetchSuiObject(REGISTRY);
    assert.equal(object?.objectId, REGISTRY);
    assert.deepEqual(object.json, registryObject.json);
    assert.deepEqual(object.content, registryObject.content);
  });

  it("fetchSuiDynamicFieldsList, with the entries of every page", async () => {
    const tableId = registryObject.json.apps.id;
    const list = await fetchSuiDynamicFieldsList(tableId);
    assert.deepEqual(list, {
      data: fields[tableId].map(({ childId, name }) => {
        const app = recordedObjects("SilvanaApp").find(
          ({ objectId }) => objectId === childId
        )!;
        return {
          name: { type: STRING, value: app.json.name, bcs: name.bcs },
          type: "DynamicObject",
          objectId: childId,
          objectType: app.type,
        };
      }),
      hasNextPage: false,
      nextCursor: null,
    });
    assert.equal(list.data.length, 4);
    // a name can be passed on to the SDK as it is
    for (const { name, objectId } of list.data) {
      const { object } = await getSuiClient().core.getDynamicObjectField({
        parentId: tableId,
        name,
      });
      assert.equal(object.objectId, objectId);
    }

    const values = async (id: string) =>
      (await fetchSuiDynamicFieldsList(id)).data.map(({ name }) => name.value);
    // up to u32 a number, as in 1.x, and larger integers a string
    assert.deepEqual(
      await values(instance.json.state.state.id),
      [2, 1, 256, 300, 7, 65536, 10, 0]
    );
    assert.deepEqual((await values(instance.json.jobs.jobs.id)).sort(), ["1", "3", "4"]);
  });

  it("fetchSuiDynamicField", async () => {
    const { admin, developers_index } = registryObject.json;
    const { jobs } = instance.json.jobs;
    const entries = [
      { objectID: REGISTRY, fieldName: "apps", type: STRING, key: "test_app" },
      { objectID: REGISTRY, fieldName: "developers_index", type: "address", key: admin },
      { parentID: developers_index.id, fieldName: "", type: "address", key: admin },
      { parentID: jobs.id, fieldName: "", type: "u64", key: "3" },
    ];
    const [names] = recordedObjects("DeveloperNames");
    assert.deepEqual(await Promise.all(entries.map(fetchSuiDynamicField)), [
      recordedJson("SilvanaApp", "test_app"),
      names.json,
      names.json,
      recordedJson("Job", "3"),
    ]);
  });

  it("return undefined or [] for what doesn't exist", async () => {
    const nowhere = new AgentRegistry({ registry: MISSING });
    const app = { fieldName: "apps", type: STRING, key: "test_app" };
    const missing = await Promise.all([
      nowhere.getDeveloper({ name: "alice" }),
      nowhere.getApp({ name: "test_app" }),
      registry.getDeveloper({ name: "nobody" }),
      registry.getDeveloperNames({ developerAddress: MISSING }),
      registry.getAgent({ developer: "nobody", agent: "prover" }),
      registry.getAgent({ developer: "alice", agent: "nobody" }),
      registry.getApp({ name: "nothing" }),
      manager.getAppInstance(MISSING),
      manager.getAppJob({ appInstance: MISSING, jobId: 1 }),
      manager.getAppJob({ appInstance: INSTANCE, jobId: 2 }), // completed
      fetchSuiObject(MISSING),
      fetchSuiDynamicField({ ...app, objectID: MISSING }),
      fetchSuiDynamicField({ ...app, objectID: REGISTRY, fieldName: "nothing" }),
      fetchSuiDynamicField({ ...app, objectID: REGISTRY, key: "nothing" }),
    ]);
    assert.deepEqual(new Set(missing), new Set([undefined]));
    assert.deepEqual(await manager.getAppPendingJobs(MISSING), []);
    assert.deepEqual((await fetchSuiDynamicFieldsList(MISSING)).data, []);
    await assert.rejects(getState({ appInstanceID: MISSING }), {
      message: "AppInstance not found",
    });
  });

  it("JobManager reads the struct Jobs", async () => {
    setSuiClient(fixtureClient([jobsObject]));
    const jobManager = new JobManager({ jobs: jobsObject.objectId });
    assert.deepEqual(
      await jobManager.getJob(3),
      expected.job(recordedJson("Job", "3"))
    );
    assert.equal(await jobManager.getJob(2), undefined);
    assert.deepEqual(await jobManager.getPendingJobs(), [1]);
    assert.equal(await jobManager.getNextPendingJob(), 1);
    assert.equal(await jobManager.getMaxAttempts(), 5);

    const nowhere = new JobManager({ jobs: MISSING });
    assert.equal(await nowhere.getJob(3), undefined);
    assert.deepEqual(await nowhere.getPendingJobs(), []);
    assert.equal(await nowhere.getNextPendingJob(), undefined);
    assert.equal(await nowhere.getMaxAttempts(), 3);
  });

  it("getSuiBalance and suiBalance", async () => {
    const balance = {
      coinType: "0x2::sui::SUI",
      balance: "2500000001",
      coinBalance: "2500000000",
      addressBalance: "1",
    };
    mock.method(getSuiClient().core, "getBalance", async () => ({ balance }));
    assert.equal(await getSuiBalance(MISSING), 2.500000001);
    assert.equal(suiBalance(balance), 2.500000001);
    // the object that the JSON-RPC client returned
    assert.equal(suiBalance({ totalBalance: "1500000000" }), 1.5);
  });
});

describe("Getters that can't read", () => {
  const appEntry = { fieldName: "apps", type: STRING, key: "test_app" };

  /** Calls the getters one after another. Each has to log one error. */
  async function loggedOnce(getters: (() => Promise<unknown>)[]) {
    const results = [];
    for (const [i, getter] of getters.entries()) {
      results.push(await getter());
      assert.equal(errors.mock.callCount(), i + 1, String(getter));
    }
    return results;
  }

  it("log a failed request, and most of them return no value", async () => {
    const { core } = getSuiClient();
    const fail = async () => {
      throw new Error("The node is down");
    };
    core.getObjects = core.listDynamicFields = core.getBalance = fail;

    const jobManager = new JobManager({ jobs: MISSING });
    assert.deepEqual(
      await loggedOnce([
        () => registry.getDeveloper({ name: "alice" }),
        () => registry.getDeveloperNames({ developerAddress: MISSING }),
        () => registry.getAgent({ developer: "alice", agent: "prover" }),
        () => registry.getApp({ name: "test_app" }),
        () => manager.getAppInstance(INSTANCE),
        () => manager.getAppJob({ appInstance: INSTANCE, jobId: 1 }),
        () => manager.getAppPendingJobs(INSTANCE),
        () => jobManager.getJob(1),
        () => jobManager.getPendingJobs(),
        () => jobManager.getNextPendingJob(),
        () => jobManager.getMaxAttempts(),
        () => getSuiBalance(MISSING),
        () => fetchSuiDynamicField({ ...appEntry, objectID: REGISTRY }),
      ]),
      [
        ...Array(6).fill(undefined),
        [],
        undefined,
        [],
        undefined,
        3,
        0,
        undefined,
      ]
    );
    const down = { message: "The node is down" };
    await assert.rejects(getState({ appInstanceID: INSTANCE }), down);
    await assert.rejects(fetchSuiObject(INSTANCE), down);
    await assert.rejects(fetchSuiDynamicFieldsList(INSTANCE), down);
  });

  it("getDeveloper logs it when only the list of the agents can't be read", async () => {
    getSuiClient().core.listDynamicFields = async () => {
      throw new Error("The node is down");
    };
    assert.deepEqual(
      await loggedOnce([() => registry.getDeveloper({ name: "alice" })]),
      [undefined]
    );
  });

  it("log the reason when the node answers with an HTTP status only", async () => {
    // for example because of a wrong URL, the message of the SDK's error is empty then
    mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
    setSuiClient(suiClient);
    await loggedOnce([
      () => getSuiBalance(MISSING),
      () => fetchSuiDynamicField({ ...appEntry, objectID: REGISTRY }),
    ]);
    assert.deepEqual(
      errors.mock.calls.map((call) => call.arguments.at(-1)),
      ["NOT_FOUND", "NOT_FOUND"]
    );
  });

  it("log an object whose JSON the node left out", async () => {
    // the public nodes do this when an object has very many values, for example 30,000 numbers
    const [app] = recordedObjects("SilvanaApp").filter(
      ({ json }) => json.name === appEntry.key
    );
    setSuiClient(
      fixtureClient(
        [registryObject, instance, jobsObject, app].map((object) => ({
          ...object,
          json: null,
        }))
      )
    );
    const jobManager = new JobManager({ jobs: jobsObject.objectId });
    const results = await loggedOnce([
      () => manager.getAppInstance(INSTANCE),
      () => manager.getAppJob({ appInstance: INSTANCE, jobId: 1 }),
      () => manager.getAppPendingJobs(INSTANCE),
      () => jobManager.getJob(1),
      () => jobManager.getPendingJobs(),
      () => jobManager.getMaxAttempts(),
      () => fetchSuiDynamicField({ ...appEntry, objectID: REGISTRY }),
      () =>
        fetchSuiDynamicField({
          ...appEntry,
          parentID: registryObject.json.apps.id,
        }),
    ]);
    assert.deepEqual(results, [
      undefined,
      undefined,
      [],
      undefined,
      [],
      3,
      undefined,
      undefined,
    ]);
    const reason = (id: string) =>
      `The node left out the JSON of ${id}, as it does when an object has very many values`;
    assert.deepEqual(
      errors.mock.calls.map((call) => {
        const error: any = call.arguments[1];
        return error.message ?? error;
      }),
      [
        ...Array(3).fill(reason(INSTANCE)),
        ...Array(3).fill(reason(jobsObject.objectId)),
        reason(REGISTRY),
        reason(app.objectId),
      ]
    );
    await assert.rejects(getState({ appInstanceID: INSTANCE }), {
      message: reason(INSTANCE),
    });
    assert.equal((await fetchSuiObject(INSTANCE))?.json, null);
  });

  it("getState rejects when an element has no value", async () => {
    // without it, the values after it would be at the wrong place
    const [{ childId: id }] = fields[instance.json.state.state.id];
    const element = recordedObjects("StateElement").find(
      ({ objectId }) => objectId === id
    )!;
    const content = StateElementBcs.serialize({ id, state: [] }).toBytes();
    setSuiClient(fixtureClient([{ ...element, content }]));
    await assert.rejects(getState({ appInstanceID: INSTANCE }), {
      message: "State element 2 has no value",
    });
  });

  it("log a wrong object or key instead of returning wrong values", async () => {
    const wrong = new AgentRegistry({ registry: INSTANCE });
    const results = await loggedOnce([
      () => wrong.getApp({ name: "test_app" }),
      () => wrong.getDeveloper({ name: "alice" }),
      () => manager.getAppInstance(REGISTRY),
      () => manager.getAppPendingJobs(REGISTRY),
      () => manager.getAppJob({ appInstance: INSTANCE, jobId: NaN }),
      () => manager.getAppJob({ appInstance: INSTANCE, jobId: -1 }),
      () => fetchSuiDynamicField(appEntry), // without the table
    ]);
    assert.deepEqual(results, [
      ...Array(3).fill(undefined),
      [],
      ...Array(3).fill(undefined),
    ]);
  });
});
