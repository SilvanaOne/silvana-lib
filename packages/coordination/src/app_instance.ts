import { Transaction } from "@mysten/sui/transactions";
import { SUI_CLOCK_OBJECT_ID } from "@mysten/sui/utils";
import type { Job } from "./job.js";
import { readAppInstance, readJob, toAppMethod, toRecord } from "./objects.js";
import { silvanaRegistryPackage } from "./package.js";

export interface AppMethod {
  description?: string;
  developer: string;
  agent: string;
  agentMethod: string;
}

export interface AppInstance {
  id: string;
  silvanaAppName: string;
  description?: string;
  metadata: Record<string, string>;
  kv: Record<string, string>;
  methods: Record<string, AppMethod>;
  admin: string;
  sequence: number;
  blockNumber: number;
  previousBlockTimestamp: number;
  previousBlockLastSequence: number;
  lastProvedBlockNumber: number;
  lastSettledBlockNumber: number;
  lastSettledSequence: number;
  lastPurgedSequence: number;
  isPaused: boolean;
  minTimeBetweenBlocks: number;
  jobsId: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateAppJobParams {
  appInstance: string;
  description?: string;
  /** The name of a method of the app instance. */
  method: string;
  blockNumber?: number;
  sequences?: number[];
  sequences1?: number[];
  sequences2?: number[];
  data: Uint8Array;
  /**
   * Makes the job periodic: the time between two runs in ms, at least 60000. Set `nextScheduledAt` too,
   * the contract can't start a periodic job without it.
   */
  intervalMs?: number;
  /** When a periodic job can be started for the first time, in ms since 1970. */
  nextScheduledAt?: number;
  /**
   * Makes this the settlement job of a chain of the app instance. A chain has one at most. This is meant for a
   * periodic job: a one-time job keeps its place after it is completed, until somebody calls the Move function
   * `app_instance::validate_settlement_jobs`.
   */
  settlementChain?: string;
}

export class AppInstanceManager {
  private readonly registry: string;

  constructor(params: { registry: string }) {
    this.registry = params.registry;
  }

  // Note: update_method and remove_method functions are not available in the Move module
  // These would need to be implemented in app_instance.move if needed

  /**
   * Builds a transaction that creates a job.
   *
   * The transaction succeeds even when the contract creates no job, for example because the app instance
   * doesn't have the method. It then emits a `multicall::OperationFailedEvent` instead of a
   * `jobs::JobCreatedEvent`. Starting, completing and failing a job work the same way.
   */
  createAppJob(params: CreateAppJobParams): Transaction {
    const {
      appInstance,
      description,
      method,
      blockNumber,
      sequences,
      sequences1,
      sequences2,
      data,
      intervalMs,
      nextScheduledAt,
      settlementChain,
    } = params;
    const tx = new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::app_instance::create_app_job`,
      arguments: [
        tx.object(appInstance),
        tx.pure.string(method),
        tx.pure.option("string", description ?? null),
        tx.pure.option("u64", blockNumber ?? null),
        tx.pure.option("vector<u64>", sequences ?? null),
        tx.pure.option("vector<u64>", sequences1 ?? null),
        tx.pure.option("vector<u64>", sequences2 ?? null),
        tx.pure.vector("u8", data),
        tx.pure.option("u64", intervalMs ?? null),
        tx.pure.option("u64", nextScheduledAt ?? null),
        tx.pure.option("string", settlementChain ?? null),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  startAppJob(params: { appInstance: string; jobId: number }): Transaction {
    const { appInstance, jobId } = params;
    const tx = new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::app_instance::start_app_job`,
      arguments: [
        tx.object(appInstance),
        tx.pure.u64(jobId),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  completeAppJob(params: { appInstance: string; jobId: number }): Transaction {
    const { appInstance, jobId } = params;
    const tx = new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::app_instance::complete_app_job`,
      arguments: [
        tx.object(appInstance), 
        tx.pure.u64(jobId),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  failAppJob(params: {
    appInstance: string;
    jobId: number;
    error: string;
  }): Transaction {
    const { appInstance, jobId, error } = params;
    const tx = new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::app_instance::fail_app_job`,
      arguments: [
        tx.object(appInstance),
        tx.pure.u64(jobId),
        tx.pure.string(error),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  async getAppInstance(
    appInstanceId: string
  ): Promise<AppInstance | undefined> {
    try {
      const fields = await readAppInstance(appInstanceId);
      if (!fields) return undefined;

      return {
        id: fields.id,
        silvanaAppName: fields.silvana_app_name,
        description: fields.description ?? undefined,
        metadata: toRecord(fields.metadata, String),
        kv: toRecord(fields.kv, String),
        methods: toRecord(fields.methods, toAppMethod),
        admin: fields.admin,
        sequence: Number(fields.sequence),
        blockNumber: Number(fields.block_number),
        previousBlockTimestamp: Number(fields.previous_block_timestamp),
        previousBlockLastSequence: Number(fields.previous_block_last_sequence),
        lastProvedBlockNumber: Number(fields.last_proved_block_number),
        lastSettledBlockNumber: Number(fields.last_settled_block_number),
        lastSettledSequence: Number(fields.last_settled_sequence),
        lastPurgedSequence: Number(fields.last_purged_sequence),
        isPaused: Boolean(fields.isPaused),
        minTimeBetweenBlocks: Number(fields.min_time_between_blocks),
        jobsId: fields.jobs.id,
        createdAt: Number(fields.created_at),
        updatedAt: Number(fields.updated_at),
      };
    } catch (error) {
      console.error("Error fetching app instance:", error);
      return undefined;
    }
  }

  async getAppJob(params: {
    appInstance: string;
    jobId: number;
  }): Promise<Job | undefined> {
    try {
      const fields = await readAppInstance(params.appInstance);
      if (!fields) return undefined;

      // Jobs are embedded in the AppInstance
      return await readJob(fields.jobs.jobs.id, params.jobId);
    } catch (error) {
      console.error("Error fetching app job:", error);
      return undefined;
    }
  }

  async getAppPendingJobs(appInstance: string): Promise<number[]> {
    try {
      const fields = await readAppInstance(appInstance);
      if (!fields) return [];

      return fields.jobs.pending_jobs.contents.map(Number);
    } catch (error) {
      console.error("Error fetching app pending jobs:", error);
      return [];
    }
  }
}
