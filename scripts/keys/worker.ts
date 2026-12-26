// Counts the rows of one contract and compiles it. scripts/compile.ts starts a new process for each contract,
// so that the memory is free again afterwards.
import { createRequire } from "node:module";
import path from "node:path";
import { Cache, Field, Mina, initializeBindings } from "o1js";
import { atomicFileSystemCache } from "@silvana-one/mina-utils";
import type { Contract } from "./contracts.js";
import {
  formatRows,
  largestMethod,
  MAX_ROWS,
  percentOfMaxRows,
  Rows,
} from "./files.js";
import type { Key, Network } from "./rules.js";

export type Backend = "native" | "wasm";

export type Job = {
  contract: Contract;
  network: Network;
  backend: Backend;
  /** The folder for the keys of this network and backend. */
  cacheFolder: string;
  /** The NFT key that the Collection must use. It is missing while the NFT key itself is made. */
  nftKey?: Key;
};

export type Result = {
  rows: Rows;
  /** Missing if the contract has no key in the tables. */
  key?: Key;
  /** The keys that were computed in this process, and those that were read from the cache. */
  computedKeys: number;
  loadedKeys: number;
  /** The largest amount of memory of this process in bytes. */
  memory: number;
  /** The running time of this process. */
  seconds: number;
};

type Program = {
  analyzeMethods(): Promise<
    Record<string, { rows: number; gates: { coeffs: string[] }[] }>
  >;
  compile(options: { cache: Cache }): Promise<{
    verificationKey: { hash: { toJSON(): string }; data: string };
  }>;
};

const { contract, network, backend, cacheFolder, nftKey }: Job = JSON.parse(
  process.argv[2]
);

async function loadContract(): Promise<Program> {
  const { from, exportName = contract.name, isFactory } = contract;
  const module = await import(from);
  const exported = module[exportName];
  if (exported === undefined) throw new Error(`${from} has no ${exportName}`);
  return isFactory
    ? exported({ collectionContract: () => module.Collection })
    : exported;
}

/** The code that o1js really uses. It takes WASM without a message if O1JS_BACKEND has a wrong value. */
function loadedBackend(): Backend {
  // without this the report looks up the names of all open connections
  Object.assign(process.report, { excludeNetwork: true });
  const { sharedObjects } = process.report.getReport() as unknown as {
    sharedObjects: string[];
  };
  const isNative = sharedObjects.some((file) =>
    file.endsWith("kimchi_napi.node")
  );
  const isWasm = Object.keys(createRequire(import.meta.url).cache).some(
    (file) => file.endsWith("kimchi_wasm.cjs")
  );
  if (isNative === isWasm)
    throw new Error(
      `Cannot see which backend o1js uses: native ${isNative}, WASM ${isWasm}`
    );
  return isNative ? "native" : "wasm";
}

/**
 * Each contract has its own folder. Contracts with the same class name are then compiled independently,
 * for example our FungibleToken and the official one. Proving keys are large and not needed, so they are not saved.
 */
function createCache() {
  const common = atomicFileSystemCache(path.join(cacheFolder, "common"));
  const own = atomicFileSystemCache(path.join(cacheFolder, contract.name));
  const computed = new Set<string>();
  const loaded = new Set<string>();
  const isVerificationKey = (kind: string) => kind.endsWith("-vk");
  const isProvingKey = (kind: string) => kind.endsWith("-pk");
  const cache: Cache = {
    canWrite: true,
    read(header) {
      if (isProvingKey(header.kind)) return undefined;
      if (!isVerificationKey(header.kind)) return common.read(header);
      const data = own.read(header);
      // o1js reads some keys again right after it has computed them
      if (data !== undefined && !computed.has(header.uniqueId))
        loaded.add(header.uniqueId);
      return data;
    },
    write(header, data) {
      if (isProvingKey(header.kind)) return;
      if (!isVerificationKey(header.kind)) return common.write(header, data);
      computed.add(header.uniqueId);
      own.write(header, data);
    },
  };
  return { cache, computed, loaded };
}

/** The Collection contains the hash of the NFT key as a constant. Checks that it is the right one. */
function checkPinnedNftKey(
  methods: Awaited<ReturnType<Program["analyzeMethods"]>>,
  { hash }: Key
) {
  const constants = [BigInt(hash), Field.ORDER - BigInt(hash)];
  const pinnedBy = Object.keys(methods).filter((name) =>
    methods[name].gates.some(({ coeffs }) =>
      coeffs.some((coefficient) => constants.includes(BigInt(coefficient)))
    )
  );
  if (pinnedBy.length === 0)
    throw new Error(
      `No method of ${contract.name} contains the hash of the NFT key ${hash}`
    );
  console.log(`  contains the NFT key ${hash} in: ${pinnedBy.join(", ")}`);
}

async function run(): Promise<Result> {
  await initializeBindings();
  if (loadedBackend() !== backend)
    throw new Error(`o1js uses the backend ${loadedBackend()}, not ${backend}`);
  Mina.setActiveInstance(
    Mina.Network({ networkId: network, mina: [], archive: [] })
  );

  if (nftKey !== undefined && contract.from === "@silvana-one/nft") {
    const { nftVerificationKeys } = await import("@silvana-one/nft");
    const { hash, data } = nftVerificationKeys[network].vk.NFT;
    if (hash !== nftKey.hash || data !== nftKey.data)
      throw new Error(
        `The build of @silvana-one/nft contains the NFT key ${hash}, but the right one is ${nftKey.hash}`
      );
  }

  const program = await loadContract();
  const methods = await program.analyzeMethods();
  const rows: Rows = {};
  for (const [name, method] of Object.entries(methods)) {
    rows[name] = method.rows;
    console.log(`  ${name}: ${formatRows(method.rows)} rows`);
  }
  const tooLarge = Object.keys(rows).filter((name) => rows[name] >= MAX_ROWS);
  if (tooLarge.length > 0)
    throw new Error(
      `${contract.name} has methods with ${formatRows(
        MAX_ROWS
      )} rows or more: ${tooLarge.join(", ")}`
    );
  const largest = largestMethod(rows);
  console.log(
    `  largest method: ${largest.method}, ${formatRows(
      largest.rows
    )} rows, ${percentOfMaxRows(largest.rows)} of the limit`
  );

  const { cache, computed, loaded } = createCache();
  let key: Key | undefined;
  if (contract.type !== "rows") {
    if (nftKey !== undefined && contract.type === "collection")
      checkPinnedNftKey(methods, nftKey);
    const { verificationKey } = await program.compile({ cache });
    key = {
      hash: verificationKey.hash.toJSON(),
      data: verificationKey.data,
    };
  }
  return {
    rows,
    key,
    computedKeys: computed.size,
    loadedKeys: loaded.size,
    memory: process.resourceUsage().maxRSS * 1024,
    seconds: process.uptime(),
  };
}

const result = await run();
// the channel to the parent would keep the process alive
process.send!(result, () => process.disconnect!());
