import "./testnet.js"; // has to come first
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SuiClientTypes } from "@mysten/sui/client";
import { Secp256k1Keypair } from "@mysten/sui/keypairs/secp256k1";
import { getPureBcsSchema, type Transaction } from "@mysten/sui/transactions";
import { fromBase64 } from "@mysten/sui/utils";
import { AgentRegistry } from "../src/agent.js";
import { AppInstanceManager } from "../src/app_instance.js";
import { publishCodeToMVR, publishToMVR } from "../src/mvr.js";
import { getSuiClient } from "../src/sui-client.js";
import { buildUpgradeTx } from "../src/upgrade.js";

// Compares every Move call that this package builds with the contracts on chain. Nothing is sent.

const ID = `0x${"ab".repeat(32)}`;
const registry = new AgentRegistry({ registry: ID });
const manager = new AppInstanceManager({ registry: ID });

const developer = {
  name: "developer",
  github: "github",
  image: "image",
  description: "description",
  site: "site",
};
const agent = {
  developer: "developer",
  name: "agent",
  image: "image",
  description: "description",
  site: "site",
  chains: ["sui:testnet", "mina:devnet"],
};
const agentMethod = {
  developer: "developer",
  agent: "agent",
  method: "method",
  dockerImage: "image",
  dockerSha256: "sha256",
  minMemoryGb: 1,
  minCpuCores: 2,
  requiresTee: true,
};

/** All builders except those of the deprecated `JobManager`, with every optional parameter set. */
const transactions: Record<string, Transaction> = {
  createAgentRegistry: AgentRegistry.createAgentRegistry({ name: "registry" }),
  createDeveloper: registry.createDeveloper({
    ...developer,
    developerOwner: ID,
  }),
  updateDeveloper: registry.updateDeveloper(developer),
  removeDeveloper: registry.removeDeveloper({
    name: "developer",
    agentNames: ["agent"],
  }),
  createAgent: registry.createAgent(agent),
  updateAgent: registry.updateAgent(agent),
  removeAgent: registry.removeAgent({ developer: "developer", agent: "agent" }),
  addAgentMethod: registry.addAgentMethod(agentMethod),
  updateAgentMethod: registry.updateAgentMethod(agentMethod),
  removeAgentMethod: registry.removeAgentMethod(agentMethod),
  setDefaultMethod: registry.setDefaultMethod(agentMethod),
  removeDefaultMethod: registry.removeDefaultMethod(agentMethod),
  createApp: registry.createApp({
    name: "app",
    owner: ID,
    description: "description",
  }),
  removeApp: registry.removeApp({ name: "app" }),
  addMethodToApp: registry.addMethodToApp({
    appName: "app",
    methodName: "method",
    description: "description",
    developerName: "developer",
    agentName: "agent",
    agentMethod: "method",
  }),
  addMetadata: registry.addMetadata({
    appInstanceId: ID,
    key: "key",
    value: "value",
  }),
  createAppJob: manager.createAppJob({
    appInstance: ID,
    description: "description",
    method: "method",
    blockNumber: 1,
    sequences: [2, 3],
    sequences1: [2],
    sequences2: [3],
    data: new Uint8Array([1, 2, 3]),
    intervalMs: 60_000,
    nextScheduledAt: 1_800_000_000_000,
    settlementChain: "chain",
  }),
  startAppJob: manager.startAppJob({ appInstance: ID, jobId: 1 }),
  completeAppJob: manager.completeAppJob({ appInstance: ID, jobId: 1 }),
  failAppJob: manager.failAppJob({ appInstance: ID, jobId: 1, error: "error" }),
  publishToMVR: publishToMVR({
    mvrName: "@silvana/agent",
    upgradeCap: ID,
    packageName: "package",
    safeAddress: ID,
  }),
  publishCodeToMVR: publishCodeToMVR({
    packageInfo: ID,
    gitRepository: "repository",
    gitSubdirectory: "directory",
    gitCommitHash: "hash",
    version: 1,
  }),
  buildUpgradeTx: (
    await buildUpgradeTx({
      modules: ["AQ=="],
      dependencies: [ID],
      digest: Array(32).fill(1),
      address: ID,
      keypair: new Secp256k1Keypair(),
      packageID: ID,
      upgradeCap: ID,
    })
  ).tx,
};

function isTxContext({ body }: SuiClientTypes.OpenSignature): boolean {
  return (
    body.$kind === "datatype" &&
    body.datatype.typeName.endsWith("::tx_context::TxContext")
  );
}

describe("Move calls", () => {
  it("has a transaction of every builder", () => {
    const names = [AgentRegistry, AppInstanceManager].flatMap((type) => [
      ...Object.getOwnPropertyNames(type),
      ...Object.getOwnPropertyNames(type.prototype),
    ]);
    const others = /^(length|name|prototype|constructor|get.*|read.*)$/;
    for (const name of names) {
      if (others.test(name)) continue;
      assert(transactions[name], `${name} is missing in this test`);
    }
  });

  for (const [name, tx] of Object.entries(transactions)) {
    it(`${name} matches the contract`, async () => {
      // replaces package names such as @mvr/metadata with their ids
      await tx.prepareForSerialization({ client: getSuiClient() });
      const { commands, inputs } = tx.getData();
      const calls = commands.flatMap((command) => command.MoveCall ?? []);
      assert.notEqual(calls.length, 0);

      for (const call of calls) {
        const target = `${call.module}::${call.function}`;
        const { function: move } = await getSuiClient().core.getMoveFunction({
          packageId: call.package,
          moduleName: call.module,
          name: call.function,
        });
        assert(
          move.visibility === "public" || move.isEntry,
          `a transaction can't call ${target}`
        );
        // the TxContext is not an argument, the network adds it
        const parameters = move.parameters.filter((p) => !isTxContext(p));
        assert.equal(call.arguments.length, parameters.length, target);

        call.arguments.forEach((argument, i) => {
          const text = `${target}, argument ${i}`;
          const bytes =
            argument.$kind === "Input"
              ? inputs[argument.Input].Pure?.bytes
              : undefined;
          const schema = getPureBcsSchema(parameters[i].body);
          if (!schema) {
            assert.equal(bytes, undefined, `${text} has to be an object`);
            return;
          }
          assert(bytes, `${text} has to be a value`);
          assert.equal(
            schema.serialize(schema.parse(fromBase64(bytes))).toBase64(),
            bytes,
            `${text} has another type`
          );
          if (parameters[i].body.$kind === "datatype") {
            // an empty option would fit every type
            assert.notEqual(bytes, "AA==", `${text} is not set in this test`);
          }
        });
      }
    });
  }
});
