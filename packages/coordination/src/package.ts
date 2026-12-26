import { readEnv } from "./env.js";
import { network } from "./sui-client.js";

// On testnet the name @silvana/agent resolves to an older package that has only the registry module.
const TESTNET_REGISTRY_PACKAGE =
  "0x6bae7fdb076da8fb64bc6c43244dbd6fe65db9500fed935b8305c27d2225c4f0";

// Get Silvana registry package address from environment variables
// Compatible with both Node.js and Next.js environments
export const silvanaRegistryPackage: string =
  readEnv(() => process.env.SILVANA_REGISTRY_PACKAGE) ||
  readEnv(() => process.env.NEXT_PUBLIC_SILVANA_REGISTRY_PACKAGE) ||
  (network === "testnet" ? TESTNET_REGISTRY_PACKAGE : "@silvana/agent");

// Get Silvana registry address from environment variables
// Compatible with both Node.js and Next.js environments
export const silvanaRegistryAddress: string | undefined =
  readEnv(() => process.env.SILVANA_REGISTRY_ADDRESS) ||
  readEnv(() => process.env.NEXT_PUBLIC_SILVANA_REGISTRY_ADDRESS) ||
  undefined;
