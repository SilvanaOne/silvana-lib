// Objects and transactions recorded on Sui testnet, and a client that serves the objects without a network.
import { readFileSync } from "node:fs";
import {
  type ClientWithCoreApi,
  ObjectError,
  type SuiClientTypes,
} from "@mysten/sui/client";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { fromBase64, fromHex } from "@mysten/sui/utils";
import type { CoordinationTxResult, TX_INCLUDE } from "../src/tx-result.js";

export interface RecordedObject {
  objectId: string;
  type: string;
  version: string;
  /** The fields in BCS. */
  content: Uint8Array;
  /** The same fields as the node writes them. */
  json: any;
}

/** An entry of an `ObjectTable`, as `listDynamicFields()` of the SDK returns it. */
export type RecordedField = SuiClientTypes.DynamicFieldEntry & {
  childId: string;
};

export interface RecordedTransaction {
  name: string;
  kind: "Transaction" | "FailedTransaction";
  raw: SuiClientTypes.Transaction<typeof TX_INCLUDE>;
  /** What the mapper of the SDK's authors makes of it, see the comment in the file. */
  expected: Omit<CoordinationTxResult, "raw">;
}

function read(name: string): any {
  const file = new URL(`./fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Turns the base64 of BCS fields into bytes again. */
function withBytes(value: unknown): any {
  return JSON.parse(JSON.stringify(value), (key, value) =>
    (key === "content" || key === "bcs") && typeof value === "string"
      ? fromBase64(value)
      : value
  );
}

const recorded = withBytes(read("objects.json"));
/** An object that changed can be there more than once. */
export const objects: RecordedObject[] = recorded.objects;
/** The entries of every recorded table by the id of the table, in the order of the node. */
export const fields: Record<string, RecordedField[]> = recorded.dynamicFields;

export const transactions: RecordedTransaction[] = read(
  "transactions.json"
).transactions.map((transaction: any) => ({
  ...transaction,
  raw: withBytes(transaction.raw),
}));

/** A recorded transaction in the form in which the client returned it. */
export function clientResult({
  kind,
  raw,
}: RecordedTransaction): SuiClientTypes.TransactionResult<typeof TX_INCLUDE> {
  return kind === "Transaction"
    ? { $kind: kind, Transaction: raw }
    : { $kind: kind, FailedTransaction: raw };
}

/** The recorded objects of a Move struct, such as `Developer`. */
export function recordedObjects(struct: string): RecordedObject[] {
  return objects.filter(({ type }) => type.endsWith(`::${struct}`));
}

/** The client returns lists in pages of this size, whatever limit is asked for. */
const PAGE_SIZE = 3;

/**
 * A gRPC client that reads the recorded objects instead of asking a node. The code of the SDK that finds a
 * dynamic field by its name runs as it is.
 * @param changed objects to serve in addition, or instead of the recorded ones
 */
export function fixtureClient(
  changed: (Pick<RecordedObject, "objectId" | "type" | "json"> &
    Partial<RecordedObject>)[] = []
): ClientWithCoreApi {
  const served = new Map<string, any>();
  for (const { fieldId, childId, name, type } of Object.values(fields).flat()) {
    // the struct Field { id, name, value }, where the value is the id of the object that the entry holds
    const parts = [fromHex(fieldId), name.bcs, fromHex(childId)];
    const content = Uint8Array.from(parts.flatMap((bytes) => [...bytes]));
    served.set(fieldId, { objectId: fieldId, type, content });
  }
  for (const object of [...objects, ...changed]) {
    served.set(object.objectId, object);
  }

  const client = new SuiGrpcClient({
    network: "testnet",
    baseUrl: "http://no-network.invalid",
  });
  client.core.getObjects = async ({ objectIds }) => ({
    objects: objectIds.map(
      (objectId) =>
        served.get(objectId) ??
        new ObjectError("notExists", `Object ${objectId} not found`, {
          reason: "notFound",
          objectId,
        })
    ),
  });
  client.core.listDynamicFields = async ({ parentId, cursor, include }) => {
    const entries = fields[parentId] ?? [];
    const start = Number(cursor ?? 0);
    const end = start + PAGE_SIZE;
    return {
      dynamicFields: entries.slice(start, end).map((entry): any => {
        const { type, content } = served.get(entry.childId);
        return include?.value ? { ...entry, value: { type, bcs: content } } : entry;
      }),
      hasNextPage: end < entries.length,
      cursor: String(end), // GraphQL returns one with the last page too
    };
  };
  return client;
}
