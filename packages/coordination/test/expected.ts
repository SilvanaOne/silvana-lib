// What the getters have to return for an object on chain, where `json` has its fields as the node writes them.
// Written down from the interfaces that the package exports and from the Move structs, without its code.
import { fromBase64 } from "@mysten/sui/utils";
import type {
  Agent,
  AgentMethod,
  Developer,
  DeveloperNames,
  SilvanaApp,
} from "../src/agent.js";
import type { AppInstance, AppMethod } from "../src/app_instance.js";
import type { Job, JobStatus } from "../src/job.js";

const optional = <T>(value: T | null) => (value === null ? undefined : value);
const optionalNumber = (value: string | null) =>
  value === null ? undefined : Number(value);
const optionalNumbers = (value: string[] | null) =>
  value === null ? undefined : value.map(Number);

function record<T>(map: any, convert: (value: any) => T): Record<string, T> {
  const result: Record<string, T> = {};
  for (const { key, value } of map.contents) result[key] = convert(value);
  return result;
}

const agentMethod = (json: any): AgentMethod => ({
  dockerImage: json.docker_image,
  dockerSha256: optional(json.docker_sha256),
  minMemoryGb: json.min_memory_gb,
  minCpuCores: json.min_cpu_cores,
  requiresTee: json.requires_tee,
});

const appMethod = (json: any): AppMethod => ({
  description: optional(json.description),
  developer: json.developer,
  agent: json.agent,
  agentMethod: json.agent_method,
});

const idAndTimes = (json: any) => ({
  id: json.id,
  createdAt: Number(json.created_at),
  updatedAt: Number(json.updated_at),
});

/** @param agents the names under which the table `agents` holds its entries */
export const developer = (json: any, agents: string[]): Developer => ({
  ...idAndTimes(json),
  name: json.name,
  github: json.github,
  image: optional(json.image),
  description: optional(json.description),
  site: optional(json.site),
  owner: json.owner,
  agents,
  version: Number(json.version),
});

export const developerNames = (json: any): DeveloperNames => ({
  id: json.id,
  developer_address: json.developer,
  names: json.names,
  version: Number(json.version),
});

export const agent = (json: any): Agent => ({
  ...idAndTimes(json),
  name: json.name,
  image: optional(json.image),
  description: optional(json.description),
  site: optional(json.site),
  chains: json.chains,
  methods: record(json.methods, agentMethod),
  defaultMethod:
    json.default_method === null ? undefined : agentMethod(json.default_method),
  version: Number(json.version),
});

export const app = (json: any): SilvanaApp => ({
  ...idAndTimes(json),
  name: json.name,
  description: optional(json.description),
  methods: record(json.methods, appMethod),
  owner: json.owner,
  version: Number(json.version),
  instances: json.instances.contents,
});

export const appInstance = (json: any): AppInstance => ({
  ...idAndTimes(json),
  silvanaAppName: json.silvana_app_name,
  description: optional(json.description),
  metadata: record(json.metadata, (value) => value),
  kv: record(json.kv, (value) => value),
  methods: record(json.methods, appMethod),
  admin: json.admin,
  sequence: Number(json.sequence),
  blockNumber: Number(json.block_number),
  previousBlockTimestamp: Number(json.previous_block_timestamp),
  previousBlockLastSequence: Number(json.previous_block_last_sequence),
  lastProvedBlockNumber: Number(json.last_proved_block_number),
  lastSettledBlockNumber: Number(json.last_settled_block_number),
  lastSettledSequence: Number(json.last_settled_sequence),
  lastPurgedSequence: Number(json.last_purged_sequence),
  isPaused: json.isPaused,
  minTimeBetweenBlocks: Number(json.min_time_between_blocks),
  jobsId: json.jobs.id,
});

function jobStatus(json: any): JobStatus {
  const type = json["@variant"];
  return type === "Failed" ? { type, error: json.pos0 } : { type };
}

export const job = (json: any): Job => ({
  ...idAndTimes(json),
  jobId: Number(json.job_sequence),
  description: optional(json.description),
  developer: json.developer,
  agent: json.agent,
  agentMethod: json.agent_method,
  app: json.app,
  appInstance: json.app_instance,
  appInstanceMethod: json.app_instance_method,
  blockNumber: optionalNumber(json.block_number),
  sequences: optionalNumbers(json.sequences),
  sequences1: optionalNumbers(json.sequences1),
  sequences2: optionalNumbers(json.sequences2),
  data: fromBase64(json.data),
  status: jobStatus(json.status),
  attempts: json.attempts,
  intervalMs: optionalNumber(json.interval_ms),
  nextScheduledAt: optionalNumber(json.next_scheduled_at),
});
