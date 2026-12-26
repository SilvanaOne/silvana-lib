// Generates and checks the verification keys of all contracts. VK.md explains how to use it.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { rmSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { ChainVerificationKeysList } from "../packages/abi/src/vk/types.js";
import { preMesaContracts } from "../packages/abi/src/vk/pre-mesa.js";
import { contracts, isPublished } from "./keys/contracts.js";
import {
  formatRows,
  installedO1jsVersion,
  largestMethod,
  MAX_ROWS,
  percentOfMaxRows,
  printNftKeys,
  printTable,
  replaceRowsTable,
  Rows,
} from "./keys/files.js";
import { findBrokenRules, Key, Keys, Network } from "./keys/rules.js";
import type { Backend, Job, Result } from "./keys/worker.js";

const USAGE = `Usage: npm run compile:devnet -- [options]
       npm run compile:mainnet -- [options]

Without options the script compiles all contracts and writes the files with their verification keys.

  --check              change no file, and fail if a file is not up to date
  --compare            change no file, compile with the native backend and with WASM, and fail if a key differs
  --only <names>       only these contracts, separated by commas. Only together with --check or --compare

O1JS_BACKEND=wasm      use WASM. The default is the native backend`;

/** One contract needs a few minutes. If o1js runs out of memory in WASM, it can wait forever. */
const TIME_LIMIT_MINUTES = 60;

const NETWORKS: Network[] = ["devnet", "mainnet"];
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The packages with the code of the contracts, in the order in which they are built. */
const PACKAGES = ["storage", "token", "upgradable", "mina-utils", "nft"];
const NFT_KEYS_FILE = "packages/nft/src/vk.ts";
const README_FILE = "packages/nft/README.md";
const tableFile = (network: Network) => `packages/abi/src/vk/${network}.ts`;

const o1js = installedO1jsVersion();
// a new version of o1js can make other keys for the same circuit
const CACHE = path.join(ROOT, "cache", "keys", `o1js-${o1js}`);
const LOCK_FILE = path.join(ROOT, "cache", "keys", "lock");

/** An error that needs no stack trace. */
class Stop extends Error {}

const children = new Set<ReturnType<typeof spawn>>();
const temporaryFolders = new Set<string>();

/** Creates an empty folder and deletes it at the end, also after Ctrl-C. */
async function withTemporaryFolder<T>(
  prefix: string,
  body: (folder: string) => Promise<T>
): Promise<T> {
  await fs.mkdir(CACHE, { recursive: true });
  const folder = await fs.mkdtemp(path.join(CACHE, prefix));
  temporaryFolders.add(folder);
  try {
    return await body(folder);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
    temporaryFolders.delete(folder);
  }
}

function readOptions() {
  const { values } = parseArgs({
    options: {
      network: { type: "string" },
      check: { type: "boolean", default: false },
      compare: { type: "boolean", default: false },
      only: { type: "string" },
    },
  });
  const network = NETWORKS.find((name) => name === values.network);
  if (network === undefined)
    throw new Stop(`--network must be ${NETWORKS.join(" or ")}\n\n${USAGE}`);
  if (values.check && values.compare)
    throw new Stop(`Use either --check or --compare\n\n${USAGE}`);
  const isPartial = values.only !== undefined;
  if (isPartial && !values.check && !values.compare)
    throw new Stop(
      `--only needs --check or --compare: the files always contain all contracts\n\n${USAGE}`
    );
  const names = values.only?.split(",").map((name) => name.trim());
  const unknown = names?.filter(
    (name) => !contracts.some((contract) => contract.name === name)
  );
  if (unknown?.length)
    throw new Stop(
      `Unknown contracts: ${unknown.join(", ")}. The known ones are ${contracts
        .map(({ name }) => name)
        .join(", ")}`
    );
  const backend = process.env.O1JS_BACKEND || "native";
  if (backend !== "native" && backend !== "wasm")
    throw new Stop(`O1JS_BACKEND must be native or wasm, not ${backend}`);
  return {
    network,
    backend: backend as Backend,
    check: values.check,
    compare: values.compare,
    isPartial,
    selected: contracts.filter(({ name }) => names?.includes(name) ?? true),
  };
}

