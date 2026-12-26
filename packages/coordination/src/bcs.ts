import { bcs, type BcsType } from "@mysten/sui/bcs";
import type { SuiClientTypes } from "@mysten/sui/client";
import { toTypeName } from "./type-name.js";

// The structs of the Move package `coordination`, and `StateElement` of the package `commitment`. The order
// and the types of the fields are the layout on chain, so they have to match the Move sources.
//
// A decoded struct looks like the `json` of the SDK, except that `vector<u8>` is a Uint8Array and that an
// enum is `{ $kind: "Failed", Failed: "message" }`.

/** `ObjectTable<K, V>`. Its entries are dynamic object fields of `id`. */
const ObjectTable = bcs.struct("ObjectTable", {
  id: bcs.Address,
  size: bcs.u64(),
});

function vecMap<K extends BcsType<any>, V extends BcsType<any>>(
  key: K,
  value: V
) {
  return bcs.struct("VecMap", {
    contents: bcs.vector(bcs.struct("Entry", { key, value })),
  });
}

function vecSet<K extends BcsType<any>>(key: K) {
  return bcs.struct("VecSet", { contents: bcs.vector(key) });
}

export const SilvanaRegistryBcs = bcs.struct("SilvanaRegistry", {
  id: bcs.Address,
  name: bcs.string(),
  version: bcs.u32(),
  admin: bcs.Address,
  developers: ObjectTable,
  developers_index: ObjectTable,
  apps: ObjectTable,
  apps_index: ObjectTable,
});

export const DeveloperBcs = bcs.struct("Developer", {
  id: bcs.Address,
  name: bcs.string(),
  github: bcs.string(),
  image: bcs.option(bcs.string()),
  description: bcs.option(bcs.string()),
  site: bcs.option(bcs.string()),
  agents: ObjectTable,
  owner: bcs.Address,
  created_at: bcs.u64(),
  updated_at: bcs.u64(),
  version: bcs.u64(),
});

export const DeveloperNamesBcs = bcs.struct("DeveloperNames", {
  id: bcs.Address,
  developer: bcs.Address,
  names: bcs.vector(bcs.string()),
  version: bcs.u64(),
});

export const AgentMethodBcs = bcs.struct("AgentMethod", {
  docker_image: bcs.string(),
  docker_sha256: bcs.option(bcs.string()),
  min_memory_gb: bcs.u16(),
  min_cpu_cores: bcs.u16(),
  requires_tee: bcs.bool(),
});

export const AgentBcs = bcs.struct("Agent", {
  id: bcs.Address,
  name: bcs.string(),
  image: bcs.option(bcs.string()),
  description: bcs.option(bcs.string()),
  site: bcs.option(bcs.string()),
  chains: bcs.vector(bcs.string()),
  methods: vecMap(bcs.string(), AgentMethodBcs),
  default_method: bcs.option(AgentMethodBcs),
  created_at: bcs.u64(),
  updated_at: bcs.u64(),
  version: bcs.u64(),
});

export const AppMethodBcs = bcs.struct("AppMethod", {
  description: bcs.option(bcs.string()),
  developer: bcs.string(),
  agent: bcs.string(),
  agent_method: bcs.string(),
});

export const SilvanaAppBcs = bcs.struct("SilvanaApp", {
  id: bcs.Address,
  name: bcs.string(),
  description: bcs.option(bcs.string()),
  methods: vecMap(bcs.string(), AppMethodBcs),
  owner: bcs.Address,
  created_at: bcs.u64(),
  updated_at: bcs.u64(),
  version: bcs.u64(),
  instances: vecSet(bcs.Address),
});

export const JobStatusBcs = bcs.enum("JobStatus", {
  Pending: null,
  Running: null,
  Failed: bcs.string(),
});

export const JobBcs = bcs.struct("Job", {
  id: bcs.Address,
  job_sequence: bcs.u64(),
  description: bcs.option(bcs.string()),
  developer: bcs.string(),
  agent: bcs.string(),
  agent_method: bcs.string(),
  app: bcs.string(),
  app_instance: bcs.string(),
  app_instance_method: bcs.string(),
  block_number: bcs.option(bcs.u64()),
  sequences: bcs.option(bcs.vector(bcs.u64())),
  sequences1: bcs.option(bcs.vector(bcs.u64())),
  sequences2: bcs.option(bcs.vector(bcs.u64())),
  data: bcs.byteVector(),
  status: JobStatusBcs,
  attempts: bcs.u8(),
  interval_ms: bcs.option(bcs.u64()),
  next_scheduled_at: bcs.option(bcs.u64()),
  created_at: bcs.u64(),
  updated_at: bcs.u64(),
});

export const StateElementBcs = bcs.struct("StateElement", {
  id: bcs.Address,
  state: bcs.vector(bcs.u256()),
});

/** Decodes an object. Throws when it has another type, or when the struct has other fields by now. */
export function decodeObject<T>(
  struct: BcsType<T, any>,
  object: { type: string; content: Uint8Array }
): T {
  assertType(object, struct.name);
  const fields = struct.parse(object.content);
  // A changed layout can decode without an error to wrong values, but hardly to the same size
  if (struct.serialize(fields).toBytes().length !== object.content.length) {
    throw new Error(`${object.type} doesn't have the expected fields`);
  }
  return fields;
}

export function assertType(object: { type: string }, name: string): void {
  if (!object.type.endsWith(`::${name}`)) {
    throw new Error(`Expected an object of type ${name}, found ${object.type}`);
  }
}

const KEY_TYPES: Record<string, BcsType<string | number, any>> = {
  "0x1::string::String": bcs.string(),
  address: bcs.Address,
  u8: bcs.u8(),
  u16: bcs.u16(),
  u32: bcs.u32(),
  u64: bcs.u64(),
  u128: bcs.u128(),
  u256: bcs.u256(),
};

function getKeyType(type: string): BcsType<string | number, any> | undefined {
  return KEY_TYPES[toTypeName(type)];
}

/**
 * The name of a dynamic field as the SDK expects it.
 * @param type `0x1::string::String`, `address` or an integer type
 * @param key an integer as a string of decimal digits
 */
export function encodeName(
  type: string,
  key: string
): SuiClientTypes.DynamicFieldName {
  const keyType = getKeyType(type);
  if (!keyType) {
    throw new Error(`Keys of type ${type} are not supported`);
  }
  // the integer types of the SDK would take "" and, up to u32, any text as 0
  if (/^u\d+$/.test(type) && !/^\d+$/.test(key)) {
    throw new Error(`Invalid ${type} key "${key}"`);
  }
  return { type, bcs: keyType.serialize(key).toBytes() };
}

/**
 * The key of a dynamic field: a number up to `u32`, a string for larger integers, `String` and `address`,
 * and `undefined` for every other type.
 */
export function decodeName(
  name: SuiClientTypes.DynamicFieldName
): string | number | undefined {
  return getKeyType(name.type)?.parse(name.bcs);
}
