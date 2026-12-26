// Import this file first in every live test. The tests then run on testnet, with the default node and the default
// registry package, whatever .env says. From .env they take only SUI_KEY.
import assert from "node:assert/strict";
import { bcs, type BcsType } from "@mysten/sui/bcs";
import type { SuiClientTypes } from "@mysten/sui/client";
import { SuiGraphQLClient } from "@mysten/sui/graphql";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { sleep } from "../src/sleep.js";

for (const name of [
  "NEXT_PUBLIC_SUI_CHAIN",
  "SUI_TESTNET_URL",
  "NEXT_PUBLIC_SUI_TESTNET_URL",
  "SILVANA_REGISTRY_PACKAGE",
  "NEXT_PUBLIC_SILVANA_REGISTRY_PACKAGE",
]) {
  delete process.env[name];
}
process.env.SUI_CHAIN = "testnet";

/** The tests take the values they expect from this client, without the package in between. */
export const node = new SuiGrpcClient({
  network: "testnet",
  baseUrl: "https://fullnode.testnet.sui.io:443",
});

export const graphql = new SuiGraphQLClient({
  network: "testnet",
  url: "https://graphql.testnet.sui.io/graphql",
});

/** The fields of an object as the node returns them. Rejects when there is no such object. */
export async function readJson(objectId: string): Promise<any> {
  const { object } = await node.core.getObject({
    objectId,
    include: { json: true },
  });
  return object.json;
}

export type KeyType = "0x1::string::String" | "address" | "u32" | "u64";
const KEYS: Record<KeyType, BcsType<any>> = {
  "0x1::string::String": bcs.string(),
  address: bcs.Address,
  u32: bcs.u32(),
  u64: bcs.u64(),
};

/** All entries of an `ObjectTable` with their keys, in the order of the node. */
export async function listTable(
  table: { id: string; size: string },
  type: KeyType
): Promise<{ key: string; field: SuiClientTypes.DynamicFieldEntry }[]> {
  const fields: SuiClientTypes.DynamicFieldEntry[] = [];
  let cursor: string | null = null;
  do {
    const page: SuiClientTypes.ListDynamicFieldsResponse =
      await node.core.listDynamicFields({ parentId: table.id, cursor });
    fields.push(...page.dynamicFields);
    cursor = page.hasNextPage ? page.cursor : null;
  } while (cursor);
  assert.equal(String(fields.length), table.size);
  return fields.map((field) => ({
    key: String(KEYS[type].parse(field.name.bcs)),
    field,
  }));
}

/** The fields of the object that an `ObjectTable` holds under a key. Rejects when there is none. */
export async function readTableJson(
  table: { id: string },
  type: KeyType,
  key: string
): Promise<any> {
  const { object } = await node.core.getDynamicObjectField({
    parentId: table.id,
    name: { type, bcs: KEYS[type].serialize(key).toBytes() },
    include: { json: true },
  });
  return object.json;
}

/**
 * Repeats a check once a second until it passes. A node can be behind the one that executed the last
 * transaction.
 */
export async function eventually(
  check: () => Promise<void>,
  attempts = 20
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await check();
    } catch (error) {
      if (attempt === attempts) throw error;
      await sleep(1000);
    }
  }
}
