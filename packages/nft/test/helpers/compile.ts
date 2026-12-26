import { Field, VerificationKey } from "o1js";
import { nftVerificationKeys } from "../../src/index.js";
import { compile as compileProgram } from "../../../../test/local-chain.js";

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
  if (!tableName) return compileProgram(program);
  const { data, hash } = nftVerificationKeys.devnet.vk[tableName];
  return compileProgram(
    program,
    new VerificationKey({ data, hash: Field(hash) })
  );
}