/** Two runs at the same time would overwrite each other's files, builds and cache. */
async function takeLock(): Promise<void> {
  await fs.mkdir(path.dirname(LOCK_FILE), { recursive: true });
  for (;;) {
    try {
      writeFileSync(LOCK_FILE, String(process.pid), { flag: "wx" });
      break;
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error;
    }
    const pid = Number(readFileSync(LOCK_FILE, "utf8"));
    if (isRunning(pid))
      throw new Stop(
        `Another run of this script is active, its process id is ${pid}. If this is wrong, delete ${LOCK_FILE}`
      );
    rmSync(LOCK_FILE, { force: true });
  }
  process.on("exit", () => {
    for (const folder of temporaryFolders)
      rmSync(folder, { recursive: true, force: true });
    rmSync(LOCK_FILE, { force: true });
  });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    return error.code === "EPERM";
  }
}

/** Runs a command in the root folder. Shows its output only if it fails. */
function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT });
    children.add(child);
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("error", reject);
    child.on("close", (code) => {
      children.delete(child);
      if (code === 0) return resolve();
      reject(new Stop(`${command} ${args.join(" ")} failed:\n${output}`));
    });
  });
}

/** Reads all JavaScript modules of a folder. */
async function readModules(folder: string): Promise<Map<string, string>> {
  const names = await fs.readdir(folder, { recursive: true }).catch(() => []);
  const modules = names.filter((name) => name.endsWith(".js")).sort();
  return new Map(
    await Promise.all(
      modules.map(
        async (name) =>
          [name, await fs.readFile(path.join(folder, name), "utf8")] as const
      )
    )
  );
}

/** Compiles the sources of a package into a temporary folder and compares the result with its dist folder. */
async function isBuilt(name: string): Promise<boolean> {
  const folder = path.join(ROOT, "packages", name);
  const project = name === "nft" ? "tsconfig.node.json" : "tsconfig.json";
  return withTemporaryFolder("build-", async (output) => {
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    const options =
      "--noCheck --composite false --incremental false --declaration false";
    await run(process.execPath, [
      tsc,
      "-p",
      path.join(folder, project),
      "--outDir",
      output,
      ...options.split(" "),
    ]);
    return isDeepStrictEqual(
      await readModules(output),
      await readModules(path.join(folder, "dist", "node"))
    );
  });
}

/** The contracts are compiled from the dist folders, so these must match the sources. */
async function prepareBuild(names: string[], mayBuild: boolean): Promise<void> {
  for (const name of names) {
    if (await isBuilt(name)) continue;
    if (!mayBuild)
      throw new Stop(
        `packages/${name}/dist does not match its sources. Run "npm run build" first.`
      );
    console.log(`Building packages/${name}`);
    await run("npm", ["run", "build", "-w", `@silvana-one/${name}`]);
    if (!(await isBuilt(name)))
      throw new Error(`The build of packages/${name} is not complete`);
  }
}

/** Runs one job in a new process, see keys/worker.ts. */
async function runJob(job: Job): Promise<Result> {
  const { contract, network, backend } = job;
  const title = `${contract.name} on ${network}`;
  console.log(`\n${title}`);
  const child = spawn(
    process.execPath,
    [
      "--no-warnings",
      "--loader=ts-node/esm",
      "--enable-source-maps",
      path.join(ROOT, "scripts", "keys", "worker.ts"),
      JSON.stringify(job),
    ],
    {
      cwd: ROOT,
      env: { ...process.env, O1JS_BACKEND: backend },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    }
  );
  children.add(child);
  let isTooSlow = false;
  const timer = setTimeout(
    () => {
      isTooSlow = true;
      child.kill("SIGKILL");
    },
    TIME_LIMIT_MINUTES * 60 * 1000
  );
  let result: Result | undefined;
  child.on("message", (message) => (result = message as Result));
  const [code, signal] = await new Promise<[number | null, string | null]>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("close", (...args) => resolve(args));
    }
  );
  clearTimeout(timer);
  children.delete(child);
  if (isTooSlow)
    throw new Stop(`${title}: stopped after ${TIME_LIMIT_MINUTES} minutes`);
  if (code !== 0 || result === undefined)
    throw new Stop(
      `${title}: the process failed with ${signal ?? `exit code ${code}`}`
    );
  const { key, computedKeys, loadedKeys, memory, seconds } = result;
  if (key !== undefined) {
    const gigabytes = (memory / 1e9).toFixed(1);
    console.log(`  key: ${key.hash}`);
    console.log(
      `  ${backend}: ${computedKeys} keys computed, ${loadedKeys} read from the cache, ${Math.round(seconds)} s, ${gigabytes} GB of memory`
    );
  }
  return result;
}

