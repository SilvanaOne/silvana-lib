import {
  eventually,
  graphql,
  type KeyType,
  listTable,
  node,
  readJson,
  readTableJson,
} from "./testnet.js"; // has to come first
import { afterEach, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { ClientWithCoreApi } from "@mysten/sui/client";
import { AgentRegistry } from "../src/agent.js";
import { AppInstanceManager } from "../src/app_instance.js";
import { getSuiBalance } from "../src/balance.js";
import { waitTx } from "../src/execute.js";
import {
  fetchSuiDynamicField,
  fetchSuiDynamicFieldsList,
  fetchSuiObject,
} from "../src/fetch.js";
import { getState } from "../src/state.js";
import { setSuiClient, suiClient } from "../src/sui-client.js";
import { toCoordinationTx } from "../src/tx-result.js";
import * as expected from "./expected.js";
import { clientResult, transactions } from "./fixtures.js";

// Reads the objects of live apps on testnet with every getter, over gRPC and over GraphQL. Nothing is sent.
//
// The apps can change, so the expected values are what the node returns at the same moment. When an object is
// gone, reading them fails, and so does the test.

/** The registry "Test Registry for Silvana Add App". */
const REGISTRY =
  "0x7f9be4eb9aa2b84d09a95cd6337232b4fff4b6a66eb323f66701ec22723661f8";
/** An instance of its app "add_app", with a failed job and two state elements. */
const INSTANCE =
  "0xa225294a5c9bbb9aa3561aaf8147065c4355dc8877e6cfaeafce24343970f1a9";
/** An instance of its app "orbirium zeko v0.2", with so many jobs that a list of them has several pages. */
const BUSY_INSTANCE =
  "0x440f9d39784d21c2fec58818fa721ece9560a2971dc96c2fa44a9b39b5d3831f";
/** Holds SUI as coins and as an address balance. */
const RICH = `0x${"deadbeef".padStart(64, "0")}`;
/** No object, no owner of a developer, and without a balance. */
const MISSING = `0x${"7a3f".repeat(16)}`;
const STRING = "0x1::string::String";

const registry = new AgentRegistry({ registry: REGISTRY });
const manager = new AppInstanceManager({ registry: REGISTRY });

afterEach(() => {
  setSuiClient(suiClient);
  mock.restoreAll();
});

function readOver<T>(client: ClientWithCoreApi, read: () => Promise<T>) {
  setSuiClient(client);
  return read();
}

/** Makes a test that reads over both transports and compares the results with the node, and with each other. */
function itReads<T>(
  name: string,
  read: () => Promise<T>,
  fromNode: () => Promise<T>
) {
  it(name, () =>
    eventually(async () => {
      const value = await fromNode();
      const overGrpc = await readOver(suiClient, read);
      const overGraphql = await readOver(graphql, read);
      assert.deepEqual(overGrpc, value);
      assert.deepEqual(overGraphql, overGrpc);
    }, 3)
  );
}

/** Calls a function for every item at the same time. */
const all = <T, R>(items: T[], call: (item: T) => Promise<R>) =>
  Promise.all(items.map(call));

describe("Getters, over gRPC and GraphQL", () => {
  let tables: Record<
    "developers" | "developers_index" | "apps",
    { id: string; size: string }
  >;
  let developers: string[];
  let agents: { developer: string; agent: string }[];
  let owners: string[];
  let apps: string[];
  /** One job that failed, and the first and the last one of a long list. */
  let jobs: { appInstance: string; jobId: number }[];

  const keys = async (table: any, type: KeyType) =>
    (await listTable(table, type)).map(({ key }) => key);
  const developerJson = (name: string) =>
    readTableJson(tables.developers, STRING, name);

  before(async () => {
    tables = await readJson(REGISTRY);
    developers = await keys(tables.developers, STRING);
    owners = await keys(tables.developers_index, "address");
    apps = await keys(tables.apps, STRING);
    const agentsOf = async (developer: string) =>
      (await keys((await developerJson(developer)).agents, STRING)).map(
        (agent) => ({ developer, agent })
      );
    agents = (await all(developers, agentsOf)).flat();

    const [failed] = (await readJson(INSTANCE)).jobs.failed_jobs_index.contents;
    const pending = (await readJson(BUSY_INSTANCE)).jobs.pending_jobs.contents;
    jobs = [
      { appInstance: INSTANCE, jobId: Number(failed) },
      { appInstance: BUSY_INSTANCE, jobId: Number(pending[0]) },
      { appInstance: BUSY_INSTANCE, jobId: Number(pending.at(-1)) },
    ];
    // Without these the tests could still pass, but would show less than they should
    assert(developers.length > 1 && agents.length > 1 && owners.length > 1);
    assert(apps.includes("add_app"));
    assert(failed, "one app instance has a failed job");
    assert(pending.length > 100, "the other one has a list of jobs with several pages");
  });

  itReads(
    "getDeveloper",
    () => all(developers, (name) => registry.getDeveloper({ name })),
    () =>
      all(developers, async (name) => {
        const json = await developerJson(name);
        return expected.developer(json, await keys(json.agents, STRING));
      })
  );

  itReads(
    "getDeveloperNames",
    () =>
      all(owners, (developerAddress) =>
        registry.getDeveloperNames({ developerAddress })
      ),
    () =>
      all(owners, async (owner) =>
        expected.developerNames(
          await readTableJson(tables.developers_index, "address", owner)
        )
      )
  );

  itReads(
    "getAgent",
    () => all(agents, (params) => registry.getAgent(params)),
    () =>
      all(agents, async ({ developer, agent }) => {
        const table = (await developerJson(developer)).agents;
        return expected.agent(await readTableJson(table, STRING, agent));
      })
  );

  itReads(
    "getApp",
    () => all(apps, (name) => registry.getApp({ name })),
    () =>
      all(apps, async (name) =>
        expected.app(await readTableJson(tables.apps, STRING, name))
      )
  );

  itReads(
    "getAppInstance",
    () => all([INSTANCE, BUSY_INSTANCE], (id) => manager.getAppInstance(id)),
    () =>
      all([INSTANCE, BUSY_INSTANCE], async (id) =>
        expected.appInstance(await readJson(id))
      )
  );

  itReads(
    "getAppJob",
    () => all(jobs, (params) => manager.getAppJob(params)),
    () =>
      all(jobs, async ({ appInstance, jobId }) => {
        const table = (await readJson(appInstance)).jobs.jobs;
        return expected.job(await readTableJson(table, "u64", String(jobId)));
      })
  );

  itReads(
    "getAppPendingJobs",
    () => all([INSTANCE, BUSY_INSTANCE], (id) => manager.getAppPendingJobs(id)),
    () =>
      all([INSTANCE, BUSY_INSTANCE], async (id) =>
        (await readJson(id)).jobs.pending_jobs.contents.map(Number)
      )
  );

  itReads(
    "getState",
    () =>
      all([INSTANCE, BUSY_INSTANCE], (appInstanceID) =>
        getState({ appInstanceID })
      ),
    () =>
      all([INSTANCE, BUSY_INSTANCE], async (id) => {
        const table = (await readJson(id)).state.state;
        const indexes = (await keys(table, "u32")).map(Number);
        const elements = await all(
          indexes.sort((a, b) => a - b),
          (index) => readTableJson(table, "u32", String(index))
        );
        return elements.map(({ state }) => BigInt(state[0]));
      })
  );

  itReads(
    "getSuiBalance",
    () => getSuiBalance(RICH),
    async () => {
      const { balance } = await node.core.getBalance({ owner: RICH });
      assert.notEqual(balance.balance, "0");
      return Number(balance.balance) / 1e9;
    }
  );

  itReads(
    "fetchSuiObject",
    () => all([REGISTRY, INSTANCE], fetchSuiObject),
    () =>
      all([REGISTRY, INSTANCE], async (objectId) => {
        const include = { json: true, content: true } as const;
        return (await node.core.getObject({ objectId, include })).object;
      })
  );

  itReads(
    "fetchSuiDynamicFieldsList",
    async () => {
      const { jobs, state } = await readJson(BUSY_INSTANCE);
      return all(
        [tables.apps, jobs.jobs, state.state],
        ({ id }) => fetchSuiDynamicFieldsList(id)
      );
    },
    async () => {
      const { jobs, state } = await readJson(BUSY_INSTANCE);
      const list = async (table: any, type: KeyType) => ({
        data: (await listTable(table, type)).map(({ key, field }) => ({
          name: { type, value: key, bcs: field.name.bcs },
          type: "DynamicObject" as const,
          objectId: field.childId!,
          objectType: field.valueType,
        })),
        hasNextPage: false,
        nextCursor: null,
      });
      return Promise.all([
        list(tables.apps, STRING),
        list(jobs.jobs, "u64"),
        list(state.state, "u32"), // empty
      ]);
    }
  );

  itReads(
    "fetchSuiDynamicField",
    async () => {
      const { jobs } = await readJson(INSTANCE);
      const [failed] = jobs.failed_jobs_index.contents;
      return all(
        [
          { objectID: REGISTRY, fieldName: "apps", type: STRING, key: "add_app" },
          {
            objectID: REGISTRY,
            fieldName: "developers_index",
            type: "address",
            key: owners[0],
          },
          { parentID: jobs.jobs.id, fieldName: "", type: "u64", key: failed },
        ],
        fetchSuiDynamicField
      );
    },
    async () => {
      const { jobs } = await readJson(INSTANCE);
      const [failed] = jobs.failed_jobs_index.contents;
      return Promise.all([
        readTableJson(tables.apps, STRING, "add_app"),
        readTableJson(tables.developers_index, "address", owners[0]),
        readTableJson(jobs.jobs, "u64", failed),
      ]);
    }
  );

  for (const [transport, client] of [
    ["gRPC", suiClient],
    ["GraphQL", graphql],
  ] as const) {
    it(`find nothing where there is nothing, over ${transport}`, async () => {
      setSuiClient(client);
      const errors = mock.method(console, "error", () => {});
      const nowhere = new AgentRegistry({ registry: MISSING });
      const [developer] = developers;
      const field = { fieldName: "apps", type: STRING, key: "add_app" };
      const missing = await Promise.all([
        nowhere.getDeveloper({ name: developer }),
        nowhere.getApp({ name: "add_app" }),
        registry.getDeveloper({ name: "nobody" }),
        registry.getDeveloperNames({ developerAddress: MISSING }),
        registry.getAgent({ developer: "nobody", agent: "nobody" }),
        registry.getAgent({ developer, agent: "nobody" }),
        registry.getApp({ name: "nothing" }),
        manager.getAppInstance(MISSING),
        manager.getAppJob({ appInstance: MISSING, jobId: 1 }),
        manager.getAppJob({ appInstance: INSTANCE, jobId: 999_999_999 }),
        fetchSuiObject(MISSING),
        fetchSuiDynamicField({ ...field, objectID: MISSING }),
        fetchSuiDynamicField({ ...field, objectID: REGISTRY, key: "nothing" }),
      ]);
      assert.deepEqual(new Set(missing), new Set([undefined]));
      assert.deepEqual(await manager.getAppPendingJobs(MISSING), []);
      assert.deepEqual((await fetchSuiDynamicFieldsList(MISSING)).data, []);
      assert.equal(await getSuiBalance(MISSING), 0);
      await assert.rejects(getState({ appInstanceID: MISSING }), {
        message: "AppInstance not found",
      });
      // a request that failed would give the same results
      assert.deepEqual(errors.mock.calls, []);
    });
  }
});

describe("waitTx over GraphQL", () => {
  // All but the one that publishes a package were recorded over gRPC. They can't be read there for long, the
  // public node keeps transactions for two weeks.
  for (const transaction of transactions) {
    it(`returns what was recorded for one that ${transaction.name}`, async () => {
      mock.method(console, "timeEnd", () => {});
      setSuiClient(graphql);
      const { raw: _, ...result } = await waitTx(transaction.raw.digest);
      const { raw, ...recorded } = toCoordinationTx(clientResult(transaction));
      assert.deepEqual(result, recorded);
    });
  }

  it("returns all events of a transaction that has more than one page of them", async () => {
    // executeTx() over GraphQL returns only the first 50 events, so the README takes them from waitTx()
    mock.method(console, "timeEnd", () => {});
    setSuiClient(graphql);
    const { events } = await waitTx(
      "4Z9dLU5FhEh2wye71Pxsk9E1mUfuKPRyrzjors33bTL3"
    );
    assert.equal(events.length, 104);
  });
});

describe("getDockerImageDetails", () => {
  const read = (dockerImage: string) =>
    AgentRegistry.getDockerImageDetails({ dockerImage });

  it("reads an image from Docker Hub", async () => {
    const [latest, full, flat, missing] = await Promise.all([
      read("dfstio/testagent4:latest"),
      read("docker.io/dfstio/testagent4:latest"),
      read("dfstio/testagent4:flat-amd64"),
      read("dfstio/testagent4:no-such-tag"),
    ]);
    assert.match(latest?.sha256 ?? "", /^[0-9a-f]{64}$/);
    assert(latest!.numberOfLayers > 1);
    assert.match(flat?.sha256 ?? "", /^[0-9a-f]{64}$/);
    // an agent that runs in a TEE needs an image with a single layer
    assert.equal(flat?.numberOfLayers, 1);
    assert.equal(missing, undefined);
    assert.deepEqual(full, latest);
  });

  it("reads an official image, which has no namespace", async () => {
    const alpine = await read("alpine:latest");
    assert.match(alpine?.sha256 ?? "", /^[0-9a-f]{64}$/);
    assert.deepEqual(await read("docker.io/library/alpine:latest"), alpine);
  });
});
