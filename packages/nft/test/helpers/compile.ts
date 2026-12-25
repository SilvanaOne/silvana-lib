import { Cache, Field, SmartContract, VerificationKey } from "o1js";
import { nftVerificationKeys } from "../../src/index.js";

const cache: Cache = Cache.FileSystem("./cache");

interface Compilable {
  compile(options?: {
    cache?: Cache;
    proofsEnabled?: boolean;
  }): Promise<{ verificationKey: { data: string; hash: any } }>;
  _verificationKey?: { data: string; hash: any };
}

/**
 * Compiles a contract or a ZkProgram and returns its verification key.
 *
 * With PROOFS=false nothing is compiled. A contract listed in the table of verification keys gets its real key,
 * because the collection mints NFTs with that key. Any other contract gets a placeholder.
 */
export async function compile(
  program: unknown,
  tableName?: "NFT"
): Promise<VerificationKey> {
  const target = program as Compilable;
  if (process.env.PROOFS !== "false") {
    const { verificationKey } = await target.compile({ cache });
    return new VerificationKey(verificationKey);
  }
  const isContract =
    typeof program === "function" && program.prototype instanceof SmartContract;
  let key = await VerificationKey.dummy();
  if (tableName) {
    const { data, hash } = nftVerificationKeys.devnet.vk[tableName];
    key = new VerificationKey({ data, hash: Field(hash) });
  }
  if (isContract) target._verificationKey = key;
  else await target.compile({ proofsEnabled: false });
  return key;
}