async function readTable(network: Network): Promise<ChainVerificationKeysList> {
  const module = await import(`../${tableFile(network)}`.replace(/ts$/, "js"));
  return module[network];
}

function stopIfBroken(problems: string[]) {
  if (problems.length > 0)
    throw new Stop(
      `The new keys break the rules:\n${problems
        .map((problem) => `- ${problem}`)
        .join("\n")}`
    );
}

/** Writes a generated file, or only compares it. Returns true if it was different. */
async function updateFile(
  file: string,
  content: string,
  check: boolean
): Promise<boolean> {
  const filePath = path.join(ROOT, file);
  if ((await fs.readFile(filePath, "utf8")) === content) {
    console.log(`${file} is up to date`);
    return false;
  }
  if (!check) await fs.writeFile(filePath, content);
  console.log(`${file} ${check ? "is NOT up to date" : "was updated"}`);
  return true;
}

function printRowsSummary(rows: Record<string, Rows>) {
  const methods = Object.entries(rows).map(([name, methods]) => ({
    name,
    ...largestMethod(methods),
  }));
  console.log(`\nLargest methods, the limit is ${formatRows(MAX_ROWS)} rows:`);
  for (const { name, method, rows } of methods.sort((a, b) => b.rows - a.rows))
    console.log(
      `  ${name}.${method}: ${formatRows(rows)} (${percentOfMaxRows(rows)})`
    );
}

type Options = ReturnType<typeof readOptions>;

