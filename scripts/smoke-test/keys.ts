// The right verification keys of the contracts.
import { readFileSync } from "node:fs";
import { Field, VerificationKey } from "o1js";
import { tokenVerificationKeys } from "@silvana-one/abi";
import { nftVerificationKeys } from "@silvana-one/nft";
import { devnet as sourceTable } from "../../packages/abi/src/vk/devnet.js";
import { compile } from "../../test/local-chain.js";
import { programs } from "./contracts.js";

export type Keys = Record<string, { hash: string; data: string }>;

const table = tokenVerificationKeys.devnet;
const nftTable = nftVerificationKeys.devnet.vk;
const HOW_TO_UPDATE =
  "Run: npm run build && npm run compile:devnet";

/** The installed version. */
export function o1jsVersion(): string {
  const file = new URL("../../package.json", import.meta.resolve("o1js"));
  const { name, version } = JSON.parse(readFileSync(file, "utf8"));
  if (name !== "o1js") throw new Error(`No package.json of o1js: ${file}`);
  return version;
}

/** Throws if the key tables are old or do not match each other. It compiles nothing. */
export function checkTables(): void {
  const version = o1jsVersion();
  if (table.o1js !== version)
    throw new Error(
      `The key table packages/abi/src/vk/devnet.ts is for o1js ${table.o1js}, but o1js ${version} is installed. ${HOW_TO_UPDATE}`
    );
  for (const [name, { hash, data }] of Object.entries(sourceTable.vk))
    if (table.vk[name]?.hash !== hash || table.vk[name]?.data !== data)
      throw new Error(
        `The key of ${name} in packages/abi/dist is not the one in packages/abi/src/vk/devnet.ts. Build the packages: npm run build`
      );
  if (nftTable.NFT.hash !== table.vk.NFT.hash)
    throw new Error(
      `The key of NFT in packages/nft/src/vk.ts is not the one in packages/abi/src/vk/devnet.ts. ${HOW_TO_UPDATE}`
    );
}

/**
 * Compiles the contracts and returns the keys that their accounts must have.
 *
 * - `trustTables`, for devnet: the keys come from the tables in packages/abi/src/vk.
 *   The compiled keys must be the same, otherwise it throws.
 * - Else, for the local chain: the keys come from the compiler. They replace the keys of the tables
 *   in the memory of this process, so that the builders use them too. No file changes.
 *   With PROOFS=false nothing is compiled, and the keys of the tables are used even if they are old:
 *   the local chain does not need the right ones then.
 */
export async function prepareKeys(
  names: Iterable<string>,
  { trustTables }: { trustTables: boolean }
): Promise<Keys> {
  if (trustTables) checkTables();
  const keys: Keys = {};
  for (const name of inOrder(names)) {
    const recorded = table.vk[nameInTable(name)];
    const start = Date.now();
    const key = await compile(
      programs[name],
      recorded &&
        new VerificationKey({ data: recorded.data, hash: Field(recorded.hash) })
    );
    const compiled = { hash: key.hash.toJSON(), data: key.data };
    keys[name] = compiled;
    console.log(
      `Key of ${name}: ${compiled.hash} (${seconds(Date.now() - start)})`
    );
    if (!recorded) continue; // only the compiler knows this key
    if (recorded.hash === compiled.hash && recorded.data === compiled.data)
      continue;
    if (trustTables)
      throw new Error(
        `The compiled key of ${name} is ${compiled.hash}, but the table has ${recorded.hash}. ${HOW_TO_UPDATE}`
      );
    if (name === "AuctionCollection")
      throw new Error("The collection of an auction has another key");
    Object.assign(recorded, compiled);
    // the collection mints the NFTs with this key
    if (name === "NFT") Object.assign(nftTable.NFT, compiled);
  }
  return keys;
}

const nameInTable = (name: string) =>
  name === "AuctionCollection" ? "Collection" : name;

/** Collection contains the key of NFT, and AuctionCollection is compared with Collection. */
function inOrder(names: Iterable<string>): string[] {
  const unique = new Set(names);
  if (unique.has("AuctionCollection")) unique.add("Collection");
  if (unique.has("Collection")) unique.add("NFT");
  const rank = (name: string) =>
    name === "NFT" ? 0 : name === "AuctionCollection" ? 2 : 1;
  return [...unique].sort((a, b) => rank(a) - rank(b));
}

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
