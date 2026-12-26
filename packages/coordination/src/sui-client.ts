import type { ClientWithCoreApi } from "@mysten/sui/client";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { readEnv } from "./env.js";

export type SuiNetwork = "testnet" | "devnet" | "localnet" | "mainnet";

const DEFAULT_URLS: Record<SuiNetwork, string> = {
  testnet: "https://fullnode.testnet.sui.io:443",
  devnet: "https://fullnode.devnet.sui.io:443",
  localnet: "http://127.0.0.1:9000",
  mainnet: "https://fullnode.mainnet.sui.io:443",
};

export const network: SuiNetwork = getNetwork();

/** The default client: gRPC-web to a fullnode of `network`. `setSuiClient()` doesn't change it. */
export const suiClient = new SuiGrpcClient({
  network,
  baseUrl: getUrl(network),
});

let currentClient: ClientWithCoreApi = suiClient;

/** The client that every function of this package uses. */
export function getSuiClient(): ClientWithCoreApi {
  return currentClient;
}

/**
 * Makes every function of this package use `client`, for example a `SuiGraphQLClient` or a gRPC client
 * with another transport. It has to be a client for `network`, because the default registry package
 * depends on that.
 */
export function setSuiClient(client: ClientWithCoreApi): void {
  currentClient = client;
}

function getNetwork(): SuiNetwork {
  const name =
    readEnv(() => process.env.NEXT_PUBLIC_SUI_CHAIN) ||
    readEnv(() => process.env.SUI_CHAIN) ||
    "testnet";
  if (!Object.hasOwn(DEFAULT_URLS, name)) {
    throw new Error(
      `Unknown Sui network "${name}". Set NEXT_PUBLIC_SUI_CHAIN or SUI_CHAIN to one of: ${Object.keys(
        DEFAULT_URLS
      ).join(", ")}`
    );
  }
  return name as SuiNetwork;
}

/** The base URL of a fullnode that serves gRPC-web. */
function getUrl(network: SuiNetwork): string {
  let url: string | undefined;
  if (network === "testnet") {
    url =
      readEnv(() => process.env.SUI_TESTNET_URL) ||
      readEnv(() => process.env.NEXT_PUBLIC_SUI_TESTNET_URL);
  } else if (network === "devnet") {
    url =
      readEnv(() => process.env.SUI_DEVNET_URL) ||
      readEnv(() => process.env.NEXT_PUBLIC_SUI_DEVNET_URL);
  } else if (network === "mainnet") {
    url =
      readEnv(() => process.env.SUI_MAINNET_URL) ||
      readEnv(() => process.env.NEXT_PUBLIC_SUI_MAINNET_URL);
  }
  return url || DEFAULT_URLS[network];
}
