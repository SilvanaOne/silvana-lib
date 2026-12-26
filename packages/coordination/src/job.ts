import { Transaction } from "@mysten/sui/transactions";
import { SUI_CLOCK_OBJECT_ID } from "@mysten/sui/utils";
import { getJson, readJob, readObject } from "./objects.js";
import { silvanaRegistryPackage } from "./package.js";

export type JobStatus = 
  | { type: "Pending" }
  | { type: "Running" }
  | { type: "Failed"; error: string };

export interface Job {
  id: string;
  jobId: number;
  description?: string;
  developer: string;
  agent: string;
  agentMethod: string;
  app: string;
  appInstance: string;
  appInstanceMethod: string;
  blockNumber?: number;
  sequences?: number[];
  sequences1?: number[];
  sequences2?: number[];
  data: Uint8Array;
  status: JobStatus;
  attempts: number;
  /** Set only for a periodic job: the time between two runs in ms. */
  intervalMs?: number;
  /**
   * When a periodic job can be started next, in ms since 1970. A failed attempt sets it for every job, but
   * a one-time job can be started again at once.
   */
  nextScheduledAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** @deprecated See `JobManager`. Use `CreateAppJobParams`. */
export interface CreateJobParams {
  jobs: string; // Jobs object ID
  description?: string;
  developer: string;
  agent: string;
  agentMethod: string;
  app: string;
  appInstance: string;
  appInstanceMethod: string;
  sequences?: number[];
  data: Uint8Array;
}

/**
 * @deprecated Use `AppInstanceManager`. The Move functions that this class calls are `public(package)`, so
 * every transaction it builds fails. Jobs live inside an app instance, not in an object of their own.
 */
export class JobManager {
  private readonly jobs: string;

  constructor(params: { jobs: string }) {
    this.jobs = params.jobs;
  }

  static createJobs(maxAttempts?: number): Transaction {
    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::jobs::create_jobs`,
      arguments: [
        tx.pure.option("u8", maxAttempts ?? null),
      ],
    });
    return tx;
  }

  createJob(params: CreateJobParams): Transaction {
    const {
      description,
      developer,
      agent,
      agentMethod,
      app,
      appInstance,
      appInstanceMethod,
      sequences,
      data,
    } = params;
    
    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::jobs::create_job`,
      arguments: [
        tx.object(this.jobs),
        tx.pure.option("string", description ?? null),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.pure.string(agentMethod),
        tx.pure.string(app),
        tx.pure.string(appInstance),
        tx.pure.string(appInstanceMethod),
        tx.pure.option("vector<u64>", sequences ?? null),
        tx.pure.vector("u8", Array.from(data)),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
    return tx;
  }

  startJob(jobId: number): Transaction {
    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::jobs::start_job`,
      arguments: [
        tx.object(this.jobs),
        tx.pure.u64(jobId),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
    return tx;
  }

  completeJob(jobId: number): Transaction {
    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::jobs::complete_job`,
      arguments: [
        tx.object(this.jobs),
        tx.pure.u64(jobId),
      ],
    });
    return tx;
  }

  failJob(params: { jobId: number; error: string }): Transaction {
    const { jobId, error } = params;
    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::jobs::fail_job`,
      arguments: [
        tx.object(this.jobs),
        tx.pure.u64(jobId),
        tx.pure.string(error),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });
    return tx;
  }

  updateMaxAttempts(maxAttempts: number): Transaction {
    const tx = new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::jobs::update_max_attempts`,
      arguments: [
        tx.object(this.jobs),
        tx.pure.u64(maxAttempts),
      ],
    });
    return tx;
  }

  async getJob(jobId: number): Promise<Job | undefined> {
    try {
      const jobs = await this.readJobs();
      if (!jobs) return undefined;

      return await readJob(jobs.jobs.id, jobId);
    } catch (error) {
      console.error("Error fetching job:", error);
      return undefined;
    }
  }

  async getPendingJobs(): Promise<number[]> {
    try {
      const jobs = await this.readJobs();
      if (!jobs) return [];

      return jobs.pending_jobs.contents.map(Number);
    } catch (error) {
      console.error("Error fetching pending jobs:", error);
      return [];
    }
  }

  async getNextPendingJob(): Promise<number | undefined> {
    const pendingJobs = await this.getPendingJobs();
    return pendingJobs.length > 0 ? pendingJobs[0] : undefined;
  }

  async getMaxAttempts(): Promise<number> {
    try {
      const jobs = await this.readJobs();
      if (!jobs) return 3; // default value

      return Number(jobs.max_attempts);
    } catch (error) {
      console.error("Error fetching max attempts:", error);
      return 3;
    }
  }

  private async readJobs(): Promise<any | undefined> {
    const object = await readObject(this.jobs);
    return object && getJson(object);
  }
}