/** Compiles the contracts and writes or checks the files. */
async function updateKeys(options: Options): Promise<void> {
  const { network, backend, check, isPartial, selected } = options;
  const cacheFolder = (name: Network) => path.join(CACHE, `${name}-${backend}`);

  // The Collection contains the hash of the NFT key, so the NFT comes first, and its key goes into the build
  // that all the other contracts are compiled from.
  await prepareBuild(PACKAGES, !check);
  const nft = contracts.find(({ name }) => name === "NFT")!;
  const nftKeys = {} as Record<Network, Key>;
  for (const name of NETWORKS) {
    const { key } = await runJob({
      contract: nft,
      network: name,
      backend,
      cacheFolder: cacheFolder(name),
    });
    nftKeys[name] = key!;
  }
  stopIfBroken(
    findBrokenRules({
      network: "devnet",
      o1js,
      keys: { NFT: nftKeys.devnet },
      otherKeys: { NFT: nftKeys.mainnet },
      preMesaContracts,
    })
  );
  console.log();
  const isNftKeyChanged = await updateFile(
    NFT_KEYS_FILE,
    printNftKeys(o1js, nftKeys),
    check
  );
  if (isNftKeyChanged && check)
    throw new Stop(
      `The other contracts were not checked, because the Collection contains the NFT key. Run "npm run compile".`
    );
  await prepareBuild(["nft"], !check);

  const keys: Keys = {};
  const rows: Record<string, Rows> = {};
  for (const contract of selected) {
    const result = await runJob({
      contract,
      network,
      backend,
      cacheFolder: cacheFolder(network),
      nftKey: nftKeys[network],
    });
    rows[contract.name] = result.rows;
    if (result.key !== undefined) keys[contract.name] = result.key;
    if (contract === nft && !isDeepStrictEqual(result.key, nftKeys[network]))
      throw new Error(
        `The key of NFT depends on the content of ${NFT_KEYS_FILE}`
      );
  }
  printRowsSummary(rows);
  console.log();

  const otherNetwork = NETWORKS.find((name) => name !== network)!;
  stopIfBroken(
    findBrokenRules({
      network,
      o1js,
      keys,
      otherKeys: {
        ...(await readTable(otherNetwork)).vk,
        NFT: nftKeys[otherNetwork],
      },
      preMesaContracts,
    })
  );

  const table: ChainVerificationKeysList = { o1js, vk: {} };
  for (const { name, type } of selected.filter(isPublished))
    table.vk[name] = {
      ...keys[name],
      type: type as ChainVerificationKeysList["vk"][string]["type"],
    };
  const oldTable = await readTable(network);
  const changed = Object.keys(table.vk).filter(
    (name) => !isDeepStrictEqual(table.vk[name], oldTable.vk[name])
  );
  for (const name of changed)
    console.log(
      `${name} on ${network}: the table has ${
        oldTable.vk[name]?.hash ?? "no key"
      }, the contract has ${table.vk[name].hash}`
    );

  let isDifferent = changed.length > 0;
  if (isPartial) {
    if (oldTable.o1js !== o1js) {
      console.log(`${tableFile(network)} was made with o1js ${oldTable.o1js}`);
      isDifferent = true;
    }
  } else {
    isDifferent =
      (await updateFile(
        tableFile(network),
        printTable(network, table),
        check
      )) || isDifferent;
    // the number of rows is the same on both networks
    if (network === "devnet") {
      const readme = await fs.readFile(path.join(ROOT, README_FILE), "utf8");
      const counted = Object.fromEntries(
        contracts
          .filter(({ type }) => type !== "official")
          .map(({ name }) => [name, rows[name]])
      );
      isDifferent =
        (await updateFile(
          README_FILE,
          replaceRowsTable(readme, counted),
          check
        )) || isDifferent;
    }
  }
  if (check && isDifferent)
    throw new Stop(`The files are not up to date. Run "npm run compile".`);
  if (!check) await prepareBuild(["abi"], true);
  console.log(
    isDifferent
      ? `The verification keys for ${network} were updated`
      : `The verification keys for ${network} are up to date`
  );
}

/** Compiles the contracts with both backends. */
async function compareBackends({ network, selected }: Options): Promise<void> {
  const compiled = selected.filter(({ type }) => type !== "rows");
  if (compiled.length === 0) throw new Stop("These contracts have no key");
  await prepareBuild(PACKAGES, false);
  const different: string[] = [];
  // Each backend starts with an empty folder. Otherwise it would only read the keys that the other one has made.
  await withTemporaryFolder("compare-", async (folder) => {
    for (const contract of compiled) {
      const keys: Key[] = [];
      for (const backend of ["native", "wasm"] as const) {
        const { key, computedKeys, loadedKeys } = await runJob({
          contract,
          network,
          backend,
          cacheFolder: path.join(folder, backend),
        });
        if (key === undefined || computedKeys === 0 || loadedKeys > 0)
          throw new Error(
            `The ${backend} backend did not compute all keys of ${contract.name}`
          );
        keys.push(key);
      }
      const isEqual = isDeepStrictEqual(keys[0], keys[1]);
      console.log(`  native and WASM: ${isEqual ? "equal" : "DIFFERENT"}`);
      if (!isEqual) different.push(contract.name);
    }
  });
  if (different.length > 0)
    throw new Stop(
      `The native backend and WASM made different keys on ${network} for ${different.join(
        ", "
      )}`
    );
  console.log(
    `\nThe native backend and WASM made the same keys on ${network} for ${compiled
      .map(({ name }) => name)
      .join(", ")}`
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    for (const child of children) child.kill(signal);
    process.exit(1);
  });

try {
  const options = readOptions();
  console.log(
    `o1js ${o1js}, ${options.network}, ${
      options.compare ? "native and WASM" : options.backend
    }`
  );
  await takeLock();
  await (options.compare ? compareBackends(options) : updateKeys(options));
} catch (error) {
  const isExpected =
    error instanceof Stop ||
    (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
  console.error(isExpected ? `\n${(error as Error).message}` : error);
  process.exitCode = 1;
}
