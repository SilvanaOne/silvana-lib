import type { BcsType } from "@mysten/sui/bcs";
import type { SuiClientTypes } from "@mysten/sui/client";
import type { AppMethod } from "./app_instance.js";
import {
  AppMethodBcs,
  assertType,
  decodeObject,
  encodeName,
  JobBcs,
  JobStatusBcs,
} from "./bcs.js";
import type { Job, JobStatus } from "./job.js";
import { getSuiClient } from "./sui-client.js";

// Reads that several modules share. All of them reject when the request fails.

export type SuiObject = SuiClientTypes.Object<{ json: true; content: true }>;

// The most that GraphQL allows. The public gRPC nodes return as many when no limit is given.
const PAGE_SIZE = 50;

/** Reads an object. Returns `undefined` when it doesn't exist. */
export async function readObject(
  objectId: string
): Promise<SuiObject | undefined> {
  return ifExists(
    getSuiClient().core.getObject({
      objectId,
      include: { json: true, content: true },
    })
  );
}

/** Reads the object that an `ObjectTable` holds under a key. Returns `undefined` when there is none. */
export async function readTableObject<
  Include extends SuiClientTypes.ObjectInclude
>(params: { tableId: string; type: string; key: string; include: Include }) {
  const { tableId, type, key, include } = params;
  return ifExists(
    getSuiClient().core.getDynamicObjectField({
      parentId: tableId,
      name: encodeName(type, key),
      include,
    })
  );
}

/** Like `readTableObject()`, but returns the decoded struct. */
export async function readTableEntry<T>(
  struct: BcsType<T, any>,
  params: { tableId: string; type: string; key: string }
): Promise<T | undefined> {
  const object = await readTableObject({
    ...params,
    include: { content: true },
  });
  return object && decodeObject(struct, object);
}

/** Reads all pages of the dynamic fields of an object, such as the entries of a table. */
export async function listDynamicFields<
  Include extends SuiClientTypes.DynamicFieldInclude = {}
>(
  parentId: string,
  include?: Include
): Promise<SuiClientTypes.DynamicFieldEntry<Include>[]> {
  const { core } = getSuiClient();
  const fields: SuiClientTypes.DynamicFieldEntry<Include>[] = [];
  let cursor: string | null = null;
  do {
    const page: SuiClientTypes.ListDynamicFieldsResponse<Include> =
      await core.listDynamicFields({
        parentId,
        cursor,
        limit: PAGE_SIZE,
        include,
      });
    fields.push(...page.dynamicFields);
    cursor = page.hasNextPage ? page.cursor : null;
  } while (cursor);
  return fields;
}

/**
 * Returns the `json` of an object. Throws when the node left it out. A public node spends at most 1 MiB on the JSON of
 * an object, and counts 32 bytes for every value in it, plus its text.
 */
export function getJson(object: {
  objectId: string;
  json: Record<string, unknown> | null;
}): Record<string, any> {
  if (!object.json) {
    throw new Error(
      `The node left out the JSON of ${object.objectId}, as it does when an object has very many values`
    );
  }
  return object.json;
}

/**
 * Reads the fields of an `AppInstance`, in the form of the SDK's `json`. Returns `undefined` when it
 * doesn't exist.
 */
export async function readAppInstance(
  objectId: string
): Promise<any | undefined> {
  const object = await readObject(objectId);
  if (!object) return undefined;
  assertType(object, "AppInstance");
  return getJson(object);
}

/** Reads a job from the table of a Move `Jobs` struct. Returns `undefined` when there is none. */
export async function readJob(
  tableId: string,
  jobId: number
): Promise<Job | undefined> {
  const job = await readTableEntry(JobBcs, {
    tableId,
    type: "u64",
    key: String(jobId),
  });
  if (!job) return undefined;
  return {
    id: job.id,
    jobId: Number(job.job_sequence),
    description: job.description ?? undefined,
    developer: job.developer,
    agent: job.agent,
    agentMethod: job.agent_method,
    app: job.app,
    appInstance: job.app_instance,
    appInstanceMethod: job.app_instance_method,
    blockNumber: toNumber(job.block_number),
    sequences: job.sequences?.map(Number),
    sequences1: job.sequences1?.map(Number),
    sequences2: job.sequences2?.map(Number),
    data: new Uint8Array(job.data), // a copy, the decoded bytes are a view of the whole object
    status: toJobStatus(job.status),
    attempts: job.attempts,
    intervalMs: toNumber(job.interval_ms),
    nextScheduledAt: toNumber(job.next_scheduled_at),
    createdAt: Number(job.created_at),
    updatedAt: Number(job.updated_at),
  };
}

function toJobStatus(status: typeof JobStatusBcs.$inferType): JobStatus {
  return status.$kind === "Failed"
    ? { type: "Failed", error: status.Failed }
    : { type: status.$kind };
}

function toNumber(value: string | null): number | undefined {
  return value === null ? undefined : Number(value);
}

export function toAppMethod(method: typeof AppMethodBcs.$inferType): AppMethod {
  return {
    description: method.description ?? undefined,
    developer: method.developer,
    agent: method.agent,
    agentMethod: method.agent_method,
  };
}

/** Converts a Move `VecMap` with string keys. */
export function toRecord<V, T>(
  map: { contents: { key: string; value: V }[] },
  convert: (value: V) => T
): Record<string, T> {
  return Object.fromEntries(
    map.contents.map(({ key, value }) => [key, convert(value)])
  );
}

async function ifExists<T>(
  request: Promise<{ object: T }>
): Promise<T | undefined> {
  try {
    return (await request).object;
  } catch (error: any) {
    // ObjectError of the SDK, tested by its `reason` because the client may come from another copy of it
    if (error?.reason === "notFound" || error?.reason === "deleted") {
      return undefined;
    }
    throw error;
  }
}
